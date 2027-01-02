"""Local SenseVoice inference. Run this file once to install the model."""
from functools import cache
import hashlib
from pathlib import Path
import shutil
import tempfile
import threading
from urllib.request import urlopen

ROOT = Path.home() / ".cache" / "pdf-reader" / "sensevoice-20240717"
URL = "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/"
FILES = {
    "model.int8.onnx": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
}
RATE = 16000
MAX_BYTES = RATE * 2 * 31
_lock = threading.Lock()


def valid(path):
    if not path.is_file():
        return False
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest() == FILES[path.name]


def install():
    ROOT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        for name in FILES:
            if valid(ROOT / name):
                continue
            print("Downloading", name, flush=True)
            path = Path(temp) / name
            with urlopen(URL + name, timeout=60) as response, path.open("wb") as output:
                shutil.copyfileobj(response, output)
            if not valid(path):
                raise RuntimeError(f"Invalid checksum for {name}")
            path.replace(ROOT / name)
    print("SenseVoice ready:", ROOT)


@cache
def recognizer():
    import sherpa_onnx

    if not all(valid(ROOT / name) for name in FILES):
        raise FileNotFoundError("SenseVoice")
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(ROOT / "model.int8.onnx"), tokens=str(ROOT / "tokens.txt"),
        num_threads=4, language="zh", use_itn=True,
    )


def transcribe(pcm):
    import numpy as np

    if len(pcm) < RATE // 2 or len(pcm) > MAX_BYTES or len(pcm) % 2:
        return ""
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    if np.max(np.abs(samples)) < 0.003:
        return ""
    with _lock:
        model = recognizer()
        stream = model.create_stream()
        # Give the recognizer quiet context at both push-to-talk boundaries.
        stream.accept_waveform(RATE, np.pad(samples, RATE // 4))
        model.decode_stream(stream)
        return stream.result.text.strip()


if __name__ == "__main__":
    install()
