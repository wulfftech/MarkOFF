// filter.js — injected into every supported retailer page
// reads sites.js (loaded first by manifest), finds the marketplace cards, deals with them
// if something breaks here, it's probably a selector change in sites.js, not this file

(() => {
  // css classes we add to cards — these map to styles injected later
  const HIDDEN_CLASS    = "markoff-hidden";
  const DIMMED_CLASS    = "markoff-dimmed";    // visible but faded — used during peek
  const HIGHLIGHT_CLASS = "markoff-highlighted";
  const BADGE_ID        = "markoff-count-badge";
  const STYLES_ID       = "markoff-styles";
  const WARNING_ID      = "markoff-detail-warning";

  // ── 1. work out which site we're on ───────────────────────────────────────
  // if the domain doesn't match anything in sites.js, bail out immediately
  const site = window.MARKOFF_SITES?.find((s) =>
    s.active !== false && (location.hostname === s.domain || location.hostname.endsWith(`.${s.domain}`))
  );
  if (!site) return;

  // ── 2. load stored prefs, then start ─────────────────────────────────────
  // storage is async, everything else waits for this
  let filterEnabled = true;
  let filterMode    = "toggle"; // "toggle" = remove/button, "highlight" = purple overlay

  const PREF_KEYS = ["globalEnabled", "filterMode", `site_${site.id}`];

  function readPrefs(prefs) {
    filterEnabled = prefs.globalEnabled !== false && prefs[`site_${site.id}`] !== false;
    filterMode    = prefs.filterMode || "toggle";
  }

  chrome.storage.sync.get(PREF_KEYS, (prefs) => {
    readPrefs(prefs);
    init();
  });

  // ── 3. url helpers ────────────────────────────────────────────────────────
  let lastPathname = location.pathname + location.search; // same shape urlChanged compares

  function isListingPage(pathname = location.pathname) {
    // detailUrlPattern takes priority — if the url matches, it's a product page, not a listing
    // harvey norman and the iconic both have product urls ending in .html
    // without this check, related-product carousels would fool the DOM fallback below
    if (site.detailUrlPattern && new RegExp(site.detailUrlPattern).test(pathname)) return false;

    // known listing path fragments from sites.js
    if (site.listingPatterns.some((p) => pathname.includes(p))) return true;

    // DOM fallback — handles category URLs that don't fit a neat pattern
    // big w: /womens-clothing/c/6923100102 doesn't match anything in listingPatterns
    // but if product cards are in the DOM, it's a listing page
    if (site.selectors.card) return document.querySelector(site.selectors.card) !== null;
    return false;
  }

  function urlChanged() {
    // spa navigation check — pathname + search so ?query=x changes trigger a rerun
    const current = location.pathname + location.search;
    if (lastPathname === current) return false;
    lastPathname = current;
    return true;
  }

  // ── 4. the main filter ────────────────────────────────────────────────────
  function applyFilter() {
    // don't run while the user is peeking at hidden items
    // mutationobserver and react re-renders will keep firing — this stops them
    // from re-hiding cards mid-peek
    if (temporarilyShowing) return;

    // strategy a0 — url param injection
    // if the site uses a filter param (e.g. jb hi-fi ?excludeMarketplace=true)
    // and it's missing, location.replace() fires here and the rest of this run is skipped —
    // carrying on would click the native button too, adding an unfiltered history entry
    if (ensureUrlParam()) return;

    // strategy a0.5 — patch outbound links/forms so the next navigation already
    // has the param (avoids the load-then-reload flash on subsequent pages).
    // runs in every state: when not filtering it puts the site's own links back
    patchOutboundNavigation();

    if (!filterEnabled || filterMode !== "toggle") unclickNativeFilterButton();

    if (!filterEnabled) {
      restoreAll();
      brandFilterButton(); // not eligible while off, so this restores the site's button
      updateBadge(0, 0);
      return;
    }

    const { selectors } = site;
    let hiddenCount = 0, highlightCount = 0;

    if (isListingPage()) {

      if (filterMode === "toggle") {
        // strategy a — card hiding (primary)
        // runs first so sellers that slip past the native filter (e.g. woolworths healthylife)
        // are still caught by badge/shadow/text detection
        // guarded because sites with a url-param-only strategy (jb hi-fi on collections,
        // jaycar) ship an empty card selector — querySelectorAll("") throws SyntaxError
        if (selectors.card) document.querySelectorAll(selectors.card).forEach((card) => {
          const isMP = isMarketplaceCard(card);
          card.classList.toggle(HIDDEN_CLASS, isMP);
          card.classList.remove(HIGHLIGHT_CLASS);
          if (isMP) hiddenCount++;
        });

        // strategy a1 — native button (secondary)
        // server-side filter means no grid holes on the next load — supplements card hiding
        // if it triggers a page reload, card hiding re-runs on the cleaner result set
        if (site.filterButton) clickNativeFilterButton();

      } else {
        // strategy c — highlight mode
        // restore any previously hidden cards, then mark marketplace cards with purple overlay
        // user asked to see everything, just call attention to the third-party ones
        document.querySelectorAll(`.${HIDDEN_CLASS}`).forEach(el => {
          el.classList.remove(HIDDEN_CLASS);
          el.classList.remove(DIMMED_CLASS);
        });
        // guarded same as strategy a — empty card selector throws
        if (selectors.card) document.querySelectorAll(selectors.card).forEach((card) => {
          const isMP = isMarketplaceCard(card);
          card.classList.toggle(HIGHLIGHT_CLASS, isMP);
          if (isMP) highlightCount++;
        });
      }

    } else {
      // detail page — clean up any stale classes from listing-page browsing
      document.querySelectorAll(`.${HIDDEN_CLASS}, .${DIMMED_CLASS}, .${HIGHLIGHT_CLASS}`)
        .forEach(el => el.classList.remove(HIDDEN_CLASS, DIMMED_CLASS, HIGHLIGHT_CLASS));
    }

    // detail page warning banner
    // shown when listing-page filtering isn't possible (myer, kogan, harvey norman)
    let warningAnchor = null;
    if (!isListingPage() && selectors.detail) {
      // use querySelectorAll + find, not querySelector
      // kogan has multiple p.font-body-low-emphasis — first one is often "42mm", not "Sold by"
      // kogan and kmart also render separate mobile + desktop seller blocks — prefer the visible one
      const candidates = Array.from(document.querySelectorAll(selectors.detail))
        .filter(hasDetailTextMatch);
      const anchor = candidates.find(el => el.offsetParent !== null) || candidates[0];
      if (anchor && !isOwnSeller(anchor)) warningAnchor = anchor;
    }
    if (!warningAnchor) removeDetailWarning();
    else if (pageReady()) showDetailWarning(warningAnchor);

    // brand the native filter button when markoff's param is doing the filtering
    brandFilterButton();

    updateBadge(hiddenCount, highlightCount);
  }

  // ── 4a. decide if a card is marketplace ───────────────────────────────────
  function isMarketplaceCard(card) {
    const { selectors } = site;
    // the observer on document.body can't see into a shadow root, and tiles fill theirs late
    if (selectors.shadowBadge && card.shadowRoot) observer.observe(card.shadowRoot, WATCH);
    if (selectors.badge) {
      // check root element first — the iconic puts data-track-affiliation on the card div itself
      // not on a child, so card.matches() needs to run before querySelector
      // a card can carry more than one badge (kmart: Bestseller + Marketplace + Online only) —
      // querySelectorAll + find so badgeText isn't just tested against whichever comes first in the DOM
      const badgeEls = card.matches(selectors.badge) ? [card] : Array.from(card.querySelectorAll(selectors.badge));
      const badgeEl = selectors.badgeText
        ? badgeEls.find(el => new RegExp(selectors.badgeText, "i").test(el.textContent))
        : badgeEls[0];
      if (badgeEl) return true;
    }
    // image badge — no text to test, so it can't share a selector with badgeText
    if (selectors.badgeImage && card.querySelector(selectors.badgeImage)) return true;
    // shadow DOM check — woolworths wc-product-tile renders seller info inside a shadow root
    // normal querySelector/textContent on the host element can't reach it
    // third-party cards have a .seller-name span; first-party cards don't have one at all
    if (selectors.shadowBadge && card.shadowRoot) {
      const shadowEl = card.shadowRoot.querySelector(selectors.shadowBadge);
      if (shadowEl) {
        const text = shadowEl.textContent.trim();
        // "own seller" is site-relative, not global — Big W selling on Woolworths' Everyday
        // Market is third-party here even though FIRST_PARTY_NAMES treats "big w" as first-party
        // elsewhere. shadowOwnSeller scopes the check to this site's own name specifically.
        const isOwnStore = site.shadowOwnSeller && new RegExp(site.shadowOwnSeller, "i").test(text);
        if (!isOwnStore) return true;
      }
    }
    // no badge found — try the text heuristic as a last resort
    return cardHasMarketplaceText(card);
  }

  // ── 4b. native filter button ──────────────────────────────────────────────
  let nativeFilterActive = false;

  // build the text matcher once — uses site-specific text if provided, generic fallback otherwise
  const FILTER_BTN_TEXT_RE = site.filterButtonText
    ? new RegExp(site.filterButtonText, "i")
    : /hide everyday market|exclude marketplace|marketplace items/i;

  // set when markoff did the clicking, so stopping undoes only that. kept in sessionStorage
  // because the click often navigates or reloads
  const CLICKED_KEY = "markoff-clicked-filter";

  function findNativeFilterButton() {
    const candidates = Array.from(document.querySelectorAll(site.filterButton));
    return candidates.find(el => {
      // checkboxes need their label text checked, not the input's own text
      // jb hi-fi nests the input in an empty slider <label>, with the real label beside it —
      // climb to the first ancestor that has any text
      if (el.type === "checkbox") {
        let container = el.parentElement;
        for (let i = 0; i < 4 && container && !container.textContent.trim(); i++) container = container.parentElement;
        return container ? FILTER_BTN_TEXT_RE.test(container.textContent) : false;
      }
      // aria-switch elements — check aria-labelledby first, then element text
      if (el.getAttribute("role") === "switch") {
        const labelId  = el.getAttribute("aria-labelledby");
        const labelEl  = labelId ? document.getElementById(labelId) : null;
        return FILTER_BTN_TEXT_RE.test(labelEl ? labelEl.textContent : el.textContent);
      }
      return FILTER_BTN_TEXT_RE.test(el.textContent);
    });
  }

  const isOn = (el) => el.type === "checkbox"
    ? el.checked
    : el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true";

  // returns true if the button was found and activated
  // returns false if not found on this page (caller falls through to card hiding)
  function clickNativeFilterButton() {
    if (nativeFilterActive) return true; // already clicked it, don't click again

    const target = findNativeFilterButton();
    if (!target) return false;

    // check if the filter is already active before clicking
    if (!isOn(target)) {
      try { sessionStorage.setItem(CLICKED_KEY, "1"); } catch (_) {}
      target.click();
    }
    nativeFilterActive = true;
    return true;
  }

  // puts the site's filter back, if markoff was the one who switched it on
  function unclickNativeFilterButton() {
    if (!site.filterButton) return;
    try {
      if (!sessionStorage.getItem(CLICKED_KEY)) return;
      const target = findNativeFilterButton();
      if (!target) return; // not on this page — the next one that has it will do
      sessionStorage.removeItem(CLICKED_KEY);
      if (isOn(target)) target.click();
    } catch (_) {}
  }

  // ── 4d. brand the native filter button ────────────────────────────────────
  // jaycar's "Exclude Marketplace Products" button is pure url-driven — no
  // aria-pressed/checked, renders unchecked even when ?excludeEa=1 is active,
  // so it looks broken once markoff is doing the filtering. swap its contents
  // for markoff branding so it reads as an active "filtered by markoff" state.
  // matches are narrowed by /marketplace/i because jaycar renders the
  // "in-stock at store" button with the same css-module class.
  const BRAND_ATTR = "data-markoff-branded";
  const originalNodes = new WeakMap(); // button → the site's own contents, put back on restore

  // the tag icon paths are from Feather (https://feathericons.com), MIT licensed:
  // Copyright (c) 2013-2023 Cole Bemis
  // Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
  // associated documentation files (the "Software"), to deal in the Software without restriction,
  // including without limitation the rights to use, copy, modify, merge, publish, distribute,
  // sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
  // furnished to do so, subject to the following conditions: The above copyright notice and this
  // permission notice shall be included in all copies or substantial portions of the Software.
  // THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
  // BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
  // NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
  // DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  // OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
  function buildBrandLabel() {
    const svgEl = (tag, attrs) => {
      const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      return el;
    };
    const icon = svgEl("svg", {
      width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "#6b21a8",
      "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round",
    });
    icon.append(
      svgEl("path", { d: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.83z" }),
      svgEl("line", { x1: 7, y1: 7, x2: 7.01, y2: 7 }),
      svgEl("line", { x1: 3, y1: 21, x2: 21, y2: 3 }),
    );
    const text = document.createElement("span");
    text.style.color = "#6b21a8";
    text.textContent = site.brandButtonText || "Marketplace Items Hidden";
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;gap:8px;align-items:center;pointer-events:none;";
    wrap.append(icon, text);
    return wrap;
  }

  function brandFilterButton() {
    if (!site.brandButton) return;
    const btns = Array.from(document.querySelectorAll(site.brandButton))
      .filter(b => /marketplace/i.test(b.textContent));
    const eligible = filterEnabled && filterMode === "toggle" && hasFilterParam();

    btns.forEach((btn) => {
      if (eligible) {
        if (btn.hasAttribute(BRAND_ATTR)) return;
        originalNodes.set(btn, Array.from(btn.childNodes));
        btn.setAttribute(BRAND_ATTR, "");
        btn.replaceChildren(buildBrandLabel());
        // clicking it would just strip the param, which markoff re-adds — pointless
        btn.style.pointerEvents = "none";
      } else if (btn.hasAttribute(BRAND_ATTR)) {
        btn.replaceChildren(...(originalNodes.get(btn) || []));
        originalNodes.delete(btn);
        btn.removeAttribute(BRAND_ATTR);
        btn.style.pointerEvents = "";
      }
    });
  }

  // ── 4c. detail page text guards ───────────────────────────────────────────

  // suppress warning when the product is sold by the retailer itself
  // kogan sells its own products under kogan.com — detailOwnSeller catches those
  function isOwnSeller(el) {
    if (!site.detailOwnSeller) return false;
    return new RegExp(site.detailOwnSeller, "i").test(el.textContent);
  }

  // some sites use a generic selector that matches all products
  // detailTextMatch narrows it — e.g. myer's ".accordion-item" is everywhere,
  // but "marketplace partner" only appears on 3P listings
  function hasDetailTextMatch(el) {
    if (!site.detailTextMatch) return true;
    return new RegExp(site.detailTextMatch, "i").test(el.textContent);
  }

  // ── 5. text heuristic fallback ────────────────────────────────────────────
  // last-ditch attempt when no badge selector matched, for when a selector breaks before
  // sites.js is updated. looks for a seller line — an element whose whole text is a marketplace
  // label or "sold by someone else" — not for those words anywhere, or product titles get hidden
  const MARKETPLACE_LINE_RE = /^marketplace(\s+(seller|item|partner|product|online only))?(\s*[:|].*)?$/i;
  const SOLD_BY_LINE_RE     = /^sold(\s+(and|&)\s+\w+)?\s+by\s*:?\s*([a-z0-9].*)$/i;
  // "sold by the metre" is a unit of sale, not a seller
  const SOLD_BY_UNIT_RE     = /^(the\s+)?(metre|meter|roll|length|kg|kilo|gram|weight|each)\b/i;

  const squash = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const OWN_NAME = squash(site.name.replace(/\(.*\)/, ""));
  // only this retailer's own name is first party: big w selling on woolworths is not.
  // "market" keeps a retailer's marketplace brand ("myer market") from counting as itself
  const isOwnStore = (seller) => squash(seller).startsWith(OWN_NAME) && !/market/i.test(seller);

  function cardHasMarketplaceText(card) {
    return Array.from(card.querySelectorAll("*")).some((el) => {
      const text = el.textContent.replace(/\s+/g, " ").trim();
      if (!text || text.length > 80) return false;
      if (MARKETPLACE_LINE_RE.test(text)) return true;
      const seller = text.match(SOLD_BY_LINE_RE)?.[3];
      return !!seller && !SOLD_BY_UNIT_RE.test(seller) && !isOwnStore(seller);
    });
  }

  // ── 6. restore helpers ────────────────────────────────────────────────────
  function restoreAll() {
    document.querySelectorAll(`.${HIDDEN_CLASS}, .${DIMMED_CLASS}, .${HIGHLIGHT_CLASS}`)
      .forEach(el => el.classList.remove(HIDDEN_CLASS, DIMMED_CLASS, HIGHLIGHT_CLASS));
    removeDetailWarning();
  }

  // ── 7. count badge ────────────────────────────────────────────────────────
  // the purple pill in the corner — shows how many items were filtered
  // clicking it in toggle mode peeks at the hidden items
  let temporarilyShowing = false;

  function updateBadge(hiddenCount, highlightCount = 0) {
    const count = hiddenCount + highlightCount;
    let badge = document.getElementById(BADGE_ID);
    if (count === 0) { badge?.remove(); temporarilyShowing = false; return; }

    if (!badge) {
      badge = document.createElement("div");
      badge.id = BADGE_ID;
      badge.addEventListener("click", handleBadgeClick);
      document.body.appendChild(badge);
    }

    if (!temporarilyShowing) {
      if (hiddenCount > 0) {
        setText(badge, `MarkOFF: ${hiddenCount} marketplace item${hiddenCount === 1 ? "" : "s"} hidden — click to peek`);
      } else {
        // highlight mode — badge is informational, clicking does nothing
        setText(badge, `MarkOFF: ${highlightCount} marketplace item${highlightCount === 1 ? "" : "s"} highlighted`);
        badge.style.cursor = "default";
      }
    }
  }

  // writing textContent swaps the text node even when the text is the same, which wakes the
  // mutationobserver and schedules the next run, forever
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function handleBadgeClick() {
    if (filterMode !== "toggle") return; // highlight mode — badge is read-only

    temporarilyShowing = !temporarilyShowing;
    const badge = document.getElementById(BADGE_ID);

    if (temporarilyShowing) {
      // swap hidden → dimmed so items are visible but clearly labelled
      document.querySelectorAll(`.${HIDDEN_CLASS}`).forEach(el => {
        el.classList.remove(HIDDEN_CLASS);
        el.classList.add(DIMMED_CLASS);
      });
      if (badge) badge.textContent = "MarkOFF: showing marketplace items — click to re-hide";
    } else {
      // swap dimmed → hidden again
      document.querySelectorAll(`.${DIMMED_CLASS}`).forEach(el => {
        el.classList.remove(DIMMED_CLASS);
        el.classList.add(HIDDEN_CLASS);
      });
      applyFilter();
    }
  }

  // vue throws away server-rendered markup that doesn't match what it expects, so a banner added
  // before it attaches takes the seller info down with it (baby bunting, first visit).
  // hydratingSelector matches something that only exists until then — its removal wakes the
  // mutationobserver, which reruns applyFilter. the cap covers the site changing that markup
  const HYDRATION_CAP_MS = 15000;
  const startedAt = Date.now();
  let capTimer = null;

  function pageReady() {
    if (!site.hydratingSelector || !document.querySelector(site.hydratingSelector)) return true;
    const left = startedAt + HYDRATION_CAP_MS - Date.now();
    if (left <= 0) return true;
    capTimer ??= setTimeout(applyFilter, left);
    return false;
  }

  // the seller pill often sits in a horizontal row (kmart: three nested flex rows, 28px tall) —
  // a banner inserted there becomes a squashed column that overlaps the product title.
  // climb until the parent stacks its children, so the banner gets a full-width line of its own
  function stackedAnchor(el) {
    while (el.parentElement && el.parentElement !== document.body) {
      const { display, flexDirection } = getComputedStyle(el.parentElement);
      const isRow = display.startsWith("inline") ||
        (display.endsWith("flex") && flexDirection.startsWith("row"));
      if (!isRow) break;
      el = el.parentElement;
    }
    return el;
  }

  // ── 8. detail page warning banner ─────────────────────────────────────────
  // inserted before the matching element (seller info, returns section, etc.)
  // only appears when listing-page filtering isn't available for this site
  function showDetailWarning(anchorEl) {
    anchorEl = stackedAnchor(anchorEl);
    // leave a banner that's already in the right place alone — re-inserting it
    // is an added node, which wakes the mutationobserver, which reruns applyFilter
    const existing = document.getElementById(WARNING_ID);
    if (existing && existing.nextElementSibling === anchorEl) return;
    existing?.remove();
    const banner = document.createElement("div");
    banner.id = WARNING_ID;
    // built node by node — amo's validator flags innerHTML on every submission
    const label = document.createElement("strong");
    label.textContent = "MarkOFF:";
    const link = document.createElement("a");
    link.href = "https://www.accc.gov.au/consumers/buying-products-and-services/buying-online";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "ACCC guidance ↗";
    banner.append(
      label,
      ` This product is sold by a third-party marketplace seller, not ${site.name} directly. ` +
      `Warranty, returns, and consumer law protections may differ. `,
      link,
    );
    anchorEl.insertAdjacentElement("beforebegin", banner);
  }

  function removeDetailWarning() { document.getElementById(WARNING_ID)?.remove(); }

  // ── 9. styles ─────────────────────────────────────────────────────────────
  // injected once into document.head — all the visual bits live here
  function injectStyles() {
    if (document.getElementById(STYLES_ID)) return;
    const s = document.createElement("style");
    s.id = STYLES_ID;
    s.textContent = `
      .${HIDDEN_CLASS} { display: none !important; }

      .${DIMMED_CLASS} {
        opacity: 0.3 !important; pointer-events: none !important;
        position: relative !important; filter: grayscale(60%) !important;
      }
      .${DIMMED_CLASS}::after {
        content: "Marketplace seller";
        position: absolute; top: 8px; left: 8px;
        background: #6b21a8; color: #fff;
        font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 4px;
        pointer-events: none; z-index: 10;
      }

      .${HIGHLIGHT_CLASS} {
        position: relative !important;
        outline: 2px solid #7c3aed !important;
        outline-offset: 2px !important;
        border-radius: 4px !important;
      }
      .${HIGHLIGHT_CLASS}::before {
        content: "Marketplace seller";
        position: absolute; top: 0; left: 0; right: 0;
        background: rgba(109,40,168,0.12);
        color: #6b21a8; font-family: system-ui, sans-serif;
        font-size: 11px; font-weight: 700; text-align: center;
        padding: 3px 0; z-index: 10; pointer-events: none;
        border-radius: 4px 4px 0 0;
      }

      #${BADGE_ID} {
        position: fixed; bottom: 20px; right: 20px; z-index: 2147483647;
        background: #6b21a8; color: #fff;
        font-family: system-ui, sans-serif; font-size: 13px; font-weight: 600;
        padding: 8px 16px; border-radius: 24px;
        box-shadow: 0 3px 12px rgba(107,33,168,0.35);
        cursor: pointer; user-select: none;
        transition: background 0.15s, transform 0.1s; white-space: nowrap;
      }
      #${BADGE_ID}:hover { background: #7e22ce; transform: translateY(-1px); }
      #${BADGE_ID}:active { transform: translateY(0); }

      #${WARNING_ID} {
        background: #fef3c7; border: 1px solid #f59e0b; border-left: 4px solid #f59e0b;
        color: #78350f; font-family: system-ui, sans-serif;
        font-size: 14px; padding: 12px 16px; border-radius: 6px;
        margin: 12px 0; line-height: 1.5;
      }
      #${WARNING_ID} strong { color: #6b21a8; }
      #${WARNING_ID} a { color: #78350f; font-weight: 600; }
    `;
    document.head.appendChild(s);
  }

  // ── 10. url param injection ───────────────────────────────────────────────
  // for sites that support a server-side filter param (jb hi-fi: ?excludeMarketplace=true)
  // injecting at the url level is cleaner than hiding cards — server returns pre-filtered results

  function parseFilterParam() {
    if (!site.filterUrlParam) return null;
    const eq = site.filterUrlParam.indexOf("=");
    return eq === -1
      ? { key: site.filterUrlParam, val: "true" }
      : { key: site.filterUrlParam.slice(0, eq), val: site.filterUrlParam.slice(eq + 1) };
  }

  function addFilterParam(urlStr) {
    try {
      const fp = parseFilterParam();
      if (!fp) return urlStr;
      const u = new URL(urlStr, location.origin);
      if (u.searchParams.get(fp.key) === fp.val) return urlStr; // already there
      u.searchParams.set(fp.key, fp.val);
      return u.toString();
    } catch (_) { return urlStr; }
  }

  function hasFilterParam(urlStr = location.href) {
    try {
      const fp = parseFilterParam();
      if (!fp) return true; // no param needed for this site
      return new URL(urlStr, location.origin).searchParams.get(fp.key) === fp.val;
    } catch (_) { return false; }
  }

  // only inject the param on paths that support it
  // jb hi-fi ?excludeMarketplace=true works on /collections but breaks /search entirely
  // filterUrlParamPatterns scopes it to safe paths
  function shouldInjectParam(pathname = location.pathname) {
    if (!site.filterUrlParam) return false;
    if (site.filterUrlParamPatterns?.length) {
      return site.filterUrlParamPatterns.some(p => pathname.includes(p));
    }
    return isListingPage(pathname);
  }

  // one redirect per url: a retailer that drops the param again would otherwise reload for ever.
  // sessionStorage covers the server sending us back, paramSeen covers the page rewriting the
  // address bar after it loaded
  const TRIED_KEY = "markoff-param-tried";
  let paramSeen   = null; // url (param aside) this document has shown filtered
  let redirecting = null; // url this document is already leaving

  function withoutFilterParam(urlStr = location.href) {
    const u = new URL(urlStr);
    u.searchParams.delete(parseFilterParam().key);
    u.hash = "";
    return u.toString();
  }

  // returns true when it has started a navigation to the filtered url
  function ensureUrlParam() {
    if (!filterEnabled || filterMode !== "toggle") return false;
    if (!shouldInjectParam()) return false;
    const page = withoutFilterParam();
    if (redirecting === page) return true;
    try {
      const triedKey = `${TRIED_KEY}:${page}`;
      if (hasFilterParam()) {
        paramSeen = page;
        sessionStorage.removeItem(triedKey);
        return false;
      }
      if (paramSeen === page || sessionStorage.getItem(triedKey)) return false; // card hiding takes over
      sessionStorage.setItem(triedKey, "1");
    } catch (_) { return false; } // no session storage, no way to stop a loop
    redirecting = page;
    location.replace(addFilterParam(location.href));
    return true;
  }

  // ── 10a. pre-navigation param injection ───────────────────────────────────
  // ensureUrlParam() fires after the page has loaded, so a cold navigation to a
  // listing page renders unfiltered results first, then location.replace()s —
  // a visible reload flash. instead, rewrite the navigation *before* it happens:
  //   - link hrefs get the param patched in, so the browser requests the filtered url directly
  //   - GET form submissions get the param added as a hidden field at capture phase
  //   - spa navigations are picked up in watchNavigation() and get the param on the rerun
  // the only remaining redirect is a typed/bookmarked url without the param —
  // unavoidable without a network-level redirect (declarativeNetRequest can't
  // express "url lacks param", RE2 has no lookahead — it'd redirect-loop).
  function patchOutboundNavigation() {
    if (!site.filterUrlParam) return;

    // rewrite hrefs on listing-page links pointing at other listing pages
    // runs on every applyFilter via the mutationobserver debounce — cheap enough
    // reversible: original href is stashed, restored when filtering is off/highlight mode,
    // unless the site has written a different href to that element since
    const fp = parseFilterParam();
    const eligible = filterEnabled && filterMode === "toggle";
    document.querySelectorAll("a[href]").forEach((a) => {
      // restore previously patched links when no longer eligible
      const patched = a.dataset.markoffPatchedHref;
      if (patched) {
        const stillOurs = a.getAttribute("href") === patched;
        if (stillOurs && eligible) return;
        if (stillOurs) a.setAttribute("href", a.dataset.markoffOriginalHref);
        delete a.dataset.markoffOriginalHref;
        delete a.dataset.markoffPatchedHref;
      }
      if (!eligible) return;
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      try {
        const u = new URL(href, document.baseURI); // relative links resolve against the page
        if (u.origin !== location.origin) return;
        if (!shouldInjectParam(u.pathname)) return;
        if (u.searchParams.get(fp.key) === fp.val) return;
        a.dataset.markoffOriginalHref = href;
        u.searchParams.set(fp.key, fp.val);
        a.dataset.markoffPatchedHref = u.toString(); // full url: a bare //path names another host
        a.setAttribute("href", a.dataset.markoffPatchedHref);
      } catch (_) {}
    });

    // capture-phase submit listener — adds the param as a field before the browser
    // builds the request (a GET submission replaces the action's query with the fields,
    // so the action can't carry it). jaycar's search form does a GET to /search.
    if (!window.__markoffSubmitPatched) {
      document.addEventListener("submit", (e) => {
        const form = e.target;
        if (!(form instanceof HTMLFormElement)) return;
        // drop the field from an earlier submit — a form the site handles itself stays in the page
        form.querySelector("input[data-markoff-param]")?.remove();
        if (!filterEnabled || filterMode !== "toggle" || form.method?.toLowerCase() !== "get") return;
        try {
          const u = new URL(form.action || location.href, location.origin);
          if (u.origin !== location.origin || !shouldInjectParam(u.pathname)) return;
          const { key, val } = parseFilterParam();
          if (form.elements.namedItem(key)) return; // the site's form already carries it
          const field = document.createElement("input");
          field.type = "hidden";
          field.name = key;
          field.value = val;
          field.setAttribute("data-markoff-param", "");
          form.appendChild(field);
        } catch (_) {}
      }, true);
      window.__markoffSubmitPatched = true;
    }
  }

  // ── 11. spa navigation ────────────────────────────────────────────────────
  // react / angular / next apps swap pages without a real navigation event.
  // wrapping history.pushState doesn't work here: content scripts run in an
  // isolated world, so the wrapper only sees the extension's own calls, never
  // the page's. events do cross worlds, so listen instead:
  //   - navigation "currententrychange" (chrome, recent firefox) fires after
  //     every pushState/replaceState/traverse, including the page's
  //   - popstate catches back/forward where the navigation api is missing
  //   - the mutationobserver checks the url too, for browsers with neither
  // spa navigations to a param-scoped path pick the param up through
  // ensureUrlParam on the rerun (or already have it via patched links)
  const DEBOUNCE_MS = 300;
  const MAX_WAIT_MS = 1000; // a page that never stops changing still gets filtered
  let debounceTimer = null;
  let waitingSince  = 0;

  function scheduleFilter() {
    // debounce because mutationobserver fires a lot during renders
    if (debounceTimer === null) waitingSince = Date.now();
    clearTimeout(debounceTimer);
    const wait = Math.min(DEBOUNCE_MS, waitingSince + MAX_WAIT_MS - Date.now());
    debounceTimer = setTimeout(() => { debounceTimer = null; applyFilter(); }, Math.max(0, wait));
  }

  function onNavigate() {
    if (!urlChanged()) return;
    temporarilyShowing = false; // reset peek state on every page change
    restoreAll();
    nativeFilterActive = false; // button state is per-page, not per-session
    scheduleFilter();
  }

  function watchNavigation() {
    if (window.navigation?.addEventListener) {
      window.navigation.addEventListener("currententrychange", onNavigate);
    }
    window.addEventListener("popstate", onNavigate);
  }

  // ── 12. mutationobserver ──────────────────────────────────────────────────
  // catches lazy-loaded cards, infinite scroll additions, and frameworks that reuse a card
  // by changing its text or classes
  // debounced so it doesn't hammer applyFilter on every individual dom mutation
  // our own badge/banner insertions are skipped, or they'd schedule a rerun forever
  const isOwnNode = (n) => n.nodeType === 1 && typeof n.id === "string" && n.id.startsWith("markoff-");

  const WATCH = {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["class"], attributeOldValue: true,
  };

  // text, class and removal changes only matter inside a card or a seller block, or every
  // clock and carousel on the page would cause a rerun
  const WATCHED = [site.selectors.card, site.selectors.detail].filter(Boolean).join(", ");

  function inWatched(node) {
    if (node.getRootNode() instanceof ShadowRoot) return true; // only card shadow roots are observed
    const el = node.nodeType === 1 ? node : node.parentElement;
    return !!WATCHED && !!el?.closest(WATCHED);
  }

  const classSet = (value) => (value || "").trim().split(/\s+/).sort().join(" ");

  function isPageChange(m) {
    // same classes written back (our own classList.remove does that) is not a change
    if (m.type === "attributes") {
      return classSet(m.oldValue) !== classSet(m.target.getAttribute("class")) && inWatched(m.target);
    }
    if (m.type === "characterData") return inWatched(m.target);
    return Array.from(m.addedNodes).some(n => !isOwnNode(n)) ||
      (Array.from(m.removedNodes).some(n => !isOwnNode(n)) && inWatched(m.target));
  }

  let observer = null;

  function startObserver() {
    observer = new MutationObserver((mutations) => {
      if (!mutations.some(isPageChange)) return;
      // url changed with no navigation event (no navigation api) — treat as a page change
      if ((location.pathname + location.search) !== lastPathname) onNavigate();
      else scheduleFilter();
    });
    observer.observe(document.body, WATCH);
  }

  // ── 13. settings changes ──────────────────────────────────────────────────
  // the popup writes synced storage and every open retailer tab hears it, so none needs a reload
  function onPrefs(prefs) {
    const wasEnabled = filterEnabled, wasMode = filterMode;
    const wasFiltering = wasEnabled && wasMode === "toggle";
    readPrefs(prefs);
    if (filterEnabled === wasEnabled && filterMode === wasMode) return;
    nativeFilterActive = false;
    // applyFilter() bails while peeking, so a change mid-peek would otherwise do nothing
    temporarilyShowing = false;
    restoreAll();
    // off or highlight, on results the server filtered: only loading the unfiltered url
    // brings the marketplace items back
    const stopped = wasFiltering && !(filterEnabled && filterMode === "toggle");
    if (stopped && shouldInjectParam() && hasFilterParam()) {
      const u = new URL(location.href);
      u.searchParams.delete(parseFilterParam().key);
      location.replace(u.toString());
      return;
    }
    applyFilter();
  }

  function watchPrefs() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "sync" && PREF_KEYS.some(k => k in changes)) chrome.storage.sync.get(PREF_KEYS, onPrefs);
    });
  }

  // ── bootstrap ─────────────────────────────────────────────────────────────
  function init() {
    injectStyles();
    watchNavigation();
    watchPrefs();
    startObserver();
    applyFilter();
  }
})();
