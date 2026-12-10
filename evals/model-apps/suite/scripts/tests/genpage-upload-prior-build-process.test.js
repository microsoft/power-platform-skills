'use strict'; // @test area=genpage layer=entry kind=behaviour
// A page upload under a turn, as a whole process, by THIS build of the vendored SDK core against the builds before it (fixtures/prior-build-turns.json, recorded by
// helpers/prior-build-turns.js from their own checkouts). The core's build changed its page compile identity (compiler-identity.js), so the rule the command
// line keeps is, field by field - exit code, stdout, stderr, every request handed to the service, every send that left the process, and the files left in
// the run's folder:
//   - a NEW turn does what the earlier build did; only stdout's `turn.intent` and the turn record's `requestSha256` / `intentSha256` differ (the identity is
//     part of the request);
//   - a turn the earlier build bound, resumed with the same request: when the provenance lists that build as EQUIVALENT (identityAliases), it resumes on its
//     own record exactly as the earlier build's own retry did, the record and its intent unchanged; when it does not, it is refused as an incomplete record
//     (GENPAGE_TURN_STATE_INCOMPLETE and the advice to look first, exit 1) after only the reads that come before the turn is bound, nothing written and the
//     record left as it was - never as another request (GENPAGE_TURN_ID_REUSED), which would invite a second create under a new id;
//   - the same when the earlier build's record wins the exclusive bind of a new run (a race), for a create and for an update - whose read of the page it
//     updates comes before the bind, so it is made before the record that won is seen, as the earlier build made it;
//   - a turn that is NOT the same request, or a refusal that comes before the turn is looked at (the deployed page changed), answers as the earlier build did.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fixture = require('./fixtures/prior-build-turns.json');
const { SCENARIOS, RECORD, TURN, runScenario, normalise } = require('./helpers/prior-build-turns.js');
const { priorCompilerRecord } = require('../../../../../plugins/model-apps/engine/features/pages/compiler-identity.js');
const provenance = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.provenance.json');

const ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const PRIOR = fixture.scenarios;
const scenario = (name) => SCENARIOS.find((s) => s.name === name);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prior-build-turns-'));
after(() => fs.rmSync(work, { recursive: true, force: true }));
let runs = 0;
const run = (name, env) => runScenario(ROOT, scenario(name), path.join(work, String((runs += 1))), { prior: PRIOR, env });

// The earlier builds this build's provenance names, as a later build that judged them equivalent would list them: the same entries with `equivalent: true`.
const EQUIVALENT = { PLANT_IDENTITY_ALIASES: JSON.stringify(provenance.identityAliases.map((a) => ({ ...a, equivalent: true }))) };

// A run's answer with the three fields a new turn may change set aside - the turn's intent on stdout and the record's request and
// intent hashes, because the compiler's identity is part of the request - so the rest can be compared whole.
function withoutIdentity(answer) {
  const out = JSON.parse(JSON.stringify(answer));
  const stdout = JSON.parse(out.stdout);
  if (stdout.turn) stdout.turn.intent = '<intent>';
  out.stdout = JSON.stringify(stdout);
  if (out.files[RECORD]) out.files[RECORD] = out.files[RECORD].replace(/"(requestSha256|intentSha256)": "[0-9a-f]{64}"/g, '"$1": "<sha256>"');
  return out;
}

test('the prior-build fixture is the earlier builds\' own answers, and their records name the identity this build lists as not equivalent', () => {
  assert.deepStrictEqual(fixture.builds.length >= 1, true);
  assert.deepStrictEqual(Object.keys(PRIOR).sort(), SCENARIOS.map((s) => s.name).sort());
  assert.strictEqual(provenance.identityAliases.length, 1);
  assert.strictEqual(provenance.identityAliases[0].equivalent, false);
  // The paused create is a real pause: the page was made, the app's publish was not, and a record was left to resume.
  assert.strictEqual(PRIOR.paused.status, 1);
  assert.strictEqual(JSON.parse(PRIOR.paused.stdout).code, 'GENPAGE_APP_PUBLISH_FAILED');
  assert.ok(PRIOR.paused.files[RECORD]);
  assert.strictEqual(PRIOR.retry.status, 0);
});

// The answers are recorded on one platform and compared on every other, so a path under the run's folder is written with `/` whatever the
// platform's separator - on stderr as printed, in the JSON line escaped once, in an error quoted inside it escaped twice - and nothing else
// is touched: another backslash in the message, or a name that differs, still differs.
test('the scrub writes a path under the run\'s folder the same way from Windows and from POSIX, plain and JSON-escaped, and only that', () => {
  const posix = '/tmp/prior-build-turns-x/3';
  const win = 'C:\\Users\\maker\\AppData\\Local\\Temp\\prior-build-turns-x\\3';
  const said = (dir, sep, name = 'page.tsx') => {
    const stderr = `versus ${[dir, name].join(sep)}) - a copy is at ${[dir, 'app', `${name}.deployed.tsx`].join(sep)}. Merge it.\n`;
    const stdout = JSON.stringify({ deployedCopy: [dir, `${name}.deployed.tsx`].join(sep), error: stderr });
    return [stderr, stdout, JSON.stringify({ quoted: stdout })];
  };
  const fromPosix = said(posix, '/').map((text) => normalise(text, posix, '/'));
  assert.deepStrictEqual(said(win, '\\').map((text) => normalise(text, win, '\\')), fromPosix);
  assert.strictEqual(fromPosix[0], 'versus <dir>/page.tsx) - a copy is at <dir>/app/page.tsx.deployed.tsx. Merge it.\n');
  assert.strictEqual(JSON.parse(JSON.parse(fromPosix[2]).quoted).deployedCopy, '<dir>/page.tsx.deployed.tsx');
  assert.notDeepStrictEqual(said(win, '\\', 'other.tsx').map((text) => normalise(text, win, '\\')), fromPosix, 'another file is another answer');
  // A JSON-escaped newline right after the folder is not a separator, and a backslash that does not follow the folder is the message's own.
  assert.strictEqual(normalise(JSON.stringify(`${win}\nnext`), win, '\\'), JSON.stringify('<dir>\nnext'));
  assert.strictEqual(normalise(`a\\b at ${win}\\c`, win, '\\'), 'a\\b at <dir>/c');
  assert.strictEqual(normalise(`a\\b at ${posix}/c`, posix, '/'), 'a\\b at <dir>/c');
});

