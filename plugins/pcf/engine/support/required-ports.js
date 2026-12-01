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

module.exports = { requirePorts, PORT_MISSING };
