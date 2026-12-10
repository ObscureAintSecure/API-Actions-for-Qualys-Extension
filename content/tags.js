// Page reader for the tags feature: CSAM asset inventory or asset details page.
// Returns null elsewhere, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.tags = (ctx) => QAA_CSAM_ASSETS(ctx);
