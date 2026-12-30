'use strict'; // @test area=build layer=entry kind=behaviour
// A sample row that holds a value its column cannot take (engine/contract/sample-row-values.js) is named - table, row and column - before
// anything is written. Dataverse refused such a row only once the tables and the rows ahead of it were there. Every place that judges a
// spec asks the one rule: where the run adds the rows it refuses them; where it judges the spec without adding them it warns; and the
// commands that only read a deployed app's spec say nothing, as before. A value the service may still accept is sent as it was.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { appFolder, command, settle } = require('../helpers/build-command-harness.js');

const at = (...rel) => path.join(PLUGIN_ROOT, ...rel);
const { validateAppSpec, facts } = require(at('scripts', 'host', 'app-spec.js'));
const { lintSpec } = require(at('scripts', 'lint-app-spec.js'));
const { validateProvisionInput } = require(at('engine', 'features', 'tables', 'provision-input.js'));
const { buildSeedGroup } = require(at('engine', 'features', 'tables', 'entity-provision.js'));
const { buildValidationOptions, PHASES } = require(at('engine', 'support', 'stages.js'));
const { unsupportedIn } = require(at('engine', 'contract', 'unsupported-items.js'));
const { standInSdk, environment } = require('../../../engine/tests/helpers/sample-data-op-vectors.js');
const operation = (id) => require(at('engine', 'operations', `${id}.js`));

const ID = '00000000-0000-4000-8000-000000000001';
const NOT_LOADED = 'Sample rows were not checked for loading. A full build that loads these rows would stop: ';
const NUMBERS = [['Integer', 'a whole number column'], ['BigInt', 'a big integer column'], ['Decimal', 'a decimal number column'], ['Double', 'a floating point number column'], ['Money', 'a money column']];
const table = (schemaName, displayName, columns) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns });
function specOf(tasks, { type = 'Integer', projects = [{ contoso_name: 'Apollo' }] } = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Tasks' },
    entities: [table('contoso_Project', 'Project', []), table('contoso_Task', 'Task', [{ schemaName: 'contoso_Effort', displayName: 'Effort', type }, { schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }])],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_Project', referencing: 'contoso_Task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } }],
    sampleData: { contoso_project: projects, contoso_task: tasks },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_Task', title: 'Tasks' }] }] }] },
  };
}
const named = (rows) => rows.map((r, i) => ({ contoso_name: `T${i}`, ...r }));

const copy = Object.assign((value) => structuredClone(value), { owned: (value) => value });
// An operation run up to the first call of a port: what it refused of the spec, and what it warned.
async function judgedBy(id, input) {
  const reached = new Error('went on past the check of the spec');
  const port = new Proxy({}, { get: () => () => { throw reached; } });
  const warnings = [];
  try {
    const answer = await operation(id).run({ input, facts, copy, ports: new Proxy({}, { get: () => port }), CODES: {}, warn: (w) => warnings.push(w),
      failure: (code, message, { details } = {}) => ({ errors: (details && details.errors) || [message] }) });
    return { errors: answer.errors || [], warnings: answer.warnings || warnings };
  } catch (err) { if (err !== reached) throw err; }
  return { errors: [], warnings };
}
// The sample-data operations over a stand-in SDK: how each ended, and what it sent.
async function dataOperations(spec) {
  const log = [];
  const refusedBy = async (id, ports) => { try { await operation(id).run({ input: { spec: { ...spec, sampleData: undefined } }, ports: { environment: ports } }); return null; } catch (err) { return err.message; } };
  const entities = Object.fromEntries(spec.entities.map((e) => [e.schemaName, { logicalName: e.schemaName.toLowerCase(), entitySetName: `${e.schemaName.toLowerCase()}s` }]));
  const dataModel = { entities, globalChoiceIds: {}, statusReasonValues: {}, columns: {}, relationships: [], lookupLabels: {} };
  const plan = await refusedBy('data-plan', { sampleRows: () => spec.sampleData });
  const add = await refusedBy('data-add', { sampleRows: () => spec.sampleData, emit: () => {}, line: () => {},
    withSampleRun: (work) => work({ origin: 'https://contoso.crm.dynamics.com', sdk: standInSdk(environment(), log), provision: {}, dataModel, seeded: null, records: {} }) });
  return { plan, add, log };
}

