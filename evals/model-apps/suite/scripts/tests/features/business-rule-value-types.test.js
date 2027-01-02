'use strict'; // @test area=features layer=root kind=behaviour
// The value types of a business rule (engine/contract/rule-settlement.js): each value is sent with the type of its COLUMN, in both of
// the build's paths. Live-measured: a condition or an action whose type is not the column's makes the platform refuse every record of
// the table while the rule is on, so what is asserted is the content the create request carries, through the real engine, the real
// vendored SDK and an in-memory workflow table (helpers/workflow-wire.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { businessRuleDef } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { literalFor, ruleValues } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { COLUMNS, specWith, when, ruleOf, declared, PATHS, ownRead, build, textOf, comparisons, writtenValues, sentBy, notesOf, verifyOver } = require('../helpers/rule-values.js');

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
      assert.equal(reads.length, 1, 'the type comes from the environment, by one request for the table');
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
  test(`${path}: rules that take no value, and a rule that is already there, read nothing`, async () => {
    const columns = [{ schemaName: 'new_count', displayName: 'Count' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }];
    const spec = specWith([shape(ruleOf({ field: 'new_count', operator: 'ContainsData' }))], { columns, entity: { existing: true } });
    const first = await build(spec);
    assert.equal(first.err, undefined, textOf(first.err));
    assert.deepEqual(first.reads, []);
    const valued = specWith([shape(ruleOf(when('new_count', 5)))], { columns, entity: { existing: true } });
    const made = await build(valued, { deployed: { new_count: 'Integer' } });
    assert.equal(made.reads.length, 1, 'control: the create reads');
    const again = await build(valued, { wire: made.wire, dir: made.dir, deployed: { new_count: 'Integer' } });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.deepEqual([again.creates.length, again.reads.length], [0, 0]);
  });
}

