'use strict'; // @test area=build layer=root kind=pin

// A build whose app component pin stays unconfirmed stops there: it neither makes the app live nor sends any later write
// (settings, roles, grants, publish), on the command line (`main`) and on the exported command (`apply`). The world is the
// kitchen-sink app built cold, then changed in Maker so the next build recreates a view and pins it with the SDK's guarded
// change set; a build with `fault` loses that change set's connection, unapplied, every time it is sent (helpers/app-component-recovery-build.js).
// Each chain runs every build in a Node process of its own against the same organisation and app folder, as a maker re-running the
// build would, so nothing one build held in memory reaches the next:
//   halted -> halted again on the same damaged server -> refused without its grant approvals -> a healthy run that finishes, and
//   halted -> a healthy run directly after the first halt.
// A chain runs all its builds first and then makes each claim as a subtest of its own, so a claim that fails does not hide another:
// both kinds of app publication are looked for in every halted build, whichever is found first.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pinHoldWorld, GRANT_WRITE, isPin, APP_ROW_READ } = require('../helpers/app-component-recovery-build.js');
const { deployedFeatures } = require('../helpers/lifecycle-harness.js');

const BASELINE = 'last-applied.json';
const APPROVAL = 'destructive-approval.json';
const STATUS = 'build-status.json';
const MANIFEST = 'manifest.json';
const ROLE = 'Kitchen Planner';
const VIEW = 'My Open Tasks';
const QUICK_CREATE = 'Task Quick Create';
const PAGE = 'Kitchen Page';
const pathOf = (target) => target.replace(/\?.*$/, '');
const bare = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isGrant = (r) => r.method !== 'GET' && GRANT_WRITE.test(pathOf(r.target));
const codeOf = (run) => (run.thrown ? run.thrown.code : ((run.value || run.printed || {}).payload || {}).code);
// The file under the workspace that ends with `name` (the build keeps its state in a folder of its own).
const fileOf = (files, name) => Object.keys(files).find((p) => p === name || p.endsWith(`/${name}`));
const bytesOf = (files, name) => { const p = fileOf(files, name); return p === undefined ? undefined : files[p]; };
const jsonOf = (files, name) => { const b = bytesOf(files, name); return b === undefined ? undefined : JSON.parse(b); };
const namesLike = (files, pattern) => Object.keys(files).filter((p) => pattern.test(p)).sort();

// What a PublishXml publishes, by the element lists its ParameterXml names:
//   {"ParameterXml":"<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>"}
//   {"ParameterXml":"<importexportxml><entities>…</entities><appmodules><appmodule>{id}</appmodule></appmodules></importexportxml>"}
// The app goes live by a publish that names `appmodules`, alone (app-only) or with tables (app-and-table).
function publishLists(r) {
  const lists = [];
  let depth = 0;
  for (const [, close, name, empty] of String(JSON.parse(r.body || '{}').ParameterXml || '').matchAll(/<(\/?)(\w+)[^>]*?(\/?)>/g)) {
    if (close) { depth -= 1; continue; }
    if (depth === 1) lists.push(name);
    if (!empty) depth += 1;
  }
  return lists.sort();
}
const isPublishXml = (r) => r.method === 'POST' && /\/PublishXml$/.test(pathOf(r.target));
const isPublishAll = (r) => r.method === 'POST' && /\/PublishAllXml$/.test(pathOf(r.target));
const isAppPublish = (r) => isPublishXml(r) && /<appmodules>/i.test(r.body);
const isAppOnly = (r) => isAppPublish(r) && !/<entities>/i.test(r.body);
const isAppAndTables = (r) => isAppPublish(r) && /<entities>/i.test(r.body);
const pinAt = (r) => isPin(r.method, pathOf(r.target), r.body);

