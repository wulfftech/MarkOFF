// tests/runner/publish-tests.js
// Behaviour tests for dev/publish.js. Each run uses a copy of the script in a temp folder with a
// made-up config and zips, and a fetch stub that records requests and answers them itself. The real
// dev/publish.config.json is never read and nothing is sent to either store.
//
// Run: node tests/runner/publish-tests.js

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "markoff-publish-"));
const LOG = path.join(TMP, "requests.log");
const STUB = path.join(TMP, "stub.js");

function write(rel, text) {
  const file = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

write("dev/publish.js", fs.readFileSync(path.join(ROOT, "dev", "publish.js")));
write("manifest.json", JSON.stringify({ version: "9.9.9" }));
write("dist/markoff-chrome-9.9.9.zip", "not a zip");
write("dist/markoff-firefox-9.9.9.zip", "not a zip");
write("dev/publish.config.json", JSON.stringify({
  chrome: { publisherId: "p", itemId: "i", clientId: "c", clientSecret: "made-up", refreshToken: "made-up" },
  amo: { apiKey: "k", apiSecret: "made-up", addonSlug: "slug" },
}));
write("stub.js", `
const fs = require("fs");
require("child_process").execFileSync = (cmd, args) => {
  fs.appendFileSync(${JSON.stringify(LOG)}, cmd + " " + args.join(" ") + "\\n");
  if (cmd === "git") return "abc123\\n";
  if (args[1] === "view" && !process.env.RELEASE_EXISTS) throw new Error("release not found");
  if (args[1] === "create" && process.env.GH_FAIL) throw new Error("gh: could not create the release");
  return "";
};
global.fetch = async (url, opts = {}) => {
  url = String(url);
  fs.appendFileSync(${JSON.stringify(LOG)}, (opts.method || "GET") + " " + url + "\\n");
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.includes("oauth2")) return json({ access_token: "made-up" });
  if (url.endsWith(":upload")) return json({ uploadState: "SUCCEEDED" });
  if (url.endsWith(":publish")) return json({ state: "PENDING_REVIEW" });
  if (url.endsWith(":fetchStatus")) return json({});
  if (url.endsWith("/addons/upload/")) return json({ uuid: "u", processed: true, valid: true });
  if (url.endsWith("/versions/")) return json({ version: "9.9.9" });
  if (process.env.AMO_FAIL === "401") return json({ detail: "bad key" }, 401);
  if (process.env.AMO_FAIL === "502") return new Response("<html>bad gateway</html>", { status: 502 });
  return json({ current_version: { version: "1.0" }, status: "public" });
};
`);

function run(args, env = {}) {
  fs.writeFileSync(LOG, "");
  const r = spawnSync(process.execPath, ["--require", STUB, path.join(TMP, "dev", "publish.js"), ...args], {
    encoding: "utf8", timeout: 20000, env: { ...process.env, ...env },
  });
  const requests = fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean);
  return { code: r.status, out: r.stdout + r.stderr, requests };
}

const uploadsChrome = (r) => r.requests.some(q => q.includes("chromewebstore") && q.endsWith(":upload"));
const publishesChrome = (r) => r.requests.some(q => q.endsWith(":publish"));
const uploadsAmo = (r) => r.requests.some(q => q.startsWith("POST https://addons.mozilla.org"));

const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });

// ── R12: only a named target publishes ───────────────────────────────────────
for (const args of [[], ["--help"], ["--lsit"], ["--chorme"], ["--dry-run"], ["--chrome", "--amoo"]]) {
  test("R12", `"${args.join(" ")}" is refused and sends nothing`, () => {
    const r = run(args);
    assert.deepStrictEqual(r.requests, []);
    assert.notStrictEqual(r.code, 0, "exit code");
    assert.match(r.out, /--chrome/);
  });
}
test("R12", "--chrome publishes to Chrome only", () => {
  const r = run(["--chrome"]);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(uploadsChrome(r) && publishesChrome(r) && !uploadsAmo(r), r.requests.join(", "));
});
test("R12", "--amo publishes to AMO only", () => {
  const r = run(["--amo"]);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(uploadsAmo(r) && !uploadsChrome(r), r.requests.join(", "));
});
test("R12", "--chrome --amo publishes to both", () => {
  const r = run(["--chrome", "--amo"]);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(uploadsChrome(r) && publishesChrome(r) && uploadsAmo(r), r.requests.join(", "));
});

// ── R13: a dry run sends nothing to either store ─────────────────────────────
for (const args of [["--chrome"], ["--amo"], ["--chrome", "--amo"]]) {
  test("R13", `${args.join(" ")} --dry-run uploads and submits nothing`, () => {
    const r = run([...args, "--dry-run"]);
    assert.strictEqual(r.code, 0, r.out);
    assert.ok(!uploadsChrome(r) && !publishesChrome(r) && !uploadsAmo(r), r.requests.join(", "));
  });
}

// ── R20: --list reports a refused AMO lookup as a failure ────────────────────
for (const status of ["401", "502"]) {
  test("R20", `--list fails when AMO answers ${status}`, () => {
    const r = run(["--list"], { AMO_FAIL: status });
    assert.notStrictEqual(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`AMO.*HTTP ${status}`));
    assert.doesNotMatch(r.out, /undefined/);
  });
}
test("R20", "--list shows both stores and sends no upload", () => {
  const r = run(["--list"]);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /AMO: +v1\.0 \(status: public\)/);
  assert.ok(!uploadsChrome(r) && !publishesChrome(r) && !uploadsAmo(r), r.requests.join(", "));
});

// ── GitHub release: packages are attached, never committed ──────────────────
const gh = (r) => r.requests.filter(q => q.startsWith("gh "));
test("GH", "--github creates the release with both zips and touches no store", () => {
  const r = run(["--github"]);
  assert.strictEqual(r.code, 0, r.out);
  const made = gh(r).find(q => q.startsWith("gh release create v9.9.9 "));
  assert.match(made ?? "", /markoff-chrome-9\.9\.9\.zip .*markoff-firefox-9\.9\.9\.zip.*--target abc123/);
  assert.ok(!uploadsChrome(r) && !uploadsAmo(r), r.requests.join(", "));
});
test("GH", "--github replaces the zips on an existing release", () => {
  const r = run(["--github"], { RELEASE_EXISTS: "1" });
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(gh(r).some(q => q.startsWith("gh release upload v9.9.9 ") && q.endsWith("--clobber")), r.requests.join(", "));
});
test("GH", "--github --dry-run runs nothing", () => {
  const r = run(["--github", "--dry-run"]);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(r.requests, []);
});
test("GH", "a failed release is a failed run", () => {
  assert.notStrictEqual(run(["--github"], { GH_FAIL: "1" }).code, 0);
});
test("GH", "publishing to the stores makes no release", () => {
  assert.deepStrictEqual(gh(run(["--chrome", "--amo"])), []);
});

// ── run ──────────────────────────────────────────────────────────────────────
let failed = 0;
for (const { id, name, fn } of tests) {
  try { fn(); console.log(`✅ ${id} ${name}`); }
  catch (e) { failed++; console.log(`❌ ${id} ${name} — ${e.message.split("\n").slice(0, 3).join(" ")}`); }
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\nPublish tests: ${tests.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
