// tests/runner/fixture-tests.js
// Behaviour tests for content/filter.js and background.js: the real unpacked extension in headless
// Chromium, against stand-in pages served at retailer URLs. Nothing leaves the machine: every
// request is answered here or aborted, and the browser's proxy points at a closed port.
//
// Needs playwright-core and a Playwright Chromium, as live-extension-tests.js does:
//   NODE_PATH=<somewhere>/node_modules CHROMIUM=<path to chrome.exe> node tests/runner/fixture-tests.js [name ...]
// Names filter by test id prefix (R3, R10 …). Exits 1 on any failure.

const path = require("path");
const fs = require("fs");
const os = require("os");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "..", "..");
const CHROMIUM = process.env.CHROMIUM;
const ONLY = process.argv.slice(2);

const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });

let ctx, ctl, extId;
let serve = () => "";
let loads = []; // every document request the current test made

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (ok, msg) => { if (!ok) throw new Error(msg); };

// polls until fn() is truthy; page reloads mid-poll are expected
async function until(fn, msg, ms = 4000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(msg + (last ? ` (${last.message.split("\n")[0]})` : ""));
}

async function open(url, html) {
  if (html !== undefined) serve = typeof html === "function" ? html : () => html;
  const page = await ctx.newPage(); // a new tab, so sessionStorage starts empty
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("markoff-styles"), null, { timeout: 5000 });
  return page;
}

// what popup.js does: write synced storage, with `front` as the active tab
async function popup(front, prefs) {
  await front.bringToFront();
  await ctl.evaluate((prefs) => chrome.storage.sync.set(prefs), prefs);
}
const turnOff = (page) => popup(page, { globalEnabled: false });
const turnOn = (page) => popup(page, { globalEnabled: true });
const setMode = (page, mode) => popup(page, { filterMode: mode });

const has = (page, sel, cls) => page.evaluate(([s, c]) => document.querySelector(s).classList.contains(c), [sel, cls]);
const attr = (page, sel, name) => page.evaluate(([s, n]) => document.querySelector(s).getAttribute(n), [sel, name]);

const doc = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>stand-in</title></head><body>${body}</body></html>`;

// ── stand-in pages ─────────────────────────────────────────────────────────
const bigwCard = (id, inner) => `<div data-testid="product-tile" id="${id}"><div>${inner}</div></div>`;
const bigwPill = `<span class="MarketplacePill">pill</span>`;

// ── tests ──────────────────────────────────────────────────────────────────
test("R1", "a page script cannot reload the extension", async ({ sw }) => {
  const page = await open("https://www.bigw.com.au/search?text=a", doc(""));
  await sw.evaluate(() => { self.__alive = true; });
  await page.evaluate(() => window.postMessage({ type: "MARKOFF_RELOAD" }, "*"));
  await sleep(2000);
  const alive = await sw.evaluate(() => self.__alive === true).catch(() => false);
  assert(alive, "the service worker restarted");
});

test("R19", "installing writes nothing to synced storage", async ({ installed }) => {
  assert(Object.keys(installed).length === 0, `install wrote ${JSON.stringify(installed)}`);
});

const jaycarHome = doc(`<a id="cat" href="/tools/c/1?page=2">Tools</a>`);
const PATCHED = /excludeEa=1/;

for (const [name, stop] of [["turned off", turnOff], ["switched to Highlight", (p) => setMode(p, "highlight")]]) {
  test("R3", `patched links are restored when ${name}`, async () => {
    const page = await open("https://www.jaycar.com.au/", jaycarHome);
    await until(async () => PATCHED.test(await attr(page, "#cat", "href")), "link was never patched");
    await stop(page);
    await until(async () => (await attr(page, "#cat", "href")) === "/tools/c/1?page=2", "link still carries the filter param");
  });
}

test("R3", "a link the site has since changed is left alone", async () => {
  const page = await open("https://www.jaycar.com.au/", jaycarHome);
  await until(async () => PATCHED.test(await attr(page, "#cat", "href")), "link was never patched");
  await page.evaluate(() => document.getElementById("cat").setAttribute("href", "/audio/c/2"));
  await turnOff(page);
  await sleep(800);
  assert((await attr(page, "#cat", "href")) === "/audio/c/2", `href became ${await attr(page, "#cat", "href")}`);
});

test("R4", "turning off puts the site's own filter button back", async () => {
  // a path MarkOFF doesn't inject on, so nothing reloads the page and hides the defect
  const page = await open("https://www.jaycar.com.au/brand/x?excludeEa=1",
    doc(`<button id="btn" class="ProductListFilters_filterBtn__a1">Exclude Marketplace Products</button>`));
  const text = () => page.textContent("#btn");
  await until(async () => /Hidden/.test(await text()), "button was never branded");
  await turnOff(page);
  await until(async () => (await text()) === "Exclude Marketplace Products", "button still says MarkOFF is filtering");
  assert((await attr(page, "#btn", "style")) !== "pointer-events: none;", "button still can't be clicked");
});

// records whether a card MarkOFF hid ever became visible again
const flashWatch = `<script>
  window.flashes = 0;
  new MutationObserver((ms) => ms.forEach((m) => {
    if (/markoff-hidden/.test(m.oldValue || "") && !m.target.classList.contains("markoff-hidden")) window.flashes++;
  })).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
