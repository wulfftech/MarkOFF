# MarkOFF

Browser extension that hides or labels third-party marketplace items on Australian retail sites.
No dependencies, no build step beyond zipping.

Architecture, commands, workflows and pitfalls: [.agents/skills/markoff/SKILL.md](.agents/skills/markoff/SKILL.md).
Project status: [TLDR.md](TLDR.md).

## Rules

- `sites.js`, `content/filter.js` and `manifest.json` use CRLF in the working tree. Check with
  `git ls-files --eol` after editing; `sed -i` strips it.
- Kogan's `card: ""` is intentional. THE ICONIC stays `inspected: false`.
- Update the statuses and summary table in `tests/test-spec.md` when a test is verified.
- Leave a gap between requests to Big W and Kmart. Their bot protection blocks repeat visits.
- Publishing goes to both public stores. Only do it when asked.
- The content script runs in an isolated world: it can't see the page's JavaScript state, only the DOM.
