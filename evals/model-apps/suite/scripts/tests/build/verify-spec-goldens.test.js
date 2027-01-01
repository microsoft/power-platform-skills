'use strict'; // @test area=build layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The verify pass (host/verify-spec.js `verifySpec`), pinned against passes recorded from the code before it moved into the engine
// (golden/verify-spec-goldens.json.gz, made by engine/tests/helpers/verify-goldens-replay.js's encoding): every recorded pass,
// replayed over the reads it made, reports what it reported — or throws what it threw — and takes the same reads in the same
// order. The records are the passes this plugin's own tests make, chosen so that together they run every block of the pass and
// report every check kind both present and absent, with named scenarios (a clean app, a missing table, an unpublished form order,
// a managed app, non-ASCII names, a pass that throws, skipped and undecided checks) and three runs of the command line over the
// memory-budget fake (the small app with every optional section absent, non-ASCII names, and 200 forms with 200 views). Six passes
// whose read reported more rows than it answered (the SDK's non-enumerable `hasMore`) pin the undecided outcomes; one pass, derived
// from a recorded one with each field-security and date-behaviour answer turned around and its report taken from the code before
// the move, pins the outcomes of those kinds no test recorded. One record's report was changed since: its form has three
// fields less than its automatic layout, which verify has said since it looks at what is on a form (form-subgrid-placement.test.js#30). Since verify says when a view is switched off, the recorded
// reads of one view ask for its `statecode` too; no recorded answer has one, and no report changed.
//
// The pass is read-only: the recorded read answers only the members the pass looked at when it was recorded, so a pass that
// reaches for any other member fails here, and every member a recorded pass called is a read.
//
// Paths: a record whose pass was handed an app folder holds `<appDir>`; the folder is made afresh under this test's own temporary
// folder, and the report is compared with both that folder and its real path (a macOS /var link, a Windows short name) put back
// as `<appDir>`, in either separator.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { replay } = require('../../../engine/tests/helpers/verify-goldens-replay.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'golden', 'verify-spec-goldens.json.gz');
const { records } = JSON.parse(zlib.gunzipSync(fs.readFileSync(FIXTURE)).toString('utf8'));

// Every member of `read` the recorded passes call. Each is a read: a lookup, a query or a retrieve; none creates, changes,
// publishes or deletes anything.
const READ_MEMBERS = Object.freeze([
  'alternateKeys', 'appEntityComponents', 'appMainForms', 'appRoleIds', 'appTheme', 'beginVerificationPass', 'choiceAttributes',
  'columnVisualization', 'commandBar', 'commandStates', 'configuration', 'dashboardComponents', 'dateBehaviors', 'declaredBpf',
  'declaredDashboard', 'declaredForm', 'declaredRule', 'endPageReads', 'entityPrivileges', 'entityRelationships', 'existenceIds',
  'fieldSecurity', 'findColumns', 'findTable', 'formDefaultState', 'formRow', 'formTopology', 'manifest', 'pageCode', 'pageCodes',
  'queryRecords', 'relationshipHolder', 'retrieveSetting', 'rolePrivileges', 'servedMainForms', 'sitemapPageIds', 'sitemapXml',
  'statusReasons', 'tableFlags', 'translationLabels', 'webResource',
]);

function appDirFixer(root, rec) {
  const made = [];
  const fix = (opts) => {
    if (!opts || opts.appDir !== '<appDir>') return opts;
    const dir = fs.mkdtempSync(path.join(root, 'app-'));
    for (const [rel, b64] of Object.entries(rec.appFiles || {})) {
      const abs = path.resolve(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(b64, 'base64'));
    }
    made.push(dir, fs.realpathSync.native(dir));
    return { ...opts, appDir: dir };
  };
  return { fix, normal: (value) => withAppDir(value, made) };
}

// Puts `<appDir>` back for each folder, in each spelling. The longest spelling goes first: on macOS the temporary folder
// /var/folders/… is reached through a link, and its real path /private/var/folders/… holds it, so replacing the shorter one first
// would leave `/private<appDir>`.
function withAppDir(value, dirs) {
  const spellings = dirs.flatMap((d) => [d, d.replace(/\\/g, '/'), JSON.stringify(d).slice(1, -1)]).sort((a, b) => b.length - a.length);
  let text = JSON.stringify(value);
  for (const v of spellings) text = text.split(v).join('<appDir>');
  return JSON.parse(text);
}

// Check kinds the pass only ever reports as absent: each is added with `present: false` alone, as the report of a problem (the page
// reads unable to run or the page identity unresolved, a page's code that would not read, a deployed page the spec does not declare,
// a column of another type, a surface whose job did not finish, too few rows for a view's declarations).
const FAILURE_ONLY = Object.freeze(['column-type', 'job-surface', 'page-code', 'page-extra', 'page-verify', 'view-content']);

