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

    def test_noop_sync_and_pruning(self):
        self.cfg.ensure_data_dirs()
        sync = self.store.bulk_sync_mt5_journal_entries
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
