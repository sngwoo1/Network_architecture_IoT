"""SQLite 저장소.

쓰기: 전용 스레드 하나가 큐에서 꺼내 묶음(batch)으로 커밋한다 → 쓰기 경합이 없고,
      burst(10배 폭주) 때도 한 트랜잭션에 수백 건을 넣어 따라간다.
읽기: 요청마다 별도 연결(WAL 모드라 쓰기와 동시에 읽을 수 있다).
중복: readings 의 기본 키가 (device_id, seq) 이고 INSERT OR IGNORE → 같은 seq 는 한 번만 저장.
"""
import json
import logging
import queue
import sqlite3
import threading
import time

log = logging.getLogger("store")

SCHEMA = """
CREATE TABLE IF NOT EXISTS readings (
    device_id   TEXT    NOT NULL,
    seq         INTEGER NOT NULL,
    ts          INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    data        TEXT    NOT NULL,
    PRIMARY KEY (device_id, seq)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_readings_recv ON readings(device_id, received_at);

CREATE TABLE IF NOT EXISTS alerts (
    alert_id    TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    device_id   TEXT NOT NULL,
    room        TEXT,
    started_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    message     TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);

CREATE TABLE IF NOT EXISTS commands (
    cmd_id      TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL,
    action      TEXT NOT NULL,
    username    TEXT,
    idem_key    TEXT,
    sent_at     INTEGER NOT NULL,
    result      TEXT,
    state       TEXT,
    finished_at INTEGER,
    ack_at      INTEGER
);
"""


class Store:
    def __init__(self, path: str):
        self.path = path
        self.q: queue.Queue = queue.Queue()
        self.dropped = 0          # INSERT OR IGNORE 로 무시된 중복 (진단용)
        conn = self._connect()
        conn.executescript(SCHEMA)
        conn.close()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._writer, name="db-writer", daemon=True)
        self._thread.start()

    def _connect(self):
        conn = sqlite3.connect(self.path, timeout=10, check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    # ── 쓰기 (어느 스레드에서 불러도 됨: 큐에 넣기만 한다) ──
    def add_reading(self, device_id, seq, ts, received_at, data: dict):
        self.q.put(("reading", (device_id, int(seq), int(ts), int(received_at),
                                json.dumps(data, separators=(",", ":")))))

    def add_alert(self, a: dict):
        self.q.put(("alert", (a["alert_id"], a["type"], a["device_id"], a["room"],
                              a["started_at"], a["created_at"], a["message"])))

    def add_command(self, c: dict):
        self.q.put(("cmd_new", (c["cmd_id"], c["device_id"], c["action"], c.get("username"),
                                c.get("idem_key"), c["sent_at"])))

    def finish_command(self, cmd_id, result, state, finished_at):
        self.q.put(("cmd_done", (result, state, finished_at, cmd_id)))

    def ack_command(self, cmd_id, ack_at):
        self.q.put(("cmd_ack", (ack_at, cmd_id)))

    def _writer(self):
        conn = self._connect()
        while not self._stop.is_set():
            try:
                first = self.q.get(timeout=0.5)
            except queue.Empty:
                continue
            batch = [first]
            # 쌓여 있는 것을 한 번에 최대 5000건까지 꺼내 한 트랜잭션으로
            while len(batch) < 5000:
                try:
                    batch.append(self.q.get_nowait())
                except queue.Empty:
                    break
            try:
                with conn:
                    for kind, row in batch:
                        if kind == "reading":
                            cur = conn.execute(
                                "INSERT OR IGNORE INTO readings(device_id,seq,ts,received_at,data) "
                                "VALUES (?,?,?,?,?)", row)
                            if cur.rowcount == 0:
                                self.dropped += 1
                        elif kind == "alert":
                            conn.execute("INSERT OR IGNORE INTO alerts VALUES (?,?,?,?,?,?,?)", row)
                        elif kind == "cmd_new":
                            conn.execute("INSERT OR IGNORE INTO commands(cmd_id,device_id,action,username,"
                                         "idem_key,sent_at) VALUES (?,?,?,?,?,?)", row)
                        elif kind == "cmd_done":
                            conn.execute("UPDATE commands SET result=?, state=?, finished_at=? WHERE cmd_id=?", row)
                        elif kind == "cmd_ack":
                            conn.execute("UPDATE commands SET ack_at=? WHERE cmd_id=? AND ack_at IS NULL", row)
            except sqlite3.Error:
                log.exception("DB 쓰기 실패 (%d건)", len(batch))

    def flush(self, timeout=5.0):
        """큐가 빌 때까지 기다린다 (테스트·종료용)."""
        end = time.time() + timeout
        while not self.q.empty() and time.time() < end:
            time.sleep(0.05)

    def close(self):
        self.flush()
        self._stop.set()

    # ── 읽기 ──
    def readings(self, device_id, frm, to, limit, after_seq):
        sql = "SELECT seq, ts, received_at, data FROM readings WHERE device_id=?"
        args: list = [device_id]
        if after_seq is not None:
            sql += " AND seq>?"
            args.append(after_seq)
        if frm is not None:
            sql += " AND received_at>=?"
            args.append(frm)
        if to is not None:
            sql += " AND received_at<=?"
            args.append(to)
        sql += " ORDER BY seq LIMIT ?"
        args.append(limit + 1)          # 1건 더 읽어서 다음 페이지가 있는지 본다
        conn = self._connect()
        try:
            rows = conn.execute(sql, args).fetchall()
        finally:
            conn.close()
        more = len(rows) > limit
        rows = rows[:limit]
        items = [{"device_id": device_id, "seq": s, "ts": ts, "received_at": r, "data": json.loads(d)}
                 for s, ts, r, d in rows]
        nxt = str(rows[-1][0]) if more and rows else None
        return items, nxt

    def alerts(self, frm, to, limit=1000):
        sql = "SELECT alert_id,type,device_id,room,started_at,created_at,message FROM alerts WHERE 1=1"
        args: list = []
        if frm is not None:
            sql += " AND created_at>=?"
            args.append(frm)
        if to is not None:
            sql += " AND created_at<=?"
            args.append(to)
        sql += " ORDER BY created_at DESC LIMIT ?"
        args.append(limit)
        conn = self._connect()
        try:
            rows = conn.execute(sql, args).fetchall()
        finally:
            conn.close()
        keys = ("alert_id", "type", "device_id", "room", "started_at", "created_at", "message")
        return [dict(zip(keys, r)) for r in rows]
