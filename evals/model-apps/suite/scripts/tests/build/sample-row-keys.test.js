'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The key a table's sample rows are found by on a re-run. The build seeds sample rows with a `matchOn` column: a re-run looks every row up
// by it and inserts only the missing ones. Rows whose key repeats, or is one value to Dataverse, are refused before anything is written: at
// validation, on the dry run (the plan), on the apply, and by the provision-entities input check when it seeds sample data. Rows with no
// key at all are a warning there, and what becomes of them is unkeyed-sample-rows.test.js's.
//
// A key is a single-column alternate key whose values are unique among the table's rows, or else a primary name every row fills with a
// unique value. "Unique" is as Dataverse compares key values: as text, under the environment's collation, so case and trailing spaces do
// not tell two values apart, and neither do the number 1 and the text '1'. A leading space does. ONE function decides it
// (sampleRowKey, engine/contract/app-spec.js), for the gate and for the writer alike.
//
// Read-only verification takes what was not an error before this rule as a warning, so an app built from such a spec can still be verified.
// First, before a module can take the real timers: the back-offs before a failed read is sent again are skipped, not waited out (helpers/virtual-clock.js).
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 45000 }); // the file waits 27 s in all
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runScript } = require('../helpers/run-with-fakes.js');
const { runEntry, TOKEN } = require('../helpers/reach-cli.js');
const { watchedDeps } = require('../helpers/column-gate-specs.js');
const { scriptsMatching } = require('../helpers/production-scripts.js');

const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { resolveSampleRecords } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));
const { buildSeedGroup } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'entity-provision.js'));
const { validateProvisionInput } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'provision-input.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const realAuth = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));

const ENV = 'https://contoso.crm.dynamics.com';

// A ticket table with a name, a text code and a whole-number count, under a customer table; `rows` are the ticket's sample rows.
function spec(rows, ticket = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Tickets' },
    entities: [
      { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
      {
        schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
        columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50 }, { schemaName: 'contoso_count', displayName: 'Count', type: 'Integer' }],
        ...ticket,
      },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_customer', referencing: 'contoso_ticket', lookup: { schemaName: 'contoso_customerid', displayName: 'Customer' } }],
    sampleData: { contoso_customer: [{ contoso_name: 'C1' }, { contoso_name: 'C2' }], contoso_ticket: rows },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
  };
}
const key = (column) => ({ alternateKeys: [{ schemaName: `${column}key`, displayName: 'Key', columns: [column] }] });
const parent = (name) => ({ $parent: { entity: 'contoso_customer', match: { contoso_name: name } } });

// The findings, word for word: a maker reads the table, the row and what to add or change.
const AT = (row) => `sampleData['contoso_ticket'][${row}]`;
const unkeyed = (row, { blank = false, unusable = false, miscased = null } = {}) => `${AT(row)}: this row has no contoso_name value${blank ? ' (it is blank)' : ''}, and contoso_ticket has no `
  + 'single-column text alternate key that every row fills, so a later build cannot match this row: a build adds these rows only while the table is empty.'
  + `${miscased ? ` It writes the column as '${miscased}': a row's columns are read by their logical name, exactly, so write it ${miscased.toLowerCase()}.` : ''}`
  + `${unusable ? ' A multi-column alternate key, or one on a lookup or non-text column, cannot be used to find a sample row.' : ''} `
  + 'Give every row a unique contoso_name, or declare a single-column alternate key on a text column and give every row a unique value in it. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time.';
test('a row with no key that states its own id is said to have one, which no later build looks for', () => {
  const said = (...ids) => validateAppSpec(spec(ids.map((id) => ({ contoso_count: 1, ...(id ? { Contoso_TicketId: id } : {}) })))).warnings.filter((w) => w.startsWith(AT(0)));
  const id = (n) => `0000000${n}-0000-4000-8000-000000000001`;
  assert.deepEqual(said(id(1), id(2)), [unkeyed(0).replace('cannot match this row', 'does not look for this row, nor for the id it states').replace('all of them are added a second time', 'the next build stops at them')]);
  assert.deepEqual(said(id(1), null), [unkeyed(0)], 'only one of them');
});
// The fold the same-text findings name: the environment's collation cannot be read, so the default one's is assumed.
const FOLD = "Dataverse's default collation ignores case and accents, and trailing spaces";
const sameText = (row, column, value, other, otherRow = 0) => `${AT(row)}: ${column} value ${value} and row ${otherRow}'s ${other} are one value to Dataverse (${FOLD}); `
  + `a re-run finds sample rows by ${column}, so it would take one row for the other and add the second again. Make the two values differ by more than case, accents or trailing spaces.`;
const keySameText = (row, column, value, other, otherRow = 0) => `${AT(row)}: ${column} value ${value} and row ${otherRow}'s ${other} are one value to Dataverse (${FOLD}); `
  + `${column} is an alternate key, so Dataverse refuses the second row. Make the two values differ by more than case, accents or trailing spaces.`;
const mixedTypes = (row, column, value, type, otherType, other) => `${AT(row)}: ${column} value ${value} is a ${type}, but row 0 gives a ${otherType} (${other}). `
  + `${column} is a text column, so a build writes each value as text, and finds the row by that text. Write every ${column} in quotes, so that the spec says what is stored.`;
// An exact repeat in any key: always an error for a build, naming both rows.
const DUP = "sampleData['contoso_ticket']: duplicate";
const exactRepeat = {
  name: (value = 'A', rows = '0 and 1') => `${DUP} contoso_name value '${value}' in rows ${rows}. contoso_name, the primary name, is used as matchOn (no single-column text alternate key is `
    + 'filled in every row), so Dataverse could resolve or deduplicate the wrong row. Make contoso_name unique across the sample rows.',
  code: `${DUP} contoso_code value 'X' in rows 0 and 1. contoso_code is the single-column alternate key used as matchOn, so Dataverse could `
    + 'resolve or deduplicate the wrong row. Make contoso_code unique across the sample rows.',
  otherKey: (column, value, rows) => `${DUP} ${column} value ${value} in rows ${rows}. ${column} is an alternate key, so Dataverse refuses a second row with the same value. `
    + `Make ${column} unique across the sample rows.`,
};

