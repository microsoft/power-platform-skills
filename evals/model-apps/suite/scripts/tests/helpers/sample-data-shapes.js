'use strict';
// Sample-data shapes: one table's rows over every kind of alternate key and every way its values, and the rows' names, can repeat or be
// missing. The oracle for "a command that writes no sample row accepts what 2.30.0 accepted" (sample-rows-accepted-before.test.js):
// golden/sample-data-shapes-2.30.0.json holds what release 2.30.0's own validator said of each, as a hexadecimal string of one bit a shape
// (`accepted`: by the structural profile; `built`: by the deploy profile and by the loader, which decides on the rows again). Record again only when a shape is added, from an unpacked copy of that release:
//   node scripts/tests/helpers/sample-data-shapes.js --record <plugins/model-apps of 2.30.0>
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const GOLDEN = path.join(__dirname, '..', 'golden', 'sample-data-shapes-2.30.0.json');

// How the third of three rows' values stands to the others. `miscased` writes the column's name in another case.
const VALUES = {
  distinct: (v) => v,
  exact: (v) => [v[0], v[1], v[0]],
  fold: (v) => [v[0], v[1], typeof v[0] === 'string' ? `${v[0].toLowerCase()} ` : String(v[0])],
  missing: (v) => [v[0], undefined, v[2]],
  'missing-exact': (v) => [v[0], undefined, v[0]],
  blank: (v) => [v[0], '  ', v[2]],
  mixed: (v) => [v[0], v[1], typeof v[2] === 'string' ? 7 : 'x7'],
  object: (v) => [v[0], v[1], { a: 1 }],
  miscased: (v) => v,
};
const TEXT = ['Aa', 'Bb', 'Cc'];
// The first alternate key: the columns the table declares for it, the key's columns, the column the values go in.
const KEYS = {
  none: null,
  undeclared: { values: TEXT },
  text: { column: { type: 'Text', maxLength: 50 }, values: TEXT },
  autonumber: { column: { type: 'AutoNumber', autoNumberFormat: 'K-{SEQNUM:4}' }, values: TEXT },
  integer: { column: { type: 'Integer' }, values: [1, 2, 3] },
  choice: { column: { type: 'Choice', options: ['Open', 'Closed', 'Held'] }, values: ['Open', 'Closed', 'Held'] },
  date: { column: { type: 'DateTime' }, values: ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z'] },
  lookup: { name: 'contoso_custid', values: TEXT },
  'two columns': { column: { type: 'Text', maxLength: 50 }, values: TEXT, also: 'contoso_z' },
};
// A second key, on a text column, on one the spec does not declare, or a whole-number one.
const SECOND = {
  none: null,
  'text repeats': { column: { type: 'Text', maxLength: 50 }, values: ['s', 't', 's'] },
  'undeclared repeats': { values: ['s', 't', 's'] },
  'integer distinct': { column: { type: 'Integer' }, values: [7, 8, 9] },
};

function shape(key, keyValues, names, second) {
  const rows = [{}, {}, {}];
  const put = (column, how, values) => VALUES[how](values).forEach((v, i) => {
    if (v !== undefined) rows[i][how === 'miscased' ? column.replace(/_./, (c) => c.toUpperCase()) : column] = v;
  });
  const columns = [];
  const alternateKeys = [];
  const add = (schemaName, k, how) => {
    const name = k.name || schemaName;
    if (k.column) columns.push({ schemaName: name, displayName: name, ...k.column });
    if (k.also) { columns.push({ schemaName: k.also, displayName: k.also, type: 'Integer' }); rows.forEach((r) => { r[k.also] = 1; }); }
    alternateKeys.push({ schemaName: `${name}key`, displayName: name, columns: k.also ? [name, k.also] : [name] });
    put(name, how, k.values);
  };
  if (KEYS[key]) add('contoso_k', KEYS[key], keyValues);
  put('contoso_name', names, ['Na', 'Nb', 'Nc']);
  if (SECOND[second]) add('contoso_s', SECOND[second], 'distinct');
  const table = (schemaName, rest) => ({ schemaName, displayName: schemaName, pluralName: `${schemaName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [], ...rest });
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Orders' },
    entities: [table('contoso_cust'), table('contoso_order', { existing: true, columns, ...(alternateKeys.length ? { alternateKeys } : {}) })],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_cust', referencing: 'contoso_order', lookup: { schemaName: 'contoso_custid', displayName: 'Customer' } }],
    sampleData: { contoso_order: rows },
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ title: 'Orders', entity: 'contoso_order' }] }] }] },
  };
}

/** Every shape, in a fixed order: [{ name, spec }]. */
function sampleDataShapes() {
  const out = [];
  for (const key of Object.keys(KEYS)) {
    for (const keyValues of Object.keys(VALUES)) {
      if (key === 'none' && keyValues !== 'distinct') continue;
      for (const names of Object.keys(VALUES)) {
        for (const second of Object.keys(SECOND)) out.push({ name: `key ${key} (${keyValues}), names ${names}, second key ${second}`, spec: shape(key, keyValues, names, second) });
      }
    }
  }
  return out;
}
const digestOf = (shapes) => createHash('sha256').update(JSON.stringify(shapes)).digest('hex');
const toHex = (bits) => bits.join('').match(/.{1,4}/g).map((b) => parseInt(b.padEnd(4, '0'), 2).toString(16)).join('');

/** The shapes with what 2.30.0 said of each. A shape added or changed without recording again is refused. */
function shapesWithVerdicts() {
  const shapes = sampleDataShapes();
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  if (golden.count !== shapes.length || golden.digest !== digestOf(shapes)) throw new Error('the shapes are not the ones the golden was recorded from: record it again (see the head of this file)');
  const bits = (hex) => [...hex].flatMap((h) => [...parseInt(h, 16).toString(2).padStart(4, '0')]);
  const [accepted, built, linted] = [bits(golden.accepted), bits(golden.built), bits(golden.linted)];
  return shapes.map((s, i) => ({ ...s, accepted: accepted[i] === '1', built: built[i] === '1', linted: linted[i] === '1' }));
}

module.exports = { shapesWithVerdicts };

if (require.main === module) {
  const root = process.argv[2] === '--record' && process.argv[3] && path.resolve(process.argv[3]);
  if (!root) { console.error('usage: node sample-data-shapes.js --record <plugins/model-apps of 2.30.0>'); process.exit(2); }
  const { version } = JSON.parse(fs.readFileSync(path.join(root, '.plugin', 'plugin.json'), 'utf8'));
  if (version !== '2.30.0') { console.error(`the plugin at ${root} is ${version}, not 2.30.0`); process.exit(2); }
  const { validateAppSpec } = require(path.join(root, 'scripts', 'host', 'app-spec.js'));
  const { lintSpec } = require(path.join(root, 'scripts', 'lint-app-spec.js'));
  const shapes = sampleDataShapes();
  const { buildSeedGroup } = require(path.join(root, 'engine', 'features', 'tables', 'entity-provision.js'));
  const seeds = (spec) => {
    try { buildSeedGroup({ spec, e: spec.entities[1], records: spec.sampleData.contoso_order, statusReasonValues: {} }); return true; } catch { return false; }
  };
  const verdicts = (profile, also = () => true) => shapes.map((s) => (validateAppSpec(structuredClone(s.spec), { profile }).ok && also(structuredClone(s.spec)) ? 1 : 0));
  const bits = verdicts('structural');
  const built = verdicts('deploy', seeds);
  const linted = shapes.map(({ spec }) => Number(lintSpec(structuredClone(spec)).ok));
  fs.writeFileSync(GOLDEN, `${JSON.stringify({ release: version, count: shapes.length, digest: digestOf(shapes), accepted: toHex(bits), built: toHex(built), linted: toHex(linted) }, null, 1)}\n`);
  console.log(`${shapes.length} shapes, ${bits.filter(Boolean).length} accepted and ${built.filter(Boolean).length} built by ${version}`);
}
