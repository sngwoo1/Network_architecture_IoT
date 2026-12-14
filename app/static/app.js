// 스마트 캠퍼스 대시보드 — 같은 origin 의 /api/v1 만 사용 (브라우저는 브로커에 직접 붙지 않는다)
"use strict";

const API = "/api/v1";
const HIST = 60;                       // 기기별로 그래프에 남길 점 개수
const state = {
  token: sessionStorage.getItem("token"),
  role: sessionStorage.getItem("role"),
  devices: new Map(),                  // device_id → {device_id,type,room,status,last_seen}
  latest: new Map(),                   // device_id → data
  hist: new Map(),                     // device_id → [number]
  alerts: [],
  alertingDevs: new Set(),
  room: null,                          // 상단 바에서 고른 방 (null = 전체)
  erp: false,                          // 통합정보 화면을 보고 있는가 (erp.js)
  es: null,
  dirty: true,
};
const $ = (id) => document.getElementById(id);

// ── 공통 ──
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (opts.body) headers["Content-Type"] = "application/json";
  const r = await fetch(API + path, { ...opts, headers });
  if (r.status === 401) { logout(); throw new Error("401"); }
  const js = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(js?.detail || r.status), { status: r.status });
  return js;
}
const fmtTime = (ms) => ms ? new Date(ms).toLocaleTimeString("ko-KR", { hour12: false }) : "-";
function el(tag, cls, text) {           // textContent 만 쓴다 (MQTT 로 온 문자열을 HTML 로 해석하지 않음)
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// 종류별로 화면에 보일 값과 그래프로 그릴 숫자
const VIEW = {
  env: (d) => [`${d.temperature}°C · ${d.humidity}%`, d.temperature],
  co2: (d) => [`${d.co2} ppm`, d.co2],
  occupancy: (d) => [`${d.count} / ${d.capacity}명`, d.count],
  door: (d) => [d.state === "open" ? "열림" : "닫힘", d.state === "open" ? 1 : 0],
  power: (d) => [`${d.power} W`, d.power],
  vent: (d) => [`${d.state === "on" ? "켜짐" : "꺼짐"} · ${d.power} W`, d.power],
  imu: () => ["가속도 센서", null],
};

// ── 로그인 ──
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  try {
    const r = await fetch(API + "/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: $("username").value, password: $("password").value }),
    });
    if (!r.ok) { $("login-error").textContent = "아이디 또는 비밀번호가 틀렸습니다"; return; }
    const js = await r.json();
    state.token = js.access_token; state.role = js.role;
    sessionStorage.setItem("token", js.access_token); sessionStorage.setItem("role", js.role);
    start();
  } catch { $("login-error").textContent = "서버에 연결할 수 없습니다"; }
});
$("logout").addEventListener("click", logout);
function logout() {
  sessionStorage.clear();
  state.token = null;
  if (state.es) state.es.close();
  location.reload();
}

// ── 시작 ──
async function start() {
  $("login-view").hidden = true;
  $("app-view").hidden = false;
  $("who").textContent = `${state.role} 로그인`;
  await Promise.all([loadInfo(), loadDevices(), loadAlerts()]);
  const latest = await api("/devices/latest");
  for (const [id, d] of Object.entries(latest)) if (d) state.latest.set(id, d);
  await loadHistory();
  connectSSE();
  setInterval(loadDevices, 5000);       // last_seen · 상태 보정 (SSE 가 주 경로)
  setInterval(loadInfo, 5000);
  setInterval(() => { $("clock").textContent = new Date().toLocaleString("ko-KR", { hour12: false }); }, 1000);
  requestAnimationFrame(renderLoop);
}

