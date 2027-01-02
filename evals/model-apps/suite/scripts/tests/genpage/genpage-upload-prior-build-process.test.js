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
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fixture = require('../fixtures/prior-build-turns.json');
const { SCENARIOS, RECORD, TURN, SOCKET_POINTS, runScenario, normalise } = require('../helpers/prior-build-turns.js');
// The earlier build's own refusals at the socket, raw and in the order they crossed it (helpers/prior-build-turns.js --record-socket, from its checkout).
const { withoutKnownLookups } = require('../helpers/known-lookups.js');
const socketFixture = withoutKnownLookups(require('../fixtures/prior-build-socket-traces.json'));
const { priorCompilerRecord } = require('../../../../../../plugins/model-apps/engine/features/pages/compiler-identity.js');
const provenance = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.provenance.json');
// The released plugin used for this fixture (SHIPPED_PLUGIN_COMMIT, its public commit): the provenance's alias names the compiler identity it recorded.
const { SHIPPED_IDENTITY, SHIPPED_PLUGIN_COMMIT } = require('../helpers/shipped-compiler-identity.js');
const { shippedBuilds } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/shipped-builds.js');
const { identityAlias } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/compiler-evidence.js');

const ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
// The earlier build asked for the platform tables' collection names; this one knows them (helpers/known-lookups.js).
const PRIOR = withoutKnownLookups(fixture.scenarios);
const scenario = (name) => SCENARIOS.find((s) => s.name === name);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prior-build-turns-'));
after(() => fs.rmSync(work, { recursive: true, force: true }));
let runs = 0;
// The update's read of the page and the read of the app's navigation run beside each other, so which of these two goes out first says nothing: the page's messages, or the
// app's sitemap components. The recording has the messages first; since SDK commit 67e8ded7d776 they leave one turn later. That one pair, side by side, is put in the
// recorded order; any other order, a missing or an extra read still differs.
const PAIR = [/^GET \/agentconversationmessages\?/, /^GET \/appmodulecomponents\?.*componenttype%20eq%2062$/];
function asRecorded(sent) {
  const out = [...sent];
  for (let i = 1; i < out.length; i += 1) if (PAIR[1].test(out[i - 1]) && PAIR[0].test(out[i])) { [out[i - 1], out[i]] = [out[i], out[i - 1]]; i += 1; }
  return out;
}
// The base marker also says what is known of the page's settings, and which compiled output the upload left (engine/state/genpage-base.js), which the earlier build's did not; the rest of it is as it was.
const withoutSettings = (files = {}) => Object.fromEntries(Object.entries(files).map(([name, text]) => {
  if (!name.endsWith('.genpage-base.json') || !JSON.parse(text).settings) return [name, text];
  const { settings, runtime, ...rest } = JSON.parse(text);
  return [name, `${JSON.stringify(rest, null, 2)}\n`];
}));
const run = (name, env, options = {}) => {
  const answer = runScenario(ROOT, scenario(name), path.join(work, String((runs += 1))), { prior: PRIOR, env, ...options });
  return { ...answer, files: withoutSettings(answer.files), sent: asRecorded(answer.sent) };
};

// The earlier builds this build's provenance names, as a later build that judged them equivalent would list them: the same entries with `compileEquivalent: true`.
const EQUIVALENT = { PLANT_IDENTITY_ALIASES: JSON.stringify(provenance.identityAliases.map((a) => ({ ...a, compileEquivalent: true }))) };
// The same entries as a build that judged them NOT equivalent would list them: the refusal cases hold whatever verdict the committed evidence gives today.
const NOT_EQUIVALENT = { PLANT_IDENTITY_ALIASES: JSON.stringify(provenance.identityAliases.map((a) => ({ ...a, compileEquivalent: false }))) };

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

