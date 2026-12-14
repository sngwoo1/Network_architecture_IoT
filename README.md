# 스마트 캠퍼스 IoT 서비스 (네트워크구조및설계 기말 프로젝트)

센서 시뮬레이터(sensor-sim v1.3) → MQTT 브로커(Mosquitto) → FastAPI 앱 → SQLite → 브라우저 대시보드.
토픽 prefix: `inu/sa145`

## 실행

```bash
docker compose up -d --build
```

- 대시보드: http://localhost:8000 (viewer / viewer-pass, manager / manager-pass)
- API 문서: http://localhost:8000/docs
- `.env` 없이도 뜬다 (compose 에 `${VAR:-기본값}`). 값을 바꾸려면 `cp .env.example .env` 후 수정
- 호스트에 여는 포트는 앱 8000 하나. 브로커 1883 은 내부 네트워크 전용

## 구성

| 서비스 | 역할 |
|---|---|
| `mosquitto` | 브로커. 익명 금지, 계정(sim·bridge·grader) + ACL. 계정 파일은 시작할 때 `mosquitto/entrypoint.sh` 가 만든다 |
| `sim` | 키트의 `sensor-sim` (수정 금지). 기기 구성은 `sim.yaml` |
| `app` | FastAPI + uvicorn. 웹 화면 · REST `/api/v1` · SSE `/api/v1/events` |

```
app/
├── main.py        라우트 (REST · SSE · 정적 파일)
├── auth.py        로그인 · JWT · 역할(viewer/manager)
├── bridge.py      MQTT 구독 → 검증 → 중복 제거 → 저장 → 경보 → SSE, 환기장치 명령
├── validation.py  입력 검증 (CONTRACT 4절)
├── state.py       기기 상태(online/stale/offline) · 경보 구간 판정
├── store.py       SQLite (쓰기 전용 스레드 + 묶음 커밋)
├── settings.py    환경 변수와 설계 수치 (stale 30/90초, 경보 병합 60초, ack 대기 5/12초 …)
└── static/        대시보드
    ├── index.html · style.css
    ├── app.js     로그인 · 실시간(SSE) · 방별 화면 · 경보 목록 · 환기장치 제어
    ├── erp.js     통합정보 (기기 현황 · 방별 집계 · 경보 이력 · 이벤트 기준)
    ├── detail.js  기기 카드 그래프 · 기기 상세 창
    └── login-bg.jpg · hwaebuli.png   배경 사진 · 캐릭터 (출처: 인천대학교)
```

## 자가 채점

```bash
python3 <키트>/grader/grade.py . --sim-dir <키트>/sensor-sim
```

결과: `grade-report/report.md`