// A write as the prefix below lists it: the method and path with every id as <id>, a PublishXml with what it publishes, a pin as `pin`.
const writeKey = (r) => `${r.method} ${pathOf(r.target).replace(GUID, '<id>')}${isPublishXml(r) ? ` ${publishLists(r).join('+')}` : ''}${pinAt(r) ? ' pin' : ''}`;
// The writes of the parent build (before this stop existed) on this world, up to and including its second pin: the same on both roots.
// After them the parent went on to publish the app (its writes 27 on: an app-only publish, settings, the role, its grants, and an
// app-and-table publish); the stop leaves the build here.
const FIRST_PREFIX = [
  "POST /EntityDefinitions(LogicalName='contoso_project')/Keys", 'PUT /EntityDefinitions(<id>)', 'POST /RelationshipDefinitions',
  'PATCH /webresourceset(<id>)', // the solution's creation record: the relationship this build made
  'PUT /EntityDefinitions(<id>)',
  'POST /PublishXml entities', 'POST /savedqueries', 'POST /AddSolutionComponent', 'PATCH /savedqueries(<id>)', 'PATCH /savedqueries(<id>)', 'PATCH /savedqueries(<id>)',
  'PATCH /savedqueries(<id>)', 'POST /systemforms', 'POST /AddSolutionComponent', 'PATCH /systemforms(<id>)', 'PATCH /systemforms(<id>)', 'POST /PublishXml entities',
  'POST /$batch', 'POST /PublishXml uxagentprojects', 'PATCH /webresourceset(<id>)', 'POST /PublishXml webresources', 'POST /AddSolutionComponent',
  'PATCH /sitemaps(<id>)', 'POST /$batch pin', 'PATCH /sitemaps(<id>)', 'POST /$batch pin',
];
const REPEAT_PREFIX = [
  'PUT /EntityDefinitions(<id>)', 'PUT /EntityDefinitions(<id>)', 'POST /PublishXml entities', 'PATCH /savedqueries(<id>)', 'PATCH /savedqueries(<id>)',
  'PATCH /savedqueries(<id>)', 'PATCH /savedqueries(<id>)', 'PATCH /systemforms(<id>)', 'PATCH /systemforms(<id>)', 'POST /PublishXml entities',
  'PATCH /sitemaps(<id>)', 'POST /$batch pin', 'PATCH /sitemaps(<id>)', 'POST /$batch pin',
];
// From the first pin to the build's end, reads included: the pin, the reconciler's reads, the repair (its sitemap write and pin) and
// its re-read, ending with the SDK's two reads after the last change set (the app's unpublished row and its table components).
const FROM_FIRST_PIN = 45;
const LAST_READS = [/^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/, /^\/appmodulecomponents\?.*componenttype eq 1$/];

// The parts of a pin change set, each `METHOD <url> HTTP/1.1` and its headers:
//   PATCH https://…/api/data/v9.0/appmodules(<app>) HTTP/1.1      If-Match: W/"<n>"   (the guard: the app is as the build last read it)
//   POST https://…/api/data/v9.0/AddAppComponents HTTP/1.1        {"AppId":"<app>","Components":[…]}
//   PATCH https://…/api/data/v9.0/appmodules(<app>)?$select=appmoduleid HTTP/1.1   Prefer: return=representation
const partsOf = (body) => body.split(/\r?\n--changeset_[^\r\n]*/).map((part) => {
  const line = /^(GET|POST|PATCH|PUT|DELETE) (\S+) HTTP\/1\.1\r?$/m.exec(part);
  if (!line) return null;
  const u = new URL(line[2]);
  return { op: `${line[1]} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`, ifMatch: (/^If-Match: *(\S+)\r?$/im.exec(part) || [])[1], prefer: (/^Prefer: *(.+?)\r?$/im.exec(part) || [])[1] };
}).filter(Boolean);

// A table description the maker edited in the spec: the halted builds must not record it as applied, the healthy run then does.
const revise = (world) => world.revise((spec) => { spec.entities[0].description = 'A unit of work, revised.'; });

