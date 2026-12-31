'use strict';
// A FINAL PUSH OUTCOME VETOES THE RUN. An SDK that answers typed push outcomes says when a write must never be sent again: its
// answer was lost, or the server holds it and the workspace did not record it (engine/support/push-facts.js neverResend). The
// build pushes from many places (each phase, the reconcilers, the create recoveries, the form-page embeds), and a final answer
// at any of them must stop the whole invocation: no other attempt sends the write again, and no publish ships its table while
// the write is unreviewed. So the push members of the build's provisioning SDK are read at this ONE choke point, installed once
// per attempt where that SDK is chosen (sdk-build.js createCallInputs), instead of at each call site. On a direct SDK they are replaced
// ON the SDK object, not behind a wrapper: the engine route's lease knows its base provision SDK by identity (engine/build/apply-lease-ports.js
// `register`: "a scope's first workspace is its base's own provision SDK"), so the build keeps pushing through that same object. A build
// attempt's own provisioning SDK is the lease's fenced holder, which keeps its identity and routes its push members through the same
// wrapper itself (LEASED_PUSHES below).
//
// What it does with a final answer, before the caller sees it (so before any `catch`, any by-value check, and before the limiter
// picks which worker's error to report - engine/support/map-limit.js):
//   - writes it to the invocation's registry (push-facts.js noteFinalOutcome), on the publication barrier the invocation shares;
//     the outer retry reads it (build-model-app.js) and never runs the attempt again;
//   - blocks its publish scope on that barrier for the rest of the invocation - its table (a form, view, chart, command or rule
//     is published as its table), or a dashboard by its id - so neither a halt's settle (sdk-build.js settleHaltDebts), the
//     clean-up after the last attempt, nor any later publish of the invocation ships it. A create the service protection limits
//     proved unstarted saved nothing, so it blocks no scope (noteAll).
// A final answer is a thrown error or a row returned by value (a partial the workspace did not record, a batch item): both are
// read. The answer itself is handed back unchanged - the same value or error object, in the same promise turn when nothing is
// final, as engine/transport/sdk-facade.js settles a push with ONE `then`.
//
// Typed SDKs only: an SDK that answers no typed outcome (contract/typed-outcomes.js typedOutcomesOf) is handed back as it came, and
// sdk-build.js loads this module only for a typed SDK, so an untyped route loads and runs nothing of it. The SDK the plugin ships is typed.
const { neverResend, refusedUnsent, pushFactsOf, noteFinalOutcome, answerBeneath } = require('../support/push-facts.js');
const { rateLimitedCreate } = require('../transport/answer-evidence.js');
const { typedOutcomesOf } = require('../contract/typed-outcomes.js');
const { FAMILIES, familiesOf, mapFamilies } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

const PUSH_MEMBERS = new Set(['pushArtifact', 'pushPrepared', 'pushAll']);

// The rows of a push answer: a batch is an array (pushAll), or an error carrying its mapped rows beside it (`results`).
function rowsOf(value) {
  if (Array.isArray(value)) return value;
  const results = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'results') : undefined;
  return results && Array.isArray(results.value) ? results.value : [];
}
const isFinal = (value) => neverResend(value) || (value !== null && typeof value === 'object' && neverResend(value.error));
function finalsOf(answer, thrown) {
  const out = thrown && neverResend(answer) ? [answer] : [];
  if (!thrown && !Array.isArray(answer) && isFinal(answer)) out.push(answer);
  for (const row of rowsOf(answer)) if (isFinal(row)) out.push(row);
  return out;
}

// The publish scope a final write leaves unsafe: the facts' own scope when the SDK named one, a dashboard by its id, else the
// table of the local artifact - read after the push, else as it was read before it (`before`, see tableBefore). Unknown (both
// reads failed, an app) is null: the registry still vetoes the retry.
async function scopeOf(sdk, facts, before) {
  const named = facts.publishScope;
  if (named && named.type === 'table' && typeof named.table === 'string') return { type: 'table', table: named.table };
  if (named && named.type === 'dashboard' && typeof named.id === 'string') return { type: 'dashboard', id: named.id };
  if (facts.type === 'dashboard' && typeof facts.id === 'string') return { type: 'dashboard', id: facts.id };
  let table = null;
  try {
    table = tableOf(await familiesOf(sdk).session.getArtifact(facts.type, facts.id));
  } catch { /* the table read before the push still names it */ }
  if (!table && before && before.type === facts.type && before.id === facts.id) table = await before.table;
  return table ? { type: 'table', table } : null;
}
const tableOf = (artifact) => (artifact && typeof artifact.entityLogicalName === 'string' && artifact.entityLogicalName) || null;

