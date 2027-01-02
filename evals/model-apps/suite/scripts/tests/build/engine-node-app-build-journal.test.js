'use strict'; // @test area=build layer=entry kind=pin
// The workspace checks the build command makes before it takes the app's lease (host/safe-fs.js assertBuildWorkspace) are made
// by a direct request to the Node engine host's app.build before its lease too: a build journal (`build-log.jsonl`) with a second hard
// link, a journal that is a link and a workspace that is a link are each refused in the command's words, with no request sent and nothing
// in the workspace changed, and the request's answer says it changed nothing (outcome 'nothing'). A journal that is a folder is not
// refused by either (the journal is then left off with a warning, and the build goes on): the request builds what the command builds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runBuild, ENV, TWO_LINKS } = require('../helpers/engine-app-build-runs.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-app-build-journal-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const APPLY = ['--env', ENV, '--spec', '@app-spec.json', '--apply', '--non-interactive'];
const WORKSPACE = '.maker-workspace';
const JOURNAL = 'build-log.jsonl';

// Whether this machine lets the test make a link to a file: Windows needs an elevated process or Developer Mode for one.
const fileLinks = (() => {
  const probe = path.join(root, 'link-probe');
  try { fs.writeFileSync(`${probe}.txt`, ''); fs.symlinkSync(`${probe}.txt`, probe, 'file'); return true; } catch { return false; }
})();

const workspaceOf = (appDir) => path.join(appDir, WORKSPACE);
const LAYOUTS = {
  twoLinks: { prepare: (appDir) => { fs.mkdirSync(workspaceOf(appDir)); fs.writeFileSync(path.join(workspaceOf(appDir), JOURNAL), '{}\n'); }, preloads: [TWO_LINKS] },
  journalLink: { prepare: (appDir) => { fs.mkdirSync(workspaceOf(appDir)); fs.writeFileSync(path.join(appDir, 'elsewhere.jsonl'), '{}\n'); fs.symlinkSync(path.join(appDir, 'elsewhere.jsonl'), path.join(workspaceOf(appDir), JOURNAL), 'file'); } },
  // A junction on Windows (no rights needed), a symbolic link elsewhere.
  workspaceLink: { prepare: (appDir) => { fs.mkdirSync(path.join(appDir, 'real-workspace')); fs.symlinkSync(path.join(appDir, 'real-workspace'), workspaceOf(appDir), 'junction'); } },
  journalFolder: { prepare: (appDir) => { fs.mkdirSync(path.join(workspaceOf(appDir), JOURNAL), { recursive: true }); } },
};

// Every run starts at once: each is its own child process.
const runs = {};
for (const [name, layout] of Object.entries(LAYOUTS)) {
  if (name === 'journalLink' && !fileLinks) continue;
  runs[name] = {
    command: runBuild(path.join(root, `${name}-command`), { argv: APPLY, ...layout }),
    direct: runBuild(path.join(root, `${name}-direct`), { direct: {}, ...layout }),
  };
}

// The command prints its refusal on its error stream; the engine answers it as the operation's failure.
const refusalOf = (run, direct) => (direct ? JSON.parse(run.stdout.split('\n')[0]).error.message : run.stderr.trim());

for (const [name, label, phrase] of [['twoLinks', 'a build journal with a second hard link', /hard link/], ['journalLink', 'a build journal that is a link', /link/], ['workspaceLink', 'a workspace that is a link', /link/]]) {
  test(`a direct app.build refuses ${label} before its lease, as the command does`, { skip: !runs[name] && 'this machine does not let the test make a link to a file' }, async () => {
    const [want, got] = await Promise.all([runs[name].command, runs[name].direct]);
    assert.equal(want.exit, 1, want.stderr);
    assert.equal(got.exit, 1, got.stderr);
    const text = refusalOf(want, false);
    assert.match(text, phrase);
    assert.equal(refusalOf(got, true), text);
    // Refused before its lease, the run sent and wrote nothing, and its answer says so.
    assert.equal(JSON.parse(got.stdout.split('\n')[0]).error.outcome, 'nothing');
    assert.deepEqual(want.sends, []);
    assert.deepEqual(got.sends, []);
    assert.deepEqual(got.marks.filter((m) => m.split(' ')[1].startsWith('app/')), []);
    assert.deepEqual(got.marks, want.marks);
    assert.deepEqual(got.tree, want.tree);
  });
}

test('a direct app.build with a folder where the build journal goes builds what the command builds', async () => {
  const [want, got] = await Promise.all([runs.journalFolder.command, runs.journalFolder.direct]);
  assert.equal(want.exit, 0, want.stderr);
  assert.equal(got.exit, 0, got.stderr || got.stdout);
  assert.equal(want.sends.length, 74);
  assert.deepEqual(got.sends, want.sends);
  assert.deepEqual(got.marks, want.marks);
  assert.deepEqual(got.tree, want.tree);
});
