"""Run the final storage checks from setup.bat without starting MT5 or the web server."""
from __future__ import annotations

from contextlib import closing
import sys
import uuid


def check_sqlite():
    try:
        import sqlite3
    except ImportError as exc:
        raise RuntimeError("SQLite is unavailable. Repair the 64-bit Python installation with SQLite enabled.") from exc

    try:
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.execute("CREATE VIRTUAL TABLE search_test USING fts5(body, tokenize='trigram')")
            conn.execute("INSERT INTO search_test VALUES('journal')")
            if not conn.execute("SELECT 1 FROM search_test WHERE search_test MATCH 'urn'").fetchone():
                raise RuntimeError("SQLite trigram search returned incorrect results.")
            conn.execute("SELECT json_extract('{}', '$.id'), count(*) FILTER (WHERE 1)")
    except sqlite3.Error as exc:
        raise RuntimeError(
            f"SQLite {sqlite3.sqlite_version} lacks required FTS5 trigram or JSON support. "
            f"Use a current 64-bit Python installation from python.org. Details: {exc}"
        ) from exc
    print(f"SQLite {sqlite3.sqlite_version} supports FTS5 trigram search and JSON.")


def verify_database(store):
    store.ensure_data_dirs()
    db = store._db
    with db.transaction() as conn:
        # Initialization and upgrades use the same transaction as the checks.
        result = conn.execute("PRAGMA quick_check").fetchone()
        if not result or result[0] != "ok":
            raise RuntimeError(f"SQLite integrity check failed: {result}")
        for table in ("documents", "trades", "trade_metrics", "trade_values", "notes",
                      "note_search", "levels", "equity", "cashflows"):
            conn.execute(f"SELECT * FROM {table} LIMIT 0")
        required = {"add_metrics", "change_metrics", "remove_metrics", "remove_search"}
        triggers = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
        if missing := required - triggers:
            raise RuntimeError("Missing database triggers: " + ", ".join(sorted(missing)))
        if not db.get("registry", {}).get("journals"):
            raise RuntimeError("The journal registry is missing or empty.")
        if not db.get("namespace"):
            raise RuntimeError("The profile namespace is missing.")
        conn.execute("SELECT rowid FROM note_search WHERE note_search MATCH 'setup' LIMIT 1")
        # Exercise the actual profile database. Leave no probe or user-visible records.
        key = "setup:" + uuid.uuid4().hex
        conn.execute("SAVEPOINT setup_probe")
        conn.execute("INSERT INTO documents(key,value) VALUES(?,?)", (key, "1"))
        if db.get(key) != 1:
            raise RuntimeError("Database write verification failed.")
        conn.execute("ROLLBACK TO setup_probe")
        conn.execute("RELEASE setup_probe")
        version = conn.execute("PRAGMA user_version").fetchone()[0]
    print(f"Database schema {version}, integrity and write access verified at {db.path}")


def main():
    check_sqlite()
    import storage
    from updater import record_dependency_hashes

    try:
        verify_database(storage)
    except Exception as exc:
        raise RuntimeError(
            f"Could not initialize or verify {storage._db.path}. {exc} "
            "Close RawCharting and check folder permissions and app version before retrying."
        ) from exc
    record_dependency_hashes()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
