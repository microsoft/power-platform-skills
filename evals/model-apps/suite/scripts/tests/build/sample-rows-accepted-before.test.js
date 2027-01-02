'use strict'; // @test area=build layer=entry kind=behaviour
// A command that writes no sample row accepts every spec 2.30.0 accepted, as far as the sample-data rules go. The app of such a spec may be
// deployed, so its teardown, its verification and its preview must still read it: what a build refuses since then is a warning there. What
// 2.30.0 said is recorded from that release itself, over every way a table's keys and names can repeat (helpers/sample-data-shapes.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { shapesWithVerdicts } = require('../helpers/sample-data-shapes.js');
const { appFolder, command, settle } = require('../helpers/build-command-harness.js');

const { validateAppSpec, sampleRowKeyResolved, sampleKeyNote, facts } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { lintSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'lint-app-spec.js'));
const { validateProvisionInput } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'provision-input.js'));
const { refuseUnmatchableSampleRows, buildSeedGroup } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'entity-provision.js'));
const operation = (id) => require(path.join(PLUGIN_ROOT, 'engine', 'operations', `${id}.js`));

// Runs an operation up to its first call of a port: { refused, warnings } when it refused the spec before that, else { refused: null }.
async function readBy(id, spec, input = {}) {
  const reached = new Error('the operation went on past its check of the spec');
  const port = new Proxy({}, { get: () => () => { throw reached; } });
  const warnings = [];
  const copy = Object.assign((value) => structuredClone(value), { owned: (value) => value });
  let answer;
  try {
    answer = await operation(id).run({
      input: { spec, ...input }, facts, copy, ports: new Proxy({}, { get: () => port }), CODES: {}, warn: (w) => warnings.push(w),
      failure: (code, message, { details } = {}) => ({ errors: (details && details.errors) || [message] }),
    });
  } catch (err) { if (err !== reached) throw err; }
  return { refused: (answer && answer.errors) || null, warnings };
}
const READERS = [['app-verify'], ['app-teardown'], ['app-teardown-plan'], ['spec-render', { view: 'form' }], ['spec-render', { view: 'app' }]];
const SHAPES = shapesWithVerdicts();
// A value its column cannot take (engine/contract/sample-row-values.js; sample-row-values.test.js holds the rule).
const VALUE = /^sampleData\['contoso_order'\]\[\d\]: contoso_\w+ is a (whole number column \(Integer\)|lookup column), and /;
const ofKeys = (errors) => errors.filter((e) => !VALUE.test(e));

test('the build plan checks sample rows for loading only when the selected phases and flag both ask for it', async () => {
  const { spec } = SHAPES.find(({ name }) => name === 'key none (distinct), names fold, second key none');
  for (const [selector, hasSamplePhase] of [
    [[], true],
    [['--stage', 'data'], true], [['--stage', 'ui'], false],
    [['--only', 'sample-data'], true], [['--only', 'data-model'], false],
    [['--skip', 'views'], true], [['--skip', 'sample-data'], false],
    [['--from', 'sample-data'], true], [['--from', 'views'], false],
    [['--to', 'sample-data'], true], [['--to', 'data-model'], false],
    [['--changed-only'], true],
  ]) for (const load of [false, true]) {
    const run = command(appFolder(spec), { apply: false, argv: ['--no-live-plan', ...selector, ...(load ? ['--sample-data'] : [])] });
    const result = await settle(run);
    const strict = load && hasSamplePhase;
    assert.equal(result.exitCode, strict ? 1 : 0, JSON.stringify([selector, load, result, run.cli.stderrText()]));
    const findings = strict ? run.printed.payload.errors : run.printed.payload.warnings;
    assert.match(findings.join('\n'), /one value to Dataverse/);
    if (!strict) assert.match(findings.join('\n'), /Sample rows were not checked for loading\. A full build that loads these rows would stop:/);
  }
});

