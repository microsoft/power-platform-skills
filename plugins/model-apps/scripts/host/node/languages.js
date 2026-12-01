'use strict';
// The Node adapter of the `languages` port (engine/ports/languages.js): lib/dataverse-auth.js readOrgLanguageCode and
// readProvisionedLanguages, which hold the status gate and the all-or-nothing parse of each answer, sent on the request the host
// hands in.
//
// This file requires nothing, as node/maker-ports.js does: the host hands in `load`, its own `() => require('../lib/dataverse-auth.js')`,
// so dataverse-auth's built-ins (sockets, child processes) are counted in the modules that already reach them, not in node/ports.js
// and every split state module that requires it (tests/architecture-baselines/import-graph.json, hardIoKinds). `load` is called at
// each read, not here, so a test that replaces a reader on that module object is seen.
//
// `request` is REQUIRED: the host chooses the socket. The readers fall back to dataverseRequest's built-in socket when they are given
// none (tests/architecture-baselines/builtin-socket.json), and this port must not reopen that default.
function createNodeLanguages({ load, request } = {}) {
  if (typeof load !== 'function') throw new TypeError('createNodeLanguages: hand in the loader of lib/dataverse-auth.js');
  if (typeof request !== 'function') throw new TypeError('createNodeLanguages: hand in the request the reads are sent on');
  return Object.freeze({
    orgLanguageCode: (envUrl, failed) => load().readOrgLanguageCode(envUrl, request, failed),
    provisionedLanguages: (envUrl) => load().readProvisionedLanguages(envUrl, request),
  });
}

module.exports = { createNodeLanguages };