// What each form of a value becomes. The ones that were measured to work go byte for byte; the others are forms the platform refuses,
// or the SDK before it, when they are sent as they stand.
const TEXTS = [
  ['new_Count', '5', '42', '42'], ['new_Count', '5', '1,000', '1000'], ['new_Count', '5', '-12,345,678', '-12345678'], ['new_Count', '5', '007', '7'], ['new_Count', '5', ' 5 ', '5'],
  ['new_rate', '3', '12.5', '12.5'], ['new_rate', '3', '1,234.50', '1234.50'], ['new_rate', '3', '00.5', '0.5'], ['new_rate', '3', 0.25, '0.25'],
  ['new_ratio', '4', '3.25', '3.25'], ['new_price', '7', '99.5', '99.5'], ['new_price', '7', '12,345.00', '12345.00'],
  ['new_done', '0', 'Yes', '1', 'true'], ['new_done', '0', false, '0', 'false'], ['new_done', '0', 'TRUE', '1', 'true'], ['new_done', '0', '0', '0', 'false'],
  ['new_status', '10', '100000001', '100000001'], ['new_status', '10', 'Closed', '100000001'], ['new_status', '10', '100,000,001', '100000001'],
  ['new_due', '2', '2026-03-15', '2026-03-15'], ['new_due', '2', '2026/3/5', '2026-03-05'], ['new_due', '2', '2026-03-15T10:30:00Z', '2026-03-15T10:30:00', '2026-03-15T10:30:00Z'],
  ['new_due', '2', '2026-03-15 10:30', '2026-03-15T10:30', '2026-03-15T10:30'], ['new_due', '2', '2026-03-15T01:30:00+0200', '2026-03-14T23:30:00', '2026-03-14T23:30:00Z'],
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

const UNFIT = [['new_Count', 'many', /"many" is not a whole number/], ['new_Count', '1.5', /is not a whole number/], ['new_Count', '3000000000', /is not a whole number/], ['new_rate', '12,5', /is not a number: write it with a point/], ['new_rate', '1,234', /can be read as 1234 or as 1\.234: write the one you mean/], ['new_Count', '0,123', /is not a whole number/], ['new_rate', '1'.repeat(29), /is not a number/],
  ['new_price', '5 EUR', /is not a number/], ['new_done', 'maybe', /is not yes or no: write true or false/], ['new_status', 'Gone', /is no option of the column: write the label of one, or its number/],
  ['new_due', '15.03.2026', /is not a date: write it as 2026-03-15/], ['new_due', '2026-02-30', /is not a date/], ['new_due', 'today', /is not a date/], ['new_due', '2026-03-15T', /is not a date/], ['new_price', '12,5', /is not a number/]];
test('a value that is none of its column\'s is named by the spec check, which does not stop: the rule may be there already', () => {
  for (const [field, value, said] of UNFIT) {
    const notes = notesOf(ruleOf(when(field, value)));
    assert.equal(notes.length, 1, `${field} ${value}`);
    assert.match(notes[0], said);
    assert.match(notes[0], /\. A build does not create this rule\. Correct that in the spec and build again, or make the rule in Maker under this name, which a build then keeps$/);
  }
});
// The one rule about a NEW rule this build cannot write: it is left out and named, and the build goes on.
async function leftOut(rule, more) {
  const b = await build(specWith([rule], more));
  assert.equal(b.err, undefined, textOf(b.err));
  assert.equal(b.creates.length, 0);
  assert.deepEqual(b.out.skipped.rulesLeftOut.map((x) => x.rule), ['new_ticket|A rule']);
  const notes = notesOf(rule, more);
  assert.ok(notes.some((n) => n.startsWith(`business rule 'A rule': ${b.out.skipped.rulesLeftOut[0].why.split('. Correct')[0]}`)), `${notes.join('\n')}\n---\n${b.out.skipped.rulesLeftOut[0].why}`);
  return b.out.skipped.rulesLeftOut[0].why;
}
for (const [path, shape] of PATHS) {
  test(`${path} with such a value is left out and named, and corrected it is created; once it is there, a rebuild goes on`, async () => {
    const rule = shape(ruleOf(when('new_Count', 'many')));
    assert.match(await leftOut(rule), /^the condition on 'new_Count': "many" is not a whole number\. Correct that in the spec and build again/);
    assert.deepEqual((await sentBy(specWith([shape(ruleOf(when('new_Count', '5')))]))).sent, [['new_count', '5', '5']]);
    // The same spec over the rule an earlier version made of it.
    const made = await sentBy(specWith([rule], { columns: COLUMNS.map((c) => (c.schemaName === 'new_Count' ? { ...c, type: 'Text' } : c)) }));
    const again = await build(specWith([rule]), { wire: made.wire, dir: made.dir });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.deepEqual([again.creates.length, again.out.skipped.rulesLeftOut], [0, undefined]);
  });
}
test('a create an earlier version prepared with such a value, and never sent, is left out as well', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 'many')));
  const first = await build(earlier(rule), { wire });
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual([again.creates.length, again.out.skipped.rulesLeftOut.length], [0, 1]);
});

