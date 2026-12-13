# MarkOFF — TL;DR

Last updated: 2026-12-13

## What this is

A browser extension for Chrome, Edge and Firefox. It hides or labels items sold by third-party
marketplace sellers on Australian retail sites, so you can tell what the retailer itself is selling.

## Scope

It covers 12 sites: Big W, Woolworths, Bunnings, Kmart, JB Hi-Fi, Harvey Norman, Myer, Kogan,
THE ICONIC, Jaycar, Chemist Warehouse and Baby Bunting. There is no backend, account or data
collection. Rebel Sport was checked and has no marketplace, so it is switched off.

## Current state

| Area | State |
|---|---|
| Chrome Web Store | v1.2.0 submitted 2026-12-13, waiting for review. v1.1.4 is live |
| Firefox Add-ons | v1.2.0 is live (2026-12-13) |
| Tests | 137 in the spec: 134 verified, 3 open, none failing |
| THE ICONIC | Doesn't filter. The site hides the seller, and no reliable signal has been found |
| Myer, Kogan | Warning on product pages only. Their listings don't name the seller |

The Bunnings tests were last run in November, because the site was down for maintenance on 2026-12-12.

## Work so far

- v1.0 and v1.1 built the filtering for the first ten sites, the popup, the Firefox version and the
  store publishing script.
- v1.2.0 added Chemist Warehouse and Baby Bunting, and repaired the JB Hi-Fi and Harvey Norman
  selectors. It also fixed two faults in the product-page warning: on Kmart it was drawn over the
  product title, and on Baby Bunting it made the site's own seller labels disappear.
- Since v1.2.0, the warning and the Jaycar button are built without `innerHTML` markup, which Mozilla's
  checker flags. This is in the repo but not in v1.2.0.

## Endgame

There is no end state written down. In practice a release is done when every supported site filters
or warns correctly on the live site. Retailers change their pages, so the selectors need
rechecking for as long as the extension is published.

## Outstanding

- [ ] Check Big W (A-06, A-08 and the warning's layout) and Woolworths (A-10) by hand once their
      websites are back. Both were offline on 2026-12-13. Steps are in
      [tests/test-spec.md](tests/test-spec.md).
- [ ] Paste the long description from [dev/store-listing.md](dev/store-listing.md) into the Chrome
      listing once v1.2.0 is through review. The Firefox page has it.

## How to carry on

Load the repo folder as an unpacked extension from `chrome://extensions` or `edge://extensions`.
Remove any store or older copy first, because two copies interfere with each other.

```bash
node tests/runner/static-checks.js   # offline checks
node dev/publish.js --list           # what each store has (needs the credentials files in dev/)
```

When a site stops filtering, the fix is nearly always a selector in `sites.js`. Commands, the live
test runner and the release steps are in the
[project skill file](.agents/skills/markoff/SKILL.md).

## Risks and caveats

- v1.2.0 asks for access to Chemist Warehouse. Chrome and Edge will probably switch the extension
  off for existing users until they accept.
- Big W, Kmart and Jaycar block automated browsers, so a break there only shows up in a manual check.
- A Harvey Norman marketplace item on clearance loses its listing flag and isn't hidden. The product
  page still warns.

## Decisions

- **Site knowledge lives in `sites.js`.** The filtering code is shared, so most repairs touch one
  config entry.
- **The warning goes above the whole seller row.** Placed inside a horizontal row, it gets squeezed
  and covers other content.
- **On Baby Bunting the warning waits for the page's Vue code to attach.** Added earlier, it makes
  Vue discard the seller labels around it.
- **Kogan has no listing selector.** With one, its product pages were mistaken for listings because
  of their related-product cards.
