'use strict'; // @test area=features layer=root kind=behaviour
// What the ENVIRONMENT says decides about a business rule's values: a build keeps a column that is there with another type than the spec's,
// keeps the options a choice has, and never switches on a rule whose values would stop records from being saved. And what stays untouched:
// the maker's own copy of a rule in the workspace. Through the real engine, the real vendored SDK and an in-memory workflow table.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { literalFor, comparableDate } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
const { createRuleTyper } = require('../../../../../../plugins/model-apps/engine/features/process-flows/rule-column-types.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { runEntry } = require('../helpers/reach-cli.js');
const { COLUMNS, specWith, when, ruleOf, declared, PATHS, build, textOf, comparisons, notesOf, green, WRITES, ruleWarnings, setTo, madeBefore, verifyOver } = require('../helpers/rule-values.js');

const REFUSED = { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } };
// The spec with new_Count as another type.
const countAs = (type) => COLUMNS.map((c) => (c.schemaName === 'new_Count' ? { ...c, type } : c));
const PAIRS = [['Integer', 'String', '5', '14', 'text'], ['Text', 'Integer', '5', '5', 'a whole number'], ['Decimal', 'Money', '1.5', '7', 'a currency amount']];
for (const [name, shape] of PATHS) {
  for (const [said, has, value, code, words] of PAIRS) {
    test(`${name}: the spec says ${said} and the column is ${has}: the value is typed for the environment, with one warning and one request`, async () => {
      const rules = [shape(ruleOf(when('new_Count', value))), shape(ruleOf(when('new_Count', value), { name: 'Another rule' }))];
      const spec = specWith(rules, { columns: countAs(said) });
      const b = await green(spec, { deployed: { new_count: has } });
      assert.deepEqual(b.creates.map(comparisons), [[['new_count', code, value]], [['new_count', code, value]]]);
      assert.equal(b.reads.length, 1);
      assert.equal(ruleWarnings(b).length, 1);
      assert.ok(ruleWarnings(b)[0].startsWith(`business rules on new_ticket: column 'new_count' holds ${words} in the environment and `), ruleWarnings(b)[0]);
      const again = await green(spec, { wire: b.wire, dir: b.dir, deployed: { new_count: has } });
      assert.deepEqual([again.reads, WRITES(again), ruleWarnings(again)], [[], [], []], 'an app as it is makes no request more');
      const same = await green(spec);
      assert.deepEqual(ruleWarnings(same), [], 'control: the types agree');
      assert.notEqual(comparisons(same.creates[0])[0][1], code);
    });
  }
  test(`${name}: whether its action would stop records goes by the environment`, async () => {
    const rule = shape(setTo('new_Count', '5'));
    const out = await green(specWith([rule], { columns: countAs('Text') }), { deployed: { new_count: 'Decimal' } });
    assert.match(out.out.skipped.rulesLeftOut[0].why, /the action SetFieldValue on 'new_Count' holds a decimal number, written as text/);
    const made = await green(specWith([rule], { columns: countAs('Decimal') }), { deployed: { new_count: 'String' } });
    assert.deepEqual([made.creates.length, made.out.skipped.rulesLeftOut], [1, undefined]);
  });
  test(`${name} that is there: the build and verify call it harmful by the environment's type, never by the spec's`, async () => {
    const rule = shape(setTo('new_rate', '5'));
    const { wire, dir } = await madeBefore(rule);
    const text = { deployed: { new_rate: 'String' } };
    const b = await green(specWith([rule]), { wire, dir, ...text });
    assert.deepEqual([WRITES(b), ruleWarnings(b)], [[], []]);
    assert.ok((await verifyOver(wire, specWith([rule]), { dir, ...text })).checks.every((c) => c.present && !c.warning));
    // The other way round: the spec says text, and only the environment shows the fault.
    const spec = specWith([rule], { columns: COLUMNS.map((c) => (c.schemaName === 'new_rate' ? { ...c, type: 'Text' } : c)) });
    assert.ok((await verifyOver(wire, spec, { dir, deployed: { new_rate: 'Decimal' } })).checks.some((c) => !c.present && /holds a decimal number, written as text/.test(c.detail)));
    assert.match(ruleWarnings(await green(specWith([rule]), { wire, dir }))[0], /holds a decimal number/, 'control: the types agree');
  });
  // Off (the spec's type used for a column that is there): a decimal the spec calls text goes out as text, runs, and stops every record of the table.
  test(`${name}: a new one is left out while what its column holds cannot be read, whatever the spec says of it, and the next build creates it`, async () => {
    const SAID = "the condition on 'new_rate': what the column holds in the environment could not be read (HTTP 403). Run the build again: it creates the rule once that can be read";
    for (const type of ['Text', 'Decimal', undefined]) {
      const columns = COLUMNS.map((c) => (c.schemaName === 'new_rate' ? { ...c, type } : c));
      const other = shape(ruleOf({ field: 'new_owner', operator: 'ContainsData' }, { name: 'Without a value' }));
      const spec = specWith([shape(ruleOf(when('new_rate', '12.5'))), other], { columns });
      const wire = createWorkflowWire();
      wire.script((e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query), REFUSED);
      const dark = await green(spec, { wire, deployed: { new_rate: 'Decimal' } });
      assert.deepEqual(dark.creates.map((c) => c.body.Entity.name), ['Without a value'], `the spec says ${type}`);
      assert.deepEqual(dark.out.skipped.rulesLeftOut, [{ rule: 'new_ticket|A rule', why: SAID }]);
      const v = await verifyOver(wire, spec, { dir: dark.dir, insideBuild: true, environmentSkipped: dark.out.skipped, deployed: { new_rate: 'Decimal' } });
      assert.deepEqual([v.checks.filter((c) => !c.present), v.unverified], [[], [`business-rule:new_ticket.A rule (left out by the build: ${SAID})`]]);
      const next = await green(spec, { wire, dir: dark.dir, deployed: { new_rate: 'Decimal' } });
      assert.deepEqual([next.creates.map(comparisons), next.out.skipped.rulesLeftOut], [[[['new_rate', '3', '12.5']]], undefined]);
      assert.ok([...wire.rows.values()].every((r) => r.statecode === 1));
    }
  });
  test(`${name}: a column the spec gives no type is the environment's, and a table this run made has the spec's`, async () => {
    const untyped = COLUMNS.map((c) => (c.schemaName === 'new_Count' ? { schemaName: c.schemaName, displayName: c.displayName } : c));
    const rule = shape(ruleOf(when('new_Count', '5')));
    assert.deepEqual(comparisons((await green(specWith([rule], { columns: untyped }), { deployed: { new_count: 'Integer' } })).creates[0]), [['new_count', '5', '5']]);
    const fresh = await green(specWith([rule]), { createdTables: new Set(['new_ticket']), deployed: { new_count: 'String' } });
    assert.deepEqual([fresh.reads, comparisons(fresh.creates[0])], [[], [['new_count', '5', '5']]], 'a table this run made has the spec\'s columns');
  });
}

