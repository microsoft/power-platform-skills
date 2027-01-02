'use strict'; // @test area=cli layer=entry kind=behaviour
// A kept create record against the command that reruns it (scripts/host/app-create-record.js ingressConflict). The record's file is named by
// the request, but its lines are checked only against their own checksums, so each case here changes ONE leaf of the record's open line and
// sums the line again: the record still reads as whole, and only its binding to the command can tell it is not this create's. Whatever the
// record left - a next attempt after either rollback, a resume, or a finished create whose record is only being removed - such a record is
// neither read from nor sent to: the rerun stops with the record's path, names the leaf, keeps the record byte for byte and makes no request.
// The same command, a command the record's key already treats as the same one, and a different command (its own record) still run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../helpers/app-rerun-harness.js');

const SITEMAP_POST = { method: 'POST', path: '^/sitemaps(\\?|$)' };
const ATTACH = { method: 'POST', path: '^/AddAppComponents$' };
const CODED = { status: 400, code: '0x80040216', message: 'The request was refused.' };
const REPLACED = '6d9f4f5b-8e7a-4b1c-8dae-4f5a6b7c8d9e';
const OTHER = '9e1d2c3b-4a5f-4e6d-8c7b-6a5f4e3d2c1b';

// What each first run leaves for the rerun. `retire`: the create finished and was killed as it removed its record.
const LEFT = {
  'a next attempt after a DELETE rollback': { faults: [{ ...SITEMAP_POST, answer: CODED }] },
  'a next attempt after a change-set rollback': { faults: [{ ...ATTACH, answer: CODED }] },
  'a resume after the navigation': { faults: [{ ...SITEMAP_POST, answer: 'kill-after' }] },
  'a finished create whose record is only being removed': { faults: [], killAtRetire: true },
};

/** The record's open line with `change(manifest)` applied and the line summed again, as the journal sums it. */
function reSum(m, change) {
  const file = H.recordFile(m);
  const text = fs.readFileSync(file, 'utf8').split('\n');
  const { sha256: _old, ...line } = JSON.parse(text[0]);
  change(line.manifest);
  text[0] = JSON.stringify({ ...line, sha256: crypto.createHash('sha256').update(JSON.stringify(line)).digest('hex') });
  fs.writeFileSync(file, text.join('\n'));
}

async function leftBy(left, args) {
  const m = H.machine();
  await H.run(m, args, { faults: LEFT[left].faults, killAtRetire: Boolean(LEFT[left].killAtRetire) });
  assert.equal(H.records(m).length, 1, `${left}: the record is kept: ${JSON.stringify(H.records(m))}`);
  return m;
}

/** The rerun of a record one leaf of which is not this command's: unresolved, the leaf named, the record unchanged, no request at all. */
// `leaf` null: the change contradicts the lines the record already holds after it (an operation the changed open line does not have), and the
// record is refused as unreadable before it is compared with the command - the same stop, with nothing read or sent either.
async function refusedAtIngress(m, args, what, leaf) {
  const file = H.recordFile(m);
  const before = fs.readFileSync(file);
  const posts = H.appPosts(m).length;
  const r = await H.run(m, args);
  H.assertUnresolved(m, r, what);
  assert.deepEqual(r.attempts, [], `${what}: no request at all, not even a read`);
  if (leaf) assert.ok(r.result.error.includes(`does not match this command`) && r.result.error.includes(`(${leaf})`), `${what}: the message names ${leaf}: ${r.result.error}`);
  else assert.ok(r.result.error.includes('could not be read: journal line'), `${what}: the record's own lines refuse it: ${r.result.error}`);
  assert.ok(fs.readFileSync(file).equals(before), `${what}: the record is kept byte for byte`);
  assert.equal(H.appPosts(m).length, posts, `${what}: no app is sent again`);
}

// The same request spelled another way must find the same record, or the rerun makes a second app. Off (the solution's name taken as typed in
// host/app-create-record.js recordFileOf): the rerun finds no record, and a second app is sent.
test('a rerun that names the solution in another letter case finds the same record and finishes the same app', async () => {
  const m = H.machine();
  await H.run(m, H.createArgs({ solution: 'ContosoCore' }), { faults: LEFT['a resume after the navigation'].faults });
  const [record] = H.records(m);
  const r = await H.run(m, H.createArgs({ solution: 'contosocore' }));
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  H.assertOneFinishedApp(r.state);
  assert.equal(H.appPosts(m).length, 1, 'one app is created');
  assert.deepEqual(H.records(m), [], `the record ${record} is the one it finished, and is gone`);
});

