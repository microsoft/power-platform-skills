'use strict'; // @test area=features layer=root kind=behaviour
// Business rules whose values the SDK this plugin carries cannot write right (engine/contract/rule-settlement.js BUNDLED_SDK), and rules an
// earlier version wrote wrong. A new one that would stop records of its table from being saved is left out and named; one that is there
// stays as it is, with a way on; verify tells the same fault in the same words. Every way a message names is followed here to its end,
// through the real engine, the real vendored SDK and an in-memory workflow table (helpers/workflow-wire.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { BUNDLED_SDK } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
const { printRulesLeftOut } = require('../../../../../../plugins/model-apps/engine/build/build-console.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readVerifyManifest } = require('../../../../../../plugins/model-apps/scripts/host/declared-form-io.js');
const { readerFor, isolatedReaderFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { sdkOver, clientOver } = require('../helpers/managed-wire.js');
const { COLUMNS, specWith, when, ruleOf, declared, PATHS, build, textOf, comparisons, writtenValues, notesOf } = require('../helpers/rule-values.js');

const WRITES = (b) => b.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)).map((c) => [c.method, c.body]);
const green = async (spec, opts) => { const b = await build(spec, opts); assert.equal(b.err, undefined, textOf(b.err)); return b; };
// As with a bundle that keeps the type of an action's value: what an earlier version of this plugin did too, since it created such rules.
const SHIPPED = BUNDLED_SDK.typesActionValues;
const asIfTyped = async (fn) => { BUNDLED_SDK.typesActionValues = true; try { return await fn(); } finally { BUNDLED_SDK.typesActionValues = SHIPPED; } };
// A spec over the same rule whose columns are text: the content an earlier version gave a condition without a fitting dataType.
const overText = (rule) => specWith([rule], { columns: COLUMNS.map((c) => (/Count|rate/.test(c.schemaName) ? { ...c, type: 'Text' } : c)) });
const setTo = (field, value, type = 'SetFieldValue') => ruleOf(when('new_owner', 'x'), { actions: [{ type, field, value }] });
const ruleWarnings = (b) => b.warnings.filter((w) => /business rule/.test(w));

async function verifyOver(wire, spec, { dir, insideBuild, environmentSkipped } = {}) {
  const { sdk } = await sdkOver(wire);
  const cli = readerFor(sdk, 'new_brapp', { isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) });
  const read = { findTable: async () => ({ logicalName: 'new_ticket' }), findColumns: async () => COLUMNS.map((c) => c.schemaName.toLowerCase()), queryRecords: cli.queryRecords, sitemapXml: async () => '', declaredRule: cli.declaredRule };
  const mark = wire.log.length;
  const managedManifest = dir && readVerifyManifest({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'new_brapp', solutionUniqueName: 'BR' });
  const v = await verifySpec(spec, read, { managedManifest, insideBuild, environmentSkipped });
  const of = (c) => c.kind === 'business-rule' || c.kind === 'managed-rule';
  return { checks: v.checks.filter(of), unverified: (v.unverified || []).filter((u) => /rule/.test(u)), log: wire.log.slice(mark), reads: wire.log.slice(mark).filter((c) => /RetrieveProcessWithWfomJson/.test(c.path)).length, rule: wire.log.slice(mark).filter((c) => /^workflows/i.test(c.path)).length };
}

// The one place that says what the SDK does, held to the SDK. When a bundle that keeps the type comes in, this fails until BUNDLED_SDK says so.
test('what the plugin takes its SDK to do with the type of an action\'s value is what the vendored SDK does', async () => {
  const rule = declared(ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field: 'new_rate', value: '12.5' }, { type: 'SetDefaultValue', field: 'new_ratio', value: '3.25' }] }));
  const b = await asIfTyped(() => green(specWith([rule])));
  const types = writtenValues(b.creates[0].body.WfomJson).map(([, type]) => type);
  assert.deepEqual(types, SHIPPED ? ['3', '4'] : ['14', '14'], 'BUNDLED_SDK.typesActionValues is not what the vendored bundle does');
});

