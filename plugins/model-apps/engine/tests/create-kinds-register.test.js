'use strict'; // @test area=architecture layer=unit kind=guard
// The register of create kinds (engine/contract/create-kinds.json) accounts for every create call in the engine sources.
//
// A ratchet: the scan counts calls of the form `<receiver>.<method>(` in scripts/ (tests and the vendored bundle
// excluded) for the receivers the build sends creates through — `sdk`, `ctx.sdk`, `handle.sdk`, `provision`, `dry`, `seeder`,
// and an engine operation's `ports.<capability>` — and
// counts a call as a create when its method is named `create<Something>` or `importSolution`, OR is on the register's
// maintained list of methods that make something although their name does not say so (sample rows, solution membership,
// associations, role privileges, option values, app settings). A new create call, or one more of an existing call in a
// file, fails here until the register says how its id is chosen and how a lost answer is settled. Every method the scan
// sees, and every method the SDK's compatibility entry exposes, must be classified by the register as creating or not,
// so a method new to the plugin cannot slip past the list unread.
//
// Limits, stated so nobody reads more into a green run: a create made through another receiver name, through a method
// name built at run time, through a wrapper the scan does not know, or as a raw HTTP POST to an entity set is not seen.
// Counts are per file and call, not per line, so moving a call within its file needs no change here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.join(__dirname, '..', '..');
const REGISTER = require('../contract/create-kinds.json');
// While the fold is relaxed (scripts/tests/helpers/fold-switch.js), a call in a part of a module cut into a folder of its own
// (FOLD_SPLITS: host/sdk-build.js into lib/build-writer/) is counted under the file it was cut from, whose sites the register still
// names: the parts together must hold exactly the calls the file held, and the register is renamed to the parts at integration
// (MODEL_APPS_FOLD_STRICT=1 counts each part as its own file).
const fold = require('../../scripts/tests/helpers/fold-switch.js');
const fileKey = (rel) => (fold.relaxed() && fold.foldSplitOrigin(rel)) || rel;
// seeder is the sample-data step's view of the SDK that counts the writes it sends (entity-provision.js): its creates are the SDK's.
// `ports.<capability>` is an engine operation's port (engine/operations/*.js): an operation reaches the environment only through
// it, so its creates are made there and the entry script's port binding (`sdk.createSolution(` inside it) is a second site.
// The receiver is exactly `ports.` and one capability name, so a property chain ending in `ports` elsewhere is not swept in.
const CALL = /\b(?:sdk|provision|dry|seeder|ports\.[A-Za-z]\w*)\.(\w+)\(/g;
const NAMED_CREATE = /^(?:create[A-Z]\w*|importSolution)$/;
const METHODS = REGISTER.methods || { creates: [], doesNotCreate: {} };
const isCreating = (method) => NAMED_CREATE.test(method) || METHODS.creates.includes(method);
const notCreating = new Set(Object.values(METHODS.doesNotCreate || {}).flatMap((group) => group.methods));

function sourcesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['tests', 'vendor', 'node_modules'].includes(entry.name)) out.push(...sourcesUnder(full));
    } else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// Every `<receiver>.<method>(` call under `roots`: { creates: Map<"file|method", count>, methods: Set<method> }.
