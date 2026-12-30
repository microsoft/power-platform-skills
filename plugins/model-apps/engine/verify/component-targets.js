'use strict';
// The pure half of verify's `--inspect-components` (scripts/verify-model-app.js inspectComponents): a spec's command controls as the
// targets engine/verify/feature-verify.js inspects. It reads nothing - the inspection's reads are the caller's SDK.
const { uniqueKeys } = require('../support/unique-keys.js');

// `--inspect-components`: the spec's command controls as engine/verify/feature-verify.js targets, one per table. Each control is asked
// about on the surface its `location` deploys to - the SDK's own mapping (its command adapter: MainTab -> Form, HomeTab ->
// HomePageGrid, ContextualTab -> SubGridStandard) - and a flyout's or split button's children under its caption (the
// inspection walks through the group the adapter puts between them).
//
// Identity. The build records no row id for a control, so every target here is DISCOVERY by caption: the inspection still
// tells a missing, misplaced, hidden, disabled or duplicated control apart, but one it finds is `unverified` (CAPTION_ONLY)
// and never a pass - a caption cannot tell the build's row from another solution's. That is deliberate, not a gap to
// paper over: a control becomes verifiable only once its row id is recorded, and until then the flag answers what it can
// and fails the run rather than pass on a caption. No `appModuleId` either: the build binds a command bar to its table,
// not to an app. A key is the table and caption, made unique over the whole spec (engine/support/unique-keys.js: `#2`, `#3`, ... on a
// repeat, never a key another control already carries), so a line names the button the maker declared.
const INSPECT_SURFACE = { MainTab: 'form', HomeTab: 'homeGrid', ContextualTab: 'subGrid' };
const INSPECT_KIND = { Button: 'button', FlyoutAnchor: 'flyout', SplitButton: 'split' };

function componentTargetsFor(spec) {
  const all = [];
  for (const c of (spec && spec.commands) || []) {
    if (!c || !c.entity || !c.label) continue;
    const entity = String(c.entity).toLowerCase();
    const surface = INSPECT_SURFACE[c.location || 'MainTab'];
    const type = c.type || 'Button';
    all.push({ entity, control: { key: `${entity}:${c.label}`, surface, label: c.label, kind: INSPECT_KIND[type] || 'button' } });
    if ((type === 'FlyoutAnchor' || type === 'SplitButton') && Array.isArray(c.children)) {
      for (const ch of c.children) {
        if (ch && ch.label) all.push({ entity, control: { key: `${entity}:${c.label} > ${ch.label}`, surface, label: ch.label, menuPath: [c.label], kind: INSPECT_KIND[ch.type || 'Button'] || 'button' } });
      }
    }
  }
  // Keys are allocated once every control is known, so a repeat cannot take a key a later control declares itself.
  const keyed = uniqueKeys(all.map((a) => a.control));
  const byEntity = new Map();
  all.forEach((a, i) => {
    if (!byEntity.has(a.entity)) byEntity.set(a.entity, []);
    byEntity.get(a.entity).push(keyed[i]);
  });
  return [...byEntity].map(([entity, controls]) => ({ entity, controls }));
}

module.exports = { componentTargetsFor };
