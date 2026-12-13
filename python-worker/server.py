import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Lock
from safe_runner import execute, SafeExecutionError

TOKEN = os.environ.get("PYTHON_WORKER_TOKEN", "")
if len(TOKEN) < 32:
    raise RuntimeError("PYTHON_WORKER_TOKEN must be set to at least 32 characters.")
BUSY = Lock()
MAX_BODY = 14000

class Handler(BaseHTTPRequestHandler):
    server_version = "RestrictedPythonWorker/1.0"

    def send_json(self, status, body):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/health":
            return self.send_json(200, {"ok": True, "worker": "restricted-python", "mode": "ast-interpreter"})
        return self.send_json(404, {"success": False, "error": "Not found."})

    def do_POST(self):
        if self.path != "/execute":
            return self.send_json(404, {"success": False, "error": "Not found."})
        supplied = self.headers.get("Authorization", "")
        if not hmac.compare_digest(supplied, "Bearer " + TOKEN):
            return self.send_json(401, {"success": False, "error": "Unauthorized."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.send_json(400, {"success": False, "error": "Invalid content length."})
        if size < 1 or size > MAX_BODY:
            return self.send_json(413, {"success": False, "error": "Request body is too large."})
        try:
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict): raise SafeExecutionError("Request must be a JSON object.")
            if not BUSY.acquire(blocking=False):
                return self.send_json(429, {"success": False, "error": "Worker is busy; retry shortly."})
            try:
                result = execute(payload)
            finally:
                BUSY.release()
            return self.send_json(200, result)
        except (SafeExecutionError, ValueError, TypeError, KeyError, IndexError, ZeroDivisionError, OverflowError) as exc:
            return self.send_json(400, {"success": False, "error": str(exc)[:500]})
        except Exception:
            return self.send_json(500, {"success": False, "error": "Worker execution failed."})

    def log_message(self, fmt, *args):
        print("python-worker:", fmt % args, flush=True)

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    HTTPServer(("0.0.0.0", port), Handler).serve_forever()
