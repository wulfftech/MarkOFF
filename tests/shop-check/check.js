// Loads one page per shop in headless Chromium with the extension, and says whether it still finds
// marketplace items. See README.md.
// Run: node check.js --state <file> [--out <file>] [--only id,id] [--timeout s] [--delay s] [--sandbox]
// Exit: 0 every shop ok or blocked, 1 a shop loaded and nothing matched, 2 the check itself failed.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { classify, updateState, summarise, exitCode } = require("./classify");

const ROOT = path.resolve(__dirname, "..", "..");
const SETTLE_MS = 25000; // how long a loaded page gets to draw its products

function loadSites() {
  global.window = {};
  require(path.join(ROOT, "sites.js"));
  return global.window.MARKOFF_SITES.filter((s) => s.active !== false);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch({ sandbox = false, headless = true } = {}) {
  const { chromium } = require("playwright");
  const base = {
    headless,
    chromiumSandbox: sandbox,
    // the full Chromium: the headless shell can't load extensions
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chromium" }),
  };
  const probe = await chromium.launch(base);
  const major = probe.version().split(".")[0];
  await probe.close();
  const platform = process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "markoff-check-"));
  const ctx = await chromium.launchPersistentContext(profile, {
    ...base,
    userAgent: `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
    viewport: { width: 1366, height: 900 },
    locale: "en-AU",
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  });
  const close = async () => {
    await ctx.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  // Highlight only labels: no card is hidden, no filter button is clicked, no URL is rewritten
  await sw.evaluate(() => chrome.storage.sync.set({ globalEnabled: true, filterMode: "highlight" }));
  return { ctx, close };
}

// what the extension did to the page, read from the DOM. Runs in the page.
function look(site) {
  const all = (sel) => { try { return sel ? Array.from(document.querySelectorAll(sel)) : []; } catch (_) { return []; } };
  const { card, badge, badgeImage, shadowBadge } = site.selectors;
  let matched;
  if (card && (badge || badgeImage || shadowBadge)) matched = document.querySelectorAll(".markoff-highlighted").length;
  // no badge on the cards: the shop's own marketplace filter button is what MarkOFF relies on
  else if (site.brandButton) matched = all(site.brandButton).filter((b) => /marketplace/i.test(b.textContent)).length;
  // product page only: the warning banner
  else matched = document.getElementById("markoff-detail-warning") ? 1 : 0;
  const text = document.body?.innerText || "";
  return {
    matched,
    cards: all(card).length,
    injected: !!document.getElementById("markoff-styles"),
    title: document.title.slice(0, 120),
    text: text.slice(0, 3000),
    textLength: text.length,
  };
}

const onShop = (url, domain) => {
  try {
    const { hostname } = new URL(url);
    return hostname === domain || hostname.endsWith(`.${domain}`);
  } catch (_) { return false; }
};

// one page, one retry if the connection failed, all inside timeoutMs
async function checkShop(ctx, site, url, { timeoutMs = 60000, settleMs = SETTLE_MS } = {}) {
  const started = Date.now();
  const left = () => started + timeoutMs - Date.now();
  const page = await ctx.newPage();
  let seen = {};
  let status = null;
  // a challenge page that solves itself reloads: keep the last document status
  page.on("response", (r) => {
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) status = r.status();
  });

  const work = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.max(1000, left()) });
        break;
      } catch (e) {
        const why = e.message.split("\n")[0].replace(/^page\.goto: /, "");
        if (attempt > 1 || /Timeout/i.test(why) || left() < 15000) { seen.navError = why.slice(0, 120); return; }
        await sleep(5000);
      }
    }
    const until = Math.min(Date.now() + settleMs, started + timeoutMs - 1000);
    do {
      await sleep(1000);
      // fails while the page is navigating: the next turn reads the new one
      seen = await page.evaluate(look, site).catch(() => seen);
      if (seen.matched > 0) return;
      await page.mouse.wheel(0, 600).catch(() => {}); // lazy product grids
    } while (Date.now() < until);
  };

  let timer;
  await Promise.race([work(), new Promise((r) => { timer = setTimeout(r, timeoutMs); })]);
  clearTimeout(timer);
  if (seen.textLength === undefined && !seen.navError) seen.navError = "timeout";
  seen.status = status;
  seen.onShop = onShop(page.url(), site.domain);
  await page.close().catch(() => {});

  return {
    id: site.id,
    url,
    ...classify(seen),
    status,
    title: seen.title || "",
    cards: seen.cards || 0,
    matched: seen.matched || 0,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

function parseArgs(argv) {
  const opts = { timeout: 60, delay: 10, sandbox: false };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (argv[i] === "--sandbox") opts.sandbox = true;
    else if (["--state", "--out", "--only", "--timeout", "--delay"].includes(argv[i]) && argv[i + 1] !== undefined) opts[name] = argv[++i];
    else throw new Error(`unknown or incomplete argument ${argv[i]}`);
  }
  if (!opts.state) throw new Error("--state <file> is required");
  opts.timeout = Number(opts.timeout);
  opts.delay = Number(opts.delay);
  if (!(opts.timeout > 0) || !(opts.delay >= 0)) throw new Error("--timeout and --delay take seconds");
  opts.out ??= path.join(path.dirname(opts.state), "shop-check.json");
  return opts;
}

function readState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") console.error(`state file not read, starting again: ${e.message}`);
    return {};
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(`${file}.tmp`, file);
}

async function main(argv) {
  const opts = parseArgs(argv);
  const urls = require("./shops");
  let sites = loadSites();
  if (opts.only) {
    const only = opts.only.split(",");
    const unknown = only.filter((id) => !sites.some((s) => s.id === id));
    if (unknown.length) throw new Error(`unknown shop ${unknown.join(", ")}`);
    sites = sites.filter((s) => only.includes(s.id));
  }
  const missing = sites.filter((s) => !urls[s.id]).map((s) => s.id);
  if (missing.length) throw new Error(`no page in shops.js for ${missing.join(", ")}`);

  const browser = await launch({ sandbox: opts.sandbox });
  const results = [];
  try {
    for (const [i, site] of sites.entries()) {
      if (i) await sleep(opts.delay * 1000);
      const r = await checkShop(browser.ctx, site, urls[site.id], { timeoutMs: opts.timeout * 1000 });
      results.push(r);
      console.log(`${r.id}: ${r.result} (cards ${r.cards}, matched ${r.matched}, http ${r.status ?? "-"}, ${r.seconds}s)${r.reason ? ` ${r.reason}` : ""}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const { state, report } = updateState(readState(opts.state), results);
  const summary = summarise(results, report);
  const code = exitCode(results);
  writeJson(opts.out, { ran: new Date().toISOString(), summary, exit: code, reported: report, shops: results });
  writeJson(opts.state, state);
  console.log(summary); // last: a job runner takes the last line as the summary
  return code;
}

module.exports = { launch, checkShop, loadSites, parseArgs, main };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e) => {
      console.error(e.stack || e.message);
      console.log(`check failed: ${e.message.split("\n")[0]}`);
      process.exit(2);
    },
  );
}
