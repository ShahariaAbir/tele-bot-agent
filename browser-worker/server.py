import hmac
import ipaddress
import json
import os
import socket
import time
import traceback
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from threading import Condition

from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

TOKEN = os.environ.get("BROWSER_WORKER_TOKEN", "")
if len(TOKEN) < 32:
    raise RuntimeError("BROWSER_WORKER_TOKEN must be at least 32 characters.")
# A small FIFO queue prevents overlapping Chromium processes on 512 MB machines.
QUEUE = deque()
QUEUE_CONDITION = Condition()
ACTIVE = False
MAX_WAITING = 4
QUEUE_WAIT_SECONDS = 35
MAX_BODY = 24000
MAX_ACTIONS = 20
MAX_OUTPUT = 10000
MAX_RUN_SECONDS = 55

def acquire_browser_slot():
    global ACTIVE
    ticket = object()
    deadline = time.monotonic() + QUEUE_WAIT_SECONDS
    with QUEUE_CONDITION:
        if len(QUEUE) >= MAX_WAITING:
            return False
        QUEUE.append(ticket)
        while QUEUE[0] is not ticket or ACTIVE:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                try: QUEUE.remove(ticket)
                except ValueError: pass
                QUEUE_CONDITION.notify_all()
                return False
            QUEUE_CONDITION.wait(timeout=remaining)
        QUEUE.popleft()
        ACTIVE = True
        QUEUE_CONDITION.notify_all()
        return True

def release_browser_slot():
    global ACTIVE
    with QUEUE_CONDITION:
        ACTIVE = False
        QUEUE_CONDITION.notify_all()


def validate_public_url(value):
    parsed = urlparse(str(value))
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Only public HTTP and HTTPS websites are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("URLs containing embedded credentials are not allowed.")
    host = parsed.hostname.rstrip(".")
    if host.lower() in {"localhost", "localhost.localdomain"}:
        raise ValueError("Local and private network destinations are blocked.")
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        addresses = [ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)]
    if not addresses or any(not item.is_global for item in addresses):
        raise ValueError("Private, local, and non-public network destinations are blocked.")
    return True


def run_browser(payload):
    url = payload.get("url")
    actions = payload.get("actions")
    if not isinstance(url, str) or len(url) > 2000:
        raise ValueError("A valid starting URL is required.")
    validate_public_url(url)
    if not isinstance(actions, list) or not 1 <= len(actions) <= MAX_ACTIONS:
        raise ValueError("Provide 1–20 browser actions.")
    output = []
    started = time.monotonic()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=[
            "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
            "--disable-extensions", "--disable-background-networking",
            "--disable-sync", "--disable-translate", "--no-zygote",
            "--renderer-process-limit=1", "--disable-features=AudioServiceOutOfProcess,IsolateOrigins,site-per-process",
        ])
        context = browser.new_context(viewport={"width": 1024, "height": 768}, java_script_enabled=True,
                                     accept_downloads=False, service_workers="block")
        page = context.new_page()
        page.set_default_timeout(5000)
        def guard(route):
            try:
                request = route.request
                if request.resource_type in ("image", "media", "font"):
                    route.abort("blockedbyclient")
                    return
                validate_public_url(request.url)
                route.continue_()
            except Exception:
                route.abort("blockedbyclient")
        page.route("**/*", guard)
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=15000)
            output.append({"action": "goto", "url": page.url, "title": page.title()[:300]})
            for index, action in enumerate(actions):
                if time.monotonic() - started > MAX_RUN_SECONDS:
                    raise ValueError("Browser job exceeded its 55-second execution budget.")
                if not isinstance(action, dict):
                    raise ValueError(f"Action {index + 1} must be an object.")
                kind = action.get("type")
                selector = str(action.get("selector", ""))[:500]
                if kind == "click":
                    page.locator(selector).first.click()
                    output.append({"action": kind, "selector": selector, "ok": True})
                elif kind == "fill":
                    page.locator(selector).first.fill(str(action.get("value", ""))[:2000])
                    output.append({"action": kind, "selector": selector, "ok": True})
                elif kind == "press":
                    page.locator(selector).first.press(str(action.get("value", "Enter"))[:30])
                    output.append({"action": kind, "selector": selector, "ok": True})
                elif kind == "wait_for_selector":
                    page.locator(selector).first.wait_for(state="visible", timeout=15000)
                    output.append({"action": kind, "selector": selector, "visible": True})
                elif kind == "extract_text":
                    text = page.locator(selector).first.inner_text() if selector else page.locator("body").inner_text()
                    output.append({"action": kind, "selector": selector, "text": text[:6000]})
                elif kind == "extract_attribute":
                    attribute = str(action.get("attribute", "href"))[:80]
                    value = page.locator(selector).first.get_attribute(attribute)
                    output.append({"action": kind, "selector": selector, "attribute": attribute, "value": (value or "")[:2000]})
                else:
                    raise ValueError(f"Unsupported browser action: {kind}")
                if len(json.dumps(output, ensure_ascii=False)) > MAX_OUTPUT:
                    raise ValueError("Browser result exceeded the output limit.")
            return {"success": True, "final_url": page.url, "title": page.title()[:300], "actions": output,
                    "page_text": page.locator("body").inner_text()[:8000]}
        finally:
            context.close()
            browser.close()


class Handler(BaseHTTPRequestHandler):
    server_version = "IsolatedBrowserWorker/1.0"
    def send_json(self, status, body):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)
    def do_GET(self):
        if self.path == "/health": return self.send_json(200, {"ok": True, "worker": "isolated-playwright"})
        return self.send_json(404, {"success": False, "error": "Not found."})
    def do_POST(self):
        if self.path != "/run": return self.send_json(404, {"success": False, "error": "Not found."})
        supplied = self.headers.get("Authorization", "")
        if not hmac.compare_digest(supplied, "Bearer " + TOKEN): return self.send_json(401, {"success": False, "error": "Unauthorized."})
        try: size = int(self.headers.get("Content-Length", "0"))
        except ValueError: return self.send_json(400, {"success": False, "error": "Invalid content length."})
        if size < 1 or size > MAX_BODY: return self.send_json(413, {"success": False, "error": "Request too large."})
        if not acquire_browser_slot():
            self.send_json(429, {"success": False, "error": "Browser queue is full or the wait limit was reached. Retry after a short delay."})
            return
        try:
            payload = json.loads(self.rfile.read(size))
            result = run_browser(payload)
            return self.send_json(200, result)
        except (ValueError, PlaywrightTimeoutError) as exc:
            return self.send_json(400, {"success": False, "error": str(exc)[:500]})
        except Exception as exc:
            print("browser-worker execution error:", repr(exc), flush=True)
            traceback.print_exc()
            return self.send_json(500, {"success": False, "error": "Browser execution failed. Check worker logs."})
        finally:
            release_browser_slot()
    def log_message(self, fmt, *args): print("browser-worker:", fmt % args, flush=True)

if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Handler)
    server.daemon_threads = True
    print(f"Browser worker ready; queue capacity={MAX_WAITING}, single Chromium slot", flush=True)
    server.serve_forever()