// A deferred create is pushed unpublished (publish.kind 'notRequested'), and the SDK names a publish scope only for a publish it
// was asked for, so such a create's facts carry none; and a create can leave its local copy unreadable afterwards. So the table
// of a single push is also read as the push is sent - beside it, not before it, so a push costs no extra promise turn - and kept
// for a final answer only. A failed read is null, never a rejection the caller would see.
function tableBefore(sdk, member, args) {
  const [type, id] = args;
  if (member !== 'pushArtifact' || typeof type !== 'string' || typeof id !== 'string' || type === 'dashboard' || typeof familiesOf(sdk).session.getArtifact !== 'function') return null;
  // The async function turns a read that throws at once into a rejection, and the catch makes any failure null.
  const table = (async () => tableOf(await familiesOf(sdk).session.getArtifact(type, id)))().catch(() => null);
  return { type, id, table };
}

async function noteAll(sdk, barrier, finals, before) {
  for (const value of finals) {
    const facts = pushFactsOf(value) || pushFactsOf(value && value.error) || {};
    const error = value instanceof Error ? value : value && value.error;
    const code = (error && typeof error.code === 'string' && error.code) || 'PUSH_OUTCOME_UNKNOWN';
    // A create every send of which Dataverse's service protection limits refused, with no earlier send of it in doubt
    // (answer-evidence.js rateLimitedCreate `refused`), is final to the SDK (a 429 is never sent again) but saved nothing: a
    // publish of its table puts nothing of it live. So it is noted (no attempt of this invocation sends it again) and blocks no
    // scope; the reconciler withholds the table for the pending create in its own words (stable-view-refusal.js refusedStop),
    // which a block here would replace with "ended refused or unknown after saving".
    const limited = error ? rateLimitedCreate(answerBeneath(error), facts.type, facts.id, facts.id) : null;
    // So is a push a gate refused before anything of it was sent: nothing of the row is on the server, and a publish of its table is as safe as before it.
    const scope = (limited && limited.refused) || refusedUnsent(value) ? null : await scopeOf(sdk, facts, before);
    noteFinalOutcome(barrier, { type: facts.type, id: facts.id, code, scope });
    if (scope) barrier.blockScope(scope, `${facts.type} ${facts.id} (${code}: its outcome is final, so it is not sent again; read it back and review it before this is published)`);
  }
}

// The invocation the SDK's pushes report to, and the members as the SDK made them, kept on the SDK under a registered symbol: a later
// invocation over the same SDK object (a test's, a host's) wraps nothing twice and only points the members at its own barrier.
const VETO = Symbol.for('power-platform-skills.model-apps.final-outcome-veto');
// A build attempt's provisioning SDK is the lease's fenced holder (engine/gates/build-ports.js fence): a Proxy over an empty target,
// so a member defined on it would never be read. It takes the wrapper through this registered symbol instead, and routes its own push
// members through it; the symbol is the whole protocol, so this module requires nothing of the lease's.
const LEASED_PUSHES = Symbol.for('power-platform-skills.model-apps.leased-pushes');

// `member` of `sdk` (`live`, called with `sdk` as `this`) reporting to the barrier `state` holds when it is CALLED: a push sent before a
// later invocation points `state` at its own barrier still reports to the one it was sent under.
function wrapPush(sdk, state, member, live) {
  return (...args) => {
    const root = state.barrier;
    const before = tableBefore(sdk, member, args);
    let answer;
    try {
      answer = live.apply(sdk, args);
    } catch (error) {
      answer = Promise.reject(error);
    }
    return Promise.resolve(answer).then(
      (value) => {
        const finals = finalsOf(value, false);
        return finals.length ? noteAll(sdk, root, finals, before).then(() => value) : value;
      },
      (error) => {
        const finals = finalsOf(error, true);
        if (!finals.length) throw error;
        return noteAll(sdk, root, finals, before).then(() => { throw error; });
      },
    );
  };
}