const ACCOUNT = '0a1b2c3d-0000-4000-8000-000000000001';
const LOOKUPS = { relationships: [{ type: 'OneToMany', referenced: 'account', referencing: 'new_ticket', lookup: { schemaName: 'new_AccountId', displayName: 'Account' } }], columns: [...COLUMNS, { schemaName: 'new_party', displayName: 'Party', type: 'Customer' }] };
// The record a create's content names, where it names one:
//   { "__class": "LookupExpression:#…", "type": "6", "entityType": "account", "label": "", "staticValue": { "primitiveValue": "<id>", "type": "15" } }
function lookupsOf(create) {
  const found = [];
  const walk = (n) => { if (!n || typeof n !== 'object') return; if (/^LookupExpression/.test(n.__class)) found.push([n.type, n.entityType, n.staticValue.type, n.staticValue.primitiveValue, n.label]); Object.values(n).forEach(walk); };
  walk(JSON.parse(create.body.WfomJson));
  return found;
}
for (const [path, shape] of PATHS) {
  test(`${path}: with a text on a lookup it is left out and named, and the form it names is built; one made in Maker is kept`, async () => {
    const setTo = (value, field = 'new_AccountId') => shape(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field, value }] }));
    for (const rule of [setTo('Contoso'), setTo(ACCOUNT), setTo('Contoso', 'new_party'), shape(ruleOf(when('new_AccountId', ACCOUNT)))]) {
      assert.match(await leftOut(rule, LOOKUPS), /^the (?:action SetFieldValue|condition) on 'new_\w+': a lookup holds a record, and "[^"]+" does not name one\. Write the value as \{ "table": "account", "id": "<the id of the record>" \}/);
    }
    const noteOf = (rule) => notesOf(rule, LOOKUPS)[0];
    assert.match(noteOf(setTo({ table: 'contact', id: ACCOUNT })), /the lookup points at account, not at contact\. A build does not create this rule/);
    assert.match(noteOf(setTo({ table: 'lead', id: ACCOUNT }, 'new_party')), /the lookup points at account or contact, not at lead/);
    assert.match(noteOf(setTo({ table: 'account', id: ACCOUNT }, 'new_Count')), /the column holds a whole number, not a record/);
    assert.match(noteOf(shape(ruleOf({ field: 'new_AccountId', operator: 'Contains', value: { table: 'account', id: ACCOUNT } }))), /'Contains' compares text, and the column holds a record/);
    assert.match(noteOf(shape(ruleOf({ field: 'new_AccountId', operator: 'Contains', value: 'Con' }))), /'Contains' compares text.*may not be savable/, 'a build made this one before: it is only named');
    assert.deepEqual(notesOf(shape(ruleOf({ field: 'new_AccountId', operator: 'ContainsData' })), LOOKUPS), []);

    const rule = shape(ruleOf(when('new_AccountId', { table: 'Account', id: `{${ACCOUNT.toUpperCase()}}` }), { actions: [{ type: 'SetFieldValue', field: 'new_AccountId', value: { table: 'account', id: ACCOUNT, label: 'Contoso' } }] }));
    assert.deepEqual(notesOf(rule, LOOKUPS), []);
    const b = await build(specWith([rule], LOOKUPS));
    assert.equal(b.err, undefined, textOf(b.err));
    assert.deepEqual(b.creates.map(lookupsOf), [[['6', 'account', '15', ACCOUNT, ''], ['6', 'account', '15', ACCOUNT, 'Contoso']]]);
    const again = await build(specWith([rule], LOOKUPS), { wire: b.wire, dir: b.dir });
    assert.equal(again.err, undefined, textOf(again.err));
    assert.equal(again.creates.length, 0);
    // The rule is there, and the spec still names the record by a text: what an app looks like whose maker made the rule by hand.
    if (path === 'a declared rule') return;
    const byHand = await build(specWith([setTo('Contoso')], LOOKUPS), { wire: b.wire, dir: b.dir });
    assert.equal(byHand.err, undefined, textOf(byHand.err));
    assert.deepEqual([byHand.out.skipped.rulesLeftOut, byHand.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path))], [undefined, []]);
  });
}

test('a lookup value is the record it names: another label, or the id in another case, in the answer is no change of the rule', () => {
  const { projectRule } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
  const answered = (lookupValue) => projectRule({ name: 'A rule', entityLogicalName: 'new_ticket', rootCondition: { clauses: [], logic: 'AND', trueBranch: [{ id: 'a1', type: 'SetFieldValue', field: 'new_accountid', valueType: 'Lookup', lookupValue }] } }).projection;
  const sent = answered({ entityType: 'account', id: ACCOUNT });
  assert.deepEqual(answered({ entityType: 'account', id: ACCOUNT.toUpperCase(), label: 'Contoso' }), sent);
  assert.notDeepEqual(answered({ entityType: 'account', id: ACCOUNT.replace(/1$/, '2') }), sent, 'control: another record is one');
});

