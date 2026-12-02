'use strict';
// The two create facets of a gate run (engine/gates/gate-run.js): the managed create set (`managedCreateSet(set)`,
// `runManagedCreateSet(from, set, fn)`) and the create run handle (`createRun()`), with the state they keep for the run.
// They are wired into the run here, not in gate-run.js, so the run's own module keeps the admission, the fence and the
// scopes, and this one what the two facets add to them: the screen of a request admitted inside a set, what a scope of
// either facet does when it closes, the reader a create scope's view carries, and the run's methods for them.
//
// The managed create set facet is the send-once row protocol of a protected create set (engine/gates/managed-create-set.js),
// for a run made with the content kit (`createGateRun({ managedCreate })`) and bound to its binding store
// (`bindManagedCreateStore`). Inside a set, the universal workflow screen and the set are asked in the order the ambient
// route composes them, every refusal is kept as the set's first local failure, and the set closes with its scope (a request
// sealed and not answered is then an unknown fact). The create run handle is no HTTP facet: it is the pin scope of one
// stable create (engine/gates/create-run.js), released when its scope closes; `materialisedHook(deps)` is the hook between
// draft and push, which pins a draft in the scope of the view it is given. A scope of either opened beneath another of its
// kind is its own (fresh state, fresh pins), as the ambient scopes are.
//
// Both facets keep one rule (stated in managed-create-set.js and create-run.js): after every callback or await that hands
// control to code outside the gate, everything is validated again before the next effect, and a reply acknowledges
// nothing unless its request was physically handed to the socket. The hand-off points are every `await` and every call
// of a function not defined in engine/gates/, read from the source by engine/tests/helpers/hand-off-points.js; the
// hand-off table of scripts/tests/gate-managed-create.test.js fails for one it has no row or reasoned exemption for.

const L = require('../context/scope-lineage.js');
const { workflowEffectOf } = require('../context/workflow-effect-gate.js');
const MC = require('./managed-create-set.js');
const CR = require('./create-run.js');
const LL = require('./leave-loop.js');

// `fn()`, with a throw or a rejection kept as the managed create set's local failure before it is passed on.
function setLatched(state, fn) {
  let out;
  try {
    out = fn();
  } catch (e) {
    MC.latchSet(state, e);
    throw e;
  }
  if (out !== null && (typeof out === 'object' || typeof out === 'function') && typeof out.then === 'function') {
    return out.then(undefined, (e) => { MC.latchSet(state, e); throw e; });
  }
  return out;
}

/**
 * The create facets of one run. `managedCreate`: the content kit (checked here), or null — a run without it opens no
 * create set, and its screens are exactly what they were. From the run: `owner` (its identity), `currentAttempt()`,
 * `viewLineages` (view -> lineage), `effectHandle(admission, inner, ctx)` (its workflow send handle),
 * `handoffRefused(why)` (its refusal of a handoff), `late(evidence)` (keeps a reply that is no longer the set's) and
 * `track(scope, lineage)` (counts a call of a view, for `pending` and `drain`).
 */
