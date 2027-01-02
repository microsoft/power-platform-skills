'use strict'; // @test area=gates layer=root kind=behaviour
// A schedule replay drives the explicit gates' marks (helpers/schedule-replay.js mark): a workflow effect's dispatch mark is
// a completion the replay holds, so the order of the mark against another completion — the scope's close, here — is the
// schedule's, and each order replays exactly. And the replay's offers above a gate: a request a wrapper holds on a pending
// mark is held, not refused.
// The replay controls must be installed before any product code is loaded (schedule-replay.js), so they are required first.
const { createReplay, parseSchedule, scheduleText } = require('../helpers/schedule-replay.js');
const { renderTrace } = require('../helpers/replay-trace.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const S = require('../helpers/request-scope-scenarios.js');
const G = require('../helpers/gate-pairs.js');

const { ROW_A, settle } = S;
const ORG = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const ok = () => Promise.resolve({ statusCode: 204, headers: {}, body: '' });
const lines = (result, root) => renderTrace(result, { root, title: 'gates' }).split('\n').slice(1, -2);

// The effect's write in its scope, where the scope's body ends when the replay releases its own mark: the release order of
// the two marks is the order of the dispatch and the close.
function closeDuringMark(replay) {
  return async () => {
    const mode = G.explicitMode({ marks: (label) => replay.mark(label) });
    const f = S.fakeEffectStore(G.sha256Of);
    const client = G.world(mode, { store: f.store, answer: () => ({ statusCode: 204, headers: {}, body: '' }), transport: (request) => replay.transport(request) });
    let sent;
    await mode.inEffect(client, f.effect, async (sdk) => {
      sent = settle(sdk.write(`workflows(${ROW_A})`, f.body));
      await replay.mark('scope-body');
    });
    return { outcome: await sent, marks: f.marks };
  };
}
const MARK_FIRST = (list) => list.find((e) => e.name === 'dispatching_effect-1') || list[0];
const CLOSE_FIRST = (list) => list.find((e) => e.name === 'scope-body') || list[0];

test('gate replay: a dispatch mark held by the replay — released before the scope closes, the write leaves in scope; after, it is refused at the handoff; each order replays exactly', async () => {
  const runs = {};
  for (const [name, choose] of Object.entries({ markFirst: MARK_FIRST, closeFirst: CLOSE_FIRST })) {
    const root = makeTempDir('gate-replay-');
    const replay = createReplay({ root, label: name, choose });
    const result = await replay.run(closeDuringMark(replay));
    runs[name] = { result, text: lines(result, root), schedule: result.schedule };
    // The stored schedule, replayed held, gives the same trace.
    const again = createReplay({ root, label: `${name} again`, schedule: parseSchedule(scheduleText(result.schedule)) });
    const replayed = await again.run(closeDuringMark(again));
    assert.deepEqual(lines(replayed, root), runs[name].text);
    assert.deepEqual(replayed.value, result.value);
  }
  const { markFirst, closeFirst } = runs;
  // Mark first: the write leaves while its scope is live and is answered; a success leaves the effect dispatching (a later
  // read confirms it), so no outcome is noted.
  assert.deepEqual(markFirst.schedule.map((s) => s.id).slice(0, 2), ['a1 MARK dispatching_effect-1 o1', 'a1 MARK scope-body o1']);
  assert.equal(markFirst.result.value.outcome, 'ok');
  assert.deepEqual(markFirst.result.value.marks, ['dispatching effect-1']);
  assert.deepEqual(markFirst.text, [
    'mark scope-body', 'mark dispatching_effect-1', '  <- marked dispatching_effect-1',
    `s1 PATCH /workflows(${ROW_A}) #5124ebe1aa9c`, '  <- marked scope-body', '  <- s1 204 #01ba4719c80b', 'settled: returned',
  ]);

  // Close first: the scope closed while the mark was pending, so the handoff refuses the write and nothing reaches the
  // transport. The mark is recorded and never rolled back, and the client, which cannot tell a refusal from a lost send,
  // notes the outcome unconfirmed — the safe side: the effect is not sent again blindly.
  assert.deepEqual(closeFirst.schedule.map((s) => s.id), ['a1 MARK scope-body o1', 'a1 MARK dispatching_effect-1 o1', 'a1 MARK unconfirmed_effect-1 o1']);
  assert.match(closeFirst.result.value.outcome, /its scope closed before it left/);
  assert.deepEqual(closeFirst.result.value.marks, ['dispatching effect-1', 'unconfirmed effect-1']);
  assert.deepEqual(closeFirst.text, [
    'mark scope-body', 'mark dispatching_effect-1', '  <- marked scope-body', '  <- marked dispatching_effect-1',
    'mark unconfirmed_effect-1', '  <- marked unconfirmed_effect-1', 'settled: returned',
  ]);
});

test('gate replay: a mark the replay fails rejects with its reason, and the trace says so; an eager replay records a mark at once', async () => {
  const root = makeTempDir('gate-replay-');
  const replay = createReplay({ root, label: 'failed', answerFor: (e) => (e.kind === 'mark' ? new Error('the store is gone') : undefined) });
  const result = await replay.run(() => replay.mark('dispatching x').then(() => 'recorded', (e) => `failed: ${e.message}`));
  assert.equal(result.value, 'failed: the store is gone');
  assert.deepEqual(lines(result, root), ['mark dispatching_x', '  <- marked dispatching_x FAILED the store is gone', 'settled: returned']);

  const eager = createReplay({ root, label: 'eager', eager: true });
  const order = [];
  const e = await eager.run(async () => {
    const m = eager.mark('m').then(() => order.push('marked'));
    order.push('asked');
    await m;
    return order;
  });
  assert.deepEqual(e.value, ['asked', 'marked']);
  assert.deepEqual(e.schedule.map((s) => s.id), ['a1 MARK m o1']);
});

test('gate replay: above a gate, a request held on a pending mark is held, not refused; one the gate answers itself is refused', async () => {
  const root = makeTempDir('gate-replay-');
  const replay = createReplay({ root, label: 'above' });
  const held = replay.transport(ok);
  // A wrapper that waits on a mark before it hands the request on (as a gate whose store answers its mark with a
  // promise), and answers a request to /refused itself, unsent.
  const offered = replay.aboveGate((req) => (req.url.endsWith('/refused')
    ? Promise.resolve({ statusCode: 409, headers: {}, body: '' })
    : replay.mark('before-send').then(() => held(req))));
  const result = await replay.run(async () => {
    const a = await offered({ method: 'PATCH', url: `${ORG}/workflows(${ROW_A})`, headers: {}, body: '{}' });
    const b = await offered({ method: 'POST', url: `${ORG}/refused`, headers: {}, body: '{}' });
    return [a.statusCode, b.statusCode];
  });
  assert.deepEqual(result.value, [204, 409]);
  const text = lines(result, root);
  assert.equal(text.filter((l) => /^held PATCH \/workflows\(/.test(l)).length, 1, text.join('\n'));
  assert.equal(text.filter((l) => /^refused /.test(l)).length, 1, text.join('\n'));
  assert.match(text.find((l) => /^refused /.test(l)), /^refused POST \/refused /);
  // The held offer prints where it was offered: before its mark is recorded and before the send it became.
  const at = (re) => text.findIndex((l) => re.test(l));
  assert.ok(at(/^held PATCH/) < at(/^ {2}<- marked before-send$/) && at(/^ {2}<- marked before-send$/) < at(/^s1 PATCH/), text.join('\n'));
});