// The world after its cold build and the maker's changes, with what the cold build left that a halt must keep: the original page,
// view and quick-create form ids, and the workspace's files.
async function damagedWorld(t, root) {
  const world = await pinHoldWorld(t, { root, fresh: true });
  const coldExit = await world.cold();
  const original = { ...serverNow(world), files: world.files() };
  await world.damage();
  revise(world);
  return { world, coldExit, original };
}

// What the organisation holds that a halt's records must agree with, read as the build left it (later builds change these rows):
// the view's and the quick-create form's ids, the app's sitemap and app rows, and the Kitchen Page with its files' versions.
function serverNow(world) {
  const org = world.org;
  const rowOf = (set, key, id) => [...org.rowsOf(set).values()].find((r) => bare(r.data[key]) === id);
  const view = world.view();
  const form = org.find('systemforms', (f) => f.name === QUICK_CREATE)[0];
  const app = bare(world.app().appmoduleid);
  const sitemap = [...org.rowsOf('sitemaps').values()].find((r) => r.data.sitemapnameunique === 'contoso_kitchensink');
  const page = [...org.pageServer.state.projects.values()].find((p) => p.name === PAGE);
  // The page's published record keys its project and each of its files by id, with the version it published:
  //   { pages: { <projectId>: { fingerprint, files: { <projectId>: "45", <fileId>: "41", … } } } }
  const pageFiles = page ? Object.fromEntries([[page.id, String(page.version)], ...[...org.pageServer.state.files.entries()].filter(([, f]) => f.projectId === page.id).map(([id, f]) => [id, String(f.version)])]) : {};
  return {
    view: view && { id: bare(view.savedqueryid) },
    form: form && { id: bare(form.formid) },
    app: { id: app, version: rowOf('appmodules', 'appmoduleid', app).version },
    sitemap: { id: bare(sitemap.data.sitemapid), version: sitemap.version },
    page: page && { id: page.id, files: pageFiles },
  };
}

// One healthy build, with the organisation as it stood when the build's first app publish arrived, before it was answered.
async function healthyBuild(world) {
  let beforeAppPublish = null;
  const run = await world.build({
    onRequest(req, leases, body) {
      if (beforeAppPublish || !isAppPublish({ method: req.method, target: new URL(req.url, 'https://x').pathname, body })) return;
      const view = world.view();
      beforeAppPublish = { apps: world.org.find('appmodules', (a) => a.uniquename && /kitchen/i.test(a.uniquename)).length, views: world.org.find('savedqueries', (v) => v.name === VIEW).length, view: view && bare(view.savedqueryid), components: world.components() };
    },
  });
  return { ...run, beforeAppPublish };
}

// The pin claims of one halted build: exactly two guarded pins (the build's and its one repair), each a change set of the three parts
// above whose If-Match is the app version the build had just read; the write prefix of the parent build, ending on the repair; and
// exactly FROM_FIRST_PIN requests from the first pin to the end.
function assertPins(name, run, prefix, app) {
  const pins = run.requests.map((r, i) => [r, i]).filter(([r]) => pinAt(r));
  assert.equal(pins.length, 2, `${name}: two guarded pins, the build's and its one repair (${pins.length} sent)`);
  for (const [pin, at] of pins) {
    const parts = partsOf(pin.body);
    assert.deepEqual(parts.map((p) => p.op), [`PATCH /appmodules(${app})`, 'POST /AddAppComponents', `PATCH /appmodules(${app})?$select=appmoduleid`], `${name}: the pin at request ${at} is the guarded change set`);
    const read = run.requests.slice(0, at).reverse().find((r) => r.method === 'GET' && APP_ROW_READ.test(r.target));
    assert.ok(read && read.etag, `${name}: the app was read before the pin at request ${at}`);
    assert.equal(parts[0].ifMatch, read.etag, `${name}: the pin at request ${at} is guarded by the app version just read`);
    assert.equal(parts[2].prefer, 'return=representation', `${name}: the pin at request ${at} asks for the app's new version back`);
  }
  assert.deepEqual(run.writes.map(writeKey), prefix, `${name}: the writes are the parent build's, up to its repair, and nothing after`);
  assert.equal(run.requests.length - pins[0][1], FROM_FIRST_PIN, `${name}: ${FROM_FIRST_PIN} requests from the first pin to the end`);
  const reads = run.requests.slice(-LAST_READS.length);
  LAST_READS.forEach((pattern, i) => assert.ok(reads[i].method === 'GET' && pattern.test(reads[i].target), `${name}: the build ends on the SDK's reads after the last change set (${reads[i].method} ${reads[i].target})`));
}

