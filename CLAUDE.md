# API Actions for Qualys

Public Chrome extension (MV3, plain JS, no build step) for Qualys VMDR actions the UI no longer offers, via the user's own Qualys API account. Standalone: no dependency on any other tool. Sibling of `../qualys-new-tab/` (same structure, store account, and publishing approach).

MVP: ignore / restore / list ignored detections for chosen QIDs on chosen hosts.

| File | What |
|---|---|
| `background.js` | Context menu; hands page selection to the modal via `chrome.storage.session` |
| `content.js` | On Qualys UI pages: reads selection, shows `ui/modal.html` in an iframe |
| `lib/qualys.js` | API client (Basic auth, rate limits, XML via DOMParser). Extension pages only |
| `lib/plan.js` | Pure helpers: parse input, group calls one IP per call, host warnings |
| `ui/popup.*` | Consent + sign-in, ignored list + restore, activity log |
| `ui/modal.*` | Pick pairs → preview → confirm → run → verify |

@./.claude/rules/ways-of-working.md

Rules files (gitignored, local only):
- `.claude/rules/qualys-api.md` — verified vs unverified API facts, live test checklist
- `.claude/rules/ways-of-working.md` — safety rules and gotchas
- `.claude/rules/qualys-recon.md` — live DOM notes for the two VMDR vulnerability views
- `.claude/rules/build-and-publish.md` — private GitHub repo, push identity, packaging, store prerequisites