</script>`;

test("R6", "a URL with a query is not treated as a navigation", async () => {
  const page = await open("https://www.bigw.com.au/search?text=a", doc(bigwCard("mp", bigwPill) + flashWatch));
  await until(() => has(page, "#mp", "markoff-hidden"), "card never hidden");
  await page.evaluate(() => document.body.appendChild(document.createElement("p")));
  await sleep(900);
  assert((await page.evaluate(() => window.flashes)) === 0, "hidden card reappeared without any navigation");
});

test("R7", "MarkOFF's own badge does not schedule another run", async () => {
  const page = await open("https://www.bigw.com.au/search", doc(bigwCard("mp", bigwPill)));
  await until(() => has(page, "#mp", "markoff-hidden"), "card never hidden");
  await sleep(700);
  const writes = await page.evaluate(() => new Promise((res) => {
    let n = 0;
    const mo = new MutationObserver((ms) => { n += ms.length; });
    mo.observe(document.getElementById("markoff-count-badge"), { childList: true, characterData: true, subtree: true });
    setTimeout(() => { mo.disconnect(); res(n); }, 1500);
  }));
  assert(writes === 0, `badge rewritten ${writes} times in 1.5s on a static page`);
});

const HN = "https://www.harveynorman.com.au/catalogsearch/result/?q=x";
const hnCard = (id, inner) => `<div data-testid="product-card" id="${id}"><div>${inner}</div></div>`;

async function fallback(url, card, cases) {
  const page = await open(url, doc(cases.map(([inner], i) => card(`c${i}`, inner)).join("") + card("mp", `<p>Sold by Dodgy Traders</p>`)));
  await until(() => has(page, "#mp", "markoff-hidden"), "a third-party seller line was not caught");
  const wrong = [];
  for (const [i, [inner, hidden]] of cases.entries()) {
    if ((await has(page, `#c${i}`, "markoff-hidden")) !== hidden) wrong.push(`${hidden ? "kept" : "hid"} ${inner}`);
  }
  assert(!wrong.length, wrong.join("; "));
}

test("R10", "product text that mentions marketplace or sold by is not a seller line", async () => {
  await fallback("https://www.bigw.com.au/search", bigwCard, [
    [`<h3>Marketplace Play Set</h3>`, false],
    [`<h3>Rope - Sold by the Metre</h3>`, false],
    [`<span>Sold by the metre</span>`, false],
    [`<p>Stocks sold by the dozen at your local marketplace</p>`, false],
  ]);
});

