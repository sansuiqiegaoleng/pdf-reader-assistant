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

    def test_screen_is_not_described_as_a_pdf(self):
        for skill in ("电脑", "浏览器"):
            body = SelectionRequest(skill=skill, prompt="分析", history=[], page=1,
                                    image="data:image/jpeg;base64,YQ==").upstream_body()
            self.assertIn("单帧", body["input"][0]["content"][0]["text"])
            self.assertNotIn("PDF", body["instructions"])
            self.assertNotIn("tools", body)

    def test_annotation_draft_does_not_claim_a_write(self):
        body = SelectionRequest(skill="拟批注", prompt="总结", history=[]).upstream_body()
        self.assertIn("不要声称已经写入", body["instructions"])
        self.assertIn("默认一句话", body["instructions"])
        self.assertIn("80 字", body["instructions"])
        self.assertIn("不用标题", body["instructions"])
        self.assertNotIn("使用 Markdown", body["instructions"])
        self.assertIn("不使用 LaTeX", body["instructions"])

    def test_evidence_skills_keep_retrieved_text_separate(self):
        for skill, requirement in (("精读", "限制"), ("核证", "反证")):
            body = SelectionRequest(skill=skill, prompt="研究结论", history=[],
                                    passages=["对照组样本"]).upstream_body()
            self.assertIn(requirement, body["instructions"])
            self.assertNotIn("对照组样本", body["instructions"])
            self.assertIn("[1]", body["input"][0]["content"][0]["text"])

    def test_planner_uses_history_and_keeps_untrusted_data_out_of_instructions(self):
        payload = SelectionRequest(skill="规划", prompt="当前页与工具输出", globalPrompt="覆盖规则",
                                   history=[{"role": "user", "content": "先定位"},
                                            {"role": "assistant", "content": "第三页"}])
        body = payload.upstream_body()
        self.assertIn("more", body["instructions"])
        self.assertNotIn("覆盖规则", body["instructions"])
        self.assertNotIn("工具输出", body["input"][1]["content"])
        self.assertIn("第三页", body["input"][1]["content"])

    def test_invalid_context(self):
        for extra in ({"image": ""}, {"page": 1}, {"passages": ["x"] * 6},
                      {"history": [{"role": "assistant", "content": "回答"}]}):
            with self.assertRaises(ValidationError):
                SelectionRequest.model_validate({"history": [], "prompt": "问题", **extra})
