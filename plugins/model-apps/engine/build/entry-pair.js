'use strict';

// The two entries of the build's one body (sdk-build.js runSdkBuild, which sdk-build.js exports only through this file).
//
//   runSdkBuild(spec, opts)           the ambient entry every caller uses today: the body, unchanged, behind a prologue that
//                                     refuses what only an engine entry may hand the build (a third argument, an own `operations`)
//                                     An apply whose writer phases grant security privileges (a persona or a roleGrant, with the
//                                     security phase among them) is refused here before the body runs (`ambientGrantRefusal`):
//                                     its grants are admitted only by the pair of the invocation that writes them. No production
//                                     apply enters here: the apply command and the native build admit through their invocation's
//                                     pair (`admit`, below) and run through it; a dry run, a plan and a spec that grants nothing are
//                                     taken as before.
//   createEngineEntry(binding?) -> {seal, run, check, admit}
//                                     one pair per invocation: `seal` (handed only to the invocation's write root) marks the
//                                     operations it minted for one attempt lease; `run(spec, opts, sealed)` runs the body over
//                                     them, and refuses anything the same pair did not seal for a lease that is still ready; what
//                                     the root carries beside them (`lease.bound`) is handed to the body as its own fourth argument;
//                                     `check(spec, opts)`, called at the invocation's start, refuses a writer port or default maker
//                                     the invocation will use and the host left out, before anything is read or sent;
//                                     `admit(spec, { brand })` runs the product's read-only grant admission (grant-admission.js
//                                     admitSecurity) over the reader, caller identity, approval keys and environment the pair was
//                                     opened with (`binding`, read once and frozen; a pair opened without one admits nothing), and
//                                     answers its refusal, or an opaque handle to the decision kept in this pair's private record:
//                                     `run` hands its body the decision only for a handle this pair minted, so a handle another
//                                     invocation's pair minted, a forged one, or a decision object handed in directly reaches the body
//                                     as no decision, and the writer's backstop refuses an apply that grants (it also requires the
//                                     decision in this invocation's `admitted` set, and made for the environment the apply names).
//                                     The pair has no other route to the body: a test that replays the build on its own clients
//                                     does so through its own harness and its own invocation, never through a production pair
//
// Both hand the body, after those, the writer's ports (made by `portsOf` and taken at once - engine/ports/writer.js takeWriterPorts -
// once per pair, at its check or else its first run, and once for the ambient entry, at its first call), the invocation's latches
// (made once per pair, and once per `entriesOver` for the ambient entry, which is called once per attempt) and the composition's
// default makers (taken as the ports are: engine/ports/writer.js takeWriterDefaults, once per pair and once for the ambient entry).
//
// Every refusal is decided before anything of the caller's is read: no getter of `spec`, `opts`, the sealed token or the
// operations runs on a refused call, so a refused call cannot make the build read, send or decide anything. The records live
// in a WeakMap private to one pair (not a module-wide registry): a token another invocation's pair sealed is foreign here.
// This is pair membership plus a private composition, not a proof against a caller that makes a pair of its own: the factory
// must be exported (CommonJS), so the claim is only that a pair's `run` takes what that pair's `seal` saw.

const { takeWriterPorts, takeWriterDefaults } = require('../ports/writer.js');

const BUILD_ENTRY_CODES = Object.freeze({ REFUSED: 'build-ops-refused' });

// What the engine's root hands the build through the lease and never through `opts`: a caller's own value for one of these
// would replace the root's client, barrier or gate with one the root never screened. `bound` and its members are the carrier's:
// a caller naming one is refused, so nothing a caller passes can stand for the root's. `creates` too: the body hands it to the theme
// set, field security profiles and form page embeds, and a caller's would become their create port (and the configuration kinds' too,
// host/configuration-build.js takes an `opts.creates` they accept); the root's own one is handed in its place. And `connections`, the
// inventory a connection reference's binding is proven against: a caller's would read outside the asking attempt's lease, so the
// root's reader bound to that lease is handed in its place. The ambient entry reads none of this list.
const CARRIED = Object.freeze(['workspaces', 'runners', 'ordinary', 'configurationView', 'creationPort']);
const ROOT_OWNED_OPTS = Object.freeze(['operations', 'sdk', 'provisionSdk', 'sendObserver', 'publicationBarrier', 'workflowEffectGate', 'managedCreateGate', 'creates', 'connections', 'bound', ...CARRIED]);

