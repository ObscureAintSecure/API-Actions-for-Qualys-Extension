# Edit remediation tickets

Right-click menu item **Edit remediation tickets…**. Changes the state, the assignee, or adds a comment on Qualys VM remediation tickets for the detections you selected, or for tickets you look up by number or by host and QID.

Files: `ui/tickets.html`, `ui/tickets.js`, `lib/tickets.js`.

## What it reads from the page

The same selection as the Ignore action: rows checked in the VMDR vulnerability list (or the right-clicked row), each as an Asset ID or host ID plus a QID. Asset IDs are converted to host IDs through the Asset Management API. Nothing is read from page storage or session data. With no selection, the window opens for manual entry. Manual entry is always available.

## Steps

1. Find tickets. Page items are looked up per host and QID. Manual entry accepts ticket numbers (ranges allowed), or IPs or host IDs plus QIDs, with an optional "currently in state" filter. You can remove tickets from the list. When tickets are looked up by host, only tickets whose own host ID matches that host are kept.
2. Choose the changes: state (Open or Resolved), a new assignee (login, with a picker when Qualys lets the account list users), a comment.
3. Preview: the chosen tickets are listed again by ticket number under the account shown, and the preview is built only from that fresh answer (ticket numbers belong to one subscription). Tickets Qualys doesn't return are dropped, and the count is shown. If the account changed since the lookup, the review stops. Every ticket with number, IP or host, QID, title, current state to new state, current assignee to new assignee, and what will be sent. Tickets already in the wanted state and assignee show as "Already done" and are not sent.
4. Confirm. Tickets that need the same state and assignee change go in one call (up to 200 per call), sent one call at a time, with a live status per ticket.
5. Verify: the edited tickets are listed again and state and assignee are compared with what was asked. The comment is looked for in the ticket history.
6. Log to the activity log (action `ticket-edit`).
7. Undo (optional, with its own preview and confirm): puts state and assignee back for tickets that verified.

## Every API call

| Method and path | Parameters | Purpose |
|---|---|---|
| POST `/qps/rest/2.0/search/am/hostasset` | filter `id` | Asset ID to host ID (only for page selections) |
| GET `/msp/ticket_list.php` | `host_id` (one per call) + `qids` (max 10), or `ips` + `qids`, or `ticket_numbers`; `states`, `show_vuln_details=1`, `show_host_id=1`, `exclude_history_list`, `since_ticket_number` | Find tickets, verify, undo check |
| POST `/msp/ticket_edit.php` | `ticket_numbers` (comma list), `change_state`, `change_assignee`, `add_comment` | The edit |
| GET `/msp/user_list.php` | none | Assignee picker. Optional: failures fall back to free text |

All calls use Basic auth through the account's API server. The edit is never sent without a ticket number list.

## Safety

- Preview and confirm before any write. No path skips it.
- Only `OPEN` and `RESOLVED` are offered as new states. `IGNORED` is not: use the Ignore action, which also creates the ticket when none exists.
- Qualys does not allow Closed tickets to be set to Resolved. Those tickets are marked "Not allowed" and left alone for the state.
- Comments: ASCII only, up to 2000 characters (Qualys limit). They can't be removed, so the undo adds a short "reverted" comment instead.
- Close and Escape are ignored while an edit or undo is running.

## Statuses

Queued, Sending, Waiting (API limit), Sent (checking), Done, Already done, Not allowed, Failed (including tickets Qualys lists as skipped, with its reason), Didn't take effect, Not checked, Reverted.

## Limitations

- No due date: ticket_edit has no due date setting. Its only date field, `reopen_ignored_days`, applies to Closed/Ignored tickets and is not offered.
- Tickets are found by host ID or IP and QID. A detection with no ticket yet is not listed.
- host_id takes one host per call, so a large selection makes many list calls.
- Undo restores state to Open, Resolved or Closed/Ignored only. A ticket that was Closed/Fixed can't be put back, and it is listed as such. Qualys may also move a ticket's state on its own after a rescan.

## Unverified (read from docs, not run live)

See the report checklist: response shapes of ticket_edit and user_list, HOST_ID and QID output in ticket_list, which of CURRENT_STATE and CURRENT_STATUS carries the state words, Basic auth on ticket_edit and user_list, `show_host_id` and `host_id` together with `qids`, `Truncated after` paging.
