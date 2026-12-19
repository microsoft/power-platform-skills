'use strict'; // @test area=build layer=entry kind=behaviour
// Two sample rows with the same value in every column of a declared alternate key - a key over several columns, or a key on a lookup
// column whose rows bind one parent row - are refused before anything is written. Dataverse enforces every alternate key unique, so the
// second row was refused by the service partway through the build's sample data, after the solution, the tables and earlier rows were
// already written. The decision is the one that chooses the column a re-run finds the rows by (sampleRowKey, engine/contract/app-spec.js
// and engine/contract/sample-row-key.js): validation, the provision-entities input check, the dry run, the apply and the sample-data
// phase's own check before its first step all ask it, so they refuse the same rows in the same words.
//
// The same is exact: a value as the writer sends it - a Choice label is its option value, and a row's declared status reason is the
// status code and state the build gives that reason (`0` is a value, `1` and '1' are not the same, and neither are two texts that
// differ only by case, accents or spaces) - and a lookup's parent is the one parent sample row the row's LAST bind through that lookup
// selects (the writer sets the lookup once per bind, so the last one is what is sent), however the bind's match is written. A row that
// leaves a key column empty (absent, null or blank) does not fill the key, and a row with a bind the writer would refuse (one that
// selects no parent, several, or none it can name) gives its lookups no parent here: those keep the findings they had.
//
// Read-only verification and the structural profile (teardown, preview) read such a spec as they did, and so does provision-entities
// when it seeds no sample data.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { measure } = require('./helpers/memory-budget.js');
const { watchedDeps } = require('./helpers/column-gate-specs.js');

const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { resolveSampleRecords } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));
const { validateProvisionInput } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'provision-input.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { provisionSampleData, makeRunner, buildSeedGroup } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'entity-provision.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { createEngine } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));
const { standInSdk, environment } = require('../../engine/tests/helpers/sample-data-op-vectors.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A customer table (two rows, each with its own name and code) ahead of a ticket table with a text code, a text note, a whole-number count
// and a Choice state, under one or two customer lookups. The customer rows are valid, and seeded first.
const CUSTOMER_ROWS = [{ contoso_name: 'C1', contoso_code: 'K1' }, { contoso_name: 'C2', contoso_code: 'K2' }];
const relationship = (lookup) => ({ schemaName: `contoso_customer_${lookup}`, type: 'OneToMany', referenced: 'contoso_customer', referencing: 'contoso_ticket', lookup: { schemaName: lookup, displayName: lookup } });
function spec(rows, { keys = [], lookups = ['contoso_customerid'], reasons = [] } = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Tickets' },
    entities: [
      { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
        columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50 }] },
      {
        schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
        columns: [
          { schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50 },
          { schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 },
          { schemaName: 'contoso_count', displayName: 'Count', type: 'Integer' },
          { schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] },
        ],
        alternateKeys: keys.map(([schemaName, ...columns]) => ({ schemaName, displayName: schemaName, columns })),
        ...(reasons.length ? { statusReasons: reasons.map((label) => ({ label })) } : {}),
      },
    ],
    relationships: lookups.map(relationship),
    sampleData: { contoso_customer: CUSTOMER_ROWS, contoso_ticket: rows },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
  };
}
const CODE_COUNT = ['contoso_codecount', 'contoso_code', 'contoso_count'];
const CODE_STATE = ['contoso_codestate', 'contoso_code', 'contoso_state'];
const CODE_NOTE = ['contoso_codenote', 'contoso_code', 'contoso_note'];
const CUSTOMER_KEY = ['contoso_customerkey', 'contoso_customerid'];
// A key on the status code, and one on the state: columns every table has, which a row's declared status reason sets.
const CODE_STATUS = ['contoso_codestatus', 'contoso_code', 'statuscode'];
const CODE_STATE_CODE = ['contoso_codestatecode', 'contoso_code', 'statecode'];
// The ticket table's two declared status reasons, A and B, as the data-model phase captures them: the build gives each the value and
// state the spec's order gives it (100000000 + its place, Active), and inserts it at that value.
const REASONS = ['A', 'B'];
const STATUS_VALUES = { contoso_ticket: { A: { value: 100000000, stateCode: 0 }, B: { value: 100000001, stateCode: 0 } } };
const parent = (match, lookup) => ({ entity: 'contoso_customer', match, ...(lookup ? { lookup } : {}) });
const bind = (match, lookup) => ({ $parent: parent(match, lookup) });
const OPEN = (() => {
  const s = spec([{ contoso_state: 'Open' }]);
  return resolveSampleRecords(s.entities[1], s.sampleData.contoso_ticket, s)[0].contoso_state;
})();