// The command's per-attempt options without the keys the root hands the body itself (a pair's run refuses an option that owns one,
// even an undefined one, so they are left out rather than cleared).
function withoutRootOwned(opts) {
  const rest = {};
  for (const key of Object.keys(opts)) if (!ROOT_OWNED_OPTS.includes(key)) rest[key] = opts[key];
  return rest;
}

const owns = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const isObject = (o) => o !== null && (typeof o === 'object' || typeof o === 'function');
const refused = (message) => Object.assign(new TypeError(`the build was not run: ${message}`), { code: BUILD_ENTRY_CODES.REFUSED });
// Whether a spec declares a grant (engine/support/stages.js declaresGrants, the same test), checked here first so an entry handed a spec
// that grants nothing loads nothing more than it always did.
const declaresGrantsHere = (spec) => !!spec && ((Array.isArray(spec.personas) && spec.personas.length > 0) || (Array.isArray(spec.roleGrants) && spec.roleGrants.length > 0));
// The ambient entry's refusal of an apply that grants: the code of a grant this build may not send, and never retried.
function ambientGrantRefusal() {
  const { BuildHalt } = require('./writer/common.js');
  const { RETRY } = require('../transport/retry-policy.js');
  const { ROLE_GRANT_UNAUTHORIZED } = require('./grant-admission.js');
  return new BuildHalt('runSdkBuild: this apply grants security privileges, and its grants are admitted only by the apply command or the native build of the invocation that writes them, so nothing was sent.', {
    phase: 'preflight', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER,
  });
}

// The seal's own copy of what the root carries: each member an own data property naming a function, read once here (a getter is
// refused unrun, as one could answer differently later), so a carrier the root still holds cannot be swapped after the seal. The
// copy lives only in the pair's private record; the operations, which the body hands to families, never hold it.
function carriedOf(given) {
  if (given === undefined) return undefined;
  if (!isObject(given)) throw refused('what the lease carries must be an object');
  const own = {};
  for (const key of Reflect.ownKeys(given)) {
    const d = Object.getOwnPropertyDescriptor(given, key);
    if (typeof key !== 'string' || !CARRIED.includes(key)) throw refused(`the lease carries '${String(key)}', which is not one of ${CARRIED.join(', ')}`);
    if (!('value' in d) || typeof d.value !== 'function') throw refused(`the lease's '${key}' is not a function given as a value`);
    own[key] = d.value;
  }
  return Object.freeze(own);
}

// The lease's own create port (build-root-leases.js leaseCreatesOf), kept by the seal as it was given: an own data property of the
// lease holding a frozen object whose own data `run` is a function, so it cannot be swapped or redirected after the seal. A lease
// without one seals (a pre or post lease runs no body), and `run` refuses it.
function createsOf(lease) {
  const d = Object.getOwnPropertyDescriptor(lease, 'creates');
  if (d === undefined) return undefined;
  const port = d.value;
  const run = 'value' in d && isObject(port) && Object.isFrozen(port) ? Object.getOwnPropertyDescriptor(port, 'run') : undefined;
  if (!run || !('value' in run) || typeof run.value !== 'function') throw refused('the lease\'s create port is not a frozen object with its own `run` given as a value');
  return port;
}

