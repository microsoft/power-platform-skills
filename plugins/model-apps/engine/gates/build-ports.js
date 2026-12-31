'use strict';
// The build's ports over a write root: the primitives the build root mints for each attempt lease. The build's Node host composes
// them (scripts/host/build-root.js and the build-* parts beside it).
//
// What lives here now:
//   createGetOnly(compat)   the Power Apps reads of one lease (the SDK's `powerAppsServiceClient`): GET through the root's compat
//                           connection, revocable when the lease finishes or the task that holds it settles.
//   fallbackUnlessCancelled the guard an SDK-first read's pac fallback runs behind: once its task is cancelled, pac is never started.
//   createAttemptLeases     the attempt lease of each build attempt: a state machine over a scope of the root's view.
//   createTerminalAuthority the two terminal continuations between the configuration and managed create families.
//
// Every refusal here is made BEFORE anything of the caller's (its URL, its options) is read, and is a plain Error with a `code`
// - never the Power Apps client's own "no token" error. That matters to scripts/host/sdk-first.js: it sends a read to pac only for
// a refusal the SDK raised about its ROUTE, or for that exact "no token" error (connectivityRefusal). A lease that was revoked is
// neither, so a read on a finished lease is thrown to its caller and is never answered by pac instead.

const REVOKED = Object.freeze(['lease-finishing', 'lease-finished', 'task-settled']);

function refusal(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// The members the plugin's Power Apps service client has (scripts/host/power-apps-service-client.js): `get` for the SDK's reads, a
// refusal for every other, so an SDK that tried to write through it fails here rather than reaching the compat connection.
const REFUSED_MEMBERS = Object.freeze(['post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']);

/**
 * The GET-only Power Apps client of one lease, over the root's compat connection.
 *
 * NOT frozen, on purpose: the SDK's shim wraps the client it is handed in a Proxy (engine/transport/sdk-session.js `guarded`),
 * and a Proxy's `get` trap may not answer a non-configurable, non-writable property with another value - so a frozen client
 * constructs and then fails the SDK's first read with a TypeError (the root's own compat connection is frozen, which is why it is
 * never handed to the SDK as it is). Its members are configurable and its revocation lives in this closure, so a caller that
 * rewrites its own copy changes only that copy: what reaches the compat connection is still decided here.
 *
 * @param {{get: (href: string) => Promise<{status: number, headers: object, body: unknown}>}} compat - the root's compat connection
 * @returns {Readonly<{client: CompatGet, revoke: (code: 'lease-finishing'|'lease-finished'|'task-settled') => void, revoked: () => string|null}>}
 * @typedef {{get: (href: string) => Promise<{status: number, headers: object, body: unknown}>}} CompatGet
 */
function createGetOnly(compat) {
  if (compat === null || typeof compat !== 'object' || typeof compat.get !== 'function') throw new TypeError('createGetOnly: a compat connection with get is required');
  // Read once: a later change to the connection object cannot redirect this lease's reads.
  const get = compat.get;
  let revokedBy = null;
  const client = {};
  Object.defineProperty(client, 'get', {
    enumerable: true,
    configurable: true,
    writable: true,
    // Checked first, before `href` is looked at: a revoked lease reads nothing of the call.
    value: (href) => (revokedBy !== null
      ? Promise.reject(refusal(revokedBy, `a GET was not sent: its lease ${revokedBy === 'task-settled' ? 'task has settled' : revokedBy === 'lease-finishing' ? 'is finishing' : 'has finished'}`))
      : Promise.resolve().then(() => get.call(compat, href))),
  });
  for (const m of REFUSED_MEMBERS) {
    Object.defineProperty(client, m, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: () => Promise.reject(refusal('method-refused', `The Power Apps reads of a build send GET requests only (${m} was refused).`)),
    });
  }
  return Object.freeze({
    client,
    revoke(code) {
      if (!REVOKED.includes(code)) throw new TypeError(`createGetOnly: unknown revocation ${String(code)}`);
      // The latest state is what a later read is told: `lease-finishing` while the lease drains, `lease-finished` after it.
      revokedBy = code;
    },
    revoked: () => revokedBy,
  });
}

/**
 * The pac fallback of an SDK-first read (scripts/host/sdk-first.js `plan.fromPac`), run only while its task is live. sdkFirst asks
 * pac after the SDK refused and after the throwaway workspace is gone; by then the lease may have been cancelled, and a pac
 * process started then would outlive the attempt that asked for it. So the task's `cancelled()` is read at that moment, and a
 * cancelled task is refused with `task-cancelled` without calling `fromPac`.
 * @param {() => boolean} cancelled
 * @param {(refusal: {code: string, message: string}|null) => Promise<unknown>} fromPac
 */
