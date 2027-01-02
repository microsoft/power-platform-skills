'use strict'; // @test area=features layer=entry kind=behaviour
// A declared dashboard create the service protection limits refused did not start. Dataverse answers such a refusal with a 429 that
// carries one of three codes (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits), e.g.
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// Each such answer to the create the build's receipt names is noted as not started on the attempt's own window, so the store itself
// proves nothing of the attempt was carried out, and an unchanged later run continues the create at the same id. Each build is an OS
// process of its own (helpers/dashboard-lost-create.js), on either route after either.
const { test } = require('node:test');
const assert = require('node:assert');
const L = require('../helpers/dashboard-lost-create.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { makeOrg } = require('../helpers/route-oracle-org.js');
const { provenRefusedCreate } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-create-reopen.js');

const refusal = (code, after) => ({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': after },
  body: JSON.stringify({ error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) });
// Each of the three codes, in either case. The run takes the waits of a second and declines the hour, so the third refusal ends it.
// The wait asked must be positive: a typed SDK's write is sent again only after a service protection refusal that asked for one
// (engine/transport/answer-evidence.js refusedUnstarted), so a '0' would end the run at the first refusal.
const REFUSALS = [refusal('0x80072322', '1'), refusal('0x80072321', '1'), refusal('0X80072326', '3600')];
// The organisation's answers, with the dashboard creates answered by `refusals` in order and then by the organisation itself.
function refusing(orgOf, refusals = REFUSALS) {
  const own = L.answers(orgOf);
  let n = 0;
  return async (req, text, route) => {
    const mine = await own(req, text, route);
    return mine || req.method !== 'POST' || !/\/systemforms(\?|$)/.test(req.url) || n >= refusals.length ? mine : refusals[n++];
  };
}
const creates = (wire) => wire.filter((w) => w.method === 'POST' && /\/systemforms(\?|$)/.test(w.url));
const DEFINITE = 'dashboard-write-unknown — Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again. — ';
const attempt = (folder) => L.bindingStore(folder).attempts[0];
// Each build runs on a virtual clock (helpers/virtual-clock.js): the waits it takes are taken in order and for their whole length on
// its own clock, but no real time is slept. A refused build waits before each re-send the transport's backoff for that attempt — 1
// and then 2 s, each plus up to a quarter of jitter (engine/transport/http-client.js throttleBackoffMs), never less than the 1 s the
// refusal's Retry-After asks — and declines the third refusal's hour, so it takes exactly two waits of half a second or more.
const build = (route, options) => L.build(route, { ...options, clock: 'virtual' });
const BACKOFF = [1000, 2000];
function assertBackoff(waits, at) {
  assert.strictEqual(waits.length, BACKOFF.length, `${at}: one wait before each re-send, and no other: ${JSON.stringify(waits)}`);
  waits.forEach((ms, i) => assert.ok(ms >= BACKOFF[i] && ms < BACKOFF[i] * 1.25, `${at}: wait ${i + 1} of ${ms} ms is not the backoff of ${BACKOFF[i]} ms`));
}

async function refused(route) {
  const app = L.spec();
  const folder = appFolder(app);
  const orgOf = makeOrg();
  const run = await build(route, { app, folder, orgOf, answer: refusing(orgOf) });
  const sent = creates(run.wire);
  assertBackoff(run.waits, route);
  return { app, folder, orgOf, run, sent, id: sent.length ? JSON.parse(sent[0].body).formid : null };
}

test('a dashboard create refused by each service protection code is noted as not started on either route: three refusals leave nothing possibly carried out, the receipt unacknowledged', async () => {
  for (const route of L.ROUTES) {
    const { folder, orgOf, run, sent } = await refused(route);
    assert.strictEqual(run.exit, 1, `${route}: the build stops`);
    assert.ok(run.stderr.includes(DEFINITE), `${route}: ${run.stderr.slice(-1500)}`);
    assert.strictEqual(sent.length, 3, `${route}: three creates, each refused`);
    assert.strictEqual(new Set(sent.map((w) => w.body)).size, 1, `${route}: the same body each time`);
    const a = attempt(folder);
    assert.deepStrictEqual([a.phase, a.sendWindow.possible, a.sendWindow.notStarted], ['sending', 0, 3], `${route}: ${JSON.stringify(a.sendWindow)}`);
    assert.strictEqual(a.dashboardCreate.acknowledged, false, `${route}: the receipt is not acknowledged`);
    assert.match(a.dashboardCreate.dispatchToken, /\S/, `${route}: the receipt keeps its dispatch`);
    assert.deepStrictEqual(await L.dashboardsOn(orgOf), [], `${route}: no dashboard was created`);
  }
});

// The store's attempt when the build's dashboard create leaves, read from the disk the build writes, and the organisation's answers.
function atCreate(orgOf, folder, seen) {
  const own = L.answers(orgOf);
  return async (req, text, route) => {
    if (req.method === 'POST' && /\/systemforms(\?|$)/.test(req.url)) seen.push(attempt(folder));
    return own(req, text, route);
  };
}

test('an unchanged build after a refused dashboard create continues it with no approval on either route after either: one create at the same id and body, under the same attempt in a new epoch, the copy kept; the build after it sends no create', async () => {
  for (const [first, second] of L.PAIRS) {
    const at = `${first} → ${second}`;
    const { app, folder, orgOf, sent, id } = await refused(first);
    const before = attempt(folder);
    const copy = L.localState(folder, id);
    const seen = [];
    const rerun = await build(second, { app, folder, orgOf, answer: atCreate(orgOf, folder, seen) });
    assert.strictEqual(rerun.exit, 0, `${at}: ${rerun.stderr.slice(-1500)}`);
    assert.deepStrictEqual(creates(rerun.wire).map((w) => w.body), [sent[0].body], `${at}: one create, the same body at the same id`);
    assert.deepStrictEqual(seen.map((a) => [a.token, a.sendWindow.epoch, a.dashboardCreate.bodySha256]), [[before.token, before.sendWindow.epoch + 1, before.dashboardCreate.bodySha256]], `${at}: the same attempt, in a new epoch`);
    assert.deepStrictEqual(L.bound(folder).map(([root, origin]) => [root, origin]), [[id, 'created']], `${at}: bound as created`);
    assert.deepStrictEqual(L.owed(folder), [], `${at}: nothing is owed`);
    assert.deepStrictEqual((await L.dashboardsOn(orgOf)).map((d) => d.formid), [id], `${at}: one dashboard, at the reserved id`);
    assert.deepStrictEqual(L.localState(folder, id), copy, `${at}: the maker's copy is kept as it was`);
    const after = await build(first, { app, folder, orgOf });
    assert.strictEqual(after.exit, 0, `${at}: the build after: ${after.stderr.slice(-1500)}`);
    assert.deepStrictEqual(L.systemformWrites(after.wire), [], `${at}: the build after sends no dashboard write`);
    assert.deepStrictEqual(L.localState(folder, id), copy, `${at}: the copy is still kept`);
  }
});

// Negative controls: the refused create is continued only while its copy is the draft, the declaration the one it was made from,
// and the reserved row absent. Each stops with its own reason, sends no dashboard write, and keeps the copy and the store.
const NOT_CONTINUED = [
  ['the maker edited the copy', ({ folder, id }) => L.editCopy(folder, id), null, 'holds edits that were never sent'],
  ['the declaration changed', null, () => L.spec('https://contoso.example/other'), 'a fresh read shows that nothing of it exists in the environment. What is left is its local draft, which a build never removes'],
  ['a row appeared at the reserved id', async ({ orgOf, sent }) => { const w = sent[0]; await orgOf.request({ url: w.url, method: w.method, headers: w.headers, body: w.body }); }, null, 'a live tile already shows this target'],
];
for (const [name, prepare, declared, reason] of NOT_CONTINUED) {
  test(`a refused dashboard create is not continued when ${name}: the build stops on either route after either, sends no dashboard write and keeps the copy and the store`, async () => {
    for (const [first, second] of L.PAIRS) {
      const at = `${first} → ${second}`;
      const left = await refused(first);
      if (prepare) await prepare(left);
      const { app, folder, orgOf, id } = left;
      const before = [L.localState(folder, id), L.storeBytes(folder)];
      const rerun = await build(second, { app: declared ? declared() : app, folder, orgOf });
      assert.strictEqual(rerun.exit, 1, `${at}: the build stops`);
      assert.ok(rerun.stderr.includes(reason), `${at}: ${rerun.stderr.slice(-1500)}`);
      assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${at}: no dashboard write`);
      assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${at}: the copy and the store are kept`);
    }
  });
}

// The copy the rerun isolated is checked again just before its create is sent again: an edit the maker makes after the build read
// it — here, while the build reads the reserved row's presence, the last request before the send — stops the create unsent.
test('a refused dashboard create whose copy is edited after the rerun read it is not sent again on either route after either: the build stops saying the copy changed, with no dashboard write', async () => {
  for (const [first, second] of L.PAIRS) {
    const at = `${first} → ${second}`;
    const { app, folder, orgOf, id } = await refused(first);
    const own = L.answers(orgOf);
    let edited = false;
    const answer = async (req, text, route) => {
      if (!edited && req.method === 'GET' && req.url.toLowerCase().includes(`/systemforms(${id})`)) { edited = true; L.editCopy(folder, id); }
      return own(req, text, route);
    };
    const rerun = await build(second, { app, folder, orgOf, answer });
    assert.ok(edited, `${at}: the rerun read the reserved row before its send`);
    assert.strictEqual(rerun.exit, 1, `${at}: the build stops`);
    assert.ok(rerun.stderr.includes(`the local copy of dashboard ${id} changed while the build recovered its create; the copy was kept as it is and nothing was bound`), `${at}: ${rerun.stderr.slice(-1500)}`);
    assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${at}: no dashboard write`);
    assert.deepStrictEqual(await L.dashboardsOn(orgOf), [], `${at}: no dashboard was created`);
  }
});

// A refusal the store does not prove unsent keeps the uncertainty: the build neither continues the create nor rewrites the store.
// A store written before such refusals were noted holds them as still possible: it offers the existing adoption path. One with a refusal and a send that no
// refusal accounts for looks as 2.32.0 leaves every refused dashboard, whose table it published afterwards: where fresh reads show nothing of it, the one file is
// named (build/refused-create-way-out.test.js follows that). A window at zero with no note proves nothing either: today's stop.
const draftText = (id) => `the workspace copy of dashboard "${L.KEY}" is this build's create draft for ${id}. The build could not confirm that create, so it may have been carried out; no second create was sent. Keep the workspace copy and check dashboard ${id}; if it is the dashboard you want, run the build again with --authorize "adopt:dashboard:${L.KEY}" to adopt it`;
const NOT_PROVED = [
  ['written before refusals were noted', { possible: 3, notStarted: 0 }, draftText],
  ['with an earlier send no refusal accounts for', { possible: 1, notStarted: 2 }, (id) => `${id}.json, then run the same command again. It goes on from there, with the entry corrected or as it is`],
  ['at zero with no note', { possible: 0, notStarted: 0 }, () => `the workspace copy of dashboard "${L.KEY}" holds edits that were never sent`],
];
const decided = (folder, id) => { const s = L.bindingStore(folder); return provenRefusedCreate(s.attempts[0], s.workflowEffects.filter((e) => e.family === 'dashboard'), L.KEY, id); };
for (const [name, window, reason] of NOT_PROVED) {
  test(`a refused dashboard create whose store, ${name}, does not prove it unsent is not continued on either route after either: no dashboard write, nothing rewritten`, async () => {
    for (const [first, second] of L.PAIRS) {
      const at = `${first} → ${second}`;
      const { app, folder, orgOf, id } = await refused(first);
      // The decision itself, as well as the build that reads it (which asks it only once a refusal is noted): proved as refused, not after.
      assert.strictEqual(decided(folder, id), true, `${at}: proved as refused`);
      L.editStore(folder, (s) => { Object.assign(s.attempts[0].sendWindow, window); });
      assert.strictEqual(decided(folder, id), false, `${at}: not proved`);
      const before = [L.localState(folder, id), L.storeBytes(folder)];
      const rerun = await build(second, { app, folder, orgOf });
      assert.strictEqual(rerun.exit, 1, `${at}: the build stops`);
      assert.ok(rerun.stderr.includes(reason(id)), `${at}: ${rerun.stderr.slice(-1500)}`);
      assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${at}: no dashboard write`);
      assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${at}: the copy and the store are kept`);
    }
  });
}
