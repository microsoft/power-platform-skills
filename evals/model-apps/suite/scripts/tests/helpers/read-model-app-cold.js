'use strict';
// Run as a script (download-read-model-app.test.js): readModelApp in a process of its own, with every way it could reach the host
// trapped BEFORE the download is loaded — every function of node's fs and fs.promises, and reading process.env, .stderr, .stdout,
// .argv and .cwd. Nothing the process loaded before (the download's own modules, typescript-views' read of its environment flag) is
// counted: only what readModelApp does while it runs. The page it downloads makes the lexer guess (an object literal divided by a
// number, read as a regex), so its reverse resolution asks for the parser — which, cold, the vendored loader would read from disk.
// `node read-model-app-cold.js [no-parser|lazy-parser] [engine]` prints one line of JSON: { violations, parserCalls, ensureCalls, ok, code, error,
// warnings, pageFiles }. `lazy-parser` hands in a parser that is not there until `ensureParser` loads it, as a host that loads it late.
const fs = require('node:fs');
const path = require('node:path');

const violations = [];
let armed = false;
const record = (what) => {
  if (armed) violations.push(what);
};
// Capitalised members are classes (Stats, Dirent, ReadStream…), not calls. A guarded call records itself and throws: a process with no
// disk has nothing to answer it with.
const guard = (owner, label) => {
  for (const name of Object.keys(owner)) {
    if (typeof owner[name] !== 'function' || /^[A-Z]/.test(name)) continue;
    const real = owner[name];
    owner[name] = function guarded(...args) {
      if (!armed) return real.apply(this, args);
      record(`${label}.${name}(${typeof args[0] === 'string' ? path.basename(args[0]) : ''})`);
      throw new Error(`${label}.${name} was called`);
    };
  }
};
guard(fs, 'fs');
guard(fs.promises, 'fs.promises');
const realStdoutWrite = process.stdout.write.bind(process.stdout);
for (const name of ['env', 'stderr', 'stdout', 'argv', 'cwd']) {
  const own = Object.getOwnPropertyDescriptor(process, name);
  if (!own || !own.configurable) throw new Error(`process.${name} cannot be trapped here`);
  const read = own.get ? () => own.get.call(process) : () => own.value;
  Object.defineProperty(process, name, { configurable: true, enumerable: own.enumerable, get() { record(`process.${name}`); return read(); } });
}

const HELD_OUT = 'HELD-OUT-FOLDER'; // as download-read-model-app.test.js names it
const withoutParser = process.argv.includes('no-parser');
const lazyParser = process.argv.includes('lazy-parser');
const fromEngine = process.argv.includes('engine');
const PLUGIN = '../../../../../../plugins/model-apps';
// Only now is the download loaded, so whatever it reads lazily while it runs is seen. `engine` takes readModelApp from the engine's own
// export, as an engine caller with no command line acquires it.
const { readModelApp, priorSpecReaders, nodeReadServices } = fromEngine
  ? { readModelApp: require(`${PLUGIN}/engine/read/model-app.js`).readModelApp, ...require(`${PLUGIN}/engine/read/prior-spec.js`), ...require(`${PLUGIN}/scripts/host/download-read.js`) }
  : require(`${PLUGIN}/scripts/download-model-app.js`);
const { pagesApp, SWAP_A, SWAP_B } = require('./page-swap.js');
const { fakeGenpage } = require('./fake-genpage.js');
const { loadVendoredTypeScript, VENDOR_DIR } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
// The compiler this "host" hands in, loaded through the loader's test seam (another spelling of the vendor folder is never cached), so
// the loader's own cache stays empty: a download that loaded the vendored compiler itself would have to read it from disk.
const ts = loadVendoredTypeScript({ dir: VENDOR_DIR + path.sep });

const AMBIGUOUS = `const count = {valueOf(){return 12;}}/2; const half = count / 2;\nexport default () => { navigateTo({pageType:"generative", pageId:"${SWAP_B}"}); return half; };\n`;

(async () => {
  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const genpage = fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: AMBIGUOUS }, { pageId: SWAP_B, name: 'Beta' }] });
  let parserCalls = 0;
  let ensureCalls = 0;
  let loaded = !lazyParser;
  const parser = () => {
    if (!loaded) throw Object.assign(new Error('the parser is not loaded yet'), { code: 'PAGE_PARSER_UNAVAILABLE' });
    parserCalls += 1;
    return ts;
  };
  const ensureParser = async () => {
    ensureCalls += 1;
    loaded = true;
    return true;
  };
  // Composed before the watch is armed, as the command line composes it before it reads: what is counted is the read, not its host.
  const services = nodeReadServices();
  let result;
  let thrown = null;
  armed = true;
  try {
    result = await readModelApp(sdk, { genpage, outDir: HELD_OUT, appId, appUnique }, { prior: priorSpecReaders('{ "app": '), services, ...(withoutParser ? {} : { parser }), ...(lazyParser ? { ensureParser } : {}) });
  } catch (error) {
    thrown = String((error && error.message) || error);
  } finally {
    armed = false;
  }
  realStdoutWrite(`${JSON.stringify({
    violations, parserCalls, ensureCalls, thrown,
    ok: result && result.ok, code: result && result.code, error: result && result.error,
    warnings: result && result.warnings, pageFiles: result && result.pageFiles,
  })}\n`);
})();