function fallbackUnlessCancelled(cancelled, fromPac) {
  if (typeof cancelled !== 'function' || typeof fromPac !== 'function') throw new TypeError('fallbackUnlessCancelled: cancelled and fromPac are functions');
  return async (why) => {
    if (cancelled()) throw refusal('task-cancelled', 'pac was not started: the build attempt that asked for this read was cancelled');
    return fromPac(why);
  };
}

// -- Attempt leases --
// The build runs each attempt (and its pre- and post-work) inside ONE lease: a scope of the root's view held open for as long as
// the work runs, through which every port, SDK and task of that work reaches the root. The lease is a state machine; each
// operation answers from the state it finds, before it reads anything of its caller's:
//
//   idle | finished-ok --withAttempt--> opening --projection built--> ready --work settles, or cancel()--> finishing --> finished-ok
//   opening --make/init failure, or cancel()--> failed-open                                        finishing --> finished-failed
//   any --settle()--> ended   (settle first lets an opening or a finishing lease complete)
//
//   withAttempt   idle, finished-ok: opens (from finished-ok after a NEW attempt of the run)   opening, ready, finishing: lease-busy
//                 failed-open, finished-failed: lease-failed                                    ended: WRITE_ROOT_CLOSED
//   a member call ready: through   finishing: lease-finishing   finished (or a later lease is current): lease-finished
//                 ended: WRITE_ROOT_CLOSED - each refused unsent, before its arguments are read
//   task()        as a member call; a task's own calls are refused task-settled once THAT task settles, whatever else lives on
//   cancel()      opening: the open fails (failed-open)   ready: finishing starts now   otherwise: nothing
//
// `finished-ok` means the lease RETIRED cleanly, not that its work succeeded: a work that threw (a retryable halt, say) leaves
// the lease `finished-ok` when everything it opened was released, and its error still reaches the caller. The next lease starts a
// new attempt of the run first (gate-run.js `newAttempt`): every handle, scope and ticket of the old one is refused from then on.
//
// Finishing, in order: close the lease's ingress (and revoke its Power Apps reads to `lease-finishing`); join its tasks; seal its
// view (gate-run.js `seal`: what was admitted settles, then the scope closes in the same turn); revoke the reads to
// `lease-finished`; release what the projection made, newest first, each once; let the held scope close and await its outcome.
// A failure of any step is kept (`cleanup`) and makes the lease `finished-failed`; it never replaces the work's own error.
//
// Which scope a lease holds is the owner's choice (`scope`). The build root will hold the run's attempt scope; until that handle
// exists, the tests hold an inert read-call scope of today's gate run (gate-run.js `readCall`), which grants nothing at the gate
// and has the same lifecycle (opened beneath the root view, sealed, closed).
const LEASE_CODES = Object.freeze({
  BUSY: 'lease-busy',
  FAILED: 'lease-failed',
  FINISHING: 'lease-finishing',
  FINISHED: 'lease-finished',
  CANCELLED: 'lease-cancelled',
  TASK_SETTLED: 'task-settled',
  CLOSED: 'WRITE_ROOT_CLOSED',
});
const KINDS = Object.freeze(['pre', 'attempt', 'post']);
const { FAMILIES, mapFamilies } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them
// `value` behind `check`: each of its methods (and `value` itself, when it is a function) answers check()'s refusal as a rejected promise, unsent and before its arguments are read, marked
// with `authority` - the root's write permission (transport/write-outcome.js), so a change set it refused is judged as one its stock composition proved unsent (lost-table-read-back.js decideBatch).
// A Proxy over an EMPTY target, never over `value`: the views a root hands out are frozen, and a Proxy of a frozen object must answer each of its own functions unchanged. An own-data lookup
// (support/sdk-families.js) gets fenced families and members, never `value`'s, reported configurable (an empty target's Proxy may). Each member, by name or as own data, is bound by the load-time Function.prototype.bind (no `bind` of it read; no frame of its own: the same stack).
// An ATTEMPT lease's provisioning holder (`pushes`, apply-root-leases.js) also answers LEASED_PUSHES with `install(wrap, state)`, through which managed/final-outcome-veto.js reads its push members (one defined on this Proxy would land on its empty target, which it never reads): once
// installed, a call of its three push members is made through `wrap`'s wrapper around the fenced member. The wrapper is looked up at the CALL, after check() - so a push member read before the install reports as one read after it, and a refused call reaches no wrapper. The first install keeps (wrap, state); a later one gets that state back for the same `wrap` only. Its session family and its own-data lookup share that binding (never `install`: only the holder answers it), so a push read through either is wrapped the same. A holder made `BESIDE` it - the attempt's solution SDK, the SDK of a view or chart create's own scope - never answers LEASED_PUSHES and reports its pushes through the same wrapper and state (`pushes.of`, read at the call), over its own SDK: a final answer there is noted, and its table held, as one through the provisioning SDK is. The scopes of a workflow, a dashboard receipt and a protected configuration are NOT made so: their runner records the send, proves a lost one by a fresh read and holds its scope itself while it cannot (managed/managed-feature-contract.js), so a hold placed at the answer would keep a table unpublished that the read then proved.
const BESIDE = 'beside the provisioning SDK', bindTo = (() => {}).call.bind((() => {}).bind), LEASED_PUSHES = Symbol.for('power-platform-skills.model-apps.leased-pushes'), PUSHES = Object.freeze(['pushArtifact', 'pushPrepared', 'pushAll']);
function fence(value, check, authority = null, pushes = null, called = () => value) { // `called`: what a function's call reaches once check() has passed
  if (typeof value === 'function') return (...args) => { const why = check(); return why ? Promise.reject(require('../transport/answer-evidence.js').markRefusedUnsent(why, authority)) : called()(...args); }; // marked: refused before any transport
  if (value === null || typeof value !== 'object') return value;
  const families = () => mapFamilies(value, (members, name) => fence(members, check, authority, name === 'session' ? pushes : null)); // each family fenced as the SDK is: a read through one is refused as by name
  const fenced = (key, member) => { const bound = bindTo(member, value), live = fence(bound, check, authority); return pushes && PUSHES.includes(key) ? fence(bound, check, authority, null, () => { const { wrap, state } = pushes.of || pushes; return wrap ? wrap(pushes.holder, state, key, live) : bound; }) : live; };
  const install = (wrap, state) => { if (!pushes.wrap) Object.assign(pushes, { wrap, state }); return pushes.wrap === wrap ? pushes.state : null; };
  const holder = new Proxy(Object.create(null), {
    get: (_, key) => { if (key === FAMILIES) return families(); if (key === LEASED_PUSHES && pushes && !pushes.of && pushes.holder === holder) return install; const member = value[key]; return typeof member === 'function' ? fenced(key, member) : member; },
    has: (_, key) => key in value,
    getOwnPropertyDescriptor: (_, key) => {
      if (key === FAMILIES) { const map = families(); return map && { value: map, writable: false, enumerable: false, configurable: true }; }
      const own = Object.getOwnPropertyDescriptor(value, key);
      return own && 'value' in own && typeof own.value === 'function' ? { value: fenced(key, own.value), writable: false, enumerable: own.enumerable, configurable: true } : undefined;
    },
  });
  if (pushes && !pushes.holder) pushes.holder = holder; return holder;
}

