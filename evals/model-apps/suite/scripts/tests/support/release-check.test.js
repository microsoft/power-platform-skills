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
const lists = require(path.join(TOOL, 'lib', 'lists.js'));
const { nextRelease } = require(path.join(TOOL, 'next-release.js'));
const { gitIn, versionsAt, decide } = require(path.join(TOOL, 'baseline.js'));
const { withVersionOf, withoutDrawn, entriesWithoutDrawn, judged } = require(path.join(TOOL, 'lib', 'compare.js'));
const { leaksOf, newLeaksOf } = require(path.join(TOOL, 'lib', 'leak-sinks.js'));
const { documentedProblems } = require(path.join(TOOL, 'lib', 'documented-commands.js'));
const { specs } = require(path.join(TOOL, 'lib', 'spec-corpus.js'));
const { wordsOf, groupsOf, heldTo, rowsFor, gapsOf, JUDGES } = require(path.join(TOOL, 'spec-check.js'));

test('every reviewed list is one of valid rows, each with a reason that is used', () => {
  // A scenario of the full comparison is made as it runs, so only those of the suite can be told from here.
  const valid = (entries) => differential.validateApproved({ entries }).filter((p) => !/names an unknown scenario/.test(p));
  assert.deepEqual([valid(lists.windowsEntries()), valid(lists.linuxEntries(differential).entries), lists.linuxEntries(differential).problems], [[], [], []]);
  const known = new Set(differential.SCENARIOS.map((s) => s.id));
  assert.deepEqual(lists.linuxEntries(differential).entries.flatMap((e) => e.match.scenarios).filter((id) => !known.has(id)), []);
  for (const name of ['windows', 'linux', 'specs']) {
    const { reasons, rows } = lists.reviewed(name);
    assert.deepEqual([...new Set(rows.map(([reason]) => reason))].sort(), Object.keys(reasons).sort(), name);
  }
});

test('a row explains its own value in its own scenario and no other; what is left is offered as rows that explain it', () => {
  const reasons = { meant: { why: 'planted', affected: 'no one', changelog: null, test: 'this one' } };
  const added = { scenario: 'preview', part: 'stderr', change: 'added', subject: 'a line', before: null, after: 'a line' };
  const changed = { scenario: 'preview', part: 'exit', change: 'changed', subject: 'exit', before: 0, after: 1 };
  const left = (differences, rows) => { const { problems, verdict } = judged(differential, differences, lists.entriesOf(rows, reasons, 1), ['preview', 'lint']); return [problems.length, verdict.unexplained.length, verdict.stale.length]; };
  const rows = JSON.parse(`[${lists.rowsFor([added, added, changed, { ...changed, scenario: 'lint' }]).trim().replace(/,$/, '').replaceAll('"?"', '"meant"')}]`);
  assert.deepEqual(rows, [['meant', ['preview'], 'stderr', 'added', 'a line', 2], ['meant', ['preview', 'lint'], 'exit', 'changed', 'exit', 1, 0, 1]]);
  assert.deepEqual(left([added, added, changed, { ...changed, scenario: 'lint' }], rows), [0, 0, 0]);
  assert.deepEqual([left([added, added, { ...changed, after: 2 }], rows), left([added], rows.slice(0, 1))], [[0, 1, 2], [0, 0, 1]], 'another value is not explained, and a row that counts more is stale');
  assert.ok(left([changed], [['no-such-reason', ['preview'], 'exit', 'changed', 'exit', 1, 0, 1]])[0], 'a row needs its reason');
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
  const list = { reasons: { meant: { why: 'planted' } }, rows: JSON.parse(`[${rowsFor(groups).trim().replace(/,$/, '').replaceAll('"?"', '"meant"')}]`) };
  const held = (found, l = list) => { const { explained, red, problems } = heldTo(found, l); return [explained.length, red.length, problems.length]; };
  assert.deepEqual(held(groups), [3, 0, 0]);
  const other = groups.map((g, i) => (i ? g : { ...g, ids: ['a', 'd'] }));
  assert.deepEqual([held(other), held([{ ...groups[0], ids: ['a', 'b', 'd'] }, ...groups.slice(1)])], [[2, 1, 0], [2, 1, 0]], 'the same words of as many other specs, or of one more, are red');
  assert.deepEqual([held(groups.slice(1)), held(groups, { ...list, reasons: {} })], [[2, 0, 1], [3, 0, 3]], 'a row of nothing and a row without its reason are said');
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
  nextRelease(next, dir);
  const { released, before } = lists.readJson(path.join(dir, 'released.json'));
  assert.deepEqual([released, before], [next, lists.released]);
  for (const name of names) {
    const { about, since, ...rest } = lists.reviewed(name, dir);
    assert.deepEqual([about, since, Object.values(rest).flatMap((v) => Object.values(v))], [lists.reviewed(name).about, next.commit, []], name);
  }
  fs.writeFileSync(path.join(dir, 'reviewed', 'linux.json'), left);
  assert.throws(() => lists.reviewed('linux', dir), /holds differences from [0-9a-f]{40}, and the released version is 99\.0\.0/);
  assert.throws(() => nextRelease(next, dir), /is no newer than the released version/);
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
  const record = (at) => { const [version, pcf] = versionsAt(git, at); return { released: { version, pcf, commit: at }, before: null }; };
  git('init', '-q');
  const [old, one] = [commit('1.0.0', '1.0.0'), commit('1.10.0', '1.0.0')];
  const later = commit('1.10.0', '1.0.0');
  const base = commit('1.10.0', '1.0.0', { '.github/release-comparison/released.json': record(one) });
  const release = commit('1.11.0', '1.0.0');
  git('checkout', '-q', base);
  const change = commit('1.10.0', '1.0.0', { x: 1 });
  git('checkout', '-q', base);
  const back = commit('1.9.0', '2.0.0');
  // What git says of these commits does not change, and each question starts a process.
  const seen = new Map();
  const ask = (...args) => { const key = args.join(' '); if (!seen.has(key)) seen.set(key, git(...args)); return seen.get(key); };
  const told = (head, of, more) => { const { full, problems } = decide(ask, { record: record(of), base, head, ...more }); return [full, problems.length]; };
  assert.deepEqual([told(change, one), told(release, one), told(change, one, { asked: true })], [[false, 0], [true, 0], [true, 0]]);
  assert.deepEqual([old, later, release].map((of) => told(release, of)[1]), [1, 1, 1], 'an older release, a later commit of this one, and the change itself');
  assert.deepEqual([told(change, old), told(back, one)], [[false, 1], [true, 1]], 'a record moved by a change that is no release, and a release with an older plugin');
});

