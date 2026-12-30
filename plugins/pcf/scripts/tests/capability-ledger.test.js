'use strict'; // @test area=architecture layer=unit kind=guard
// The capability ledger (docs/capability-ledger.json) against the code: every script, flag, subcommand, hook, documented capability
// and skill journey the PCF plugin has today has a row that names what serves it and a test that exercises it — for a flag, a test
// that actually passes it; a script, flag or hook that disappears fails until its row says it was retired and why.
//
// The planted changes below are the proof that the check bites: each makes one such change in a copy (never in the repository) and
// asserts the message an agent would read tells it what to do.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ledgerLib = require('./helpers/capability-ledger.js');

const SCRIPTS = path.resolve(__dirname, '..');
// Under os.tmpdir(), not the plugin tree: pcf-matrix.test.js walks the plugin tree while tests run in parallel.
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-capability-ledger-'));
test.after(() => fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const ledger = ledgerLib.readLedger();
// One probe of every script, shared by the tests below (it spawns each entry script under helpers/flag-probe-preload.js).
const factsReady = ledgerLib.discover(workDir, { ledger });
const clone = (v) => JSON.parse(JSON.stringify(v));
const only = (problems, needle) => problems.filter((p) => p.includes(needle));

test('the PCF capability ledger lists every capability the plugin has today, and each row points at something real', async () => {
  const problems = ledgerLib.check(ledger, await factsReady);
  assert.deepStrictEqual(problems, [], `the capability ledger disagrees with the code:\n- ${problems.join('\n- ')}`);
});

test('planted: pcf-inventory stops accepting --workspace', async () => {
  const facts = await factsReady;
  // A copy of pcf-inventory.js whose flag list no longer has workspace, run from a folder of its own with its requires pointed back
  // at the real lib and host folders, so the probe reads the copy's contract exactly as it reads the original's.
  const dir = path.join(workDir, 'planted-flag');
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, 'pcf-inventory.js');
  const source = fs.readFileSync(path.join(SCRIPTS, 'pcf-inventory.js'), 'utf8');
  const planted = source
    .replace(/require\('\.\/(lib|host)\//g, (m, folder) => `require(${JSON.stringify(`${path.join(SCRIPTS, folder)}${path.sep}`)} + '`)
    .replace("'where-used', 'workspace'];", "'where-used'];");
  assert.notStrictEqual(planted, source, 'pcf-inventory.js still lists its flags ending \'where-used\', \'workspace\'] (update this planted change if not)');
  fs.writeFileSync(copy, planted);
  const probed = await ledgerLib.probeScripts([{ name: 'pcf-inventory.js', file: copy, candidates: [] }], dir);
  assert.deepStrictEqual(probed['pcf-inventory.js'], { flags: ['env', 'control', 'include-managed', 'where-used'] }, 'the probe reads the copy\'s flags');

  const scripts = { ...facts.scripts, 'pcf-inventory.js': { ...facts.scripts['pcf-inventory.js'], probed: probed['pcf-inventory.js'] } };
  const problems = only(ledgerLib.check(ledger, { ...facts, scripts }), 'pcf-inventory.js');
  assert.ok(problems.some((p) => /scripts\/pcf-inventory\.js no longer accepts --workspace/.test(p) && /restore it, or .* add "--workspace": "<why, and what replaces it>" to the row's "retiredFlags"/.test(p)),
    `expected the dropped flag to be named with what to do, got:\n${problems.join('\n')}`);

  const retired = clone(ledger);
  retired.scripts['pcf-inventory.js'].retiredFlags = { '--workspace': 'planted: the metadata cache always lives under .maker-workspace' };
  const after = only(ledgerLib.check(retired, { ...facts, scripts }), 'pcf-inventory.js');
  assert.ok(!after.some((p) => p.includes('no longer accepts --workspace')), after.join('\n'));
});

test('planted: no test passes --workspace to pcf-inventory any more', async () => {
  const facts = await factsReady;
  // The ledger reads flags and test text, not behaviour: what --workspace does (it is accepted and ignored) is pinned by the tests in
  // pcf-inventory.test.js and pcf-verify-cli.test.js that run each script with it and assert it writes nothing. What the ledger catches is the step before
  // that — the test that passed the flag stops passing it — so that a flag cannot quietly lose the test that pins its effect.
  const files = [...ledgerLib.passingFiles('pcf-inventory.js', ledger.scripts['pcf-inventory.js'], facts).get('--workspace')];
  const file = ledger.scripts['pcf-inventory.js'].passedBy['--workspace'];
  assert.ok(files.includes(file), `${file} passes --workspace to pcf-inventory.js`);
  const tests = new Map(facts.tests);
  for (const f of files.filter((name) => tests.has(name))) tests.set(f, tests.get(f).replace(/(['"`])--workspace\1,?/g, ''));
  const testIndex = ledgerLib.indexTests(tests, Object.keys(facts.scripts));
  const problems = only(ledgerLib.check(ledger, { ...facts, tests, testIndex }), 'pcf-inventory.js');
  assert.ok(problems.some((p) => p.includes(`passedBy says ${file} runs scripts/pcf-inventory.js with --workspace, but it no longer does`)
    && p.includes('add a test that runs the script with --workspace and asserts what it changes')), `got:\n${problems.join('\n')}`);
});

test('planted: a hook disappears from hooks.json', async () => {
  const facts = await factsReady;
  const [gone] = Object.keys(ledger.hooks);
  const hooks = facts.hooks.filter((h) => h.id !== gone);
  assert.strictEqual(hooks.length, facts.hooks.length - 1, `the hooks fact lists ${gone}`);
  const problems = ledgerLib.check(ledger, { ...facts, hooks });
  assert.ok(problems.some((p) => p.includes(`hooks["${gone}"] names something that no longer exists`) && p.includes('set "retired": "<why, and what replaces it>"')), problems.join('\n'));
});

test('the committed PCF ledger is what the generator writes', async () => {
  assert.deepStrictEqual(ledgerLib.generate(ledger, await factsReady), ledger, `run \`${ledgerLib.REGENERATE}\``);
});