/**
 * The attempt leases of one invocation over a write root's run.
 *
 * @param {object} parts
 * @param {{newAttempt: () => void, seal: (view: object) => Promise<unknown>}} parts.run - the root's gate run (write-root.js `run`)
 * @param {{withScope: (handle: object, fn: (view: object) => unknown) => Promise<unknown>}} parts.top - the root's view
 * @param {() => object} parts.scope - mints the handle of the scope a lease holds; called once per lease, after any new attempt
 * @param {(view: object, made: {kind: string, getOnly: object|null, adopt: (release: () => unknown) => void, fence: Function, asIs: Function}) => Promise<object>} parts.project
 *   builds the lease's members over its scope's view (derived SDKs, ports). `getOnly` is the lease's revocable Power Apps client;
 *   each thing it makes that must be freed (an isolate, a backend) is `adopt`ed AS IT IS MADE, so a failed open frees it too.
 *   A member is fenced by the lease unless the projection returns it boxed by `asIs`.
 * @param {(view: object) => object} [parts.taskClient] - the client a registered task is handed (default: the view's dataverse)
 * @param {object|null} [parts.compat] - the root's compat connection: each lease and each task gets its own revocable GET-only client
 * @param {() => Promise<unknown>} parts.end - ends the root (settle's last step); [parts.authority] - the root's write permission (fence)
 * @returns {Readonly<{withAttempt: (kind: 'pre'|'attempt'|'post', work: (lease: object) => Promise<unknown>) => Promise<unknown>,
 *   cancel: () => void, settle: () => Promise<unknown>, state: () => string}>}
 */
