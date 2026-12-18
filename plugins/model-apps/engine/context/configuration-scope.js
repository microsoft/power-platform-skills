'use strict';
// The configuration write's send-once rule, as an explicit scope facet (see host/configuration-transport.js for why the
// rule exists). Inside a scope whose `configurationWrite` facet is true, every mutating request is sent once; reads keep
// their retry; with no such scope the answer is false and the request keeps the retry behaviour it always had.

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** The facet a caller puts on its scope: `scopedClient(client, CONFIGURATION_WRITE)`. */
const CONFIGURATION_WRITE = Object.freeze({ configurationWrite: true });

/** Is `scope` a configuration write scope? */
const inConfigurationScope = (scope) => !!(scope && scope.configurationWrite === true);

/**
 * The HTTP client's question for one request. `url` is not inspected: inside the scope the method alone decides, so a
 * write the SDK sends on a path this module never heard of is still covered.
 */
function configurationSendOnce(method, _url, scope) {
  if (!inConfigurationScope(scope)) return false;
  return MUTATING.has(String(method).toUpperCase());
}

module.exports = { CONFIGURATION_WRITE, inConfigurationScope, configurationSendOnce };
