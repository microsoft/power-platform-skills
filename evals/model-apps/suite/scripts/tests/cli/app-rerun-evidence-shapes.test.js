'use strict'; // @test area=cli layer=entry kind=behaviour
// What the real `apps.js create` takes as evidence, in the shapes it is made in. A setting row a rerun proved is kept in the record though a
// read stops that rerun, earlier or later than the setting's, so the next one never takes a row put in its place. A record's manifest is the one a create writes: each view
// once, no page type on a system solution's record and one type for every page of any other; a manifest re-summed otherwise is refused before
// anything is read or sent, on a resume and on a rolled-back create's next attempt alike. A returned row is the one asked for only when the
// column it was asked by says so (a component's type, a setting definition's name). The first run's preflight rows are placed whole before any
// is chosen: an extra, foreign or column-less row stops the create before its app is sent, and no record is made.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const H = require('../helpers/app-rerun-harness.js');

const PUBLISH = { method: 'POST', path: '^/PublishXml$' };
const SETTING_POST = { method: 'POST', path: '^/appsettings$' };
const SITEMAP_POST = { method: 'POST', path: '^/sitemaps(\\?|$)' };
const ROLE_POST = { method: 'POST', path: 'appmoduleroles_association/\\$ref$' };
const MEMBER_READ = { method: 'GET', path: '^/solutioncomponents\\?' };
const NAVIGATION_READ = { method: 'GET', path: '^/sitemaps/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)\\?' };
const COMPONENTS = { method: 'GET', path: '^/appmodulecomponents\\?' };
const DEFINITIONS = { method: 'GET', path: '^/settingdefinitions\\?' };
const PAGES = { method: 'GET', path: '^/uxagentprojects/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)\\?' };
const ORGANIZATION = { method: 'GET', path: '^/organizations\\?' };
const SOLUTIONS = { method: 'GET', path: '^/solutions\\?' };
const CODED = { status: 400, code: '0x80040216', message: 'The request was refused.' };
const KEYLESS = { status: 204, headers: {}, body: '', apply: true };
const FOREIGN_PAGE = '2f8fad5b-d9cb-469f-a165-70867728950e';
const fault = (on, answer, more = {}) => ({ ...on, answer, ...more });
const rowsFault = (on, rows) => fault(on, { rows });
// A definition row answered by the setting's id under its filter, whose name column says otherwise, or nothing, or is not text.
const NAMES = [['another name', { set: { uniquename: 'OtherSetting' } }], ['no name', { unset: ['uniquename'] }], ['a name of another type', { set: { uniquename: 7 } }]];
const isSettingFound = (l) => l.kind === 'corroborate' && l.key === 'setting' && l.facts && l.facts.rowId;

/** The record's line `n` (0-based) with `change(line)` applied and summed again, as the journal sums it. */
function reSumLine(m, n, change) {
  const file = H.recordFile(m);
  const text = fs.readFileSync(file, 'utf8').split('\n');
  const { sha256: _old, ...line } = JSON.parse(text[n]);
  change(line);
  text[n] = JSON.stringify({ ...line, sha256: crypto.createHash('sha256').update(JSON.stringify(line)).digest('hex') });
  fs.writeFileSync(file, text.join('\n'));
}

/** A rerun that stops on what it read: unresolved, nothing sent, the record kept byte for byte. */
async function stopsUnsent(m, what, opts) {
  const before = fs.readFileSync(H.recordFile(m));
  const r = await H.run(m, H.createArgs(), opts);
  H.assertUnresolved(m, r, what);
  assert.ok(fs.readFileSync(H.recordFile(m)).equals(before), `${what}: the record is kept byte for byte`);
  return r;
}

