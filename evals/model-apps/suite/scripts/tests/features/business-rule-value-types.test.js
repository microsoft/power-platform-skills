'use strict'; // @test area=features layer=root kind=behaviour
// The value types of a business rule (engine/contract/rule-settlement.js): each value is sent with the type of its COLUMN, in both of
// the build's paths. Live-measured: a condition or an action whose type is not the column's makes the platform refuse every record of
// the table while the rule is on, so what is asserted is the content the create request carries, through the real engine, the real
// vendored SDK and an in-memory workflow table (helpers/workflow-wire.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runSdkBuild, businessRuleDef } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { literalFor, ruleValues } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { sdkOver } = require('../helpers/managed-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const COLUMNS = [
  { schemaName: 'new_Count', displayName: 'Count', type: 'Integer' },
  { schemaName: 'new_rate', displayName: 'Rate', type: 'Decimal' },
  { schemaName: 'new_ratio', displayName: 'Ratio', type: 'Double' },
  { schemaName: 'new_price', displayName: 'Price', type: 'Money' },
  { schemaName: 'new_done', displayName: 'Done', type: 'Boolean' },
  { schemaName: 'new_status', displayName: 'Status', type: 'Choice', options: ['New', 'Closed'] },
  { schemaName: 'new_due', displayName: 'Due', type: 'DateTime' },
  { schemaName: 'new_owner', displayName: 'Owner', type: 'Text' },
  { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' },
];
function specWith(rules, { columns = COLUMNS, entity = {}, ...rest } = {}) {
  return {
    solution: { uniqueName: 'BR', displayName: 'BR', publisherPrefix: 'new' },
    app: { name: 'BR App', uniqueName: 'new_brapp', description: '' },
    minimumPluginVersion: '2.21.0',
    entities: [{
      schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets',
      primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' }, columns, ...entity,
    }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    businessRules: rules,
    ...rest,
  };
}
const when = (field, value, more = {}) => ({ field, operator: 'Equals', value, ...more });
const ruleOf = (condition, more = {}) => ({ entity: 'new_ticket', name: 'A rule', conditions: [condition], actions: [{ type: 'SetVisibility', field: 'new_notes', visible: false }], ...more });
// The same rule as a declared one: a key on every node, and the switch.
const declared = (rule) => ({
  ...rule, reconcile: 'declared',
  conditions: rule.conditions.map((c, i) => ({ key: `c${i}`, ...c })), actions: rule.actions.map((a, i) => ({ key: `a${i}`, ...a })),
});
const PATHS = [['an undeclared rule', (r) => r], ['a declared rule', declared]];

// The build's own read of column types. The SDK's push makes one of its own (it asks for the display names too), as it always did.
const ownRead = (e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query || '');
async function build(spec, { wire = createWorkflowWire(), dir = makeTempDir('rule-types-'), ...opts } = {}) {
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const workflowEffectGate = createDeferredWorkflowGate();
  const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate });
  const mark = wire.log.length;
  const warnings = [];
  let err;
  let out;
  try {
    out = await runSdkBuild(spec, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: (w) => warnings.push(String(w)), phases: ['business-rules'], publicationBarrier: barrier, sendObserver, workflowEffectGate, ...opts });
  } catch (e) { err = e; }
  const log = wire.log.slice(mark);
  const creates = log.filter((c) => /CreateProcessWithWfomJson/.test(c.path));
  return { err, out, warnings, log, creates, reads: log.filter((c) => c.method === 'GET' && ownRead(c)), wire, dir };
}
const textOf = (err) => { const all = []; for (let e = err; e && all.length < 8; e = e.cause) all.push(e.message); return all.join('\n'); };
// Every comparison a create's content makes, in order: the column, and the value as [type, text].
//   { "__class": "BinaryExpression:#…", "left": { "attributeName": "new_count", … }, "right": [{ "primitiveValue": "5", "type": "5" }] }
function comparisons(create) {
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.left && n.left.attributeName && Array.isArray(n.right) && n.right[0]) found.push([n.left.attributeName, n.right[0].type, String(n.right[0].primitiveValue)]);
    Object.values(n).forEach(walk);
  };
  walk(JSON.parse(create.body.WfomJson));
  return found;
}
const sentBy = async (spec, opts) => {
  const b = await build(spec, opts);
  assert.equal(b.err, undefined, textOf(b.err));
  assert.equal(b.creates.length, 1);
  return { ...b, sent: comparisons(b.creates[0]) };
};
const notesOf = (rule, more) => {
  const v = validateAppSpec(specWith([rule], more), { profile: 'plan' });
  assert.deepEqual(v.errors, []);
  return v.warnings.filter((w) => w.startsWith("business rule 'A rule'"));
};

