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

discord: sqnq