test("R10", "seller lines and marketplace labels are still caught", async () => {
  await fallback("https://www.bigw.com.au/search", bigwCard, [
    [`<span>Marketplace</span>`, true],
    [`<div><span>Marketplace seller</span></div>`, true],
    [`<div><span>Sold by</span> <a>Dodgy Traders</a></div>`, true],
    [`<div><span>Sold by</span><a>Dodgy Traders</a></div>`, true],
    [`<p>Sold and shipped by Dodgy Traders</p>`, true],
    [`<p>Sold by Big W</p>`, false],
    [`<p>Sold by Kmart</p>`, true],
  ]);
});

test("R10", "the current retailer's own name is not third party", async () => {
  await fallback(HN, hnCard, [[`<p>Sold by Harvey Norman</p>`, false]]);
  await fallback("https://www.myer.com.au/search?query=x",
    (id, inner) => `<div class="product-detail" id="${id}"><div>${inner}</div></div>`,
    [[`<p>Sold by Myer</p>`, false], [`<p>Sold by: MYER</p>`, false]]);
});

const JB = "https://www.jbhifi.com.au/collections/tv";
const jbCard = `<div data-testid="product-card-content" id="mp"><span data-testid="marketplace-seller_callout_product-card">m</span></div>`;

test("R11", "a retailer that redirects the param away is tried once, then cards are hidden", async () => {
  const page = await open(JB, (url) => doc(jbCard +
    (url.searchParams.has("excludeMarketplace") ? `<script>location.replace(location.pathname)</script>` : "")));
  await sleep(3000);
  assert(loads.length <= 3, `${loads.length} page loads: reload loop`);
  await until(() => has(page, "#mp", "markoff-hidden"), "no card hiding after giving up on the param");
});

test("R11", "a site that rewrites the param out of the address bar is not reloaded", async () => {
  await open(JB, doc(jbCard + `<script>setTimeout(() => {
    history.replaceState(null, "", location.pathname);
    document.body.appendChild(document.createElement("p"));
  }, 1200)</script>`));
  await sleep(4000);
  assert(loads.length === 2, `${loads.length} page loads: ${loads.join(" ")}`);
});

test("R11", "a later visit to the same URL still gets the param", async () => {
  const page = await open(JB, doc(jbCard));
  await until(() => /excludeMarketplace=true/.test(page.url()), "first visit not redirected");
  await page.goto(JB);
  await until(() => /excludeMarketplace=true/.test(page.url()), "second visit not redirected");
});

test("R14", "a GET form goes straight to the filtered URL", async () => {
  const page = await open("https://www.jbhifi.com.au/", doc(
    `<form id="f" method="get" action="/collections/all"><input name="q" value="tv"></form>`));
  await sleep(500);
  loads = [];
  await page.evaluate(() => document.getElementById("f").requestSubmit());
  await until(() => loads.length > 0, "form never submitted");
  await sleep(800);
  const u = new URL(loads[0]);
  assert(u.searchParams.get("excludeMarketplace") === "true" && u.searchParams.get("q") === "tv", `first request was ${loads[0]}`);
});

test("R14", "a GET form is left alone while MarkOFF is off", async () => {
  const page = await open("https://www.jbhifi.com.au/", doc(
    `<form id="f" method="get" action="/collections/all"><input name="q" value="tv"></form>`));
  await turnOff(page);
  await sleep(500);
  loads = [];
  await page.evaluate(() => document.getElementById("f").requestSubmit());
  await until(() => loads.length > 0, "form never submitted");
  assert(loads[0] === "https://www.jbhifi.com.au/collections/all?q=tv", `first request was ${loads[0]}`);
});

