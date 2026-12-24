---
name: markoff
description: Fixing/extending the MarkOFF marketplace extension. 
---

# MarkOFF Skill

MarkOFF is a dependency-free Chrome/Edge/Firefox MV3 extension that hides or highlights third-party marketplace items on 12 Australian retail sites (Big W, Woolworths, Bunnings, Kmart, JB Hi-Fi, Harvey Norman, Myer, Kogan, THE ICONIC, Jaycar, Chemist Warehouse, Baby Bunting). All retailer knowledge lives in one config file; the content script is generic.

## When to Use
- Fixing broken filtering on a site (almost always a CSS selector change in `sites.js`)
- Adding a new supported retailer
- Building/packaging zips for Chrome Web Store / AMO
- Debugging content-script behavior (SPA navigation, shadow DOM, detail-page warnings)

## Architecture
- `sites.js` — single source of truth: array of per-retailer configs (selectors, listing patterns, filter buttons, notes), injected before filter.js via manifest.
- `content/filter.js` — injected on all matched domains at `document_idle`; reads `MARKOFF_SITES`, applies Remove/Highlight mode, handles SPA re-runs and detail-page warnings.
- `popup/` — UI for global/per-site enable + toggle/highlight mode (`chrome.storage.sync`).
- `background.js` — MV3 service worker, empty: missing prefs are defaulted where they're read.
- `dev/publish.js` — uploads the zips to the Chrome Web Store and AMO.
- `dev/build.js` — zero-dependency Node zip packer writing to `dist/`.

## Commands
```bash
# Build store zips (Chrome + Firefox) — only "build" step, no deps beyond Node
node dev/build.js

# Run locally: chrome://extensions -> Developer Mode -> Load unpacked -> repo folder
# (edge://extensions same deal on Edge)

# After a code change, press reload on the extension at chrome://extensions, then reload the retailer tab

# Discover new selectors: paste dev/devtools-probe.js into a retailer's console
# on a search/browse page containing marketplace items
```
Tests (no package.json, no linter):
```bash
# Offline checks of sites.js, manifest.json and the built zips
node tests/runner/static-checks.js

# filter.js behaviour on stand-in pages, no network. Same playwright-core and CHROMIUM as below
node tests/runner/fixture-tests.js

# publish.js behaviour, on a made-up config with the store requests stubbed
node tests/runner/publish-tests.js

# Live sites, in Chromium with the extension loaded. Needs playwright-core on NODE_PATH and CHROMIUM=<path to chrome.exe>
# Suite names are optional (default: all). SHOTS=<dir> saves a picture of each warning banner
node tests/runner/live-extension-tests.js kmart jbhifi
```
Big W, Kmart product pages and Jaycar block automation, so check those by hand. `tests/test-spec.md` lists every test and its status.

## Key Files
| Path | Role |
|---|---|
| `sites.js` | All retailer configs — fix selectors here |
| `content/filter.js` | The actual filtering engine (~700 lines) |
| `manifest.json` | MV3 manifest; domain match list must be updated for new sites |
| `dev/devtools-probe.js` | Console script for finding new selectors |
| `dev/selector-notes.md` | Per-site inspection history with verified dates/test URLs |
| `dev/build.js` | Zip packer → `dist/markoff-{chrome,firefox}-{ver}.zip` |
| `popup/popup.js` | Settings UI; shows `inspected: false` sites as unverified |

## Workflows
1. **Broken site**: open a listing page with marketplace items → run `dev/devtools-probe.js` → update card/badge/detail selectors in `sites.js` → set `inspected: true` after verifying → reload extension → confirm on live site. Record findings in `dev/selector-notes.md`.
2. **New retailer**: add config object in `sites.js`, add `https://www.<domain>/*` and `https://<domain>/*` to `manifest.json` matches, probe selectors, verify listing vs detail behavior.
3. **Release**: bump `version` in `manifest.json` → `node dev/build.js` (zips land in `dist/`, which is committed) → `node dev/publish.js --chrome --amo` (name one store or both; `--list` for a read-only status check) → commit → push. Credentials are in gitignored files under `dev/`, see `dev/publish.config.example.json`. The publish script doesn't send the long store descriptions. They come from `dev/store-listing.md`.

## Pitfalls
- Retailers rewrite frontends constantly; hashed CSS-module class names break `[class*='...']` selectors — prefer stable attributes (`data-testid`, `data-locator`) where available.
- Woolworths renders product tiles inside **shadow roots** — normal querySelector can't see `.seller-name`; handled via `shadowBadge` config key.
- SPA navigation: filter relies on pathname+search change detection; URL-only changes trigger re-runs, but new DOM may arrive after the check (MutationObserver-dependent).
- Detail-page detection: `detailUrlPattern` takes priority over listing patterns — otherwise related-product carousels fool the DOM fallback (.html URLs at Harvey Norman/THE ICONIC).
- The warning banner goes above the nearest ancestor that isn't in a horizontal row (`stackedAnchor`), so it gets a full-width line. Check the layout by eye on a new site, not only that the banner exists.
- Server-rendered Vue sites: a banner added before Vue attaches makes it discard the surrounding markup. Compare a first visit with and without the extension, and set `hydratingSelector` if page content goes missing.
- Myer finished moving marketplace platforms (Mirakl) in November 2026. Its listings still don't name the seller.
- CRLF line endings in `sites.js`/`filter.js` (Windows-authored) — keep consistent when editing.
- After updating selectors set `inspected: true`, or the popup flags the site as unverified.

See [references/sites.md](references/sites.md) for the full per-site selector inventory and signals table.