// The finding, word for word: the table, the key, both rows as the author numbered them, and the key's value in the earlier one.
const repeat = (key, rows, values) => `sampleData['contoso_ticket']: rows ${rows} have the same value in every column of the alternate key ${key}: ${values}. `
  + 'Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were '
  + 'written. Change one of the two rows so that the key differs.';

// [what, the spec, its one finding]
const REPEATED = [
  ['a whole two-column key repeated two rows apart', spec([
    { contoso_name: 'T0', contoso_code: 'X', contoso_count: 5 }, { contoso_name: 'T1', contoso_code: 'X', contoso_count: 6 }, { contoso_name: 'T2', contoso_code: 'X', contoso_count: 5 },
  ], { keys: [CODE_COUNT] }), repeat('contoso_codecount', '0 and 2', "contoso_code 'X', contoso_count 5")],
  ['a key whose whole-number column is zero in both rows', spec([
    { contoso_name: 'T0', contoso_code: 'X', contoso_count: 0 }, { contoso_name: 'T1', contoso_code: 'Y', contoso_count: 0 }, { contoso_name: 'T2', contoso_code: 'X', contoso_count: 0 },
  ], { keys: [CODE_COUNT] }), repeat('contoso_codecount', '0 and 2', "contoso_code 'X', contoso_count 0")],
  ['a key whose Choice column is a label in one row and its option value in the other', spec([
    { contoso_name: 'T0', contoso_code: 'X', contoso_state: 'Open' }, { contoso_name: 'T1', contoso_code: 'X', contoso_state: 'Closed' }, { contoso_name: 'T2', contoso_code: 'X', contoso_state: OPEN },
  ], { keys: [CODE_STATE] }), repeat('contoso_codestate', '0 and 2', `contoso_code 'X', contoso_state 'Open', which row 2 writes as ${OPEN}`)],
  ['a key on a lookup whose rows bind one parent', spec([
    { contoso_name: 'T0', ...bind({ contoso_name: 'C1' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C2' }) }, { contoso_name: 'T2', ...bind({ contoso_name: 'C1' }) },
  ], { keys: [CUSTOMER_KEY] }), repeat('contoso_customerkey', '0 and 2', "contoso_customerid binds sampleData['contoso_customer'][0]")],
  ['a key on a lookup whose rows select one parent by different matches', spec([
    { contoso_name: 'T0', ...bind({ contoso_name: 'C1' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C2' }) }, { contoso_name: 'T2', ...bind({ CONTOSO_CODE: 'K1' }) },
  ], { keys: [CUSTOMER_KEY] }), repeat('contoso_customerkey', '0 and 2', "contoso_customerid binds sampleData['contoso_customer'][0]")],
  ['a key on a lookup one row binds twice, its last bind the parent another row binds', spec([
    { contoso_name: 'T0', $parents: [parent({ contoso_name: 'C2' }), parent({ contoso_name: 'C1' })] }, { contoso_name: 'T1', ...bind({ contoso_name: 'C1' }) },
  ], { keys: [CUSTOMER_KEY] }), repeat('contoso_customerkey', '0 and 1', "contoso_customerid binds sampleData['contoso_customer'][0]")],
  ['a key on the status code, both rows declaring one status reason', spec([
    { contoso_name: 'T0', contoso_code: 'X', statusReason: 'A' }, { contoso_name: 'T1', contoso_code: 'X', statusReason: 'A' },
  ], { keys: [CODE_STATUS], reasons: REASONS }), repeat('contoso_codestatus', '0 and 1', "contoso_code 'X', statuscode 100000000 (status reason 'A')")],
  ['a key on the state, one row declaring a status reason of the state the other writes', spec([
    { contoso_name: 'T0', contoso_code: 'X', statusReason: 'A' }, { contoso_name: 'T1', contoso_code: 'X', statecode: 0 },
  ], { keys: [CODE_STATE_CODE], reasons: REASONS }), repeat('contoso_codestatecode', '0 and 1', "contoso_code 'X', statecode 0 (status reason 'A')")],
];

// Rows a key does not repeat in, as the build accepts and seeds them today: [what, the spec]. Each table's rows have unique names.
const ACCEPTED = [
  ['one column of a two-column key differs', spec([{ contoso_name: 'T0', contoso_code: 'X', contoso_count: 1 }, { contoso_name: 'T1', contoso_code: 'X', contoso_count: 2 }], { keys: [CODE_COUNT] })],
  ['a key column absent, null or blank in both rows', spec([
    { contoso_name: 'T0', contoso_code: 'X' }, { contoso_name: 'T1', contoso_code: 'X' },
    { contoso_name: 'T2', contoso_code: 'X', contoso_note: null }, { contoso_name: 'T3', contoso_code: 'X', contoso_note: null },
    { contoso_name: 'T4', contoso_code: 'X', contoso_note: '' }, { contoso_name: 'T5', contoso_code: 'X', contoso_note: '  ' },
  ], { keys: [CODE_NOTE] })],
  ['key values that differ only by case, accents or spaces', spec([
    { contoso_name: 'T0', contoso_code: 'X', contoso_note: 'Caf\u00e9' }, { contoso_name: 'T1', contoso_code: 'x', contoso_note: 'Caf\u00e9' },
    { contoso_name: 'T2', contoso_code: 'X', contoso_note: 'Cafe' }, { contoso_name: 'T3', contoso_code: 'X ', contoso_note: 'Caf\u00e9' },
    { contoso_name: 'T4', contoso_code: ' X', contoso_note: 'Caf\u00e9' },
  ], { keys: [CODE_NOTE] })],
  ['key values that hold a separator', spec([
    { contoso_name: 'T0', contoso_code: 'a,b', contoso_note: 'c' }, { contoso_name: 'T1', contoso_code: 'a', contoso_note: 'b,c' },
    { contoso_name: 'T2', contoso_code: 'a","b', contoso_note: 'c' }, { contoso_name: 'T3', contoso_code: 'a"', contoso_note: 'b","c' },
  ], { keys: [CODE_NOTE] })],
  ['the number 1 and the text "1" in a key column', spec([{ contoso_name: 'T0', contoso_code: 'X', contoso_count: 1 }, { contoso_name: 'T1', contoso_code: 'X', contoso_count: '1' }], { keys: [CODE_COUNT] })],
  ['a key on a lookup whose rows bind different parents', spec([{ contoso_name: 'T0', ...bind({ contoso_name: 'C1' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C2' }) }], { keys: [CUSTOMER_KEY] })],
  ['one parent through a lookup no key is on', spec([{ contoso_name: 'T0', ...bind({ contoso_name: 'C1' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C1' }) }])],
  ['one parent through two different lookups, a key on one of them', spec([
    { contoso_name: 'T0', ...bind({ contoso_name: 'C1' }, 'contoso_customerid') },
    { contoso_name: 'T1', $parents: [{ entity: 'contoso_customer', match: { contoso_name: 'C2' }, lookup: 'contoso_customerid' }, { entity: 'contoso_customer', match: { contoso_name: 'C1' }, lookup: 'contoso_billtoid' }] },
  ], { keys: [CUSTOMER_KEY], lookups: ['contoso_customerid', 'contoso_billtoid'] })],
  ['a lookup one row binds twice, its last bind a parent no other row binds', spec([
    { contoso_name: 'T0', $parents: [parent({ contoso_name: 'C1' }), parent({ contoso_name: 'C2' })] }, { contoso_name: 'T1', ...bind({ contoso_name: 'C1' }) },
  ], { keys: [CUSTOMER_KEY] })],
  ['one status code written in both rows, each declaring its own status reason', spec([
    { contoso_name: 'T0', contoso_code: 'X', statuscode: 1, statusReason: 'A' }, { contoso_name: 'T1', contoso_code: 'X', statuscode: 1, statusReason: 'B' },
  ], { keys: [CODE_STATUS], reasons: REASONS })],
];

// Every case is checked and the failures reported together, so a run names each case that fails, not only the first. Each check's
// messages name its case.
async function eachCase(cases, check) {
  const failed = [];
  for (const c of cases) {
    try {
      await check(...c);
    } catch (err) {
      failed.push(err.message);
    }
  }
  assert.deepEqual(failed, []);
}

const ticket = (s) => s.entities.find((e) => e.schemaName === 'contoso_ticket');
const writerFinding = (s) => {
  try {
    return { matchOn: buildSeedGroup({ spec: s, e: ticket(s), records: s.sampleData.contoso_ticket, statusReasonValues: STATUS_VALUES }).matchOn };
  } catch (err) {
    return { refused: err.message };
  }
};

test('validation refuses a repeated whole key with one finding naming the table, the key and both rows, under every profile that builds', async () => {
  await eachCase(REPEATED, (what, s, finding) => {
    for (const profile of ['design', 'plan', 'deploy']) {
      const result = validateAppSpec(s, { profile });
      assert.deepEqual([result.ok, result.errors, result.warnings], [false, [finding], []], `${what} (${profile})`);
    }
    assert.deepEqual(writerFinding(s), { refused: finding }, `${what}: the writer refuses the rows in the same words`);
  });
});

test('rows that do not repeat a whole key are accepted, and found by their names, as they were', async () => {
  await eachCase(ACCEPTED, (what, s) => {
    const result = validateAppSpec(s, { profile: 'deploy' });
    assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], []], what);
    assert.deepEqual(writerFinding(s), { matchOn: 'contoso_name' }, what);
  });
});

test('a whole key that repeats beside a finding the long-standing checks make leaves that finding as it was, alone', () => {
  const at = "sampleData['contoso_ticket']";
  const cases = [
    ['an exact repeat of the primary name', [{ contoso_name: 'T', contoso_code: 'X', contoso_count: 5 }, { contoso_name: 'T', contoso_code: 'X', contoso_count: 5 }],
      `${at}: duplicate contoso_name value 'T' in rows 0 and 1. contoso_name, the primary name, is used as matchOn (no single-column text alternate key is filled in every row), `
        + 'so Dataverse could resolve or deduplicate the wrong row. Make contoso_name unique across the sample rows.'],
    ['primary names that differ only by case', [{ contoso_name: 'T', contoso_code: 'X', contoso_count: 5 }, { contoso_name: 't', contoso_code: 'X', contoso_count: 5 }],
      `${at}[1]: contoso_name value 't' and row 0's 'T' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces); a re-run finds `
        + 'sample rows by contoso_name, so it would take one row for the other and add the second again. Make the two values differ by more than case, accents or trailing spaces.'],
    ['a row with no primary name', [{ contoso_name: 'T0', contoso_code: 'X', contoso_count: 5 }, { contoso_code: 'X', contoso_count: 5 }],
      `${at}[1]: this row has no contoso_name value, and contoso_ticket has no single-column text alternate key that every row fills, so a re-run could not find this row and `
        + 'would add it again. A multi-column alternate key, or one on a lookup or non-text column, cannot be used to find a sample row. Give every row a unique contoso_name, or '
        + 'declare a single-column alternate key on a text column and give every row a unique value in it.'],
  ];
  for (const [what, rows, finding] of cases) {
    const s = spec(rows, { keys: [CODE_COUNT] });
    const result = validateAppSpec(s, { profile: 'deploy' });
    assert.deepEqual([result.ok, result.errors, result.warnings], [false, [finding], []], what);
    assert.deepEqual(writerFinding(s), { refused: finding }, `${what}: the writer refuses the rows in the same words`);
  }
});

test('a bind that selects no parent, several, or one through no relationship keeps its own finding, and gives its lookup no parent', () => {
  const ambiguous = { ...spec([]), sampleData: { contoso_customer: [...CUSTOMER_ROWS, { contoso_name: 'C3', contoso_code: 'K1' }], contoso_ticket: [] } };
  const cases = [
    ['no parent', [{ contoso_name: 'T0', ...bind({ contoso_name: 'C9' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C9' }) }],
      ["sampleData['contoso_ticket']: $parent.match {\"contoso_name\":\"C9\"} matched no 'contoso_customer' sample record \u2014 the lookup would be left unset",
        "sampleData['contoso_ticket']: $parent.match {\"contoso_name\":\"C9\"} matched no 'contoso_customer' sample record \u2014 the lookup would be left unset"]],
    ['several parents', [{ contoso_name: 'T0', ...bind({ contoso_code: 'K1' }) }, { contoso_name: 'T1', ...bind({ contoso_code: 'K1' }) }],
      ["sampleData['contoso_ticket']: $parent.match {\"contoso_code\":\"K1\"} is ambiguous \u2014 it matches 2 'contoso_customer' sample records; tighten the match to select exactly one",
        "sampleData['contoso_ticket']: $parent.match {\"contoso_code\":\"K1\"} is ambiguous \u2014 it matches 2 'contoso_customer' sample records; tighten the match to select exactly one"], ambiguous],
    ['a lookup no relationship declares', [{ contoso_name: 'T0', ...bind({ contoso_name: 'C1' }, 'contoso_nopeid') }, { contoso_name: 'T1', ...bind({ contoso_name: 'C1' }, 'contoso_nopeid') }],
      ["sampleData['contoso_ticket']: $parent binds parent 'contoso_customer' through lookup 'contoso_nopeid', which no OneToMany between them declares \u2014 valid: 'contoso_customerid'",
        "sampleData['contoso_ticket']: $parent binds parent 'contoso_customer' through lookup 'contoso_nopeid', which no OneToMany between them declares \u2014 valid: 'contoso_customerid'"]],
    ['an empty match', [{ contoso_name: 'T0', ...bind({}) }, { contoso_name: 'T1', ...bind({}) }],
      ["sampleData['contoso_ticket']: $parent.match must be a non-empty object", "sampleData['contoso_ticket']: $parent.match must be a non-empty object"]],
  ];
  for (const [what, rows, errors, base = spec([])] of cases) {
    const s = { ...spec(rows, { keys: [CUSTOMER_KEY] }), sampleData: { ...base.sampleData, contoso_ticket: rows } };
    assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, errors, what);
  }
});

// The two shapes of bind the writer takes that validation of the build refuses in their own words: a `$parents` that is one bind, not
// a list of them, and relationships that are not a list. provision-entities checks neither bind, so its sample-key check is what stops
// the first; the second is refused by its relationships check, and the sample-key check, which runs beside it, must not throw.
test('a $parents that is one bind sets the lookup it names: refused as a repeated key, beside the build\'s own finding for it', async () => {
  const s = spec([{ contoso_name: 'T0', $parents: parent({ contoso_name: 'C1' }) }, { contoso_name: 'T1', ...bind({ contoso_name: 'C1' }) }], { keys: [CUSTOMER_KEY] });
  const finding = repeat('contoso_customerkey', '0 and 1', "contoso_customerid binds sampleData['contoso_customer'][0]");
  assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, [finding, "sampleData['contoso_ticket']: $parents must be an array of { entity, match } binds"]);
  assert.deepEqual(writerFinding(s), { refused: finding });
  const input = { solution: s.solution, entities: s.entities, relationships: s.relationships, sampleData: s.sampleData };
  for (const run of [false, true]) {
    const d = watchedDeps();
    const result = await provisionEntities(input, { apply: run, sampleData: true }, { sdk: d.sdk, provision: d.provision });
    assert.deepEqual([result.ok, result.errors, d.touched], [false, [finding], []], `apply: ${run}`);
  }
  const r = await seedOverSdk(s);
  assert.deepEqual([r.refused, r.steps, posted(r.sent)], [`sample-data failed: ${finding}`, [], []]);
});

test('relationships that are not a list keep their finding in provision-entities, with a key on a declared lookup, and nothing is called', async () => {
  const s = spec([{ contoso_name: 'T0', ...bind({ contoso_name: 'C1' }) }], { keys: [['contoso_ownerkey', 'contoso_ownerid']], lookups: [] });
  ticket(s).columns.push({ schemaName: 'contoso_ownerid', displayName: 'Owner', type: 'Lookup', target: 'contoso_customer' });
  const input = { solution: s.solution, entities: s.entities, relationships: {}, sampleData: s.sampleData };
  for (const run of [false, true]) {
    const d = watchedDeps();
    const result = await provisionEntities(input, { apply: run, sampleData: true }, { sdk: d.sdk, provision: d.provision });
    assert.deepEqual([result.ok, result.errors, d.touched], [false, RELATIONSHIPS_NOT_A_LIST, []], `apply: ${run}`);
  }
});

// ---- Refused before anything is written ---------------------------------------------------------------------------------------------
// Each command line runs as a process of its own over the suite's stateful fake Dataverse (helpers/memory-budget.js measure: loopback
// TLS, a fake az): the build's dry run and its apply, and provision-entities' plan and apply, each with sample data. Every request that
// reaches the fake is recorded, and so is every file the run leaves in its folder, its scratch and home folders and the fake az's own
// files aside.
const CHILD_JOBS = 4;
// provision-entities' finding for relationships that are not a list, which it makes before it checks sample rows.
const RELATIONSHIPS_NOT_A_LIST = ['relationships must be an array'];
const specPath = (run) => path.join(run, 'app', 'app-spec.json');
const inputPath = (run) => path.join(run, 'input.json');
const build = (...flags) => ({ script: 'build-model-app.js', args: (run) => ['--env', ENV, '--spec', `@${specPath(run)}`, '--workspace', path.join(run, 'workspace'), ...flags] });
const provision = (...flags) => ({ script: 'provision-entities.js', args: (run) => ['--env', ENV, '--input', `@${inputPath(run)}`, ...flags] });
const ROUTES = {
  'build plan': build('--sample-data'),
  'build apply': build('--apply', '--non-interactive', '--sample-data'),
  'provision plan': provision('--sample-data'),
  'provision apply': provision('--apply', '--sample-data'),
};
const filesIn = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .flatMap((d) => (d.isDirectory() ? filesIn(dir, rel ? `${rel}/${d.name}` : d.name) : [rel ? `${rel}/${d.name}` : d.name]));
async function runChild(route, s) {
  const requests = [];
  let before = null;
  const r = await measure({
    command: { name: 'sample-key-repeats', ...ROUTES[route] },
    input: 'small',
    traceGc: false,
    prepare: (run) => {
      fs.writeFileSync(specPath(run), JSON.stringify(s));
      fs.writeFileSync(inputPath(run), JSON.stringify({ solution: s.solution, entities: s.entities, relationships: s.relationships, sampleData: s.sampleData }));
      before = new Set(filesIn(run));
    },
    observe: (arrival) => requests.push(`${arrival.method} ${arrival.url}`),
    inspect: ({ run }) => Object.fromEntries(filesIn(run).filter((f) => !before.has(f) && !/^(tmp|home|az)\//.test(f)).map((f) => [f, fs.readFileSync(path.join(run, f), 'utf8')])),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, writes: r.writes, requests, files: r.inspected };
}
// Every [what, spec, ...] case through every route, CHILD_JOBS processes at a time: [[case, route, run], ...] in the cases' order.
async function throughRoutes(cases, routes) {
  const work = cases.flatMap((c) => routes.map((route) => [c, route]));
  const out = new Array(work.length);
  let next = 0;
  await Promise.all(Array.from({ length: CHILD_JOBS }, async () => {
    while (next < work.length) {
      const i = next++;
      out[i] = [...work[i], await runChild(work[i][1], work[i][0][1])];
    }
  }));
  return out;
}
// What a run that wrote nothing leaves: no request but reads, and no record of anything built. The apply starts its workspace before it
// validates the spec, as it does for every finding: a manifest that lists no artifact, a status of no step taken, and a log of the run's
// start alone. The dry run and provision-entities leave no file at all.
function assertWroteNothing(route, r, what) {
  assert.deepEqual([r.writes, r.requests.filter((line) => !line.startsWith('GET '))], [0, []], `${what} (${route}): a request other than a read reached the environment`);
  if (route !== 'build apply') {
    assert.deepEqual(r.files, {}, `${what} (${route}): files were written`);
    return;
  }
  assert.deepEqual(Object.keys(r.files).sort(), ['workspace/build-log.jsonl', 'workspace/build-status.json', 'workspace/manifest.json'], `${what} (${route}): the workspace holds more than the run's start`);
  assert.deepEqual(JSON.parse(r.files['workspace/manifest.json']).artifacts, [], `${what} (${route}): the manifest lists an artifact`);
  assert.equal(JSON.parse(r.files['workspace/build-status.json']).steps, 0, `${what} (${route}): a step was taken`);
  assert.deepEqual(r.files['workspace/build-log.jsonl'].split('\n').filter(Boolean).map((line) => JSON.parse(line).event), ['run-start'], `${what} (${route}): the log holds more than the run's start`);
}

test('the dry run, the apply and provision-entities\' plan and apply refuse every repeated key, each in a process of its own, before they write anything', async () => {
  const runs = await throughRoutes(REPEATED, Object.keys(ROUTES));
  await eachCase(runs.map(([[what, , finding], route, r]) => [what, route, finding, r]), (what, route, finding, r) => {
    assertWroteNothing(route, r, what);
    assert.deepEqual([r.status, r.stdout], [1, `${JSON.stringify({ ok: false, errors: [finding] })}\n`], `${what} (${route}): ${r.stderr}`);
  });
});

// The suite's stand-in platform refuses a key on a lookup column, which the build creates ahead of the relationship that adds the
// column; an apply of such a spec stops there, after the tables it wrote. The others are built to the end.
const keyOnLookup = (s) => ticket(s).alternateKeys.some((k) => k.columns.some((c) => s.relationships.some((r) => r.lookup.schemaName === c)));
test('the apply of every accepted spec, in a process of its own, goes on past validation; those the stand-in builds seed their rows', async () => {
  const runs = await throughRoutes(ACCEPTED, ['build apply']);
  await eachCase(runs.map(([[what, s], route, r]) => [what, s, r]), (what, s, r) => {
    assert.ok(r.writes > 0 && !r.stdout.includes('in every column of the alternate key'), `${what}: refused before writing: ${r.stdout}`);
    if (keyOnLookup(s)) return;
    assert.equal(r.status, 0, `${what}: ${r.stdout}${r.stderr}`);
    assert.ok(r.requests.some((line) => line.startsWith('POST ') && line.includes('/contoso_tickets/Microsoft.Dynamics.CRM.CreateMultiple')), `${what}: the tickets were not inserted: ${r.requests.join('\n')}`);
  });
});

test('provision-entities refuses the rows when it seeds sample data, before anything is called; without sample data it does not check them', async () => {
  await eachCase(REPEATED, async (what, s, finding) => {
    const input = { solution: s.solution, entities: s.entities, relationships: s.relationships, sampleData: s.sampleData };
    for (const run of [false, true]) {
      const d = watchedDeps();
      const result = await provisionEntities(input, { apply: run, sampleData: true }, { sdk: d.sdk, provision: d.provision });
      assert.deepEqual([result.ok, result.errors], [false, [finding]], `${what} (apply: ${run})`);
      assert.deepEqual(d.touched, [], `${what} (apply: ${run}): nothing was called`);
    }
    assert.deepEqual(validateProvisionInput(input).errors, [], `${what}: not checked without sample data`);
  });
});

// ---- The sample-data phase's own check, for a caller that skipped validation --------------------------------------------------------
const DATA_MODEL = {
  entities: { contoso_customer: { logicalName: 'contoso_customer', entitySetName: 'contoso_customers' }, contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' } },
  globalChoiceIds: {}, statusReasonValues: STATUS_VALUES, columns: {}, relationships: [], lookupLabels: {},
};
// data.plan and data.add through the engine, the rows handed by reference through the environment port (not validated), over the
// stand-in SDK of the sample-data operations' vectors.
async function viaEngine(s) {
  const { sampleData: rows, ...rest } = s;
  const out = { events: [], lines: [], log: [], records: {} };
  const env = environment();
  const ports = {
    environment: {
      sampleRows: () => rows,
      withSampleRun: (work) => work({ origin: ENV, sdk: standInSdk(env, out.log), provision: {}, dataModel: DATA_MODEL, seeded: null, records: out.records }),
      emit: (event) => out.events.push(event),
      line: (text) => out.lines.push(String(text)),
    },
  };
  const engine = createEngine(ports, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: {} });
  const failure = (envelope) => (envelope.ok ? null : String((envelope.error.cause || envelope.error).message));
  const plan = failure(await engine.run({ op: 'data.plan', input: { spec: rest } }));
  const add = failure(await engine.run({ op: 'data.add', input: { spec: rest } }));
  return { plan, add, log: out.log, events: out.events, records: out.records, held: env.rows };
}

test('data.plan and data.add refuse the rows before the first step, in the words of validation; nothing is inserted', async () => {
  await eachCase(REPEATED, async (what, s, finding) => {
    const r = await viaEngine(s);
    assert.deepEqual([r.plan, r.add], [`sample-data failed: ${finding}`, `sample-data failed: ${finding}`], what);
    assert.deepEqual([r.log, r.events, r.records, r.held], [[], [], {}, {}], `${what}: no step started, the customers ahead were not seeded`);
  });
  await eachCase(ACCEPTED, async (what, s) => {
    const r = await viaEngine(s);
    assert.deepEqual([r.plan, r.add], [null, null], what);
    assert.deepEqual(r.log, ['seed contoso_customer matchOn=contoso_name rows=2 inserted=2', `seed contoso_ticket matchOn=contoso_name rows=${s.sampleData.contoso_ticket.length} inserted=${s.sampleData.contoso_ticket.length}`], what);
  });
});

// The sample-data phase over the REAL vendored SDK, every request recorded with its body: the binds it forms, in the order it sends them.
async function seedOverSdk(s) {
  const sent = [];
  let next = 1;
  const httpClient = {
    get: async (url) => {
      const u = decodeURIComponent(url);
      sent.push(`GET ${u}`);
      const table = (/LogicalName='([a-z_]+)'/.exec(u) || [])[1];
      if (table) return { status: 200, headers: {}, body: { LogicalName: table, EntitySetName: `${table}s`, PrimaryIdAttribute: `${table}id` } };
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async (url, body) => {
      sent.push(`POST ${url} ${JSON.stringify(body)}`);
      return { status: 200, headers: {}, body: { Ids: (body.Targets || []).map(() => ID(next++)) } };
    },
    patch: async () => ({ status: 204, headers: {}, body: {} }),
    delete: async () => ({ status: 204, headers: {}, body: {} }),
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('sample-key-repeats-ws-')), instanceUrl: ENV, httpClient });
  await sdk.initWorkspace();
  const steps = [];
  try {
    await provisionSampleData({ sdk, provision: {}, runner: makeRunner({ emit: (e) => steps.push(`${e.status} ${e.label}`), total: 2 }), spec: s, dataModel: DATA_MODEL, writeStderr: () => {} });
    return { sent, steps };
  } catch (err) {
    return { refused: err.message, sent, steps };
  }
}
const posted = (sent) => sent.filter((l) => l.startsWith('POST ')).map((l) => {
  const [, url, body] = /^POST (\S+) (.*)$/.exec(l);
  return [url.replace(`${ENV}/api/data/`, ''), JSON.parse(body).Targets.map((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith('@odata.type'))))];
});

test('over the real SDK: rows that repeat a whole key are refused before the customers ahead of them are sent', async () => {
  await eachCase(REPEATED, async (what, s, finding) => {
    const r = await seedOverSdk(s);
    assert.equal(r.refused, `sample-data failed: ${finding}`, what);
    assert.deepEqual([r.steps, posted(r.sent)], [[], []], `${what}: no step started, nothing inserted`);
  });
});

test('over the real SDK: rows that bind different parents, or one parent through a lookup no key is on, are sent with the binds they had', async () => {
  const customers = ['v9.0/contoso_customers/Microsoft.Dynamics.CRM.CreateMultiple', [{ contoso_name: 'C1', contoso_code: 'K1' }, { contoso_name: 'C2', contoso_code: 'K2' }]];
  const tickets = (targets) => ['v9.0/contoso_tickets/Microsoft.Dynamics.CRM.CreateMultiple', targets];
  const cases = [
    [ACCEPTED[5], [{ contoso_name: 'T0', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(1)})` }, { contoso_name: 'T1', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(2)})` }]],
    [ACCEPTED[6], [{ contoso_name: 'T0', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(1)})` }, { contoso_name: 'T1', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(1)})` }]],
    [ACCEPTED[7], [{ contoso_name: 'T0', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(1)})` },
      { contoso_name: 'T1', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(2)})`, 'contoso_billtoid@odata.bind': `/contoso_customers(${ID(1)})` }]],
    [ACCEPTED[0], [{ contoso_name: 'T0', contoso_code: 'X', contoso_count: 1 }, { contoso_name: 'T1', contoso_code: 'X', contoso_count: 2 }]],
    // The last of a row's binds through one lookup is the one sent; the status a row declares is sent as its value and state.
    [ACCEPTED[8], [{ contoso_name: 'T0', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(2)})` }, { contoso_name: 'T1', 'contoso_customerid@odata.bind': `/contoso_customers(${ID(1)})` }]],
    [ACCEPTED[9], [{ contoso_name: 'T0', contoso_code: 'X', statuscode: 100000000, statecode: 0 }, { contoso_name: 'T1', contoso_code: 'X', statuscode: 100000001, statecode: 0 }]],
  ];
  await eachCase(cases.map(([[what, s], targets]) => [what, s, targets]), async (what, s, targets) => {
    const r = await seedOverSdk(s);
    assert.equal(r.refused, undefined, what);
    assert.deepEqual(posted(r.sent), [customers, tickets(targets)], what);
  });
});

// ---- What reads a spec and builds nothing reads it as it did ----------------------------------------------------------------------
test('read-only verification and the structural profile accept the rows as they did, with no new finding', async () => {
  await eachCase(REPEATED, (what, s) => {
    for (const options of [{ profile: 'deploy', sampleDataKeys: 'warn' }, { profile: 'structural' }]) {
      const result = validateAppSpec(s, options);
      assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], []], `${what} ${JSON.stringify(options)}`);
    }
  });
  const dir = makeTempDir('sample-key-repeats-verify-');
  const specPath = path.join(dir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(REPEATED[3][1]));
  const r = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers', 'fake-verify-preload.js'), path.join(PLUGIN_ROOT, 'scripts', 'verify-model-app.js'), '--env', ENV, '--spec', `@${specPath}`], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', FAKE_VERIFY: JSON.stringify({ result: { ok: true, checks: [], missing: [], unverified: [] } }) },
  });
  assert.ifError(r.error);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(JSON.parse(r.stdout).warnings || [], []);
  assert.ok(!r.stderr.includes('WARNING'), r.stderr);
});
