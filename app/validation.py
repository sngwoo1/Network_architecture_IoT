"""입력 검증 (CONTRACT 4절). 여기를 통과한 메시지만 저장·경보·SSE 에 쓴다."""
import json
import math

RANGES = {
    "temperature": (-40, 85),
    "humidity": (0, 100),
    "co2": (0, 10000),
    "count": (0, 1000),
    "capacity": (0, 1000),
    "power": (0, 20000),
    "energy": (0, math.inf),
}


def is_num(v) -> bool:
    """bool 은 int 의 하위 타입이라 따로 막는다. NaN·inf 도 거부."""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def parse(payload: bytes):
    """JSON 이 아니거나 필수 필드(device_id·seq·ts·data)가 없으면 None."""
    try:
        m = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(m, dict):
        return None
    if not all(k in m for k in ("device_id", "seq", "ts", "data")):
        return None
    if not isinstance(m["data"], dict) or not is_num(m["seq"]) or not is_num(m["ts"]):
        return None
    return m


def valid_data(kind: str, data: dict) -> bool:
    """종류별 허용값·범위 검사."""
    if kind == "door":
        return data.get("state") in ("open", "closed")
    if kind == "vent":
        if data.get("state") not in ("on", "off"):
            return False
    elif kind == "imu":
        s = data.get("samples")
        if not isinstance(s, list) or not s:
            return False
        for row in s:
            if not isinstance(row, list) or len(row) < 6 or not all(is_num(x) for x in row[:6]):
                return False
            if any(abs(x) > 16 for x in row[:3]) or any(abs(x) > 2000 for x in row[3:6]):
                return False
        return True
    elif not data:
        return False
    # 숫자 필드: 숫자여야 하고 범위 안이어야 한다 (문자열 "N/A" 같은 값 거부)
    for k, v in data.items():
        if k in RANGES:
            if not is_num(v):
                return False
            lo, hi = RANGES[k]
            if not lo <= v <= hi:
                return False
    return True
