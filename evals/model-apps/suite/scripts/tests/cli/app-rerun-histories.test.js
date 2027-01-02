'use strict'; // @test area=cli layer=entry kind=behaviour
// Every history an unnamed `apps.js create` can be interrupted into, and its rerun, run as real processes over one shared fake environment
// per history (helpers/app-rerun-harness.js). The histories come from an independent model (helpers/app-rerun-history-model.js), not from
// the product: one interruption at every write of every supported create shape, then the exceptional ones - an optional lookup that failed
// or found nothing, a refused or uncertain role or setting write, the setting row the platform already holds, the SDK's own rollback and the
// attempts after it, and a finished run whose record was never removed. The rerun must finish the FIRST run's app (same app id, same unique
// name, every write once) or, when what the first run did cannot be proved, stop with the record kept and nothing sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('../helpers/app-rerun-harness.js');
const M = require('../helpers/app-rerun-history-model.js');

const VIEWS = [H.VIEW_ACCOUNT, H.VIEW_CONTACT];
const argsOf = (f) => H.createArgs({ pages: f.pages, publish: f.publish, solution: f.system ? 'Default' : 'ContosoCore' });
const below = (url) => new URL(url).pathname.replace(/^\/api\/data\/v9\.\d/, '') + decodeURIComponent(new URL(url).search);
const matches = (rule, req) => (!rule.method || rule.method === req.method) && new RegExp(rule.path).test(below(req.url));

// The app the first run minted is the only one there may ever be: every app POST any run made carries its id and its unique name.
function assertOneIdentity(m) {
  const posts = H.appPosts(m);
  assert.ok(posts.length >= 1, 'the first run wrote its app');
  const identities = [...new Set(posts.map((p) => `${p.appmoduleid.toLowerCase()} ${p.uniquename}`))];
  assert.equal(identities.length, 1, `every app write is the first run's app: ${JSON.stringify(identities)}`);
  return posts[0];
}

function finishes(h, m, r) {
  const f = h.fixture;
  assert.equal(r.code, 0, `${h.id}: the rerun finishes: ${r.stdout}${r.stderr}`);
  assert.equal(r.result && r.result.ok, true, `${h.id}: ${r.stdout}`);
  if (!h.fresh) {
    const first = assertOneIdentity(m);
    assert.equal(r.result.appId.toLowerCase(), first.appmoduleid.toLowerCase(), `${h.id}: the rerun reports the first run's app`);
    assert.equal(r.result.uniqueName, first.uniquename, `${h.id}: under the first run's unique name`);
  }
  H.assertOneFinishedApp(r.state, { publish: f.publish || h.published === true, solution: !f.system, pages: f.pages, views: f.views ? VIEWS : [], absent: h.absent || [] });
  if (h.warning) assert.ok((r.result.warnings || []).some((w) => h.warning.test(w)), `${h.id}: the warning is repeated: ${JSON.stringify(r.result.warnings)}`);
  assert.deepEqual(H.records(m), [], `${h.id}: the record is removed once the app is finished`);
}