// Each part of a request, spelled in every way the ledger's comparison takes for the same request, and as another request.
test('a request names one record file however it is spelled, and another request another file', () => {
  const { recordFileOf } = require(path.join(H.PLUGIN_ROOT, 'scripts', 'host', 'app-create-record.js'));
  const input = { env: H.ENV, name: H.NAME, solution: 'ContosoCore', pageIds: [H.PAGE_A, H.PAGE_B], publish: true };
  const file = recordFileOf(input);
  for (const [what, same] of [
    ['the solution in lower case', { solution: 'contosocore' }], ['the solution in upper case', { solution: 'CONTOSOCORE' }],
    ['the environment in upper case with a slash', { env: `${H.ENV.toUpperCase()}/` }], ['the page ids in upper case', { pageIds: [H.PAGE_A.toUpperCase(), H.PAGE_B.toUpperCase()] }],
    ['an empty description', { description: '' }],
  ]) assert.equal(recordFileOf({ ...input, ...same }), file, what);
  for (const [what, other] of [
    ['another solution', { solution: 'ContosoExtras' }], ['another environment', { env: 'https://fabrikam.crm.dynamics.com' }], ['the name in another case', { name: H.NAME.toLowerCase() }],
    ['the pages in another order', { pageIds: [H.PAGE_B, H.PAGE_A] }], ['a description', { description: 'x' }], ['a draft', { publish: false }],
  ]) assert.notEqual(recordFileOf({ ...input, ...other }), file, what);
});

// One leaf each, in the open line's own terms. The record's other first-run facts (ids, the suffix, views, page types, the report) are its
// own and are not set from the command; a change to one of them that the command's leaves cannot see is the record's integrity, not this.
const MUTATIONS = [
  ['the app\'s name', '/manifest/app/name', (mf) => { mf.app.name = 'Fabrikam Payroll'; }],
  ['the app\'s description', '/manifest/app/description', (mf) => { mf.app.description = 'Something else'; }],
  ['whether it publishes', '/manifest/publish', (mf) => { mf.publish = !mf.publish; }],
  ['a page id replaced', '/manifest/pages', (mf) => { mf.pages[1].id = REPLACED; }],
  ['the pages reordered', '/manifest/pages', (mf) => { mf.pages.reverse(); mf.report.titles.reverse(); }],
  ['a page dropped', '/manifest/pages', (mf) => { mf.pages.pop(); mf.report.titles.pop(); }],
  ['a page twice', '/manifest/pages', (mf) => { mf.pages[1] = { ...mf.pages[0] }; mf.report.titles[1] = mf.report.titles[0]; }],
  ['another solution', '/manifest/solution/uniqueName', (mf) => { mf.solution.uniqueName = 'FabrikamCore'; }],
  // A system solution's record holds no page type (its create reads none), so the type goes with the flag: the record still loads, and the
  // command is what it disagrees with.
  ['a system solution in its place', '/manifest/solution/uniqueName', (mf) => { mf.solution.uniqueName = 'Default'; mf.solution.system = true; for (const p of mf.pages) p.type = null; }],
  ['the solution taken for a system solution', '/manifest/solution/system', (mf) => { mf.solution.system = true; for (const p of mf.pages) p.type = null; }],
  ['the unique name of another name', '/manifest/app/uniqueName', (mf) => { const u = `fabrikam_payroll_${mf.app.uniqueName.slice(-8)}`; mf.app.uniqueName = u; mf.sitemap.uniqueName = u; }],
  ['a unique name whose suffix is not hex', '/manifest/app/uniqueName', (mf) => { const u = `${mf.app.uniqueName.slice(0, -8)}zzzzzzzz`; mf.app.uniqueName = u; mf.sitemap.uniqueName = u; }],
  ['another client type', '/manifest/app', (mf) => { mf.app.clientType = 2; }],
  ['another form factor', '/manifest/app', (mf) => { mf.app.formFactor = 2; }],
  ['another navigation type', '/manifest/app', (mf) => { mf.app.navigationType = 1; }],
  ['another icon', '/manifest/app', (mf) => { mf.app.icon = OTHER; }],
  ['the navigation\'s name', '/manifest/sitemap/name', (mf) => { mf.sitemap.name = 'Fabrikam Payroll'; }],
  ['the navigation\'s unique name', '/manifest/sitemap/uniqueName', (mf) => { mf.sitemap.uniqueName = `${mf.app.uniqueName.slice(0, -8)}00000000`; }],
  ['the navigation XML', '/manifest/sitemap/xml', (mf) => { mf.sitemap.xml = mf.sitemap.xml.replace('IsProfile="false"', 'IsProfile="true"'); }],
  ['a title the navigation does not carry', '/manifest/sitemap/xml', (mf) => { mf.report.titles[0] = 'Elsewhere'; }],
  ['a language the navigation is not in', '/manifest/sitemap/xml', (mf) => { mf.report.languageCode = 1036; }],
];