test('the prior-build fixture is the earlier builds\' own answers, and their records name an identity this build lists once', () => {
  assert.deepStrictEqual(fixture.builds.length >= 1, true);
  assert.deepStrictEqual(Object.keys(PRIOR).sort(), SCENARIOS.map((s) => s.name).sort());
  // The released build of the fixtures is listed once, with the identity its turns stored; its verdict is the one its evidence gives
  // (vendor-build-hosting-steps.test.js), and the cases below plant each verdict explicitly.
  const released = provenance.identityAliases.filter((a) => require('node:util').isDeepStrictEqual(a.identity, SHIPPED_IDENTITY));
  assert.strictEqual(released.length, 1);
  assert.ok(shippedBuilds().includes(SHIPPED_PLUGIN_COMMIT));
  assert.ok(fixture.builds.includes(SHIPPED_PLUGIN_COMMIT), fixture.builds.join(', '));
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
    const [now, before] = [withoutIdentity(answer), withoutIdentity(PRIOR[name])];
    // The app's publish answered 503: the earlier build said that it failed, and it may have been applied. Only what is said of it differs - the code and the words.
    if (name.startsWith('paused')) {
      const [said, saidBefore] = [now, before].map((run) => (typeof run.stdout === 'string' ? JSON.parse(run.stdout) : run.stdout));
      assert.deepStrictEqual([said.code, saidBefore.code], ['publish-owed', 'GENPAGE_APP_PUBLISH_FAILED']);
      assert.match(said.error, /, but the app's publish is owed: .+ run the same command again /);
      now.stdout = { ...said, code: '', error: '' };
      before.stdout = { ...saidBefore, code: '', error: '' };
      assert.strictEqual(now.stderr.includes(said.error), before.stderr.includes(saidBefore.error));
      now.stderr = now.stderr.replace(said.error, '');
      // The base marker of the unfinished page also keeps the hashes of what was sent, which the run that finishes it is held to.
      const marker = Object.keys(now.files).find((name) => name.endsWith('.genpage-base.json'));
      const { sent, ...kept } = JSON.parse(now.files[marker]);
      assert.deepStrictEqual([kept.unfinished, Object.values(sent).filter(Boolean).length > 2], ['place', true]);
      now.files[marker] = `${JSON.stringify(kept, null, 2)}\n`;
      before.stderr = before.stderr.replace(saidBefore.error, '');
    }
    assert.deepStrictEqual(now, before);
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

// A retry publishes nothing before it has read the published copy (page-republish-rule.test.js), which the earlier build did not read: these reads, added in one place each, are
// taken out of the answer, and everything else has to be the earlier build's, in its order.
const PUBLISHED_READ = /^GET \/(?:uxagentprojects\([0-9a-f-]{36}\)\?\$select=uxagentprojectid,name$|appmodules\?|appmodulecomponents\?|sitemaps\?)/;
// The earlier build said of a page it found, sending no create, that its create's answer was lost. This one says that the page was there (genpage-backend.js takeOver).
const LOST = /the answer to creating page (\S+) was lost \(a create an earlier build sent under id ([0-9a-f-]{36}), whose outcome was never learned\), but reading the id it was created under \(\2\) showed that it had been written \u2014 so it was not sent again/;
const saidNow = (prior) => ({ ...prior, stdout: prior.stdout.replace(LOST, 'page $1 ($2) was there already, from an earlier create under this id, and was not live \u2014 so it was not sent again, only published') });
// Over a page of its own whose code someone changed, the earlier build said to read it and no more. This one names the way on and leaves a copy of that code (page-upload-ways.js changedCreate).
const WAY_ON = / Its history holds this turn, so this upload made it and someone changed its code since\. A copy .*? stays open: do not run it again\./;
function withoutWayOn(answer) {
  const { 'page.tsx.deployed.tsx': copy, ...files } = answer.files;
  if (copy === undefined) return answer;
  for (const stream of ['stdout', 'stderr']) assert.match(answer[stream], WAY_ON, stream);
  const { deployedCopy, ...said } = JSON.parse(answer.stdout.replace(WAY_ON, ''));
  assert.match(deployedCopy, /page\.tsx\.deployed\.tsx$/);
  return { ...answer, files, stdout: `${JSON.stringify(said)}\n`, stderr: answer.stderr.replace(WAY_ON, '') };
}
function beforePublishedReads(answer, prior) {
  const sent = [];
  const added = [];
  let at = prior.sent.length;
  for (const line of [...answer.sent].reverse()) {
    if (at > 0 && line === prior.sent[at - 1]) { sent.unshift(line); at -= 1; } else added.unshift(line);
  }
  assert.ok(added.length <= 5 && added.every((line) => PUBLISHED_READ.test(line)), `only reads of what is published are added: ${added.join(', ')}`);
  return { ...answer, sent };
}

for (const [name, shape] of Object.entries(RESUMED)) {
  test(`a turn the earlier build bound (${name}) is refused as an incomplete record when that build is not equivalent: reads only, nothing written`, () => {
    const answer = run(name, NOT_EQUIVALENT);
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

  test(`a turn the earlier build bound (${name}) resumes as that build's own run when this build lists it as equivalent - but that a retry reads what is published first`, () => {
    assert.deepStrictEqual(beforePublishedReads(withoutWayOn(run(name, EQUIVALENT)), PRIOR[name]), saidNow(PRIOR[name]));
  });
}

test('an update whose bind an earlier build\'s record wins sends the reads of a refusal before the bind, then only its read of the page it updates', () => {
  const before = PRIOR['retry-update-other-source'].sent;
  const answer = run('race-update', NOT_EQUIVALENT);
  assert.strictEqual(JSON.parse(answer.stdout).code, 'GENPAGE_TURN_STATE_INCOMPLETE');
  assert.deepStrictEqual(answer.sent.slice(0, before.length), before);
  const rest = answer.sent.slice(before.length);
  assert.ok(rest.length > 0, 'the update reads its page before it binds');
  // The page's row, its files and their contents, and its conversation: the read an update compares with the base marker, made before the bind.
  for (const line of rest) assert.match(line, /^GET \/(uxagentprojects\(55555555-5555-4555-8555-555555555555\)|uxagentprojectfiles|agentconversationmessages)[?(/]/);
});

// What the stop over a changed source says after naming the copy it made is not compared: that build named ways a bound turn refuses.
const withoutWays = (answer) => ({ ...answer, ...Object.fromEntries(['stdout', 'stderr'].map((stream) => [stream, answer[stream].replace(/(page\.tsx\.deployed\.tsx\. )[^"\n]*/, '$1')])) });
for (const name of ['retry-other-source', 'retry-update-other-source', 'retry-solution-other', 'race-other', 'race-update-other', 'retry-update-deployed-changed']) {
  test(`a turn the earlier build bound, run with another request or refused before the turn is looked at (${name}), answers as that build did`, () => {
    assert.deepStrictEqual(withoutWays(run(name)), withoutWays(PRIOR[name]));
  });
}

// ?? An equivalent earlier build's turn resumes on its own record, and makes no page ??
// A page create is `POST /uxagentprojects`, sent alone or as one operation of a `$batch` change set (runScenario `operations` lists both, the batch's
// operations indented). What a resumed turn may still write is what is left of it: the app's publish, its navigation and components, the solution it joins,
// and - for an update - the change set of the page the record names (its files' content, its own row, its conversation).
const PAGE_CREATE = /^\s*POST \/uxagentprojects(\?|$)/;
const resumedWrite = (pageId) => new RegExp('^(POST \\/(PublishXml|AddAppComponents|AddSolutionComponent|\\$batch)'
  + '|PATCH \\/sitemaps\\([0-9a-f-]{36}\\)(\\?.*)?'
  + `|  PATCH \\/uxagentprojectfiles\\([0-9a-f-]{36}\\)\\/filecontent|  PATCH \\/uxagentprojects\\(${pageId}\\)|  POST \\/agentconversationmessages)$`);
const writesOf = (lines) => lines.filter((line) => !/^\s*GET /.test(line));
// The record the run starts from: the earlier build's own, left in the folder (`from`) or found by the exclusive bind (`plant`).
const storedRecord = (name, answer) => (scenario(name).plant ? PRIOR[scenario(name).plant].files[RECORD] : answer.before[RECORD]);

// Held: the record is there before the bind. Bind loser: an update whose exclusive bind finds the record another run of it bound. `retry-page-differs` resumes
// on the record and then finds the page there is not the one its create sent: it is refused as diverged with nothing written, as the earlier build's run was.
for (const name of ['retry', 'retry-page-differs', 'retry-update', 'retry-solution-case', 'race-update']) {
  test(`a turn an equivalent earlier build bound (${name}) resumes on that build's record - its bytes, its page, its stored intent - and makes no page`, () => {
    const answer = run(name, EQUIVALENT, { operations: true });
    const stored = storedRecord(name, answer);
    assert.ok(stored, 'the run starts from the earlier build\'s record');
    assert.strictEqual(answer.status, PRIOR[name].status, answer.stdout);
    assert.strictEqual(answer.files[RECORD], stored, 'the record is byte for byte the one the earlier build wrote');
    const record = JSON.parse(stored);
    const out = JSON.parse(answer.stdout);
    assert.strictEqual(out.pageId, record.pageId);
    const writes = writesOf(answer.operations);
    if (name === 'retry-page-differs') {
      assert.strictEqual(out.code, 'GENPAGE_CREATE_DIVERGED');
      assert.deepStrictEqual(writes, []);
    } else {
      assert.strictEqual(answer.status, 0, answer.stdout);
      assert.deepStrictEqual(out.turn, { id: TURN, intent: record.intentSha256, formatVersion: record.formatVersion }, 'the intent answered is the stored one');
      assert.ok(writes.length > 0, 'what is left of the turn is written');
    }
    assert.deepStrictEqual(answer.operations.filter((op) => PAGE_CREATE.test(op)), [], 'no page create, alone or inside a change set');
    for (const op of writes) assert.match(op, resumedWrite(record.pageId));
    // Nothing is written before the step the turn resumes at: the writes are those the earlier build's own run of this retry made, in its order.
    assert.deepStrictEqual(writesOf(answer.sent), writesOf(PRIOR[name].sent));
  });
}

// The one equivalent resume that sends a page create: a pageless create whose exclusive bind finds the record another run bound, when the page that record
// names reads as absent. If an equivalent paused create reads the page as absent, it may retry under the saved page ID; absence does not prove the earlier
// request was never sent. This run sends the create under the record's page id and with its stored intent, as the earlier build's own run did; it is not a second
// page, because the page id and every row id are keys in one change set (an earlier create that lands first is collided with and adopted, one that lands last is
// rolled back: genpage-turn-real-bundle.test.js). Kept as it is today.
test('an equivalent create race whose record names a page that reads as absent retries the create, once, under the record\'s page id', () => {
  const stored = PRIOR[scenario('race').plant].files[RECORD];
  const record = JSON.parse(stored);
  assert.ok(!scenario('race').world.pages.some((p) => p.id === record.pageId), 'the planted record names a page the environment does not have');
  const { operations, ...answer } = run('race', EQUIVALENT, { operations: true });
  assert.deepStrictEqual(answer, PRIOR.race, 'as the earlier build\'s own run');
  assert.strictEqual(answer.files[RECORD], stored);
  assert.deepStrictEqual(JSON.parse(answer.stdout).turn, { id: TURN, intent: record.intentSha256, formatVersion: record.formatVersion });
  assert.deepStrictEqual(operations.filter((op) => PAGE_CREATE.test(op)), ['  POST /uxagentprojects'], 'one create, inside one change set');
  const batch = operations.indexOf('POST /$batch');
  const parts = operations.slice(batch + 1, operations.findIndex((op, i) => i > batch && !op.startsWith('  ')));
  assert.ok(parts.includes('  POST /uxagentprojects') && parts.includes(`  PATCH /uxagentprojects(${record.pageId})`), parts.join('\n'));
  assert.strictEqual(operations.filter((op) => op === 'POST /$batch').length, 1);
});

// ?? At the socket: a refused earlier build's turn is refused before any write, after the reads needed to identify the turn ??
// The script's own HTTP client and Node transport, over an in-memory socket to the fake (runScenario `socket`): every request the process sends to the service is
// read off that socket, and any other way out is refused and recorded (`physical`). The alias the run is given is the one the vendor build decides from the
// compile evidence (compiler-evidence.js identityAlias): this build's evidence on one side, and on the other the same with ONE value changed - the shipped
// core's bytes, the shipped Node adapters' bytes, the TypeScript compiler's version, or its bytes alone. Each is not equivalent, and is refused at the held check (`retry`), the
// bind check (`race-update`) and the race check (`race`) with nothing but the reads that come before the turn is looked at - the same reads the earlier
// build made before its own refusal there. Those reads are sent: the request the record is compared with is made from them (the app, the base language and,
// for an update, the page it updates).
// Kept in the order sent, not sorted: the order of the reads is part of what is compared. Each refusal's raw trace is held to the EARLIER build's own trace at the
// same point (fixtures/prior-build-socket-traces.json), recorded from its checkout - not to another run of this build, which would move with it.
const decoded = (lines) => lines.map((line) => decodeURIComponent(line.replace(/ [0-9a-f]{64}$/, '')));
const pinnedSocket = (name) => socketFixture.traces[RESUMED[name]];

test('the earlier build\'s socket traces are its own, recorded from the released build, and are the reads its in-process trace holds', () => {
  assert.ok(socketFixture.builds.includes(SHIPPED_PLUGIN_COMMIT), socketFixture.builds.join(', '));
  assert.deepStrictEqual(Object.keys(socketFixture.traces).sort(), [...SOCKET_POINTS].sort());
  for (const point of SOCKET_POINTS) {
    const trace = socketFixture.traces[point];
    assert.ok(trace.length > 0 && trace.every((line) => /^GET \//.test(line)), point);
    // Two recordings of the earlier build, one in the process and one at the socket: the same reads; in the same order where nothing runs concurrently.
    assert.deepStrictEqual([...decoded(trace)].sort(), [...decoded(PRIOR[point].sent)].sort(), point);
    if (point !== 'race-update-other') assert.deepStrictEqual(decoded(trace), decoded(PRIOR[point].sent), point);
  }
  // The update's concurrent reads cross the socket in another order than the process handed them on: the pin is what makes that order compared.
  assert.notDeepStrictEqual(decoded(socketFixture.traces['race-update-other']), decoded(PRIOR['race-update-other'].sent));
});
const MUTATIONS = {
  'shipped core': (e) => { e.coreSha256 = 'a'.repeat(64); },
  'shipped Node adapters': (e) => { e.nodeSha256 = 'b'.repeat(64); },
  'TypeScript version': (e) => { e.typescriptVersion = '0.0.1'; },
  'TypeScript bytes': (e) => { e.typescriptSha256 = 'e'.repeat(64); },
};
const planted = (alias) => ({ PLANT_IDENTITY_ALIASES: JSON.stringify([alias]) });
// This build's refusal, at the socket, of a turn bound to another request at the same point (RESUMED): run once per point.
const atSocket = new Map();
const sameRequestRefusalAtSocket = (name) => {
  if (!atSocket.has(name)) {
    const answer = run(RESUMED[name], {}, { socket: true });
    assert.strictEqual(JSON.parse(answer.stdout).code, 'GENPAGE_TURN_ID_REUSED');
    assert.deepStrictEqual(writesOf(answer.socket), []);
    atSocket.set(name, answer.socket);
  }
  return atSocket.get(name);
};
for (const [what, mutate] of Object.entries(MUTATIONS)) {
  const prior = JSON.parse(JSON.stringify(provenance.compilerEvidence));
  mutate(prior);
  const alias = identityAlias(SHIPPED_IDENTITY, prior, provenance.compilerEvidence);
  for (const name of ['retry', 'race-update', 'race']) {
    test(`at the socket: an earlier build whose ${what} differs is not equivalent, and its turn (${name}) is refused before any write, after the reads needed to identify the turn`, () => {
      assert.strictEqual(alias.compileEquivalent, false);
      const answer = run(name, planted(alias), { socket: true });
      const refusal = priorCompilerRecord(TURN);
      const out = JSON.parse(answer.stdout);
      assert.strictEqual(answer.status, 1);
      assert.strictEqual(out.code, 'GENPAGE_TURN_STATE_INCOMPLETE');
      assert.strictEqual(out.error, refusal.message, 'the same advice');
      assert.strictEqual(answer.stderr, `${refusal.message}\n`);
      assert.deepStrictEqual(answer.physical, [], 'nothing left the process another way');
      assert.deepStrictEqual(writesOf(answer.socket), [], 'not one write crossed the socket');
      // The reads in the order they crossed the socket, unsorted: the same reads, in the same order, as this build's refusal at the same point of a
      // turn bound to ANOTHER request - whose own trace is the earlier build's, read for read and in order (the refusal tests above) - so no read
      // is added, dropped or moved by the refusal. At the socket, reads the command makes concurrently (an update's page files beside the app's
      // components and navigation) cross in the order the transport carries them, which is why the reference is taken at the socket too; the
      // earlier build's own trace is the same reads.
      const reference = decoded(sameRequestRefusalAtSocket(name));
      assert.deepStrictEqual(decoded(answer.socket), reference, 'the reads that come before the turn is looked at, and only those, in order');
      assert.deepStrictEqual(answer.socket, pinnedSocket(name), 'raw and in order, the reads the earlier build sent at the socket before its own refusal there');
      assert.deepStrictEqual([...decoded(answer.socket)].sort(), [...decoded(PRIOR[RESUMED[name]].sent)].sort(), 'the reads the earlier build made there');
      if (name !== 'race-update') assert.deepStrictEqual(decoded(answer.socket), decoded(PRIOR[RESUMED[name]].sent), 'with no concurrent reads, in the earlier build\'s own order');
      assert.ok(answer.socket.every((line) => line.startsWith('GET ')), answer.socket.join('\n'));
      const plant = scenario(name).plant;
      assert.deepStrictEqual(answer.files, plant ? { ...answer.before, [RECORD]: PRIOR[plant].files[RECORD] } : answer.before);
    });
  }
}
// Every reordering of the bind loser's reads - two reads swapped anywhere, the same swap in both of this build's runs, as one change to its scheduling would make -
// is caught by the earlier build's pinned trace, though the two runs of this build still agree with each other.
test('at the socket: every swap of two of the bind loser\'s reads differs from the earlier build\'s pinned trace', () => {
  const pinned = pinnedSocket('race-update');
  let swaps = 0;
  for (let i = 0; i < pinned.length; i += 1) {
    for (let j = i + 1; j < pinned.length; j += 1) {
      if (pinned[i] === pinned[j]) continue;
      const moved = [...pinned];
      [moved[i], moved[j]] = [moved[j], moved[i]];
      assert.notDeepStrictEqual(moved, pinned);
      swaps += 1;
    }
  }
  assert.ok(swaps > 200, String(swaps));
});
test('at the socket: with the same evidence on both sides the alias is equivalent, and the turn resumes - its writes cross the socket', () => {
  const alias = identityAlias(SHIPPED_IDENTITY, provenance.compilerEvidence, provenance.compilerEvidence);
  assert.strictEqual(alias.compileEquivalent, true);
  const { socket, ...answer } = run('retry', planted(alias), { socket: true });
  assert.deepStrictEqual(beforePublishedReads(answer, PRIOR.retry), saidNow(PRIOR.retry));
  assert.deepStrictEqual(writesOf(socket), writesOf(PRIOR.retry.sent).map((line) => line.replace(/ [0-9a-f]{64}$/, '')));
});
