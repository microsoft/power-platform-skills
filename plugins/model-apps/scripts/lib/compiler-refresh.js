'use strict';
// The Node binding of the explicit compiler refresh: its logic, and why it is a reviewed source change, is
// engine/features/pages/compiler-refresh.js. This file keeps the API it had: `deps.typescript` may be the compiler or a function that
// answers it, and when none is given the vendored compiler (lib/typescript-compiler.js) is loaded — lazily, only when a refresh is
// to be proposed.
const engine = require('../../engine/features/pages/compiler-refresh.js');

async function prepareCompilerRefresh(input = {}, deps = {}) {
  const given = deps.typescript;
  const typescript = given ? (typeof given === 'function' ? given : () => given) : () => require('./typescript-compiler.js').loadVendoredTypeScript();
  return engine.prepareCompilerRefresh(input, { ...deps, typescript });
}

module.exports = { prepareCompilerRefresh, readCompilerRefreshReceipt: engine.readCompilerRefreshReceipt, COMPILER_REFRESH_MARKER: engine.COMPILER_REFRESH_MARKER };
