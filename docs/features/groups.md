# Add hosts to an asset (scan) group

Menu item: **Add hosts to an asset (scan) group…** (right-click menu, VMDR/GAV/CSAM). Files: `ui/groups.html`, `ui/groups.js`, `lib/groups.js`, `content/groups.js`.

A scan group is a Qualys asset group: the list of IPs a scan targets. This action adds the IPs of the hosts you selected to asset groups (one group per IP, or one for all), or finds hosts whose IP is in no scan group and suggests a group for each.

## What it reads from the page

The same selection as auth records: on the CSAM/GAV asset list, the ticked rows (Asset ID, name, IP); on VMDR vulnerability lists, the assets of the ticked rows. Each host is turned into its IPv4 address (Asset ID to host ID, then the host list). You can also type IPs and ranges (`a.b.c.d`, `a.b.c.d-e.f.g.h`) under **Add IPs manually**; pick their groups in the list. CIDR and IPv6 are not accepted.

## What it does

1. Lists the asset groups with their IPs and their DNS and NetBIOS names. The built-in "All" group isn't offered. Each IP has its own **Add to group** picker, starting on "Pick a group…"; **Set all to** with **Apply to all** fills every row (overwriting rows already picked), and rows can then be changed one by one. **Review changes** stays off until every IP has a group. The list holds each IP once, so one run adds an IP to one group. For every IP the "In asset groups today" column shows every asset group that holds it, by IP or, for hosts picked on the page, by DNS or NetBIOS name (marked "by DNS name" / "by NetBIOS name"). Typed IPs are matched by IP only. The Tags column shows how many asset tags a host picked on the page has ("3 tags" or "None"); hover over the count (or tab to it) to see every tag name in a popup beside it, to help pick a group. Typed IPs have no host record, so their Tags cell is empty.
2. Preview: the groups are read again, and each IP is checked against the subscription's VM IP list (Qualys only accepts IPs in it). Each IP is "Will be added", "Already in the group", or blocked with the reason. An IP can be in any number of asset groups, so being in another group is shown, not blocked. A range that's partly in the target already is added anyway (Qualys merges ranges) and marked. A host the target already holds by name still has its IP added, marked "already in the group by DNS name".
3. Confirm: nothing is sent until you click the button.
4. Run: `add_ips` calls of up to 100 IPs each, one at a time. If the connection fails mid-call, the row shows "Outcome unknown" and the re-check says what happened.
5. Verify: the group is read again and each IP is marked Done only if the group covers it. Qualys may merge adjacent IPs into ranges, so coverage is checked, not exact text.
6. Log: one `group-add` entry in the activity log.
7. Undo: removes the IPs this run added (two clicks: the first shows what it will do). An IP or range that was partly in the group before isn't undone, because removing it would also remove the part that was already there; the page says so.

## Find hosts in no scan group

The **Find hosts in no scan group…** button opens a second step, no selection needed.

1. **Which groups count.** Every asset group is listed with a checkbox, all ticked to start. Broad groups that cover whole networks hide every gap, so untick them, or type part of a name your scan groups share (for example `Scan-`) and click **Apply filter**. Optionally pick a group for Cloud Agent hosts; a group with "agent" in its name is preselected.
2. **Find.** Reads every host record (Host List, 1,000 per call, with progress and **Stop**). A host counts as covered when its IP is in a ticked group's ranges and not in that group's excluded IPs, or its DNS or NetBIOS name is in a ticked group's name list. Hosts with no IPv4 address are counted and skipped.
3. **Suggestion** for each uncovered host:
   - Cloud Agent tracked, with an agent group picked: that group.
   - Otherwise the ticked group with the most addresses in the host's /24. Tie: the group with an address closest to the host's IP.
   - No ticked group has anything in that /24: the group with the closest address, marked "Check before adding".
4. **Pick.** Tick hosts (or select all) and change any suggested group. Hover over the count in the Tags column to see the host's asset tags. **Review adding selected** goes to the same preview, confirm, run, verify and undo as above, with each IP going to its own group (one call per group).

## Every API call

| Method | Path | Parameters | Purpose |
|---|---|---|---|
| GET | `/api/2.0/fo/asset/group/` | `action=list, show_attributes=ID,TITLE,IP_SET,DNS_LIST,NETBIOS_LIST` | List groups with their IPs and host names (before, preview, verify) |
| GET | `/api/2.0/fo/asset/ip/` | `action=list, ips=<up to 30>` | Check the IPs are in the subscription |
| GET | `/api/5.0/fo/asset/host/` | `action=list, details=All, show_tags=1, truncation_limit=1000`, then `id_min=<last id + 1>` | Find: read every host record, with its tags |
| POST | `/api/2.0/fo/asset/group/` | `action=edit, id=<group id>, add_ips=<up to 100>` | Add, only after you confirm |
| POST | `/api/2.0/fo/asset/group/` | `action=edit, id=<group id>, remove_ips=<IPs added>` | Undo |

Plus the host lookups shared with the other actions (QPS asset search by Asset ID, Host List by host ID or IP); here the Host List lookup adds `show_tags=1`. The extension never sends `set_ips`, which would replace the group's whole IP list.

Needs a role that can edit asset groups (Manager, or Unit Manager for groups in their business unit).

## Unverified (not yet run from this extension)

- List output with `show_attributes`, where excluded IPs appear (read from `EXCLUDED_IP` / `EXCLUDED_RANGE` anywhere in the group), and whether it truncates for very many groups. The endpoint and parameter behaviour come from earlier live use elsewhere.
- The edit response wording, and the error when an IP is outside the subscription (pre-checked, so not expected).
- Name matching: exact, case ignored, against the host record's DNS and NetBIOS fields. How Qualys itself matches names (FQDN vs short name, case) isn't confirmed. Qualys docs show `NETBIOS_LIST/NETBIOS`; the child element of `DNS_LIST` isn't shown, so any child is read.
- Asset groups on subscriptions with Networks enabled (network IDs are not considered).
- Host tags: `show_tags=1` is in the Host List v5.0 docs, but the output shape (`TAGS/TAG/NAME`) comes from the DTD and a community example, not a live response.