function createAttemptLeases(parts) {
  const { run, top, scope, project, compat = null, end, authority = null } = parts || {};
  const taskClient = (parts && parts.taskClient) || ((view) => view.dataverse);
  if (!run || typeof run.newAttempt !== 'function' || typeof run.seal !== 'function') throw new TypeError('createAttemptLeases: the root\'s run is required');
  if (!top || typeof top.withScope !== 'function') throw new TypeError('createAttemptLeases: the root\'s view is required');
  if (typeof scope !== 'function' || typeof project !== 'function' || typeof end !== 'function') throw new TypeError('createAttemptLeases: scope, project and end are functions');

  let state = 'idle';
  let current = null;
  let transition = null; // the open-to-retire of the latest lease: what settle lets complete
  let ended = null; // settle's outcome: from then on no lease opens
  let closing = false;
  // A member the projection hands over as it is, never behind a Proxy: one checked by identity downstream (a sealed token, looked
  // up in its sealer's WeakMap) or already fenced by the projection itself. Only a box made by this instance's `made.asIs` is.
  const asIs = new WeakMap();
  const boxAsIs = (value) => { const box = Object.freeze({}); asIs.set(box, value); return box; };

  const ingressRefusal = (lease) => {
    if (state === 'ended') return refusal(LEASE_CODES.CLOSED, 'a call was not sent: the build\'s root has ended');
    if (lease !== current || lease.phase === 'finished') return refusal(LEASE_CODES.FINISHED, 'a call was not sent: its lease has finished');
    if (lease.phase === 'finishing') return refusal(LEASE_CODES.FINISHING, 'a call was not sent: its lease is finishing');
    if (lease.phase !== 'ready') return refusal(LEASE_CODES.BUSY, 'a call was not sent: its lease is still opening');
    return null;
  };

  async function releaseAll(lease, step) {
    // Closed to adoption first: a thing made after this (a reader whose making outlived the lease) is refused by `adopt`, and its
    // maker frees it - it is never pushed onto a list that has already been released.
    lease.drained = true;
    // Newest first, each once: the list is emptied before the first is called, so a second finish finds nothing to free.
    for (const release of lease.releases.splice(0).reverse()) await step('release', release);
  }

  // The lease retires - its state decided and the next lease let in - only once BOTH its finish and its work have returned: a
  // cancel finishes a ready lease (its scope sealed and closed) while its work may still be running, and a sibling opened then
  // would overlap it.
  function retire(lease) {
    if (lease.cleanup === null || !lease.workDone || current !== lease) return;
    state = lease.cleanup.length === 0 ? 'finished-ok' : 'finished-failed';
    current = null;
  }

  async function finish(lease) {
    lease.phase = 'finishing';
    state = 'finishing';
    if (lease.getOnly) lease.getOnly.revoke('lease-finishing');
    const cleanup = [];
    const step = async (name, fn) => {
      try { await fn(); } catch (error) { cleanup.push(Object.freeze({ step: name, error })); }
    };
    await step('join-tasks', () => Promise.allSettled([...lease.tasks]));
    await step('seal', () => run.seal(lease.view));
    if (lease.getOnly) lease.getOnly.revoke('lease-finished');
    lease.phase = 'finished';
    await releaseAll(lease, step);
    lease.releaseHeld();
    await step('scope', () => lease.scoped);
    lease.cleanup = cleanup;
    retire(lease);
    return cleanup;
  }

  function withAttempt(kind, work) {
    if (state === 'ended' || closing) return Promise.reject(refusal(LEASE_CODES.CLOSED, 'no lease was opened: the build\'s root has ended'));
    if (state === 'opening' || state === 'ready' || state === 'finishing') return Promise.reject(refusal(LEASE_CODES.BUSY, `no lease was opened: a ${current.kind} lease is ${state}`));
    if (state === 'failed-open' || state === 'finished-failed') return Promise.reject(refusal(LEASE_CODES.FAILED, 'no lease was opened: an earlier lease did not retire cleanly'));
    if (!KINDS.includes(kind) || typeof work !== 'function') return Promise.reject(new TypeError('withAttempt: a kind (pre, attempt, post) and a work function are required'));
    const fresh = state === 'finished-ok';
    const lease = {
      kind, phase: 'opening', view: null, tasks: new Set(), pushes: kind === 'attempt' ? {} : null, getOnly: null, releases: [], drained: false, cancelled: false,
      releaseHeld: null, scoped: null, finishing: null, cleanup: null, workDone: false,
    };
    // Reserved, and its transition published, BEFORE any owner callback runs (the run's newAttempt, `scope`, the view's
    // withScope): a settle() called from inside one finds this lease opening, cancels it and waits for it; a sibling finds it busy.
    state = 'opening';
    current = lease;
    let retired;
    transition = new Promise((resolve) => { retired = resolve; });
    const held = new Promise((resolve) => { lease.releaseHeld = resolve; });
    let entered;
    const viewReady = new Promise((resolve) => { entered = resolve; });
    try {
      if (fresh) run.newAttempt();
      lease.scoped = Promise.resolve(top.withScope(scope(), (view) => { entered(view); return held; }));
    } catch (error) {
      lease.phase = 'finished';
      state = 'failed-open';
      current = null;
      retired();
      return Promise.reject(error);
    }
    // The scope's own failure is read in `finish` (or below); until then it must not be an unhandled rejection.
    lease.scoped.catch(() => {});
    const outcome = (async () => {
      let projection;
      try {
        lease.view = await Promise.race([viewReady, lease.scoped.then(() => { throw new Error('the lease\'s scope closed before it opened'); })]);
        lease.getOnly = compat ? createGetOnly(compat) : null;
        const adopt = (release) => {
          if (typeof release !== 'function') throw new TypeError('adopt: a release function is required');
          if (lease.drained) throw refusal(LEASE_CODES.FINISHED, 'nothing was adopted: the lease has already released what it made');
          lease.releases.push(release);
        };
        const check = () => ingressRefusal(lease);
        // `fence` lets the projection fence a member itself, so the one fenced object can also go where the lease's projection
        // is not yet made (the operations a lease is minted with), and stay the same object there and on the lease.
        const members = await project(lease.view, Object.freeze({ kind, getOnly: lease.getOnly ? lease.getOnly.client : null, adopt, fence: (value, provision) => fence(value, check, authority, !lease.pushes ? null : provision === true ? lease.pushes : provision === BESIDE ? { of: lease.pushes } : null), asIs: boxAsIs }));
        if (lease.cancelled) throw refusal(LEASE_CODES.CANCELLED, 'the lease was cancelled while it was opening');
        // Built inside the open: a member the projection cannot hand over (a getter that throws) fails the open, which frees
        // what it made and closes its scope, rather than leaving the lease opening.
        const built = { kind, cancelled: () => lease.cancelled };
        for (const key of Object.keys(members || {})) built[key] = asIs.has(members[key]) ? asIs.get(members[key]) : fence(members[key], check, authority);
        if (lease.getOnly) built.getOnly = lease.getOnly.client;
        built.task = (name, fn) => {
          const why = check();
          return why ? Promise.reject(why) : runTask(lease, name, fn);
        };
        projection = Object.freeze(built);
      } catch (error) {
        // A failed open frees what it made and lets its scope close before withAttempt rejects; the open's error is the outcome.
        lease.phase = 'finished';
        try {
          if (lease.getOnly) lease.getOnly.revoke('lease-finished');
          await releaseAll(lease, async (_, fn) => { try { await fn(); } catch { /* the open's own error is what the caller is told */ } });
        } finally {
          lease.releaseHeld();
          try { await lease.scoped; } catch { /* likewise */ }
          state = 'failed-open';
          current = null;
        }
        throw error;
      }
      lease.phase = 'ready';
      state = 'ready';
      let result;
      try {
        result = { value: await work(projection) };
      } catch (error) {
        result = { error };
      }
      lease.workDone = true;
      const cleanup = lease.finishing ? await lease.finishing : await finish(lease);
      retire(lease);
      if ('error' in result) throw result.error;
      if (cleanup.length > 0) throw Object.assign(new Error('the lease did not retire cleanly'), { code: LEASE_CODES.FAILED, cleanup });
      return result.value;
    })();
    outcome.then(retired, retired);
    return outcome;
  }

  // A task registered on the lease: joined when the lease finishes. Its context is revoked when THE TASK settles.
  function runTask(lease, name, fn) {
    if (typeof fn !== 'function') return Promise.reject(new TypeError('task: a function is required'));
    // Taken as given only when it is a string: a refusal later must not run a caller's toString.
    const label = typeof name === 'string' ? name : 'unnamed';
    let settled = false;
    const own = compat ? createGetOnly(compat) : null;
    const check = () => {
      if (state === 'ended') return refusal(LEASE_CODES.CLOSED, 'a call was not sent: the build\'s root has ended');
      if (settled) return refusal(LEASE_CODES.TASK_SETTLED, `a call was not sent: task ${label} has settled`);
      return null;
    };
    const ctx = Object.freeze({ client: fence(taskClient(lease.view), check), getOnly: own ? own.client : null, cancelled: () => lease.cancelled });
    const done = Promise.resolve().then(() => fn(ctx)).finally(() => {
      settled = true;
      if (own) own.revoke('task-settled');
      lease.tasks.delete(done);
    });
    lease.tasks.add(done);
    // Observed here as well as by the join: a task whose caller ignores it and that rejects before the lease finishes must not
    // surface as an unhandled rejection. The caller still receives `done` and sees its outcome unchanged.
    done.catch(() => {});
    return done;
  }

  function cancel() {
    const lease = current;
    if (!lease) return;
    lease.cancelled = true;
    if (lease.phase === 'ready') lease.finishing = finish(lease);
  }

  function settle() {
    if (ended) return ended;
    // `ended` is set only once the body below first yields; `closing` refuses a lease opened from inside the cancel before that.
    closing = true;
    ended = (async () => {
      cancel();
      if (transition) await transition;
      state = 'ended';
      return end();
    })();
    return ended;
  }

  return Object.freeze({ withAttempt, cancel, settle, state: () => state });
}