const BREAKS = [['new_rate', '12.5', 'a decimal number'], ['new_ratio', 3.25, 'a floating point number'], ['new_due', '2026-03-15', 'a date'], ['new_done', true, 'yes or no']];
for (const [path, shape] of PATHS) {
  test(`${path} whose action would stop records from being saved is left out and named; the rest is built, and the app stays green`, async () => {
    const other = shape(ruleOf(when('new_Count', 5), { name: 'Another rule' }));
    for (const [field, value, words] of BREAKS) {
      const rule = shape(setTo(field, value));
      const why = `records of new_ticket it applies to could not be saved while this rule is on: the action SetFieldValue on '${field}' holds ${words}, written as text`;
      const b = await green(specWith([rule, other]));
      assert.deepEqual(b.creates.map((c) => c.body.Entity.name), ['Another rule']);
      assert.deepEqual(b.out.skipped.rulesLeftOut.map((x) => [x.rule, x.why.split('. ')[0]]), [['new_ticket|A rule', why]]);
      assert.deepEqual(b.out.skipped.businessRules, [], 'not a rule this environment cannot host');
      const lines = [];
      printRulesLeftOut(b.out.skipped, (l) => lines.push(l));
      assert.match(lines.join('\n'), /1 business rule was left out:\n {2}\u2298 new_ticket: A rule \u2014 records of new_ticket it applies to could not be saved/);
      const [note, ...more] = notesOf(rule);
      assert.deepEqual(more, []);
      assert.ok(note.includes(`${why}. A build does not create this rule. Take the action out of it`), note);
      // Verify names it with the reason, in the build and on its own, and never as missing.
      for (const opts of [{ insideBuild: true, environmentSkipped: b.out.skipped }, {}]) {
        const v = await verifyOver(b.wire, specWith([rule, other]), { dir: b.dir, ...opts });
        assert.ok(v.checks.every((c) => c.present), JSON.stringify(v.checks));
        assert.deepEqual(v.unverified.map((u) => u.startsWith(`business-rule:new_ticket.A rule (left out by the build: ${why}`)), [true], v.unverified.join('\n'));
      }
      if (field !== 'new_rate') continue;
      // The ways on: with the action taken out it is created, and so it is once the SDK can write the value.
      const without = shape(ruleOf(when('new_owner', 'x')));
      assert.equal((await green(specWith([without, other]), { wire: b.wire, dir: b.dir })).creates.length, 1);
      const later = await green(specWith([rule, other]));
      assert.equal((await asIfTyped(() => green(specWith([rule, other]), { wire: later.wire, dir: later.dir }))).creates.length, 1);
    }
  });
  test(`${path} whose action only sets nothing is created, and the spec check says it sets nothing`, async () => {
    for (const [field, value, words] of [['new_price', '5', 'a currency amount'], ['new_status', 100000001, 'a choice']]) {
      const rule = shape(setTo(field, value));
      const b = await green(specWith([rule]));
      assert.equal(b.creates.length, 1);
      assert.equal(b.out.skipped.rulesLeftOut, undefined);
      assert.match(notesOf(rule)[0], new RegExp(`the action SetFieldValue on '${field}' sets nothing: it holds ${words}, written as text, which the platform ignores\\. A build creates the rule all the same`));
    }
  });
}
test('a default value is left out for a decimal, a floating point number and a date, and created for yes or no, which then stays as it was', async () => {
  for (const [field, value, creates] of [['new_rate', 1, 0], ['new_ratio', 1, 0], ['new_due', '2026-03-15', 0], ['new_done', true, 1], ['new_Count', 1, 1], ['new_owner', 'x', 1]]) {
    assert.equal((await green(specWith([declared(setTo(field, value, 'SetDefaultValue'))]))).creates.length, creates, field);
  }
});
test('a rule made in Maker under the name of one that would be left out is kept as it is', async () => {
  const rule = setTo('new_rate', '12.5');
  const { wire } = await asIfTyped(() => green(specWith([rule])));
  const [row] = wire.rows.values();
  row.wfom = row.wfom.replace(/"type":"14"(?=[^{}]*"primitiveValue":"12\.5")/, '"type":"3"').replace(/("primitiveValue":"12\.5"[^{}]*"type":)"14"/, '$1"3"');
  assert.deepEqual(writtenValues(row.wfom), [['new_rate', '3', '12.5']], 'control: as Maker writes it');
  const b = await green(specWith([rule]), { wire });
  assert.deepEqual([WRITES(b), ruleWarnings(b), b.out.skipped.rulesLeftOut], [[], [], undefined]);
  assert.deepEqual((await verifyOver(wire, specWith([rule]))).checks.map((c) => c.present), [true]);
});