test('a setting row a rerun found is kept though a later read stops it, and the next rerun does not take a row put in its place', async () => {
  const m = H.machine();
  await H.run(m, H.createArgs(), { faults: [fault(SETTING_POST, KEYLESS), fault(PUBLISH, 'kill-after')] });
  assert.ok(!H.lines(H.recordFile(m)).some(isSettingFound), 'the first run names no setting row');
  const first = await H.run(m, H.createArgs(), { faults: [fault(MEMBER_READ, CODED)] });
  H.assertUnresolved(m, first, 'a rerun whose membership read is refused');
  const rowA = first.state.appSettings.map((s) => s.appsettingid.toLowerCase());
  assert.equal(rowA.length, 1, 'the environment holds one setting row');
  assert.deepEqual(H.lines(H.recordFile(m)).filter(isSettingFound).map((l) => l.facts.rowId), rowA, 'the setting row the stopped rerun found is kept in the record');
  const kept = fs.readFileSync(H.recordFile(m));
  // The read is answered again; the row is now another one (deleted and made again under the same definition, holding the same value).
  const second = await H.run(m, H.createArgs(), { org: { ...m.org, settingRows: 'replace' } });
  H.assertUnresolved(m, second, 'a rerun meeting a row put in place of the one found');
  assert.ok(second.result.error.includes(`not the row ${rowA[0]} this create bound`), `the row put in its place is declined: ${second.result.error}`);
  assert.ok(fs.readFileSync(H.recordFile(m)).equals(kept), 'the record is kept byte for byte');
  assert.notDeepEqual(second.state.appSettings.map((s) => s.appsettingid.toLowerCase()), rowA, 'the environment holds the other row, unrepaired');
});

test('a setting row a rerun found is kept though an earlier read stops it, and the next rerun does not take a row put in its place', async () => {
  const m = H.machine();
  await H.run(m, H.createArgs(), { faults: [fault(SETTING_POST, KEYLESS), fault(PUBLISH, 'kill-after')] });
  assert.ok(!H.lines(H.recordFile(m)).some(isSettingFound), 'the first run names no setting row');
  // The navigation is read before the setting, and this time its read is refused: the rerun stops there, after it proved the setting row.
  const first = await H.run(m, H.createArgs(), { faults: [fault(NAVIGATION_READ, CODED)] });
  H.assertUnresolved(m, first, 'a rerun whose navigation read is refused');
  assert.deepEqual(first.writes, [], 'the stopped rerun sends nothing');
  const rowA = first.state.appSettings.map((s) => s.appsettingid.toLowerCase());
  assert.equal(rowA.length, 1, 'the environment holds one setting row');
  assert.deepEqual(H.lines(H.recordFile(m)).filter(isSettingFound).map((l) => l.facts.rowId), rowA, 'the setting row a rerun stopped by an earlier read found is kept in the record');
  const kept = fs.readFileSync(H.recordFile(m));
  // The navigation is read again as the platform answers it; the setting row is now another one, holding the same value.
  const second = await H.run(m, H.createArgs(), { org: { ...m.org, settingRows: 'replace' } });
  H.assertUnresolved(m, second, 'a rerun meeting a row put in place of the one found');
  assert.ok(second.result.error.includes(`not the row ${rowA[0]} this create bound`), `the row put in its place is declined: ${second.result.error}`);
  assert.deepEqual(second.writes, [], 'nothing is sent to repair it');
  assert.ok(fs.readFileSync(H.recordFile(m)).equals(kept), 'the record is kept byte for byte');
  assert.notDeepEqual(second.state.appSettings.map((s) => s.appsettingid.toLowerCase()), rowA, 'the environment holds the other row, unrepaired');
});

// The machines of the manifest cases: a create killed once its navigation was made (a rerun resumes), and one whose navigation was refused
// and whose app was deleted by the SDK's rollback (a rerun begins the next attempt) - each in a solution of its own with two views pinned,
// and in a system solution.
const LEFT = {
  'resume': [fault(SITEMAP_POST, 'kill-after')],
  'next attempt': [fault(SITEMAP_POST, CODED)],
};
const SOLUTION = { custom: 'ContosoCore', system: 'Default' };

async function leftMachine(left, solution) {
  const m = H.machine({}, { views: true });
  await H.run(m, H.createArgs({ solution: SOLUTION[solution] }), { faults: LEFT[left] });
  const open = H.lines(H.recordFile(m))[0];
  assert.equal(open.kind, 'open', `${left} (${solution}): the record opens with its manifest`);
  if (left === 'next attempt') assert.ok(H.lines(H.recordFile(m)).some((l) => l.kind === 'rollback-settle' && l.disposition === 'A'), `${left}: the rollback closed`);
  return m;
}