test('without the sample phase only a finding that both releases refuse is an error', () => {
  const { createApplyRules } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'apply-rules.js'));
  const { validateForBuild } = createApplyRules({ validateAppSpec });
  const findings = new Set();
  let lookupRepeats = 0;
  for (const { name, spec, accepted } of SHAPES) {
    const strict = validateAppSpec(spec, { profile: 'deploy' });
    const without = validateForBuild(spec, { apply: true, sampleData: false });
    assert.equal(without.ok, accepted || !ofKeys(strict.errors).length, name + ': ' + without.errors.join(' | '));
    if (!accepted && !ofKeys(strict.errors).length) {
      assert.match(name, /^key lookup /);
      assert.deepEqual(without.warnings, [...strict.warnings, ...strict.errors.map((e) => 'Sample rows were not checked for loading. A full build that loads these rows would stop: ' + e)], name);
      lookupRepeats += 1;
    }
    if (accepted) for (const error of strict.errors) {
      assert.ok(without.warnings.includes('Sample rows were not checked for loading. A full build that loads these rows would stop: ' + error), name + ': ' + error);
      if (!VALUE.test(error)) findings.add(error.includes('in every column of the alternate key') ? 'whole key' : error.includes('one value to Dataverse') ? 'same text' : 'duplicate');
    }
  }
  assert.deepEqual([...findings].sort(), ['duplicate', 'same text', 'whole key']);
  assert.equal(lookupRepeats, 16, 'the repeated lookup keys that no key rule refuses');
});

test('no option of a build switches the sample-row check of a build that loads them off', () => {
  const { createApplyRules } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'apply-rules.js'));
  const { validateForBuild } = createApplyRules({ validateAppSpec });
  const { spec } = SHAPES.find(({ name }) => name === 'key none (distinct), names fold, second key none');
  for (const extra of [{}, { deferSampleRowKeys: true }, { sampleDataNotLoaded: true }, { sampleDataKeys: 'warn' }]) {
    const r = validateForBuild(spec, { apply: true, sampleData: true, ...extra });
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.match(r.errors.join('\n'), /one value to Dataverse/);
  }
});

const authoringRun = (id) => (spec) => operation(id).run({ input: { spec }, facts, copy: { owned: (value) => value } });
// Lint refused every alternate key over a lookup that a relationship of the spec makes, as an unknown column, and the build made such a key before the lookup, which Dataverse refuses. The build makes it after the
// relationship now, so lint takes it; a second key over a column nothing makes is refused still.
const takenNow = (name) => name.startsWith('key lookup ') && !name.endsWith('second key undeclared repeats');
for (const [gate, run, lint] of [
  ['lint-app-spec', lintSpec, true],
  ['spec.lint', authoringRun('spec-lint'), true],
  ['spec.validate', authoringRun('spec-validate'), false],
]) {
  test(`${gate} accepts the released authoring shapes and warns about loading`, async () => {
    const prefix = lint ? 'schema: ' : '';
    for (const { name, spec, accepted, linted } of SHAPES) {
      const strict = validateAppSpec(spec, { profile: 'deploy' });
      const report = await run(spec);
      assert.equal(report.ok, lint && !takenNow(name) ? linted : accepted || !ofKeys(strict.errors).length, gate + ': ' + name);
      if (accepted) for (const error of strict.errors) {
        assert.ok(report.warnings.includes(prefix + 'Sample rows were not checked for loading. A full build that loads these rows would stop: ' + error), gate + ': ' + name + ': ' + error);
      }
    }
  });
}

test('teardown, its preview, verification and the drawn preview accept the sample rows 2.30.0 accepted, whatever a build says of them now', async () => {
  const accepted = SHAPES.filter((s) => s.accepted);
  let stricter = 0;
  for (const { name, spec } of accepted) {
    const build = validateAppSpec(spec, { profile: 'deploy' });
    if (!build.ok) stricter += 1;
    for (const [id, input] of READERS) assert.deepEqual((await readBy(id, spec, input)).refused, null, `${id}: ${name}`);
    // What a build refuses is said, in its words - but for a repeated whole key and a value its column cannot take, which are only a build's concern.
    const said = (await readBy('app-verify', spec)).warnings;
    for (const finding of build.errors.filter((e) => !e.includes('in every column of the alternate key') && !VALUE.test(e))) assert.ok(said.includes(finding), `${name}: ${finding}`);
  }
  // The comparison is not empty: a build refuses many of these since, which is what the readers must not do.
  assert.ok(accepted.length > 1000 && stricter > 300, `${accepted.length} accepted by 2.30.0, ${stricter} of them refused by a build now`);
});

// What a build refuses of the rows a 2.30.0 build took, and why: each reason keeps rows from being lost or doubled, or Dataverse from refusing one partway.
const REASONS = [
  ['an exact repeat in a declared key', /duplicate contoso_[ks] value .* (is an alternate key, so Dataverse refuses|is the single-column alternate key used)/],
  ['key values that are one to Dataverse', /contoso_[ks] value .* are one value to Dataverse/],
  ['a repeated whole key', /in every column of the alternate key/],
  ['names that are one to Dataverse, and no key to tell them apart', /contoso_name value .* are one value to Dataverse/],
  ['a value its column cannot take', VALUE],
];
// Repeated names beside a value Dataverse takes in no key column: an object, blank text in a column of numbers or dates, or a value written into a lookup column.
const UNUSABLE = /^key (.* \(object\)|(integer|date) \(blank\)|lookup \(.*\)), names exact/;