test('an undeclared rule that is there and stops records: the build goes on and says what to do, and doing it ends well', async () => {
  const rule = setTo('new_rate', '12.5');
  const { wire, dir } = await asIfTyped(() => green(specWith([rule])));
  const b = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(WRITES(b), []);
  const fault = "records of new_ticket it applies to could not be saved while this rule is on: the action SetFieldValue on 'new_rate' holds a decimal number, written as text";
  const way = 'To switch it off, set its status to "Draft" in the spec and build again, which switches it off';
  assert.deepEqual(ruleWarnings(b), [`business rule "A rule" on new_ticket: ${fault}. ${way}`]);
  // verify, by the same words: a failure of the command, a warning of the verify a build ends with.
  const alone = await verifyOver(wire, specWith([rule]));
  assert.deepEqual(alone.checks.map((c) => [c.present, c.detail]), [[false, `${fault}. ${way}`]]);
  const within = await verifyOver(wire, specWith([rule]), { insideBuild: true });
  assert.deepEqual(within.checks.map((c) => [c.present, c.warning]), [[true, `${fault}. ${way}`]]);
  // The way: status "Draft".
  const draft = { ...rule, status: 'Draft' };
  assert.deepEqual(WRITES(await green(specWith([draft]), { wire, dir })), [['PATCH', { statecode: 0, statuscode: 1 }]]);
  const after = await green(specWith([draft]), { wire, dir });
  assert.deepEqual([WRITES(after), ruleWarnings(after)], [[], []]);
  assert.deepEqual((await verifyOver(wire, specWith([draft]))).checks.map((c) => c.present), [true]);
});
test('a declared rule that is there and stops records: the same, by its own way', async () => {
  const rule = declared(setTo('new_rate', '12.5'));
  const { wire, dir } = await asIfTyped(() => green(specWith([rule])));
  const b = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(WRITES(b), []);
  const way = 'To switch it off, switch it off in Maker, set its status to "Draft" in the spec and build with --authorize "adopt:rule:new_ticket/A rule"';
  assert.equal(ruleWarnings(b).length, 1);
  assert.ok(ruleWarnings(b)[0].endsWith(`written as text. ${way}`), ruleWarnings(b)[0]);
  const alone = await verifyOver(wire, specWith([rule]), { dir });
  assert.deepEqual(alone.checks.filter((c) => c.kind === 'managed-rule').map((c) => [c.present, c.detail.endsWith(way)]), [[false, true]]);
  assert.equal(alone.reads, 1, 'the content verify reads of a declared rule anyway');
  // The way, to its end.
  Object.assign([...wire.rows.values()][0], { statecode: 0, statuscode: 1, version: 9 });
  const draft = { ...rule, status: 'Draft' };
  assert.deepEqual(WRITES(await green(specWith([draft]), { wire, dir, authorizedAdoption: new Set(['rule:new_ticket/A rule']) })), []);
  const after = await green(specWith([draft]), { wire, dir });
  assert.deepEqual([WRITES(after), ruleWarnings(after)], [[], []]);
  assert.deepEqual((await verifyOver(wire, specWith([draft]), { dir })).checks.filter((c) => !c.present), []);
});
test('an undeclared rule with a wrongly typed condition: verify tells it, a build never switches it on again, and deleted it is made right', async () => {
  const rule = ruleOf(when('new_Count', 42));
  const { wire, dir } = await green(overText(rule));
  const fault = "no record of new_ticket could be saved while this rule is on: the condition on 'new_Count' holds a whole number, written as text";
  const alone = await verifyOver(wire, specWith([rule]));
  assert.equal(alone.checks[0].present, false);
  assert.ok(alone.checks[0].detail.toLowerCase().startsWith(fault.toLowerCase()), alone.checks[0].detail);
  assert.ok(alone.checks[0].detail.endsWith('To correct it, delete it in Maker and build again: this version writes it right. To only switch it off, set its status to "Draft" in the spec and build again, which switches it off'), alone.checks[0].detail);
  assert.deepEqual([alone.rule, alone.reads], [3, 1], 'its name as before, then its content: two requests, the row and what it holds');
  // A maker switched it off because nothing could be saved.
  const [row] = wire.rows.values();
  Object.assign(row, { statecode: 0, statuscode: 1 });
  const b = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(WRITES(b), []);
  assert.match(ruleWarnings(b)[0], /is switched off and stays off: no record of new_ticket could be saved/);
  assert.match((await verifyOver(wire, specWith([rule]), { insideBuild: true })).checks[0].warning, /^switched off, so it does not run\. Switched on: no record of new_ticket/);
  // The way: delete it and build again.
  wire.rows.clear();
  const again = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(again.creates.map(comparisons), [[['new_count', '5', '42']]]);
  assert.deepEqual((await verifyOver(wire, specWith([rule]))).checks.map((c) => c.present), [true]);
});
test('a declared rule with a wrongly typed condition: deleted, left out once and put back, it is made right', async () => {
  const rule = declared(ruleOf(when('new_Count', 42)));
  const { wire, dir } = await green(overText(rule));
  const alone = await verifyOver(wire, specWith([rule]), { dir });
  const [managed] = alone.checks.filter((c) => c.kind === 'managed-rule');
  assert.ok(managed.detail.includes('To correct it, delete it in Maker, build once with the rule taken out of the spec, then put it back and build again: this version writes it right'), managed.detail);
  wire.rows.clear();
  await green(specWith([]), { wire, dir });
  const again = await green(specWith([rule]), { wire, dir });
  assert.deepEqual(again.creates.map(comparisons), [[['new_count', '5', '42']]]);
  assert.deepEqual((await verifyOver(wire, specWith([rule]), { dir })).checks.filter((c) => !c.present || c.warning), []);
});
test('a rule that was switched off and is right is switched on, as before', async () => {
  const rule = ruleOf(when('new_Count', 42));
  const { wire, dir } = await green(specWith([rule]));
  Object.assign([...wire.rows.values()][0], { statecode: 0, statuscode: 1 });
  assert.deepEqual(WRITES(await green(specWith([rule]), { wire, dir })), [['PATCH', { statecode: 1, statuscode: 2 }]]);
});

