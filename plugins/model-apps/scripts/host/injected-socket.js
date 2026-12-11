'use strict';
// The socket the teardown's engine route sends over, taken once: the process socket the command line hands it (scripts/teardown-model-app.js
// main, host/node-transport.js processSocket), or one a test injects in place of the network (runOnEngine), both taken by
// host/teardown-apply.js openTeardownApply. Its own module, so a test that replaces either of those modules never replaces the check
// that keeps a request off a network it was not handed.

const nodeHttps = require('node:https');

/**
 * The socket a host of the engine route is given, taken once: its own `agents` holding its own https.Agent, and its own
 * `lookup` and `cancel` when it has them, each read once into a frozen object of this module's. Anything less is refused, so a
 * request can never fall through to Node's default agent — the real network — implicitly: Node's adapter sends on the global
 * agent when its `agents` has no https one (host/node/http.js nodeHttpPort). Nothing on a prototype is read. The command line
 * names Node's global agent itself (host/node-transport.js processSocket) and is taken by the same checks: the global agent is
 * not special here.
 * @param {unknown} host
 * @returns {Readonly<{ agents: Readonly<{ https: import('node:https').Agent }>, lookup?: Function, cancel?: object }>}
 */
function takeSocket(host) {
  const own = (object, key) => object !== null && typeof object === 'object' && Object.hasOwn(object, key);
  const refused = () => new TypeError('teardown: the engine route runs only over a socket handed to it (host.agents.https, an https.Agent)');
  if (!own(host, 'agents')) throw refused();
  const agents = host.agents;
  if (!own(agents, 'https')) throw refused();
  const https = agents.https;
  if (!(https instanceof nodeHttps.Agent)) throw refused();
  const lookup = own(host, 'lookup') ? host.lookup : undefined;
  const cancel = own(host, 'cancel') ? host.cancel : undefined;
  return Object.freeze({ agents: Object.freeze({ https }), ...(lookup ? { lookup } : {}), ...(cancel ? { cancel } : {}) });
}

module.exports = { takeSocket };
