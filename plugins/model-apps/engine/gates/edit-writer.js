'use strict';
// The edit terminal of a build's configuration port: `edits.run(target, work)` hands `work` ONE writer fixed to an existing row,
// whose `push(grant)` performs that row's one push `pushArtifact(kind, id)` and nothing else. An edit push is still a push - a
// push of a row the server lacks creates it - so it goes through a terminal of the same authority as a create's push
// (build-ports.js `createTerminalAuthority`), never through a member of the configuration scope's child.
//
// What the writer answers is decided by identities minted here, as for a creation writer: a writer spread into another object
// (`{...w}` keeps the function, not the receiver) or rebound is refused, a second push is refused `edit-writer-spent`, and the
// grant must be the one of the protected set that encloses the edit (none when no set does). A row nobody proved exists is
// refused `target-absent` before any push: proof is a read of that id by this root in this attempt (`lease.rowSeen`), else ONE
// keyed GET by id (`lease.readRow`), made before `work` runs. That GET exists only on the engine's route - today's route pushes
// without it - and is counted with the edit's other requests.
//
// A child created inside an edit (a new condition of a duplicate rule) never pushes its own writer: the parent's edit push
// carries it. Such a creation is COVERED when an edit of its parent's row is run while it is live and unpushed, and it then
// settles as that edit push ended: answered -> `done`, refused before sending (or never made) -> `nothing`, anything else ->
// `unknown`. A creation that neither pushed nor was covered settles `nothing`: nothing was sent for it. Coverage is decided by
// liveness, not by call nesting: ANY live, unpushed creation of the same lease whose parent is the edited row is covered, whatever
// the parent's kind. That is exact while a build runs its configuration operations one after another, as it does today; a build
// that runs creates concurrently must first match the parent's kind too, or a sibling's create could be covered by another edit.
//
// An edit push always states its parent, and only the edit writer states it: the live child of the set it covers, else (it covers
// no managed creation) a parent token of its own lease, minted for each push as a plain create's is. A push with no stated parent
// could be sent under the wrong scope, so the lease refuses one; a parent taken from the caller (its grant) or found by row could
// name another's scope. A covered managed creation whose set never opened or has ended (ENDED) leaves no scope: refused, unsent.
// Precedence: COVERED first (its creations and ONE set fixed before the row is proved, rechecked, never rescanned; two sets are
// refused), else EXACT: a kind the lease's protected driver updates itself under the spec's opt-in (`exact(kind)`; never a flag,
// a key or a grant) is one 'exact-edit' operation of the target's own `key` and normalized `id` (never normalized here) that proves
// the row, opens one set and runs work(writer, grant, {childIds}) under its child, entering no other edit meanwhile; else ordinary.
//
// A lease that lacks a member the route being taken calls (a create's push and its mode's driver, an edit's push) is refused
// before anything of the route is entered or sent: an incomplete port never spends a writer it cannot push.
//
// Every refusal made here before a push is entered is marked as one that sent nothing (engine/gates/refusal-count.js's record,
// count 0), so the configuration writer classes the item refused, not unknown. A push the lease entered and that failed is
// passed on unmarked: what it sent is not known here.

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const EDIT_CODES = Object.freeze({ SPENT: 'edit-writer-spent', ABSENT: 'target-absent' });
const ENDED = Object.freeze({ live: false, grant: undefined });
// The lease members each route calls; `readRow` is not among them: without it a row nothing proves exists is `target-absent`.
const ROUTE_MEMBERS = Object.freeze({ plain: ['push', 'plainDriver'], protected: ['push', 'protectedDriver', 'openManagedSet'], edit: ['push'] });

const lowered = (value) => (typeof value === 'string' && value ? value.toLowerCase() : null);
// A target member as its own data, read once: an inherited value or an accessor answers undefined, and no getter runs.
const ownData = (o, name) => { const d = Object.getOwnPropertyDescriptor(Object(o), name); return d && 'value' in d ? d.value : undefined; };
const unsent = (error) => {
  if (!Object.prototype.hasOwnProperty.call(error, GATE_REFUSAL)) Object.defineProperty(error, GATE_REFUSAL, { value: Object.freeze({ sentBefore: 0 }) });
  return error;
};
// Only the gate's own mark proves a refused push sent nothing (count 0); a positive count, no mark, or a mark that cannot be read
// leaves what was sent unknown. Read in a guard: this runs on a side branch nobody awaits, so it must not throw.
const sentNothing = (error) => { try { const mark = error[GATE_REFUSAL]; return !!mark && mark.sentBefore === 0; } catch { return false; } };
// A side branch, so the caller's promise and its turns are the ones the lease answered.
const follow = (promise, record, field) => promise.then(() => { record[field] = 'done'; }, (error) => { record[field] = sentNothing(error) ? 'nothing' : 'unknown'; });

