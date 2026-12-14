// Page reader for the authrecords feature: CSAM asset inventory or asset details page, or the VMDR
// list grouped by asset (right-clicked row). Returns null elsewhere, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.authrecords = async (ctx) => (await QAA_CSAM_ASSETS(ctx)) || QAA_VMDR_ASSETS(ctx);
