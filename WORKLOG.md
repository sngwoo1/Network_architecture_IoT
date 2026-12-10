# 작업 로그 (Claude 작업 누적 기록)

Claude가 만들거나 수정한 파일, 실행한 명령, 그 이유를 시간순으로 쌓는다.
최신 항목이 아래에 붙는다.

- 각 항목: 날짜 · 무엇을 했나 · 바뀐 파일 · 이유/근거 · 확인 결과
- AI가 틀린 코드를 만들어 고친 경우 `[AI_LOG 후보]` 표시 → 나중에 `AI_LOG.md`(제출물)로 옮긴다

---

## 2026-12-09 #1 — 키트 파악 (읽기만, 수정 없음)
- 한 일: `network-final-kit/`의 README.md · CONTRACT.md · compose.template.yaml · grading.example.json · env.example · sensor-sim/sim.example.yaml 확인
- 바뀐 파일: 없음
- 확인 결과:
  - 키트는 교수님 저장소 clone (origin = brightdaian/network-final-kit) → 여기에 작업·push하지 않음. 본인 저장소를 따로 만든다
  - 환경: Docker 29.9.3, Python 3.14.4 (채점기 요구 3.10+ 충족)
  - 일정: 오늘 W15. 제출은 W16 공지일 23:59
- 남은 결정: 학번, 프로젝트 저장소 위치

## 2026-12-09 #2 — 작업 로그 파일 생성
- 한 일: 이 파일 생성
- 바뀐 파일: `/home/ssaby/network_fianl_project/WORKLOG.md` (신규)
- 이유: Claude가 한 작업을 누적해서 추적하기 위해

