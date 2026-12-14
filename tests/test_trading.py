import sys
import unittest
from pathlib import Path
from datetime import datetime, timezone
from types import SimpleNamespace as NS
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import trading as t


def status(company="Pepperstone Limited", server="Pepperstone-Demo", login=42):
    return dict(connected=True, account_login=login, account_mode="Demo", company=company,
                server=server, active_terminal_path=f"{login}/terminal64.exe",
                server_time_ms=int(datetime(2026,12,14,12,tzinfo=timezone.utc).timestamp()*1000))


class TradingTests(unittest.TestCase):
    def setUp(self):
        # Replace all terminal I/O. Only constant values are taken from the installed package.
        self.mt = self.enterContext(patch.object(t, "mt5", NS(**{
            k:v for k,v in vars(t.mt5).items() if k.isupper()
        })))
        from unittest.mock import Mock
        self.status = status()
        self.account = t.identity(self.status)
        self.connect = self.enterContext(patch.object(t, "read_journal_terminal", return_value=(self.status,None)))
        self.mt.account_info = Mock(return_value=NS(login=42, server=self.account.server, company=self.account.company,
                                                   trade_mode=0, trade_allowed=True, trade_expert=True))
        self.mt.terminal_info = Mock(return_value=NS(connected=True, trade_allowed=True, tradeapi_disabled=False))
        self.mt.symbol_info = Mock(return_value=NS(name="XAUUSD",volume_min=.01,volume_step=.01,volume_max=100,
            trade_tick_size=.01, trade_exemode=self.mt.SYMBOL_TRADE_EXECUTION_MARKET,filling_mode=3))
        self.mt.symbol_info_tick = Mock(return_value=NS(bid=4700.,ask=4700.3))
        self.mt.order_check = Mock(return_value=NS(retcode=0,margin_free=500))
        self.mt.order_send = Mock(return_value=NS(retcode=self.mt.TRADE_RETCODE_PLACED,order=123,deal=0,
                                                comment="placed",volume=0,price=0))
        self.req = t.TradeRequest(chart=self.account,account=self.account,symbol='XAUUSD',
                                 ticket=t.Ticket(kind='BUY_STOP',price=4800,volume=.01))
        t._reviews.clear()
        t._plans.clear()
        t._notices.clear()

    def position(self):
        from unittest.mock import Mock
        p = NS(ticket=12, symbol='XAUUSD', price_open=4690., sl=4680., tp=4750., volume=.04,
               type=self.mt.POSITION_TYPE_BUY)
        self.mt.positions_get = Mock(return_value=[p])
        self.mt.symbol_info.return_value.digits = 2
        return p

    def test_protection_partial_and_expiring_order_review(self):
        import time
        self.position()
        self.req.ticket=t.Ticket(kind='PROTECT',ticket=12,volume=.04,sl=4690,tp=4750)
        t.trade('review',self.req)
        order=self.mt.order_check.call_args.args[0]
        self.assertEqual((order['action'],order['sl'],order['tp']),(self.mt.TRADE_ACTION_SLTP,4690,4750))
        self.req.ticket=t.Ticket(kind='CLOSE',ticket=12,expected=.04,volume=.01)
        t.trade('review',self.req)
        order=self.mt.order_check.call_args.args[0]
        self.assertEqual((order['position'],order['volume'],order['type']),(12,.01,self.mt.ORDER_TYPE_SELL))
        self.req.ticket.expected=.03
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.mt.orders_get=lambda ticket:[NS(ticket=ticket,symbol='XAUUSD',type=self.mt.ORDER_TYPE_BUY_LIMIT,
            volume_current=.01,price_open=4690,sl=0,tp=0,price_stoplimit=0,time_expiration=0,type_time=0)]
        self.req.ticket=t.Ticket(kind='MODIFY',ticket=44,expected=4690,price=4680,volume=.01,expires=int(time.time()+3600))
        t.trade('review',self.req)
        order=self.mt.order_check.call_args.args[0]
        self.assertEqual((order['action'],order['order'],order['type_time']),
                         (self.mt.TRADE_ACTION_MODIFY,44,self.mt.ORDER_TIME_SPECIFIED))
        self.req.ticket.expires=1
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.mt.order_send.assert_not_called()

    def test_mock_managed_exits_do_not_repeat_or_follow_another_account(self):
        p=self.position()
        self.req.ticket=t.Ticket(kind='PLAN',ticket=12,volume=.04,trail=4,targets=[(4710,.01),(4720,.03)])
        self.req.token=t.trade('review',self.req)['token']
        self.assertFalse(t._plans)
        t.trade('send',self.req)
        self.mt.order_send.assert_not_called()
        self.mt.order_send.return_value.retcode=self.mt.TRADE_RETCODE_DONE
        self.assertTrue(t.service_plans(self.account))
        self.assertEqual(self.mt.order_send.call_args.args[0]['sl'],4696)
        p.sl=4696
        self.mt.symbol_info_tick.return_value=NS(bid=4699,ask=4699.3)
        t.service_plans(self.account)
        self.mt.order_send.assert_called_once()
        self.mt.symbol_info_tick.return_value=NS(bid=4711,ask=4711.3)
        self.assertTrue(t.service_plans(self.account))
        self.assertEqual(self.mt.order_send.call_args.args[0]['volume'],.01)
        p.volume=.03
        self.mt.symbol_info_tick.return_value=NS(bid=4721,ask=4721.3)
        self.assertFalse(t.service_plans(self.account))
        self.assertEqual(self.mt.order_send.call_args.args[0]['volume'],.03)
        self.assertEqual(self.mt.order_send.call_count,3)
        self.req.ticket=t.Ticket(kind='PLAN',ticket=12,volume=.03,trail=3)
        self.req.token=t.trade('review',self.req)['token']
        t.trade('send',self.req)
        self.assertFalse(t.service_plans(self.account.model_copy(update={'login':77})))
        self.assertEqual(self.mt.order_send.call_count,3)

    def test_failed_management_does_not_retry(self):
        self.position()
        self.req.ticket=t.Ticket(kind='PLAN',ticket=12,volume=.04,trail=3)
        self.req.token=t.trade('review',self.req)['token']
        t.trade('send',self.req)
        self.mt.order_send.return_value=None
        self.assertFalse(t.service_plans(self.account))
        self.assertFalse(t.service_plans(self.account))
        self.mt.order_send.assert_called_once()
        self.assertIn("Unknown result",t._notices[-1][1])

    def test_stop_plan_after_trail_moves_or_trading_is_disabled(self):
        p = self.position()
        self.req.ticket = t.Ticket(kind='PLAN',ticket=12,volume=.04,trail=3)
        self.req.token = t.trade('review',self.req)['token']
        self.assertTrue(t.trade('send',self.req)['managed'])
        self.req.ticket = t.Ticket(kind='PLAN',ticket=12,volume=.04)
        self.req.token = t.trade('review',self.req)['token']
        p.sl = 4696.
        self.mt.terminal_info.return_value.tradeapi_disabled = True
        self.assertFalse(t.trade('send',self.req)['managed'])
        self.assertFalse(t.service_plans(self.account))
        self.mt.order_send.assert_not_called()

    def test_only_selected_terminal_and_login_can_be_used(self):
        for change in (dict(path="other/terminal64.exe"),dict(login=43),dict(server="Pepperstone-Live")):
            self.req.account = self.account.model_copy(update=change)
            for action in ("snapshot", "history", "review", "send"):
                with self.assertRaisesRegex(ValueError, "exact terminal"):
                    t.trade(action, self.req)
        self.connect.assert_not_called()
        self.mt.order_send.assert_not_called()

    def test_xauusd_buy_limit_correction(self):
        self.mt.symbol_info_tick.return_value = NS(bid=3712.91, ask=3713.04)
        self.req.ticket = t.Ticket(kind="BUY_LIMIT", volume=.01, price=7010, sl=7009)
        with self.assertRaisesRegex(ValueError, r"Buy Limit entry 7010.*below the Ask of 3713\.04"):
            t.trade("review", self.req)
        self.mt.order_check.assert_not_called()
        self.req.ticket = t.Ticket(kind="BUY_LIMIT", volume=.01, price=3710, sl=3709)
        t.trade("review", self.req)
        order = self.mt.order_check.call_args.args[0]
        self.assertEqual((order["price"], order["sl"], order["type"]), (3710, 3709, self.mt.ORDER_TYPE_BUY_LIMIT))
        self.mt.order_send.assert_not_called()

    def test_all_entry_types_checked_without_sending(self):
        for k in ['BUY','SELL','BUY_LIMIT','SELL_LIMIT','BUY_STOP','SELL_STOP','BUY_STOP_LIMIT','SELL_STOP_LIMIT']:
            buy = k.startswith('BUY')
            price = (4800 if buy == ('STOP' in k) else 4600) if '_' in k else None
            limit = (4750 if buy else 4650) if k.endswith('STOP_LIMIT') else None
            self.req.ticket = t.Ticket(kind=k,price=price,limit=limit,volume=.01,sl=4400 if buy else 4900)
            t.trade('review',self.req)
            order = self.mt.order_check.call_args.args[0]
            self.assertEqual(order['type'],getattr(self.mt,'ORDER_TYPE_'+k))
            self.assertEqual(order.get('stoplimit'),limit)
            if price:
                self.assertEqual(order['type_filling'],self.mt.ORDER_FILLING_RETURN)
        self.mt.order_send.assert_not_called()

    def test_mock_pending_once(self):
        self.req.token = t.trade('review',self.req)['token']
        self.mt.order_send.assert_not_called()
        self.req.ticket = None
        self.assertEqual(t.trade('send',self.req)['order'],123)
        with self.assertRaises(ValueError):
            t.trade('send',self.req)
        self.mt.order_send.assert_called_once()
        order = self.mt.order_send.call_args.args[0]
        self.assertEqual((order['action'],order['price'],order['symbol']), (self.mt.TRADE_ACTION_PENDING,4800,'XAUUSD'))

    def test_account_switch_expiry_disabled_and_quote_move(self):
        self.req.token = t.trade('review',self.req)['token']
        with patch.object(t.time,'monotonic',return_value=10**15), self.assertRaises(ValueError):
            t.trade('send',self.req)
        self.req.token = t.trade('review',self.req)['token']
        self.mt.symbol_info_tick.return_value.ask = 4810
        with self.assertRaises(ValueError):
            t.trade('send',self.req)
        self.mt.symbol_info_tick.return_value.ask = 4700.3
        self.req.token = t.trade('review',self.req)['token']
        self.mt.account_info.return_value.login = 1234
        with self.assertRaises(ValueError):
            t.trade('send',self.req)
        self.mt.account_info.return_value.login = 42
        self.mt.terminal_info.return_value.tradeapi_disabled = True
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.mt.order_send.assert_not_called()

    def test_wrong_broker_exact_symbol_size_and_check_failure(self):
        self.req.chart = t.identity(status("IC Markets", "ICMarkets-Live"))
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.req.chart = self.account
        self.req.symbol = 'XAUUSD.a'
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.req.symbol = 'XAUUSD'
        self.req.ticket.volume = .015
        with self.assertRaises(ValueError):
            t.trade('review',self.req)
        self.req.ticket.volume = .01
        self.mt.order_check.return_value = NS(retcode=10019,comment='Insufficient funds')
        with self.assertRaisesRegex(ValueError,'Insufficient'):
            t.trade('review',self.req)
        self.mt.order_send.assert_not_called()

    def test_position_and_pending_management_review_only(self):
        positions = {
            15: NS(ticket=15, symbol="XAUUSD", volume=.01, type=self.mt.POSITION_TYPE_BUY),
            16: NS(ticket=16, symbol="XAUUSD", volume=.02, type=self.mt.POSITION_TYPE_SELL),
        }
        self.mt.positions_get = lambda ticket: [positions[ticket]]
        self.mt.orders_get = lambda ticket: [NS(ticket=ticket, symbol="XAUUSD", type=self.mt.ORDER_TYPE_BUY_STOP,
                                                 volume_current=.01, price_open=4800)]
        for kind, expected in [('CLOSE', self.mt.TRADE_ACTION_DEAL), ('CLOSE_BY', self.mt.TRADE_ACTION_CLOSE_BY),
                               ('CANCEL', self.mt.TRADE_ACTION_REMOVE)]:
            self.req.ticket = t.Ticket(kind=kind, ticket=15, volume=.01, opposite=16)
            checked = t.trade('review', self.req)
            self.assertTrue(checked['details'])
            self.assertEqual(self.mt.order_check.call_args.args[0]['action'], expected)
        self.mt.order_send.assert_not_called()

    def test_broker_toolbar_snapshot_does_not_query_history(self):
        from unittest.mock import Mock
        self.status.update(account_balance=200, account_equity=201, account_currency='USD')
        self.mt.account_info.return_value.__dict__.update(
            margin=5, margin_free=196, margin_level=4020, leverage=100, profit=1)
        self.mt.symbol_info.return_value.__dict__.update(
            visible=True, point=.01, trade_stops_level=10, trade_tick_value_profit=1, trade_tick_value_loss=1)
        p=self.position()
        p.time, p.profit, p.swap=1734567890, 1, 0
        self.mt.orders_get=Mock(return_value=[])
        self.mt.history_deals_get=Mock()
        data=t.trade('snapshot', self.req)
        self.assertEqual((data['margin'],data['free'],data['floating']), (5,196,1))
        self.assertEqual(data['positionTimes'][12],p.time*1000)
        self.assertEqual((data['digits'],data['tickSize'],data['stopDistance']), (2,.01,.1))
        self.mt.history_deals_get.assert_not_called()

    def test_history_server_ranges(self):
        from unittest.mock import Mock
        self.mt.history_deals_get = Mock(return_value=[])
        for period, expected in [('today',(14,14)),('yesterday',(13,13)),('3',(12,14)),('7',(8,14))]:
            self.req.period = period
            t.trade('history',self.req)
            start,end = self.mt.history_deals_get.call_args.args
            self.assertEqual((start.day,end.day),expected)
        self.req.period='custom'
        self.req.start=datetime(2026,12,1).date()
        self.req.end=datetime(2026,12,14).date()
        self.assertTrue(t.trade('history',self.req)['older'])
        self.req.page=1
        result=t.trade('history',self.req)
        self.assertEqual((result['first'],result['end'],result['older']),('2026-12-01','2026-12-07',False))
