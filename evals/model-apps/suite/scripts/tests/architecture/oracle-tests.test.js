'use strict'; // @test area=architecture layer=unit kind=guard
// The lexer-oracle CI job runs only the test files that read its variables (helpers/oracle-tests.js, `run-tests.js --oracles`). These pin
// that the committed list is the one the code gives, that the run refuses a list that is not, and that the derivation finds a read the
// three ways the test side makes one, so a new test that reads a variable cannot drop out of the one job that sets it.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT, TESTS_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ORACLE_VARIABLES, ORACLE_TESTS, readsOf, deriveOracleTests } = require('../helpers/oracle-tests');
const { selectedRun } = require('../helpers/test-select');
const { testFiles } = require('../helpers/test-stamps');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const readPlugin = (file) => fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8');
const readSuite = (file) => fs.readFileSync(path.join(TESTS_ROOT, file), 'utf8');

test('the committed oracle list is the list the code gives', () => {
  assert.deepEqual(deriveOracleTests(testFiles(), readSuite), ORACLE_TESTS);
  assert.deepEqual([...ORACLE_TESTS].sort(), ORACLE_TESTS, 'kept sorted');
});

test('--oracles selects exactly the committed list from the real tree', () => {
  const run = selectedRun(['--oracles', '--list'], testFiles(), readSuite);
  assert.equal(run.exit, 0, run.stderr);
  assert.deepEqual(run.stdout.split('\n').filter(Boolean).sort(), ORACLE_TESTS);
  assert.match(run.stderr, /^selected the 11 test files that read the parser-oracle variables/m);
});

// Product code must not read the variables: the main suite job never sets them, so a product read would change what the oracle job
// tests for every file that reaches it, and the list above (test-side only) would not show it.
test('no product file reads a parser-oracle variable', () => {
  const reads = readsOf(ORACLE_VARIABLES);
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PLUGIN_ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', '_vendor-build'].includes(entry.name)) walk(rel);
      } else if (/\.(?:c|m)?js$/.test(entry.name) && reads.test(readPlugin(rel))) offenders.push(rel);
    }
  };
  walk('engine');
  walk('scripts');
  assert.deepEqual(offenders, []);
});

// The job fetches the parsers and the 2.13.0 scripts only; the previous release's bundle and the downgrade release are fetched by the
// main suite job, which runs every file that reads them.
test('no oracle test reads the previous-release variables the oracle job does not fetch', () => {
  assert.deepEqual(deriveOracleTests(ORACLE_TESTS, readSuite, ['MODEL_APPS_PREVIOUS_BUNDLE', 'MODEL_APPS_DOWNGRADE_SCRIPTS']), []);
});

// A tree in memory: plugin-relative path -> text. The reads in these texts are spelt with `${q}` and `${dot}` so this file itself
// makes none, or it would be on the list it checks.
const q = "'";
const dot = '.';
function fixture(extra) {
  const files = {
    'scripts/tests/helpers/oracle.js': `'use strict';\nexports.load = () => loadFromEnv(${q}TYPESCRIPT_ORACLE_PATH${q}, 'a typescript package');\n`,
    'scripts/tests/helpers/plain.js': "'use strict';\nexports.x = 1;\n",
    'scripts/tests/plain.test.js': "'use strict'; // @test area=build layer=unit kind=behaviour\nrequire('./helpers/plain');\n",
    ...extra,
  };
  const read = (file) => {
    const key = file.split('\\').join('/');
    if (!(key in files)) throw new Error(`no ${key}`);
    return files[key];
  };
  return { files: Object.keys(files).filter((file) => file.endsWith('.test.js')), read };
}

test('a read is found directly, through a chain of requires, and through a helper named in a child process\'s path', () => {
  const { files, read } = fixture({
    'scripts/tests/direct.test.js': `const lib = process.env${dot}BASE_LIB_PATH;\n`,
    'scripts/tests/bracket.test.js': `const s = process.env[${q}MODEL_APPS_RELEASED_SCRIPTS${q}];\n`,
    'scripts/tests/helpers/middle.js': "module.exports = require('./oracle.js');\n",
    'engine/tests/chain.test.js': "require('../../scripts/tests/helpers/middle');\n",
    'scripts/tests/child.test.js': "const HELPER = path.join(__dirname, 'helpers', 'oracle.js');\n",
    'scripts/tests/commented.test.js': `// const lib = process.env${dot}BASE_LIB_PATH;\n// require('./helpers/oracle');\n`,
    'scripts/tests/named-only.test.js': "const names = ['BABEL_ORACLE_PATH'];\nconst m = 'set BASE_LIB_PATH';\n",
  });
  assert.deepEqual(deriveOracleTests(files, read), [
    'engine/tests/chain.test.js',
    'scripts/tests/bracket.test.js',
    'scripts/tests/child.test.js',
    'scripts/tests/direct.test.js',
  ]);
});

test('--oracles refuses a committed list that is not the derived one, naming the file', () => {
  const files = [...ORACLE_TESTS, 'scripts/tests/new-sweep.test.js'];
  const sweep = `const ts = require(${q}./helpers/typescript-oracle${q}).loadTypescriptOracle();\n`;
  const read = (file) => (file.split('\\').join('/') === 'scripts/tests/new-sweep.test.js' ? sweep : readSuite(file));
  const run = selectedRun(['--oracles'], files, read);
  assert.equal(run.exit, 2);
  assert.match(run.stderr, /^ {2}scripts\/tests\/new-sweep\.test\.js reads a parser-oracle variable: add it to ORACLE_TESTS$/m);
});

test('--oracles takes no stamp selection and no stray word', () => {
  assert.equal(selectedRun(['--oracles', '--area', 'build'], [], () => '').exit, 2);
  assert.equal(selectedRun(['--oracles', 'build'], [], () => '').exit, 2);
  assert.match(selectedRun(['--oracle'], [], () => '').stderr, /^unknown option --oracle$/m);
});
