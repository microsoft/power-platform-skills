'use strict';
// The test files the lexer-oracle CI job runs (`node scripts/run-tests.js --oracles`, test-select.js), and how that list is derived.
//
// That job installs pinned TypeScript and Babel parsers and extracts the 2.13.0 release's scripts, and names them in the four variables
// below. A test that reads none of them runs exactly as it does in the main suite job, which already runs every file on this system and
// both Node versions, so the oracle job runs only the files that read one: directly (`process.env.X`, `process.env['X']`) or through a
// test-side module they require, at any depth (helpers/typescript-oracle.js reads three of them as `loadFromEnv('X', ...)`).
//
// The list is committed so a review sees it change. It is also derived from the code each time: the --oracles run refuses (exit 2) when
// the two differ, and oracle-tests.test.js fails on the same difference in every ordinary run, so a new test that reads a variable cannot
// be left out of the job without a red build.
//
// Pure, like test-select.js: the caller passes the discovered test files and a function that reads a plugin-relative file.

const path = require('node:path');

const ORACLE_VARIABLES = ['TYPESCRIPT_ORACLE_PATH', 'BABEL_ORACLE_PATH', 'BASE_LIB_PATH', 'MODEL_APPS_RELEASED_SCRIPTS'];

const ORACLE_TESTS = [
  'scripts/tests/build/table-columns-in-create.test.js',
  'scripts/tests/genpage/ambiguity-sweep.test.js',
  'scripts/tests/genpage/griffel-styles.test.js',
  'scripts/tests/genpage/jsx-element-reading.test.js',
  'scripts/tests/genpage/pageref-resolver.test.js',
  'scripts/tests/genpage/parser-check.test.js',
  'scripts/tests/genpage/source-literals.test.js',
  'scripts/tests/genpage/type-parameter-heads.test.js',
  'scripts/tests/genpage/valid-page-differential.test.js',
  'scripts/tests/support/oracle-loaders.test.js',
  'scripts/tests/support/production-scripts-helper.test.js',
];

// Only the test-side folders are followed: product code reads none of these variables (oracle-tests.test.js checks that), and a
// comment there that names one is not a read.
const TEST_SIDE = /^(?:scripts\/tests|engine\/tests)\//;
// `require('./helpers/typescript-oracle')`, `require("../helpers/x.js")`: relative requires only.
const REQUIRE = /\brequire\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;

const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A read of `name`, in the forms the test side uses:
//   process.env.TYPESCRIPT_ORACLE_PATH        process.env['BASE_LIB_PATH']        loadFromEnv('BABEL_ORACLE_PATH', 'an @babel/parser package')
// The last is any call whose first argument is the name; a name in a comment, a message or an array of names to look for is not a read.
function readsOf(names) {
  const alternatives = names.map(escape).join('|');
  return new RegExp(`process\\.env(?:\\.(?:${alternatives})\\b|\\[\\s*['"\`](?:${alternatives})['"\`]\\s*\\])|\\(\\s*['"\`](?:${alternatives})['"\`]`);
}

const slash = (file) => file.split(path.sep).join('/');

// The test files (plugin-relative, forward slashes, sorted) that read one of `names`, directly or through what they require.
function deriveOracleTests(files, read, names = ORACLE_VARIABLES) {
  const reads = readsOf(names);
  const texts = new Map();
  // A whole-line `//` comment is dropped before looking: comments here often name a variable or show a read as an example.
  const textOf = (file) => {
    if (!texts.has(file)) {
      try {
        texts.set(file, read(file).replace(/^[ \t]*\/\/.*$/gm, ''));
      } catch {
        texts.set(file, '');
      }
    }
    return texts.get(file);
  };
  // Depth first over the test-side modules `file` requires; `seen` stops a require cycle. Every module found to read one is kept in
  // `readers`, for the second look below.
  const readers = new Set();
  function readsVariable(file, seen) {
    if (seen.has(file)) return false;
    seen.add(file);
    const text = textOf(file);
    let found = reads.test(text);
    for (const [, , spec] of text.matchAll(REQUIRE)) {
      if (found) break;
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (!TEST_SIDE.test(target) || target.endsWith('.json')) continue;
      if (!target.endsWith('.js')) target += '.js';
      found = readsVariable(target, seen);
    }
    if (found) readers.add(file);
    return found;
  }
  const all = files.map(slash);
  const chosen = new Set(all.filter((file) => readsVariable(file, new Set())));
  // A test can also load a reading module in a child process by its path, which no require shows, e.g.
  //   const HELPER = path.join(__dirname, 'helpers', 'typescript-oracle.js');   spawnSync(process.execPath, ['-e', `require(${HELPER})`])
  // and the child inherits the job's variables. So a test that names a reading helper's file in a string runs in the job too.
  const named = [...readers].filter((file) => !file.endsWith('.test.js')).map((file) => path.posix.basename(file));
  if (named.length) {
    const naming = new RegExp(`['"\`/](?:${named.map(escape).join('|')})['"\`]`);
    for (const file of all) if (!chosen.has(file) && naming.test(textOf(file))) chosen.add(file);
  }
  return [...chosen].sort();
}

module.exports = { ORACLE_VARIABLES, ORACLE_TESTS, readsOf, deriveOracleTests };
