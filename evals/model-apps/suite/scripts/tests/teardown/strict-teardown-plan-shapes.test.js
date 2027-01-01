'use strict'; // @test area=teardown layer=root kind=behaviour
// THE REGISTERED app.teardown.plan ON BOTH HOSTS over the environment shapes its preview reads differently: the operation run through
// `createEngine(...).run` in Node (with full diagnostics, held to the command line's dry run line for line) and from the engine's
// bundle in the strict realm with the SDK core in a realm of its own (held to the same operation in Node, field for field), each
// answered from the command line's recording alone through ONE GLOBAL ORDER (helpers/app-read-replay.js hostAnswering).
//
// The shapes: a page proven by its navigation with no receipt, and one named only by the page manifest; an app with no published layer
// (its saved layer looked up instead); an app with no sitemap component (its saved sitemap found by name); more page ids than one saved-
// layer lookup takes; a form that embeds the page, and one that cannot be read; a continuation in each form layer, followed with the
// same page-size preference; a continuation to another environment and one to another table, each refused before it is sent; and a
// workspace that is a link. Each case's environment is the recorded command line's (helpers/teardown-plan-replay.js recordPlan, its
// `environment`, `workspace` and `serve` hooks).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordPlan, planBuilds, runPlanInNode, runPlanInStrictRealm } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { ORG } = require('../helpers/teardown-plan-oracle.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { cliEmit } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const writers = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const ROOT = makeTempDir('strict-teardown-plan-shapes-');
test.after(() => { disposeSdkRealm(); fs.rmSync(ROOT, { recursive: true, force: true }); });
// The shapes plan over builds made once for the file, one per environment change (helpers/teardown-plan-replay.js planBuilds).
const BUILDS = planBuilds(path.join(ROOT, 'builds'));

const API = `${ORG}/api/data/v9.0`;
const PAGES_STEP = 'generative pages proven for this app';
// The kitchen page's id in the seeded GUID stream (helpers/download-oracle.js): b41 since the SDK derives a new dashboard tile's cell and
// control ids instead of minting them, three fewer GUIDs before it.
const PAGE = '00000000-0000-4000-8000-000000000b41';
const PAGE_NAME = 'Kitchen Page';
const FORM_SELECT = '$select=formid,objecttypecode,name,type,formxml';
const PUBLISHED_FORMS = `${API}/systemforms?${FORM_SELECT}`;
const SAVED_FORMS = `${API}/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?${FORM_SELECT}`;
const NOT_PROVEN = 'not proven to belong to this app: no navigation membership or corroborated local creation receipt; inspect this id and remove it manually only if it is yours';