function scan(roots = [path.join(PLUGIN, 'scripts'), path.join(PLUGIN, 'engine')], files = roots.flatMap(sourcesUnder)) {
  const counts = new Map();
  const methods = new Set();
  for (const file of files) {
    const rel = fileKey(path.relative(PLUGIN, file).split(path.sep).join('/'));
    for (const m of fs.readFileSync(file, 'utf8').matchAll(CALL)) {
      methods.add(m[1]);
      if (!isCreating(m[1])) continue;
      const k = `${rel}|${m[1]}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  return { creates: counts, methods };
}

const unregistered = (found, known) => [
  ...[...found].filter(([k, n]) => known.get(k) !== n).map(([k, n]) => `${k}: ${n} in the sources, ${known.get(k) || 0} in the register`),
  ...[...known].filter(([k]) => !found.has(k)).map(([k, n]) => `${k}: ${n} in the register, none in the sources`),
];

function registered() {
  const counts = new Map();
  for (const kind of REGISTER.kinds) {
    for (const site of kind.sites) {
      const k = `${site.file}|${site.call}`;
      counts.set(k, (counts.get(k) || 0) + site.count);
    }
  }
  return counts;
}

test('every create call in the engine sources is in the register, with the same count', () => {
  const found = scan().creates;
  assert.deepEqual(unregistered(found, registered()), []);
  assert.ok(found.size >= 20, 'the scan sees the build\'s creates (a scan that sees nothing would pass vacuously)');
});

test('creates whose method name does not say so are counted: sample rows, membership, associations, privileges, option values, settings', () => {
  const found = scan().creates;
  for (const method of ['seedRecordGraph', 'addSolutionComponent', 'associateRecords', 'addEntityPrivilegesToRole', 'insertStatusValue', 'saveSettingValue']) {
    assert.ok([...found.keys()].some((k) => k.endsWith(`|${method}`)), `${method} is counted as a create`);
  }
});

test('the scan bites: a planted creating call with no register entry fails, by name pattern and by the maintained list', () => {
  const planted = path.join(__dirname, 'fixtures', 'create-scan', 'planted-creates.txt');
  const found = scan([], [planted]).creates;
  const problems = unregistered(found, new Map());
  assert.deepEqual(problems.map((p) => p.split(': ')[0]).sort(), [
    'engine/tests/fixtures/create-scan/planted-creates.txt|addSolutionComponent',
    'engine/tests/fixtures/create-scan/planted-creates.txt|createRecordsBulk',
    'engine/tests/fixtures/create-scan/planted-creates.txt|createSolution',
    'engine/tests/fixtures/create-scan/planted-creates.txt|seedRecordGraph',
  ]);
});

test('every SDK method the plugin calls, and every one its compatibility entry exposes, is classified as creating or not', () => {
  const src = fs.readFileSync(path.join(PLUGIN, 'engine', 'compat', 'sdk-v1-over-v2.js'), 'utf8');
  const placement = src.slice(src.indexOf('const PLACEMENT = {'), src.indexOf('};', src.indexOf('const PLACEMENT = {')));
  const exposed = [...placement.matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.ok(exposed.length > 80, 'the compatibility entry\'s methods were read');
  const all = new Set([...exposed, ...scan().methods]);
  assert.deepEqual([...all].filter((m) => !isCreating(m) && !notCreating.has(m)).sort(), [], 'a method neither on the creates list nor classified as not creating');
  assert.deepEqual(METHODS.creates.filter((m) => notCreating.has(m)), [], 'a method on both lists');
  for (const [why, group] of Object.entries(METHODS.doesNotCreate)) assert.ok(group.why && group.methods.length, why);
});

test('a kind\'s recovery class agrees with what the live run measured', () => {
  const { createPolicyFor } = require('../contract/resend-policy.js');
  for (const kind of REGISTER.kinds) {
    const entries = kind.subkinds ? kind.subkinds : kind.kind.split('|').map((k) => ({ kind: k, recoveryClass: kind.recoveryClass }));
    for (const e of entries) {
      const live = REGISTER.clientIds[e.kind] && REGISTER.clientIds[e.kind].live;
      if (!live || kind.recoveryClass === 'not-sent') continue;
      // A create the platform answered "not found" although it committed: its answers prove nothing, so it only holds.
      if (live.class === 'hold-only') assert.equal(e.recoveryClass, 'hold-only', `${kind.kind} (${e.kind}): live hold-only`);
      // A client id the platform ignores: the row is found by its unique key, never by the id.
      if (!live.idHonoured) {
        assert.ok(kind.recoverBy && /never by (?:the |its )?id/.test(kind.recoverBy), `${kind.kind}: says it is recovered by its key, never by id`);
        assert.throws(() => createPolicyFor(e.kind), { code: 'CREATE_KIND_REFUSED' });
      }
    }
  }
});

test('every entry names how its id is chosen and a recovery class', () => {
  for (const kind of REGISTER.kinds) {
    assert.ok(kind.kind && kind.idSource && kind.unknownOutcomeToday, JSON.stringify(kind));
    const classes = kind.subkinds ? kind.subkinds.map((s) => s.recoveryClass) : [kind.recoveryClass];
    for (const c of classes) assert.ok(REGISTER.classes.includes(c), `${kind.kind}: ${c}`);
    assert.ok(Array.isArray(kind.sites) && kind.sites.length, kind.kind);
  }
});

test('a create the platform cannot tell apart (no unique key) and with a random id is never classed as recoverable from the environment alone', () => {
  for (const kind of REGISTER.kinds) {
    if (kind.subkinds || kind.recoveryClass === 'not-sent') continue;
    if (kind.uniqueKey === null && /^client-random$|^server-minted$/.test(kind.idSource)) assert.notEqual(kind.recoveryClass, 'environment', kind.kind);
  }
});

// The register's record of client ids is graded evidence, not an assumption: every kind the build can send has an entry,
// each grade is one of three, and a grade above needs-live-proof cites a source the register lists. This pins the
// register's shape only — what a platform answers is measured by the live probe, never by this test.
test('every kind the build sends says what is known of its client id and duplicate answer, with sources', () => {
  const GRADES = ['documented', 'plugin-recorded', 'needs-live-proof'];
  const ANSWER = /^\d{3} 0x[0-9a-f]{8}$/;
  const LIVE_CLASSES = ['deterministic-id', 'unique-key', 'journal', 'hold-only'];
  const sent = new Set();
  for (const kind of REGISTER.kinds) {
    if (kind.recoveryClass === 'not-sent') continue;
    for (const name of kind.kind.split('|')) if (!kind.subkinds) sent.add(name);
    for (const sub of kind.subkinds || []) sent.add(sub.kind);
  }
  assert.deepEqual([...sent].filter((k) => !REGISTER.clientIds[k]), [], 'a sent kind with no clientIds entry');
  assert.deepEqual(Object.keys(REGISTER.clientIds).filter((k) => !sent.has(k)), [], 'a clientIds entry for a kind the register does not send');
  for (const [kind, e] of Object.entries(REGISTER.clientIds)) {
    assert.ok(e.key, `${kind}: key`);
    assert.ok(GRADES.includes(e.idAccepted) && GRADES.includes(e.duplicateRefused), `${kind}: grades`);
    for (const s of e.sources) assert.ok(REGISTER.clientIdSources[s], `${kind}: unknown source ${s}`);
    if (e.idAccepted !== 'needs-live-proof' || e.duplicateRefused !== 'needs-live-proof') assert.ok(e.sources.length, `${kind}: a grade above needs-live-proof cites a source`);
    assert.equal(e.duplicateRefused === 'needs-live-proof', e.duplicateAnswer === null, `${kind}: a recorded refusal names its answer, and only a recorded one does`);
    // Live verification is recorded with the run that made it, never as a bare flag.
    if (e.liveVerified !== false) assert.match(String(e.liveVerified), /^\d{4}-\d{2}-\d{2}$/, `${kind}: liveVerified is false or the date of the live run`);
    assert.equal(typeof e.resendWhenAbsent, 'boolean', `${kind}: resendWhenAbsent is a boolean`);
    if (e.liveVerified === false) {
      assert.equal(e.live, undefined, `${kind}: a live observation needs the date of its run`);
      assert.equal(e.resendWhenAbsent, false, `${kind}: re-sending on absence needs a live-verified refusal`);
      continue;
    }
    const L = e.live;
    assert.ok(L && typeof L === 'object', `${kind}: a live-verified kind records what the run observed`);
    assert.equal(typeof L.idHonoured, 'boolean', `${kind}: live.idHonoured`);
    assert.ok(Array.isArray(L.refusals) && L.refusals.every((a) => ANSWER.test(a)), `${kind}: live.refusals are "<status> <code>" answers`);
    assert.ok(Number.isInteger(L.raceRounds) && L.raceRounds >= 1 && typeof L.raceTwoObjects === 'boolean', `${kind}: live race`);
    assert.ok(L.nameKey === null || ANSWER.test(L.nameKey), `${kind}: live.nameKey is an answer or null`);
    for (const f of ['otherContent', 'recreateAfterDelete', 'membership']) assert.ok(typeof L[f] === 'string' && L[f], `${kind}: live.${f}`);
    assert.ok(LIVE_CLASSES.includes(L.class), `${kind}: live.class`);
    if (!L.idHonoured) assert.notEqual(L.class, 'deterministic-id', `${kind}: an id the platform replaces is not a deterministic id`);
    // The one rule that can make a second row when it is wrong: re-send on absence only where every same-id answer seen
    // was a refusal, no race left two rows, and other content under the id was refused rather than written.
    if (e.resendWhenAbsent) {
      assert.equal(L.class, 'deterministic-id', `${kind}: re-send needs a deterministic id`);
      assert.ok(L.idHonoured && !L.raceTwoObjects && L.refusals.length && L.refusals.every((a) => /^4\d\d /.test(a)), `${kind}: re-send needs every same-id answer to be a refusal`);
      assert.match(L.otherContent, /^refused /, `${kind}: re-send needs other content under the id to be refused`);
      // The evidence threshold: at least three race rounds, and a refusal that says "duplicate" for this kind. The
      // platform's generic "An unexpected error occurred." (0x80040216) answers many other failures too, so it is no
      // evidence that the second create was refused BECAUSE of the id.
      assert.ok(L.raceRounds >= 3, `${kind}: re-send needs at least three recorded race rounds (${L.raceRounds} recorded)`);
      assert.ok(L.refusals.every((a) => !/ 0x80040216$/.test(a)), `${kind}: re-send needs a kind-specific refusal, not the generic 0x80040216`);
      assert.equal(e.resendWithheld, undefined, `${kind}: a kind whose re-send is withheld does not re-send`);
    } else if (e.liveVerified !== false && L.class === 'deterministic-id' && L.idHonoured) {
      // A live-verified deterministic-id kind that does not re-send says why, so the evidence it lacks is visible.
      assert.ok(typeof e.resendWithheld === 'string' && e.resendWithheld, `${kind}: says why re-sending on absence is withheld`);
    }
  }
});

test('the resend policy takes resendWhenAbsent from the register, and an unknown or unverified kind holds', () => {
  const { resendWhenAbsentFor } = require('../contract/resend-policy.js');
  for (const [kind, e] of Object.entries(REGISTER.clientIds)) assert.equal(resendWhenAbsentFor(kind), e.resendWhenAbsent === true && Boolean(e.liveVerified), kind);
  assert.equal(resendWhenAbsentFor('no-such-kind'), false);
  assert.equal(resendWhenAbsentFor('constructor'), false);
  assert.ok(Object.values(REGISTER.clientIds).some((e) => e.liveVerified === false), 'some kinds are not live-verified, and must hold');
});
