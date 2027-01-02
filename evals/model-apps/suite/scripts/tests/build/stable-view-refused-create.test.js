'use strict'; // @test area=build layer=entry kind=behaviour
// A declared view with a stable create identity whose create Dataverse's service protection limits refused did not start. Each such
// refusal is a complete 429 carrying one of three codes (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits):
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// Every physical send of the create that got one is noted as not started on the attempt's own window, so the store proves the whole
// attempt unsent; the build stops with one definite line, and an unchanged later build sends the same create at the same id, once.
// Each build is an OS process of its own (helpers/ordinary-view-processes.js), on either route after either, sharing only the app
// folder on disk and the organisation this process holds.
const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const org = require('../helpers/route-oracle-org.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { inProcess } = require('../helpers/ordinary-view-processes.js');
const { RESUME_ARGV, bindingStore, PROJECT } = require('../helpers/engine-entry-route.js');

const ROUTES = ['engine', 'today'];
const PAIRS = [['engine', 'today'], ['today', 'engine'], ['engine', 'engine'], ['today', 'today']];
const KEY = 'contoso_project/Open Projects';
const spec = (columns = ['contoso_name', 'contoso_status']) => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
  views: [{ entity: 'contoso_project', name: 'Open Projects', reconcile: 'declared', columns }] });
const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const refusal = (code, after) => json(429, { error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }, { 'retry-after': after });
// Six refusals, each code in either case, each wait taken: the transport's six sends all refused. Or one whose wait the run declines.
// The wait asked must be positive: a typed SDK's write is sent again only after a service protection refusal that asked for one
// (engine/transport/answer-evidence.js refusedUnstarted), so a '0' would end the run at the first refusal.
const SIX = [refusal('0x80072322', '1'), refusal('0x80072321', '1'), refusal('0X80072326', '1'), refusal('0x80072322', '1'), refusal('0x80072321', '1'), refusal('0x80072326', '1')];
const LONG = [refusal('0x80072322', '3600')];
const isCreate = (req) => req.method === 'POST' && /\/savedqueries(\?|$)/.test(req.url);
const creates = (wire) => wire.filter(isCreate);

