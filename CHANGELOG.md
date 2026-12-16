# Release notes

Changes to API Actions for Qualys, newest first. Version numbers match the Chrome Web Store listing.

## 1.0.8 (unreleased)

- When nothing was read from a list page, the message now says what to do: tick the checkbox on the rows you want, or right-click directly on one row (not empty space or the column headers), then choose the action again.
- Fixed: **Edit remediation tickets** stopped with "Qualys sent a response this extension could not read". Qualys's ticket list echoes one of the extension's parameters back as `<>1</>`, a tag with no name, which isn't valid XML. The extension now removes that before reading. It also drops control characters that XML doesn't allow, which can come through in scan output. If a response still can't be read, the message now gives the HTTP status, content type, size and where the parser stopped, and an HTML page sent in place of an API answer is reported as such instead of counting as "no results".
- **Ignore / Restore vulnerability** and **Edit remediation tickets** have a **View remediation tickets in Qualys** link that opens Qualys's own ticket list for your platform.
- The Ignore window explains that Qualys keeps an ignore on the host's remediation ticket (set to Closed/Ignored, created first if there is none). In Restore mode, pairs that aren't ignored are listed in the preview as nothing to restore.
- The menu items now say what happens to the ticket: **Ignore vulnerability (saves ticket as Closed/Ignored)…** and **Restore ignored vulnerability (reopens its remediation ticket)…**
- The Ignore and Restore review step says what happens to each ticket (set to **Closed/Ignored**, opened first if there is none, reopened after the days you set; or reopened as **Open/Reopened** for a restore), and the confirm button says it too.
- When **Review changes** is greyed out, the window says why: no pairs yet, no comment (Qualys requires one), or reopen days out of range.

## 1.0.7

- New **Create tags…** in the VMDR/GAV/CSAM right-click menu. Type the hierarchy as a short list (one tag per line, `>` for each level down, optional `;crit=1-5`), at the top level or under an existing tag. Tags that already exist under the same parent are reused. Each tag is created with its own call, read back, and **Undo** deletes only the tags the run created.
- New **Set tag criticality…**: tick tags (optionally with all their child tags), pick 1 to 5, preview old and new scores, then **Undo** puts the old scores back. Qualys system tags are greyed out. Tags with no score can't be cleared again through the API, and the preview says so.
- **Add/Remove tag** preview: the tag name now stands out (bold, larger, boxed) so you can see which tag you're about to send.
- After an update, the toolbar icon shows **NEW**, and the popup says which version you're on with a link to these release notes.
- Qualys tabs left open during an update now show a small banner asking you to refresh the tab. Before, the right-click menu silently did nothing in those tabs until you refreshed.
- When two saved accounts are on the same platform and the page doesn't show who's signed in, the account note now says which account it used and how to let the extension match it: open the Qualys user menu (your initials, top right) once.

## 1.0.5

- New **Rename assets…** in the VMDR/GAV/CSAM right-click menu. Type a new name per asset, or change them all at once: find and replace, add a prefix or suffix, or use each asset's DNS name, short DNS name or NetBIOS name. The preview shows old and new names and flags new names used by more than one asset. Each asset is renamed with its own call, checked afterwards, and can be renamed back with **Undo**.

## 1.0.4

### Accounts
- The extension never signs in to Qualys: every API call sends the saved password. **Sign in** is now **Verify and save**, and **Sign out** is now **Forget password** (it still deletes the account and its password right away).
- Each saved account shows **Verified**, or **Password rejected** once Qualys answers a call with HTTP 401, for example after the password was changed. The Accounts heading shows the count, so you see it with the list collapsed, and the account picker in the action windows marks it too. Add the account again to fix it; it replaces the old entry.
- Verify and save is faster: the account is saved and shown as verified as soon as Qualys accepts the password. The company name is looked up afterwards and appears a moment later.

## 1.0.3

- New **Browse all tags** button in the tag window. It loads every tag only when you click it and shows them as a tree you can open branch by branch. Once loaded, the search box filters the tree without another call to Qualys. Dynamic tags stay greyed out.
- Fixed: right-clicking an asset in VMDR's Vulnerabilities list grouped by asset said "Couldn't read a selection from this page". **Add tag to assets**, **Remove tag from assets**, the auth record actions and **Add hosts to an asset (scan) group** now read the row you right-clicked. That view has no checkboxes, so it's one asset at a time.
- The tag window finds that asset by its IP and name, since the row doesn't show an Asset ID. If more than one asset record matches, none is added and the window lists their Asset IDs, so you can add the right one manually.

## 1.0.2

### Add hosts to an asset (scan) group

- Renamed from "Add hosts to a scan (asset) group". A scan group is an asset group, so the asset group name comes first.
- Pick a group for each IP in the list, or use **Set all to** to fill every row at once. No group is preselected, and **Review changes** stays off until every IP has one.
- "In asset groups today" (was "In scan groups today") also lists groups that hold a host by DNS or NetBIOS name, marked "by DNS name" or "by NetBIOS name". This applies to hosts picked on the page; typed IPs are matched by IP only.
- The preview notes when the target group already holds a host by name. The IP is still added.
- **Find hosts in no scan group** no longer lists hosts that a ticked group already covers by DNS or NetBIOS name.
- New **Tags** column in the IP list and in Find results, showing how many asset tags each host has. Hover over the count, or tab to it, to see every tag.

### All windows

- Manual entry now sits behind a link (**Add IPs manually**, **Add assets manually**, **Add hosts and QIDs manually**, **Find tickets manually**, **Add findings manually**, **Add hosts manually**), so the page selection and results get the space.
- Edit remediation tickets: the find form starts closed, like the others, even when nothing was selected on the page.
- Lookups and re-reads show a spinner, so it's clear the window is working while it loads.

### Popup

- About now shows the version and a **Release notes** link at the top, and lists the asset group action.

## 1.0.1

- Fixed: the first sign-in no longer has to be entered twice. Chrome's permission prompt for the Qualys API host used to close the popup and drop the sign-in. Now the sign-in waits for you to allow access, then carries on. If you deny access, or don't answer within 2 minutes, the popup says so.
- API calls no longer follow redirects, so your API credentials are only ever sent to your Qualys platform's API server.

## 1.0.0

First release on the Chrome Web Store.

- **Ignore and restore specific QIDs on specific hosts**, so a false positive drops out of counts without ignoring that QID everywhere.
- **Edit remediation tickets in bulk**: state (Open / Resolved), assignee, comment.
- **Add or remove a static tag** on selected assets.
- **Find duplicate records of an asset** (same IP, DNS or NetBIOS name), for selected assets or the whole subscription. Optionally purge the extra records after a preview and a typed confirmation.
- **Add IPs to an authentication record**, or move them from one record to another.
- **Add hosts to an asset (scan) group**, or find hosts whose IP is in no scan group, with a suggested group for each.
- **Ignore or restore web app (WAS) findings.**
- Right-click menus on Qualys pages show only the actions for the app you're in (VMDR, CSAM/GAV, TotalAppSec).
- Sign in with one or more Qualys API accounts. The popup shows the active account, API calls left per endpoint, an activity log, and a link to report an issue.
- Every change is previewed, confirmed, checked against Qualys afterward, and logged locally.