// [what, the spec, its one finding, whether 2.30.0 refused it too (an error even where the others are warnings)]
const REFUSED = [
  ['rows with no key', spec([{ contoso_count: 1 }, { contoso_count: 2 }]), unkeyed(0)],
  ['an empty primary name', spec([{ contoso_name: 'A' }, { contoso_name: '' }]), unkeyed(1, { blank: true })],
  // White space alone is a value, and all of it is one: Dataverse stores '  ', and refuses ' ' as the same key (live-verified).
  ['two names of only spaces', spec([{ contoso_name: '  ' }, { contoso_name: ' ' }]), sameText(1, 'contoso_name', "' '", "'  '")],
  ['two key values of only spaces', spec([{ contoso_code: '  ' }, { contoso_code: ' ' }], key('contoso_code')), sameText(1, 'contoso_code', "' '", "'  '")],
  ['a repeated primary name', spec([{ contoso_name: 'A' }, { contoso_name: 'A' }]), exactRepeat.name(), true],
  ['primary names that differ only by case', spec([{ contoso_name: 'Printer' }, { contoso_name: 'printer' }]), sameText(1, 'contoso_name', "'printer'", "'Printer'")],
  ['primary names that differ only by a trailing space', spec([{ contoso_name: 'Printer' }, { contoso_name: 'Printer ' }]), sameText(1, 'contoso_name', "'Printer '", "'Printer'")],
  ['a repeated alternate-key value', spec([{ contoso_code: 'X' }, { contoso_code: 'X' }], key('contoso_code')), exactRepeat.code, true],
  ['alternate-key values that differ only by case', spec([{ contoso_code: 'X' }, { contoso_code: 'x' }], key('contoso_code')), sameText(1, 'contoso_code', "'x'", "'X'")],
  ['a repeated value in another alternate key', spec([{ contoso_name: 'A', contoso_code: 'X' }, { contoso_name: 'B', contoso_code: 'X' }, { contoso_name: 'C' }], key('contoso_code')),
    exactRepeat.otherKey('contoso_code', "'X'", '0 and 1')],
  ['a multi-column alternate key as the only key', spec([{ contoso_code: 'A', contoso_count: 1 }, { contoso_code: 'B', contoso_count: 2 }],
    { alternateKeys: [{ schemaName: 'contoso_codecount', displayName: 'Code and count', columns: ['contoso_code', 'contoso_count'] }] }), unkeyed(0, { unusable: true })],
  ['a key column absent from one row', spec([{ contoso_code: 'A' }, { contoso_code: 'B' }, { contoso_count: 3 }], key('contoso_code')), unkeyed(2)],
  ['the number 1 and the text "1" in a key', spec([{ contoso_code: 1 }, { contoso_code: '1' }], key('contoso_code')), sameText(1, 'contoso_code', "'1'", '1')],
  ['an alternate key on a lookup column', spec([parent('C1'), parent('C2')], key('contoso_customerid')), unkeyed(0, { unusable: true })],
  // A whole-number key: the SDK's lookup quotes its value (`contoso_count eq '1'`), which Dataverse answers 400, so it is not a key.
  ['an alternate key on a whole-number column, and no names', spec([{ contoso_count: 1 }, { contoso_count: 2 }], key('contoso_count')), unkeyed(0, { unusable: true })],
  // The SDK reads `body.contoso_name`, exactly: a row that writes it 'Contoso_Name' has no key to the SDK.
  ['the key column written in another case', spec([{ Contoso_Name: 'A' }, { Contoso_Name: 'B' }]), unkeyed(0, { miscased: 'Contoso_Name' })],
  // An exact repeat is found before a pair that differs only by case, so the case pair cannot hide it.
  ['an exact repeat after a pair that differs only by case', spec([{ contoso_name: 'a' }, { contoso_name: 'A' }, { contoso_name: 'a' }]), exactRepeat.name('a', '0 and 2'), true],
  ['a value that is not a finite number', spec([{ contoso_code: 'A' }, { contoso_code: Infinity }], key('contoso_code')), unkeyed(1)],
  ['a pair that differs only by accents', spec([{ contoso_name: 'Café' }, { contoso_name: 'Cafe' }]), sameText(1, 'contoso_name', "'Cafe'", "'Café'")],
  ['another text key whose values differ only by case', spec([{ contoso_name: 'A', contoso_code: 'x' }, { contoso_name: 'B', contoso_code: 'X' }, { contoso_name: 'C' }], key('contoso_code')),
    keySameText(1, 'contoso_code', "'X'", "'x'")],
];

// The specs whose rows have no key at all: a warning wherever the others are an error.
const keyless = (finding) => finding.includes('a later build cannot match this row');
const REPEATED = REFUSED.filter(([, , finding]) => !keyless(finding));
const KEYLESS = REFUSED.filter(([, , finding]) => keyless(finding));

// The command-line runs take a few seconds each, so they run one spec of each kind of refusal: an exact repeat, a repeat to
// Dataverse's collation and a repeat in another key. The decision under them is the one
// function the cases above all go through.
const ONE_OF_EACH = [4, 5, 9].map((i) => REFUSED[i]);

// A key that holds a number in one row and a text in another is a key: the values are written, and looked up, as text. A warning says so.
const MIXED = [
  ['a number and a text in a key', spec([{ contoso_code: 1 }, { contoso_code: '2' }], key('contoso_code')), 'contoso_code', mixedTypes(1, 'contoso_code', "'2'", 'string', 'number', '1')],
  ['a number and a text in the primary name', spec([{ contoso_name: 'A' }, { contoso_name: 7 }]), 'contoso_name', mixedTypes(1, 'contoso_name', '7', 'number', 'string', "'A'")],
];

// Specs whose every row has a key: [what, the spec, the column a re-run finds the ticket rows by].
const ACCEPTED = [
  ['unique primary names', spec([{ contoso_name: 'A' }, { contoso_name: 'B' }]), 'contoso_name'],
  ['names that differ by a leading space', spec([{ contoso_name: 'Printer' }, { contoso_name: ' Printer' }]), 'contoso_name'],
  ['a name of only spaces', spec([{ contoso_name: 'A' }, { contoso_name: '   ' }]), 'contoso_name'],
  ['a key value of only spaces, ahead of the names', spec([{ contoso_name: 'n1', contoso_code: '  ' }, { contoso_name: 'n1', contoso_code: 'B' }], key('contoso_code')), 'contoso_code'],
  ['a unique alternate key with no names', spec([{ contoso_code: 'A' }, { contoso_code: 'B' }], key('contoso_code')), 'contoso_code'],
  ['names when the alternate key misses a row', spec([{ contoso_name: 'n1', contoso_code: 'A' }, { contoso_name: 'n2' }], key('contoso_code')), 'contoso_name'],
  ['names beside an alternate key on a lookup column', spec([{ contoso_name: 'n1', ...parent('C1') }, { contoso_name: 'n2', ...parent('C2') }], key('contoso_customerid')), 'contoso_name'],
  // The base matched these by name: the key column written in another case is no value to the SDK, so it is not the key here either.
  ['names beside a key column written in another case', spec([{ Contoso_Code: 'A', contoso_name: 'N1' }, { Contoso_Code: 'B', contoso_name: 'N2' }], key('contoso_code')), 'contoso_name'],
  ['names beside a whole-number alternate key', spec([{ contoso_name: 'n1', contoso_count: 1 }, { contoso_name: 'n2', contoso_count: 2 }], key('contoso_count')), 'contoso_name'],
  // A single row's key with a space at an end is a key: the lookup finds it, and a returned value the same under the fold is it.
  ['a single row whose name ends in a space', spec([{ contoso_name: 'Alpha ' }]), 'contoso_name'],
  ['a single row whose name starts with a space', spec([{ contoso_name: ' Alpha' }]), 'contoso_name'],
  // Mixed types in an alternate key a re-run does not look rows up by: not a re-run problem.
  ...MIXED,
  ['mixed types in another alternate key', spec([{ contoso_name: 'n1', contoso_code: 1 }, { contoso_name: 'n2', contoso_code: '2' }, { contoso_name: 'n3' }], key('contoso_code')), 'contoso_name'],
];

const writerFinding = (s) => {
  const e = s.entities.find((x) => x.schemaName === 'contoso_ticket');
  try {
    const group = buildSeedGroup({ spec: s, e, records: resolveSampleRecords(e, s.sampleData.contoso_ticket, s), statusReasonValues: new Map() });
    return { matchOn: group.matchOn };
  } catch (err) {
    return { refused: err.message };
  }
};

test('validation refuses each ambiguous set of sample rows with one finding, and takes rows with no key as a warning, under every profile that builds', () => {
  assert.equal(KEYLESS.length, 8);
  for (const [what, s, finding] of REFUSED) {
    for (const profile of ['design', 'plan', 'deploy']) {
      const result = validateAppSpec(s, { profile });
      assert.deepEqual([result.ok, result.errors, result.warnings], keyless(finding) ? [true, [], [finding]] : [false, [finding], []], `${what} (${profile})`);
    }
  }
});

