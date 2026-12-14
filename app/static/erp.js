// 통합정보 화면 (ERP 형식): 기기 현황 · 방별 집계 · 경보 이력 · 이벤트 기준
// app.js 가 이미 받아 둔 state 만 읽는다 → 추가 API 호출 없음. 방 이름은 코드에 적지 않는다.
"use strict";

const TYPE_KO = { env: "온습도", co2: "이산화탄소", occupancy: "재실 인원", door: "출입문", power: "전력", imu: "가속도", vent: "환기장치" };
const ALERT_KO = { overheat: "과열", co2_high: "CO2 초과", overload: "과부하", over_capacity: "정원 초과", door_open_long: "문 열림 지속", fall: "낙상 의심" };
const STATUS_KO = { online: "정상", stale: "수신 지연", offline: "연결 끊김" };
const STATUS_BADGE = { online: "정상", stale: "수신 지연 · stale", offline: "연결 끊김 · offline" };   // 카드용: 명세의 상태 이름도 함께

// 기기 이름: 한글 종류를 크게, 기기 번호를 작게. 모르는 종류는 원래 이름을 그대로 보인다
function deviceName(d) {
  const box = el("span", "name");
  box.append(el("b", null, TYPE_KO[d.type] || d.type), el("small", null, d.device_id));
  return box;
}
// 종류별 아이콘 (24×24 선 그림, 직접 그림)
const ICONS = {
  env: "M10 13.5V5a2 2 0 1 1 4 0v8.5a4.5 4.5 0 1 1-4 0zM12 9v8",
  co2: "M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.6-1.2A4.6 4.6 0 0 1 17 18z",
  occupancy: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8",
  door: "M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M3 21h18M14.5 12v.5",
  power: "M13 2.5 5 13.5h6l-1 8 8-11h-6z",
  imu: "M2.5 12h4l2.5-7 5 14 2.5-7h5",
  vent: "M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7a2.2 2.2 0 1 1-2.2 2.2",
};
function typeIcon(type) {
  const box = el("span", "ico"), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[type] || "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z");
  svg.appendChild(path); box.appendChild(svg);
  return box;
}

// 이벤트가 생기는 조건 (안내용). 실제 판정은 서버 state.py · settings.py 가 한다 → 기준을 바꾸면 여기도 함께 고친다.
// [이벤트, 구분, 대상 기기, 발생 조건, 끝나는 조건, 경보 type 또는 기기 status]
const REOPEN = " (60초 안에 재발하면 같은 경보)";
const EVENTS = [
  ["과열", "경보", "온습도", "온도 30°C 이상", "30°C 미만" + REOPEN, "overheat"],
  ["CO2 초과", "경보", "이산화탄소", "CO2 2,500ppm 이상", "2,500ppm 미만" + REOPEN, "co2_high"],
  ["과부하", "경보", "전력", "전력 600W 이상", "600W 미만" + REOPEN, "overload"],
  ["정원 초과", "경보", "재실 인원", "인원이 정원보다 많음", "인원이 정원 이하" + REOPEN, "over_capacity"],
  ["문 열림 지속", "경보", "출입문", "문이 닫히지 않고 120초 지남", "문이 닫힘" + REOPEN, "door_open_long"],
  ["낙상 의심", "경보", "가속도", "가속도 크기 2.5g 이상", "2.5g 미만" + REOPEN, "fall"],
  ["수신 지연", "상태", "출입문을 뺀 모든 기기", "30초 넘게 데이터 없음 (환기장치는 90초)", "데이터가 다시 들어옴", "stale"],
  ["연결 끊김", "상태", "모든 기기", "브로커가 기기의 연결 종료를 알림", "기기가 다시 접속함", "offline"],
];
// 대시보드의 기기 카드에 보일 짧은 문구
const CARD_RULE = { env: "온도 30°C 이상", co2: "2,500ppm 이상", power: "600W 이상", occupancy: "정원 초과", door: "120초 넘게 열림", imu: "2.5g 이상" };

function eventNow(cls, key) {                    // 경보는 누적 건수와 마지막 시각, 상태는 지금 해당하는 기기 수
  if (cls === "상태") {
    const n = [...state.devices.values()].filter((d) => d.status === key).length;
    return n ? `지금 ${num(n)}대` : "지금 없음";
  }
  const hits = state.alerts.filter((a) => a.type === key);
  return hits.length ? `${num(hits.length)}건 · 최근 ${fmtDT(Math.max(...hits.map((a) => a.started_at)))}` : "없음";
}

const erp = { menu: "devices", room: "", kind: "", status: "", word: "", sort: null, desc: false, drawn: 0, rows: [] };
const fmtDT = (ms) => ms ? new Date(ms).toLocaleString("sv-SE") : "-";
const num = (v, digits = 0) => typeof v === "number" ? v.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "-";
const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const sum = (a) => a.length ? a.reduce((x, y) => x + y, 0) : null;

