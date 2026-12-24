'use strict';
// The TypeScript compiler from the text of its script, for a host that hands the compiler in as text. The plugin ships `typescript@5.8.3`'s `lib/typescript.js`
// minified as a plain SCRIPT (scripts/vendor/typescript/): evaluated, its top-level `var ts` is the namespace. Unpacking and checking that file needs a file
// system, brotli and a hash, which are the host's (scripts/host/typescript-compiler.js does it in Node); what is left - turning the checked text into the namespace and
// refusing anything that is not TypeScript of the expected version - is this, and it needs nothing but the language.
//
// The text is evaluated as the body of a function, so `var ts` is that function's local and is returned, and nothing is left on the global object. A host that
// wants the compiler's frames named in a stack trace (Node: `vm.runInThisContext` with a filename) passes its own `evaluate`; the default is the Function
// constructor, which every JavaScript engine has unless the embedder forbids code generation from strings - in which case this throws, and the page is not checked.

/**
 * @param {string} code the compiler's script text, already checked against its provenance by the host
 * @param {{ version?: string, evaluate?: (wrapped: string) => Function }} [options] `version`: the exact version the namespace must report;
 *   `evaluate`: turns the wrapped source `(function () { ...; return ts; })` into that function
 * @returns {object} the TypeScript namespace
 */
function typescriptFromScript(code, { version, evaluate = defaultEvaluate } = {}) {
  if (typeof code !== 'string' || !code) throw new Error('The TypeScript compiler script is empty.');
  const ts = evaluate(`(function () {\n${code}\n;return ts;\n})`)();
  if (!ts || (version !== undefined && ts.version !== version) || typeof ts.transpileModule !== 'function') {
    throw new Error(`The vendored TypeScript compiler did not load as typescript ${version}.`);
  }
  return ts;
}

function defaultEvaluate(wrapped) {
  // `return (function () {...})` - the Function body yields the inner function, which the caller then calls.
  // eslint-disable-next-line no-new-func
  return Function(`return ${wrapped}`)();
}

module.exports = { typescriptFromScript };
