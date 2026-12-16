# Chrome Web Store listing (draft)

Copy these into the Developer Dashboard fields.

## Name
API Actions for Qualys

## Summary (132 chars max)
Use Qualys API to improve your UI experience. Right-click menu on Qualys pages. Preview every change. Not affiliated with Qualys.

## Category
Productivity (Workflow & Planning)

## Description
Some Qualys tasks are missing from the web UI, or take a lot of clicks. The Qualys API can do them, but most people don't want to write scripts. This extension puts those API actions on the right-click menu of the Qualys pages you already use.

On VMDR, GAV and CSAM pages:
- Ignore or restore a vulnerability on specific hosts, not the whole subscription
- Edit remediation tickets in bulk: state, assignee, comment
- Add or remove a static tag on many assets at once
- Create a whole tag hierarchy from a short list, and set tag criticality on many tags at once
- Rename assets in bulk: find and replace, prefix or suffix, or use each asset's DNS or NetBIOS name
- Find duplicate asset records for selected assets or the whole subscription, see which one looks like the primary, and purge the extras (tagging them first so you can track the purge)
- Add IPs to an authentication record, or move IPs between records
- Add hosts to an asset (scan) group, or find hosts that are in none and get a suggested group for each

On TotalAppSec (WAS) pages:
- Ignore or restore web app findings, with undo

Select rows on a Qualys list (or right-click one row), right-click, and pick an action. The extension reads your selection, including long lists, and opens its own window over the page.

Every change follows the same steps:
1. Preview: Qualys is read again so you see exactly what will change, per host or finding
2. Confirm: nothing is sent until you click confirm (purges also need a typed confirmation)
3. Run: one API call at a time, with live status and Qualys rate limits respected
4. Verify: each result is checked against Qualys afterward
5. Log: a local activity log you can export as CSV

Ticket, tag, tag criticality, asset name, authentication record, scan group and WAS changes can be undone from the same window; a purge can't be undone, so it asks for a typed confirmation. An "API calls" panel shows every call as it happens, and the popup shows Qualys's rate limits per API endpoint.

Requirements:
- A Qualys account with API access, on any Qualys platform (US, EU, India, Canada, UAE, UK, Australia, KSA, GOV)
- The roles each action needs, usually Manager or Unit Manager, and module access such as Asset Management or WAS for some actions

Handles multiple accounts and tracks API usage per account.

Privacy: your API credentials stay in the browser's session storage (cleared when the browser closes) and are sent only to the Qualys API server for your platform. There's no analytics, no tracking, and no server of our own.

Not affiliated with, endorsed by, or sponsored by Qualys, Inc. Qualys is a trademark of Qualys, Inc.

Source code: https://github.com/ObscureAintSecure/API-Actions-for-Qualys-Extension

## Single purpose
Runs Qualys API actions (ignore, ticket, tag, tag hierarchy and criticality, asset rename, duplicate, authentication record, scan group and web app finding changes) on items the user selects in the Qualys web interface, with a preview and confirmation before each change.

## Permission justifications
- **contextMenus**: Adds the "API Actions for Qualys" right-click menu on Qualys pages, where every action starts.
- **storage**: Keeps the user's Qualys API credentials in session storage (cleared when the browser closes), the chosen platform, the latest API rate-limit readings, and a local activity log of confirmed actions.
- **Host permissions (Qualys UI domains, content script)**: The content script must run on Qualys pages to read which rows the user selected (host, asset, QID or finding IDs) and to show the extension's window over the page. It runs only on Qualys platform domains and never changes the Qualys page itself.
- **Optional host permissions (Qualys API domains)**: Requested at sign-in, only for the platform the user picks, so the extension can call the Qualys API with the user's own account. No other site is contacted.

## Remote code
No. All code is included in the package.

## Data usage
Check:
- **Authentication information**: the user's Qualys API username and password, kept in session storage and sent only to the user's Qualys API server.
- **Website content**: the selection read from Qualys pages (host, asset, QID and finding IDs, names, IPs), used only to run the action the user picked.

Everything else unchecked. Certify all three disclosures (no selling, no use unrelated to the single purpose, no creditworthiness use). Nothing is sent to the developer.

## Privacy policy URL
https://gist.github.com/ObscureAintSecure/ada15346026afed994f859c4c486fd01

Keep the gist in sync with `PRIVACY.md` when that file changes.

## Assets needed
- Store icon 128x128: `icons/icon128.png`
- At least one screenshot, 1280x800 or 640x400. Blur or replace any real tenant data (hostnames, IPs, asset names, tags, company names, usernames). Good candidates: the right-click menu on a VMDR list, an ignore preview, the duplicate finder results.
- Listing URLs (repo public since 2026-12-11): Homepage https://github.com/ObscureAintSecure/API-Actions-for-Qualys-Extension, Support https://github.com/ObscureAintSecure/API-Actions-for-Qualys-Extension/issues
