import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))


class StorageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.root = base / "app"
        self.legacy = self.root / "data"
        self.legacy.mkdir(parents=True)
        self.profile = base / "user" / "profile"
        env = patch.dict(os.environ, RAWCHARTING_DATA_DIR=str(self.profile))
        env.start()
        self.addCleanup(env.stop)
        modules = patch.dict(sys.modules)
        modules.start()
        self.addCleanup(modules.stop)
        for name in ("config", "storage"):
            sys.modules.pop(name, None)
        import config
        config.ROOT_DIR = self.root
        config.RUNTIME_DIR = self.legacy
        config.UPDATES_DIR = self.legacy / "updates"
        import storage
        self.cfg = config
        self.store = storage

    def test_setup_checks_fresh_profile_and_existing_data(self):
        import setup_storage
        setup_storage.check_sqlite()
        setup_storage.verify_database(self.store)
        self.assertTrue(self.store._db.path.is_file())
        self.store.save_note("Title", "preserve this")
        self.store.save_journal_entry({"id": "trade", "symbol": "EURUSD"})
        setup_storage.verify_database(self.store)
        self.assertEqual(self.store.note_index("preserve")[0]["title"], "Title")
        self.assertEqual(self.store.list_journal_entries()[0]["id"], "trade")
        with self.store._db.transaction() as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM documents WHERE key LIKE 'setup:%'").fetchone())

    def test_setup_rejects_missing_features_or_incompatible_database(self):
        import setup_storage
        import sqlite3
        with patch("sqlite3.connect", side_effect=sqlite3.OperationalError("no such module: fts5")):
            with self.assertRaisesRegex(RuntimeError, "FTS5"):
                setup_storage.check_sqlite()
        self.assertFalse(self.store._db.path.exists())
        with self.store._db.transaction() as conn:
            conn.execute("PRAGMA user_version=99")
        with self.assertRaisesRegex(RuntimeError, "Unsupported journal database version"):
            setup_storage.verify_database(self.store)

    def test_setup_rejects_incomplete_schema_and_write_failure(self):
        import setup_storage
        import sqlite3
        with self.store._db.transaction() as conn:
            conn.execute("""CREATE TRIGGER deny_probe BEFORE INSERT ON documents
                         WHEN new.key LIKE 'setup:%' BEGIN SELECT raise(ABORT,'write denied'); END""")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "write denied"):
            setup_storage.verify_database(self.store)
        with self.store._db.transaction() as conn:
            conn.execute("DROP TRIGGER deny_probe")
            conn.execute("DROP TRIGGER add_metrics")
        with self.assertRaisesRegex(RuntimeError, "add_metrics"):
            setup_storage.verify_database(self.store)

    def test_large_note_index_reads_only_requested_bodies(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        rows = [dict(id=f"n{i}", title=f"Saved {i}", preview="text") for i in range(10000)]
        rows[-1].pop("preview")
        store._write_json(self.cfg.NOTES_INDEX_FILE, {"notes": rows})
        store._write_json(self.cfg.NOTES_DIR / "n9999.json",
                          dict(content_html="<p>Legacy &amp; searchable</p>", title="Saved 9999"))
        store.initialize_database()
        with patch.object(store, "_read_json", side_effect=AssertionError("Unexpected JSON access")):
            self.assertEqual(len(store.note_index()), 10000)
            bodies = store.note_bodies(["n9999", "n9999", "index", "absent"])
            self.assertEqual([n["id"] for n in bodies], ["n9999"])
            for term in ("legacy &", "searchable", "ga", "&"):
                self.assertEqual([r["id"] for r in store.note_index(term)], ["n9999"])
        note = store.save_note("Search", "a" * 200 + " beyond preview")
        self.assertEqual(store.note_index("beyond")[0]["id"], note["id"])
        store.save_note("Search", "updated", note["id"])
        self.assertEqual(store.note_index("beyond"), [])
        self.assertTrue(store.delete_note(note["id"]))
        self.assertEqual(store.note_index("updated"), [])
        snap = '<div data-snapshot="true" data-symbol="EURUSD"><div>View</div><img></div>'
        self.assertEqual(store._note_preview(snap), "[Snapshot] EURUSD")
        self.assertEqual(store._note_preview(snap + "<p>Trade plan</p>"), "Trade plan")
        saved = store.save_note("New", "<p>find me</p>")
        result = store.note_index("FIND ME")
        self.assertEqual(result[0]["id"], saved["id"])
        self.assertNotIn("content_html", result[0])

    def test_profile_database(self):
        import sqlite3
        store = self.store
        self.assertEqual(store._db.path.name, "rawcharting.db")
        ns = store.initialize_database()
        self.assertTrue(ns)
        for i in range(5):
            store.save_journal_entry(dict(id=str(i), symbol="X" if i % 2 else "Y", traded_at=100+i))
        self.assertEqual([r["id"] for r in store.list_journal_entries(symbol="Y", limit=1, offset=1)], ["2"])
        self.assertEqual([r["id"] for r in store.list_journal_entries(start=102, end=104)], ["3","2"])
        with self.assertRaises(ValueError):
            with store._db.transaction():
                store.delete_journal_entry("1")
                raise ValueError("rollback")
        self.assertEqual(len(store.list_journal_entries()), 5)
        store.bind_journal_terminal("default", "term.exe", "1|A")
        store.save_review("default", {"goals":{"weekly": 20}})
        ops = [{"time_ms": 100, "amount": 50}]
        for ts in (61000, 62000, 122000):
            store.bulk_sync_mt5_journal_entries("1|A", [], terminal_path="term.exe",
                cashflows=ops, equity={"time":ts, "val":ts})
        store.upsert_mt5_sltp_cache(1, "A", {9:(12, 18)})
        self.assertEqual(store.initialize_database(), ns)
        self.assertEqual(store.get_mt5_sltp_cache(1, "A")[9]["tp"], 18)
        self.assertEqual(store.get_mt5_sltp_cache(1, "B"), {})
        data = store.journal_data("default")
        self.assertEqual(data["cashflows"]["1|A"], ops)
        self.assertEqual(data["review"]["goals"]["weekly"], 20)
        self.assertEqual([s["time"] for s in data["equity"]["points"]], [62000, 122000])
        self.assertFalse(list(self.cfg.JOURNAL_BOOKS_DIR.rglob("*.json")))
        backup, = (store._db.path.parent / "backups").glob("*.db")
        self.assertTrue(backup.name.startswith("rawcharting-"))
        con = sqlite3.connect(backup)
        try:
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(con.execute("SELECT count(*) FROM trades").fetchone()[0], 5)
        finally:
            con.close()

    def test_upgrade_and_manual_dashboard_edits(self):
        import sqlite3
        import database
        store = self.store
        self.cfg.ensure_data_dirs()
        store._db.path.parent.mkdir()
        conn = sqlite3.connect(store._db.path)
        try:
            conn.executescript(database.SCHEMA)
            conn.execute("PRAGMA user_version=1")
            conn.execute("INSERT INTO documents VALUES('registry',?)", (database.encode({
                "active_journal_id": "default", "journals": [{"id":"default"}]}),))
            row = store._normalize_journal_record({"status":"win", "pnl":5}, "a")
            conn.execute("INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?,?)",
                         ("default","a",1,1,"","","",5,database.encode(row),""))
            conn.commit()
        finally:
            conn.close()
        before = store.journal_data("default")
        self.assertEqual(before["summary"]["netPnl"], 5)
        saved = store.edit_journal("default", before["revision"], payload=dict(id="a",status="loss",pnl=-9))
        self.assertEqual(saved["summary"]["netPnl"], -9)
        removed = store.edit_journal("default", saved["revision"], delete_id="a")
        self.assertEqual(removed["summary"]["totalEntries"], 0)
        stale = store.edit_journal("default", before["revision"], payload=dict(id="b",status="win",pnl=2))
        self.assertNotIn("summary", stale)

    def test_dashboard_snapshot_and_invalidation(self):
        store = self.store
        store.initialize_database()
        for i, (status, pnl) in enumerate([("win", 15), ("loss", -5), ("breakeven", 0),
                                           ("open", 1000), ("planned", 1000)]):
            store.save_journal_entry(dict(id=str(i), status=status, pnl=pnl, traded_at=100+i,
                commission=-1, fee=-0.25, swap=0.5, lots=2, open_time=10, close_time=20,
                rating=3, todos_total=2, todos_done=1, rr=2))
        result = store.journal_data("default", limit=2)
        self.assertEqual(len(result["entries"]), 2)
        self.assertEqual(result["total"], 5)
        totals = result["summary"]
        for key, value in dict(totalEntries=5, openCount=1, plannedCount=1, winCount=1, lossCount=1,
                               breakevenCount=1, winRatePct=50, lossRatePct=50, netPnl=10, grossProfit=15,
                               grossLoss=5, profitFactor=3, avgPnl=10/3, totalLots=6, holdSum=30,
                               ratingSum=15, todosDoneAll=5, totalCommission=-3, totalSwap=1.5,
                               totalFees=-0.75, rrSum=6).items():
            self.assertEqual(totals[key], value, key)
        with patch.object(store._db, "trades", side_effect=AssertionError("Redundant full read")):
            repeat = store.journal_data("default", known_revision=result["revision"])
            self.assertTrue(repeat["unchanged"])
            self.assertEqual(repeat["summary"], totals)
        store.delete_journal_entry("1")
        changed = store.journal_data("default", known_revision=result["revision"])
        self.assertFalse(changed["unchanged"])
        self.assertEqual(changed["summary"]["winRatePct"], 100)
        self.assertIsNone(changed["summary"]["profitFactor"])
        self.assertEqual(len(changed["entries"]), 4)

    def test_dashboard_sync_scope_and_range_changes(self):
        store = self.store
        store.bind_journal_terminal("default", "terminal.exe", "acct")
        store.save_journal_entry(dict(id="practice", status="win", pnl=500, traded_at=20))
        store.save_journal_settings(account_config=dict(account_key="acct", start_date_ms=20,
                                    end_mode="custom", end_date_ms=30))
        trades = [dict(status="win", pnl=i, traded_at=i, source_trade_id=f"mt5:deal-{i}")
                  for i in (10,20,30,40)]
        snapshot = store.bulk_sync_mt5_journal_entries("acct", trades, terminal_path="terminal.exe")
        self.assertEqual(snapshot["summary"]["netPnl"], 50)
        revision = snapshot["revision"]
        repeat = store.bulk_sync_mt5_journal_entries("acct", trades, terminal_path="terminal.exe",
                                                      known_revision=revision)
        self.assertTrue(repeat["unchanged"])
        self.assertEqual(repeat["entries"], [])
        store.save_journal_settings(account_config=dict(account_key="acct", start_date_ms=30))
        narrowed = store.journal_data("default", known_revision=revision)
        self.assertEqual(narrowed["summary"]["netPnl"], 30)
        self.assertEqual(narrowed["summary"]["totalEntries"], 1)

    def test_migration_only_once(self):
        self.cfg.ensure_data_dirs()
        directory = self.cfg.JOURNAL_BOOKS_DIR / "default"
        store = self.store
        store._write_json(directory / "index.json", {"entries":[{"id":"abc","symbol":"X"}]})
        store._write_json(directory / "abc.json", {"content_html":"review"})
        self.assertEqual(store.list_journal_entries()[0]["content_html"], "review")
        self.assertTrue(store.delete_journal_entry("abc"))
        self.assertEqual(store.list_journal_entries(), [])
        self.assertTrue((directory / "abc.json").exists())

    def test_first_launch_and_restart(self):
        for name in ("drawings/X.json", "journal/books/default/a.json", "notes/snapshots/test.png",
                     "skills/test.md", "indicators/a.pine", "ai_settings.json", "preferences.json"):
            path = self.legacy / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(b'{"sample":true}')
        (self.root / "config.json").write_text('{"backend_port":9321}')
        (self.legacy / ".running_pids.json").touch()
        (self.legacy / "updates").mkdir()
        self.assertEqual(self.cfg.load_config()["backend_port"], 9321)
        self.cfg.ensure_data_dirs()
        for path in self.legacy.rglob("*"):
            if path.is_file() and not path.name.startswith("."):
                self.assertEqual((self.profile / path.relative_to(self.legacy)).read_bytes(), b'{"sample":true}')
        self.assertFalse((self.profile / ".running_pids.json").exists())
        self.assertFalse((self.profile / "updates").exists())
        self.store.save_drawings("X", [{"id": "line"}])
        self.store.save_skill("test", "changed", skill_id="test")
        self.cfg.ensure_data_dirs()
        self.assertEqual(self.store.get_drawings("X")["drawings"], [{"id": "line"}])
        self.assertEqual(self.store.list_skills()[0]["instructions"], "changed")
        self.assertEqual((self.legacy / "skills/test.md").read_bytes(), b'{"sample":true}')

    def test_symbol_collision_with_legacy_file(self):
        self.cfg.ensure_data_dirs()
        (self.cfg.DRAWINGS_DIR / "X_.json").write_text('{"symbol":"X+","drawings":[{"id":1}]}')
        self.store.save_drawings("X_", [{"id": 2}])
        self.store.save_drawings("X#", [{"id": 3}])
        for i, symbol in enumerate(("X+", "X_", "X#"), 1):
            self.assertEqual(self.store.get_drawings(symbol)["drawings"], [{"id": i}])
        self.store.save_drawings("X+", [])
        self.assertEqual(self.store.get_drawings("X_")["drawings"], [{"id": 2}])

    def test_failed_copy_can_retry(self):
        (self.legacy / "skills").mkdir()
        with patch("config.shutil.copytree", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.cfg.initialize_profile()
        self.assertFalse(self.profile.exists())
        self.cfg.initialize_profile()
        self.assertTrue((self.profile / "skills").exists())

    def test_note_save_after_close_and_indexed_prices(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        path = "broker/terminal64.exe"
        store.bind_journal_terminal("default", path, "account")
        trade = dict(status="open", symbol="BTCUSD.b", source_trade_id="mt5:pos-42",
                     position_id=42, open_time=1000, traded_at=1000)
        opened, = store.bulk_sync_mt5_journal_entries("account", [trade], terminal_path=path)["entries"]
        deal = dict(trade, status="win", close_time=2000, source_trade_id="mt5:deal-44", pnl=4.33)
        closed, = store.bulk_sync_mt5_journal_entries("account", [deal], terminal_path=path)["entries"]
        self.assertEqual(opened["id"], closed["id"])
        saved = store.save_journal_entry(dict(opened, content_html="review", terminal_path=path))
        for field in ("status", "close_time", "source_trade_id", "pnl"):
            self.assertEqual(saved[field], closed[field])
        self.assertEqual(saved["content_html"], "review")
        self.assertEqual(store.journal_price_ranges("default", "account", saved["id"]),
                         [dict(symbol="BTCUSD.b", open_time=1000, close_time=2000)])
        self.assertEqual(store.journal_price_ranges("default", "other"), [])
        self.assertEqual(store.journal_price_ranges("default", "account", "missing"), [])

    def test_noop_sync_and_pruning(self):
        self.cfg.ensure_data_dirs()
        from functools import partial
        self.store.bind_journal_terminal("default", "broker/terminal64.exe", "account")
        sync = partial(self.store.bulk_sync_mt5_journal_entries, terminal_path="broker/terminal64.exe")
        intro = "<p><strong>Synced from MT5</strong> (test)</p>"
        trades = [dict(status="open", symbol="X", source_trade_id=f"mt5:pos-{i}",
                       traded_at=1000, tags=["MT5"], content_html=intro) for i in range(4)]
        trades[1]["content_html"] += "<p>My notes</p>"
        trades[2]["tags"].append("review")
        trades[3]["rr_edited"] = True
        self.assertEqual(sync("account", trades)["created"], 4)
        with patch.object(self.store, "_write_json", wraps=self.store._write_json) as write:
            self.assertEqual(sync("account", trades)["updated"], 0)
            write.assert_not_called()
        sync("account", [], prune_stale_open=True)
        self.assertEqual({e["source_trade_id"] for e in self.store.list_journal_entries()},
                         {"mt5:pos-1", "mt5:pos-2", "mt5:pos-3"})

    def test_archive_publishes_only_complete_copies_and_preserves_lock(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        settings = store.bind_journal_terminal("default", "first/terminal64.exe", "123|server")
        entry = dict(id="original", source="mt5", account_key="123|server", pnl=2,
                     content_html='<img src="/api/storage/journal/snapshots/abcd.png">')
        archive = dict(format="rawcharting-book-1", name="Copy", entries=[entry], settings=settings,
                       images={"abcd.png": "data:image/png;base64,iVBORw0KGgo="})
        before = store.list_journals()
        for bad in (dict(entries=[entry, entry]), dict(images={}), dict(entries=[dict(entry, account_key="other")])):
            with self.assertRaises((KeyError, ValueError)):
                store.restore_journal_copy({**archive, **bad})
            self.assertEqual(before, store.list_journals())
        book = store.restore_journal_copy(archive)
        self.assertEqual(store.list_journals()["active_journal_id"], "default")
        self.assertEqual(store.list_journal_entries("default"), [])
        restored, = store.list_journal_entries(book["id"])
        self.assertNotIn("abcd.png", restored["content_html"])
        self.assertEqual(restored["pnl"], 2)
        self.assertEqual(store.get_journal_settings(book["id"])["mt5_binding"], settings["mt5_binding"])
        with self.assertRaises(ValueError):
            store.bind_journal_terminal(book["id"], "other/terminal64.exe", "123|server")

    def test_permanent_journal_terminal(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        path, other = "first/terminal64.exe", "second/terminal64.exe"
        account = "123|server"
        with self.assertRaises(ValueError):
            store.bulk_sync_mt5_journal_entries(account, [], terminal_path=path)
        lock = store.bind_journal_terminal("default", path, account)["mt5_binding"]
        store.save_journal_settings(account_config={"account_key": account, "start_date_ms": 1000})
        store.save_journal_settings(journal_timezone="UTC")
        for terminal, key in [(other, account), (path, "456|server"), (path, "123|different")]:
            with self.assertRaises(ValueError):
                store.bind_journal_terminal("default", terminal, key)
            with self.assertRaises(ValueError):
                store.bulk_sync_mt5_journal_entries(key, [], terminal_path=terminal)
            with self.assertRaises(ValueError):
                store.save_journal_entry(dict(source="mt5", account_key=key, terminal_path=terminal))
        with self.assertRaises(ValueError):
            store.save_journal_settings(last_account_key="456|server")
        self.assertEqual(store.get_journal_settings()["mt5_binding"], lock)
        self.assertEqual(store.list_journal_entries(), [])
        store.save_journal_entry(dict(source="mt5", account_key=account, terminal_path=path))
        second = store.create_journal("Second")["journal"]["id"]
        store.bind_journal_terminal(second, other, "456|server")
        self.assertEqual(store.get_journal_settings("default")["mt5_binding"], lock)

    def test_old_journal_requires_matching_account_and_rejects_mixed_history(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        for key in ("123|A", "456|B"):
            store.save_journal_settings(account_config={"account_key": key, "last_synced_at": 1000})
            with self.assertRaises(ValueError):
                store.bind_journal_terminal("default", "other/terminal64.exe", "456|B")
        self.assertIsNone(store.get_journal_settings()["mt5_binding"])

    def test_journal_pip_recalculation_preserves_execution_and_manual_fields(self):
        self.cfg.ensure_data_dirs()
        s = self.store
        s.bind_journal_terminal("default", "broker/terminal64.exe", "account")
        trades = [dict(source_trade_id="mt5:deal-1", symbol="BTCUSD", side="BUY", entry_price=47599.35,
                       exit_price=47999.56, pnl=3.71, pips=400.21, tags=["keep"], content_html="<p>notes</p>"),
                  dict(source_trade_id="mt5:deal-2", symbol="BTCUSD", side="SELL", entry_price=100,
                       exit_price=101.05, pips=-1.05)]
        s.bulk_sync_mt5_journal_entries("account", trades, terminal_path="broker/terminal64.exe")
        s.save_journal_entry(dict(symbol="BTCUSD", side="BUY", entry_price=100, exit_price=150,
                                  pip_manual=True, pips=77))
        before = {e["id"]: e for e in s.list_journal_entries()}
        sizes = {"BTCUSD": 10}
        self.assertEqual(s.recalculate_journal_pips("default", sizes, preview=True)["updated"], 2)
        self.assertEqual(before, {e["id"]: e for e in s.list_journal_entries()})
        res = s.recalculate_journal_pips("default", sizes, overrides={"Bitcoin": 10}, visible=True)
        self.assertEqual(res["updated"], 2)
        after = s.list_journal_entries()
        self.assertEqual({e["pips"] for e in after}, {40.02, -0.11, 77})
        for e in after:
            self.assertEqual({**e, "pips": before[e["id"]]["pips"]}, before[e["id"]])
        self.assertEqual(s.recalculate_journal_pips("default", sizes)["updated"], 0)
        persisted = s.save_journal_settings(journal_timezone="UTC")
        self.assertEqual(persisted["pip_overrides"], {"Bitcoin": 10})
        self.assertNotIn("pips", persisted["hidden_builtin_fields"])
        with self.assertRaises(ValueError):
            s.recalculate_journal_pips("default", {"BTCUSD": 0})

    def test_journal_endpoints_return_404_for_missing_journal(self):
        import asyncio
        from fastapi import HTTPException
        import main

        with patch.object(main.storage, "get_journal_settings", side_effect=ValueError("Journal not found")):
            for call in (
                main.journal_equity("missing", "123|Server"),
                main.journal_replay("missing", "entry-1"),
            ):
                with self.assertRaises(HTTPException) as ctx:
                    asyncio.run(call)
                self.assertEqual(ctx.exception.status_code, 404)

    def test_setup_prebuilt_field_autonumber_validation_and_mt5_sync(self):
        self.cfg.ensure_data_dirs()
        s = self.store
        s.bind_journal_terminal("default", "broker/terminal64.exe", "account")
        # Legacy journal settings without builtin_fields_version keep Setup opt-in.
        with s._db.transaction():
            raw_settings = s._db.get("settings:default", {})
            raw_settings.pop("builtin_fields_version", None)
            raw_settings["hidden_builtin_fields"] = ["timeframe", "session", "pips", "emotion", "rating", "tags"]
            s._db.put("settings:default", raw_settings)
        self.assertIn("setup", s.get_journal_settings("default")["hidden_builtin_fields"])

        e1 = s.save_journal_entry(dict(symbol="EURUSD", side="SELL", status="win", pnl=20, open_time=1000, close_time=2000, traded_at=2000))
        e2 = s.save_journal_entry(dict(symbol="EURUSD", side="SELL", status="loss", pnl=-10, open_time=3000, close_time=4000, traded_at=4000))
        e3 = s.save_journal_entry(dict(symbol="XAUUSD", side="BUY", status="win", pnl=50, open_time=5000, close_time=6000, traded_at=6000))

        enabled = s.enable_journal_setup("default")
        self.assertNotIn("setup", enabled["settings"]["hidden_builtin_fields"])
        self.assertEqual(enabled["settings"]["builtin_fields_version"], 1)
        self.assertEqual(enabled["updated"], 3)
        by_id = {e["id"]: e for e in s.list_journal_entries("default")}
        self.assertEqual([by_id[e1["id"]]["setup"], by_id[e2["id"]]["setup"], by_id[e3["id"]]["setup"]], [0, 1, 2])

        # Same pair + direction can share a setup number (and cascades e3 from 2 -> 1).
        e2_shared = s.save_journal_entry({**by_id[e2["id"]], "setup": 0})
        self.assertEqual(e2_shared["setup"], 0)
        self.assertEqual(e2_shared["setup_updates"], [{"id": e3["id"], "setup": 1, "updated_at": e2_shared["updated_at"]}])

        # Different pair or direction cannot share setup 0.
        with self.assertRaises(ValueError):
            s.save_journal_entry({**by_id[e3["id"]], "setup": 0})
        with self.assertRaises(ValueError):
            s.save_journal_entry(dict(symbol="EURUSD", side="BUY", status="win", pnl=5, setup=0))

        # New MT5 trades auto-number chronologically after prev + 1 (e1=0, e2=0, e3=1 -> 2, 3),
        # and re-sync preserves manual setup edits.
        trades = [
            dict(source_trade_id="mt5:deal-20", symbol="GBPUSD", side="BUY", status="win", pnl=15, open_time=9000, close_time=10000, traded_at=10000),
            dict(source_trade_id="mt5:deal-10", symbol="GBPUSD", side="BUY", status="win", pnl=10, open_time=7000, close_time=8000, traded_at=8000),
        ]
        s.bulk_sync_mt5_journal_entries("account", trades, terminal_path="broker/terminal64.exe")
        mt5_rows = {e["source_trade_id"]: e for e in s.list_journal_entries("default") if e["source"] == "mt5"}
        self.assertEqual(mt5_rows["mt5:deal-10"]["setup"], 2)
        self.assertEqual(mt5_rows["mt5:deal-20"]["setup"], 3)

        # Manually change deal-20 to share setup 2 with deal-10; re-sync must preserve it.
        s.save_journal_entry({**mt5_rows["mt5:deal-20"], "setup": 2})
        s.bulk_sync_mt5_journal_entries("account", trades, terminal_path="broker/terminal64.exe")
        mt5_after = {e["source_trade_id"]: e for e in s.list_journal_entries("default") if e["source"] == "mt5"}
        self.assertEqual(mt5_after["mt5:deal-20"]["setup"], 2)

        # Undo: splitting e2 back from 0 -> 1 shifts later setups up (1->2, 2,2->3,3).
        all_before = {e["id"]: e for e in s.list_journal_entries("default")}
        undo_res = s.save_journal_entry({**all_before[e2["id"]], "setup": 1})
        self.assertEqual(undo_res["setup"], 1)
        self.assertEqual(len(undo_res["setup_updates"]), 3)
        all_split = {e["id"]: e for e in s.list_journal_entries("default")}
        self.assertEqual(all_split[e3["id"]]["setup"], 2)
        mt5_split = {e["source_trade_id"]: e for e in all_split.values() if e["source"] == "mt5"}
        self.assertEqual(mt5_split["mt5:deal-10"]["setup"], 3)
        self.assertEqual(mt5_split["mt5:deal-20"]["setup"], 3)

        # Cascade down again: changing e2 from 1 -> 0 shifts later setups (2->1, 3,3->2,2).
        res = s.save_journal_entry({**all_split[e2["id"]], "setup": 0})
        self.assertEqual(res["setup"], 0)
        self.assertEqual(len(res["setup_updates"]), 3)
        all_after = {e["id"]: e for e in s.list_journal_entries("default")}
        self.assertEqual(all_after[e1["id"]]["setup"], 0)
        self.assertEqual(all_after[e2["id"]]["setup"], 0)
        self.assertEqual(all_after[e3["id"]]["setup"], 1)
        mt5_shifted = {e["source_trade_id"]: e for e in all_after.values() if e["source"] == "mt5"}
        self.assertEqual(mt5_shifted["mt5:deal-10"]["setup"], 2)
        self.assertEqual(mt5_shifted["mt5:deal-20"]["setup"], 2)

    def test_manual_breakeven_outcome_persists_across_mt5_sync(self):
        self.cfg.ensure_data_dirs()
        s = self.store
        s.bind_journal_terminal("default", "broker/terminal64.exe", "account")
        trades = [
            dict(source_trade_id="mt5:deal-win", position_id=101, symbol="XAUUSD", side="SELL", status="win", pnl=0.48, open_time=1000, close_time=2000, traded_at=2000),
            dict(source_trade_id="mt5:deal-loss", position_id=102, symbol="XAUUSD", side="SELL", status="loss", pnl=-0.10, open_time=3000, close_time=4000, traded_at=4000),
            dict(source_trade_id="mt5:pos-103", position_id=103, symbol="EURUSD", side="BUY", status="open", pnl=0.05, open_time=5000, traded_at=5000),
        ]
        s.bulk_sync_mt5_journal_entries("account", trades, terminal_path="broker/terminal64.exe")
        by_src = {e["source_trade_id"]: e for e in s.list_journal_entries("default")}

        # Manually change both closed trades to breakeven.
        w_saved = s.save_journal_entry({**by_src["mt5:deal-win"], "status": "breakeven"})
        l_saved = s.save_journal_entry({**by_src["mt5:deal-loss"], "status": "breakeven"})
        self.assertTrue(w_saved["status_edited"])
        self.assertTrue(l_saved["status_edited"])
        self.assertEqual(w_saved["status"], "breakeven")
        self.assertEqual(l_saved["status"], "breakeven")

        # Re-sync MT5 (and transition the open position to closed win).
        trades_next = [
            trades[0],
            trades[1],
            dict(source_trade_id="mt5:deal-103", position_id=103, symbol="EURUSD", side="BUY", status="win", pnl=2.5, open_time=5000, close_time=6000, traded_at=6000),
        ]
        s.bulk_sync_mt5_journal_entries("account", trades_next, terminal_path="broker/terminal64.exe")
        after = {e["source_trade_id"]: e for e in s.list_journal_entries("default")}
        self.assertEqual(after["mt5:deal-win"]["status"], "breakeven")
        self.assertEqual(after["mt5:deal-loss"]["status"], "breakeven")
        self.assertEqual(after["mt5:deal-103"]["status"], "win")
        self.assertFalse(after["mt5:deal-103"]["status_edited"])

    def test_profile_namespaces_are_unique_and_exposed(self):
        import importlib
        import main

        ns_a = self.store.initialize_database()
        self.assertTrue(ns_a)
        self.assertEqual(self.store.initialize_database(), ns_a)
        with patch.object(main.app.state, "profile_namespace", ns_a, create=True):
            resp = main.browser_profile()
            self.assertEqual(resp.body.decode(), f'window.rawChartingNamespace="{ns_a}";')

        with tempfile.TemporaryDirectory() as other_dir:
            with patch.dict(os.environ, RAWCHARTING_DATA_DIR=str(Path(other_dir) / "profile")):
                import config
                import storage
                importlib.reload(config)
                importlib.reload(storage)
                ns_b = storage.initialize_database()
                self.assertTrue(ns_b)
                self.assertNotEqual(ns_a, ns_b)
                self.assertEqual(storage._db.path.name, "rawcharting.db")
            importlib.reload(config)
            importlib.reload(storage)

    def test_drawing_tool_defaults_and_templates_persist_and_reset(self):
        s = self.store
        initial = s.get_preferences()
        self.assertIsNone(initial["drawing_tool_defaults"])
        self.assertIsNone(initial["drawing_tool_templates"])

        saved = s.save_preferences(
            "EURUSD",
            "1h",
            drawing_tool_defaults={
                "trendline": {
                    "style": {"lineColor": "#ff0000", "lineWidth": 3},
                    "text": {"value": "should not persist", "color": "#00ff00", "size": 14},
                },
                "position": {"props": {"riskPercent": 2.5, "accountBalance": 50000}},
                " ": {"style": {"lineColor": "#000000"}},
                "broken": "not-a-dict",
                "empty_tool": {},
            },
            drawing_tool_templates={
                "trendline": [
                    {"name": "Setup A", "settings": {"style": {"lineColor": "#111111"}}},
                    {"name": "Setup A", "settings": {"style": {"lineColor": "#222222"}, "text": {"value": "drop me", "bold": True}}},
                    {"name": "   ", "settings": {"style": {"lineColor": "#333333"}}},
                ],
                "box": "invalid",
            },
        )
        self.assertEqual(
            saved["drawing_tool_defaults"],
            {
                "trendline": {
                    "style": {"lineColor": "#ff0000", "lineWidth": 3},
                    "text": {"color": "#00ff00", "size": 14},
                },
                "position": {"props": {"riskPercent": 2.5, "accountBalance": 50000}},
            },
        )
        self.assertEqual(
            saved["drawing_tool_templates"],
            {
                "trendline": [
                    {
                        "name": "Setup A",
                        "settings": {"style": {"lineColor": "#222222"}, "text": {"bold": True}},
                    }
                ]
            },
        )

        # Omitting drawing tool fields (None) preserves them, and invalid types do not wipe them.
        after_other_save = s.save_preferences("GBPUSD", "15m", theme="dark")
        self.assertEqual(after_other_save["drawing_tool_defaults"], saved["drawing_tool_defaults"])
        self.assertEqual(after_other_save["drawing_tool_templates"], saved["drawing_tool_templates"])

        after_invalid = s.save_preferences(
            "GBPUSD",
            "15m",
            drawing_tool_defaults="invalid",
            drawing_tool_templates=[],
        )
        self.assertEqual(after_invalid["drawing_tool_defaults"], saved["drawing_tool_defaults"])
        self.assertEqual(after_invalid["drawing_tool_templates"], saved["drawing_tool_templates"])

        # Resetting one tool keeps other customized tools intact.
        partial_reset = s.save_preferences(
            "GBPUSD",
            "15m",
            drawing_tool_defaults={"position": {"props": {"riskPercent": 2.5, "accountBalance": 50000}}},
        )
        self.assertEqual(
            partial_reset["drawing_tool_defaults"],
            {"position": {"props": {"riskPercent": 2.5, "accountBalance": 50000}}},
        )

        # Resetting the last customized tool or removing the last template persists {}.
        fully_reset = s.save_preferences(
            "GBPUSD",
            "15m",
            drawing_tool_defaults={},
            drawing_tool_templates={},
        )
        self.assertEqual(fully_reset["drawing_tool_defaults"], {})
        self.assertEqual(fully_reset["drawing_tool_templates"], {})
        self.assertEqual(s.get_preferences()["drawing_tool_defaults"], {})
        self.assertEqual(s.get_preferences()["drawing_tool_templates"], {})

        # Simulate fresh reload by clearing the in-process preferences cache.
        s._preferences_cache = None
        reloaded = s.get_preferences()
        self.assertEqual(reloaded["drawing_tool_defaults"], {})
        self.assertEqual(reloaded["drawing_tool_templates"], {})

    def test_incremental_sync_merges_cashflows_without_dropping_older_ops(self):
        store = self.store
        store.bind_journal_terminal("default", "terminal.exe", "acct")
        op_jan = dict(deal_ticket=101, op_type="DEPOSIT", time_ms=1000, amount=500.0, comment="Jan deposit")
        op_feb_old = dict(deal_ticket=102, op_type="WITHDRAWAL", time_ms=2000, amount=-50.0, comment="Old")
        op_feb_new = dict(deal_ticket=102, op_type="WITHDRAWAL", time_ms=2000, amount=-55.0, comment="Updated")
        op_mar = dict(deal_ticket=103, op_type="DEPOSIT", time_ms=3000, amount=100.0, comment="Mar deposit")

        # Full sync seeds both older cashflows.
        store.bulk_sync_mt5_journal_entries(
            "acct", [], terminal_path="terminal.exe", cashflows=[op_jan, op_feb_old], merge_cashflows=False
        )
        # Incremental sync with overlapping + new cashflow keeps op_jan, updates op_feb, adds op_mar.
        store.bulk_sync_mt5_journal_entries(
            "acct", [], terminal_path="terminal.exe", cashflows=[op_feb_new, op_mar], merge_cashflows=True
        )
        merged = store.journal_data("default")["cashflows"]["acct"]
        self.assertEqual([op["deal_ticket"] for op in merged], [101, 102, 103])
        self.assertEqual(merged[1]["amount"], -55.0)
        self.assertEqual(merged[1]["comment"], "Updated")

        # Incremental sync with empty cashflows keeps all prior records intact.
        store.bulk_sync_mt5_journal_entries(
            "acct", [], terminal_path="terminal.exe", cashflows=[], merge_cashflows=True
        )
        kept = store.journal_data("default")["cashflows"]["acct"]
        self.assertEqual([op["deal_ticket"] for op in kept], [101, 102, 103])

        # Full sync still replaces cashflows outright.
        store.bulk_sync_mt5_journal_entries(
            "acct", [], terminal_path="terminal.exe", cashflows=[op_mar], merge_cashflows=False
        )
        replaced = store.journal_data("default")["cashflows"]["acct"]
        self.assertEqual([op["deal_ticket"] for op in replaced], [103])
