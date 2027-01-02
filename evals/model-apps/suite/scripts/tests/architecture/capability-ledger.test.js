'use strict'; // @test area=architecture layer=root kind=guard
// The capability ledger (docs/architecture/capability-ledger.json) against the code: every capability the local CLI has today has a
// row that names what serves it, the profile entry that classifies it and a test that exercises it; a script, flag or section that
// disappears fails until its row says it was retired and why; and the `local` profile keeps on everything the CLI does.
//
// The three planted changes below are the proof that the check bites: each makes one such change in a copy (never in the repository)
// and asserts the message an agent would read tells it what to do.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const ledgerLib = require('../helpers/capability-ledger.js');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const workDir = makeTempDir('capability-ledger-');
const ledger = ledgerLib.readLedger();
// One probe of every script, shared by the tests below (it spawns each entry script under helpers/flag-probe-preload.js).
const factsReady = ledgerLib.discover(workDir, { ledger });
const clone = (v) => JSON.parse(JSON.stringify(v));
const only = (problems, needle) => problems.filter((p) => p.includes(needle));

test('the capability ledger lists every capability the CLI has today, and each row points at something real', async () => {
  const problems = ledgerLib.check(ledger, await factsReady);
  assert.deepStrictEqual(problems, [], `the capability ledger disagrees with the code:\n- ${problems.join('\n- ')}`);
});

test('planted: a script stops accepting a flag it accepts today', async () => {
  const facts = await factsReady;
  // A copy of preview-form.js whose flag list no longer has --entity, run from a folder of its own with its requires pointed back at
    // the real lib, host and engine, so the probe reads the copy's contract exactly as it reads the original's.
  const dir = path.join(workDir, 'planted-flag');
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, 'preview-form.js');
  const source = fs.readFileSync(path.join(SCRIPTS, 'preview-form.js'), 'utf8');
  const planted = source
    .replace(/require\('\.\/lib\//g, `require(${JSON.stringify(`${path.join(SCRIPTS, 'lib')}${path.sep}`)} + '`)
    .replace(/require\('\.\/host\//g, `require(${JSON.stringify(`${path.join(SCRIPTS, 'host')}${path.sep}`)} + '`)
    .replace(/require\('\.\.\/engine\//g, `require(${JSON.stringify(`${path.join(PLUGIN_ROOT, 'engine')}${path.sep}`)} + '`)
    .replace("known: ['spec', 'entity']", "known: ['spec']");
  assert.notStrictEqual(planted, source, 'preview-form.js still declares its flags as known: [\'spec\', \'entity\'] (update this planted change if not)');
  fs.writeFileSync(copy, planted);
  const probed = await ledgerLib.probeScripts([{ name: 'preview-form.js', file: copy, candidates: [] }], dir);
  assert.deepStrictEqual(probed['preview-form.js'], { flags: ['spec'] }, 'the probe reads the copy\'s flags');

  const scripts = { ...facts.scripts, 'preview-form.js': { ...facts.scripts['preview-form.js'], probed: probed['preview-form.js'] } };
  const problems = only(ledgerLib.check(ledger, { ...facts, scripts }), 'preview-form.js');
  assert.ok(problems.some((p) => /scripts\/preview-form\.js no longer accepts --entity/.test(p) && /restore it, or .* add "--entity": "<why, and what replaces it>" to the row's "retiredFlags"/.test(p)),
    `expected the dropped flag to be named with what to do, got:\n${problems.join('\n')}`);

  // Marking it retired, with a reason, is the way out.
  const retired = clone(ledger);
  retired.scripts['preview-form.js'].retiredFlags = { '--entity': 'planted: every form is shown now' };
  const after = only(ledgerLib.check(retired, { ...facts, scripts }), 'preview-form.js');
  assert.ok(!after.some((p) => p.includes('no longer accepts --entity')), after.join('\n'));
});

test('planted: the local profile turns off something the CLI does today', async () => {
  const facts = await factsReady;
  const localProfile = clone(facts.localProfile);
  localProfile.features.pages = 'off';
  const problems = ledgerLib.check(ledger, { ...facts, localProfile });
  assert.strictEqual(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^engine\/profiles\/local\.json sets to "off" features\.pages, but .* says it exists in the local CLI today/);
  assert.match(problems[0], /set "pages": "on" under "features" in engine\/profiles\/local\.json; to retire the capability instead, mark those rows "retired" with the reason$/);

  delete localProfile.features.pages;
  assert.match(ledgerLib.check(ledger, { ...facts, localProfile })[0], /no longer classifies features\.pages/);
});

test('planted: the validator starts reading an App Spec section the ledger does not know', async () => {
  const facts = await factsReady;
  const real = (file) => fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'contract', file), 'utf8');
  const readContract = (file) => (file === 'app-spec.js' ? `${real(file)}\nfunction planted(spec) { return spec.frobnicate; }\n` : real(file));
  assert.ok(ledgerLib.config.validatorTopLevelKeys(readContract).includes('frobnicate'), 'the validator source is read for spec.<key>');

  const problems = ledgerLib.check(ledger, { ...facts, specKeys: ledgerLib.config.specKeys(readContract) });
  assert.strictEqual(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^the App Spec section "frobnicate" \(read by the validator or listed in engine\/contract\/spec-features\.js\) has no row in docs\/architecture\/capability-ledger\.json specFeatures: run `node scripts\/tests\/helpers\/capability-ledger\.js --write`/);
  assert.match(problems[0], /also add it to engine\/contract\/spec-features\.js and classify it in every engine\/profiles\/\*\.json$/);
});

test('a script that is gone fails until its row is marked retired with the reason', async () => {
  const facts = await factsReady;
  const scripts = { ...facts.scripts };
  delete scripts['preview-form.js'];
  const gone = ledgerLib.check(ledger, { ...facts, scripts });
  assert.ok(gone.some((p) => p.includes('scripts["preview-form.js"] names something that no longer exists') && p.includes('set "retired": "<why, and what replaces it>"')), gone.join('\n'));

  const retired = clone(ledger);
  retired.scripts['preview-form.js'] = { retired: 'planted: replaced by modelapps.js spec.render --view form' };
  const after = ledgerLib.check(retired, { ...facts, scripts });
  assert.deepStrictEqual(after.filter((p) => p.includes('scripts["preview-form.js"]')), []);
  // A row still served by the retired script is told to point at what serves it now.
  assert.ok(after.some((p) => p.includes('is served by scripts/preview-form.js, which does not exist (or is retired)')), after.join('\n'));
  retired.scripts['preview-form.js'].retired = '';
  assert.ok(ledgerLib.check(retired, { ...facts, scripts }).some((p) => p.includes('"retired" must be the reason, in words')));
});

test('the generator adds a row for what is new and never removes one', async () => {
  const facts = await factsReady;
  const fewer = clone(ledger);
  delete fewer.scripts['preview-form.js'];
  fewer.scripts['gone.js'] = { retired: 'planted' };
  const next = ledgerLib.generate(fewer, facts);
  assert.ok(next.scripts['preview-form.js'], 'a missing script row is added');
  assert.deepStrictEqual(next.scripts['gone.js'], { retired: 'planted' }, 'a retired row is kept');
  assert.deepStrictEqual(ledgerLib.generate(ledger, facts), ledger, `the committed ledger is what the generator writes: run \`${ledgerLib.REGENERATE}\``);
});
