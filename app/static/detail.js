// 기기 카드의 그래프와, 카드를 눌렀을 때 뜨는 상세 창(큰 그래프 · 경보 이력)
"use strict";

// 그래프 값의 이름·단위·소수 자리·경보 기준. 기준선은 안내용이고 실제 판정은 서버 state.py 가 한다.
const METRIC = {
  env: { name: "온도", unit: "°C", digits: 1, limit: () => 30 },
  co2: { name: "CO2", unit: "ppm", digits: 0, limit: () => 2500 },
  occupancy: { name: "인원", unit: "명", digits: 0, limit: (d) => d?.capacity, over: true },   // 정원을 "넘으면" 경보
  door: { name: "문 상태", step: true, text: (v) => v ? "열림" : "닫힘" },
  power: { name: "전력", unit: "W", digits: 1, limit: () => 600 },
  vent: { name: "소비 전력", unit: "W", digits: 1 },
  imu: { name: "가속도 크기(최댓값)", unit: "g", digits: 2, limit: () => 2.5 },
};
const fmtVal = (type, v) => { const m = METRIC[type]; return m?.text ? m.text(v) : `${num(v, m?.digits ?? 1)}${m?.unit ?? ""}`; };
const graphValue = (type, data) => type === "imu"
  ? Math.max(...(data.samples || []).map((s) => Math.hypot(s[0], s[1], s[2]))) : VIEW[type]?.(data)[1];

const NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
// 화면에 그릴 점. 문처럼 바뀔 때만 오는 값은 다음 값까지 유지된 것으로 보고 계단으로 잇는다
function visible(points, from, to, step) {
  if (!step) return points.filter((p) => p.t >= from && p.t <= to);
  const before = points.filter((p) => p.t < from).pop();
  const pts = (before ? [{ t: from, v: before.v }] : []).concat(points.filter((p) => p.t >= from && p.t <= to));
  return pts.length ? [...pts, { t: to, v: pts[pts.length - 1].v }] : pts;
}
const pathOf = (pts, x, y, step) => pts.map((p, i) =>
  `${i ? (step ? `H${x(p.t).toFixed(1)}V` : `L${x(p.t).toFixed(1)},`) : `M${x(p.t).toFixed(1)},`}${y(p.v).toFixed(1)}`).join("");

// ── 카드 그래프: 모든 카드가 같은 최근 5분 구간을 보여 준다 ──
function cardChart(d) {
  const m = METRIC[d.type], now = Date.now(), from = now - CARD_MS;
  const box = el("div", "chart");
  const pts = visible(state.hist.get(d.device_id) || [], from, now, m?.step);
  if (!pts.length) { box.appendChild(el("div", "nodata", d.type === "imu" ? "누르면 가속도 그래프가 보입니다" : "최근 5분 데이터 없음")); return box; }
  const vs = pts.map((p) => p.v);
  let lo = m.step ? 0 : Math.min(...vs), hi = m.step ? 1 : Math.max(...vs);
  const flat = lo === hi;
  const ys = el("div", "ys");
  ys.append(...(flat ? [el("span", null, fmtVal(d.type, hi))] : [el("span", null, fmtVal(d.type, hi)), el("span", null, fmtVal(d.type, lo))]));
  if (flat) { lo -= 1; hi += 1; ys.classList.add("flat"); }
  const svg = svgEl("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" });
  const x = (t) => ((t - from) / CARD_MS) * 100, y = (v) => 94 - ((v - lo) / (hi - lo)) * 88;
  for (const g of [6, 50, 94]) svg.appendChild(svgEl("line", { x1: 0, x2: 100, y1: g, y2: g, class: "grid" }));
  svg.appendChild(svgEl("path", { d: pathOf(pts, x, y, m.step), class: "line" }));
  const xs = el("div", "xs"); xs.append(el("span", null, "5분 전"), el("span", null, "지금"));
  box.append(ys, svg, xs);
  return box;
}

// ── 상세 창 ──
const RANGES = [["10분", 10], ["1시간", 60]];
const detail = { id: null, min: 10, points: [], last: 0, loading: false, error: false, run: 0, hover: null, alertKey: "" };
const dlg = $("detail");