test('the writer refuses the same rows in the same words, because it asks the same function', () => {
  for (const [what, s, finding] of REPEATED) assert.deepEqual(writerFinding(s), { refused: finding }, what);
  for (const [what, s] of KEYLESS) assert.deepEqual(writerFinding(s), { matchOn: undefined }, `${what}: no column to look the rows up by`);
  for (const [what, s, column] of ACCEPTED) {
    assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, [], what);
    assert.deepEqual(writerFinding(s), { matchOn: column }, what);
  }
});

test('read-only verification takes each new finding as a warning; a repeat 2.30.0 refused stays an error, and no other path downgrades it', () => {
  for (const [what, s, finding, older] of REFUSED) {
    for (const options of [{ profile: 'deploy', sampleDataKeys: 'warn' }, { profile: 'structural' }]) {
      const result = validateAppSpec(s, options);
      const label = `${what} ${JSON.stringify(options)}`;
      if (older) assert.deepEqual([result.ok, result.errors, result.warnings], [false, [finding], []], label);
      else assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], [finding]], label);
    }
    for (const sampleDataKeys of [undefined, 'WARN', true, 'error']) {
      assert.deepEqual(validateAppSpec(s, { profile: 'deploy', sampleDataKeys }).errors, keyless(finding) ? [] : [finding], `${what} sampleDataKeys=${sampleDataKeys}`);
    }
  }
  assert.deepEqual(scriptsMatching(/sampleDataKeys\s*:\s*['"]warn['"]/), ['engine/operations/app-verify.js', 'engine/support/stages.js']);
});

test('a key that holds numbers and text is a warning under every profile, and the rows are written with the text they are found by', () => {
  for (const [what, s, column, finding] of MIXED) {
    for (const options of [{ profile: 'design' }, { profile: 'plan' }, { profile: 'deploy' }, { profile: 'structural' }, { profile: 'deploy', sampleDataKeys: 'warn' }]) {
      const result = validateAppSpec(s, options);
      assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], [finding]], `${what} ${JSON.stringify(options)}`);
    }
    // An OData service refuses a JSON number for a text column, so the number is sent as its text; the spec's own rows are left as they are.
    const authored = structuredClone(s.sampleData.contoso_ticket);
    const group = buildSeedGroup({ spec: s, e: s.entities[1], records: s.sampleData.contoso_ticket, statusReasonValues: {} });
    assert.deepEqual(group.records.map((r) => r.body[column]), authored.map((r) => String(r[column])), what);
    assert.deepEqual(s.sampleData.contoso_ticket, authored, what);
  }
  // It is found last, so it hides nothing a build refuses: another key's pair that differs only by case is still the finding.
  const both = spec([{ contoso_code: 1, contoso_name: 'a' }, { contoso_code: '2', contoso_name: 'A' }], { alternateKeys: [...key('contoso_code').alternateKeys, ...key('contoso_name').alternateKeys] });
  assert.deepEqual(validateAppSpec(both, { profile: 'deploy' }).errors, [keySameText(1, 'contoso_name', "'A'", "'a'")]);
});

