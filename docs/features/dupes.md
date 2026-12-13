# Find duplicate asset records

Menu item: **Find duplicate asset records…** (right-click menu, mode `find`). Files: `ui/dupes.html`, `ui/dupes.js`, `lib/dupes.js`.

Finding duplicates is read-only. The only changes the page can make are purging the scan data of host records you tick (tagging them first), or, if you opt in, uninstalling the agent on ticked Cloud Agent records. Both need a review and a typed confirmation (see Purge below).

## What it does

For each selected asset it looks for other host records in the same subscription that are probably the same machine: records left behind by rebuilds, OS upgrades, agent reinstalls, or a scanner record and an agent record that were never merged. It shows a table per asset and suggests which record is the primary.

## What it reads from the page

The same selection as the other features: `[{ assetUuid, assetId?, hostId? }]` from the VMDR vulnerability list (the QID is ignored, and each asset is counted once). Asset IDs are turned into VM host IDs with the existing QPS lookup. An asset the page gives only as a UUID, with no host ID or Asset ID, can't be resolved; the page tells you to open its Asset Details page or enter the host ID.

Under **Add hosts manually** you can also type host IDs, IPv4 addresses, DNS names (FQDN or short) or NetBIOS names. Digits are host IDs, `a.b.c.d` is an IP, anything else is a name. An IP or name that matches several host records selects all of them.

## Matching

Per selected host, a record is a candidate when it shares:

| Match | How it is found |
|---|---|
| IP | Host List `ips=<ip>`; also QPS `address EQUALS <ip>` (adds the agent check-in time) |
| DNS (FQDN) | QPS `dnsHostName EQUALS <fqdn>` |
| DNS (short name) | QPS `dnsHostName CONTAINS <short name>`, then kept only if the first label equals exactly, ignoring case |
| NetBIOS | QPS `netbiosName EQUALS <name>` (as stored, and upper case) |

The Host List API has no DNS or NetBIOS filter, so name matching needs the Asset Management (QPS) search. Records with no VM host ID are dropped. This per-asset search never fetches the whole subscription; the separate full scan below does. Filters are ANDed, so Host List calls use `ids` and `ips` in separate calls.

If the account can't use the QPS search (for example no Asset Management read permission), the page keeps going with IP matching only and says so. That mode misses duplicates that have a different IP.

**Confidence**: Strong means an FQDN match or two kinds of match. Weak means IP only, NetBIOS only or short name only. A reused DHCP/NAT IP or a common name can belong to a different machine, so check weak rows before acting on them.

## Scan the whole subscription

**Scan whole subscription** needs no selection. It reads every host record the account can see with the Host List API (`details=All`, 1,000 records per call, paged with `id_min`), then groups records that share a key:

- IP address
- FQDN (ignoring case)
- Short DNS name (first label; skipped when the DNS value is itself an IP)
- NetBIOS name (ignoring case)

Records are linked transitively: if A shares an IP with B and B shares a NetBIOS name with C, all three are one group. Two rules keep groups honest:

- **Different machines on one IP:** when records on an IP carry different NetBIOS names, the IP links none of them (NAT, DHCP reuse). The results say how many IPs this applied to.
- **Crowded values:** a value shared by more than 10 records (a NAT address, a generic name) links nothing and is listed in the results.

In each group, the anchor is the record that directly matches the most others. Every other record's match reasons and confidence are relative to the anchor; a record joined only through a third record shows "Linked through another record" (Weak). Groups with a Strong match come first, then larger groups. The same primary scoring applies, except that agent check-in times aren't read in a full scan (no Asset Management calls), so activity is last vuln scan and last activity only.

Cost: one Host List call per 1,000 host records. The page shows how many records it has read; **Stop** keeps what was read and labels the results partial.

## Suggested primary (scoring)

The same text is behind the "?" button on the results.

1. Activity time of a record = the newest of last vulnerability scan, agent last check-in (QPS `agentInfo.lastCheckedIn`) and Host List `LAST_ACTIVITY`.
2. Only records within 24 hours of the newest activity in the group compete.
3. Among those, a Cloud Agent tracked record is preferred over IP, DNS or NetBIOS tracking.
4. Remaining ties: more match reasons, then newer activity, then the higher host ID (created later).
5. If no record has any date, the pick falls back to match strength, then the highest host ID, and the reason says so.

It is a suggestion. It does not know which record holds the tags, history or asset group membership you care about.

## Output

One group per selected asset. Selected assets that turn up the same set of records are merged into one group. Columns: VM host ID, Asset ID (when Host List returns it), IP, DNS, NetBIOS, OS, tracking method, last vuln scan, last check-in, last activity, match reasons, confidence, and the suggested primary row with its reason. **Export CSV** writes the same rows (cells that start with `=`, `+`, `-` or `@` are prefixed with `'`). Everything is drawn with `textContent`.

Lookups can take many calls. The page shows progress and a **Stop** button; stopping keeps what was found so far and labels the results partial.

## Purge

Each record in the results has a checkbox in the **Purge?** column. **Select all but the primary** ticks every record in a group except the suggested primary. **Review purge…** opens the review step straight away (it says it is reading the records, and that nothing is purged until you confirm):

