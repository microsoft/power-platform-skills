'use strict';
// Two-host parity of the engine's read operation, app.read: the command line's own download of an app, recorded, replayed to the
// registered operation in two hosts, compared.
//
//   recorded            download-model-app.js main() downloads an app built into the stateful fake environment
//                       (evals/model-apps/suite/scripts/tests/helpers/app-read-replay.js): every request it sent, in order, with its
//                       answer, and every file it wrote. That recording is the only thing either host is answered from.
//   two hosts           the engine `require`d in Node over the vendored SDK core loaded in Node, and the engine BUNDLE in a strict
//                       realm with the SDK core in a realm of its own behind the test host's marshalling adapter, both under the
//                       `local` profile. Each must read the app (a refusal is not parity, even when both refuse alike), sending
//                       the command line's requests in its global order and no other.
//   compared            the two answers byte for byte, the requests each sent (all of them, in order), the bytes each staged
//                       (spec, baseline and every page file), and how often each loaded the page parser (the fixture says how
//                       often it must); and the staged spec and pages against the files the command line wrote.
// The fixture set is this file's own: APP_READ_FIXTURES, pinned by id in APP_READ_FIXTURE_IDS. OPERATION_LABELS (the authoring
// operations) is not touched by it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The plugin's test helpers live in the suite, beside this evaluation.
const SUITE = path.join(__dirname, '..', '..', 'suite');
const replay = () => require(path.join(SUITE, 'scripts', 'tests', 'helpers', 'app-read-replay.js'));
const realms = () => require(path.join(SUITE, 'engine', 'tests', 'helpers', 'strict-sdk-realms.js'));

// The kitchen-sink app (every page kind, form, view and theme the spec covers), with the navigation on its generative page in two
// spellings: one the lexer reads alone, one after an object literal divided by a number, which the lexer reads as a regex and
// has to guess on, so the read loads the parser. And an app with secured columns (helpers/app-read-replay.js securedApp), whose
// download also reads the field security profiles that open them — reads the kitchen-sink download never sends. And the kitchen-sink
// app with its views and forms answered one row a page (pagedApp), so both hosts follow the command line's continuation links.
const APP_READ_FIXTURES = Object.freeze([
  Object.freeze({ id: 'kitchen-lexer', name: 'app.read: kitchen-sink app, a page the lexer reads alone', guessedPage: false, parserLoads: 0 }),
  Object.freeze({ id: 'kitchen-guessed', name: 'app.read: kitchen-sink app, a page the lexer guesses on', guessedPage: true, parserLoads: 1 }),
  Object.freeze({ id: 'secured-columns', name: 'app.read: an app with secured columns, its field security profiles read', secured: true, parserLoads: 0 }),
  Object.freeze({ id: 'kitchen-paged', name: 'app.read: kitchen-sink app read in pages, on the SDK\'s pager and a raw one', paged: true, parserLoads: 0 }),
]);

// The set, pinned by id apart from the fixtures themselves. The runner's count of app.read comparisons is derived from the fixtures,
// so a fixture removed (or renamed, or doubled) would shrink the comparison and still pass; held to this list, it fails the runner
// (a failing fixture, appReadSetProblem) and its test instead. A new fixture is added to both.
const APP_READ_FIXTURE_IDS = Object.freeze(['kitchen-lexer', 'kitchen-guessed', 'secured-columns', 'kitchen-paged']);

/** What keeps `fixtures` from being the `pinned` set of ids of `operation`'s fixtures, or null. */
function pinnedSetProblem(operation, pinned, fixtures) {
  const ids = fixtures.map((fixture) => (fixture ? fixture.id : undefined));
  const problems = [];
  const missing = pinned.filter((id) => !ids.includes(id));
  const unexpected = ids.filter((id) => !pinned.includes(id));
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (missing.length) problems.push(`missing ${missing.join(', ')}`);
  if (unexpected.length) problems.push(`not pinned ${unexpected.map(String).join(', ')}`);
  if (twice.length) problems.push(`more than once ${twice.join(', ')}`);
  return problems.length ? `the ${operation} fixtures are not the pinned set (${pinned.join(', ')}): ${problems.join('; ')}` : null;
}
/** What keeps `fixtures` from being the pinned app.read set, or null. */
const appReadSetProblem = (fixtures = APP_READ_FIXTURES) => pinnedSetProblem('app.read', APP_READ_FIXTURE_IDS, fixtures);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hex = (value) => (value === null || value === undefined ? null : Buffer.from(value).toString('hex'));
const stagedHex = (host) => {
  const staged = replay().stagedBytes(host);
  return { spec: hex(staged.spec), baseline: hex(staged.baseline), tree: Object.fromEntries(Object.entries(staged.tree).map(([k, v]) => [k, hex(v)])) };
};

// One host's run, kept as what the grading compares: never a live object.
function observed(answering, run) {
  return {
    answer: JSON.stringify(run.answer),
    ok: Boolean(run.answer && run.answer.ok === true),
    sent: answering.shapes.slice(),
    offOrder: answering.offOrder.slice(),
    staged: stagedHex(answering.host),
    loads: run.loads(),
    problems: run.verdict ? run.verdict.problems.slice() : [],
  };
}