test("R15", "a double-slash path stays on the retailer's host", async () => {
  const page = await open("https://www.jaycar.com.au/", doc(
    `<a id="a" href="https://www.jaycar.com.au//evil.example/search">x</a>`));
  await until(async () => /excludeEa=1/.test(await attr(page, "#a", "href")), "link was never patched");
  const host = await page.evaluate(() => document.getElementById("a").host);
  assert(host === "www.jaycar.com.au", `link now goes to ${host}`);
});

test("R15", "a relative link keeps its path", async () => {
  const page = await open("https://www.jaycar.com.au/tools/c/1?excludeEa=1", doc(`<a id="a" href="?page=2">2</a>`));
  await until(async () => /excludeEa=1/.test(await attr(page, "#a", "href")), "link was never patched");
  const to = await page.evaluate(() => document.getElementById("a").pathname);
  assert(to === "/tools/c/1", `link now goes to ${to}`);
});

const KMART = "https://www.kmart.com.au/search/?searchTerm=x";
const kmartCard = (label) => `<ul><li data-testid="plp-grid-item" id="c"><div class="kosmos-ds-Box__a" role="status" id="b">${label}</div></li></ul>`;
const BIGW = "https://www.bigw.com.au/search";
const hidden = (page, sel = "#c") => has(page, sel, "markoff-hidden");
const settle = () => sleep(900);

test("R17", "a reused card is refiltered when only its text changes", async () => {
  const page = await open(KMART, doc(kmartCard("Bestseller")));
  await settle();
  await page.evaluate(() => { document.getElementById("b").firstChild.data = "Marketplace"; });
  await until(() => hidden(page), "not hidden", 2000);
  await page.evaluate(() => { document.getElementById("b").firstChild.data = "Online only"; });
  await until(async () => !(await hidden(page)), "still hidden", 2000);
});

test("R17", "a reused card is refiltered when only a class changes", async () => {
  const page = await open(BIGW, doc(bigwCard("c", `<span id="b" class="x">pill</span>`)));
  await settle();
  await page.evaluate(() => { document.getElementById("b").className = "MarketplacePill"; });
  await until(() => hidden(page), "not hidden", 2000);
});

test("R17", "a card whose badge is removed comes back", async () => {
  const page = await open(BIGW, doc(bigwCard("c", bigwPill)));
  await until(() => hidden(page), "never hidden");
  await settle();
  await page.evaluate(() => document.querySelector(".MarketplacePill").remove());
  await until(async () => !(await hidden(page)), "still hidden", 2000);
});

test("R17", "a card whose class the page rewrites is hidden again", async () => {
  const page = await open(BIGW, doc(bigwCard("c", bigwPill)));
  await until(() => hidden(page), "never hidden");
  await settle();
  await page.evaluate(() => { document.getElementById("c").className = "tile"; });
  await until(() => hidden(page), "not hidden again", 2000);
});

test("R17", "a shadow root filled late is seen", async () => {
  const page = await open("https://www.woolworths.com.au/shop/search/products?searchTerm=x",
    doc(`<wc-product-tile id="c"></wc-product-tile><script>document.getElementById("c").attachShadow({ mode: "open" })</script>`));
  await settle();
  await page.evaluate(() => {
    const s = document.createElement("span");
    s.className = "seller-name";
    s.textContent = "Sold by Dodgy Traders";
    document.getElementById("c").shadowRoot.appendChild(s);
  });
  await until(() => hidden(page), "not hidden", 2000);
});

test("R17", "a page that never stops adding nodes is still filtered", async () => {
  const page = await open(BIGW, doc(`<div id="grid"></div><div id="ticker"></div>
    <script>setInterval(() => document.getElementById("ticker").append(document.createElement("i")), 100)</script>`));
  await sleep(500);
  await page.evaluate((html) => { document.getElementById("grid").innerHTML = html; }, bigwCard("c", bigwPill));
  await until(() => hidden(page), "not hidden", 2500);
});