test('the dry run (the plan) refuses each kind before it reads a token or sends a request', () => {
  for (const [what, s, finding] of ONE_OF_EACH) {
    const r = runScript('build-model-app.js', ['--env', ENV, '--spec', (dir) => `@${path.join(dir, 'app-spec.json')}`, '--sample-data'], {
      files: { 'app-spec.json': JSON.stringify(s) },
    });
    assert.equal(r.status, 1, `${what}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), { ok: false, errors: [finding] }, what);
    assert.equal(r.stderr, 'Operation completed with 1 error(s); see stdout JSON\n', what);
    assert.deepEqual([r.requests, r.tokenReads], [[], { dataverse: 0, powerApps: 0 }], `${what}: nothing was read or sent`);
  }
});

// ---- How often validation builds a table's choice index ----------------------------------------------------------------------------
// The validator reads a table's sample rows twice: once to decide the key a re-run finds them by (each row resolved as the loader
// resolves it), once to check each Choice / MultiChoice value is a declared option. Each traversal needs the table's choice-value map
// and its set of MultiChoice columns. The command line's dry run validates app.plan's own copy of a spec it parsed from text, which no
// caller's code can reach between the copy and the check, so there each traversal builds them once, however many rows the table has.
// Everywhere else (a direct call of the contract, an engine a host made) they are built for each row, as they always were.
const CHOICE_TABLE = (rows) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Tickets' },
  entities: [{
    schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [
      { schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] },
      { schemaName: 'contoso_tags', displayName: 'Tags', type: 'MultiChoice', options: ['Red', 'Green', 'Blue'] },
    ],
  }],
  relationships: [],
  sampleData: { contoso_ticket: rows },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
});
// `count` rows, each a record with a unique name; the first one's state is not an option, so the dry run stops at validation.
const choiceRows = (count) => Array.from({ length: count }, (_, i) => ({
  contoso_name: `T${i}`, contoso_state: i === 0 ? 'Nope' : (i % 2 ? 'Open' : 'Closed'), contoso_tags: i % 3 ? 'Red,Blue' : 'Green',
}));
const COUNT_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'sample-index-count-preload.js');

test("the command line's dry run builds each choice index once per traversal of a table's rows, with 1 row and with 1,000", () => {
  const dir = makeTempDir('sample-index-count-');
  for (const count of [1, 1000]) {
    const out = path.join(dir, `counts-${count}.json`);
    const r = runScript('build-model-app.js', ['--env', ENV, '--spec', (d) => `@${path.join(d, 'app-spec.json')}`, '--sample-data'], {
      files: { 'app-spec.json': JSON.stringify(CHOICE_TABLE(choiceRows(count))) },
      // Beside whatever the suite's runner already preloads (its NODE_OPTIONS), so that watch still covers this process too.
      env: { NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require "${COUNT_PRELOAD.replace(/\\/g, '/')}"`].filter(Boolean).join(' '), SAMPLE_INDEX_COUNT_OUT: out },
    });
    assert.equal(r.status, 1, `${count} rows: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), {
      ok: false, errors: ["sampleData['contoso_ticket']: value 'Nope' for choice column 'contoso_state' is not a declared option label"],
    }, `${count} rows`);
    assert.deepEqual([r.requests, r.tokenReads], [[], { dataverse: 0, powerApps: 0 }], `${count} rows: nothing was read or sent`);
    // Two traversals (the key, the tokens), each with its own map and its own set.
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { map: 2, set: 2 }, `${count} rows`);
  }
});

const contract = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));
const { facts: hostFacts } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const VALIDATORS = [['the general validator', contract.validateAppSpec], ["the command line's plan-copy validator", contract.validateStockBuildCliPlanCopyInternal]];
const stateTable = (columns, extra = {}) => ({
  schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, ...extra, columns,
});
const stateSpec = (entity, rows) => ({ ...CHOICE_TABLE(rows), entities: [entity] });

test('outside that route each sample row is resolved against the options as they are when it is read', () => {
  // Row 0's state is a getter that renames the option 'Open' to 'New' as the row is read, and answers 'Open'; row 1 is written 'New'.
  const rows = () => {
    const state = { schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open'] };
    const row = { contoso_name: 'A' };
    Object.defineProperty(row, 'contoso_state', { enumerable: true, get() { state.options[0] = 'New'; return 'Open'; } });
    return { entity: stateTable([state]), rows: [row, { contoso_name: 'B', contoso_state: 'New' }] };
  };
  let { entity, rows: written } = rows();
  assert.deepEqual(contract.sampleRowsResolved(entity, written, {}).map((r) => r.contoso_state), [100000000, 100000000]);
  // Keyed on the state, the two rows are one option twice.
  ({ entity, rows: written } = rows());
  entity.alternateKeys = [{ schemaName: 'contoso_statekey', displayName: 'State', columns: ['contoso_state'] }];
  assert.equal(contract.sampleRowKeyResolved(entity, written, {}).problem.kind, 'duplicate');
  // The batch helper resolves its rows with one index, as it always did: the loader hands it rows already read.
  ({ entity, rows: written } = rows());
  assert.deepEqual(contract.resolveSampleRecords(entity, written, {}).map((r) => r.contoso_state), [100000000, 'New']);
});

test('a row whose resolution fails is kept as written, and the next row resolves: in both validators', () => {
  // The table's columns throw once, the first time a row's resolution reads them; every other read answers them.
  const make = () => {
    let thrown = 0;
    const columns = [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] }];
    const entity = stateTable(undefined, { alternateKeys: [{ schemaName: 'contoso_statekey', displayName: 'State', columns: ['contoso_state'] }] });
    Object.defineProperty(entity, 'columns', {
      enumerable: true,
      get() {
        if (thrown === 0 && /\bat (?:resolveSampleRecords|sampleRecordResolver) /.test(new Error().stack)) { thrown += 1; throw new Error('not now'); }
        return columns;
      },
    });
    const spec = stateSpec(entity, [{ contoso_state: 'Closed' }, { contoso_state: 100000001 }, { contoso_state: 'Open' }, { contoso_state: 100000000 }]);
    return { spec, thrown: () => thrown };
  };
  // Row 0 kept as written ('Closed', not the 100000001 of row 1); rows 1-3 resolved, so 'Open' is row 3's 100000000.
  const finding = "sampleData['contoso_ticket']: duplicate contoso_state value '100000000' in rows 2 and 3 (the same option as 'Open'). contoso_state is an "
    + 'alternate key, so Dataverse refuses a second row with the same value. Make contoso_state unique across the sample rows.';
  for (const [name, validate] of VALIDATORS) {
    const { spec, thrown } = make();
    const r = validate(spec, {}, hostFacts);
    assert.deepEqual([r.errors, r.warnings, thrown()], [[finding], [], 1], name);
  }
});

test('nothing is kept between calls: a spec changed between two validations is judged as it is at the second', () => {
  for (const [name, validate] of VALIDATORS) {
    const spec = CHOICE_TABLE([{ contoso_name: 'A', contoso_state: 'Open', contoso_tags: 'Red' }, { contoso_name: 'B', contoso_state: 'Closed', contoso_tags: 'Blue,Green' }]);
    assert.deepEqual(validate(spec, {}, hostFacts).errors, [], name);
    spec.entities[0].columns[0].options = ['Opened', 'Closed'];
    spec.entities[0].columns[1].type = 'Choice';
    assert.deepEqual(validate(spec, {}, hostFacts).errors, [
      "sampleData['contoso_ticket']: value 'Open' for choice column 'contoso_state' is not a declared option label",
      "sampleData['contoso_ticket']: value 'Blue,Green' for choice column 'contoso_tags' is not a declared option label",
    ], name);
  }
});

// The apply through the command's real main(), its socket answered by `request`, which records every request it is handed. An apply
// proves the sign-in (replaced here) and reads the organization's base language before it validates the spec, as it does for every
// finding; that one read is answered, and anything else is not modelled.
const LANGUAGE_READ = `GET ${ENV}/api/data/v9.2/organizations?$select=languagecode&$top=1`;
async function apply(s) {
  const dir = makeTempDir('sample-row-keys-');
  const specPath = path.join(dir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(s));
  const sent = [];
  const result = await runEntry('build-model-app.js', {
    argv: ['--env', ENV, '--spec', `@${specPath}`, '--apply', '--non-interactive', '--sample-data'],
    request: async (req) => {
      const line = `${req.method} ${req.url}`;
      sent.push(line);
      if (line === LANGUAGE_READ) return { statusCode: 200, body: { value: [{ languagecode: 1033 }] } };
      return { statusCode: 503, body: { error: { code: '0x80040216', message: 'not modelled' } } };
    },
    // The language read goes through the entry's dataverseRequest, which asks the Azure CLI for its token unless it is handed one:
    // hand it the fake token, so the read reaches `request` and no az is started.
    auth: {
      preflightAuth: async () => ({ ok: true }),
      dataverseRequest: (url, method, apiPath, body, options = {}) => realAuth.dataverseRequest(url, method, apiPath, body, { ...options, getToken: () => TOKEN }),
    },
  });
  return { ...result, sent };
}

test('the apply refuses each kind before it writes anything: the language read is all it sends', async () => {
  // Control: a keyed spec through the same harness goes on past validation to the environment.
  const keyed = await apply(ACCEPTED[0][1]);
  assert.ok(keyed.sent.length > 1 && keyed.sent[0] === LANGUAGE_READ, `a keyed spec is sent on: ${JSON.stringify(keyed.sent)}`);
  for (const [what, s, finding] of ONE_OF_EACH) {
    const r = await apply(s);
    assert.equal(r.exitCode, 1, `${what}: ${r.stderr}`);
    assert.deepEqual(r.payload, { ok: false, errors: [finding] }, what);
    assert.deepEqual(r.sent, [LANGUAGE_READ], `${what}: nothing but the language read was sent`);
  }
});

test('provision-entities refuses the same rows when it seeds sample data, before anything is called, and does not check them when it does not', async () => {
  for (const [what, s, finding] of REPEATED) {
    const input = { solution: s.solution, entities: s.entities, relationships: s.relationships, sampleData: s.sampleData };
    for (const apply of [false, true]) {
      const d = watchedDeps();
      const result = await provisionEntities(input, { apply, sampleData: true }, { sdk: d.sdk, provision: d.provision });
      assert.deepEqual([result.ok, result.errors], [false, [finding]], `${what} (apply: ${apply})`);
      assert.deepEqual(d.touched, [], `${what} (apply: ${apply}): nothing was called`);
    }
    assert.deepEqual(validateProvisionInput(input).errors.filter((e) => e.startsWith('sampleData[')), [], `${what}: not checked without sample data`);
  }
});

test('the verify command accepts a spec with keyless rows and prints the finding as a warning', () => {
  const dir = makeTempDir('sample-row-keys-verify-');
  const run = (s) => {
    const specPath = path.join(dir, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(s));
    return spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-verify-preload.js'), path.join(PLUGIN_ROOT, 'scripts', 'verify-model-app.js'),
      '--env', ENV, '--spec', `@${specPath}`], {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', FAKE_VERIFY: JSON.stringify({ result: { ok: true, checks: [], missing: [], unverified: [] } }) },
    });
  };
  const [, nameless, finding] = REFUSED[0];
  const r = run(nameless);
  assert.ifError(r.error);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(JSON.parse(r.stdout).warnings, [finding]);
  assert.ok(r.stderr.includes(`WARNING: ${finding}\n`), r.stderr);
  // An exact repeat was refused before this rule, by verification too, and still is.
  const [, repeated, older] = REFUSED.find(([what]) => what === 'a repeated primary name');
  const refused = run(repeated);
  assert.equal(refused.status, 1, `${refused.stdout}${refused.stderr}`);
  assert.deepEqual(JSON.parse(refused.stdout).errors, [older]);
  // A pair that differs only by case does not hide a later exact repeat: the repeat is found first, and verification fails on it.
  const [, hidden, repeat] = REFUSED.find(([what]) => what === 'an exact repeat after a pair that differs only by case');
  const caught = run(hidden);
  assert.equal(caught.status, 1, `${caught.stdout}${caught.stderr}`);
  assert.deepEqual(JSON.parse(caught.stdout).errors, [repeat]);
});

// ---- Key column types --------------------------------------------------------------------------------------------------------------
// The SDK writes every lookup value as quoted text (`contoso_k eq '5'`), and Dataverse answers a quoted value compared with a column of
// any other type 400 ('A binary operator with incompatible types was detected'): on the base, a spec whose key was on such a column
// stopped at its sample-data phase on every build. Multi-line text cannot be a key at all. So only a text column's key is a key, and a
// table with another is decided by its primary name, as a table without that key is.
const KEY_TYPES = [
  ['Integer', { type: 'Integer' }, [5, 6]],
  ['BigInt', { type: 'BigInt' }, [5, 6]],
  ['Decimal', { type: 'Decimal' }, [1.5, 2.5]],
  ['Double', { type: 'Double' }, [1.5, 2.5]],
  ['Money', { type: 'Money' }, [10, 20]],
  ['Boolean', { type: 'Boolean' }, [true, false]],
  ['DateTime', { type: 'DateTime' }, ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z']],
  ['Choice', { type: 'Choice', options: ['Open', 'Closed'] }, ['Open', 'Closed']],
  ['Memo', { type: 'Memo', maxLength: 2000 }, ['m1', 'm2']],
];
const typedKey = (column, values, named) => spec(values.map((v, i) => ({ ...(named ? { contoso_name: `T${i}` } : {}), contoso_k: v })), {
  columns: [{ schemaName: 'contoso_k', displayName: 'K', ...column }], ...key('contoso_k'),
});
// The option value a label of the Choice key resolves to, as the writer resolves it.
const optionValue = (label) => {
  const s = typedKey({ type: 'Choice', options: ['Open', 'Closed'] }, [label], false);
  return resolveSampleRecords(s.entities[1], s.sampleData.contoso_ticket, s)[0].contoso_k;
};

test('an alternate key on a column that is not text is not a key: the rows are found by their names, and without names they have no key', () => {
  for (const [type, column, values] of KEY_TYPES) {
    const named = typedKey(column, values, true);
    assert.deepEqual(validateAppSpec(named, { profile: 'deploy' }).errors, [], type);
    assert.deepEqual(writerFinding(named), { matchOn: 'contoso_name' }, type);
    const nameless = typedKey(column, values, false);
    assert.deepEqual(validateAppSpec(nameless, { profile: 'deploy' }).warnings, [unkeyed(0, { unusable: true })], type);
    assert.deepEqual(writerFinding(nameless), { matchOn: undefined }, type);
  }
  // A text key is a key, and so is an auto-numbered text column's.
  assert.deepEqual(writerFinding(typedKey({ type: 'Text', maxLength: 50 }, ['k1', 'k2'], false)), { matchOn: 'contoso_k' });
  assert.deepEqual(writerFinding(typedKey({ type: 'AutoNumber', autoNumberFormat: 'K-{SEQNUM:4}' }, ['K-0001', 'K-0002'], false)), { matchOn: 'contoso_k' });
});

test('a relationship that is not an object gets the same finding whether or not the rows are to be seeded, and does not throw', () => {
  const s = spec([{ contoso_name: 'A' }, { contoso_name: 'B' }]);
  s.relationships = [null];
  const input = { solution: s.solution, entities: s.entities, relationships: s.relationships, sampleData: s.sampleData };
  const without = validateProvisionInput(input, {}).errors;
  assert.ok(without.length > 0, 'the null relationship is a finding');
  assert.deepEqual(validateProvisionInput(input, { sampleData: true }).errors, without);
  const unseeded = { ...s };
  delete unseeded.sampleData;
  assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, validateAppSpec(unseeded, { profile: 'deploy' }).errors);
});

// ---- One rule: the request policy and the auto-number lint ask the same function --------------------------------------------------
const PROFILES = require(path.join(PLUGIN_ROOT, 'engine', 'profiles', 'index.js'));
const { decideRequest } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'request-policy.js'));
const { lintAppSpec } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'spec-lint.js'));
const withRules = (rules) => ({ ...PROFILES.local, rules: { ...PROFILES.local.rules, ...rules } });
const policyCodes = (profile, s) => (decideRequest(profile, { operation: 'app.build', spec: s }).refusals || []).map((r) => r.code);

test('the request policy\'s keyed rule refuses every table whose rows have no key, or a key with a problem', () => {
  const keyed = withRules({ sampleDataKeyed: 'on' });
  const cases = [...REFUSED, ...ACCEPTED, ...KEY_TYPES.map(([type, column, values]) => [`a ${type} key and no names`, typedKey(column, values, false)]),
    // Named rows, and a Choice key given once as a label and once as its option value: one value once resolved, as the writer reads it.
    ['a Choice key repeated as a label and its option value', typedKey({ type: 'Choice', options: ['Open', 'Closed'] }, ['Open', optionValue('Open')], true)]];
  for (const [what, s] of cases) {
    const finding = writerFinding(s);
    assert.deepEqual(policyCodes(keyed, s), finding.matchOn === undefined ? ['HOSTED_SAMPLE_DATA_UNKEYED'] : [], what);
  }
  assert.ok(writerFinding(cases[cases.length - 1][1]).refused, 'the resolved repeat is refused by the writer');
});

test('the request policy bounds the lookup the rows are found by: the key the rule chose, not a whole-number key it cannot use', () => {
  const bounded = withRules({ sampleDataBounded: 'on' });
  // 120 long names: the lookup by name is longer than Dataverse accepts; one by the whole-number key would be short, but is never sent.
  const rows = Array.from({ length: 120 }, (_, i) => ({ contoso_name: `${'x'.repeat(200)} ${i}`, contoso_count: i }));
  assert.deepEqual(policyCodes(bounded, spec(rows, key('contoso_count'))), ['HOSTED_SAMPLE_DATA_TOO_LARGE']);
  assert.deepEqual(policyCodes(bounded, spec(rows)), ['HOSTED_SAMPLE_DATA_TOO_LARGE']);
  // An undeclared key may turn out to be the one the rows are looked up by, so its lookup is bounded as well as the names'.
  const undeclared = rows.map((r, i) => ({ contoso_name: `n${i}`, contoso_ref: r.contoso_name }));
  assert.deepEqual(policyCodes(bounded, spec(undeclared, key('contoso_ref'))), ['HOSTED_SAMPLE_DATA_TOO_LARGE']);
  assert.deepEqual(policyCodes(bounded, spec(undeclared)), []);
});

test('the auto-number lint says a build adds rows with no key only to an empty table, and is silent when the rows have one', () => {
  const numbered = (rows, ticket = {}) => spec(rows, { primaryAttribute: { schemaName: 'contoso_name', displayName: 'Number', autoNumberFormat: 'T-{SEQNUM:5}' }, ...ticket });
  const warned = lintAppSpec(numbered([{ contoso_count: 1 }, { contoso_count: 2 }])).warnings.filter((w) => /auto-numbered/.test(w));
  assert.deepEqual(warned, ["sampleData['contoso_ticket']: contoso_ticket's primary column is auto-numbered, so its 2 sample row(s) carry no name a re-run could find them by, "
    + 'and no single-column text alternate key every row fills: a build adds them only while the table is empty, and leaves them out once it has rows. Declare a single-column alternate key on a text column '
    + '(a natural key) and give every row a unique value in it. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time.']);
  assert.deepEqual(lintAppSpec(numbered([{ contoso_code: 'A' }, { contoso_code: 'B' }], key('contoso_code'))).warnings.filter((w) => /auto-numbered/.test(w)), []);
  // A key the build may find the rows by, once it reads the undeclared column's type: validation says so, and the lint does not say otherwise.
  assert.deepEqual(lintAppSpec(numbered([{ contoso_ref: 'A' }, { contoso_ref: 'B' }], key('contoso_ref'))).warnings.filter((w) => /auto-numbered/.test(w)), []);
  // A whole-number key is no key to the rule, so it is none to the lint either.
  assert.equal(lintAppSpec(numbered([{ contoso_count: 1 }, { contoso_count: 2 }], key('contoso_count'))).warnings.filter((w) => /auto-numbered/.test(w)).length, 1);
});

// ---- Recorded runs over the real SDK -----------------------------------------------------------------------------------------------
// Two builds of a spec against the fake environment, through the vendored SDK: every request on the ticket table is recorded. A quoted
// value compared with a column that is not text is answered as Dataverse answers it, 400. `reanswer(rows)` rewrites the second build's
// lookup answer, as an environment that stored or compares a value differently from the fake would answer.
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
async function twoBuilds(s, { nonText = [], reanswer = null } = {}) {
  const org = createLifecycleOrg();
  const builds = [];
  let log = null;
  const request = async (req) => {
    const u = new URL(req.url);
    const p = decodeURIComponent(u.pathname + u.search);
    if (/\/contoso_tickets(\?|\/|$)/.test(p)) {
      const line = `${req.method} ${p.replace(/^.*\/api\/data\/v9\.\d/, '')}`;
      log.push(line);
      if (req.method === 'GET' && nonText.some((c) => p.includes(`${c} eq '`))) {
        return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060888', message: "A binary operator with incompatible types was detected. Found operand types 'Edm.Int32' and 'Edm.String' for operator kind 'Equal'." } }) };
      }
      if (req.method === 'GET' && reanswer && builds.length === 1) {
        const res = await org.request(req);
        const body = JSON.parse(typeof res.body === 'string' ? res.body : JSON.stringify(res.body));
        body.value = reanswer(body.value);
        return { ...res, body: JSON.stringify(body) };
      }
    }
    return org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('sample-row-keys-run-'));
  for (let run = 0; run < 2; run++) {
    log = [];
    let outcome;
    try { outcome = await harness.build(s, { verify: false }); } catch (e) { outcome = { thrown: e.message }; }
    builds.push({ log, ok: !outcome.thrown && !(outcome.result && outcome.result.ok === false), outcome });
  }
  return { builds, rows: org.find('contoso_tickets', () => true) };
}
const isLookup = (line) => line.startsWith('GET ') && line.includes('$filter=');
const isCreate = (line) => line.startsWith('POST ') && /CreateMultiple|\/contoso_tickets$/.test(line);

