import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from mt5_bridge import RawChartingMT5Bridge, RawChartingMT5Error


class TradeHistoryTests(unittest.TestCase):
    def read(self, deals, positions, include_open=True):
        bridge = RawChartingMT5Bridge()
        self.addCleanup(bridge._executor.shutdown)
        bridge._detected_offset_ms = 0
        with patch.object(bridge, "_ensure_connected_sync", return_value={}), \
             patch("mt5_bridge.mt5") as terminal:
            terminal.history_deals_get.return_value = deals
            terminal.positions_get.return_value = positions
            return bridge.get_trade_history_sync("*", 1000, 2000, include_open)

    def test_failed_query_is_not_an_empty_snapshot(self):
        for deals, positions, code in [(None, (), "HISTORY_UNAVAILABLE"),
                                       ((), None, "POSITIONS_UNAVAILABLE")]:
            with self.assertRaises(RawChartingMT5Error) as ctx:
                self.read(deals, positions)
            self.assertEqual(ctx.exception.code, code)

    def test_empty_and_closed_only_snapshots(self):
        self.assertEqual(self.read((), ())["open_positions"], [])
        self.assertEqual(self.read((), None, False)["closed_trades"], [])