// Every place that judges a spec, held to one `finding` ([] when there is none). `rest` is what else each says of the spec: nothing here.
async function judgedEverywhere(spec, findings, what) {
  const adding = { errors: findings, warnings: [] };
  const notAdding = { errors: [], warnings: findings.map((f) => NOT_LOADED + f) };
  const said = ({ errors, warnings }) => ({ errors, warnings });
  for (const profile of ['design', 'plan', 'deploy']) {
    assert.deepEqual(said(validateAppSpec(spec, { profile })), adding, `${what}: ${profile}`);
    for (const [opts, expected] of [
      [{ sampleData: true }, adding], [{ sampleData: true, phases: PHASES }, adding], [{ sampleData: true, phases: ['sample-data'] }, adding],
      [{ sampleData: false }, notAdding], [{}, notAdding], [{ sampleData: true, phases: ['views', 'forms'] }, notAdding],
    ]) assert.deepEqual(said(validateAppSpec(spec, buildValidationOptions({ profile, ...opts }))), expected, `${what}: a build of ${JSON.stringify(opts)}`);
    // A --changed-only run that has not decided yet says nothing; it asks again once it knows that it adds the rows.
    assert.deepEqual(said(validateAppSpec(spec, buildValidationOptions({ profile, sampleData: true }, true))), { errors: [], warnings: [] }, `${what}: undecided`);
  }
  const lint = lintSpec(spec);
  assert.deepEqual(lint.warnings.filter((w) => w.includes('sampleData')), notAdding.warnings.map((w) => `schema: ${w}`), `${what}: lint`);
  assert.deepEqual(await judgedBy('spec-validate', { spec }), notAdding, `${what}: spec.validate`);
  assert.deepEqual((await judgedBy('data-plan-live', { spec })).errors, findings, `${what}: the hosted plan of the rows`);
  for (const [id, input] of [['app-verify'], ['app-teardown'], ['app-teardown-plan'], ['spec-render', { view: 'form' }]]) {
    const read = await judgedBy(id, { spec, ...input });
    assert.deepEqual([read.errors, read.warnings.filter((w) => w.includes('sampleData'))], [[], []], `${what}: ${id} only reads the spec`);
  }
  const { solution, entities, relationships, sampleData } = spec;
  const document = { solution, entities, relationships, sampleData };
  assert.deepEqual(validateProvisionInput(document, { sampleData: true }).errors, findings, `${what}: provision-entities`);
  assert.deepEqual(validateProvisionInput(document).errors, [], `${what}: provision-entities without the rows`);
  const ran = await dataOperations(spec);
  const stop = findings.length ? `sample-data failed: ${findings[0]}` : null;
  assert.deepEqual([ran.plan, ran.add], [stop, stop], `${what}: data.plan and data.add`);
  assert.equal(ran.log.length, findings.length ? 0 : 2, `${what}: ${ran.log}`);
}
const refusal = (row, column, what, said, advice, also = '') => `sampleData['contoso_task'][${row}]: ${column} is ${what}, ${said}. Dataverse would refuse the row partway through the run, after tables or other rows were written. ${advice}${also}`;
const WRITE_A_NUMBER = 'Write a number without quotes, or leave the column out of the row.';

test('text, or only spaces, in a number column is refused with its table, row and column wherever the rows are to be added, and said wherever they are not', async () => {
  for (const [type, what] of NUMBERS) {
    for (const [value, said] of [['lots', "and 'lots' is not a number"], ['12 pcs', "and '12 pcs' is not a number"], ['n/a', "and 'n/a' is not a number"], ['-', "and '-' is not a number"], ['   ', 'and its value here is only spaces'], ['\t', 'and its value here is only spaces']]) {
      const spec = specOf(named([{ contoso_effort: 3 }, { contoso_effort: value }]), { type });
      await judgedEverywhere(spec, [refusal(1, 'contoso_effort', `${what} (${type})`, said, WRITE_A_NUMBER)], `${type} ${JSON.stringify(value)}`);
    }
  }
});

