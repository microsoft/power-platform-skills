'use strict';
// The entry check of a module that takes its I/O as ports: every port it may touch is named, and refused when absent, BEFORE the
// module does anything. Without it a missing port is met halfway through a run - after a token was fetched, a folder made or a
// preflight spawned - and a `try` written for the port's own failures reads the TypeError as one of them: a folder listing that
// answers nothing, a lock wait that is never asked, a temp folder left behind by a run that reports success. A host that composes
// the module wrongly must fail at once, by name, with nothing done.
//
//   requirePorts('withThrowawaySdk', { scratch, loadMakerSdk }, { scratch: ['make', 'remove'], loadMakerSdk: null });
//
// `spec` maps each port's name to the methods it must have (`['make', 'remove']`), or to null for a port that is itself a function.
// A port with no methods (`[]`, e.g. an environment read by key) must be a plain object: a function or an array has keys, but not the
// ones the module will read, and would read as an empty environment rather than as a missing one.
// Each port and each method is read once; a read that throws (a getter, a revoked Proxy) counts as absent. No method is called, and a
// port's shape is asked without letting a throw out (a revoked Proxy throws from Array.isArray): it is refused as absent. A function
// port or method must also be callable: a Proxy of a function that is already revoked still answers typeof 'function', but would
// fail only when first called - after the entry made its folder or read its source, inside a `try` written for the port's own
// failures. `callable` asks Array.isArray, which reads no property and fires no trap of a live function or Proxy (false) and throws
// for a revoked one: refused as absent too. A Proxy revoked AFTER the check fails at its call; nothing at check time can see that.
// A dotted name ('stores.pageOwnership') is a port kept in a group of ports (`ports.stores`): the group is read once, however many of its
// ports the spec names, a group that is not an object makes each of them absent, and a refusal names the port by its dotted name
// ('stores.pageOwnership.readPageOwnership').
//
// `takePorts` checks the same way and answers what it read, so the module never reads a port again: a port set backed by getters, or one
// that changes between reads, would otherwise pass the check and then fail AFTER I/O started - or, read again inside a `finally`, skip
// a cleanup (a scratch folder left, a lease kept) while the run reports success. It answers a frozen object by port name: a port that is a
// function (spec null) bound to the port set, as `ports.name()` called it; a port with methods as a frozen object of exactly those
// methods, each bound to its port, as a call through `ports.name` made it; a port with no methods (spec []) as itself; a group as a
// frozen object, by the group's name, of what was taken of the ports in it. "Bound" is a call with the same `this` and the same
// arguments, made by an arrow of this module (one stack frame here): nothing of a handed-in function but the function itself is read -
// not its `name` or `length`, which Function.prototype.bind reads and which a getter, or a Proxy's trap, could make throw a raw
// error out of the check instead of letting the port through. An entry takes its ports first, before it reads its arguments or does any
// I/O, and uses only what it took.
// The refusal is a TypeError (a caller's mistake, as engine/transport/http-client.js refuses an incomplete host) whose `code` is
// 'PORT_MISSING' - the code engine/ports/shape.js gives a required property that is absent - and whose `ports` lists what is missing,
// e.g. ['scratch.remove', 'loadMakerSdk'], in the order of `spec`. `port` and `member` name the first of them as a host reads it: the
// port ('scratch', or a group's 'stores.pageOwnership') and the method it lacks ('remove'), or null for a port that is itself a
// function, held whole or a marker. `transient` is false: a retry of the same composition cannot supply what the host did not hand
// (engine/transport/retry-policy.js). Every refusal of a missing port is made by `portMissing`, so a host reads one shape wherever the
// port was found missing (engine/ports/writer.js refuses its defaults so too).
// `HELD` in place of a method list takes a port that is held whole, as itself, whatever its methods (engine/index.js takes the
// capability object's members so; a run pins their methods later): a callable function, or an object that is not a list. A revoked
// Proxy, an array or a primitive is refused like a missing port.
// `portsOnUse(where, ports, spec)` answers `take(...names)`: an operation takes exactly the ports it uses, by name, before its first
// effect, each checked and read once (as takePorts) the first time any operation names it and the same thing answered ever after. A host
// that leaves out a port no operation it runs uses is never refused for it; one that hands a used port wrongly is refused at the first
// operation that names it, with only that operation's missing ports listed. Names are top-level ports of `spec` (no dotted group).