test('no recorded answer holds a platform\'s separator after the run\'s folder', () => {
  // stderr and the files as written; stdout's JSON line read back, so a backslash right after the folder can only be a separator.
  const leaves = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : []);
  const texts = Object.values(PRIOR).flatMap((answer) => [answer.stderr, ...Object.values(answer.files), ...Object.values(answer.before), ...leaves(JSON.parse(answer.stdout))]);
  assert.deepStrictEqual(texts.filter((text) => /<dir>\\/.test(text)), []);
});

for (const name of ['create', 'update', 'paused', 'solution', 'solution-missing', 'paused-solution']) {
  test(`a new turn (${name}) answers as the earlier build did, but for its intent and the record's two request hashes`, () => {
    const answer = run(name);
    assert.deepStrictEqual(answer.physical, []);
    assert.deepStrictEqual(withoutIdentity(answer), withoutIdentity(PRIOR[name]));
    if (answer.files[RECORD]) {
      const record = JSON.parse(answer.files[RECORD]);
      assert.notStrictEqual(record.requestSha256, JSON.parse(PRIOR[name].files[RECORD]).requestSha256, 'the compiler identity is part of the request');
      assert.strictEqual(JSON.parse(answer.stdout).turn.intent, record.intentSha256);
    }
  });
}

// Each resumes a record the earlier build bound for the same request. The refusal has the keys the earlier build's own refusal of a turn bound to ANOTHER
// request has at the same point (`retry-*-other*` for a record found before the bind, `race-other` and `race-update-other` for one that wins it): the same shape, other words, and the very requests that refusal
// made - the reads before the turn is looked at, so a refusal that came later (after the page or the update read) sends more and fails.
const RESUMED = {
  retry: 'retry-other-source', 'retry-page-differs': 'retry-other-source', 'retry-update': 'retry-update-other-source', 'retry-solution-case': 'retry-solution-other',
  race: 'race-other', 'race-update': 'race-update-other',
};

for (const [name, shape] of Object.entries(RESUMED)) {
  test(`a turn the earlier build bound (${name}) is refused as an incomplete record when that build is not equivalent: reads only, nothing written`, () => {
    const answer = run(name);
    const refusal = priorCompilerRecord(TURN);
    assert.strictEqual(answer.status, 1);
    assert.strictEqual(answer.stderr, `${refusal.message}\n`);
    const out = JSON.parse(answer.stdout);
    const reference = JSON.parse(PRIOR[shape].stdout);
    assert.strictEqual(reference.code, 'GENPAGE_TURN_ID_REUSED');
    assert.strictEqual(out.code, 'GENPAGE_TURN_STATE_INCOMPLETE');
    assert.strictEqual(out.error, refusal.message);
    assert.deepStrictEqual(Object.keys(out).sort(), Object.keys(reference).sort());
    for (const key of Object.keys(reference).filter((k) => !['error', 'code'].includes(k))) assert.deepStrictEqual(out[key], reference[key], key);
    assert.deepStrictEqual(answer.physical, []);
    assert.ok(answer.sent.every((line) => line.startsWith('GET ')), `only reads were sent: ${answer.sent.filter((l) => !l.startsWith('GET ')).join(', ')}`);
    assert.deepStrictEqual(answer.sent, PRIOR[shape].sent, 'the reads are the ones the earlier build made before its own refusal at that point');
    // A run that lost the bind finds the winner's record there; it is left as the winner wrote it.
    const planted = scenario(name).plant;
    assert.deepStrictEqual(answer.files, planted ? { ...answer.before, [RECORD]: PRIOR[planted].files[RECORD] } : answer.before, 'the record and every other file are as they were');
  });

  test(`a turn the earlier build bound (${name}) resumes exactly as that build's own run when this build lists it as equivalent`, () => {
    assert.deepStrictEqual(run(name, EQUIVALENT), PRIOR[name]);
  });
}

test('an update whose bind an earlier build\'s record wins sends the reads of a refusal before the bind, then only its read of the page it updates', () => {
  const before = PRIOR['retry-update-other-source'].sent;
  const answer = run('race-update');
  assert.strictEqual(JSON.parse(answer.stdout).code, 'GENPAGE_TURN_STATE_INCOMPLETE');
  assert.deepStrictEqual(answer.sent.slice(0, before.length), before);
  const rest = answer.sent.slice(before.length);
  assert.ok(rest.length > 0, 'the update reads its page before it binds');
  // The page's row, its files and their contents, and its conversation: the read an update compares with the base marker, made before the bind.
  for (const line of rest) assert.match(line, /^GET \/(uxagentprojects\(55555555-5555-4555-8555-555555555555\)|uxagentprojectfiles|agentconversationmessages)[?(/]/);
});

for (const name of ['retry-other-source', 'retry-update-other-source', 'retry-solution-other', 'race-other', 'race-update-other', 'retry-update-deployed-changed']) {
  test(`a turn the earlier build bound, run with another request or refused before the turn is looked at (${name}), answers as that build did`, () => {
    assert.deepStrictEqual(run(name), PRIOR[name]);
  });
}
