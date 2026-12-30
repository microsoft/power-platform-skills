'use strict';
// The create drivers of the build root: the bodies the terminal authority (engine/gates/build-ports.js `createTerminalAuthority`)
// calls for each create it runs, each one handed the operation the authority minted for that call
// (engine/gates/build-operations.js) and the continuation paired with it. Private to the root: nothing a family is handed reaches
// a driver, an operation or a continuation.
//
// A driver acts for one operation only: it enters the operation before it reads or runs anything, and the entry refuses (sending
// and spending nothing) an operation that is not live, was entered already, was minted for another mode, or is handed with a
// continuation that is not its own. So a continuation saved from one create cannot run for another, even on the same row.
//
// The plain driver runs the selected plain configuration creation port (the terminal part's `plainCreates()`: the pass-through port,
// scripts/host/creates-passthrough.js) once, over the operation's own descriptor snapshot. That port, not the terminal, allocates
// the root id and one id per `childKeys` entry, and its envelope, its error and the caller's result inside it are passed on as
// they are. It is only ever entered for an operation minted in plain mode: a protected-eligible build whose store or protected
// driver is missing is refused by the authority, never driven plain.
//
// The configuration opener (createConfigurationOpener) is a lease's configuration write scopes over `{run, view, ready}` alone: a
// plain build composes it, and opens C, with no managed create context at all.
// - openC(from, fn): a configuration write scope beneath `from`, which is either a parent token of the lease (the opaque object
//   the authority mints for each of a lease's creates, engine/gates/build-operations.js leaseParent, known here by the lease's own
//   liveness `ready` and resolved to the bound view while the lease is ready) or a live set child (a protected push nests C under
//   its own M child).
//   Anything else - the lease, its view, another lease's token, a closed lease's - is refused unsent: there is no fallback.
// - open(fn): the same scope beneath the bound view, the family's unary open, which names no parent.
//
// The set drivers (createSetDrivers) run every managed set of a lease through the lease's managed create context's ONE checked run
// (host/managed-checked-run.js checkedRunOf), its executor the run's own set (engine/gates/create-facets.js runManagedCreateSet)
// opened from a view the opener holds: the lease's bound parent view, a configuration scope it opened, or the child of a set it
// is running. A caller never hands that view, and the context's ambient `ctx.run` (today's executor) is never called. The checked
// run is taken when a checked driver is first used, not when the drivers are composed: without a context they compose, and each
// checked driver refuses not-composed at use.
// - valueSet(cv, args, send): C->M, the value path. One checked set beneath `cv` (a scope openC opened and still open); `send` is
//   handed only the private fixed send, `{dataverse: {withoutSolution() -> {post}}}` over the set child's headerless provision
//   connection: configuration-create-bindings.js postPlannedVariableValue needs exactly `withoutSolution().post`, and the value
//   row is never sent in the solution, so no solution header can be added on this path. `Prefer` and the payload pass unchanged.
// - protectedDriver(op, openPushSet, enter): M->C, a protected create (or exact edit) is the SELECTED protected configuration
//   port's own body (configuration-protected-sets.js protectedOperationSeam), run once for the operation. Its set opens only for
//   a target that is a GUID string. Before the family's entry runs, the ids it is handed are checked against the operation: the
//   root id must be exactly (case and all) the target its set opened, and the child ids exactly the operation's own `childKeys` -
//   the seam passes the family's ids through unchecked. The entry is handed a frozen copy of the ids that were checked. The
//   operation's `identity` is not compared: the ids carry none, so the root id and `childKeys` are what binds them to it.
// - openManagedSet(op, args, inner): the operation's one primary set, `artifact` (the authority's link) stripped and the rest
//   copied (an array one level deep), opened from the lease's view; only while its operation is live and in its protected driver,
//   and spent only by a call that opens it. The membership a create still owes is an ordinary set of
//   the managed port, never a second set of the operation.
// - managedSet(args, inner): that ordinary set - the lease's `managedPort.set` binding of the port it selected - the same checked
//   run opened from the lease's view while the lease is ready, over arguments admitted by their shape before any is read (no value
//   terminal, no `artifact`, only claims: ordinaryClaims), and only for a call that binding admitted (the managed maker's `runSet`
//   is never admitted); `inner` is handed only own `dataverse.post` / `patch` over the set
//   child's solution connection, refused unsent once the set has ended.
//
// Made over a host (createApplyDrivers). The text below is the module's as it was, kept at its indent inside the factory so it
// reads as it did. The four registries it keeps (each opener's state, each set drivers' admitted ordinary set, each configuration
// input's selection, each exactly-editing port's `updates`) are the instance's own: an object one instance made is unknown to
// another. The Node host makes ONE instance per process (scripts/host/build-create-drivers.js), so every build root of a process
// shares it, as every root shared the module's registries before; a host that composes an instance per root keeps its roots apart.
// What it reads through its host, each a brand of a process-wide registry the host keeps:
//   checkedRunOf(ctx)                     the one checked run of a managed create context (host/managed-checked-run.js on Node)
//   protectedOperationSeam(port)          a protected configuration port's operation seam (host/configuration-protected-sets.js)
//   protectedLeasePort(hookup, args, b)   a lease's protected port made from the hookup it holds (the same module)
// taken by the function that uses it, before it reads its own arguments (engine/support/required-ports.js portsOnUse): a host that
// hands one wrongly is refused then, typed PORT_MISSING, with nothing of that call done.
const { TERMINAL_CODES } = require('../gates/build-ports.js');
const { enterOperation, isLeaseParent, operationLive } = require('../gates/build-operations.js');
const { normalizeGuid } = require('../contract/reconcile-common.js');
const { createRowProof } = require('./row-proof.js');
const { portsOnUse } = require('../support/required-ports.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

const HOST = Object.freeze({ checkedRunOf: null, protectedOperationSeam: null, protectedLeasePort: null });

function createApplyDrivers(host) {
const take = portsOnUse('createApplyDrivers', host, HOST);

const notComposed = (message) => Object.assign(new Error(`the create drivers were not composed: ${message}`), { code: TERMINAL_CODES.NOT_COMPOSED });
// A refusal that sent nothing (build-operations.js marks its own the same way), so a configuration step routes it as refused.
const SENT_NOTHING = Symbol.for('power-platform-skills.gate-refusal');
const refused = (what, why = 'it is not one this lease\'s drivers opened') => Object.defineProperty(Object.assign(new Error(`${what} was refused unsent: ${why}`), { code: TERMINAL_CODES.REFUSED }),
  SENT_NOTHING, { value: Object.freeze({ sentBefore: 0 }) });
const sameKeys = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

/**
 * @param {{creates: {run: (desc: object, execute: (ids: {id: string, childIds: object}) => Promise<unknown>) => Promise<object>}}} parts
 *   - the selected plain configuration creation port; its `run` is read once, here
 * @returns {Readonly<{plainDriver: (op: object, enter: (ids: object, grant: undefined) => Promise<unknown>) => Promise<object>}>}
 */
function createCreateDrivers({ creates } = {}) {
  const run = creates !== null && typeof creates === 'object' ? creates.run : undefined;
  if (typeof run !== 'function') throw notComposed('the plain creation port has no run function');

  async function plainDriver(op, enter) {
    const { desc } = enterOperation(op, { mode: 'plain', continuation: enter });
    return run.call(creates, desc, (ids) => enter(ids, undefined));
  }

  return Object.freeze({ plainDriver });
}

// `v` is a member of `set` while `fn(v)` runs, and leaves it when that settles.
const holding = (set, fn) => async (v) => {
  set.add(v);
  try { return await fn(v); } finally { set.delete(v); }
};

// Each configuration opener's own state, for the set drivers composed over it: nothing on the opener leads here.
const OPENERS = new WeakMap();

/**
 * @param {object} parts
 * @param {object} parts.run - the lease's gate run: its `configurationWrite` is read once, here
 * @param {object} parts.view - the lease's actual parent view, bound by the owner
 * @param {() => boolean} parts.ready - the lease's liveness, the one the root hands its terminal opener
 * @returns {Readonly<{openC: (from: object, fn: (cv: object) => Promise<unknown>) => Promise<unknown>,
 *   open: (fn: (cv: object) => Promise<unknown>) => Promise<unknown>}>}
 */
function createConfigurationOpener({ run, view, ready } = {}) {
  const configurationWrite = run !== null && typeof run === 'object' ? run.configurationWrite : undefined;
  if (typeof configurationWrite !== 'function') throw notComposed('the run has no configuration scope');
  if (view === null || typeof view !== 'object' || typeof view.withScope !== 'function') throw notComposed('no parent view');
  if (typeof ready !== 'function') throw notComposed('no liveness of the lease');
  // The scopes openC opened and the set children of the sets running now: each leaves its set when its callback settles.
  const scopes = new WeakSet();
  const children = new WeakSet();

  const scope = (at, fn) => {
    if (typeof fn !== 'function') throw new TypeError('openC: a function is required');
    return at.withScope(Reflect.apply(configurationWrite, run, []), holding(scopes, fn));
  };

  async function openC(from, fn) {
    // The lease first, for every parent: a set child is live only while its set runs, but its set is the lease's, so a child is
    // not opened once the lease is not ready even if its set has not unwound yet.
    if (!ready()) throw refused('a configuration scope');
    if (children.has(from)) return scope(from, fn);
    if (!isLeaseParent(from, ready)) throw refused('a configuration scope');
    return scope(view, fn);
  }

  async function open(fn) {
    if (!ready()) throw refused('a configuration scope');
    return scope(view, fn);
  }

  const opener = Object.freeze({ openC, open });
  OPENERS.set(opener, { run, view, ready, scopes, children });
  return opener;
}

/**
 * @param {object} parts
 * @param {object} parts.opener - the lease's configuration opener (createConfigurationOpener); its run's `runManagedCreateSet` is
 *   read once, here
 * @param {object} [parts.ctx] - the lease's managed create context (its checked run is the only set body), taken at first use
 * @param {(child: object) => object} parts.provisionOf - a set child's headerless provision SDK
 * @param {(child: object) => object} [parts.solutionOf] - a set child's solution SDK, the connection an ordinary set sends through;
 *   none: managedSet is not composed
 * @param {object|null} [parts.port] - the selected protected configuration port; none: the protected driver is not composed
 * @param {object|null} [parts.proof] - the lease's row proof (engine/build/row-proof.js): each protected exact edit's own reads feed one
 *   operation lineage of it, through the sink the edit is run with, dropped when the edit ends
 */
function createSetDrivers(parts = {}) {
  const { checkedRunOf, protectedOperationSeam } = take('checkedRunOf', 'protectedOperationSeam');
  const { opener, ctx, provisionOf, solutionOf = null, port = null, proof = null } = parts;
  const own = opener !== null && typeof opener === 'object' ? OPENERS.get(opener) : undefined;
  if (!own) throw notComposed('no configuration opener');
  const { run, view, ready, scopes, children } = own;
  const runSet = run.runManagedCreateSet;
  if (typeof runSet !== 'function') throw notComposed('the run has no managed set');
  if (typeof provisionOf !== 'function') throw notComposed('no provision connection of a set child');
  let seam = null;
  if (port !== null) {
    try { seam = protectedOperationSeam(port); } catch (error) { throw Object.assign(notComposed('the protected port has no operation seam'), { cause: error }); }
  }
  // The kinds the selected port updates itself, as captured from it (the owner) when it was selected for a spec that opted in: the
  // edit terminal takes an exact edit's eligibility from the driver's `exact(kind)` below, never from a caller's flag or a grant.
  const updates = seam !== null && EXACT_UPDATES.has(port) ? EXACT_UPDATES.get(port) : null;
  let checkedRun = null;
  const checked = () => {
    if (checkedRun === null) {
      try { checkedRun = checkedRunOf(ctx); } catch (error) { throw Object.assign(notComposed('no managed create context'), { cause: error }); }
    }
    return checkedRun;
  };
  const executeFrom = (from) => (set, fn) => Reflect.apply(runSet, run, [from, set, fn]);
  // The operations inside their protected driver now, and those whose one set was opened; the children of the value sets running.
  const driving = new WeakSet();
  const opened = new WeakSet();
  const valueChildren = new WeakSet();
  const setChildren = new WeakSet();

  function fixedSend(child) {
    const dataverse = requestClientOf(provisionOf(child));
    // Refused unsent once its set has ended: a send kept past its value set does not reach the child's connection.
    const post = (...args) => (valueChildren.has(child) ? Reflect.apply(dataverse.post, dataverse, args) : Promise.reject(refused('a value send')));
    return Object.freeze({ dataverse: Object.freeze({ withoutSolution: () => Object.freeze({ post }) }) });
  }

  async function valueSet(cv, args, send) {
    if (!scopes.has(cv)) throw refused('a value set');
    if (typeof send !== 'function') throw new TypeError('valueSet: a send function is required');
    return checked()(args, executeFrom(cv), holding(valueChildren, (child) => send(fixedSend(child))));
  }

  // The child an ordinary set's send is handed: own data `dataverse.post` and `dataverse.patch` (what configuration-protected-sets.js
  // setThroughPort takes, nothing more) over the set child's solution connection, each refused unsent once its set has ended.
  function setSend(child) {
    const dataverse = requestClientOf(solutionOf(child));
    const send = (name) => (...args) => (setChildren.has(child) ? Reflect.apply(dataverse[name], dataverse, args) : Promise.reject(refused('a set send')));
    return Object.freeze({ dataverse: Object.freeze({ post: send('post'), patch: send('patch') }) });
  }

  // The managed port's ordinary set (a rule's owed publication, the membership a create still owes): the same checked run over the
  // run's set, opened from the lease's own view while the lease is ready. It is never an operation's set: those open only through
  // openManagedSet, inside their protected driver. Its claims carry no mark of who made them (a value claim has the same shape), so
  // a set is opened only by a call made through the lease's selected configuration port (createConfigurationInput), the private
  // `admitted` entrance; a call through this public member, its shape admitted, is refused unsent before a value is read. The
  // admission is the call itself, never state kept for later, so nothing a caller does can carry one over to another call.
  function managedSet(args, inner) {
    return ordinarySet(args, inner, false);
  }
  async function ordinarySet(args, inner, admitted) {
    if (typeof solutionOf !== 'function') throw notComposed('no solution connection of a set child');
    const run = checked();
    if (typeof inner !== 'function') throw new TypeError('managedSet: an inner function is required');
    if (!ready()) throw refused('an ordinary set');
    const attempts = ordinaryClaims(args);
    if (!admitted) throw refused('an ordinary set', 'only this lease\'s selected configuration port opens one');
    return run(ordinarySnapshot(args, attempts), executeFrom(view), holding(setChildren, (child) => inner(setSend(child))));
  }

  async function openManagedSet(op, args, inner) {
    const run = checked();
    if (typeof inner !== 'function') throw new TypeError('openManagedSet: an inner function is required');
    if (!driving.has(op) || opened.has(op) || !operationLive(op)) throw refused('a managed set');
    const set = setArgs(args);
    opened.add(op);
    return run(set, executeFrom(view), holding(children, inner));
  }

  async function protectedDriver(op, openPushSet, enter) {
    if (seam === null) throw notComposed('no protected configuration port was selected');
    checked();
    const { operation, desc } = enterOperation(op, { mode: 'protected', opener: openPushSet, continuation: enter });
    driving.add(op);
    try {
      // The target the operation's set opens, read once from the family's own link to it: the authority is handed that copy,
      // so the target it binds the set to is the one the ids are checked against below.
      let target;
      // An exact edit's row is proved before its one set opens: by this operation's own exact reads (its lineage, never the lease's or
      // a sibling's), else ONE keyed GET; gone or unreadable is `target-absent`, unsent, rethrown as itself (the port codes rejections).
      let lineage = null, absent = null;
      const proved = async () => {
        if (lineage !== null && lineage.seen(desc.kind, desc.id)) return;
        const answer = proof === null ? null : await proof.readRow(desc.kind, desc.id).catch((error) => ({ error }));
        if (answer === null || answer.status !== 200) {
          absent = Object.assign(new Error(`${desc.kind} ${desc.id}: nothing proves the row exists`), { code: TERMINAL_CODES.ABSENT, cause: answer });
          throw Object.defineProperty(absent, SENT_NOTHING, { value: Object.freeze({ sentBefore: 0 }) });
        }
      };
      const opener = (args, inner) => {
        let copy;
        try {
          copy = { ...args };
          const artifact = copy.artifact;
          const kind = artifact ? artifact.kind : undefined;
          target = artifact ? artifact.id : undefined;
          copy.artifact = Object.freeze({ kind, id: target });
        } catch (error) {
          return Promise.reject(error);
        }
        if (operation === 'create' ? typeof target !== 'string' || !normalizeGuid(target) : target !== desc.id) return Promise.reject(refused('an operation\'s set'));
        return operation === 'create' ? openPushSet(copy, inner) : proved().then(() => openPushSet(copy, inner));
      };
      const checkedEnter = (ids, grant) => {
        let id;
        let keys;
        let handed;
        try {
          id = ids ? ids.id : undefined;
          const given = ids ? ids.childIds : undefined;
          const childIds = given !== null && typeof given === 'object' ? Object.freeze({ ...given }) : given;
          keys = childIds !== null && typeof childIds === 'object' ? Object.keys(childIds).sort() : [];
          handed = Object.freeze(id === undefined ? { childIds } : { id, childIds });
        } catch (error) {
          return Promise.reject(error);
        }
        const own = operation === 'create'
          ? id === target && sameKeys(keys, Array.isArray(desc.childKeys) ? [...desc.childKeys].sort() : [])
          : id === undefined || id === desc.id;
        if (!own) return Promise.reject(refused('an operation\'s ids'));
        return enter(handed, grant);
      };
      const { kind, key } = desc;
      if (operation === 'create') return await seam.run({ kind, key }, opener, checkedEnter);
      lineage = proof === null ? null : proof.operation();
      try {
        return await seam.update({ kind, key, id: desc.id }, opener, checkedEnter, lineage === null ? undefined : lineage.sink);
      } catch (error) { throw absent || error; } finally {
        if (lineage !== null) lineage.end();
      }
    } finally {
      driving.delete(op);
    }
  }

  Object.defineProperty(protectedDriver, 'exact', { value: Object.freeze((kind) => updates !== null && Reflect.apply(updates, port, [kind]) === true) });
  const drivers = Object.freeze({ openC: opener.openC, open: opener.open, valueSet, managedSet, openManagedSet, protectedDriver });
  ADMIT.set(drivers, (args, inner) => ordinarySet(args, inner, true));
  return drivers;
}
// Each set drivers' private admitted ordinary set, for the configuration input that made them alone.
const ADMIT = new WeakMap();

// An operation's set's arguments as openManagedSet opens them: `artifact` (the authority's link) stripped and the rest copied, an
// array one level deep, so the caller cannot change what the set runs with once it is open. Only this operation-linked set strips
// an `artifact`; the ordinary set refuses one (ordinaryClaims).
function setArgs(args) {
  const set = {};
  for (const [name, value] of Object.entries(args || {})) {
    if (name !== 'artifact') set[name] = Array.isArray(value) ? [...value] : value;
  }
  return set;
}

// The ordinary set's refusal for arguments that are not ordinary claims (ordinaryClaims, ordinarySnapshot).
const no = () => refused('an ordinary set\'s arguments', 'only ordinary claims open one, never a value terminal or an artifact');

// An ordinary set's arguments, admitted by their shape before any value is read: no getter runs and `artifact` is never read. They
// must be an ordinary record whose own data `attempts` is a nonempty array of claims, each an object of own data members only with
// a nonempty string `token` (what the context's begin, resume and claimEffect answer). A value terminal (an empty null-prototype
// record) as the record or as an entry, a record carrying `artifact` by presence (undefined, non-enumerable, inherited or an
// accessor: only an operation's own set, openManagedSet, links an artifact), or a list with any such entry is refused whole,
// unsent, before the context projects the entries. Answers each claim, copied once.
function ordinaryClaims(args) {
  const attempts = [];
  try {
    if (args === null || typeof args !== 'object' || Array.isArray(args) || 'artifact' in args) throw no();
    const own = Object.getOwnPropertyDescriptor(args, 'attempts');
    const list = own && 'value' in own ? own.value : undefined;
    const length = Array.isArray(list) ? Object.getOwnPropertyDescriptor(list, 'length').value : 0;
    if (!(length > 0)) throw no();
    for (let i = 0; i < length; i += 1) {
      const slot = Object.getOwnPropertyDescriptor(list, String(i));
      const entry = slot && 'value' in slot ? slot.value : undefined;
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw no();
      const members = Object.getOwnPropertyDescriptors(entry);
      if (Reflect.ownKeys(members).some((k) => !('value' in members[k]))) throw no();
      if (!members.token || typeof members.token.value !== 'string' || members.token.value === '') throw no();
      attempts.push(Object.fromEntries(Object.keys(members).filter((k) => members[k].enumerable).map((k) => [k, members[k].value])));
    }
  } catch (error) {
    // A proxy's trap that throws is no better than a wrong shape: refused typed, never a raw TypeError.
    throw error && error.code === TERMINAL_CODES.REFUSED ? error : no();
  }
  return attempts;
}
// The set an admitted ordinary set runs: the claims ordinaryClaims copied, then the other own enumerable members read once (a
// `label` getter runs here), an array one level deep, so the set runs with what was checked.
function ordinarySnapshot(args, attempts) {
  const set = {};
  const names = Object.keys(args);
  // A proxy's `has` trap can hide an `artifact` from the shape check that its `ownKeys` lists here: refused all the same, never read.
  if (names.includes('artifact')) throw no();
  for (const name of names) {
    if (name === 'attempts') continue;
    const value = args[name];
    set[name] = Array.isArray(value) ? [...value] : value;
  }
  set.attempts = attempts;
  return set;
}

// Refused unsent at use: a member this root does not compose yet, so an operation that reaches it fails as not composed and never
// falls back to another path.
const uncomposed = (what) => () => Promise.reject(Object.defineProperty(notComposed(`${what} is not composed on this root`), SENT_NOTHING, { value: Object.freeze({ sentBefore: 0 }) }));

// The plain creation port the terminal part's `plainCreates()` answered, checked without running an accessor: an object with exactly
// one own data member, `run`, a function. The object itself is kept, so the plain driver calls `run` with its own receiver.
function plainPortOf(made) {
  if (made === null || typeof made !== 'object') throw notComposed('the plain creation port is not an object');
  const keys = Reflect.ownKeys(made);
  const d = keys.length === 1 && keys[0] === 'run' ? Object.getOwnPropertyDescriptor(made, 'run') : undefined;
  if (!d || !('value' in d) || typeof d.value !== 'function') throw notComposed('the plain creation port is not exactly { run } with run a function');
  return made;
}

/**
 * The configuration family's input for one lease: `{runC, claimValue, valueWrite, creates: {run}, edits: {run}}`, frozen. `runC(fn)`
 * is the lease's configuration write scope beneath its bound view (the opener's unary `open`), which needs no managed create
 * context, so a plain build composes and writes configuration with none. The other four are lazy entrances to the lease's terminal
 * port, which the root opens itself, once, at the first call of any of them, over members it composes: the family is never handed
 * the terminal opener, its members or a context. Each entrance first checks the lease is ready, then asks `protectedContext()`:
 * for a protected-eligible build that is the root's checked managed create context, and it refuses protected-store-missing while
 * no store is latched and bound, so such a call is refused before the opener is taken or anything is minted, claimed or sent; for
 * a plain build it answers undefined, and the checked drivers refuse at use.
 *
 * The plain driver is chosen by the build's eligibility alone (`managed`, fixed for the root), never by a kind, a grant or a
 * missing store: a plain build's terminal port gets the plain driver over `plainCreates()`, asked once for the lease at the first
 * ready open of that port (never at the lease's mint, never per create), its answer or its failure kept for the lease; a
 * protected-eligible build never asks for it, and its terminal port refuses a plain create as not composed.
 *
 * Either failure is the lease's: a plain factory that failed (or a protected selection that failed) is kept, and every later
 * terminal entrance of that lease (claimValue, valueWrite, creates, edits) is refused with it, even one that would not have used
 * that port, since the terminal port is opened once over both; `runC` does not open the terminal port and is not affected.
 *
 * A protected-eligible build's lease selects its protected configuration port once, at the first ready open of its terminal port or
 * the first call of selectedViewOf, through `select(bindings)`: the root's hookup cell makes the port with this lease's own bindings
 * and answers it as a frozen view with the hookup's own members. That one port is the lease's protected driver's and the build
 * body's; a plain build selects none.
 *
 * The lease's terminal port proves an edited row through the lease's own row proof (engine/build/row-proof.js), made with the input and
 * ending with the lease: its fallback exact read is the selected port's for a protected-eligible build, `rowRead` for a plain one.
 *
 * @param {{run: object, view: object, ready: () => boolean, provisionOf: (child: object) => object,
 *   solutionOf: (child: object) => object, terminal: {open: (members: object) => object},
 *   protectedContext: () => object|undefined, managed: boolean, plainCreates: () => {run: Function},
 *   select: (bindings: object) => object, rowRead?: (kind: string, id: string) => Promise<{status: number}>}} parts
 */
function createConfigurationInput(parts = {}) {
  const { protectedOperationSeam } = take('protectedOperationSeam');
  const { run, view, ready, provisionOf, solutionOf, terminal, protectedContext, managed, plainCreates, select, rowRead = null } = parts;
  if (terminal === null || typeof terminal !== 'object' || typeof terminal.open !== 'function' || typeof protectedContext !== 'function') {
    throw notComposed('the configuration input needs the lease\'s terminal opener and the root\'s protected context');
  }
  if (typeof managed !== 'boolean' || typeof plainCreates !== 'function') throw notComposed('the configuration input needs the build\'s eligibility and the plain creation port\'s maker');
  if (typeof select !== 'function' || typeof solutionOf !== 'function') throw notComposed('the configuration input needs the root\'s port selection and a set child\'s solution connection');
  const opener = createConfigurationOpener({ run, view, ready });
  // The lease's plain driver, or the failure making it met: { driver } | { failure }, set once.
  let plain = null;
  function plainDriver() {
    if (managed) return uncomposed('a plain creation port');
    if (plain === null) {
      // Reserved before the factory runs, so a factory that reaches back here is refused rather than asked twice.
      plain = { failure: notComposed('the plain creation port was asked for while it was being made') };
      try {
        plain = { driver: createCreateDrivers({ creates: plainPortOf(Reflect.apply(plainCreates, undefined, [])) }).plainDriver };
      } catch (error) {
        plain = { failure: error };
      }
    }
    if ('failure' in plain) throw plain.failure;
    return plain.driver;
  }
  // The lease's selected protected configuration port, as the frozen view the root's hookup cell answers, or the failure selecting it
  // met: { view } | { failure }, set once. Selected only for a protected-eligible build, and only once its context is answered (so a
  // build with no store is refused as that, before anything is selected).
  let selected = null;
  function selection() {
    if (selected === null) {
      // Reserved first, so a selection that reaches back here is refused rather than made twice.
      selected = { failure: notComposed('the protected configuration port was asked for while it was being selected') };
      try {
        selected = { view: Reflect.apply(select, undefined, [bindings]) };
      } catch (error) {
        selected = { failure: error };
      }
    }
    if ('failure' in selected) throw selected.failure;
    return selected.view;
  }
  let port = null;
  let drivers = null;
  // The lease's one exact read for its row proof, by the build's eligibility: a protected-eligible build's through its selected
  // port's own reader (the seam's `read`, the protected decoder), a plain build's through the root's `readers.exactRow` over the
  // lease's solution read (`rowRead`). Either answers the decoded state; neither is cached here (the proof is the one record).
  const exactState = async (kind, id) => {
    if (managed) return (await protectedOperationSeam(selection().port).read(kind, id)).state;
    if (typeof rowRead !== 'function') throw notComposed('no exact row read is composed for this lease');
    const { status } = await rowRead(kind, id);
    return status === 200 ? 'present' : status === 404 ? 'absent' : 'unknown';
  };
  const proof = createRowProof({ ready, read: exactState });
  // The lease's one push of a row under the parent its terminal states (build-ports.js: a create's writer, edit-writer.js: an
  // edit's), kind and id being the terminal's own fixed target. The parent is opened through openC, so it is a parent token of
  // this lease (minted for the push, resolved to the bound view while the lease is ready) or the child of one of this lease's
  // sets running now; a missing, foreign, closed or ended parent is refused unsent there. No parent is ever looked up by row
  // and none falls back to the lease's own view: a push that cannot name its own is not sent.
  const push = (kind, id, parent) => opener.openC(parent, (cv) => {
    const sdk = solutionOf(cv);
    return sdk.pushArtifact(kind, id);
  });
  function opened() {
    if (!ready()) throw Object.assign(new Error('the lease that made this configuration input is not ready'), { code: TERMINAL_CODES.LEASE });
    const ctx = protectedContext();
    if (port === null) {
      const plainOne = plainDriver();
      const protectedPort = managed ? selection().port : null;
      drivers = createSetDrivers({ opener, ctx, provisionOf, solutionOf, port: protectedPort, proof });
      const { valueSet, openManagedSet, protectedDriver } = drivers;
      port = terminal.open({
        valueSet, open: opener.open, protectedDriver, plainDriver: plainOne, openManagedSet, push,
        rowSeen: proof.rowSeen, readRow: proof.readRow,
      });
    }
    return port;
  }
  const entrance = (pick) => (...args) => {
    let port;
    try { port = opened(); } catch (error) { return Promise.reject(error); }
    const [owner, name] = pick(port);
    return Reflect.apply(owner[name], owner, args);
  };
  const claimValue = entrance((p) => [p, 'claimValue']);
  const valueWrite = entrance((p) => [p, 'valueWrite']);
  // The lease's own bindings for the port it selects (configuration-protected-sets.js protectedLeasePort copies them as it makes the
  // port): its value claim and write are this lease's terminal port, its ordinary sets this lease's checked run. Each goes through
  // this lease's own entrance, so a port kept past its lease is refused there, unsent; none of them is ever put on the context.
  // The ordinary set is admitted here, for this call alone (the drivers' private admitted entrance): the port's membership and
  // publication claims are the only ordinary claims a lease makes.
  const bindings = Object.freeze({
    configurationPort: Object.freeze({ claimValue, valueWrite }),
    managedPort: Object.freeze({
      set: (args, inner) => {
        try { opened(); } catch (error) { return Promise.reject(error); }
        return ADMIT.get(drivers)(args, inner);
      },
    }),
  });
  // The managed maker's `runSet`: the same set, never admitted. A family holds no ordinary claim of its own, and a value claim or a
  // copy of one has an ordinary claim's shape, so whatever it hands is refused unsent (after the lease's own refusals and the shape
  // check) - a value is written only through valueWrite, its classifier and its pair.
  const runSet = (args, inner) => {
    try { opened(); } catch (error) { return Promise.reject(error); }
    return drivers.managedSet(args, inner);
  };
  const input = Object.freeze({
    runC: opener.open,
    claimValue,
    valueWrite,
    creates: Object.freeze({ run: entrance((p) => [p.creates, 'run']) }),
    edits: Object.freeze({ run: entrance((p) => [p.edits, 'run']) }),
  });
  INPUTS.set(input, Object.freeze(Object.assign(() => {
    if (!ready()) throw Object.assign(new Error('the lease that made this configuration input is not ready'), { code: TERMINAL_CODES.LEASE });
    protectedContext();
    return selection();
  }, { runSet })));
  return input;
}

// Each configuration input's selection and checked set, for the root alone (selectedViewOf, managedSetOf): nothing on the input leads here.
const INPUTS = new WeakMap();
// Each port selectLeasePort made for a spec that opted in (configurationIdentity "stable-v1", own data, no getter run) -> its `updates`,
// captured there only when it says `exact`: only such a lease edits exactly, and members swapped on the port later change nothing.
const EXACT_UPDATES = new WeakMap();

/**
 * The protected configuration port the lease of `input` selected, as the frozen view `{port, preflight, sweep, obligations,
 * publicationHint}` its root's hookup answered: the root hands it to the build body through the sealer's private record, never to a
 * family. Selected at the first call of this or of a terminal entrance, once for the lease; refused `lease-finished` once the lease
 * is not ready, and as the root's protected context refuses (protected-store-missing) before anything is selected. A plain build's
 * lease has no protected port to select: its root's hookup cell refuses a plain build as protected-store-missing
 * with nothing made, so a configuration maker must ask it only of a protected-eligible build.
 */
function selectedViewOf(input) {
  const own = input !== null && typeof input === 'object' ? INPUTS.get(input) : undefined;
  if (!own) throw notComposed('not a configuration input of this root');
  return own();
}

// The lease's never-admitted ordinary set (`runSet` above), which the root hands the managed maker: refused, after the lease's own
// refusals and the shape check, as no set the lease's selected port admitted.
function managedSetOf(input) {
  const own = input !== null && typeof input === 'object' ? INPUTS.get(input) : undefined;
  if (!own) throw notComposed('not a configuration input of this root');
  return own.runSet;
}

/**
 * The one way the root's hookup cell (build-protected-hookup.js) makes a lease's port from the hookup it holds: the hookup's
 * private lease-port maker (configuration-protected-sets.js), named here so that file's list of requirers stays this one.
 */
function selectLeasePort(hookup, args, leaseBindings) {
  const { protectedLeasePort } = take('protectedLeasePort');
  const port = protectedLeasePort(hookup, args, leaseBindings);
  if ((Object(args.spec) === args.spec && Object.getOwnPropertyDescriptor(args.spec, 'configurationIdentity') || {}).value === 'stable-v1' && port.exact === true && typeof port.updates === 'function') EXACT_UPDATES.set(port, port.updates);
  return port;
}

return Object.freeze({ createCreateDrivers, createConfigurationOpener, createSetDrivers, createConfigurationInput, selectedViewOf, managedSetOf, selectLeasePort });
}

module.exports = { createApplyDrivers, HOST };
