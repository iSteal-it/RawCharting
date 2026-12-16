"""SQLite storage for a single RawCharting profile. Connections never cross threads."""
from contextlib import closing, contextmanager
from datetime import date
import json
from pathlib import Path
import sqlite3
import threading

SCHEMA = """
CREATE TABLE documents(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE trades(
    journal TEXT NOT NULL, id TEXT NOT NULL, traded_at INTEGER, updated_at INTEGER,
    symbol TEXT, account TEXT, source_id TEXT, pnl REAL, metadata TEXT NOT NULL,
    html TEXT NOT NULL, PRIMARY KEY(journal,id)
);
CREATE INDEX by_date ON trades(journal,traded_at DESC,updated_at DESC);
CREATE INDEX by_symbol ON trades(journal,symbol,traded_at DESC);
CREATE INDEX by_source ON trades(journal,account,source_id);
CREATE TABLE notes(id TEXT UNIQUE NOT NULL, updated_at INTEGER, metadata TEXT NOT NULL, html TEXT NOT NULL);
CREATE INDEX recent_notes ON notes(updated_at DESC);
CREATE VIRTUAL TABLE note_search USING fts5(text, tokenize='trigram');
CREATE TRIGGER remove_search AFTER DELETE ON notes BEGIN
    DELETE FROM note_search WHERE rowid=old.rowid;
END;
CREATE TABLE levels(account TEXT, position INTEGER, sl REAL, tp REAL, updated_ms INTEGER,
                    PRIMARY KEY(account,position));
CREATE INDEX levels_age ON levels(updated_ms);
CREATE TABLE equity(journal TEXT, account TEXT, minute INTEGER, time INTEGER, val REAL,
                    PRIMARY KEY(journal,account,minute));
CREATE TABLE cashflows(journal TEXT, account TEXT, ordinal INTEGER, payload TEXT,
                       PRIMARY KEY(journal,account,ordinal));
"""


# Store a narrow numeric projection for analytics. The same SELECT backfills
# existing databases and updates individual rows inside the trade transaction.
DASHBOARD_SCHEMA = """
CREATE VIEW trade_values AS
SELECT journal, id, account, traded_at, updated_at, pnl,
       json_extract(metadata,'$.source') AS source,
       json_extract(metadata,'$.status') AS status,
       json_extract(metadata,'$.open_time') AS opened,
       json_extract(metadata,'$.close_time') AS closed_at,
       json_extract(metadata,'$.lots') AS lots,
       json_extract(metadata,'$.rr') AS rr,
       json_extract(metadata,'$.commission') AS commission,
       json_extract(metadata,'$.swap') AS swap,
       json_extract(metadata,'$.fee') AS fee,
       json_extract(metadata,'$.rating') AS rating,
       json_extract(metadata,'$.todos_total') AS todos,
       json_extract(metadata,'$.todos_done') AS done
FROM trades;
CREATE TABLE trade_metrics(
    journal TEXT, id TEXT, account TEXT, traded_at INTEGER, updated_at INTEGER, pnl REAL,
    source TEXT, status TEXT, opened INTEGER, closed_at INTEGER, lots REAL, rr REAL,
    commission REAL, swap REAL, fee REAL, rating INTEGER, todos INTEGER, done INTEGER,
    PRIMARY KEY(journal,id)
) WITHOUT ROWID;
INSERT INTO trade_metrics SELECT * FROM trade_values;
CREATE TRIGGER add_metrics AFTER INSERT ON trades BEGIN
    INSERT OR REPLACE INTO trade_metrics SELECT * FROM trade_values WHERE journal=new.journal AND id=new.id;
END;
CREATE TRIGGER change_metrics AFTER UPDATE ON trades BEGIN
    DELETE FROM trade_metrics WHERE journal=old.journal AND id=old.id;
    INSERT INTO trade_metrics SELECT * FROM trade_values WHERE journal=new.journal AND id=new.id;
END;
CREATE TRIGGER remove_metrics AFTER DELETE ON trades BEGIN
    DELETE FROM trade_metrics WHERE journal=old.journal AND id=old.id;
END;
"""


