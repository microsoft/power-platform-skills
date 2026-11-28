'use strict';

// The standalone commands' ambient construction: each command makes its own send-once client from its OWN client factory and transport,
// handed in from the entry, as it always has, so a client factory or transport a test stubs at the entry is the one used
// (tests/standalone-command-setup.test.js). These entries select this route explicitly, by calling it, until an engine construction for
// standalone commands exists; nothing here can make a client from a factory of its own, because this module requires nothing.
const ambientPorts = Object.freeze({
  route: 'ambient',
  // `sendOnce` is the command's own rule for the one request a re-send would repeat (verify: the translation export; the connection
  // reference create: its configuration writes); `getToken`, when given, replaces the Azure CLI token, as the command's option does.
  standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce, getToken }) {
    return createAzHttpClient(env, { ...nodeTransport(env), sendOnce, ...(getToken ? { getToken } : {}) });
  },
});

module.exports = { ambientPorts };