const PORT_MISSING = 'PORT_MISSING';
const HELD = Object.freeze({ held: true });
const isArray = Array.isArray;
// Function.prototype.call and apply, captured when the module loads (a port cannot then replace them through a function it hands in),
// and read off a function literal: a hosted realm offers no global `Function` to read them from. `invoke(fn, receiver, args)` is
// call.call(apply, fn, receiver, args), that is fn.apply(receiver, args), with no property read at call time; binding the two
// intrinsics reads only their own standard `name` and `length`, once, here.
const call = (() => {}).call;
const invoke = call.bind(call, (() => {}).apply);
// A port function bound to its receiver: called with the receiver as `this` and the caller's arguments, reading nothing of `fn`.
const boundTo = (fn, receiver) => (...args) => invoke(fn, receiver, args);

function read(get) {
  try {
    return get();
  } catch {
    return undefined;
  }
}

// A function that can be called: not a Proxy already revoked. IsArray of a live Proxy asks its target, with no trap; of a revoked one it
// throws (ECMA-262 IsArray, step 3: https://tc39.es/ecma262/#sec-isarray). Nothing of `fn` itself - no name, no length - is read.
const callable = (fn) => typeof fn === 'function' && read(() => isArray(fn)) === false;

// The one refusal of a missing port (see the head of this file). `names` the ordered list; `first`, the port and member of its first
// name where the caller knows them (examine below, whose group ports also have dots), else read off that name: everything before its
// last dot is the port and the rest the member ('configuration.protectedConfigurationFor'), and a name with no dot is a port with no
// member ('themeRun'). Own properties in this order: code, ports, port, member, transient.
function portMissing(message, names, first) {
  const list = Object.freeze([...names]);
  let port = null;
  let member = null;
  if (first !== undefined) ({ port, member } = first);
  else if (list.length > 0) {
    const name = String(list[0]);
    const dot = name.lastIndexOf('.');
    port = dot === -1 ? name : name.slice(0, dot);
    member = dot === -1 ? null : name.slice(dot + 1);
  }
  return Object.assign(new TypeError(message), { code: PORT_MISSING, ports: list, port, member, transient: false });
}

// The check both entries share; `take` false binds nothing, so requirePorts does exactly what it did before takePorts existed.
function examine(where, ports, spec, take) {
  const missing = [];
  // The first missing entry as a port and a member, recorded where it is found: a group's port name has a dot of its own
  // ('stores.open'), so the list's text alone cannot say whether its last segment is a method.
  let first;
  const lack = (port, member) => {
    if (first === undefined) first = { port, member };
  };
  const taken = {};
  const groups = new Map();
  const groupOf = (head) => {
    if (!groups.has(head)) {
      const group = ports === null || ports === undefined ? undefined : read(() => ports[head]);
      groups.set(head, { holder: group !== null && (typeof group === 'object' || typeof group === 'function') ? group : undefined, taken: {} });
    }
    return groups.get(head);
  };
  for (const [name, methods] of Object.entries(spec)) {
    const dot = name.indexOf('.');
    const group = dot === -1 ? undefined : groupOf(name.slice(0, dot));
    const holder = group === undefined ? ports : group.holder;
    const key = group === undefined ? name : name.slice(dot + 1);
    const into = group === undefined ? taken : group.taken;
    const port = holder === null || holder === undefined ? undefined : read(() => holder[key]);
    if (methods === HELD) {
      if (typeof port === 'function' ? callable(port) : port !== null && typeof port === 'object' && read(() => isArray(port)) === false) into[key] = port;
      else {
        missing.push(name);
        lack(name, null);
      }
      continue;
    }
    if (methods === null) {
      if (!callable(port)) {
        missing.push(name);
        lack(name, null);
      } else if (take) into[key] = boundTo(port, holder);
      continue;
    }
    const wrongShape = methods.length === 0 ? typeof port !== 'object' || read(() => isArray(port)) !== false : typeof port !== 'object' && typeof port !== 'function';
    if (port === null || wrongShape) {
      missing.push(...(methods.length ? methods.map((m) => `${name}.${m}`) : [name]));
      lack(name, methods.length ? methods[0] : null);
      continue;
    }
    if (methods.length === 0) {
      into[key] = port;
      continue;
    }
    const own = {};
    for (const method of methods) {
      const fn = read(() => port[method]);
      if (!callable(fn)) {
        missing.push(`${name}.${method}`);
        lack(name, method);
      } else if (take) own[method] = boundTo(fn, port);
    }
    into[key] = Object.freeze(own);
  }
  for (const [head, group] of groups) taken[head] = Object.freeze(group.taken);
  if (missing.length > 0) throw portMissing(`${where}: the host must supply ${missing.join(', ')}`, missing, first);
  return Object.freeze(taken);
}

