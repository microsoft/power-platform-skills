'use strict';
// Golden answers of the generated workspace files (package.json and genpage.d.ts) a page's working folder receives — the bytes a
// rerun compares against what is on disk, so they must not change when the builders leave the entry script. Self-contained, so it is
// also evaluated inside a bare V8 realm.
function manifestVectors(m, FEATURES) {
  const combos = [[], ...FEATURES.map((f) => [f]), FEATURES];
  const out = { packages: combos.map((features) => JSON.stringify(m.buildPackageJson('contoso-orders', features), null, 2)), ambient: m.buildAmbientDeclarations() };
  const full = m.buildPackageJson('x', FEATURES);
  out.compared = [
    m.comparePackageDependencies(full, full.dependencies, full.devDependencies),
    m.comparePackageDependencies({}, full.dependencies, full.devDependencies),
    m.comparePackageDependencies(null, { a: '1.0.0' }, {}),
    m.comparePackageDependencies({ dependencies: { a: '2.0.0', b: '' }, devDependencies: { b: null, c: '1' } }, { a: '1.0.0', b: '1' }, { c: '1' }),
    m.comparePackageDependencies({ dependencies: [], devDependencies: { a: '1.0.0' } }, { a: '1.0.0' }, {}),
  ];
  return JSON.stringify(out);
}
module.exports = { manifestVectors };