async function loadInfo() {
  const i = await api("/info");
  $("prefix").textContent = i.prefix; $("sid").textContent = i.student_id;
  $("mqtt").textContent = i.mqtt_connected ? "연결됨" : "끊김";
  $("mqtt").className = "pill " + (i.mqtt_connected ? "ok" : "bad");
  const s = i.stats;
  $("stats").textContent = `수신 ${s.received} · 저장 ${s.stored} · 깨진 메시지 ${s.invalid} · 중복 ${s.duplicate}`;
}
async function loadDevices() {
  for (const d of await api("/devices")) state.devices.set(d.device_id, d);
  state.dirty = true;
}
async function loadAlerts() {
  state.alerts = (await api("/alerts")).items;
  state.dirty = true;
}
async function loadHistory() {           // 최근 5분 값으로 그래프 채우기
  const from = Date.now() - 5 * 60 * 1000;
  await Promise.all([...state.devices.values()].filter((d) => d.type !== "imu").map(async (d) => {
    const r = await api(`/readings?device_id=${encodeURIComponent(d.device_id)}&from=${from}&limit=10000`);
    const pts = r.items.map((i) => VIEW[d.type]?.(i.data)[1]).filter((v) => typeof v === "number");
    state.hist.set(d.device_id, pts.slice(-HIST));
  }));
}

// ── 실시간 (SSE) ──
function connectSSE() {
  const es = new EventSource(`${API}/events?token=${encodeURIComponent(state.token)}`);
  state.es = es;
  es.onopen = () => { $("sse").textContent = "연결됨"; $("sse").className = "pill ok"; };
  es.onerror = () => { $("sse").textContent = "재연결 중"; $("sse").className = "pill bad"; };
  es.addEventListener("reading", (e) => {
    const r = JSON.parse(e.data);
    state.latest.set(r.device_id, r.data);
    const v = VIEW[r.type]?.(r.data)[1];
    if (typeof v === "number") {
      const h = state.hist.get(r.device_id) || [];
      h.push(v); if (h.length > HIST) h.shift();
      state.hist.set(r.device_id, h);
    }
    const d = state.devices.get(r.device_id);
    if (d) { d.last_seen = r.received_at; d.room = r.room; if (d.status === "stale") d.status = "online"; }
    else loadDevices();
    state.dirty = true;                  // 그리기는 다음 프레임에 한 번만 (burst 때 화면이 멈추지 않게)
  });
  es.addEventListener("status", (e) => {
    const s = JSON.parse(e.data);
    const d = state.devices.get(s.device_id);
    if (d) { d.status = s.status; state.dirty = true; }
  });
  es.addEventListener("alert", (e) => {
    state.alerts.unshift(JSON.parse(e.data));
    state.dirty = true;
  });
}

// ── 그리기 ──
function renderLoop() {
  if (state.dirty) { state.dirty = false; render(); }
  requestAnimationFrame(renderLoop);
}

function sparkline(points) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 30"); svg.setAttribute("preserveAspectRatio", "none");
  if (points.length > 1) {
    const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1;
    const pl = document.createElementNS(NS, "polyline");
    pl.setAttribute("points", points.map((v, i) =>
      `${(i / (points.length - 1)) * 100},${28 - ((v - lo) / span) * 26}`).join(" "));
    svg.appendChild(pl);
  }
  return svg;
}

function render() {
  // 진행 중 경보 표시: 최근 2분 안에 생긴 경보의 기기
  const recent = Date.now() - 120000;
  state.alertingDevs = new Set(state.alerts.filter((a) => a.created_at > recent).map((a) => a.device_id));

  const byRoom = new Map();
  for (const d of state.devices.values()) {
    if (!byRoom.has(d.room)) byRoom.set(d.room, []);
    byRoom.get(d.room).push(d);
  }
  const rooms = [...byRoom.keys()].sort();
  if (state.room !== null && !byRoom.has(state.room)) state.room = null;   // 고른 방이 사라지면 전체로
  renderTabs(rooms);
  $("erp").hidden = !state.erp; $("dash").hidden = state.erp;
  if (state.erp) {                       // 표는 1초에 한 번까지만 다시 그린다 (burst 대비)
    if (Date.now() - erp.drawn >= 1000) renderErp(); else state.dirty = true;
    return;
  }
  const root = $("rooms");
  root.replaceChildren();
  for (const room of state.room === null ? rooms : [state.room]) {
    const box = el("div", "room");
    box.appendChild(el("h2", null, `방 ${room}`));
    const grid = el("div", "devs");
    for (const d of byRoom.get(room).sort((a, b) => a.device_id.localeCompare(b.device_id))) {
      grid.appendChild(deviceCard(d));
    }
    box.appendChild(grid);
    root.appendChild(box);
  }

  const ul = $("alerts");
  ul.replaceChildren();
  for (const a of state.alerts.slice(0, 50)) {
    const li = el("li");
    li.appendChild(el("div", null, `${a.type} · ${a.device_id} (${a.room})`));
    li.appendChild(el("div", null, a.message));
    li.appendChild(el("div", "t", `시작 ${fmtTime(a.started_at)} · 생성 ${fmtTime(a.created_at)}`));
    ul.appendChild(li);
  }
  $("alert-count").textContent = state.alerts.length;
}