// A build creates the first of two columns of one name and skips the other, so a spec that declares two types for one name does not say which column a value goes to.
test('a column declared with two types is not judged by either, and a build stores the value in the one it creates', { timeout: 120000 }, async () => {
  const twice = (columns, row, rel = []) => { const s = specOf(named([row])); s.entities[1].columns = columns.map(([schemaName, type]) => ({ schemaName, displayName: 'C', type })); s.relationships.push(...rel); return s; };
  const lookup = (schemaName) => ({ type: 'OneToMany', referenced: 'contoso_Project', referencing: 'contoso_Task', lookup: { schemaName, displayName: 'P' } });
  const text = { contoso_note: 'hello' };
  for (const [what, spec] of [
    ['text, then a number', twice([['contoso_note', 'Text'], ['contoso_Note', 'Integer']], text)],
    ['a number, then text', twice([['contoso_Note', 'Integer'], ['contoso_note', 'Text']], text)],
    ['no type, which is text, then a number', twice([['contoso_note', undefined], ['contoso_Note', 'Money']], text)],
    ['text, then a Customer', twice([['contoso_note', 'Text'], ['contoso_Note', 'Customer']], text)],
    ['text, then a lookup column', twice([['contoso_note', 'Text'], ['contoso_Note', 'Lookup']], text)],
    ['text, and the lookup of a relationship', twice([['contoso_note', 'Text']], text, [lookup('contoso_Note')])],
    ['the primary name, and the lookup of a relationship', twice([], {}, [lookup('contoso_Name')])],
    ['two number types', twice([['contoso_note', 'Double'], ['contoso_Note', 'Integer']], { contoso_note: '1.5' })],
  ]) assert.deepEqual(validateAppSpec(spec, { profile: 'deploy' }).errors.filter((e) => e.startsWith('sampleData')), [], what);
  // Declarations that agree are judged as one is.
  for (const spec of [twice([['contoso_note', 'Integer'], ['contoso_Note', 'Integer']], text), twice([['contoso_note', 'Lookup']], text, [lookup('contoso_Note')])]) assert.equal(validateAppSpec(spec, { profile: 'deploy' }).errors.filter((e) => e.startsWith('sampleData')).length, 1);
  // Two spellings of one lookup: which is its navigation property is not known, so null passes under each.
  const spelled = twice([['contoso_ParentId', 'Lookup']], { contoso_parentID: null, contoso_ParentId: null }, [lookup('contoso_parentID')]);
  assert.deepEqual(validateAppSpec(spelled, { profile: 'deploy' }).errors.filter((e) => e.startsWith('sampleData')), []);

  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const org = createLifecycleOrg();
  const built = await createLifecycleHarness(org, makeTempDir('two-types-')).build(twice([['contoso_note', 'Text'], ['contoso_Note', 'Integer']], text), { verify: false });
  assert.deepEqual([built.result.ok, org.find('contoso_tasks', () => true).map((row) => row.contoso_note)], [true, ['hello']], JSON.stringify(built.result.errors));
});

test('one finding a column names the first row and the others, in whatever case a row writes the column', () => {
  const spec = specOf(named([{ contoso_effort: 'a' }, { Contoso_Effort: 'b' }, { contoso_effort: 1 }, ...Array.from({ length: 11 }, () => ({ contoso_effort: ' ' }))]));
  assert.deepEqual(validateAppSpec(spec, { profile: 'deploy' }).errors,
    [refusal(0, 'contoso_effort', 'a whole number column (Integer)', "and 'a' is not a number", WRITE_A_NUMBER, ' The same goes for rows 1, 3, 4, 5, 6, 7, 8, 9, 10, 11 and 2 more.')]);
  // One row that writes the column twice, in two letter cases, is one row: it is not named again beside itself.
  const twice = (...rows) => validateAppSpec(specOf(named(rows)), { profile: 'deploy' }).errors.filter((e) => /is not a number/.test(e));
  const finding = (also) => refusal(0, 'contoso_effort', 'a whole number column (Integer)', "and 'a' is not a number", WRITE_A_NUMBER, also);
  assert.deepEqual(twice({ contoso_effort: 'a', Contoso_Effort: 'b' }), [finding('')]);
  assert.deepEqual(twice({ contoso_effort: 'a' }, { contoso_effort: 'b', Contoso_Effort: 'c' }), [finding(' The same goes for row 1.')]);
});