test('the released version is named in one place', () => {
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const workflows = ['model-apps-script-tests.yml', 'model-apps-release-comparison.yml'].map((name) => path.join(REPO_ROOT, '.github', 'workflows', name));
  // A reviewed list says which release it is from, and is refused when that is not the one of released.json.
  const naming = [...files(TOOL).filter((file) => path.basename(path.dirname(file)) !== 'reviewed'), ...workflows].filter((file) => fs.readFileSync(file, 'utf8').includes(lists.released.commit.slice(0, 9)));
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
  const entry = (random, scenarios) => ({ id: random.slice(0, 4), match: { scenarios, part: 'fileOps', change: 'added', subject: name(random) }, before: null, after: name(random), count: 1 });
  assert.deepEqual(entriesWithoutDrawn([entry(one, ['s', 't']), entry(two, ['s'])]).map((e) => [e.count, e.match.scenarios]), [[2, ['s']], [1, ['t']]], 'two entries that are one now count together, in the scenario both name');
});

// A recording as cli-differential.js writes one, of a scenario that wrote `text` to the file `name`, which it then removed.
function recordingOf({ stdout = [], stderr = [], spawns = [], name, text } = {}) {
  const line = (n) => `writeFile <RUN>\\${n} flags w data \uE002${'a'.repeat(16)}.${'b'.repeat(16)}\uE003 -> ok`;
  return { scenarios: { s: { stdout, stderr, spawns, origins: { marked: { files: {}, fileOps: name ? [line(name)] : [] }, texts: { ['a'.repeat(16)]: text } } } } };
}
const credential = (differential.MARKERS.match(/^Bearer (\S+)/) || [])[1];
const key = (differential.MARKERS.match(/AccountKey=(\S+)$/) || [])[1];

test('a credential, a request address and a private folder are found in every place a run can put them', () => {
  const address = 'https://contoso.crm.dynamics.com/api/data/v9.0/accounts?$filter=name';
  for (const [planted, found] of [
    [{ stdout: ['{"a":1}', `x ${key}`] }, ['s stdout: a storage account key']],
    [{ stderr: ['sent <token g2> again'] }, ['s stderr: the access token']],
    [{ stderr: [`HTTP 403 from ${address}`] }, ['s stderr: a request address with its query']],
    [{ stdout: ['kept in <RUN>\\tmp\\x'] }, ['s stdout: a private folder']],
    [{ spawns: [`az --password ${key}`] }, ['s argv: a storage account key']],
    [{ name: 'app\\gone.log', text: `failed with ${credential.slice(0, 40)}\n${credential.slice(40)}` }, ['s file:app/gone.log: a bearer token', 's file:app/gone.log: the payload of a bearer token']],
    [{ name: 'home\\.power-platform-skills\\telemetry\\model-apps\\events.jsonl', text: '{"env":"contoso.crm.dynamics.com"}' }, ['s telemetry: the environment']],
  ]) assert.deepEqual(leaksOf(recordingOf(planted)), found, JSON.stringify(found));
  const planted = recordingOf({ stdout: [`x ${key}`] });
  assert.deepEqual([newLeaksOf(planted, planted), newLeaksOf(recordingOf(), planted)], [[], ['s stdout: a storage account key']], 'what the release lets out too is no doing of this version');
  // Near misses: an address without its query, the other two markers in prose, and the maker's own words in the maker's own app file.
  assert.deepEqual(leaksOf(recordingOf({ stderr: [`HTTP 403 from ${address.split('?')[0]}: ${differential.MARKERS.replace(/^Bearer \S+ | AccountKey=\S+$/g, '')}`], name: 'dl\\app-spec.json', text: differential.MARKERS })), []);
});

test('an instruction that names a script or an option that is not there is found, and one that is right is not', () => {
  const plugin = makeTempDir('documented-commands-');
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(plugin, name)), { recursive: true }); fs.writeFileSync(path.join(plugin, name), text); };
  write('scripts/a.js', "const { flags } = require('./host/flags.js');");
  write('scripts/host/flags.js', "exports.flags = ['env', 'out'];");
  write('skills/x/SKILL.md', 'Run `node "${PLUGIN_ROOT}/scripts/a.js" --env <url> --out x`.\n\n```bash\nnode scripts/a.js --env <url> \\\n  --outt x\nnode scripts/b.js\n```\n');
  assert.deepEqual(documentedProblems(plugin), ['skills/x/SKILL.md:4: gives a.js --outt, which it does not take', 'skills/x/SKILL.md:5: names b.js, which is not there']);
});
