import sys
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from mt5_bridge import RawChartingMT5Bridge, RawChartingMT5Error, read_journal_terminal


class TradeHistoryTests(unittest.TestCase):
    def test_scale_in_partial_reversal_and_fee_conservation(self):
        import MetaTrader5 as m
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        reader._detected_offset_ms = 0
        def deal(i, entry, side, volume, price, pnl=0):
            return SimpleNamespace(time_msc=10000+i, ticket=i, position_id=99, entry=entry, type=side,
                volume=volume, price=price, profit=pnl, commission=-volume, fee=-volume/2, swap=-1 if i==4 else 0)
        deals = [deal(1,m.DEAL_ENTRY_IN,m.DEAL_TYPE_BUY,1,100),
                 deal(2,m.DEAL_ENTRY_IN,m.DEAL_TYPE_BUY,1,104),
                 deal(3,m.DEAL_ENTRY_OUT,m.DEAL_TYPE_SELL,1,108,6),
                 deal(4,m.DEAL_ENTRY_INOUT,m.DEAL_TYPE_SELL,3,110,8),
                 deal(5,m.DEAL_ENTRY_OUT,m.DEAL_TYPE_BUY,2,105,10)]
        rows, pos = reader._reconstruct_trades_for_position(deals[::-1],None,"NAS.b")
        self.assertIsNone(pos)
        self.assertEqual([(r["side"],r["open_price"],r["lots"]) for r in rows],
                         [("BUY",102,1),("BUY",102,1),("SELL",110,2)])
        self.assertEqual(sum(r["net_pnl"] for r in rows),11)

    def test_equity_marks_only_completed_bars_on_locked_symbol(self):
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        account = dict(connected=True, account_login=1, server="A")
        req = dict(account="1|A", equity={"BTCUSD.pro":(61000,185000)}, step=1)
        chart = dict(resolved_symbol="BTCUSD.pro", bars=[{"time":i*60000,"close":i} for i in range(4)])
        path = "broker/terminal64.exe"
        with patch("mt5_bridge._journal_bridge", reader), \
             patch.object(reader, "get_status_sync", return_value=account), \
             patch.object(reader, "_verify_terminal_identity", return_value=account) as verify, \
             patch("mt5_bridge.mt5.symbol_info",return_value=SimpleNamespace(trade_tick_size=.01,trade_tick_value=.02)), \
             patch.object(reader, "get_bars_sync", return_value=chart):
            result, error = read_journal_terminal(path,req)
            self.assertIsNone(error)
            self.assertEqual(result["quotes"]["BTCUSD.pro"],{"factor":2,"prices":[[120000,1,0],[180000,2,0]]})
            verify.return_value = dict(account,server="B")
            self.assertIsNone(read_journal_terminal(path,req)[0])
            verify.return_value = account
            chart["resolved_symbol"] = "BTCUSD"
            self.assertIsNone(read_journal_terminal(path,req)[0])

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

    def test_journal_never_falls_back_to_another_terminal(self):
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        with patch("mt5_bridge._journal_bridge", reader), \
             patch("mt5_bridge.storage.get_terminal_settings", return_value={}), \
             patch.object(reader, "_scan_running_mt5_terminals", return_value=[{"norm_path": "other"}]), \
             patch("mt5_bridge.mt5") as terminal:
            path = "missing/terminal64.exe"
            status, error = read_journal_terminal(path, None)
            self.assertIsNone(error)
            self.assertFalse(status["connected"])
            _, error = read_journal_terminal(path, ("*", 1000, 2000, True))
            self.assertEqual(error["code"], "NOT_RUNNING")
            terminal.initialize.assert_not_called()

    def test_replay_requires_locked_login_and_exact_symbol_and_clips_bars(self):
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        account = dict(connected=True, account_login=1, server="A")
        request = dict(account="1|A", symbol="BTCUSD.pro", start=61000, end=185000)
        bars = [{"time": i * 60000} for i in range(5)]
        chart = dict(resolved_symbol="BTCUSD.pro", bars=bars)
        with patch("mt5_bridge._journal_bridge", reader), \
             patch.object(reader, "get_status_sync", return_value=account), \
             patch.object(reader, "_verify_terminal_identity", return_value=account) as verify, \
             patch.object(reader, "get_bars_sync", return_value=chart) as get_bars:
            path = "broker/terminal64.exe"
            self.assertIsNone(read_journal_terminal(path, dict(request, account="1|B"))[0])
            get_bars.assert_not_called()
            result, error = read_journal_terminal(path, request)
            self.assertIsNone(error)
            self.assertEqual(result["bars"], bars[1:4])
            get_bars.assert_called_once_with("BTCUSD.pro", "1m", 5, 185000)
            get_bars.return_value = dict(chart, resolved_symbol="BTCUSD")
            self.assertIsNone(read_journal_terminal(path, request)[0])
            get_bars.return_value = chart
            verify.return_value = dict(account, account_login=2)
            self.assertIsNone(read_journal_terminal(path, request)[0])

    def test_replay_native_frames_follow_broker_clock_and_clip_to_trade(self):
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        account = dict(connected=True, account_login=1, server="A")
        minute = 60000
        offset = 120 * minute
        midnight = 20000 * 1440 * minute - offset
        start = midnight + 17 * minute + 500
        end = midnight + 1450 * minute
        with patch("mt5_bridge._journal_bridge", reader), \
             patch.object(reader, "_active_fixed_offset_ms", return_value=offset), \
             patch.object(reader, "get_status_sync", return_value=account), \
             patch.object(reader, "_verify_terminal_identity", return_value=account), \
             patch.object(reader, "get_bars_sync") as get_bars:
            for tf, size in zip(("1m","5m","15m","30m","1h","4h","1D"),(1,5,15,30,60,240,1440)):
                with self.subTest(tf=tf):
                    interval = size * minute
                    shift = offset if tf == "1D" else 0
                    stamps = range(midnight-interval, end+interval+1, interval)
                    get_bars.return_value = dict(resolved_symbol="XAUUSD.b", bars=[dict(time=t+shift) for t in stamps])
                    result, error = read_journal_terminal("broker/terminal64.exe", dict(
                        account="1|A",symbol="XAUUSD.b",start=start,end=end,timeframe=tf))
                    self.assertIsNone(error)
                    self.assertEqual(result["timeframe"],tf)
                    self.assertEqual([bar["time"] for bar in result["bars"]],
                                     [t for t in stamps if t+interval>start and t<=end])
                    get_bars.assert_called_with("XAUUSD.b",tf,(end-start)//interval+3,end+shift)

    def test_journal_rejects_account_change_during_read(self):
        reader = RawChartingMT5Bridge(journal_only=True)
        self.addCleanup(reader._executor.shutdown)
        with patch("mt5_bridge._journal_bridge", reader), \
             patch.object(reader, "get_trade_history_sync", return_value={"account_login": 1, "server": "A"}), \
             patch.object(reader, "_verify_terminal_identity", return_value={"account_login": 2, "server": "A"}):
            result, error = read_journal_terminal("broker/terminal64.exe", ("*", 1000, 2000, True))
            self.assertIsNone(result)
            self.assertEqual(error["code"], "ACCOUNT_CHANGED")