// What Dataverse answered to each value in a column of each type, measured live with one row a request (CreateMultiple): the types that took it. Each
// other one was refused, so a build that sends it stops part way. Both directions are held: nothing that was taken may be refused here.
const ANY = NUMBERS.map(([type]) => type);
const NONE = [];
const TEXT = ['Integer', 'Double'];
const MEASURED = [
  ['12', TEXT], [' 12 ', TEXT], ['+5', TEXT], ['1,000', ['Double']], ['1.5', ['Double']], ['1e5', ['Double']], ['.5', ['Double']], ['12.', ['Double']], [null, ANY], [12, ANY],
  ...['', ' ', '  ', '\t', '\n', '\u00a0', 'abc', '12 pcs', 'n/a', '-', 'true', 'false', 'null', 'USD 12', '12d', '12L', 'one', '$12', '(5)', '0x1F', '1 000', '1.000,5', '\uff11\uff12', '\u0661\u0662', 'NaN', 'Infinity', '-INF', true].map((v) => [v, NONE]),
];
test('every value measured live is refused before anything is written exactly where Dataverse refuses it', () => {
  assert.equal(MEASURED.length, 38);
  for (const [type, what] of NUMBERS) for (const [value, taken] of MEASURED) {
    const { errors } = validateAppSpec(specOf(named([{ contoso_effort: 3 }, { contoso_effort: value }]), { type }), { profile: 'deploy' });
    if (taken.includes(type)) assert.deepEqual(errors, [], `${type} ${JSON.stringify(value)}`);
    else assert.ok(errors.length === 1 && errors[0].startsWith(`sampleData['contoso_task'][1]: contoso_effort is ${what} (${type}), and `), `${type} ${JSON.stringify(value)}: ${errors}`);
  }
});

test('a number written as text says what is wrong with it for its column, and never advises a number that would lose digits', async () => {
  const LOSES = 'Written without quotes this number would lose digits, so leave the column out of the row and set the value after the build.';
  for (const [type, value, said, advice = WRITE_A_NUMBER] of [
    ['Money', '12', "and it does not take '12', which is text"], ['Decimal', '-1.50', "and it does not take '-1.50', which is text"], ['BigInt', '9007199254740991', "and it does not take '9007199254740991', which is text"],
    ['BigInt', '9007199254740993', "and it does not take '9007199254740993', which is text", LOSES], ['Decimal', '12345678901.1234567891', "and it does not take '12345678901.1234567891', which is text", LOSES],
    ['Double', '', 'and its value here is empty text'], ['Double', '$12', "and '$12' is not a plain number"], ['Integer', '1,000', "and '1,000' is not a plain whole number"], ['Integer', true, 'and true is not a number'],
  ]) {
    const what = NUMBERS.find(([t]) => t === type)[1];
    await judgedEverywhere(specOf(named([{ contoso_effort: value }]), { type }), [refusal(0, 'contoso_effort', `${what} (${type})`, said, advice)], `${type} ${JSON.stringify(value)}`);
  }
});

// What was not measured is not refused: a spec that may build today goes on being sent.
test('a value Dataverse takes, or that was not measured, is accepted everywhere and sent unchanged', async () => {
  const numbers = [0, 7.5, -3, null, false, { a: 1 }];
  const values = { Integer: ['12', ' 12 ', '+5', '-3', '007', '5%', '2026-01-01', ...numbers], Double: ['12', '1,000', '1.5', '-3.5', '1e5', '1.5E-3', '.5', '12.', '5%', '2026-01-01', ...numbers], Decimal: numbers, Money: numbers, BigInt: numbers };
  for (const [type] of NUMBERS) {
    const spec = specOf(named(values[type].map((v) => ({ contoso_effort: v }))), { type });
    await judgedEverywhere(spec, [], type);
    const sent = buildSeedGroup({ spec, e: spec.entities[1], records: spec.sampleData.contoso_task, statusReasonValues: {} }).records.map((r) => r.body.contoso_effort);
    assert.deepEqual(sent, values[type], type);
  }
  // Text is what a text column holds, the name among them whatever a columns[] entry of its name says; an undeclared column's type is not known.
  const spec = specOf([{ contoso_name: 'lots', contoso_note: 'lots', contoso_other: 'lots' }]);
  spec.entities[1].columns.push({ schemaName: 'contoso_name', displayName: 'Name', type: 'Integer' });
  assert.deepEqual(validateAppSpec(spec, { profile: 'deploy' }).errors, []);
});