// --- a rule is never switched on with values known to stop records -------------------------------------------------------------------

const off = (wire) => Object.assign([...wire.rows.values()][0], { statecode: 0, statuscode: 1 });
test('a rule that is off is looked at before it is switched on, whatever the spec says of it now', async () => {
  const before = ruleOf(when('new_Count', 42));
  const { wire, dir } = await green(specWith([before], { columns: countAs('Text') }), { deployed: { new_count: 'String' } });
  off(wire);
  // The same rule compares nothing but text in the spec now; what is there still compares the whole number as text.
  const now = ruleOf(when('new_owner', 'x'));
  const b = await green(specWith([now]), { wire, dir });
  assert.deepEqual(WRITES(b), []);
  assert.match(ruleWarnings(b)[0], /is switched off and stays off: no record of new_ticket could be saved.*To have it on, delete it in Maker and build again: this version writes it right\. To leave it off, set its status to "Draft" in the spec$/);
  const v = await verifyOver(wire, specWith([now]));
  assert.deepEqual(v.checks.map((c) => c.present), [true], 'a build leaves it off as well, so verify on its own does not fail it');
  assert.match(v.checks[0].warning, /^switched off, so it does not run\. Switched on: no record of new_ticket.*To leave it off, set its status to "Draft" in the spec$/);
  // Both ways, to their end.
  const draft = await green(specWith([{ ...now, status: 'Draft' }]), { wire, dir });
  assert.deepEqual([WRITES(draft), ruleWarnings(draft)], [[], []]);
  assert.ok((await verifyOver(wire, specWith([{ ...now, status: 'Draft' }]))).checks.every((c) => c.present));
  wire.rows.clear();
  assert.deepEqual((await green(specWith([now]), { wire, dir })).creates.map(comparisons), [[['new_owner', '14', 'x']]]);
});
test('a rule that is off and right is switched on, for two requests more; one that cannot be read stays off until it can', async () => {
  const rule = ruleOf(when('new_Count', 42));
  const { wire, dir } = await green(specWith([rule]));
  for (const unread of [/RetrieveProcessWithWfomJson/, /\/Attributes$/]) {
    off(wire);
    // Typed as text, so that the answer about its column is what decides.
    const [row] = wire.rows.values();
    const right = row.wfom;
    row.wfom = right.replace(/"type":"5"/g, '"type":"14"');
    wire.script((e) => unread.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
    const dark = await green(specWith([rule]), { wire, dir });
    assert.deepEqual(WRITES(dark), []);
    assert.match(ruleWarnings(dark)[ruleWarnings(dark).length - 1], /is switched off and stays off: .*could not be read\. Run the build again to switch it on\. Before you do that in Maker, check that each value of the rule fits the type of its column$/);
    row.wfom = right;
  }
  const on = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(WRITES(on), [['PATCH', { statecode: 1, statuscode: 2 }]]);
  assert.deepEqual([on.reads.length, on.log.filter((c) => /RetrieveProcessWithWfomJson/.test(c.path)).length], [1, 1]);
});

// An app that was green before, and one read that fails: the build warns and ends green, its own verify too, and the next one switches it on.
test('a healthy rule that is off, and one read of it that fails: it stays off, is recorded, and nothing ends red', async () => {
  const rule = ruleOf(when('new_owner', 'x'));
  const made = await green(specWith([rule]));
  const odd = (wfom) => ({ statusCode: 200, body: { Entity: {}, WfomJson: wfom } });
  const [row] = made.wire.rows.values();
  const cut = (name) => JSON.stringify(JSON.parse(row.wfom, (k, v) => (k === name ? undefined : v)));
  // A comparison with one part of it gone: of a decimal written as text, which has to keep the rule off, and which no longer says so.
  const broken = (change) => JSON.stringify(JSON.parse(row.wfom, (k, v) => { if (v && /^BinaryExpression/.test(v.__class) && v.left && v.left.attributeName) { const c = { ...v, left: { ...v.left } }; change(c); return c; } return v; }));
  const parts = [(c) => { delete c.conditionOperatoroperator; }, (c) => { c.conditionOperatoroperator = '99'; }, (c) => { c.right = [null]; }, (c) => { c.right = [{}]; }, (c) => { c.right = []; }, (c) => { delete c.left.attributeName; }, (c) => { c.left.attributeName = ' '; }, (c) => { delete c.left.__class; }, (c) => { c.left = null; }];
  for (const [read, answer, why] of [
    ...parts.map((change) => [/RetrieveProcessWithWfomJson/, odd(broken(change)), 'its content could not be read']),
    [/RetrieveProcessWithWfomJson/, REFUSED, 'its content could not be read'],
    ...['{}', '[]', 'null', '', cut('conditionExpression'), cut('right'), cut('__class')].map((w) => [/RetrieveProcessWithWfomJson/, odd(w), 'its content could not be read']),
    [/\/Attributes$/, REFUSED, 'what its columns hold in the environment could not be read'],
    [/\/Attributes$/, { statusCode: 200, body: { value: [] } }, 'what its columns hold in the environment could not be read'],
  ]) {
    off(made.wire);
    made.wire.script((e) => read.test(e.path), answer);
    const b = await green(specWith([rule]), { wire: made.wire, dir: made.dir });
    const said = `${why}. Run the build again to switch it on. Before you do that in Maker, check that each value of the rule fits the type of its column`;
    assert.deepEqual(WRITES(b), [], JSON.stringify(answer.body));
    assert.deepEqual(ruleWarnings(b), [`business rule "A rule" on new_ticket is switched off and stays off: ${said}`]);
    assert.deepEqual(b.out.skipped.rulesLeftOut, [{ rule: 'new_ticket|A rule', why: `it is there, switched off, and stays off: ${said}`, off: true }]);
    const v = await verifyOver(made.wire, specWith([rule]), { insideBuild: true, environmentSkipped: b.out.skipped });
    assert.deepEqual([v.checks.filter((c) => !c.present), v.unverified], [[], [`business-rule:new_ticket.A rule (it is there, switched off, and stays off: ${said})`]]);
  }
  assert.deepEqual(WRITES(await green(specWith([rule]), { wire: made.wire, dir: made.dir })), [['PATCH', { statecode: 1, statuscode: 2 }]], 'the next build switches it on');
  assert.ok((await verifyOver(made.wire, specWith([rule]))).checks.every((c) => c.present));
});
test('a stored value for a column the spec no longer names needs that column\'s type before the rule is switched on', async () => {
  const { wire, dir } = await green(specWith([ruleOf(when('new_Count', 42))], { columns: countAs('Text') }), { deployed: { new_count: 'String' } });
  off(wire);
  const now = ruleOf(when('new_owner', 'x'));
  const spec = specWith([now], { columns: COLUMNS.filter((c) => c.schemaName !== 'new_Count') });
  wire.script((e) => /\/Attributes$/.test(e.path), REFUSED);
  const dark = await green(spec, { wire, dir, deployed: { new_count: 'Integer' } });
  assert.deepEqual([WRITES(dark), dark.out.skipped.rulesLeftOut[0].off], [[], true]);
  const seen = await green(spec, { wire, dir, deployed: { new_count: 'Integer' } });
  assert.deepEqual(WRITES(seen), []);
  assert.match(ruleWarnings(seen)[0], /the condition on 'new_count' holds a whole number, written as text/);
  // The same rule over a column that is text is right, and goes on.
  assert.deepEqual(WRITES(await green(spec, { wire, dir, deployed: { new_count: 'String' } })), [['PATCH', { statecode: 1, statuscode: 2 }]]);
});
test('a declared create is switched on only with its types known, whichever run sent it', async () => {
  const rule = declared(ruleOf(when('new_Count', 42)));
  const wire = createWorkflowWire();
  wire.script((e) => e.method === 'PATCH', { statusCode: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match.' } }, unapplied: true });
  const first = await build(specWith([rule]), { wire });
  assert.ok(first.err, 'control: its activation was refused');
  wire.script((e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query), REFUSED);
  const dark = await green(specWith([rule]), { wire, dir: first.dir });
  assert.deepEqual([[...wire.rows.values()].map((r) => r.statecode), dark.out.skipped.rulesLeftOut[0].off], [[0], true]);
  const b = await green(specWith([rule]), { wire, dir: first.dir });
  assert.deepEqual([[...wire.rows.values()].map((r) => r.statecode), b.out.skipped.rulesLeftOut], [[1], undefined]);
  // A create that was prepared and not sent is not sent while the types cannot be read.
  const held = createWorkflowWire();
  held.script(creating, CANNOT_HOST);
  const before = await build(specWith([rule]), { wire: held });
  held.script((e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query), REFUSED);
  const later = await green(specWith([rule]), { wire: held, dir: before.dir });
  assert.ok([...held.rows.values()].every((r) => r.statecode === 0));
  assert.equal(later.out.skipped.rulesLeftOut.length, 1);
  await green(specWith([rule]), { wire: held, dir: before.dir });
  assert.deepEqual([...held.rows.values()].map((r) => r.statecode), [1]);
});

const CANNOT_HOST = { statusCode: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, unapplied: true };
const creating = (e) => /CreateProcess/.test(e.path);
// One that was prepared and not sent: business-rule-recorded-creates.test.js.
for (const [what, answer, more] of [['sent without an answer', { error: 'socket hang up' }, {}]]) {
  test(`a create an earlier version typed wrong and ${what} ends as a Draft that is never switched on; the build names it and goes on`, async () => {
    const wire = createWorkflowWire();
    const rule = declared(ruleOf(when('new_Count', 42)));
    const other = declared(ruleOf(when('new_owner', 'x'), { name: 'Another rule' }));
    wire.script(creating, answer);
    // An earlier version typed a value by the declaration alone; over a column of text that is exactly this content.
    const first = await build(specWith([rule], { columns: countAs('Text') }), { wire, deployed: { new_count: 'String' } });
    const why = /^it is there, switched off, and stays off: no record of new_ticket could be saved while this rule is on: the condition on 'new_Count' holds a whole number, written as text\. To have it on, delete it in Maker, build once with the rule taken out of the spec, then put it back and build again: this version writes it right\. It harms nothing while it is off$/i;
    for (const run of [1, 2]) {
      const b = await green(specWith([rule, other]), { wire, dir: first.dir, ...more });
      assert.deepEqual(b.out.skipped.rulesLeftOut.map((x) => [x.rule, x.off, why.test(x.why)]), [['new_ticket|A rule', true, true]], JSON.stringify(b.out.skipped.rulesLeftOut));
      assert.deepEqual([...wire.rows.values()].map((r) => [r.name, r.statecode]).sort(), [['A rule', 0], ['Another rule', 1]], `run ${run}`);
      const v = await verifyOver(wire, specWith([rule, other]), { dir: first.dir, insideBuild: true, environmentSkipped: b.out.skipped });
      assert.ok(v.checks.every((c) => c.present), JSON.stringify(v.checks));
      assert.ok(v.unverified.some((u) => u.startsWith('business-rule:new_ticket.A rule (it is there, switched off')), v.unverified.join('\n'));
    }
    // The way it names, to its end.
    for (const [id, r] of wire.rows) if (r.name === 'A rule') wire.rows.delete(id);
    await green(specWith([other]), { wire, dir: first.dir });
    const again = await green(specWith([rule, other]), { wire, dir: first.dir });
    assert.deepEqual([again.creates.map(comparisons), again.out.skipped.rulesLeftOut], [[[['new_count', '5', '42']]], undefined]);
    assert.ok([...wire.rows.values()].every((r) => r.statecode === 1));
  });
}
test('a create this version prepared, and one an earlier version typed right, are finished and switched on', async () => {
  for (const made of [(r) => specWith([r]), (r) => specWith([{ ...r, conditions: [{ ...r.conditions[0], dataType: 'Integer' }] }])]) {
    const wire = createWorkflowWire();
    wire.script(creating, CANNOT_HOST);
    const spec = made(declared(ruleOf(when('new_Count', 42))));
    const first = await build(spec, { wire });
    const b = await green(spec, { wire, dir: first.dir });
    assert.deepEqual([b.out.skipped.rulesLeftOut, [...wire.rows.values()].map((r) => r.statecode)], [undefined, [1]]);
  }
});

// --- the workspace is the maker's ------------------------------------------------------------------------------------------------------

const filesOf = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile());
for (const [name, shape] of PATHS) {
  test(`${name}: a hand edit of its local copy is still there after the build and verify looked at the rule`, async () => {
    const sdkDir = makeTempDir('rule-workspace-');
    const rule = shape(setTo('new_rate', '12.5'));
    const { wire, dir } = await madeBefore(rule, { sdkDir });
    const { sdkOver } = require('../helpers/managed-wire.js');
    const { sdk } = await sdkOver(wire, { workspaceDir: sdkDir });
    const id = [...wire.rows.keys()][0];
    await sdk.fetchArtifact('businessRule', id, { overwrite: true });
    await sdk.updateElement('businessRule', id, '/description', 'written by hand');
    const edited = () => filesOf(sdkDir).filter((f) => fs.readFileSync(f, 'utf8').includes('written by hand')).map((f) => [f, fs.readFileSync(f, 'utf8')]);
    const before = edited();
    assert.notEqual(before.length, 0, 'control: the edit is in the workspace');
    const looks = () => wire.log.filter((c) => /RetrieveProcessWithWfomJson/.test(c.path)).length;
    const mark = looks();
    const b = await build(specWith([rule]), { wire, dir, sdkDir });
    if (name === 'a declared rule') assert.match(textOf(b.err), /local|workspace/i, 'a build stops at an unsent edit of a declared rule, as before');
    else {
      assert.match(ruleWarnings(b)[0], /holds a decimal number, written as text/);
      assert.equal(looks(), mark + 1, 'control: it was read');
    }
    await verifyOver(wire, specWith([rule]), { dir });
    assert.deepEqual(edited(), before);
  });
}

// --- dates are moments -----------------------------------------------------------------------------------------------------------------

// The platform keeps a date with its time and without a zone: 2026-03-15 as 2026-03-15T00:00:00, 10:30:00Z as 10:30:00.
const asStored = (wfom) => wfom.replace(/"(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d)(:\d\d)?(\.\d+)?Z?)?"/g, (all, day, time = '00:00', seconds = ':00', fraction = '') => `"${day}T${time}${seconds}${fraction.replace(/\.?0+$/, '')}"`);
const DATES = [['2026-03-15', '2026-03-16'], ['2026-03-15T10:30:00Z', '2026-03-15T10:31:00Z'], ['2026-03-15T10:30:00+02:00', '2026-03-15T10:30:00+03:00'], ['2026-03-15T10:30:00.1234567+02:00', '2026-03-15T10:30:00.1234568+02:00']];
test('a date the platform gives back in another form is the same date: in the proof, in an adoption and in verify', async () => {
  for (const [value, other] of DATES) {
    const plain = ruleOf(when('new_due', value), { actions: [{ type: 'SetVisibility', field: 'new_notes', visible: false }] });
    const wire = createWorkflowWire({ rewrite: asStored });
    const made = await green(specWith([declared(plain)]), { wire });
    assert.match([...wire.rows.values()][0].wfom, /2026-03-15T\d\d:30:00|2026-03-15T00:00:00/, 'control: rewritten');
    assert.deepEqual(WRITES(await green(specWith([declared(plain)]), { wire, dir: made.dir })), []);
    assert.ok((await verifyOver(wire, specWith([declared(plain)]), { dir: made.dir })).checks.every((c) => c.present), value);
    const loose = createWorkflowWire({ rewrite: asStored });
    await green(specWith([plain]), { wire: loose });
    const authorizedAdoption = new Set(['rule:new_ticket/A rule']);
    assert.match(textOf((await build(specWith([declared(ruleOf(when('new_due', other)))]), { wire: loose, authorizedAdoption })).err), /names its whole current body/, `${value} is not ${other}`);
    assert.deepEqual(WRITES(await green(specWith([declared(plain)]), { wire: loose, authorizedAdoption })), []);
  }
});
test('dates are compared by the moment, and a zone that does not exist is a wrong value, never a failure', async () => {
  for (const [a, b] of [['2026-03-15', '2026-03-15T00:00:00.000Z'], ['2026-03-15T10:30Z', '2026-03-15T10:30:00'], ['2026-03-15T01:30:00+02:00', '2026-03-14T23:30:00'], ['2026-03-15T10:30:00.1200', '2026-03-15T10:30:00.12']]) assert.equal(comparableDate(a), comparableDate(b));
  for (const text of ['soon', '2026-02-30', '2026-03-15T10:30:00+24:00']) assert.equal(comparableDate(text), text);
  const due = (value) => literalFor({ value }, { type: 'DateTime' }, 'Equals');
  assert.equal(due('2026-03-15T01:30:00.1234567+02:00').text, '2026-03-14T23:30:00.1234567');
  assert.equal(due('2026-03-15T10:30:00+14:00').cannot, undefined);
  for (const zone of ['+24:00', '+14:01', '-02:60']) assert.match(due(`2026-03-15T10:30:00${zone}`).cannot, /is not a date/);
  const rule = ruleOf(when('new_due', '2026-03-15T10:30:00+24:00'));
  assert.match(notesOf(rule)[0], /is not a date/);
  assert.match((await green(specWith([rule]))).out.skipped.rulesLeftOut[0].why, /is not a date/);
});

test('a run that was ended while it asks for the kind of a date column ends there, and is no failed read; a failed read leaves the rule out', async () => {
  const due = ruleOf({ field: 'new_due', operator: 'On', value: '2026-03-15T10:30:00Z' });
  const over = (thrown) => createRuleTyper({ spec: specWith([due]), client: { get: async (url) => {
    if (/DateTimeAttributeMetadata/.test(url)) throw thrown;
    return { status: 200, body: { value: [{ LogicalName: 'new_due', AttributeType: 'DateTime' }, { LogicalName: 'new_notes', AttributeType: 'Memo' }].filter((r) => url.includes(r.LogicalName)) } };
  } } }).valuesOf(due);
  const ended = Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
  await assert.rejects(over(ended), (err) => err === ended);
  assert.match((await over(new Error('socket hang up')))(due.conditions[0]).cannot, /could not be read \(the read failed\)/);
});

// --- the options of a choice -----------------------------------------------------------------------------------------------------------

const option = (Value, Label) => ({ Value, Label: { LocalizedLabels: [{ Label, LanguageCode: 1033 }], UserLocalizedLabel: { Label, LanguageCode: 1033 } } });
const choiceRow = (options, more = {}) => ({ LogicalName: 'new_status', OptionSet: { Options: options, ...more } });
const optionsAsked = (e) => /PicklistAttributeMetadata/.test(e.path);
test('a label counts only among all the options: an answer that is part, doubled or without a number leaves the rule out with the reason', async () => {
  const closed = [option(7, 'Closed')];
  const rule = ruleOf(when('new_status', 'Closed'));
  for (const value of [
    [choiceRow(closed, { 'Options@odata.nextLink': 'https://contoso.crm.dynamics.com/next' })],
    [choiceRow([option(null, 'Closed')])],
    [choiceRow([...closed, option(7, 'Other')])],
    [choiceRow(closed), choiceRow([option(8, 'Closed')])],
    [choiceRow(closed, { 'Options@odata.count': 2 })],
    [choiceRow([...closed, { Value: 8 }])],
    [choiceRow([...closed, { Value: 8, Label: { LocalizedLabels: [], UserLocalizedLabel: null } }])],
    [choiceRow([...closed, option(8, ' ')])],
  ]) {
    const wire = createWorkflowWire();
    wire.script(optionsAsked, { statusCode: 200, body: { value } });
    const b = await green(specWith([rule]), { wire });
    assert.equal(b.creates.length, 0, JSON.stringify(value));
    assert.match(b.out.skipped.rulesLeftOut[0].why, /"Closed" could not be looked up among the options of the column \(the answer was not a whole list of options\): write the number of the option/);
  }
  const wire = createWorkflowWire();
  wire.script(optionsAsked, { statusCode: 200, body: { '@odata.count': 1, value: [choiceRow(closed, { 'Options@odata.count': 1 })] } });
  assert.deepEqual((await green(specWith([rule]), { wire })).creates.map(comparisons), [[['new_status', '10', '7']]], 'control: a whole answer');
});
const LABEL_NUMBER = (b) => b.warnings.filter((w) => /number of none/.test(w));
async function overOptions(spec, answer = { statusCode: 200, body: { value: [choiceRow([option(100000000, '5'), option(7, 'Closed')])] } }) {
  const wire = createWorkflowWire();
  wire.script(optionsAsked, answer);
  const b = await green(spec, { wire, deployed: { new_status: 'Picklist' } });
  return { ...b, asked: b.log.filter(optionsAsked).length, said: LABEL_NUMBER(b), sent: b.creates.flatMap(comparisons) };
}
for (const [name, shape] of PATHS) {
  for (const [kind, only] of [['whose shared list the spec only names', { type: 'Choice', globalChoice: 'new_state' }], ['the spec lists without a type', {}]]) {
    test(`${name}: a quoted number that is the label of an option, of a choice ${kind}, is named by the build, which alone can know it`, async () => {
      const more = { columns: COLUMNS.map((c) => (c.type === 'Choice' ? { schemaName: c.schemaName, displayName: 'Status', ...only } : c)), entity: { existing: true } };
      const rule = (value) => shape(ruleOf(when('new_status', value)));
      const spec = (value) => specWith([rule(value)], more);
      assert.deepEqual(notesOf(rule('5'), more), [], 'the spec check cannot know');
      const b = await overOptions(spec('5'));
      assert.deepEqual(b.said, ['business rule "A rule" on new_ticket: the condition on \'new_status\': "5" is the label of an option and the number of none, and is sent as a number: write the number of the option']);
      assert.deepEqual([b.asked, b.sent], [1, [['new_status', '10', '5']]]);
      const again = await green(spec('5'), { wire: b.wire, dir: b.dir, deployed: { new_status: 'Picklist' } });
      assert.deepEqual([again.log.filter(optionsAsked).length, LABEL_NUMBER(again)], [0, []], 'a rule that is there');
      // The number of an option; a bare number, which needs no request; and a list nobody could read, which stops nothing.
      const number = await overOptions(spec('7'));
      assert.deepEqual([number.asked, number.said, number.sent], [1, [], [['new_status', '10', '7']]]);
      const bare = await overOptions(spec(7));
      assert.deepEqual([bare.asked, bare.said, bare.sent], [0, [], [['new_status', '10', '7']]]);
      const dark = await overOptions(spec('5'), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
      assert.deepEqual([dark.said, dark.sent], [[], [['new_status', '10', '5']]]);
    });
  }
  test(`${name}: what the spec check has said of a choice the build does not say again`, async () => {
    const more = { columns: COLUMNS.map((c) => (c.type === 'Choice' ? { ...c, options: ['5', 'Closed'] } : c)) };
    const rule = shape(ruleOf(when('new_status', '5')));
    assert.equal(notesOf(rule, more).length, 1);
    assert.deepEqual((await overOptions(specWith([rule], more))).said, []);
  });
}
test('the options of a table this run made are read again while the platform does not know the table, and a failure is not kept for the next rule', async () => {
  const columns = COLUMNS.map((c) => (c.type === 'Choice' ? { schemaName: c.schemaName, displayName: 'Status', type: 'Choice', globalChoice: 'new_state' } : c));
  const globalChoices = [{ name: 'new_state', displayName: 'State', options: ['New', 'Closed'] }];
  const rules = [ruleOf(when('new_status', 'Closed')), ruleOf(when('new_status', 'Closed'), { name: 'Another rule' })];
  const LAG = { statusCode: 400, body: { error: { code: '0x80041102', message: "The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 1 and timestamp 1" } } };
  const whole = { statusCode: 200, body: { value: [choiceRow([option(7, 'Closed')])] } };
  const run = async (answers, more) => {
    const wire = createWorkflowWire();
    for (const answer of answers) wire.script(optionsAsked, answer);
    return green(specWith(rules, { columns, globalChoices }), { wire, createdTables: new Set(['new_ticket']), ...more });
  };
  let again = 0;
  const waited = await run([LAG, whole], { retryFreshRead: async () => { again += 1; return true; } });
  assert.deepEqual([again, waited.creates.map(comparisons)], [1, [[['new_status', '10', '7']], [['new_status', '10', '7']]]]);
  const dark = await run([{ statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } }, whole]);
  assert.deepEqual([dark.out.skipped.rulesLeftOut.length, dark.creates.length], [1, 1]);
});

// --- verify ------------------------------------------------------------------------------------------------------------------------------

const recommend = (more) => declared(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'Recommendation', field: 'new_notes', recommendationTitle: 'Hint', messageText: 'Say why', ...more, applyActions: [{ key: 'p', field: 'new_notes', value: 'because' }] }] }));
test('a changed acceptance text of a rule recorded without one is an edit to verify as it is to the build', async () => {
  const has = recommend({ acceptanceText: 'Use it' });
  const { wire, dir } = await green(specWith([has]));
  for (const file of filesOf(dir).filter((f) => f.endsWith('.json') && fs.readFileSync(f, 'utf8').includes('"acceptanceText"'))) {
    fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => (k === 'acceptanceText' ? undefined : v))));
  }
  const say = async (text) => (await verifyOver(wire, specWith([recommend({ acceptanceText: text })]), { dir })).checks.filter((c) => !c.present).map((c) => c.detail);
  assert.match((await say('Take it')).join(), /rule-declaration-changed: the spec's declaration changes 'a0'/);
  assert.match(textOf((await build(specWith([recommend({ acceptanceText: 'Take it' })]), { wire, dir })).err), /the declaration changes 'a0'/);
  assert.deepEqual(await say('Use it'), []);
});
test('of two recommendations alike but for what they change, each is held to its own acceptance text', async () => {
  const pair = (a, b) => declared({ ...recommend({}), actions: [['a', a, 'because'], ['b', b, 'since']].map(([key, acceptanceText, value]) => ({ key, type: 'Recommendation', field: 'new_notes', recommendationTitle: 'Hint', messageText: 'Say why', ...(acceptanceText ? { acceptanceText } : {}), applyActions: [{ key: `${key}p`, field: 'new_notes', value }] })) });
  const { wire, dir } = await green(specWith([pair('Use it', 'Take it')]));
  for (const file of filesOf(dir).filter((f) => f.endsWith('.json') && fs.readFileSync(f, 'utf8').includes('"acceptanceText"'))) {
    fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => (k === 'acceptanceText' ? undefined : v))));
  }
  const swapped = specWith([pair('Take it', 'Take it')]);
  assert.ok((await verifyOver(wire, swapped, { dir })).checks.some((c) => !c.present && /changes 'a'/.test(c.detail) && !/changes 'b'/.test(c.detail)));
  assert.match(textOf((await build(swapped, { wire, dir })).err), /the declaration changes 'a'\./);
  const right = specWith([pair('Use it', 'Take it')]);
  assert.ok((await verifyOver(wire, right, { dir })).checks.every((c) => c.present));
  assert.deepEqual(WRITES(await green(right, { wire, dir })), []);
});
test('a rule that would be created and is not there is missing; one this version leaves out is unverified, and no build is said to have left it out', async () => {
  const wire = createWorkflowWire();
  const missing = await verifyOver(wire, specWith([ruleOf(when('new_Count', 5))]));
  assert.deepEqual([missing.checks.map((c) => c.present), missing.unverified], [[false], []]);
  const left = await verifyOver(wire, specWith([setTo('new_rate', '12.5')]));
  assert.deepEqual(left.checks, []);
  assert.match(left.unverified[0], /^business-rule:new_ticket\.A rule \(is not there, and this version leaves such a rule out because records of new_ticket/);
  assert.doesNotMatch(left.unverified[0], /by the build/);
  // By the environment's type, as the build decides it.
  const text = await verifyOver(wire, specWith([setTo('new_rate', '12.5')]), { deployed: { new_rate: 'String' } });
  assert.deepEqual(text.checks.map((c) => c.present), [false]);
});
for (const [name, shape] of PATHS) {
  test(`${name} whose action only sets nothing is a warning of verify on its own, and one that stops records fails it`, async () => {
    const rule = shape(setTo('new_price', '5'));
    const { wire, dir } = await green(specWith([rule]));
    const alone = await verifyOver(wire, specWith([rule]), { dir });
    assert.ok(alone.checks.every((c) => c.present), JSON.stringify(alone.checks));
    assert.deepEqual(alone.checks.filter((c) => c.warning).map((c) => c.warning), ["the action SetFieldValue on 'new_price' sets nothing: it holds a currency amount, written as text, which the platform ignores. Set the column another way; the rule harms nothing as it is"]);
    const both = shape({ ...setTo('new_price', '5'), name: 'Both', actions: [...setTo('new_price', '5').actions, ...setTo('new_rate', '1').actions] });
    const b = await madeBefore(both);
    assert.ok((await verifyOver(b.wire, specWith([both]), { dir: b.dir })).checks.some((c) => !c.present && /sets nothing.*records of new_ticket it applies to could not be saved/.test(c.detail)));
  });
}
// What Maker's rule designer stores for how much a column is needed: '0' not required, '1' required, '2' recommended. Changed on the rule that is there.
const REQUIRE = (required = true, more = {}) => ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetBusinessRequired', field: 'new_Price', required }], ...more });
const levelled = (wire, level, name = 'A rule') => {
  const row = [...wire.rows.values()].find((r) => r.name === name);
  const wfom = JSON.parse(row.wfom);
  let steps = 0;
  const walk = (n) => { if (!n || typeof n !== 'object') return; if (String(n.__class).startsWith('SetFieldRequiredLevelStep:')) { n.requiredLevel = level; steps += 1; } Object.values(n).forEach(walk); };
  walk(wfom);
  assert.ok(steps, 'the rule has such a step');
  row.wfom = JSON.stringify(wfom);
};
const warningsOf = (v) => v.checks.filter((c) => c.warning).map((c) => [c.kind, c.present, c.warning]);
for (const [name, shape] of PATHS) {
  const kind = shape === declared ? 'managed-rule' : 'business-rule';
  test(`${name} whose action was changed from required to recommended in Maker is a warning of the verify command, and no build changes or names it`, async () => {
    const rule = shape(REQUIRE());
    const { wire, dir } = await green(specWith([rule]));
    const healthy = await verifyOver(wire, specWith([rule]), { dir });
    assert.deepEqual([warningsOf(healthy), healthy.unverified], [[], []]);

    levelled(wire, '2');
    const said = await verifyOver(wire, specWith([rule]), { dir });
    assert.deepEqual([warningsOf(said), said.unverified], [[[kind, true, "it makes 'new_price' recommended, and the App Spec has it required. A build does not change that: set it back in the rule in Power Apps"]], []]);
    assert.deepEqual([said.checks.length, said.reads], [healthy.checks.length, healthy.reads], 'the same checks by the same requests');
    assert.equal(said.reads, shape === declared ? 2 : 1, 'a declared rule is asked for its stored levels once more');
    assert.deepEqual(warningsOf(await verifyOver(wire, specWith([rule]), { dir, insideBuild: true })), []);
    assert.deepEqual(WRITES(await green(specWith([rule]), { wire, dir })), []);


    levelled(wire, '1');
    assert.deepEqual(warningsOf(await verifyOver(wire, specWith([rule]), { dir })), []);
  });
}
// The command itself, from its entry: the app in one in-memory organisation, whose rules are the ones of the workflow table.
test('the verify command says the level of each rule once, on its check, and counts it; it passes with the same checks', { timeout: 120000 }, async () => {
  const rules = [REQUIRE(), declared(REQUIRE(true, { name: 'A declared rule' }))];
  const spec = specWith(rules);
  const { wire, dir } = await green(spec);
  const org = createLifecycleOrg({ origin: ORIGIN });
  const harness = createLifecycleHarness(org, makeTempDir('rule-level-'));
  assert.equal((await harness.build(specWith([]), { verify: false })).result.ok, true);
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const verify = async () => {
    const mark = wire.log.length;
    const run = await runEntry('verify-model-app.js', { argv: ['--env', ORIGIN, '--spec', `@${specPath}`, '--workspace', dir], request: (req) => (/\/workflows[(?]/.test(req.url) ? wire.request(req) : org.request(req)) });
    assert.equal(run.thrown, null, run.thrown && run.thrown.stack);
    return { code: run.exitCode || 0, result: run.payload, text: run.stderr + run.processStderr, rules: wire.log.length - mark };
  };
  const healthy = await verify();
  assert.deepEqual([healthy.code, healthy.result.ok], [0, true], healthy.text);
  assert.doesNotMatch(healthy.text, /\u26a0|recommended/);

  levelled(wire, '2');
  levelled(wire, '2', 'A declared rule');
  const said = await verify();
  assert.deepEqual([said.code, said.result.ok, said.result.present, said.result.total, said.rules], [0, true, healthy.result.total, healthy.result.total, healthy.rules]);
  const lines = said.text.split('\n').filter((line) => /recommended/.test(line));
  assert.deepEqual(lines.map((line) => line.replace(/ \([0-9a-f-]{36}\)/, '')), [
    "  \u26a0 business-rule: new_ticket.A rule \u2014 it makes 'new_price' recommended, and the App Spec has it required. A build does not change that: set it back in the rule in Power Apps",
    "  \u26a0 managed-rule: new_ticket/A declared rule \u2014 it makes 'new_price' recommended, and the App Spec has it required. A build does not change that: set it back in the rule in Power Apps",
  ], said.text);
  assert.match(said.text, new RegExp(`verify PASS \\(${healthy.result.total}/${healthy.result.total} present, 2 warnings\\)`));
  assert.equal(said.result.warnings.filter((w) => /recommended/.test(w)).length, 2);
});
test('which level of a rule verify names: that of a column both have an action for, in the branch the spec writes, of a rule that runs as the spec has it', async () => {
  const optional = REQUIRE(false);
  const { wire, dir } = await green(specWith([optional]));
  levelled(wire, '1');
  assert.match(warningsOf(await verifyOver(wire, specWith([optional]), { dir }))[0][2], /^it makes 'new_price' required, and the App Spec has it not required\. /);
  levelled(wire, '9');
  assert.deepEqual(warningsOf(await verifyOver(wire, specWith([optional]), { dir })), [], 'a level nobody knows');
  levelled(wire, '2');
  const other = { ...optional, actions: [{ type: 'SetBusinessRequired', field: 'new_rate', required: true }] };
  assert.deepEqual(warningsOf(await verifyOver(wire, specWith([other]), { dir })), []);
  const row = [...wire.rows.values()][0];
  row.statecode = 0;
  const off = await verifyOver(wire, specWith([optional]), { dir });
  assert.deepEqual([off.checks.map((c) => [c.present, c.detail]), warningsOf(off)], [[[false, 'deployed but DRAFT \u2014 the rule does not run']], []]);

  // An "otherwise" somebody added in Maker stands in a second branch and is not the spec's action.
  const doc = JSON.parse(row.wfom);
  const branches = doc.steps.list[0].steps.list;
  branches.push({ ...structuredClone(branches[0]), conditionExpression: undefined });
  branches[0].steps.list[0].requiredLevel = '0';
  Object.assign(row, { statecode: 1, wfom: JSON.stringify(doc) });
  assert.deepEqual(warningsOf(await verifyOver(wire, specWith([optional]), { dir })), []);
});
test('a declared rule whose stored levels cannot be read is said as not decided, and passes', async () => {
  const rule = declared(REQUIRE());
  const { wire, dir } = await green(specWith([rule]));
  let reads = 0;
  const answer = wire.request.bind(wire);
  const refusing = { ...wire, request: async (...args) => (/RetrieveProcessWithWfomJson/.test(JSON.stringify(args)) && (reads += 1) === 2 ? { statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: '0x80040220', message: 'no privilege' } }) } : answer(...args)) };
  const v = await verifyOver(refusing, specWith([rule]), { dir });
  assert.ok(v.checks.every((c) => c.present && !c.warning));
  assert.match(v.unverified.join('|'), /^managed-rule:[^|]* \(whether it still requires its columns could not be read: [^|]*\)$/);
});