test('recorded: a key column written in another case — the rows are looked up by name before every create, and a re-run creates none', { timeout: 120000 }, async () => {
  const s = spec([{ contoso_name: 'N1', Contoso_Code: 'A' }, { contoso_name: 'N2', Contoso_Code: 'B' }], key('contoso_code'));
  const { builds } = await twoBuilds(s);
  for (const [i, b] of builds.entries()) {
    assert.ok(b.ok, `build ${i + 1}: ${JSON.stringify(b.outcome).slice(0, 600)}`);
    const firstCreate = b.log.findIndex(isCreate);
    if (firstCreate >= 0) assert.ok(b.log.slice(0, firstCreate).some((l) => isLookup(l) && l.includes("contoso_name eq 'N1'")), `build ${i + 1}: ${b.log.join('\n')}`);
  }
  assert.ok(builds[0].log.some(isCreate), builds[0].log.join('\n'));
  assert.deepEqual(builds[1].log.filter(isCreate), [], builds[1].log.join('\n'));
});

test('recorded: a whole-number or Choice key with names — looked up by name, built and re-run with no 400', { timeout: 240000 }, async () => {
  for (const [type, column, values] of KEY_TYPES.filter(([t]) => t === 'Integer' || t === 'Choice')) {
    const { builds, rows } = await twoBuilds(typedKey(column, values, true), { nonText: ['contoso_k'] });
    for (const [i, b] of builds.entries()) {
      assert.ok(b.ok, `${type} build ${i + 1}: ${JSON.stringify(b.outcome).slice(0, 600)}`);
      assert.ok(b.log.some((l) => isLookup(l) && l.includes("contoso_name eq 'T0'")), `${type} build ${i + 1}: ${b.log.join('\n')}`);
    }
    assert.deepEqual(builds[1].log.filter(isCreate), [], `${type}: the re-run creates nothing`);
    assert.equal(rows.length, 2, type);
  }
});

