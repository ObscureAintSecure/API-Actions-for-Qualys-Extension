# How API Actions for Qualys works

This document explains what the extension does, step by step, so you can decide whether to trust it with your Qualys account. If something here doesn't match what the code does, that's a bug. Please open an issue.

API Actions for Qualys is not affiliated with, endorsed by, or sponsored by Qualys, Inc. Every window it shows carries its logo and the name "API Actions for Qualys".

## Contents

- [The short version](#the-short-version)
- [Permissions](#permissions)
- [After an update](#after-an-update)
- [Saving an account and your credentials](#saving-an-account-and-your-credentials)
- [Multiple accounts and which one is used](#multiple-accounts-and-which-one-is-used)
- [The right-click menu](#the-right-click-menu)
- [Reading your selection from the page](#reading-your-selection-from-the-page)
- [Ignore and restore, step by step](#ignore-and-restore-step-by-step)
- [Other actions](#other-actions)
- [The activity log](#the-activity-log)
- [Every Qualys API call it makes](#every-qualys-api-call-it-makes)
- [Rate limits and errors](#rate-limits-and-errors)
- [What it never does](#what-it-never-does)
- [Known limitations](#known-limitations)

## The short version

- You use your own Qualys **API** username and password. They stay in your browser and are sent only to your Qualys platform's API server.
- You pick vulnerabilities on a Qualys page (or type host IDs, IPs and QIDs), and the extension shows exactly which hosts and QIDs will change before anything happens.
- Nothing changes in Qualys until you click the confirm button.
- After the change, it asks Qualys for the actual state of each host and QID and shows you the result row by row.
- There's no server, no analytics, and no tracking. The developer never sees your data.

## Permissions

| Permission | Why it's needed |
|---|---|
| `contextMenus` | Adds the **API Actions for Qualys** item to the right-click menu on Qualys pages. |
| `storage` | Keeps your saved accounts and the last Qualys username seen per platform, and a note that the extension was just updated (session storage, cleared when the browser closes), and your last platform choice and the activity log (local storage), in your browser. |
| Qualys UI sites (`qualysguard.*`, `*.apps.qualys.*`) | Lets the extension read which vulnerabilities you selected and show its window on top of the Qualys page. |
| Your Qualys API server (`qualysapi.*`) | Requested only when you add an account, and only for the platform you pick. It lets the extension call the Qualys API. |

The API server permission is optional. Chrome asks you to approve it when you add an account. Until you do, the extension can't reach any Qualys API.

## After an update

When the Chrome Web Store updates the extension, the toolbar icon shows a **NEW** badge. Open the popup to see "Updated to X.Y.Z" with a link to the release notes; opening the popup clears the badge, and **Dismiss** clears the line.

Qualys tabs that were already open keep running the old copy, which can't reach the updated extension. Within a couple of seconds each of those tabs shows a small banner, "API Actions for Qualys was updated or turned off. Refresh this tab to pick up the change," with a **Refresh** button. The extension never refreshes a tab by itself, since that would lose anything you typed on the page.

## Saving an account and your credentials

1. The popup shows a notice explaining what happens to your credentials. You tick **I understand and agree** before you can save an account.
2. You give the account a label (for example "Prod" or "Sandbox"), pick its Qualys platform (US1, US2, EU1 and so on), and enter the API username and password, then click **Verify and save**.
3. Chrome asks you to allow access to that platform's API server.
4. The popup hands the login to the extension's background worker, which makes one small API call (list one host) to check the login works, and one more (an empty ticket search) to read the subscription's company name from the response header. Because this runs in the background worker, closing the popup doesn't interrupt it; reopen the popup to see the result.
5. The account is saved only if Qualys accepts the login. If it doesn't, nothing is saved, and the popup shows why with the label, username and platform filled in, so you only re-enter the password.

Where the credentials live:

- In `chrome.storage.session`. Chrome deletes it when you close the browser.
- Session storage is only readable by the extension's own pages and its background worker, not by its content script and not by Qualys web pages. The popup passes the login to the background worker through Chrome's internal extension messaging; it never goes through a content script or a web page.
- They're sent only in the `Authorization` header (HTTP Basic auth, over HTTPS) to the API server of the platform you picked.
- They're never written to the activity log, never written to disk by the extension, and never sent anywhere else.

There's no session with Qualys to sign in to or out of: every API call sends the saved username and password. Each account in the popup shows **Verified** (hover for when Qualys last accepted the password) or **Password rejected** once any call gets HTTP 401 from Qualys, for example after the password was changed. The next accepted call sets it back to Verified. To fix a rejected password, add the account again with the same username and platform; it replaces the old entry.

**Forget password** next to an account in the popup deletes that account and its credentials immediately.

## Multiple accounts and which one is used

You can save several Qualys API accounts at once, for example a test subscription and production. Each is listed in the popup with its label, username, platform and company name. The list is in a collapsed **Accounts** section, so account names aren't on screen when someone else sees the popup; expand it to see or switch accounts. The selected **Active** account is used by the popup. The popup's activity log doesn't show account names either (the CSV export does).

Changing the wrong subscription is the main risk with several accounts, so the window that ignores or restores always shows which account it will use:

- At the top right, in small text: **Account**, with the label, username, platform and company. The **?** next to it shows why that account was chosen. If the account needs checking (the page's user doesn't match, or the platform is unknown), that note is shown open under the title instead.
- In the preview, right above the confirm button's summary: the same account again.

**Automatic choice on a Qualys page.** When you open the window from the right-click menu, the extension picks the account like this:

1. It only considers accounts on the same Qualys platform as the page (an account on US3 can't be used from a US2 page). If there's none, the window says so and stops.
2. It reads which Qualys user the page is signed in as. Older Qualys pages always show it (`#setup-menu-user-name-div`); the newer VMDR pages only show it while the user menu is open. The extension remembers the last username it saw for each Qualys platform in session storage, which is cleared when the browser closes.
3. If a saved API account has that username, it's chosen, and the window says why.
4. Otherwise it uses the active account (or the first one on that platform) and shows a yellow warning: the page's user doesn't match, or couldn't be read. This is normal if you sign in to Qualys with SSO and use a separate API account. Check the account before you confirm.

You can switch accounts in the window until you click **Review changes**. Switching reloads your selection with the new account, because host IDs belong to one subscription. After Review, the account is locked for that run.

Every API call in a run uses the account shown. The activity log records the account label, company, username and platform for each run.

Why an API account? Qualys's own web session (the cookie for `qualysguard.*`) doesn't authorize the API server (`qualysapi.*`), and the extension doesn't use undocumented internal Qualys endpoints. If you sign in to Qualys with SSO, you probably don't have an API password; ask your Qualys admin for an API-enabled account.

## The right-click menu

On Qualys pages, right-clicking shows **API Actions for Qualys**. The options depend on which Qualys app the page belongs to, judged by the URL path. The options sit in a submenu named after the app.

**VMDR/GAV/CSAM** (pages under `/vm/`, `/am/` and `/fo/`):

- **Ignore vulnerability (saves ticket as Closed/Ignored)…**
- **Restore ignored vulnerability (reopens its remediation ticket)…**
- **Edit remediation tickets…**
- **Add tag to assets…** / **Remove tag from assets…**
- **Create tags…** / **Set tag criticality…**
- **Rename assets…**
- **Find duplicate asset records…** (finding is read-only; optional purge of records you tick)
- **Add IPs to an auth record…** / **Move IPs between auth records…**
- **Add hosts to an asset (scan) group…**

**TotalAppSec** (pages under `/was/`, which TotalAppSec still uses):

- **Ignore web app findings…** / **Restore ignored web app findings…**

Other Qualys apps show no menu.

Each one opens the extension's window over the Qualys page. That window is an extension page loaded in an iframe, so Qualys's page scripts can't read it or reach your credentials. The only thing passed from the Qualys page into that window is the list of selected QIDs and assets, sent through Chrome's extension messaging.

Under the status message, a collapsed **API calls** section lists every Qualys API call the window makes: the endpoint, a short summary of the parameters, whether it is running, waiting on a rate limit, done or failed, and how long it took. It never shows the username, password or request headers, and it isn't saved anywhere.

## Reading your selection from the page

When you choose a menu item, the extension's content script reads the Qualys page. It only reads; it never clicks, types or changes anything there.

It uses the checked rows. If no rows are checked, it uses the row you right-clicked.

Qualys lists only build the rows that are on screen, so with a large page size most ticked rows aren't on the page yet. When the page's **Actions (N)** count is higher than the ticked rows it can see, the extension scrolls the list from top to bottom to collect them, then puts the scroll position back. Scrolling is the only thing it does to the page. On a 200-row page this takes a few seconds. If it still reads fewer rows than Qualys counts, the window says so.

On an app dashboard there is no list to read. The window says to click a dashboard widget to open its list, tick rows there and right-click again.

It understands two VMDR views:

1. **Vulnerabilities list** (VMDR > Vulnerabilities). Each row has a QID link and an asset link. Under the asset name is the numeric **Asset ID**.
2. **One asset's vulnerability list** (Asset Details > VMDR Vulnerabilities > View All). Rows only have the QID. The asset is identified only by an ID in the page address.

Neither view shows the **Host ID** that the VM API needs, so the extension looks it up:

- **From an Asset ID**, it calls the Qualys Asset Management API (`/qps/rest/2.0/search/am/hostasset`) and reads the host's `qwebHostId`.
- **From the asset ID in the page address**, there's no documented API lookup. When you open a host's Asset Details page, Qualys shows its Host ID and Asset ID on the page. The extension reads those two numbers and remembers them for that browser tab while it stays open. They're kept in memory only, never stored. If you go straight to an asset's vulnerability list without passing through its Asset Details page, the window tells you to open that page first or type the Host ID.

If the page can't be read (for example, after Qualys changes its layout), the window opens with an empty list and you type host IDs or IPs and QIDs under **Add hosts and QIDs manually** instead. Nothing else breaks.

## Ignore and restore, step by step

Under the hood, "ignore" is the Qualys VM API call `ignore_vuln` with `action=ignore`. Qualys closes the host's remediation ticket for that QID as **Closed/Ignored** (or creates one and closes it). The detection stays ignored through rescans until someone restores it. "Restore" is the same call with `action=restore`, which reopens the ticket.

### 1. Pick pairs

The window lists every **host + QID pair** you selected. You can remove pairs, or add more by typing host IDs or IPv4 addresses and QIDs. Typing adds every listed QID to every listed host; remove the pairs you don't want.

Each host shows warnings where they apply:

- **Tracked by Cloud Agent (or DNS/NetBIOS):** its IP can change.
- **Several host records share this IP:** the change may apply to all of them.
- **No vulnerability scan on record:** Qualys only ignores on hosts with scan results.

You write a comment (required by Qualys, up to 255 characters, visible in Qualys). For ignores, you can set **reopen automatically after N days** (1 to 730).

### 2. Plan the API calls

This is the part that keeps the extension from changing more than you picked.

**Already done.** First it asks Qualys for the current state of every pair you picked. Pairs that are already ignored (or, for a restore, already active) are listed in the preview as already done and aren't sent again.

**The cross-product problem.** `ignore_vuln` takes a list of QIDs and a list of IPs, and applies **every** QID to **every** IP. If you picked QID 1 on host A and QID 2 on host B, a single call with both would also ignore QID 2 on A and QID 1 on B. So the extension never sends more than one host target per call. Each call has one IP (or one DNS name) and only that host's QIDs, at most 10 per call (the Qualys limit). More QIDs means more calls.

**Shared IPs.** Qualys applies an IP-based call to every host record with that IP, but it only changes records that actually have the detection. The extension looks up all host records on each IP and checks their detections:

- Records without that QID (for example duplicate asset records that haven't been merged yet) won't change. The preview notes how many there are and leaves them out.
- Records that do have that QID would change too. The preview lists them under **These pairs weren't selected but would also change**. Tick **Change them too** to include them. If you leave it unticked, the IPs involved are skipped (your pairs on those IPs show as "Not sent") and everything else goes ahead.

**IPs Qualys won't accept.** `ignore_vuln` only accepts IPs that are in your subscription's VM IP list (and your account's scope). Hosts tracked only by Cloud Agent often aren't in that list, and Qualys rejects them with "IPs do not exist in the license or user account". Before sending anything, the extension asks Qualys which of your IPs are in the list (`/api/2.0/fo/asset/ip/?action=list`).

**Targeting by DNS name instead.** For hosts whose IP isn't accepted, Qualys does accept the same call with `dns_contains=<the host's full DNS name>`. The catch: Qualys changes every host whose DNS name *contains* that text. `web01.example.local` would also match `old.web01.example.local`. So:

- The extension only uses full DNS names (with a dot), never short names.
- The preview lists these hosts in their own box, explains the risk, and only includes them if you tick **Target these hosts by DNS name**.
- After the call, Qualys's response lists every host it changed. Any host you didn't pick is shown in the results as **⚠ Also changed**, and a button lets you reverse it. The reverse call targets that host by its own full DNS name.

Hosts whose IP isn't accepted and that have no full DNS name are skipped and shown as skipped.

### 3. Preview and confirm

The preview shows:

- A summary: how many pairs, on how many host records, with how many API calls.
- A table of every API call: what's sent to Qualys (IP or DNS name), the QIDs, and every host record it will change.
- Boxes for anything that needs your attention: DNS-name targets, skipped pairs, and unselected host records that share an IP.
- Your comment.

Nothing has changed in Qualys yet. **Back** returns to editing. The confirm button says exactly what it will do, for example **Ignore 12 pair(s)**.

### 4. Run

Calls go out one at a time. The results table shows one row per host + QID pair with a live status:

| Status | Meaning |
|---|---|
| ○ Queued | Waiting its turn |
| ⟳ Sending… | Its API call is in progress |
| ⏸ Waiting | Qualys's API rate limit was hit; it retries after the time Qualys says |
| ✓ Sent, checking… | Qualys accepted the call (the ticket number is shown) |
| ✗ Failed | Qualys returned an error (shown in Details) |
| ✗ IP not in subscription | Skipped: Qualys won't accept this host by IP and there's no DNS name to use |
| – Not sent | Skipped for another reason (for example, you didn't opt in to DNS-name targeting) |

Keep the window open until it finishes. Closing it stops the remaining calls; the ones already sent stay done.

### 5. Verify

When the calls finish, the extension asks Qualys's detection API for the real state of every pair, by Host ID (`include_ignored=1`). Each row then shows:

| Status | Meaning |
|---|---|
| ✓ Done | Qualys now shows this detection as ignored (or restored). New tickets show their number |
| ✓ Already done | It was already ignored (or active) before this run, so it wasn't sent |
| ✗ Didn't take effect | It was sent, but Qualys still shows the old state |
| ? No detection | Qualys has no detection of this QID on this host |
| ? Not checked | The check itself failed (the reason is shown) |
| ⚠ Also changed | A host you didn't pick, changed by a DNS-name match |
| ↺ Undone | You reversed an "also changed" host |

**Re-check** asks Qualys again, in case it was still updating. **Raw Qualys responses** shows exactly what Qualys returned for each call.

When the run is done, a link opens Qualys's own Remediation tickets page (`/fo/remedy/` on your account's platform) in a new tab, where ignored tickets are listed.

## Other actions

Each action has its own page with the same pattern: pick, preview, confirm, run with a status per item, check the result against Qualys, log it. The details, including every API call each one makes, are in:

- [Edit remediation tickets](features/tickets.md)
- [Add or remove a tag](features/tags.md)
- [Create a tag hierarchy, set tag criticality](features/tagtools.md)
- [Rename assets](features/rename.md)
- [Find duplicate asset records](features/dupes.md) (for selected assets or the whole subscription; finding is read-only, purging ticked records needs a typed confirmation)
- [Auth record IPs: add and move](features/authrecords.md)
- [Add hosts to an asset (scan) group](features/groups.md)
- [Web app (WAS) findings: ignore and restore](features/was.md)

The popup shows accounts, the API status and the activity log only when the active tab is a Qualys page. The actions themselves are only on the right-click menu. It finds out by asking the extension's own script on that tab; on any other site there is no such script, so it shows a note to open a Qualys page. The About link works everywhere.

## API status in the popup

The popup's **API status** box shows, for the account in use, how the last Qualys API call went (from any of the extension's windows), and a table with one row per API endpoint the extension has called: calls left in the current window and concurrent calls, as Qualys reported them on the latest call to that endpoint. Qualys applies limits per subscription and per API endpoint, so each endpoint has its own counter, shared by every API user in the subscription; other users and scripts use it up without the table knowing until the next call. Endpoints whose responses carry no limit headers show "no limit info from Qualys" (the Asset Management and WAS APIs under `/qps/rest/` send none). **Check now** makes one small call to the Host list endpoint, which counts toward that endpoint's limit. This is kept in session storage and cleared when the browser closes.

## The activity log

Each confirmed run adds one entry to `chrome.storage.local` in your browser:

- When, the account label and company, your API username, the platform, and the action (ignore or restore)
- Your comment and reopen days
- Each API call: what was targeted (IP or DNS name), the QIDs, and whether it succeeded
- Each host + QID result: host ID, IP, QID, ticket number and final status

It never includes your password. It keeps the last 500 runs across all accounts. In the popup, the **Activity log** section is collapsed by default and covers only the account in use, matched by API username and platform: it shows that account's recent runs, exports them as CSV, and **Clear log** deletes only that account's entries. Uninstalling the extension deletes it. Qualys keeps its own ticket history regardless.

## Every Qualys API call it makes

All calls go to your platform's API server (`https://qualysapi.<platform>/...`) with HTTP Basic auth and the `X-Requested-With: API Actions for Qualys` header.

| Call | When | Changes anything? |
|---|---|---|
| `GET /api/5.0/fo/asset/host/?action=list&truncation_limit=1` | Account check (Verify and save) | No |
| `GET /api/5.0/fo/asset/host/?action=list&details=All&ids=…` or `&ips=…` | Looking up hosts, and finding all host records on an IP | No |
| `POST /qps/rest/2.0/search/am/hostasset` (`id IN`, up to 50 Asset IDs per call) | Turning a page's Asset IDs into Host IDs | No |
| `GET /api/2.0/fo/asset/ip/?action=list&ips=…` | Checking which IPs Qualys will accept | No |
| `POST /api/2.0/fo/ignore_vuln/index.php` (`action=ignore` or `restore`, `qids`, `ips` or `dns_contains`, `comments`, optional `reopen_ignored_days`) | Only after you click confirm, or the undo button | **Yes** |
| `GET /api/2.0/fo/asset/host/vm/detection/?action=list&ids=…&qids=…&include_ignored=1` | Verifying results, and Re-check | No |
| `GET /msp/ticket_list.php?states=IGNORED&since_ticket_number=2000000000` | Account check: read the company name from the response header (matches no tickets) | No |

In this table, `ignore_vuln` is the only call that changes anything in Qualys, and the extension only sends it after you confirm in the preview (or click the undo button for hosts changed by a DNS-name match). The other actions' write calls (ticket edit, tag update, tag create and criticality, asset rename, auth record update, scan group edit, WAS ignore and restore, host purge, agent uninstall) are listed on each feature's page under docs/features, and each is sent only after its own preview and confirm.

## Rate limits and errors

- Qualys limits how many API calls an account can make per time window and how many can run at once. The extension sends calls one at a time and reads Qualys's `X-RateLimit-*` headers. The popup shows how many calls are left.
- If Qualys says the limit is reached (HTTP 409, or error codes 1960/1965), the extension waits the number of seconds Qualys gives and retries, up to 3 times. It gives up if Qualys asks for more than 2 minutes. Qualys rejects a rate-limited call before running it, so a retry can't apply a change twice.
- A login error stops the run, since every later call would fail the same way.
- Every other error is shown on the rows it affects, in Qualys's own words.

## What it never does

- It never sends your credentials, Qualys data or usage data to the developer or any third party. There's no server and no analytics.
- It never changes anything in Qualys without the preview and your confirm click.
- It never uses Qualys's undocumented internal web endpoints or your Qualys web session.
- It never clicks or types on Qualys pages.
- It never loads code from the internet. Everything it runs is in the extension package.

## Known limitations

- **Ignore is per host and QID, all ports.** Qualys's ignore API has no port parameter.
- **IPv4 only** for typed hosts. IPv6 and IP ranges aren't supported yet.
- **DNS-name targeting is a substring match.** The extension shows and offers to undo anything extra, but it can't prevent Qualys from matching it.
- **Page reading depends on Qualys's layout.** If Qualys changes its pages, the right-click menu falls back to manual entry until the extension is updated.
- **The asset-address lookup needs the Asset Details page first** (see above).
- **TruRisk:** Qualys documents that risk-accepted and false-positive findings are excluded from TruRisk. Whether a classic ignore lowers a host's TruRisk score isn't documented and hasn't been confirmed yet.
- **API versions:** Qualys is retiring the v2 detection API (around mid 2027). The extension will move to v4 before then.