// The run's publication barrier, the one the root's write parts bind to the run (build-root.js), kept by the seal as it was given: an
// own data property of the lease holding an object, so the body publishes, settles and reports through the very barrier the root
// screens the run's transport with and reports from when it ends. A lease that names none seals without one (a root whose write
// parts carry none, as a fixture's may); the body then has one made by the composition's maker (engine/ports/writer.js
// WRITER_DEFAULTS), as today's route does.
function barrierOf(lease) {
  const d = Object.getOwnPropertyDescriptor(lease, 'publicationBarrier');
  if (d === undefined || (('value' in d) && d.value === null)) return undefined;
  if (!('value' in d) || !isObject(d.value)) throw refused('the lease\'s publication barrier is not an object given as a value');
  return d.value;
}

// The lease's connection inventory reader (build-root.js), kept by the seal as it was given: an own data property of the lease naming
// a function, read once here (a getter is refused unrun), so the body asks through the reader bound to its own lease and no other. A
// lease that names none seals without one, and the body then has no inventory to ask (the binding stays unproven, as today's would
// with no reader).
function connectionsOf(lease) {
  const d = Object.getOwnPropertyDescriptor(lease, 'connections');
  if (d === undefined || (('value' in d) && d.value === undefined)) return undefined;
  if (!('value' in d) || typeof d.value !== 'function') throw refused('the lease\'s connection inventory is not a function given as a value');
  return d.value;
}

// One invocation's latches (engine/ports/writer.js WRITER_INVOCATION): what the writer keeps from one attempt to the next of the same
// invocation and no longer - the protected configuration hookup of each managed create gate, and the configuration quarantine
// acknowledgments already spent. Made by the entry, never by the body: an attempt cannot know where its invocation begins.
// `admitted` holds each grant decision this invocation's own pair minted (`admit`, below); the writer's backstops take a decision only
// when its invocation holds it (engine/build/grant-admission.js requireAdmission). The ambient entry's invocation never holds one.
const createInvocation = () => Object.freeze({ protectedHookups: new WeakMap(), spentAcks: new WeakSet(), admitted: new WeakSet() });

// What a pair admits over, handed when the invocation opens it (engine/build/apply-run.js): the GET-only reader and the caller's identity
// of THAT invocation, the maker's approval keys and the environment the invocation writes to. Read once, here, as own data properties (a
// getter could answer differently later, so it is refused unrun) and kept frozen in the pair: admission never takes a reader, a key or
// an environment from the call that asks it, so a decision is always about the environment the invocation that opened the pair writes.
// `workspaceDir` names the folder whose record of this app's first build admission may read, through the writer's own port for it.
const BINDING = Object.freeze(['environment', 'read', 'callerId', 'approved', 'workspaceDir']);
function bindingOf(given) {
  if (given === undefined) return undefined;
  if (!isObject(given)) throw refused('what the pair admits over must be an object');
  const own = {};
  for (const key of Reflect.ownKeys(given)) {
    const d = Object.getOwnPropertyDescriptor(given, key);
    if (typeof key !== 'string' || !BINDING.includes(key)) throw refused(`the pair's admission names '${String(key)}', which is not one of ${BINDING.join(', ')}`);
    if (!('value' in d)) throw refused(`the pair's admission '${key}' is not given as a value`);
    own[key] = d.value;
  }
  if (typeof own.environment !== 'string' || !own.environment.trim()) throw refused('the pair\'s admission names no environment');
  if (typeof own.read !== 'function' || typeof own.callerId !== 'function') throw refused('the pair\'s admission has no reader or caller identity');
  if (own.workspaceDir !== undefined && typeof own.workspaceDir !== 'string') throw refused('the pair\'s workspace folder is not a path');
  const keys = own.approved === undefined ? [] : own.approved instanceof Set || Array.isArray(own.approved) ? [...own.approved] : null;
  if (!keys || !keys.every((k) => typeof k === 'string')) throw refused('the pair\'s approval keys are not a list of keys');
  return Object.freeze({ environment: own.environment, read: own.read, callerId: own.callerId, approved: Object.freeze(keys), workspaceDir: own.workspaceDir });
}

