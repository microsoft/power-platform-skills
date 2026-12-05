'use strict';
// The call surface of the four library dashboard paths: for every export, its typeof, and for a function its declared arity, its name,
// whether it is constructible and whether it is an async function by the native predicate (util.types.isAsyncFunction: a function bound
// from an async one keeps the AsyncFunction tag a constructor-name check reads, yet is no async function). The test compares this against
// the record; `node helpers/dashboard-old-path-shapes.js --write <file>` records it, run in a checkout of the code before the move.
const fs = require('node:fs');
const path = require('node:path');
const { types } = require('node:util');

// The four as the checkout before the move named them: the record's keys, so they stay as that commit has them whatever later moves do
// (the move tool keeps the marked lines as they are). Today's tree reads each where it is now, through `place`.
// move-module: keep as recorded
const PATHS = ['scripts/lib/dashboard-reconcile.js', 'scripts/lib/dashboard-plain-publication.js', 'scripts/lib/dashboard-recovery-workspace.js', 'engine/features/dashboards/dashboard-create-reopen.js'];
// move-module: end keep
const constructible = (f) => { try { Reflect.construct(String, [], f); return true; } catch { return false; } };
const shapeOf = (value) => (typeof value === 'function'
  ? ['function', value.length, value.name, constructible(value), types.isAsyncFunction(value)]
  : [typeof value]);

function shapes(root = path.join(__dirname, '..', '..', '..'), place = (file) => file) {
  const out = {};
  for (const file of PATHS) {
    const mod = require(path.join(root, place(file)));
    out[file] = Object.fromEntries(Object.keys(mod).sort().map((k) => [k, shapeOf(mod[k])]));
  }
  return out;
}

module.exports = { PATHS, shapes };

if (require.main === module) {
  const at = process.argv.indexOf('--write');
  const record = {
    '//': 'typeof / .length / name / constructible / util.types.isAsyncFunction of every export of the four library dashboard paths, as they were before their logic moved into engine/features/dashboards (recorded from the merge-base by helpers/dashboard-old-path-shapes.js). The library paths keep exactly this call surface.',
    ...shapes(),
  };
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (at > 0) fs.writeFileSync(process.argv[at + 1], text); else process.stdout.write(text);
}
