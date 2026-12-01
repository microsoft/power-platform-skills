'use strict';
// The entry check of a module that takes its I/O as ports: every port it may touch is named, and refused when absent, BEFORE the
// module does anything. Without it a missing port is met halfway through a run — after a token was fetched, a folder made or a
// preflight spawned — and a `try` written for the port's own failures reads the TypeError as one of them: a folder listing that
// answers nothing, a lock wait that is never asked, a temp folder left behind by a run that reports success. A host that composes
// the module wrongly must fail at once, by name, with nothing done.
//
//   requirePorts('withThrowawaySdk', { scratch, loadMakerSdk }, { scratch: ['make', 'remove'], loadMakerSdk: null });
//
// `spec` maps each port's name to the methods it must have (`['make', 'remove']`), or to null for a port that is itself a function.
// A port with no methods (`[]`, e.g. an environment read by key) must be a plain object: a function or an array has keys, but not the
// ones the module will read, and would read as an empty environment rather than as a missing one.
// Each port and each method is read once; a read that throws (a getter, a revoked Proxy) counts as absent. No method is called.
// The refusal is a TypeError (a caller's mistake, as engine/transport/http-client.js refuses an incomplete host) whose `code` is
// 'PORT_MISSING' — the code engine/ports/shape.js gives a required property that is absent — and whose `ports` lists what is missing,
// e.g. ['scratch.remove', 'loadMakerSdk'], in the order of `spec`.

const PORT_MISSING = 'PORT_MISSING';

function read(get) {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/**
 * @param {string} where - the function or factory that checks, for the message
 * @param {object} ports - what the caller handed in, by port name
 * @param {Record<string, string[]|null>} spec
 * @throws {TypeError & { code: 'PORT_MISSING', ports: string[] }}
 */
function requirePorts(where, ports, spec) {
  const missing = [];
  for (const [name, methods] of Object.entries(spec)) {
    const port = ports === null || ports === undefined ? undefined : read(() => ports[name]);
    if (methods === null) {
      if (typeof port !== 'function') missing.push(name);
      continue;
    }
    const wrongShape = methods.length === 0 ? typeof port !== 'object' || Array.isArray(port) : typeof port !== 'object' && typeof port !== 'function';
    if (port === null || wrongShape) {
      missing.push(...(methods.length ? methods.map((m) => `${name}.${m}`) : [name]));
      continue;
    }
    for (const method of methods) if (typeof read(() => port[method]) !== 'function') missing.push(`${name}.${method}`);
  }
  if (missing.length > 0) {
    throw Object.assign(new TypeError(`${where}: the host must supply ${missing.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(missing) });
  }
}

// One read of a port as a factory keeps it: a port named with methods becomes a frozen object of those methods, each read once and
// bound to the port it was read from (a call sees the `this` it saw before); any other port is kept as it was read.
function takePort(ports, name, methods) {
  const port = ports === null || ports === undefined ? undefined : read(() => ports[name]);
  if (methods === null || methods.length === 0 || port === null || (typeof port !== 'object' && typeof port !== 'function')) return port;
  const kept = {};
  for (const method of methods) {
    const fn = read(() => port[method]);
    kept[method] = typeof fn === 'function' ? fn.bind(port) : fn;
  }
  return Object.freeze(kept);
}

/**
 * requirePorts, for a factory that keeps its ports: every port in `spec` and every method it names is read ONCE, here, before any I/O,
 * into a frozen object this function owns, and that object is what is checked and answered. A port backed by a getter, or one that
 * changes after it was handed in, then cannot make the factory fail halfway through a run, nor make a cleanup in a `catch` or
 * `finally` meet a different method from the one checked. `optional` names ports kept only when every method it names is a function
 * (a faster host hash, say); one that is not is left out, as if it had not been given.
 * @param {string} where
 * @param {object} ports
 * @param {Record<string, string[]|null>} spec
 * @param {Record<string, string[]>} [optional]
 * @returns {Readonly<Record<string, any>>}
 */
function takePorts(where, ports, spec, optional = {}) {
  const own = {};
  for (const [name, methods] of Object.entries(spec)) own[name] = takePort(ports, name, methods);
  const extra = {};
  for (const [name, methods] of Object.entries(optional)) {
    const port = takePort(ports, name, methods);
    if (port && methods.every((m) => typeof port[m] === 'function')) extra[name] = port;
  }
  requirePorts(where, own, spec);
  return Object.freeze({ ...own, ...extra });
}

module.exports = { requirePorts, takePorts, PORT_MISSING };
