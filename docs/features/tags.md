# Add or remove a tag on assets

Right-click menu items: **Add tag to assets…** and **Remove tag from assets…**. They add or remove one static tag on the assets you pick, using the Qualys Asset Management (QPS) API.

## What it reads from the page

On the CSAM asset inventory, `content/tags.js` reads `{ assetId, assetUuid, name, ip }` from each ticked row's link; on VMDR pages the vulnerability-list reader gives `{ assetUuid, assetId?, hostId? }` per row. The QID is ignored and repeated assets are collapsed. Rows with an Asset ID are looked up by asset ID, rows with only a Host ID by host ID. A row with only a UUID can't be resolved (no documented Basic-auth UUID lookup), so the page says so and you enter the ID by hand.

You can also type Asset IDs, VM host IDs or IPv4 addresses under **Add assets manually**.

## Steps

1. Search tags by name and pick one. Dynamic tags (any tag with a rule type) are greyed out, because Qualys declines manual add/remove of dynamic tags.
2. Review: the extension re-reads every asset, then shows asset ID, name, IP, current tags and what will happen: "Will add", "Will remove", "Has tag already" or "Doesn't have it". No-ops are not sent and show as "Already done".
3. Confirm. Assets are updated one at a time with a live status table.
4. Each changed asset is re-read and its tag list checked ("Done" or "Didn't take effect").
5. Undo (button after the run) applies the reverse operation to the assets that changed, and verifies the same way.

## API calls

| Purpose | Method and path | Body |
|---|---|---|
| Find tags | POST `/qps/rest/2.0/search/am/tag` | `Criteria name CONTAINS <text>` (Qualys returns up to 100) |
| Find assets | POST `/qps/rest/2.0/search/am/hostasset` | `Criteria id IN` or `qwebHostId IN`, up to 50 values per call. If Qualys rejects `IN` or says a batch has more records, that batch is redone one value per call with `EQUALS`. IPs always use `address EQUALS`, one per call: Qualys refuses `IN` on `address` |
| Read tags before and after | same search, `id IN` | up to 50 assets per call |
| Change tag | POST `/qps/rest/2.0/update/am/hostasset/<id>` | `<HostAsset><tags><add or remove><TagSimple><id>…` |

One update call per asset, so each asset has its own success or error. Qualys QPS errors arrive as HTTP 200 with a non-SUCCESS `responseCode`; `QualysApi.call` turns those into errors.

## Activity log

Actions `tag-add` and `tag-remove` (undo is logged as the opposite action with comment "Undo of earlier run"). Each result: IP, host ID if known, target = `tag name (tag id)`, detail = `asset <id>`, outcome (verified, already, failed, not-changed, unverified, skipped, undone).

## Permissions

The account needs API access, and Update Asset permission unless it is a full-scope Manager. Assets must be in the account's scope.

## Limitations and unverified points

- Static vs dynamic is inferred from `ruleType` being empty (static) or set (dynamic). Not seen live.
- The tag's parent path is not shown: the search response documents child tags, not a parent. Name and tag ID are shown.
- UI Asset ID = QPS HostAsset id is inferred, not confirmed.
- The element name of items in a host asset's tag list is unconfirmed; any item with `id` and `name` is read. If Qualys omits the tag list, the asset shows "not returned", is sent anyway, and its result is "Not checked".
- An IP can match several asset records; all are listed and you can remove rows.
- The docs do not say whether Qualys re-evaluates tags later, so the extension makes no claim about it.
