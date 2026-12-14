'use strict';

// The engine route's build root. Everything the root cannot make itself is handed to it as a composition part, and the root
// validates each part, never fills a default and never makes a stand-in: a part it would have to invent is a family of writes
// reachable through something nobody composed.
//
// One validator decides whether the parts compose, and it runs when the host is created - before an input exists, so a refused
// composition opens no transport, creates no workspace and asks nothing of the environment. The production factory and the
// witness factory (engine/tests/helpers/build-host-for-test.js) both go through `composeBuildHost`; the witness differs in two
// things: it may leave out the reader and connection parts, and it is not the engine command's construction (COMMAND_CONSTRUCTION,
// which only host/engine-build-host.js passes), so its bases stay lazy, made at the first lease, where the command's are bound at make.
//
// Made over a host (createApplyRoot); the text below is the module's as it was, kept at its indent inside the factory. What it reads
// through its host, taken by composeBuildHost before it reads the parts (portsOnUse), so a host that hands one wrongly is refused typed
// PORT_MISSING with nothing composed and nothing opened:
//   createProtectedHookup     the protected configuration hookup (engine/build/apply-protected-hookup.js)
//   createRootLeases          the root's leases (engine/build/apply-root-leases.js), over the same create drivers as the hookup
//   inventoryRefusal(error)   marks a connection-inventory refusal, and isInventoryRefusal(error) tests the mark: the brand is the
//   isInventoryRefusal(error) host's (host/connection-inventory-refusals.js on Node, loaded only when a refusal is marked or tested)

const { createBuildWriteRoot } = require('../gates/write-root.js');
const { WORKFLOW_CODES } = require('../gates/build-workflow-gate.js');
const { createTerminalAuthority } = require('../gates/build-ports.js');
const { admit, settleBootstrap, BOOTSTRAP_CODES } = require('./root-bootstrap.js');
const { FAMILIES } = require('./apply-root-leases.js');
const { createRootEnd, SETTLE_CODES } = require('./root-settle.js');
const { portsOnUse } = require('../support/required-ports.js');

// The engine command's construction (engine-build-host.js hands it, and nothing else does): its root binds the command's
// workspaces before the command journals anything, so a wrong or malformed workspace is refused before the run's journal,
// status or snapshot is touched. Any other root (a witness, a test's) makes its bases at its first lease, as before. A symbol
// held by this module, outside its factory, so every root made by any instance knows the one symbol and no caller's input can select it.
const COMMAND_CONSTRUCTION = Symbol('engine command construction');

const HOST = Object.freeze({ createProtectedHookup: null, createRootLeases: null, inventoryRefusal: null, isInventoryRefusal: null });

