'use strict'; // @test area=support layer=entry kind=guard
// The comparison with the released version (.github/release-comparison) must see what it is there for: each reader is handed something wrong that it
// must name, and the near miss that it must not. The comparison itself runs in CI jobs of its own, and the tool's controls.js holds the rest of it to
// planted faults there; here its lists, its step to the next release and the parts of its short check run, on planted input.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const differential = require('../helpers/cli-differential.js');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');

const TOOL = path.join(REPO_ROOT, '.github', 'release-comparison');
// The tool makes its folder, and puts this process's temporary files in it, as soon as lib/setup.js is loaded, which some of the modules below do:
// named before them, it is one of this file's own and goes with it.
process.env.COMPARISON_ROOT = makeTempDir('release-comparison-');
const lists = require(path.join(TOOL, 'lib', 'lists.js'));
const { nextRelease } = require(path.join(TOOL, 'next-release.js'));
const { gitIn, releasedOn, decide } = require(path.join(TOOL, 'baseline.js'));
const { withVersionOf, withoutDrawn, withoutVolatile, namedRecords, creationRecordNamed, judged } = require(path.join(TOOL, 'lib', 'compare.js'));
const { specs } = require(path.join(TOOL, 'lib', 'spec-corpus.js'));
const { wordsOf, groupsOf, heldTo, rowsFor, gapsOf, JUDGES } = require(path.join(TOOL, 'spec-check.js'));
const { inventoryDifferences } = require(path.join(TOOL, 'lib', 'surface-inventory.js'));
const judge = require(path.join(TOOL, 'lib', 'judge.js'));
const access = require(path.join(TOOL, 'lib', 'access.js'));

// What the short check on Linux compares: the suite's scenarios, and what each command accepts.
const unknownIn = (entries) => entries.flatMap((e) => e.match.scenarios).filter((id) => id !== 'model-apps-inventory' && !differential.SCENARIOS.some((s) => s.id === id));

test('every reviewed list is one of valid rows, each with a reason that is used', () => {
  // A scenario of the full comparison is made as it runs, so only those of the suite can be told from here.
  const valid = (entries) => differential.validateApproved({ entries }).filter((p) => !/names an unknown scenario/.test(p));
  assert.deepEqual([valid(lists.windowsEntries()), valid(lists.linuxEntries(differential).entries), lists.linuxEntries(differential).problems], [[], [], []]);
  assert.deepEqual(unknownIn(lists.linuxEntries(differential).entries), []);
  for (const name of ['windows', 'linux', 'specs', 'rows']) {
    const { reasons, rows } = lists.reviewed(name);
    assert.deepEqual([...new Set(rows.map(([reason]) => reason))].sort(), Object.keys(reasons).sort(), name);
  }
});

test('a row explains its own value in its own scenario and no other; what is left is offered as rows that explain it', () => {
  const reasons = { meant: { why: 'planted by this test', affected: 'no one', changelog: null, test: 'this one' } };
  const added = { scenario: 'preview', part: 'stderr', change: 'added', subject: 'a line', before: null, after: 'a line' };
  const changed = { scenario: 'preview', part: 'exit', change: 'changed', subject: 'exit', before: 0, after: 1 };
  const left = (differences, rows) => { const { problems, verdict } = judged(differential, differences, lists.entriesOf(rows, reasons, 1), ['preview', 'lint']); return [problems.length, verdict.unexplained.length, verdict.stale.length]; };
  const rows = JSON.parse(`[${lists.rowsFor([added, added, changed, { ...changed, scenario: 'lint' }]).trim().replace(/,$/, '').replaceAll('"?"', '"meant"')}]`);
  assert.deepEqual(rows, [['meant', ['preview'], 'stderr', 'added', 'a line', 2], ['meant', ['preview', 'lint'], 'exit', 'changed', 'exit', 1, 0, 1]]);
  assert.deepEqual(left([added, added, changed, { ...changed, scenario: 'lint' }], rows), [0, 0, 0]);
  assert.deepEqual([left([added, added, { ...changed, after: 2 }], rows), left([added], rows.slice(0, 1))], [[0, 1, 2], [0, 0, 1]], 'another value is not explained, and a row that counts more is stale');
  assert.ok(left([changed], [['no-such-reason', ['preview'], 'exit', 'changed', 'exit', 1, 0, 1]])[0], 'a row needs its reason');
  // A new option, from the list of what a command accepts to the row that explains it.
  const accepts = (...known) => ({ scripts: { 'preview-app': { '': { known, needValue: [], hints: {} } } }, exits: {}, hooks: [], when: {} });
  const option = inventoryDifferences('model-apps', accepts('spec'), accepts('spec', 'open'));
  const offered = lists.entriesOf(JSON.parse(`[${lists.rowsFor(option).trim().replace(/,$/, '').replace('"?"', '"meant"')}]`), reasons, 1);
  const held = judged(differential, option, offered, ['model-apps-inventory', 'preview']);
  assert.deepEqual([option.length, unknownIn(offered), held.problems, held.verdict.unexplained.length, held.verdict.explained.length], [1, [], [], 0, 1]);
  const gone = judged(differential, [], lists.entriesOf([['meant', ['a-scenario-taken-away'], 'exit', 'changed', 'exit', 1, 0, 1]], reasons, 1), ['preview'], { whole: ['model-apps'] });
  assert.match(gone.problems.join(), /names the scenario a-scenario-taken-away, which did not run/, 'a row of a scenario that is gone is not kept in silence');
});