test('a plain value in a lookup column is refused with the advice to use $parent, wherever the rows are to be added', async () => {
  const advice = 'Use "$parent" to bind a sample row of contoso_Project: "$parent": { "entity": "contoso_Project", "match": { "contoso_name": "..." } }. For a row that is already there: "contoso_ProjectId@odata.bind": "/<entity set name>(<row id>)".';
  for (const [column, value, shown] of [['contoso_projectid', 'Apollo', "'Apollo'"], ['contoso_ProjectId', ID, `'${ID}'`], ['contoso_projectid', '', "''"], ['contoso_projectid', 7, '7'], ['contoso_projectid', true, 'true']]) {
    const spec = specOf(named([{}, { [column]: value }]));
    await judgedEverywhere(spec, [refusal(1, column, 'a lookup column', `and a plain value (${shown}) does not set one`, advice)], `${column} ${shown}`);
  }
  // Beside a bind that is right it is refused all the same: the service reads both.
  const both = specOf(named([{ contoso_projectid: 'Apollo', $parent: { entity: 'contoso_Project', match: { contoso_name: 'Apollo' } } }]));
  assert.equal(validateAppSpec(both, { profile: 'deploy' }).errors.length, 1);
  // The advice names the relationship where two connect the tables, and says what else to do for a parent the spec does not declare.
  const adviceOf = (change) => { const spec = specOf(named([{ contoso_projectid: 'Apollo' }])); change(spec); return validateAppSpec(spec, { profile: 'deploy' }).errors.find((e) => e.includes('is a lookup column')); };
  assert.match(adviceOf((s) => s.relationships.push({ ...s.relationships[0], schemaName: 'contoso_other', lookup: { schemaName: 'contoso_OtherId', displayName: 'Other' } })), /"entity": "contoso_Project", "lookup": "contoso_ProjectId", "match"/);
  assert.match(adviceOf((s) => { s.relationships[0].referenced = 'account'; }), /Set it with "contoso_ProjectId@odata\.bind": .*, or declare account in entities\[\], with sample rows of its own, and use "\$parent"\./);
  assert.match(adviceOf((s) => { s.relationships = []; s.entities[1].columns.push({ schemaName: 'contoso_ProjectId', displayName: 'Project', type: 'Lookup' }); }), /Use "\$parent", over a OneToMany relationship/);
});

// The navigation property of a lookup has its schema name: the service reads null and an object there.
test('$parent, a bind the row writes itself, and null or an object under the navigation property are accepted everywhere, and sent as they were', async () => {
  const bind = { 'contoso_ProjectId@odata.bind': `/contoso_projects(${ID})` };
  const rows = named([{ $parent: { entity: 'contoso_Project', match: { contoso_name: 'Apollo' } } }, bind, { contoso_ProjectId: null }, { contoso_ProjectId: { contoso_name: 'New' } }]);
  const spec = specOf(rows);
  await judgedEverywhere(spec, [], 'accepted');
  const group = buildSeedGroup({ spec, e: spec.entities[1], records: spec.sampleData.contoso_task, statusReasonValues: {} });
  assert.deepEqual(group.records.map((r) => [r.body, r.binds.length]), [[{ contoso_name: 'T0' }, 1], [{ contoso_name: 'T1', ...bind }, 0], [{ contoso_name: 'T2', contoso_ProjectId: null }, 0], [{ contoso_name: 'T3', contoso_ProjectId: { contoso_name: 'New' } }, 0]]);
});