test('recorded: a re-run takes a returned row that is the same under the fold as the sample row, and creates nothing', { timeout: 240000 }, async () => {
  const cases = [
    // [what, the authored name, what the environment answers on the re-run]
    ['an accent the collation ignores', 'Café', 'Cafe'],
    ['a trailing space the environment trimmed on save', 'Alpha ', 'Alpha'],
    ['a trailing space the environment kept', 'Alpha ', 'Alpha '],
    ['a leading space the environment kept', ' Alpha', ' Alpha'],
  ];
  for (const [what, authored, answered] of cases) {
    const { builds, rows } = await twoBuilds(spec([{ contoso_name: authored }]), { reanswer: (value) => value.map((r) => ({ ...r, contoso_name: answered })) });
    assert.ok(builds.every((b) => b.ok), `${what}: ${JSON.stringify(builds.map((b) => b.outcome)).slice(0, 600)}`);
    assert.ok(builds[1].log.some(isLookup), `${what}: ${builds[1].log.join('\n')}`);
    assert.deepEqual(builds[1].log.filter(isCreate), [], `${what}: ${builds[1].log.join('\n')}`);
    assert.equal(rows.length, 1, what);
  }
});

// ---- Which returned row a sample row is -------------------------------------------------------------------------------------------
// The sample-data phase over the REAL vendored SDK, its lookup answered with `pages` (a page per answer, linked by @odata.nextLink), one
// ticket row authored `authored`. Answers the ids recorded, or the refusal, and every request sent.
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { provisionSampleData, makeRunner, refuseUnmatchableSampleRows } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'entity-provision.js'));
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ticketOnly = (rows) => {
  const s = spec(rows);
  return { ...s, entities: [s.entities[1]], relationships: [], sampleData: { contoso_ticket: rows } };
};
const TICKET_MODEL = { entities: { contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' } }, statusReasonValues: new Map() };
async function seedOver(pages, authored = 'Cafe') {
  const sent = [];
  const page = (i) => ({ status: 200, headers: {}, body: { value: pages[i] || [], ...(i + 1 < pages.length ? { '@odata.nextLink': `${ENV}/api/data/v9.2/contoso_tickets?page=${i + 1}` } : {}) } });
  const httpClient = {
    get: async (url) => {
      sent.push(`GET ${decodeURIComponent(url)}`);
      if (/EntityDefinitions/.test(url)) return { status: 200, headers: {}, body: { EntitySetName: 'contoso_tickets', PrimaryIdAttribute: 'contoso_ticketid' } };
      return page(Number((/page=(\d+)/.exec(url) || [0, 0])[1]));
    },
    post: async (url, body) => {
      sent.push(`POST ${url}`);
      return { status: 200, headers: {}, body: { Ids: (body.Targets || []).map((_, i) => ID(900 + i)) } };
    },
    patch: async () => ({ status: 204, headers: {}, body: {} }),
    delete: async () => ({ status: 204, headers: {}, body: {} }),
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('sample-row-keys-ws-')), instanceUrl: ENV, httpClient });
  await sdk.initWorkspace();
  try {
    const out = await provisionSampleData({ sdk, provision: {}, runner: makeRunner({ emit: () => {}, total: 1 }), spec: ticketOnly([{ contoso_name: authored }]), dataModel: TICKET_MODEL, writeStderr: () => {} });
    return { ids: out.records.contoso_ticket, sent };
  } catch (err) {
    return { refused: err.message, code: err.code, sent };
  }
}
const named = (name, n) => ({ contoso_name: name, contoso_ticketid: ID(n) });
const ambiguous = (candidates) => "sample-data failed: sampleData['contoso_ticket'][0]: a re-run looks this row up by contoso_name 'Cafe', and the environment holds "
  + `${candidates.length} rows it could be: ${candidates.map(([v, n]) => `'${v}' (${ID(n)})`).join(', ')}. Which one is this row cannot be decided `
  + `(${FOLD}, and none is spelt exactly as the row, or more than one is), so the build stopped without creating or reusing it. `
  + 'Delete or rename the extra rows in the environment, or give this row the exact contoso_name of the row it is.';

