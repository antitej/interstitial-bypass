import argparse
import json
import os
import re
import sys
import threading
import time

from solver import ShimSolver

GREEN = "\033[32m"
RED = "\033[31m"
YELLOW = "\033[33m"
DIM = "\033[2m"
WHITE = "\033[37m"
RESET = "\033[0m"

CF_URL_RE = re.compile(r"(challenges\.cloudflare\.com|/cdn-cgi/challenge-platform)")
STATUS_RE = re.compile(r"^flow (\w+) (\d{3}) ")
URL_RE = re.compile(r"-> (\S+)")
KV_RE = re.compile(r"^(resp|req)\[[^\]]*\]='(.*)'$", re.S)


def paint(s, c):
    return c + s + RESET if sys.stdout.isatty() else s


def shorten(s, n=140):
    s = s.replace("\n", " ").strip()
    return s if len(s) <= n else s[:n] + "..."


def render_flow(msg):
    parts = msg.split(" ||| ")
    head = parts[0] if parts else msg
    m = STATUS_RE.match(head)
    if not m:
        print(paint(msg, DIM))
        return
    method, status = m.group(1), m.group(2)
    um = URL_RE.search(head)
    url = um.group(1) if um else ""
    label = "cloudflare challenge URL" if CF_URL_RE.search(url) else "url"
    print(label + ": " + paint(url, GREEN))
    for part in parts[1:]:
        kv = KV_RE.match(part.strip())
        if not kv:
            continue
        kind, raw = kv.group(1), kv.group(2)
        body = shorten(raw)
        if not body or body in ("''", '""'):
            continue
        if kind == "req":
            print("request payload: " + paint(body, GREEN))
        else:
            print("cloudflare response: " + paint(body, GREEN))
    code = int(status)
    if code >= 400:
        print(paint(f"got status_code {code}", RED))
    else:
        print(paint(f"got status_code {code}", DIM))


def render_log(entry):
    level = entry.get("level")
    msg = entry.get("msg") or ""
    if level == "console":
        print(paint("[console] " + shorten(msg, 160), YELLOW))
        return
    if msg.startswith("flow "):
        render_flow(msg)
    elif level == "error":
        print(paint(shorten(msg, 200), RED))
    elif msg.startswith("cf-request ") or msg.startswith("wire-ts "):
        return


def ui_worker(solver, stop):
    seen = 0
    while not stop.is_set():
        logs = solver.logs
        while seen < len(logs):
            try:
                render_log(logs[seen])
            except Exception:
                pass
            seen += 1
        time.sleep(0.12)


def main():
    if os.name == "nt":
        os.system("")
    ap = argparse.ArgumentParser()
    ap.add_argument("url", nargs="?", default="https://nopecha.com/captcha/cloudflare")
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--timeout-ms", type=int, default=90000)
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    solver = ShimSolver(args.url, proxy=args.proxy, timeout=args.timeout,
                        timeout_ms=args.timeout_ms, debug=args.debug)
    print(f"Solving {args.url} ...")
    t0 = time.time()
    stop = threading.Event()
    ui = threading.Thread(target=ui_worker, args=(solver, stop), daemon=True)
    ui.start()
    try:
        report = solver.solve()
    except KeyboardInterrupt:
        stop.set()
        print(paint("interrupted", RED))
        sys.exit(130)
    stop.set()
    ui.join(timeout=1)
    print()
    elapsed = time.time() - t0
    clearance = report.get("cf_clearance")
    if isinstance(clearance, dict):
        clearance = clearance.get("value")
    if report.get("ok"):
        if clearance:
            print("cf_clearance: " + paint(clearance, GREEN))
        print(f"solved in {elapsed:.1f}s, {report.get('shim_requests', 0)} requests, "
              f"mode {report.get('pass_mode')}")
        tokens = (report.get("turnstile") or {}).get("tokens") or []
        for t in tokens:
            print("token: " + paint(t.get("head", "") + "..." + t.get("tail", ""), GREEN))
        sys.exit(0)
    print(paint(f"failed: {report.get('error') or report.get('pass_mode')}", RED))
    sys.exit(1)


if __name__ == "__main__":
    main()