function openDetail(id) {
  detail.id = id; detail.min = 10;
  $("d-chart").replaceChildren();
  dlg.showModal(); dlg.scrollTop = 0;
  loadDetail();
}
async function loadDetail() {                     // 고른 구간을 처음부터 읽는다
  Object.assign(detail, { points: [], last: Date.now() - detail.min * 60000, error: false, hover: null, alertKey: "", loading: true });
  const run = ++detail.run;
  renderDetail();
  await moreDetail(run);
  if (run === detail.run) { detail.loading = false; renderDetail(); }
}
async function moreDetail(run) {                  // 마지막으로 읽은 시각 뒤의 값만 이어서 읽는다 (imu 도 같은 방법)
  const d = state.devices.get(detail.id);
  if (!d) return;
  const q = `/readings?device_id=${encodeURIComponent(d.device_id)}&from=${detail.last + 1}&limit=10000`;
  try {
    let cursor = null, pages = 0;
    const got = [];
    do {
      const r = await api(q + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""));
      got.push(...r.items); cursor = r.next;
    } while (cursor && ++pages < 5);
    if (run !== detail.run) return;               // 그 사이 다른 기기·구간을 골랐다
    for (const i of got) {
      const v = graphValue(d.type, i.data);
      if (Number.isFinite(v)) detail.points.push({ t: i.received_at, v });
      detail.last = Math.max(detail.last, i.received_at);
    }
    detail.points.sort((a, b) => a.t - b.t);
    detail.error = false;
  } catch { if (run === detail.run) detail.error = true; }
}

function renderDetail() {
  const d = state.devices.get(detail.id);
  if (!dlg.open || !d) return;
  const data = state.latest.get(d.device_id), m = METRIC[d.type];
  if ($("d-title").dataset.id !== d.device_id) {
    $("d-title").dataset.id = d.device_id; $("d-title").replaceChildren(typeIcon(d.type), deviceName(d));
  }
  $("d-sub").textContent = `방 ${d.room} · 마지막 수신 ${fmtDT(d.last_seen)}`;
  $("d-status").textContent = STATUS_BADGE[d.status] || d.status; $("d-status").className = `badge ${d.status}`;
  const last = detail.points[detail.points.length - 1];
  $("d-now").textContent = d.type === "imu" ? (last ? fmtVal("imu", last.v) : "-") : data && VIEW[d.type] ? VIEW[d.type](data)[0] : "-";
  $("d-metric").textContent = `${m?.name || "값"} 변화`;
  for (const b of $("d-range").children) {
    b.toggleAttribute("aria-current", Number(b.dataset.min) === detail.min);
    b.hidden = d.type === "imu" && Number(b.dataset.min) > 10;      // imu 는 초당 5건이라 10분까지만
  }
  drawDetail(d, m, data);
  renderDetailAlerts(d);
}