function createApplyRoot(host) {
const take = portsOnUse('createApplyRoot', host, HOST);

const ROOT_CODES = Object.freeze({ NOT_COMPOSED: 'not-composed', ...BOOTSTRAP_CODES, ...SETTLE_CODES });

// The parts, each read once from an own data property:
//   makers            { configuration, managed, workflow, publication, theme, plain } - one maker per lease family, each asked
//                     once per lease when it is minted, with an input of its own, for that family's port; the root checks each
//                     port and seals the six as one bag (build-root-leases.js says how);
//   readers           { isolatedReader(dataverseGet, env) -> open(options?), genpage(pageClient, env) -> Promise<backend>,
//                     dryCreate(get, env) -> (predicted, kind, id, artifact) -> Promise<body>, exactRow(get, kind, id) ->
//                     Promise<{status: 200|404}>, localDraft(local, kind, id, artifact) -> Promise<boolean>,
//                     workflowReclaim(client, env, language) -> {readBody, prepareDraft} } - the makers of the lease's isolated
//                     reader, of its page backend and of its dry create's workspace and recipe, each handed only a client of the
//                     lease's own session (build-root-leases.js says which) and the environment, the two readers the root itself
//                     calls over what it hands them (a plain edit's exact-row proof, a view or chart create's local draft check),
//                     and the private workspace an attempt lease's activation reclaim reads and replans in (GET-only, in memory);
//                     the root owns the lease, the barrier and the adoption of what they make;
//   connections       (t, task) => Promise<rows> - the connection read, run as a task of a pre-build lease (Built.connections) or
//                     of the build attempt that asks for it (each lease's sealed reader, below);
//   writeRoot(input)  the parts of the build's write root (engine/gates/write-root.js createBuildWriteRoot: transport, evidence,
//                     sources) - the host's port and credentials, which a host-portable root cannot make;
//   bases(input, client) the host's two SDK bases over the root's main session, `{ sdk, provisionSdk, release }` - their
//                     workspaces are the host's storage (build-root-bases.js is the Node one);
//   terminal          frozen { postValue(dataverse, planned), deleteCode, classifierFor(recorded), acceptValueResult(recorded),
//                     runManagedFeature(featureArgs), protectedConfigurationFor(gate, store, {env, approvals, retirements}),
//                     plainCreates() -> frozen {run}, consumeOrdinaryClaim(claim, bound) -> hold identity | false }:
//                     the planned value POST, the code a removal in a value set is refused with, the two per-record factories
//                     of the value entrance, the managed feature runner each lease's managed lifecycle runs its attempts
//                     through (engine/build/managed-lifecycle.js), the maker of the build's one protected configuration hookup,
//                     the maker of a plain lease's creation port (asked once per plain lease, build-create-drivers.js), and
//                     the check of a plain dashboard's ordinary registration (host/dashboard-plain-publication.js, the only
//                     issuer of its claims; build-root-leases.js asks it, and a stand-in that admits nothing answers false).
//                     Handed in because the modules that define them reach the host's file system and processes, which a
//                     portable root must not load.
const PARTS = Object.freeze(['makers', 'readers', 'connections', 'writeRoot', 'bases', 'terminal']);
const READER_MEMBERS = Object.freeze(['isolatedReader', 'genpage', 'dryCreate', 'exactRow', 'localDraft', 'workflowReclaim']);
const TERMINAL_MEMBERS = Object.freeze(['postValue', 'deleteCode', 'classifierFor', 'acceptValueResult', 'runManagedFeature', 'protectedConfigurationFor', 'plainCreates', 'consumeOrdinaryClaim']);
const NONE_ABSENT = Object.freeze([]);

// `options` is Error's own ({cause}): a failure met while composing is kept as it was, unread, beside the root's code.
const notComposed = (message, options) => Object.assign(new Error(`the build root was not composed: ${message}`, options), { code: ROOT_CODES.NOT_COMPOSED });

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// Reads exactly `names` from `given` as own data properties. A getter is refused without being run: a part read through an
// accessor could answer differently each time it is read, so what was validated would not be what is used. A missing name is
// left out of the result only when `absent` allows it; a name given as `undefined` is given, and so is checked.
function ownData(given, names, absent, what) {
  for (const key of Reflect.ownKeys(given)) {
    if (typeof key !== 'string' || !names.includes(key)) throw notComposed(`${what} has a member '${String(key)}' that is not one of ${names.join(', ')}`);
  }
  const read = {};
  for (const name of names) {
    const d = Object.getOwnPropertyDescriptor(given, name);
    if (d === undefined) {
      if (absent.includes(name)) continue;
      throw notComposed(`${what} has no '${name}'`);
    }
    if (!('value' in d)) throw notComposed(`${what} gives '${name}' as an accessor`);
    read[name] = d.value;
  }
  return read;
}

function validateParts(parts, absent) {
  if (!isPlainObject(parts)) throw notComposed('the parts are not an object');
  const read = ownData(parts, PARTS, absent, 'the composition');
  read.makers = makersPart(read.makers);
  if ('readers' in read) {
    if (!isPlainObject(read.readers)) throw notComposed("the 'readers' part is not an object");
    const readers = ownData(read.readers, READER_MEMBERS, NONE_ABSENT, "the 'readers' part");
    for (const name of READER_MEMBERS) if (typeof readers[name] !== 'function') throw notComposed(`the 'readers' part's '${name}' is not a function`);
    read.readers = Object.freeze(readers);
  }
  if ('connections' in read && typeof read.connections !== 'function') throw notComposed("the 'connections' part is not a function");
  if (typeof read.writeRoot !== 'function') throw notComposed("the 'writeRoot' part is not a function");
  if (typeof read.bases !== 'function') throw notComposed("the 'bases' part is not a function");
  read.terminal = terminalPart(read.terminal);
  return Object.freeze(read);
}

// Exactly the six family makers, each a function of its own: one function in two slots would be asked for two families' ports
// and could hand one family's to the other.
function makersPart(makers) {
  if (!isPlainObject(makers)) throw notComposed("the 'makers' part is not an object");
  const read = ownData(makers, FAMILIES, NONE_ABSENT, "the 'makers' part");
  for (const name of FAMILIES) if (typeof read[name] !== 'function') throw notComposed(`the 'makers' part's '${name}' is not a function`);
  if (new Set(FAMILIES.map((name) => read[name])).size !== FAMILIES.length) throw notComposed("the 'makers' part gives one function for two families");
  return Object.freeze(read);
}

// Frozen as given, so the members checked here are the ones the root's terminal authority is made and bound with. A function
// member is checked by type only: a class constructor passes here and throws at the first value write, after that write's
// claimed record is spent and before anything is sent. The removal code must not be blank, because a refusal is reported by it.
function terminalPart(terminal) {
  if (!isPlainObject(terminal) || !Object.isFrozen(terminal)) throw notComposed("the 'terminal' part is not a frozen object");
  const read = ownData(terminal, TERMINAL_MEMBERS, NONE_ABSENT, "the 'terminal' part");
  for (const name of TERMINAL_MEMBERS.filter((member) => member !== 'deleteCode')) {
    if (typeof read[name] !== 'function') throw notComposed(`the 'terminal' part's '${name}' is not a function`);
  }
  if (typeof read.deleteCode !== 'string' || read.deleteCode.trim() === '') {
    throw notComposed("the 'terminal' part's 'deleteCode' is not a non-blank string");
  }
  return Object.freeze(read);
}

/**
 * The one composition of a build host. `absent` lists the parts that may be left out; production leaves out none.
 *
 * @param {object} parts - `{ makers, readers, connections, writeRoot, bases, terminal }`
 * @param {ReadonlyArray<string>} absent
 * @param {symbol} [construction] - COMMAND_CONSTRUCTION for the engine command's root; left out for any other
 */
function composeBuildHost(parts, absent, construction) {
  const ports = take('createProtectedHookup', 'createRootLeases', 'inventoryRefusal', 'isInventoryRefusal');
  if (construction !== undefined && construction !== COMMAND_CONSTRUCTION) throw notComposed('the construction is not the engine command\'s');
  const composed = validateParts(parts, absent);
  const prepared = construction === COMMAND_CONSTRUCTION;
  return Object.freeze({ make: (input) => make(composed, input, prepared, ports) });
}

// The Dataverse roles a build may reserve beside its main one, each iff the input reserves it. Reserved before the root's first
// view, because a view's roles are fixed when it is made.
const RESERVED_ROLES = Object.freeze([['commandState', 'command-state'], ['translationExport', 'translation-export'], ['connectivity', 'compat']]);

// Admission, then the bootstrap, then the reservation: nothing is acquired before the bootstrap has settled, so a refused input or
// a refused identity leaves nothing to release. `prepared`: the engine command's root also binds its bases here, last.
async function make(composed, input, prepared, { createProtectedHookup, createRootLeases, inventoryRefusal, isInventoryRefusal }) {
  const roles = admit(input);
  // The engine command's root only: the write permission a stock apply composition put on its input (transport/write-outcome.js permitWrites),
  // read once, here, and handed to its leases (apply-root-leases.js); any other root holds none.
  const authority = prepared ? require('../transport/write-outcome.js').inputPermission(input) : null;
  // Read once: every lease's terminal port is protected or plain by this flag, and a value other than a boolean would be decided
  // by truthiness, so a protected build whose flag was mistyped would create plainly.
  const managed = input.managed;
  if (typeof managed !== 'boolean') {
    throw Object.assign(new Error('the build was not run on the engine route: the input\'s protected eligibility is not a boolean'), { code: BOOTSTRAP_CODES.REFUSED });
  }
  const bootstrap = await settleBootstrap(input.bootstrap);
  const writeParts = composed.writeRoot(input);
  const availability = availabilityPart(writeParts, roles);
  const barrier = composed.readers ? publicationBarrierOf(writeParts) : ownBarrier(writeParts);
  const { root, workflow } = createBuildWriteRoot(availability ? withoutAvailability(writeParts) : writeParts);
  // The build's one protected configuration hookup, held here only (build-protected-hookup.js): the latch binds its store to the
  // run, and it is made at the first protected use, over the terminal part's maker.
  const hookups = createProtectedHookup({
    run: root.run, managed, kit: ownPart(writeParts, 'managedCreate') !== null, input, make: composed.terminal.protectedConfigurationFor, notComposed,
  });
  let leases;
  let latched = null;
  let latchedOnce = false;
  // Declared out of the `try` so the pre-build entrance below can tell whether the compat role was connected.
  const connected = {};
  // The connections part's read over the task it runs as. With the write parts' availability check, the read is handed a check of
  // its own over that task (`availabilityFor`): the part never holds the write parts' one, and nothing else the root hands out does.
  // That check lives only as long as the read: once the part has settled it refuses without asking, so a part that kept it cannot
  // start the Azure CLI after its task, its lease or the root has ended. (The root's end cancels a lease still running, which the
  // check also refuses; a lease that finished has joined its tasks, so their reads have settled.)
  const readInventory = (part, t, task) => {
    if (!(availability && connected.compat)) return part(t, task);
    const read = { live: true };
    return (async () => {
      try {
        return await part(t, task, availabilityFor(availability, t, read));
      } finally {
        read.live = false;
      }
    })();
  };
  try {
    workflow.mode(input.workflow);
    const client = root.connect('dataverse');
    for (const [reserved, role] of RESERVED_ROLES) if (roles[reserved]) connected[role] = root.connect(role);
    // The terminal authority of the continuations between the configuration and managed create families: one per root, bound
    // once with the value classifier's factories before any lease is handed out, so no lease can claim a value the root's own
    // classifier does not own. It is held here only: reachable neither from the build nor from a maker's input, so nothing a command
    // or a family is handed can bind it again or open a port over a lease of its own making. Each lease's configuration maker is
    // handed lazy entrances to that lease's port, which the root opens over its own liveness, latched store, managed flag, members
    // and context (build-create-drivers.js createConfigurationInput): the context's claim is the hookup context's own, so a plain
    // build, or a protected one with no store, claims nothing.
    const terminals = createTerminalAuthority({ postValue: composed.terminal.postValue, deleteCode: composed.terminal.deleteCode });
    terminals.bindValueEntrance({ classifierFor: composed.terminal.classifierFor, acceptValueResult: composed.terminal.acceptValueResult });
    // The build body's connection inventory (host/configuration-artifacts.js connectionInventory), handed to each lease's seal over
    // that lease's own task runner and state (build-root-leases.js). It reads only when the body asks, as one task of the asking
    // attempt: its end joins the read and its cancel reaches it; the SDK's Power Apps reads go through the task's GET-only compat
    // client and pac only as that lease's second task. A kept reader is refused by its own lease's state (opening, finishing,
    // finished, closed) and never follows a later lease. Without the part, the reserved connectivity role, an attempt lease or the
    // task's two clients it is refused as not composed before an SDK is made or anything is sent.
    // A failure is the lease's own refusal (marked, so the body fails its step on it) when the read was never run (its lease still
    // opening, finishing, finished or closed), when the root refused it as not composed, or when its lease is no longer ready by the
    // time it failed (cancelled mid-read). Any other failure is the service's, SDK's or pac's, and stays the body's advisory 'unknown',
    // however its error is spelled: told by what happened to the lease, never by a message or code, as a service's error body can
    // spell a lease's code.
    const inventoryFor = (kind, task, state) => () => {
      let ran = false;
      return new Promise((resolve) => {
        resolve(task('connections', (t) => {
          ran = true;
          if (kind !== 'attempt') throw inventoryRefusal(notComposed(`a ${kind} lease reads no connection inventory`));
          if (!composed.connections || !connected.compat || !t || !t.client || !t.getOnly) throw inventoryRefusal(notComposed('the connection inventory needs the connections part, the reserved connectivity role and the task\'s two clients'));
          return readInventory(composed.connections, t, task);
        }));
      }).catch((error) => {
        throw isInventoryRefusal(error) || (ran && state() === 'ready') ? error : inventoryRefusal(error);
      });
    };
    leases = createRootLeases({
      root, client, compat: connected.compat || null, input, roles, makers: composed.makers, makeBases: composed.bases,
      readers: composed.readers, notComposed, barrier, bindLatched: () => workflow.bind(), inventoryFor,
      terminals: Object.freeze({
        port: (lease) => terminals.port(lease), store: () => latched, managed, runManagedFeature: composed.terminal.runManagedFeature,
        plainCreates: composed.terminal.plainCreates, consumeOrdinaryClaim: composed.terminal.consumeOrdinaryClaim,
        context: Object.freeze({ claimValue: (token, asked) => hookups.claimValue(token, asked) }),
        protectedContext: () => (managed ? hookups.hookup().ctx : undefined),
        selectPort: (args, leaseBindings) => hookups.select(args, leaseBindings),
      }),
      authority,
    });
    // The two bases, over the root's own session, once: every lease reuses them and the root's end releases them. Nothing is
    // leased, sealed or sent for it, and the command is handed neither. A base that cannot be made (a workspace bound to another
    // environment, or malformed) removes what it made and refuses the make with its own error, the root ended below.
    if (prepared) await leases.prepare();
  } catch (error) {
    await root.end(error);
    throw error;
  }
  const connections = composed.connections;
  // What the run withheld is read from the run's barrier only when the end has run, and handed back as a snapshot (never the barrier).
  const ending = createRootEnd(leases, barrier ? () => barrier.withheld() : undefined);
  // The store the workflow gate latched is the one every later lease's terminal port is protected over. The gate reads the groups'
  // store once, inside its own guard against a latch re-entered from that read; the root sees that one read through this wrapper
  // rather than reading the store again, so a getter cannot hand the gate one store and the ports another. Kept only once the gate
  // has accepted it: a refused latch leaves every port without a store. `null` is the build's known absence of a store
  // (sdk-build.js openBuildBindingGroups answers it when no store is kept for the target): nothing is latched, and the latch is
  // spent all the same. Anything else but an object is handed on as it is, for the gate to refuse in its own words. A protected
  // build's accepted store is bound to the run here, once (build-protected-hookup.js keeps a refused bind for the first use).
  function latch(groups) {
    if (groups === null) {
      if (latchedOnce) throw Object.assign(new Error('the build\'s binding groups are latched once'), { code: WORKFLOW_CODES.latched });
      latchedOnce = true;
      return undefined;
    }
    if (typeof groups !== 'object') return workflow.latch(groups);
    if (latchedOnce) throw Object.assign(new Error('the build\'s binding groups are latched once'), { code: WORKFLOW_CODES.latched });
    let seen;
    workflow.latch(Object.freeze({ get store() { seen = groups.store; return seen; } }));
    latched = seen;
    latchedOnce = true;
    hookups.bind(latched);
    return undefined;
  }
  // The ambient route's members are absent here by value, not left out: the engine has no folder note (its bases probe no folder
  // binding), no preview client (it never previews) and no runner (the command runs its body through the leases). Its publication
  // barrier is the run's, the write parts' own: the one every lease hands the build body (build-root-leases.js), so the command loads
  // the store's persisted holds into it and reports what it withheld from it (build-model-app.js), as the root's end does.
  return Object.freeze({
    route: 'engine', bootstrap, folderNote: null, previewHttpClient: undefined, publicationBarrier: barrier || undefined, runBuild: undefined,
    connections: connections
      ? () => leases.withAttempt('pre', (lease) => lease.task('connections', (t) => readInventory(connections, t, lease.task)))
      : undefined,
    // Once, with the groups the build opened: the workflow gate binds only to the store latched here.
    latchBindingGroups: latch,
    withAttempt: leases.withAttempt,
    // The reason is the command's to report; the root finishes the running lease, whose tasks then see themselves cancelled.
    cancel: (_reason) => leases.cancel(),
    // The command's settle and the outer net's (engine/build/root-settle.js says when each may run, and what a failed end keeps).
    settle: ending.settle,
    settleOuter: ending.settleOuter,
    // What the run withheld from publishing: a frozen, data-only list taken when the run ended (empty before), in place of the
    // ambient route's barrier, whose `withheld()` the entry's report reads.
    withheld: ending.withheld,
  });
}

// The page backend sends through the lease's own session, so the run's publication barrier - the one the write root binds to its
// run, which screens every handoff of the run - decides its publishes as it decides every other; no maker is handed a barrier it
// could leave out. Reader parts over a write root with none - or with one that lacks any of its functions, which
// the write root would refuse only after it began to be made - would make a backend that publishes ungated, so they are refused
// before the root is made; read once, from an own data property, because what is checked must be what is bound.
const BARRIER_MEMBERS = Object.freeze(['publishScreen', 'pinScreen', 'pinCreate']);
// A write root part as given, read from an own data property (never a getter), or null. The barrier: each lease's publication is
// made over the very barrier the write root binds to its run, and a dispatch over none answers every receipt not ready. The managed
// create kit: a run made without it opens no protected set, so no protected hookup is made over it.
function ownPart(writeParts, name) {
  const d = writeParts !== null && typeof writeParts === 'object' ? Object.getOwnPropertyDescriptor(writeParts, name) : undefined;
  return d && 'value' in d && d.value !== null && typeof d.value === 'object' ? d.value : null;
}
const ownBarrier = (writeParts) => ownPart(writeParts, 'barrier');
function publicationBarrierOf(writeParts) {
  const barrier = ownBarrier(writeParts);
  if (barrier === null) {
    throw notComposed('the reader parts are composed, but the write root has no publication barrier to screen the page backend\'s publishes');
  }
  const lacking = BARRIER_MEMBERS.filter((name) => typeof barrier[name] !== 'function');
  if (lacking.length) throw notComposed(`the reader parts are composed, but the write root's publication barrier lacks ${lacking.join(', ')}`);
  return barrier;
}

/** The production build host over its parts: every part is required. `construction` as `composeBuildHost` takes it. */
function createBuildHost(parts, construction) {
  return composeBuildHost(parts, NONE_ABSENT, construction);
}

// The write parts' Power Apps credential check (host/build-write-parts.js powerAppsAvailability): whether the invocation has a
// credential, asked by the connections part only after the SDK's organisation discovery failed for good, so a build with none
// falls back to pac as today's route does. Read once from an own data property (what is checked is what is bound), or null when
// the parts carry none. The production parts make it only beside the compat role's own credential reader, frozen; parts that carry
// it without that role, or carry anything else, are refused before the root is made, as nothing has been acquired yet.
const AVAILABILITY = 'powerAppsAvailability';
function availabilityPart(writeParts, roles) {
  const d = writeParts !== null && typeof writeParts === 'object' ? Object.getOwnPropertyDescriptor(writeParts, AVAILABILITY) : undefined;
  if (d === undefined) return null;
  if (!('value' in d)) throw notComposed('the write root\'s Power Apps availability check is not a data property');
  if (roles.connectivity !== true) throw notComposed('the write root carries a Power Apps availability check without the reserved connectivity role');
  if (typeof d.value !== 'function' || !Object.isFrozen(d.value)) throw notComposed('the write root\'s Power Apps availability check is not a frozen function');
  return d.value;
}
// The write parts without the check, as the write root is made from them: the root's run, its views and the leases never reach it.
function withoutAvailability(writeParts) {
  const descriptors = Object.getOwnPropertyDescriptors(writeParts);
  delete descriptors[AVAILABILITY];
  const copy = Object.create(Object.getPrototypeOf(writeParts), descriptors);
  return Object.isFrozen(writeParts) ? Object.freeze(copy) : copy;
}
// One read's check: asks the write parts' check with nothing, and refuses as a cancellation once that read's lease is cancelled -
// before it asks, and when the answer comes after - so a cancelled build never takes an absence of a credential for a reason to
// start pac. It refuses the same way, asking nothing, once the read it was handed to has settled (`read.live`).
function availabilityFor(check, t, read) {
  const cancelled = () => Object.assign(new Error('the build was cancelled while its Power Apps credential was being checked'), { name: 'CancelledError', code: 'CANCELLED' });
  const ended = () => Object.assign(new Error('the Power Apps credential check was not run: the read it was handed to has ended'), { name: 'CancelledError', code: 'CANCELLED' });
  return Object.freeze(async () => {
    if (!read.live) throw ended();
    if (t.cancelled()) throw cancelled();
    const answer = await check();
    if (!read.live) throw ended();
    if (t.cancelled()) throw cancelled();
    return answer;
  });
}

return Object.freeze({ createBuildHost, composeBuildHost });
}

module.exports = { createApplyRoot, COMMAND_CONSTRUCTION, HOST };
