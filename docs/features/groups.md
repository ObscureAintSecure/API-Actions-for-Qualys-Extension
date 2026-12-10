# Add hosts to a scan group

Menu item: **Add hosts to a scan group…** (right-click menu, VMDR/GAV/CSAM). Files: `ui/groups.html`, `ui/groups.js`, `lib/groups.js`, `content/groups.js`.

A scan group is a Qualys asset group: the list of IPs a scan targets. This action adds the IPs of the hosts you selected to one asset group.

## What it reads from the page

The same selection as auth records: on the CSAM/GAV asset list, the ticked rows (Asset ID, name, IP); on VMDR vulnerability lists, the assets of the ticked rows. Each host is turned into its IPv4 address (Asset ID to host ID, then the host list). You can also type IPs and ranges (`a.b.c.d`, `a.b.c.d-e.f.g.h`). CIDR and IPv6 are not accepted.

## What it does

1. Lists the asset groups with their IPs. The built-in "All" group isn't offered. For every IP it shows which groups already hold it.
2. Preview: the groups are read again, and each IP is checked against the subscription's VM IP list (Qualys only accepts IPs in it). Each IP is "Will be added", "Already in the group", or blocked with the reason. An IP can be in any number of asset groups, so being in another group is shown, not blocked. A range that's partly in the target already is added anyway (Qualys merges ranges) and marked.
3. Confirm: nothing is sent until you click the button.
4. Run: `add_ips` calls of up to 100 IPs each, one at a time. If the connection fails mid-call, the row shows "Outcome unknown" and the re-check says what happened.
5. Verify: the group is read again and each IP is marked Done only if the group covers it. Qualys may merge adjacent IPs into ranges, so coverage is checked, not exact text.
6. Log: one `group-add` entry in the activity log.
7. Undo: removes the IPs this run added (two clicks: the first shows what it will do). An IP or range that was partly in the group before isn't undone, because removing it would also remove the part that was already there; the page says so.

## Every API call

| Method | Path | Parameters | Purpose |
|---|---|---|---|
| GET | `/api/2.0/fo/asset/group/` | `action=list, show_attributes=ID,TITLE,IP_SET` | List groups and their IPs (before, preview, verify) |
| GET | `/api/2.0/fo/asset/ip/` | `action=list, ips=<up to 30>` | Check the IPs are in the subscription |
| POST | `/api/2.0/fo/asset/group/` | `action=edit, id=<group id>, add_ips=<up to 100>` | Add, only after you confirm |
| POST | `/api/2.0/fo/asset/group/` | `action=edit, id=<group id>, remove_ips=<IPs added>` | Undo |

Plus the host lookups shared with the other actions (QPS asset search by Asset ID, Host List by host ID or IP). The extension never sends `set_ips`, which would replace the group's whole IP list.

Needs a role that can edit asset groups (Manager, or Unit Manager for groups in their business unit).

## Unverified (not yet run from this extension)

- List output with `show_attributes`, and whether it truncates for very many groups. The endpoint and parameter behaviour come from earlier live use elsewhere.
- The edit response wording, and the error when an IP is outside the subscription (pre-checked, so not expected).
- Asset groups on subscriptions with Networks enabled (network IDs are not considered).
