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

## 2026-12-13 #11 — 프로젝트 정리 PDF 작성
- 사용자용 설명서 `~/network_fianl_project/프로젝트_정리.pdf` (7쪽) 생성. 저장소 밖에 두어 커밋 대상 아님.
- 내용: 프로젝트 개요·구조도, 용어, CONTRACT 요약, 만든 파일과 처리 흐름, 채점 결과, 남은 일, 면담 예상 질문.
- 만드는 방법: HTML로 작성 → Windows Edge headless로 PDF 출력 (Docker Desktop 꺼져 있고 reportlab 설치 불가).

## 2026-12-13 #12 — 교안 Troubleshooting 대조 점검 (코드 변경 없음)
- ppt/ 교안 W2·W3·W5·W6·W7의 Troubleshooting·Common Failure Modes 슬라이드를 뽑아 프로젝트와 대조.
- 발견: SSE `?token=` JWT가 uvicorn 접근 로그에 그대로 남음 (W7 SSE 함정 ③ "URL 토큰은 로그 유출 주의"). 수정은 사용자 결정 대기.
- 참고 수준: SSE `id:` 이어받기 없음, HTTP/1.1 탭 6개 제한, 재시작 시 JWT 키 재생성으로 재로그인 필요(설계 의도).
- [AI_LOG 후보] 토큰 로그 노출은 AI가 작성한 코드의 실제 결함.

## 2026-12-13 #13 — 로그인해도 화면이 안 바뀌는 버그 수정
- 증상(사용자 발견): 로그인 버튼을 눌러도 로그인 화면이 그대로 남음. 오류 문구도 없음.
- 관찰: 서버 로그에서 `POST /auth/login` 200, 이후 devices·readings·events 요청도 모두 200 → 인증이 아니라 화면 문제.
- 원인: `style.css`의 `.login { display: grid }`가 `hidden` 속성의 기본 `display: none`을 덮어씀. 대시보드는 로그인 화면(높이 100vh) 아래쪽에 그려지고 있었음.
- 수정: `app/static/style.css`에 `[hidden] { display: none !important; }` 추가 후 app 이미지 재빌드.
- 확인: 로그인 성공 직후의 DOM 상태를 재현해 수정 전후 화면 비교. 실제 브라우저 확인은 사용자 몫.
- 놓친 이유: 공개 채점기와 이전 테스트는 API만 확인하고 화면은 열어 보지 않음.
- [AI_LOG 후보] AI가 작성한 화면 코드의 결함을 사용자가 실행해 보고 발견.

## 2026-12-13 #14 — 할 일 정리 PDF 작성
- `~/network_fianl_project/할일_정리.pdf` (4쪽) 생성. 저장소 밖이라 커밋 대상 아님. 코드 변경 없음.
- 안내서 PDF 원문을 일회용 컨테이너에서 텍스트로 뽑아 제출물·캡처 8장·설계 문서 기준·감점 조건과 대조.
- 캡처용 명령 확인: spike → env-01 과열 경보, silent → co2-01 stale, drop → env-03 offline, 익명 접속 거부 모두 정상. 끝난 뒤 고장 해제.
- 남은 문제: 캡처 7번의 `Denied PUBLISH`는 현재 log_type 설정에서 로그에 안 보임 (수정 전).

## 2026-12-13 #15 — 코드 단계별 검증 절차 문서 작성, 결함 1건 추가 발견
- `~/network_fianl_project/코드_검증_절차.pdf` (6쪽) 생성. 저장소 밖이라 커밋 대상 아님. 코드 변경 없음.
- 메시지 흐름 순서로 0~11단계. 단계마다 읽을 함수, 스스로 답할 질문, 실행 명령, 통과 기준.
- 1~10단계 명령은 별도 임시 스택(포트 8001)에서 시험 후 삭제. 11단계(채점기)는 이번에 실행하지 않음.
- 발견(수정 전): 시뮬레이터가 재시작하면 seq 가 1부터 다시 시작 → 기존 (device_id, seq) 와 겹쳐 새 데이터가 저장되지 않음.
  - 근거: 사용자 스택에서 stored 14432 / db_ignored 14432, 최근 5분 저장 0건. 임시 스택에서 `restart sim` 으로 재현.
  - 채점기는 빈 DB 로 시작해 드러나지 않음. 임시 조치는 `docker compose down -v`.