test('every recorded pass reports what it reported, taking the same reads in the same order', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-goldens-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.ok(records.length > 150, `the goldens hold ${records.length} passes`);
  for (const rec of records) {
    const { fix, normal } = appDirFixer(root, rec);
    const got = await replay(rec, verifySpec, fix);
    const want = rec.report !== undefined ? { report: rec.report } : { error: rec.error };
    assert.deepEqual(normal(got.report !== undefined ? { report: got.report } : { error: got.error }), want, rec.source);
    assert.deepEqual(got.log.mismatches, [], `${rec.source}: reads the recorded pass did not make`);
    assert.deepEqual(got.log.unused(), [], `${rec.source}: reads the recorded pass made and this one did not`);
    assert.deepEqual(got.log.order, rec.order, `${rec.source}: the order of the reads`);
  }
});

test('the named scenarios are among the goldens', () => {
  const named = new Set(records.flatMap((r) => r.scenarios));
  for (const s of ['clean', 'missing table', 'unpublished layer', 'managed app', 'non-ASCII names', 'pass throws', 'environment skipped',
    'phase skipped', 'unverified', 'clean small app; every optional section absent', '200 forms and 200 views']) {
    assert.ok(named.has(s), s);
  }
});

test('a verify pass only reads: every member a recorded pass calls is a read', () => {
  const called = new Set(records.flatMap((r) => r.calls.map((c) => c.k)));
  assert.deepEqual([...called].filter((k) => !READ_MEMBERS.includes(k)), []);
  const writes = /^(create|update|delete|upsert|push|publish|write|save|add|remove|associate|disassociate|import|execute|set|assign|grant|revoke)/i;
  assert.deepEqual(READ_MEMBERS.filter((k) => writes.test(k)), []);
});

test('the memory-budget runs are labelled by what they hold', () => {
  const only = (label) => {
    const found = records.filter((r) => r.scenarios.includes(label));
    assert.equal(found.length, 1, label);
    return found[0];
  };
  const large = only('200 forms and 200 views');
  const forms = (large.spec.forms || []).length;
  const views = (large.spec.views || []).length;
  assert.ok(forms >= 200 && views >= 200, `${forms} forms, ${views} views`);
  assert.equal(large.report.checks.length, 1405);
  assert.equal(large.report.missing.length, 202);
  const small = only('clean small app; every optional section absent');
  assert.equal(small.spec.forms, undefined);
  assert.equal(small.spec.views, undefined);
  assert.equal(small.report.checks.length, 4);
  assert.deepEqual(small.report.missing, []);
  assert.equal(small.report.checks.filter((c) => /^(form|view)/.test(c.kind)).length, 0);
});

test('every check kind is reported both present and absent, but for the kinds that only report a problem', () => {
  const seen = new Map();
  for (const r of records) for (const c of (r.report && r.report.checks) || []) {
    if (!seen.has(c.kind)) seen.set(c.kind, new Set());
    seen.get(c.kind).add(c.present);
  }
  const oneSided = [...seen].filter(([, both]) => both.size < 2).map(([kind, both]) => `${kind}${[...both][0] ? '+' : '-'}`).sort();
  assert.deepEqual(oneSided, FAILURE_ONLY.map((k) => `${k}-`).sort());
});

test('a read that reports more rows than it answered (the non-enumerable hasMore) reaches the pass undecided', () => {
  const told = records.filter((r) => r.calls.some((c) => c.r && c.r.$h && c.r.$h.hasMore === true));
  const said = (pattern) => told.some((r) => (r.report.unverified || []).some((u) => pattern.test(u)) || r.report.checks.some((c) => pattern.test(c.detail)));
  assert.ok(said(/^business-process-flow:.*said more exist/), 'a process flow read that says more exist');
  assert.ok(said(/^business-rule:.*said more exist/), 'a business rule read that says more exist');
  assert.ok(said(/^view-content:.*the candidate read was incomplete/), 'a view read that says more exist');
  assert.ok(said(/more rows were reported/), 'too few view rows, with more reported');
});

test('each spelling of an app folder is put back, the longest first', () => {
  const dir = '/var/folders/x/app-1';
  const real = '/private/var/folders/x/app-1';
  assert.deepEqual(withAppDir({ a: `${real}/web/a.js`, b: `${dir}/b.js` }, [dir, real]), { a: '<appDir>/web/a.js', b: '<appDir>/b.js' });
  const win = 'C:\\Users\\RUNNER~1\\Temp\\app-1';
  assert.deepEqual(withAppDir({ a: `${win}\\a.js`, b: 'C:/Users/RUNNER~1/Temp/app-1/b.js' }, [win]), { a: '<appDir>\\a.js', b: '<appDir>/b.js' });
});