test('a build refuses rows a 2.30.0 build took only where one would be lost, doubled, or refused by Dataverse partway', () => {
  const seen = new Map();
  for (const { name, spec } of SHAPES.filter((s) => s.built)) {
    const { errors } = validateAppSpec(spec, { profile: 'deploy' });
    // Repeated names beside such a value are always refused before the first write; another key of the table may still find the rows.
    if (!errors.length) { assert.ok(!(UNUSABLE.test(name) && name.endsWith('second key none')), `${name}: accepted`); continue; }
    const reason = (REASONS.find(([, words]) => words.test(errors[0])) || [])[0] || (UNUSABLE.test(name) && /duplicate contoso_name value/.test(errors[0]) ? 'an unusable key value' : null);
    // One finding of the keys, and one of the values.
    assert.ok(errors.slice(1).every((e) => VALUE.test(e)) && errors.length < 3 && reason, `${name}: ${errors.join(' | ')}`);
    seen.set(reason, (seen.get(reason) || 0) + 1);
  }
  assert.deepEqual([...seen.keys()].sort(), [...REASONS.map(([why]) => why), 'an unusable key value'].sort(), 'each reason is met');
});

// What the check of a repeated whole key compares is what the build sends: a number in a text column goes out as its text.
test('two rows are refused for a repeated key exactly when the build would send one value for both, over text columns that hold numbers, Booleans and text', () => {
  const { spec } = SHAPES.find((s) => s.name === 'key none (distinct), names distinct, second key none');
  const values = [7, '7', 7.5, true, 'true', 'a', 'b'];
  let repeats = 0;
  for (const columns of [['contoso_a', 'contoso_b'], ['contoso_name', 'contoso_b']]) {
    for (const declared of [true, false]) {
      for (const one of values) for (const two of values) {
        const s = structuredClone(spec);
        const order = s.entities[1];
        order.columns = declared ? ['contoso_a', 'contoso_b'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Text', maxLength: 50 })) : [];
        order.alternateKeys = [{ schemaName: 'contoso_pairkey', displayName: 'Pair', columns }, { schemaName: 'contoso_bkey', displayName: 'B', columns: ['contoso_c'] }];
        // The rows are found by a key of their own, or, where no row fills it, by their names.
        const named = columns[0] === 'contoso_name';
        s.sampleData.contoso_order = [one, two].map((v, i) => ({ contoso_name: `N${i}`, contoso_b: 'same', ...(named ? { contoso_c: `c${i}` } : {}), [columns[0]]: v }));
        if (named) order.columns.push({ schemaName: 'contoso_c', displayName: 'C', type: 'Text', maxLength: 50 });
        const { errors } = validateAppSpec(s, { profile: 'deploy' });
        const what = JSON.stringify([columns, declared, one, two]);
        const same = String(one) === String(two);
        assert.equal(errors.length, same ? 1 : 0, `${what}: ${errors}`);
        if (same) { repeats += 1; continue; }
        const sent = buildSeedGroup({ spec: s, e: order, records: s.sampleData.contoso_order, statusReasonValues: {} }).records.map((r) => r.body[columns[0]]);
        assert.deepEqual(sent, declared || named ? [String(one), String(two)] : [one, two], what);
      }
    }
  }
  assert.ok(repeats > 30);
});

test('a number in a declared text key is sent as text also where another column finds the rows', () => {
  const { spec } = SHAPES.find((s) => s.name === 'key text (missing), names distinct, second key none');
  const s = structuredClone(spec);
  s.sampleData.contoso_order[0].contoso_k = 7;
  const group = buildSeedGroup({ spec: s, e: s.entities[1], records: s.sampleData.contoso_order, statusReasonValues: {} });
  assert.deepEqual([group.matchOn, group.records[0].body.contoso_k], ['contoso_name', '7']);
});

// The dry run's note is decided without copying the rows, so apart from the decision itself: the two must say the same of every accepted spec.
test('the note of the dry run says what the decision says, over every shape and with a name that is a Choice', () => {
  const named = (type, options, values) => SHAPES.filter((s) => /^key (undeclared|text) .*, names distinct,/.test(s.name)).map(({ name, spec }) => {
    const s = structuredClone(spec);
    s.entities[1].columns.push({ schemaName: 'contoso_name', displayName: 'Name', type, ...(options ? { options } : {}) });
    s.sampleData.contoso_order.forEach((r, i) => { r.contoso_name = values[i]; });
    return { name: `${name}, the name a ${type} of ${JSON.stringify(values)}`, spec: s };
  });
  const OPTIONS = ['Open', 'Closed', 'Held'];
  const cases = [...SHAPES, ...named('Choice', OPTIONS, ['Open', 100000000, 'Held']), ...named('Choice', OPTIONS, ['Open', 'Closed', 'Held']), ...named('Choice', OPTIONS, ['Open', 'Closed', '100000000']),
    ...named('MultiChoice', OPTIONS, ['Open,Held', '100000000,100000002', 'Closed']), ...named('MultiChoice', OPTIONS, ['Open', ' ', 'Closed']), ...named('Integer', null, [1, 2, '  '])];
  // A key on a declared text column after the undeclared one.
  for (const { name, spec } of SHAPES.filter((s) => s.name.endsWith('second key integer distinct'))) {
    const s = structuredClone(spec);
    Object.assign(s.entities[1].columns.at(-1), { type: 'Text', maxLength: 20 });
    cases.push({ name: `${name} as text`, spec: s });
  }
  const kinds = new Set();
  let compared = 0;
  for (const { name, spec } of cases) {
    if (!validateAppSpec(spec, { profile: 'deploy' }).ok) continue;
    const [, order] = spec.entities;
    const rows = spec.sampleData.contoso_order;
    const { column, ask } = sampleRowKeyResolved(order, rows, spec);
    const expected = !ask ? '' : ` (found by ${ask.join(' or ')} if it is a text column, else ${column ? `by ${column};` : 'added only while the table is empty)'}`;
    const note = sampleKeyNote(order, rows, spec);
    assert.ok(expected ? note.startsWith(expected) : note === '', `${name}: ${note}`);
    kinds.add(!ask ? 'none' : column || 'empty');
    compared += 1;
  }
  assert.deepEqual([...kinds].sort(), ['contoso_name', 'contoso_s', 'empty', 'none']);
  assert.ok(compared > 1000, String(compared));
});

test('what 2.30.0 refused for a repeated key is still refused by the readers when a build refuses it for a repeat', async () => {
  const name = 'key none (distinct), names exact, second key none';
  const repeated = SHAPES.find((s) => s.name === name);
  assert.equal(repeated.accepted, false);
  for (const [id, input] of READERS.filter(([, input]) => !input || input.view !== 'app')) assert.equal((await readBy(id, repeated.spec, input)).refused.length, 1, id);
});

test('the author-time checks, the plan of the rows and the provisioning check agree on every shape', () => {
  for (const { name, spec } of SHAPES) {
    const deploy = validateAppSpec(spec, { profile: 'deploy' });
    for (const profile of ['design', 'plan']) assert.deepEqual(validateAppSpec(spec, { profile }), deploy, `${profile}: ${name}`);
    // A Choice value that is no option is the App Spec's own finding, which neither of the two others has ever made.
    const keyFindings = deploy.errors.filter((e) => !e.includes('is not a declared option label'));
    const { solution, entities, relationships, sampleData } = spec;
    assert.deepEqual(validateProvisionInput({ solution, entities, relationships, sampleData }, { sampleData: true }).errors, keyFindings, name);
    let thrown = null;
    try { refuseUnmatchableSampleRows(spec); } catch (err) { thrown = err.message; }
    assert.equal(thrown, keyFindings.length ? `sample-data failed: ${keyFindings[0]}` : null, `the rows' own check: ${name}`);
  }
});

// The same arrangement for a privilege on something that is no table: 2.30.0 accepted it and stopped at its security phase, with the tables made.
test('a privilege on what is no table logical name stops a build, and is a warning to the commands that read the deployed app', async () => {
  const { spec } = SHAPES.find((s) => s.name === 'key none (distinct), names distinct, second key none');
  const privileges = [{ entity: 'contoso-order', access: ['read'], scope: 'organization' }];
  for (const part of [{ personas: [{ persona: 'Clerk', jobs: [{ name: 'Files orders', privileges }] }] }, { roleGrants: [{ role: 'Basic User', privileges }] }]) {
    const s = { ...spec, ...part };
    const [finding, ...others] = validateAppSpec(s, { profile: 'deploy' }).errors;
    assert.match(finding, /privilege\.entity 'contoso-order' is not a table logical name/);
    assert.deepEqual(others, []);
    for (const [id, input] of READERS) assert.deepEqual((await readBy(id, s, input)).refused, null, id);
    assert.ok((await readBy('app-verify', s)).warnings.includes(finding));
  }
});