// What happens to the environment between the interrupted runs and the rerun, as the platform would record it (helpers/app-rerun-preload.js
// replays its journal into each run's fresh fake, each request's body as the text that was sent). 'publish': a maker publishes the first run's app.
const BETWEEN = {
  publish(m) {
    const first = H.appPosts(m)[0];
    const at = fs.readFileSync(m.journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((r) => /\/appmodules$/.test(new URL(r.url).pathname));
    const url = at.url.replace(/\/appmodules$/, '/PublishXml');
    fs.appendFileSync(m.journal, `${JSON.stringify({ method: 'POST', url, headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><appmodules><appmodule>${first.appmoduleid}</appmodule></appmodules></importexportxml>` }) })}\n`);
  },
};

async function runHistory(h) {
  const m = H.machine(h.org || {}, { views: h.fixture.views > 0 });
  const args = argsOf(h.fixture);
  let first = null;
  for (const spec of h.runs) {
    const r = await H.run(m, args, spec);
    first = first || r;
  }
  if (h.uncertain) {
    // The write's outcome is not known: the FIRST run stops itself there - it says so, keeps its record and sends nothing after it.
    assert.equal(first.code, 1, `${h.id}: the first run stops: ${first.stdout}${first.stderr}`);
    assert.equal(first.result && first.result.code, H.UNRESOLVED, `${h.id}: the first run says it could not prove its write: ${first.stdout}`);
    assert.equal(H.records(m).length, 1, `${h.id}: the first run keeps one record`);
    const at = first.attempts.map((a) => matches(h.uncertain, a)).lastIndexOf(true);
    assert.ok(at >= 0, `${h.id}: the uncertain write was sent`);
    assert.deepEqual(first.attempts.slice(at + 1).filter((a) => a.method !== 'GET').map(H.labelOf), [], `${h.id}: nothing written after the uncertain write`);
  }
  if (h.between) BETWEEN[h.between](m);
  const rerun = await H.run(m, args);
  if (h.expect === 'unresolved') {
    H.assertUnresolved(m, rerun, h.id);
    return;
  }
  finishes(h, m, rerun);
  if (h.uncertain) {
    // A rerun that settles an uncertain write by finding its effect never sends that write again; it sends only what the first run never
    // reached: each member's add and, when asked, the publication.
    const sent = [first, rerun].flatMap((r) => r.attempts).filter((a) => matches(h.uncertain, a));
    assert.equal(sent.length, 1, `${h.id}: the uncertain write was sent once across both runs`);
    const f = h.fixture;
    assert.deepEqual(rerun.writes, [...Array(f.system ? 0 : 2 + f.pages).fill('POST /AddSolutionComponent'), ...(f.publish ? ['POST /PublishXml'] : [])],
      `${h.id}: the rerun adds the members and publishes, once each, and writes nothing else`);
  }
  if (!CREATED_AGAIN.has(h.id)) return;
  const again = await H.run(m, args);
  assert.equal(again.code, 0, `${h.id}: a later create runs as a new create: ${again.stdout}`);
  assert.notEqual(again.result.appId.toLowerCase(), rerun.result.appId.toLowerCase(), `${h.id}: a later create is a new app`);
}

const singles = M.singleHistories([...M.FIXTURES, ...M.SYSTEM_FIXTURES]);
const exceptional = M.exceptionalHistories();
const executed = [];
// A finished create stays finished: the same command again is a NEW create, never a repair of the old app. What that run reads of the
// earlier ones is their record, and `finishes` holds that it is gone after every history. So the third run is made once per create shape
// (its first history that finishes) and after every exceptional history and the control, not after each single interruption.
const CREATED_AGAIN = new Set([
  ...[...M.FIXTURES, ...M.SYSTEM_FIXTURES].map((f) => singles.find((h) => h.fixture.id === f.id && h.expect === 'finished').id),
  ...exceptional.map((h) => h.id), M.CONTROL.id,
]);

test('the model holds the floor of 144 single interruptions over the eight custom-solution shapes, and claims only legal cells', () => {
  assert.deepEqual(M.FIXTURES.map((f) => M.operationsOf(f).length), [8, 9, 8, 9, 9, 10, 9, 10]);
  const floor = M.singleHistories(M.FIXTURES).filter((h) => / (U|A) /.test(h.id));
  assert.equal(new Set(floor.map((h) => h.id)).size, 144);
  const all = [...singles, ...exceptional, M.CONTROL];
  assert.equal(new Set(all.map((h) => h.id)).size, all.length, 'no history listed twice');
  assert.deepEqual(M.coverage(all).illegal, []);
  assert.deepEqual(M.coverage(all).uncovered, [], 'every legal cell has a history');
  assert.equal(singles.filter((h) => / U role$/.test(h.id) && h.expect === 'unresolved').length, 10, 'every U role is read on a draft');
});

for (const [title, list] of [['each single interruption of a create, then its rerun', singles], ['each exceptional and repeated history, then its rerun', exceptional]]) {
  test(title, { concurrency: 4 }, async (t) => {
    await Promise.all(list.map((h) => t.test(h.id, async () => {
      await runHistory(h);
      executed.push(h);
    })));
  });
}

test('the positive control: a U role is adopted when its association can be seen', async () => {
  await runHistory(M.CONTROL);
  executed.push(M.CONTROL);
});

test('the histories that passed reach every legal cell', () => {
  const c = M.coverage(executed);
  process.stdout.write(`# coverage: enumerated=${c.enumerated} executed=${c.executed} distinct=${c.distinct} reached=${c.reached} uncovered=${c.uncovered.length}\n`);
  assert.deepEqual(c.uncovered, []);
});