test('null or an object under a lookup\'s logical name, and text or null in a Customer column, are refused as the service refuses them', async () => {
  const [at0, last] = ["sampleData['contoso_task'][0]: ", 'Leave the column out of the row.'];
  const bindParent = /does not set one\. .* Use "\$parent" to bind a sample row of contoso_Project/;
  const errorsOf = (row) => { const spec = specOf(named([row])); spec.entities[1].columns.push({ schemaName: 'contoso_BuyerId', displayName: 'Buyer', type: 'Customer' }); return validateAppSpec(spec, { profile: 'deploy' }).errors; };
  await judgedEverywhere(specOf(named([{ contoso_projectid: null }])), [refusal(0, 'contoso_projectid', 'a lookup column', 'and null under this name is refused too', last)], 'null under the logical name');
  const [object] = errorsOf({ contoso_projectid: { contoso_name: 'New' } });
  assert.ok(object.startsWith(`${at0}contoso_projectid is a lookup column, and an object under this name`) && bindParent.test(object), object);
  for (const value of [ID, 'Fabrikam', '', null]) {
    const errors = errorsOf({ contoso_buyerid: value });
    assert.ok(errors.length === 1 && errors[0].startsWith(`${at0}contoso_buyerid is a Customer column, which is a lookup, and `), String(errors));
    assert.ok(errors[0].endsWith(value ? '"contoso_BuyerId_account@odata.bind": "/accounts(<row id>)", or "contoso_BuyerId_contact@odata.bind": "/contacts(<row id>)".' : last), errors[0]);
  }
  for (const row of [{}, { 'contoso_BuyerId_account@odata.bind': `/accounts(${ID})` }]) assert.deepEqual(errorsOf(row), []);
  // A row to be bound and one to be left empty need two different things, so each is told.
  const spec = specOf(named([{ contoso_projectid: null }, { contoso_projectid: 'Apollo' }, { contoso_projectid: null }]));
  const { errors } = validateAppSpec(spec, { profile: 'deploy' });
  assert.deepEqual(errors.map((e) => [/\]\[(\d)\]/.exec(e)[1], /The same goes for row 2\.$/.test(e)]), [['0', true], ['1', false]]);
});

// Dataverse names a lookup's navigation property by the schema name, in its case: 'contoso_buyerid_account' is "an undeclared property" where the column was made as contoso_BuyerId (live).
const BUYER = { schemaName: 'contoso_BuyerId', displayName: 'Buyer', type: 'Customer' };
const bound = (row, columns = [BUYER]) => { const spec = specOf(named([row])); spec.entities[1].columns.push(...columns); return spec; };
const MISCASED = [['contoso_buyerid_account', 'contoso_BuyerId_account'], ['contoso_BuyerId_Contact', 'contoso_BuyerId_contact'], ['contoso_projectid', 'contoso_ProjectId']];
const bindOf = (name) => ({ [`${name}@odata.bind`]: `/accounts(${ID})` });
test('a bind whose name is not in the case the spec declares is said wherever a spec is judged, with the name to write; the right one, and either of two declared ones, is not', () => {
  const warned = (spec, options = {}) => validateAppSpec(spec, { profile: 'deploy', ...options }).warnings.filter((w) => w.includes('@odata.bind'));
  for (const [written, right] of MISCASED) {
    const [said, ...more] = warned(bound(bindOf(written)));
    assert.deepEqual(more, []);
    assert.ok(said.startsWith(`sampleData['contoso_task'][0]: '${written}@odata.bind' is not how the App Spec writes that column. `) && said.includes(`Write '${right}@odata.bind'`), said);
    assert.deepEqual(warned(bound(bindOf(right))), []);
  }
  const both = [BUYER, { ...BUYER, schemaName: 'contoso_buyerID' }];
  for (const name of ['contoso_BuyerId_account', 'contoso_buyerID_account']) assert.deepEqual(warned(bound(bindOf(name), both)), []);
  assert.match(warned(bound(bindOf('contoso_buyerid_account'), both))[0], /Write 'contoso_BuyerId_account@odata\.bind' or 'contoso_buyerID_account@odata\.bind'/);
  // The advice for a plain value names the column a build creates, the first of the two.
  assert.match(validateAppSpec(bound({ contoso_buyerid: 'Contoso Ltd' }, both), { profile: 'deploy' }).errors[0], /"contoso_BuyerId_account@odata\.bind"/);
  // A table that was there before can have the column in another case.
  const existing = bound({ contoso_buyerid: 'Contoso Ltd', contoso_projectid: 'Apollo' });
  existing.entities[1].existing = true;
  assert.deepEqual(validateAppSpec(existing, { profile: 'deploy' }).errors.filter((e) => e.startsWith('sampleData')).map((e) => e.endsWith(' A column that was in the table before this app can have that name in another case.')), [true, true]);
  // Declared with two types: which column it is, and so its name, is not known. An unknown name is the author's own.
  assert.deepEqual([warned(bound(bindOf('contoso_buyerid_account'), [BUYER, { ...BUYER, schemaName: 'contoso_buyerid', type: 'Text' }])), warned(bound(bindOf('ownerid')))], [[], []]);
});

