import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from mt5_bridge import RawChartingMT5Bridge


class PriceAlertTests(unittest.TestCase):
    def test_off_chart_quotes_follow_chart_mode_without_loading_bars(self):
        bridge = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(bridge._executor.shutdown)
        bridge._detected_offset_ms = 0

        def info(symbol):
            return SimpleNamespace(name=symbol, chart_mode=int(symbol == 'LAST'))

        def quote(symbol):
            return None if symbol == 'MISSING' else SimpleNamespace(bid=101, last=102)

        with (
            patch.object(bridge, '_ensure_connected_sync', return_value={}),
            patch.object(bridge, '_ensure_symbol_selected_sync', side_effect=info),
            patch.object(bridge, '_update_server_clock_sync', return_value=(1000, 1000)),
            patch('mt5_bridge.mt5.positions_get', return_value=[]),
            patch('mt5_bridge.mt5.symbol_info_tick', side_effect=quote) as tick,
            patch('mt5_bridge.mt5.copy_rates_from_pos') as bars,
        ):
            result = bridge.poll_active_snapshot_sync(set(), [], {'BID', 'LAST', 'MISSING'})
        self.assertEqual(result['alert_prices'], {'BID': 101, 'LAST': 102})
        self.assertEqual(tick.call_count, 3)
        bars.assert_not_called()