// The organisation's answers, the view creates answered by `refusals` in order and then by the organisation itself. `before(req)` sees
// each request first (a test's edit at a chosen moment).
function refusing(refusals = [], before = null) {
  let n = 0;
  return async (req) => {
    if (before) await before(req);
    return isCreate(req) && n < refusals.length ? refusals[n++] : null;
  };
}
const build = (route, { app, folder, orgOf, answer }) => inProcess({ kind: 'build', route, spec: app, folder, argv: RESUME_ARGV, clock: 'virtual' }, { orgOf, answer: answer || refusing() });
const viewsOn = async (orgOf) => JSON.parse((await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name`, headers: {} })).body).value.filter((r) => r.name === 'Open Projects');
const attempt = (folder) => (bindingStore(folder).attempts || [])[0];
const DEFINITE = (id) => `view-create-rate-limited — Dataverse rate-limited the create of view '${KEY}' (HTTP 429); no attempt created the row at ${id}. Wait before running the build again.`;

// The maker's workspace copy of view `id` and the SDK's own record of it: the copy's bytes, its manifest entry, and every metadata file
// that names it.
function localState(folder, id) {
  const dir = folder.workspaceDir;
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p).toString('base64') : null);
  const manifest = fs.existsSync(path.join(dir, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) : { artifacts: [] };
  const meta = {};
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.includes(id)) meta[path.relative(dir, p)] = read(p); } };
  walk(path.join(dir, '.metadata'));
  return { copy: read(path.join(dir, 'views', `${id}.json`)), entry: manifest.artifacts.filter((a) => a.id === id), meta };
}

// The waits a build took, on its virtual clock (helpers/virtual-clock.js): before each re-send of a refused create, the transport's
// backoff for that attempt — 1, 2, 4, 8 and 8 s, each plus up to a quarter of jitter (engine/transport/http-client.js
// throttleBackoffMs), and never less than the 1 s the refusal's Retry-After asks — and no other wait of half a second or more.
const BACKOFF = [1000, 2000, 4000, 8000, 8000];
function assertBackoff(waits, resends, at) {
  assert.strictEqual(waits.length, resends, `${at}: one wait before each re-send, and no other: ${JSON.stringify(waits)}`);
  waits.forEach((ms, i) => assert.ok(ms >= Math.max(BACKOFF[i], 1000) && ms < BACKOFF[i] * 1.25, `${at}: wait ${i + 1} of ${ms} ms is not the backoff of ${BACKOFF[i]} ms`));
}

// `notes` gets the attempt's not-started count as each create is sent: the refused sends noted before it, on its own window.
async function refused(route, refusals = SIX, notes = []) {
  const app = spec();
  const folder = appFolder(app);
  const orgOf = org.makeOrg();
  const run = await build(route, { app, folder, orgOf, answer: refusing(refusals, (req) => { if (isCreate(req)) notes.push(attempt(folder).sendWindow.notStarted); }) });
  const sent = creates(run.wire);
  assertBackoff(run.waits, Math.max(0, sent.length - 1), route);
  return { app, folder, orgOf, run, sent, id: sent.length ? JSON.parse(sent[0].body).savedqueryid : null };
}

// Every build here waits out the transport's backoff (assertBackoff) on a virtual clock: each wait is taken, in order and for its
// whole length on the build's clock, but the idle real time is skipped — a refused build once took about half a minute of sleeping.
// The tests share nothing but this process (each has its own app folder and organisation, and each build is an OS process of its own),
// so they still run three at a time rather than one after another.
describe('a refused declared view create', { concurrency: 3 }, () => {
  for (const [name, refusals] of [['six refused sends', SIX], ['one refused send whose wait the run declines', LONG]]) {
    test(`a declared view create refused by the service protection limits (${name}) stops on either route with one definite line: every send noted as not started, the draft and attempt kept, no manual steps`, async () => {
      for (const route of ROUTES) {
        const notes = [];
        const { folder, orgOf, run, sent, id } = await refused(route, refusals, notes);
        assert.strictEqual(run.exit, 1, `${route}: the build stops`);
        assert.strictEqual(sent.length, refusals.length, `${route}: every send refused`);
        assert.deepStrictEqual(notes, refusals.map((_, i) => i), `${route}: each refused send noted before the next`);
        assert.strictEqual(new Set(sent.map((w) => w.body)).size, 1, `${route}: the same body each time`);
        assert.ok(run.stderr.includes(DEFINITE(id)), `${route}: ${run.stderr.slice(-2500)}`);
        assert.doesNotMatch(run.stderr, /create-local-draft-kept|view-write-unknown|may still have reached|Follow the steps above|--authorize|deleteArtifact|retries exhausted/, `${route}: nothing contradicts it: ${run.stderr.slice(-2500)}`);
        // The table's publish stays withheld for the pending create, said as a change still pending, never as one that ended after saving.
        assert.match(run.stderr, /table contoso_project was not published because managed view 'contoso_project\/Open Projects' still has an unfinished change/, `${route}: ${run.stderr.slice(-2500)}`);
        assert.doesNotMatch(run.stderr, /unknown|is being saved/, `${route}: nothing beside the refusal says it may have run: ${run.stderr.slice(-2500)}`);
        const a = attempt(folder);
        assert.deepStrictEqual([a.family, a.key, a.phase, a.root.id, a.sendWindow.possible, a.sendWindow.notStarted], ['view', KEY, 'sending', id, 0, refusals.length], `${route}: ${JSON.stringify(a.sendWindow)}`);
        assert.notStrictEqual(localState(folder, id).copy, null, `${route}: the local draft is kept`);
        assert.deepStrictEqual(await viewsOn(orgOf), [], `${route}: no view was created`);
      }
    });
  }

  for (const [first, second] of PAIRS) {
    test(`an unchanged build after a refused declared view create sends it again with no approval, ${first} → ${second}: one create at the same id and body, under the same attempt in a new epoch; the build after it sends no create`, async () => {
      const at = `${first} → ${second}`;
      const notes = [];
      const { app, folder, orgOf, sent, id } = await refused(first, SIX, notes);
      assert.deepStrictEqual(notes, [0, 1, 2, 3, 4, 5], `${at}: six refused sends, six notes`);
      const before = attempt(folder);
      const kept = localState(folder, id);
      const seen = [];
      const rerun = await build(second, { app, folder, orgOf, answer: refusing([], (req) => { if (isCreate(req)) seen.push(attempt(folder)); }) });
      assert.strictEqual(rerun.exit, 0, `${at}: ${rerun.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(rerun.wire).map((w) => w.body), [sent[0].body], `${at}: one create, the same body at the same id`);
      assert.deepStrictEqual(seen.map((a) => [a.token, a.sendWindow.epoch]), [[before.token, before.sendWindow.epoch + 1]], `${at}: the same attempt, in a new epoch`);
      assert.deepStrictEqual(bindingStore(folder).attempts, [], `${at}: nothing is owed`);
      const g = bindingStore(folder).groups.find((x) => x.family === 'view');
      assert.deepStrictEqual([g.root.id, g.records[0].origin], [id, 'created'], `${at}: bound as created`);
      assert.deepStrictEqual((await viewsOn(orgOf)).map((v) => v.savedqueryid), [id], `${at}: one view, at the reserved id`);
      assert.notDeepStrictEqual(kept.copy, null, `${at}: the draft was there before the rerun`);
      const after = await build(first, { app, folder, orgOf });
      assert.strictEqual(after.exit, 0, `${at}: the build after: ${after.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(after.wire), [], `${at}: the build after sends no create`);
    });
  }

  test('a declared view create the service protection limits refused once and then accepted completes in the same build on either route: one row, nothing owed, no retry advice; a healthy one notes nothing', async () => {
    for (const route of ROUTES) {
      const healthy = [];
      const fine = await refused(route, [], healthy);
      assert.deepStrictEqual([fine.run.exit, fine.sent.length, healthy], [0, 1, [0]], `${route}: a healthy create: ${fine.run.stderr.slice(-2500)}`);
      const notes = [];
      const { folder, orgOf, run, sent, id } = await refused(route, [refusal('0x80072322', '1')], notes);
      assert.deepStrictEqual(notes, [0, 1], `${route}: the refused send noted not started before the re-send`);
      assert.strictEqual(run.exit, 0, `${route}: ${run.stderr.slice(-2500)}`);
      assert.strictEqual(sent.length, 2, `${route}: the refused create and its one re-send`);
      assert.strictEqual(sent[1].body, sent[0].body, `${route}: the same bytes`);
      assert.doesNotMatch(run.stderr, /view-create-rate-limited|Wait before running the build again/, `${route}: no retry advice`);
      assert.deepStrictEqual(bindingStore(folder).attempts, [], `${route}: nothing is owed`);
      assert.deepStrictEqual((await viewsOn(orgOf)).map((v) => v.savedqueryid), [id], `${route}: one view`);
    }
  });

  // What a rerun meets in the folder or the organisation after a refused create, and what it must say instead of sending it again.
  const companion = (folder) => fs.readdirSync(folder.workspaceDir).filter((n) => /^stable-view-refused\.[0-9a-f]{64}\.json$/.test(n)).map((n) => path.join(folder.workspaceDir, n));
  // The maker SDK's local discard of view `id`'s copy (deleteArtifact), which removes nothing on the service: a step the stops name.
  async function discardCopy(folder, orgOf, id) {
    const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
    const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(folder.workspaceDir), instanceUrl: org.ENVIRONMENT,
      httpClient: createAzHttpClient(org.ENVIRONMENT, { getToken: () => 'x'.repeat(40), request: (req) => orgOf.request(req), sleep: async () => {} }), languageCode: 1033 });
    await sdk.deleteArtifact('view', id);
  }
  const AFTER = {
    'a changed declaration': { app: () => spec(['contoso_name']), not: /Do what the message above says/,
      says: /create-completion-required — view contoso_project\/Open Projects was declared differently since its change was prepared; it is not sent\. To go on: 1\. keep your edit of its declaration somewhere apart; 2\. put the declaration back exactly as it was when its create was rate-limited;.*Follow the steps above/ },
    'an edited draft': { edit: (folder, id) => { const p = path.join(folder.workspaceDir, 'views', `${id}.json`); const d = JSON.parse(fs.readFileSync(p, 'utf8')); d.description = 'edited by the maker'; fs.writeFileSync(p, JSON.stringify(d)); }, not: /Do what the message above says/,
      says: /create-completion-required — view contoso_project\/Open Projects: the local draft at .* is not the one whose create Dataverse rate-limited \(it was changed or removed\); nothing was sent\. To go on: 1\. .* 2\. discard only the local copy of this view .* 3\. remove the file .*stable-view-refused\.[0-9a-f]{64}\.json.* 4\. run the build again, .*Follow the steps above/ },
    'a corrupt record of the refusal': { edit: (folder) => fs.writeFileSync(companion(folder)[0], '{"schemaVersion":1}'), not: /cannot be read|Do what the message above says/,
      says: /create-completion-required — the local copy of the view .* holds a local create the server never acknowledged.* The file .*stable-view-refused\.[0-9a-f]{64}\.json records this view's rate-limited create, but this build cannot read it \(.*is not a refused view create record this build can read\); these steps do not need it, and you may remove it.*Follow the steps above/ },
    'a record of the refusal for another epoch': { edit: (folder) => { const p = companion(folder)[0]; const r = JSON.parse(fs.readFileSync(p, 'utf8')); fs.writeFileSync(p, JSON.stringify({ ...r, epoch: r.epoch + 1 })); }, says: /create-completion-required — the local copy of the view .* holds a local create the server never acknowledged/ },
    'a record of the refusal for another declaration': { edit: (folder) => { const p = companion(folder)[0]; const r = JSON.parse(fs.readFileSync(p, 'utf8')); fs.writeFileSync(p, JSON.stringify({ ...r, declarationSha256: 'f'.repeat(64) })); }, says: /create-completion-required — the local copy of the view .* holds a local create the server never acknowledged/ },
    'a missing record of the refusal': { edit: (folder) => fs.unlinkSync(companion(folder)[0]), says: /create-completion-required — the local copy of the view .* holds a local create the server never acknowledged/ },
    'a row another writer made at its id': { occupy: true, says: /create-completion-required — declared view "contoso_project\/Open Projects": .* in Dataverse, but not as it was sent\. What differs: .*the name, now "Someone else".*Nothing was written/s },
    'a row at its id in the saved layer alone': { layer: /\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?/, says: /in Dataverse, but not as it was sent\. What differs: .*the name, now "Someone else".*Nothing was written/s },
    'a row at its id in the published layer alone': { layer: /\/savedqueries\([^)]*\)\?/, says: /a row now exists at .*; nothing was sent, changed or bound/ },
    'a read of its id that answers nothing usable': { unread: true, says: /whether it is there could not be read now \(HTTP 404\)\. Run the same command again\. Nothing was written/ },
  };
  // The organisation here does not layer views, so a row in one layer alone is answered at that layer's read of the id.
  const atLayer = (layer, id) => async (req) => (req.method === 'GET' && req.url.includes(`/savedqueries(${id})`) && layer.test(req.url)
    ? json(200, { savedqueryid: id, name: 'Someone else', returnedtypecode: 'contoso_project', querytype: 0 }) : null);
  // A read of the id answered 404 with no Dataverse code (an intermediary's): it proves neither absence nor a row.
  const unreadable = (id) => async (req) => (req.method === 'GET' && req.url.includes(`/savedqueries(${id})`) ? { statusCode: 404, headers: {}, body: '' } : null);
  for (const route of ROUTES) {
    for (const [name, c] of Object.entries(AFTER)) {
      test(`a rerun after a refused declared view create sends nothing on the ${route} route after ${name}: it says which, and keeps the draft and the attempt`, async () => {
        const at = `${route}, ${name}`;
        const { app, folder, orgOf, id } = await refused(route);
        assert.strictEqual(companion(folder).length, 1, `${at}: the refusal is recorded`);
        if (c.edit) c.edit(folder, id);
        if (c.occupy) await orgOf.request({ method: 'POST', url: `${orgOf.origin}/api/data/v9.0/savedqueries`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ savedqueryid: id, name: 'Someone else', description: null, fetchxml: '<fetch><entity name="contoso_project"/></fetch>', layoutxml: '<grid/>', returnedtypecode: 'contoso_project', querytype: 0, isdefault: false, statecode: 0 }) });
        const kept = localState(folder, id);
        const before = attempt(folder);
        const answer = c.layer ? atLayer(c.layer, id) : c.unread ? unreadable(id) : undefined;
        const rerun = await build(route, { app: c.app ? c.app() : app, folder, orgOf, ...(answer ? { answer } : {}) });
        assert.strictEqual(rerun.exit, 1, `${at}: the rerun stops: ${rerun.stderr.slice(-2500)}`);
        assert.match(rerun.stderr, c.says, `${at}: ${rerun.stderr.slice(-2500)}`);
        if (c.not) assert.doesNotMatch(rerun.stderr, c.not, `${at}: ${rerun.stderr.slice(-2500)}`);
        assert.deepStrictEqual(rerun.wire.filter((w) => w.method !== 'GET' && /savedquer/.test(w.url)), [], `${at}: no view write`);
        assert.deepStrictEqual(localState(folder, id), kept, `${at}: the draft and its metadata kept`);
        assert.deepStrictEqual([attempt(folder).token, attempt(folder).sendWindow.epoch >= before.sendWindow.epoch], [before.token, true], `${at}: the attempt kept`);
      });
    }
  }

  // The edited-copy stop's steps, followed as written: the edit kept apart, the local copy discarded, the record of the refusal removed;
  // the next unchanged build makes the draft again from the declaration and sends the refused create once at its reserved id.
  test('a rerun after a refused declared view create whose draft was edited gives steps on either route that, followed, end in one create at the reserved id', async () => {
    for (const route of ROUTES) {
      const { app, folder, orgOf, id } = await refused(route);
      const record = companion(folder)[0];
      AFTER['an edited draft'].edit(folder, id);
      const rerun = await build(route, { app, folder, orgOf });
      assert.deepStrictEqual([rerun.exit, creates(rerun.wire)], [1, []], `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.ok(rerun.stderr.includes(`3. remove the file ${record}`), `${route}: the record named: ${rerun.stderr.slice(-2500)}`);
      assert.ok(rerun.stderr.includes(`sends that create once at ${id}`), `${route}: ${rerun.stderr.slice(-2500)}`);
      await discardCopy(folder, orgOf, id);
      fs.unlinkSync(record);
      const next = await build(route, { app, folder, orgOf });
      assert.strictEqual(next.exit, 0, `${route}: the build goes on: ${next.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(next.wire).map((w) => JSON.parse(w.body).savedqueryid), [id], `${route}: one create, at the reserved id`);
      assert.deepStrictEqual([(await viewsOn(orgOf)).map((v) => v.savedqueryid), bindingStore(folder).attempts], [[id], []], `${route}: one view, nothing owed`);
    }
  });

  // Views of the same name made at other ids after the refusal (by hand, say): the rerun reads the reserved id absent, the planner finds
  // them by name, and nothing is sent. The stop names them and gives the way on, adopting approved or not; once they are gone, the next
  // unchanged build sends the refused create once at the reserved id. The organisation answers a lookup by name from its rows.
  const NAMESAKES = {
    'a view': [['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'], (others, id) => `a view with this name now exists on its table at ${others[0]}, which this build did not create; nothing was sent. To go on: 1. rename or delete the view at ${others[0]}; 2. run the build again, which sends the rate-limited create once at ${id}`],
    'two views': [['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'], (others, id) => `several views with this name now exist on its table at ${others.join(', ')}, none of which this build created; nothing was sent. To go on: 1. rename or delete those views; 2. run the build again, which sends the rate-limited create once at ${id}`],
  };
  for (const [name, [others, says]] of Object.entries(NAMESAKES)) {
    test(`a rerun after a refused declared view create meets ${name} of the same name at other ids on either route: it names them, sends nothing, offers no approval, and goes on once they are removed`, async () => {
      for (const route of ROUTES) {
        const { app, folder, orgOf, id } = await refused(route);
        for (const other of others) await orgOf.request({ method: 'POST', url: `${orgOf.origin}/api/data/v9.0/savedqueries`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ savedqueryid: other, name: 'Open Projects', returnedtypecode: 'contoso_project', querytype: 0 }) });
        const byName = async (req) => (req.method === 'GET' && /\/savedqueries\?.*name eq 'Open Projects'/.test(decodeURIComponent(req.url)) ? json(200, { value: (await viewsOn(orgOf)).map((v) => ({ savedqueryid: v.savedqueryid })) }) : null);
        const kept = localState(folder, id);
        for (const argv of [RESUME_ARGV, [...RESUME_ARGV, '--authorize', `adopt:view:${KEY}`]]) {
          const at = `${route}${argv.length > RESUME_ARGV.length ? ', adoption approved' : ''}`;
          const rerun = await inProcess({ kind: 'build', route, spec: app, folder, argv, clock: 'virtual' }, { orgOf, answer: byName });
          assert.strictEqual(rerun.exit, 1, `${at}: ${rerun.stderr.slice(-2500)}`);
          assert.ok(rerun.stderr.includes(`create-completion-required — view ${KEY}: ${says(others, id)}`), `${at}: ${rerun.stderr.slice(-2500)}`);
          assert.match(rerun.stderr, /Follow the steps above/, `${at}`);
          assert.doesNotMatch(rerun.stderr, /declared differently|--authorize|approve with/, `${at}: ${rerun.stderr.slice(-2500)}`);
          assert.deepStrictEqual(rerun.wire.filter((w) => w.method !== 'GET' && /savedquer/.test(w.url)), [], `${at}: no view write`);
          assert.deepStrictEqual(localState(folder, id), kept, `${at}: the draft kept`);
        }
        for (const other of others) await orgOf.request({ method: 'DELETE', url: `${orgOf.origin}/api/data/v9.0/savedqueries(${other})`, headers: {} });
        const next = await inProcess({ kind: 'build', route, spec: app, folder, argv: RESUME_ARGV, clock: 'virtual' }, { orgOf, answer: byName });
        assert.strictEqual(next.exit, 0, `${route}: the build goes on: ${next.stderr.slice(-2500)}`);
        assert.deepStrictEqual(creates(next.wire).map((w) => JSON.parse(w.body).savedqueryid), [id], `${route}: one create, at the reserved id`);
        assert.deepStrictEqual([(await viewsOn(orgOf)).map((v) => v.savedqueryid), bindingStore(folder).attempts], [[id], []], `${route}: one view, nothing owed`);
      }
    });
  }

  // An answer that proves nothing of the create (a bare, other-coded or cut 429, a gateway's 503) is never sent again in the run and
  // never read as a refusal: the attempt stays possibly sent, nothing is recorded, and the stop is today's kept-draft advice.
  test('a declared view create whose answer does not prove it refused stops on either route with the kept-draft advice, never the definite line', async () => {
    const ANSWERS = { 'a bare 429': { statusCode: 429, headers: { 'retry-after': '0' }, body: '' }, 'an other-coded 429': json(429, { error: { code: '0x80040216', message: 'busy' } }, { 'retry-after': '0' }),
      'a cut 429': { statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }, body: '{"error":{"code":"0x80072322","mess' }, 'a gateway 503': { statusCode: 503, headers: { 'retry-after': '0' }, body: '' } };
    for (const route of ROUTES) {
      for (const [name, answer] of Object.entries(ANSWERS)) {
        const at = `${route}, ${name}`;
        const { folder, run, sent, id } = await refused(route, [answer, ...SIX]);
        assert.deepStrictEqual([run.exit, sent.length], [1, 1], `${at}: one send, then the stop: ${run.stderr.slice(-2500)}`);
        assert.match(run.stderr, /create-local-draft-kept/, `${at}: ${run.stderr.slice(-2500)}`);
        assert.doesNotMatch(run.stderr, /view-create-rate-limited|no attempt created the row/i, `${at}: ${run.stderr.slice(-2500)}`);
        assert.deepStrictEqual([attempt(folder).sendWindow.possible, companion(folder)], [1, []], `${at}: possibly sent, nothing recorded`);
        assert.notStrictEqual(localState(folder, id).copy, null, `${at}: the draft kept`);
      }
    }
  });

  // Two declared views built side by side, the service protection limits refusing every send of one or of both. Each refusal is noted on the
  // window of the view it refused, never on its sibling's: the engine's views each count only their own lineage's sends, so its refusal is
  // proved. (The old build route, which built a table's views at once and counted every write on every open window, is gone, and with it
  // this test's second leg: it ran only on the engine once the old route's test seam was removed.)
  test('a refused declared view create beside another credits only its own attempt on the engine route: a healthy sibling is created, a refused one keeps its own notes', async () => {
    const app = org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT], views: [
      { entity: 'contoso_project', name: 'All Projects', reconcile: 'declared', columns: ['contoso_name'] },
      { entity: 'contoso_project', name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] }] });
    const route = 'engine';
    {
      for (const both of [false, true]) {
        const at = `${route}, ${both ? 'both refused' : 'one refused'}`;
        const folder = appFolder(app);
        const orgOf = org.makeOrg();
        const left = { 'Open Projects': [...SIX], 'All Projects': both ? [...SIX] : [] };
        const run = await build(route, { app, folder, orgOf, answer: async (req) => {
          const name = isCreate(req) ? JSON.parse(req.body).name : null;
          return name && left[name].length ? left[name].shift() : null;
        } });
        const sent = creates(run.wire).map((w) => JSON.parse(w.body));
        const sends = (name) => sent.filter((b) => b.name === name);
        const store = bindingStore(folder);
        assert.strictEqual(run.exit, 1, `${at}: ${run.stderr.slice(-2500)}`);
        // Each view's re-sends waited its own backoff; the two ladders interleave, so only their number is pinned.
        assert.strictEqual(run.waits.length, ['Open Projects', 'All Projects'].reduce((s, name) => s + Math.max(0, sends(name).length - 1), 0), `${at}: ${JSON.stringify(run.waits)}`);
        assert.deepStrictEqual(store.attempts.map((a) => [a.key, a.sendWindow.notStarted]).sort(), store.attempts.map((a) => [a.key, sends(a.key.split('/')[1]).length]).sort(), `${at}: each attempt holds its own refusals' notes only`);
        if (both) continue;
        const id = sends('Open Projects')[0].savedqueryid;
        assert.deepStrictEqual([sends('Open Projects').length, sends('All Projects').length, store.attempts.map((a) => a.key)], [6, 1, [KEY]], `${at}: ${run.stderr.slice(-2500)}`);
        assert.ok(store.groups.some((g) => g.family === 'view' && g.key === 'contoso_project/All Projects' && g.records[0].origin === 'created'), `${at}: the sibling bound as created`);
        assert.deepStrictEqual([run.stderr.includes(DEFINITE(id)), store.attempts[0].sendWindow.possible, companion(folder).length], [true, 0, 1], `${at}: proved: ${run.stderr.slice(-2500)}`);
        // Proved, the stop never also says that the create may have reached the server.
        const said = `${run.stderr}\n${run.log}`;
        assert.doesNotMatch(said, /may still have reached the server/, `${at}: ${said.slice(-2500)}`);
      }
    }
  });

  // The draft of a new view is pinned to the request it makes, and then pushed; both read its table. The transport sends a read whose answer was lost again (six
  // sends, about half a minute). Where it is lost each time, or one of the two is answered with an error, the create stops before it was sent, and nothing but the
  // store's own count says so.
  const TABLE_READ = /EntityDefinitions\(LogicalName='contoso_project'\)\?\$select=ObjectTypeCode/;
  const BROKEN = {
    'a read whose answer is always lost': (from) => (from === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' }),
    'one read answered with an error': (from, n) => (n === 1 ? { statusCode: 404, headers: {}, body: '' } : null),
  };
  async function unsent(route, broken = BROKEN['a read whose answer is always lost']) {
    const app = spec();
    const folder = appFolder(app);
    const orgOf = org.makeOrg();
    let reads = 0;
    const run = await build(route, { app, folder, orgOf, answer: async (req, text, from) => (req.method === 'GET' && TABLE_READ.test(decodeURIComponent(req.url)) ? broken(from, reads += 1) : null) });
    assert.deepStrictEqual([run.exit, creates(run.wire)], [1, []], `${route}: ${run.stderr.slice(-2500)}`);
    const a = attempt(folder);
    assert.deepStrictEqual([a.phase, a.sendWindow.possible, a.sendWindow.notStarted, companion(folder)], ['sending', 0, 0, []], `${route}: nothing was sent, and nothing else says so`);
    assert.match(run.stderr, /(?:it wrote nothing \(Transport failure .*socket hang up|stopped before it was sent \(HTTP 409 .*)\); create-local-draft-kept — nothing of the create of the view \S+ was sent, and its local draft was kept\. Run the same command again/, `${route}: ${run.stderr.slice(-2500)}`);
    assert.doesNotMatch(run.stderr, /may still have reached|The row may exist|deleteArtifact|discard only the local copy/, `${route}: ${run.stderr.slice(-2500)}`);
    return { app, folder, orgOf, id: a.root.id, copy: path.join(folder.workspaceDir, 'views', `${a.root.id}.json`) };
  }

  for (const [n, [first, second]] of PAIRS.entries()) {
    const broken = Object.keys(BROKEN)[n % 2];
    test(`a declared view create that stopped before it was sent (${broken}) is made by the unchanged build after it, ${first} → ${second}: once, at the same id, and nothing is owed`, async () => {
      const at = `${first} → ${second}`;
      const { app, folder, orgOf, id } = await unsent(first, BROKEN[broken]);
      const rerun = await build(second, { app, folder, orgOf });
      assert.strictEqual(rerun.exit, 0, `${at}: ${rerun.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(rerun.wire).map((w) => JSON.parse(w.body).savedqueryid), [id], `${at}: one create, at the reserved id`);
      assert.deepStrictEqual([(await viewsOn(orgOf)).map((v) => v.savedqueryid), bindingStore(folder).attempts], [[id], []], `${at}: one view, nothing owed`);
      const after = await build(second, { app, folder, orgOf });
      assert.deepStrictEqual([after.exit, creates(after.wire)], [0, []], `${at}: ${after.stderr.slice(-2500)}`);
    });
  }

  test('a declared view create that stopped before it was sent stays unsent when its draft or its declaration was changed since, or its reads do not answer', async () => {
    for (const route of ROUTES) {
      const { app, folder, orgOf, id, copy } = await unsent(route);
      const draft = fs.readFileSync(copy);
      const edited = JSON.parse(draft);
      edited.description = 'edited by the maker';
      const other = spec(['contoso_name']);
      for (const [what, change, expected, says] of [
        ['an edited draft', () => { fs.writeFileSync(copy, JSON.stringify(edited)); return { app }; }, JSON.stringify(edited), /holds a local create the server never acknowledged.*discard only the local copy/],
        ['another declaration', () => { fs.writeFileSync(folder.specPath, JSON.stringify(other)); return { app: other }; }, draft.toString(), /create-completion-required/],
        ['a read that does not answer', () => ({ app, answer: async (req) => (req.method === 'GET' && req.url.includes(`savedqueries(${id})`) ? { statusCode: 503, headers: {}, body: '' } : null) }), draft.toString(), /nothing was sent.*run the same command again/i],
      ]) {
        const { app: now, answer } = change();
        const rerun = await build(route, { app: now, folder, orgOf, answer: answer || refusing() });
        assert.deepStrictEqual([rerun.exit, creates(rerun.wire), fs.readFileSync(copy, 'utf8')], [1, [], expected], `${route}, ${what}: ${rerun.stderr.slice(-2500)}`);
        assert.match(rerun.stderr, says, `${route}, ${what}: ${rerun.stderr.slice(-2500)}`);
        fs.writeFileSync(copy, draft);
        fs.writeFileSync(folder.specPath, JSON.stringify(app));
      }
      assert.deepStrictEqual([(await build(route, { app, folder, orgOf })).exit, (await viewsOn(orgOf)).length], [0, 1], `${route}: with both as they were the build makes it`);
    }
  });

  // The draft is read again right before its push: an edit made after the rerun's checks (here while it reads the id absent) is never sent,
  // and never overwritten by a new draft (the engine's lease replaces the create port, so the kept draft rides beside it: sdk-build.js keptDraft).
  test('a rerun after a refused declared view create sends nothing on either route when the draft is edited after its checks: the edit is kept', async () => {
    for (const route of ROUTES) {
      const { app, folder, orgOf, id } = await refused(route);
      const p = path.join(folder.workspaceDir, 'views', `${id}.json`);
      let edited = null;
      const edit = (req) => { if (edited === null && req.method === 'GET' && req.url.includes(`savedqueries(${id})?`)) { const d = JSON.parse(fs.readFileSync(p, 'utf8')); d.description = 'edited by the maker'; fs.writeFileSync(p, JSON.stringify(d)); edited = fs.readFileSync(p); } };
      const rerun = await build(route, { app, folder, orgOf, answer: refusing([], edit) });
      assert.notStrictEqual(edited, null, `${route}: the absence read happened`);
      assert.strictEqual(rerun.exit, 1, `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(rerun.wire), [], `${route}: nothing sent`);
      assert.match(rerun.stderr, /view-create-refused — this attempt did not create the view; it wrote nothing; create-local-draft-kept/, `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.deepStrictEqual(fs.readFileSync(p), edited, `${route}: the edit kept`);
      assert.deepStrictEqual(await viewsOn(orgOf), [], `${route}: no view`);
    }
  });

  // A refusal the workspace cannot record (here a folder already where its record goes) is said with the kept draft's remedy, never as the
  // definite line and never as a create that may have reached the server. The next build, unable to read that record, sends nothing and
  // gives the kept draft's steps, naming the record the maker may remove; once the local copy is discarded (step 3), the build goes on.
  test('a refused declared view create whose refusal cannot be recorded stops on either route without the definite line; the rerun sends nothing and gives the steps, after which the build goes on', async () => {
    const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
    for (const route of ROUTES) {
      const app = spec();
      const folder = appFolder(app);
      const orgOf = org.makeOrg();
      let record = null;
      const block = (req) => {
        if (!isCreate(req)) return;
        const store = fs.readdirSync(folder.workspaceDir).find((n) => /^managed-bindings\..+\.json$/.test(n));
        record = path.join(folder.workspaceDir, `stable-view-refused.${sha256(JSON.stringify([store, attempt(folder).token]))}.json`);
        fs.mkdirSync(record, { recursive: true });
      };
      const run = await build(route, { app, folder, orgOf, answer: refusing(SIX, block) });
      const id = creates(run.wire)[0] && JSON.parse(creates(run.wire)[0].body).savedqueryid;
      const said = `${run.stderr}\n${run.log}`;
      assert.strictEqual(run.exit, 1, `${route}: ${run.stderr.slice(-2500)}`);
      assert.match(run.stderr, /view-create-rate-limited-unrecorded — Dataverse rate-limited the create of view 'contoso_project\/Open Projects' \(HTTP 429\); no attempt created the row at .*But the workspace could not record a safe retry/, `${route}: ${run.stderr.slice(-2500)}`);
      assert.match(run.stderr, /create-local-draft-kept — the local draft of the view .* was kept exactly as it is: .*Dataverse refused its create before it ran/, `${route}: ${run.stderr.slice(-2500)}`);
      assert.doesNotMatch(said, /Wait before running the build again|may still have reached the server/, `${route}: not the definite line, and no doubt the create ran: ${said.slice(-2500)}`);
      const rerun = await build(route, { app, folder, orgOf });
      assert.deepStrictEqual([rerun.exit, creates(rerun.wire)], [1, []], `${route}: the rerun sends nothing: ${rerun.stderr.slice(-2500)}`);
      assert.ok(rerun.stderr.includes(`The file ${record} records this view's rate-limited create, but this build cannot read it`), `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.doesNotMatch(rerun.stderr, /the record of its rate-limited create cannot be read|Do what the message above says/, `${route}: ${rerun.stderr.slice(-2500)}`);
      // Step 3: the maker SDK's local discard of the copy, which removes nothing on the service.
      await discardCopy(folder, orgOf, id);
      const next = await build(route, { app, folder, orgOf });
      assert.strictEqual(next.exit, 0, `${route}: the build goes on: ${next.stderr.slice(-2500)}`);
      assert.deepStrictEqual(creates(next.wire).map((w) => JSON.parse(w.body).savedqueryid), [id], `${route}: one create, at the reserved id`);
      assert.deepStrictEqual([(await viewsOn(orgOf)).map((v) => v.savedqueryid), bindingStore(folder).attempts], [[id], []], `${route}: one view, nothing owed`);
    }
  });

  // The store must have counted a not-started answer on the apply's own window: an attempt it proves unsent because nothing of it was
  // counted at all (no send observed) is no refusal, whatever the reconciler's 429 said, so the stop is never the definite line.
  test('a rate-limited view create whose window counted no not-started answer is never stopped with the definite line', () => {
    const { refusedStop } = require('../../../../../../plugins/model-apps/scripts/host/stable-view-refusal.js');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'refused-stop-'));
    const id = '11111111-2222-3333-4444-555555555555';
    const stopWith = (notStarted) => {
      const pending = { token: 'attempt-1', baseGeneration: null, root: { id }, declarationSha256: 'a'.repeat(64), sendWindow: { epoch: 1, possible: 0, notStarted } };
      const store = { file: path.join(root, `managed-bindings.${notStarted}.json`), readGroup: () => ({ committed: null, pending }), snapshot: () => ({ envelope: { workflowEffects: [] } }) };
      const r = { refused: [], unknown: [{ key: KEY, code: 'view-write-unknown', message: 'rate-limited', rateLimited: true }] };
      return refusedStop({ store, kind: 'view', key: KEY, label: `view ${KEY}`, id, token: 'attempt-1', epoch: 1, r, witness: { draftSha256: 'b'.repeat(64), bodySha256: 'c'.repeat(64) }, provenUnsent: () => true });
    };
    try {
      assert.strictEqual(stopWith(0), null, 'no not-started answer counted: not a proved refusal');
      assert.strictEqual(stopWith(1).definite, true, 'one counted: the definite line');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // The rerun's one send is never replayed: a 412 to it (a precondition the service holds against the row) ends the rerun, once.
  test('an unchanged rerun whose resend of a refused declared view create meets a 412 sends it once on either route and stops', async () => {
    const conflict = json(412, { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } });
    for (const route of ROUTES) {
      const { app, folder, orgOf } = await refused(route);
      const rerun = await build(route, { app, folder, orgOf, answer: refusing([conflict]) });
      assert.deepStrictEqual([rerun.exit, creates(rerun.wire).length], [1, 1], `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.doesNotMatch(rerun.stderr, /Wait before running the build again/, `${route}: ${rerun.stderr.slice(-2500)}`);
      assert.deepStrictEqual(await viewsOn(orgOf), [], `${route}: no view`);
    }
  });
});
