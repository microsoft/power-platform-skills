'use strict';
// The Node host module of the explicit compiler refresh: its logic, and why it is a reviewed source change, is
// engine/features/pages/compiler-refresh.js. This file keeps the API it had: `deps.typescript` may be the compiler or a function that
// answers it, and when none is given the vendored compiler (lib/typescript-compiler.js) is loaded — lazily, only when a refresh is
// to be proposed.
const engine = require('../../engine/features/pages/compiler-refresh.js');

async function prepareCompilerRefresh(input = {}, deps = {}) {
  // `null` (or any non-object) hands in no ports: the engine then refuses the missing page backend by name, as it does for `{}`.
  const given = deps !== null && typeof deps === 'object' ? deps : {};
  const compiler = given.typescript;
  const typescript = compiler ? (typeof compiler === 'function' ? compiler : () => compiler) : () => require('../lib/typescript-compiler.js').loadVendoredTypeScript();
  return engine.prepareCompilerRefresh(input, { ...given, typescript });
}

module.exports = { prepareCompilerRefresh, readCompilerRefreshReceipt: engine.readCompilerRefreshReceipt, COMPILER_REFRESH_MARKER: engine.COMPILER_REFRESH_MARKER };
