"""FastAPI 앱: 웹 화면 · REST(/api/v1) · SSE 를 같은 포트(같은 origin)로 내보낸다 → CORS 설정 불필요."""
import asyncio
import json
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import settings
from auth import authenticate, current_user, decode_token, issue_token, require_manager
from bridge import Bridge, Hub
from state import Registry
from store import Store

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("app")


class HideToken(logging.Filter):
    """SSE 는 주소에 ?token=<JWT> 를 붙인다 → 접근 로그에는 값을 가리고 남긴다."""
    def filter(self, record):
        if isinstance(record.args, tuple):
            record.args = tuple(re.sub(r"(token=)[^&\s]+", r"\1***", a) if isinstance(a, str) else a
                                for a in record.args)
        return True                      # 줄 자체는 버리지 않는다


logging.getLogger("uvicorn.access").addFilter(HideToken())

os.makedirs(os.path.dirname(settings.DB_PATH) or ".", exist_ok=True)
store = Store(settings.DB_PATH)
registry = Registry()
hub = Hub()
bridge = Bridge(store, registry, hub)


@asynccontextmanager
async def lifespan(app: FastAPI):
    loop = asyncio.get_running_loop()
    bridge.start(loop)
    tasks = [asyncio.create_task(bridge.run()), asyncio.create_task(bridge.ticker())]
    log.info("시작: prefix=%s", settings.TOPIC_PREFIX)
    yield
    for t in tasks:
        t.cancel()
    bridge.stop()
    store.close()


app = FastAPI(title="Smart Campus IoT", version="1.0", lifespan=lifespan)
API = "/api/v1"


class LoginBody(BaseModel):
    username: str
    password: str


class CommandBody(BaseModel):
    action: Literal["on", "off"]          # 그 밖의 값 → 422


@app.get(f"{API}/health")
def health():
    return {"status": "ok"}


@app.post(f"{API}/auth/login")
def login(body: LoginBody):
    user = authenticate(body.username, body.password)
    if not user:
        raise HTTPException(status_code=401, detail="invalid username or password")
    return {"access_token": issue_token(user), "token_type": "bearer", "role": user["role"]}


@app.get(f"{API}/info")
async def info(user: dict = Depends(current_user)):
    """대시보드 머리말용 (계약 밖 추가 API)."""
    return {"prefix": settings.TOPIC_PREFIX, "student_id": settings.STUDENT_ID, "user": user,
            "mqtt_connected": bridge.connected, "stats": {**bridge.stats, "db_ignored": store.dropped}}


@app.get(f"{API}/devices")
async def devices(user: dict = Depends(current_user)):
    return registry.snapshot()


@app.get(f"{API}/devices/latest")
async def devices_latest(user: dict = Depends(current_user)):
    """대시보드용: 기기별 마지막 정상 값 (계약 밖 추가 API)."""
    return {d.device_id: d.latest for d in registry.devices.values()}


@app.get(f"{API}/readings")
def readings(device_id: str,
             from_: int | None = Query(None, alias="from"),
             to: int | None = None,
             limit: int = Query(1000, ge=1, le=10000),
             cursor: str | None = None,
             user: dict = Depends(current_user)):
    if device_id not in registry.devices:
        raise HTTPException(status_code=404, detail="unknown device")
    after = None
    if cursor:
        try:
            after = int(cursor)
        except ValueError:
            raise HTTPException(status_code=422, detail="bad cursor")
    items, nxt = store.readings(device_id, from_, to, limit, after)
    return {"items": items, "next": nxt}


@app.get(f"{API}/alerts")
def alerts(from_: int | None = Query(None, alias="from"), to: int | None = None,
           user: dict = Depends(current_user)):
    return {"items": store.alerts(from_, to)}


@app.post(f"{API}/devices/{{device_id}}/commands")
async def command(device_id: str, body: CommandBody,
                  idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
                  user: dict = Depends(require_manager)):
    dev = registry.devices.get(device_id)
    if dev is None:
        raise HTTPException(status_code=404, detail="unknown device")
    if dev.type != "vent":
        raise HTTPException(status_code=422, detail="only vent devices accept commands")
    if not bridge.connected:
        raise HTTPException(status_code=503, detail="broker not connected")
    return await bridge.command(device_id, body.action, idempotency_key, user["username"])


@app.get(f"{API}/events")
async def events(request: Request, token: str | None = None):
    """SSE. EventSource 는 헤더를 못 붙이므로 ?token= 으로만 인증한다."""
    if not token:
        raise HTTPException(status_code=401, detail="missing token")
    decode_token(token)
    q = hub.subscribe()

    async def gen():
        try:
            yield ": connected\n\n"
            # 접속 직후 현재 상태를 한 번 보낸다
            for d in registry.snapshot():
                yield f"event: status\ndata: {json.dumps({'device_id': d['device_id'], 'status': d['status']})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev, data = await asyncio.wait_for(q.get(), timeout=15)   # time.sleep 금지(루프 멈춤)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"           # 유휴 연결이 끊기지 않게 주석 줄
                    continue
                yield f"event: {ev}\ndata: {json.dumps(data, separators=(',', ':'), ensure_ascii=False)}\n\n"
        finally:
            hub.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# API 라우트를 모두 등록한 뒤 마지막에 정적 파일을 "/" 에 붙인다
app.mount("/", StaticFiles(directory=os.path.join(os.path.dirname(__file__), "static"), html=True), name="static")