// The publications that follow an unconfirmed pin in a halted build: by what each sent PublishXml names, and by what the organisation
// published (a PublishAllXml publishes the app and every table, so it is both kinds).
function publishesAfterPin(run, kind) {
  const first = run.requests.findIndex(pinAt);
  const sent = run.requests.slice(first < 0 ? 0 : first).filter((r) => (kind === 'app' ? isAppOnly(r) : isAppAndTables(r)) || isPublishAll(r)).map((r) => `${r.method} ${pathOf(r.target)} ${publishLists(r).join('+')}`);
  const published = run.publishes.filter((p) => p.all || (p.apps && p.apps.length && (kind === 'app' ? !(p.entities && p.entities.length) : p.entities && p.entities.length)));
  return { sent, published: published.length };
}

// The halt's own claims, shared by every halted invocation.
function assertHalt({ run, before, label }) {
  assert.equal(codeOf(run), 'APP_PIN_UNCONFIRMED', `${label}: the build stops on the unconfirmed pin`);
  assert.ok(run.thrown, `${label}: the build fails with the halt (main() rejects with it, so the entry exits 1; apply rejects with it)`);
  assert.equal(run.thrown.recoverable, true, `${label}: the stop is recoverable`);
  assert.equal(run.thrown.transient, false, `${label}: the stop is never retried automatically`);
  assert.ok(!/build complete|verify PASS|every phase|publish customizations/.test(run.stderr), `${label}: nothing says the build published or completed`);
  // pin.recovery-files: what a later run trusts is the same bytes the run started from; the run's own destructive approval (written
  // fresh at its start, under a new run id) is left for the rerun, not used up by a run that did not finish.
  assert.equal(bytesOf(run.files, BASELINE), bytesOf(before, BASELINE), `pin.recovery-files: ${label}: the applied baseline is not advanced`);
  assert.notEqual(bytesOf(run.files, APPROVAL), undefined, `pin.recovery-files: ${label}: the destructive approval is not consumed`);
}