1. Checks: a group can't have every record ticked (at least one stays). Ticking the suggested primary gives a warning.
2. Fresh read: every ticked host is read again from Qualys by host ID. Hosts no longer there are left out and listed.
3. Preview: host ID, IP, DNS, NetBIOS, tracking, last activity and group for each host to purge. Cloud Agent records are flagged: the agent recreates the record on its next upload unless it is uninstalled.
4. Scan data to remove: vulnerability data (VM, the default), VM and compliance (PC), or PC only. Purge removes scan results; the asset record itself stays in CSAM/GAV.
5. Cloud Agent records (only shown when some are ticked): an opt-in box, off by default, uninstalls the agent on those records instead of purging their scan data. `POST /qps/rest/2.0/uninstall/am/asset/<asset id>`, one per call. Earlier live tests showed this deletes the asset and its host record right away, with scan history; the agent removes itself at its next check-in. These records aren't tagged, since the asset is deleted. Qualys's "re-provision the agent" choice (the default in CSAM purge rules) has no API, so it isn't offered. Without the opt-in, an agent record's scan data comes back on the agent's next upload.
6. Tag first (on by default, for the scan-data purge): the assets are tagged before the purge so they can be found in Qualys until the purge finishes. The tag name defaults to `purge`. **Find tag** looks it up: an existing static tag is used; a dynamic tag is refused (it can't be added by hand); if none exists, a new static tag is created when you purge, not before. Each host is tagged by its Asset ID (`POST /qps/rest/2.0/update/am/hostasset/<asset id>`). A host that can't be tagged (no Asset ID, or the call fails) is not purged.
7. Confirm: type `PURGE <count>` exactly. The button stays disabled until it matches.
8. Run: `POST /api/5.0/fo/asset/host/` with `action=purge`, `ids` (100 per call, one call at a time) and `data_scope`. Only the host IDs from the preview are sent, never IPs.
9. Result per host: Queued (Qualys listed it), Nothing queued (code 1921: already queued or already gone), Failed, Not listed, or Not sent. Purged rows can't be ticked again in this window.
10. Log: one `dupes-purge` entry in the activity log with each host ID, IP and outcome, and the tag used.

Purge can't be undone. Qualys queues it and removes the data within 1 to 2 days, so the records stay visible until then. It needs a role that can purge hosts (Manager, or Unit Manager with the purge permission).

## Every API call

| Method | Path | Parameters | Purpose |
|---|---|---|---|
| GET | `/api/5.0/fo/asset/host/` | `action=list, details=All, show_asset_id=1, truncation_limit=1000, ids=<up to 100>` | Read host records by ID |
| GET | `/api/5.0/fo/asset/host/` | same, `ips=<one ip>` | Records on an IP |
| GET | `/api/5.0/fo/asset/host/` | `action=list, details=All, show_asset_id=1, truncation_limit=1000`, then `id_min=<last id + 1>` per page | Whole-subscription scan |
| POST | `/qps/rest/2.0/search/am/hostasset` | body: one `Criteria` on `address`, `dnsHostName`, `netbiosName` (EQUALS or CONTAINS) | Name matches, Asset ID, agent last check-in |
| POST | `/qps/rest/2.0/search/am/hostasset` | `Criteria id IN <up to 50 asset ids>` (`hostIdsForAssets`) | Asset ID to host ID |

| POST | `/qps/rest/2.0/search/am/tag` | `name CONTAINS <tag name>` | Find the purge tag |
| POST | `/qps/rest/2.0/create/am/tag` | `<Tag><name>` | Create the purge tag, only after the typed confirmation |
| POST | `/qps/rest/2.0/update/am/hostasset/<asset id>` | `<tags><add><TagSimple><id>` | Tag each host before its purge |
| POST | `/qps/rest/2.0/uninstall/am/asset/<asset id>` | empty `ServiceRequest` | Uninstall the agent, only for opted-in Cloud Agent records after the typed confirmation |
| POST | `/api/5.0/fo/asset/host/` | `action=purge, ids=<up to 100>, data_scope=vm\|pc\|vm,pc` | Purge, only after the typed confirmation |

All but the purge are list/search calls. Same rate-limit handling as the rest of the extension.

## Limitations

- QPS returns 100 records per search by default. If a search says more exist, the page warns that candidates may be missing; it does not page.
- IPs only come from the Host List primary IP and the QPS `address`, not every network interface.
- Last check-in is empty for records QPS didn't return.

## Unverified (needs a live test)

- Host List v5 `details=All` output: `LAST_ACTIVITY`, `DNS_DATA/FQDN` present and named as assumed.
- QPS `CONTAINS` on `dnsHostName`; whether `EQUALS` on `dnsHostName`, `netbiosName` and `address` is case sensitive; whether `address` matches non-primary interfaces.
- QPS `agentInfo/lastCheckedIn` in the response; `qwebHostId` present on agent-only records.
- QPS 100-record default and `hasMoreRecords` meaning.
- `ids=` with 100 values is accepted in one call.