// What an earlier version recorded of an adopted one: the same declaration without the text. Only the record is changed; the rule stays as it is.
function recordWithout(dir) {
  const file = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => f.endsWith('.json')).find((f) => fs.readFileSync(f, 'utf8').includes('"acceptanceText"'));
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => (k === 'acceptanceText' ? undefined : v))));
  return file;
}
const recommend = (more) => declared(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'Recommendation', field: 'new_notes', recommendationTitle: 'Hint', messageText: 'Say why', ...more, applyActions: [{ key: 'p', field: 'new_notes', value: 'because' }] }] }));
test('a declared recommendation without acceptanceText is left out and named before its create is prepared, so the next build can finish it', async () => {
  for (const more of [{}, { acceptanceText: ' ' }]) assert.match(await leftOut(recommend(more)), /^the recommendation on 'new_notes' needs acceptanceText, the words of the button that accepts it\. Correct that in the spec and build again$/);
  const first = await build(specWith([recommend({})]));
  const b = await build(specWith([recommend({ acceptanceText: 'Use it' })]), { wire: first.wire, dir: first.dir });
  assert.equal(b.err, undefined, textOf(b.err));
  assert.match(b.creates[0].body.WfomJson, /Use it/);
});
test('a recommendation that is bound without acceptanceText goes on', async () => {
  const { wire, dir } = await build(specWith([recommend({ acceptanceText: 'Use it' })]));
  const file = recordWithout(dir);
  assert.ok(file);
  const b = await build(specWith([recommend({})]), { wire, dir });
  assert.equal(b.err, undefined, textOf(b.err));
  assert.deepEqual([b.out.skipped.rulesLeftOut, b.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path))], [undefined, []]);
});
test('a recommendation bound without acceptanceText by an earlier version takes the text the rule has, and no other', async () => {
  const has = recommend({ acceptanceText: 'Use it' });
  const { wire, dir } = await build(specWith([has]));
  recordWithout(dir);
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
  const whole = ruleOf(when('new_owner', 'x'), { actions: [rule.actions[1]] });
  assert.deepEqual(writtenValues((await sentBy(specWith([whole]))).creates[0].body.WfomJson), [['new_count', '14', '5']]);
});

test('the value types are never part of the declaration: what is recorded and compared is what the maker wrote', () => {
  const rule = declared(ruleOf(when('new_Count', 42), { actions: [{ type: 'SetDefaultValue', field: 'new_rate', value: 1 }] }));
  const before = canonicalJson(rule);
  const values = ruleValues(rule, new Map([['new_count', { type: 'Integer' }], ['new_rate', { type: 'Decimal' }]]));
  assert.equal(values(rule.conditions[0]).code, '5', 'control: it is typed');
  assert.equal(canonicalJson(rule), before);
});

test('a column kind nobody measured is left as it was, and the spec check says what to look at', () => {
  const columns = [...COLUMNS, { schemaName: 'new_big', displayName: 'Big', type: 'BigInt' }, { schemaName: 'new_tags', displayName: 'Tags', type: 'MultiChoice', options: ['A'] }];
  const big = ruleOf(when('new_big', '5'));
  assert.match(notesOf(big, { columns })[0], /which type of value a BigInt column needs here is not known, so the value is sent as text/);
  assert.deepEqual(literalFor(when('new_big', '5', { dataType: 'Integer' }), { type: 'BigInt' }, 'Equals').code, '5');
  // The platform takes a comma out of a number: 12,5 would be 125. That goes out of no build, whatever kind the column is.
  for (const dataType of ['Decimal', 'Money', 'Integer']) assert.match(notesOf(ruleOf(when('new_big', '12,5', { dataType })), { columns })[0], /"12,5" is not a (whole )?number.*A build does not create this rule/);
  assert.doesNotMatch(notesOf(ruleOf(when('new_big', '125', { dataType: 'Integer' })), { columns })[0], /does not create/);
  for (const operator of ['On', 'NotOn', 'IsLessThan']) assert.deepEqual(notesOf(ruleOf({ field: 'new_due', operator, value: '2026-03-15' })), []);
});

