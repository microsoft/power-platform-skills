'use strict';
// A port set whose every port, nested port and method is a getter that counts its reads and answers the real value on its FIRST read
// only; every later read answers undefined. An engine entry that takes its ports once (engine/support/required-ports.js takePorts)
// runs over it exactly as over the plain set, every count 1; one that checks a port and reads it again later meets undefined part-way
// through a run: after I/O started, or in a cleanup that would then be skipped.
//
//   const { ports, reads } = flippingPorts({ scratch: { make, remove }, loadMakerSdk });
//   createPushPreview(ports) …                     reads: Map { 'scratch' => 1, 'scratch.make' => 1, … }
function flippingPorts(given) {
  const reads = new Map();
  const wrap = (value, path) => {
    if (value === null || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value)) {
      const at = path ? `${path}.${key}` : key;
      let first = true;
      Object.defineProperty(out, key, {
        enumerable: true,
        get() {
          reads.set(at, (reads.get(at) || 0) + 1);
          if (!first) return undefined;
          first = false;
          return wrap(value[key], at);
        },
      });
    }
    return out;
  };
  return { ports: wrap(given, ''), reads };
}

// The paths read more than once, for an assertion that names them.
const readAgain = (reads) => [...reads].filter(([, n]) => n !== 1).map(([at, n]) => `${at} ×${n}`);

module.exports = { flippingPorts, readAgain };
