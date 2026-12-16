# Tag tools: create a tag hierarchy, set tag criticality

Right-click menu items: **Create tags…** and **Set tag criticality…** (VMDR/GAV/CSAM). Both work on tags, not on page rows, so nothing is read from the page. They use the Qualys Asset Management (QPS) tag API, one call per tag.

## Create tags

1. **Where do the new tags go?** Pick nothing for the top level, or pick an existing tag (search, or **Browse all tags** for the tree) to create the new tags under it.
2. **Type the tags**: one tag per line; for a single tag, just its name. A leading `>` puts the line under the line above, `>>` one level further, and so on. A line can go at most one level deeper than the line above. `;crit=N` at the end of a line sets that tag's criticality (1 to 5). Blank lines and lines starting with `#` are skipped. Up to 500 tags per run. Only static tags are created.

   ```
   Servers
   >Web ;crit=4
   >>Production
   >>Staging
   >Database ;crit=5
   ```
3. **Review** loads every tag again, then the preview shows each line, where it goes, and what happens:
   - **Will create**.
   - **Exists, reused**: a tag with the same name (any case) under the same parent already exists. It isn't created again; its children in the list go under it. Its criticality isn't changed even if the line has `;crit=`; the preview says so. A tag with the same name under a different parent doesn't count.
   - **Not sent**: the same name twice under one parent in the list (and everything below the second one).
4. Confirm. Tags are created one at a time, top-down, each with its parent's ID. If a parent fails, its children aren't sent.
5. Each new tag and its parent are read back: name, parent (the tag's `parentTagId` or the parent's children list) and criticality.
6. **Undo** deletes only the tags this run created, deepest first, one by ID, then checks they're gone. It asks once more first, because anyone who added the new tags to assets in between would lose them on those assets. Tags that already existed are never touched.

## Set tag criticality

1. Tick tags in the picker (search, or the tree). **Include the child tags** adds every tag below the ticked ones (this loads all tags). Qualys system tags (Cloud Agent, Patch Management, Asset Criticality, Asset Search) are greyed out.
2. Pick a score from 1 to 5.
3. **Review** re-reads the tags for their current score. Tags already at that score aren't sent. Tags with no score now are flagged: the API can set a score but not clear one, so Undo can't put them back to none.
4. Confirm. One update per tag, then every tag is read back and its score compared.
5. **Undo** puts the old score back on tags that had one, and checks it the same way.

Asset criticality feeds the TruRisk score of every asset that has the tag; the preview says so. The extension doesn't count those assets.

## API calls

| Purpose | Method and path | Body |
|---|---|---|
| List or search tags, read back | POST `/qps/rest/2.0/search/am/tag` | none (all tags, paged), `name CONTAINS`, or `id IN` (50 per call; one `id EQUALS` per tag if Qualys refuses `IN`) |
| Create one tag | POST `/qps/rest/2.0/create/am/tag` | `<ServiceRequest><data><Tag><name>…</name><parentTagId>…</parentTagId><criticalityScore>N</criticalityScore></Tag></data></ServiceRequest>` (parent and score only when set) |
| Set criticality | POST `/qps/rest/2.0/update/am/tag/<id>` | `<ServiceRequest><data><Tag><criticalityScore>N</criticalityScore></Tag></data></ServiceRequest>` |
| Undo a create | POST `/qps/rest/2.0/delete/am/tag/<id>` | empty `ServiceRequest` |

Update and delete always use the single-tag form with the ID in the path. The same endpoints without an ID take a filter and would change or delete every matching tag, so the extension never uses them.

## Activity log

- `tag-create`: target = tag name, detail = `tag <id> under <parent id or top level>`. Undo is logged as `tag-delete` with comment "Undo of earlier run".
- `tag-criticality`: target = tag name, detail = `tag <id>: <old> → <new>`. Undo uses the same action with comment "Undo of earlier run".

## Permissions

Per the docs: API access, and the tag permissions "Create User Tag" (create, and update), "Delete User Tag" (undo of a create), unless the account is a Manager with full scope.

## Limitations and unverified points

- Run live on a test subscription (2026-12-16): creating a hierarchy with `parentTagId`, undo (delete), and setting criticality all worked. `id IN` on tag search and the exact delete response weren't looked at separately.
- The docs give no name length limit; 255 characters is the extension's own cap. Names are matched to existing tags case-insensitively; Qualys may or may not treat case as different.
- Clearing a criticality score isn't in the docs, so it isn't offered.
- The system tag list is by name; the API has no field that marks a system tag. Any other tag Qualys refuses shows its error on that row.
