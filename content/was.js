// Page reader for the was feature: TotalAppSec (WAS) Detections list and detection details page.
// Recon on qg3 2026-12-10: react-table rows (.rt-tbody .rt-tr-group), checkbox input.checked,
// name cell links to #/detections/detection/view/qualys/<vuln|ig>/<findingId>. The details page
// shows that number as "Finding #", which is the WAS API finding id.
// Returns { items: [{ findingId, qid, kind, name }], source } or null when the page isn't a
// detections page, so content.js falls back to the VMDR vulnerability-list reader.
QAA_READERS.was = async ({ contextTarget } = {}) => {
  const DET = /#\/detections\/detection\/view\/[\w-]+\/(vuln|ig|[\w-]+)\/(\d+)/;
  const fromRow = (row) => {
    const link = [...row.querySelectorAll('a[href]')].find((a) => DET.test(a.getAttribute('href')));
    if (!link) return null;
    const [, kind, findingId] = link.getAttribute('href').match(DET);
    const qid = [...row.querySelectorAll('span, div')]
      .map((e) => (e.children.length ? '' : e.textContent.trim()))
      .find((t) => /^\d{5,6}$/.test(t));
    return { findingId, qid: qid || null, kind, name: link.textContent.trim() };
  };

  const rows = [...document.querySelectorAll('.rt-tbody .rt-tr-group')];
  if (rows.some((r) => [...r.querySelectorAll('a[href]')].some((a) => DET.test(a.getAttribute('href'))))) {
    let { items, expected } = await QAA_READ_CHECKED(fromRow);
    let source = 'checked';
    const ctxRow = contextTarget?.isConnected ? contextTarget.closest('.rt-tbody .rt-tr-group') : null;
    if (!items.length && ctxRow) { items = [fromRow(ctxRow)].filter(Boolean); source = 'right-clicked row'; }
    return { items, expected, source: items.length ? source : 'none' };
  }
  const page = location.hash.match(DET);
  if (page) return { items: [{ findingId: page[2], qid: null, kind: page[1], name: null }], source: 'detection details page' };
  return null;
};