// -- Terminal continuations (configuration <-> managed create) --
// Two operations cross from one family's scope into the other's, and each is a TERMINAL: it performs one fixed operation, bound
// when it was minted, and nothing else.
//
//   C -> M  a configuration variable's value row, claimed from the managed store (managed-create-context.js `claimValue`), is
//          sent as ONE planned POST inside a managed create set: `claimValue` answers `{claimed, terminal}`, `valueWrite(claimed,
//          terminal, {label})` performs it.
//   M -> C  a protected configuration create opens its managed set and, inside it, pushes the artifact the set was opened for:
//          `creates.run(desc, work)` hands `work` a creation-bound writer; the set hands its send a grant; `writer.push(grant)`
//          performs the one push `pushArtifact(kind, id)`.
//
// What a terminal answers is decided by identities this module minted, kept in WeakMaps of ONE authority (one per root), never
// by the fields of what it is handed: a copied record with equal fields, a writer spread into another object, a grant or a
// terminal of another set, claim, lease or root is refused `continuation-refused` before either side is spent or marked, and
// before anything else of the call (its label) is read. What is NOT claimed: a caller that forwards a whole matching pair
// (claimed + terminal, writer + grant) can still perform that pair's own operation - exactly that one, once - and is not
// detected; JavaScript cannot tell a forwarded capability from its holder.
const { createEditTerminals, EDIT_CODES, unsent } = require('./edit-writer.js');
const TERMINAL_CODES = Object.freeze({
  REFUSED: 'continuation-refused',
  SPENT: EDIT_CODES.SPENT,
  ABSENT: EDIT_CODES.ABSENT,
  NOT_COMPOSED: 'not-composed',
  STORE_MISSING: 'protected-store-missing',
  LEASE: 'lease-finished',
});

