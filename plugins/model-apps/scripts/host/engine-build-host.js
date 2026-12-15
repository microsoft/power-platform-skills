'use strict';

// The engine build host: the identity build-model-app.js selects when a build runs on its write root (`host` in runBuildCommand).
// `make` builds the production root over the six production parts (host/build-root.js createBuildHost over
// host/engine-build-parts.js engineBuildParts), once per invocation. Both modules are required inside `make`, so loading this identity
// (which the command does only when the engine route is selected) loads nothing of the root.
const { types: { isProxy } } = require('node:util');

const refused = (why) => Object.assign(new Error(`the build was not run: ${why}.`), { code: 'build-host-refused' });

// The parts need the environment as they are made, before the root admits its input; this is the host's only look at the input, and
// everything else is the root's to admit (route, apply, preview, roles, bootstrap, the Dataverse origin). It is taken from the own
// data descriptor of `env`, never `input.env`: no getter, Proxy trap or string coercion runs, and a slot that is non-writable and
// non-configurable (engine/build/host-select.js engineInput freezes it) holds the same string when the root's write parts read it again.
// Util's isProxy answers without invoking any trap.
function environmentOf(input) {
  if (input === null || typeof input !== 'object' || isProxy(input)) throw refused('the engine build host was handed no engine input');
  const slot = Object.getOwnPropertyDescriptor(input, 'env');
  if (!slot || !('value' in slot) || slot.writable || slot.configurable) throw refused('the engine input does not hold its environment as a fixed value');
  const env = slot.value;
  if (typeof env !== 'string' || env.trim() === '') throw refused('the engine input names no environment');
  return env;
}

// One argument only: anything handed beside the input (a socket, a part, a factory) is refused unread, so nothing a caller passes can
// redirect where the root sends.
const engineBuildHost = Object.freeze({
  async make(...args) {
    if (args.length !== 1) throw refused('the engine build host takes the engine input alone');
    const [input] = args;
    const env = environmentOf(input);
    const { engineBuildParts } = require('./engine-build-parts.js');
    const { createBuildHost, COMMAND_CONSTRUCTION } = require('./build-root.js');
    // The command's construction: the root binds the command's workspaces as it is made, before the command opens its journal.
    return createBuildHost(engineBuildParts(env), COMMAND_CONSTRUCTION).make(input);
  },
});

module.exports = { engineBuildHost };
