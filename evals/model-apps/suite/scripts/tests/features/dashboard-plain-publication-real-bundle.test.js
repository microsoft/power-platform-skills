'use strict'; // @test area=features layer=root kind=behaviour
// The publication of a dashboard the build creates on the plain path (a dashboard the spec does not declare under `reconcile: "declared"`),
// host/dashboard-plain-publication.js. On 9.2.26115.1 a dashboard's published captions were seen blank for a period after its create, at an
// unchanged token (live-verified); the doubles' default models that window at its worst: blank until the dashboard's own publish or its next
// save; measured on the live service, they more often read the table's plural name until a publish. So the build reads both layers of each
// dashboard it created and, when they differ, publishes that one dashboard — licensed only by the record entry written and read back before
// its create was sent (host/dashboard-create-journal.js), and only while the saved row still reads as that create sent it.
//
// Over the REAL vendored SDK, the plugin's own HTTP client, the publication barrier the command line always runs with, and the strict fake
// of helpers/fake-lifecycle-org.js. Faults affect only the build's requests; what a maker does goes around them.
//
//   1. the window: the publish is sent when, and only when, the published layer differs; straight after the create, before the add
//   2. a publish that is not confirmed, and the next build
//   3. the record: when there is one, what it licenses, and what it never does
//   4. the second condition: the saved row as the create sent it (engine/features/forms/dashboard-create-projection.js)
//   5. lost evidence and pacing
//   6. the one create, and what the transport answered it
//   7. a full record, and a build killed at each cut
//   8. the maker's decisions (--authorize keep | resume | relinquish)
//   9. membership: never deleted, never added twice, only on a fresh proof
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir, withoutPath } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { leaveLocksOfKilledBuild } = require('../helpers/killed-build-locks.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { dashboardNameKey } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { parseDashboardDecision, applyDashboardDecision, BOUND } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
const { sentDashboardDigest, savedDashboardDigest, missingSavedField, withoutInsertedContainerCaptions } = require('../../../../../../plugins/model-apps/engine/features/forms/dashboard-create-projection.js');

const BOARD = 'Ops Overview';
const SOLUTION = 'ContosoBoards';
const APP = 'contoso_boards';
const spec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: APP },
  entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' }, columns: [] }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Boards', subAreas: [{ dashboard: BOARD, title: 'Overview' }] }] }] },
});
// The read-back after a publish is paced by real sleeps on the command line; here it does not wait.
const NO_WAIT = { publicationSettle: { sleep: async () => {} } };

// A fake environment behind a seam that answers what a test's faults name. A Dataverse refusal is an OData error:
//   { "error": { "code": "0x80040216", "message": "An unexpected error occurred." } }
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#parse-errors-from-the-response
function environment(options) {
  const org = createLifecycleOrg(options);
  const faults = [];
  // Every request the build's transport handed to the wire, faulted or not: what physically left, whatever the client made of the answer.
  const wire = [];
  const request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, '');
    let body = {};
    try { body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : {}; } catch { /* no JSON to match on */ }
    wire.push({ method: req.method, where, body });
    const fault = faults.find((f) => f.method === req.method && f.matches(where, body));
    if (!fault) return org.request(req);
    fault.hits += 1;
    return fault.answer(req, body);
  };
  const add = (method, matches, answer) => {
    const fault = { method, matches, answer, hits: 0 };
    faults.push(fault);
    return { lift: () => { faults.splice(faults.indexOf(fault), 1); return fault.hits; } };
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('dash-plain-pub-'));
  const build = async (settle = NO_WAIT) => { const seen = wire.length; return { ...(await harness.measure(() => harness.build(spec(), settle))), seen }; };
  return { org, harness, add, build, wire };
}
// Everything a run said, as one text: its halt, its result (errors, incomplete steps) and its warnings.
const said = (step) => `${step.error ? step.error.message : ''}${JSON.stringify(step.value || null)}`;
// A fault that answers once and then lets every later request through.
const once = (matches) => { let hit = false; return (where, body) => !hit && matches(where, body) && (hit = true); };

const refused = (statusCode, code, message) => () => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify({ error: { code, message } }) });
const resetConnection = () => ({ error: 'read ECONNRESET', code: 'ECONNRESET' });
const noEffect = () => ({ statusCode: 204, headers: {}, body: '' });