/**
 * One root's terminal authority. Owner-only: the build root makes it once and composes each lease's ports from it.
 *
 * @param {object} parts
 * @param {(dataverse: object, planned: object) => Promise<unknown>} parts.postValue - the one planned value POST
 *   (configuration-create-bindings.js `postPlannedVariableValue`), injected by the owner: this module cannot require scripts/lib
 * @param {string} parts.deleteCode - the code a removal in a value set is refused with (configuration-create-bindings.js `DELETE_CODE`)
 * @returns {Readonly<{bindValueEntrance: (bound: ValueEntrance) => void, port: (lease: TerminalLease) => TerminalPort}>}
 * @typedef {{classifierFor: (recorded: Recorded) => Function, acceptValueResult: (recorded: Recorded) => Function}} ValueEntrance
 * @typedef {{token: string, epoch: number, planned: object, key: string, id: string, parentId: string}} Recorded
 * @typedef {object} TerminalLease
 * @property {() => boolean} ready - the lease is ready (not opening, finishing or finished)
 * @property {{claimValue: Function}} context - the owner-composed managed create context; its store is bound at composition
 * @property {(cv: object, args: object, send: (child: object) => Promise<unknown>) => Promise<object>} valueSet - runs one managed
 *   value set beneath `cv` (the context's `run`, opened from that view) and answers its set outcome
 * @property {() => object|null} store - the latched, unended managed binding store, or null
 * @property {boolean} managed - the build is protected-eligible (eligibility, not proof of a store)
 * @property {(fn: (cv: object) => Promise<unknown>) => Promise<unknown>} open - opens a configuration write scope of the lease
 * @property {(op: object, openSet: Function, fn: Function) => Promise<unknown>} protectedDriver - the protected create's body (`cp`)
 * @property {(op: object, fn: (ids: object, grant: undefined) => Promise<unknown>) => Promise<unknown>} plainDriver - the plain body
 * @property {(op: object, args: object, inner: (child: object) => Promise<unknown>) => Promise<unknown>} openManagedSet - op's one M set
 * @property {(kind: string, id: string, parent?: object) => Promise<unknown>} push - the one push under `parent`: a protected create's
 *   or covering edit's set child, a plain create's or edit's lease token (build-operations.js leaseParent; an edit reads `rowSeen`, `readRow`: edit-writer.js)
 */
