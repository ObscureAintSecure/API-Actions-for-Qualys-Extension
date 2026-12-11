# Contributing

Thanks for helping. Bug fixes, new Qualys page readers, new actions, and doc fixes are all welcome.

This extension changes data in people's Qualys subscriptions with their own credentials, so the bar for changes that write to Qualys is higher than for everything else. The rules below exist for that reason.

## Before you start

- For anything bigger than a small fix, open an issue first and say what you want to change. It saves you from building something that can't be merged.
- Read [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) and the page for the feature you're touching under [docs/features](docs/features).

## Set up

There's no build step and no dependencies. It's plain JavaScript (Manifest V3).

1. Clone your fork.
2. Go to `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the repo folder.
3. After a change, click the reload icon on the extension's card and refresh your Qualys tabs.

Test against a non-production Qualys subscription (a trial or sandbox). Never test changes on a customer's or employer's production subscription.

## Rules for code that talks to Qualys

1. **Preview, confirm, verify, log.** Every change goes: read the current state from Qualys, show the user exactly what will change, wait for an explicit confirm, send, read Qualys again to check the result, and add an entry to the local activity log. No path may skip the preview or the confirm.
2. **Destructive or irreversible changes** (purge, uninstall) also need a typed confirmation and must say plainly that they can't be undone.
3. **Never widen a change.** Send IDs from the preview, never a filter that could match more than the user saw. For `ignore_vuln`, one IP per call: Qualys applies every QID to every matched host.
4. **Credentials** live only in `chrome.storage.session` and are read only by extension pages. Never put them in `storage.local`, a content script, a URL, a log, or an error message.
5. **Only documented Qualys APIs**, called with the user's own account. No scraping session tokens from Qualys pages, no undocumented UI endpoints.
6. **Qualys can report errors with HTTP 200** (QPS `responseCode`, FO `RESPONSE/CODE`). `QualysApi.call` in `lib/qualys.js` handles this; use it instead of calling `fetch` yourself.
7. **Rate limits**: one call at a time per run, and let `QualysApi.call` handle waits.

## Rules for page reading

- Page readers (`content.js`, `content/*.js`) only read. They never click, type or change the Qualys page.
- They must fail soft: if the page layout isn't recognized, return nothing and let the window offer manual entry.
- Select on link targets, `data-cmp` attributes and table structure, not on hashed CSS class names (they change with every Qualys deploy).

## Rules for the UI

- Show API data with `textContent` (the `el()` helper in `lib/shell.js`). Never `innerHTML` or `insertAdjacentHTML`.
- CSV exports must keep the formula-injection guard (cells starting with `=`, `+`, `-` or `@`).
- No new permissions in `manifest.json` without a reason in the pull request. Every permission needs a justification in the Chrome Web Store listing.

## Keep tenant data out

Screenshots, test fixtures, issue text and commit messages must not contain real Qualys data: hostnames, IPs, asset or host IDs, usernames, company names, tag names, or subscription details. Use made-up values like `host1.example.com` and `10.0.0.1`. Blur screenshots.

Only contribute code you wrote or have the right to share under the MIT license. Don't copy code from internal or proprietary tools.

## Pull requests

- One topic per pull request.
- Say which Qualys platform, module and page you tested on, and what you tested (preview, run, verify, undo).
- If you changed which API calls are made, update the "Every API call" table on the feature's doc page.
- Mark anything you couldn't test live as unverified, in the code comment and the pull request.

## Reporting a security problem

Don't open a public issue. See [SECURITY.md](SECURITY.md).
