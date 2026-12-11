'use strict';
// The Node binding of preparing a page without deploying it (engine/features/pages/prepare-genpage.js, where what it checks and hashes and why is written). It
// hands the engine the two things this process reads: its structure gate (host/page-structure.js pageStructure, bound to this process's page views),
// taken once when this module loads, and its loader of the vendored compiler (host/typescript-compiler.js), required only when a call hands in no
// compiler — as it was, so a caller with its own compiler (and its own hash) never reaches the file system, and this module still loads where there is none.
// The call surface is the one the module had: prepareGenpage(input, deps?) and PREPARE_VERSION.
const { pageStructure } = require('./page-structure.js');
const { createPrepareGenpage, PREPARE_VERSION } = require('../../engine/features/pages/prepare-genpage.js');

const { prepareGenpage } = createPrepareGenpage({
  pageStructure,
  loadVendoredTypeScript: () => require('./typescript-compiler.js').loadVendoredTypeScript(),
});

module.exports = { prepareGenpage, PREPARE_VERSION };
