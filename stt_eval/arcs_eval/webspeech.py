"""Measures the browser's Web Speech API, which only exists inside a browser.

This serves a page that plays each clip into the browser's speech recognition and sends
back every caption update. The updates are scored and saved exactly like the other
providers' results, into the same file.
"""

import json
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .providers import Event
from .run import done_already, load_manifest, record, score

PAGE = Path(__file__).with_name("webspeech.html")
NAME = "web speech"


def serve(testset: Path, runs: int, out: Path, port: int, limit: int | None = None) -> None:
    clips = {clip["id"]: clip for clip in load_manifest(testset)[:limit]}
    out.parent.mkdir(parents=True, exist_ok=True)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args) -> None:
            pass

        def _send(self, body: bytes, content_type: str, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path == "/":
                self._send(PAGE.read_bytes(), "text/html; charset=utf-8")
            elif self.path == "/jobs":
                done = done_already(out)
                jobs = [
                    {"clip": clip["id"], "file": clip["file"], "run": run, "duration_s": clip["duration_s"]}
                    for run in range(1, runs + 1) for clip in clips.values()
                    if (NAME, clip["id"], run) not in done
                ]
                self._send(json.dumps(jobs).encode(), "application/json")
            elif self.path.startswith("/clips/") and ".." not in self.path:
                file = testset / self.path.lstrip("/")
                if file.is_file():
                    self._send(file.read_bytes(), "audio/wav")
                else:
                    self._send(b"not found", "text/plain", 404)
            else:
                self._send(b"not found", "text/plain", 404)

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            clip = clips[body["clip"]]
            row = record(clip, NAME, "cloud (browser vendor)", body["run"])
            row["mode"] = body.get("mode")
            row["browser"] = self.headers.get("User-Agent", "")
            if body.get("error"):
                row["error"] = body["error"]
            else:
                row.update(score(clip, [Event(t, text, final) for t, text, final in body["events"]]))
            with out.open("a", encoding="utf-8") as results:
                results.write(json.dumps(row) + "\n")
            outcome = row.get("error") or f"WER {row['wer']:.0%}, first caption {row['first_caption_ms']} ms"
            print(f"run {body['run']} {clip['id']:<24} {outcome}")
            self._send(b"{}", "application/json")

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://localhost:{port}/"
    print(f"Open {url} in Chrome or Edge and press Start. Results go to {out}. Press Ctrl+C here when it has finished.")
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
