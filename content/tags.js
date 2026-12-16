// Page reader for the tags feature: CSAM asset inventory or asset details page, or the VMDR
// list grouped by asset (right-clicked row). Returns null elsewhere, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.tags = async (ctx) => (await QAA_CSAM_ASSETS(ctx)) || QAA_VMDR_ASSETS(ctx);
// The tag tools work on tags, not page rows, so skip reading (and scrolling) the page.
QAA_READERS.tagcreate = async () => ({ items: [], source: 'none' });
QAA_READERS.tagcrit = QAA_READERS.tagcreate;