for (const mode of ["toggle", "highlight"]) {
  test("R17", `a static page is not rescanned in ${mode} mode`, async () => {
    await ctl.evaluate((m) => chrome.storage.sync.set({ filterMode: m }), mode);
    const page = await open(BIGW, doc(bigwCard("c", bigwPill) + bigwCard("d", "<p>mine</p>")));
    await sleep(1500);
    const writes = await page.evaluate(() => new Promise((res) => {
      let n = 0;
      const mo = new MutationObserver((ms) => { n += ms.length; });
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      setTimeout(() => { mo.disconnect(); res(n); }, 1500);
    }));
    assert(writes === 0, `${writes} DOM writes in 1.5s`);
  });
}

for (const [what, change, after] of [
  ["off", turnOff, async (p) => !(await has(p, "#c", "markoff-hidden"))],
  ["Highlight", (p) => setMode(p, "highlight"), (p) => has(p, "#c", "markoff-highlighted")],
  ["a site switched off", (p) => popup(p, { site_bigw: false }),
    async (p) => !(await has(p, "#c", "markoff-hidden"))],
]) {
  test("R18", `${what} reaches tabs other than the active one`, async () => {
    const back = await open(BIGW, doc(bigwCard("c", bigwPill)));
    const front = await open(BIGW);
    for (const p of [back, front]) await until(() => has(p, "#c", "markoff-hidden"), "never hidden");
    await change(front);
    await until(() => after(front), "active tab unchanged");
    await until(() => after(back), "other tab unchanged", 2000);
  });
}

const toHighlight = (p) => setMode(p, "highlight");
const stops = [["turning off", turnOff], ["switching to Highlight", toHighlight]];
const marked = (page) => page.evaluate(() => window.sameDocument === true);
const checked = (page) => page.evaluate(() => document.getElementById("n").checked);

// jb's /search switch: remembered by the site for the tab, the way a sticky filter is
const jbSwitch = doc(`<div class="Switch_switchContainer__a"><label>Exclude Marketplace products</label>
  <label><input type="checkbox" id="n"></label></div>
  <script>
    const n = document.getElementById("n");
    n.checked = sessionStorage.getItem("site-filter") === "1";
    n.addEventListener("change", () => sessionStorage.setItem("site-filter", n.checked ? "1" : "0"));
  </script>`);
const JBSEARCH = "https://www.jbhifi.com.au/search?query=x";

for (const [what, stop] of stops) {
  test("R5", `${what} reloads without the filter param`, async () => {
    const page = await open("https://www.jaycar.com.au/tools/c/1", doc(""));
    await until(() => /excludeEa=1/.test(page.url()), "param never added");
    await until(() => page.evaluate(() => !!document.getElementById("markoff-styles")), "no content script");
    await page.evaluate(() => { window.sameDocument = true; });
    await stop(page);
    await until(async () => !/excludeEa/.test(page.url()) && !(await marked(page)), `still on ${page.url()} or not reloaded`);
    await sleep(700);
    assert(!/excludeEa/.test(page.url()), `param came back: ${page.url()}`);
  });

  test("R5", `${what} switches back a native filter MarkOFF clicked`, async () => {
    const page = await open(JBSEARCH, jbSwitch);
    await until(() => checked(page), "filter never clicked");
    await stop(page);
    await until(async () => !(await checked(page)), "native filter still on");
  });

  test("R5", `${what} still finds the filter after the site reloads with it on`, async () => {
    const page = await open(JBSEARCH, jbSwitch);
    await until(() => checked(page), "filter never clicked");
    await page.reload();
    await sleep(700);
    await stop(page);
    await until(async () => !(await checked(page)), "native filter still on");
  });
}

test("R5", "a native filter the shopper switched on stays on", async () => {
  const page = await open(JBSEARCH, jbSwitch.replace(`sessionStorage.getItem("site-filter") === "1"`, "true"));
  await sleep(700);
  await turnOff(page);
  await sleep(900);
  assert(await checked(page), "MarkOFF switched off a filter it never switched on");
});

