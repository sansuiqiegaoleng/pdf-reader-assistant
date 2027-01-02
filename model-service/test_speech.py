import unittest
from unittest.mock import patch

import speech


class SpeechTest(unittest.TestCase):
    def test_invalid_and_silent_pcm_skip_inference(self):
        with patch.object(speech, "recognizer") as load:
            for pcm in (b"", bytes(16001), bytes(32000), bytes(speech.MAX_BYTES + 2)):
                self.assertEqual(speech.transcribe(pcm), "")
            load.assert_not_called()

    def test_pcm_conversion_and_transcript(self):
        with patch.object(speech, "recognizer") as load:
            model = load.return_value
            stream = model.create_stream.return_value
            stream.result.text = " 中文测试。 "
            self.assertEqual(speech.transcribe(b"\x00\x40" * 16000), "中文测试。")
            rate, samples = stream.accept_waveform.call_args.args
            self.assertEqual(rate, 16000)
            self.assertEqual(samples[0], 0)
            self.assertEqual(samples[len(samples) // 2], 0.5)
            model.decode_stream.assert_called_once_with(stream)
