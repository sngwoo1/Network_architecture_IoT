"""환경 변수 → 설정값. 숫자로 된 설계 기준(stale·경보·명령 대기)을 한곳에 모아 둔다."""
import os
import secrets

STUDENT_ID = os.getenv("STUDENT_ID", "")
TOPIC_PREFIX = os.getenv("TOPIC_PREFIX", "inu/sa145").strip("/")

MQTT_HOST = os.getenv("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_USER = os.getenv("MQTT_USER", "bridge")
MQTT_PW = os.getenv("MQTT_PW", "")

# JWT 서명 키: 기본값을 코드에 적지 않는다. 비어 있으면 시작할 때마다 무작위로 만든다
# (재시작하면 기존 토큰은 무효 → 다시 로그인)
JWT_SECRET = os.getenv("JWT_SECRET") or secrets.token_urlsafe(48)
JWT_TTL_S = int(os.getenv("JWT_TTL_S", "3600"))

USERS = {
    "viewer": {"password": os.getenv("VIEWER_PW", "viewer-pass"), "role": "viewer"},
    "manager": {"password": os.getenv("MANAGER_PW", "manager-pass"), "role": "manager"},
}

DB_PATH = os.getenv("DB_PATH", "/data/campus.db")

# ── 상태 판정 (CONTRACT 3절) ──
STALE_DEFAULT_S = 30.0
STALE_BY_TYPE = {"vent": 90.0, "door": None}      # None = stale 판정 안 함

# ── 경보 (CONTRACT 5절) ──
EPISODE_MERGE_S = 60.0       # 구간이 끝난 뒤 이 시간 안에 다시 만족하면 같은 구간
DOOR_OPEN_LONG_S = 120.0

# ── 명령 (CONTRACT 2절: 15초 안에 응답) ──
ACK_FIRST_WAIT_S = 5.0       # 1차 ack 대기. 그 사이 state 로 확인되면 state_confirmed
CMD_TOTAL_WAIT_S = 12.0      # 전체 대기 한도 (15초 계약에 3초 여유)
IDEMPOTENCY_TTL_S = 600.0    # 같은 Idempotency-Key 를 기억하는 시간 (10분)

KNOWN_TYPES = ("env", "co2", "occupancy", "door", "power", "imu", "vent")
