'use strict';

// The build root's one protected configuration hookup (lib/configuration-protected.js createProtectedConfiguration), held by the
// root only: no lease, maker or command is handed it, only what the root derives from it.
//
// The store is bound to the root's run when the workflow gate accepts it, and the hookup is made over that store the first time a
// protected use needs it — never before, so a build that never creates protectedly makes no managed create context and reads no
// store. What the hookup is made with is checked before the host's maker is asked: a plain build, a store that was never latched,
// one the run refused to bind, a run the store is not bound to, or a write root without the managed create kit is refused
// `protected-store-missing` with nothing made. What it answers is checked before anything uses it: the latched store, this root's
// gate, the eight members, and a context the managed create context module sealed (lib/managed-checked-run.js), so a look-alike
// the maker answers is refused rather than trusted.
//
// Made over a host (createApplyProtectedHookup); the text below is the module's as it was, kept at its indent inside the factory.
// What it reads through its host, each taken by createProtectedHookup before it reads its own arguments (portsOnUse), so a host that
// hands one wrongly is refused typed PORT_MISSING with nothing made:
//   checkedRunOf(ctx)                     the managed create context's checked-run brand (lib/managed-checked-run.js on Node)
//   selectLeasePort(hookup, args, b)      the create drivers' maker of a lease's port (engine/build/apply-create-drivers.js), of the
//                                         same drivers instance the root's leases use

const { TERMINAL_CODES } = require('../../engine/gates/build-ports.js');
const { portsOnUse } = require('../../engine/support/required-ports.js');

const HOST = Object.freeze({ checkedRunOf: null, selectLeasePort: null });

