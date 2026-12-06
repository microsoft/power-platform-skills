'use strict';
// Which of the plugin's code can obtain an access token — for the pin that a file writer which does not clean what it writes obtains
// none (output-token-writers.test.js).
//
// A token is read only where the Azure CLI is asked for one (`az account get-access-token`; output-token-writers.test.js pins that list).
// Those modules are the token SOURCES, and they are found by that scan, not listed by hand. Every export of a source counts as one that
// obtains a token — reads one, hands one back, or is a factory or a client that will read one — unless OBTAINS_NONE lists it with why.
// So a new token getter or factory added to a source is covered the moment it is exported, with nothing to remember.
//
// `tokenReach(file)` follows the file's static requires through the plugin's own code. A module that is not a source is read in turn,
// whatever the file takes from it, so a new module that wraps a source (host/engine-node-host.js createNodeEngine over
// host/node/engine-node-tokens.js createAzTokenSource) is seen through rather than trusted by name. What it reports:
//   - a name taken from a source that OBTAINS_NONE does not list;
//   - a source taken whole (`const auth = require('./dataverse-auth.js')`), or with a rest pattern: what is then called cannot be told;
//   - a require whose path is not a string literal, and an `import`: where they lead is not followed.
// It reads code only (helpers/production-scripts.js withoutComments), and stops at what is not plugin code: a package, a Node built-in,
// a JSON file, and the vendored SDK bundle — which reads no token of its own: its host hands it a `getToken` (host/sdk-http-client.js).
const fs = require('node:fs');
const path = require('node:path');
const { productionScripts, scriptLabel, withoutComments, SCRIPTS_DIR } = require('./production-scripts.js');
// The suite's own files (its runner) reach the product through the '#model-apps/*' alias of the repository's package.json, which is
// followed like a relative require: require('#model-apps/scripts/host/output-redaction.js') is that file of the plugin.
const { specifierPath } = require('./plugin-root.js');

// The one shape of a token read: the arguments of `az account get-access-token`, as both readers spell them.
const AZ_TOKEN_READ = /account['"],\s*['"]get-access-token/;

// The exports of a source that obtain no token, and why. Only what code that must obtain none takes from a source needs a line here.
const OBTAINS_NONE = {
  'host/dataverse-auth.js': {
    parseArgs: 'splits the command line into flags',
    validateFlags: 'compares the flags given with the ones a script knows',
    readJsonArg: 'reads a JSON value, or the file the person named',
    emitResult: 'prints a result, through the output guard',
  },
};

const VENDOR_DIR = path.join(SCRIPTS_DIR, 'vendor');

/** The token sources, as files: every module of the plugin's code that asks the Azure CLI for a token. */
function tokenSources() {
  return productionScripts().filter((file) => withoutComments(fs.readFileSync(file, 'utf8')).search(AZ_TOKEN_READ) !== -1);
}

/** Per source label, the names of its exports that count as obtaining a token: every one OBTAINS_NONE does not list. */
function obtainingExports() {
  const out = {};
  for (const file of tokenSources()) {
    const none = OBTAINS_NONE[scriptLabel(file)] || {};
    out[scriptLabel(file)] = Object.keys(require(file)).filter((name) => !Object.hasOwn(none, name)).sort();
  }
  return out;
}

// `require('<literal>')` (group 2), or `require(<anything else>)` (group 3). `require.resolve(…)` is not a require of a module.
const REQUIRE = /\brequire\s*\(\s*(?:(['"])([^'"\r\n]+)\1\s*\)|([^)]*)\))/g;
const IMPORT = /\bimport\s*\(|^\s*import\b/m;

// The names a require site takes, from the code around it — or null when they cannot be told:
//   const { a, b: c } = require('./x.js');   → ['a', 'b']
//   require('./x.js').a                       → ['a']
//   const x = require('./x.js');  /  { a, ...rest } = require(…)  → null
function namesTaken(code, match) {
  const after = code.slice(match.index + match[0].length).match(/^\s*\.\s*([A-Za-z_$][\w$]*)/);
  if (after) return [after[1]];
  const destructured = code.slice(0, match.index).match(/\{([^{}]*)\}\s*=\s*$/);
  if (!destructured || destructured[1].includes('...')) return null;
  return destructured[1].split(',').map((part) => part.split(':')[0].trim()).filter(Boolean);
}

/**
 * Every place on the static require paths from `file` where a token could be obtained, or where the path cannot be followed.
 * @param {string} file an absolute path (a production script, or a file a test planted that requires one by absolute path)
 * @returns {string[]} one line per finding, `<module>: <what>`; empty when none
 */
function tokenReach(file) {
  const sources = new Set(tokenSources());
  const pluginRoot = path.dirname(SCRIPTS_DIR) + path.sep;
  // A planted file (a test's, in its own temporary folder) is named by its file name.
  const label = (f) => (f.startsWith(pluginRoot) ? scriptLabel(f) : path.basename(f));
  const findings = [];
  const seen = new Set();
  const queue = [path.resolve(file)];
  while (queue.length) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    const code = withoutComments(fs.readFileSync(current, 'utf8'));
    const at = label(current);
    if (IMPORT.test(code)) findings.push(`${at}: an import, which is not followed`);
    for (const match of code.matchAll(REQUIRE)) {
      if (match[2] === undefined) {
        findings.push(`${at}: ${match[0]} is not a literal path, so where it leads is not followed`);
        continue;
      }
      if (!match[2].startsWith('.') && !path.isAbsolute(match[2]) && !match[2].startsWith('#model-apps/')) continue;
      let target;
      try {
        target = require.resolve(path.isAbsolute(match[2]) ? match[2] : specifierPath(current, match[2]));
      } catch {
        findings.push(`${at}: ${match[0]} cannot be resolved`);
        continue;
      }
      if (sources.has(target)) {
        const source = scriptLabel(target);
        const names = namesTaken(code, match);
        if (!names) {
          findings.push(`${at}: takes ${source} whole, so what it calls cannot be told`);
          continue;
        }
        const none = OBTAINS_NONE[source] || {};
        for (const name of names) if (!Object.hasOwn(none, name)) findings.push(`${at}: takes ${name} from ${source}, which obtains a token`);
        continue;
      }
      if (target.startsWith(VENDOR_DIR + path.sep) || !/\.(?:c|m)?js$/.test(target)) continue;
      queue.push(target);
    }
  }
  return findings;
}

module.exports = { AZ_TOKEN_READ, OBTAINS_NONE, tokenSources, obtainingExports, tokenReach };