- 확인(수정 전): SSE 토큰이 app 로그에 남는 문제(#12)를 실제 로그에서 확인.
- [AI_LOG 후보] 재시작 시 저장 누락은 AI가 작성한 코드의 결함.

## 2026-12-14 #16 — 중요: seq 규칙과 재시작 시 저장 누락의 원인 정리 (코드 변경 없음)
- store.py 검토 중 사용자가 seq 규칙을 질문 → 중요 사항으로 기록 요청.
- seq 는 시뮬레이터가 **기기마다 따로 1부터 1씩** 붙인다. 앱은 받은 값을 그대로 쓴다.
  - 근거: `sensor-sim/simulator/device.py` 66행 `self.seq = 0`, 248행 `self.seq += 1`. 키트 README "기기별 1부터 증가하는 번호 (누락·중복 감지)".
- 기기끼리 번호가 겹치므로 중복 판정과 DB 기본 키는 seq 하나가 아니라 `(device_id, seq)` 묶음이다.
- seq 는 시뮬레이터 메모리에만 있어 재시작하면 1로 돌아간다 → #15 결함의 원인.
  - 예: DB 에 1~500번이 있으면, 재시작 후 1~500번은 중복으로 처리돼 저장되지 않고 501번부터 다시 저장된다.
- 상태: **미수정**. 검증 10단계에서 `restart sim` 으로 재현한 뒤 수정 방법을 정한다. 임시 조치는 `docker compose down -v` (DB 도 비워짐).

## 2026-12-14 #17 — 브로커 재시작 중 메시지 누락 측정 (코드 변경 없음)
- 사용자 질문(브로커를 껐다 켠 동안 누락될 수 있나)에 답하려고, 검증 2단계의 브로커 재시작 구간을 DB 의 빠진 seq 로 확인. 조회만 함.
- 앱 로그: 00:50:19 연결 끊김 → 00:50:20 재접속·구독 완료 (약 1초).
- 결과: imu-01 5202~5207 **6건**, power-01 522 **1건** 누락. 나머지 10개 기기는 이 구간 누락 0건.
  - 누락 수는 끊긴 시간과 기기의 전송 주기에 따라 달라진다. imu-01 전체로는 약 20,825건 중 6건(약 0.03%).
- 원인: QoS 0 기기(env, co2, occupancy, power, imu)는 끊긴 동안 보낸 메시지를 다시 보내지 않는다.
  - QoS 1 기기(door, vent)는 재접속 후 재전송한다. 단, 앱이 `clean_session=True` 라서 기기가 앱보다 먼저 재접속하면 QoS 1 도 놓칠 수 있다(코드로 본 가능성, 이번에는 발생하지 않음).
- 판단: QoS 는 시뮬레이터가 정한 값이라 앱에서 되살릴 수 없다. 앱의 역할인 재접속 후 재구독은 정상 → 수정 없음.
- 참고: env-02 410~415 (01:06:56 부터 약 35초) 6건 공백은 브로커 끊김과 무관. `invalid` 도 6건이라 malformed 시험의 결과로 추정(미확인).
- 설계 문서 "신뢰성 설계" 에 쓸 수 있는 측정값.

## 2026-12-14 #18 — 환기장치(vent)를 켜고 끄는 조건 확인 (코드 변경 없음)
- 사용자 질문(언제 꺼지나, 끄지 말라는 명세가 있나)에 답하려고 명세·시뮬레이터·앱 코드·DB 를 조회만 함.
- 명세: 끄지 말라는 내용 없음. CONTRACT.md 97행이 `{"action": "on" | "off"}` 로 정해 끄기도 필수 기능.
  - 켜고 끄는 시점, 자동 종료, CO2 기준 자동 제어는 명세에 없음. 키트 README 의 "CO2 기반 자동 환기" 는 아이디어 예시이고 채점 항목이 아님.
- 동작: manager 가 화면에서 보낸 `off` 명령으로만 꺼진다. 앱과 시뮬레이터 모두 자동으로 끄는 코드 없음.
  - 예외: 시뮬레이터를 재시작하면 초기값 off 로 돌아간다(상태가 메모리에만 있음).
- DB 기록: 01:13:32 on → 02:08:34 off → 02:08:35 on → 02:10:46 off. `off` 를 보낼 때까지 약 55분간 on 유지. 저장된 명령 8건 모두 acked.
- 판단: 지금의 수동 제어 방식으로 명세를 만족 → 수정 없음.

## 2026-12-14 #19 — 실행 화면 캡처용 한글 문서 틀 작성 (코드 변경 없음)
- `~/network_fianl_project/실행화면_캡처_부록.hwp` (8쪽) 생성. 저장소 밖이라 커밋 대상 아님.
- 가이드 18쪽의 캡처 8종에 맞춰 붙여넣을 칸 12개(5번 2장, 6번 3장, 7번 2장)와 설명 칸을 만듦. 이름·설명·캡처는 비워 둠.
- 마지막 쪽은 촬영 명령 안내. 제출 전에 삭제해야 함.
- 남은 일: 7-2(Denied PUBLISH)는 지금 브로커 로그 설정으로는 보이지 않아 mosquitto.conf 변경이 필요(미변경).
- 정정: WSL 폴더(`\\wsl.localhost\...`)에서 열면 한글이 텍스트 파일로 잘못 인식해 깨져 보임(재현함). 윈도우 `C:\Users\ssaby.USER\Downloads\실행화면_캡처_부록.hwp` 에 복사본을 두고 이것을 작업본으로 사용.

## 2026-12-14 #20 — 웹 디자인 변경 (사용자 요청)
- 요청: 학교 LMS 로그인 페이지(lms.inu.ac.kr)와 비슷하게. 참고한 것은 배치와 색(전체 화면 배경, 가운데 반투명 카드, 환영 문구, 남색 버튼).
- 학교 로고와 배경 사진은 쓰지 않음(저작권, 실제 학교 로그인으로 오해할 위험). 배경은 직접 그린 그림.
- `app/static/index.html`: 로그인 영역 구조 변경. 입력칸·버튼 id 는 그대로.
- `app/static/style.css`: 로그인 화면, 대시보드 색·머리띠·카드 모양 변경. 좁은 화면 대응.
- `app/static/campus.svg`: 새 파일(배경 그림). `app.js` 와 서버 코드는 변경 없음.
- 확인: 임시 스택(포트 8001, 시험 후 삭제)에서 로그인 실패 문구, manager 로그인, 환기 명령 acked, viewer 버튼 없음, 가로 390px 화면 확인.
- 미확인: 변경 후 공개 채점기는 다시 돌리지 않음(화면 파일만 바뀌어 API 는 그대로).

## 2026-12-14 #21 — 로그인 배경을 학교 LMS 사진으로 교체 (사용자 요청)
- 사용자가 직접 그린 배경 대신 LMS 로그인 페이지의 사진을 그대로 쓰기로 결정.
- `app/static/login-bg.jpg` 추가. 출처: lms.inu.ac.kr 로그인 페이지 배경(loginpage-2.jpg), 가로 1920px 로 축소. 저작권은 인천대학교에 있음.
- `app/static/campus.svg`(#20 에서 만든 그림) 삭제, `style.css` 의 배경 경로 변경. 학교 로고는 계속 쓰지 않음.
- 외부 주소를 링크하지 않고 파일로 넣어, 인터넷 없이 새로 clone 해도 보임.

## 2026-12-14 #22 — 방 선택 상단 바 추가 (사용자 요청)
- 머리띠 아래에 `전체 · 방 이름들` 탭 추가. 탭을 누르면 그 방의 기기만 보임. 경보 목록은 항상 모든 방의 것을 보여 줌.
- 방 이름은 하드코딩하지 않음. 서버의 기기 목록(`/api/v1/devices`)에 있는 room 값으로 탭을 만듦 → 방 추가·이름 변경에 자동 대응.
- `app.js`(`renderTabs`, `state.room`), `index.html`(`#room-tabs`), `style.css`(`.topbar`, `.tabs`) 변경. 서버 코드 변경 없음.
- 확인(임시 스택, 시험 후 삭제): 방 3개 탭 생성, studio 선택 시 기기 5개만 표시, 방 20개를 더한 경우(탭 24개, 가로 스크롤), 고른 방의 이름이 바뀌면 전체로 복귀, 가로 390px.
- 공개 채점기는 다시 돌리지 않음.

## 2026-12-14 #23 — 통합정보(ERP 형식) 화면 추가 (사용자 요청)
- 상단 바에 `통합정보` 탭 추가. 왼쪽 메뉴 3개: 기기 현황, 방별 집계(합계·평균 줄), 경보 이력.
- 위쪽 요약 숫자 6개, 조회 조건(방·종류·상태·검색어), 열 제목 눌러 정렬, CSV 내려받기(엑셀용 UTF-8 BOM, 수식 실행 방지).
- `app/static/erp.js` 새 파일, `index.html`·`app.js`·`style.css` 변경. 서버 코드와 API 변경 없음(이미 받아 둔 데이터만 사용).
- 방 이름은 하드코딩하지 않음. 표는 최대 1초에 한 번만 다시 그림(burst 대비).
- 한계: 경보 이력은 `/alerts` 가 주는 최근 1000건과 접속 후 새로 생긴 경보까지. 조회 전용이며 환기장치 제어는 기존 대시보드에서 함.
- 확인(임시 스택, 시험 후 삭제): silent → 수신 지연, drop → 연결 끊김, 조건 조회·정렬·초기화·CSV, 가로 390px, 자바스크립트 오류 0건.
- 공개 채점기는 다시 돌리지 않음.

## 2026-12-14 #24 — 이벤트 발생 조건을 화면에 표시 (사용자 요청)
- 통합정보에 `이벤트 기준` 메뉴 추가: 경보 6종과 상태 2종(수신 지연, 연결 끊김)의 발생 조건, 끝나는 조건, 발생 현황.
- 대시보드 기기 카드에 `경보 조건: …` 한 줄 추가(환기장치는 경보가 없어 표시하지 않음).
- `erp.js`(`EVENTS`, `CARD_RULE`), `index.html`, `app.js`, `style.css` 변경. 서버 코드와 API 변경 없음.
- 주의: 화면의 기준값은 안내용 문구. 실제 판정은 `state.py`·`settings.py` 이므로 기준을 바꾸면 `erp.js` 도 함께 고쳐야 함.
- 확인(임시 스택, 시험 후 삭제): 표 8줄, 카드 11개에 조건 표시(vent 제외), 가로 390px, 자바스크립트 오류 0건. 발생 현황의 건수·최근 시각 계산은 예시 데이터로 확인(시험 중 실제 경보는 없었음).
- 공개 채점기는 다시 돌리지 않음.

## 2026-12-14 #25 — 기기 증가 시험, 재시작 시 저장 누락은 미수정으로 결정, AI_LOG.md 작성
- 시험(임시 스택, 시험 후 삭제): 웹을 켜 둔 채 방 3개·12대 → 방 20개·120대 → 방 20개·339대로 늘림. 새로고침 없이 탭과 카드가 추가되고 자바스크립트 오류 0건.
  - 초당 프레임 60 → 59 → 23, SSE 전달 지연 중간값 1ms → 1ms → 32ms. 339대에서 마지막 30초 저장 7,508건, 빠진 seq 0건.
  - 350대로 설정했으나 vent 11대는 시뮬레이터가 접속시키지 못함(파일 디스크립터가 1,024개를 넘음. 시뮬레이터의 연결 한계로 추정).
- 한계: 새로운 종류의 센서는 코드 수정 필요. 없앤 기기는 앱 재시작 전까지 offline 으로 남음. 새로 추가된 imu 는 새로고침 전까지 값이 "-" 로 보임.
- #15·#16 의 결함(시뮬레이터 재시작 시 저장 누락): 수정안을 검토한 뒤 사용자가 **고치지 않기로 결정**. 임시 조치는 `docker compose down -v`.
- `AI_LOG.md` 새로 작성, 1번 항목으로 위 결함 기록. 코드 변경 없음.

## 2026-12-14 #26 — AI_LOG.md 에 로그인 버그(#13) 추가 (사용자 요청)
- 2번 항목으로 추가. "AI 결과가 틀려 고친 사례" 1건째. 코드 변경 없음.

## 2026-12-14 #27 — SSE 토큰이 접근 로그에 남는 문제 수정 (#12), AI_LOG.md 5건 작성
- 사용자 승인 후 `app/main.py` 에 로그 필터 `HideToken` 추가. `uvicorn.access` 로그의 `token=` 값을 `***` 로 바꾼다. API 동작 변경 없음.
- 확인(임시 스택, 시험 후 삭제): 정상·잘못된 토큰 모두 가려짐, 로그에 실제 토큰 0건, 로그 줄은 유지.
- 공개 채점기 재실행: **70.0 / 70** (저장률 3902/3902, 중복 0, 경보 구간 8개 모두 탐지). 화면 변경(#20~#24)과 이번 수정을 모두 포함한 코드.
  - 쓰던 스택을 끄지 않으려고 복사본의 포트만 8001 로 바꿔 실행. 저장소의 compose.yaml·grading.json 은 그대로.
- `AI_LOG.md`: 3번(이번 수정), 4번(브로커 재시작 측정 #17), 5번(방·기기 증가 시험 #25) 추가 → 총 5건, 고친 사례 2건.
- 쓰던 스택에는 아직 반영하지 않음.