## 2026-12-09 #3 — 맛보기 스택 기동 확인 (사용자가 실행, Claude는 로그 확인만)
- 한 일: `sensor-sim/`에서 `docker compose -f compose.example.yaml up --build` (사용자 실행) → Claude가 `ps`·`logs sim`으로 확인
- 바뀐 파일: 없음 (사용자가 sensor-sim/sim.yaml, compose.example.yaml 의 학번을 202202323 으로 변경)
- 확인 결과:
  - prefix = **inu/sa145** (학번 고정값, 채점 때도 같음 → ACL·구독 토픽에 사용)
  - 방(개발용, 채점 때 바뀜 → 코드에 적지 않음): r611(정원 22), r203(정원 44), studio(정원 46)
  - 기기 12대: env×3, co2×2, occupancy×2, door×1, power×2, imu×1, vent×1 → 최소 조건 충족 (처음에 13대로 잘못 셌던 것을 #8 에서 정정)
  - vent-01 cmd: inu/sa145/studio/vent/vent-01/cmd, ack: …/ack
  - 12대 모두 브로커 접속 성공 (client_id 형식: sa145-<device_id>)

## 2026-12-09 #4 — 프로젝트 저장소 생성 · 키트 파일 복사
- 결정(사용자): 저장소 = `~/network_fianl_project/smart-campus`, DB = SQLite
- 한 일: `git init` (커밋은 아직 안 함). 키트에서 복사:
  - `.gitattributes`(먼저) · `.gitignore` · `.env.example` · `compose.yaml`(template) · `grading.json`
  - `sensor-sim/` 그대로 복사 (sim.yaml 만 빼고) → 루트에 `sim.yaml` (학번 202202323)
  - `mosquitto/` ← secure/ 의 mosquitto.conf · entrypoint.sh, `acl` ← acl.example 의 inu/s7a68 → inu/sa145 치환
  - `WORKLOG.md` 를 상위 폴더에서 저장소 안으로 이동
- 바뀐 파일: grading.json(student_id 202202323), .gitignore(*.db 추가)

## 2026-12-09 #5 — compose.yaml 작성
- 바뀐 파일: `compose.yaml`
- 내용: 학번 202202323, app 에 TOPIC_PREFIX=inu/sa145 · MQTT_HOST=mosquitto · DB_PATH=/data/campus.db, 공개 포트는 app 8000 만
- 이유: CONTRACT 0절(서비스명 고정, 포트 하나, ${VAR:-기본값}, JWT_SECRET 기본값 없음)

## 2026-12-09 #6 — FastAPI 앱 구현
- 새 파일: `app/` Dockerfile · requirements.txt · .dockerignore · settings.py · validation.py · store.py · state.py · bridge.py · auth.py · main.py · static/(index.html · app.js · style.css)
- 설계 요점 (설계 문서 2절 재료):
  - 스레드: paho loop_start → on_message 에서 수신 시각 찍고 `loop.call_soon_threadsafe` 로 asyncio 큐 → 이벤트 루프에서 처리
  - 구독: on_connect 안에서 `prefix/+/+/+`, `…/status`, `+/vent/+/ack` (재접속마다 재구독), client_id 는 app-bridge-<랜덤>
  - 검증: validation.py (4절 범위). 깨진 메시지는 저장·경보·SSE 제외, 개수만 셈
  - 중복: 메모리 seq 집합(기기당 최근 20000) + DB 기본키 (device_id, seq) INSERT OR IGNORE
  - 저장: SQLite WAL, 쓰기 전용 스레드가 큐에서 최대 5000건씩 한 트랜잭션
  - stale: 기준시각 = max(마지막 데이터, 마지막 online 수신, 앱이 기기를 안 시각). env 등 30초, vent 90초, door 없음
  - 경보: (기기, 종류)별 구간. 불만족 메시지로 종료, 60초 안 재발은 같은 구간, door 는 open 후 120초(1초 tick)
  - 명령: ack 5초 대기 → 그 사이 state 로 확인되면 state_confirmed → 아니면 같은 cmd_id 재전송 후 최대 12초 → failed.
    Idempotency-Key 10분 동안 같은 작업 결과 반환(MQTT 재발행 없음)
  - 인증: HTTPBearer(auto_error=False) → 토큰 없으면 401 (FastAPI 기본은 403 이라 바꿈). SSE 는 ?token=
  - 화면: SSE 수신 → requestAnimationFrame 에서 한 번만 그리기 (burst 대비), viewer 는 제어 버튼 없음
  - 앱 코드에 `grader`·`simctl` 단어를 쓰지 않음 (채점기 코드 흔적 검사 대상)

## 2026-12-09 #7 — 다른 스택 중지 · 동작 확인
- 사용자 승인으로 `first-project-*` 컨테이너 3개 docker stop (호스트 8000 충돌). 맛보기 sensor-sim 스택 down
- 확인 결과 (수동 테스트):
  - health 200, 로그인 2역할, 잘못된 비번 401, 토큰 없음/위조 401, viewer 명령 403, action 오류 422, vent 아님 422, 없는 기기 404
  - readings limit=2 → next 커서로 다음 페이지 이어짐, SSE ?token= 수신, 토큰 없는 SSE 401
  - 같은 Idempotency-Key 재요청 → 같은 cmd_id
  - no-ack → 5.0초에 state_confirmed(off), slow-ack 12초 → 5.0초에 state_confirmed(on)
  - drop → offline, 해제 후 online 복귀. dup 15초 → 중복 5건 걸러짐, DB 에 seq 중복 없음
  - 익명 MQTT → "not authorised", grader 계정 읽기 OK, bridge 가 센서 토픽 발행 → 구독자에게 전달 안 됨(ACL)
  - 참고: mosquitto 2 는 "Denied PUBLISH" 를 debug 레벨로 찍어서 현재 log_type 설정에서는 로그에 안 보임
- 저장소에 README.md 작성

## 2026-12-09 #8 — 공개 채점기 1차 실행: 70.0 / 70
- 명령: `python3 ../network-final-kit/grader/grade.py . --sim-dir ../network-final-kit/sensor-sim` (약 8분)
- 결과: `grade-report/report.md` — 기동·계약 15, 데이터 품질 15, 상태 판정 10, 경보 15, 제어 10, 보안 5
  - 저장률 100% (3902/3902), 중복 0, 깨진 메시지 저장 0
  - offline 1초, 복귀 1초, stale 26초 (silent 주입 시각부터 측정. 마지막 데이터 기준으로는 30초)
  - 경보 구간 8개 모두 탐지, 지연 0.2~1.9초, 오경보·중복 0
  - 명령: 정상 0.0초 acked, no-ack·slow-ack 모두 5.0초 state_confirmed, 재전송 cmd 1개
  - SSE 지연 p95 0.00초
- 정정: #3 에서 기기 수를 13대로 적었으나 실제 12대 (채점기 "12/12대")
- 비고: 공개판 결과. 비공개판은 고장 순서·강도·방 이름이 바뀐다

## 2026-12-09 #9 — 스택 재기동
- 채점기의 `down -v`로 내려간 스택을 `docker compose up -d --build`로 다시 띄움. health ok.

## 2026-12-10 #10 — Git 첫 커밋
- 저장소 로컬 git 설정: user.name=ssaby, user.email=사용자 지정 이메일 (전역 설정은 건드리지 않음).
- 기본 브랜치 이름 master → main.
- .env·grade-report/·DB 파일은 .gitignore로 제외한 상태로 전체 파일 첫 커밋.
