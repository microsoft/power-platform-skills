'use strict';
// The Node adapter of the `languages` port (engine/ports/languages.js): host/dataverse-auth.js readOrgLanguageCode and
// readProvisionedLanguages, which hold the status gate and the all-or-nothing parse of each answer, sent on the request the host
// hands in.
//
// This file requires nothing, as node/maker-ports.js does: the host hands in `load`, its own `() => require('../host/dataverse-auth.js')`,
// so dataverse-auth's built-ins (sockets, child processes) are counted in the modules that already reach them, not in node/ports.js
// and every split state module that requires it (tests/architecture-baselines/import-graph.json, hardIoKinds). `load` is called at
// each read, not here, so a test that replaces a reader on that module object is seen.
//
// `request` is REQUIRED: the host chooses the socket. The readers fall back to dataverseRequest's built-in socket when they are given
// none (tests/architecture-baselines/builtin-socket.json), and this port must not reopen that default.
//
// The port never throws and never rejects (engine/ports/languages.js): the readers settle every failed REQUEST on null themselves,
// but `load` (a module that will not load) and a reader the host replaced can throw before any request is made. That is a read that
// could not be made like any other: null, and `failed(why)` told once, before the read settles. Only that synchronous throw is
// caught here; the reader's own promise is handed on untouched, as readOrgLanguageCode hands on orgLanguageCode's, so a read that
// works settles on the same promise turn it always did.
const whyOf = (e) => (e && typeof e.message === 'string' && e.message) || String(e);

function createNodeLanguages({ load, request } = {}) {
  if (typeof load !== 'function') throw new TypeError('createNodeLanguages: hand in the loader of host/dataverse-auth.js');
  if (typeof request !== 'function') throw new TypeError('createNodeLanguages: hand in the request the reads are sent on');
  return Object.freeze({
    orgLanguageCode: (envUrl, failed) => {
      try {
        return load().readOrgLanguageCode(envUrl, request, failed);
      } catch (e) {
        if (typeof failed === 'function') failed(whyOf(e));
        return Promise.resolve(null);
      }
    },
    provisionedLanguages: (envUrl) => {
      try {
        return load().readProvisionedLanguages(envUrl, request);
      } catch {
        return Promise.resolve(null);
      }
    },
  });
}

module.exports = { createNodeLanguages };
