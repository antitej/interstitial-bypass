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

cf = ShimSolver("https://www.scrapingcourse.com/cloudflare-challenge")
report = cf.solve()
print(report["cf_clearance"]["value"])

# follow up requests
response = cf.session.get("https://www.scrapingcourse.com/cloudflare-challenge", timeout=10)
```

```
python tej.py "https://www.scrapingcourse.com/cloudflare-challenge"
```

# Showcase
![demo](assets/terminal.gif)

# Disclaimer
For educational and research purposes only. The owner is not responsible for any misuse.

# Donate
- **LTC:** `LbDG5BE3foVsfK6JRsSc7UtBVX4DqYYKXN`
- **ETH:** `0x09897614D04614ce77952814a7Ee89791f2dAB3a`
- **USDC (Base):** `0x09897614D04614ce77952814a7Ee89791f2dAB3a`

discord: [tejv](https://discord.com/users/881562826647408660)
