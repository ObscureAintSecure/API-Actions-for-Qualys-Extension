// Page reader for the rename feature: same rows as the tags feature (CSAM asset inventory or
// details page, or the VMDR list grouped by asset). Null elsewhere: content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.rename = async (ctx) => (await QAA_CSAM_ASSETS(ctx)) || QAA_VMDR_ASSETS(ctx);