const KINDS = [
  ['a whole number', 'new_Count', 42, '5', '42'],
  ['a decimal', 'new_rate', '12.5', '3', '12.5'],
  ['a floating point number', 'new_ratio', 3.25, '4', '3.25'],
  ['a currency amount', 'new_price', '99.5', '7', '99.5'],
  ['a yes/no value', 'new_done', true, '0', '1'],
  ['a choice', 'new_status', 100000001, '10', '100000001'],
  ['a date', 'new_due', '2026-03-15', '2', '2026-03-15'],
  ['a text', 'new_owner', 'ops', '14', 'ops'],
  ['a long text', 'new_notes', 'x', '14', 'x'],
  ['the name of a record', 'new_subject', 'x', '14', 'x'],
];
for (const [path, shape] of PATHS) {
  for (const [kind, field, value, type, text] of KINDS) {
    test(`${path}: a condition on ${kind} without dataType is sent with the type of its column`, async () => {
      const { sent, warnings, reads } = await sentBy(specWith([shape(ruleOf(when(field, value)))]));
      assert.deepEqual(sent, [[field.toLowerCase(), type, text]]);
      assert.deepEqual(reads, [], 'the spec knows the column: nothing is read for it');
      assert.deepEqual(warnings.filter((w) => /business rule/.test(w)), []);
    });
  }
  test(`${path}: a dataType that is not the column's loses to the column, and the spec check says so`, async () => {
    const rule = shape(ruleOf(when('new_Count', 42, { dataType: 'String' })));
    assert.deepEqual((await sentBy(specWith([rule]))).sent, [['new_count', '5', '42']]);
    const notes = notesOf(rule);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /the condition on 'new_Count': dataType "String" does not fit the column, which holds a whole number\. The column decides; write dataType "Integer" or leave it out/);
    assert.deepEqual(notesOf(shape(ruleOf(when('new_Count', 42, { dataType: 'Integer' })))), [], 'control: the fitting one is no finding');
  });
  test(`${path}: a column of a table that was there, listed without its type, is read once for the table`, async () => {
    const columns = [{ schemaName: 'new_count', displayName: 'Count' }, { schemaName: 'new_rate', displayName: 'Rate' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }];
    const wire = createWorkflowWire();
    wire.script((e) => e.method === 'GET' && ownRead(e), { statusCode: 200, body: { value: [{ LogicalName: 'new_count', AttributeType: 'Integer' }, { LogicalName: 'new_rate', AttributeType: 'Decimal' }] } });
    const rules = [shape(ruleOf(when('new_count', 42))), shape(ruleOf(when('new_rate', '1.5'), { name: 'Another rule' }))];
    const b = await build(specWith(rules, { columns, entity: { existing: true } }), { wire });
    assert.equal(b.err, undefined, textOf(b.err));
    assert.deepEqual(b.creates.map(comparisons), [[['new_count', '5', '42']], [['new_rate', '3', '1.5']]]);
    assert.equal(b.reads.length, 1);
    assert.deepEqual(b.warnings.filter((w) => /business rule/.test(w)), []);
  });
  test(`${path}: a column type that could not be read leaves the value as it was always sent, with a warning`, async () => {
    const columns = [{ schemaName: 'new_count', displayName: 'Count' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }];
    const wire = createWorkflowWire();
    wire.script((e) => e.method === 'GET' && ownRead(e), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
    const { sent, warnings } = await sentBy(specWith([shape(ruleOf(when('new_count', 42, { dataType: 'Integer' })))], { columns, entity: { existing: true } }), { wire });
    assert.deepEqual(sent, [['new_count', '5', '42']], 'what the maker wrote is kept');
    assert.ok(warnings.some((w) => /the type of column 'new_count' could not be read \(HTTP 403\).*Give the column its type in the spec/.test(w)), warnings.join('\n'));
  });
  test(`${path}: rules that take no value, and a rule that is already there, read nothing`, async () => {
    const columns = [{ schemaName: 'new_count', displayName: 'Count' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }];
    const spec = specWith([shape(ruleOf({ field: 'new_count', operator: 'ContainsData' }))], { columns, entity: { existing: true } });
    const first = await build(spec);
    assert.equal(first.err, undefined, textOf(first.err));
    assert.deepEqual(first.reads, []);
    const valued = specWith([shape(ruleOf(when('new_count', 5)))], { columns, entity: { existing: true } });
    const made = await build(valued);
    assert.equal(made.reads.length, 1, 'control: the create reads');
    const again = await build(valued, { wire: made.wire, dir: made.dir });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.deepEqual([again.creates.length, again.reads.length], [0, 0]);
  });
}

