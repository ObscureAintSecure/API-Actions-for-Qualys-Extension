# Auth records: add IPs to a record, move IPs between records

Menu items: **Add IPs to an auth record...** and **Move IPs between auth records...** (page `ui/authrecords.html`, logic in `lib/authrecords.js`).

## What it does

- **Add**: adds IPs or ranges to one authentication record you pick.
- **Move**: takes IPs out of the record(s) of the same type that cover them today and puts them in the record you pick.
- For every IP it shows which record(s) of each type (Unix, Windows, Network SSH, SNMP) cover it now.

## What it reads from the page

The page selection is a list of hosts. Each host is resolved to its IPv4 address with the same lookups the ignore feature uses (Asset ID to host ID, then host list). On the CSAM asset inventory, `content/authrecords.js` reads the ticked rows (Asset ID, name, IP from the row link and text); elsewhere the VMDR vulnerability-list reader is used. You can also type IPs and ranges (`a.b.c.d`, `a.b.c.d-e.f.g.h`) under **Add IPs manually**. CIDR and IPv6 are not accepted.

## API calls

| Purpose | Method and path | Parameters |
|---|---|---|
| Read records of one type | GET `/api/<version>/fo/auth/<type>/` | `action=list` |
| Change a record | POST `/api/<version>/fo/auth/<type>/` | `action=update`, `ids=<record id>`, `add_ips=` and/or `remove_ips=` (never `ips`, which replaces the whole set) |
| Is the IP in the subscription (add only) | GET `/api/2.0/fo/asset/ip/` | `action=list`, `ips=` |
| Hosts to IPs | host list and QPS `hostasset` search | as in the ignore feature |

`<type>` is `unix`, `windows`, `network_ssh` or `snmp`. Versions, from an earlier live probe (POD 3, 2026-06-27): unix and windows use 3.0 (4.0 returns 404); snmp uses 4.0; network_ssh is listed on 3.0 and updated on 4.0, the pairing used in production elsewhere. The table is in `lib/authrecords.js`.

The update call sends **only** the record ID and the IP add/remove parameters. It never sends title, login, password or any other field (renaming a record through the API has been seen to corrupt its stored password).

## Order of a move, and why

The docs say each IP may be in only one Unix/Cisco/Checkpoint record, and that an IP in a Network SSH record can't also be in those. So Qualys will probably reject adding an IP that is still in the source record. A move is therefore:

1. Remove the IPs from the source record(s).
2. Add them to the target record.
3. If step 2 (or a later source removal) fails, reverse the steps already done (re-add to the sources) automatically, and report whether the rollback worked.

IPs go in groups of up to 50 per call. A failed group is rolled back and the remaining groups are not sent.

Add never moves anything: an IP that is already in a different record of that kind is blocked with a pointer to Move.

## Ranges

If an IP sits inside a range in the source record, removing it splits the range: Qualys keeps the addresses on either side (seen in earlier live tests). A move removes only the part of each source entry that overlaps what you entered. Moves that split a range are listed in the preview, and the confirm button stays off until you tick "Split these ranges".

## Safety steps

1. Records are re-read right before the preview.
2. The preview shows per IP (now in -> will be in) and per record (IPs added, IPs removed). Already-done IPs and blocked IPs are listed and not sent.
3. Add only: IPs not in the subscription's VM IP list are blocked.
4. Nothing is sent until you press the confirm button. Calls run one at a time with a live status table.
5. After the run the records are listed again and each IP is checked.
6. Undo reverses the verified changes (two clicks: first shows what it will do). Before undoing, it lists the records again. If Qualys has merged a moved IP into a larger range in the target record, that IP is not undone, because removing it would split the range; the row says so and you edit it in Qualys. Undo is checked by coverage, so Qualys merging adjacent IPs into a range still counts as undone.
7. Each run is logged (`auth-add` / `auth-move`) with IP, record, from -> to, outcome.

## Statuses

Queued, Sending, Sent (checking), Done, Already done, Blocked, Not sent, Failed (nothing changed), Failed and rolled back, Failed and rollback failed (check Qualys now), Outcome unknown, Didn't take effect, Not checked.

Outcome unknown: the connection failed during a call, so Qualys may or may not have applied it. Nothing is rolled back on a guess. The records are re-read and the row says where the IP is now.

## Limitations

- Records that use tags instead of IPs are not editable here.
- Network IDs are not considered.
- Needs an account with permission to manage authentication records.
- Unix `3.0` goes End-of-Sale Feb 2027 (EOL Aug 2027); switch its path to `4.0` before then.

## Unverified (from docs, not a live response)

- The overlap rule for Windows and SNMP (docs silent; treated as one record per IP).
- Whether list output truncates or paginates, and whether IP_SET shows `IP_RANGE` for unix and windows.
- SNMP list output shows no IP_SET in the docs.
- Max entries or length for `add_ips` / `remove_ips`.
- What Qualys returns when an add hits an IP in another record (assumed HTTP 400, code 1905).
- Whether a split always leaves exactly two ranges (earlier live tests show it splits; the exact result isn't recorded).