function render(lines) {
  const out = [];
  const emit = cliEmit((line) => out.push(line), { apply: false });
  for (const line of lines) emit({ ...line, status: 'plan' });
  return out;
}
const planLines = (log) => log.filter((line) => /^\n▶ |^ {2}\[\d+\/\d+\] ▢ /.test(line));
const withoutLines = ({ lines, ...rest }) => rest;
const pageLines = (plan) => plan.filter((label) => label.startsWith(PAGES_STEP));
const json = (status, body, headers = {}) => ({ statusCode: status, headers: { 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', ...headers }, body });
const header = (headers, name) => { const hit = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name); return hit ? String(hit[1]) : undefined; };
const bodyOf = (answer) => JSON.parse(Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));

// The page off the navigation only: its manifest entry stays.
function navigationOnlyDropped(org) {
  for (const row of org.rowsOf('sitemaps').values()) {
    for (const layer of [row.data, row.published].filter(Boolean)) layer.sitemapxml = String(layer.sitemapxml).replace(/<SubArea\b[^>]*\bGenPageId=[^>]*>[\s\S]*?<\/SubArea>/g, '');
  }
}
const asBuilt = () => {};
// A form row as the form scan reads it (engine/features/forms/page-reference-guard.js shows the reference's shape).
const embeddingForm = (id, pageId) => ({
  formid: id, objecttypecode: 'contoso_project', name: 'Embedding Form', type: 2,
  formxml: `<form><controlDescriptions><controlDescription forControl="{${id}}"><customControl name="MscrmControls.UxAgentControl" formFactor="2"><parameters><RefId type="SingleLine.Text" static="true">${pageId}</RefId></parameters></customControl></controlDescription></controlDescriptions></form>`,
});
const unreadableForm = (id) => ({ formid: id, objecttypecode: 'contoso_project', name: 'Broken Form', type: 2, formxml: '<form><controlDescriptions>' });
// Each form layer's first answer, given rows and a continuation (`next(layerUrl)`) when asked; the follow, when sent, is answered
// with no further rows. What the dry run sends is what is recorded.
const formLayers = ({ rows = () => [], next = null }) => async (sent, served) => {
  const layer = sent.url === PUBLISHED_FORMS ? 'published' : sent.url === SAVED_FORMS ? 'saved' : null;
  if (layer) {
    const answer = await served(sent);
    const body = bodyOf(answer);
    const link = next ? next(layer) : null;
    return json(200, { ...body, value: [...body.value, ...rows(layer)], ...(link ? { '@odata.nextLink': link } : {}) }, { 'preference-applied': 'odata.maxpagesize=100' });
  }
  if (/[?&]\$skiptoken=/.test(sent.url)) return json(200, { value: [] }, { 'preference-applied': 'odata.maxpagesize=100' });
  return served(sent);
};

const SHAPES = {
  'navigated-no-receipts': { base: 'no-workspace-navigated' },
  'manifest-only': { base: 'no-workspace', environment: navigationOnlyDropped, page: [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (kept — ${NOT_PROVEN})`] },
  'draft-only-app': {
    base: 'no-workspace-navigated', environment: asBuilt,
    serve: async (sent, served) => (/\/appmodules\?/.test(sent.url) ? json(200, { value: [] }) : served(sent)),
  },
  'published-no-sitemap-component': {
    base: 'no-workspace-navigated', environment: asBuilt,
    serve: async (sent, served) => (/\/appmodulecomponents\?/.test(sent.url) ? json(200, { value: [] }) : served(sent)),
    page: [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (kept — page proof unreadable: app sitemap unreadable (sitemap-component-not-found))`],
  },
  'draft-no-sitemap-component': {
    base: 'no-workspace-navigated', environment: asBuilt,
    serve: async (sent, served) => (/\/appmodules\?|\/appmodulecomponents\?/.test(sent.url) ? json(200, { value: [] }) : served(sent)),
  },
  'over-fifty-page-ids': {
    base: 'pages',
    workspace: (built, ws) => {
      fs.mkdirSync(ws);
      for (const name of fs.readdirSync(built.workspace).filter((n) => n.startsWith('page-ownership.'))) fs.copyFileSync(path.join(built.workspace, name), path.join(ws, name));
      const r = JSON.parse(fs.readFileSync(path.join(ws, fs.readdirSync(ws).find((n) => n.startsWith('page-ownership.created.'))), 'utf8'));
      const gone = Array.from({ length: 51 }, (_, i) => ({ key: null, id: `66666666-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, name: `Gone ${i + 1}` }));
      writers.recordPageTeardown(ws, r.appUniqueName, gone, ORG);
    },
  },
  'embedding-form': { base: 'pages', serve: formLayers({ rows: (layer) => (layer === 'saved' ? [embeddingForm('77777777-0000-4000-8000-000000000001', PAGE)] : []) }) },
  'unreadable-form': { base: 'pages', serve: formLayers({ rows: (layer) => (layer === 'published' ? [unreadableForm('77777777-0000-4000-8000-000000000002')] : []) }) },
  'continuation-each-layer': { base: 'pages', serve: formLayers({ next: (layer) => `${layer === 'published' ? PUBLISHED_FORMS : SAVED_FORMS}&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E` }) },
  'foreign-continuation': { base: 'pages', serve: formLayers({ next: (layer) => (layer === 'published' ? `https://fabrikam.crm.dynamics.com/api/data/v9.0/systemforms?${FORM_SELECT}&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E` : null) }) },
  'sibling-continuation': { base: 'pages', serve: formLayers({ next: (layer) => (layer === 'published' ? `${API}/sitemaps?$select=sitemapxml&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E` : null) }) },
  'linked-workspace': { base: 'linked-workspace' },
};

const recordings = new Map();
async function recorded(name) {
  if (!recordings.has(name)) {
    const { base, ...hooks } = SHAPES[name];
    recordings.set(name, await recordPlan(base, { builds: BUILDS, root: path.join(ROOT, name), ...hooks }));
  }
  return recordings.get(name);
}

// Both hosts, one case: Node with full diagnostics, and the strict realm (safe diagnostics) held to Node with safe diagnostics.
// `unsentFrom`: the index of the first of the command line's requests the operation refuses unsent — each from there is one the strict
// realm's host held and never sent, and only those are excused.
async function onBothHosts(rec, { unsentFrom = rec.sent.length } = {}) {
  const full = hostAnswering(rec.sent);
  const inNodeFull = (await runPlanInNode(full, rec, { diagnostics: 'full' })).answer;
  const safe = hostAnswering(rec.sent);
  const inNode = (await runPlanInNode(safe, rec)).answer;
  const strict = hostAnswering(rec.sent);
  const { answer, verdict } = await runPlanInStrictRealm(strict, rec);
  for (const a of [full, safe, strict]) assert.deepEqual(a.offOrder, [], 'every request is the command line\'s, in its order');
  assert.ok(strict.auth.every(Boolean), 'every request carries a bearer token');
  assert.deepEqual(verdict.problems, rec.sent.slice(unsentFrom).map((x) => `expected but never sent: ${x.method} ${x.url}`));
  assert.deepEqual(answer, inNode, 'the strict realm answers what Node answers');
  assert.equal(strict.sentCount(), safe.sentCount(), 'the strict realm sends what Node sends');
  assert.equal(full.sentCount(), safe.sentCount());
  return { answer: inNodeFull, sent: full.sentCount() };
}

// The shapes the operation plans as the command line does: the same requests, the same result, the same lines.
for (const name of ['navigated-no-receipts', 'manifest-only', 'draft-only-app', 'published-no-sitemap-component', 'draft-no-sitemap-component', 'over-fifty-page-ids', 'embedding-form', 'unreadable-form', 'continuation-each-layer']) {
  test(`${name}: both hosts plan what the command line plans`, async () => {
    const rec = await recorded(name);
    const { answer, sent } = await onBothHosts(rec);
    assert.equal(sent, rec.sent.length, 'every request the command line sent, and no other');
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(withoutLines(answer.result), rec.result);
    assert.deepEqual(render(answer.result.lines), planLines(rec.log));
    if (SHAPES[name].page) assert.deepEqual(pageLines(answer.result.plan), SHAPES[name].page);
  });
}

test('navigated with no receipt: the navigation proves the page', async () => {
  const rec = await recorded('navigated-no-receipts');
  assert.deepEqual(pageLines(rec.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

test('an app with no published layer is looked up in its saved layer, whose navigation proves the page', async () => {
  const rec = await recorded('draft-only-app');
  assert.ok(rec.sent.some((x) => x.url.startsWith(`${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`)), 'the saved layer of the app is read');
  assert.deepEqual(pageLines(rec.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

test('a never-published app with no sitemap component: its saved sitemaps are read and the one linked by name proves the page', async () => {
  const rec = await recorded('draft-no-sitemap-component');
  assert.ok(rec.sent.some((x) => x.url.startsWith(`${API}/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapid,sitemapxml,componentstate,sitemapnameunique`)), 'every saved sitemap is read');
  assert.deepEqual(pageLines(rec.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

test('more page ids than one saved-layer lookup takes are looked up in chunks, in order', async () => {
  const rec = await recorded('over-fifty-page-ids');
  const lookups = rec.sent.filter((x) => x.url.startsWith(`${API}/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`));
  assert.equal(lookups.length, 2, '52 ids: a lookup of 50, then one of 2');
  assert.deepEqual(lookups.map((x) => (x.url.match(/uxagentprojectid eq /g) || []).length), [50, 2]);
  const lines = pageLines(rec.result.plan);
  assert.equal(lines.length, 52);
  assert.equal(lines[0], `${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`);
  assert.deepEqual(lines.slice(1).map((l) => l.slice(PAGES_STEP.length + 2, PAGES_STEP.length + 38)).sort(), Array.from({ length: 51 }, (_, i) => `66666666-0000-4000-8000-${String(i + 1).padStart(12, '0')}`));
  assert.ok(lines.slice(1).every((l) => l.endsWith('(not found — manifest name only)')));
});

test('a form that embeds the page keeps it, and one that cannot be read keeps it too', async () => {
  const embedded = await recorded('embedding-form');
  assert.equal(embedded.result.ok, false);
  assert.deepEqual(pageLines(embedded.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (kept — embedded in "Embedding Form" (form 77777777-0000-4000-8000-000000000001 of table contoso_project, saved layer))`]);
  const unreadable = await recorded('unreadable-form');
  assert.equal(unreadable.result.ok, false);
  assert.match(pageLines(unreadable.result.plan)[0], new RegExp(`^${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" \\(kept — it is not known whether a form embeds it: `));
});

test('a continuation in each form layer is followed with the same page-size preference', async () => {
  const rec = await recorded('continuation-each-layer');
  const follows = rec.sent.filter((x) => /\$skiptoken=/.test(x.url));
  assert.deepEqual(follows.map((x) => x.url.split('?')[0]), [`${API}/systemforms`, `${API}/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()`]);
  for (const x of follows) assert.equal(header(x.headers, 'prefer'), 'odata.maxpagesize=100');
  assert.deepEqual(pageLines(rec.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

// A continuation the session did not issue a chain to is refused before it is sent, on both hosts. Another environment's is refused by
// the client (it follows only its own origin): the forms are then not all read, so the page is kept and the preview fails. Another
// table's, on this environment, is refused by the session's continuation chain, whose refusal is the session's fault: the whole call
// fails and nothing is planned (the command line followed it).
for (const name of ['foreign-continuation', 'sibling-continuation']) {
  test(`${name}: refused unsent on both hosts`, async () => {
    const rec = await recorded(name);
    const at = rec.sent.findIndex((x) => /\$skiptoken=/.test(x.url));
    const { answer, sent } = await onBothHosts(rec, at < 0 ? {} : { unsentFrom: at });
    assert.equal(sent, at < 0 ? rec.sent.length : at, 'the continuation is never sent');
    if (name === 'sibling-continuation') {
      assert.ok(at > 0, 'the command line follows a continuation into another table, which the operation refuses');
      assert.equal(rec.result.ok, true, 'the command line read the other table as forms and planned the delete');
      assert.deepEqual(pageLines(rec.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
      assert.equal(answer.ok, false);
      assert.equal(answer.error.code, 'OPERATION_FAILED');
      assert.equal(answer.error.outcome, 'nothing');
      assert.equal(answer.error.message, 'This operation only reads: a continuation link was refused before it was sent (it is not the next page of a read of this call: it was followed already, or never issued).');
      return;
    }
    assert.equal(at, -1, 'the command line does not follow a continuation to another environment either');
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.equal(answer.result.ok, false);
    assert.match(pageLines(answer.result.plan)[0], new RegExp(`^${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" \\(kept — the forms could not all be read: `));
  });
}

// A runner that may not make the link (EPERM/EACCES) reports this case skipped with the reason: neither host ran, so it is no pass.
test('linked-workspace: both hosts refuse a workspace that is a link, sending nothing but the preflight\'s reads', async (t) => {
  const rec = await recorded('linked-workspace');
  if (rec.skipped) { t.skip(rec.skipped); return; }
  const { answer, sent } = await onBothHosts(rec);
  assert.equal(sent, 5, 'the app in both layers, the solution, and two tables with a main form (engine/teardown/preflight.js)');
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.ok, false);
  assert.deepEqual(answer.result.errors.map((e) => e.step), [PAGES_STEP]);
});
