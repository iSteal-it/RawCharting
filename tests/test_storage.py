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

    def test_large_note_index_reads_only_requested_bodies(self):
        self.cfg.ensure_data_dirs()
        store = self.store
        rows = [dict(id=f"n{i}", title=f"Saved {i}", preview="text") for i in range(10000)]
        rows[-1].pop("preview")
        store._write_notes_index(rows)
        store._write_json(self.cfg.NOTES_DIR / "n9999.json",
                          dict(content_html="<p>Legacy &amp; searchable</p>", title="Saved 9999"))
        with patch.object(store, "_read_json", wraps=store._read_json) as reads:
            self.assertEqual(len(store.note_index()), 10000)
            self.assertEqual(reads.call_count, 1)
            bodies = store.note_bodies(["n9999", "n9999", "index", "absent"])
            self.assertEqual([n["id"] for n in bodies], ["n9999"])
            self.assertEqual(reads.call_count, 2)
            self.assertEqual(store.note_index("legacy &"), [rows[-1]])
            self.assertEqual(store.note_index("searchable"), [rows[-1]])
            self.assertEqual(reads.call_count, 5)
        snap = '<div data-snapshot="true" data-symbol="EURUSD"><div>View</div><img></div>'
        self.assertEqual(store._note_preview(snap), "[Snapshot] EURUSD")
        self.assertEqual(store._note_preview(snap + "<p>Trade plan</p>"), "Trade plan")
        saved = store.save_note("New", "<p>find me</p>")
        result = store.note_index("FIND ME")
        self.assertEqual(result[0]["id"], saved["id"])
        self.assertNotIn("content_html", result[0])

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