/**
 * Records the command line's download for `fixture` and replays it to both hosts. Never throws: a recording or a run that fails
 * is returned as `error`, which the grading fails on.
 * @returns {Promise<{ recorded: number, files: object, node: object, realm: object } | { error: string }>}
 */
async function compareAppRead(fixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-read-parity-'));
  try {
    const { recordDownload, hostAnswering, runInNode, runInStrictRealm, securedApp, pagedApp } = replay();
    const recording = await recordDownload({ root, ...(fixture.secured ? securedApp() : fixture.paged ? pagedApp() : { guessedPage: fixture.guessedPage }) });
    const files = Object.fromEntries(Object.entries(recording.files).map(([name, bytes]) => [name, hex(bytes)]));
    const nodeAnswering = hostAnswering(recording.sent);
    const node = observed(nodeAnswering, await runInNode(nodeAnswering, recording.app));
    const realmAnswering = hostAnswering(recording.sent);
    const realm = observed(realmAnswering, await runInStrictRealm(realmAnswering, recording.app));
    return { recorded: recording.sent.length, files, node, realm };
  } catch (e) {
    return { error: (e && e.message) || String(e) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * The app.read row's assertions for one fixture's comparison. Each fails when the fixture was not compared at all (no fixture,
 * no recording, an empty one), so an absent comparison cannot pass as if it had been made.
 */
function gradeAppRead(compared, fixture) {
  const outcome = (problems) => (problems.length ? { status: 'fail', reason: problems.join('; ') } : { status: 'pass' });
  const absent = !fixture ? 'no app.read fixture'
    : !compared ? 'not compared'
      : compared.error ? `not compared: ${compared.error}`
        : !(compared.recorded > 0) ? 'the command line\'s download sent no request' : null;
  if (absent) {
    return ['read', 'host independence', 'command line'].map((what) => ({ text: `app.read ${what}`, result: outcome([absent]) }));
  }
  const { node, realm, files, recorded } = compared;
  const read = [];
  for (const [label, run] of [['node', node], ['realm', realm]]) {
    if (!run.ok) read.push(`${label}: not read: ${run.answer.slice(0, 300)}`);
    if (run.offOrder.length) read.push(`${label}: ${run.offOrder[0]}`);
    if (run.sent.length !== recorded) read.push(`${label}: sent ${run.sent.length} request(s), the command line ${recorded}`);
    for (const p of run.problems) read.push(`${label}: ${p}`);
  }
  const independent = [];
  if (node.answer !== realm.answer) independent.push(`the answers differ: realm ${realm.answer.slice(0, 200)} | node ${node.answer.slice(0, 200)}`);
  if (!same(node.sent, realm.sent)) {
    const at = node.sent.findIndex((shape, i) => shape !== realm.sent[i]);
    independent.push(`the requests differ at ${at < 0 ? Math.min(node.sent.length, realm.sent.length) + 1 : at + 1}`);
  }
  for (const part of ['spec', 'baseline', 'tree']) if (!same(node.staged[part], realm.staged[part])) independent.push(`the staged ${part} differs`);
  for (const [label, run] of [['node', node], ['realm', realm]]) {
    if (run.loads !== fixture.parserLoads) independent.push(`${label} loaded the parser ${run.loads} time(s), expected ${fixture.parserLoads}`);
  }
  const cli = [];
  const pages = Object.keys(files).filter((name) => name.startsWith('pages/')).sort();
  for (const [label, run] of [['node', node], ['realm', realm]]) {
    if (run.staged.spec !== files['app-spec.json']) cli.push(`${label}: the staged app-spec.json differs from the command line's`);
    if (!same(Object.keys(run.staged.tree).sort(), pages)) cli.push(`${label}: staged pages ${JSON.stringify(Object.keys(run.staged.tree).sort())}, the command line ${JSON.stringify(pages)}`);
    else for (const name of pages) if (run.staged.tree[name] !== files[name]) cli.push(`${label}: ${name} differs from the command line's`);
  }
  return [
    { text: `app.read read: both hosts read the app, sending the command line's ${recorded} requests in its order`, result: outcome(read) },
    { text: `app.read host independence: Node and the strict realm answer, send, stage and parse alike (parser loads ${fixture.parserLoads})`, result: outcome(independent) },
    { text: 'app.read command line: the staged app-spec.json and page files are the bytes the command line wrote', result: outcome(cli) },
  ];
}

// The SDK realm the strict host keeps between fixtures (app.read's and app.teardown.plan's), released when the run is done (it
// would keep the process alive).
const disposeAppRead = () => realms().disposeSdkRealm();

module.exports = { APP_READ_FIXTURES, APP_READ_FIXTURE_IDS, pinnedSetProblem, appReadSetProblem, compareAppRead, gradeAppRead, disposeAppRead };
