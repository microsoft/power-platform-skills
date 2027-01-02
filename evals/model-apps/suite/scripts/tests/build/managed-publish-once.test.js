'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// One table publish per proved obligation, on the real build entry over the route oracle's loopback organisation
// (helpers/route-oracle-org.js), on the build's one route: the product's own selection, which helpers/engine-route-preload.js only
// witnesses. Each run is answered live
// from the committed build scenarios, never replayed, so what it sends is what this tree sends now.
//
// A table publish (PublishXml) ships everything saved on its table. Two places used to send the same managed table publish twice with
// nothing saved in between: a new app's step, then its create; the publish phase, then the request before its app publish. Each pair is
// now one request, made at the later point, after every save before it. A save in between, or a debt of its own, is still a reason to
// send the table again; a publish that fails still stops the app; and the build's last checks of what is still owed run as they did.
// That nothing can run between the two former asks is a property of the code's shape, held by publish-scope-real-bundle.test.js.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('../helpers/route-oracle-recorder.js');
const { ORACLE, tempDir } = require('../helpers/route-oracle-kit.js');
const { readFixture } = require('../record-route-oracle.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { witnessOf } = require('../helpers/route-witness.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ofCreationRecord } = require('../helpers/creation-record-requests.js');

const SCENARIOS = path.join(SORTED_TESTS_DIR, 'fixtures', 'route-oracle', 'build', 'scenarios.js');
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'engine-route-preload.js');
// The route as the recorder runs it: `buildRoute` null leaves the selection to the product.
const ROUTES = [['the engine route', { buildRoute: null, preloads: [PRELOAD] }]];
const skip = recordingsSkip('route-oracle');
const PROJECT_XML = '<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>';

// The committed recording gives the run its argv, cwd and seed; its files are seeded again by the scenario's own set-up (a
// rebuild's set-up runs the prior build, whose organisation state the run answers from), and the answers are the module's.
async function runLive(t, scenario, { buildRoute, preloads }, { fault, argv } = {}) {
  const text = readFixture(path.join(ORACLE, 'build', `${scenario}.jsonl`));
  const recorded = JSON.parse(text.slice(0, text.indexOf('\n')));
  const work = tempDir(t, `once-${scenario}-${buildRoute || 'engine'}`);
  const files = await recorder.seedInputs({ scenarioModule: SCENARIOS, scenario, workDir: path.join(work, 'seed'), seed: recorded.replaySeed });
  const header = { ...recorded, inputs: { ...recorded.inputs, files, ...(argv ? { argv: argv(recorded.inputs.argv) } : {}) } };
  const extra = [];
  if (fault) {
    extra.push(path.join(work, 'fault.js'));
    fs.writeFileSync(extra[0], fault);
  }
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(work, 'run'), scenarioModule: SCENARIOS, preloads: [...preloads, ...extra], buildRoute });
  // The engine route is the one the product chose for this run, not one taken for granted: its witness says so.
  if (buildRoute === null) assert.deepEqual((witnessOf(path.join(work, 'run')) || { selections: [] }).selections.map((s) => s.route), ['engine'], 'the run took the engine route');
  if (!fault) {
    assert.equal(run.exit.status, 0, `${scenario} ends 0`);
    assert.deepEqual(run.events.filter((e) => e.ev === 'unexpected').map((e) => e.op), [], 'every request is one the organisation answers');
  }
  return Object.assign(run, { work });
}

// The nth table publish of contoso_project (counting from 1) is answered by nobody, so the organisation answers it 501 and it fails,
// as a refused publish would, on either route: the scenario's own answer is wrapped (the recorder looks `answer` up per request), so
// the send itself is the product's. The build must not take the table for published, nor write or publish the app after it.
const FAIL_PROJECT_PUBLISH = (nth) => `'use strict';
const config = global.__modelAppsRouteOracleConfig;
const scenario = require(config.scenarioModule).scenarios[config.scenario];
const answer = scenario.answer;
let seen = 0;
scenario.answer = function failNth(req, shared) {
  const text = String(req.text || '');
  if (/\\/PublishXml$/.test(String(req.url).split('?')[0]) && text.includes('<entity>contoso_project</entity>') && !text.includes('<appmodules>') && ++seen === ${nth}) return null;
  return answer.call(this, req, shared);
};
`;

// The managed view's first create is refused by the service protection limits — answered 429 before the service runs the request, so
// nothing was written — and the HTTP client sends that same create again itself after the wait (no run of the build again), once the
// table was published:
//   429 Retry-After: 1 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// A lost answer would not do: a create that may have run is never sent again, so its build stops. This answer replaces the scenario's
// own lost one for that send, and the second send is answered by the organisation.
const VIEW_CREATE_THROTTLED_ONCE = `'use strict';
const config = global.__modelAppsRouteOracleConfig;
const scenario = require(config.scenarioModule).scenarios[config.scenario];
const answer = scenario.answer;
scenario.answer = function throttleFirstViewCreate(req, shared) {
  if (req.method === 'POST' && /^\\/savedqueries\\?/.test(req.path) && req.call === 1 && req.attempt === 1) {
    return { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
  }
  return answer.call(this, req, shared);
};
`;

// A preload over the build's own modules, on either route: both bind them when they are first required, so the preload patches them
// first. It logs each managed table publish the run hands to the coverage protocol ({ path, table, withheld } per line) and answers
// contoso_project withheld on the asks `withholds(path, n)` names (n: that table's nth ask, from 1), as a hold or a pending group would:
// nothing sent, nothing confirmed. `holds(path, n)` names the ask before which the run's own barrier takes a REAL hold of contoso_project
// (as a managed attempt that is not yet proved does), so the protocol itself withholds it, and so does every check of the app after it.
// With `extra`, every request before the app also asks for contoso_extra, a routed table no step asked for: a newly requested table.
const CONTRACT = path.join(PLUGIN_ROOT, 'scripts', 'host', 'managed-feature-contract.js');
const BARRIER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'publication-barrier.js');
const HOOK = (log, { withholds = '() => false', holds = '() => false', extra = false } = {}) => `'use strict';
const fs = require('fs');
const contract = require(${JSON.stringify(CONTRACT)});
const publishManagedScope = contract.publishManagedScope;
const withholds = ${withholds};
const holds = ${holds};
let n = 0;
contract.publishManagedScope = async function (args) {
  const table = args && args.scope && args.scope.table;
  const nth = table === 'contoso_project' ? ++n : 0;
  if (nth && holds(args.path, nth)) args.barrier.hold('a form saved after the ask', [{ type: 'table', table }], [], 'a form saved after the ask');
  const withheld = !!nth && withholds(args.path, nth);
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ path: args.path, table, withheld, ...(args.barrier.blocks(table) ? { held: true } : {}) }) + '\\n');
  return withheld ? { sent: false, withheld: true, confirmed: [] } : publishManagedScope.apply(this, arguments);
};
if (${extra}) {
  const barriers = require(${JSON.stringify(BARRIER)});
  const create = barriers.createPublicationBarrier;
  barriers.createPublicationBarrier = function () {
    const barrier = create.apply(this, arguments);
    const allowTables = barrier.allowTables;
    barrier.allowTables = function (tables, path) {
      if (path !== 'tables published before the app') return allowTables.call(this, tables, path);
      barrier.route('contoso_extra', 'a newly requested table');
      return allowTables.call(this, [...tables, 'contoso_extra'], path);
    };
    return barrier;
  };
}
`;
const hookLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