const isDashboardCreate = (where, body) => /^\/systemforms(\?|$)/.test(where) && String(body.type) === '0';
const isDashboardPublish = (where, body) => where === '/PublishXml' && String(body.ParameterXml).includes('<dashboards>');
const isMembership = (where, body) => where === '/AddSolutionComponent' && Number(body.ComponentType) === 60;
// The settlement's two reads (engine/managed/systemform-published.js, the root fields and `istabletenabled`).
const FIELDS = '$select=formid,name,description,formxml,type,objecttypecode,istabletenabled';
const isSettlementRead = (where) => where.startsWith('/systemforms(') && where.endsWith(FIELDS);
const isSavedSettlementRead = (where) => isSettlementRead(where) && where.includes('/Microsoft.Dynamics.CRM.RetrieveUnpublished()');
const isPublishedSettlementRead = (where) => isSettlementRead(where) && !isSavedSettlementRead(where);
// The fake's answer to `req`, its JSON body changed by `edit` — what the service answered, seen differently in one respect.
async function rewritten(org, req, edit) {
  const res = await org.request(req);
  const body = JSON.parse(res.body);
  edit(body);
  return { ...res, body: JSON.stringify(body) };
}
const blankCaptions = (body) => { body.formxml = body.formxml.replace(/<label description="[^"]+"/g, '<label description=""'); };
// What the live service more often answers in the window: the captions replaced by the table's plural name, not blank.
const pluralCaptions = (body) => { body.formxml = body.formxml.replace(/<label description="[^"]+"/g, '<label description="Contacts"'); };

async function inMaker(org, method, where, body) {
  const res = await org.request({ url: `${org.API}${where}`, method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(res.statusCode < 300, `${method} ${where} answered ${res.statusCode}: ${res.body}`);
  return res;
}
async function layers(org, id) {
  const get = async (where) => JSON.parse((await org.request({ url: `${org.API}${where}`, method: 'GET', headers: {} })).body);
  return { published: (await get(`/systemforms(${id})?$select=formxml`)).formxml, saved: (await get(`/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`)).formxml };
}

const sent = (org, mark) => org.since(mark).map((r) => ({ ...r, where: r.path }));
const dashboardPublishes = (org, mark) => sent(org, mark).filter((r) => r.method === 'POST' && isDashboardPublish(r.where, r.body || {}));
const creates = (org, mark) => sent(org, mark).filter((r) => r.method === 'POST' && isDashboardCreate(r.where, r.body || {}));
const memberships = (org, mark) => sent(org, mark).filter((r) => r.method === 'POST' && isMembership(r.where, r.body || {}));
const settlementReads = (org, mark) => sent(org, mark).filter((r) => r.method === 'GET' && isSettlementRead(r.where)).map((r) => r.where);
const physicalCreates = (env, since) => env.wire.slice(since).filter((r) => r.method === 'POST' && isDashboardCreate(r.where, r.body));
const dashboardId = (org) => org.find('systemforms', (f) => Number(f.type) === 0 && f.name === BOARD).map((f) => String(f.formid).toLowerCase());

// The record, as the file the build keeps for this app's dashboards in this environment, computed here and not by the module:
//   dashboard-publication.<sha256 of [environment fingerprint, app unique name, solution unique name]>.json
//   { "schemaVersion": 2, ..., "entries": { "<name key>": { "name", "id", "state", "pub", "mem", "held"?, "decision", ... } }, "vetoes": { "<id>": "<32 hex>" } }
const recordFile = (env) => path.join(env.harness.workspaceDir, `dashboard-publication.${sha256(JSON.stringify([environmentFingerprint(env.org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
function recorded(env) {
  try { return JSON.parse(fs.readFileSync(recordFile(env), 'utf8')).entries[dashboardNameKey(BOARD)] || null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
// The key a run printed for `action`, e.g. "keep:dashboard-create:<id>/<32 hex>", and the maker's decision given with it.
const keyIn = (text, action) => { const m = new RegExp(`${action}:dashboard-create:[0-9a-f-]{36}/[0-9a-f]{32}`).exec(text); assert.ok(m, `a ${action} key in: ${text}`); return m[0]; };
const decide = (env, token) => applyDashboardDecision({ workspaceDir: env.harness.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION, leaseOk: () => true }, parseDashboardDecision([token]));

function ran(step, label) {
  assert.ok(step, `${label} ran`);
  if (step.error) throw step.error;
  assert.deepEqual(step.unexpected, [], `every request ${label} sent is one the fake models`);
  return step;
}
const okRun = (step, label) => {
  ran(step, label);
  assert.equal(step.value.result.ok, true, `${label}: ${JSON.stringify(step.value.result.errors || step.value.result.verify)}`);
  return step;
};

// The build is killed the moment it sends a request `matches` names: that request never answers (`apply`: the service applied it first), and
// nothing of the run happens after it. Answers the body of that request.
async function dieAt(env, method, matches, { apply = false } = {}) {
  let named;
  let sentBody;
  const reached = new Promise((resolve) => { named = resolve; });
  const fault = env.add(method, matches, async (req, body) => { sentBody = body; if (apply) await env.org.request(req); named(); return new Promise(() => {}); });
  let settled = false;
  env.harness.build(spec(), NO_WAIT).then(() => { settled = true; }, () => { settled = true; });
  await reached;
  fault.lift();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'the killed build never finishes');
  leaveLocksOfKilledBuild(env.harness.workspaceDir);
  return { body: sentBody };
}
// Killed at its first settlement read: the create was answered, nothing was published, nothing added.
const dieAtSettlement = (env) => dieAt(env, 'GET', isSettlementRead);

// --- 1. the window -----------------------------------------------------------------------------------------------------------------------------------------

test('a created dashboard whose published captions read blank is published once, straight after its create and before it joins the solution', async () => {
  const env = environment();
  const first = okRun(await env.build(), 'the build');
  const [id] = dashboardId(env.org);
  const order = sent(env.org, first.mark).filter((r) => r.method === 'POST').map((r) => (isDashboardCreate(r.where, r.body || {}) ? 'create' : isDashboardPublish(r.where, r.body || {}) ? 'publish' : isMembership(r.where, r.body || {}) ? 'add' : null)).filter(Boolean);
  assert.deepEqual(order, ['create', 'publish', 'add']);
  assert.equal(dashboardPublishes(env.org, first.mark)[0].body.ParameterXml, `<importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>`);
  assert.equal(settlementReads(env.org, first.mark).length, 4, 'both layers before the publish, and both again after it');
  const { published, saved } = await layers(env.org, id);
  assert.equal(published, saved, 'the published captions are the saved ones');
  assert.equal(recorded(env), null, 'confirmed: the record entry is retired');
  assert.equal(first.value.result.verify.ok, true);

  const again = okRun(await env.build(), 'the rebuild');
  assert.deepEqual([dashboardPublishes(env.org, again.mark).length, settlementReads(env.org, again.mark).length], [0, 0], 'a rebuild with no record sends no publish and reads nothing more');
});

test('a create whose published layer already reads as the saved one (no window, as measured on 9.2.26102.148) sends no publish', async () => {
  const env = environment({ createPublishesDashboardCaptions: true });
  const first = okRun(await env.build(), 'the build');
  assert.equal(dashboardPublishes(env.org, first.mark).length, 0);
  assert.equal(settlementReads(env.org, first.mark).length, 2, 'one read of each layer');
  assert.equal(recorded(env), null);
});

test('a created dashboard whose published captions read the table\'s plural name (the live window) is published once, and confirmed', async () => {
  const env = environment({ createPublishesDashboardCaptions: true });
  let published = false;
  const publish = env.add('POST', isDashboardPublish, (req) => { published = true; return env.org.request(req); });
  const window = env.add('GET', (where) => !published && isPublishedSettlementRead(where), (req) => rewritten(env.org, req, pluralCaptions));
  const first = okRun(await env.build(), 'the build');
  [publish, window].forEach((f) => f.lift());
  assert.equal(dashboardPublishes(env.org, first.mark).length, 1);
  assert.equal(recorded(env), null);
});

// The window closes by itself after n plain reads of the row: just after the settlement's read (so the publish meets a window already
// closed), or after the publish. Either way the end state, the receipt and the report are the same.
for (const [reads, publishes] of [[1, 1], [2, 1]]) {
  test(`a window that closes by itself after ${reads} plain read(s): ${publishes} publish(es), and the same end state`, async () => {
    const env = environment({ dashboardCaptionWindowReads: reads });
    const first = okRun(await env.build(), 'the build');
    const [id] = dashboardId(env.org);
    assert.equal(dashboardPublishes(env.org, first.mark).length, publishes);
    const { published, saved } = await layers(env.org, id);
    assert.equal(published, saved);
    assert.equal(recorded(env), null);
    assert.equal(first.value.result.verify.ok, true);
  });
}

// --- 2. a publish that is not confirmed --------------------------------------------------------------------------------------------------------------------

test('a publish answered 204 with no effect: it may have been applied, the app is withheld, and the next build publishes that dashboard once and creates none', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardPublish, noEffect);
  const first = await env.build();
  fault.lift();
  const [id] = dashboardId(env.org);
  assert.equal(first.error && first.error.code, 'publication-withheld', 'the app shell is not written over a dashboard whose publish is unconfirmed');
  assert.match(first.error.message, new RegExp(`dashboard "${BOARD}" \\(its publish was sent and is not confirmed: it may have been applied — and may still take effect\\)`));
  assert.equal(memberships(env.org, first.mark).length, 1, 'the dashboard still joined the solution: its saved layer was proven before the publish');
  assert.deepEqual([recorded(env).state, recorded(env).pub, recorded(env).mem, recorded(env).id], ['created', 'may-have-been-applied', 'done', id]);
  const rerun = okRun(await env.build(), 'the next build');
  assert.deepEqual([creates(env.org, rerun.mark).length, dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 1, 0]);
  assert.deepEqual([...new Set(settlementReads(env.org, rerun.mark).map((w) => w.match(/\(([^)]+)\)/)[1]))], [id], 'it reads only the dashboard of the record');
  assert.equal(recorded(env), null);
});

// The build may settle a recorded dashboard over a SOLUTION-BOUND SDK (build-writer/call-inputs.js: `opts.provisionSdk || sdk`). That SDK
// copies each write's options to add the solution header (engine/transport/sdk-facade.js), and the publish's permit rides on those
// options as the request's scope: a copy that drops it sends the publish as ordinary traffic, and the publish's own hold withholds it.
test('a recorded publish settled over a solution-bound SDK: the same requests as before its permit rode on the request, the header kept, and confirmed', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardPublish, noEffect);
  await env.build();
  fault.lift();
  const [id] = dashboardId(env.org);
  assert.deepEqual([recorded(env).state, recorded(env).pub, recorded(env).mem], ['created', 'may-have-been-applied', 'done']);
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const wire = [];
  const transport = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d/, '');
    wire.push(`${req.method} ${where.replace(/\(.*$/, '(…)')}${req.method === 'POST' ? ` [${req.headers['MSCRM.SolutionUniqueName'] || 'no solution'}]` : ''}`);
    return env.org.request(req);
  };
  const barrier = createPublicationBarrier();
  const client = createAzHttpClient(env.org.origin, { getToken: () => 'bound-sdk-token-0123456789', request: barrier.gateRequest(transport), sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('dash-bound-sdk-')), instanceUrl: env.org.origin, httpClient: client, solutionUniqueName: SOLUTION, languageCode: 1033 });
  const pub = openPlainDashboardPublication({ workspaceDir: env.harness.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION, barrier, dataverse: sdk.dataverse, buildLease: {}, leaseOk: () => true, settle: NO_WAIT.publicationSettle, warn() {}, members: async (ids) => new Set(ids), add: async () => { throw new Error('a recorded member is not added again'); } });
  await pub.recover([declared()]);
  assert.deepEqual(pub.outcomeFor(declared()), { use: id }, 'confirmed, not withheld');
  assert.deepEqual(wire, ['GET /systemforms(…)', 'GET /systemforms(…)', `POST /PublishXml [${SOLUTION}]`, 'GET /systemforms(…)', 'GET /systemforms(…)']);
  assert.equal(recorded(env), null, 'the record entry is retired');
});

test('a publish with no effect, then the entry held for the maker (its declaration changed): the build stops before the app, and nothing is sent for the dashboard', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardPublish, noEffect);
  await env.build();
  fault.lift();
  const changed = () => { const s = spec(); s.dashboards[0].tiles[0].name = 'Status now'; return s; };
  const held = await env.harness.measure(() => env.harness.build(changed(), NO_WAIT));
  assert.equal(recorded(env).held.reason, 'suspended');
  assert.equal(held.error && held.error.code, 'dashboard-create-held', 'the build stops at the held entry, ahead of the app write');
  assert.match(said(held), /An earlier create or publish of it may still take effect/);
  assert.equal(dashboardPublishes(env.org, held.mark).length + creates(env.org, held.mark).length, 0);
  assert.equal(recorded(env).pub, 'may-have-been-applied', 'the record is left for a run that settles it');
});

test('a publish the service applied but whose answer was lost: the next build finds the layers equal, retires the record and publishes nothing', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardPublish, async (req) => { await env.org.request(req); return resetConnection(); });
  const first = await env.build();
  assert.ok(fault.lift() >= 1, 'the publish was sent');
  assert.equal(first.error && first.error.code, 'publication-withheld');
  assert.equal(recorded(env).pub, 'may-have-been-applied');
  const rerun = okRun(await env.build(), 'the next build');
  assert.deepEqual([dashboardPublishes(env.org, rerun.mark).length, settlementReads(env.org, rerun.mark).length], [0, 2]);
  assert.equal(recorded(env), null);
});

test('a publish with no effect, then a maker saves the dashboard: the next build sends no publish, and the dashboard, in the solution, is left as it is', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardPublish, noEffect);
  await env.build();
  fault.lift();
  const [id] = dashboardId(env.org);
  const { saved } = await layers(env.org, id);
  await inMaker(env.org, 'PATCH', `/systemforms(${id})`, { formxml: saved.replace('description="Status"', 'description="Status (edited)"') });
  const rerun = await env.build();
  assert.equal(dashboardPublishes(env.org, rerun.mark).length, 0, 'never a publish of someone else\'s saved work');
  assert.equal(recorded(env), null, 'proven drift of a dashboard already in the solution retires the record');
  assert.ok(rerun.value.warnings.some((w) => w.includes(`dashboard "${BOARD}" (${id}): its saved content no longer reads as this build's create sent it, so no publish was sent for it; it is in solution '${SOLUTION}' and is left as it is. An earlier create or publish of it may still take effect.`)), JSON.stringify(rerun.value.warnings));
});

// --- 3. the record -----------------------------------------------------------------------------------------------------------------------------------------

test('the record is written before the create is sent, and a build killed before the publish leaves it for the next build, which publishes once', async () => {
  const env = environment();
  let before;
  const peek = env.add('POST', isDashboardCreate, (req) => { before = recorded(env); return env.org.request(req); });
  await dieAtSettlement(env);
  peek.lift();
  const [id] = dashboardId(env.org);
  assert.deepEqual([before.state, before.id, before.pub, before.mem], ['prepared', id, 'owed', 'owed'], 'on disk before the create left');
  assert.equal(recorded(env).state, 'created', 'the answer named the id it was sent');
  const rerun = okRun(await env.build(), 'the next build');
  assert.deepEqual([creates(env.org, rerun.mark).length, dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 1, 1]);
  assert.equal(recorded(env), null);
});

// The newer SDK answers a create whose answer was lost as final (engine/managed/final-outcome-veto.js): it is sent once, and no publish of the
// invocation ships the dashboard while the write is unreviewed. The saved layer still proves the create, so the record is kept as
// created and the next run publishes and adds it, creating nothing.
test('a create whose answer was lost after it committed: sent once, the saved layer proves it, its publish is withheld in that run, and the next run publishes and adds it', async () => {
  const env = environment();
  const fault = env.add('POST', isDashboardCreate, async (req) => { await env.org.request(req); return resetConnection(); });
  let atSettlement;
  const peek = env.add('GET', once(isSettlementRead), (req) => { atSettlement = recorded(env); return env.org.request(req); });
  const first = await env.build();
  fault.lift();
  peek.lift();
  const [id] = dashboardId(env.org);
  assert.equal(dashboardId(env.org).length, 1, 'one dashboard');
  assert.equal(atSettlement.state, 'unknown', 'a create whose answer was lost is unknown until its saved layer is read');
  assert.equal(physicalCreates(env, 0).length, 1, 'one physical create: a write whose answer was lost is never sent again');
  assert.match(first.error && first.error.message, new RegExp(`dashboard "Ops Overview" \\(${id}\\): its publish was not sent in this run \\(the publication barrier withheld it\\); its record is kept`));
  assert.deepEqual([dashboardPublishes(env.org, first.mark).length, memberships(env.org, first.mark).length], [0, 0], 'nothing of it is published or added in that run');
  assert.deepEqual([recorded(env).id, recorded(env).state, recorded(env).pub, recorded(env).mem], [id, 'created', 'owed', 'owed'], 'proven created, its publish and membership owed');
  const second = okRun(await env.build(), 'the next build');
  assert.equal(physicalCreates(env, second.seen).length, 0, 'nothing created again');
  assert.deepEqual([dashboardPublishes(env.org, second.mark).length, memberships(env.org, second.mark).length], [1, 1]);
  assert.ok(dashboardPublishes(env.org, second.mark).every((r) => r.body.ParameterXml.includes(id)));
  assert.equal(dashboardId(env.org).length, 1);
  assert.equal(recorded(env), null);
});

test('a record written for another environment is set aside as unreadable: nothing is created, published or added, and the run gives the key', async () => {
  const env = environment();
  await dieAtSettlement(env);
  const held = JSON.parse(fs.readFileSync(recordFile(env), 'utf8'));
  fs.writeFileSync(recordFile(env), JSON.stringify({ ...held, environmentFingerprint: environmentFingerprint('https://fabrikam.crm.dynamics.com') }));
  const rerun = await env.build();
  assert.deepEqual([physicalCreates(env, rerun.seen).length, dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 0, 0]);
  assert.match(said(rerun), /could not be read .*--authorize relinquish:dashboard-record:[0-9a-f]{64} added to the command; that gives up every protection it holds/);
  assert.doesNotMatch(withoutPath(said(rerun), env.harness.workspaceDir), /delete/i, 'never advises deleting the record');
});

test('a stale copy of a retired record, replayed on the same environment: equal layers and solution membership retire it with no publish and no add', async () => {
  const env = environment();
  let copy;
  const peek = env.add('POST', isDashboardPublish, (req) => { copy = fs.readFileSync(recordFile(env)); return env.org.request(req); });
  okRun(await env.build(), 'the build');
  peek.lift();
  assert.equal(recorded(env), null);
  fs.writeFileSync(recordFile(env), copy);
  const rerun = okRun(await env.build(), 'the rebuild');
  assert.deepEqual([dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length, settlementReads(env.org, rerun.mark).length], [0, 0, 2]);
  assert.equal(recorded(env), null);
});

// The identity limit: a row deleted and re-created under the same id with the body the build sent cannot be told apart from the build's own,
// and is published (what goes public is exactly what the build would have published); any other body is a conflict for the maker.
for (const [label, edit, publishes] of [['a different body', (xml) => xml.replace('description="Status"', 'description="Theirs"'), 0], ['the identical body', (xml) => xml, 1]]) {
  test(`a dashboard deleted and re-created under the same id with ${label}: ${publishes ? 'published and added' : 'held, neither published nor added'}`, async () => {
    const env = environment();
    const mark = env.org.since(0).length;
    await dieAtSettlement(env);
    const [create] = creates(env.org, mark);
    const id = String(create.body.formid).toLowerCase();
    await inMaker(env.org, 'DELETE', `/systemforms(${id})`);
    await inMaker(env.org, 'POST', '/systemforms', { ...create.body, formxml: edit(create.body.formxml) });
    const rerun = await env.build();
    assert.deepEqual([dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [publishes, publishes]);
    assert.deepEqual(publishes ? recorded(env) : recorded(env).held.reason, publishes ? null : 'conflict');
  });
}

// --- 4. the second condition -------------------------------------------------------------------------------------------------------------------------------

for (const [label, change] of [
  ['only `istabletenabled`', (row) => ({ istabletenabled: !row.istabletenabled })],
  ['only a hidden translation', (row) => ({ formxml: row.formxml.replace(/(<label description="Status" languagecode="1033" \/>)/, '$1<label description="Estado" languagecode="3082" />') })],
]) {
  test(`a record entry whose saved row changed in ${label}: no publish, no add, held for the maker`, async () => {
    const env = environment();
    await dieAtSettlement(env);
    const [id] = dashboardId(env.org);
    const get = JSON.parse((await env.org.request({ url: `${env.org.API}/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml,istabletenabled`, method: 'GET', headers: {} })).body);
    const patch = change(get);
    assert.notDeepEqual(patch, {}, 'the change is real');
    await inMaker(env.org, 'PATCH', `/systemforms(${id})`, patch);
    const rerun = await env.build();
    assert.deepEqual([dashboardPublishes(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 0]);
    assert.equal(recorded(env).held.reason, 'conflict');
  });
}

test('the projection: type "0" and 0 are one, an inserted empty container caption in the captions\' language reads as none, every other difference counts', () => {
  const xml = '<form><tabs><tab id="{1}" name="General" showlabel="true"><columns><column width="100%"><sections><section id="{2}" name="S" showlabel="false"><labels><label description="Status" languagecode="1033" /></labels><rows /></section></sections></column></columns></tab></tabs></form>';
  const inserted = xml.replace('showlabel="true">', 'showlabel="true"><labels><label description="" languagecode="1033" /></labels>');
  const body = { formid: '11111111-1111-4111-8111-111111111111', name: 'Ops', description: '', formxml: xml, istabletenabled: false, type: '0' };
  const digest = sentDashboardDigest(body);
  assert.deepEqual(sentDashboardDigest({ ...body, type: 0 }), digest);
  const saved = { formid: body.formid, name: 'Ops', description: null, formxml: inserted, type: 0, objecttypecode: 'none', istabletenabled: false };
  assert.equal(savedDashboardDigest(saved, { tablet: true }), digest.sha256, 'the platform\'s inserted empty tab caption is set aside');
  assert.equal(withoutInsertedContainerCaptions(inserted, '1033'), xml);
  assert.equal(sentDashboardDigest({ ...body, formxml: inserted }), null, 'a create that already sends an empty container caption is not the one measured');
  assert.equal(sentDashboardDigest({ ...body, formxml: xml.replace('<label description="Status" languagecode="1033" />', '<label description="Status" languagecode="1033" /><label description="Estado" languagecode="3082" />') }), null, 'nor one with captions in two languages');
  assert.notEqual(savedDashboardDigest({ ...saved, formxml: inserted.replace('languagecode="1033" /></labels><columns>', 'languagecode="3082" /></labels><columns>') }, { tablet: true }), digest.sha256, 'an empty caption in another language than the captions\' is not set aside');
  assert.notEqual(savedDashboardDigest({ ...saved, istabletenabled: true }, { tablet: true }), digest.sha256);
  assert.equal(savedDashboardDigest({ ...saved, istabletenabled: null }, { tablet: true }), null, 'a missing tablet flag is not false');
  assert.equal(missingSavedField({ ...saved, istabletenabled: null }, { tablet: true }), 'istabletenabled');
  assert.equal(missingSavedField({ ...saved, objecttypecode: null }, { tablet: true }), 'objecttypecode', 'a missing table is not taken for "none"');
  assert.equal(savedDashboardDigest({ ...saved, objecttypecode: null }, { tablet: true }), null);
  assert.equal(missingSavedField(saved, { tablet: true }), null);
  assert.notEqual(savedDashboardDigest({ ...saved, formxml: inserted.replace('description=""', 'description="Tab"') }, { tablet: true }), digest.sha256);
  assert.notEqual(savedDashboardDigest({ ...saved, formxml: inserted.replace('<label description="Status" languagecode="1033" />', '<label description="Status" languagecode="1033" /><label description="Estado" languagecode="3082" />') }, { tablet: true }), digest.sha256);
  assert.equal(savedDashboardDigest({ ...saved, objecttypecode: 'account' }, { tablet: true }), null, 'only a global dashboard');
  assert.equal(sentDashboardDigest({ ...body, type: 10 }), null, 'only a standard dashboard');
  assert.equal(sentDashboardDigest({ ...body, extra: 1 }), null, 'a create with a field the projection does not read gives none');
});

// --- 5. lost evidence and pacing --------------------------------------------------------------------------------------------------------------------------

// The record is read again, under its lease, the moment before a publish is dispatched — even when this run would write it unchanged
// (a retry of a publish an earlier run sent). Gone or unreadable then: no publish; and as that earlier send is still unconfirmed, the app is held.
for (const [label, spoil, says] of [['removed', (file) => fs.rmSync(file), /its publish was not sent in this run/], ['corrupted', (file) => fs.writeFileSync(file, 'not json'), /could not be read \(it is not JSON[^]*Set it aside with --authorize relinquish:dashboard-record:[0-9a-f]{64}/]]) {
  test(`a record ${label} between the settlement read and the retry of a publish sent before: no publish, and the app is withheld`, async () => {
    const env = environment();
    const fault = env.add('POST', isDashboardPublish, noEffect);
    await env.build();
    fault.lift();
    assert.equal(recorded(env).pub, 'may-have-been-applied');
    const spoiled = env.add('GET', once(isSavedSettlementRead), (req) => { spoil(recordFile(env)); return env.org.request(req); });
    const rerun = await env.build();
    spoiled.lift();
    assert.equal(dashboardPublishes(env.org, rerun.mark).length, 0, 'no record on disk at dispatch, no publish');
    assert.match(said(rerun), says);
    assert.match(said(rerun), /An earlier create or publish of it may still take effect/);
  });
}

// The read-back is paced by the caller's `publicationSettle`: its delays reach its sleep, and a read-back that first answers blank captions
// confirms on the next one.
test('a read-back that answers blank captions first confirms after the caller\'s first delay', async () => {
  const env = environment();
  const slept = [];
  let published = false;
  const firstReadBack = once(isPublishedSettlementRead);
  const publish = env.add('POST', isDashboardPublish, (req) => { published = true; return env.org.request(req); });
  const late = env.add('GET', (where) => published && firstReadBack(where), (req) => rewritten(env.org, req, blankCaptions));
  const first = okRun(await env.build({ publicationSettle: { delaysMs: [5, 7], sleep: async (ms) => { slept.push(ms); } } }), 'the build');
  [publish, late].forEach((f) => f.lift());
  assert.deepEqual(slept, [5]);
  assert.equal(dashboardPublishes(env.org, first.mark).length, 1);
  assert.equal(recorded(env), null, 'confirmed');
});

// A saved read that does not carry a field the projection needs proves nothing: no publish, no add, the entry held as `missing`.
for (const field of ['istabletenabled', 'objecttypecode']) {
  test(`a saved settlement read with no ${field}: unreadable, not drift — no publish, no add, the entry held`, async () => {
    const env = environment();
    const fault = env.add('GET', isSavedSettlementRead, (req) => rewritten(env.org, req, (body) => { delete body[field]; }));
    const first = await env.build();
    fault.lift();
    assert.deepEqual([dashboardPublishes(env.org, first.mark).length, memberships(env.org, first.mark).length], [0, 0]);
    assert.deepEqual([recorded(env).state, recorded(env).held && recorded(env).held.reason], ['created', 'missing']);
    const rerun = okRun(await env.build(), 'the next build, its reads whole again');
    assert.deepEqual([creates(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 1], 'a proof under `missing` clears it');
    assert.equal(recorded(env), null);
  });
}

// --- 6. the one create and what the transport answered it ---------------------------------------------------------------------------------------------------

// Each answer to the create, as the pin saw it at the transport — never what the client or the SDK made of it afterwards. One physical
// create per entry, whatever the client would retry: a second send of the id is refused before it leaves.
for (const [label, answer, expect] of [
  ['401 (refused before it was processed)', refused(401, '0x80072560', 'Unauthorized.'), 'refused'],
  ['429 (not processed, as far as the answer says)', refused(429, '0x80072322', 'Too many requests.'), 'unknown'],
  ['500', refused(500, '0x80040216', 'An unexpected error occurred.'), 'unknown'],
  ['a reset before it reached the service', resetConnection, 'unknown'],
  ['a bare 204 that committed nothing', noEffect, 'unknown'],
  ['412 0x80040237 (the id is someone else\'s row)', refused(412, '0x80040237', 'A record with matching key values already exists.'), 'occupied'],
]) {
  test(`a create answered ${label}: one physical create, and the record says ${expect}`, async () => {
    const env = environment();
    const fault = env.add('POST', isDashboardCreate, answer);
    const first = await env.build();
    fault.lift();
    const ids = physicalCreates(env, first.seen).map((r) => String(r.body.formid).toLowerCase());
    assert.equal(new Set(ids).size, ids.length, `no id is sent twice: ${ids}`);
    assert.deepEqual([dashboardPublishes(env.org, first.mark).length, memberships(env.org, first.mark).length, dashboardId(env.org).length], [0, 0, 0]);
    if (expect === 'refused') {
      assert.equal(recorded(env), null, 'a definite refusal committed nothing: the entry leaves');
    } else {
      assert.equal(ids.length, 1, 'one physical create');
      const e = recorded(env);
      assert.equal(expect === 'occupied' ? e.held.reason : e.state, expect);
      const rerun = await env.build();
      assert.equal(physicalCreates(env, rerun.seen).length, 0, 'held: a later build sends no create of the name');
      assert.match(said(rerun), expect === 'occupied' ? /keep:dashboard-create:.*relinquish:dashboard-create:/ : /it may still be created.*relinquish:dashboard-create:.*An earlier create or publish of it may still take effect/);
    }
  });
}

test('a create answered under another id than the one sent (a re-key): neither is used, published or added; only relinquish lifts it', async () => {
  const env = environment();
  const other = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
  const fault = env.add('POST', isDashboardCreate, async (req) => { await env.org.request(req); return { statusCode: 204, headers: { 'odata-entityid': `${env.org.origin}/api/data/v9.2/systemforms(${other})` }, body: '' }; });
  const first = await env.build();
  fault.lift();
  assert.deepEqual([dashboardPublishes(env.org, first.mark).length, memberships(env.org, first.mark).length], [0, 0]);
  assert.deepEqual([recorded(env).held.reason, recorded(env).reported], ['rekey', other]);
  const recordedId = recorded(env).id;
  assert.doesNotMatch(said(first), /keep:dashboard-create/);
  const token = keyIn(said(first), 'relinquish');
  assert.equal(decide(env, token).ok, true);
  assert.equal(decide(env, token).ok, false, 'the same key again authorizes nothing');
  const rerun = ran(await env.build(), 'the build after relinquish');
  const fresh = physicalCreates(env, rerun.seen).map((r) => String(r.body.formid).toLowerCase());
  assert.equal(fresh.length, 1, 'the name is free: one new create');
  assert.ok(!fresh.includes(other) && !fresh.includes(recordedId), 'under a new id');
});

// --- 7. killed at each cut, and a create that lands late ---------------------------------------------------------------------------------------------------

test('a full record: the create is not sent, the run says so, and nothing is added', async () => {
  const env = environment();
  const vetoes = {};
  const file = { schemaVersion: 2, environmentFingerprint: environmentFingerprint(env.org.origin), appUniqueName: APP, solutionUniqueName: SOLUTION.toLowerCase(), entries: {}, vetoes };
  for (let i = 0; JSON.stringify(file).length < BOUND - 200; i++) vetoes[`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`] = 'a'.repeat(32);
  fs.writeFileSync(recordFile(env), JSON.stringify(file));
  const first = await env.build();
  assert.deepEqual([physicalCreates(env, first.seen).length, memberships(env.org, first.mark).length], [0, 0]);
  assert.match(said(first), /The record of this build's dashboard creates is full\. The create for dashboard "Ops Overview" was not sent\./);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(recordFile(env), 'utf8')).vetoes).length, Object.keys(vetoes).length, 'nothing evicted');
});

// Killed at each step after the record entry is written; restarted before a create that never answered could land; then that create lands.
// Across every run: one physical create, one id, one dashboard, added once.
for (const [cut, method, matches, apply, late] of [
  ['the create, never applied', 'POST', isDashboardCreate, false, true],
  ['the create, applied and never answered', 'POST', isDashboardCreate, true, false],
  ['the settlement read', 'GET', isSettlementRead, false, false],
  ['the publish', 'POST', isDashboardPublish, false, false],
  ['the add', 'POST', isMembership, false, false],
]) {
  test(`killed at ${cut}: restarted, one physical create and one id across every run`, async () => {
    const env = environment();
    const { body } = await dieAt(env, method, matches, { apply });
    const rerun = await env.build();
    if (late) {
      assert.equal(physicalCreates(env, rerun.seen).length, 0, 'held: the create may still land');
      assert.match(said(rerun), /it may still be created/);
      await inMaker(env.org, 'POST', '/systemforms', body);
      okRun(await env.build(), 'the build after the late create landed');
    } else {
      okRun(rerun, 'the next build');
    }
    const ids = physicalCreates(env, 0).map((r) => String(r.body.formid).toLowerCase());
    assert.deepEqual([ids.length, dashboardId(env.org).length, memberships(env.org, 0).length], [1, 1, 1]);
    assert.equal(dashboardId(env.org)[0], ids[0]);
    assert.equal(recorded(env), null);
  });
}

// --- 8. the maker's decisions --------------------------------------------------------------------------------------------------------------------------------

test('keep: the held id is used as it is ahead of every lookup — the row absent, renamed or a same-name stranger — and never created or added again', async () => {
  const env = environment();
  // The service applied it, then the answer the build saw was "that id is taken": a row it cannot call its own.
  const dup = refused(412, '0x80040237', 'A record with matching key values already exists.');
  const fault = env.add('POST', isDashboardCreate, async (req) => { await env.org.request(req); return dup(); });
  const first = await env.build();
  fault.lift();
  const kept = recorded(env).id;
  assert.equal(recorded(env).held.reason, 'occupied');
  assert.equal(decide(env, keyIn(said(first), 'keep')).ok, true);
  assert.equal(decide(env, keyIn(said(first), 'keep')).ok, false, 'a stale key authorizes nothing');
  await inMaker(env.org, 'PATCH', `/systemforms(${kept})`, { name: 'Ops Overview (renamed)' });
  await inMaker(env.org, 'POST', '/systemforms', { formid: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a', name: BOARD, type: 0, objecttypecode: 'none', formxml: '<form />' });
  const rerun = await env.build();
  assert.deepEqual([physicalCreates(env, rerun.seen).length, memberships(env.org, rerun.mark).length], [0, 0]);
  assert.equal(rerun.value.result.created.dashboards[BOARD], kept);
  assert.equal(recorded(env).held.reason, 'kept', 'a terminal reservation');
});

test('relinquish after a create that may still land: the name is free, the id stays vetoed, and the late original is never adopted by name', async () => {
  const env = environment();
  let body;
  const fault = env.add('POST', isDashboardCreate, (req, b) => { body = b; return resetConnection(); });
  const first = await env.build();
  fault.lift();
  const given = String(body.formid).toLowerCase();
  const decided = decide(env, keyIn(said(first), 'relinquish'));
  assert.equal(decided.ok, true);
  assert.match(decided.message, /may still take effect/);
  const second = okRun(await env.build(), 'the build after relinquish');
  const fresh = second.value.result.created.dashboards[BOARD];
  assert.notEqual(fresh, given);
  await inMaker(env.org, 'POST', '/systemforms', body);
  const third = ran(await env.build(), 'the build after the original landed');
  assert.deepEqual([creates(env.org, third.mark).length, memberships(env.org, third.mark).length], [0, 0]);
  assert.ok(sent(env.org, third.mark).every((r) => r.method === 'GET' || (!JSON.stringify(r.body || {}).includes(given) && !r.where.includes(given))), 'the given-up id is never written to again');
  assert.equal(JSON.parse(fs.readFileSync(recordFile(env), 'utf8')).vetoes[given] !== undefined, true);
});

test('a declaration changed after its create: held for resume; a stale resume is refused; resume finishes the original once', async () => {
  const env = environment();
  await dieAtSettlement(env);
  const changed = () => { const s = spec(); s.dashboards[0].tiles[0].name = 'Status now'; return s; };
  const held = await env.harness.measure(() => env.harness.build(changed(), NO_WAIT));
  assert.equal(recorded(env).held.reason, 'suspended');
  assert.deepEqual([memberships(env.org, held.mark).length, dashboardPublishes(env.org, held.mark).length], [0, 0]);
  const resume = keyIn(said(held), 'resume');
  assert.equal(decide(env, resume.replace(/\/[0-9a-f]{32}$/, `/${'0'.repeat(32)}`)).ok, false, 'another generation authorizes nothing');
  assert.equal(decide(env, resume).ok, true);
  const done = await env.harness.measure(() => env.harness.build(changed(), NO_WAIT));
  ran(done, 'the resumed build');
  assert.deepEqual([memberships(env.org, done.mark).length, creates(env.org, done.mark).length], [1, 0]);
  assert.equal(recorded(env), null);
});

// --- 9. membership ------------------------------------------------------------------------------------------------------------------------------------------

test('an add the service refuses: the dashboard is kept (no delete), and the next build adds it once', async () => {
  const env = environment();
  const fault = env.add('POST', isMembership, refused(400, '0x80048542', 'The component cannot be added.'));
  const first = await env.build();
  fault.lift();
  assert.equal(sent(env.org, first.mark).filter((r) => r.method === 'DELETE').length, 0, 'never deleted');
  assert.match(said(first), /could not be added to solution 'ContosoBoards'.*It was not removed: its record is kept, and the next build checks whether it is in the solution and adds it if not/);
  const rerun = okRun(await env.build(), 'the next build');
  assert.deepEqual([creates(env.org, rerun.mark).length, memberships(env.org, rerun.mark).length], [0, 1]);
  assert.equal(recorded(env), null);
});

test('an add that committed and lost its answer: the next build asks the solution first and adds nothing twice', async () => {
  const env = environment();
  const fault = env.add('POST', isMembership, async (req) => { await env.org.request(req); return resetConnection(); });
  await env.build();
  fault.lift();
  assert.equal(recorded(env).mem, 'uncertain');
  const rerun = okRun(await env.build(), 'the next build');
  assert.deepEqual([memberships(env.org, rerun.mark).length, dashboardPublishes(env.org, rerun.mark).length], [0, 0]);
  assert.equal(recorded(env), null);
});

test('a saved dashboard edited while its publish is read back: the proof no longer holds, and it is not added', async () => {
  const env = environment();
  let published = false;
  const publish = env.add('POST', isDashboardPublish, (req) => { published = true; return env.org.request(req); });
  const edit = env.add('GET', (where) => published && isSavedSettlementRead(where), async (req) => {
    const [id] = dashboardId(env.org);
    const { saved } = await layers(env.org, id);
    await inMaker(env.org, 'PATCH', `/systemforms(${id})`, { formxml: saved.replace('description="Status"', 'description="Theirs"') });
    return env.org.request(req);
  });
  const first = await env.build();
  [publish, edit].forEach((f) => f.lift());
  assert.equal(memberships(env.org, first.mark).length, 0);
  assert.equal(recorded(env).held.reason, 'conflict');
  assert.match(said(first), /keep:dashboard-create:.*relinquish:dashboard-create:/);
});

// The window can open again after it was seen closed: a settlement that read the layers equal sends nothing, and what verify reads
// afterwards is reported as read.
test('a window seen closed at the settlement read and open again afterwards: no publish, the record entry retired', async () => {
  const env = environment({ createPublishesDashboardCaptions: true });
  let settlementReads = 0;
  const count = env.add('GET', (where) => isPublishedSettlementRead(where) && (settlementReads += 1) && false, () => null);
  const reopened = env.add('GET', (where) => settlementReads > 0 && !isSettlementRead(where) && where.startsWith('/systemforms(') && !where.includes('RetrieveUnpublished') && where.includes('formxml'), (req) => rewritten(env.org, req, blankCaptions));
  const first = await env.build();
  [count, reopened].forEach((f) => f.lift());
  ran(first, 'the build');
  assert.equal(settlementReads, 1);
  assert.equal(dashboardPublishes(env.org, first.mark).length, 0);
  assert.equal(recorded(env), null);
});

// --- the invocation, retried: what one attempt lost or decided holds for every later attempt of the same build command ---------------------------------

const { openPlainDashboardPublication } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const { openDashboardJournal } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
const TABS = '<form><tabs><tab id="{1}" name="General" showlabel="true"><columns><column width="100%"><sections><section id="{2}" name="S" showlabel="false"><labels><label description="Status" languagecode="1033" /></labels><rows /></section></sections></column></columns></tab></tabs></form>';
const declared = () => ({ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] });
const createBody = (formid) => ({ formid, name: BOARD, description: '', formxml: TABS, istabletenabled: false, type: '0' });
// A transport that gates every request through the publication barrier, and a service that is never reached: every call is counted and refused.
function attemptOf(dir, lease, { leaseOk = () => true, gates = true } = {}) {
  const calls = [];
  const dataverse = new Proxy({}, { get: (_, k) => async () => { calls.push(String(k)); throw new Error('no service in this test'); } });
  let pinned = null;
  const barrier = { gatesTransport: () => gates, pinCreate: (p) => { pinned = p; return { release() {} }; }, blockScope() {}, hold() {} };
  const pub = openPlainDashboardPublication({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: APP, solutionUniqueName: SOLUTION, barrier, dataverse, buildLease: lease, leaseOk, warn() {} });
  // The transport handing one create to the pin, as the build's would: answers whether the pin let it through.
  const send = async (formid) => { let through = null; await pub.create(declared(), formid, async () => { through = pinned.matches(createBody(formid)); }).catch(() => {}); return through; };
  return { pub, calls, send };
}

test('a name whose record write failed stays revoked for every later attempt of the same invocation, not only the attempt that failed', async () => {
  const dir = makeTempDir('dash-inv-');
  const lease = {};
  assert.equal(await attemptOf(dir, lease, { leaseOk: () => false }).send('11111111-1111-4111-8111-111111111111'), false, 'the first attempt cannot record its create, so it is not sent');
  assert.equal(await attemptOf(dir, lease).send('22222222-2222-4222-8222-222222222222'), false, 'a retry of the same invocation does not send a create for that name either');
  assert.equal(await attemptOf(dir, {}).send('33333333-3333-4333-8333-333333333333'), true, 'the next invocation may');
});

test('the one recovery decision of an entry is applied again on a retry of the same invocation, without a read or a send', async () => {
  const dir = makeTempDir('dash-dec-');
  const id = '44444444-4444-4444-8444-444444444444';
  const journal = openDashboardJournal({ workspaceDir: dir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: APP, solutionUniqueName: SOLUTION, leaseOk: () => true });
  assert.equal(journal.cas(BOARD, undefined, journal.draft(BOARD, id, sentDashboardDigest(createBody(id)), declared())).ok, true);
  const lease = {};
  const first = attemptOf(dir, lease, { gates: false });
  await first.pub.recover([declared()]);
  const decided = first.pub.outcomeFor(declared()).hold;
  assert.ok(decided, 'the first attempt, with no gated transport, holds the entry');
  const retry = attemptOf(dir, lease);
  await retry.pub.recover([declared()]);
  assert.equal(retry.pub.outcomeFor(declared()).hold, decided, 'the retry re-applies that decision');
  assert.deepEqual(retry.calls, [], 'and reads nothing to make another');
});

test('an id the record gave up is never added on the older record\'s word, though a row by that name and type has it', async () => {
  const env = environment();
  const X = '0f0f0f0f-1111-4111-8111-00000000000f';
  const file = { schemaVersion: 2, environmentFingerprint: environmentFingerprint(env.org.origin), appUniqueName: APP, solutionUniqueName: SOLUTION.toLowerCase(), entries: {}, vetoes: { [X]: 'a'.repeat(32) } };
  fs.writeFileSync(recordFile(env), JSON.stringify(file));
  const older = path.join(env.harness.workspaceDir, `dashboard-creation.${sha256(JSON.stringify([environmentFingerprint(env.org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
  fs.writeFileSync(older, `${JSON.stringify({ schemaVersion: 1, environmentFingerprint: environmentFingerprint(env.org.origin), appUniqueName: APP, solutionUniqueName: SOLUTION.toLowerCase(), dashboards: { [BOARD]: { id: X } } })}\n`);
  await inMaker(env.org, 'POST', '/systemforms', { formid: X, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const run = await env.build();
  assert.deepEqual(memberships(env.org, run.mark).filter((r) => String(r.body.ComponentId).toLowerCase() === X), [], 'the given-up id is not added');
});

// An older record naming another create of the same name (an earlier release's, which may still land) beside this build's own entry: the
// entry settles, and the older id becomes the name's hold instead of being cleared unguarded.
test('an older record naming another id beside a settling entry: that id becomes a hold — when it lands late, nothing is created or added by name', async () => {
  const env = environment();
  const X = '0c0c0c0c-1111-4111-8111-00000000000c';
  await dieAtSettlement(env);
  const B = recorded(env).id;
  const older = path.join(env.harness.workspaceDir, `dashboard-creation.${sha256(JSON.stringify([environmentFingerprint(env.org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
  fs.writeFileSync(older, `${JSON.stringify({ schemaVersion: 1, environmentFingerprint: environmentFingerprint(env.org.origin), appUniqueName: APP, solutionUniqueName: SOLUTION.toLowerCase(), dashboards: { [BOARD]: { id: X } } })}\n`);
  const settles = okRun(await env.build(), 'the build that settles the entry');
  assert.equal(memberships(env.org, settles.mark).filter((r) => String(r.body.ComponentId).toLowerCase() === B).length, 1, 'the entry settles');
  assert.equal(recorded(env).id, X, 'the older id is held, not cleared unguarded');
  await inMaker(env.org, 'POST', '/systemforms', { formid: X, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const late = await env.build();
  assert.ok(late.error, 'the build holds on the late original');
  assert.match(late.error.message, new RegExp(`recorded a create of it as ${X}.*a dashboard has that id, but nothing proves it is the one that create made`));
  assert.deepEqual([physicalCreates(env, late.seen).length, memberships(env.org, late.mark).length, dashboardPublishes(env.org, late.mark).length], [0, 0, 0]);
});