// What each form of a value becomes. The ones that were measured to work go byte for byte; the others are forms the platform refuses,
// or the SDK before it, when they are sent as they stand.
const TEXTS = [
  ['new_Count', '5', '42', '42'], ['new_Count', '5', '1,000', '1000'], ['new_Count', '5', '-12,345,678', '-12345678'], ['new_Count', '5', '007', '7'], ['new_Count', '5', ' 5 ', '5'],
  ['new_rate', '3', '12.5', '12.5'], ['new_rate', '3', '1,234.50', '1234.50'], ['new_rate', '3', '00.5', '0.5'], ['new_rate', '3', 0.25, '0.25'],
  ['new_ratio', '4', '3.25', '3.25'], ['new_price', '7', '99.5', '99.5'], ['new_price', '7', '12,345', '12345'],
  ['new_done', '0', 'Yes', '1', 'true'], ['new_done', '0', false, '0', 'false'], ['new_done', '0', 'TRUE', '1', 'true'], ['new_done', '0', '0', '0', 'false'],
  ['new_status', '10', '100000001', '100000001'], ['new_status', '10', 'Closed', '100000001'],
  ['new_due', '2', '2026-03-15', '2026-03-15'], ['new_due', '2', '2026/3/5', '2026-03-05'], ['new_due', '2', '2026-03-15T10:30:00Z', '2026-03-15T10:30:00', '2026-03-15T10:30:00Z'],
  ['new_due', '2', '2026-03-15 10:30', '2026-03-15T10:30', '2026-03-15T10:30'], ['new_due', '2', '2026-03-15T01:30:00+0200', '2026-03-14T23:30:00.000', '2026-03-14T23:30:00.000Z'],
];
test('each value is sent in the form its column takes: through the SDK, each condition keeps the type of its column', async () => {
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const { declaredColumnTypes } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
  const columns = declaredColumnTypes(specWith([]), 'new_ticket');
  let create;
  const ok = async () => ({ status: 200, headers: {}, body: { value: [] } });
  const httpClient = { get: ok, patch: ok, put: ok, delete: ok, post: async (url, body) => { create = { body }; return { status: 204, headers: { 'odata-entityid': 'https://x/workflows(55555555-5555-5555-5555-555555555555)' }, body: {} }; } };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('rule-types-')), instanceUrl: ORIGIN, httpClient });
  await sdk.initWorkspace();
  // All of them in one rule, a condition and an action each.
  const rule = ruleOf(when('new_owner', 'x'), { conditions: TEXTS.map(([field, , value]) => when(field, value)), actions: TEXTS.map(([field, , value]) => ({ type: 'SetFieldValue', field, value })) });
  const values = ruleValues(rule, columns);
  const def = businessRuleDef(rule, values);
  const art = await sdk.createArtifact('businessRule', def);
  await sdk.updateElement('businessRule', art.id, '/rootCondition', def.rootCondition);
  await sdk.pushArtifact('businessRule', art.id);
  assert.deepEqual(comparisons(create), TEXTS.map(([field, type, , sent]) => [field.toLowerCase(), type, sent]));
  assert.deepEqual(rule.actions.map((a) => values(a).text), TEXTS.map(([, , , sent, inAction = sent]) => inAction));
});

