# Broken 
As per latest cloudflare vm updates now it no longer works. it has been broken if you want me to update it, To make it work again ⭐ the repo and I will publish the latest working code after we hit 15 stars goal.

# About
Solves Cloudflare interstitial and full-page managed challenges over raw HTTP requests and returns a valid `cf_clearance` cookie, with no browser required.

# Requirements
```
pip install -r requirements.txt
```
```
cd shim && npm install
```

# Example
```python
from solver import ShimSolver

cf = ShimSolver("https://nopecha.com/captcha/cloudflare")
report = cf.solve()
print(report["cf_clearance"]["value"])

# other
cf = ShimSolver("https://www.scrapingcourse.com/cloudflare-challenge")
report = cf.solve()
print(report["cf_clearance"]["value"])

# follow up requests
response = cf.session.get("https://nopecha.com/captcha/cloudflare", timeout=10)
```

```
python tej.py "https://nopecha.com/captcha/cloudflare"
```

# Showcase
![demo](assets/terminal.gif)

# Credits
Inspired by [sexfrance/Cloudflare-Bypass](https://github.com/sexfrance/Cloudflare-Bypass).

# Disclaimer
For educational and research purposes only. The owner is not responsible for any misuse.

# Donate
- **LTC:** `LbDG5BE3foVsfK6JRsSc7UtBVX4DqYYKXN`
- **ETH:** `0x09897614D04614ce77952814a7Ee89791f2dAB3a`
- **USDC (Base):** `0x09897614D04614ce77952814a7Ee89791f2dAB3a`

discord: [tejv](https://discord.com/users/881562826647408660)