test('specs only the released version accepts are one group for each thing said, and a row holds for exactly those specs', () => {
  const spec = (name) => JSON.stringify({ entities: [{ schemaName: 'contoso_order' }], sampleData: { contoso_order: [{ contoso_name: name }] } });
  const all = new Map(['a', 'b', 'c', 'd'].map((id) => [id, spec(`Row ${id}`)]));
  const says = (id, at) => `sampleData['contoso_order'][${at}]: duplicate contoso_name value 'Row ${id}', which 'required' forbids`;
  assert.equal(wordsOf(says('a', 12), all.get('a')), "sampleData['…'][#]: duplicate … value '…', which 'required' forbids", 'the author\'s own names, values and numbers are left out, and the rule\'s words stay');
  const refused = { build: { a: [says('a', 0)], b: [says('b', 1), 'another cause'], c: [says('c', 2)] }, teardown: { a: [says('a', 0)] } };
  const groups = groupsOf({ build: { c: ['refused before'] }, teardown: {} }, refused, all);
  assert.deepEqual(groups.map((g) => [g.commands, g.ids, g.example.id]), [[['build'], ['a', 'b'], 'a'], [['build'], ['b'], 'b'], [['teardown'], ['a'], 'a']]);
  const list = { reasons: { meant: { why: 'planted by this test' } }, rows: JSON.parse(`[${rowsFor(groups).trim().replace(/,$/, '').replaceAll('"?"', '"meant"')}]`) };
  const held = (found, l = list) => { const { explained, red, problems } = heldTo(found, l); return [explained.length, red.length, problems.length]; };
  assert.deepEqual(held(groups), [3, 0, 0]);
  const other = groups.map((g, i) => (i ? g : { ...g, ids: ['a', 'd'] }));
  assert.deepEqual([held(other), held([{ ...groups[0], ids: ['a', 'b', 'd'] }, ...groups.slice(1)])], [[2, 1, 0], [2, 1, 0]], 'the same words of as many other specs, or of one more, are red');
  assert.deepEqual([held(groups.slice(1)), held(groups, { ...list, reasons: {} })], [[2, 0, 1], [3, 0, 3]], 'a row of nothing and a row without its reason are said');
});

test('sample rows: what another version leaves needs a reason for exactly that, and rows added twice are red whatever a list says', () => {
  const { catalogue, differencesOf, verdictOf: verdict, redsOf, saysOf } = require(path.join(TOOL, 'rows.js'));
  const verdictOf = (runs, held) => verdict(runs, held, { commands: new Map([['s', ['same']]]) });
  const { rowScenarios } = require(path.join(TOOL, 'lib', 'row-scenarios.js'));
  const step = (more) => ({ id: 'same', exit: 0, stopped: null, says: ['done'], server: ['contoso_log: a'], wrong: [], ...more });
  const run = (was, is, more = {}) => [{ id: 's', released: { id: 's', label: 'P', problems: [], steps: [step(was)] }, tested: { id: 's', label: 'T', problems: [], steps: [step(is)], ...more } }];
  const reasons = { meant: { why: 'planted by this test', affected: 'no one', changelog: null, test: 'this one' } };
  const reds = (runs, rows = [], held = reasons) => { const v = verdictOf(runs, { reasons: rows.length ? held : {}, rows }); return [...v.invalid, ...redsOf(v)]; };
  const twice = { server: ['contoso_log: a x2'], wrong: ['a sample row was added 2 times: a'] };
  const [ONE, TWO] = ['contoso_log: a', 'contoso_log: a x2'];
  // What explains that lines are there no longer, and others are now.
  const row = (was, is, at = 's/same') => [['meant', [at], 'server', was, null], ['meant', [at], 'server', null, is]];
  assert.deepEqual([reds(run({}, {})), reds(run(twice, {}), row(TWO, ONE))], [[], []], 'nothing differs; what the released version doubled and this one does not');
  assert.deepEqual(differencesOf(run(twice, {})[0].released, run(twice, {})[0].tested), [{ at: 's/same', part: 'server', released: TWO, tested: null }, { at: 's/same', part: 'server', released: null, tested: ONE }]);
  assert.equal(differencesOf(run({ says: ['a', 'b', 'b'] }, { says: ['b', 'a', 'b'] })[0].released, run({}, { says: ['b', 'a', 'b'] })[0].tested).length, 1, 'the same lines in another order');
  for (const [title, found, said] of [
    ['added twice, explained', reds(run({}, twice), row(ONE, TWO)), /^never right: s\/same: a sample row was added 2 times/], ['added twice by both versions', reds(run(twice, twice)), /^never right: /],
    ['no reason', reds(run(twice, {})), /^not reviewed: server of s\/same: no longer: contoso_log: a x2\n/], ['a reason for another value', reds(run(twice, {}), row('contoso_log: a x3', ONE)), /^not reviewed: .*\n.*explains nothing/s],
    ['a reason in no words', reds(run(twice, {}), row(TWO, ONE), { meant: { why: '?' } }), /has no reason/], ['a scenario that is gone', reds(run({}, {}), row(TWO, ONE, 'gone/same')), /explains nothing/],
    ['a command that is not there', reds(run({}, {}, { steps: [] })), /^T s: its commands were "", and the scenario has "same"/], ['one that is not the scenario\'s', reds(run({ id: 'other' }, { id: 'other' })), /^P s: its commands were "other".*\nT s: its commands were "other"/],
    ['a line said once more than was reviewed', reds(run({}, { server: [ONE, TWO, TWO] }), [['meant', ['s/same'], 'server', null, TWO]]), /^not reviewed: server of s\/same: now: contoso_log: a x2$/], ['a line reviewed twice and said once', reds(run({}, { server: [ONE, TWO] }), [['meant', ['s/same', 's/same'], 'server', null, TWO]]), /^list: meant explains nothing/], ['a crash of the released version', reds(run({ stopped: 'it crashed' }, {})), /^never right: P s\/same: it crashed/],
  ]) assert.match(found.join('\n'), said, title);
  assert.deepEqual([verdictOf(run({}, {}, { problems: ['the fake does not model it'] }), {}).invalid.length, verdictOf([{ id: 's', released: run({}, {})[0].released }], {}).invalid.length], [1, 1], 'what was not measured');
  const offered = verdictOf(run(twice, { says: ['other'] }), { reasons, rows: row('contoso_log: a x3', ONE) }).offered;
  assert.deepEqual(offered.map(({ row: [, places, part], was }) => [places, part, was]), [[['s/same'], 'says', []], [['s/same'], 'says', []], [['s/same'], 'server', ['meant']]], 'a value that moved on is offered with the reason its place had');
  assert.deepEqual(saysOf({ stderr: '  [1/2] table contoso_log\n  [2/2] 2 record(s) -> contoso_log\nWARNING: row 11111111-2222-4333-8444-555555555555\n', stdout: '{"ok":true,"created":{"records":{"contoso_log":["x","y"]}}}' }).map((line) => line.replace(/row .*/, 'row')), ['2 record(s) -> contoso_log', 'WARNING: row', '{"ok":true,"records":{"contoso_log":2}}']);
  const ids = rowScenarios().map((s) => s.id);
  const all = ids.map((id) => ({ id, ...Object.fromEntries([['released', 'P'], ['tested', 'T']].map(([side, label]) => [side, { id, label, problems: [], steps: catalogue().get(id).map((one) => step({ id: one })) }])) }));
  assert.deepEqual([verdict(all, {}).invalid, verdict(all.slice(1), {}).invalid, verdict(all.slice(1), {}, { whole: false }).invalid], [[], [`${ids[0]} did not run`], []], 'a whole run is every scenario');
  assert.deepEqual([new Set(ids).size, lists.reviewed('rows').rows.flatMap(([, places]) => places).filter((at) => !ids.includes(at.split('/')[0]))], [ids.length, []]);
});