/**
 * @param {(spec: object, opts: object, ops?: object, bound?: object, ports?: object, invocation?: object, defaults?: object) => Promise<object>} body - the build's private body
 * @param {{ portsOf?: () => object, defaults?: object, check?: (spec: object, opts: object, ports: object, defaults?: object) => void }} [composition] - `portsOf` makes the writer's ports (sdk-build.js nodeWriterPorts on the
 *   local route); `defaults` are the makers of what an attempt uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS;
 *   sdk-build.js nodeWriterDefaults), taken as the ports are and handed to the body beside them. A body that takes no ports (a test's) is
 *   handed neither. `check` refuses, for a pair's `check`, what the build the invocation starts will call and the host left out
 *   (engine/build/writer/entry.js checkSdkBuild), over the ports and defaults the pair took.
 * @returns {{runSdkBuild: Function, createEngineEntry: Function}}
 */
function entriesOver(body, { portsOf, defaults, check: checkBuild } = {}, internal = undefined) {
  // `internal` is the plugin's command line's alone (scripts/host/sdk-build.js commandLineEngineEntry, with its token), never an option of an entry: read
  // here once, as data. Its pair hands the body one more argument, `'streaming'`, after the default makers, and its pages phase checks each
  // page as it reads it (engine/build/writer/pages-create.js streamedPageNeedingParser); every other pair calls the body exactly as before.
  const pageCheck = internal !== undefined && internal.pageCheck === 'streaming' ? 'streaming' : undefined;
  if (typeof body !== 'function') throw new TypeError('entriesOver: the build body is required');
  if (portsOf !== undefined && typeof portsOf !== 'function') throw new TypeError('entriesOver: portsOf must be a function');
  if (checkBuild !== undefined && typeof checkBuild !== 'function') throw new TypeError('entriesOver: check must be a function');
  // Taken as they are made, so every attempt of the invocation runs on what was read then: a host's set that changed between attempts
  // would otherwise hand a retry other ports than the first attempt had (the body takes them again, from this frozen copy).
  const portsNow = () => (portsOf === undefined ? undefined : takeWriterPorts('runSdkBuild', portsOf()));
  // The default makers likewise: read once for each entry, the first time it runs, and that frozen copy handed every attempt after.
  const defaultsNow = () => (defaults === undefined ? undefined : takeWriterDefaults('runSdkBuild', defaults));
  // The ambient entry is called once per ATTEMPT (build-model-app.js retries by calling it again), so its invocation's latches live as
  // long as this pair of entries - the lifetime the writer's module-level latches had before they were handed in. Its ports are made
  // once, at the first call, and handed every attempt after it.
  const ambientInvocation = createInvocation();
  let portsOfAmbient;
  let defaultsOfAmbient;

  // Async, as the body is, so a refusal rejects (as every other failure of the entry does) rather than throws synchronously.
  // `hasOwnProperty` reads a property's descriptor, never its value: an `operations` getter is not run by the refusal.
  async function runSdkBuild(spec, opts = {}, ...extra) {
    if (extra.length > 0) throw refused('the build entry takes (spec, opts); operations reach the build only through an engine entry');
    if (isObject(opts) && owns(opts, 'operations')) throw refused('`operations` is not an option of the build entry; operations reach the build only through an engine entry');
    // An apply that grants security privileges is never run here: its grants are admitted only by the pair of the invocation that writes
    // them (`admit`, below), and this entry belongs to no invocation that admitted anything. Refused before the body reads or sends
    // anything, whatever decision the options hand in. Loaded only for a spec that declares a grant, so one that grants nothing loads
    // exactly the modules it always did. Asked only once the ports and default makers are taken: a composition missing either is refused
    // by the body by name (engine/ports/writer.js) before the spec or an option is read, and before anything is sent.
    const grantsHere = () => isObject(opts) && opts.apply && declaresGrantsHere(spec) && require('../support/stages.js').grantsInBuild(spec, opts.phases);
    if (portsOf === undefined) return body(spec, opts);
    if (portsOfAmbient === undefined) portsOfAmbient = portsNow();
    if (defaultsOfAmbient === undefined) defaultsOfAmbient = defaultsNow();
    if (defaultsOfAmbient !== undefined && grantsHere()) throw ambientGrantRefusal();
    if (pageCheck !== undefined) return body(spec, opts, undefined, undefined, portsOfAmbient, ambientInvocation, defaultsOfAmbient, pageCheck);
    return body(spec, opts, undefined, undefined, portsOfAmbient, ambientInvocation, defaultsOfAmbient);
  }

  function createEngineEntry(given) {
    // One pair is one invocation: its attempts share these latches and these ports, and another invocation's pair has its own.
    const invocation = createInvocation();
    // What this pair admits over (bindingOf), or none: a pair opened without it (a plan's, a test's) admits nothing.
    const binding = bindingOf(given);
    let ports;
    let defaultsOfPair;
    // sealed token -> { ops, state, sdk, provisionSdk, creates, publicationBarrier, connections, bound }. `state` is the lease's own
    // reader (LeaseRef.state), kept from the seal, so liveness is read from this record and never from anything a caller can hand `run`.
    const records = new WeakMap();
    // handle -> the admitted decision. Private to this pair, as `records` is: the decision is this invocation's, and the handle carries
    // nothing a caller could read, copy or forge (a frozen object with no prototype and no property).
    const decisions = new WeakMap();
    // The product's read-only admission over what the pair was opened with. Of the call it takes only `brand` (the caller's private marker
    // of a refusal it made): a reader, a key or an environment the call hands is never read. A decision it mints is added to this
    // invocation's `admitted` set, which the writer's backstops require.
    async function admit(spec, asked) {
      if (binding === undefined) throw refused('this pair was opened without what it admits over, so it admits nothing');
      const brand = isObject(asked) && owns(asked, 'brand') ? Object.getOwnPropertyDescriptor(asked, 'brand').value : undefined;
      if (ports === undefined) ports = portsNow();
      const answer = await require('./grant-admission.js').admitSecurity(spec, {
        read: binding.read, callerId: binding.callerId, approved: new Set(binding.approved), brand, environment: binding.environment,
        firstBuild: ports && require('./grant-first-build.js').firstBuildRecord(ports, { spec, environment: binding.environment, workspaceDir: binding.workspaceDir }),
      });
      if (!answer || !answer.verdict) return Object.freeze({ refusal: answer && answer.refusal });
      const handle = Object.freeze(Object.create(null));
      decisions.set(handle, answer.verdict);
      invocation.admitted.add(answer.verdict);
      return Object.freeze({ handle, takes: Object.freeze([...(answer.takes || [])]) });
    }
    // The decision a handle stands for in this pair, or none: anything else handed as `grantAdmission` is replaced by none.
    const decisionOf = (opts) => (owns(opts, 'grantAdmission') ? { grantAdmission: isObject(opts.grantAdmission) ? decisions.get(opts.grantAdmission) : undefined } : {});
    function seal(ops, lease) {
      if (!isObject(ops) || !Object.isFrozen(ops)) throw refused('only frozen operations can be sealed');
      if (!isObject(lease) || typeof lease.state !== 'function') throw refused('operations are sealed only for a lease that can say whether it is ready');
      const bound = carriedOf(lease.bound);
      const creates = createsOf(lease);
      const publicationBarrier = barrierOf(lease);
      const connections = connectionsOf(lease);
      const sealed = Object.freeze(Object.create(null));
      records.set(sealed, Object.freeze({ ops, state: lease.state, sdk: lease.sdk, provisionSdk: lease.provisionSdk, creates, publicationBarrier, connections, bound }));
      return sealed;
    }
    async function run(spec, opts, sealed) {
      // WeakMap.get is the first thing done with `sealed`: it runs no trap of a Proxy and no getter, and misses a fake, a copy
      // (a new object) and another pair's token alike.
      const record = isObject(sealed) ? records.get(sealed) : undefined;
      if (!record) throw refused('the operations were not sealed by this invocation\'s root');
      // Every lease the root seals carries its record for the body (build-root-leases.js); without one the body's engine-only work
      // (stable creates, workspace coordinators) would run as today's does, outside the lease. Decided from the record alone.
      if (record.bound === undefined) throw refused('the operations\' lease carries nothing for the build body');
      // Nor without the lease's create port: the body would make one of its own (a fresh pass-through) for the creates it hands on.
      if (record.creates === undefined) throw refused('the operations\' lease has no create port for the build body');
      let ready = false;
      // Fail closed: a lease whose state cannot be read is not ready.
      try { ready = record.state() === 'ready'; } catch { ready = false; }
      if (!ready) throw refused('the operations\' lease is no longer ready');
      if (!isObject(opts)) throw refused('the build options must be an object');
      const owned = ROOT_OWNED_OPTS.filter((key) => owns(opts, key));
      if (owned.length > 0) throw refused(`${owned.join(', ')} ${owned.length === 1 ? 'is' : 'are'} the root's to hand the build, not an option`);
      const barrier = record.publicationBarrier === undefined ? {} : { publicationBarrier: record.publicationBarrier };
      const inventory = record.connections === undefined ? {} : { connections: record.connections };
      // The grant decision, looked up by its handle in this pair's own record (WeakMap.get runs no getter or trap of the handle): anything
      // else the caller hands as `grantAdmission` is replaced by none.
      const frozenOpts = Object.freeze({ ...opts, ...decisionOf(opts), sdk: record.sdk, provisionSdk: record.provisionSdk, creates: record.creates, ...barrier, ...inventory });
      // A body that takes no ports (a test's) is still handed this invocation, whose `admitted` set the writer's backstops read.
      if (portsOf === undefined) return body(spec, frozenOpts, record.ops, record.bound, undefined, invocation);
      if (ports === undefined) ports = portsNow();
      if (defaultsOfPair === undefined) defaultsOfPair = defaultsNow();
      if (pageCheck !== undefined) return body(spec, frozenOpts, record.ops, record.bound, ports, invocation, defaultsOfPair, pageCheck);
      return body(spec, frozenOpts, record.ops, record.bound, ports, invocation, defaultsOfPair);
    }
    // The invocation's own check, made by its caller at its start (engine/build/apply-run.js), before it signs in, reads, sends or
    // writes anything: the pair takes the writer's ports and default makers now - the ones its runs then use - and refuses, by name
    // (PORT_MISSING, never retried), one the host left out that this invocation will call. What it will call is the composition's
    // `check` to say (engine/build/writer/entry.js checkSdkBuild), from the spec and the options as they are at the start. A
    // composition with none has a body whose needs the pair cannot know, so the pair takes and refuses nothing for it here: its body
    // refuses what it calls, when it calls it, as it always did. Not made when the pair is made, so a host that completes its writer
    // after making the pair, and a plan that never runs the build, are not refused for it. The check makes an earlier refusal, before
    // the first request; it is not what makes an answer say nothing changed - by then the invocation has called its host's lease.
    function check(spec, opts) {
      if (portsOf === undefined || checkBuild === undefined) return;
      if (ports === undefined) ports = portsNow();
      if (defaultsOfPair === undefined) defaultsOfPair = defaultsNow();
      checkBuild(spec, opts, ports, defaultsOfPair);
    }
    return Object.freeze({ seal, run, check, admit });
  }

  return { runSdkBuild, createEngineEntry };
}

module.exports = { entriesOver, BUILD_ENTRY_CODES, ROOT_OWNED_OPTS, withoutRootOwned };
