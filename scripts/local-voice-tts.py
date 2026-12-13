"""Loopback-only local Piper TTS service for QORVYNA voice replies."""
from __future__ import annotations

import io
import json
import os
import re
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from piper_tts import PiperVoice

VOICE_DIR = Path(os.environ.get("QORVYNA_TTS_VOICE_DIR", Path(os.environ["LOCALAPPDATA"]) / "QORVYNA" / "voices"))
PORT = int(os.environ.get("QORVYNA_TTS_PORT", "5081"))
MODELS = {
    "bn": VOICE_DIR / "bn_BD-google-medium.onnx",
    "en": VOICE_DIR / "en_US-lessac-medium.onnx",
}
voices: dict[str, PiperVoice] = {}
voice_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    server_version = "QorvynaLocalVoice/1.0"

    def log_message(self, _format: str, *_args: object) -> None:
        return

    def send_json(self, status: int, value: dict[str, object]) -> None:
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path != "/health":
            self.send_json(404, {"error": "not_found"})
            return
        self.send_json(200, {"ok": True, "provider": "local-piper", "languages": list(voices)})

    def do_POST(self) -> None:
        if self.path != "/synthesize":
            self.send_json(404, {"error": "not_found"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size < 1 or size > 16_384:
                self.send_json(413, {"error": "invalid_size"})
                return
            payload = json.loads(self.rfile.read(size))
            text = re.sub(r"\s+", " ", str(payload.get("text", ""))).strip()
            if not text or len(text) > 6000:
                self.send_json(400, {"error": "invalid_text"})
                return
            language = str(payload.get("language", "auto")).lower()
            key = "bn" if language.startswith("bn") or (language == "auto" and re.search(r"[\u0980-\u09ff]", text)) else "en"
            voice = voices.get(key)
            if voice is None:
                self.send_json(503, {"error": "voice_not_loaded"})
                return
            audio = io.BytesIO()
            with voice_lock, wave.open(audio, "wb") as wav:
                voice.synthesize_wav(text, wav)
            body = audio.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, TypeError, json.JSONDecodeError):
            self.send_json(400, {"error": "invalid_request"})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            self.send_json(500, {"error": "synthesis_failed"})


def main() -> None:
    missing = [str(path) for path in MODELS.values() if not path.is_file()]
    if missing:
        raise SystemExit("Missing local TTS voice model(s): " + ", ".join(missing))
    # Piper model sidecars hold phoneme/voice configuration.
    for lang, path in MODELS.items():
        config = Path(str(path) + ".json")
        if not config.is_file():
            raise SystemExit(f"Missing voice config: {config}")
        voices[lang] = PiperVoice.load(str(path), config_path=str(config))
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"QORVYNA local Piper TTS ready on 127.0.0.1:{PORT} ({', '.join(voices)})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
