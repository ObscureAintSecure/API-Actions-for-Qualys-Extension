// Page reader for the groups feature (add hosts to a scan group): CSAM asset inventory or asset
// details page. Returns null elsewhere, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.groups = (ctx) => QAA_CSAM_ASSETS(ctx);
