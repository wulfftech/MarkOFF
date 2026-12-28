# Shop check

The extension stops working without an error when a shop changes its page layout. This loads one page per
supported shop in headless Chromium with the extension, and reports whether it still finds marketplace items.

## Run

Node 20 or later. No display needed. From this folder:

```sh
npm ci
npx playwright install --with-deps --no-shell chromium
node check.js --state state.json
```

| Argument | Meaning |
|---|---|
| `--state <file>` | required. Blocked counts, kept between runs |
| `--out <file>` | per-shop result, JSON. Default `shop-check.json` beside the state file |
| `--only <id,id>` | shop ids from `sites.js` |
| `--timeout <s>` | per shop. Default 60 |
| `--delay <s>` | between shops. Default 10 |
| `--sandbox` | run Chromium with its sandbox |

`CHROMIUM=<path>` uses another Chromium. Branded Chrome ignores `--load-extension`.

## Results

The last line of output is the summary, such as `9 ok, 1 no match, 1 blocked; no match: bunnings`.

| Result | Meaning |
|---|---|
| ok | the extension matched at least one item |
| no match | the page loaded and nothing matched: check the selectors in `sites.js` |
| blocked | the page did not load: network error, HTTP error, bot challenge, outage or empty page |

| Exit | Meaning |
|---|---|
| 0 | every shop is ok or blocked |
| 1 | at least one shop is no match |
| 2 | the check itself failed |

A shop blocked three runs in a row is named once in the summary and in `reported` in the JSON. It is named
again only after it has loaded and then been blocked three more times.

Some shops refuse a headless browser, and the check cannot watch those: they show as blocked. In one run
on 28 December 2026: Big W and Woolworths (HTTP 503), Harvey Norman, Kogan and Jaycar (HTTP 403), and Kmart
(challenge or outage page). Check them by hand. The check does not try to get past a block.

## What counts as a match

| Shop's config in `sites.js` | Match |
|---|---|
| a card badge | cards the extension labels |
| a filter button only (Jaycar) | the shop's marketplace filter button is there |
| product page warning only (Myer, Kogan) | the warning banner is on the product page |

## How it behaves

One shop at a time, one page each, one retry only when the connection fails. The extension runs in Highlight
mode, so nothing is clicked and no URL is rewritten. The check never signs in and never clicks a cookie banner.
It reads the page's DOM, which an overlay does not hide.

The pages are in `shops.js`. A product that is taken down shows as blocked (HTTP 404) or no match: put
another one there.

## Tests

No network:

```sh
node --test classify.test.js   # classification, state, arguments
node fixtures.test.js          # the check against the pages in fixtures/, needs Chromium
```