function createApplyProtectedHookup(host) {
const take = portsOnUse('createApplyProtectedHookup', host, HOST);

const HOOKUP_MEMBERS = Object.freeze(['store', 'gate', 'ctx', 'preflight', 'port', 'obligations', 'sweep', 'publicationHint']);
const HOOKUP_FUNCTIONS = Object.freeze(['preflight', 'port', 'obligations', 'sweep', 'publicationHint']);
const CARRIER_MEMBERS = Object.freeze(['approvals', 'retirements', 'bindings']);

const storeMissing = (why, cause) => Object.assign(
  new Error(`the protected configuration was not made: ${why}`, cause === undefined ? undefined : { cause }),
  { code: TERMINAL_CODES.STORE_MISSING },
);

// The value of an own data property, or undefined: a getter is never run, so what is checked is what is used.
function ownValue(given, name) {
  const d = given !== null && typeof given === 'object' ? Object.getOwnPropertyDescriptor(given, name) : undefined;
  return d && 'value' in d ? d.value : undefined;
}

// The carrier's deployment bindings as the configuration code looks them up. engine/build/host-select.js hands each of the two lookups over
// as frozen entries keyed by lower-case name, e.g.
//   { environmentVariables: [['contoso_apibase', { value: 'https://value.contoso.example' }]],
//     connectionReferences: [['contoso_sp', { connectionId: '<connection id>' }]] }
// while lib/configuration-artifacts.js and lib/configuration-protected.js read a binding with `.get` / `.has` on a Map: handed the list,
// the first throws a TypeError and the second reads every item as unbound. So each lookup is rebuilt into its own Map here, the one
// place the carrier reaches a lease's port; null (no deployment settings) stays null. The command refuses a duplicate or malformed
// entry before it signs in (configuration-artifacts.js readDeploymentBindings), so one here is a composition fault: refused before the
// port is made, never a second entry that silently wins or one read as no binding. A message names the lookup and the key, never a
// value: a value can be a secret.
const LOOKUPS = Object.freeze([['environmentVariables', 'value'], ['connectionReferences', 'connectionId']]);
function lookupsOf(bindings, notComposed) {
  if (bindings === null) return null;
  if (typeof bindings !== 'object') throw notComposed('the input\'s deployment bindings are neither null nor their two lookups');
  const lookups = {};
  for (const [name, field] of LOOKUPS) {
    const entries = ownValue(bindings, name);
    if (!Array.isArray(entries)) throw notComposed(`the input's deployment bindings carry no '${name}' list`);
    const map = new Map();
    for (const entry of entries) {
      const key = Array.isArray(entry) && entry.length === 2 ? entry[0] : undefined;
      const binding = typeof key === 'string' && key ? entry[1] : undefined;
      if (binding === null || typeof binding !== 'object' || !Object.prototype.hasOwnProperty.call(binding, field)) {
        throw notComposed(`the input's deployment bindings '${name}' hold an entry that is not [name, { ${field} }]`);
      }
      if (map.has(key)) throw notComposed(`the input's deployment bindings '${name}' name '${key}' more than once`);
      map.set(key, binding);
    }
    lookups[name] = map;
  }
  return Object.freeze(lookups);
}

/**
 * One root's hookup cell.
 *   run          the root's gate run (write-root.js `root.run`): `bindManagedCreateStore`, `managedCreateBoundTo`
 *   managed      the input's protected eligibility, read once by the root
 *   kit          whether the root's write root was made with the managed create content kit
 *   input        the engine input: `env`, and `configuration` = frozen { approvals, retirements, bindings } (the maker's validated
 *                row approvals, retirements and bindings; engine/build/host-select.js carries it)
 *   make         the terminal part's `protectedConfigurationFor(gate, store, { env, approvals, retirements })`
 *   notComposed  the root's own refusal maker
 * Answers { bind(store), gate, hookup(), claimValue(token, asked), select(args, leaseBindings) }: `bind` is the latch's (once, after the gate accepted an object
 * store); `hookup()` the checked hookup as a frozen view of its eight members, made once; `claimValue` the hookup context's own claim;
 * `select` one lease's port (below).
 */
function createProtectedHookup(parts) {
  const { checkedRunOf, selectLeasePort } = take('checkedRunOf', 'selectLeasePort');
  const { run, managed, kit, input, make, notComposed } = parts;
  // The gate the hookup is made with is the run's own binding answer and nothing else: never the run (a maker handed the run could
  // open sets and bind barriers) and never a transport gate.
  const gate = Object.freeze({ boundTo: (candidate) => run.managedCreateBoundTo(candidate) === true });
  const cell = { store: null, bindFailure: null, state: 'unmade', view: null, raw: null, failure: null, claim: null };

  // Called by the latch once the workflow gate accepted `store`. Only a protected build binds: a plain build's run stays unbound, so
  // no protected set can open over it. A store the run refuses (no snapshot or row seal, or another store already bound) keeps its
  // failure here, and the latch itself still succeeds: the workflow gate has accepted the store, and the refusal is what the first
  // protected use answers with.
  function bind(store) {
    if (!managed || store === null || typeof store !== 'object' || cell.store !== null) return;
    cell.store = store;
    try {
      run.bindManagedCreateStore(store);
    } catch (error) {
      cell.bindFailure = error;
    }
  }

  // The carrier the entry host hands: exactly a frozen object of the three members, the two token lists arrays. Anything else is a
  // composition fault, never read as "no approvals": an empty list would refuse rows the maker had approved.
  function carrier() {
    const given = ownValue(input, 'configuration');
    if (given === null || typeof given !== 'object' || !Object.isFrozen(given)) throw notComposed('the input carries no frozen protected configuration (approvals, retirements, bindings)');
    const read = {};
    for (const name of CARRIER_MEMBERS) {
      const d = Object.getOwnPropertyDescriptor(given, name);
      if (!d || !('value' in d)) throw notComposed(`the input's protected configuration has no '${name}'`);
      read[name] = d.value;
    }
    if (!Array.isArray(read.approvals) || !Array.isArray(read.retirements)) throw notComposed('the input\'s protected configuration approvals and retirements are not lists');
    return read;
  }

  function verify(made) {
    // The hookup is made synchronously. A promise answered instead is refused, and its rejection observed here: nothing else holds
    // it, so a later rejection would otherwise surface as unhandled.
    if (made instanceof Promise) {
      made.catch(() => {});
      throw notComposed('the protected configuration maker answered a promise; the hookup is made synchronously');
    }
    if (made === null || typeof made !== 'object') throw notComposed('the protected configuration maker answered no hookup');
    const read = {};
    for (const name of HOOKUP_MEMBERS) {
      const d = Object.getOwnPropertyDescriptor(made, name);
      if (!d || !('value' in d)) throw notComposed(`the protected configuration hookup has no '${name}'`);
      read[name] = d.value;
    }
    if (read.store !== cell.store) throw notComposed('the protected configuration hookup is over another store than the one the root latched');
    if (read.gate !== gate) throw notComposed('the protected configuration hookup is over another gate than the root\'s');
    for (const name of HOOKUP_FUNCTIONS) if (typeof read[name] !== 'function') throw notComposed(`the protected configuration hookup's '${name}' is not a function`);
    try {
      checkedRunOf(read.ctx);
    } catch (error) {
      throw notComposed('the protected configuration hookup\'s context is not a managed create context', { cause: error });
    }
    cell.claim = claimOf(read.ctx);
    // The hookup itself, kept here only: its private lease-port maker is keyed by this object, so a lease's port is made from it
    // (select), while everything else the root hands on is the frozen copy.
    cell.raw = made;
    return Object.freeze(read);
  }

  // The authority calls the context's `claimValue` at every value write (engine/gates/build-ports.js), so it is read once, when the
  // hookup is made, and bound to that context: a member swapped on the context later is never the one called. A managed create
  // context is a class instance, so the member is found as a data property along its prototype chain; an accessor is not run.
  function claimOf(ctx) {
    for (let at = ctx; at !== null; at = Object.getPrototypeOf(at)) {
      const d = Object.getOwnPropertyDescriptor(at, 'claimValue');
      if (d === undefined) continue;
      if ('value' in d && typeof d.value === 'function') return d.value.bind(ctx);
      break;
    }
    throw notComposed('the protected configuration hookup\'s context has no claimValue function');
  }

  // The root's claim: the hookup's own context's, so a plain build, or one whose hookup is refused, claims nothing.
  function claimValue(token, asked) {
    hookup();
    return cell.claim(token, asked);
  }

  function hookup() {
    if (cell.state === 'made') return cell.view;
    if (cell.state === 'failed') throw cell.failure;
    if (cell.state === 'making') throw notComposed('the protected configuration hookup was asked for while it was being made');
    // Everything it is made over is checked before the host's maker is asked.
    if (!managed) throw storeMissing('the build is not eligible for protected creates');
    if (cell.store === null) throw storeMissing('the managed binding store is not latched');
    if (cell.bindFailure !== null) throw storeMissing('the run refused to bind the latched managed binding store', cell.bindFailure);
    if (!gate.boundTo(cell.store)) throw storeMissing('the run is not bound to the latched managed binding store');
    if (!kit) throw storeMissing('the build\'s write root has no managed create kit');
    const { approvals, retirements } = carrier();
    // Reserved before the maker runs, so a maker that asks again (re-entry) is refused rather than making a second context.
    cell.state = 'making';
    try {
      cell.view = verify(make(gate, cell.store, { env: input.env, approvals, retirements }));
      cell.state = 'made';
      return cell.view;
    } catch (error) {
      // Kept: every later use answers the same failure, so a second context is never made over the same store.
      cell.state = 'failed';
      cell.failure = error;
      throw error;
    }
  }

  // One lease's protected configuration port, made from the hookup with that lease's own `leaseBindings` over the lease's `args`
  // ({spec, dataverse, solution, sdk}) and the carrier's deployment bindings (as Maps: lookupsOf), answered as the frozen view the
  // build body runs its configuration over: the port and the hookup's own preflight, sweep, obligations and publication hint. The
  // hookup is lent only to the create drivers' selectLeasePort, never answered.
  function select(args, leaseBindings) {
    const made = hookup();
    const bindings = lookupsOf(carrier().bindings, notComposed);
    const port = selectLeasePort(cell.raw, { spec: args.spec, dataverse: args.dataverse, solution: args.solution, bindings, sdk: args.sdk }, leaseBindings);
    return Object.freeze({ port, preflight: made.preflight, sweep: made.sweep, obligations: made.obligations, publicationHint: made.publicationHint });
  }

  return Object.freeze({ bind, gate, hookup, claimValue, select });
}

return Object.freeze({ createProtectedHookup });
}

module.exports = { createApplyProtectedHookup, HOST };