const UNFIT = [['new_Count', 'many', /"many" is not a whole number/], ['new_Count', '1.5', /is not a whole number/], ['new_Count', '3000000000', /is not a whole number/], ['new_rate', '12,5', /is not a number: write it with a point/],
  ['new_price', '5 EUR', /is not a number/], ['new_done', 'maybe', /is not yes or no: write true or false/], ['new_status', 'Gone', /is no option of the column: write the label of one, or its number/],
  ['new_due', '15.03.2026', /is not a date: write it as 2026-03-15/], ['new_due', '2026-02-30', /is not a date/], ['new_due', 'today', /is not a date/]];
test('a value that is none of its column\'s is named by the spec check, which does not stop: the rule may be there already', () => {
  for (const [field, value, said] of UNFIT) {
    const notes = notesOf(ruleOf(when(field, value)));
    assert.equal(notes.length, 1, `${field} ${value}`);
    assert.match(notes[0], said);
    assert.match(notes[0], /A build that has to create this rule stops at it/);
  }
});
for (const [path, shape] of PATHS) {
  test(`${path} with such a value is not created, and the stop says why; once it is there, a rebuild goes on`, async () => {
    const spec = specWith([shape(ruleOf(when('new_Count', 'many')))]);
    const b = await build(spec);
    assert.match(textOf(b.err), /the condition on 'new_Count': "many" is not a whole number\. Nothing of this rule was sent: as it is, no record of new_ticket could be saved while the rule is on/);
    assert.equal(b.creates.length, 0);
    // The same spec over the rule an earlier version made of it.
    const made = await sentBy(specWith(spec.businessRules, { columns: COLUMNS.map((c) => (c.schemaName === 'new_Count' ? { ...c, type: 'Text' } : c)) }));
    const again = await build(spec, { wire: made.wire, dir: made.dir });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.equal(again.creates.length, 0);
  });
}
test('a create an earlier version prepared with such a value is still skipped where rules cannot be hosted', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 'many')));
  const first = await build(earlier(rule), { wire });
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.out.skipped.businessRules, ['new_ticket|A rule']);
});