// 상단 바: 방 이름을 코드에 적지 않고 기기 목록에서 만든다 → 방이 늘거나 이름이 바뀌어도 그대로 동작
let tabKey = "";
function renderTabs(rooms) {
  const key = JSON.stringify([rooms, state.room, state.erp]);
  if (key === tabKey) return;            // 바뀐 것이 없으면 다시 만들지 않는다 (클릭·포커스가 끊기지 않게)
  tabKey = key;
  const nav = $("room-tabs");
  const hadFocus = nav.contains(document.activeElement);
  nav.replaceChildren();
  const add = (label, on, pick, cls) => {
    const b = el("button", cls, label);
    if (on) b.setAttribute("aria-current", "true");
    b.addEventListener("click", () => { pick(); state.dirty = true; });
    nav.appendChild(b);
    if (on && hadFocus) b.focus();
  };
  add("통합정보", state.erp, () => { state.erp = true; erp.drawn = 0; }, "erp-tab");
  for (const room of [null, ...rooms]) {
    add(room === null ? "전체" : room, !state.erp && room === state.room, () => { state.erp = false; state.room = room; });
  }
}

function deviceCard(d) {
  const card = el("div", "dev" + (state.alertingDevs.has(d.device_id) ? " alerting" : ""));
  const top = el("div", "top");
  top.appendChild(el("span", "id", d.device_id));
  top.appendChild(el("span", `badge ${d.status}`, d.status));
  card.appendChild(top);
  const data = state.latest.get(d.device_id);
  card.appendChild(el("div", "val", data && VIEW[d.type] ? VIEW[d.type](data)[0] : "-"));
  if (d.type !== "imu") card.appendChild(sparkline(state.hist.get(d.device_id) || []));
  if (CARD_RULE[d.type]) card.appendChild(el("div", "rule", `경보 조건: ${CARD_RULE[d.type]}`));
  card.appendChild(el("div", "seen", `마지막 수신 ${fmtTime(d.last_seen)}`));
  if (d.type === "vent") card.appendChild(ventControls(d));
  return card;
}

const cmdResult = new Map();             // device_id → 마지막 명령 결과 문구
function ventControls(d) {
  const box = el("div", "ctl");
  if (state.role !== "manager") {        // viewer 에게는 버튼 자체를 보이지 않는다 (서버도 403 으로 막음)
    box.appendChild(el("span", "res", "제어 권한 없음 (viewer)"));
    return box;
  }
  for (const action of ["on", "off"]) {
    const b = el("button", null, action === "on" ? "켜기" : "끄기");
    b.addEventListener("click", () => sendCommand(d.device_id, action));
    box.appendChild(b);
  }
  box.appendChild(el("span", "res", cmdResult.get(d.device_id) || ""));
  return box;
}

async function sendCommand(id, action) {
  cmdResult.set(id, `${action} 전송 중…`); state.dirty = true;
  try {
    // 같은 클릭을 재시도할 때 중복 실행되지 않도록 요청마다 Idempotency-Key 를 붙인다
    const r = await api(`/devices/${encodeURIComponent(id)}/commands`, {
      method: "POST", body: JSON.stringify({ action }),
      // crypto.randomUUID 는 localhost·https 에서만 있다 → LAN IP 로 접속할 때를 위한 대체값
      headers: { "Idempotency-Key": crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` },
    });
    cmdResult.set(id, `${action} → ${r.result} (state=${r.state ?? "-"})`);
  } catch (e) {
    cmdResult.set(id, `실패: ${e.message}`);
  }
  state.dirty = true;
}

if (state.token) start().catch(() => logout());
