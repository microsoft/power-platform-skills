'use strict';
// The rules of the managed sets of a protected configuration item, made over a host (createConfigurationProtectedSets). The text
// below is the module's as it was, kept at its indent inside the factory so it reads as it did; the two registries it keeps (each
// protected port's seam, each hookup's lease-port maker) are the instance's own, one per instance as they were one per process.
// What it reads through its host:
//   answeredBy(ctx, answer)   whether `answer` is a result of `ctx`'s own checked run (the checked-run brand of the host's one
//                             registry: lib/managed-checked-run.js on Node)
// taken by the operation that uses it, before its first effect (engine/support/required-ports.js portsOnUse): sealing a seam takes
// it before the seam is kept, judging a port's value-write answer before the answer is judged. A host that hands it wrongly is
// refused then, typed PORT_MISSING, with nothing of that operation done.
const { portsOnUse } = require('../../engine/support/required-ports.js');

const HOST = Object.freeze({ answeredBy: null });

function createConfigurationProtectedSets(host) {
const take = portsOnUse('createConfigurationProtectedSets', host, HOST);
// The managed sets of a protected configuration item (configuration-protected.js) when a build root hands the managed create
// context its managed port (`ctx.managedPort`, or a build lease's own bindings: protectedLeasePort): an ordinary set through
// the port's own `set`, and the per-operation seam through which the root's driver runs a protected create or exact edit
// with that operation's opener for its PRIMARY push set. They live apart from that file so its lines the recorded route
// markers pin stay where they are.

const refusal = (code, message, extra) => Object.assign(new Error(message), { code }, extra);

// An ordinary set under the handed port (a rule's owed publication, the membership a protected create or edit still owes):
// the port runs the set, and the set's request goes only through the child it hands — an object whose own data `dataverse`
// holds own data `post` and `patch` functions (nothing inherited or behind a getter), never the configuration step's
// connection. Any other child is refused unsent, and that typed refusal is what the site sees, whatever the port made of
// the throw. No port: the site calls `ctx.run(args, send)` as before, with no frame of this function on that route.
function setThroughPort(managed, args, send) {
  const own = (o, k) => { const d = o !== null && typeof o === 'object' ? Object.getOwnPropertyDescriptor(o, k) : undefined; return d && 'value' in d ? d.value : undefined; };
  let incomplete = null;
  return Promise.resolve(managed.set(args, (child) => {
    const dataverse = own(child, 'dataverse'), post = own(dataverse, 'post'), patch = own(dataverse, 'patch');
    if (typeof post !== 'function' || typeof patch !== 'function') throw (incomplete = refusal('create-port-child-incomplete', `the managed port handed "${args.label}" no complete child (its own dataverse.post and dataverse.patch functions); nothing was sent through it`, { nothingCreated: true }));
    return send({ post: (...a) => Reflect.apply(post, dataverse, a), patch: (...a) => Reflect.apply(patch, dataverse, a) });
  })).then((sent) => { if (incomplete) throw incomplete; return sent; }, (err) => { throw incomplete || err; });
}

// A protected create or edit is the primary set of its own operation: under a handed port only that operation's opener,
// handed through the seam below, runs it. The port's own `run` / `update` under a port are refused at their very start,
// typed, before anything is prepared, marked or sent (`nothingCreated`: routed as refused). No port: unchanged.
const portSetRefusal = (kind, key, what) => refusal('create-port-set-unsupported', `the ${kind} "${key}" ${what} is a protected set the managed port runs only through its operation's opener; nothing was sent for it`, { kind, key, nothingCreated: true });

// Each protected port's seam, sealed once by the file that made the port: nothing on the port itself leads here, and a port
// this module was not handed has none.
const SEAMS = new WeakMap();

// The opener of one operation, spent at most once, whose answer must be a result of `ctx`'s own checked run (checkedRunOf
// in managed-checked-run.js): anything else — another answer, a synchronous throw or a rejection — is a local failure of
// the push, so the operation's own refused path releases its attempt; never a created or updated item. The entry it hands
// the opener runs once, and only while that opener is pending: a second or a late call is refused and sends nothing.
function checkedOpener(openPushSet, label, ctx, answeredBy) {
  let spent = false;
  const spentRefusal = (what) => refusal('create-port-opener-spent', `the ${label} ${what} was already spent; nothing more was sent`, { nothingCreated: true });
  const failed = (localError) => ({ value: undefined, error: null, localError, facts: [], checked: false });
  return (args, inner) => {
    if (spent) return Promise.reject(spentRefusal('opener'));
    spent = true;
    let pending = true;
    let entered = false;
    const once = (g) => {
      if (!pending || entered) return Promise.reject(spentRefusal('entry'));
      entered = true;
      return inner(g);
    };
    let opened;
    try { opened = Promise.resolve(openPushSet(args, once)); } catch (err) { opened = Promise.reject(err); }
    return opened.then((answer) => (answeredBy(ctx, answer) ? answer
      : failed(refusal('create-port-answer-invalid', `the ${label} opener did not answer a result of this context's checked run`))), failed)
      .finally(() => { pending = false; });
  };
}

// configuration-protected.js seals each port it makes: `bodies` are the port's own `run` and `update` and its exact-row
// reader `read`, and `hand(open)` gives the next body call its opener (read synchronously at that body's first line, then
// taken back). The seam runs a body only under a handed managed port — the port's own lease bindings when it was made
// with them, else the context's — with a function opener and entry; it never swaps the context's port.
// An edit's proof sink, when given, is handed to that one body call as an argument (never kept where another operation
// could find it), and is live only while that call is pending: a read answered after the edit settled records nothing.
function sealOperationSeam(port, ctx, bodies, hand, lease) {
  const { answeredBy } = take('answeredBy');
  if (SEAMS.has(port)) throw new TypeError('a protected configuration port is sealed once');
  const call = (name, op, openPushSet, enter, sink) => {
    if (typeof openPushSet !== 'function' || typeof enter !== 'function') return Promise.reject(new TypeError(`the protected ${name} seam needs the operation's opener and its entry`));
    if (sink !== undefined && typeof sink !== 'function') return Promise.reject(new TypeError(`the protected ${name} seam's proof sink must be a function`));
    if (!(lease ? lease.managedPort : ctx.managedPort)) return Promise.reject(refusal('create-port-seam-unhanded', `the protected ${name} seam runs only under a handed managed port; nothing was sent`, { nothingCreated: true }));
    let live = true;
    // The sink records synchronously. A promise it answered would settle where nobody listens (a rejection left unhandled),
    // so it is observed here and refused as a throw is: the edit stops at that read, before anything is sent.
    const proof = sink && ((kind, id, state) => {
      if (!live) return;
      const answer = sink(kind, id, state);
      if (answer === null || (typeof answer !== 'object' && typeof answer !== 'function') || typeof answer.then !== 'function') return;
      Promise.resolve(answer).catch(() => {});
      throw new TypeError(`the protected ${name} seam's proof sink must record synchronously, not answer a promise`);
    });
    hand(checkedOpener(openPushSet, `protected ${name}`, ctx, answeredBy));
    try {
      const ran = bodies[name].call(port, op, enter, proof);
      return proof ? Promise.resolve(ran).finally(() => { live = false; }) : ran;
    } finally {
      hand(null);
    }
  };
  SEAMS.set(port, Object.freeze({ call, read: bodies.read }));
}

// The bindings one build lease hands the port it selects: exactly own data `configurationPort` { claimValue, valueWrite }
// and `managedPort` { set }, each method an own data function. They are checked once, as the port is made, and copied:
// the port only ever calls the copy (bound to the object it was read from), so a later change to the lease's objects is
// not seen and a getter is never run twice. Anything else is refused typed and no port is made — a lease that lacks a
// member is never served by the shared context's port instead, and nothing is ever written onto the context.
const LEASE_SHAPE = Object.freeze({ configurationPort: Object.freeze(['claimValue', 'valueWrite']), managedPort: Object.freeze(['set']) });
function leaseBindingsOf(given) {
  const bad = (why) => refusal('create-port-lease-incomplete', `the lease bindings ${why}; no protected configuration port was made`, { nothingCreated: true });
  const ownData = (o, k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d && 'value' in d ? d.value : undefined; };
  const exactly = (o, names) => o !== null && typeof o === 'object' && !Array.isArray(o)
    && Reflect.ownKeys(o).length === names.length && names.every((n) => Object.prototype.hasOwnProperty.call(o, n));
  if (!exactly(given, Object.keys(LEASE_SHAPE))) throw bad('are not exactly { configurationPort, managedPort }');
  return Object.freeze(Object.fromEntries(Object.entries(LEASE_SHAPE).map(([member, methods]) => {
    const target = ownData(given, member);
    if (!exactly(target, methods)) throw bad(`hold no ${member} of exactly { ${methods.join(', ')} }`);
    return [member, Object.freeze(Object.fromEntries(methods.map((m) => {
      const fn = ownData(target, m);
      if (typeof fn !== 'function') throw bad(`hold no own ${member}.${m} function`);
      return [m, (...a) => Reflect.apply(fn, target, a)];
    })))];
  })));
}

// Each hookup's lease-port maker, sealed once by createProtectedConfiguration: the private way a build root's lease makes
// the port it selects with that lease's own bindings. The hookup's public `port(args)` is today's, unchanged.
const LEASE_PORTS = new WeakMap();
function sealLeasePorts(hookup, make) {
  if (LEASE_PORTS.has(hookup)) throw new TypeError('a protected configuration hookup is sealed once');
  LEASE_PORTS.set(hookup, make);
}

/**
 * The port one build lease selects (a build root's create drivers only): what `hookup.port(args)` makes — the same
 * store, context, solution reader and preflight provenance — with the lease's own `bindings`
 * ({ configurationPort: { claimValue, valueWrite }, managedPort: { set } }) taken at construction: the port's value
 * claim and write, its ordinary sets and its seam use them, never `ctx.configurationPort` / `ctx.managedPort`, and
 * nothing is written onto the shared context, so two leases' ports never see each other's. `bindings` undefined: the
 * same port as `hookup.port(args)`. Throws a TypeError for anything that is not a hookup this module sealed, and
 * `create-port-lease-incomplete` for bindings of any other shape.
 */
function protectedLeasePort(hookup, args, bindings) {
  const make = hookup !== null && typeof hookup === 'object' ? LEASE_PORTS.get(hookup) : undefined;
  if (!make) throw new TypeError('protectedLeasePort needs a protected configuration hookup');
  return make(args, bindings);
}

/**
 * The seam of a protected configuration port (configuration-protected.js protectedConfigurationPort), for a build root's
 * driver only:
 *   run({ kind, key }, openPushSet, enter)        the port's own create, its primary push set opened once by
 *                                                 openPushSet({ attempts, classify, deleteCode, label, acceptResult,
 *                                                 artifact: { kind, id } }, (g) => enter({ id, childIds }, g));
 *   update({ kind, key, id }, openPushSet, enter, sink?)
 *                                                 the port's own exact edit, likewise with `batch` when the port has one,
 *                                                 and (g) => enter({ childIds }, g). `sink(kind, id, state)`, when given,
 *                                                 is called once after each exact-id read of a bound row the edit's own
 *                                                 location makes (its root and the children it still declares), with the
 *                                                 row's kind, its normalized id and the read's state ('present', 'absent'
 *                                                 or 'unknown'); never for a namesake, list or settle read, and never
 *                                                 once the edit has settled;
 *   read(kind, id)                                the port's own exact-id reader (configuration-create-bindings.js
 *                                                 readConfigurationRow) over the solution reader the port was made with:
 *                                                 its answer, unchanged.
 * openPushSet answers the result of the set it ran through this context's checkedRunOf, unchanged. Everything else the
 * bodies do is theirs, unchanged: the reads, begin or resume, the classifier, release, receipts and settlement; the
 * membership an operation still owes is a later ordinary set through the managed port's `set`, never this opener. Throws
 * a TypeError for anything that is not a port this module sealed.
 */
function protectedOperationSeam(port) {
  const sealed = port !== null && typeof port === 'object' ? SEAMS.get(port) : undefined;
  if (!sealed) throw new TypeError('protectedOperationSeam needs a protected configuration port');
  const { call, read } = sealed;
  return Object.freeze({
    run: (op, openPushSet, enter) => call('run', op, openPushSet, enter),
    update: (op, openPushSet, enter, sink) => call('update', op, openPushSet, enter, sink),
    read: (kind, id) => read(kind, id),
  });
}

// The value step's port answers (configuration-protected.js completeValueOnce), judged by their own shape alone once a
// configuration port is handed — never by their truthiness, and never by falling back to today's claim or run. A claim
// answers { claimed, terminal }, both objects, read once each and kept as read; anything else throws `incomplete()`.
// A value write answers a result of this context's own checked run (checkedRunOf); anything else throws `invalid()`.
// The value set must run on this same context: the value path reads this context's facts (ctx.facts) to settle the row,
// so a set run on any other context is refused here, typed, and its answer is never taken for this value's.
function portValuePair(answer, incomplete) {
  if (answer === null || typeof answer !== 'object') throw incomplete();
  const { claimed, terminal } = answer;
  if (claimed === null || typeof claimed !== 'object' || terminal === null || typeof terminal !== 'object') throw incomplete();
  return { claimed, terminal };
}
function portCheckedAnswer(ctx, answer, invalid) {
  const { answeredBy } = take('answeredBy');
  if (!answeredBy(ctx, answer)) throw invalid();
  return answer;
}


return Object.freeze({ setThroughPort, portSetRefusal, sealOperationSeam, protectedOperationSeam, leaseBindingsOf, sealLeasePorts, protectedLeasePort, portValuePair, portCheckedAnswer });
}

module.exports = { createConfigurationProtectedSets };
