"""기기 상태(online·stale·offline)와 경보 구간(episode) 판정.

모든 시각은 **서버가 메시지를 받은 시각**(time.time(), 초)이다. 기기 ts 는 skew 고장 때 어긋나므로
판정에 쓰지 않는다 (CONTRACT 3·5절).
"""
import math
import time
import uuid
from collections import deque
from dataclasses import dataclass, field

import settings


@dataclass
class Device:
    device_id: str
    type: str
    room: str
    conn: str | None = None          # 마지막 …/status 값: "online" | "offline" | None(아직 모름)
    online_since: float | None = None  # 마지막으로 online 을 받은 서버 시각
    first_known: float = field(default_factory=time.time)
    last_data: float | None = None   # 마지막 데이터 토픽 수신(서버 시각, 검증 실패 포함) — 살아있음 판단용
    last_seen_ms: int | None = None  # 마지막 정상 데이터 수신 시각(ms) — API 의 last_seen
    latest: dict | None = None       # 마지막 정상 data
    seen_seqs: set = field(default_factory=set)
    seq_order: deque = field(default_factory=deque)

    def status(self, now: float) -> str:
        if self.conn == "offline":
            return "offline"
        limit = settings.STALE_BY_TYPE.get(self.type, settings.STALE_DEFAULT_S)
        if limit is None:                     # door: 이벤트가 있을 때만 보내므로 stale 판정 안 함
            return "online"
        # 기준 시각: 마지막 데이터, (재)접속 알림, 앱이 기기를 처음 안 시각 중 가장 늦은 것
        ref = max(x for x in (self.last_data, self.online_since, self.first_known) if x is not None)
        return "stale" if now - ref > limit else "online"

    def is_new_seq(self, seq: int) -> bool:
        """같은 (device_id, seq) 가 다시 오면 False. 메모리는 최근 20000개만 기억(DB 기본키가 최종 방어선)."""
        if seq in self.seen_seqs:
            return False
        self.seen_seqs.add(seq)
        self.seq_order.append(seq)
        if len(self.seq_order) > 20000:
            self.seen_seqs.discard(self.seq_order.popleft())
        return True


class Registry:
    def __init__(self):
        self.devices: dict[str, Device] = {}

    def touch(self, device_id: str, kind: str, room: str) -> Device:
        d = self.devices.get(device_id)
        if d is None:
            d = self.devices[device_id] = Device(device_id, kind, room)
        elif room:
            d.room = room
        return d

    def snapshot(self, now: float | None = None):
        now = now or time.time()
        return [{"device_id": d.device_id, "type": d.type, "room": d.room,
                 "status": d.status(now), "last_seen": d.last_seen_ms}
                for d in sorted(self.devices.values(), key=lambda x: x.device_id)]


# ── 경보 ──
ALERT_OF_TYPE = {"env": "overheat", "co2": "co2_high", "power": "overload",
                 "occupancy": "over_capacity", "imu": "fall"}


def condition(kind: str, data: dict) -> tuple[bool, str]:
    """메시지 하나가 경보 조건을 만족하는가 + 화면에 보일 설명."""
    try:
        if kind == "env":
            t = data["temperature"]
            return t >= 30.0, f"온도 {t}°C (≥30)"
        if kind == "co2":
            c = data["co2"]
            return c >= 2500, f"CO2 {c}ppm (≥2500)"
        if kind == "power":
            p = data["power"]
            return p >= 600, f"전력 {p}W (≥600)"
        if kind == "occupancy":
            n, cap = data["count"], data["capacity"]
            return n > cap, f"인원 {n}명 > 정원 {cap}명"
        if kind == "imu":
            g = max(math.sqrt(r[0] ** 2 + r[1] ** 2 + r[2] ** 2) for r in data["samples"])
            return g >= 2.5, f"가속도 {g:.2f}g (≥2.5) 낙상 의심"
    except (KeyError, TypeError, IndexError, ValueError):
        pass
    return False, ""


@dataclass
class Episode:
    start: float
    end: float
    active: bool
    alert_id: str


class AlertEngine:
    """구간 1개 = 경보 1건.

    - 조건 만족 메시지 → 진행 중 구간이 없으면 시작. 단 직전 구간이 끝난 지 60초 이내면 같은 구간으로 이어 붙임(새 경보 없음)
    - 조건 불만족 메시지 → 진행 중 구간 종료(end = 그 메시지 수신 시각)
    - door: open 을 받은 시각부터 closed 없이 120초가 지나면 그 시점이 구간 시작 (1초 주기 tick 에서 검사)
    """

    def __init__(self, on_alert):
        self.on_alert = on_alert                      # 새 경보 dict 를 받는 콜백
        self.episodes: dict[tuple[str, str], Episode] = {}
        self.door_open_at: dict[str, float] = {}      # device_id → open 이 된 시각
        self.door_started: set[str] = set()           # 이번 열림에서 이미 구간을 시작한 문

    def _hit(self, did, atype, room, t, msg):
        key = (did, atype)
        ep = self.episodes.get(key)
        if ep and ep.active:
            ep.end = t
            return
        if ep and t - ep.end <= settings.EPISODE_MERGE_S:
            ep.active, ep.end = True, t               # 60초 안의 재발 → 같은 구간, 경보 다시 안 냄
            return
        aid = "a-" + uuid.uuid4().hex[:12]
        self.episodes[key] = Episode(start=t, end=t, active=True, alert_id=aid)
        self.on_alert({"alert_id": aid, "type": atype, "device_id": did, "room": room,
                       "started_at": int(t * 1000), "created_at": int(time.time() * 1000), "message": msg})

    def _miss(self, did, atype, t):
        ep = self.episodes.get((did, atype))
        if ep and ep.active:
            ep.active, ep.end = False, t

    def feed(self, dev: Device, data: dict, t: float):
        """검증을 통과한 새(중복 아닌) 메시지 하나."""
        if dev.type == "door":
            if data.get("state") == "open":
                self.door_open_at.setdefault(dev.device_id, t)
            else:
                self.door_open_at.pop(dev.device_id, None)
                if dev.device_id in self.door_started:
                    self.door_started.discard(dev.device_id)
                    self._miss(dev.device_id, "door_open_long", t)
            return
        atype = ALERT_OF_TYPE.get(dev.type)
        if not atype:
            return
        hit, msg = condition(dev.type, data)
        if hit:
            self._hit(dev.device_id, atype, dev.room, t, msg)
        else:
            self._miss(dev.device_id, atype, t)

    def tick(self, registry: Registry, now: float):
        for did, t0 in list(self.door_open_at.items()):
            if did not in self.door_started and now - t0 >= settings.DOOR_OPEN_LONG_S:
                self.door_started.add(did)
                dev = registry.devices.get(did)
                self._hit(did, "door_open_long", dev.room if dev else "", t0 + settings.DOOR_OPEN_LONG_S,
                          f"문 열림 {int(now - t0)}초 (≥120)")