/**
 * The edit terminals of one authority, sharing its grant table and its refusals.
 *
 * @param {object} parts
 * @param {(code: string, message: string) => Error} parts.refusal - the authority's coded refusal
 * @param {(what: string) => Error} parts.refused - the authority's `continuation-refused` refusal
 * @param {WeakMap<object, object>} parts.grants - the authority's grant -> set table (a set carries its `grant`)
 * @param {string} parts.leaseCode - the code a call on a lease that is not ready is refused with
 * @param {string} parts.composeCode - the code a call on a lease that lacks a member its route calls is refused with
 * @param {(lease: {ready: Function}) => object} parts.leaseParent - mints a parent token of a lease (build-operations.js)
 * @param {Function} [parts.mintOperation] - mints an exact edit's operation (ibid.); without either, an edit is refused unsent
 * @returns {Readonly<{enter: Function, track: Function, settled: Function, leave: Function, port: (lease: EditLease) => Readonly<{run: Function}>}>}
 * @typedef {object} EditLease - the members of a TerminalLease (build-ports.js) an edit reads, besides `ready` and `push`
 * @property {(kind: string, id: string) => boolean} [rowSeen] - this lease proved the row with that id exists (its fallback reads
 *   included) and no newer read found it gone
 * @property {(kind: string, id: string) => Promise<{status: number}>} [readRow] - one keyed GET of the row by id, through the
 *   lease's GET-only client
 */