function createCreateFacets({ managedCreate = null, owner, currentAttempt, viewLineages, effectHandle, handoffRefused, late, track, changes = Object.seal({ count: 0, open: false, cell: null }) }) {
  const kit = managedCreate === null ? null : MC.checkCreateKit(managedCreate);
  // The run's managed binding store, bound once (as the ambient deferred gate is), and each create set's state by the
  // frozen key its tickets carry as their `managedCreateSet` facet.
  let store = null;
  const sets = new WeakMap();
  // Each create scope's pins by the frozen key its lineage carries as its `createRun` facet, and why each draft of the
  // run was not sent (draft key -> error), as lib/creates-stable-build.js keeps `draftRefusals`.
  const pinScopes = new WeakMap();
  const draftRefusals = new Map();
  // The run's publication barrier, bound once (bindPinBarrier): its create pins are what the hook sets, and its pin screen
  // is asked at every handoff of every connection of the run — universal, independent of any scope, so a sibling, the
  // root or a second client of the run cannot write a pinned row either.
  let barrier = null;
  let pinScreen = null;
  // The bound screen's teller of an attempt's physical answer (publication-pin-screen.js answerTo), read once at binding.
  let answerTo = null;
  // The bound barrier's answer to `out`: null (exactly) to hand it off, or the pin's refusal — read closed (leave-loop.js
  // pinAnswerOf: the pin's 409, with a reason of its closed list for this request, an answer not read before) and answered
  // as the gate's own 409, never the screen's object. An answer that is neither is refused (fail closed: a screen that
  // answered something else — undefined, a bare 409 or a 201 included — has not said the write may leave).
  const pinReads = LL.createDecisions();
  // Each issuance's token for the pin screen (issuance -> a frozen empty object): what a pin may know of the physical attempt it
  // is shown — the same token at each screen of one send (its dispatch check, its handoff, a re-read), another for each new
  // issuance (a retry, a 401 refresh). Opaque by design: it is not the issuance (whose `{ token }` is a credential), the
  // admission, the send or the logical offer (which spans retries), and nothing reads it back.
  const surrogates = new WeakMap();
  const surrogateOf = (issuance) => {
    if (issuance === null || typeof issuance !== 'object') return undefined;
    if (!surrogates.has(issuance)) surrogates.set(issuance, Object.freeze({}));
    return surrogates.get(issuance);
  };
  // The token of the screen under way (shown.pinStop), for its one synchronous call: put back after it, so a screen a
  // matcher started meanwhile (a nested hand-off) is shown its own and leaves the outer one's in place.
  let showing;
  const pinStop = (out) => {
    const stopped = pinScreen ? pinScreen(out, showing) : null;
    if (stopped === null) return null;
    const answer = pinReads.pinAnswerOf(stopped, out);
    if (answer) return answer;
    throw handoffRefused('the run\'s create pin screen did not answer whether it may leave');
  };
  // The pin screen of `out` as `issuance`'s attempt: the one entry of both screens of a send, the dispatch facets' and the
  // handoff's (atHandoff).
  const shown = Object.freeze({
    pinStop: (out, issuance = null) => {
      const prior = showing;
      showing = surrogateOf(issuance);
      try {
        return pinStop(out);
      } finally {
        showing = prior;
      }
    },
  });

  // The state of the managed create set `lineage` is in (the nearest: a set opened beneath another one is its own), or
  // null — always null for a run without the kit.
  const setOf = (lineage) => {
    const key = kit ? L.lineageFacets(lineage).managedCreateSet : undefined;
    return key ? sets.get(key) : null;
  };

  // The workflow screen of a request admitted inside a managed create set: the two gates the ambient route composes in
  // the client's one slot (lib/managed-create-transport.js composeWriteGates, the workflow effect gate first, as
  // lib/build-model-app.js composes them), asked in that order, with the same refusals. Whatever refuses it — either gate,
  // two claims, a claimed handle's mark — is kept as the set's first local failure before it is thrown.
  function screenInSet(admission, set, facts) {
    const req = { ...facts, headers: admission.headers };
    const { w, m } = setLatched(set, () => {
      const workflow = admission.conn.gate.screen(req);
      const managed = MC.screenSet(set, store, req);
      if (workflow && managed) throw MC.twoClaims(req.method);
      return { w: workflow, m: managed };
    });
    admission.screened = true;
    // Kept for the handoff (atHandoff): the set is asked again there, and its refusals there are the set's too.
    admission.inSet = { state: set, m };
    if (w) {
      const ctx = workflowEffectOf(facts.scope);
      admission.once = true;
      admission.effectToken = ctx && ctx.effect ? ctx.effect.token : null;
      const inner = effectHandle(admission, w, ctx);
      return { dispatching: () => setLatched(set, () => inner.dispatching()), answered: (res) => inner.answered(res) };
    }
    if (!m) return null;
    admission.once = true;
    // The set's own failures are kept by the set, not by the request's lineage: a lineage keeps a failure for every scope
    // above it too, and a refused row of an inner set must not fail the set it was opened in (the ambient scopes are
    // independent). The seal is not made for a request whose scope (an enclosing one included) closed or whose attempt is
    // over: the fence would refuse it, and a row sealed and never sent would read as possibly applied.
    return {
      dispatching() {
        // A set that ended refuses by its own rule (the ambient refusal); one still open whose scope is gone refuses here
        // — now, and again inside the set's dispatching after its store read (the store's code), right before the seal.
        const authorised = () => {
          if (!set.closed && (admission.attempt !== currentAttempt() || !L.lineageLive(admission.lineage))) {
            throw handoffRefused('its scope closed, or its attempt ended, before its create set sealed it');
          }
        };
        try {
          authorised();
        } catch (e) {
          MC.latchSet(set, e);
          throw e;
        }
        return m.dispatching(authorised);
      },
      answered(res) {
        // A reply is read for the set only while the request is still the set's: in the attempt and the scope it was
        // admitted in, and the store holding its seal in the set's send window (another run may have claimed the attempt
        // since) — asked before the reply is read and again once it is (the set's handle). Otherwise it is late evidence:
        // nothing is noted for whoever holds the attempt now, and the close counts the request unknown. A transport error
        // after the handoff is such a reply too; a request that never reached the socket has no reply for the set at all.
        const ours = () => (admission.attempt !== currentAttempt() ? 'superseded' : !L.lineageLive(admission.lineage) ? 'closed' : null);
        return m.answered(res, ours, (why, status) => late(Object.freeze({ token: m.token, status, state: why })));
      },
    };
  }

  // Whether `view` may pin a draft now: `{ scope }`, the pins of the create scope it was made in (the nearest), or
  // `{ why }` — no create scope, or one that ended, was cancelled or belongs to an attempt that is over.
  const authority = (view) => {
    const lineage = viewLineages.get(view);
    const key = lineage ? L.lineageFacets(lineage).createRun : undefined;
    if (!key) return { why: CR.NOT_UNDER };
    const scope = pinScopes.get(key);
    if (scope.released || !L.lineageLive(lineage) || !L.lineageCurrent(lineage, currentAttempt())) return { why: CR.ENDED };
    return { scope };
  };

  // A create set's handle, and its state (kept here, by the frozen key the handle carries: no ticket exposes it). The
  // attempt is read before the set's state is made: the batch reader (the content kit's batchConfig) is host code, and a
  // handle minted after it for an attempt it rolled the run over to would open the set in the new attempt.
  function mintSet(set) {
    if (!kit) throw new TypeError('managedCreateSet: the run was made without the managed create content kit (createGateRun({ managedCreate }))');
    const attempt = currentAttempt();
    const state = MC.createSetState(set, kit);
    const key = Object.freeze({});
    sets.set(key, state);
    return { handle: L.mintHandle(owner, 'managedCreateSet', key, attempt), state };
  }

  return {
    /** The bound barrier's pin screen of `out` as `issuance`'s attempt (shown.pinStop), for the dispatch facets' check of what leaves. */
    pinStop: shown.pinStop,
    /** The screen of a request admitted in `admission`, when it was admitted inside a create set; undefined otherwise. */
    screen(admission, facts) {
      const set = setOf(admission.lineage);
      return set ? screenInSet(admission, set, facts) : undefined;
    },
    /**
     * At the handoff of `admission`'s request `out` (the run's fence, nothing awaited from here to the socket): `recheck()`,
     * the workflow gate's; then the run's create pins (a 409 a pin stops it with is answered here: it never leaves); then
     * — inside a set — the set's own (open, unlatched, its seal recorded and still the store's), asked after the pins'
     * matchers since they are code outside the gate. Each refusal is kept as the set's first local failure. Answers the
     * pin's 409, or null to go on to the run's last checks (stillOpen). `issuance`: the credential the hand-off was checked
     * with, shown to the pin screen only as its token (pinStop).
     */
    atHandoff(admission, recheck, out, issuance = null) {
      const { inSet } = admission;
      const run = () => {
        recheck();
        const stopped = shown.pinStop(out, issuance);
        if (stopped) return stopped;
        if (inSet && inSet.m) inSet.m.recheck();
        return null;
      };
      return inSet ? setLatched(inSet.state, run) : run();
    },
    /** The last check before the socket, reading nothing (gate-run.js runs it after its own): the set open and unlatched. */
    stillOpen(admission) {
      if (admission.inSet && admission.inSet.m) admission.inSet.m.stillOpen();
    },
    /**
     * `admission`'s request was handed to the socket, under `issuance`. Its attempt's token is kept on the admission with
     * the bound screen's teller (`leftAs`), for the reply of the one send that left (effect-handle.js attemptReply) to be told
     * to the pin that let that attempt through: nothing outside the gate is asked here, in the books.
     */
    handedOff(admission, issuance = null) {
      if (admission.inSet && admission.inSet.m) admission.inSet.m.handed();
      const token = issuance !== null && typeof issuance === 'object' ? surrogates.get(issuance) : undefined;
      admission.leftAs = token !== undefined && answerTo !== null ? Object.freeze({ token, answerTo }) : null;
    },
    /** The store epochs `admission`'s request is held to through its hand-off: its seal's, inside a set (epoch-hold.js). */
    fences(admission) {
      return admission.inSet && admission.inSet.m ? [admission.inSet.m.fence] : [];
    },
    /** What a view made in `lineage` carries for these facets: a create scope's reader, as `view.createRun`. */
    decorate(view, lineage) {
      const pinScope = L.lineageFacets(lineage).createRun;
      if (pinScope) view.createRun = CR.pinReader(pinScopes.get(pinScope), () => L.lineageLive(lineage) && L.lineageCurrent(lineage, currentAttempt()));
    },
    /** What a scope of `facet` (its key `value`) ends with it, once its lineage is closed. */
    close(facet, value) {
      if (facet === 'managedCreateSet') MC.closeSet(sets.get(value));
      if (facet === 'createRun') CR.releasePinScope(pinScopes.get(value), draftRefusals);
    },
    /** Whether `close(facet)` can throw: only a create set's or a create scope's runs code that can. */
    closeMayFail: (facet) => facet === 'managedCreateSet' || facet === 'createRun',
    methods: {
      /**
       * Bind the run's managed binding store (lib/managed-create-transport.js createDeferredManagedCreateGate `bind`):
       * once, to one store — the same store again is a no-op, another one a wiring fault.
       */
      bindManagedCreateStore(next) { store = MC.checkBind(store, next); },
      /** Whether the run is bound to `store` (the ambient gate's `boundTo`). */
      managedCreateBoundTo: (candidate) => Boolean(store) && store === candidate,
      /**
       * A protected create set's scope (`set` as lib/managed-create-transport.js runWithManagedCreateSet takes it). Every
       * mutation sent through a view of it is screened by the set (engine/gates/managed-create-set.js); a set opened
       * beneath another one is its own, with fresh state.
       */
      managedCreateSet: (set) => mintSet(set).handle,
      /**
       * Run `fn` in a create set's scope opened from `from` (a view of this run), answering as runWithManagedCreateSet
       * does: `{ value, error, localError, facts }`, never throwing for `fn`. `error` is what `fn` threw; when `fn` settled
       * but the scope kept a failure of a mark or a note the set did not keep, that failure (the set's own are its
       * `localError`).
       */
      async runManagedCreateSet(from, set, fn) {
        const { handle, state } = mintSet(set);
        if (typeof fn !== 'function') throw new TypeError('runWithManagedCreateSet needs the operation to run');
        // A view the run made (branded in viewLineages): a copy of one, a forwarding adapter or another run's view could
        // open the set over a lineage that is not the caller's, so it is refused before anything is opened.
        if (!viewLineages.has(from)) throw new TypeError('runManagedCreateSet: a view of this run is required (one the run made, not a copy of one or another run\'s)');
        let value;
        let own = null;
        let error = null;
        try {
          await from.withScope(handle, async (child) => {
            try {
              value = await fn(child);
            } catch (e) {
              own = { e };
              throw e;
            }
          });
        } catch (e) {
          error = own ? own.e : state.errors.includes(e) ? null : e;
        }
        return { value, error, ...MC.setOutcome(state) };
      },
      /** A stable create's pin scope (see engine/gates/create-run.js); one beneath another owns fresh pins. */
      createRun() {
        const key = Object.freeze({});
        pinScopes.set(key, CR.createPinScope());
        return L.mintHandle(owner, 'createRun', key, currentAttempt());
      },
      /**
       * Bind the run's publication barrier (lib/publication-barrier.js: `pinScreen`, `pinCreate`, and `publishScreen().watch`,
       * which tells the run its changes): once — the same barrier again is a no-op, another one a wiring fault. Its pin
       * screen is asked at every handoff of the run.
       */
      bindPinBarrier(next) {
        if (!next || typeof next.pinScreen !== 'function' || typeof next.pinCreate !== 'function') throw new TypeError('bindPinBarrier: a publication barrier (pinScreen, pinCreate) is required');
        if (barrier === next) return;
        if (barrier) throw new Error('bindPinBarrier: the run is already bound to another publication barrier');
        // The screen is obtained and checked before anything is bound: a barrier whose factory throws or answers no
        // screen leaves the run unbound (the protected hooks unavailable), never bound to pins nobody checks. The factory
        // is the barrier's code, so the binding is asked again after it.
        const screen = next.pinScreen();
        if (typeof screen !== 'function') throw new TypeError('bindPinBarrier: the barrier\'s pinScreen() answered no screen; the run is not bound to it');
        // The barrier tells each change of its pins and holds to the run's own count (gate-run.js `changes`), so a pin read
        // during which a pin was placed or released is read again (final-leave.js `rechecked`), and a pass decided while a
        // change is under way is refused. A barrier that offers no watch would have its pins read once, a pass decided on a
        // barrier that changed meanwhile: it is not bound (fail closed). Its watch answers the barrier's own cell saying a
        // change is under way (barrier-changes.js): a tell can come too late — a run bound mid-change hears only the end, an
        // earlier watcher's callback runs before this one is told — and the cell does not, so a barrier that answers none
        // is not bound either.
        const told = typeof next.publishScreen === 'function' ? next.publishScreen() : null;
        if (!told || typeof told.watch !== 'function') throw new TypeError('bindPinBarrier: the barrier offers no publishScreen().watch to tell the run its changes; the run is not bound to it');
        const cell = Reflect.apply(told.watch, told, [(what) => {
          // Anything but 'changing' ends the change and counts it: an unexpected tell re-reads, never skips a re-read.
          changes.open = what === 'changing';
          if (!changes.open) changes.count += 1;
        }]);
        if (cell === null || typeof cell !== 'object') throw new TypeError('bindPinBarrier: the barrier\'s watch answered no cell saying a change is under way; the run is not bound to it');
        if (barrier && barrier !== next) throw new Error('bindPinBarrier: the run was bound to another publication barrier while this one was being bound');
        changes.cell = cell;
        barrier = next;
        pinScreen = screen;
        answerTo = typeof screen.answerTo === 'function' ? screen.answerTo : null;
        // Binding is itself a change: a barrier already holding pins tells nothing when bound, so a pass prepared before
        // it (or a store's hold that bound it) would leave unscreened on the old count. Counting it makes that pass stale.
        changes.count += 1;
      },
      /**
       * The hook between draft and push (`materialised(view, { kind, id, artifact })`), the host's evidence given in
       * `deps` ({ store, families, prepare }: see engine/gates/create-run.js createMaterialisedHook), pinning with the bound
       * barrier. Each call is counted by the view it is given (`pending(view)`, `drain(view)`): a hook still reading its
       * evidence is that view's work, and no sibling's.
       */
      materialisedHook({ store: bindingStore = null, families, prepare } = {}) {
        if (bindingStore && !barrier) throw new TypeError('materialisedHook: the run has no publication barrier to pin with (bindPinBarrier)');
        const hook = CR.createMaterialisedHook({ store: bindingStore, families, prepare, pinCreate: (spec) => barrier.pinCreate(spec), refusals: draftRefusals, authority });
        return (view, draft) => {
          const lineage = viewLineages.get(view);
          const done = lineage ? track(Object.freeze({ createRun: true }), lineage) : null;
          const out = hook(view, draft);
          if (done) done(out);
          return out;
        };
      },
      /** Why each draft of the run was not sent: a copy, keyed `${kind}\0${id}`. */
      draftRefusals: () => new Map(draftRefusals),
    },
  };
}

module.exports = { createCreateFacets };
