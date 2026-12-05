'use strict';
// The `languages` key: the organization's base and provisioned languages (node/languages.js createNodeLanguages over the caller's
// `languageReads: { load, request }`). The factory (scripts/host/node/ports.js) composes it only when the caller hands those in,
// because the reads need a socket the factory does not choose, and host/dataverse-auth.js comes in through the caller's `load` so its
// built-ins are not counted here. A `load` or `request` that is not a function is refused when the port is made (languages.js).
const { createNodeLanguages } = require('../languages.js');

function languagesPort({ languageReads } = {}) {
  return createNodeLanguages(languageReads);
}

module.exports = { languagesPort };
