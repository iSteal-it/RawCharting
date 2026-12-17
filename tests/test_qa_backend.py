import asyncio
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))


class TimeframeQATests(unittest.TestCase):
    def test_hour_canonicalization_and_month_distinction(self):
        import timeframes

        self.assertEqual(timeframes.normalize_timeframe("60m"), "1h")
        self.assertEqual(timeframes.normalize_timeframe("120m"), "2h")
        self.assertEqual(timeframes.normalize_timeframe("300m"), "5h")
        self.assertEqual(timeframes.normalize_timeframe("1440m"), "1D")
        self.assertIsNone(timeframes.normalize_timeframe("m"))
        self.assertIsNone(timeframes.parse_timeframe("m"))
        self.assertEqual(timeframes.normalize_timeframe("M"), "1M")
        self.assertEqual(timeframes.normalize_timeframe("1M"), "1M")


class NewsServiceQATests(unittest.TestCase):
    def test_parse_datetime_handles_invalid_values(self):
        import news_service

        self.assertEqual(news_service._parse_datetime_utc("not-a-date"), (None, False))
        self.assertEqual(news_service._parse_datetime_utc("999999999999"), (None, False))

    def test_safe_requests_get_rejects_redirect_without_location(self):
        import news_service

        resp = NS(status_code=302, headers={}, close=lambda: None)
        sess = news_service._get_http_session()
        with patch.object(sess, "get", return_value=resp):
            with self.assertRaisesRegex(ValueError, "Location"):
                news_service._safe_requests_get("https://example.com/feed", headers={}, timeout=5.0)

    def test_extract_detail_routes_by_hostname_not_query_param(self):
        import news_service

        item = {
            "id": "x1",
            "title": "Test Title",
            "url": "https://example.com/news?ref=economies.com",
            "summary": "Summary",
        }
        fake_resp = NS(
            status_code=200,
            text="<html><head><meta property='og:image' content='https://example.com/og.png'></head><body><article><p>Paragraph one from non-economies host.</p></article></body></html>",
            headers={"content-type": "text/html"},
            url="https://example.com/news?ref=economies.com",
            encoding="utf-8",
            raise_for_status=lambda: None,
        )
        with patch.object(news_service, "_cache_get_article", return_value=None), \
             patch.object(news_service, "_cache_put_article"), \
             patch.object(news_service, "_safe_requests_get", return_value=fake_resp) as get_mock:
            detail = news_service._extract_generic_article_detail_sync(item["url"], fallback_item=item)
        get_mock.assert_called_once()
        self.assertEqual(detail["title"], "Test Title")
        self.assertNotIn("external_note", detail)

    def test_rss_media_content_url_extracted_before_inline_content_image(self):
        import news_service

        rss = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <item>
              <guid>g1</guid>
              <title>EURUSD Outlook</title>
              <link>https://www.fxstreet.com/news/eurusd-202604011200</link>
              <pubDate>Wed, 01 Apr 2026 12:00:00 GMT</pubDate>
              <media:content url="https://cdn.example.com/media-hero.jpg" medium="image" />
              <description><![CDATA[<img src="https://cdn.example.com/inline-thumb.jpg"/><p>Body</p>]]></description>
            </item>
          </channel>
        </rss>"""
        parsed = news_service._parse_generic_rss_or_atom(
            {"id": "fxstreet", "name": "FXStreet", "type": "rss", "url": "https://www.fxstreet.com/rss/news"},
            rss,
        )
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0]["thumbnail_url"], "https://cdn.example.com/media-hero.jpg")


class TradingAndBridgeQATests(unittest.TestCase):
    def test_replay_ticks_preserve_order_and_exclude_next_interval(self):
        import mt5_bridge
        import numpy as np

        bridge = mt5_bridge.RawChartingMT5Bridge()
        offset = 7200000
        rows = np.array([(offset+t, bid, 12.0) for t, bid in
                         [(999, 8), (1000, 10), (1000, 9), (2000, 11)]],
                        dtype=[("time_msc", "i8"), ("bid", "f8"), ("last", "f8")])
        info = NS(name="TEST", chart_mode=0)
        with patch.object(bridge, "_ensure_connected_sync"), \
             patch.object(bridge, "_ensure_symbol_selected_sync", return_value=info), \
             patch.object(bridge, "_active_fixed_offset_ms", return_value=offset), \
             patch.object(mt5_bridge, "mt5", Mock(copy_ticks_range=Mock(return_value=rows))):
            self.assertEqual(bridge.replay_ticks_sync("TEST", 1000, 2000), [[1000, 10], [1000, 9]])
            info.chart_mode = 1
            self.assertEqual(bridge.replay_ticks_sync("TEST", 1000, 2000), [[1000, 12], [1000, 12]])

    def setUp(self):
        import trading as t

        self.t = t
        self.mt = self.enterContext(patch.object(t, "mt5", NS(**{
            k: v for k, v in vars(t.mt5).items() if k.isupper()
        })))
        self.status = dict(
            connected=True,
            account_login=42,
            account_mode="Demo",
            company="Pepperstone Limited",
            server="Pepperstone-Demo",
            active_terminal_path="42/terminal64.exe",
            account_balance=1000.0,
            account_equity=1000.0,
            account_currency="USD",
            server_time_ms=int(time.time() * 1000),
            server_offset_ms=7_200_000,  # +2h server offset
        )
        self.mt.account_info = Mock(return_value=NS(
            login=42, server="Pepperstone-Demo", company="Pepperstone Limited",
            trade_mode=0, trade_allowed=True, trade_expert=True,
            margin=0.0, margin_free=1000.0, margin_level=0.0, profit=0.0, leverage=100,
        ))
        self.mt.terminal_info = Mock(return_value=NS(
            connected=True, trade_allowed=True, tradeapi_disabled=False,
        ))
        self.mt.symbol_info = Mock(return_value=NS(
            name="XAUUSD", visible=True, digits=2, point=0.01,
            volume_min=0.01, volume_step=0.01, volume_max=100.0,
            trade_tick_size=0.25, trade_tick_value_profit=0.25, trade_tick_value_loss=0.25,
            trade_stops_level=50,  # 50 * 0.01 = 0.50 minimum stop distance
            trade_exemode=self.mt.SYMBOL_TRADE_EXECUTION_MARKET, filling_mode=3,
        ))
        self.mt.symbol_info_tick = Mock(return_value=NS(bid=2000.0, ask=2000.2))
        t._reviews.clear()
        t._plans.clear()
        t._notices.clear()

    def test_server_offset_applied_to_build_order_and_snapshot_times(self):
        utc_exp = int(time.time()) + 3600
        ticket = self.t.Ticket(kind="BUY_LIMIT", price=1990.0, volume=0.01, expires=utc_exp)
        built = self.t.build_order(
            "XAUUSD",
            ticket,
            (self.mt.ORDER_TYPE_BUY_LIMIT, False, self.mt.TRADE_ACTION_PENDING),
            server_offset_sec=7200,
        )
        self.assertEqual(built["expiration"], utc_exp + 7200)

        base_sec = 1_700_000_000
        pos = NS(ticket=10, symbol="XAUUSD", type=self.mt.POSITION_TYPE_BUY, volume=0.01, price_open=1995.0, sl=0.0, tp=0.0, profit=0.0, swap=0.0, time=base_sec + 7200)
        order = NS(ticket=11, symbol="XAUUSD", type=self.mt.ORDER_TYPE_BUY_LIMIT, volume_current=0.01, price_open=1990.0, sl=0.0, tp=0.0, price_stoplimit=0.0, time_expiration=utc_exp + 7200)
        self.mt.positions_get = Mock(return_value=[pos])
        self.mt.orders_get = Mock(return_value=[order])
        snap = self.t.snapshot("XAUUSD", self.status)
        self.assertEqual(snap["positionTimes"][10], base_sec * 1000)
        self.assertEqual(snap["orders"][0][8], utc_exp)

    def test_validate_stops_level_and_decimal_trailing_quantization(self):
        info = self.mt.symbol_info("XAUUSD")
        pos = NS(ticket=12, symbol="XAUUSD", type=self.mt.POSITION_TYPE_BUY, price_open=2000.0, sl=1998.0, tp=2010.0, volume=0.02)
        with self.assertRaises(ValueError):
            self.t.validate_plan(self.t.Ticket(kind="PLAN", ticket=12, trail=0.25), pos, info)

        acct = self.t.identity(self.status)
        self.mt.symbol_info_tick = Mock(return_value=NS(bid=2003.13, ask=2003.33))
        self.mt.positions_get = Mock(return_value=[pos])
        self.mt.order_check = Mock(return_value=NS(retcode=0, margin_free=1000.0))
        self.mt.order_send = Mock(return_value=NS(retcode=self.mt.TRADE_RETCODE_DONE, order=0, deal=0, comment="done"))
        self.t._plans[12] = {
            "account": acct,
            "symbol": "XAUUSD",
            "fingerprint": (self.t.KINDS[pos.type], pos.price_open, pos.volume),
            "settings": {"trail": 1.0, "targets": []},
        }
        with patch.object(self.t, "connect", return_value=self.status):
            self.t.service_plans(acct)
        sent = self.mt.order_send.call_args.args[0]
        # 2003.13 - 1.0 = 2002.13 -> quantized to 0.25 tick size => 2002.25
        self.assertEqual(sent["sl"], 2002.25)

    def test_mt5_bridge_account_switch_clears_caches_and_sltp_clear_overwrites(self):
        import mt5_bridge

        bridge = mt5_bridge.RawChartingMT5Bridge()
        bridge._symbol_meta_cache["EURUSD"] = {"digits": 5}
        bridge._d1_cache["EURUSD"] = [{"time": 1}]
        bridge._rates_cache[("EURUSD", "1m")] = [{"time": 1}]
        bridge._genesis_miss_cache["EURUSD"] = 1.0
        bridge._sec_poll_cache["EURUSD"] = {}
        bridge._log_sltp_cache["1"] = {}
        bridge._last_pos_sltp_poll_mono = 999.0
        bridge._current_account_key = "111|Broker-A"

        bridge.terminal_path = "C:\\MT5\\terminal64.exe"
        bridge.terminal_path_norm = "c:\\mt5\\terminal64.exe"
        bridge._initialized = True
        fake_acct = NS(login=222, server="Broker-B", company="Broker", name="User", currency="USD", balance=500.0, equity=500.0, trade_mode=0)
        fake_term = NS(connected=True, name="MetaTrader 5", path="C:\\MT5\\terminal64.exe", data_path="C:\\MT5")
        fake_mt5 = NS(
            terminal_info=lambda: fake_term,
            account_info=lambda: fake_acct,
        )
        with tempfile.TemporaryDirectory() as td:
            prof = Path(td) / "prof"
            with patch.dict(os.environ, RAWCHARTING_DATA_DIR=str(prof)):
                with patch.dict(sys.modules):
                    for name in ("config", "storage"):
                        sys.modules.pop(name, None)
                    import storage
                    storage.initialize_database()
                    with patch.object(mt5_bridge, "storage", storage), \
                         patch.object(mt5_bridge, "mt5", fake_mt5), \
                         patch.object(bridge, "_is_active_target_pid_alive", return_value=True):
                        bridge._ensure_connected_sync()

                    self.assertEqual(bridge._current_account_key, "222|Broker-B")
                    self.assertEqual(bridge._symbol_meta_cache, {})
                    self.assertEqual(bridge._d1_cache, {})
                    self.assertEqual(bridge._rates_cache, {})
                    self.assertEqual(bridge._genesis_miss_cache, {})
                    self.assertEqual(bridge._sec_poll_cache, {})
                    self.assertEqual(bridge._log_sltp_cache, {})
                    self.assertEqual(bridge._last_pos_sltp_poll_mono, 0.0)

                    bridge._force_shutdown()
                    self.assertEqual(bridge._current_account_key, "")

                    storage.upsert_mt5_sltp_cache(222, "Broker-B", {9001: (1.09, 1.11)})
                    cached = storage.get_mt5_sltp_cache(222, "Broker-B")[9001]
                    self.assertEqual((cached["sl"], cached["tp"]), (1.09, 1.11))
                    with patch.object(mt5_bridge, "storage", storage):
                        bridge._journal_only = False
                        bridge._record_live_positions_sltp_sync(
                            {"account_login": 222, "server": "Broker-B"},
                            [NS(identifier=9001, ticket=9001, sl=0.0, tp=0.0)],
                        )
                    cleared = storage.get_mt5_sltp_cache(222, "Broker-B")[9001]
                    self.assertEqual((cleared["sl"], cleared["tp"]), (None, None))


class StorageAndMainQATests(unittest.TestCase):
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
        mods = patch.dict(sys.modules)
        mods.start()
        self.addCleanup(mods.stop)
        for name in ("config", "storage"):
            sys.modules.pop(name, None)
        import config
        config.ROOT_DIR = self.root
        config.RUNTIME_DIR = self.legacy
        config.UPDATES_DIR = self.legacy / "updates"
        import storage
        storage.initialize_database()
        self.cfg = config
        self.store = storage

    def test_pip_override_rejects_bool_and_non_finite_and_cache_rollback_on_io_error(self):
        self.store.save_journal_entry({"id": "t1", "symbol": "EURUSD"})
        for bad in (True, False, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                self.store.recalculate_journal_pips("default", {"EURUSD": 0.0001}, overrides={"t1": bad})
            with self.assertRaises(ValueError):
                self.store.restore_journal_copy({
                    "name": "Copy",
                    "entries": [{"id": "t1", "symbol": "EURUSD"}],
                    "pip_overrides": {"t1": bad},
                })

        initial_prefs = self.store.get_preferences()
        with patch.object(self.store, "_write_json", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                self.store.save_preferences("EURUSD", "1m", theme="light")
        self.assertEqual(self.store.get_preferences()["theme"], initial_prefs["theme"])

    def test_main_journal_validation_error_codes_and_live_hub(self):
        import main

        self.assertEqual(main._journal_value_error(ValueError("Journal not found")).status_code, 404)
        self.assertEqual(main._journal_value_error(ValueError("Locked by another terminal")).status_code, 409)
        self.assertEqual(main._journal_value_error(ValueError("Invalid input")).status_code, 400)

        req_default = main.JournalEntrySaveRequest(symbol="EURUSD")
        self.assertIsNone(req_default.pip_manual)
        req_true = main.JournalEntrySaveRequest(symbol="EURUSD", pip_manual=True)
        self.assertIs(req_true.pip_manual, True)

        main.app.state.profile_namespace = "test-ns-qa"
        with patch.object(main, "storage", self.store):
            js_resp = main.browser_profile()
            self.assertIn('"test-ns-qa"', js_resp.body.decode("utf-8"))

            with self.assertRaises(main.HTTPException) as ctx:
                main.save_journal_review("   ", {"foo": "bar"})
            self.assertEqual(ctx.exception.status_code, 400)

            for call in (
                lambda: main.recalculate_pips(main.JournalPipRequest(journal_id=" ", sizes={}, overrides={}, visible=True)),
                lambda: main.bind_journal_terminal(main.JournalTerminalRequest(journal_id=" ", path="x", account_key="")),
                lambda: main.journal_replay("   ", "entry1"),
            ):
                with self.assertRaises(main.HTTPException) as ctx:
                    asyncio.run(call())
                self.assertEqual(ctx.exception.status_code, 400)

        async def test_hub_and_ws():
            hub = main.LiveHub()

            class DummyHubWS:
                async def accept(self):
                    pass

                async def send_json(self, _data):
                    pass

            gate = asyncio.Event()
            hub._task = asyncio.create_task(gate.wait())
            cid = await hub.register(DummyHubWS(), "EURUSD", "1m")
            self.assertTrue(hub._wake_event.is_set())
            await hub.update_client(cid, symbol=12345, tf=["bad"])
            self.assertEqual(hub._clients[cid].symbol, "EURUSD")
            self.assertEqual(hub._clients[cid].tf, "1m")
            await hub.unregister(cid)
            gate.set()
            await hub.stop_all()

            from fastapi import WebSocketDisconnect
            frames = ['"just-a-string"', '[1, 2, 3]', '{"type":"ping"}']

            class FakeWS:
                async def accept(self):
                    pass

                async def receive_text(self):
                    if frames:
                        return frames.pop(0)
                    raise WebSocketDisconnect(code=1000)

                async def send_json(self, _data):
                    pass

            with patch.object(main.hub, "register", return_value=999), \
                 patch.object(main.hub, "update_client"), \
                 patch.object(main.hub, "unregister"):
                await main.ws_live(FakeWS(), symbol="EURUSD", tf="1m")

        asyncio.run(test_hub_and_ws())

    def test_updater_redirect_and_retry_download_lifecycle(self):
        import updater

        with patch.object(updater.requests, "get", return_value=NS(status_code=302, headers={}, close=lambda: None)):
            with self.assertRaisesRegex(ValueError, "Location"):
                updater._safe_github_get(
                    "https://github.com/iSteal-it/RawCharting/releases/download/v1.4.0/app.zip",
                    headers={},
                    timeout=5.0,
                )

        mgr = updater.UpdateManager()
        with patch.object(updater, "_safe_github_get", side_effect=ValueError("Redirect missing Location")):
            mgr._download_and_stage_sync(
                "https://github.com/iSteal-it/RawCharting/releases/download/v1.4.0/app.zip",
                {"version": "1.4.0", "tag_name": "v1.4.0"},
            )
        self.assertEqual(mgr.get_status()["status"], "error")
        self.assertIn("Location", mgr.get_status()["error"])

        async def test_retry_and_stop():
            gate = asyncio.Event()

            async def fake_check():
                await gate.wait()

            with patch.object(mgr, "check_and_download_once", side_effect=fake_check):
                mgr._update_state(update_available=True, status="error")
                await mgr.retry_download()
                self.assertIsNotNone(mgr._task)
                await mgr.stop()
                self.assertIsNone(mgr._task)

        asyncio.run(test_retry_and_stop())

    def test_ai_agent_preserves_empty_turn_skill_list(self):
        import ai_agent

        agent = ai_agent.GeminiChartAgent(Mock())
        self.store.save_ai_settings(
            api_key="k",
            model="m",
            thinking_level="HIGH",
            active_skill_ids=["saved-skill"],
            provider="google",
        )
        saved_settings = self.store.get_ai_settings(include_secret=True)
        sess = ai_agent.AISession(
            session_id="s1",
            active_symbol="EURUSD",
            active_tf="1m",
            connection=saved_settings["connection"],
            turn_skill_ids=[],
        )
        agent._sessions["s1"] = sess
        self.store.save_skill(name="Saved", instructions="Do X", description="Desc", skill_id="saved-skill", enabled=True)

        captured = {}

        async def fake_drive_turn(**kwargs):
            captured["active_skill_ids"] = kwargs["active_skill_ids"]
            return {"session_id": "s1", "assistant": "ok"}

        with patch.object(ai_agent, "storage", self.store), \
             patch.object(agent, "_drive_turn", side_effect=fake_drive_turn):
            res = asyncio.run(agent.submit_tool_results(
                session_id="s1",
                results=[],
                model="m",
                thinking_level="HIGH",
                active_skill_ids=None,
                chart_context={},
            ))
        self.assertEqual(res["assistant"], "ok")
        self.assertEqual(captured["active_skill_ids"], [])


if __name__ == "__main__":
    unittest.main()
