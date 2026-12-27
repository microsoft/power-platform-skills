'use strict';

// The read session of a standalone command (verify-model-app.js, and create-connection-reference.js for its one client): the one
// HTTP client the command's SDK and readers share, over the Node socket, with the command's own Azure CLI token source unless the
// caller hands its own `getToken` (the one-process dispatcher's run tokens).
//
// WHY the factories are handed in rather than required here: each entry already holds its client factory and transport, and a test
// stubs exactly those at the entry (tests/standalone-command-setup.test.js). Requiring nothing keeps that stub the one used, and keeps
// this module out of every other module's load.
//
// `sendOnce` is the command's own rule for the one request a re-send would repeat (verify: the translation export, a long action;
// the connection reference: its configuration writes, where a lost answer could otherwise make a second row).
function standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce, getToken, beginSignIn }) {
  return createAzHttpClient(env, { ...nodeTransport(env), sendOnce, ...(getToken ? { getToken } : {}) }, ...(beginSignIn ? [{ beginSignIn }] : []));
}

module.exports = { standaloneClient };