test('a run stops before its first write at a bind Dataverse has no name for, and goes on at one it has although the spec writes the column otherwise', { timeout: 120000 }, async () => {
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const world = () => {
    const org = createLifecycleOrg(), sent = [];
    const harness = createLifecycleHarness({ ...org, request: async (req) => {
      sent.push(`${req.method} ${decodeURIComponent(req.url).replace(/^.*\/v9\.\d/, '')}`);
      return org.request(req);
    } }, makeTempDir('bind-names-'));
    const build = async (spec) => { sent.length = 0; try { const { result } = await harness.build(spec, { verify: false }); return { ok: result.ok, code: ((result.errors || [])[0] || {}).code, said: JSON.stringify(result.errors) }; } catch (e) { return { ok: false, code: e.code, said: e.message }; } };
    // The names the platform gave a table's lookups; the fake gives the lower-cased one, or none.
    const called = (names) => { for (const r of org.metadata.relationships.values()) if (names[r.ReferencingAttribute]) r.ReferencingEntityNavigationPropertyName = names[r.ReferencingAttribute] + (r.ReferencingAttribute === 'contoso_buyerid' ? `_${r.ReferencedEntity}` : ''); };
    return { org, sent, build, called };
  };
  const reads = (sent) => sent.filter((l) => l.includes('/ManyToOneRelationships?')).length;
  const writes = (sent) => sent.filter((l) => !l.startsWith('GET')).length;
  for (const [written, right] of MISCASED) {
    const { org, sent, build, called } = world();
    const first = await build(bound(bindOf(written)));
    assert.deepEqual([first.ok, first.code, writes(sent), reads(sent)], [false, 'SAMPLE_DATA_BIND_UNKNOWN', 0, 1], first.said);
    assert.ok(first.said.includes(`'${written}@odata.bind' names no column of contoso_Task`) && first.said.includes(`Write '${right}@odata.bind'`) && first.said.includes('Nothing was written.'), first.said);
    // The right name asks nothing.
    const built = await build(bound(bindOf(right)));
    assert.deepEqual([built.ok, reads(sent), org.find('contoso_tasks', () => true).length], [true, 0, 1], built.said);
    // Made by an earlier build under the other spelling: that is its name, whatever the spec writes now.
    called({ contoso_buyerid: written.toLowerCase().startsWith('contoso_buyerid') ? written.slice(0, 'contoso_buyerid'.length) : 'contoso_BuyerId', contoso_projectid: 'contoso_projectid' });
    const again = await build(bound(bindOf(written)));
    assert.deepEqual([again.ok, reads(sent)], [written !== 'contoso_BuyerId_Contact', 1], `${written}: ${again.said}`);
  }
  // A read that does not say lets the row through, as before.
  const { build } = world();
  assert.equal((await build(bound({}))).ok, true);
});

test('the command refuses the rows before it opens the workspace; without --sample-data it builds as it did', async () => {
  const spec = specOf(named([{ contoso_effort: 'lots' }]));
  const finding = refusal(0, 'contoso_effort', 'a whole number column (Integer)', "and 'lots' is not a number", WRITE_A_NUMBER);
  for (const argv of [['--sample-data'], ['--sample-data', '--stage', 'data']]) {
    const run = command(appFolder(spec), { argv });
    assert.equal((await settle(run)).exitCode, 1, argv.join(' '));
    assert.deepEqual([run.printed.payload, run.calls.includes('engine')], [{ ok: false, errors: [finding] }, false], argv.join(' '));
  }
  const without = command(appFolder(spec));
  assert.equal((await settle(without)).exitCode, 0, without.cli.stderrText());
  assert.ok(without.calls.includes('engine'));
});

test('a hosted refusal of rows with no key does not offer the command line where it would refuse a value of them', () => {
  const hosting = require(at('engine', 'profiles', 'index.js')).hosting;
  const offered = (rows) => unsupportedIn(hosting, { operation: 'spec.validate', spec: specOf(rows) }).filter((item) => item.id === 'sampleDataKeyed').map((item) => item.options.some((o) => o.action === 'local'));
  assert.deepEqual(offered([{ contoso_effort: 1 }, { contoso_effort: 2 }]), [true]);
  assert.deepEqual(offered([{ contoso_effort: 1 }, { contoso_effort: 'lots' }]), [false]);
});