test('On and NotOn with a time in the value: the spec check names the rule, the column and the day to write, and says what to do about a rule that is there', () => {
  const noteOf = (operator, value, { shape = (r) => r, ...more } = {}) => notesOf(shape(ruleOf({ field: 'new_due', operator, value, ...more })));
  const kept = '. A rule that is there already keeps its value: to change it, delete the rule in Maker and build again';
  for (const value of ['2026-03-15T10:30:00Z', '2026-03-15T10:30', '2026-03-15 10:30:00', '2026/3/15T10:30:00.500Z', '2026-03-15T23:30:00-05:00']) {
    assert.deepEqual(noteOf('On', value), [`business rule 'A rule': the condition on 'new_due': 'On' compares the day, and with a time of day in its value it never matches a record: write 2026-03-15${kept}`], value);
  }
  assert.match(noteOf('NotOn', '2026-03-15T10:30:00Z')[0], /'NotOn' compares the day, and with a time of day in its value it can match every record: write 2026-03-15\. /);
  // A declared rule follows the spec, so nothing has to be deleted.
  assert.match(noteOf('On', '2026-03-15T10:30:00Z', { shape: declared })[0], /: write 2026-03-15$/);
  assert.match(noteOf('On', '2026-03-15T10:30:00Z', { dataType: 'String' })[0], /^business rule 'A rule': .*leave dataType out\. 'On' compares the day/, 'neither note hides the other');
  // The value it names is one it is quiet about, and a moment is compared with the other operators.
  for (const [operator, value] of [['On', '2026-03-15'], ['NotOn', '2026-03-15'], ['Equals', '2026-03-15T10:30:00Z'], ['IsGreaterThan', '2026-03-15T10:30:00Z']]) assert.deepEqual(noteOf(operator, value), [], `${operator} ${value}`);
  // Live-measured: midnight acts the whole day on every kind of date column, and a date-only column cuts the time. Neither is named. What counts
  // is the moment that is sent: a zone can make midnight another time.
  const dateOnly = COLUMNS.map((c) => (c.schemaName === 'new_due' ? { ...c, dateTimeBehavior: 'DateOnly' } : c));
  const onDateOnly = (value) => notesOf(ruleOf({ field: 'new_due', operator: 'On', value }), { columns: dateOnly });
  for (const value of ['2026-03-15T00:00', '2026-03-15T00:00:00Z', '2026-03-15T00:00:00.000Z']) assert.deepEqual([noteOf('On', value), noteOf('NotOn', value), onDateOnly(value)], [[], [], []], value);
  assert.deepEqual(onDateOnly('2026-03-15T10:30:00Z'), []);
  assert.match(noteOf('On', '2026-03-15T00:00:00+02:00')[0], /never matches a record: write 2026-03-15/);
  assert.deepEqual(noteOf('On', '2026-03-15T02:00:00+02:00'), []);
  // A column that was there before, whose kind of date the spec does not say.
  const there = (columns) => notesOf(ruleOf({ field: 'new_due', operator: 'On', value: '2026-03-15T10:30:00Z' }), { columns, entity: { existing: true } });
  assert.match(there(COLUMNS)[0], /never matches a record, unless the column holds a date without a time: write 2026-03-15/);
  assert.match(there(COLUMNS.map((c) => (c.schemaName === 'new_due' ? { ...c, dateTimeBehavior: 'UserLocal' } : c)))[0], /never matches a record: write 2026-03-15/);
  const bad = noteOf('On', 'today');
  assert.match(bad[0], /"today" is not a date: write it as 2026-03-15\. A build does not create/, 'the form with a time is not offered for On');
});
for (const [path, shape] of PATHS) {
  test(`${path} with On and a time is created as it is written; the build warns when only the environment knew the column, and never about a rule that is there`, async () => {
    const rule = shape(ruleOf({ field: 'new_due', operator: 'On', value: '2026-03-15T10:30:00Z' }));
    const columns = COLUMNS.map(({ type, ...c }) => (c.schemaName === 'new_due' ? c : { ...c, type }));
    const said = (b) => b.warnings.filter((w) => /compares the day/.test(w));
    for (const [spec, times] of [[specWith([rule]), 0], [specWith([rule], { columns }), 1]]) { // 0: the spec check has said it
      const made = await sentBy(spec, { deployed: { new_due: 'DateTime' } });
      assert.deepEqual(made.sent, [['new_due', '2', '2026-03-15T10:30:00']]);
      assert.equal(said(made).length, times, made.warnings.join('\n'));
      if (times) assert.equal(said(made)[0], 'business rule "A rule" on new_ticket: the condition on \'new_due\': \'On\' compares the day, and with a time of day in its value it never matches a record, unless the column holds a date without a time: write 2026-03-15');
      const again = await build(spec, { wire: made.wire, dir: made.dir, deployed: { new_due: 'DateTime' } });
      assert.equal(again.err, undefined, textOf(again.err));
      assert.deepEqual([again.creates.length, said(again)], [0, []]);
      const checks = await verifyOver(made.wire, spec, { dir: made.dir, deployed: { new_due: 'DateTime' } });
      assert.ok(checks.checks.length && checks.checks.every((c) => c.ok !== false) && !/compares the day/.test(JSON.stringify(checks.checks)), JSON.stringify(checks.checks));
    }
  });
}

