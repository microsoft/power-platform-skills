'use strict';
// The Node binding of the app component limit: its logic is engine/features/app/app-component-scope.js, which reads no host API and
// takes what it needs as ports; this file hands it Node's, so every caller keeps the API it had. What the limit does, and why, is said
// there. Each port looks its Node API up when it runs, as the library code it replaces did:
//   hostBytes    a Buffer is Node's byte body (Buffer.isBuffer), and a copy the engine made of one goes on as a Buffer
//   url          Node's WHATWG URL, for the path of an address
//   sdkErrors    the bundle's SdkError, loaded from lib/maker-sdk.js when the first refusal is made, not when this loads
//   addressText  a URL is its `href` and anything else String() of it, the text Node's transport (lib/sdk-http-client.js) sends
//   uuid         node:crypto's randomUUID, taken from the module when each boundary is made and called with no receiver
const { hostBytesPort } = require('../host/node/ports/hostBytes.js');
const { createNodeUrl } = require('../host/node/url.js');
const { sdkErrorsOf } = require('../../engine/support/sdk-errors.js');
const engine = require('../../engine/features/app/app-component-scope.js');

const PORTS = Object.freeze({
  hostBytes: hostBytesPort(),
  url: createNodeUrl(),
  sdkErrors: sdkErrorsOf(() => require('./maker-sdk.js')),
  addressText: (address) => (address instanceof URL ? address.href : String(address)),
  uuid: () => {
    const { randomUUID } = require('node:crypto');
    return randomUUID();
  },
});

function makeAppComponentScope() {
  return engine.makeAppComponentScope(PORTS);
}

module.exports = { makeAppComponentScope };
