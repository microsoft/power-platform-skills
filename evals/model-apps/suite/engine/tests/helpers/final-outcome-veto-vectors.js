'use strict';
// The decision table of the final-outcome veto (vetoFinalPushes): which SDK it wraps, which answers it reads as final, what it notes in
// the invocation's registry, which publish scope it blocks (and in which words), which reads of the SDK it makes to find that scope, in
// what order, and in how many promise turns the caller sees the answer. The module decides whether a write is ever sent again and
// whether a table may be published, so every row of that decision is pinned here, from the code as it was before it moved into the
// engine, and held byte for byte afterwards (scripts/tests/build/final-outcome-veto-decisions.test.js, on Node and in a hosted realm).
//
// Written to run in Node AND in a hosted realm (helpers/hosted-realm.js): the functions under test are handed in, it requires only the
// helper loaded before it, and every answer is plain data, so the two realms' answers compare as JSON text.
const { plain } = require('./entity-provision-vectors.js');

const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const withFacts = (value, facts) => Object.defineProperty(value, 'pushFacts', { value: Object.freeze(facts) });
const coded = (message, code) => (code === undefined ? new Error(message) : Object.assign(new Error(message), { code }));
const finalError = (type, id, facts = {}, code = 'PUSH_OUTCOME_UNKNOWN') => withFacts(coded('the answer was lost', code), { type, id, outcome: 'unknown', resend: 'never', ...facts });
const notRecorded = (type, id, facts = {}) => withFacts(coded('saved, but the workspace did not record it', 'WORKSPACE_MANIFEST_NOT_RECORDED'), { type, id, outcome: 'saved', resend: 'never', local: { kind: 'notRecorded' }, ...facts });

