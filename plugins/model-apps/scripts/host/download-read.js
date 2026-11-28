'use strict';
// What the command-line download hands its read (download-model-app.js readModelApp), composed here, at the host, so the read takes
// nothing from the process:
//   nodeReadServices  its `services`: Node's WHATWG URL parser behind the engine's url port, read through engine/services.js exactly
//                     as createEngine reads it (engine-node-core.js), so the read judges a URL on the same checked facts the engine's own
//                     operations are given. A new frozen object per call: it holds no state, and the read takes `parseUrl` from it once.
//   loadPageParser    its `parser`: the vendored TypeScript compiler, loaded (and its provenance checked) the first time a page needs it. With the
//                     lexer-alone switch off (lib/typescript-views.js setParserCheck, MODEL_APPS_LEXER_ALONE) it has no parser to give, and the page
//                     is read as the lexer reads it, as every other reader in this process reads it then: a loader that fails gives no views, and
//                     the lexer's guesses stand (engine/features/pages/typescript-views.js parseViews).
const { readServices } = require('../../engine/services.js');
const { createNodeUrl } = require('./node/url.js');
const { loadVendoredParser, parserCheckEnabled } = require('../lib/typescript-views.js');

function nodeReadServices() {
  return Object.freeze({ parseUrl: readServices({ url: createNodeUrl() }).facts.parseUrl });
}

function loadPageParser() {
  if (!parserCheckEnabled()) throw Object.assign(new Error('the page parser is turned off in this process (the lexer alone)'), { code: 'PAGE_PARSER_OFF' });
  return loadVendoredParser();
}

module.exports = { nodeReadServices, loadPageParser };