// The session family with its push members wrapped. A Proxy over an EMPTY target, as a lease's fence is (build-ports.js fence): the family is frozen, or is itself a Proxy
// with no members of its own to copy. A caller reads a member by name or as own data (support/sdk-families.js), so both are answered, reported configurable.
function sessionOver(sdk, state, members) {
  const wrapped = new Map();
  const member = (key, live) => {
    if (!PUSH_MEMBERS.has(key) || typeof live !== 'function') return live;
    if (!wrapped.has(key)) wrapped.set(key, wrapPush(sdk, state, key, live.bind(members)));
    return wrapped.get(key);
  };
  return new Proxy(Object.create(null), {
    get: (_, key) => member(key, members[key]),
    has: (_, key) => key in members,
    ownKeys: () => Reflect.ownKeys(members), // a wrapper over this SDK may copy the family
    getOwnPropertyDescriptor: (_, key) => {
      const own = Object.getOwnPropertyDescriptor(members, key);
      return own && 'value' in own ? { value: member(key, own.value), writable: false, enumerable: own.enumerable, configurable: true } : undefined;
    },
  });
}

// `sdk` is the provisioning SDK, answered as it is handed. `other` is the invocation's solution SDK: with no lease it is an SDK of its own, whose pushes nothing else
// reads; a lease routes it, and a view or chart create's own SDK, through the provisioning holder's wrapper itself (build-ports.js fence, BESIDE).
function vetoFinalPushes(sdk, barrier, other = sdk) {
  if (!barrier || !typedOutcomesOf(sdk)) return sdk;
  const leased = sdk[LEASED_PUSHES];
  if (typeof leased !== 'function' && other !== sdk) vetoFinalPushes(other, barrier);
  if (typeof leased === 'function') {
    // Its first install keeps this state; a later one (the same holder, a new invocation's barrier) gets it back only for wrapPush.
    const state = leased(wrapPush, { barrier });
    if (!state) throw new TypeError('final-outcome-veto: the leased provisioning SDK routes its pushes through another wrapper, so its final push outcomes would go unread');
    state.barrier = barrier;
    return sdk;
  }
  const installed = Object.getOwnPropertyDescriptor(sdk, VETO);
  if (installed) {
    installed.value.barrier = barrier;
    return sdk;
  }
  // Fail closed: a typed SDK whose final answers went unread would let a retry send a final write again.
  if (!Object.isExtensible(sdk)) throw new TypeError('final-outcome-veto: the provisioning SDK cannot be marked, so its final push outcomes would go unread');
  const state = { barrier };
  Object.defineProperty(sdk, VETO, { value: state });
  // Only the push members are replaced, each as it was described (writable, enumerable); every other member is the SDK's own.
  for (const member of PUSH_MEMBERS) {
    const own = Object.getOwnPropertyDescriptor(sdk, member);
    const live = own && 'value' in own ? own.value : sdk[member];
    if (typeof live !== 'function') continue;
    Object.defineProperty(sdk, member, { writable: true, enumerable: true, configurable: true, ...(own && 'value' in own ? own : {}), value: wrapPush(sdk, state, member, live) });
  }
  // The session family holds the same pushes under the SDK's own functions, so it is answered with its push members wrapped too; every other member and family is the
  // SDK's. Only on an SDK that keeps its map: a wrapper that composes one at each read (a lease's fence) answers its own, and a map put on what it wraps would be composed twice.
  const map = () => (Object.getOwnPropertyDescriptor(sdk, FAMILIES) || {}).value;
  if (map() !== undefined && map() === map()) Object.defineProperty(sdk, FAMILIES, { value: mapFamilies(sdk, (members, name) => (name === 'session' ? sessionOver(sdk, state, members) : members)), configurable: true });
  return sdk;
}

module.exports = { vetoFinalPushes };
