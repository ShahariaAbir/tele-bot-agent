#!/usr/bin/env python3
"""Detached, resumable OpenCode/Codex CLI runner for the InstaBox VM."""
import argparse
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path

DEFAULT_MAX_RUNTIME = 21600
MAX_RESULT = 9000
SECRET_PATTERNS = [
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*"), r"\1[REDACTED]"),
    (re.compile(r"(?i)(api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|secret)\s*[:=]\s*[^\s,;]+"), r"\1=[REDACTED]"),
]


def redact(value):
    text = str(value or "")
    for pattern, replacement in SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def atomic_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    temp.chmod(0o600)
    temp.replace(path)


def walk_for(obj, names):
    if isinstance(obj, dict):
        for key in names:
            value = obj.get(key)
            if isinstance(value, (str, int)) and value:
                return str(value)
        for value in obj.values():
            found = walk_for(value, names)
            if found:
                return found
    elif isinstance(obj, list):
        for value in obj:
            found = walk_for(value, names)
            if found:
                return found
    return None


def collect_text(obj, out):
    if isinstance(obj, dict):
        for key in ("text", "content", "message"):
            value = obj.get(key)
            if isinstance(value, str) and value.strip():
                out.append(value.strip())
        for value in obj.values():
            collect_text(value, out)
    elif isinstance(obj, list):
        for value in obj:
            collect_text(value, out)


