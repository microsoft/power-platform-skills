'use strict';

// The two entries of the build's one body (sdk-build.js runSdkBuild, which sdk-build.js exports only through this file).
//
//   runSdkBuild(spec, opts)           the ambient entry every caller uses today: the body, unchanged, behind a prologue that
//                                     refuses what only an engine entry may hand the build (a third argument, an own `operations`)
//   createEngineEntry() → {seal, run} one pair per invocation: `seal` (handed only to the invocation's write root) marks the
//                                     operations it minted for one attempt lease; `run(spec, opts, sealed)` runs the body over
//                                     them, and refuses anything the same pair did not seal for a lease that is still ready; what
//                                     the root carries beside them (`lease.bound`) is handed to the body as its own fourth argument
//
// Both hand the body, after those, the writer's ports (made by `portsOf` and taken at once — engine/ports/writer.js takeWriterPorts —
// once per pair, and once for the ambient entry, at its first call) and the invocation's latches (made once per pair, and once per
// `entriesOver` for the ambient entry, which is called once per attempt).
//
// Every refusal is decided before anything of the caller's is read: no getter of `spec`, `opts`, the sealed token or the
// operations runs on a refused call, so a refused call cannot make the build read, send or decide anything. The records live
// in a WeakMap private to one pair (not a module-wide registry): a token another invocation's pair sealed is foreign here.
// This is pair membership plus a private composition, not a proof against a caller that makes a pair of its own: the factory
// must be exported (CommonJS), so the claim is only that a pair's `run` takes what that pair's `seal` saw.

const { takeWriterPorts } = require('../../engine/ports/writer.js');

const BUILD_ENTRY_CODES = Object.freeze({ REFUSED: 'build-ops-refused' });

// What the engine's root hands the build through the lease and never through `opts`: a caller's own value for one of these
// would replace the root's client, barrier or gate with one the root never screened. `bound` and its members are the carrier's:
// a caller naming one is refused, so nothing a caller passes can stand for the root's. `creates` too: the body hands it to the theme
// set, field security profiles and form page embeds, and a caller's would become their create port (and the configuration kinds' too,
// lib/configuration-build.js takes an `opts.creates` they accept); the root's own one is handed in its place. And `connections`, the
// inventory a connection reference's binding is proven against: a caller's would read outside the asking attempt's lease, so the
// root's reader bound to that lease is handed in its place. The ambient entry reads none of this list.
const CARRIED = Object.freeze(['workspaces', 'runners', 'ordinary', 'configurationView', 'creationPort']);
const ROOT_OWNED_OPTS = Object.freeze(['operations', 'sdk', 'provisionSdk', 'sendObserver', 'publicationBarrier', 'workflowEffectGate', 'managedCreateGate', 'creates', 'connections', 'bound', ...CARRIED]);

const owns = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const isObject = (o) => o !== null && (typeof o === 'object' || typeof o === 'function');
const refused = (message) => Object.assign(new TypeError(`the build was not run: ${message}`), { code: BUILD_ENTRY_CODES.REFUSED });

// The connection inventory's own refusals (build-root.js marks them): its lease was not ready, ended, was cancelled, or the root has
// no part, role or client to read with. Such a refusal is no read at all, so the body fails the step on it rather than keep a
// binding 'unknown' (lib/configuration-artifacts.js connectionInventory); any other failure of the read stays advisory, whatever
// its message or code says, as a service's error body can spell a lease's code. Told by identity: a WeakSet private to this module.
const INVENTORY_REFUSALS = new WeakSet();
function inventoryRefusal(error) {
  const refusal = isObject(error) ? error : new Error(`the connection inventory was refused: ${String(error)}`, { cause: error });
  INVENTORY_REFUSALS.add(refusal);
  return refusal;
}
const isInventoryRefusal = (error) => INVENTORY_REFUSALS.has(error);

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
// invocation and no longer — the protected configuration hookup of each managed create gate, and the configuration quarantine
// acknowledgments already spent. Made by the entry, never by the body: an attempt cannot know where its invocation begins.
const createInvocation = () => Object.freeze({ protectedHookups: new WeakMap(), spentAcks: new WeakSet() });

/**
 * @param {(spec: object, opts: object, ops?: object, bound?: object, ports?: object, invocation?: object, defaults?: object) => Promise<object>} body - the build's private body
 * @param {{ portsOf?: () => object, defaults?: object }} [composition] - `portsOf` makes the writer's ports (sdk-build.js nodeWriterPorts on the
 *   local route); `defaults` are the makers of what an attempt uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS;
 *   sdk-build.js nodeWriterDefaults), handed to the body beside its ports as they were given. A body that takes no ports (a test's) is
 *   handed neither.
 * @returns {{runSdkBuild: Function, createEngineEntry: Function}}
 */
function entriesOver(body, { portsOf, defaults } = {}) {
  if (typeof body !== 'function') throw new TypeError('entriesOver: the build body is required');
  if (portsOf !== undefined && typeof portsOf !== 'function') throw new TypeError('entriesOver: portsOf must be a function');
  // Taken as they are made, so every attempt of the invocation runs on what was read then: a host's set that changed between attempts
  // would otherwise hand a retry other ports than the first attempt had (the body takes them again, from this frozen copy).
  const portsNow = () => (portsOf === undefined ? undefined : takeWriterPorts('runSdkBuild', portsOf()));
  // The ambient entry is called once per ATTEMPT (build-model-app.js retries by calling it again), so its invocation's latches live as
  // long as this pair of entries — the lifetime the writer's module-level latches had before they were handed in. Its ports are made
  // once, at the first call, and handed every attempt after it.
  const ambientInvocation = createInvocation();
  let portsOfAmbient;

  // Async, as the body is, so a refusal rejects (as every other failure of the entry does) rather than throws synchronously.
  // `hasOwnProperty` reads a property's descriptor, never its value: an `operations` getter is not run by the refusal.
  async function runSdkBuild(spec, opts = {}, ...extra) {
    if (extra.length > 0) throw refused('the build entry takes (spec, opts); operations reach the build only through an engine entry');
    if (isObject(opts) && owns(opts, 'operations')) throw refused('`operations` is not an option of the build entry; operations reach the build only through an engine entry');
    if (portsOf === undefined) return body(spec, opts);
    if (portsOfAmbient === undefined) portsOfAmbient = portsNow();
    return body(spec, opts, undefined, undefined, portsOfAmbient, ambientInvocation, defaults);
  }

  function createEngineEntry() {
    // One pair is one invocation: its attempts share these latches and these ports, and another invocation's pair has its own.
    const invocation = createInvocation();
    let ports;
    // sealed token → { ops, state, sdk, provisionSdk, creates, publicationBarrier, connections, bound }. `state` is the lease's own
    // reader (LeaseRef.state), kept from the seal, so liveness is read from this record and never from anything a caller can hand `run`.
    const records = new WeakMap();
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
      const frozenOpts = Object.freeze({ ...opts, sdk: record.sdk, provisionSdk: record.provisionSdk, creates: record.creates, ...barrier, ...inventory });
      if (portsOf === undefined) return body(spec, frozenOpts, record.ops, record.bound);
      if (ports === undefined) ports = portsNow();
      return body(spec, frozenOpts, record.ops, record.bound, ports, invocation, defaults);
    }
    return Object.freeze({ seal, run });
  }

  return { runSdkBuild, createEngineEntry };
}

module.exports = { entriesOver, BUILD_ENTRY_CODES, ROOT_OWNED_OPTS, inventoryRefusal, isInventoryRefusal };