// On a finished create's record the lines after the open line name every operation it made, so a change that takes one away is refused by the
// record itself first.
const REFUSED_BY_LATER_LINES = new Set(['whether it publishes', 'a page dropped', 'a system solution in its place', 'the solution taken for a system solution']
  .map((what) => `a finished create whose record is only being removed|${what}`));

test('a record one leaf of which is not this command\'s is neither read from nor sent to, whatever the first run left', { concurrency: 4 }, async (t) => {
  const args = H.createArgs();
  await Promise.all(Object.keys(LEFT).map((left) => t.test(left, { concurrency: 4 }, async (st) => {
    const m = await leftBy(left, args);
    await Promise.all([
      st.test('the same record, summed again: the create is finished', async () => {
        const c = H.cloneMachine(m);
        reSum(c, () => {});
        const r = await H.run(c, args);
        assert.equal(r.code, 0, `${left}: ${r.stdout}${r.stderr}`);
        H.assertOneFinishedApp(r.state);
        assert.deepEqual(H.records(c), [], 'the record is retired');
      }),
      ...MUTATIONS.map(([what, leaf, change]) => st.test(what, async () => {
        const c = H.cloneMachine(m);
        reSum(c, change);
        await refusedAtIngress(c, args, `${left}, ${what}`, REFUSED_BY_LATER_LINES.has(`${left}|${what}`) ? null : leaf);
      })),
    ]);
  })));
});

test('a draft create\'s record that says it publishes is not this command\'s', { concurrency: 4 }, async (t) => {
  const args = H.createArgs({ publish: false });
  await Promise.all(['a next attempt after a DELETE rollback', 'a resume after the navigation', 'a finished create whose record is only being removed'].map((left) => t.test(left, async () => {
    const m = await leftBy(left, args);
    reSum(m, (mf) => { mf.publish = true; });
    await refusedAtIngress(m, args, `${left}, publishes`, '/manifest/publish');
  })));
});

test('a rerun the record\'s key takes for the same command finishes the create', { concurrency: 4 }, async (t) => {
  const killed = [{ ...SITEMAP_POST, answer: 'kill-after' }];
  const finishes = async (what, first, rerun, check = (r) => H.assertOneFinishedApp(r.state)) => {
    const m = H.machine();
    await H.run(m, first, { faults: killed });
    assert.equal(H.records(m).length, 1, `${what}: the record is kept`);
    const r = await H.run(m, rerun);
    assert.equal(r.code, 0, `${what}: ${r.stdout}${r.stderr}`);
    check(r);
    assert.deepEqual(H.records(m), [], `${what}: the record is retired`);
  };
  const args = H.createArgs();
  await Promise.all([
    t.test('the page ids in upper case', () => finishes('page id case', args, args.map((a) => (a === H.PAGE_A || a === H.PAGE_B ? a.toUpperCase() : a)))),
    t.test('the environment in upper case with a trailing slash', () => finishes('environment spelling', args, args.map((a) => (a === H.ENV ? `${H.ENV.toUpperCase().replace('HTTPS', 'https')}/` : a)))),
    t.test('a solution asked for in other letters than the platform spells it', () => {
      const lower = H.createArgs({ solution: 'contosocore' });
      return finishes('solution case', lower, lower);
    }),
    // An empty --description is refused before anything else (it needs a value), so an omitted one is the record's '' in every case above.
    t.test('a description given on both runs', () => {
      const described = [...args, '--description', 'Quarterly account metrics'];
      return finishes('description', described, described);
    }),
  ]);
});

test('a different command has its own record and runs fresh, leaving the kept record as it was', async () => {
  const m = await leftBy('a resume after the navigation', H.createArgs());
  const file = H.recordFile(m);
  const before = fs.readFileSync(file);
  const r = await H.run(m, H.createArgs({ name: 'Fabrikam Payroll' }));
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.result.name, 'Fabrikam Payroll', r.stdout);
  assert.equal(r.writes[0], 'POST /appmodules', 'the other command makes its own app');
  assert.deepEqual(H.records(m), [require('node:path').basename(file)], 'only the kept record is there');
  assert.ok(fs.readFileSync(file).equals(before), 'the kept record is unchanged');
});
