"""MQTT 브리지: 구독 → 검증 → 중복 제거 → 저장 → 경보 → SSE, 그리고 환기장치 명령.

스레드 구조
  paho 네트워크 스레드(loop_start) ──call_soon_threadsafe──▶ asyncio 큐 ──▶ process() (이벤트 루프)
  paho 콜백은 이벤트 루프와 다른 스레드라서 asyncio 객체를 직접 만지면 안 된다.
"""
import asyncio
import json
import logging
import time
import uuid

import paho.mqtt.client as mqtt

import settings
from state import AlertEngine, Registry
from validation import parse, valid_data

log = logging.getLogger("bridge")


class Hub:
    """SSE 구독자들에게 이벤트를 나눠 준다. 느린 브라우저 하나가 전체를 막지 않도록 큐가 차면 버린다."""

    def __init__(self):
        self.clients: set[asyncio.Queue] = set()

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=2000)
        self.clients.add(q)
        return q

    def unsubscribe(self, q):
        self.clients.discard(q)

    def publish(self, event: str, data: dict):
        for q in list(self.clients):
            try:
                q.put_nowait((event, data))
            except asyncio.QueueFull:
                pass


class Bridge:
    def __init__(self, store, registry: Registry, hub: Hub):
        self.store, self.registry, self.hub = store, registry, hub
        self.alerts = AlertEngine(self._on_alert)
        self.prefix = settings.TOPIC_PREFIX
        self.depth = len(self.prefix.split("/"))
        self.loop: asyncio.AbstractEventLoop | None = None
        self.inq: asyncio.Queue | None = None
        self.client: mqtt.Client | None = None
        self.connected = False
        self.stats = {"received": 0, "stored": 0, "invalid": 0, "duplicate": 0, "ignored": 0}
        # 명령
        self.pending_ack: dict[str, asyncio.Future] = {}          # cmd_id → ack 를 기다리는 Future
        self.state_waiters: dict[str, list] = {}                  # vent device_id → [(action, t_pub, Future)]
        self.idem: dict[str, tuple[float, asyncio.Task]] = {}     # Idempotency-Key → (시각, 작업)

    # ───────────── MQTT 연결 (paho 스레드) ─────────────
    def start(self, loop: asyncio.AbstractEventLoop):
        self.loop = loop
        self.inq = asyncio.Queue()
        c = mqtt.Client(callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
                        client_id=f"app-bridge-{uuid.uuid4().hex[:6]}",   # 고유 client_id (충돌 방지)
                        protocol=mqtt.MQTTv311, clean_session=True)
        c.username_pw_set(settings.MQTT_USER, settings.MQTT_PW)
        c.reconnect_delay_set(min_delay=1, max_delay=10)
        c.on_connect = self._on_connect
        c.on_disconnect = self._on_disconnect
        c.on_message = self._on_message
        c.connect_async(settings.MQTT_HOST, settings.MQTT_PORT, keepalive=30)
        c.loop_start()        # 첫 접속 실패도 자동 재시도
        self.client = c

    def stop(self):
        if self.client:
            self.client.loop_stop()
            self.client.disconnect()

    def _on_connect(self, client, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            log.warning("브로커 접속 거부: %s", reason_code)
            return
        self.connected = True
        p = self.prefix
        # 재접속할 때마다 다시 구독해야 한다 (clean session → 브로커가 구독을 잊음)
        client.subscribe([(f"{p}/+/+/+", 1),            # 측정값
                          (f"{p}/+/+/+/status", 1),     # 연결 상태 (retain)
                          (f"{p}/+/vent/+/ack", 1)])    # 환기장치 결과
        log.info("브로커 접속 · 구독 완료 (%s)", p)

    def _on_disconnect(self, client, userdata, flags, reason_code, properties):
        self.connected = False
        log.warning("브로커 연결 끊김: %s — 자동 재접속", reason_code)

    def _on_message(self, client, userdata, msg):
        # 받은 시각은 여기(가장 이른 지점)에서 찍는다
        item = (msg.topic, msg.payload, time.time())
        self.loop.call_soon_threadsafe(self.inq.put_nowait, item)

    # ───────────── 처리 (이벤트 루프) ─────────────
    async def run(self):
        while True:
            topic, payload, t = await self.inq.get()
            try:
                self.process(topic, payload, t)
            except Exception:  # noqa: BLE001 — 메시지 하나 때문에 처리 루프가 죽지 않게
                log.exception("메시지 처리 오류: %s", topic)

    def process(self, topic: str, payload: bytes, t: float):
        self.stats["received"] += 1
        parts = topic.split("/")
        rest = parts[self.depth:]                     # [room, type, device_id, (tail)]
        if len(rest) < 3 or rest[1] not in settings.KNOWN_TYPES:
            self.stats["ignored"] += 1
            return
        room, kind, did = rest[0], rest[1], rest[2]
        tail = rest[3] if len(rest) > 3 else None

        if tail == "status":
            self._on_status(did, kind, room, payload, t)
        elif tail == "ack":
            self._on_ack(payload, t)
        elif tail is None:
            self._on_data(did, kind, room, payload, t)
        else:
            self.stats["ignored"] += 1

    def _on_status(self, did, kind, room, payload, t):
        s = payload.decode("utf-8", "replace").strip()
        if s not in ("online", "offline"):
            return
        dev = self.registry.touch(did, kind, room.lower())
        before = dev.status(t)
        dev.conn = s
        if s == "online":
            dev.online_since = t
        after = dev.status(t)
        if after != before:
            self.hub.publish("status", {"device_id": did, "status": after})

    def _on_data(self, did, kind, topic_room, payload, t):
        msg = parse(payload)
        dev = self.registry.touch(did, kind, "")
        if not dev.room:
            dev.room = topic_room.lower()
        dev.last_data = t                    # 깨진 메시지라도 기기가 살아 있다는 신호
        if msg is None or not valid_data(kind, msg["data"]):
            self.stats["invalid"] += 1
            return
        seq = int(msg["seq"])
        if not dev.is_new_seq(seq):
            self.stats["duplicate"] += 1
            return
        room = msg.get("room") if isinstance(msg.get("room"), str) and msg.get("room") else topic_room.lower()
        dev.room = room
        dev.last_seen_ms = int(t * 1000)
        dev.latest = msg["data"]
        recv_ms = int(t * 1000)
        self.store.add_reading(did, seq, msg["ts"], recv_ms, msg["data"])
        self.stats["stored"] += 1
        self.alerts.feed(dev, msg["data"], t)
        if kind == "vent":
            self._check_state_waiters(did, msg["data"].get("state"), t)
        if kind != "imu":                    # imu 는 초당 5건이라 SSE 에서 뺀다 (계약상 허용)
            self.hub.publish("reading", {"device_id": did, "type": kind, "room": room, "seq": seq,
                                         "ts": msg["ts"], "received_at": recv_ms, "data": msg["data"]})

    def _on_alert(self, alert: dict):
        self.store.add_alert(alert)
        self.hub.publish("alert", alert)
        log.info("경보 %s %s %s", alert["type"], alert["device_id"], alert["message"])

    async def ticker(self):
        """1초마다: 문 열림 120초 검사, 상태 변화(stale 등)를 SSE 로 알림, 오래된 멱등 키 정리."""
        last: dict[str, str] = {}
        while True:
            await asyncio.sleep(1.0)
            now = time.time()
            try:
                self.alerts.tick(self.registry, now)
                for d in self.registry.snapshot(now):
                    if last.get(d["device_id"]) != d["status"]:
                        if d["device_id"] in last:
                            self.hub.publish("status", {"device_id": d["device_id"], "status": d["status"]})
                        last[d["device_id"]] = d["status"]
                for k, (ts, _) in list(self.idem.items()):
                    if now - ts > settings.IDEMPOTENCY_TTL_S:
                        self.idem.pop(k, None)
            except Exception:  # noqa: BLE001
                log.exception("ticker 오류")

    # ───────────── 명령 ─────────────
    def _on_ack(self, payload, t):
        msg = parse_ack(payload)
        if not msg:
            return
        cid = msg["cmd_id"]
        self.store.ack_command(cid, int(t * 1000))
        fut = self.pending_ack.get(cid)
        if fut and not fut.done():
            fut.set_result(msg)

    def _check_state_waiters(self, did, state, t):
        for action, t_pub, fut in self.state_waiters.get(did, []):
            if state == action and t >= t_pub and not fut.done():
                fut.set_result(state)

    async def command(self, did: str, action: str, idem_key: str | None, username: str) -> dict:
        """같은 Idempotency-Key 는 10분 동안 같은 작업(같은 응답)을 돌려준다 → MQTT 재발행 없음."""
        if idem_key:
            hit = self.idem.get(idem_key)
            if hit and time.time() - hit[0] <= settings.IDEMPOTENCY_TTL_S:
                return await asyncio.shield(hit[1])
        task = asyncio.ensure_future(self._send_command(did, action, idem_key, username))
        if idem_key:
            self.idem[idem_key] = (time.time(), task)
        return await asyncio.shield(task)

    async def _send_command(self, did, action, idem_key, username) -> dict:
        dev = self.registry.devices[did]
        cmd_id = "c-" + uuid.uuid4().hex[:12]
        topic = f"{self.prefix}/{dev.room}/vent/{did}/cmd"
        payload = f'{{"cmd_id":"{cmd_id}","action":"{action}"}}'
        ack_fut = self.loop.create_future()
        state_fut = self.loop.create_future()
        t_pub = time.time()
        self.pending_ack[cmd_id] = ack_fut
        waiter = (action, t_pub, state_fut)
        self.state_waiters.setdefault(did, []).append(waiter)
        self.store.add_command({"cmd_id": cmd_id, "device_id": did, "action": action, "username": username,
                                "idem_key": idem_key, "sent_at": int(t_pub * 1000)})
        self.client.publish(topic, payload, qos=1)
        result, state = "failed", None
        try:
            # 1단계: ack 를 최대 5초 기다린다
            done, _ = await asyncio.wait({ack_fut}, timeout=settings.ACK_FIRST_WAIT_S)
            if not done:
                if state_fut.done():
                    # ack 는 없지만 기기 측정값의 state 가 이미 바뀌었다 (no-ack·slow-ack)
                    result, state = "state_confirmed", state_fut.result()
                else:
                    # 2단계: 같은 cmd_id 로 한 번 재전송(기기는 duplicate 로 처리) 후 ack 또는 state 를 기다린다
                    self.client.publish(topic, payload, qos=1)
                    remain = settings.CMD_TOTAL_WAIT_S - (time.time() - t_pub)
                    done, _ = await asyncio.wait({ack_fut, state_fut}, timeout=max(remain, 0.1),
                                                 return_when=asyncio.FIRST_COMPLETED)
            if result == "failed" and ack_fut.done():
                ack = ack_fut.result()
                if ack.get("result") == "ok":
                    result, state = "acked", ack.get("state")
                else:
                    result, state = "failed", ack.get("state")
            elif result == "failed" and state_fut.done():
                result, state = "state_confirmed", state_fut.result()
        finally:
            self.pending_ack.pop(cmd_id, None)
            lst = self.state_waiters.get(did, [])
            if waiter in lst:
                lst.remove(waiter)
        if state is None and dev.latest:
            state = dev.latest.get("state")
        self.store.finish_command(cmd_id, result, state, int(time.time() * 1000))
        log.info("명령 %s %s %s → %s (%.1fs)", cmd_id, did, action, result, time.time() - t_pub)
        return {"cmd_id": cmd_id, "result": result, "state": state}


def parse_ack(payload: bytes):
    try:
        m = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(m, dict) or not isinstance(m.get("cmd_id"), str):
        return None
    return m
