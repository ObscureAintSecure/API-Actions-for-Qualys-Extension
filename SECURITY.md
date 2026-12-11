# Security policy

This extension handles Qualys API credentials and can change data in a Qualys subscription, so security reports get priority.

## Reporting a problem

Please don't open a public issue for a security problem. Use GitHub's private reporting instead: on this repository, go to **Security**, then **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with it. Don't include real credentials or real Qualys tenant data.

You'll get a reply within a week. Once a fix is published, the report can be made public, with credit if you want it.

## In scope

- Credentials leaving `chrome.storage.session`, being sent anywhere other than the user's Qualys API server, or showing up in logs, URLs or error messages
- A Qualys page, or data returned by Qualys, getting script to run in the extension (for example through `innerHTML`)
- A change reaching more hosts, findings or records than the user saw in the preview, or skipping the confirm step
- Formula injection in CSV exports

## Out of scope

- Problems in Qualys itself. Report those to Qualys.
- Actions a user deliberately confirms with their own account.
