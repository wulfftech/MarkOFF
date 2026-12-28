// Offline, no browser: node --test classify.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { classify, updateState, summarise, exitCode } = require("./classify");
const { loadSites, parseArgs } = require("./check");
const shops = require("./shops");

const page = { matched: 0, cards: 0, injected: true, status: 200, onShop: true, title: "Toys", text: "x".repeat(3000), textLength: 9000 };
const of = (over) => classify({ ...page, ...over }).result;

test("a match is ok, even on a page that answered with an error status first", () => {
  assert.strictEqual(of({ matched: 3, cards: 40 }), "ok");
  assert.strictEqual(of({ matched: 1, status: 429 }), "ok");
});

test("a loaded page with nothing matched is no-match", () => {
  assert.strictEqual(of({ cards: 40 }), "no-match");
  assert.strictEqual(of({}), "no-match"); // the card selector itself broke
  assert.strictEqual(of({ cards: 40, title: "Captcha board game" }), "no-match");
  assert.strictEqual(of({ text: "Security check camera".padEnd(3000) }), "no-match"); // long page
  assert.strictEqual(classify({ ...page, cards: 40, injected: false }).reason, "content script did not run");
});

test("errors, challenges and outages are blocked", () => {
  for (const over of [
    { navError: "net::ERR_NAME_NOT_RESOLVED", textLength: 0 },
    { status: 403 },
    { status: 404 },
    { onShop: false },
    { title: "Access Denied" },
    { title: "Just a moment..." },
    { text: "We are down for maintenance", textLength: 500 },
    { textLength: 20, text: "" },
  ]) assert.strictEqual(of(over), "blocked", JSON.stringify(over));
});

const run = (state, result) => updateState(state, [{ id: "a", result }]);

test("three blocked runs in a row are reported once", () => {
  let s = {};
  const reported = [];
  for (let i = 0; i < 6; i++) {
    const r = run(s, "blocked");
    s = r.state;
    reported.push(r.report.length);
  }
  assert.deepStrictEqual(reported, [0, 0, 1, 0, 0, 0]);
});

test("a run that loads clears the count, and the shop can be reported again", () => {
  for (const loaded of ["ok", "no-match"]) {
    let s = run(run({}, "blocked").state, "blocked").state;
    s = run(s, loaded).state;
    assert.deepStrictEqual(s.shops, {});
  }
  let s = {};
  for (const result of ["blocked", "blocked", "blocked", "ok", "blocked", "blocked"]) s = run(s, result).state;
  assert.deepStrictEqual(run(s, "blocked").report, ["a"]);
});

test("a shop left out of a run keeps its count, and a damaged state is replaced", () => {
  const s = run({}, "blocked").state;
  assert.strictEqual(updateState(s, [{ id: "b", result: "ok" }]).state.shops.a.blockedRuns, 1);
  assert.strictEqual(run(null, "blocked").state.shops.a.blockedRuns, 1);
  assert.strictEqual(run({ shops: "x" }, "blocked").state.shops.a.blockedRuns, 1);
});

test("summary line and exit code", () => {
  const results = [{ id: "a", result: "ok" }, { id: "b", result: "blocked" }];
  assert.strictEqual(summarise(results, []), "1 ok, 0 no match, 1 blocked");
  assert.strictEqual(exitCode(results), 0);
  results.push({ id: "c", result: "no-match" });
  assert.strictEqual(summarise(results, ["b"]), "1 ok, 1 no match, 1 blocked; no match: c; blocked 3 runs in a row: b");
  assert.strictEqual(exitCode(results), 1);
});

test("shops.js has one page on its own host for every active shop", () => {
  const sites = loadSites();
  assert.deepStrictEqual(Object.keys(shops).sort(), sites.map((s) => s.id).sort());
  for (const s of sites) assert.match(shops[s.id], new RegExp(`^https://www\\.${s.domain.replace(/\./g, "\\.")}/`));
});

test("arguments", () => {
  assert.throws(() => parseArgs([]), /--state/);
  assert.throws(() => parseArgs(["--state"]), /incomplete/);
  assert.throws(() => parseArgs(["--state", "s", "--timeout", "x"]), /seconds/);
  assert.strictEqual(parseArgs(["--state", path.join("d", "s.json")]).out, path.join("d", "shop-check.json"));
});

test("a crash exits 2", () => {
  const state = path.join(os.tmpdir(), "markoff-check-never-written.json");
  const r = spawnSync(process.execPath, [path.join(__dirname, "check.js"), "--state", state, "--only", "nosuchshop"], { encoding: "utf8" });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /check failed: unknown shop nosuchshop/);
  assert.ok(!fs.existsSync(state));
});
