'use strict';
// The hand-ins of a dashboard factory, read ONCE when the factory is called and checked by the shared port check
// (engine/support/required-ports.js takePorts), so a host that composes it wrongly is refused by name (PORT_MISSING) before anything is
// read or sent, and a port set backed by getters cannot hand a create one function and its publish or activation another.
//
// Why this is not takePorts alone: takePorts binds every function it takes to its port, and a few hand-ins must be kept as they are.
// Before the fold the library called them as plain imports (`runManagedFeature({ ... })`, `unsentCopyMessage(key, ...)`), so the engine calls
// them bare too, `this` undefined, as `(0, env.recovery.unsentCopyMessage)(key, ...)`; a bound one would run with the port as `this`.
// takePorts cannot express "take this one unbound", so the ports named in `bare` are read through a facade that remembers the very value
// each read answered, and takePorts runs over that facade: the check, its order, the reads (each port and each method once) and the
// refusal are takePorts' own, word for word. Its answer is then kept, except that a `bare` port's functions are the remembered, unbound
// ones, and a function port (spec null) is bound to the caller's port set rather than to the facade. With no `bare` port this IS takePorts.
// A `bare` port must be a top-level name (no dotted group): none of the dashboard factories needs one.
const { takePorts } = require('../../support/required-ports.js');

// Function.prototype.bind read off a function literal, as required-ports.js reads it: a hosted realm has no global `Function`.
const bind = (() => {}).bind;

function read(get) {
  try {
    return { value: get() };
  } catch {
    return { value: undefined };
  }
}

/**
 * @param {string} where - the factory, for the refusal
 * @param {object} ports - what the host handed in, by name
 * @param {Record<string, string[]|null>} spec - each port's methods, or null for a port that is itself a function
 * @param {string[]} [bare] - top-level ports whose functions are kept unbound
 * @returns {Readonly<Record<string, Function|object>>}
 * @throws {TypeError & { code: 'PORT_MISSING', ports: string[] }}
 */
function takeHandIns(where, ports, spec, bare = []) {
  if (bare.length === 0) return takePorts(where, ports, spec);
  if (ports === null || ports === undefined) return takePorts(where, ports, spec);
  const heads = [...new Set(Object.keys(spec).map((name) => name.split('.')[0]))];
  const raw = new Map();
  const facade = {};
  for (const head of heads) {
    let memo = null;
    const methods = Object.prototype.hasOwnProperty.call(spec, head) ? spec[head] : undefined;
    const loose = bare.includes(head);
    Object.defineProperty(facade, head, {
      enumerable: true,
      get() {
        if (memo) return memo.value;
        const port = read(() => ports[head]).value;
        raw.set(head, port);
        // A bare port with methods is answered as an object of its methods, each read once (a throwing read is absent, as in
        // takePorts); a null or primitive port is answered as itself, so takePorts refuses it as it refuses the caller's own.
        if (loose && Array.isArray(methods) && methods.length > 0 && port !== null && (typeof port === 'object' || typeof port === 'function')) {
          const own = {};
          const view = {};
          for (const method of methods) {
            let got = null;
            Object.defineProperty(view, method, { get() { if (!got) { got = read(() => port[method]); own[method] = got.value; } return got.value; } });
          }
          raw.set(head, own);
          memo = { value: view };
        } else {
          memo = { value: port };
        }
        return memo.value;
      },
    });
  }
  const taken = takePorts(where, facade, spec);
  const out = {};
  for (const [name, value] of Object.entries(taken)) {
    const methods = spec[name];
    if (bare.includes(name)) out[name] = Array.isArray(methods) && methods.length > 0 ? Object.freeze({ ...raw.get(name) }) : raw.get(name);
    else if (methods === null) out[name] = bind.call(raw.get(name), ports);
    else out[name] = value;
  }
  return Object.freeze(out);
}

module.exports = { takeHandIns };