const ACCOUNT = '0a1b2c3d-0000-4000-8000-000000000001';
const LOOKUPS = { relationships: [{ type: 'OneToMany', referenced: 'account', referencing: 'new_ticket', lookup: { schemaName: 'new_AccountId', displayName: 'Account' } }], columns: [...COLUMNS, { schemaName: 'new_party', displayName: 'Party', type: 'Customer' }] };
const errorsOf = (rule) => validateAppSpec(specWith([rule], LOOKUPS), { profile: 'plan' }).errors;
// The record a create's content names, where it names one:
//   { "__class": "LookupExpression:#…", "type": "6", "entityType": "account", "label": "", "staticValue": { "primitiveValue": "<id>", "type": "15" } }
function lookupsOf(create) {
  const found = [];
  const walk = (n) => { if (!n || typeof n !== 'object') return; if (/^LookupExpression/.test(n.__class)) found.push([n.type, n.entityType, n.staticValue.type, n.staticValue.primitiveValue, n.label]); Object.values(n).forEach(walk); };
  walk(JSON.parse(create.body.WfomJson));
  return found;
}
for (const [path, shape] of PATHS) {
  test(`${path}: a text on a lookup stops the spec check, before anything is written, and the form it names is built`, async () => {
    const setTo = (value, field = 'new_AccountId') => shape(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field, value }] }));
    for (const rule of [setTo('Contoso'), setTo(ACCOUNT), setTo('Contoso', 'new_party'), shape(ruleOf(when('new_AccountId', ACCOUNT)))]) {
      const errors = errorsOf(rule);
      assert.equal(errors.length, 1, errors.join('\n'));
      assert.match(errors[0], /business rule 'A rule': the (?:action SetFieldValue|condition) on 'new_\w+': a lookup holds a record, and "[^"]+" does not name one\. Write the value as \{ "table": "account", "id": "<the id of the record>" \}/);
    }
    assert.match(errorsOf(setTo({ table: 'contact', id: ACCOUNT }))[0], /the lookup points at account, not at contact/);
    assert.match(errorsOf(setTo({ table: 'lead', id: ACCOUNT }, 'new_party'))[0], /the lookup points at account or contact, not at lead/);
    assert.match(errorsOf(setTo({ table: 'account', id: ACCOUNT }, 'new_Count'))[0], /the column holds a whole number, not a record/);
    assert.match(errorsOf(shape(ruleOf({ field: 'new_AccountId', operator: 'Contains', value: { table: 'account', id: ACCOUNT } })))[0], /'Contains' compares text, and the column holds a record/);
    assert.match(notesOf(shape(ruleOf({ field: 'new_AccountId', operator: 'Contains', value: 'Con' })), LOOKUPS)[0], /'Contains' compares text.*may not be savable/, 'a build made this one before: it is only named');
    assert.deepEqual(errorsOf(shape(ruleOf({ field: 'new_AccountId', operator: 'ContainsData' }))), []);

    const rule = shape(ruleOf(when('new_AccountId', { table: 'Account', id: `{${ACCOUNT.toUpperCase()}}` }), { actions: [{ type: 'SetFieldValue', field: 'new_AccountId', value: { table: 'account', id: ACCOUNT, label: 'Contoso' } }] }));
    assert.deepEqual(errorsOf(rule), []);
    const b = await build(specWith([rule], LOOKUPS));
    assert.equal(b.err, undefined, textOf(b.err));
    assert.deepEqual(b.creates.map(lookupsOf), [[['6', 'account', '15', ACCOUNT, ''], ['6', 'account', '15', ACCOUNT, 'Contoso']]]);
    const again = await build(specWith([rule], LOOKUPS), { wire: b.wire, dir: b.dir });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.equal(again.creates.length, 0);
  });
}

test('a lookup value is the record it names: another label, or the id in another case, in the answer is no change of the rule', () => {
  const { projectRule } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
  const answered = (lookupValue) => projectRule({ name: 'A rule', entityLogicalName: 'new_ticket', rootCondition: { clauses: [], logic: 'AND', trueBranch: [{ id: 'a1', type: 'SetFieldValue', field: 'new_accountid', valueType: 'Lookup', lookupValue }] } }).projection;
  const sent = answered({ entityType: 'account', id: ACCOUNT });
  assert.deepEqual(answered({ entityType: 'account', id: ACCOUNT.toUpperCase(), label: 'Contoso' }), sent);
  assert.notDeepEqual(answered({ entityType: 'account', id: ACCOUNT.replace(/1$/, '2') }), sent, 'control: another record is one');
});

const recommend = (more) => declared(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'Recommendation', field: 'new_notes', recommendationTitle: 'Hint', messageText: 'Say why', ...more, applyActions: [{ key: 'p', field: 'new_notes', value: 'because' }] }] }));
test('what a build refuses of a rule\'s values is a warning where nothing is built: teardown, verify and a download go on', () => {
  for (const rule of [ruleOf(when('new_AccountId', 'Contoso')), recommend({})]) {
    const [error, ...rest] = errorsOf(rule);
    assert.deepEqual(rest, []);
    for (const opts of [{ profile: 'structural' }, { profile: 'deploy', ruleValues: 'warn' }, { profile: 'plan', reconstructed: true }]) {
      const v = validateAppSpec(specWith([rule], LOOKUPS), opts);
      assert.deepEqual(v.errors, [], JSON.stringify(opts));
      assert.ok(v.warnings.includes(error), JSON.stringify(opts));
    }
  }
});
test('a declared recommendation without acceptanceText stops the spec check, before anything is written', async () => {
  for (const more of [{}, { acceptanceText: ' ' }]) {
    const { errors } = validateAppSpec(specWith([recommend(more)]), { profile: 'plan' });
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /the recommendation on 'new_notes' needs acceptanceText, the words of the button that accepts it/);
  }
  assert.deepEqual(validateAppSpec(specWith([recommend({ acceptanceText: 'Use it' })]), { profile: 'plan' }).errors, []);
  const b = await build(specWith([recommend({ acceptanceText: 'Use it' })]));
  assert.equal(b.err, undefined, textOf(b.err));
  assert.match(b.creates[0].body.WfomJson, /Use it/);
});
test('a recommendation bound without acceptanceText by an earlier version takes the text the rule has, and no other', async () => {
  const has = recommend({ acceptanceText: 'Use it' });
  const { wire, dir } = await build(specWith([has]));
  // What that version recorded: the same declaration without the text. Only the record is changed; the rule stays as it is.
  const file = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => f.endsWith('.json')).find((f) => fs.readFileSync(f, 'utf8').includes('"acceptanceText"'));
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => (k === 'acceptanceText' ? undefined : v))));
  const named = await build(specWith([has]), { wire, dir });
  assert.equal(named.err, undefined, textOf(named.err));
  assert.deepEqual(named.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)), []);
  const other = await build(specWith([recommend({ acceptanceText: 'Take it' })]), { wire, dir });
  assert.match(textOf(other.err), /the declaration changes 'a0'/);
});

