'use strict'; // @test area=features layer=root kind=behaviour
// A plain dashboard's publish on the engine route (host/dashboard-plain-publication.js, handed `ordinary`): an ORDINARY publish, needing
// no store. The plain record registers it with the root for its exact dashboard id and its own hold token, then sends the one
// PublishXml under that selection's permit, on the run's own publication barrier, through the connection the permit's scope hands
// it — never the managed settlement and never the barrier's ambient permit. Over a real lease publication on the memory host; the
// root's guard is the test's, admitting what `guard` admits only as the production check (`consumeOrdinaryClaim`) does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');
const S = require('../helpers/request-scope-scenarios.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { savedDashboardDigest } = require('../../../../../../plugins/model-apps/engine/features/forms/dashboard-create-projection.js');
const { openDashboardJournal } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
const { openPlainDashboardPublication, consumeOrdinaryClaim } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const ID = '11111111-1111-4111-8111-111111111111';
const NAME = 'Ops';
const DASH = { name: NAME, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] };
const XML = '<form><tabs><tab id="{1}" name="General" showlabel="true"><columns><column width="100%"><sections><section id="{2}" name="S" showlabel="false"><labels><label description="Status" languagecode="1033" /></labels><rows /></section></sections></column></columns></tab></tabs></form>';
const SAVED = { formid: ID, name: NAME, description: null, formxml: XML, type: 0, objecttypecode: 'none' };
const WHERE = { environment: S.ORG, appUniqueName: 'contoso_boards', solutionUniqueName: 'ContosoBoards' };
const BASES = Object.freeze({ provision: Object.freeze({}), sdk: Object.freeze({}) });

// A record of one created dashboard whose publish is owed (in the solution already, so the add is not asked), in `dir`.
function recorded(dir) {
  const journal = openDashboardJournal({ workspaceDir: dir, ...WHERE, leaseOk: () => true });
  const entry = journal.next(journal.draft(NAME, ID, { sha256: savedDashboardDigest(SAVED, { tablet: false }), tablet: false }, DASH), { state: 'created', mem: 'done' });
  assert.equal(journal.cas(NAME, undefined, entry).ok, true);
  return () => openDashboardJournal({ workspaceDir: dir, ...WHERE, leaseOk: () => true }).entries();
}

// The reads of the plain record (its proof and read-back) go to the captured client; its published layer differs until a publish
// was answered 2xx.
function reader(state) {
  return {
    get: async (p) => {
      if (p.includes('RetrieveUnpublished')) return { status: 200, body: SAVED };
      return { status: 200, body: { ...SAVED, name: state.published ? NAME : 'Old' } };
    },
  };
}

// One build of the plain record over a lease publication whose root admits what `guard` admits, of the claims the record issued
// for its own port and selection, on this barrier, under its live hold. `failMark` fails the record's writes from that admission
// on — after the claim was minted, before the mark. Answers what the record decided,
// the claims the guard saw, the publishes that left the host, the record after, and the barrier.
async function build(dir, { guard = () => true, reply = 204, block = false, failMark = false, isDeclared = () => false, lease = {}, before } = {}) {
  const state = { published: false, failMark, writesFail: false };
  const claims = [];
  const publishes = [];
  const barrier = createPublicationBarrier();
  let port;
  let out;
  // A failed mark is the run's own failure: the attempt scope it ran in ends failed, after the record decided.
  const ended = await inLeasePublication(async ({ lp, barrier, host }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: reply } });
    barrier.pinScreen();
    if (block) barrier.blockScope({ type: 'dashboard', id: ID }, 'a managed create of the dashboard ended unknown');
    if (before) await before(lp);
    const plain = openPlainDashboardPublication({
      workspaceDir: dir, ...WHERE, barrier, dataverse: reader(state), settle: { sleep: async () => {} }, buildLease: lease,
      leaseOk: () => !state.writesFail,
      ordinary: port = {
        register: lp.ordinary,
        publication: lp.publication,
        // The permit's scope's connection: what the root hands as the scoped publisher.
        dataverseOf: (child) => ({ post: async (p, body) => { const a = await child.dataverse.post(`${S.API}${p}`, body); state.published = a.status < 300; return a; } }),
      },
    });
    await plain.recover([DASH], isDeclared);
    // What physically left: the requests the host was handed (a withheld one never is).
    for (const s of host.http.sent) if (s.url.endsWith('/PublishXml')) publishes.push(JSON.parse(Buffer.from(s.body).toString('utf8')).ParameterXml);
    out = { outcome: plain.outcomeFor(DASH), withheld: barrier.withheld() };
  }, {
    bases: BASES, store: null, barrier,
    ordinaryGuard: (claim, admitted, sel) => {
      claims.push(admitted);
      const held = guard(admitted) && consumeOrdinaryClaim(claim, { port, sel, barrier, dashboardId: admitted.dashboardId, token: admitted.token });
      if (held && failMark) state.writesFail = true;
      return held;
    },
  }).then(() => null, (e) => e);
  return { ...out, ended, claims, publishes };
}