function createTerminalAuthority(parts) {
  const { postValue, deleteCode } = parts || {};
  if (typeof postValue !== 'function' || typeof deleteCode !== 'string') throw new TypeError('createTerminalAuthority: postValue and deleteCode are required');
  let entrance = null;
  // claimed object -> record, terminal -> record: the two must lead to the SAME record (their mutual association).
  const claims = new WeakMap();
  const terminals = new WeakMap();
  // writer -> creation, grant -> set state.
  const writers = new WeakMap();
  const grants = new WeakMap();
  // The latest record claimed for each token, per lease: an older record of a token claimed again is no longer current. Keyed by
  // the lease, so a retired lease's claims go with it; a spent record leaves the index at once.
  const latest = new WeakMap();
  const latestOf = (lease) => { let index = latest.get(lease); if (!index) { index = new Map(); latest.set(lease, index); } return index; };
  // Held while a binding reads what it is handed: a binding re-entered from one of those reads is refused, never a second one.
  const BINDING = Object.freeze({});

  const refused = (what) => refusal(TERMINAL_CODES.REFUSED, `${what} was refused unsent: it is not the continuation it was minted for`);
  // An edit's parent token and an exact edit's operation are minted as a create's are (runCreate), and required as lazily.
  const edits = createEditTerminals({ refusal, refused, grants, leaseCode: TERMINAL_CODES.LEASE, composeCode: TERMINAL_CODES.NOT_COMPOSED,
    leaseParent: (lease) => require('./build-operations.js').leaseParent(lease), mintOperation: (parts) => require('./build-operations.js').mintOperation(parts) });

  function bindValueEntrance(bound) {
    if (entrance !== null) throw refusal(TERMINAL_CODES.REFUSED, 'the value entrance is composed once per root');
    entrance = BINDING;
    try {
      const classifierFor = bound ? bound.classifierFor : undefined;
      const acceptValueResult = bound ? bound.acceptValueResult : undefined;
      if (typeof classifierFor !== 'function' || typeof acceptValueResult !== 'function') throw new TypeError('bindValueEntrance: classifierFor and acceptValueResult are functions');
      entrance = Object.freeze({ classifierFor, acceptValueResult });
    } catch (error) {
      entrance = null;
      throw error;
    }
  }

  // `push` reads its receiver: the writer it was called on must be the minted one, so a spread copy `{...w}` (which keeps the
  // function but not the identity) is refused. One function for every writer of this authority, defined once.
  function push(grant) {
    const creation = writers.get(this);
    if (!creation) return Promise.reject(unsent(refused('a push')));
    const { lease } = creation;
    if (!lease.ready()) return Promise.reject(unsent(refusal(TERMINAL_CODES.LEASE, 'a push was refused unsent: its lease is not ready')));
    if (!creation.live) return Promise.reject(unsent(refused('a push')));
    // One spend record per mode: a plain writer is spent on its creation; a protected one on its set's grant (one set per
    // creation, reserved by `openSet`), so the grant's own `used` is what stops its second push.
    if (creation.mode === 'plain') {
      if (creation.used || grant !== undefined || creation.id === null) return Promise.reject(unsent(refused('a push')));
      creation.used = true;
    } else {
      const set = grants.get(grant);
      if (!set || !set.live || set.used || creation.set !== set || set.creation !== creation || creation.id === null) return Promise.reject(unsent(refused('a push')));
      set.used = true;
    }
    // Entered by the call itself, while the lease was found ready: a cancel after the call cannot reach a push entered later.
    try {
      return edits.track(creation, Promise.resolve(lease.push(creation.kind, creation.id, creation.mode === 'plain' ? creation.op.parent : creation.set.child)));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function port(lease) {
    if (!lease || typeof lease.ready !== 'function' || typeof lease.store !== 'function' || typeof lease.open !== 'function') throw new TypeError('port: a lease with ready, store and open is required');
    // Decided once per lease: `managed => bound protected writer or refusal` - a protected-eligible build whose store is not
    // latched stops; it never falls to a plain push.
    const mode = lease.managed ? (lease.store() ? 'protected' : 'missing') : 'plain';

    async function claimValue(token, claim, op) {
      if (entrance === null || entrance === BINDING) throw refusal(TERMINAL_CODES.NOT_COMPOSED, 'a value was not claimed: the value entrance is not composed');
      if (!lease.ready()) throw refusal(TERMINAL_CODES.LEASE, 'a value was not claimed: its lease is not ready');
      const store = lease.store();
      if (!store) throw refusal(TERMINAL_CODES.STORE_MISSING, 'a value was not claimed: the managed binding store is not latched');
      const c = claim || {};
      const o = op || {};
      const asked = { id: c.id, parentId: c.parentId, capture: c.capture, declarationSha256: c.declarationSha256 };
      const planned = o.planned;
      const key = o.key;
      // Read again after the caller's fields: a getter among them may have ended the lease or changed its store.
      if (!lease.ready()) throw refusal(TERMINAL_CODES.LEASE, 'a value was not claimed: its lease is not ready');
      if (lease.store() !== store) throw refusal(TERMINAL_CODES.STORE_MISSING, 'a value was not claimed: the managed binding store changed');
      const answer = lease.context.claimValue(token, asked);
      const claimed = Object.freeze(answer);
      const terminal = Object.freeze(Object.create(null));
      const record = { lease, store, token, epoch: claimed.epoch, planned, key, id: asked.id, parentId: asked.parentId, claimed, used: false };
      claims.set(claimed, record);
      terminals.set(terminal, record);
      latestOf(lease).set(token, record);
      return Object.freeze({ claimed, terminal });
    }

    function valueWrite(claimed, terminal, opts) {
      // (1) Both identities, their association, liveness - before either is spent and before `opts` is read.
      const record = claims.get(claimed);
      if (!record || terminals.get(terminal) !== record || record.used || record.lease !== lease) return Promise.reject(refused('a value write'));
      if (!lease.ready()) return Promise.reject(refusal(TERMINAL_CODES.LEASE, 'a value write was refused unsent: its lease is not ready'));
      const index = latestOf(lease);
      if (lease.store() !== record.store || index.get(record.token) !== record) return Promise.reject(refused('a value write'));
      record.used = true;
      index.delete(record.token);
      // (2) Only now the caller's label; (3) the configuration scope; (4) the bound value set over the recorded inputs.
      let label;
      try { label = opts ? opts.label : undefined; } catch (error) { return Promise.reject(error); }
      const recorded = Object.freeze({ token: record.token, epoch: record.epoch, planned: record.planned, key: record.key, id: record.id, parentId: record.parentId });
      return lease.open((cv) => lease.valueSet(cv, {
        attempts: [record.claimed], classify: entrance.classifierFor(recorded), deleteCode, label, acceptResult: entrance.acceptValueResult(recorded),
      }, (child) => postValue(child.dataverse, recorded.planned)));
    }

    async function runCreate(desc, work) {
      if (typeof work !== 'function') throw new TypeError('creates.run: a work function is required');
      if (!lease.ready()) throw refusal(TERMINAL_CODES.LEASE, 'a create was not run: its lease is not ready');
      if (mode === 'missing') throw refusal(TERMINAL_CODES.STORE_MISSING, 'a protected create was not run: the managed binding store is not latched');
      // One operation per call (./build-operations.js): its snapshot is the only read of `desc`, and it ends with this call's record.
      const { mintOperation, leaseParent } = require('./build-operations.js');
      const { op, pair } = mintOperation({ operation: 'create', mode, lease, parent: leaseParent(lease), desc, alive: () => creation.live });
      const { kind, key, identity } = op.desc;
      // Read again after the snapshot (a Proxy descriptor's traps may have run), as claimValue does.
      if (!lease.ready()) throw refusal(TERMINAL_CODES.LEASE, 'a create was not run: its lease is not ready');
      const creation = edits.enter({ lease, mode, op, kind, key, id: null, set: null, live: true, used: false }, identity ? identity.parentId : undefined);
      const writer = Object.freeze({ push });
      writers.set(writer, creation);
      try {
        if (mode === 'plain') {
          // The plain body names the ids; the writer's target is fixed by that call, not by the push.
          const result = await lease.plainDriver(op, pair('continuation', (ids, grant) => {
            if (grant !== undefined) return Promise.reject(unsent(refused('a plain create')));
            if (creation.id === null) creation.id = ids && ids.id;
            return work(ids, undefined, writer);
          }));
          return { result, settled: edits.settled(creation) };
        }
        // The protected body gets a creation-bound `openSet` (no creation to substitute) and the wrapper that passes the
        // writer to `work` - the body itself forwards only the grant.
        const openSet = (args, send) => {
          if (!creation.live || creation.set !== null) return Promise.reject(refused('a managed set'));
          // The set is reserved before anything the caller handed over is read, and its target is read once: a second openSet
          // (from a getter, or while the opener awaits) finds it taken and is refused before the opener is asked.
          const set = { creation, live: false, used: false, child: null };
          creation.set = set;
          let kind;
          let id;
          try {
            const artifact = args ? args.artifact : undefined;
            kind = artifact ? artifact.kind : undefined;
            id = artifact ? artifact.id : undefined;
          } catch (error) {
            creation.set = null;
            return Promise.reject(error);
          }
          if (kind !== creation.kind) {
            creation.set = null;
            return Promise.reject(refused('a managed set'));
          }
          creation.id = id;
          return lease.openManagedSet(op, args, async (child) => {
            set.live = true;
            set.child = child;
            const grant = Object.freeze(Object.create(null));
            grants.set(grant, Object.assign(set, { grant }));
            try { return await send(grant); } finally { set.live = false; }
          });
        };
        const result = await lease.protectedDriver(op, pair('opener', openSet), pair('continuation', (ids, grant) => work(ids, grant, writer)));
        return { result, settled: edits.settled(creation) };
      } finally {
        edits.leave(creation);
      }
    }

    return Object.freeze({ claimValue, valueWrite, creates: Object.freeze({ run: runCreate }), edits: edits.port(lease) });
  }

  return Object.freeze({ bindValueEntrance, port });
}

module.exports = { BESIDE, createGetOnly, fallbackUnlessCancelled, createAttemptLeases, LEASE_CODES, createTerminalAuthority, TERMINAL_CODES };
