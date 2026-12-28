// The whole check against stand-in pages: the real extension in headless Chromium, every request
// answered here or aborted, the proxy pointed at a closed port. Run: node fixtures.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { launch, checkShop, loadSites } = require("./check");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", `${name}.html`), "utf8");
const filler = (html) => html + `<p>${"Made-up shop text. ".repeat(40)}</p>`;

// shop, fixture, status, expected result, expected matches
const CASES = [
  ["bigw", "cards-match", 200, "ok", 1],
  ["bigw", "cards-renamed", 200, "no-match", 0],
  ["bigw", "blocked", 403, "blocked", 0],
  ["jaycar", "filter-button", 200, "ok", 1],
  ["kogan", "product-seller", 200, "ok", 1],
];

(async () => {
  const sites = loadSites();
  const browser = await launch();
  let failed = 0;
  try {
    let serve;
    await browser.ctx.route(/^https?:/, (route) => {
      if (route.request().resourceType() !== "document" || !serve) return route.abort();
      route.fulfill({ status: serve.status, contentType: "text/html", body: serve.body });
    });
    const check = (id) => checkShop(browser.ctx, sites.find((s) => s.id === id), `https://www.${sites.find((s) => s.id === id).domain}/search`,
      { timeoutMs: 20000, settleMs: 3000 });

    for (const [id, name, status, result, matched] of CASES) {
      serve = { status, body: status === 200 ? filler(fixture(name)) : fixture(name) };
      const r = await check(id);
      try {
        assert.deepStrictEqual([r.result, r.matched], [result, matched], JSON.stringify(r));
        console.log(`PASS ${id} ${name}: ${result}`);
      } catch (e) { failed++; console.log(`FAIL ${id} ${name}: ${e.message}`); }
    }

    serve = null; // the connection fails
    const r = await check("bigw");
    if (r.result === "blocked" && r.reason) console.log("PASS bigw unreachable: blocked");
    else { failed++; console.log(`FAIL bigw unreachable: ${JSON.stringify(r)}`); }
  } finally {
    await browser.close();
  }
  console.log(`\nShop check fixtures: ${CASES.length + 1 - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