test("R5", "turning back on adds the param again", async () => {
  const page = await open("https://www.jaycar.com.au/tools/c/1", doc(""));
  await until(() => /excludeEa=1/.test(page.url()), "param never added");
  await sleep(500);
  await turnOff(page);
  await until(() => !/excludeEa/.test(page.url()), "param never removed");
  await sleep(700);
  await turnOn(page);
  await until(() => /excludeEa=1/.test(page.url()), "param not added again");
});

// the real popup, with the active tab reporting `url`. firefox: the MV2 build's two namespaces,
// where browser.* returns promises and chrome.* only takes callbacks
async function openPopup(url, { firefox = false } = {}) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.addInitScript(([url, firefox]) => {
    const real = window.chrome;
    const manifest = () => real.runtime.getManifest();
    const tabs = [{ id: 1, url }];
    window.sent = [];
    const send = (id, msg) => { window.sent.push(msg); };
    if (firefox) {
      const { get, set } = real.storage.sync;
      const sync = real.storage.sync;
      window.browser = {
        tabs: { query: async () => tabs },
        storage: { sync: { get: (k) => get.call(sync, k), set: (o) => set.call(sync, o) } },
        runtime: { getManifest: manifest },
      };
      window.chrome = {
        tabs: { query: (q, cb) => { cb?.(tabs); }, sendMessage: send },
        storage: { sync: { get: (k, cb) => { if (cb) get.call(sync, k, cb); }, set: (o, cb) => { set.call(sync, o).then(cb); } } },
        runtime: { getManifest: manifest },
      };
    } else {
      real.tabs.query = (q, cb) => (cb ? void cb(tabs) : Promise.resolve(tabs));
      real.tabs.sendMessage = async (id, msg) => send(id, msg);
    }
  }, [url, firefox]);
  await page.goto(`chrome-extension://${extId}/popup/popup.html`);
  await sleep(500);
  return page;
}
const press = (page, selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
const stored = () => ctl.evaluate(() => chrome.storage.sync.get(null));

test("R18", "the popup only writes storage, it sends no tab messages", async () => {
  const page = await openPopup("https://www.bigw.com.au/search");
  for (const s of ["#modeHighlight", "#globalToggle", "#currentSiteToggle", "#siteList input"]) await press(page, s);
  await sleep(500);
  const prefs = await stored();
  assert(prefs.filterMode === "highlight" && prefs.globalEnabled === false && prefs.site_bigw !== undefined, `stored ${JSON.stringify(prefs)}`);
  const sent = await page.evaluate(() => window.sent.length);
  assert(sent === 0, `${sent} messages sent`);
});

test("R2", "the popup loads and saves on Firefox, where chrome.* returns no promises", async () => {
  await ctl.evaluate(() => chrome.storage.sync.set({ globalEnabled: false, filterMode: "highlight" }));
  const page = await openPopup("https://www.bigw.com.au/search", { firefox: true });
  assert(!page.errors.length, page.errors[0]);
  const ui = await page.evaluate(() => ({
    sites: document.querySelectorAll("#siteList li").length,
    current: document.getElementById("currentSiteSection").hidden ? null : document.getElementById("currentSiteName").textContent,
    on: document.getElementById("globalToggle").checked,
    highlight: document.getElementById("modeHighlight").checked,
    version: document.getElementById("aboutVersion").textContent,
  }));
  assert(ui.sites > 0 && ui.current === "Big W" && !ui.on && ui.highlight && /^v\d/.test(ui.version), JSON.stringify(ui));
  for (const s of ['[data-tab="help"]', "#modeToggle", "#globalToggle", "#currentSiteToggle", '#siteList input[data-site-id="kmart"]']) await press(page, s);
  await sleep(500);
  const prefs = await stored();
  assert(prefs.filterMode === "toggle" && prefs.globalEnabled === true && prefs.site_bigw === false && prefs.site_kmart === false,
    `stored ${JSON.stringify(prefs)}`);
  assert(!(await page.evaluate(() => document.getElementById("tab-help").hidden)), "tabs are dead");
  assert(!page.errors.length, page.errors[0]);
});

test("R23", "the popup only names a shop for its own host", async () => {
  const wrong = [];
  for (const [url, name] of [
    ["https://www.kogan.com/au/", "Kogan"], ["https://kogan.com/", "Kogan"],
    ["https://notkogan.com/", null], ["https://notbigw.com.au/search", null],
  ]) {
    const page = await openPopup(url);
    const got = await page.evaluate(() => document.getElementById("currentSiteSection").hidden ? null : document.getElementById("currentSiteName").textContent);
    if (got !== name) wrong.push(`${new URL(url).host} shows ${got}`);
    await page.close();
  }
  assert(!wrong.length, wrong.join("; "));
});

test("R23", "the content script runs on each shop's https hosts and nowhere else", async () => {
  const src = fs.readFileSync(path.join(ROOT, "sites.js"), "utf8");
  const shops = eval(src.match(/const MARKOFF_SITES = (\[[\s\S]*\]);/)[1]).filter((s) => s.active !== false);
  serve = () => doc("");
  const runs = async (url) => {
    const page = await ctx.newPage();
    await page.goto(url);
    await sleep(1500);
    const injected = await page.evaluate(() => !!document.getElementById("markoff-styles"));
    const final = page.url();
    await page.close();
    assert(new URL(final).protocol === new URL(url).protocol, `${url} became ${final}`);
    return injected;
  };
  const cases = shops.flatMap(({ domain }) => [
    [`https://www.${domain}/`, true], [`https://${domain}/`, true],
    [`https://account.${domain}/`, false], [`http://www.${domain}/`, false],
  ]);
  const got = await Promise.all(cases.map(([url]) => runs(url)));
  const wrong = cases.flatMap(([url, want], i) => (got[i] === want ? [] : [`${want ? "missing on" : "runs on"} ${url}`]));
  assert(!wrong.length, `${wrong.length} wrong: ${wrong.slice(0, 4).join("; ")}`);
});

// ── harness ────────────────────────────────────────────────────────────────
(async () => {
  if (!CHROMIUM) throw new Error("set CHROMIUM to a Playwright chromium chrome.exe");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "markoff-fixture-"));
  ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROMIUM,
    headless: true,
    proxy: { server: "http://127.0.0.1:9" },
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  });
  await ctx.route(/^https?:/, (route) => {
    const req = route.request();
    if (req.resourceType() !== "document") return route.abort();
    loads.push(req.url());
    route.fulfill({ contentType: "text/html", body: serve(new URL(req.url())) });
  });

  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  extId = sw.url().split("/")[2];
  ctl = await ctx.newPage();
  await ctl.goto(`chrome-extension://${extId}/popup/popup.html`);
  await sleep(500); // let onInstalled finish
  const installed = await ctl.evaluate(() => chrome.storage.sync.get(null));

  let failed = 0, ran = 0;
  for (const t of tests) {
    if (ONLY.length && !ONLY.includes(t.id)) continue;
    ran++;
    await ctl.evaluate(async () => {
      await chrome.storage.sync.clear();
      await chrome.storage.sync.set({ globalEnabled: true, filterMode: "toggle" });
    });
    loads = [];
    try {
      await t.fn({ installed, sw });
      console.log(`PASS ${t.id} ${t.name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${t.id} ${t.name}: ${e.message.split("\n")[0]}`);
    }
    for (const p of ctx.pages()) if (p !== ctl) await p.close().catch(() => {});
  }

  console.log(`\nFixture tests: ${ran - failed} passed, ${failed} failed`);
  await ctx.close();
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(failed || !ran ? 1 : 0);
})();
