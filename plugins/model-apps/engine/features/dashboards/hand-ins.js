'use strict';
// The hand-ins of a dashboard factory, read ONCE when the factory is called and checked by the shared port check
// (engine/support/required-ports.js), so a host that composes it wrongly is refused by name (PORT_MISSING) before anything is read
// or sent, and a port set backed by getters cannot hand a create one function and its publish or activation another.
//
// It differs from takePorts in one way only. A function taken off a hand-in named in `bare` is kept as it is, never bound: before the
// fold the library called these as plain imports (`runManagedFeature({ … })`, `unsentCopyMessage(key, …)`), so the engine calls them
// bare too, `this` undefined, as `(0, env.recovery.unsentCopyMessage)(key, …)`. Every other port (I/O the module once did itself,
// such as `makerSdk.load`) is bound to its port, exactly as takePorts binds it. A bound or unbound function adds no stack frame, so
// the recorded provenance of a send is the same either way.
const { requirePorts } = require('../../support/required-ports.js');

// Function.prototype.bind read off a function literal, as required-ports.js reads it: a hosted realm has no global `Function`.
const bind = (() => {}).bind;

function read(get) {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/**
 * @param {string} where - the factory, for the refusal
 * @param {object} ports - what the host handed in, by name
 * @param {Record<string, string[]|null>} spec - each port's methods, or null for a port that is itself a function
 * @param {string[]} [bare] - the ports whose functions are kept unbound
 * @returns {Readonly<Record<string, Function|object>>}
 * @throws {TypeError & { code: 'PORT_MISSING', ports: string[] }}
 */
function takeHandIns(where, ports, spec, bare = []) {
  const taken = {};
  for (const [name, methods] of Object.entries(spec)) {
    const port = ports === null || ports === undefined ? undefined : read(() => ports[name]);
    const loose = bare.includes(name);
    if (methods === null) {
      taken[name] = typeof port === 'function' && !loose ? bind.call(port, ports) : port;
      continue;
    }
    if (port === null || (typeof port !== 'object' && typeof port !== 'function')) {
      taken[name] = port;
      continue;
    }
    const own = {};
    for (const method of methods) {
      const fn = read(() => port[method]);
      own[method] = typeof fn === 'function' && !loose ? bind.call(fn, port) : fn;
    }
    taken[name] = Object.freeze(own);
  }
  // The refusal is the shared one, checked over the values read above (plain data, read again without effect).
  requirePorts(where, taken, spec);
  return Object.freeze(taken);
}

module.exports = { takeHandIns };