def parse_event_line(line, status, extracted):
    try:
        event = json.loads(line)
        found = walk_for(event, ("thread_id", "threadId", "sessionID", "session_id", "sessionId"))
        if found:
            status["session_id"] = found
        collect_text(event, extracted)
        if isinstance(event, dict):
            event_type = str(event.get("type", ""))
            if event_type in ("turn.completed", "session.idle", "step_finish"):
                status["last_event"] = event_type
    except Exception:
        return


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", choices=["codex", "opencode"], required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--cwd", required=True)
    parser.add_argument("--workspace", default="/workspace")
    parser.add_argument("--prompt-file", required=True)
    parser.add_argument("--status-file", required=True)
    parser.add_argument("--log-file", required=True)
    parser.add_argument("--session-id", default="")
    parser.add_argument("--mode", choices=["implementation", "review", "exploration"], default="implementation")
    parser.add_argument("--timeout-seconds", type=int, default=DEFAULT_MAX_RUNTIME)
    args = parser.parse_args()
    max_runtime = max(60, min(86400, args.timeout_seconds))

    cwd = Path(args.cwd).resolve()
    workspace = Path(args.workspace or os.environ.get("AGENT_WORKSPACE", "/workspace")).resolve()
    if cwd != workspace and workspace not in cwd.parents:
        raise SystemExit("Working directory must be inside the configured agent workspace.")
    prompt_path = Path(args.prompt_file).resolve()
    run_dir = Path(args.status_file).resolve().parent
    if run_dir != Path(args.log_file).resolve().parent:
        raise SystemExit("Status and log files must share a run directory.")
    if not prompt_path.is_file():
        raise SystemExit("Prompt file is missing.")
    prompt = prompt_path.read_text(encoding="utf-8")
    cwd.mkdir(parents=True, exist_ok=True)
    run_dir.mkdir(parents=True, exist_ok=True)
    run_dir.chmod(0o700)
    prompt_path.unlink(missing_ok=True)  # prompt is no longer needed once loaded
    status = {
        "run_id": args.run_id, "provider": args.provider, "status": "starting",
        "session_id": args.session_id or None, "pid": os.getpid(),
        "started_at": time.time(), "updated_at": time.time(), "exit_code": None,
        "summary": "", "error": None,
    }
    atomic_json(args.status_file, status)
    Path(args.status_file).chmod(0o600)

    if args.provider == "codex":
        sandbox_args = ["--sandbox", "read-only"] if args.mode in ("review", "exploration") else ["--approve-for-me"]
        if args.session_id:
            command = ["codex", "exec", "resume", args.session_id, "--json", "--skip-git-repo-check", *sandbox_args, "-"]
        else:
            command = ["codex", "exec", "--json", "--skip-git-repo-check", *sandbox_args, "-"]
        stdin_text = prompt
    else:
        agent_name = "plan" if args.mode in ("review", "exploration") else "build"
        command = ["opencode", "run", "--format", "json", "--agent", agent_name, "--auto"]
        if args.session_id:
            command += ["--session", args.session_id]
        command += [prompt]
        stdin_text = None

    started = time.time()
    session_id = args.session_id or None
    active_process = {"value": None}

    def stop_child(signum, _frame):
        child = active_process["value"]
        if child and child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGTERM)
                child.wait(timeout=8)
            except Exception:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except Exception:
                    pass
        status["status"] = "cancelled"
        status["error"] = "Agent run was stopped by the owner."
        status["session_id"] = session_id
        status["finished_at"] = time.time()
        status["updated_at"] = time.time()
        atomic_json(args.status_file, status)
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, stop_child)
    signal.signal(signal.SIGINT, stop_child)
    extracted = []
    error_lines = []
    status["status"] = "running"
    status["updated_at"] = time.time()
    atomic_json(args.status_file, status)
    try:
        log_path = Path(args.log_file)
        log_path.touch(mode=0o600, exist_ok=True)
        log_path.chmod(0o600)
        with open(args.log_file, "a", encoding="utf-8", buffering=1) as log:
            log.write(json.dumps({"event": "runner.started", "provider": args.provider, "run_id": args.run_id}) + "\n")
            process = subprocess.Popen(
                command, cwd=str(cwd), stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                start_new_session=True,
            )
            active_process["value"] = process
            status["child_pid"] = process.pid
            atomic_json(args.status_file, status)
            if stdin_text is not None:
                try:
                    process.stdin.write(stdin_text)
                    process.stdin.close()
                except BrokenPipeError:
                    pass
            selector = selectors.DefaultSelector()
            selector.register(process.stdout, selectors.EVENT_READ)
            pending = ""
            while True:
                ready = selector.select(timeout=0.5)
                if ready:
                    chunk = process.stdout.readline()
                    if chunk:
                        safe_line = redact(chunk.rstrip("\n"))
                        log.write(safe_line + "\n")
                        before_session = status.get("session_id")
                        parse_event_line(chunk, status, extracted)
                        session_id = status.get("session_id") or session_id
                        if not chunk.lstrip().startswith("{") and chunk.strip():
                            error_lines.append(safe_line)
                        status["updated_at"] = time.time()
                        atomic_json(args.status_file, status)
                if process.poll() is not None:
                    # Drain remaining buffered output after process exit.
                    remainder = process.stdout.read()
                    if remainder:
                        for chunk in remainder.splitlines():
                            log.write(redact(chunk) + "\n")
                            parse_event_line(chunk, status, extracted)
                            session_id = status.get("session_id") or session_id
                    break
                if time.time() - started > max_runtime:
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                    raise TimeoutError(f"Agent run exceeded {max_runtime} seconds.")
            selector.close()
            exit_code = process.wait()
            status["exit_code"] = exit_code
            status["session_id"] = session_id
            status["status"] = "completed" if exit_code == 0 else "failed"
            status["summary"] = redact("\n".join(extracted[-20:]) or "\n".join(error_lines[-20:]))[-MAX_RESULT:]
            if exit_code != 0:
                status["error"] = status["summary"][-2000:] or f"Agent process exited with code {exit_code}."
            status["finished_at"] = time.time()
            status["updated_at"] = time.time()
            atomic_json(args.status_file, status)
            log.write(json.dumps({"event": "runner.finished", "exit_code": exit_code, "status": status["status"]}) + "\n")
    except Exception as exc:
        status["status"] = "failed"
        status["error"] = redact(str(exc))[:2000]
        status["session_id"] = session_id
        status["finished_at"] = time.time()
        status["updated_at"] = time.time()
        atomic_json(args.status_file, status)
        with open(args.log_file, "a", encoding="utf-8") as log:
            log.write(json.dumps({"event": "runner.error", "error": status["error"]}) + "\n")
        raise


if __name__ == "__main__":
    main()