function niceTicks(lo, hi) {                      // 1·2·5 단위로 떨어지는 세로축 눈금
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((k) => k * mag >= raw) * mag;
  const out = [];
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) out.push(k * step);
  return out;
}
function drawDetail(d, m, data) {
  const box = $("d-chart"), W = box.clientWidth, H = 280, L = 62, R = 14, T = 26, B = 26;
  const to = Date.now(), from = to - detail.min * 60000;
  const pts = visible(detail.points, from, to, m?.step);
  if (!pts.length) {
    box.replaceChildren(el("div", "nodata", detail.loading ? "불러오는 중…" : detail.error ? "데이터를 불러오지 못했습니다" : `최근 ${detail.min}분 데이터 없음`));
    return;
  }
  const limit = m.limit?.(data), hasLimit = typeof limit === "number";
  const vs = pts.map((p) => p.v).concat(hasLimit ? [limit] : []);
  let lo = m.step ? 0 : vs.reduce((a, b) => Math.min(a, b)), hi = m.step ? 1 : vs.reduce((a, b) => Math.max(a, b));
  const pad = m.step ? 0.1 : (hi - lo) * 0.08 || 1;
  lo -= pad; hi += pad;
  const x = (t) => L + ((t - from) / (to - from)) * (W - L - R), y = (v) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
  const svg = svgEl("svg", { width: W, height: H, role: "img",
    "aria-label": `${d.device_id} ${m.name} 최근 ${detail.min}분, 마지막 값 ${fmtVal(d.type, pts[pts.length - 1].v)}` });
  for (const v of m.step ? [0, 1] : niceTicks(lo, hi)) {
    svg.append(svgEl("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }),
      svgEl("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, m.step ? m.text(v) : v.toLocaleString("ko-KR", { maximumFractionDigits: 2 })));
  }
  for (const i of W < 480 ? [0, 1] : [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    const t = from + (to - from) * i;
    svg.appendChild(svgEl("text", { x: x(t), y: H - 6, "text-anchor": i === 0 ? "start" : i === 1 ? "end" : "middle" },
      new Date(t).toLocaleTimeString("sv-SE").slice(0, 5)));
  }
  for (const a of state.alerts) if (a.device_id === d.device_id && a.started_at >= from && a.started_at <= to)
    svg.appendChild(svgEl("line", { x1: x(a.started_at), x2: x(a.started_at), y1: T, y2: H - B, class: "alarm" }));
  if (hasLimit) svg.appendChild(svgEl("line", { x1: L, x2: W - R, y1: y(limit), y2: y(limit), class: "limit" }));
  svg.appendChild(svgEl("path", { d: pathOf(pts, x, y, m.step), class: "line" }));
  if (hasLimit) svg.appendChild(svgEl("text", { x: L + 4, y: y(limit) - 6, class: "limit-t" }, m.over ? `정원 ${limit}명 (넘으면 경보)` : `경보 기준 ${num(limit, limit % 1 ? 1 : 0)}${m.unit} 이상`));

  const tip = el("div", "tip"), cur = svgEl("g", { class: "cursor" });
  svg.appendChild(cur);
  const point = () => {                          // 마우스와 가장 가까운 점의 시각과 값
    cur.replaceChildren(); tip.hidden = detail.hover === null;
    if (detail.hover === null) return;
    const t = from + ((detail.hover - L) / (W - L - R)) * (to - from);
    const p = m.step ? pts.filter((q) => q.t <= t).pop() || pts[0] : pts.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
    const px = m.step ? Math.max(L, Math.min(W - R, detail.hover)) : x(p.t);
    cur.append(svgEl("line", { x1: px, x2: px, y1: T, y2: H - B }), svgEl("circle", { cx: px, cy: y(p.v), r: 5 }));
    tip.replaceChildren(el("b", null, fmtVal(d.type, p.v)), el("span", null, fmtTime(m.step ? Math.min(Math.max(t, from), to) : p.t)));
    tip.style.left = `${Math.max(60, Math.min(W - 60, px))}px`;
  };
  svg.addEventListener("pointermove", (e) => { detail.hover = e.clientX - svg.getBoundingClientRect().left; point(); });
  svg.addEventListener("pointerleave", () => { detail.hover = null; point(); });
  box.replaceChildren(svg, tip); point();
}

function renderDetailAlerts(d) {
  const list = state.alerts.filter((a) => a.device_id === d.device_id).sort((a, b) => b.started_at - a.started_at);
  const day = new Date().setHours(0, 0, 0, 0), key = `${d.device_id}|${day}|${list.length}|${list[0]?.alert_id}`;
  if (detail.alertKey === key) return;           // 새 경보가 없으면 그대로 둔다 (스크롤·글자 선택 유지)
  detail.alertKey = key;
  $("d-rule").textContent = CARD_RULE[d.type] ? `경보 조건: ${CARD_RULE[d.type]}` : "이 기기에는 경보 조건이 없습니다";
  $("d-total").textContent = `${num(list.length)}건`;
  $("d-today").textContent = `${num(list.filter((a) => a.started_at >= day).length)}건`;
  $("d-last").textContent = list.length ? fmtDT(list[0].started_at) : "없음";
  $("d-alerts").replaceChildren(...list.map((a, i) => {
    const tr = el("tr");
    tr.append(el("td", "no", String(list.length - i)), el("td", null, fmtDT(a.started_at)), el("td", null, ALERT_KO[a.type] || a.type), el("td", null, a.message));
    return tr;
  }));
  $("d-key").hidden = !list.length;
  $("d-table").hidden = !list.length; $("d-none").hidden = !!list.length;
}

for (const [label, min] of RANGES) {
  const b = el("button", null, label); b.dataset.min = min;
  b.addEventListener("click", () => { detail.min = min; loadDetail(); });
  $("d-range").appendChild(b);
}
$("d-close").addEventListener("click", () => dlg.close());
dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });       // 창 바깥을 누르면 닫기
dlg.addEventListener("close", () => {
  detail.run++;
  document.querySelector(`#rooms [data-focus="${CSS.escape(detail.id)}"]`)?.focus();
});
addEventListener("resize", renderDetail);
let busy = false;
setInterval(async () => {                         // 창이 열려 있는 동안 1초마다 새 값을 이어 붙인다
  if (!dlg.open || detail.loading || busy) return;
  busy = true;
  await moreDetail(detail.run);
  busy = false;
  renderDetail();
}, 1000);

// 카드 누르기: 카드는 데이터가 올 때마다 새로 만들어지므로 바깥 상자에서 한 번에 받는다
$("rooms").addEventListener("click", (e) => {
  const card = e.target.closest(".dev");
  if (card && !e.target.closest(".ctl")) openDetail(card.dataset.id);
});
