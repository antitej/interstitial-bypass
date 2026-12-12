import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

from curl_cffi import requests as creq

HERE = os.path.dirname(os.path.abspath(__file__))
SHIM_DIR = os.path.join(HERE, "shim")

CHROME_MAJOR = "152"
CHROME_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
             "(KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36")
BRANDS = '"Chromium";v="152", "Not?A_Brand";v="24", "Google Chrome";v="152"'
PROFILE = {
    "ua": CHROME_UA,
    "appVersion": "5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    "brands": [{"brand": "Chromium", "version": "152"},
               {"brand": "Not?A_Brand", "version": "24"},
               {"brand": "Google Chrome", "version": "152"}],
    "platform": "Win32",
    "uaPlatform": "Windows",
    "platformVersion": "15.0.0",
    "uaFullVersion": "152.0.0.0",
    "languages": ["en-US", "en"],
    "hardwareConcurrency": 8,
    "deviceMemory": 8,
    "devicePixelRatio": 1,
    "timezone": "Asia/Hong_Kong",
    "tzOffsetMinutes": -480,
    "screen": {"width": 1920, "height": 1080, "availWidth": 1920, "availHeight": 1040, "colorDepth": 24, "pixelDepth": 24},
    "window": {"innerWidth": 1512, "innerHeight": 822, "outerWidth": 1536, "outerHeight": 826},
    "webglVendor": "Google Inc. (NVIDIA)",
    "webglRenderer": "ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)",
}

TURNSTILE_API_MARKER = "challenges.cloudflare.com/turnstile"
SITEKEY_RE = re.compile(r"0x[0-9A-Za-z_-]{20,28}")


def now_utc():
    return datetime.now(timezone.utc).isoformat()


def sha256(s):
    return hashlib.sha256(s.encode("utf-8", "ignore") if isinstance(s, str) else s).hexdigest()


def is_challenge_html(html):
    if not html:
        return False
    return any(m in html for m in ("Just a moment", "cf-browser-verification",
                                    "_cf_chl_opt", "cf-mitigated"))


def registrable(host):
    parts = (host or "").split(".")
    return ".".join(parts[-2:]) if len(parts) >= 2 else host


def host_of(url):
    m = re.match(r"https?://([^/?#]+)", url or "")
    return (m.group(1).split("@")[-1].split(":")[0]) if m else ""


def fetch_site_for(url, referer=None, origin=None):
    th = host_of(url)
    if not th:
        return "none"
    tr = registrable(th)
    if origin:
        oh = host_of(origin)
        if oh and (oh == th or registrable(oh) == tr):
            return "same-origin"
        return "cross-site"
    if referer:
        rh = host_of(referer)
        if rh:
            if rh == th:
                return "same-origin"
            if registrable(rh) == tr:
                return "same-site"
            return "cross-site"
    return "none"