test('an ordinary publish needs no store: registered for its own dashboard and hold token, then sent once through the permit\'s scope', async () => {
  const dir = makeTempDir('dash-ordinary-');
  const entries = recorded(dir);
  const r = await build(dir);
  assert.deepEqual(r.claims, [{ dashboardId: ID, token: `dashboard-plain-publication:${ID}#1` }]);
  assert.deepEqual(r.publishes, [`<importexportxml><dashboards><dashboard>${ID}</dashboard></dashboards></importexportxml>`]);
  assert.deepEqual(r.outcome, { use: ID });
  assert.deepEqual(entries(), [], 'published and in the solution: its record retired');
});

test('withheld by the run\'s barrier, refused by the root, or its mark failing: nothing leaves, and the record still owes the publish', async () => {
  for (const [why, opts, said] of [
    ['withheld', { block: true }, /the publication barrier withheld it/],
    ['refused', { guard: () => false }, /not open to the selection/],
    ['mark failed', { failMark: true }, /could not be written|can no longer rely/],
  ]) {
    const dir = makeTempDir('dash-ordinary-');
    const entries = recorded(dir);
    const r = await build(dir, opts);
    assert.deepEqual(r.publishes, [], `${why}: nothing sent`);
    assert.equal(r.outcome.hold.code, 'dashboard-publication-not-sent', why);
    assert.match(r.outcome.hold.message, said, why);
    assert.equal(entries()[0].pub, 'owed', `${why}: the publish is still owed`);
    if (why === 'mark failed') assert.match(r.ended.message, /its record could not be written before the publish/);
    else assert.equal(r.ended, null);
  }
});

test('the same store-less lease: a protected selection\'s permit does nothing at all, while the ordinary one is sent', async () => {
  const dir = makeTempDir('dash-ordinary-');
  recorded(dir);
  const work = [];
  let protectedAnswer;
  const r = await build(dir, {
    before: async (lp) => {
      const sel = Object.freeze({});
      lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }).register(sel, BASES.provision);
      const port = lp.publication(sel);
      protectedAnswer = await port.permit({ token: 't', scope: { type: 'dashboard', id: ID }, onDispatch: () => work.push('mark'), onWithheld() {}, onRefused() {} }, () => work.push('work')).then(() => 'sent', (e) => e.code);
    },
  });
  assert.deepEqual([protectedAnswer, work], [TERMINAL_CODES.STORE_MISSING, []]);
  assert.equal(r.publishes.length, 1);
});

test('a re-publish in the same build lease is a new claim under the next hold token', async () => {
  const dir = makeTempDir('dash-ordinary-');
  const entries = recorded(dir);
  const lease = {};
  const first = await build(dir, { lease, reply: 503 });
  assert.equal(entries()[0].pub, 'may-have-been-applied');
  const second = await build(dir, { lease });
  assert.deepEqual([...first.claims, ...second.claims].map((c) => c.token), [`dashboard-plain-publication:${ID}#1`, `dashboard-plain-publication:${ID}#2`]);
  assert.deepEqual([first.publishes.length, second.publishes.length], [1, 1]);
});

test('a dashboard the spec now declares is never claimed as an ordinary publish', async () => {
  const dir = makeTempDir('dash-ordinary-');
  recorded(dir);
  const r = await build(dir, { isDeclared: () => true });
  assert.deepEqual([r.claims, r.publishes], [[], []]);
  assert.ok(r.outcome.hold);
});
