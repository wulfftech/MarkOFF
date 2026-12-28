// What one page load means, and what carries over between runs. No browser, no files.

const BLOCKED_RUNS = 3;

const CHALLENGE_RE = /access denied|forbidden|captcha|verify (that )?you('re| are) (a )?human|are you a robot|pardon our interruption|request unsuccessful|just a moment|attention required|security check|unusual traffic|service unavailable|too many requests|down for maintenance|under maintenance|scheduled maintenance/i;
const SHORT_PAGE = 3000; // characters: a challenge or outage page, not a shop page
const EMPTY_PAGE = 400;

// seen: { matched, cards, injected, navError, status, onShop, title, text, textLength }
// returns { result: "ok" | "no-match" | "blocked", reason }
function classify(seen) {
  const { matched = 0, cards = 0, injected, navError, status, onShop, title = "", text = "", textLength = 0 } = seen;
  const out = (result, reason) => ({ result, reason });

  if (matched > 0) return out("ok", "");
  // product cards on the shop's own page: it loaded, whatever else it says
  if (cards > 0 && onShop) return out("no-match", injected ? "cards found, none matched" : "content script did not run");
  if (navError) return out("blocked", navError);
  if (status >= 400) return out("blocked", `http ${status}`);
  if (!onShop) return out("blocked", "redirected off the shop");
  if (CHALLENGE_RE.test(title) || (textLength < SHORT_PAGE && CHALLENGE_RE.test(text))) return out("blocked", "challenge or outage page");
  if (textLength < EMPTY_PAGE) return out("blocked", "empty page");
  return out("no-match", injected ? "nothing matched" : "content script did not run");
}

// Counts blocked runs in a row per shop. A shop is reported on the run that reaches BLOCKED_RUNS,
// then not again until it has loaded once. Shops not in this run keep what they had.
function updateState(state, results) {
  const shops = { ...(state && typeof state.shops === "object" ? state.shops : {}) };
  const report = [];
  for (const { id, result } of results) {
    if (result !== "blocked") { delete shops[id]; continue; }
    const before = shops[id] || { blockedRuns: 0, reported: false };
    const now = { blockedRuns: before.blockedRuns + 1, reported: before.reported };
    if (now.blockedRuns >= BLOCKED_RUNS && !now.reported) {
      report.push(id);
      now.reported = true;
    }
    shops[id] = now;
  }
  return { state: { shops }, report };
}

function summarise(results, report) {
  const ids = (kind) => results.filter((r) => r.result === kind).map((r) => r.id);
  const failed = ids("no-match");
  let line = `${ids("ok").length} ok, ${failed.length} no match, ${ids("blocked").length} blocked`;
  if (failed.length) line += `; no match: ${failed.join(", ")}`;
  if (report.length) line += `; blocked ${BLOCKED_RUNS} runs in a row: ${report.join(", ")}`;
  return line;
}

const exitCode = (results) => (results.some((r) => r.result === "no-match") ? 1 : 0);

module.exports = { BLOCKED_RUNS, classify, updateState, summarise, exitCode };