test('an action keeps its text and carries the type of its column to the SDK, which still writes it as text', async () => {
  const rule = ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field: 'new_rate', value: '12.5' }, { type: 'SetFieldValue', field: 'new_Count', value: 5, dataType: 'String' }] });
  const values = ruleValues(rule, new Map([['new_rate', { type: 'Decimal' }], ['new_count', { type: 'Integer' }]]));
  assert.deepEqual(rule.actions.map(values).map((l) => [l.code, l.text]), [['3', '12.5'], ['5', '5']]);
  const apply = { key: 'p', field: 'new_rate', value: 1 };
  assert.equal(ruleValues({ actions: [{ type: 'Recommendation', field: 'new_rate', applyActions: [apply] }] }, new Map([['new_rate', { type: 'Decimal' }]]))(apply).code, '3');
  assert.match(notesOf(rule)[0], /the action SetFieldValue on 'new_Count': dataType "String" does not fit/);
  await sentBy(specWith([rule]));
});

test('the value types are never part of the declaration: what is recorded and compared is what the maker wrote', () => {
  const rule = declared(ruleOf(when('new_Count', 42), { actions: [{ type: 'SetDefaultValue', field: 'new_rate', value: 1 }] }));
  const before = canonicalJson(rule);
  const values = ruleValues(rule, new Map([['new_count', { type: 'Integer' }], ['new_rate', { type: 'Decimal' }]]));
  assert.equal(values(rule.conditions[0]).code, '5', 'control: it is typed');
  assert.equal(canonicalJson(rule), before);
});

test('a column kind or an operator nobody measured is left as it was, and the spec check says what to look at', () => {
  const columns = [...COLUMNS, { schemaName: 'new_big', displayName: 'Big', type: 'BigInt' }, { schemaName: 'new_tags', displayName: 'Tags', type: 'MultiChoice', options: ['A'] }];
  const big = ruleOf(when('new_big', '5'));
  assert.match(notesOf(big, { columns })[0], /which type of value a BigInt column needs here is not known, so the value is sent as text/);
  assert.deepEqual(literalFor(when('new_big', '5', { dataType: 'Integer' }), { type: 'BigInt' }, 'Equals').code, '5');
  for (const [field, operator] of [['new_status', 'IsGreaterThan'], ['new_status', 'Contains'], ['new_Count', 'BeginsWith'], ['new_done', 'On']]) {
    const [note] = notesOf(ruleOf({ field, operator, value: '1' }));
    assert.match(note, new RegExp(`'${operator}' compares text, and the column holds`), `${field} ${operator}`);
    assert.equal(literalFor({ field, value: '1' }, { type: COLUMNS.find((c) => c.schemaName === field).type }, operator).code, '14');
  }
  for (const operator of ['On', 'NotOn', 'IsLessThan']) assert.deepEqual(notesOf(ruleOf({ field: 'new_due', operator, value: '2026-03-15' })), []);
});