test('a re-run takes the row spelt exactly as the sample row, else the one row the fold finds; it refuses rows it cannot tell apart, and never decides by order', async () => {
  const cases = [
    // [what, the lookup's pages, the id recorded or the candidates of the refusal]
    ['an exact match before a folded one', [[named('Cafe', 1), named('Café', 2)]], ID(1)],
    ['an exact match after a folded one', [[named('Café', 2), named('Cafe', 1)]], ID(1)],
    ['an exact match on the first page, a folded one on the next', [[named('Cafe', 1)], [named('Café', 2)]], ID(1)],
    ['a folded match on the first page, the exact one on the next', [[named('Café', 2)], [named('Cafe', 1)]], ID(1)],
    // The SDK's own match ignores case: as on the base, a row that differs only by case is taken before one that differs by accents.
    ['a match in case only beside one in accents', [[named('Café', 2), named('CAFE', 1)]], ID(1)],
    ['a match in case only after one in accents', [[named('CAFE', 1), named('Café', 2)]], ID(1)],
    ['one folded match', [[named('Café', 2)]], ID(2)],
    ['one row, answered on two pages', [[named('Café', 2)], [named('Café', 2)]], ID(2)],
    ['two folded matches', [[named('Café', 2), named('CAFÉ', 3)]], [['Café', 2], ['CAFÉ', 3]]],
    ['two folded matches, the other order', [[named('CAFÉ', 3), named('Café', 2)]], [['CAFÉ', 3], ['Café', 2]]],
    ['two folded matches on two pages', [[named('Café', 2)], [named('CAFÉ', 3)]], [['Café', 2], ['CAFÉ', 3]]],
    ['two exact matches', [[named('Cafe', 1), named('Cafe', 3)]], [['Cafe', 1], ['Cafe', 3]]],
  ];
  for (const [what, pages, expected] of cases) {
    const r = await seedOver(pages);
    assert.deepEqual(r.sent.filter((l) => l.startsWith('POST ')), [], `${what}: nothing is created`);
    if (typeof expected === 'string') assert.deepEqual([r.ids, r.refused], [[expected], undefined], what);
    else assert.deepEqual([r.refused, r.code], [ambiguous(expected), 'SAMPLE_DATA_MATCH_AMBIGUOUS'], what);
  }
  // Nothing returned: the row is created, once.
  const fresh = await seedOver([[]]);
  assert.deepEqual([fresh.ids, fresh.sent.filter((l) => l.startsWith('POST ')).length], [[ID(900)], 1]);
});

// ---- The returned-row match is part of the seeding path -----------------------------------------------------------------------------
const NO_VIEW = "sample-data failed: the SDK this build seeds sample rows through cannot be read through a view (withTransport), so a re-run could not match the rows "
  + 'the environment returns to the sample rows. No sample row was written. Use the SDK bundle this plugin ships.';
test('the sample-data phase refuses an SDK it cannot read the lookup through, before any sample row is written', async () => {
  const doubles = [
    ['an SDK without withTransport', {}],
    ['a withTransport that throws', { withTransport() { throw new Error('no view'); } }],
    ['a withTransport that answers no SDK', { withTransport: () => null }],
  ];
  for (const [what, extra] of doubles) {
    let seeds = 0;
    const steps = [];
    const sdk = { async seedRecordGraph() { seeds += 1; return { createdIds: { contoso_ticket: [ID(1)] } }; }, ...extra };
    const runner = makeRunner({ emit: (e) => steps.push(e), total: 1 });
    await assert.rejects(
      provisionSampleData({ sdk, provision: {}, runner, spec: ticketOnly([{ contoso_name: 'A' }]), dataModel: TICKET_MODEL, writeStderr: () => {} }),
      (err) => { assert.deepEqual([err.message, err.code, err.phase], [NO_VIEW, 'SAMPLE_DATA_VIEW_UNAVAILABLE', 'sample-data'], what); return true; },
    );
    assert.deepEqual([seeds, steps], [0, []], `${what}: no step started, nothing seeded`);
  }
});

test('every SDK a shipped route seeds through makes the view: the Node host, the engine\'s own factory (the memory and hosted routes), and the pcf bundle', () => {
  const { createMakerSdkFactory } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'sdk-facade.js'));
  const parseUrl = (text) => new URL(text);
  const makers = [
    ['the Node host (scripts/host/sdk-bundle.js)', createMakerSdk],
    ['the engine factory over the model-apps bundle', createMakerSdkFactory(require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs')), { parseUrl })],
    ['the engine factory over the pcf bundle', createMakerSdkFactory(require(path.join(PLUGIN_ROOT, '..', 'pcf', 'scripts', 'vendor', 'cds-maker-sdk.core.cjs')), { parseUrl })],
  ];
  const httpClient = { get: async () => ({}), post: async () => ({}), patch: async () => ({}), delete: async () => ({}), put: async () => ({}) };
  for (const [what, make] of makers) {
    const sdk = make({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('sample-row-keys-host-')), instanceUrl: ENV, httpClient });
    let wrapped = 0;
    const view = sdk.withTransport((t) => { wrapped += 1; return t; });
    assert.ok(wrapped > 0 && typeof view.seedRecordGraph === 'function', what);
  }
});

