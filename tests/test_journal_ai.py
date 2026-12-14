import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from ai_agent import GeminiChartAgent, types


class JournalAITests(unittest.IsolatedAsyncioTestCase):
    async def test_provider_guard_and_tool_isolation(self):
        agent = GeminiChartAgent(None)
        settings = dict(connection="active",provider="custom",model="example",api_key="",tools=True,thinking_level="LOW")
        reply = types.Content(role="model",parts=[types.Part.from_text(text="Mock response")])
        with patch("ai_agent.storage.get_ai_settings",return_value=settings), \
             patch("ai_agent.storage.list_skills",return_value=[
                 dict(id="review",name="Risk",instructions="Review risk"),
                 dict(id="stats",name="Stats",instructions="Analyze stats"),
                 dict(id="skip",name="Ignored",instructions="Unused skill")]), \
             patch("ai_agent.storage.get_journal_settings",return_value={}), \
             patch("ai_agent.request_model",return_value=reply) as model:
            for connection, journal in [("changed","book"),("active","other")]:
                with self.assertRaises(ValueError):
                    await agent.journal_chat("book",connection,"Review",[],{"journal":journal})
            model.assert_not_called()
            result = await agent.journal_chat("book","active","Review",[],{"journal":"book","rows":[123]})
            self.assertEqual(result["text"],"Mock response")
            self.assertEqual(agent._sessions,{})
            self.assertFalse(model.call_args.args[0]["tools"])
            self.assertEqual(model.call_args.args[-1],[])
            self.assertIn("123",model.call_args.args[3][0].parts[0].text)
            await agent.journal_chat("book","active","Review @Stats",[],{"journal":"book"},
                snapshot_base64="data:image/png;base64,AQID",active_skill_ids=["review"])
            prompt = model.call_args.args[2]
            self.assertIn("Review risk",prompt)
            self.assertIn("Analyze stats",prompt)
            self.assertNotIn("Unused skill",prompt)
            self.assertEqual(model.call_args.args[3][0].parts[-1].inline_data.data,bytes([1,2,3]))