// What a halt keeps for the rerun, by real file name and id, and the leases it gives back.
function assertRecoveryRecords(name, chain, { run, before, label, server }) {
  const { original } = chain;
  const at = `${name}: ${label}`;
  const files = run.files;
  // The baseline, the approval this run wrote (inside its own start and end, under a run id of its own) and the halted status.
  assert.equal(bytesOf(files, BASELINE), bytesOf(before, BASELINE), `${at}: the applied baseline is byte-identical`);
  const status = jsonOf(files, STATUS);
  assert.deepEqual([status.state, status.status, status.code], ['halted', 'halt', 'APP_PIN_UNCONFIRMED'], `${at}: the status says the build halted`);
  const approval = jsonOf(files, APPROVAL);
  assert.ok(approval && approval.generatedAt >= status.startedAt && approval.generatedAt <= status.endedAt, `${at}: the destructive approval is this run's own`);
  const prior = jsonOf(before, APPROVAL);
  assert.ok(!prior || prior.runId !== approval.runId, `${at}: the destructive approval belongs to this run, not an earlier one`);
  // The manifest: the cold build's artifacts, then the recreated view and quick-create form under their new ids.
  const view = server.view.id;
  const form = server.form.id;
  const cold = jsonOf(original.files, MANIFEST).artifacts.map((a) => `${a.type} ${bare(a.id)} ${a.name}`);
  assert.deepEqual(jsonOf(files, MANIFEST).artifacts.map((a) => `${a.type} ${bare(a.id)} ${a.name}`), [...cold, `view ${view} ${VIEW}`, `form ${form} ${QUICK_CREATE}`], `${at}: the manifest records the recreated view and form`);
  // The view and form records: the recreated ones at their own paths, holding what the build's writes answered, and the originals kept apart.
  for (const [kind, set, now, was] of [['views', 'savedqueries', view, original.view.id], ['forms', 'systemforms', form, original.form.id]]) {
    assert.notEqual(now, was, `${at}: the ${kind} record is a new id`);
    for (const id of [now, was]) for (const p of [`${kind}/${id}.json`, `.metadata/${kind}/${id}.baseline.json`, `.metadata/${kind}/${id}.meta.json`]) assert.ok(p in files, `${at}: ${p} is kept`);
    assert.equal(JSON.parse(files[`${kind}/${now}.json`]).id, now, `${at}: ${kind}/${now}.json is the recreated one`);
    assert.equal(JSON.parse(files[`${kind}/${was}.json`]).id, was, `${at}: ${kind}/${was}.json is the original`);
    // The record's token is the last answer the build had for the row: its create (`POST /savedqueries` answers the new row's
    // `@odata.etag`), a read of it by id (a refresh) or a PATCH of it; a run that never touched the row leaves its record as it found it.
    const lastAnswer = run.requests.filter((r) => r.etag && ((r.method === 'POST' && pathOf(r.target) === `/${set}`) || ((r.method === 'GET' || r.method === 'PATCH') && pathOf(r.target) === `/${set}(${now})`))).pop();
    const metaPath = `.metadata/${kind}/${now}.meta.json`;
    if (lastAnswer) assert.equal(JSON.parse(files[metaPath]).etag, lastAnswer.etag, `${at}: the recreated ${kind} record holds the build's last answer for it`);
    else assert.equal(files[metaPath], before[metaPath], `${at}: the recreated ${kind} record is as the run found it`);
  }
  // The page records: the cold build's receipt for the original page, a receipt for the recreated one, and the recreated page's
  // published record holding the versions of its files.
  const page = server.page;
  const receipts = namesLike(files, /^page-ownership\.created\..+\.json$/);
  const originalReceipts = namesLike(original.files, /^page-ownership\.created\..+\.json$/);
  assert.equal(originalReceipts.length, 1, `${at}: the cold build left one page receipt`);
  assert.equal(files[originalReceipts[0]], original.files[originalReceipts[0]], `${at}: the original page's receipt is byte-identical`);
  assert.deepEqual(receipts.map((p) => JSON.parse(files[p]).pageId).sort(), [original.page.id, page.id].sort(), `${at}: the receipts are the original page's and the recreated page's`);
  const published = namesLike(files, /^page-published\..+\.json$/);
  assert.equal(published.length, 1, `${at}: one page publication record`);
  const record = JSON.parse(files[published[0]]);
  assert.deepEqual(Object.keys(record.pages), [page.id], `${at}: the publication record is the recreated page's`);
  assert.deepEqual(record.pages[page.id].files, page.files, `${at}: the publication record holds the page's and its files' versions`);
  // The app's metadata: its token is the sitemap's (as the repair's sitemap write answered it) and its sibling token the app row's
  // (as the build last read it); both are what the organisation now holds, and the refresh is the one observed.
  const appId = server.app.id;
  const meta = JSON.parse(files[`.metadata/apps/${appId}.meta.json`]);
  const { sitemap, app: appRow } = server;
  const lastSitemapWrite = run.requests.filter((r) => r.method === 'PATCH' && pathOf(r.target) === `/sitemaps(${sitemap.id})`).pop();
  const lastAppRead = run.requests.filter((r) => r.method === 'GET' && APP_ROW_READ.test(r.target)).pop();
  assert.equal(meta.etag, `W/"${sitemap.version}"`, `${at}: the app metadata's token is the sitemap's`);
  assert.equal(meta.etag, lastSitemapWrite && lastSitemapWrite.etag, `${at}: the app metadata's token is the repair's sitemap answer`);
  assert.deepEqual(meta.siblingEtags, { [appId]: `W/"${appRow.version}"` }, `${at}: the app metadata's sibling token is the app row's`);
  assert.equal(meta.siblingEtags[appId], lastAppRead && lastAppRead.etag, `${at}: the app metadata's sibling token is the app as last read`);
  assert.equal(meta.refreshGeneration, meta.observedGeneration, `${at}: the app metadata's refresh is the one observed`);
  assertLeases(at, chain.world, run);
}