// 화면별 정의: 열 [제목, 값 함수, 정렬(숫자는 r), 정렬 기준 함수]
const MENUS = {
  devices: {
    title: "기기 현황", filters: ["room", "kind", "status", "word"], kinds: TYPE_KO,
    rows: () => [...state.devices.values()].map((d) => ({ ...d, kind: d.type, data: state.latest.get(d.device_id) }))
      .sort((a, b) => a.room.localeCompare(b.room) || a.device_id.localeCompare(b.device_id)),
    cols: [
      ["방", (r) => r.room], ["기기 번호", (r) => r.device_id], ["종류", (r) => TYPE_KO[r.type] || r.type],
      ["상태", (r) => STATUS_KO[r.status] || r.status],
      ["현재 값", (r) => r.data && VIEW[r.type] ? VIEW[r.type](r.data)[0] : "-"],
      ["마지막 수신", (r) => fmtDT(r.last_seen), "", (r) => r.last_seen || 0],
    ],
  },
  rooms: {
    title: "방별 집계", filters: ["room"],
    rows: () => {
      const by = new Map();
      for (const d of state.devices.values()) by.set(d.room, [...(by.get(d.room) || []), d]);
      return [...by.keys()].sort().map((room) => roomRow(room, by.get(room), state.alerts.filter((a) => a.room === room)));
    },
    cols: [
      ["방", (r) => r.room], ["기기", (r) => num(r.n), "r", (r) => r.n], ["정상", (r) => num(r.ok), "r", (r) => r.ok],
      ["이상", (r) => num(r.bad), "r", (r) => r.bad], ["평균 온도(°C)", (r) => num(r.temp, 1), "r", (r) => r.temp],
      ["평균 CO2(ppm)", (r) => num(r.co2), "r", (r) => r.co2], ["인원 / 정원", (r) => r.people === null ? "-" : `${num(r.people)} / ${num(r.cap)}`, "r", (r) => r.people],
      ["전력 합계(W)", (r) => num(r.power, 1), "r", (r) => r.power], ["환기장치", (r) => r.vent], ["경보(건)", (r) => num(r.alerts), "r", (r) => r.alerts],
    ],
    total: (rows) => roomRow("합계·평균", [...state.devices.values()].filter((d) => rows.some((r) => r.room === d.room)),
      state.alerts.filter((a) => rows.some((r) => r.room === a.room))),
  },
  alerts: {
    title: "경보 이력", filters: ["room", "kind", "word"], kinds: ALERT_KO,
    rows: () => state.alerts.map((a) => ({ ...a, kind: a.type })),
    cols: [
      ["발생 시각", (r) => fmtDT(r.started_at), "", (r) => r.started_at], ["경보 종류", (r) => ALERT_KO[r.type] || r.type],
      ["방", (r) => r.room], ["기기 번호", (r) => r.device_id], ["내용", (r) => r.message],
    ],
  },
  events: {
    title: "이벤트 기준", filters: ["word"],
    rows: () => EVENTS.map(([name, cls, target, start, end, key]) => ({ name, cls, target, start, end, now: eventNow(cls, key) })),
    cols: [
      ["이벤트", (r) => r.name], ["구분", (r) => r.cls], ["대상 기기", (r) => r.target],
      ["발생 조건", (r) => r.start], ["끝나는 조건", (r) => r.end], ["발생 현황", (r) => r.now],
    ],
  },
};

function roomRow(room, devs, alerts) {
  const vals = (type, key) => devs.filter((d) => d.type === type).map((d) => state.latest.get(d.device_id)?.[key]).filter((v) => typeof v === "number");
  const vents = devs.filter((d) => d.type === "vent").map((d) => state.latest.get(d.device_id)?.state);
  const ok = devs.filter((d) => d.status === "online").length;
  return { room, n: devs.length, ok, bad: devs.length - ok, temp: avg(vals("env", "temperature")), co2: avg(vals("co2", "co2")),
    people: sum(vals("occupancy", "count")), cap: sum(vals("occupancy", "capacity")), power: sum(vals("power", "power")),
    vent: vents.length ? `${vents.filter((s) => s === "on").length} / ${vents.length} 켜짐` : "-", alerts: alerts.length };
}

function setOptions(sel, items, value) {          // [[값, 글자]] — 바뀐 때만 다시 만든다
  const key = JSON.stringify(items);
  if (sel.dataset.key !== key) {
    sel.dataset.key = key;
    sel.replaceChildren(...items.map(([v, t]) => Object.assign(el("option", null, t), { value: v })));
  }
  sel.value = value;
}