// An optional port (a faster host hash, say) is taken the same way, once, but only whole: when it is absent, or any method it names is
// not a callable function (callable above), it is left out - as if it had not been given - and nothing is refused.
function takeOptional(ports, name, methods) {
  const port = ports === null || ports === undefined ? undefined : read(() => ports[name]);
  if (port === null || (typeof port !== 'object' && typeof port !== 'function')) return undefined;
  const own = {};
  for (const method of methods) {
    const fn = read(() => port[method]);
    if (!callable(fn)) return undefined;
    own[method] = boundTo(fn, port);
  }
  return Object.freeze(own);
}

/**
 * @param {string} where - the function or factory that checks, for the message
 * @param {object} ports - what the caller handed in, by port name
 * @param {Record<string, string[]|null>} spec
 * @param {Record<string, string[]>} [optional] - ports taken only when whole, never refused (see takeOptional)
 * @returns {Readonly<Record<string, Function|object>>} what was read, by port name (see the head of this file)
 * @throws {TypeError & { code: 'PORT_MISSING', ports: string[] }}
 */
function takePorts(where, ports, spec, optional) {
  const taken = examine(where, ports, spec, true);
  if (optional === undefined) return taken;
  const extra = {};
  for (const [name, methods] of Object.entries(optional)) {
    const port = takeOptional(ports, name, methods);
    if (port !== undefined) extra[name] = port;
  }
  return Object.freeze({ ...taken, ...extra });
}

/**
 * The check alone: for an entry that reads its ports itself.
 * @param {string} where
 * @param {object} ports
 * @param {Record<string, string[]|null>} spec
 * @throws {TypeError & { code: 'PORT_MISSING', ports: string[] }}
 */
function requirePorts(where, ports, spec) {
  examine(where, ports, spec, false);
}

/**
 * Ports taken per operation, each when first named (see the head of this file).
 * @param {string} where
 * @param {object} ports
 * @param {Record<string, string[]|null>} spec
 * @returns {(...names: string[]) => Readonly<Record<string, Function|object>>}
 */
function portsOnUse(where, ports, spec) {
  const taken = new Map();
  return (...names) => {
    const need = {};
    for (const name of names) if (!taken.has(name)) need[name] = spec[name];
    if (Object.keys(need).length > 0) for (const [name, port] of Object.entries(takePorts(where, ports, need))) taken.set(name, port);
    const out = {};
    for (const name of names) out[name] = taken.get(name);
    return Object.freeze(out);
  };
}

module.exports = { requirePorts, takePorts, portsOnUse, portMissing, PORT_MISSING, HELD, callable, boundTo };