test('a manifest re-summed to a shape no create writes is refused before anything is read or sent, on a resume and on a next attempt', async (t) => {
  const CHANGES = [
    ['a view listed twice', 'custom', 'a view is listed twice', (mf) => { mf.views.push(mf.views[0]); }],
    ['a page type on a system solution\'s record', 'system', 'page 0 is malformed', (mf) => { for (const p of mf.pages) p.type = H.PAGE_TYPE; }],
    ['two page types on one record', 'custom', 'page 1 is malformed', (mf) => { mf.pages[1].type = H.PAGE_TYPE + 1; }],
  ];
  for (const left of Object.keys(LEFT)) {
    for (const [what, solution, why, change] of CHANGES) {
      await t.test(`${what} (${left})`, async () => {
        const m = await leftMachine(left, solution);
        reSumLine(m, 0, (l) => change(l.manifest));
        const before = fs.readFileSync(H.recordFile(m));
        const r = await H.run(m, H.createArgs({ solution: SOLUTION[solution] }));
        H.assertUnresolved(m, r, `${what} (${left})`);
        assert.deepEqual(r.attempts, [], `${what} (${left}): no request at all, not even a read`);
        assert.ok(r.result.error.includes(`could not be read: the manifest: ${why}`), `${what} (${left}): the manifest is refused: ${r.result.error}`);
        assert.ok(fs.readFileSync(H.recordFile(m)).equals(before), `${what} (${left}): the record is kept byte for byte`);
      });
    }
  }
});

test('a manifest as a create writes it, summed again unchanged, still recovers: distinct views, a system solution, a solution of its own', async () => {
  for (const left of Object.keys(LEFT)) {
    for (const solution of Object.keys(SOLUTION)) {
      const m = await leftMachine(left, solution);
      reSumLine(m, 0, () => {});
      const r = await H.run(m, H.createArgs({ solution: SOLUTION[solution] }));
      assert.equal(r.code, 0, `${left} (${solution}): the rerun finishes: ${r.stdout}${r.stderr}`);
      assert.deepEqual(H.records(m), [], `${left} (${solution}): and removes its record`);
      H.assertOneFinishedApp(r.state, { solution: solution === 'custom', views: [H.VIEW_ACCOUNT, H.VIEW_CONTACT] });
    }
  }
});

test('a definition lookup whose row does not say it is the setting\'s stops the create before the setting is written', async (t) => {
  for (const [what, rows] of NAMES) {
    await t.test(what, async () => {
      const m = H.machine();
      const r = await H.run(m, H.createArgs(), { faults: [rowsFault(DEFINITIONS, rows)] });
      H.assertUnresolved(m, r, `a definition of ${what}`, { writes: r.writes });
      assert.ok(!r.writes.some((w) => /appsettings|AddSolutionComponent|PublishXml/.test(w)), `a definition of ${what}: neither the setting nor anything after it is sent: ${JSON.stringify(r.writes)}`);
      assert.deepEqual(r.state.appSettings, [], `a definition of ${what}: no setting row is made`);
      assert.ok(!H.lines(H.recordFile(m)).some((l) => l.key === 'setting' && l.kind !== 'announce'), `a definition of ${what}: no setting fact is recorded`);
    });
  }
});

test('a rerun whose definition read does not say it is the setting\'s does not take the setting row it finds', async (t) => {
  const left = H.machine();
  await H.run(left, H.createArgs(), { faults: [fault(SETTING_POST, KEYLESS), fault(PUBLISH, 'kill-after')] });
  for (const [what, rows] of NAMES) {
    await t.test(what, async () => {
      const m = H.cloneMachine(left);
      await stopsUnsent(m, `a definition of ${what}`, { faults: [rowsFault(DEFINITIONS, rows)] });
      assert.ok(!H.lines(H.recordFile(m)).some(isSettingFound), `a definition of ${what}: no setting row is taken`);
    });
  }
  const r = await H.run(H.cloneMachine(left), H.createArgs());
  assert.equal(r.code, 0, `the definition as the platform answers it: the rerun finishes: ${r.stdout}${r.stderr}`);
});

