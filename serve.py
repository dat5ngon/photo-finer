"""Local dev server for site/ with correct MIME types (Windows maps .mjs to text/plain).

Usage: python serve.py [port] [--mock-feedback]
--mock-feedback turns ratings on against a same-origin stand-in for the feedback Worker that logs each rating.
"""

import functools
import http.server
import json
import sys
from pathlib import Path

SITE = Path(__file__).resolve().parent / "site"
SAFE_PLACE = SITE.parent.parent / "safe-place"  # next to this repository, as on the live site
MOCK_ENDPOINT = "/api/ratings"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".json": "application/json",
        ".webmanifest": "application/manifest+json",
        ".onnx": "application/octet-stream",
    }
    mock_feedback = False

    def translate_path(self, path):
        if path.startswith("/safe-place/") and "/." not in path:
            inside = super().translate_path(path[len("/safe-place") :])
            return str(SAFE_PLACE / Path(inside).relative_to(SITE)) + ("/" if path.split("?")[0].endswith("/") else "")
        return super().translate_path(path)

    def do_GET(self):
        if self.mock_feedback and self.path.split("?")[0] == "/config.json":
            self._send_json(200, {"feedbackUrl": MOCK_ENDPOINT})
            return
        super().do_GET()

    def do_POST(self):
        if not (self.mock_feedback and self.path == MOCK_ENDPOINT):
            self._send_json(404, {"error": "not found"})
            return
        length = min(int(self.headers.get("Content-Length") or 0), 4096)
        body = self.rfile.read(length).decode("utf-8", errors="replace")
        print(f"rating received: {body}", flush=True)
        self.send_response(204)
        self.end_headers()

    def _send_json(self, status, data):
        payload = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # the default of 5 refuses connections when several browsers load the app at once


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    port = int(args[0]) if args else 8080
    Handler.mock_feedback = "--mock-feedback" in sys.argv
    handler = functools.partial(Handler, directory=str(SITE))
    with Server(("127.0.0.1", port), handler) as server:
        print(f"Serving {SITE} at http://localhost:{port}{' with mock feedback' if Handler.mock_feedback else ''}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