test('what verify cannot decide is unverified with the reason, and a rule on text alone is not read', async () => {
  const text = ruleOf(when('new_owner', 'x'), { actions: [{ type: 'SetFieldValue', field: 'new_notes', value: 'seen' }] });
  const t = await green(specWith([text]));
  assert.deepEqual((({ reads, rule }) => [reads, rule])(await verifyOver(t.wire, specWith([text]))), [0, 1]);
  const none = await verifyOver(t.wire, specWith([]));
  assert.equal(none.rule, 0, 'an app without rules sends nothing for them');
  // Another type nobody measured: a whole number beside a decimal column.
  const rate = ruleOf(when('new_rate', 5));
  const { wire } = await green(specWith([rate]));
  const [row] = wire.rows.values();
  row.wfom = row.wfom.replace(/"type":"3"/g, '"type":"5"');
  const odd = await verifyOver(wire, specWith([rate]));
  assert.deepEqual(odd.checks.map((c) => c.present), [true]);
  assert.match(odd.unverified[0], /the condition on 'new_rate' holds a whole number, and the column a decimal number: whether records of new_ticket can be saved while it is on is not known/);
  // A read that failed.
  wire.script((e) => /RetrieveProcessWithWfomJson/.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
  const unread = await verifyOver(wire, specWith([rate]));
  assert.deepEqual([unread.checks.map((c) => c.present), /its content could not be read, so its values were not checked/.test(unread.unverified[0])], [[true], true]);
  // A column the spec lists without its type.
  const bare = specWith([rate], { columns: [{ schemaName: 'new_rate', displayName: 'Rate' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }], entity: { existing: true } });
  assert.match((await verifyOver(wire, bare)).unverified[0], /the spec gives no type for 'new_rate', so whether the rule's values fit was not checked/);
});

// --- a choice named by its label ------------------------------------------------------------------------------------------------------

const label = (...texts) => ({ LocalizedLabels: texts.map((Label, i) => ({ Label, LanguageCode: [1033, 3082][i] })), UserLocalizedLabel: { Label: texts[0], LanguageCode: 1033 } });
const answerOptions = (wire, options) => wire.script((e) => /PicklistAttributeMetadata/.test(e.path), { statusCode: 200, body: { value: [{ LogicalName: 'new_status', OptionSet: { Options: options.map(([Value, ...texts]) => ({ Value, Label: label(...texts) })) } }] } });
const optionReads = (b) => b.log.filter((c) => /PicklistAttributeMetadata/.test(c.path)).length;
for (const [path, shape] of PATHS) {
  test(`${path}: a choice named by its label takes the number the environment gives it, in any language, and never a guess`, async () => {
    const byLabel = (text) => shape(ruleOf(when('new_status', text)));
    const wire = createWorkflowWire();
    // The spec counts "Closed" 100000001; an option was added before it in the environment.
    answerOptions(wire, [[100000000, 'New', 'Nuevo'], [100000001, 'On hold', 'En espera'], [100000002, 'Closed', 'Cerrado']]);
    const b = await green(specWith([byLabel('Closed')]), { wire });
    assert.deepEqual([b.creates.map(comparisons), optionReads(b)], [[[['new_status', '10', '100000002']]], 1]);
    const es = createWorkflowWire();
    answerOptions(es, [[100000000, 'New', 'Nuevo'], [100000002, 'Closed', 'Cerrado']]);
    assert.deepEqual((await green(specWith([byLabel('Cerrado')]), { wire: es })).creates.map(comparisons), [[['new_status', '10', '100000002']]]);
    for (const [options, said] of [
      [[[1, 'Closed'], [2, 'Closed']], /"Closed" is the label of more than one option \(1, 2\): write the number of the one you mean/],
      [[[1, 'Closed', 'Abierto'], [2, 'Open', 'Closed']], /more than one option \(1, 2\)/],
      [[[1, 'Shut']], /"Closed" is no option of the column: write the label of one, or its number/],
    ]) {
      const w = createWorkflowWire();
      answerOptions(w, options);
      const without = await green(specWith([byLabel('Closed')]), { wire: w });
      assert.match(without.out.skipped.rulesLeftOut[0].why, said);
      assert.equal(without.creates.length, 0);
    }
    const dark = createWorkflowWire();
    dark.script((e) => /PicklistAttributeMetadata/.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
    assert.match((await green(specWith([byLabel('Closed')]), { wire: dark })).out.skipped.rulesLeftOut[0].why, /"Closed" could not be looked up among the options of the column \(HTTP 403\): write the number of the option/);
    const number = await green(specWith([byLabel('100000001')]));
    assert.equal(optionReads(number), 0, 'a number is taken as it is');
  });
}
test('a label on a table this run made is the spec\'s number, with nothing read; a shared choice may have been there, so it is read', async () => {
  const rule = ruleOf(when('new_status', 'Closed'));
  const made = await green(specWith([rule]), { createdTables: new Set(['new_ticket']) });
  assert.deepEqual([made.creates.map(comparisons), optionReads(made)], [[[['new_status', '10', '100000001']]], 0]);
  const wire = createWorkflowWire();
  answerOptions(wire, [[7, 'Closed']]);
  const columns = COLUMNS.map((c) => (c.type === 'Choice' ? { schemaName: c.schemaName, displayName: 'Status', type: 'Choice', globalChoice: 'new_state' } : c));
  const shared = await green(specWith([rule], { columns, globalChoices: [{ name: 'new_state', displayName: 'State', options: ['New', 'Closed'] }] }), { wire, createdTables: new Set(['new_ticket']) });
  assert.deepEqual([shared.creates.map(comparisons), optionReads(shared)], [[[['new_status', '10', '7']]], 1]);
});
test('a declared rule is left out on a table this run made moments ago, whose first read may not know the table yet', async () => {
  const wire = createWorkflowWire();
  const MESSAGE = "The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 1 and timestamp 1";
  wire.script((e) => e.method === 'GET' && e.path === 'workflows', { statusCode: 400, body: { error: { code: '0x80041102', message: MESSAGE } } });
  let again = 0;
  const b = await green(specWith([declared(setTo('new_rate', '12.5'))]), { wire, createdTables: new Set(['new_ticket']), retryFreshRead: async () => { again += 1; return true; } });
  assert.deepEqual([again, b.creates.length, b.out.skipped.rulesLeftOut.length], [1, 0, 1]);
});
test('the spec check names a label two options of the spec share, in whatever language', () => {
  for (const options of [['Closed', 'Closed'], [{ 1033: 'Closed', 3082: 'Cerrado' }, { 1033: 'Shut', 3082: 'Closed' }]]) {
    const columns = COLUMNS.map((c) => (c.type === 'Choice' ? { ...c, options } : c));
    const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
    const { warnings } = validateAppSpec(specWith([ruleOf(when('new_status', 'Closed'))], { columns }), { profile: 'plan' });
    assert.ok(warnings.some((w) => /"Closed" is the label of more than one option \(100000000, 100000001\)/.test(w)), warnings.join('\n'));
  }
});
