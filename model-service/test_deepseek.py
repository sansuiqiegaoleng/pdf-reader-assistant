import unittest

from pydantic import ValidationError

from deepseek import SelectionRequest


class ChatRequestTest(unittest.TestCase):
    def test_plain_question_with_sources(self):
        payload = SelectionRequest(prompt="总结", history=[], passages=["讲义第 3 页"])
        body = payload.upstream_body()
        self.assertNotIn("讲义", body["instructions"])
        content = body["input"][0]["content"]
        self.assertIn("[1]", content[0]["text"])
        self.assertIn("总结", content[-1]["text"])

    def test_selection_follows_previous_dialogue(self):
        history = [{"role": "user", "content": "问题"}, {"role": "assistant", "content": "回答"}]
        image = "data:image/jpeg;base64,YQ=="
        request = SelectionRequest(prompt="解释", history=history, image=image, page=2)
        messages = request.upstream_body()["input"]
        self.assertEqual(messages[:-1], history)
        self.assertEqual(messages[-1]["content"][1]["image_url"], image)

    def test_invalid_context(self):
        for extra in ({"image": ""}, {"page": 1}, {"passages": ["x"] * 6},
                      {"history": [{"role": "assistant", "content": "回答"}]}):
            with self.assertRaises(ValidationError):
                SelectionRequest.model_validate({"history": [], "prompt": "问题", **extra})