// A create Dataverse's service protection limits refused (HTTP 429 with a protection code), the SDK's connection error beneath the
// typed outcome; `ambiguous` says an earlier send of it was left in doubt (http-client.js HTTP_SEND_HISTORY).
function rateLimited(type, id, ambiguous) {
  const body = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit' } };
  Object.defineProperty(body, Symbol.for('power-platform-skills.http-send-history'), { value: { earlierAmbiguous: ambiguous } });
  const inner = Object.assign(new Error('Too Many Requests'), { statusCode: 429, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid', cause: body });
  return withFacts(coded('the create was refused', 'PUSH_OUTCOME_UNKNOWN'), { type, id, outcome: 'unknown', resend: 'never', error: inner });
}

// A typed SDK whose every call is logged in `events`, in order with the barrier's blocks. `push` answers each push in turn (a function of
// the push's arguments: a value, or a throw); `reads` answers each getArtifact in turn (a value, or an Error to throw), and an empty list
// answers a table of 'account'.
function recordingSdk(events, { push = [], reads = [], mark, extra = {} }) {
  const answer = (name) => (...args) => {
    events.push([name, ...args.map((a) => plain(a))]);
    const next = push.shift();
    if (!next) throw new Error(`no answer declared for ${name}`);
    return next(...args);
  };
  const sdk = {
    getArtifact: async (type, id) => {
      events.push(['getArtifact', type, id]);
      const next = reads.length ? reads.shift() : { entityLogicalName: 'account' };
      if (next instanceof Error) throw next;
      return next;
    },
    fetchArtifact: async (...args) => { events.push(['fetchArtifact', ...args.map((a) => plain(a))]); return 'read'; },
    pushArtifact: answer('pushArtifact'),
    pushPrepared: answer('pushPrepared'),
    pushAll: answer('pushAll'),
    ...extra,
  };
  if (mark) mark(sdk, true);
  return sdk;
}

function recordingBarrier(events) {
  return { blockScope: (scope, words) => { events.push(['blockScope', plain(scope), words]); } };
}

// Settles `promise`, counting the promise turns before it did: the veto hands a clean answer back in the turn the SDK's own push settles
// in, and a final one after its notes, so the count is part of what it decides.
async function settle(promise) {
  let out = null;
  promise.then((value) => { out = { value }; }, (error) => { out = { threw: error }; });
  let turns = 0;
  while (out === null && turns < 500) {
    await Promise.resolve();
    turns += 1;
  }
  return { ...out, turns };
}

const answerOf = (settled, own) => (settled.threw !== undefined
  ? { threw: plain(settled.threw), same: settled.threw === own.thrown }
  : { value: plain(settled.value), same: settled.value === own.returned });

async function finalOutcomeVetoVectors({ vetoFinalPushes, markGuardedDeletes, finalOutcomesOf }) {
  const out = {};

  // --- whom it wraps --------------------------------------------------------------------------------------------------------------
  {
    const events = [];
    const sdk = recordingSdk(events, {});
    const push = sdk.pushArtifact;
    const back = vetoFinalPushes(sdk, recordingBarrier(events));
    out.untypedSdk = { same: back === sdk, membersUntouched: sdk.pushArtifact === push, symbols: Object.getOwnPropertySymbols(sdk).length, events };
  }
  for (const [name, barrier] of [['noBarrier', undefined], ['nullBarrier', null], ['falseBarrier', false]]) {
    const events = [];
    const sdk = recordingSdk(events, { mark: markGuardedDeletes });
    const push = sdk.pushArtifact;
    const back = vetoFinalPushes(sdk, barrier);
    out[name] = { same: back === sdk, membersUntouched: sdk.pushArtifact === push, events };
  }
  {
    const events = [];
    const sdk = recordingSdk(events, { mark: markGuardedDeletes });
    Object.preventExtensions(sdk);
    let threw = null;
    try {
      vetoFinalPushes(sdk, recordingBarrier(events));
    } catch (error) {
      threw = plain(error);
    }
    out.typedNotExtensible = { threw, events };
  }
  {
    // Only own data members and inherited functions are replaced, each with the descriptor it had; a member that is not a function is left.
    const events = [];
    const proto = { pushPrepared(...args) { events.push(['pushPrepared(inherited)', ...args.map((a) => plain(a))]); return { type: 'form', id: GUID(1), saved: true }; } };
    const sdk = Object.create(proto);
    Object.defineProperty(sdk, 'pushArtifact', { value: async () => ({ saved: true }), writable: false, enumerable: false, configurable: true });
    sdk.pushAll = 'not a function';
    sdk.getArtifact = async () => ({ entityLogicalName: 'account' });
    markGuardedDeletes(sdk, true);
    const back = vetoFinalPushes(sdk, recordingBarrier(events));
    const described = (m) => {
      const d = Object.getOwnPropertyDescriptor(sdk, m);
      return d ? { own: true, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, kind: typeof d.value } : { own: false };
    };
    const prepared = await settle(back.pushPrepared('form', GUID(1)));
    out.memberDescriptors = { same: back === sdk, pushArtifact: described('pushArtifact'), pushPrepared: described('pushPrepared'), pushAll: described('pushAll'), protoUntouched: typeof proto.pushPrepared === 'function' && proto.pushPrepared.name === 'pushPrepared', prepared: { value: plain(prepared.value), turns: prepared.turns }, events };
  }

  // --- what a single push answers ---------------------------------------------------------------------------------------------------
  // Each row: the push's answer (returned or thrown), the reads before and after it, then the registry and the blocks.
  const single = async (name, { member = 'pushArtifact', args = ['form', GUID(1)], answer, reads, extra }) => {
    const events = [];
    const own = {};
    const sdk = recordingSdk(events, {
      mark: markGuardedDeletes,
      reads,
      extra,
      push: [(...a) => {
        const made = answer(...a);
        if (made && made.throw) { own.thrown = made.throw; throw made.throw; }
        if (made && made.reject) { own.thrown = made.reject; return Promise.reject(made.reject); }
        own.returned = made && made.sync !== undefined ? made.sync : made && made.value;
        return made && made.sync !== undefined ? made.sync : Promise.resolve(made && made.value);
      }],
    });
    const barrier = recordingBarrier(events);
    vetoFinalPushes(sdk, barrier);
    const settled = await settle(sdk[member](...args));
    out[name] = { answer: answerOf(settled, own), turns: settled.turns, events, noted: plain(finalOutcomesOf(barrier)) };
  };
  await single('cleanValue', { answer: () => ({ value: { type: 'form', id: GUID(1), saved: true } }) });
  await single('cleanSyncValue', { answer: () => ({ sync: { type: 'form', id: GUID(1), saved: true } }) });
  await single('refusedNotFinal', { answer: () => ({ reject: withFacts(coded('refused', 'ARTIFACT_PUSH_REFUSED'), { type: 'form', id: GUID(1), outcome: 'refused' }) }) });
  await single('plainErrorNoFacts', { answer: () => ({ reject: coded('socket hang up', 'ECONNRESET') }) });
  await single('syncThrowFinal', { answer: (type, id) => ({ throw: finalError(type, id) }) });
  await single('thrownFinalTableNamed', { answer: (type, id) => ({ reject: finalError(type, id, { publishScope: { type: 'table', table: 'contoso_ticket' } }) }) });
  await single('thrownFinalDashboardNamed', { answer: (type, id) => ({ reject: finalError(type, id, { publishScope: { type: 'dashboard', id: GUID(9) } }) }) });
  await single('thrownFinalDashboardOwn', { args: ['dashboard', GUID(2)], answer: (type, id) => ({ reject: finalError(type, id) }) });
  await single('thrownFinalScopeMalformed', { answer: (type, id) => ({ reject: finalError(type, id, { publishScope: { type: 'table', table: 7 } }) }) });
  await single('thrownFinalReadAfter', { answer: (type, id) => ({ reject: finalError(type, id) }), reads: [{ entityLogicalName: 'contoso_before' }, { entityLogicalName: 'contoso_after' }] });
  await single('thrownFinalAfterFailsBeforeKept', { answer: (type, id) => ({ reject: finalError(type, id) }), reads: [{ entityLogicalName: 'contoso_before' }, new Error('copy gone')] });
  await single('thrownFinalAfterEmptyBeforeKept', { answer: (type, id) => ({ reject: finalError(type, id) }), reads: [{ entityLogicalName: 'contoso_before' }, {}] });
  await single('thrownFinalBothReadsFail', { answer: (type, id) => ({ reject: finalError(type, id) }), reads: [new Error('no copy'), new Error('copy gone')] });
  await single('thrownFinalOtherIdBefore', { answer: () => ({ reject: finalError('form', GUID(3)) }), reads: [{ entityLogicalName: 'contoso_before' }, new Error('copy gone')] });
  await single('thrownFinalNoCode', { answer: (type, id) => ({ reject: finalError(type, id, {}, undefined) }) });
  await single('thrownFinalNumericCode', { answer: (type, id) => ({ reject: finalError(type, id, {}, 412) }) });
  await single('thrownNotRecorded', { answer: (type, id) => ({ reject: notRecorded(type, id) }) });
  await single('thrownFinalInCause', { answer: (type, id) => ({ reject: Object.assign(coded('wrapped', 'WRAPPED'), { cause: finalError(type, id) }) }) });
  await single('thrownRateLimitedRefused', { args: ['view', GUID(4)], answer: (type, id) => ({ reject: rateLimited(type, id, false) }) });
  await single('thrownRateLimitedInDoubt', { args: ['view', GUID(4)], answer: (type, id) => ({ reject: rateLimited(type, id, true) }) });
  await single('valueFinalRow', { args: ['view', GUID(5)], answer: (type, id) => ({ value: { type, id, saved: false, error: withFacts(coded('later step failed', 'PARTIAL'), { type, id, outcome: 'partial', resend: 'never' }) } }) });
  await single('valueFinalItself', { args: ['view', GUID(5)], answer: (type, id) => ({ value: withFacts({ type, id, saved: true }, { type, id, outcome: 'saved', resend: 'never', local: { kind: 'notRecorded' } }) }) });
  await single('valueErrorNotFinal', { answer: (type, id) => ({ value: { type, id, saved: false, error: coded('refused', 'REFUSED') } }) });
  await single('valueResultsRows', { answer: (type, id) => ({ value: Object.defineProperty({ type, id, saved: true }, 'results', { value: [{ type: 'view', id: GUID(6), error: finalError('view', GUID(6)) }], enumerable: false }) }) });
  await single('thrownResultsRows', {
    answer: () => ({ reject: Object.assign(coded('the batch failed', 'BATCH'), { results: [{ type: 'form', id: GUID(7), saved: true }, { type: 'view', id: GUID(8), error: finalError('view', GUID(8)) }] }) }),
  });
  await single('thrownFinalAndResultsRows', {
    answer: (type, id) => ({ reject: Object.assign(finalError(type, id), { results: [{ type: 'view', id: GUID(8), error: finalError('view', GUID(8)) }] }) }),
  });
  await single('resultsAccessorNotRead', { answer: (type, id) => ({ value: Object.defineProperty({ type, id, saved: true }, 'results', { get: () => [{ error: finalError('view', GUID(8)) }] }) }) });
  await single('pushAllMixed', {
    member: 'pushAll',
    args: [[{ type: 'form', id: GUID(1) }, { type: 'dashboard', id: GUID(2) }, { type: 'view', id: GUID(5) }]],
    answer: () => ({ value: [{ type: 'form', id: GUID(1), saved: true }, { type: 'dashboard', id: GUID(2), saved: false, error: finalError('dashboard', GUID(2)) }, { type: 'view', id: GUID(5), saved: false, error: finalError('view', GUID(5)) }, null, 'text'] }),
  });
  await single('pushPreparedFinal', { member: 'pushPrepared', args: [{ type: 'form', id: GUID(1) }], answer: () => ({ reject: finalError('form', GUID(1)) }) });
  await single('pushArtifactNoTypeArgs', { args: [{ type: 'form' }], answer: () => ({ reject: finalError('form', GUID(1)) }) });
  await single('pushArtifactDashboardNoBefore', { args: ['dashboard', GUID(2)], answer: () => ({ reject: finalError('view', GUID(5)) }) });
  await single('getArtifactThrowsAtOnce', {
    answer: (type, id) => ({ reject: finalError(type, id) }),
    extra: { getArtifact: (type, id) => { throw new Error(`no read of ${type} ${id}`); } },
  });
  await single('noGetArtifact', { answer: (type, id) => ({ reject: finalError(type, id) }), extra: { getArtifact: undefined } });

  // --- one SDK, two invocations ----------------------------------------------------------------------------------------------------
  {
    const events = [];
    const sdk = recordingSdk(events, { mark: markGuardedDeletes, push: [(type, id) => Promise.reject(finalError(type, id)), (type, id) => Promise.reject(finalError(type, id))] });
    const first = recordingBarrier(events);
    const second = recordingBarrier(events);
    vetoFinalPushes(sdk, first);
    const wrapped = sdk.pushArtifact;
    const a = await settle(sdk.pushArtifact('form', GUID(1)));
    const back = vetoFinalPushes(sdk, second);
    const b = await settle(sdk.pushArtifact('form', GUID(3)));
    out.secondInvocation = {
      same: back === sdk, oneWrapper: sdk.pushArtifact === wrapped, answers: [plain(a.threw), plain(b.threw)],
      noted: [plain(finalOutcomesOf(first)), plain(finalOutcomesOf(second))], symbols: Object.getOwnPropertySymbols(sdk).map(String), events,
    };
  }
  return out;
}

module.exports = { finalOutcomeVetoVectors };