test('an operator that compares text, on a column that holds none, and an empty value of an action are left out and named', async () => {
  for (const [field, operator] of [['new_Count', 'Contains'], ['new_rate', 'BeginsWith'], ['new_done', 'On']]) {
    assert.match(await leftOut(ruleOf({ field, operator, value: '1' })), new RegExp(`'${operator}' compares text, and the column holds [^:]+: use Equals, DoesNotEqual`), `${field} ${operator}`);
  }
  for (const shape of [(r) => r, declared]) for (const value of ['', '  ']) {
    assert.match(await leftOut(shape(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field: 'new_notes', value }] }))), /^the action SetFieldValue on 'new_notes': an action needs a value, and this one is empty/);
  }
  assert.equal((await build(specWith([ruleOf({ field: 'new_owner', operator: 'Contains', value: '1' })]))).creates.length, 1, 'control: a text column');
});
test('a choice compared for anything but equality is left out and named', async () => {
  for (const operator of ['IsGreaterThan', 'Contains']) {
    assert.match(await leftOut(ruleOf({ field: 'new_status', operator, value: '1' })), new RegExp(`'${operator}' does not work on a choice: use Equals, DoesNotEqual, ContainsData or DoesNotContainData`));
  }
  assert.ok(literalFor(when('new_state', '1', { dataType: 'State' }), { type: 'State' }, 'IsLessThan').cannot);
});
test('a number that is the label of an option and the number of none is named: it is sent as the number', async () => {
  const columns = COLUMNS.map((c) => (c.type === 'Choice' ? { ...c, options: ['1', '5'] } : c));
  const rule = ruleOf(when('new_status', '5'));
  assert.match(notesOf(rule, { columns })[0], /"5" is the label of an option and the number of none, and is sent as a number: write the number of the option$/);
  assert.deepEqual((await sentBy(specWith([rule], { columns }))).sent, [['new_status', '10', '5']]);
  assert.deepEqual(notesOf(ruleOf(when('new_status', '100000001')), { columns }), []);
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
});

test('a create this version prepared is resumed typed', async () => {
  const wire = createWorkflowWire();
  wire.script((e) => /CreateProcess/.test(e.path), CANNOT_HOST);
  const rule = declared(ruleOf(when('new_Count', 42)));
  const first = await build(specWith([rule]), { wire });
  const again = await build(specWith([rule]), { wire, dir: first.dir });
  assert.equal(again.err, undefined, textOf(again.err));
  assert.deepEqual(again.creates.map(comparisons), [[['new_count', '5', '42']]]);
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
  assert.deepEqual(text.sent, [['new_owner', '14', 'ops']]);
  assert.equal(text.reads.length, 1, 'what the columns hold in the environment, before the create');
  const again = await build(specWith([rule]), { wire: text.wire, dir: text.dir });
  assert.deepEqual([again.reads, again.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path))], [[], []], 'the app as it is: nothing more');
});
