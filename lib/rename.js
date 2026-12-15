// Rename assets: name rules, the preview plan and the one update call (QPS Update Host Asset).
// Asset lookups and re-reads reuse lib/tags.js (QaaTags.findAssets / rereadMany).
(() => {
  // The docs give no length limit for an asset name. 255 matches the tag name limit. UNVERIFIED.
  const MAX = 255;
  const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

  // '' when the name can be sent, else the reason it can't.
  function checkName(name) {
    const s = String(name ?? '').trim();
    if (!s) return 'The new name is empty.';
    if (s.length > MAX) return `The new name is longer than ${MAX} characters.`;
    if (/[\u0000-\u001f\u007f]/.test(s)) return 'The new name has control characters.';
    return '';
  }

  // Plain-text find and replace (no regex), every occurrence.
  function replaceAll(text, find, replacement, matchCase) {
    if (!find) return text;
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
    return String(text).replace(re, () => replacement);
  }

  const shortDns = (dns) => String(dns || '').split('.')[0];

  // rows: [{ asset, newName }] -> [{ asset, newName, action: 'rename'|'noop'|'invalid', label }].
  // asset.assetName is Qualys's own name field ('' when the asset has none).
  // New names used by more than one row are allowed (Qualys doesn't require unique names)
  // but flagged, since that is usually a mistake.
  function plan(rows) {
    const out = rows.map(({ asset, newName }) => {
      const name = String(newName ?? '').trim();
      if (name === (asset.assetName || '')) return { asset, newName: name, action: 'noop', label: 'Same name, not sent' };
      const bad = checkName(name);
      if (bad) return { asset, newName: name, action: 'invalid', label: `Not sent: ${bad}` };
      return { asset, newName: name, action: 'rename', label: 'Will rename' };
    });
    const uses = new Map();
    for (const p of out) {
      if (p.action !== 'rename') continue;
      const k = p.newName.toLowerCase();
      uses.set(k, (uses.get(k) || 0) + 1);
    }
    let dupes = 0;
    for (const p of out) {
      const n = p.action === 'rename' ? uses.get(p.newName.toLowerCase()) : 0;
      if (n > 1) { p.label = `Will rename (${n} assets get this name)`; dupes++; }
    }
    return { plan: out, dupes };
  }

  // Body for POST /qps/rest/2.0/update/am/hostasset/<id>, per the docs sample (Update Host Asset).
  const renameBody = (name) => `<ServiceRequest><data><HostAsset><name>${esc(name)}</name></HostAsset></data></ServiceRequest>`;

  // Renames one asset. Always the single-asset path: the filter form of this call would give
  // every matching asset the same name.
  async function rename(assetId, name, onWait) {
    if (!/^[0-9]+$/.test(String(assetId))) throw new QualysApi.QualysError('Refusing to update: invalid asset ID.', 'api');
    const bad = checkName(name);
    if (bad) throw new QualysApi.QualysError(bad, 'api');
    await QualysApi.call(`/qps/rest/2.0/update/am/hostasset/${encodeURIComponent(assetId)}`, {
      method: 'POST', xmlBody: renameBody(String(name).trim()), onWait,
    });
  }

  globalThis.QaaRename = { MAX, checkName, replaceAll, shortDns, plan, renameBody, rename };
})();
