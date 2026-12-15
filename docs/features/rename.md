# Rename assets

Right-click menu item: **Rename assets…** (VMDR/GAV/CSAM). It changes the name of the assets you pick, one asset per call, using the Qualys Asset Management (QPS) API.

## What it reads from the page

The same rows as the tag window: on the CSAM asset inventory, `{ assetId, assetUuid, name, ip }` from each ticked row; on the VMDR list grouped by asset, the right-clicked row's name and IP (looked up by IP, then name); on the VMDR vulnerability list, the Asset ID per row. You can also type Asset IDs, VM host IDs or IPv4 addresses under **Add assets manually**.

## Steps

1. Each asset is listed with its current name, its DNS and NetBIOS names, and a **New name** box that starts with the current name. Edit any box, or use the tools above the table on every row at once:
   - **Find / Replace with**: plain text, every occurrence, case-insensitive unless **Match case** is ticked.
   - **Add prefix** / **Add suffix**.
   - **Set from**: the DNS name, the DNS name up to the first dot, or the NetBIOS name. Assets without that value keep their New name.
   - **Reset all**: back to the current names.
2. Review: every asset is re-read, then the preview shows the current and new name and what will happen. Rows whose name doesn't change aren't sent. Rows with an empty name, a name over 255 characters or control characters aren't sent. New names shared by more than one asset in the list are flagged but allowed.
3. Confirm. Assets are renamed one at a time with a live status table.
4. Each renamed asset is re-read and its name compared ("Done" or "Didn't take effect").
5. Undo (button after the run) puts the old names back and checks them the same way. Assets that had no name of their own before (Qualys was showing their DNS or NetBIOS name) can't be set back to "no name", so Undo skips them; the preview warns about this first.

## API calls

| Purpose | Method and path | Body |
|---|---|---|
| Find assets, read names before and after | POST `/qps/rest/2.0/search/am/hostasset` | `Criteria id IN` or `qwebHostId IN`, up to 50 values per call; IPs one per call with `address EQUALS` (Qualys refuses `IN` on `address`) |
| Rename | POST `/qps/rest/2.0/update/am/hostasset/<id>` | `<ServiceRequest><data><HostAsset><name>New name</name></HostAsset></data></ServiceRequest>` (docs sample "Update some fields for host asset ID") |

Always the single-asset form with the ID in the path. The same endpoint without an ID takes a filter and would give every matching asset the same name, so the extension never uses it for renames.

## Activity log

Action `rename` (undo is logged as `rename` with comment "Undo of earlier run"). Each result: IP, host ID if known, target = `old name → new name`, detail = `asset <id>`, outcome (verified, failed, not-changed, unverified, skipped, undone).

## Permissions

Per the docs: API access, and the Asset Management permission "Update Asset" unless the account is a Manager with full scope. Assets must be in the account's scope.

## Limitations and unverified points

- The docs don't say whether a later scan, Cloud Agent check-in or connector sync overwrites a name set through the API. Not checked live.
- The docs give no length or character limit for the name; 255 characters is the extension's own cap.
- Not run live yet: the update response for a name change, and whether the name shows up the same way in VMDR, CSAM and GAV.