def _apply_schema(conn, schema):
    # executescript implicitly commits, so execute complete statements individually.
    sql = ""
    for line in schema.splitlines():
        sql += line + "\n"
        if sqlite3.complete_statement(sql):
            conn.execute(sql)
            sql = ""


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


class Database:
    def __init__(self, path: Path, initialize, prepare):
        self.prepare = prepare
        self.path = path
        self.initialize = initialize
        self.local = threading.local()

    @contextmanager
    def transaction(self):
        if getattr(self.local, "connection", None) is not None:
            yield self.local.connection
            return
        self.prepare()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=10, isolation_level=None)) as conn:
            self.local.connection = conn
            self.local.cleanup = []
            try:
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                if version == 0:
                    conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("BEGIN IMMEDIATE")
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                if version == 0:
                    _apply_schema(conn, SCHEMA)
                    self.initialize()
                if version in (0, 1):
                    _apply_schema(conn, DASHBOARD_SCHEMA)
                    conn.execute("PRAGMA user_version=2")
                elif version != 2:
                    raise RuntimeError("Unsupported journal database version")
                yield conn
                conn.commit()
                for path in self.local.cleanup:
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        pass
            finally:
                self.local.connection = None
                self.local.cleanup = []

    def backup(self):
        target = self.path.parent / "backups" / f"rawcharting-{date.today()}.db"
        if target.exists():
            return
        target.parent.mkdir(exist_ok=True)
        tmp = target.with_suffix(".tmp")
        with closing(sqlite3.connect(self.path)) as src, closing(sqlite3.connect(tmp)) as dst:
            src.backup(dst)
        tmp.replace(target)
        for old in sorted(target.parent.glob("rawcharting-????-??-??.db"))[:-3]:
            old.unlink()

    def run(self, sql, args=()):
        return self.local.connection.execute(sql, args)

    def get(self, key, default=None):
        row = self.run("SELECT value FROM documents WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def put(self, key, value):
        self.run("INSERT OR REPLACE INTO documents VALUES(?,?)", (key, encode(value)))

    def save_trade(self, jid, record):
        meta = dict(record)
        html = meta.pop("content_html", "")
        self.run("INSERT OR REPLACE INTO trades VALUES(?,?,?,?,?,?,?,?,?,?)",
                 (jid, meta["id"], meta["traded_at"], meta["updated_at"], meta["symbol"],
                  meta["account_key"], meta["source_trade_id"], meta["pnl"], encode(meta), html))

    def trades(self, jid, *, entry_id=None, symbol=None, start=None, end=None, limit=None, offset=0):
        sql = "SELECT metadata,html FROM trades WHERE journal=?"
        args = [jid]
        for clause, value in (("id=?", entry_id), ("symbol=?", symbol),
                              ("traded_at>=?", start), ("traded_at<?", end)):
            if value is not None:
                sql += " AND " + clause
                args.append(value)
        sql += " ORDER BY traded_at DESC,updated_at DESC"
        if limit is not None or offset:
            sql += " LIMIT ? OFFSET ?"
            args.extend([limit if limit is not None else -1, offset])
        return [dict(json.loads(meta), content_html=html) for meta, html in self.run(sql, args)]

    def save_note(self, meta, html, text):
        self.run("""INSERT INTO notes VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                 updated_at=excluded.updated_at,metadata=excluded.metadata,html=excluded.html""",
                 (meta["id"], meta.get("updated_at", 0), encode(meta), html))
        rid = self.run("SELECT rowid FROM notes WHERE id=?", (meta["id"],)).fetchone()[0]
        self.run("DELETE FROM note_search WHERE rowid=?", (rid,))
        self.run("INSERT INTO note_search(rowid,text) VALUES(?,?)",
                 (rid, (meta.get("title", "") + "\n" + text).casefold()))

    def note_index(self, query):
        sql = "SELECT metadata FROM notes"
        args = ()
        if query:
            # Trigram phrase matching preserves partial words and punctuation.
            if len(query) >= 3 and "\x00" not in query:
                sql += " WHERE rowid IN (SELECT rowid FROM note_search WHERE note_search MATCH ?)"
                args = ('"' + query.replace('"', '""') + '"',)
            else:
                sql += " WHERE rowid IN (SELECT rowid FROM note_search WHERE instr(text, ?)>0)"
                args = (query,)
        return [json.loads(row[0]) for row in self.run(sql + " ORDER BY updated_at DESC", args)]

# Extract numeric fields only. Note HTML never enters the aggregation.
# The UI applies its normal rounding and displays an infinite profit factor
# for winning journals with no loss (infinity cannot be sent as JSON).
DASHBOARD_SQL = """
WITH scoped AS (
    SELECT pnl, status, lots, rr, commission, swap, fee, rating, todos, done,
           status IN ('win','loss','breakeven') AS settled,
           CASE WHEN opened>0 AND closed_at>=opened THEN closed_at-opened END AS duration,
           CASE WHEN status='open' AND opened>0 THEN opened ELSE traded_at END AS effective
    FROM trade_metrics
    WHERE journal=:journal AND (:account='' OR (account=:account AND source='mt5'))
      AND (:start IS NULL OR effective>=:start) AND (:end IS NULL OR effective<=:end)
    ORDER BY traded_at, updated_at DESC
), totals AS (
    SELECT count(*) AS totalEntries,
           count(*) FILTER (WHERE status='open') AS openCount,
           count(*) FILTER (WHERE status='planned') AS plannedCount,
           count(*) FILTER (WHERE status='win') AS winCount,
           count(*) FILTER (WHERE status='loss') AS lossCount,
           count(*) FILTER (WHERE status='breakeven') AS breakevenCount,
           total(pnl) FILTER (WHERE settled) AS netPnl,
           total(pnl) FILTER (WHERE settled AND pnl>0) AS grossProfit,
           -total(pnl) FILTER (WHERE settled AND pnl<0) AS grossLoss,
           total(commission) FILTER (WHERE settled) AS totalCommission,
           total(swap) FILTER (WHERE settled) AS totalSwap,
           total(fee) FILTER (WHERE settled) AS totalFees,
           total(lots) FILTER (WHERE settled) AS totalLots,
           count(lots) FILTER (WHERE settled) AS lotsCount,
           total(rr) FILTER (WHERE settled) AS rrSum,
           count(rr) FILTER (WHERE settled) AS rrCount,
           total(rr) FILTER (WHERE status='win') AS winRrSum,
           count(rr) FILTER (WHERE status='win') AS winRrCount,
           total(abs(rr)) FILTER (WHERE status='loss') AS lossRrSum,
           count(rr) FILTER (WHERE status='loss') AS lossRrCount,
           total(duration) FILTER (WHERE settled) AS holdSum,
           count(duration) FILTER (WHERE settled) AS holdCount,
           total(duration) FILTER (WHERE status='win') AS winHoldSum,
           count(duration) FILTER (WHERE status='win') AS winHoldCount,
           total(duration) FILTER (WHERE status='loss') AS lossHoldSum,
           count(duration) FILTER (WHERE status='loss') AS lossHoldCount,
           total(rating) FILTER (WHERE rating>0) AS ratingSum,
           count(*) FILTER (WHERE rating>0) AS ratingCount,
           total(todos) AS todosTotalAll, total(done) AS todosDoneAll
    FROM scoped
)
SELECT *, 1.0*winCount/(winCount+lossCount)*100 AS winRatePct,
          1.0*lossCount/(winCount+lossCount)*100 AS lossRatePct,
          grossProfit/grossLoss AS profitFactor,
          netPnl/(winCount+lossCount+breakevenCount) AS avgPnl
FROM totals
"""
