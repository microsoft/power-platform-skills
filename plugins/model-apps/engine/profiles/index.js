'use strict';
// The mode profiles shipped with the engine, by name. Static requires, so a bundler for a non-Node host includes them.
//
// Exactly two. A profile names an execution and state-trust boundary — the command line's trusted process with a disk (`local`),
// or a sandboxed engine inside a multi-tenant service (`hosting`) — never a product door or a caller persona. Two doors into one
// boundary offer the same functionality; what differs between them (a grant, a confirmation the door collected) is supplied by
// the host per call, not by a profile.
//
// Frozen all the way down: createEngine takes a profile by name, so these objects are the only profiles an engine can run
// under, and a caller that reads one must not be able to change what every later engine enforces.
const deepFreeze = (value) => {
  for (const child of Object.values(value)) if (child && typeof child === 'object') deepFreeze(child);
  return Object.freeze(value);
};

module.exports = deepFreeze({
  local: require('./local.json'),
  hosting: require('./hosting.json'),
});
