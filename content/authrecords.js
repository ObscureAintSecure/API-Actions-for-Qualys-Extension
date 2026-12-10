// Page reader for the authrecords feature: CSAM asset inventory or asset details page.
// Returns null elsewhere, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.authrecords = (ctx) => QAA_CSAM_ASSETS(ctx);