function renderErp() {
  erp.drawn = Date.now();
  const menu = MENUS[erp.menu], all = [...state.devices.values()];
  const count = (s) => all.filter((d) => d.status === s).length;
  const power = sum(all.filter((d) => d.type === "power").map((d) => state.latest.get(d.device_id)?.power).filter((v) => typeof v === "number"));
  $("k-dev").textContent = num(all.length); $("k-ok").textContent = num(count("online"));
  $("k-stale").textContent = num(count("stale")); $("k-off").textContent = num(count("offline"));
  $("k-power").textContent = num(power, 1); $("k-alert").textContent = num(state.alerts.length);
  $("erp-title").textContent = menu.title;
  for (const b of document.querySelectorAll("#erp-menu button")) b.toggleAttribute("aria-current", b.dataset.menu === erp.menu);

  for (const f of ["room", "kind", "status", "word"]) $(`f-${f}`).parentElement.hidden = !menu.filters.includes(f);
  const rooms = [...new Set(all.map((d) => d.room))].sort();
  if (erp.room && !rooms.includes(erp.room)) erp.room = "";
  setOptions($("f-room"), [["", "전체"], ...rooms.map((r) => [r, r])], erp.room);
  setOptions($("f-kind"), [["", "전체"], ...Object.entries(menu.kinds || {})], erp.kind);
  setOptions($("f-status"), [["", "전체"], ...Object.entries(STATUS_KO)], erp.status);

  const on = (f) => menu.filters.includes(f) && erp[f];
  const word = erp.word.trim().toLowerCase();
  let rows = menu.rows().filter((r) => (!on("room") || r.room === erp.room) && (!on("kind") || r.kind === erp.kind)
    && (!on("status") || r.status === erp.status)
    && (!on("word") || menu.cols.some((c) => String(c[1](r)).toLowerCase().includes(word))));
  if (erp.sort !== null) {
    const c = menu.cols[erp.sort], key = c[3] || c[1], dir = erp.desc ? -1 : 1;
    rows = rows.sort((a, b) => {
      const x = key(a), y = key(b);
      if (x === null || y === null) return (x === null) - (y === null);      // 값 없음은 항상 아래
      return dir * (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "ko"));
    });
  }
  erp.rows = rows;

  const headKey = `${erp.menu}|${erp.sort}|${erp.desc}`;
  if ($("erp-head").dataset.key !== headKey) {
    $("erp-head").dataset.key = headKey;
    const tr = el("tr"); tr.appendChild(el("th", "no", "No"));
    menu.cols.forEach((c, i) => {
      const th = el("th", c[2] || null), b = el("button", null, c[0] + (erp.sort === i ? (erp.desc ? " ▼" : " ▲") : ""));
      if (erp.sort === i) th.setAttribute("aria-sort", erp.desc ? "descending" : "ascending");
      b.addEventListener("click", () => { erp.desc = erp.sort === i && !erp.desc; erp.sort = i; renderErp(); });
      th.appendChild(b); tr.appendChild(th);
    });
    $("erp-head").replaceChildren(tr);
  }
  const line = (r, no) => {
    const tr = el("tr"); tr.appendChild(el("td", "no", no));
    menu.cols.forEach((c) => {
      const td = el("td", c[2] || null);
      if (c[0] === "상태") td.appendChild(el("span", `st ${r.status}`, c[1](r))); else td.textContent = c[1](r);
      tr.appendChild(td);
    });
    return tr;
  };
  const body = rows.map((r, i) => line(r, String(i + 1)));
  if (!rows.length) {
    const td = el("td", "empty", "조회된 자료가 없습니다"); td.colSpan = menu.cols.length + 1;
    const tr = el("tr"); tr.appendChild(td); body.push(tr);
  }
  $("erp-body").replaceChildren(...body);
  $("erp-foot").replaceChildren(...(menu.total && rows.length ? [line(menu.total(rows), "")] : []));
  $("erp-count").textContent = `조회 ${num(rows.length)}건`;
  $("erp-time").textContent = `기준 시각 ${fmtDT(erp.drawn)}`;
}

function downloadCsv() {
  const menu = MENUS[erp.menu];
  // 엑셀이 수식으로 실행하지 않도록 = + - @ 로 시작하는 값 앞에 ' 를 붙인다 ("-" 한 글자는 그대로)
  const cell = (v) => { let s = String(v ?? ""); if (/^[=+\-@]./.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const lines = [["No", ...menu.cols.map((c) => c[0])], ...erp.rows.map((r, i) => [i + 1, ...menu.cols.map((c) => c[1](r))])];
  if (menu.total && erp.rows.length) lines.push(["", ...menu.cols.map((c) => c[1](menu.total(erp.rows)))]);
  const url = URL.createObjectURL(new Blob(["﻿" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${menu.title}_${fmtDT(Date.now()).replace(/[: ]/g, "-")}.csv` });
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

for (const b of document.querySelectorAll("#erp-menu button")) b.addEventListener("click", () => {
  Object.assign(erp, { menu: b.dataset.menu, kind: "", sort: null, desc: false }); renderErp();
});
for (const f of ["room", "kind", "status", "word"]) $(`f-${f}`).addEventListener("input", (e) => { erp[f] = e.target.value; renderErp(); });
$("erp-reset").addEventListener("click", () => {
  Object.assign(erp, { room: "", kind: "", status: "", word: "", sort: null, desc: false }); $("f-word").value = ""; renderErp();
});
$("erp-csv").addEventListener("click", downloadCsv);