function createEditTerminals(parts) {
  const { refusal, refused, grants, leaseCode, composeCode, leaseParent, mintOperation } = parts;
  const editors = new WeakMap();
  // lease -> its live creations, in the order they were entered; the leases an exact edit's work is running on (an edit entered
  // from inside it would open a second set inside the first), released however the work ends: `await` settles even an overridden `then`.
  const live = new WeakMap(), driving = new WeakSet();
  // No proof is kept here: the lease's `rowSeen` is the one record of what it proved (its fallback reads included), so a newer read
  // that finds the row gone is never masked by an older proof held on this side.
  const of = (map, lease, make) => { let value = map.get(lease); if (!value) { value = make(); map.set(lease, value); } return value; };
  const notReady = (what) => unsent(refusal(leaseCode, `${what} was refused unsent: its lease is not ready`));
  const complete = (lease, route, what) => {
    const missing = ROUTE_MEMBERS[route].find((member) => typeof lease[member] !== 'function');
    if (missing) throw unsent(refusal(composeCode, `${what} was refused unsent: its lease has no ${missing}`));
  };

  function enter(creation, parentId) {
    complete(creation.lease, creation.mode, 'a create');
    creation.parentId = lowered(parentId);
    creation.pushed = null;
    creation.cover = null;
    of(live, creation.lease, () => new Set()).add(creation);
    return creation;
  }
  const track = (creation, promise) => { creation.pushed = 'sent'; follow(promise, creation, 'pushed'); return promise; };
  function settled(creation) {
    const state = creation.pushed !== null ? creation.pushed : creation.cover ? creation.cover.state : null;
    return state === null ? 'nothing' : state === 'sent' ? 'unknown' : state;
  }
  function leave(creation) {
    creation.live = false;
    of(live, creation.lease, () => new Set()).delete(creation);
  }

  // Reads its receiver, as a creation writer's push does: one function for every edit writer, defined once.
  function push(grant) {
    const edit = editors.get(this);
    if (!edit) return Promise.reject(unsent(refused('an edit push')));
    const { lease } = edit;
    if (!lease.ready()) return Promise.reject(notReady('an edit push'));
    if (edit.used) return Promise.reject(unsent(refusal(EDIT_CODES.SPENT, 'an edit push was refused unsent: an edit writer pushes once')));
    const set = edit.set;
    const admitted = edit.live && (set === null ? grant === undefined : set.live && grants.get(grant) === set);
    if (!admitted) return Promise.reject(unsent(refused('an edit push')));
    // Stated after admission (a refused push mints and reads nothing) and before the writer is spent, so a parent that cannot be
    // stated refuses the push unsent: the writer and the creations it covers stay as if it was never pushed.
    let parent; let cause;
    try { parent = set === null ? leaseParent(lease) : set.child; } catch (error) { cause = error; }
    if (parent === null || typeof parent !== 'object') return Promise.reject(Object.assign(unsent(refusal(composeCode, 'an edit push was refused unsent: it has no parent to state')), { cause }));
    edit.used = true;
    edit.state = 'sent';
    let promise;
    try {
      promise = Promise.resolve(lease.push(edit.kind, edit.id, parent));
    } catch (error) {
      promise = Promise.reject(error);
    }
    follow(promise, edit, 'state');
    return promise;
  }

  async function exact(lease, t, kind, id, work) {
    complete(lease, 'protected', 'an edit');
    if (typeof mintOperation !== 'function') throw unsent(refusal(composeCode, 'an exact edit was refused unsent: no operation minter'));
    const key = ownData(t, 'key');
    if (typeof key !== 'string' || !key.trim() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw unsent(refused('an exact edit without its own key and normalized id'));
    let parent; try { parent = leaseParent(lease); } catch (error) { throw Object.assign(unsent(refusal(composeCode, 'an exact edit was refused unsent: it has no parent')), { cause: error }); }
    const edit = { lease, kind, id, set: ENDED, live: true, used: false, state: null };
    const { op, pair } = mintOperation({ operation: 'exact-edit', mode: 'protected', lease, parent, desc: { kind, key, id }, alive: () => edit.live });
    const opener = pair('opener', (args, send) => lease.openManagedSet(op, args, async (child) => {
      const set = { live: true, child, grant: Object.freeze(Object.create(null)) }; edit.set = set; grants.set(set.grant, set);
      try { return await send(set.grant); } finally { set.live = false; }
    }));
    const writer = Object.freeze({ push }); editors.set(writer, edit);
    const continuation = pair('continuation', async (ids, grant) => {
      if (driving.has(lease)) throw unsent(refused('an exact edit inside another')); driving.add(lease);
      try { return await work(writer, grant, ids); } finally { driving.delete(lease); }
    });
    try { return { result: (await lease.protectedDriver(op, opener, continuation) || {}).result }; } finally { edit.live = false; }
  }

  function port(lease) {
    async function run(target, work) {
      if (typeof work !== 'function') throw new TypeError('edits.run: a work function is required');
      if (!lease.ready()) throw notReady('an edit');
      complete(lease, 'edit', 'an edit');
      if (typeof leaseParent !== 'function') throw unsent(refusal(composeCode, 'an edit was refused unsent: its terminals have no parent minter'));
      if (driving.has(lease)) throw unsent(refused('an edit inside an exact edit\'s work'));
      const kind = ownData(target, 'kind');
      const id = ownData(target, 'id');
      const row = lowered(id);
      const absent = () => unsent(refusal(EDIT_CODES.ABSENT, 'an edit was refused unsent: nothing proves its row exists'));
      if (row === null || typeof kind !== 'string' || !kind) throw absent();
      // Fixed now, each with the set it ran in: the proof's await never picks another creation or set (rechecked before spending).
      const covers = [...of(live, lease, () => new Set())].filter((c) => c.parentId === row && c.pushed === null && !c.used && !(c.set && c.set.used)).map((c) => [c, c.set]);
      if (new Set(covers.map(([, s]) => s).filter(Boolean)).size > 1) throw unsent(refused('an edit covering creations of two sets'));
      const own = typeof lease.protectedDriver === 'function' ? Object.getOwnPropertyDescriptor(lease.protectedDriver, 'exact') : undefined;
      if (covers.length === 0 && own && typeof own.value === 'function' && own.value(kind) === true) return exact(lease, target, kind, id, work);
      if (!(typeof lease.rowSeen === 'function' && lease.rowSeen(kind, id) === true)) {
        if (typeof lease.readRow !== 'function') throw absent();
        let answer;
        try {
          answer = await lease.readRow(kind, id);
        } catch (error) {
          throw Object.assign(absent(), { cause: error });
        }
        const status = answer ? answer.status : undefined;
        // A failed read (401, 5xx) proves nothing either way, so it is refused the same; its status rides along as the cause.
        if (!Number.isInteger(status) || status < 200 || status > 299) throw Object.assign(absent(), { cause: { status } });
      }
      // Read again after the caller's fields and the GET: either may have outlived the lease.
      if (!lease.ready()) throw notReady('an edit');
      const edit = { lease, kind, id, set: null, live: true, used: false, state: null };
      if (covers.some(([c, s]) => !of(live, lease, () => new Set()).has(c) || c.set !== s || c.pushed !== null || c.used || (s && s.used))) throw unsent(refused('a covered edit'));
      for (const [creation, own] of covers) {
        // Covered: its own writer is spent, so the one push of this row is the edit's.
        creation.cover = edit;
        creation.used = true;
        if (own) own.used = true;
        if (creation.mode !== 'plain' && edit.set !== ENDED) edit.set = own && own.live ? own : ENDED;
      }
      const writer = Object.freeze({ push }); editors.set(writer, edit);
      try {
        return { result: await work(writer, edit.set === null ? undefined : edit.set.grant) };
      } finally {
        edit.live = false;
      }
    }
    return Object.freeze({ run });
  }

  return Object.freeze({ enter, track, settled, leave, port });
}

module.exports = { createEditTerminals, EDIT_CODES, unsent };