test('a column declared with two types is not judged by either', () => {
  const columns = [{ schemaName: 'new_x', displayName: 'X', type: 'Integer' }, { schemaName: 'NEW_X', displayName: 'X', type: 'Text' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }];
  const { declaredColumnTypes } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
  assert.equal(declaredColumnTypes(specWith([], { columns }), 'new_ticket').get('new_x').type, null);
});

// A rule whose create an EARLIER version laid out. That version typed a value by the declaration alone; the same declaration over a
// column of text gives exactly that content, so a run over such a spec stands in for it.
const earlier = (rule) => specWith([rule], { columns: COLUMNS.map((c) => (c.schemaName === 'new_Count' ? { ...c, type: 'Text' } : c)) });
const CANNOT_HOST = { statusCode: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, unapplied: true };

test('a declared rule an earlier version prepared, in an environment that cannot host rules, is skipped again and never stops the build', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 42)));
  const first = await build(earlier(rule), { wire });
  assert.equal(first.err, undefined, textOf(first.err));
  assert.deepEqual(comparisons(first.creates[0]), [['new_count', '14', '42']], 'control: typed as the earlier version did');
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.out.skipped.businessRules, ['new_ticket|A rule']);
  assert.ok(!again.warnings.some((w) => /was created as an earlier version prepared it/.test(w)), 'nothing was created, so nothing is said of it');
});

test('once the environment hosts rules, that prepared create is finished as it was recorded, and the build says what it did', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 42)));
  const first = await build(earlier(rule), { wire });
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.creates.map(comparisons), [[['new_count', '14', '42']]]);
  assert.ok(again.warnings.some((w) => /was created as an earlier version prepared it.*no record of new_ticket can be saved while the rule is on\. Switch it off in Maker/.test(w)), again.warnings.join('\n'));
  const fresh = await sentBy(specWith([rule]));
  assert.deepEqual(fresh.sent, [['new_count', '5', '42']], 'control: a rule prepared by this version is typed');
});

test('a create this version prepared is resumed typed', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 42)));
  const first = await build(specWith([rule]), { wire });
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.creates.map(comparisons), [[['new_count', '5', '42']]]);
  assert.ok(!again.warnings.some((w) => /earlier version/.test(w)));
});

for (const [what, made] of [['as an earlier version typed it', earlier], ['typed by its column', (r) => specWith([r])]]) {
  test(`a rule in the environment ${what} is adopted by the same declaration, and nothing of it is written`, async () => {
    const plain = ruleOf(when('new_Count', 42));
    const { wire } = await sentBy(made(plain));
    const b = await build(specWith([declared(plain)]), { wire, authorizedAdoption: new Set(['rule:new_ticket/A rule']) });
    assert.equal(b.err, undefined, textOf(b.err));
    assert.equal(b.creates.length, 0);
    assert.deepEqual(b.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)), []);
  });
}

test('an unchanged declared rule an earlier version created stays as it is: no stop, no write', async () => {
  const rule = declared(ruleOf(when('new_Count', 42)));
  const { wire, dir } = await sentBy(earlier(rule));
  const again = await build(specWith([rule]), { wire, dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)), []);
});

test('an app without rules, and one whose rules are on text only, send what they sent', async () => {
  const none = await build(specWith([]));
  assert.equal(none.err, undefined, textOf(none.err));
  assert.deepEqual(none.log.filter((c) => /workflow|Attributes/i.test(c.path + (c.query || ''))), []);
  // The definition is the one the declaration alone gives, as every version before sent it.
  const rule = ruleOf(when('new_owner', 'ops'), { actions: [{ type: 'SetFieldValue', field: 'new_notes', value: 'seen' }] });
  const columns = new Map([['new_owner', { type: 'Text' }], ['new_notes', { type: 'Memo' }]]);
  assert.deepEqual(businessRuleDef(rule, ruleValues(rule, columns)), businessRuleDef(rule));
  const text = await sentBy(specWith([rule]));
  assert.deepEqual([text.sent, text.reads], [[['new_owner', '14', 'ops']], []]);
});