// ---- A key column the spec does not declare ---------------------------------------------------------------------------------------
// An existing table's column the spec does not declare has a type the gate cannot know: it is not taken for text (a whole-number key
// was looked up as `numberofemployees eq '3'`, which Dataverse answers 400). Its key is not a candidate; the primary name decides.
const accountSpec = (rows) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Accounts' },
  entities: [{ schemaName: 'account', existing: true, displayName: 'Account', pluralName: 'Accounts', primaryAttribute: { schemaName: 'name', displayName: 'Account Name' },
    columns: [], alternateKeys: [{ schemaName: 'contoso_employeeskey', displayName: 'Employees', columns: ['numberofemployees'] }] }],
  relationships: [],
  sampleData: { account: rows },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'account', title: 'Accounts' }] }] }] },
});
test('an alternate key on a column the spec does not declare is no key: the rows are found by their names, and without names they have no key', () => {
  const groupOf = (s) => {
    try { return { matchOn: buildSeedGroup({ spec: s, e: s.entities[0], records: s.sampleData.account, statusReasonValues: new Map() }).matchOn }; } catch (err) { return { refused: err.message }; }
  };
  const withNames = accountSpec([{ name: 'Alpha', numberofemployees: 3 }, { name: 'Beta', numberofemployees: 4 }]);
  assert.deepEqual(validateAppSpec(withNames, { profile: 'deploy' }).errors, []);
  assert.deepEqual(groupOf(withNames), { matchOn: 'name' });
  const nameless = accountSpec([{ numberofemployees: 3 }, { numberofemployees: 4 }]);
  const finding = "sampleData['account'][0]: this row has no name value, so a later build cannot find account's sample rows by name. Its alternate key on numberofemployees tells the rows apart, but the spec "
    + 'does not declare numberofemployees, so its type is not known: a build reads the type, and finds the rows by numberofemployees if it is a text column. Otherwise a build adds these rows only while the '
    + "table is empty. Declare numberofemployees among account's columns, with its type: a text column's key finds the rows. Or give every row a unique name. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time.";
  assert.deepEqual(validateAppSpec(nameless, { profile: 'deploy' }).warnings, [finding]);
  assert.deepEqual(groupOf(nameless), { matchOn: undefined });
  // Two of its values that are one to Dataverse are refused: were the column a text one, the second row would be, partway through the build.
  assert.match(validateAppSpec(accountSpec([{ numberofemployees: 'a' }, { numberofemployees: 'A' }]), { profile: 'deploy' }).errors.join(), /^sampleData\['account'\]\[1\]: numberofemployees value 'A' and row 0's 'a' are one value to Dataverse/);
  // Declared as text, the same key is a key.
  const declared = accountSpec([{ numberofemployees: '3' }, { numberofemployees: '4' }]);
  declared.entities[0].columns = [{ schemaName: 'numberofemployees', displayName: 'Employees', type: 'Text', maxLength: 10 }];
  assert.deepEqual(groupOf(declared), { matchOn: 'numberofemployees' });
});

// ---- Names that repeat beside a key that tells the rows apart ----------------------------------------------------------------------
// 2.30.0 found such rows by that key, whatever its type and declared or not. It cannot be the key here (its column is not text, or its type
// is not known), but it says that the rows are different rows, so repeated names are no reason to stop: the rows are taken as rows without a
// key, and the finding says which column to declare, or what else to do.
test('names that repeat do not stop a build when a key on an undeclared column, or on one that is not text, tells the rows apart', () => {
  const pair = "sampleData['account'][1]: name value 'Alpha' and row 0's 'Alpha' are the same, so a later build cannot find account's sample rows by name.";
  const undeclared = `${pair} Its alternate key on numberofemployees tells the rows apart, but the spec does not declare numberofemployees, so its type is not known: a build reads the type, and finds `
    + 'the rows by numberofemployees if it is a text column. Otherwise a build adds these rows only while the table is empty. Declare numberofemployees among account\'s columns, with its type: a text '
    + "column's key finds the rows. Or give every row a unique name. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time.";
  const whole = `${pair} Its alternate key on numberofemployees tells the rows apart, but numberofemployees is not a text column (Integer), so no row can be found by it. A build adds these rows `
    + 'only while the table is empty. Give every row a unique name, or declare a single-column alternate key on a text column and give every row a unique value in it. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time.';
  const rows = [{ name: 'Alpha', numberofemployees: 3 }, { name: 'Alpha', numberofemployees: 4 }];
  const integer = accountSpec(rows);
  integer.entities[0].columns = [{ schemaName: 'numberofemployees', displayName: 'Employees', type: 'Integer' }];
  for (const [s, finding] of [[accountSpec(rows), undeclared], [integer, whole]]) {
    for (const options of [{ profile: 'design' }, { profile: 'plan' }, { profile: 'deploy' }, { profile: 'structural' }, { profile: 'deploy', sampleDataKeys: 'warn' }]) {
      const result = validateAppSpec(s, options);
      assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], [finding]], JSON.stringify(options));
    }
    assert.doesNotThrow(() => refuseUnmatchableSampleRows(s));
  }
  // Names that are one only to the collation are the same case.
  assert.equal(validateAppSpec(accountSpec([rows[0], { ...rows[1], name: 'alpha ' }]), { profile: 'deploy' }).ok, true);
});

test('repeated names stay refused when no key tells the rows apart, and the finding names what stops the key', () => {
  const one = (rows, columns = []) => {
    const s = accountSpec(rows);
    s.entities[0].columns = columns;
    const { errors } = validateAppSpec(s, { profile: 'deploy' });
    assert.equal(errors.length, 1);
    return errors[0];
  };
  const name = "sampleData['account']: duplicate name value 'Alpha' in rows 0 and 1.";
  assert.ok(one([{ name: 'Alpha' }, { name: 'Alpha' }]).startsWith(name), 'the key is in no row');
  assert.ok(one([{ name: 'Alpha', numberofemployees: 3 }, { name: 'Alpha' }]).startsWith(name), 'the key misses a row');
  // Two values that are one to the collation: a text column refuses the second row, and the spec does not say what the column is.
  assert.match(one([{ name: 'Alpha', numberofemployees: 'a' }, { name: 'Alpha', numberofemployees: 'A' }]), /\[1\]: numberofemployees value 'A' and row 0's 'a' are one value to Dataverse .* numberofemployees is an alternate key, so Dataverse refuses the second row\./);
  // The key's column written in another case is not read (and Dataverse knows no such column).
  assert.match(one([{ name: 'Alpha', NumberOfEmployees: 3 }, { name: 'Alpha', NumberOfEmployees: 4 }]), /duplicate name value 'Alpha' in rows 0 and 1\..* because a row writes the column as 'NumberOfEmployees': .* so write it numberofemployees\.$/);
  // Another declared key that repeats is refused whatever tells the rows apart: Dataverse refuses the second row partway.
  const two = accountSpec([{ name: 'Alpha', numberofemployees: 3, contoso_code: 's' }, { name: 'Alpha', numberofemployees: 4, contoso_code: 's' }]);
  two.entities[0].alternateKeys.push({ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] });
  assert.deepEqual(validateAppSpec(two, { profile: 'deploy' }).errors, ["sampleData['account']: duplicate contoso_code value 's' in rows 0 and 1. contoso_code is an alternate key, so Dataverse refuses "
    + 'a second row with the same value. Make contoso_code unique across the sample rows.']);
});

// ---- An exact repeat in a declared key is never downgraded -------------------------------------------------------------------------
test('rows with no key whose Choice key repeats one option (a label and its value) are an error everywhere, verification too', () => {
  const s = typedKey({ type: 'Choice', options: ['Open', 'Closed'] }, ['Open', optionValue('Open')], false);
  const finding = `${DUP} contoso_k value '${optionValue('Open')}' in rows 0 and 1 (the same option as 'Open'). contoso_k is an alternate key, so Dataverse refuses a `
    + 'second row with the same value. Make contoso_k unique across the sample rows.';
  for (const options of [{ profile: 'deploy' }, { profile: 'deploy', sampleDataKeys: 'warn' }, { profile: 'structural' }]) {
    const result = validateAppSpec(s, options);
    assert.deepEqual([result.ok, result.errors, result.warnings], [false, [finding], []], JSON.stringify(options));
  }
  // The writer refuses it before any step, in the same words (its check holds the rows as written, so it names both spellings).
  assert.throws(() => refuseUnmatchableSampleRows(s), (err) => err.message === `sample-data failed: ${finding}`);
});