class ShimSolver:
    def __init__(self, target, proxy=None, timeout=120, timeout_ms=90000,
                 need_tokens=1, inject_render=False, sitekey=None, debug=False,
                 solver_name="interstitial_bypass"):
        self.target = target
        self.proxy = proxy
        self.timeout = timeout
        self.timeout_ms = timeout_ms
        self.need_tokens = need_tokens
        self.inject_render = inject_render
        self.sitekey_override = sitekey
        self.debug = debug
        self.solver_name = solver_name
        self._current_page_url = target
        self.session = self._new_session()
        self.logs = []
        self.requests_log = []
        self.events = []

    def _new_session(self):
        return creq.Session(impersonate="chrome152",
                            proxy=self.proxy if self.proxy else None)

    def _base_headers(self, kind, url, page_url=None):
        dest = {"navigate": "document", "script": "script", "xhr": "empty", "fetch": "empty"}.get(kind, "empty")
        site = fetch_site_for(url, page_url)
        h = {
            "User-Agent": CHROME_UA,
            "Accept-Language": "en-US,en;q=0.9",
            "sec-ch-ua": BRANDS,
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
            "Sec-Fetch-Dest": dest,
            "Sec-Fetch-Mode": "navigate" if kind == "navigate" else "cors",
            "Sec-Fetch-Site": site,
        }
        if kind != "navigate" and kind != "script":
            h["Sec-Fetch-Storage-Access"] = "none"
        if kind == "navigate":
            h["Accept"] = ("text/html,application/xhtml+xml,application/xml;q=0.9,"
                           "image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7")
            h["Upgrade-Insecure-Requests"] = "1"
            h["Cache-Control"] = "max-age=0"
            h["Priority"] = "u=0, i"
        elif kind == "script":
            h["Accept"] = "*/*"
        else:
            h["Accept"] = "*/*"
            h["Priority"] = "u=1, i"
        return h

    def store_set_cookie(self, cookie_str, url):
        try:
            host = host_of(url)
            m = re.match(r"\s*([^=;\s]+)\s*=\s*([^;]*)", cookie_str)
            if not m:
                return False
            name, value = m.group(1).strip(), m.group(2).strip()
            dm = re.search(r"domain\s*=\s*([^;]+)", cookie_str, re.I)
            p = re.search(r"path\s*=\s*([^;]+)", cookie_str, re.I)
            domain = (dm.group(1).strip().lstrip(".") if dm else host)
            path = p.group(1).strip() if p else "/"
            self.session.cookies.set(name, value, domain=domain, path=path)
            return True
        except Exception:
            return False

    def resp_set_cookies(self, resp):
        out = []
        try:
            if hasattr(resp.headers, "multi_items"):
                out = [v for k, v in resp.headers.multi_items() if k.lower() == "set-cookie"]
            else:
                sc = resp.headers.get("set-cookie")
                if sc:
                    out = [sc]
        except Exception:
            pass
        return out

    def fetch_initial(self, url=None):
        url = url or self.target
        r = self.session.get(url, headers=self._base_headers("navigate", url),
                             timeout=40, allow_redirects=True)
        final_url = str(r.url)
        for sc in self.resp_set_cookies(r):
            self.store_set_cookie(sc, final_url)
        return r

    def handle_http(self, a):
        url = a.get("url", "")
        method = (a.get("method") or "GET").upper()
        kind = a.get("kind") or "fetch"
        headers = self._base_headers(kind, url, self._current_page_url)
        ci = {k.lower(): k for k in headers}
        for k, v in (a.get("headers") or {}).items():
            lk = k.lower()
            if lk in ("cookie", "host", "content-length", "accept-encoding"):
                continue
            if lk in ci:
                headers[ci[lk]] = v
            else:
                headers[k] = v
        lower = {k.lower(): k for k in headers}
        referer = headers.get(lower.get("referer", "referer")) or headers.get("referer")
        origin = headers.get(lower.get("origin", "origin")) or headers.get("origin")
        computed_site = fetch_site_for(url, referer, origin)
        headers["Sec-Fetch-Site"] = computed_site
        if method in ("POST", "PUT", "PATCH") and not origin:
            headers["Origin"] = "https://" + host_of(url)
        body = a.get("body_text")
        t0 = time.time()
        r = self.session.request(method, url, headers=headers,
                                 data=body.encode("utf-8") if isinstance(body, str) else body,
                                 timeout=45, allow_redirects=True)
        set_cookies = []
        try:
            if hasattr(r.headers, "multi_items"):
                set_cookies = [v for k, v in r.headers.multi_items() if k.lower() == "set-cookie"]
            else:
                sc = r.headers.get("set-cookie")
                if sc:
                    set_cookies = [sc]
        except Exception:
            pass
        for sc in set_cookies:
            self.store_set_cookie(sc, str(r.url) or url)
        out_headers = []
        try:
            items = r.headers.multi_items() if hasattr(r.headers, "multi_items") else r.headers.items()
            for k, v in items:
                if k.lower() not in ("set-cookie", "content-encoding", "content-length", "transfer-encoding"):
                    out_headers.append([k, v])
        except Exception:
            pass
        self.requests_log.append({"url": url, "method": method, "kind": kind,
                                   "status": r.status_code, "ms": int((time.time() - t0) * 1000),
                                   "bytes": len(r.content)})
        if "challenges.cloudflare.com" in url:
            try:
                jar_names = []
                for c in self.session.cookies.jar:
                    jar_names.append(f"{c.name}@{c.domain}")
                redir = " redirected=" + str(r.url) if str(r.url) != url else ""
                self.logs.append({"level": "info", "ts": round(time.time() * 1000),
                                   "msg": f"cf-request {method} {r.status_code} setc={len(set_cookies)} jar={jar_names[:8]}{redir} url={url[:120]}"})
            except Exception:
                pass
        if ("/cdn-cgi/challenge-platform" in url or "challenges.cloudflare.com" in url) and method != "GET":
            try:
                self.logs.append({"level": "info", "ts": round(time.time() * 1000),
                                   "msg": f"wire-ts {method} {r.status_code} t={time.time() * 1000:.0f} url={url[:100]}"})
            except Exception:
                pass
            try:
                body_head = r.content[:120].decode("utf-8", "replace")
            except Exception:
                body_head = repr(r.content[:60])
            req_size = len(body.encode("utf-8")) if isinstance(body, str) else (len(body) if body else 0)
            req_head = ""
            if isinstance(body, str):
                req_head = body[:200]
            elif body:
                req_head = repr(bytes(body[:120]))
            hdr_dump = " | ".join(f"{k}={str(v)[:80]}" for k, v in headers.items() if k.lower() not in ("accept-encoding", "connection"))
            try:
                th = host_of(url)
                cookies_for_host = []
                for c in self.session.cookies:
                    try:
                        d = (c.domain or "").lstrip(".")
                        if d and (d == th or th.endswith("." + d) or th.endswith(d)):
                            vv = str(c.value or "")[:20]
                            cookies_for_host.append(f"{c.name}={vv}{'..' if c.value and len(str(c.value)) > 20 else ''}")
                    except Exception:
                        continue
            except Exception:
                cookies_for_host = []
            self.logs.append({"level": "info",
                               "msg": f"flow {method} {r.status_code} {len(r.content)}B req={req_size}B site={headers.get('Sec-Fetch-Site')} -> {url[:150]} ||| resp[:120]={body_head!r} ||| req[:200]={req_head!r} ||| cookies: {'; '.join(cookies_for_host) or 'NONE'} ||| hdrs: {hdr_dump}"})
        return {"status": r.status_code,
                "headers": out_headers,
                "body_b64": base64.b64encode(r.content).decode("ascii"),
                "set_cookies": set_cookies,
                "final_url": str(r.url)}

    def handle_cookie_write(self, a):
        try:
            cookie = a.get("cookie", "")
            url = a.get("url", "")
            host = re.match(r"https?://([^/?#]+)", url).group(1)
            m = re.match(r"\s*([^=;]+)=([^;]*)", cookie)
            if not m:
                return {"ok": False}
            name, value = m.group(1).strip(), m.group(2).strip()
            dm = re.search(r"domain\s*=\s*([^;]+)", cookie, re.I)
            p = re.search(r"path\s*=\s*([^;]+)", cookie, re.I)
            domain = (dm.group(1).strip() if dm else host).lstrip(".")
            path = p.group(1).strip() if p else "/"
            self.session.cookies.set(name, value, domain=domain, path=path)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)[:200]}

    def _classify(self, html, resp):
        if is_challenge_html(html):
            return "interstitial"
        if TURNSTILE_API_MARKER in (html or "") or "turnstile" in (html or "").lower():
            return "widget"
        return "clean"

    def _extract_sitekeys(self, html):
        keys = []
        for m in SITEKEY_RE.finditer(html or ""):
            if m.group(0) not in keys:
                keys.append(m.group(0))
        return keys

    def _run_shim(self, job):
        job_path = os.path.join(SHIM_DIR, "_job.json")
        with open(job_path, "w", encoding="utf-8") as fh:
            json.dump(job, fh)
        proc = subprocess.Popen(
            ["node", "shim.js", "--job", job_path],
            cwd=SHIM_DIR, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=False)
        state = {"done": False, "result": None}
        write_lock = threading.Lock()

        def send(obj):
            try:
                with write_lock:
                    proc.stdin.write((json.dumps(obj) + "\n").encode("utf-8"))
                    proc.stdin.flush()
            except Exception:
                pass

        def handle_rpc(msg):
            op = msg.get("op")
            a = msg.get("a") or {}
            try:
                if op == "http":
                    d = self.handle_http(a)
                elif op == "cookie_write":
                    d = self.handle_cookie_write(a)
                else:
                    d = {}
                send({"t": "res", "id": msg.get("id"), "ok": True, "d": d})
            except Exception as e:
                send({"t": "res", "id": msg.get("id"), "ok": False, "e": str(e)[:300]})

        def reader():
            buf = b""
            try:
                for chunk in iter(lambda: proc.stdout.read(1), b""):
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line)
                        except Exception:
                            continue
                        t = msg.get("t")
                        if t == "rpc":
                            threading.Thread(target=handle_rpc, args=(msg,), daemon=True).start()
                        elif t == "ev":
                            self.events.append(msg)
                            if msg.get("name") == "done":
                                state["done"] = True
                                state["result"] = msg.get("data") or {}
                        elif t == "log":
                            self.logs.append({"level": msg.get("level"), "msg": msg.get("msg"),
                                              "ts": round(time.time() * 1000)})
                            if self.debug:
                                sys.stderr.write(f"[shim:{msg.get('level')}] {msg.get('msg')}\n")
            except Exception:
                pass

        def err_reader():
            try:
                for line in iter(proc.stderr.readline, b""):
                    if self.debug:
                        sys.stderr.write("[shim:stderr] " + line.decode("utf-8", "ignore"))
            except Exception:
                pass

        threading.Thread(target=reader, daemon=True).start()
        threading.Thread(target=err_reader, daemon=True).start()
        deadline = time.time() + self.timeout
        while time.time() < deadline and not state["done"] and proc.poll() is None:
            time.sleep(0.2)
        if not state["done"]:
            try:
                proc.kill()
            except Exception:
                pass
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        return state["result"]

    def solve(self):
        report = {"solver": self.solver_name, "engine": "interstitial_bypass",
                  "solved_at_utc": now_utc(), "target": self.target, "ok": False}
        t0 = time.time()
        try:
            resp = self.fetch_initial()
        except Exception as e:
            report["error"] = f"initial fetch failed: {e}"[:300]
            return report
        html = resp.text or ""
        final_url = str(resp.url)
        report["initial_status"] = resp.status_code
        mode = self._classify(html, resp)
        self._current_page_url = final_url
        sitekeys = self._extract_sitekeys(html)
        report["challenge_mode"] = mode
        report["sitekeys_found"] = sitekeys[:4]
        job = {
            "mode": mode,
            "url": self.target,
            "final_url": final_url,
            "target_url": self.target,
            "html": html,
            "profile": PROFILE,
            "timeout_ms": self.timeout_ms,
            "need_tokens": self.need_tokens,
            "inject_render": self.inject_render,
            "sitekey": self.sitekey_override or (sitekeys[0] if sitekeys else None),
        }
        set_cookies = []
        try:
            if hasattr(resp.headers, "multi_items"):
                set_cookies = [v for k, v in resp.headers.multi_items() if k.lower() == "set-cookie"]
        except Exception:
            pass
        job["initial_set_cookies"] = set_cookies
        result = self._run_shim(job)
        report["shim"] = result
        report["shim_requests"] = len(self.requests_log)
        report["solve_time_ms"] = int((time.time() - t0) * 1000)
        if not result:
            report["error"] = "shim produced no result (timeout or crash)"
            report["shim_logs_tail"] = self.logs[-25:]
            return report
        if mode == "widget":
            tokens = [t["token"] for t in (result.get("tokens") or []) if t.get("token")]
            report["turnstile"] = {
                "sitekey": job.get("sitekey"),
                "tokens_found": result.get("tokens_found"),
                "tokens_needed": result.get("tokens_needed"),
                "tokens": [{"sha256": sha256(t), "len": len(t), "head": t[:24], "tail": t[-12:]} for t in tokens],
            }
            report["ok"] = bool(tokens)
            report["pass_mode"] = "token_harvested" if tokens else "failed"
            report["shim_logs_tail"] = self.logs[-25:]
            return report
        clearance = (result or {}).get("cf_clearance")
        refetch = None
        try:
            rr = self.session.get(self.target, headers=self._base_headers("navigate", self.target),
                                  timeout=40, allow_redirects=True)
            refetch = {"status": rr.status_code, "url": str(rr.url),
                       "challenged": is_challenge_html(rr.text),
                       "html_sha256": sha256(rr.text or "")}
            report["refetch"] = refetch
        except Exception as e:
            report["refetch"] = {"error": str(e)[:200]}
        report["cf_clearance"] = clearance
        report["ok"] = bool(clearance) or bool(refetch and not refetch.get("challenged", True))
        report["pass_mode"] = ("local_clearance" if (refetch and not refetch.get("challenged", True))
                               else ("clearance_captured" if clearance else "failed"))
        report["shim_logs_tail"] = self.logs[-25:]
        return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url", nargs="?", default="https://nopecha.com/captcha/cloudflare")
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--timeout-ms", type=int, default=90000)
    ap.add_argument("--need-tokens", type=int, default=1)
    ap.add_argument("--sitekey", default=None)
    ap.add_argument("--inject-render", action="store_true")
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    solver = ShimSolver(args.url, proxy=args.proxy, timeout=args.timeout,
                        timeout_ms=args.timeout_ms, need_tokens=args.need_tokens,
                        inject_render=args.inject_render, sitekey=args.sitekey,
                        debug=args.debug)
    report = solver.solve()
    print(json.dumps(report, indent=2))
    sys.exit(0 if report.get("ok") else 1)


if __name__ == "__main__":
    main()
