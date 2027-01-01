'use strict'; // @test area=build layer=entry kind=pin
// A direct request to the Node engine host's app.build — `{ op: 'app.build', input: { spec, env, workspaceDir, options: { apply: true } } }`,
// the documented shape, with the environment and the workspace named once, at the top — builds what the build command builds for the same
// App Spec against the same answering Dataverse (helpers/engine-app-build-runs.js): the same requests in the same order, the same changes
// to the workspace, the same files left and the same result. In a workspace beside the spec and in the default one, and with no workspace
// made from the working folder when the request names another.
//
// And it signs every request with the caller's token source when the host was given one (createNodeEngine `tokens`), never with the
// machine's own Azure CLI sign-in, which it does not run; with none given, the host's default source (the Azure CLI) signs, as the command's.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runBuild, ENV, AMBIENT } = require('../helpers/engine-app-build-runs.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-app-build-direct-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const APPLY = ['--env', ENV, '--spec', '@app-spec.json', '--apply', '--non-interactive'];
// A token of the caller's own source: a JWT that is not the fake Azure CLI's (helpers/engine-app-build-direct.js hands it out).
const SUPPLIED = [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'synthetic', exp: Math.floor(Date.UTC(2100, 0, 1) / 1000), test: 'caller' })).toString('base64url'),
  'synthetic-signature-caller-not-a-credential',
].join('.');

// Every run starts at once: each is its own child process.
const runs = {
  commandBespoke: runBuild(path.join(root, 'command-bespoke'), { argv: [...APPLY, '--workspace', 'bespoke-workspace'] }),
  directBespoke: runBuild(path.join(root, 'direct-bespoke'), { direct: { workspace: 'bespoke-workspace' } }),
  commandDefault: runBuild(path.join(root, 'command-default'), { argv: APPLY }),
  directDefault: runBuild(path.join(root, 'direct-default'), { direct: {} }),
  directSupplied: runBuild(path.join(root, 'direct-supplied'), { direct: { supplied: SUPPLIED } }),
};

const resultOf = (stdout, direct) => {
  const printed = JSON.parse(stdout.split('\n')[0]);
  return direct ? printed.result.payload : printed;
};
const summaryOf = (stderr) => stderr.split('\n').filter((line) => line.startsWith('✓ build complete'));

for (const [label, command, direct, workspace] of [['a workspace beside the spec', 'commandBespoke', 'directBespoke', 'app/bespoke-workspace'], ['the default workspace', 'commandDefault', 'directDefault', 'app/.maker-workspace']]) {
  test(`a direct app.build with ${label}, named only at the top of the request, builds what the command builds`, async () => {
    const [want, got] = await Promise.all([runs[command], runs[direct]]);
    assert.equal(want.exit, 0, want.stderr);
    assert.equal(got.exit, 0, got.stderr || got.stdout);
    // Ten of them for the solution's creation record: 6 reads, its create, 2 saves and its publish.
  assert.equal(want.sends.length, 83);
    assert.equal(want.writes, 31);
    assert.deepEqual(got.sends, want.sends);
    assert.deepEqual(got.marks, want.marks);
    assert.deepEqual(got.tree, want.tree);
    // Byte for byte: the journal and the status file record the phases the run was given, so a direct request with none must run the
    // command's default list, not an absent one.
    for (const file of ['build-log.jsonl', 'build-status.json']) assert.equal(got.files[`${workspace}/${file}`], want.files[`${workspace}/${file}`], file);
    assert.deepEqual(got.files, want.files);
    assert.ok(got.tree.includes(`${workspace}/last-applied.json`), 'the applied baseline is written');
    assert.deepEqual(resultOf(got.stdout, true), resultOf(want.stdout, false));
    assert.deepEqual(summaryOf(got.stderr), ['✓ build complete — 11 created, 1 skipped, 0 failed (12 steps)']);
    assert.deepEqual(summaryOf(want.stderr), summaryOf(got.stderr));
    if (workspace !== 'app/.maker-workspace') assert.ok(!got.tree.some((p) => p.startsWith('app/.maker-workspace')), 'no workspace is made from the working folder');
  });
}

test('a direct app.build signs every request with the caller\'s token source and never runs the Azure CLI', async () => {
  const [got, ambient] = await Promise.all([runs.directSupplied, runs.directDefault]);
  assert.equal(got.exit, 0, got.stderr || got.stdout);
  assert.deepEqual(got.bearers, [`Bearer ${SUPPLIED}`]);
  assert.deepEqual(got.azCalls, []);
  // The same build otherwise: only the signature differs.
  assert.deepEqual(got.sends, ambient.sends);
  assert.deepEqual(got.marks, ambient.marks);
});

test('a direct app.build with no token source of the caller\'s is signed by the Azure CLI, as the command is', async () => {
  const [got, want] = await Promise.all([runs.directDefault, runs.commandDefault]);
  assert.deepEqual(got.bearers, [`Bearer ${AMBIENT}`]);
  assert.deepEqual(want.bearers, [`Bearer ${AMBIENT}`]);
  assert.ok(got.azCalls.length > 0 && got.azCalls.every((args) => args.includes('get-access-token')), JSON.stringify(got.azCalls));
});
