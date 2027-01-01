'use strict'; // @test area=teardown layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The command line's teardown plan (its dry run), held to its differential oracle (helpers/teardown-plan-oracle.js): each case run as a
// maker runs it — its own process, token, socket and workspace, against a fake environment on loopback TLS — must answer exactly its
// approved record (the plan through the engine, derived from the case's golden): the exit code, both streams, and every request in
// the order it was dispatched, on every platform; and, on Windows (where the goldens were recorded), every file left in the work
// folder and every file-system mutation it attempted. Elsewhere those two are held to what they prove (helpers/teardown-plan-oracle.js,
// recordDifferences). The goldens were recorded from the command line before any of its plan moved (record-teardown-plan-oracle.js;
// never by a test); the older plan they were recorded from is retired, so they are fixed inputs here.
const oracle = require('../helpers/teardown-plan-oracle.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { onRoute } = require('../helpers/guarded-route.js');
const { recordWithoutKnownLookups, firstReadOf, refusedAtFirstRead, recordWithoutPreflight, assertRefusedInPreflight } = require('../helpers/known-lookups.js');

const { CASES, runCase, goldenFile, recordText, recordDifferences, fileEffectProblems, approvedRecord, approvedFile, approvedPin } = oracle;
const golden = (name) => JSON.parse(fs.readFileSync(goldenFile(name), 'utf8'));

let root;
test.before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-plan-oracle-test-')); });
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

// Since the switch the command line's plan is the engine's app.teardown.plan: each case must answer its approved record
// (helpers/teardown-plan-oracle.js approvedRecord: the golden with the approved differences only), whose digest its committed pin holds.
for (const name of Object.keys(CASES)) {
  test(`the command line's teardown plan through the engine, ${name}: its approved record (no file effect at all; the work folder as left)`, { timeout: 240000 }, async (t) => {
    assert.ok(fs.existsSync(goldenFile(name)), `${name} has a golden`);
    const approved = approvedRecord(name, golden(name));
    assert.ok(fs.existsSync(approvedFile(name)), `${name} has an approved pin (record it: node scripts/tests/record-teardown-plan-oracle.js)`);
    assert.equal(fs.readFileSync(approvedFile(name), 'utf8').replace(/\r\n/g, '\n'), `${JSON.stringify(approvedPin(approved), null, 2)}\n`);
    // Where the preview succeeds, the pages it would delete are exactly the apply's resolver's on the same inputs: it may refuse, never under-report.
    const ran = await runCase(CASES[name], { root, membership: true });
    if (ran.skipped) { t.skip(ran.skipped); return; }
    // Every read refused: the run is refused at the first question of its preflight, sent as often as the golden's first read was.
    if (name === 'unauthorized') { assertRefusedInPreflight(ran.record, approved.record); return; }
    ran.record = recordWithoutPreflight(ran.record);
    // The approved record is today's route's; on a guarded one the plan moves the page manifest last (helpers/guarded-route.js).
    // The goldens are older than the session's list of platform tables' collection names, whose lookups are no longer sent.
    // `unauthorized` was refused at such a lookup, so it is refused at the read the lookup was for.
    const expected = recordWithoutKnownLookups(refusedAtFirstRead(onRoute.golden(approved.record), firstReadOf(golden('pages'))));
    assert.deepEqual(recordDifferences(ran.record, expected, { before: ran.before, scratch: false }), []);
    if (process.platform === 'win32') assert.equal(recordText(ran.record), recordText(expected));
    assert.equal(!!ran.membership, approved.record.exit === 0, `${name}: compared with the apply's resolver whenever the plan succeeded`);
    if (['pages', 'pages-navigated', 'unrelated-names', 'teardown-receipt'].includes(name)) assert.equal(ran.membership.apply.length, 1, `${name}: the built page is one the apply deletes`);
  });
}

// The approved record is a golden with the declared differences ONLY: a record of the switched command line is refused for an
// attempted file effect even off Windows, and for any other change of a neutral field.
test('an approved record: no file effect on any platform, and every other field as derived', () => {
  const approved = approvedRecord('pages', golden('pages')).record;
  assert.deepEqual(approved.effects, []);
  // The guarded SDK's plan deletes the page manifest after the last step (manifest-last): the streams change by that move alone.
  const { stdout, stderr } = golden('pages');
  assert.deepEqual({ ...approved, effects: golden('pages').effects, stdout, stderr }, golden('pages'));
  assert.match(JSON.parse(approved.stdout).plan.at(-1), /^web resource \S+ \(page manifest\)$/);
  assert.match(approved.stderr, /\n\n▶ web-resources\n {2}\[27\/27\] ▢ web resource \S+ \(page manifest\)\n$/);
  const unnumbered = (text) => text.replace(/\[\d+\//g, '[').split('\n').filter((line) => line !== '' && line !== '▶ web-resources').sort();
  assert.deepEqual(unnumbered(approved.stderr), unnumbered(stderr), 'the same lines, moved and numbered again');
  for (const platform of ['linux', 'win32']) {
    assert.deepEqual(recordDifferences(approved, approved, { platform, scratch: false }), []);
    const scratched = { ...approved, effects: ['mkdtemp <work>/tmp/x-', '  = <mkdtemp1>', 'rm <mkdtemp1>'] };
    assert.ok(recordDifferences(scratched, approved, { platform, scratch: false }).includes('an attempted file effect: mkdtemp <work>/tmp/x-'), platform);
    assert.ok(recordDifferences({ ...approved, stdout: `${approved.stdout}x` }, approved, { platform, scratch: false }).includes('stdout'), platform);
  }
  const refused = approvedRecord('alias-receipt', golden('alias-receipt'));
  assert.deepEqual([refused.record.exit, refused.record.requests, JSON.parse(refused.record.stdout).ok], [1, [], false]);
  // More names than a hosted runtime's listing reads is no refusal of the command line's: its own limits are far higher.
  const overflow = approvedRecord('overflow', golden('overflow')).record;
  assert.deepEqual({ ...overflow, stdout: golden('overflow').stdout, stderr: golden('overflow').stderr }, { ...golden('overflow'), effects: [] });
  assert.deepEqual(approvedRecord('malformed-receipt', golden('malformed-receipt')).record.stdout.includes('<work>/'), false);
});

// What the goldens say about the plan as a whole, so a reader (and a later route) need not infer it: it sends reads only, every
// scratch folder it makes is tracked from its making and finally removed, and nothing is written in the workspace — every write it
// attempts is under the temporary folder.
test('every golden: GET requests only; every scratch folder made is tracked and finally removed; nothing in the workspace', () => {
  for (const name of Object.keys(CASES)) {
    if (!fs.existsSync(goldenFile(name))) continue;
    const record = golden(name);
    for (const line of record.requests) assert.match(line, /^GET https:\/\/contoso\.crm\.dynamics\.com\//, `${name}: ${line.slice(0, 100)}`);
    const left = Object.keys(record.files).filter((file) => file.startsWith('tmp/') && file !== 'tmp/');
    assert.deepEqual(left, [], `${name}: nothing is left in the temporary folder`);
    for (const line of record.effects) {
      assert.match(line, /^(?: {2}= <mkdtemp1>|\S+ (?:<work>\/tmp\/|<mkdtemp1>|fd:<mkdtemp1>))/, `${name}: a write outside the scratch: ${line}`);
    }
    assert.ok(record.effects.includes('rm <mkdtemp1>'), `${name}: the scratch is removed`);
    assert.deepEqual(fileEffectProblems(record), [], `${name}: the rule every platform is held to`);
  }
});

// The rule a run is held to off Windows, shown on a golden: the same run with the file effects another platform's temporary folder
// gives (no access-list probe, no hold, a `-<uid>` folder) answers its golden there and not on Windows; and each thing the file
// effects prove is still refused there — a changed stream, a write in the workspace, a file left in the temporary folder, a
// scratch no later effect names, one not removed, or one used after its removal.
test('off Windows a run is held to the neutral record exactly and to every scratch folder tracked and finally removed, nothing in the workspace', () => {
  const recorded = golden('pages');
  const before = { ...recorded.files };
  const posix = {
    ...recorded,
    effects: recorded.effects
      .filter((line) => !/power-platform-skills-acl-|\.hold-/.test(line))
      .map((line) => line.replace('/power-platform-skills-model-apps', '/power-platform-skills-model-apps-1000')),
  };
  assert.notDeepEqual(posix.effects, recorded.effects);
  assert.deepEqual(recordDifferences(posix, recorded, { before, platform: 'linux' }), []);
  assert.deepEqual(recordDifferences(posix, recorded, { before, platform: 'win32' }), ['effects']);
  assert.deepEqual(recordDifferences(recorded, recorded, { before, platform: 'win32' }), []);

  const differs = (change) => recordDifferences(change({ ...posix, files: { ...posix.files }, effects: [...posix.effects] }), recorded, { before, platform: 'linux' });
  assert.deepEqual(differs((r) => ({ ...r, stdout: `${r.stdout}x` })), ['stdout']);
  assert.deepEqual(differs((r) => ({ ...r, exit: 1 })), ['exit']);
  assert.deepEqual(differs((r) => ({ ...r, effects: [...r.effects, 'writeFile <work>/app/.maker-workspace/x.json'] })),
    ['a write outside the temporary folder: writeFile <work>/app/.maker-workspace/x.json']);
  assert.deepEqual(differs((r) => ({ ...r, effects: [...r.effects, 'open fd:<work>/app/app-spec.json r+'] })),
    ['a write outside the temporary folder: open fd:<work>/app/app-spec.json r+']);
  assert.deepEqual(differs((r) => { r.files['app/x.txt'] = { text: 'x' }; return r; }),
    ['the work folder outside its temporary folder is not as the case left it']);
  assert.deepEqual(differs((r) => { r.files['tmp/left.txt'] = { text: 'x' }; return r; }), ['left in the temporary folder: tmp/left.txt']);
  assert.deepEqual(differs((r) => ({ ...r, effects: r.effects.filter((line) => line !== 'rm <mkdtemp1>') })),
    ['<mkdtemp1> is not removed after its last use']);
  assert.deepEqual(differs((r) => ({ ...r, effects: [...r.effects, 'writeFile <mkdtemp1>/late'] })), ['<mkdtemp1> is not removed after its last use']);
  // A scratch folder made and never named again is tracked from its making: left behind, or removed with no effect naming it between.
  const madeAt = posix.effects.indexOf('  = <mkdtemp1>');
  const bare = [...posix.effects.slice(0, madeAt + 1), ...posix.effects.slice(madeAt + 1).filter((line) => !line.includes('<mkdtemp1>'))];
  assert.deepEqual(differs((r) => ({ ...r, effects: bare })),
    ['<mkdtemp1> is made and no later effect names a path in it', '<mkdtemp1> is not removed after its last use']);
  assert.deepEqual(differs((r) => ({ ...r, effects: [...bare, 'rm <mkdtemp1>'] })), ['<mkdtemp1> is made and no later effect names a path in it']);
  assert.deepEqual(differs((r) => ({ ...r, effects: [...r.effects, 'mkdtemp <work>/tmp/power-platform-skills-model-apps-1000/teardown-<pid>-', '  = <mkdtemp2>'] })),
    ['<mkdtemp2> is made and no later effect names a path in it', '<mkdtemp2> is not removed after its last use']);
  assert.deepEqual(differs((r) => ({ ...r, effects: r.effects.map((line) => line.replace(/^mkdtemp <work>\/tmp\/power-platform-skills-model-apps-1000\//, 'mkdtemp <work>/tmp/')) })),
    ['a scratch folder outside the plugin\'s temporary folder: mkdtemp <work>/tmp/teardown-<pid>-']);
});

// The effects spy itself: a write it is shown is in its log, in order, before it ran; a read is not; a folder mkdtemp made is named by
// its order; the process's streams and the spy logs are not in it.
test('the effects spy logs every attempted mutation, and only mutations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-effects-spy-'));
  try {
    const log = path.join(dir, 'log.json');
    fs.writeFileSync(path.join(dir, 'r'), 'read');
    const script = [
      "const fs = require('node:fs'); const path = require('node:path'); const d = process.argv[1];",
      "fs.readFileSync(path.join(d, 'r')); fs.readdirSync(d); fs.openSync(path.join(d, 'none'), 'a');",
      "const t = fs.mkdtempSync(path.join(d, 'x-')); fs.writeFileSync(path.join(t, 'f'), 'a'); fs.renameSync(path.join(t, 'f'), path.join(t, 'g'));",
      "try { fs.unlinkSync(path.join(d, 'missing')); } catch {} fs.rmSync(t, { recursive: true }); process.stdout.write('out');",
      "fs.promises.writeFile(path.join(d, 'p'), 'b').then(() => fs.writeSync(1, ''));",
    ].join('\n');
    const helper = path.join(SORTED_TESTS_DIR, 'helpers', 'fs-effects-preload.js');
    execFileSync(process.execPath, ['--require', helper, '-e', script, dir], { env: { ...process.env, FS_EFFECTS_LOG: log } });
    const lines = JSON.parse(fs.readFileSync(log, 'utf8')).map((line) => line.split(dir).join('<d>').replace(/\\/g, '/'));
    assert.deepEqual(lines, [
      'open <d>/none a', 'mkdtemp <d>/x-', '  = <mkdtemp1>', 'writeFile <mkdtemp1>/f', 'rename <mkdtemp1>/f -> <mkdtemp1>/g',
      'unlink <d>/missing', 'rm <mkdtemp1>', 'writeFile <d>/p',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
