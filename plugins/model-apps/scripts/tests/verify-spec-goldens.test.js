'use strict'; // @test area=build layer=unit kind=pin
// The verify pass (lib/verify-spec.js `verifySpec`), pinned against passes recorded from the code before it moved into the engine
// (golden/verify-spec-goldens.json.gz, made by engine/tests/helpers/verify-goldens-replay.js's encoding): every recorded pass,
// replayed over the reads it made, reports what it reported — or throws what it threw — and takes the same reads in the same
// order. The records are the passes this plugin's own tests make, chosen so that together they run every block of the pass and
// report every check kind both present and absent, with named scenarios (a clean app, a missing table, an unpublished form order,
// a managed app, non-ASCII names, a pass that throws, skipped and undecided checks) and three runs of the command line over the
// memory-budget fake (the small app with every optional section absent, non-ASCII names, and 200 forms with 200 views).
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
const { replay } = require('../../engine/tests/helpers/verify-goldens-replay.js');
const { verifySpec } = require('../lib/verify-spec.js');

const FIXTURE = path.join(__dirname, 'golden', 'verify-spec-goldens.json.gz');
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
  const normal = (value) => {
    let text = JSON.stringify(value);
    for (const d of made) for (const v of [d, d.replace(/\\/g, '/'), JSON.stringify(d).slice(1, -1)]) text = text.split(v).join('<appDir>');
    return JSON.parse(text);
  };
  return { fix, normal };
}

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