test('a spec is judged as each command judges it', () => {
  const dir = makeTempDir('spec-judge-');
  const wanted = [...specs()].filter(([, text]) => text.includes('"contoso_s":"s"') && text.includes('"contoso_kkey"')).slice(0, 40);
  fs.writeFileSync(path.join(dir, 'specs.json'), JSON.stringify(wanted));
  const run = spawnSync(process.execPath, [path.join(TOOL, 'children', 'spec-judge.js'), PLUGIN_ROOT, path.join(dir, 'specs.json'), path.join(dir, 'out.json')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const answers = lists.readJson(path.join(dir, 'out.json'));
  assert.deepEqual(Object.entries(answers).map(([name, { judged }]) => [name, judged]), JUDGES.map((name) => [name, wanted.length]), 'every judge, and every spec by each');
  const said = Object.fromEntries(Object.entries(answers).map(([name, { refused }]) => [name, refused]));
  const loads = ['build with sample data', 'build dry run with sample data'];
  const readers = ['teardown', 'verify', 'preview form', 'preview app', 'preview doc'];
  const [id, text] = wanted.find(([one]) => loads.every((command) => said[command][one]) && !readers.some((command) => said[command][one])) || [];
  assert.ok(id, 'a repeated key stops a build that loads the rows, and no command that only reads the spec');
  // The dry run is the one build that says its verdict with no environment to ask: the command itself must say the same, with the rows and without.
  fs.writeFileSync(path.join(dir, 'app-spec.json'), text);
  for (const [command, more] of [['build dry run', []], [loads[1], ['--sample-data']]]) {
    const ran = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'), '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${path.join(dir, 'app-spec.json')}`, '--no-live-plan', ...more], { encoding: 'utf8' });
    const answer = JSON.parse(ran.stdout);
    assert.deepEqual([answer.ok, answer.errors || []], [!said[command][id], said[command][id] || []], command);
  }
  // And lint, of a spec it takes and of one it does not.
  for (const refused of [false, true]) {
    const [other, body] = wanted.find(([one]) => Boolean(said['lint-app-spec.js'][one]) === refused);
    fs.writeFileSync(path.join(dir, 'app-spec.json'), body);
    const ran = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'lint-app-spec.js'), '--spec', `@${path.join(dir, 'app-spec.json')}`, '--json'], { encoding: 'utf8' });
    const judges = ['lint-app-spec.js', 'spec.lint'].map((name) => said[name][other] || []);
    assert.deepEqual([JSON.parse(ran.stdout).errors, ran.status === 0], [judges[0], !refused]);
    assert.deepEqual(judges[1], judges[0]);
  }
  // An operation of the engine that throws answers too, with what it threw as the cause: the crash of a command, which no row may explain.
  fs.writeFileSync(path.join(dir, 'planted.js'), `for (const name of ['spec-lint', 'spec-validate']) {
    const op = require(require('node:path').join(${JSON.stringify(PLUGIN_ROOT)}, 'engine', 'operations', name + '.js'));
    const { run } = op;
    op.run = (context) => { if (context.input.spec.planted) throw new TypeError('planted'); return run(context); };
  }`);
  fs.writeFileSync(path.join(dir, 'specs.json'), JSON.stringify([['good', text], ['thrown', JSON.stringify({ ...JSON.parse(text), planted: true })]]));
  const thrown = spawnSync(process.execPath, ['--require', path.join(dir, 'planted.js'), path.join(TOOL, 'children', 'spec-judge.js'), PLUGIN_ROOT, path.join(dir, 'specs.json'), path.join(dir, 'thrown.json')], { encoding: 'utf8' });
  assert.equal(thrown.status, 0, thrown.stderr);
  const after = lists.readJson(path.join(dir, 'thrown.json'));
  for (const name of ['spec.lint', 'spec.validate']) assert.deepEqual([after[name].crashed, after[name].refused.thrown], [{ thrown: 'TypeError: planted' }, undefined], name);
  const judged = Object.fromEntries(JUDGES.map((name) => [name, [['d', 6000], ['d', 6000]]]));
  assert.deepEqual([{ count: 6000, digest: 'd', judged }, { count: 0, digest: 'd', judged }, { count: 6000, digest: 'd', judged: { ...judged, verify: undefined } }].map((found) => gapsOf(found).length > 0), [false, true, true], 'a check that judged nothing is not one that found nothing');
});

test('the step to the next release moves one file and empties every list, and a list left behind is refused', () => {
  const dir = makeTempDir('next-release-');
  fs.cpSync(path.join(TOOL, 'released.json'), path.join(dir, 'released.json'));
  fs.cpSync(path.join(TOOL, 'reviewed'), path.join(dir, 'reviewed'), { recursive: true });
  const names = fs.readdirSync(path.join(dir, 'reviewed')).map((name) => path.basename(name, '.json'));
  const left = fs.readFileSync(path.join(dir, 'reviewed', 'linux.json'));
  const next = { version: '99.0.0', pcf: '98.0.0', commit: 'f'.repeat(40) };
  nextRelease({ released: next, before: lists.released }, dir);
  const { released, before } = lists.readJson(path.join(dir, 'released.json'));
  assert.deepEqual([released, before], [next, lists.released]);
  for (const name of names) {
    const { about, since, ...rest } = lists.reviewed(name, dir);
    assert.deepEqual([about, since, Object.values(rest).flatMap((v) => Object.values(v))], [lists.reviewed(name).about, next.commit, []], name);
  }
  fs.writeFileSync(path.join(dir, 'reviewed', 'linux.json'), left);
  assert.throws(() => lists.reviewed('linux', dir), /holds differences from [0-9a-f]{40}, and the released version is 99\.0\.0/);
  assert.throws(() => nextRelease({ released: next, before: next }, dir), /is the recorded version already/);
});

test('the released version is the one main has: a change can neither choose another nor pass one off as released', () => {
  const dir = makeTempDir('baseline-');
  const git = gitIn(dir);
  const commit = (version, pcf, more = {}) => {
    for (const [name, value] of Object.entries({ 'plugins/model-apps/.plugin/plugin.json': { version }, 'plugins/pcf/.plugin/plugin.json': { version: pcf }, ...more })) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), JSON.stringify(value)); }
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  commit('0.9.0', '1.0.0');
  const old = commit('1.0.0', '1.0.0');
  commit('1.0.0', '1.0.0', { note: 1 });
  // The next release comes with a merge: its own commit on the branch is not one of main's.
  git('checkout', '-q', '-b', 'side');
  const side = commit('1.10.0', '1.0.0');
  git('checkout', '-q', '-');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-ff', '-m', 'm', 'side');
  const one = git('rev-parse', 'HEAD');
  const found = releasedOn(git, one);
  assert.deepEqual([found.released.commit, found.before.commit], [one, old], 'the merge, not the commit of the branch, and before it the first commit of its version');
  const base = commit('1.10.0', '1.0.0', { '.github/release-comparison/released.json': found });
  const release = commit('1.11.0', '1.0.0');
  git('checkout', '-q', base);
  const change = commit('1.10.0', '1.0.0', { note: 2 });
  git('checkout', '-q', base);
  const back = commit('1.9.0', '2.0.0');
  git('checkout', '-q', base);
  const later = commit('1.10.0', '1.0.0', { 'plugins/pcf/more.js': 1 });
  // What git says of these commits does not change, and each question starts a process.
  const seen = new Map();
  const ask = (...args) => { const key = args.join(' '); if (!seen.has(key)) seen.set(key, git(...args)); return seen.get(key); };
  const told = (head, more = {}, record = found) => { const { full, problems } = decide(ask, { record, base, head, ...more }); return [full, problems.length]; };
  assert.deepEqual([told(change), told(release), told(change, { asked: true })], [[false, 0], [true, 0], [true, 0]]);
  const named = (of) => ({ ...found, released: { ...found.released, commit: of } });
  assert.deepEqual([told(release, {}, named(side)), told(release, {}, named(release)), told(change, {}, named(old)), told(release, {}, { ...found, before: found.released })], [[true, 1], [true, 1], [false, 1], [true, 1]], 'no other commit can be named, nor another one before it');
  assert.deepEqual([told(back), told(release, { base: later }), told(change, { base: later })], [[true, 1], [true, 1], [false, 0]], 'a release with an older plugin; one that lacks what main has since; a change that is no release may');
});

test('the released version is named in one place', () => {
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const workflows = ['model-apps-script-tests.yml', 'model-apps-release-comparison.yml'].map((name) => path.join(REPO_ROOT, '.github', 'workflows', name));
  // A reviewed list says which release it is from, and is refused when that is not the one of released.json.
  // The suite's own fetches of that release, for the downgrade tests and the memory limits, are held to its list of releases (run-tests.test.js).
  const said = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s+(?:run: )?git fetch --no-tags |^\s+extract \d/.test(line)).join('\n');
  const naming = [...files(TOOL).filter((file) => path.basename(path.dirname(file)) !== 'reviewed'), ...workflows].filter((file) => said(file).includes(lists.released.commit.slice(0, 9)));
  assert.deepEqual(naming.map((file) => path.basename(file)), ['released.json']);
});

test('beside a release only the version itself and the random part of a temporary name are left out: another version, place, order or number stays a difference', () => {
  const digest = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 16);
  const of = (text) => { const k = digest(text); return { scenarios: { s: { stdout: [text], fileOps: null, files: { f: `created file 666 ${k}` }, origins: { texts: { [k]: text }, marked: { stdout: [text], fileOps: null, files: { f: `created file 666 \uE002${k}.${k}\uE003` } } } } } }; };
  const log = (version, more = '') => `{"pluginName":"model-apps","pluginVersion":"${version}"${more}}`;
  const equal = (text) => { const r = of(text); withVersionOf(r, '2.31.0', '2.30.0'); return JSON.stringify(r) === JSON.stringify(of(log('2.30.0'))); };
  assert.deepEqual([log('2.31.0'), log('2.29.0'), log('2.31.0', ',"more":1'), log('2.31.0').replace('pluginVersion', 'nodeVersion')].map(equal), [true, false, false, false]);
  const name = (random, more = '') => `rename <RUN>/a/.x.json${more}.1735689600000.${random}.tmp -> <RUN>/a/x.json -> ok`;
  const [one, two] = ['84f76bb8c97765cf545aca57a034cacd', '7746f5918eaa8f4e79622e21ca5a083f'];
  assert.equal(withoutDrawn(name(one)), withoutDrawn(name(two)));
  assert.notEqual(withoutDrawn(name(one)), withoutDrawn(name(one, '.y')));
  for (const kept of ['writeFile <RUN>/a/x.json data 84f76bb8c97765cf -> ok', 'open <RUN>/home/app-create/84f76bb8c97765cf545aca57a034cacd.json', 'rm <RUN>/a/0de8fd']) assert.equal(withoutDrawn(kept), kept);
});

const file = (raw) => ({ kind: 'file', raw });
const state = (more = {}) => ({ inventory: { tables: ['t'], columns: { t: ['a'] }, keys: {}, relationships: [], optionSets: [], solutionComponents: [] }, contents: {}, unpublished: [], rows: null, ...more });
const ran = (more = {}) => ({ id: 's', exit: 0, signal: null, timedOut: false, stdout: '', stderr: '', writes: [], requests: [], folderBefore: new Map([['app/app-spec.json', file('1')]]), folderAfter: new Map([['app/app-spec.json', file('1')]]), before: state(), after: state(), ...more });
const no = { exit: 1, stdout: '{"ok":false,"code":"X_REFUSED","error":"no"}\n' };

test('a hand-over is judged by what the command did, and a crash or a hang is never a refusal', () => {
  const one = (reader, ...steps) => { const c = judge.judgeCell({ reader, steps }); return [c.result, c.stopped]; };
  const and = (rel) => new Map([['app/app-spec.json', file('1')], [rel, file('2')]]);
  const lock = and('app/.maker-workspace/app-build.0a1b.lock');
  for (const [title, got, want] of [
    ['success', one({}, ran()), ['WORKS', null]], ['a refusal in words', one({}, ran(no)), ['REFUSES', null]], ['one plain sentence', one({}, ran({ exit: 1, stderr: 'Workspace schema version 2 is newer than this SDK supports.\n' })), ['REFUSES', null]],
    ['no words', one({}, ran({ exit: 1 })), ['FAILS', null]], ['a stack', one({}, ran({ ...no, stderr: 'TypeError: x\n    at f (C:\\a\\b.js:1:2)\n' })), ['FAILS', 'crashed']], ['a hang', one({}, ran({ ...no, timedOut: true })), ['FAILS', 'timed out']],
    ['a refusal after a write', one({}, ran({ ...no, writes: [{ method: 'POST', where: '/x' }] })), ['FAILS', null]], ['a changed workspace', one({}, ran({ ...no, folderAfter: and('app/.maker-workspace/manifest.json') })), ['FAILS', null]],
    ['its run log only', one({}, ran({ ...no, folderAfter: and('app/.maker-workspace/build-log.jsonl') })), ['REFUSES', null]], ['a dead lock taken', one({}, ran({ ...no, folderBefore: lock })), ['REFUSES', null]], ['a lock left', one({}, ran({ ...no, folderAfter: lock })), ['FAILS', null]],
    ['a changed spec', one({}, ran({ folderAfter: new Map([['app/app-spec.json', file('2')]]) })), ['FAILS', null]], ['a reader that writes', one({ reads: true }, ran({ writes: [{ method: 'POST', where: '/x' }] })), ['FAILS', null]],
    ['a follow-up that fails', one({}, ran(), ran({ ...no, id: 'verify' })), ['FAILS', null]], ['what must be refused', one({ mustRefuse: true }, ran()), ['FAILS', null]],
    ['refused twice', one({}, ran(no), ran({ ...no, id: 'again', folderAfter: and('app/.maker-workspace/build-log.jsonl') })), ['REFUSES', null]], ['refused, then stopped after a write', one({}, ran(no), ran({ ...no, id: 'again', writes: [{ method: 'POST', where: '/x' }] })), ['FAILS', null]],
    ['refused, then stopped after a changed file', one({}, ran(no), ran({ ...no, id: 'again', folderAfter: and('app/.maker-workspace/manifest.json') })), ['FAILS', null]], ['a plan that broke off, then a refusal', one({ judged: 1 }, ran({ ...no, id: 'plan', writes: [{ method: 'POST', where: '/x' }] }), ran(no)), ['FAILS', null]],
    ['contents that changed', one({}, ran({ faults: ['a page became another'] })), ['FAILS', null]],
  ]) assert.deepEqual(got, want, title);
  assert.equal(judge.judgeCell({ reader: {}, steps: [ran()], problems: ['the harness failed'] }).result, 'INVALID');
});

test('an edit is in the service only when it is saved and published', () => {
  const edit = { mark: 'one', table: 't', column: 'new', app: 'A', description: 'd', views: ['V'], page: '>Kitchen one<' };
  const both = (value, other = value) => ({ saved: value, published: other });
  const page = (text) => ({ filename: 'src/pages/page.tsx', content: { base64: Buffer.from(text).toString('base64') } });
  const held = (more = {}, unpublished = []) => ({ ...state({ unpublished }), inventory: { ...state().inventory, columns: { t: ['new'] } }, contents: Object.fromEntries(Object.entries({ 'row appmodules 1': both({ name: 'A', description: 'd' }), 'row savedqueries 2': both({ name: 'V', layoutxml: 'new' }), 'page file 3': page('<b>Kitchen one</b>'), 'page published 4': { files: [page('<b>Kitchen one</b>')] }, ...more }).map(([key, content]) => [key, { content }])) });
  const lost = (s) => judge.judgeCell({ reader: {}, steps: [ran({ after: { ...state(), ...s } })], edits: [edit] }).reasons.length;
  assert.equal(lost(held()), 0);
  for (const wrong of [held({ 'row appmodules 1': both({ name: 'A', description: 'd' }, { name: 'A', description: 'before' }) }), held({ 'row savedqueries 2': both({ name: 'V', layoutxml: 'old' }, { name: 'V', layoutxml: 'new' }) }), held({ 'page file 3': page('<b>Kitchen</b>') }), held({ 'page published 4': { files: [page('<b>Kitchen</b>')] } }), held({}, ['table t']), { ...held(), inventory: { ...state().inventory, columns: {} } }]) assert.equal(lost(wrong), 1);
});

test('a census leaves out the solution\u2019s creation record, which only one of two versions may keep, and nothing else of its kind', () => {
  const id = '61c9a73c-0000-8000-a000-000000000001';
  const census = (name) => judge.census({ ...state(), inventory: { ...state().inventory, solutionComponents: [`S 61 ${id}`, 'S 61 other'] }, contents: { [`row webresourceset ${id}`]: { content: { saved: { name } } } } });
  const counted = (c) => [c['solution components of type 61'], Object.keys(c).some((k) => k.startsWith('webresourceset '))];
  assert.deepEqual([counted(census('contoso_buildrecord_61c9a73c')), counted(census('contoso_buildrecord.js'))], [[1, false], [2, true]]);
});
test('beside its control a cell is red for what is lost, and one reviewed entry covers one refusal and no crash', () => {
  const works = { cell: 'P>T s c', result: 'WORKS', reasons: [], notes: [], refusal: null, stopped: null, outcome: { census: { 'table t': 1 }, foreign: [], writes: 1 } };
  const refuses = { ...works, result: 'REFUSES', refusal: { code: 'X', text: 'no' } };
  const than = (cell, control) => judge.besideControl(cell, control, {}).verdict;
  assert.deepEqual([than(works, works), than(refuses, works), than(refuses, refuses), than(refuses, { ...works, result: 'FAILS' }), than({ ...works, outcome: { ...works.outcome, census: {} } }, works), than(works, { result: 'INVALID' })], ['ok', 'GAP', 'ok', 'GAP', 'FAIL', 'INVALID']);
  assert.deepEqual([judge.besideProduction({ ...refuses, verdict: 'ok' }, works).verdict, judge.besideProduction({ ...refuses, verdict: 'ok' }, refuses).verdict], ['GAP', undefined]);
  const gap = { ...refuses, verdict: 'GAP', differences: [] };
  const entry = { cell: 'P>T s c', says: judge.saysOf(gap), why: 'looked at by a person' };
  const red = (cell, e) => { const r = judge.applyReviewed([cell], [e], new Set(['P>T s c'])); return [r.red.length, r.problems.length]; };
  assert.deepEqual([red(gap, entry), red({ ...gap, refusal: { code: 'Y', text: 'no' } }, entry), red({ ...gap, stopped: 'crashed' }, entry), red(gap, { ...entry, why: '?' }), red({ ...gap, verdict: 'ok' }, entry)], [[0, 0], [1, 1], [1, 1], [0, 1], [0, 1]]);
  const failed = { ...works, result: 'FAILS', verdict: 'FAIL', differences: [], reasons: ['rebuild failed after 3 write(s), the first POST /x', 'rebuild failed and changed the folder: changed app/a'] };
  assert.deepEqual(red(failed, { ...entry, says: judge.saysOf(failed) }), [1, 1], 'a failure after something was written is never right');
  // The same failure in both versions: the same requests and files too, but for those a state names as chance.
  const did = (...lines) => ({ ...failed, outcome: { ...works.outcome, did: ['rebuild POST /x', ...lines] } });
  const like = (b, aside) => judge.alike(did('rebuild POST /forms'), b, aside);
  const chance = { did: /\/forms$/, says: /form '[AB]' was sent[^|]*/ };
  assert.deepEqual([like(did('rebuild POST /forms')), like(did()), like(did(), chance), like(did('rebuild POST /roles'), chance), like(did('rebuild changed app/manifest.json'), chance), like(did('rebuild POST /x'), chance)], [true, false, true, false, false, false]);
  const stops = (text) => ({ ...did(), refusal: { code: null, text } });
  assert.deepEqual(["form 'B' was sent, a view", "form 'C' was sent, a card", "form 'B' was refused"].map((text) => judge.alike(stops("form 'A' was sent, a card"), stops(text), chance)), [true, false, false]);
});

test('only what one version varies in by itself is left out of a comparison', () => {
  const d = (part, change, subject, scenario = 's') => ({ scenario, part, change, subject, before: change === 'added' ? null : subject, after: change === 'removed' ? null : subject });
  const swap = (scenario) => ['a', 'b'].flatMap((r, i) => [d('tokens', 'removed', `az ${r} -> <token g${i + 1}>`, scenario), d('tokens', 'added', `az ${r} -> <token g${2 - i}>`, scenario)]);
  const kept = [d('files', 'added', 'tmp/node-compile-cache/x'), d('files', 'changed', 'app/x'), d('tokens', 'added', 'az c'), d('spawns', 'added', 'az.cmd', 'other'), ...swap('other')];
  assert.deepEqual(withoutVolatile([d('files', 'changed', 'tmp/node-compile-cache/x'), ...swap('s').filter((x) => x.scenario === 'two'), ...swap('two'), d('tokens', 'removed', 'az a', 'three'), d('tokens', 'added', 'az a', 'three'), ...kept]), kept);
  const at = (h, folder) => `write fd:<RUN>\\home\\.power-platform-skills\\model-apps\\${folder}\\${h.repeat(64)}.json data ${h.repeat(16)} -> ok`;
  const left = (folder) => namedRecords([d('fileOps', 'removed', at('a', folder)), d('fileOps', 'added', at('b', folder))], [{ scenarios: {} }]).length;
  assert.deepEqual(['app-create', 'first-build', 'page-create'].map(left), [0, 0, 2], 'a record is named by a drawn digest in these two folders only');
  // The creation record's own id, and what holds it, are derived from drawn ids: its read, the create right after it, and the lines of its file are named, nothing else.
  const id = (c) => `${c.repeat(8)}-aaaa-8aaa-aaaa-aaaaaaaaaaaa`;
  const sent = (c, ...more) => creationRecordNamed([{ ...d('requests', 'added', `GET /v9.0/webresourceset(${id(c)})?$select=name`), after: c, at: 4 }, { ...d('requests', 'added', 'POST /v9.0/webresourceset'), after: c, at: 5 },
    d('fileOps', 'added', `writeFile fd:<RUN>\\workspace\\creation-record.${'e'.repeat(64)}.json.<pid>.build.tmp data ${c.repeat(16)} -> ok`), ...more]);
  assert.deepEqual(sent('1'), sent('2'));
  const other = [{ ...d('requests', 'added', 'POST /v9.0/webresourceset'), after: '3', at: 9 }, d('fileOps', 'added', `writeFile fd:<RUN>\\workspace\\manifest.json data ${'3'.repeat(16)} -> ok`)];
  assert.deepEqual(sent('1', ...other).slice(3), other, 'another web resource, or another file, is compared as it is');
  const folder = access.read('D:AI(A;OICI;FA;;;BA)(A;OICI;GXGR;;;BU)', 'S-1-5-9-500');
  assert.deepEqual(['D:AI(A;ID;FA;;;BA)', 'D:AI(A;ID;FA;;;BA)(A;;FR;;;WD)', 'D:NO_ACCESS_CONTROL'].map((sddl) => access.textOf(sddl, 'S-1-5-9-500', folder)), ['as its folder', 'own [WD FR], from the folder [BA FA]', 'anyone']);
  assert.deepEqual(['created file 666 a access as its folder', 'created file 666 a access not read'].map((text) => access.recorded({ scenarios: { s: { files: { f: text } } } })), [true, false], 'not read on both versions is no agreement');
});

test('a surface run whose --match names no scenario is refused', async () => {
  const out = makeTempDir('surface-match-');
  const tree = { plugin: PLUGIN_ROOT, pcf: path.join(REPO_ROOT, 'plugins', 'pcf'), commit: 'c' };
  // --complete records nothing: a scenario that is named is then missing, which says that it was chosen.
  const run = (match, ...more) => require(path.join(TOOL, 'surface.js')).main(['--plugin', 'pcf', '--match', match, ...more, '--complete', '--out', out], { versions: () => ({ P: { ...tree, label: 'P' }, T: { ...tree, label: 'T' }, helper: () => differential }) });
  await assert.rejects(run('no-such-scenario'), /no scenario of pcf has "no-such-scenario" in its name/);
  await assert.rejects(run('pcf'), /recordings are missing/);
  // The suite's own scenarios are chosen from in the same way.
  await assert.rejects(run('no-such-scenario', '--suite'), /no scenario of pcf has "no-such-scenario" in its name/);
  await assert.rejects(run(differential.SCENARIOS[0].id, '--suite'), (error) => { const all = differential.SCENARIOS.filter((s) => s.id.includes(differential.SCENARIOS[0].id)).length * 2; assert.match(error.message, new RegExp(`^${all} of ${all} recordings are missing`)); return true; });
});

test('the parts of a run are put together and judged only when they are one whole run, and what a run left can be judged again', async () => {
  const root = makeTempDir('assembly-');
  const { partsProblems, assemble, judgeRun, redsOf, rejudge } = require(path.join(TOOL, 'merge.js'));
  const { productionOf, controlOf, besideOthers, codeOf } = require(path.join(TOOL, 'cross-version.js'));
  const { authored, unlike } = require(path.join(TOOL, 'lib', 'states.js'));
  const write = (name, value) => { const at = path.join(root, name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, typeof value === 'string' ? value : JSON.stringify(value)); return at; };
  const facts = { node: 'v', platform: 'p', tool: 't', versions: {} };
  const part = (index, files) => { for (const [name, value] of Object.entries({ 'shard.json': '{}', 'model-apps-inventory.json': 'the same', ...files })) write(`part-${index}/${name}`, value); return { at: path.join(root, `part-${index}`), kind: 'surface', index, of: 2, total: 4, count: 2, account: 'user', ...facts }; };
  const here = JSON.stringify(Object.values(facts));
  const two = [part(1, { 'model-apps-parts/head/a.json': '1', 'egress.jsonl': 'x\n' }), part(2, { 'model-apps-parts/head/b.json': '2', 'egress.jsonl': 'y\n' })];
  const out = path.join(root, 'out');
  assert.deepEqual(partsProblems(two, { surface: 2 }, here), []);
  assemble(two, out);
  assert.deepEqual([fs.readdirSync(path.join(out, 'model-apps-parts', 'head')), fs.readFileSync(path.join(out, 'egress.jsonl'), 'utf8')], [['a.json', 'b.json'], 'x\ny\n']);
  for (const [title, parts, said] of [['one missing', two.slice(1), /part 1 of 2 is there 0 times/], ['one twice', [...two, two[1]], /part 2 of 2 is there 2 times/], ['another tool', [two[0], { ...two[1], tool: 'u' }], /another version, tool or Node/], ['another kind', [...two, { ...two[1], kind: 'x' }], /was not expected/]]) assert.match(partsProblems(parts, { surface: 2 }, here).join(), said, title);
  assert.throws(() => assemble([two[0], part(2, { 'model-apps-inventory.json': 'another' })], out), /read otherwise what a version accepts/);
  assert.throws(() => assemble([two[0], part(2, { 'model-apps-parts/head/a.json': '1' })], out), /is in two parts/);
  const hung = write('hung.js', 'setInterval(() => {}, 1000);');
  assert.throws(() => judgeRun(out, hung, [], 'surface.json', 1500), /NOT COMPLETE: hung\.js did not judge in/);

  assert.deepEqual(['P>T built plan', 'T>P built plan', 'R>T built plan', 'relay P>T>P'].map((name) => [controlOf(name), productionOf(name)]), [['T>T built plan', 'P>P built plan'], ['P>P built plan', 'P>P built plan'], ['T>T built plan', 'R>P built plan'], ['relay P>P>P', 'relay P>T>P']], 'beside a cell stand its own version and the released one');
  // A relay or a trip that loses a page is red, whatever another chain does: it has no twin in the released version, and is none to itself.
  const chain = (cell, lost) => { const [W, , X] = cell.split(' ')[1].split('>'); return { cell, W, X, state: cell.split(' ')[0], command: cell.split(' ')[0], refusal: null, stopped: null, result: lost ? 'FAILS' : 'WORKS', reasons: lost ? ["T edit-two: the maker's edit was lost: the source of the page, published"] : [], outcome: { census: {}, foreign: [], did: [] } }; };
  const chains = (...lost) => besideOthers(['relay T>T>T', 'relay P>P>P', 'relay T>P>T', 'relay R>P>T', 'relay P>T>P', 'trip P>P>P', 'trip P>T>P'].map((cell) => chain(cell, lost.includes(cell))), { READERS: {}, STATES: [] });
  const redOf = (compared) => judge.applyReviewed(compared, [], new Set()).red.map((c) => [c.cell, Boolean(c.sameInProduction)]);
  assert.deepEqual([redOf(chains()), redOf(chains('relay T>P>T', 'relay R>P>T')), redOf(chains('trip P>T>P'))], [[], [['relay T>P>T', false], ['relay R>P>T', false]], [['trip P>T>P', false]]]);
  const failing = (cell) => ({ ...chain('relay T>T>T', true), cell, W: cell[0], X: cell[2], state: 's', command: 'c' });
  const pair = (STATES) => besideOthers([failing('P>P s c'), failing('T>T s c')], { READERS: {}, STATES });
  assert.deepEqual(pair([{ id: 's' }]).map((c) => c.sameInProduction), [undefined, true]);
  // Some cells judged by themselves, as the short check does, are red where the full verdict has them red, and nowhere else.
  const [released, mine] = pair([{ id: 's' }]);
  for (const [title, cells, code] of [
    ['the same failure in both versions', [released, mine], 0], ['one of this version alone', [released, { ...mine, sameInProduction: false }], 1], ['a refusal of this version alone', [{ ...mine, result: 'REFUSES', verdict: 'GAP', sameInProduction: false }], 1], ['a reviewed one', [{ ...mine, result: 'REFUSES', verdict: 'GAP', sameInProduction: false, reviewed: 'why' }], 0],
    ['a crash of both', [released, { ...mine, stopped: 'crashed' }], 1], ['a hang of the released version', [{ ...released, stopped: 'timed out' }], 1], ['one that could not be measured', [{ ...released, result: 'INVALID', verdict: 'INVALID' }, mine], 2],
    ...[null, undefined, '', '  ', 'works', 'OK', {}, ['WORKS'], true].map((result) => [`one whose result is ${JSON.stringify(result)}, whatever else it says`, [released, { ...mine, result, verdict: 'ok', sameInProduction: false }], 2]), ['such a one of the released version', [{ ...released, result: null, verdict: 'ok' }, mine], 2],
  ]) {
    const full = redsOf({ expected: { cells: cells.map((c) => c.cell), controls: {} }, cells: Object.fromEntries(cells.map((c) => [c.cell, judge.told(c)])) }).filter((line) => line.startsWith('cell '));
    assert.deepEqual([codeOf(cells, []), full.length > 0], [code, code > 0], title);
  }
  assert.equal(codeOf([released, mine], ['a row that explains nothing']), 1);
  assert.throws(() => pair([]), /^Error: T>T s c could not be judged: /, 'an error of the judge says which cell it was');
  assert.throws(() => besideOthers([{ ...chain('relay T>P>T'), outcome: null }, chain('relay T>T>T')], { READERS: {}, STATES: [] }), /^Error: relay T>P>T could not be judged: /);
  // A page of a download is where its spec says, not beside it.
  for (const [name, text] of [['one', 'a'], ['two', 'b']]) { write(`${name}/app-spec.json`, { app: { name: 'A' }, pages: [{ name: 'P', source: { codeFile: 'pages/1/page.tsx' } }] }); write(`${name}/pages/1/page.tsx`, text); }
  write('three/app-spec.json', { app: { name: 'A' }, pages: [{ name: 'P', source: { codeFile: 'pages/1/page.tsx' } }] });
  const folder = (name) => authored(path.join(root, name));
  assert.deepEqual([unlike(folder('one'), folder('one')), unlike(folder('one'), folder('two')), unlike(folder('one'), folder('three'))], [[], ['/pages/0: "a" became "b"'], ['/pages/0: "a" became "pages/1/page.tsx is not there"']]);

  // A judged run as its artifact holds it: one hand-over, one scenario on both versions of each plugin, and as many specs as there must be.
  const specs = JSON.stringify(Array.from({ length: 5000 }, (x, i) => [`s${i}`, '{}']));
  const digest = require('node:crypto').createHash('sha256').update(specs).digest('hex').slice(0, 12);
  const said = Object.fromEntries(JUDGES.map((name) => [name, { digest, judged: 5000, refused: {}, crashed: {} }]));
  const parts = (line) => ({ exit: 0, timedOut: false, requests: [], unmatched: 0, tokens: [], retries: [], spawns: [], waits: [], stdout: [line], stderr: [], fileOps: [], files: {}, problems: [] });
  const recorded = (line, id) => ({ recording: { format: differential.FORMAT, platform: process.platform, scenarios: { [id]: { ...parts(line), origins: { marked: parts(line), texts: {} } } } } });
  // Held to lists of its own: those of the checkout are about another run.
  const NONE = { cells: [], specs: { reasons: {}, rows: [] }, windows: [], rows: { reasons: {}, rows: [] } };
  const run = ({ line = 'a', exit = 0, head = said, lists: held = NONE } = {}) => {
    write('judged/verdict.json', { mode: 'release', versions: { T: { commit: 'c' }, P: { commit: lists.released.commit } }, expected: { cells: ['P>T s c'], controls: { cells: ['one'] }, surface: 2, pcf: 2, rows: 2 }, controls: { cells: { one: 'held' } } });
    for (const label of ['P', 'T']) write(`judged/rows-c-merged/rows/${label}-s.json`, { id: 's', label, problems: [], steps: [{ id: 'one', exit: label === 'T' ? exit : 0, stopped: null, wrong: [] }] });
    write('judged/rows-c-merged/rows.json', { scenarios: ['s'] });
    write('judged/cross-c-merged/summary.json', { cells: [{ cell: 'P>T s c', result: 'WORKS', verdict: 'ok', reasons: [], differences: [], refusal: null, stopped: null }] });
    for (const [name, value] of [['specs', specs], ['specs-released', said], ['specs-head', head]]) write(`judged/specs-c-merged/${name}.json`, value);
    for (const [which, name, id] of [['surface', 'model-apps', 'preview'], ['pcf', 'pcf', 'pcf-preview']]) {
      write(`judged/${which}-c-merged/surface.json`, { plugins: [name], ids: [`${name}-inventory`, id], differences: [], uncovered: [], problems: [] });
      write(`judged/${which}-c-merged/${name}-recordings.json`, { sides: [recorded('a', id), recorded(which === 'surface' ? line : 'a', id)] });
    }
    const tree = { plugin: PLUGIN_ROOT, pcf: path.join(REPO_ROOT, 'plugins', 'pcf') };
    return rejudge(path.join(root, 'judged'), { versions: () => ({ P: { ...tree, commit: lists.released.commit }, T: tree, helper: () => differential }), lists: held, commands: new Map([['s', ['one']]]) });
  };
  assert.deepEqual([await run(), await run({ line: 'b' }), await run({ head: { ...said, verify: { ...said.verify, crashed: { s1: 'x is undefined' } } } })], [0, 1, 1], 'a good run; one more line; a crash');
  const rows = { ...NONE, windows: lists.entriesOf([['meant', ['preview'], 'stdout', 'removed', 'a', 1], ['meant', ['preview'], 'stdout', 'added', 'b', 1]], { meant: { why: 'planted by this test', affected: 'no one', changelog: null, test: 'this one' } }, 1) };
  assert.deepEqual([await run({ line: 'b', lists: rows }), await run({ lists: rows }), await run({ lists: { ...NONE, cells: [{ cell: 'P>T s d', says: 'x', why: 'planted by this test' }] } })], [0, 1, 1], 'rows that explain the run, rows that explain nothing in it, and a cell it does not have');
  assert.deepEqual([await run({ exit: 1 }), await run({ exit: 1, lists: { ...NONE, rows: { reasons: { meant: { why: 'planted by this test' } }, rows: [['meant', ['s/one'], 'exit', 0, 1]] } } })], [1, 0], 'a scenario with sample rows that ends otherwise, and the row that explains it');
  assert.equal(await run(), 0);
  await assert.rejects(run({ head: { ...said, verify: { ...said.verify, judged: 0 } } }), /INCOMPLETE: the judge "verify"/);
  const good = lists.readJson(path.join(root, 'judged', 'verdict-again.json'));
  const reds = (more) => redsOf({ ...good, specs: { ...good.specs, problems: [] }, ...more }).length > 0;
  const cell = (...x) => ({ cells: { 'P>T s c': x } });
  assert.deepEqual([{}, { cells: {} }, { controls: {} }, { controls: { cells: { one: 'missed' } } }, { specs: undefined }, { surface: undefined }, { rows: undefined }, cell('INVALID', 'INVALID', '', null), cell(null, 'ok', '', null), cell(), cell('FAILS', 'FAIL', '', 'crashed'), cell('REFUSES', 'GAP', '', null), cell('REFUSES', 'GAP', 'reviewed', null)].map(reds), [false, true, true, true, true, true, true, true, true, true, true, true, false], 'what is not there, or did nothing, is red');
  const own = { ...good, specs: { ...good.specs, problems: [] }, expected: { ...good.expected, cells: ['P>T s c', 'P>P s c'] } };
  assert.deepEqual([null, 'timed out'].map((stopped) => redsOf({ ...own, cells: { ...good.cells, 'P>P s c': ['FAILS', 'FAIL', '', stopped] } }).length), [0, 1], 'a stop of the released version alone is red too, and its own failure is not this version\'s');
});