// The build's leases: taken while it ran (all held when its first pin went out, if it sent one) and none left once its process ended.
function assertLeases(at, world, run) {
  const hash = /^app-build\.([0-9a-f]{64})\.lock$/.exec(path.basename(world.folder.lock))[1];
  const leases = [`app-build.${hash}.lock`, `app-pages.${hash}.lock`, 'pages-contoso_kitchensink.lock'];
  assert.deepEqual(run.leases.seen, leases, `${at}: the build took its build and pages leases`);
  if (run.leases.atFirstPin !== null) assert.deepEqual(run.leases.atFirstPin, leases, `${at}: the leases were held when the pin was sent`);
  assert.deepEqual(run.leases.after, [], `${at}: no lease is left once the build's process has ended`);
}

for (const root of ['main', 'apply']) {
  const PINS_FIRST = 'the first failed rebuild sends exactly two guarded pins and stops at write 26';
  const PINS_REPEAT = 'the repeated failed rebuild sends exactly two guarded pins and stops at write 14';
  const NO_APP_ONLY = 'no app-only publish follows an unconfirmed pin';
  const NO_COMBINED = 'no combined app-and-table publish follows an unconfirmed pin';
  const RECORDS = 'a pin halt preserves the recovery records and releases both leases';
  const FRESH = 'a fresh process finishes the authorized build after one or two pin halts';
  const HEALTHY = 'the healthy rebuild publishes the intended membership and completes the deferred grants';

  // The claims every chain makes of its halted builds and of its healthy one.
  async function chainClaims(t, chain, halts, refused, done) {
    const { world, coldExit } = chain;
    const app = bare(world.app().appmoduleid);
    await t.test(PINS_FIRST, () => assertPins(PINS_FIRST, halts[0].run, FIRST_PREFIX, app));
    if (halts[1]) await t.test(PINS_REPEAT, () => assertPins(PINS_REPEAT, halts[1].run, REPEAT_PREFIX, app));
    for (const [name, kind] of [[NO_APP_ONLY, 'app'], [NO_COMBINED, 'app-and-tables']]) {
      await t.test(name, () => {
        for (const { run, label } of halts) assert.deepEqual(publishesAfterPin(run, kind), { sent: [], published: 0 }, `${name}: ${label}`);
      });
    }
    await t.test(RECORDS, () => {
      for (const halt of halts) assertRecoveryRecords(RECORDS, chain, halt);
      if (refused) {
        // The next run without its grant approvals is refused before any write, and leaves the kept state alone.
        const at = `${RECORDS}: the refused run`;
        assert.equal(codeOf(refused.run), 'ROLE_GRANT_UNAUTHORIZED', `${at} is refused for its grant approvals`);
        assert.deepEqual(refused.run.requests.filter(isGrant).map((r) => `${r.method} ${r.target}`), [], `${at} dispatches no grant without its fresh approval`);
        assert.deepEqual(refused.run.writes.map((r) => `${r.method} ${r.target}`), [], `${at} writes nothing`);
        assert.equal(refused.run.exit, 1, `${at} fails`);
        assert.equal(bytesOf(refused.run.files, BASELINE), bytesOf(refused.before, BASELINE), `${at} keeps the applied baseline`);
        assert.equal(bytesOf(refused.run.files, APPROVAL), bytesOf(refused.before, APPROVAL), `${at} keeps the destructive approval`);
        // It is refused before it takes the pages leases (on `apply`, before any request), so the claim is only that none is left.
        assert.deepEqual(refused.run.leases.after, [], `${at} leaves no lease`);
      }
    });
    await t.test(FRESH, () => {
      const runs = [...halts.map((h) => h.run), ...(refused ? [refused.run] : []), done];
      assert.equal(coldExit, 0, `${FRESH}: the cold build succeeds`);
      assert.ok(runs.every((r) => typeof r.invocation === 'symbol'), `${FRESH}: every build ran in a child process`);
      assert.equal(new Set(runs.map((r) => r.invocation)).size, runs.length, `${FRESH}: every build launched its own child process`);
      assert.ok(runs.every((r) => r.processExit === 0), `${FRESH}: every build's process ended normally`);
      assert.equal(done.exit, 0, `${FRESH}: the build succeeds`);
      assert.equal(codeOf(done), undefined, `${FRESH}: the build fails on nothing`);
      assert.ok(/build complete/.test(done.stderr) || root === 'apply', `${FRESH}: the command line says the build completed`);
      const status = jsonOf(done.files, STATUS);
      assert.deepEqual([status.state, status.error], ['done', 0], `${FRESH}: the status says the build completed with no error`);
      assert.equal(bytesOf(done.files, APPROVAL), undefined, `${FRESH}: the destructive approval is used up`);
      assert.match(bytesOf(done.files, BASELINE), /A unit of work, revised\./, `${FRESH}: the applied baseline records the revised spec`);
      assertLeases(FRESH, world, done);
    });
    await t.test(HEALTHY, () => {
      // Immediately before the app goes live: the recreated view is a member, once, of the one app.
      const before = done.beforeAppPublish;
      assert.ok(before, `${HEALTHY}: the app is published`);
      assert.deepEqual([before.apps, before.views], [1, 1], `${HEALTHY}: one app and one recreated view before the app's publish`);
      assert.ok(before.components.includes(`26:${before.view}`), `${HEALTHY}: the recreated view is in the app before the app's publish`);
      assert.equal(new Set(before.components).size, before.components.length, `${HEALTHY}: no component is in the app twice before the app's publish`);
      const pin = done.requests.findIndex((r) => pinAt(r) && r.status === 200);
      const publish = done.requests.findIndex(isAppPublish);
      assert.ok(pin >= 0 && publish > pin, `${HEALTHY}: the view is pinned before the app is published (pin #${pin}, publish #${publish})`);
      // At the end: the deferred security work done once, on the server.
      const components = world.components();
      assert.ok(components.includes(`26:${bare(world.view().savedqueryid)}`) && new Set(components).size === components.length, `${HEALTHY}: the view is in the app once`);
      assert.equal(world.org.find('appmodules', (a) => a.uniquename && /kitchen/i.test(a.uniquename)).length, 1, `${HEALTHY}: one app`);
      const roles = world.roles(ROLE);
      assert.equal(roles.length, 1, `${HEALTHY}: the persona's role exists once`);
      const role = bare(roles[0].roleid);
      assert.equal(world.org.find('solutioncomponents', (c) => Number(c.componenttype) === 20 && bare(c.objectid) === role).length, 1, `${HEALTHY}: the role is in the solution`);
      assert.ok(world.org.inventory().associations.includes(`appmodules(${app}) appmoduleroles_association roles(${role})`), `${HEALTHY}: the role is given the app`);
      const projectForm = [...world.org.rowsOf('systemforms').values()].find((r) => r.data.name === 'Project' && Number(r.data.type) === 2 && r.data.objecttypecode === 'contoso_project');
      const conditions = /<DisplayConditions[\s\S]*?<\/DisplayConditions>/i.exec(String(projectForm && projectForm.published && projectForm.published.formxml));
      assert.ok(conditions && conditions[0].toLowerCase().includes(role), `${HEALTHY}: the published Project form is restricted to the new role`);
      const features = deployedFeatures(world.org);
      assert.deepEqual(features.personaRole, ['prvCreateSharePointData 8', 'prvCreatecontoso_project 2', 'prvReadSharePointData 8', 'prvReadSharePointDocument 8', 'prvReadappmodule 8', 'prvReadcontoso_project 2', 'prvReadcontoso_task 1', 'prvWriteSharePointData 8', 'prvWritecontoso_project 2'], `${HEALTHY}: the role holds its granted privileges`);
      assert.deepEqual(features.basicUserGrants, ['prvReadcontoso_tag 8'], `${HEALTHY}: the Basic User grant is made`);
      assert.deepEqual(features.settings, { NewLookAlwaysOn: 'true', HeaderAndNavigationRefresh: '1' }, `${HEALTHY}: the app's settings are written`);
      assert.equal(features.app.published, true, `${HEALTHY}: the app is published`);
      assert.deepEqual(features.unpublished, [], `${HEALTHY}: the tables' and app's work is published`);
    });
    // The halt's other claims (its code, its retry policy, its words, the kept baseline and approval).
    await t.test('the halted rebuilds stop recoverably and say nothing of a publish', () => {
      const first = halts[0].run;
      assert.ok(first.afterLastPin, 'the first halted build sent its pin');
      // pin.<root>.suffix-empty: after the last pin only the app's membership reads; no setting, role, grant, publish or other write.
      assert.deepEqual(first.afterLastPin.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${pathOf(r.target)}`), [], `pin.${root}.suffix-empty: nothing is written after the unconfirmed pin`);
      assert.deepEqual(first.requests.filter(isGrant).map((r) => r.target), [], `pin.${root}.suffix-empty: no role or grant is written`);
      for (const halt of halts) {
        assert.deepEqual(halt.run.afterLastPin.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${pathOf(r.target)}`), [], `pin.${root}.zero-app-publish: ${halt.label}: nothing is written after the unconfirmed pin`);
        assert.equal(halt.run.appPublishes, 0, `pin.${root}.zero-app-publish: ${halt.label}: the organisation published no app`);
        assertHalt(halt);
      }
      assert.ok(!halts.at(-1).components.includes(`26:${halts.at(-1).view}`), 'the view is still not in the app after the halts');
      assert.equal(halts.at(-1).roles, 0, 'no role was made while the pin was unconfirmed');
    });
  }

  // One halted build: its run, the files it started from, and the app's membership and the role count as it left them.
  async function halted(world, label) {
    const before = world.files();
    const run = await world.build({ fault: true });
    return { run, before, label: `${label} (${root})`, server: serverNow(world), components: world.components(), view: bare(world.view().savedqueryid), roles: world.roles(ROLE).length };
  }

  test(`an unconfirmed app pin stops the build before any later write, again on a repeat, and a healthy run then finishes (${root})`, async (t) => {
    const chain = await damagedWorld(t, root);
    const { world } = chain;
    const halts = [await halted(world, 'first halted build'), await halted(world, 'repeat on the same damaged server')];
    const before = world.files();
    const refused = { run: await world.build({ authorize: false }), before };
    const done = await healthyBuild(world);
    await chainClaims(t, chain, halts, refused, done);
  });

  test(`a healthy run directly after the first unconfirmed-pin stop finishes the build (${root})`, async (t) => {
    const chain = await damagedWorld(t, root);
    const halts = [await halted(chain.world, 'first halted build')];
    const done = await healthyBuild(chain.world);
    await chainClaims(t, chain, halts, null, done);
  });
}
