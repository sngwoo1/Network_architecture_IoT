"""로그인 → JWT 발급, 요청마다 검증, 역할(viewer·manager) 확인."""
import hmac
import time

import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

import settings

# auto_error=False: 헤더가 없을 때 FastAPI 기본값(403)이 아니라 계약대로 401 을 직접 돌려주기 위해
bearer = HTTPBearer(auto_error=False)


def authenticate(username: str, password: str):
    u = settings.USERS.get(username)
    # 비교 시간으로 비밀번호를 추측하지 못하게 상수 시간 비교
    if not u or not hmac.compare_digest(u["password"].encode(), password.encode()):
        return None
    return {"username": username, "role": u["role"]}


def issue_token(user: dict) -> str:
    now = int(time.time())
    payload = {"sub": user["username"], "role": user["role"], "iat": now, "exp": now + settings.JWT_TTL_S}
    return jwt.encode(payload, settings.JWT_SECRET, algorithm="HS256")


def decode_token(token: str) -> dict:
    try:
        p = jwt.decode(token, settings.JWT_SECRET, algorithms=["HS256"])   # 알고리즘 고정 (alg=none 거부)
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="invalid or expired token")
    if p.get("role") not in ("viewer", "manager"):
        raise HTTPException(status_code=401, detail="invalid token")
    return {"username": p.get("sub"), "role": p["role"]}


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer)) -> dict:
    if cred is None or not cred.credentials:
        raise HTTPException(status_code=401, detail="missing token", headers={"WWW-Authenticate": "Bearer"})
    return decode_token(cred.credentials)


def require_manager(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "manager":
        raise HTTPException(status_code=403, detail="manager only")
    return user
