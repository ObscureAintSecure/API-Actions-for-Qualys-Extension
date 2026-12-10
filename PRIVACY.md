# Privacy Policy: API Actions for Qualys

Last updated: 2026-12-10 (tickets, tags, duplicates and purge, auth records, WAS findings, API status)

This extension has no analytics, no tracking, and no server of its own. The developer never receives any of your data.

## What it handles

- **Your Qualys API usernames and passwords.** You can sign in to more than one account. You enter them in the extension popup, with a label you choose. They're kept in the browser's session storage, which is cleared when you close the browser, and they're readable only by the extension's own pages. They're sent only to the Qualys API server for the platform you pick, over HTTPS, to authenticate your API calls.
- **Qualys data you act on.** Host IDs, IP addresses, host names, QIDs, ticket details, tags, authentication record names and IP lists (never their logins or passwords), web app findings, and API responses are fetched from Qualys to show you what will change and to confirm the result. They're kept in memory while the extension window is open.
- **Activity log.** Each action you confirm is recorded in the browser's local storage on your computer: time, the account label and company, your API username, platform, action, host IDs, IPs, QIDs, ticket numbers, the tag, auth record or finding acted on, comment, and result. It stays on your computer. You can export it or delete it from the popup. Uninstalling the extension deletes it.
- **Your platform choice** is remembered in local storage so you don't have to pick it each time.
- **Company name** of each signed-in account, read from Qualys at sign-in, kept with the account in session storage so you can tell accounts apart.

## What it reads on Qualys pages

When you choose the extension's right-click menu item on a Qualys page, it reads which vulnerabilities and assets are selected on that page (QIDs, asset IDs, asset links). On a Qualys Asset Details page it also reads the Host ID and Asset ID shown there and keeps them in memory for that tab, so the per-asset vulnerability list can be matched to a host. It also reads the Qualys username the page shows (when Qualys displays it) to pick the matching API account, and keeps the last one seen for each Qualys platform in session storage, which is cleared when you close the browser. It doesn't read anything else on the page and doesn't change the page beyond showing its own window. When you open the popup, it asks the extension's own script on the active tab whether that tab is a Qualys page; it learns nothing about other sites.

## Permissions

- **contextMenus**: adds the right-click menu item on Qualys pages.
- **storage**: keeps your session credentials, platform choice, the latest API rate-limit readings (cleared when the browser closes), and the activity log in your browser.
- **Access to Qualys UI sites**: needed to show the right-click window on Qualys pages and read your selection.
- **Access to your Qualys API server** (requested when you sign in, only for the platform you choose): needed to call the Qualys API.

This extension is not affiliated with, endorsed by, or sponsored by Qualys, Inc.
