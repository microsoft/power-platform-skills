'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Where Windows PowerShell cannot be used - a managed machine blocks it or holds it to the constrained language - every command that keeps something in a private folder still works, as it did before
// host/private-folder.js had a PowerShell helper (host/windows-without-helper.js). With the real programs, in the two places a maker meets it: the profile's own temporary folder, whose list is
// not auto-inherited, and a profile whose name is outside ASCII. Each folder and file must still hold exactly the one entry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createPrivateFile, makePrivateFolder } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-folder.js'));

const WINDOWS = process.platform === 'win32';
const WAYS = process.env.POWERSHELL_WAY ? [process.env.POWERSHELL_WAY] : ['absent', 'blocked', 'constrained', 'silent'];
// Made before the first test: the folder they share is given its list once, and goes with the file. That takes Windows PowerShell, so where the machine's own policy is tested (POWERSHELL_WAY=machine)
// they are made in the temporary folder as it is: a profile's own is of that kind.
const PARENTS = WINDOWS ? Object.fromEntries(WAYS.map((way) => [way, (way === 'machine' ? makeTempDir : require('../helpers/windows-parent-kinds.js').notAutoInheritedDir)('profile-')])) : {};
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'without-powershell-child.js');

function outcomeOf(way, profile) {
  for (const name of ['Temp', 'config', 'app']) fs.mkdirSync(path.join(profile, name));
  const temp = path.join(profile, 'Temp');
  const done = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'powershell-unusable-preload.js'), CHILD, process.env.PLUGIN_UNDER_TEST || PLUGIN_ROOT, profile], {
    encoding: 'utf8', windowsHide: true, timeout: 240000,
    env: { ...process.env, POWERSHELL_WAY: way, TEMP: temp, TMP: temp, TMPDIR: temp, POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(profile, 'config') },
  });
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout.trim().split('\n').pop());
}

for (const way of WAYS) {
  for (const [kind, name] of [['an ordinary profile', 'maker'], ['a profile outside ASCII', 'Jos\u00e9']]) {
    test(`Windows PowerShell ${way}, ${kind}: a settings import, a data fix from plan to revert, an app create and a page create work, each in a folder and a file that are the user's alone`, { skip: !WINDOWS && 'Windows PowerShell is a Windows program' }, (t) => {
      const profile = path.join(PARENTS[way], name);
      fs.mkdirSync(profile);
      const outcome = outcomeOf(way, profile);
      t.diagnostic(JSON.stringify(outcome));
      if (process.env.PLUGIN_UNDER_TEST) return;
      const who = /;;;([^;()]+)\)$/.exec(outcome.settingsImport.folder || '');
      assert.ok(who, JSON.stringify(outcome));
      assert.match(who[1], /^(?:S-1-[\d-]+|LA|LG|SY|LS|NS)$/);
      const [folder, file] = [`D:PAI(A;OICI;FA;;;${who[1]})`, `D:AI(A;ID;FA;;;${who[1]})`];
      assert.deepEqual(outcome.settingsImport, { bytes: '{"a":1}', folder, file });
      assert.deepEqual(outcome.dataFix, { applied: 'repaired', reverted: 'reverted', folder, files: [file] });
      assert.deepEqual(outcome.appCreate, { folder, file });
      assert.deepEqual(outcome.pageCreate, { folder, file });
      assert.deepEqual(outcome.left, [], 'no folder of the check is left behind');
    });
  }
}

// --- what is still refused -----------------------------------------------------------------------------------------------------------------------------------

const ONLY_WINDOWS = { skip: !WINDOWS && 'Windows PowerShell is a Windows program' };
// The real programs, and a helper that gives no usable answer - or, with `why` 'refused', one that answers `no`. The process has one of each: a new one for every use, so that nothing is remembered.
const unusable = (why = 'ended', more = {}) => ({ helper: { read: () => null, replace: () => false, spell: () => null, failure: () => why, ...more } });
const system32 = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);
const listOf = (dir) => {
  const out = path.join(makeTempDir('list-'), 'list.txt');
  assert.equal(spawnSync(system32('icacls.exe'), [dir, '/save', out, '/L'], { windowsHide: true }).status, 0);
  return fs.readFileSync(out).toString('utf16le').split('\r\n')[1];
};

test('without the helper a folder that was there and is not private is refused, and keeps its list and what it holds', ONLY_WINDOWS, () => {
  for (const name of ['maker', 'Jos\u00e9']) {
    const dir = path.join(makeTempDir('there-'), name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'theirs.txt'), 'x');
    const before = listOf(dir);
    assert.throws(() => createPrivateFile(dir, 'plan.json', 'data', unusable()), { code: 'PRIVATE_FOLDER', reason: 'the folder\'s access list could not be replaced' });
    assert.equal(listOf(dir), before);
    assert.deepEqual(fs.readdirSync(dir), ['theirs.txt']);
  }
});

test('a `no` of the helper is an answer: nothing is done in its place, for a folder made here either', ONLY_WINDOWS, () => {
  const dir = path.join(makeTempDir('no-'), 'Jos\u00e9');
  assert.throws(() => makePrivateFolder(dir, unusable('refused')), { reason: 'the folder\'s access list could not be replaced' });
});

test('without the helper a folder made here that is no longer that folder, or no longer empty, is refused, and another folder at its name keeps its list', ONLY_WINDOWS, () => {
  for (const [what, act] of [
    ['a file was put in it', (dir) => fs.writeFileSync(path.join(dir, 'theirs.txt'), 'x')],
    ['another folder is at its name', (dir) => { fs.renameSync(dir, `${dir}-away`); fs.mkdirSync(dir); }],
    ['a junction is at its name', (dir) => { fs.renameSync(dir, `${dir}-away`); fs.symlinkSync(makeTempDir('elsewhere-'), dir, 'junction'); }],
  ]) {
    const dir = path.join(makeTempDir('changed-'), 'Jos\u00e9');
    let after = null;
    // At the moment the helper is asked for the list: after the folder was looked at, before anything is done instead.
    const read = () => { if (after === null) { act(dir); after = listOf(fs.realpathSync(dir)); } return null; };
    assert.throws(() => makePrivateFolder(dir, unusable('ended', { read })), (error) => error.code === 'PRIVATE_FOLDER', what);
    assert.equal(listOf(fs.realpathSync(dir)), after, what);
  }
});

test('without the helper a name Win32 spells another way is refused: icacls would take its neighbour', ONLY_WINDOWS, () => {
  const parent = makeTempDir('dot-');
  const plan = path.join(parent, 'plan');
  fs.mkdirSync(plan);
  const before = listOf(plan);
  assert.throws(() => makePrivateFolder(`${plan}.`, unusable()), { code: 'PRIVATE_FOLDER' });
  assert.equal(listOf(plan), before);
  fs.rmdirSync(path.toNamespacedPath(`${plan}.`));
});
