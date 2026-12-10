# API Actions for Qualys

Chrome extension that makes Qualys more intuitive by adding actions the Qualys UI doesn't offer, doesn't make easy, or is just simpler and easier via API. It uses your own Qualys API account.

Actions:

- **Ignore and restore specific QIDs on specific hosts**, so a false positive drops out of counts without ignoring that QID everywhere.
- **Edit remediation tickets in bulk**: state (Open / Resolved), assignee, comment.
- **Add or remove a static tag** on selected assets.
- **Find duplicate records of an asset** (same IP, DNS or NetBIOS name) and see which one looks like the primary, for selected assets or the whole subscription. Optionally purge the extra records after a preview and a typed confirmation.
- **Add IPs to an authentication record**, or move them from one record to another.
- **Add hosts to a scan group** (asset group).
- **Ignore or restore web app (WAS) findings.**

Every change is previewed, confirmed, checked against Qualys afterward, and logged locally.

Not affiliated with, endorsed by, or sponsored by Qualys, Inc.

**Status: in development (0.2.0). Ignore/restore has been run on a non-production subscription; the other actions haven't been run live yet.**

## Requirements

- A Qualys account with API access and a password. SSO-only accounts usually have no API password; ask your Qualys admin for an API-enabled account.
- Manager or Unit Manager role. Scanners and Readers work only if the subscription allows them to mark tickets Closed/Ignored.

## Use

1. Click the toolbar icon, read the notice, give the account a label, pick your platform, and sign in with your API username and password. Add more accounts (for example test and production) with **Add account**; the ignore window shows which account it will use and picks it automatically from the Qualys page when it can.
2. On a Qualys vulnerability list, tick rows (or just right-click one row), right-click, and choose **API Actions for Qualys** → **Ignore vulnerability…** or **Restore ignored vulnerability…**.
3. Add host IDs or IPs and QIDs, write a comment, and click **Review changes**.
4. The preview shows the exact IP, QIDs, and host records each API call will change. Confirm.
5. The result for each host and QID is checked against Qualys and saved to the local activity log.

The popup shows the API status (last call, calls left, concurrent calls) and the activity log, which exports as CSV.

## How it works

The full, step-by-step explanation is in [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md): permissions, where credentials live, every API call it makes, how it avoids changing more than you picked, and known limitations. Summary:

- Ignore and restore use `POST /api/2.0/fo/ignore_vuln/index.php`. Qualys closes the remediation ticket as Ignored, which survives rescans until restored.
- That API selects hosts by IP, not host ID, and applies every listed QID to every matching host. So the extension sends one IP per call with only that IP's QIDs (10 at most), and warns when other host records share the IP or when a host is agent-tracked and its IP may change.
- Qualys only accepts IPs in the subscription's VM IP list. Hosts outside it (often Cloud Agent-only) can be targeted by full DNS name instead, if you opt in; any extra host that name matches is shown afterward with an undo button.
- Results are verified with the host detection API (`include_ignored=1`) by host ID.
- Credentials live in `chrome.storage.session` (cleared when the browser closes) and are sent only to your platform's API host.

## Install from source

1. Go to `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder.
3. Reload any open Qualys tabs.
