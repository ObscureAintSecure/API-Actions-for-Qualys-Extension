# Ignore and restore web app findings (WAS)

Ignores or restores (reactivates) Qualys Web Application Scanning findings, the same way the VM ignore window works: pick, preview, confirm, run, verify, log. Menu items: "Ignore web app findings..." and "Restore ignored web app findings...".

## What it reads from the page

On the TotalAppSec Detections list, `content/was.js` reads the ticked rows (finding ID from the detection link, QID, name), or the finding ID from a detection details page. Selections from other pages have no finding IDs, so they are ignored and the window says so. Under **Add findings manually** you can also enter finding IDs, or search a web app and optionally filter by QIDs and status.

## What it does

1. Pick: finding IDs (looked up so each shows its web app, QID, title and severity), or a web app (search by name or ID) with optional QIDs and a status filter. Up to 1000 findings per search; the window says when it stops there.
2. Preview: the current state of every picked finding is read again from Qualys. The table shows ID, web app, QID, title, severity, URL, current state (ignored with its reason, or active with its status) and the state after the change. Findings already in the wanted state are shown and not sent. Information gathered findings can't be ignored in Qualys and are skipped; a note says so on the pick step and in the preview, and they don't count toward the confirmed total.
3. Confirm: nothing is sent until you click the confirm button.
4. Run: findings go in batches of 20, one API call at a time, with a live status table.
5. Verify: every sent finding is searched again and marked Done only if Qualys shows the wanted state. When the run finishes, a link opens the TotalAppSec Detections list filtered to active ignored findings, in a new tab.
6. Log: one entry per run in the activity log (`was-ignore` or `was-restore`), one result per finding.
7. Undo: one button reverses the findings that changed. Undoing an ignore activates them. Undoing a restore ignores them again with the reason each had before.

Ignore needs a reason (False positive, Risk accepted, Not applicable) and a comment (required here, capped at 255 characters). An optional "reactivate after N days" is supported.

## Every Qualys API call

All are `POST` to the account's `qualysapi` host with Basic auth and an XML body.

| Path | Used for | Body |
|---|---|---|
| `/qps/rest/3.0/search/was/finding` | Look up findings; preview; verify | `preferences`: `limitResults` 100, `startFromOffset`. `filters` (ANDed): `id IN`, `qid IN`, `webApp.id EQUALS`, `status EQUALS`, `ignoredReason IN` (restore search only) |
| `/qps/rest/3.0/search/was/webapp` | Web app picker | `name CONTAINS <text>`, plus `id EQUALS` when the text is a number. `limitResults` 50 |
| `/qps/rest/3.0/ignore/was/finding` | Ignore | `filters`: `id IN <batch>`, `type NOT EQUALS INFORMATION_GATHERED`. `data/Finding`: `ignoredReason`, `ignoredComment`, optional `reactivateIn` |
| `/qps/rest/3.0/activate/was/finding` | Restore and undo of ignore | `filters`: `id IN <batch>` |

Safety on activate: the Qualys activate call with no filter reactivates every ignored finding in scope. The code refuses to build one without finding IDs.

Errors: QPS answers HTTP 200 with a `responseCode` other than `SUCCESS`; the API client turns that into an error. If the error looks like the account has no WAS access, the window says "This account doesn't have WAS API access" and shows what Qualys said. Required in Qualys: WAS enabled, "API Access", and the "Ignore Vulnerabilities" permission.

## Statuses

Queued, Sending, Waiting (rate limit), Sent (checking), Done, Already done, Didn't take effect, Failed, Not sent, Not found, Not checked, Also changed (Qualys listed a finding that wasn't in the batch), Undone.

## Limitations

- Page reader checked on the Detections list only (2026-12-10); the details page form is from the link format.
- Search is capped at 1000 findings per search.
- The ignore response lists the findings changed; Qualys reports no per-finding failure reason, so findings missing from the list are only caught by the verify step.
- Closing with Escape during a run is handled by the shared shell, not by this page.

## Unverified (not yet run against a live account)

- Search field `ignoredReason IN`, and whether `isIgnored` and `type` come back without `verbose`. The code asks again with `verbose` if the ignore fields are missing.
- Name of the finding type element (`type` or `findingType`).
- `startFromOffset` is 1-based, and `hasMoreRecords` is the paging flag (taken from the search docs sample). Paging stops if a page adds no new IDs.
- `IN` operator on `id` for the ignore and activate filters, and a batch of 20 IDs.
- Comment length limit (docs give none; 255 is used) and the error code/text for an account without WAS.
