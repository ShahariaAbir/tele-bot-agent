#!/usr/bin/env python3
"""Narrow, root-owned administrator broker. Accepts structured actions, never shell text."""
import json, os, re, subprocess, sys

MAX_INPUT = 8192
PKG = re.compile(r"^[a-z0-9][a-z0-9+.-]{0,79}$")
SERVICE = re.compile(r"^[A-Za-z0-9_.@-]{1,100}$")
PROTECTED = {"ssh", "sshd", "network", "NetworkManager", "ufw", "firewalld", "iptables", "nftables", "systemd", "docker", "containerd"}

def run(argv, timeout=120):
    p = subprocess.run(argv, text=True, capture_output=True, timeout=timeout, check=False, env={**os.environ, "DEBIAN_FRONTEND":"noninteractive"})
    return {"exit_code": p.returncode, "stdout": p.stdout[-12000:], "stderr": p.stderr[-6000:]}

def main():
    if os.geteuid() != 0:
        raise RuntimeError("Root broker must be invoked through sudo.")
    raw = sys.stdin.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT: raise ValueError("Request too large")
    req = json.loads(raw or "{}")
    action = req.get("action")
    if action == "status":
        return {"success": True, "uid": os.geteuid(), "platform": os.uname().sysname, "release": os.uname().release}
    if action == "install_packages":
        packages = req.get("packages")
        if not isinstance(packages, list) or not 1 <= len(packages) <= 20 or any(not isinstance(x,str) or not PKG.fullmatch(x) for x in packages):
            raise ValueError("Provide 1-20 valid package names")
        update = run(["apt-get", "update"], 180)
        if update["exit_code"]: return {"success":False,"stage":"apt-get update",**update}
        result = run(["apt-get", "install", "-y", "--no-install-recommends", *packages], 300)
        return {"success": result["exit_code"] == 0, "action":action, "packages":packages, **result}
    if action in ("service_status", "service_restart"):
        service = req.get("service")
        if not isinstance(service,str) or not SERVICE.fullmatch(service): raise ValueError("Invalid service name")
        if action == "service_restart" and service in PROTECTED and req.get("approved") is not True: raise ValueError("Protected service restart requires explicit owner approval")
        result = run(["systemctl", "is-active", service] if action == "service_status" else ["systemctl", "restart", service], 45)
        return {"success":result["exit_code"] == 0, "action":action, "service":service, **result}
    if action == "disk_usage":
        result = run(["df", "-h", "-x", "tmpfs", "-x", "devtmpfs"], 15)
        return {"success":result["exit_code"] == 0, **result}
    raise ValueError("Unsupported privileged action")

if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as e:
        print(json.dumps({"success":False,"error":str(e)[:1000]}))
        sys.exit(2)
