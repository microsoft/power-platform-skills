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

// A profile is registered under the name it gives itself, or the engine does not load. Every refusal, describe() and the safe
// projection name the profile by its own `name`, and the hosted boundary is the file registered as `hosting`: a file put in the
// wrong slot (a copy of `local`, with its writes on, saved as hosting.json) must stop the engine rather than run as that boundary.
function registered(profiles) {
  for (const [key, profile] of Object.entries(profiles)) {
    const name = profile !== null && typeof profile === 'object' ? profile.name : undefined;
    if (name !== key) throw new Error(`engine/profiles/${key}.json names itself ${JSON.stringify(name)}; a profile is registered under its own name, so the engine does not load`);
  }
  return profiles;
}

module.exports = deepFreeze(registered({
  local: require('./local.json'),
  hosting: require('./hosting.json'),
}));