test('a rerun whose component read does not say the component is of the type asked for stops before it sends', async (t) => {
  // The create was stopped once its role association was answered and recorded: a rerun resumes from the setting.
  const left = H.machine();
  await H.run(left, H.createArgs(), { faults: [fault(ROLE_POST, 'a-point')] });
  const healthy = await H.run(H.cloneMachine(left), H.createArgs());
  assert.equal(healthy.code, 0, `the components as the platform answers them: the rerun finishes: ${healthy.stdout}${healthy.stderr}`);
  assert.ok(healthy.writes.length > 0, 'and sends what was left');
  for (const [what, rows] of [['another type', { set: { componenttype: 26 } }], ['no type', { unset: ['componenttype'] }], ['a type of another kind', { set: { componenttype: '62' } }]]) {
    await t.test(what, async () => {
      const m = H.cloneMachine(left);
      const r = await stopsUnsent(m, `a component of ${what}`, { faults: [rowsFault(COMPONENTS, rows)] });
      assert.ok(r.result.error.includes('components'), `a component of ${what}: the attachment is what could not be proved: ${r.result.error}`);
    });
  }
});

/** A first run whose preflight answer is shaped by `faults`: no app is sent, nothing is written, no record is made. */
async function refusedBeforeApp(what, faults) {
  const m = H.machine();
  const r = await H.run(m, H.createArgs(), { faults });
  assert.deepEqual(r.attempts.filter((a) => a.method === 'POST' && /\/appmodules$/.test(new URL(a.url).pathname)).map((a) => a.url), [], `${what}: no app is sent`);
  assert.deepEqual(r.writes, [], `${what}: nothing is written`);
  assert.deepEqual(H.records(m), [], `${what}: no record is made`);
  assert.notEqual(r.code, 0, `${what}: the create fails: ${r.stdout}${r.stderr}`);
  assert.equal(r.result && r.result.ok, false, `${what}: ${r.stdout}${r.stderr}`);
}

test('a preflight answer holding a row that is not the read\'s stops the create before its app is sent', async (t) => {
  const ROWS = [
    ['a column-less row among the pages', PAGES, {}],
    ['a row of a page not asked for', PAGES, { uxagentprojectid: FOREIGN_PAGE, name: 'Elsewhere', componentstate: 0 }],
    ['a column-less row beside the organization', ORGANIZATION, {}],
    ['a second organization', ORGANIZATION, { languagecode: 1036 }],
    ['a column-less row beside the solution', SOLUTIONS, {}],
  ];
  for (const [what, on, row] of ROWS) {
    for (const place of ['before', 'after']) await t.test(`${what} (${place} the rows)`, () => refusedBeforeApp(`${what} (${place} the rows)`, [rowsFault(on, { [place]: [row] })]));
  }
});

test('the pages as the platform answers them still make the create: a published page with its draft, a page without a name', async () => {
  const pair = H.machine();
  const r = await H.run(pair, H.createArgs(), { faults: [rowsFault(PAGES, { after: [{ uxagentprojectid: H.PAGE_A, name: 'Overview draft', componentstate: 1 }] })] });
  assert.equal(r.code, 0, `a published page with its draft: the create finishes: ${r.stdout}${r.stderr}`);
  const { sitemapId } = H.assertOneFinishedApp(r.state);
  const xml = r.state.sitemaps.find((s) => s.sitemapid.toLowerCase() === sitemapId).sitemapxml;
  assert.ok(xml.includes('Overview draft') && xml.includes('Details'), `the draft's name is the page's title: ${xml}`);
  const nameless = H.machine();
  const n = await H.run(nameless, H.createArgs(), { faults: [rowsFault(PAGES, { unset: ['name'] })] });
  assert.equal(n.code, 0, `pages without a name: the create finishes: ${n.stdout}${n.stderr}`);
  const nav = H.assertOneFinishedApp(n.state);
  const navXml = n.state.sitemaps.find((s) => s.sitemapid.toLowerCase() === nav.sitemapId).sitemapxml;
  assert.ok(navXml.includes(H.PAGE_A) && navXml.includes(H.PAGE_B) && !navXml.includes('Overview'), `each page is titled by its id: ${navXml}`);
});
