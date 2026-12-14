import asyncio
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import ai_agent
import storage


class ProviderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.file = Path(tmp.name) / "ai.json"
        for ctx in (
            patch.object(storage, "AI_SETTINGS_FILE", self.file),
            patch.object(storage, "_ai_settings_cache", None),
            patch.object(storage, "ensure_data_dirs"),
            patch.object(storage, "list_skills", return_value=[
                {"id": "a", "name": "sample", "instructions": "Use numbered notes."}
            ]),
        ):
            ctx.start()
            self.addCleanup(ctx.stop)

    def test_legacy_key_and_custom_isolation(self):
        self.file.write_text(json.dumps({"api_key": "example-legacy", "model": "legacy"}))
        a = storage.save_ai_settings(provider="custom", endpoint="https://example.test/v1",
                                     model="a", api_key="example-custom")
        self.assertNotIn("example-custom", json.dumps(a))
        self.assertNotIn("example-legacy", json.dumps(a))
        b = storage.save_ai_settings(provider="custom", endpoint="http://localhost:1234/v1", model="b")
        self.assertFalse(b["has_api_key"])
        storage.save_ai_settings(provider="google")
        self.assertEqual(storage.get_ai_settings(True)["api_key"], "example-legacy")
        storage.save_ai_settings(provider="custom", endpoint=a["endpoint"])
        self.assertEqual(storage.get_ai_settings(True)["api_key"], "example-custom")
        storage.save_ai_settings(clear_api_key=True)
        self.assertFalse(storage.get_ai_settings()["has_api_key"])
        with self.assertRaises(ValueError):
            storage.save_ai_settings(provider="custom", endpoint="http://external.test", model="a")

    @patch("ai_providers.requests.post")
    def test_chat_tools_and_skills(self, post):
        for provider in ("openai", "anthropic"):
            with self.subTest(provider=provider):
                storage.save_ai_settings(provider=provider, model="test", api_key="example-key")
                agent = ai_agent.GeminiChartAgent(Mock())
                if provider == "openai":
                    first = {"choices": [{"message": {"tool_calls": [
                        {"id": "c1", "function": {"name": "get_chart_state", "arguments": "{}"}}]}}]}
                    last = {"choices": [{"message": {"content": "Done"}}]}
                else:
                    first = {"content": [{"type": "tool_use", "id": "c1", "name": "get_chart_state", "input": {}}]}
                    last = {"content": [{"type": "text", "text": "Done"}]}
                post.side_effect = [Mock(status_code=200, json=Mock(return_value=v)) for v in (first, last)]
                kwargs = dict(model=None, thinking_level=None, active_skill_ids=[], chart_context={})
                turn = asyncio.run(agent.start_chat(session_id=None, message="@sample", **kwargs))
                self.assertEqual(turn["status"], "tool_calls")
                result = asyncio.run(agent.submit_tool_results(session_id=turn["session_id"], results=[
                    {"id": "c1", "name": "get_chart_state", "response": {"ok": True}}], **kwargs))
                self.assertEqual(result["text"], "Done")
                payload = post.call_args.kwargs["json"]
                self.assertIn("Use numbered notes.", json.dumps(payload))
                if provider == "openai":
                    self.assertEqual(payload["messages"][-2]["tool_call_id"], "c1")
                else:
                    self.assertEqual(payload["messages"][-1]["content"][0]["tool_use_id"], "c1")
                self.assertFalse(post.call_args.kwargs["allow_redirects"])
                storage.save_ai_settings(provider="custom", endpoint="https://example.test/v1", model="other")
                with self.assertRaisesRegex(ValueError, "provider changed"):
                    asyncio.run(agent.start_chat(session_id=turn["session_id"], message="test", **kwargs))

    @patch.object(ai_agent.GeminiChartAgent, "_call_model_with_guard")
    def test_google_uses_existing_adapter(self, guard):
        storage.save_ai_settings(provider="google", model="example", api_key="example-google")
        reply = ai_agent.types.Content(role="model", parts=[ai_agent.types.Part.from_text(text="Hello")])
        guard.return_value = (Mock(candidates=[Mock(content=reply)], function_calls=[]), "example")
        result = asyncio.run(ai_agent.GeminiChartAgent(Mock()).start_chat(
            session_id=None, message="test", model=None, thinking_level=None,
            active_skill_ids=[], chart_context={}))
        self.assertEqual(result["text"], "Hello")
        self.assertEqual(guard.call_args.kwargs["api_key"], "example-google")

    @patch("ai_providers.requests.post")
    def test_restores_recent_chat_only_for_missing_session(self, post):
        storage.save_ai_settings(provider="custom", endpoint="http://localhost:8000/v1",
                                 model="local", tools=False)
        post.return_value.status_code = 200
        post.return_value.json.return_value = {"choices": [{"message": {"content": "ok"}}]}
        agent = ai_agent.GeminiChartAgent(Mock())
        history = [{"role": "user", "text": "Previous question"},
                   {"role": "model", "text": "Previous answer"}]
        for message in ("Follow up", "Continue"):
            asyncio.run(agent.start_chat(session_id="restored", message=message, model=None,
                                         thinking_level=None, active_skill_ids=[],
                                         chart_context={}, history=history))
            messages = post.call_args.kwargs["json"]["messages"]
            self.assertEqual(sum(m["content"] == "Previous answer" for m in messages), 1)

    @patch("ai_providers.requests.post")
    def test_text_only(self, post):
        storage.save_ai_settings(provider="custom", endpoint="http://localhost:8000/v1",
                                 model="local", tools=False)
        post.return_value.status_code = 200
        post.return_value.json.return_value = {"choices": [{"message": {"content": "ok"}}]}
        agent = ai_agent.GeminiChartAgent(Mock())
        asyncio.run(agent.start_chat(session_id=None, message="hello", model=None,
                                     thinking_level=None, active_skill_ids=[], chart_context={}))
        self.assertNotIn("tools", post.call_args.kwargs["json"])
        self.assertNotIn("Authorization", post.call_args.kwargs["headers"])
        self.assertEqual(post.call_args.args[0], "http://localhost:8000/v1/chat/completions")


if __name__ == "__main__":
    unittest.main()
