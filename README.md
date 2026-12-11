# interstitial-bypass

<p align="center">
  <img src="assets/hero.svg" alt="interstitial-bypass — animated terminal banner" width="820">
</p>

Zero-browser Cloudflare interstitial solver with a live terminal UI. Captures a genuine `cf_clearance` cookie by executing Cloudflare's own challenge JavaScript inside an emulated browser environment (Node.js + jsdom + @napi-rs/canvas), with every network request performed through `curl_cffi` using full Chrome 152 TLS/HTTP2 fingerprint impersonation.

No browser is used anywhere in the solving path. No local Chromium, no headless pool, no browserless.io session, no remote automation. The challenge scripts run in a hardened `jsdom` window; all HTTP I/O goes through one impersonated Python session.

<p align="center">
  <img src="assets/terminal.gif" alt="interstitial-bypass solving a live Cloudflare challenge in the terminal" width="820">
</p>

## How it works

<p align="center">
  <img src="assets/pipeline.svg" alt="fetch → emulate → execute → proxy → clearance pipeline" width="820">
</p>

1. `solver.py` fetches the target page through `curl_cffi` with the chrome152 TLS fingerprint and full `Sec-Fetch-*` / client-hint header fidelity, then classifies the page (interstitial / Turnstile widget / clean).
2. The page is loaded into a `jsdom` window hardened by `shim/env.js`: navigator, screen, canvas 2D, WebGL, audio, permissions, storage and trusted-types emulations, timezone-consistent `Date`/`Intl`, spec-correct `Event.timeStamp`, stack-trace sanitisation, and a FIFO `postMessage` bridge that delivers trusted events with correct `origin`/`source` in exact posting order.
3. Cross-origin challenge iframes are virtualised (shadow DOM, `window.parent`/`window.top` wiring, navigation and form-submit interception). The challenge-platform flow (orchestrate → stage POST → embedded Turnstile → final POST) runs to completion inside the emulated environment.
4. Every network call the challenge makes is proxied over a JSON-RPC stdio bridge (`shim/rpc.js`) back to Python and sent on the same impersonated session, so all cookies — including the final `cf_clearance` — land in a single cookie jar.

## Install

Requires Python 3.9+ and Node.js 20+.

```bash
pip install -r requirements.txt
cd shim && npm install && cd ..
```

## Usage

```bash
python3 tej.py "https://www.scrapingcourse.com/cloudflare-challenge"
python3 tej.py "https://nopecha.com/captcha/cloudflare"
```

`tej.py` streams the whole solve as it happens: every challenge request goes out with its payload, every response comes back with its body, statuses print red on 4xx/5xx, and the captured `cf_clearance` prints at the end. Plain ANSI colours, no browser window.

For a machine-readable JSON report instead, use the engine directly:

```bash
python3 solver.py "https://www.scrapingcourse.com/cloudflare-challenge"
```

Options:

| Flag | Meaning |
| --- | --- |
| `--proxy <url>` | Route every request (solving and follow-up fetches) through one proxy; recommended, because `cf_clearance` is bound to the egress IP |
| `--timeout <sec>` | Overall solve budget in seconds (default 120) |
| `--timeout-ms <ms>` | Shim-side challenge budget in milliseconds (default 90000) |
| `--debug` | Stream shim logs to stderr |

Programmatic use:

```python
from solver import ShimSolver

solver = ShimSolver("https://example.com/protected", proxy="http://user:pass@host:port")
report = solver.solve()
if report["ok"]:
    clearance = report["cf_clearance"]["value"]
```

The same engine also harvests Turnstile widget tokens when pointed at a widget page (pass mode `token_harvested`, tokens listed in `report["turnstile"]`). Whether a site accepts such a token is decided by Cloudflare's server-side scoring of the egress IP and environment; see the status section below.

## Status

- Interstitial challenges (the `Just a moment...` page): repeatable pass. Genuine 431–438 character `cf_clearance` cookies with a one-year expiry, typically captured on attempt 1 in ~3–35 s. Individual runs can still lose a scoring roll (server-side rejection, retry and it passes).
- Standalone Turnstile widgets: the complete multi-stage protocol runs end-to-end (render → handshake → PoW → worker signal probes → shallow POST accepted with a continuation stage → deep signal POST), but the final verdict is decided by server-side risk scoring and can be rejected for datacenter egress IPs. A real headless Chromium on the same IP fails identically, so that residual gap is IP reputation, not the protocol.
- `cf_clearance` is bound to IP and User-Agent. If your egress IP rotates between connections (common in datacenter sandboxes), fetch protected content through the same session or pin one egress with `--proxy`.
- HTTP/2 only: `curl_cffi` does not negotiate HTTP/3, while Chrome speaks HTTP/3 to `challenges.cloudflare.com`. IPv6-only probes (e.g. `brunhild.challenges.cloudflare.com`) fail on hosts without an IPv6 route.

## Disclaimer

For educational and research use, and for testing properties you own or have permission to test. Bypassing bot protection may violate terms of service or local law. Use responsibly.

## License

[MIT](LICENSE)

## Author

[@tejvx](https://github.com/tejvx)