// The writes of a run in send order: each physical non-GET send, a PublishXml with the ParameterXml its body carries. The
// recorder's offer carries the body the client was handed, e.g.
//   {"ev":"offer","o":29,"call":"post","url":".../PublishXml","body":{"json":"{\"ParameterXml\":\"<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>\"}"}}
// and the send names its offer. An app publish lists <appmodules>, not <entities>, so it is an app write, not a table publish.
function writesOf(run) {
  const offers = new Map(run.events.filter((e) => e.ev === 'offer').map((e) => [e.o, e]));
  const unexpected = new Set(run.events.filter((e) => e.ev === 'unexpected').map((e) => `${e.op}#${e.call}#${e.attempt}`));
  return run.events.filter((e) => e.ev === 'send' && e.method !== 'GET').map((e) => {
    const where = e.url.split('?')[0].replace(/^.*\/api\/data\/v9\.\d\//, '');
    const failed = unexpected.has(`${e.op}#${e.call}#${e.attempt}`);
    if (ofCreationRecord(e)) return { write: 'the creation record', failed };
    if (!/^PublishXml/.test(where)) return { write: `${e.method} ${where}`, failed };
    const offer = offers.get(e.offer);
    const body = offer && offer.body ? offer.body.json || offer.body.text || '' : '';
    const xml = (() => { try { return JSON.parse(body).ParameterXml || ''; } catch { return ''; } })();
    const tables = [...xml.matchAll(/<entity>([^<]+)<\/entity>/g)].map((m) => m[1]).sort();
    if (/<appmodules>/.test(xml)) return { write: 'POST PublishXml (app)', app: true, failed };
    return { tables: tables.join(','), xml, failed };
  });
}
const show = (writes) => writes.map((w, i) => `${i} ${w.tables !== undefined ? `publish ${w.tables}` : w.write}${w.failed ? ' (failed)' : ''}`).join('\n');
const publishesOf = (writes, table) => writes.map((w, i) => [w, i]).filter(([w]) => w.tables !== undefined && w.tables.split(',').includes(table)).map(([, i]) => i);
// The app's writes: its create or push (appmodules), its navigation (sitemaps), and its publish.
const isAppWrite = (w) => !!w.app || /^(POST|PATCH|PUT) (appmodules|sitemaps)/.test(w.write || '');
const isFormWrite = (w) => /^(POST|PATCH|PUT) systemforms/.test(w.write || '');
const said = (run) => run.events.filter((e) => e.ev === 'stderr' || e.ev === 'stdout').map((e) => e.text || e.chunk || '').join('');

for (const [routeName, route] of ROUTES) {
  test(`${routeName}: the same obligation with no save in between gets exactly 1 publish — a new app's form table is published once before the app's create, after the form's save, not once by the step and again by the create`, { skip }, async (t) => {
    const run = await runLive(t, 'form-declared-published', route);
    const writes = writesOf(run);
    const project = publishesOf(writes, 'contoso_project');
    const create = writes.findIndex((w) => w.write === 'POST appmodules');
    assert.ok(create > 0, show(writes));
    // One before the create, one in the publish phase (which follows the app's writes): 2 in all, where 3 were sent.
    assert.deepEqual(project.filter((i) => i < create).length, 1, show(writes));
    assert.equal(project.length, 2, show(writes));
    const first = writes[project[0]];
    assert.equal(first.xml, PROJECT_XML, 'it names the table, alone');
    // The published layer: every saved write of the form comes before the publish that puts it live, which comes before the app.
    const formWrites = writes.map((w, i) => [w, i]).filter(([w]) => isFormWrite(w)).map(([, i]) => i);
    assert.ok(formWrites.length && formWrites.every((i) => i < project[0]), `the form is saved before it is published\n${show(writes)}`);
    assert.ok(writes.slice(0, project[0]).every((w) => !isAppWrite(w)), 'no app write comes before it');
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  test(`${routeName}: the same obligation with no save in between gets exactly 1 publish — the publish phase's table publish is sent once, right before the app's publish`, { skip }, async (t) => {
    const run = await runLive(t, 'form-declared-edited', route);
    const writes = writesOf(run);
    const appPublish = writes.map((w) => !!w.app).lastIndexOf(true);
    const lastAppWrite = writes.slice(0, appPublish).map(isAppWrite).lastIndexOf(true);
    assert.ok(appPublish > 0 && lastAppWrite > 0, show(writes));
    const between = writes.slice(lastAppWrite + 1, appPublish);
    assert.deepEqual(between.map((w) => w.tables || w.write), ['contoso_project'], `one table publish between the app's last write and its publish\n${show(writes)}`);
    assert.equal(between[0].xml, PROJECT_XML);
    // Every saved write of the form is published by a later table publish that comes before the app's publish.
    const project = publishesOf(writes, 'contoso_project');
    for (const [w, i] of writes.map((x, j) => [x, j]).filter(([x]) => isFormWrite(x))) assert.ok(project.some((p) => p > i && p < appPublish), `${w.write} at ${i} is published before the app\n${show(writes)}`);
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  test(`${routeName}: an intervening save keeps 2 — a table published, its default views saved, then published again`, { skip }, async (t) => {
    const run = await runLive(t, 'managed-create-retry', route, { fault: VIEW_CREATE_THROTTLED_ONCE });
    assert.equal(run.exit.status, 0, `the transport sends the refused create again and the build ends 0\n${said(run).slice(-1500)}`);
    const writes = writesOf(run);
    const item = publishesOf(writes, 'contoso_item');
    assert.equal(item.length, 2, show(writes));
    assert.ok(writes.slice(item[0] + 1, item[1]).some((w) => w.write && !w.app), `a save comes between the two\n${show(writes)}`);
  });

  test(`${routeName}: a new app's one table publish that fails stops the app — no create, no app publish, nothing taken for published`, { skip }, async (t) => {
    const run = await runLive(t, 'form-declared-published', route, { fault: FAIL_PROJECT_PUBLISH(1) });
    const writes = writesOf(run);
    const failed = writes.findIndex((w) => w.failed);
    assert.ok(failed >= 0 && writes[failed].tables === 'contoso_project', show(writes));
    assert.notEqual(run.exit.status, 0, 'the build fails');
    assert.deepEqual(writes.slice(failed + 1).filter(isAppWrite).map((w) => w.write), [], `no app write after it\n${show(writes)}`);
    assert.equal(publishesOf(writes, 'contoso_project').length, 1, `and the table is not published again by the same run as if it had been\n${show(writes)}`);
  });

  test(`${routeName}: the publish phase's one table publish that fails stops the app's publish — it is not sent, nor taken for published`, { skip }, async (t) => {
    const run = await runLive(t, 'form-declared-edited', route, { fault: FAIL_PROJECT_PUBLISH(3) });
    const writes = writesOf(run);
    const failed = writes.findIndex((w) => w.failed);
    assert.ok(failed >= 0 && writes[failed].tables === 'contoso_project', show(writes));
    assert.ok(writes.slice(0, failed).some(isAppWrite), `the failing one is the publish phase's, after the app's writes\n${show(writes)}`);
    assert.notEqual(run.exit.status, 0, 'the build fails');
    assert.deepEqual(writes.slice(failed + 1).filter((w) => w.app).map((w) => w.write), [], `no app publish after it\n${show(writes)}`);
  });

  // A withheld table is not published, nor taken for published: it stays wanted, so the build's last managed publish
  // ('managed publication') still sends it, once, and nothing is left owed. Its app is written and published as it was when
  // each ask was sent on its own: a withheld answer the barrier holds nothing for (this hook's) does not stop the app, on either
  // version; a hold the barrier records does (checkAppWrite), as its own suites show.
  for (const [scenario, pair] of [['form-declared-published', 'tables published before the app'], ['form-declared-edited', 'publish customizations']]) {
    test(`${routeName}: a table publish withheld on every ask before the build's last is not sent nor taken for published, and the app is written as when each ask was sent on its own (${scenario})`, { skip }, async (t) => {
      const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
      const run = await runLive(t, scenario, route, { fault: HOOK(log, { withholds: "(path) => path !== 'managed publication'" }) });
      assert.equal(run.exit.status, 0, said(run));
      const writes = writesOf(run);
      const calls = hookLog(log).filter((c) => c.table === 'contoso_project');
      assert.ok(calls.some((c) => c.withheld && c.path === pair), `the coalesced ask was withheld\n${JSON.stringify(calls)}`);
      assert.deepEqual(calls.filter((c) => !c.withheld).map((c) => c.path), ['managed publication'], 'it is still wanted at the build\u2019s last publish, which sends it once');
      const project = publishesOf(writes, 'contoso_project');
      assert.equal(project.length, 1, `the table is published once\n${show(writes)}`);
      // That publish comes after every other write, but for the solution's creation record (engine/build/writer/creation-record.js) of a build that made something: it
      // is written once nothing can stop the build any more, is no part of the app or of a table, and is published by its own create.
      assert.deepEqual(writes.slice(project[0] + 1).map((w) => w.write || `publish ${w.tables}`), scenario === 'form-declared-published' ? ['the creation record'] : [], show(writes));
      assert.equal(writes[project[0]].xml, PROJECT_XML);
      // The app: every write of it before that publish, and published twice (its write's publish, then the publish phase's).
      assert.ok(writes.slice(0, project[0]).some(isAppWrite) && !writes.slice(project[0]).some(isAppWrite), show(writes));
      assert.equal(writes.filter((w) => w.app).length, 2, show(writes));
      assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
    });
  }

  // Only a discharged obligation removes the second ask. Withheld before dispatch on the publish phase's ask only, the one coalesced flush
  // sends nothing for the table and does not take it for published; the request before the app then still makes its own one ask of it,
  // under its own path, before the app's publish — and the build's last managed publish has nothing left to send.
  test(`${routeName}: a coalesced ask withheld before dispatch is not taken for published — the request before the app still asks once for the table it wants, before the app's publish, and nothing later sends it again`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-edited', route, { fault: HOOK(log, { withholds: "(path) => path === 'publish customizations'" }) });
    assert.equal(run.exit.status, 0, said(run));
    const writes = writesOf(run);
    const calls = hookLog(log).filter((c) => c.table === 'contoso_project');
    const refused = calls.findIndex((c) => c.withheld);
    assert.deepEqual(calls.slice(refused).map((c) => [c.path, c.withheld]), [['publish customizations', true], ['tables published before the app', false]], JSON.stringify(calls));
    const appPublish = writes.map((w) => !!w.app).lastIndexOf(true);
    const lastAppWrite = writes.slice(0, appPublish).map(isAppWrite).lastIndexOf(true);
    assert.deepEqual(writes.slice(lastAppWrite + 1, appPublish).map((w) => w.tables || w.write), ['contoso_project'], `the withheld ask sent nothing; the request's own ask sent it once, before the app's publish\n${show(writes)}`);
    assert.equal(writes[lastAppWrite + 1].xml, PROJECT_XML);
    assert.deepEqual(publishesOf(writes, 'contoso_project').filter((i) => i > appPublish), [], `nothing later sends it again\n${show(writes)}`);
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  // The new app's pair the same way: its create's one request stands for the step's ask and its own. Withheld before dispatch on that
  // first ask alone, the create still asks once more, before the app is created; the publish phase's own publish (a debt of its own,
  // after the app's writes) is the second, as when nothing is withheld.
  test(`${routeName}: a new app's coalesced ask withheld before dispatch — the create still asks once for the table, before the app is created, and the table is not published more often than when nothing is withheld`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-published', route, { fault: HOOK(log, { withholds: '(path, n) => n === 1' }) });
    assert.equal(run.exit.status, 0, said(run));
    const writes = writesOf(run);
    const calls = hookLog(log).filter((c) => c.table === 'contoso_project');
    assert.deepEqual(calls.slice(0, 2).map((c) => [c.path, c.withheld]), [['tables published before the app', true], ['tables published before the app', false]], JSON.stringify(calls));
    const create = writes.findIndex((w) => w.write === 'POST appmodules');
    const project = publishesOf(writes, 'contoso_project');
    assert.ok(create > 0, show(writes));
    assert.equal(project.filter((i) => i < create).length, 1, `one publish before the create\n${show(writes)}`);
    assert.equal(project.length, 2, show(writes));
    assert.equal(writes[project[0]].xml, PROJECT_XML);
    assert.ok(writes.slice(0, project[0]).every((w) => !isAppWrite(w)), 'no app write comes before it');
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  // Mixed: of the coalesced ask's two tables one is published (paid) and one withheld before dispatch. Only the withheld one, still wanted,
  // is asked for again, before the app's publish; the paid one is not sent twice.
  test(`${routeName}: of a coalesced ask's tables, only the one withheld before dispatch is asked for again before the app — the one it published is not sent twice`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-edited', route, { fault: HOOK(log, { withholds: "(path) => path === 'publish customizations'", extra: true }) });
    assert.equal(run.exit.status, 0, said(run));
    const writes = writesOf(run);
    const appPublish = writes.map((w) => !!w.app).lastIndexOf(true);
    const lastAppWrite = writes.slice(0, appPublish).map(isAppWrite).lastIndexOf(true);
    assert.deepEqual(writes.slice(lastAppWrite + 1, appPublish).map((w) => w.tables || w.write), ['contoso_extra', 'contoso_project'], `each table once\n${show(writes)}`);
    const calls = hookLog(log);
    const coalesced = calls.findIndex((c) => c.path === 'publish customizations');
    assert.deepEqual(calls.slice(coalesced).map((c) => [c.path, c.table, c.withheld]), [
      ['publish customizations', 'contoso_project', true], ['publish customizations', 'contoso_extra', false], ['tables published before the app', 'contoso_project', false],
    ], JSON.stringify(calls));
    assert.deepEqual(writes.slice(appPublish + 1).filter((w) => w.tables !== undefined), [], `nothing later sends either again\n${show(writes)}`);
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  // A REAL new hold, taken by the run's own barrier right before the coalesced ask (a managed attempt not yet proved): the protocol
  // withholds the table, and the app that holds or adds its form is not written nor published after it. The withholding is said; the
  // table is never sent nor taken for published after the hold; no ask is repeated past it.
  for (const [scenario, holds] of [['form-declared-published', '(path, n) => n === 1'], ['form-declared-edited', "(path) => path === 'publish customizations'"]]) {
    test(`${routeName}: a real new hold before the app's hand-off withholds the app too — no dependent app write, no table publish, nothing confirmed (${scenario})`, { skip }, async (t) => {
      const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
      const run = await runLive(t, scenario, route, { fault: HOOK(log, { holds }) });
      const writes = writesOf(run);
      const calls = hookLog(log).filter((c) => c.table === 'contoso_project');
      const held = calls.findIndex((c) => c.held);
      assert.ok(held >= 0, JSON.stringify(calls));
      assert.deepEqual(calls.slice(held).map((c) => c.path).filter((p, i, all) => all.indexOf(p) !== i), [], `no ask is repeated past the hold\n${JSON.stringify(calls)}`);
      assert.match(said(run), /withheld/i, 'the withholding is said');
      // The writes after the hold: the last write before it is the last that a run without the hold also makes (the form's saves, and
      // for the edited app its step's push and publish); after it, nothing of the table or the app.
      const firstOf = scenario === 'form-declared-published' ? writes.findIndex((w) => w.write === 'POST appmodules') : writes.map((w) => !!w.app).lastIndexOf(true);
      if (scenario === 'form-declared-published') assert.equal(firstOf, -1, `the new app is not created\n${show(writes)}`);
      const project = publishesOf(writes, 'contoso_project');
      const appPublishes = writes.filter((w) => w.app).length;
      assert.equal(appPublishes, scenario === 'form-declared-published' ? 0 : 1, `the app is not published after the hold\n${show(writes)}`);
      if (scenario === 'form-declared-edited') assert.deepEqual(project.filter((i) => i > firstOf), [], `the table is not sent after the hold\n${show(writes)}`);
      else assert.deepEqual(project, [], `the table is not sent\n${show(writes)}`);
      assert.doesNotMatch(said(run), /\bcontoso_project (?:is |was )?(?:published|confirmed)\b|\bpublished (?:table )?contoso_project\b/i, 'nothing says the table was published');
    });
  }

  test(`${routeName}: a newly requested table is sent in the same one flush — each table once, between the app's last write and its publish`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-edited', route, { fault: HOOK(log, { extra: true }) });
    assert.equal(run.exit.status, 0, said(run));
    const writes = writesOf(run);
    const appPublish = writes.map((w) => !!w.app).lastIndexOf(true);
    const lastAppWrite = writes.slice(0, appPublish).map(isAppWrite).lastIndexOf(true);
    const between = writes.slice(lastAppWrite + 1, appPublish);
    assert.deepEqual(between.map((w) => w.tables || w.write), ['contoso_project', 'contoso_extra'], `each table once\n${show(writes)}`);
    assert.equal(between[1].xml, PROJECT_XML.replace('contoso_project', 'contoso_extra'));
    // Both by the publish phase's one flush: the table only the request asked for is not left to a second one.
    assert.deepEqual(hookLog(log).slice(-2), [{ path: 'publish customizations', table: 'contoso_project', withheld: false }, { path: 'publish customizations', table: 'contoso_extra', withheld: false }]);
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });
}

// A build whose SDK has a Dataverse client that cannot post (a client the build cannot send a table PublishXml with) takes the request's
// other branch: the SDK publishes the reconciled tables, and the managed publisher's flush follows. There the publish phase's own ask is
// NOT folded into that flush: an SDK publish would come between the two, so the ask is sent by itself first, as it always was. No route
// reaches this branch (both give the build a client that posts), so the build is run directly over the light mock SDK: a rebuild of an
// existing app (changedOnly) that reconciles an existing view of Note and publishes, with Ticket's publish routed to the managed publisher.
// That publisher cannot post either, so its first publish fails, and the build stops there: before the SDK publishes Note.
test('with no client to post a table publish with, the publish phase\u2019s managed publish is sent by itself, before the SDK publishes the reconciled tables: it is not folded into the later flush', async () => {
  const table = (schemaName, displayName) => ({ schemaName, displayName, existing: true, primaryAttribute: { schemaName: 'new_title', displayName: 'Title' }, columns: [] });
  const spec = {
    solution: { uniqueName: 'ContosoSD', displayName: 'Contoso SD', publisherPrefix: 'new' },
    app: { name: 'Support', uniqueName: 'contoso_Support' },
    entities: [table('new_note', 'Note'), table('new_ticket', 'Ticket')],
    views: [{ entity: 'new_note', name: 'Active Notes', columns: ['new_title'] }],
    forms: [{ entity: 'new_ticket', name: 'Ticket', layout: 'auto' }],
  };
  const { sdk } = makeSimpleMockSdk();
  const sdkPublishes = [];
  const find = sdk.findArtifact;
  sdk.findArtifact = async (kind, identity) => (kind === 'view' ? 'view-note' : find(kind, identity));
  sdk.publishArtifact = async (type, id) => { sdkPublishes.push(`${type} ${id}`); return { type, id, shipped: true, publish: { kind: 'verified' } }; };
  sdk.publishArtifacts = async (targets) => { sdkPublishes.push(...targets.map(({ type, id }) => `${type} ${id}`)); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  sdk.dataverse = { apiUrl: (p) => p, get: async () => ({ status: 404, body: null }) };
  const barrier = createPublicationBarrier();
  const dir = makeTempDir('once-no-post-');
  const { store } = openManagedContext({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_Support', solutionUniqueName: 'ContosoSD', barrier });
  barrier.route('new_ticket', 'a managed group of the table');
  const opts = { sdk, apply: true, publish: true, phases: ['views', 'publish'], changedOnly: { resolvedAppId: 'a1b2c3d4-0000-4000-8000-0000000000aa' }, workspaceDir: dir, appDir: dir, publicationBarrier: barrier, bindingGroups: { store }, warn: () => {}, proofDelayMs: 0 };
  const error = await runSdkBuild(spec, opts).then(() => null, (e) => e);
  assert.match(String(error && error.message), /the publish of table new_ticket: publish-failed/, 'the ask is sent, and its failure stops the build');
  assert.deepEqual(sdkPublishes, [], 'before the SDK publishes the reconciled view: nothing comes between the ask and the app check it answers');
});

// A table withheld for a change the store still keeps pending holds the app that holds, or would add, a form of it. The change is
// REAL: right before the nth ask of `table` (after the run's discovery and its first check of the app, before coverage), the run's own
// latched store prepares an attempt of another form of that table (`names`, one attempt each), durable in the file. Preparing holds
// nothing, so until coverage finds the attempt the barrier holds nothing for it, as for one another process prepared after discovery.
// Right after that ask's answer the hook reads a path no scenario answers: that read marks the moment on the wire, so what the run
// wrote after it can be told apart. `retire` names attempts it then retires through the store, as a recovery that proved them unsent
// would, which ends each one's hold alone.
const SIBLING_IDS = { sibling: '22222222-2222-4222-8222-222222222222', one: '33333333-3333-4333-8333-333333333333', two: '44444444-4444-4444-8444-444444444444' };
const MARK = 'contoso_pending_observed';
const PENDING = (log, { when, table = 'contoso_project', names = ['sibling'], retire = [] }) => `{
const fs = require('fs');
const contract = require(${JSON.stringify(CONTRACT)});
const publishManagedScope = contract.publishManagedScope;
const when = ${when};
const ids = ${JSON.stringify(SIBLING_IDS)};
const say = (o) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + '\\n');
let n = 0;
let tokens = null;
let marked = false;
contract.publishManagedScope = async function (args) {
  const table = args && args.scope && args.scope.table;
  const nth = table === ${JSON.stringify(table)} ? ++n : 0;
  if (nth && !tokens && when(args.path, nth)) {
    const held = args.barrier.blocks(table);
    tokens = {};
    for (const name of ${JSON.stringify(names)}) {
      const key = table + '/' + name;
      tokens[name] = args.store.prepareAttempt({ family: 'form', key, baseGeneration: null, root: { kind: 'form', key, id: ids[name] }, knownScopes: [{ type: 'table', table }], declarationSha256: 'e'.repeat(64) });
    }
    say({ prepared: tokens, held });
  }
  const out = await publishManagedScope.apply(this, arguments);
  if (nth && tokens) say({ path: args.path, table, withheld: !!(out && out.withheld), sent: !!(out && out.sent), held: args.barrier.blocks(table) });
  if (nth && tokens && !marked) {
    marked = true;
    for (const name of ${JSON.stringify(retire)}) args.store.retireUnsentAttempt({ token: tokens[name], baseGeneration: null });
    try { await args.client.get('/${MARK}'); } catch { /* only the mark */ }
  }
  return out;
};
}
`;
// The organisation answers nobody for the app's form and chart components, so the build cannot read what the app holds.
const UNREAD_HOLDINGS = `{
const config = global.__modelAppsRouteOracleConfig;
const scenario = require(config.scenarioModule).scenarios[config.scenario];
const answer = scenario.answer;
scenario.answer = function unread(req, shared) {
  const url = decodeURIComponent(String(req.url));
  if (/\\/appmodulecomponents\\?/.test(url) && /componenttype eq (60|59)\\b/.test(url)) return null;
  return answer.call(this, req, shared);
};
}
`;
// The writes after the mark, in send order.
function writesAfterMark(run) {
  const at = run.events.findIndex((e) => e.ev === 'send' && String(e.url).includes(MARK));
  assert.ok(at >= 0, 'the hook marked the ask on the wire');
  return writesOf({ events: run.events.slice(at) });
}
// A write that depends on what the app holds: its create or push, its navigation, its membership, a batch, or its publish.
const isDependentAppWrite = (w) => isAppWrite(w) || /^POST (AddAppComponents|RemoveAppComponents|\$batch)\b/.test(w.write || '');
// The attempt `token` as the store file keeps it, read again from disk after the run: { family, key, token, phase, ... }.
function keptAttempt(run, token) {
  const files = fs.readdirSync(run.work, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json'))
    .map((d) => path.join(d.parentPath || d.path, d.name)).filter((f) => fs.readFileSync(f, 'utf8').includes(token));
  assert.equal(files.length, 1, `one store file keeps the attempt: ${files.join(', ')}`);
  const find = (v) => (v && typeof v === 'object' ? (v.token === token && v.family ? v : Object.values(v).map(find).find(Boolean)) : undefined);
  return find(JSON.parse(fs.readFileSync(files[0], 'utf8')));
}
const waitLine = (why, table, key) => `This app write was not sent: ${why}. Table ${table} was not published because managed form '${key}' still has an unfinished change. Keep your saved work; finish or recover that change and run the build again.`;
// The same attempt in the line the run reports for the withheld table: an unfinished change, not one that ended after saving.
const tableLine = (table, keys) => `table ${table} was not published because ${keys.map((k) => `managed form '${k}'`).join(', ')} still ${keys.length === 1 ? 'has an unfinished change' : 'have unfinished changes'}; keep your saved work, finish or recover ${keys.length === 1 ? 'that change' : 'those changes'} and run the build again`;
const saysPendingTable = (run, table, keys) => {
  assert.ok(said(run).includes(tableLine(table, keys)), said(run));
  assert.doesNotMatch(said(run), /ended refused or unknown/, 'nothing says the pending change ended after saving');
};

for (const [routeName, route] of ROUTES) {
  // Each: the scenario, which ask of which table finds the attempt, what more the run is given, and why the app waits. The last
  // attempt is on contoso_extra, a table only the publish phase asks for, which the app's own write does not add: with the app's
  // holdings unread nothing shows the app is clear of it.
  const coalesced = "(path) => path === 'publish customizations'";
  const cases = [
    ['a new app, at its create', 'form-declared-published', '(path, n) => n === 1', 'contoso_project', ''],
    ['an existing app, at its step', 'form-declared-edited', '(path, n) => n === 1', 'contoso_project', ''],
    // The second ask is the one right before the push of the app's navigation (the pages step), the third the one right before the app's
    // publish: the app was checked before each, and only a check after the ask stands between it and the write. Without --publish the
    // table is asked for at the form step instead, and the app step checks the app before it writes anything.
    ['an existing app, right before its navigation push', 'form-declared-edited', '(path, n) => n === 2', 'contoso_project', ''],
    ['an existing app, right before its publish', 'form-declared-edited', '(path, n) => n === 3', 'contoso_project', ''],
    ['an existing app, at the form step\u2019s ask, built without --publish', 'form-declared-edited', "(path) => path === 'declared forms of contoso_project'", 'contoso_project', '', (argv) => argv.filter((a) => a !== '--publish')],
    ['an existing app, at the publish phase\u2019s coalesced ask', 'form-declared-edited', coalesced, 'contoso_project', ''],
    ['an existing app whose holdings cannot be read, for a table only the publish phase asks for', 'form-declared-edited', coalesced, 'contoso_extra', UNREAD_HOLDINGS],
  ];
  for (const [what, scenario, when, table, unread, argv] of cases) {
    test(`${routeName}: a table withheld for a real pending attempt the run did not hold holds the app too \u2014 ${what}: no dependent app write after it, the table unpaid, the attempt kept, exit 1`, { skip }, async (t) => {
      const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
      const extra = table === 'contoso_extra' ? HOOK(path.join(path.dirname(log), 'extra.jsonl'), { extra: true }) : '';
      const run = await runLive(t, scenario, route, { fault: unread + extra + PENDING(log, { when, table }), argv });
      const why = unread ? `its holdings could not be read and may include ${table}` : `the app holds or would add a form of ${table}`;
      const calls = hookLog(log);
      const at = calls.findIndex((c) => c.prepared);
      assert.ok(at >= 0, JSON.stringify(calls));
      const token = calls[at].prepared.sibling;
      assert.equal(calls[at].held, false, 'nothing held the table before coverage found the attempt');
      assert.deepEqual(calls[at + 1], { path: calls[at + 1].path, table, withheld: true, sent: false, held: true }, 'coverage withheld the table and held it');
      assert.deepEqual(calls.slice(at + 1).filter((c) => c.sent), [], 'the table is not sent after it');
      const after = writesAfterMark(run);
      assert.deepEqual(after.filter(isDependentAppWrite).map((w) => w.write), [], `no dependent app write after it\n${show(after)}`);
      assert.deepEqual(publishesOf(after, table), [], `nor the table\n${show(after)}`);
      assert.equal(run.exit.status, 1, said(run));
      assert.ok(said(run).includes(waitLine(why, table, `${table}/sibling`)), said(run));
      saysPendingTable(run, table, [`${table}/sibling`]);
      assert.doesNotMatch(said(run), new RegExp(`\\b${table} (?:is |was )?(?:published|confirmed)\\b|\\bpublished (?:table )?${table}\\b`, 'i'), 'nothing says the table was published');
      const kept = keptAttempt(run, token);
      assert.deepEqual([kept.family, kept.key, kept.phase], ['form', `${table}/sibling`, 'prepared'], 'the attempt is kept as it was prepared');
    });
  }

  // Two attempts on the table hold it under their own tokens. Retiring one leaves the other's hold: the app still waits, for it alone.
  test(`${routeName}: two pending attempts on a table \u2014 retiring one still holds the table and the app, for the other`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-published', route, { fault: PENDING(log, { when: '(path, n) => n === 1', names: ['one', 'two'], retire: ['one'] }) });
    const after = writesAfterMark(run);
    assert.deepEqual(after.filter(isDependentAppWrite).map((w) => w.write), [], show(after));
    assert.deepEqual(publishesOf(after, 'contoso_project'), [], show(after));
    assert.equal(run.exit.status, 1, said(run));
    assert.ok(said(run).includes(waitLine('the app holds or would add a form of contoso_project', 'contoso_project', 'contoso_project/two')), said(run));
    assert.doesNotMatch(said(run), /'contoso_project\/one'/, 'the halt does not name the retired attempt');
    saysPendingTable(run, 'contoso_project', ['contoso_project/two']);
  });

  // Retiring the last releases the table: the request before the app asks for it again, once, and the app is written after it, as when
  // nothing was pending. No publish of it is sent twice.
  test(`${routeName}: the last pending attempt retired, the table is published once before the app, and the build ends as when nothing was pending`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-published', route, { fault: PENDING(log, { when: '(path, n) => n === 1', retire: ['sibling'] }) });
    assert.equal(run.exit.status, 0, said(run));
    const writes = writesOf(run);
    const create = writes.findIndex((w) => w.write === 'POST appmodules');
    const project = publishesOf(writes, 'contoso_project');
    assert.ok(create > 0, show(writes));
    assert.equal(project.filter((i) => i < create).length, 1, `one publish before the create\n${show(writes)}`);
    assert.equal(project.length, 2, show(writes));
    assert.ok(writes.slice(0, project[0]).every((w) => !isAppWrite(w)), 'no app write comes before it');
    assert.doesNotMatch(said(run), /managed-publication-owed|still owe/i, 'nothing is owed at the end');
  });

  // An app that holds no form of the held table is not stopped by it, and a table with no pending attempt is still published: the
  // attempt is on contoso_extra, which the app holds no form of.
  test(`${routeName}: a table held for a pending attempt does not stop an app known to hold no form of it, and a healthy table is still published`, { skip }, async (t) => {
    const log = path.join(tempDir(t, 'hook'), 'calls.jsonl');
    const run = await runLive(t, 'form-declared-edited', route, { fault: HOOK(path.join(path.dirname(log), 'extra.jsonl'), { extra: true }) + PENDING(log, { when: "(path) => path === 'publish customizations'", table: 'contoso_extra' }) });
    const calls = hookLog(log);
    assert.deepEqual(calls.find((c) => c.table === 'contoso_extra'), { path: 'publish customizations', table: 'contoso_extra', withheld: true, sent: false, held: true }, JSON.stringify(calls));
    const after = writesAfterMark(run);
    assert.ok(after.some((w) => w.app), `the app is published after it\n${show(after)}`);
    assert.deepEqual(publishesOf(after, 'contoso_extra'), [], show(after));
    assert.doesNotMatch(said(run), /This app write was not sent/, said(run));
    saysPendingTable(run, 'contoso_extra', ['contoso_extra/sibling']);
  });
}

// The coverage protocol holds a table for each pending attempt on it under that attempt's own token, and only a table: a pending
// dashboard is withheld as before, with nothing held. Over the real store and barrier, without a send: coverage answers before one.
test('coverage holds a table for each pending attempt under its own token, names each in the app\u2019s halt, and holds nothing for a pending dashboard', async () => {
  const { publishManagedScope } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const { describeWithheldApp, describeWithheld } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const barrier = createPublicationBarrier();
  const dir = makeTempDir('once-pending-');
  const { store } = openManagedContext({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_Support', solutionUniqueName: 'ContosoSD', barrier });
  const scope = { type: 'table', table: 'contoso_project' };
  const prepare = (family, key, id, knownScopes) => store.prepareAttempt({ family, key, baseGeneration: null, root: { kind: family, key, id }, knownScopes, declarationSha256: 'e'.repeat(64) });
  const one = prepare('form', 'contoso_project/one', SIBLING_IDS.one, [scope]);
  const two = prepare('form', 'contoso_project/two', SIBLING_IDS.two, [scope]);
  const dashboard = SIBLING_IDS.sibling;
  prepare('dashboard', 'contoso_board', dashboard, []);
  const ask = (s) => publishManagedScope({ store, barrier, scope: s, groups: [], carry: true, client: { get: async () => { throw new Error('nothing is read'); } }, publish: async () => { throw new Error('nothing is sent'); } });
  assert.equal(barrier.blocks('contoso_project'), false, 'preparing holds nothing');
  assert.deepEqual(await ask({ type: 'dashboard', id: dashboard }), { sent: false, withheld: true, confirmed: [] });
  assert.deepEqual(barrier.checkAppWrite({ addedDashboards: [dashboard], existingApp: false }), { ok: true }, 'a pending dashboard is withheld as before, holding nothing');
  assert.deepEqual(await ask(scope), { sent: false, withheld: true, confirmed: [] });
  const app = () => barrier.checkAppWrite({ held: ['contoso_project'], existingApp: true });
  const both = app();
  assert.deepEqual(both, { ok: false, tables: ['contoso_project'], unknownHoldings: false, blockedBy: ['managed form "contoso_project/one" (an earlier change is not yet proved)', 'managed form "contoso_project/two" (an earlier change is not yet proved)'] });
  assert.equal(describeWithheldApp(both), 'This app write was not sent: the app holds or would add a form of contoso_project. Table contoso_project was not published because managed form \'contoso_project/one\', managed form \'contoso_project/two\' still have unfinished changes. Keep your saved work; finish or recover those changes and run the build again.');
  assert.deepEqual(barrier.withheld().map(describeWithheld), [tableLine('contoso_project', ['contoso_project/one', 'contoso_project/two'])]);
  store.retireUnsentAttempt({ token: one, baseGeneration: null });
  assert.equal(barrier.blocks('contoso_project'), true, 'retiring one leaves the other\u2019s hold');
  assert.match(describeWithheldApp(app()), /because managed form 'contoso_project\/two' still has an unfinished change/);
  assert.deepEqual(await ask(scope), { sent: false, withheld: true, confirmed: [] });
  store.retireUnsentAttempt({ token: two, baseGeneration: null });
  assert.deepEqual(app(), { ok: true }, 'the last one retired, the app may be written');
  // A hold this run placed for a change it is making keeps its own words: they are not this halt's.
  barrier.hold('own', [scope], [], 'managed form "contoso_project/main" (a change is being saved and is not yet proved)');
  assert.match(describeWithheldApp(app()), /^the app was not written or published: /);
  const ownLine = 'table contoso_project was not published: managed form "contoso_project/main" (a change is being saved and is not yet proved) ended refused or unknown after saving, and a publish of the table would put that saved state live \u2014 its saved changes stay saved and unpublished; repair and rerun';
  assert.deepEqual(barrier.withheld().map(describeWithheld), [ownLine], 'ended pending holds are not named, and the run\u2019s own hold keeps its words');
  // Beside that hold, a change still pending is named as unfinished, never among the labels that ended refused or unknown.
  prepare('form', 'contoso_project/sibling', '55555555-5555-4555-8555-555555555555', [scope]);
  assert.deepEqual(await ask(scope), { sent: false, withheld: true, confirmed: [] });
  assert.deepEqual(barrier.withheld().map(describeWithheld), [`${ownLine}; managed form 'contoso_project/sibling' also still has an unfinished change, so finish or recover that change too`]);
});

// With no client to post a table publish with (the SDK's branch), a table withheld for a pending attempt holds the app all the same:
// the build stops with the same halt before it publishes the app, and the SDK publishes neither the app nor the held table. The
// attempt is prepared after discovery, so only coverage can hold it; the app's holdings cannot be read (the client answers 404).
// The app check that follows the SDK branch's own flush (sdk-build.js, `if (out.withheld.length) await checkApp()` after
// `flushManaged()`) has no test of its own: no build path found reaches it as the only guard. That flush asks only tables still wanted, and a
// withheld table stays wanted (only a published one is paid), so a new app's create re-asks it between two checks of the app
// (askOnce); every other writer checks the app on entry, after the earlier ask that placed the hold; and the publish phase's ask
// checks it in sendPhaseAsk. Cutting that check leaves every case here green; it stays as a backstop that costs nothing when no
// table is withheld.
test('with no client to post a table publish with, a table withheld for a pending attempt holds the app: the build stops before it publishes the app', async () => {
  const table = (schemaName, displayName) => ({ schemaName, displayName, existing: true, primaryAttribute: { schemaName: 'new_title', displayName: 'Title' }, columns: [] });
  const spec = {
    solution: { uniqueName: 'ContosoSD', displayName: 'Contoso SD', publisherPrefix: 'new' },
    app: { name: 'Support', uniqueName: 'contoso_Support' },
    entities: [table('new_note', 'Note'), table('new_ticket', 'Ticket')],
    views: [{ entity: 'new_note', name: 'Active Notes', columns: ['new_title'] }],
    forms: [{ entity: 'new_ticket', name: 'Ticket', layout: 'auto' }],
  };
  const { sdk } = makeSimpleMockSdk();
  const sdkPublishes = [];
  const find = sdk.findArtifact;
  sdk.findArtifact = async (kind, identity) => (kind === 'view' ? 'view-note' : find(kind, identity));
  sdk.publishArtifact = async (type, id) => { sdkPublishes.push(`${type} ${id}`); return { type, id, shipped: true, publish: { kind: 'verified' } }; };
  sdk.publishArtifacts = async (targets) => { sdkPublishes.push(...targets.map(({ type, id }) => `${type} ${id}`)); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  sdk.dataverse = { apiUrl: (p) => p, get: async () => ({ status: 404, body: null }) };
  const barrier = createPublicationBarrier();
  const dir = makeTempDir('once-no-post-pending-');
  const { store } = openManagedContext({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_Support', solutionUniqueName: 'ContosoSD', barrier });
  barrier.route('new_ticket', 'a managed group of the table');
  const key = 'new_ticket/sibling';
  store.prepareAttempt({ family: 'form', key, baseGeneration: null, root: { kind: 'form', key, id: SIBLING_IDS.sibling }, knownScopes: [{ type: 'table', table: 'new_ticket' }], declarationSha256: 'e'.repeat(64) });
  assert.equal(barrier.blocks('new_ticket'), false, 'preparing holds nothing');
  const opts = { sdk, apply: true, publish: true, phases: ['views', 'publish'], changedOnly: { resolvedAppId: 'a1b2c3d4-0000-4000-8000-0000000000aa' }, workspaceDir: dir, appDir: dir, publicationBarrier: barrier, bindingGroups: { store }, warn: () => {}, proofDelayMs: 0 };
  const error = await runSdkBuild(spec, opts).then(() => null, (e) => e);
  assert.equal(error && error.code, 'publication-withheld', String(error && error.stack));
  // The publish phase records the refusal as what the build did not finish, in the halt's own words.
  assert.ok(error.message.includes(waitLine('its holdings could not be read and may include new_ticket', 'new_ticket', key)), error.message);
  assert.equal(barrier.blocks('new_ticket'), true, 'coverage held the table');
  assert.deepEqual(sdkPublishes.filter((p) => /appmodule|new_ticket/i.test(p)), [], `neither the app nor the held table: ${sdkPublishes}`);
});

// A hold on one table while other tables are owed a publish. The engine's write route refuses, unsent, a PublishXml that names a
// held table beside an unheld one (the barrier's trim cannot reach a call already prepared).
// That refusal is only a backstop because the build never composes such a request: each publish it owes is asked of the barrier
// per table before it is recorded and again before it is sent, and the managed publisher publishes one table per request.
test('under a hold the build composes no publish naming the held table beside another: the held table is left out by the build\u2019s own ask, each other table is still published, and nothing is cut when sent', async () => {
  const table = (schemaName, displayName) => ({ schemaName, displayName, existing: true, primaryAttribute: { schemaName: 'new_title', displayName: 'Title' }, columns: [] });
  const spec = {
    solution: { uniqueName: 'ContosoSD', displayName: 'Contoso SD', publisherPrefix: 'new' },
    app: { name: 'Support', uniqueName: 'contoso_Support' },
    entities: [table('new_note', 'Note'), table('new_ticket', 'Ticket')],
    views: [{ entity: 'new_note', name: 'Active Notes', columns: ['new_title'] }, { entity: 'new_ticket', name: 'Active Tickets', columns: ['new_title'] }],
  };
  const { sdk } = makeSimpleMockSdk();
  // Every publish as the build composes it, one entry per request, before any transport could cut it.
  const composed = [];
  const find = sdk.findArtifact;
  sdk.findArtifact = async (kind, identity) => (kind === 'view' ? `view-${identity.entity}` : find(kind, identity));
  sdk.publishArtifact = async (type, id) => { composed.push([`${type} ${id}`]); return { type, id, shipped: true, publish: { kind: 'verified' } }; };
  sdk.publishArtifacts = async (targets) => { composed.push(targets.map(({ type, id }) => `${type} ${id}`)); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  sdk.dataverse = { apiUrl: (p) => p, get: async () => ({ status: 404, body: null }) };
  const barrier = createPublicationBarrier();
  const dir = makeTempDir('once-held-beside-');
  const { store } = openManagedContext({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_Support', solutionUniqueName: 'ContosoSD', barrier });
  barrier.hold('pending-ticket', [{ type: 'table', table: 'new_ticket' }], [], 'a change to Ticket that is not yet proved');
  const opts = { sdk, apply: true, publish: true, phases: ['views', 'publish'], changedOnly: { resolvedAppId: 'a1b2c3d4-0000-4000-8000-0000000000aa' }, workspaceDir: dir, appDir: dir, publicationBarrier: barrier, bindingGroups: { store }, warn: () => {}, proofDelayMs: 0 };
  const error = await runSdkBuild(spec, opts).then(() => null, (e) => e);
  // The app is not written: it could hold a form of the held table. The other table's reconciled view is still published — alone.
  assert.equal(error && error.code, 'publication-withheld', String(error && error.stack));
  assert.deepEqual(composed, [['view view-new_note']], 'one request, and nothing of the held table in it');
  // The held table was left out where the build asked for it by name, so no request had to be cut on its way out.
  const [held, ...others] = barrier.withheld();
  assert.deepEqual([held.table, others.length], ['new_ticket', 0]);
  assert.ok(held.skipped.includes('view Active Tickets'), JSON.stringify(held.skipped));
  assert.ok(!held.skipped.includes('publish request (checked when sent)'), `nothing was cut when sent: ${JSON.stringify(held.skipped)}`);
  // The managed publisher asks per table too, and publishes one table per request (managed-scope-publisher.js): the held one is
  // withheld whole, its publish never started.
  const { publishManagedScope } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  let started = 0;
  const asked = await publishManagedScope({ store, barrier, scope: { type: 'table', table: 'new_ticket' }, groups: [], carry: true, client: { get: async () => ({ status: 404, body: null }) }, publish: async () => { started += 1; } });
  assert.deepEqual([asked, started], [{ sent: false, withheld: true, confirmed: [] }, 0]);
});
