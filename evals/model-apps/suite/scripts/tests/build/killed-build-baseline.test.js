'use strict'; // @test area=build layer=entry kind=behaviour
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { makeTempDir, childConfigDir } = require('../helpers/temp-dirs.js');
const { unreadableCopyHalt } = require('../../../../../../plugins/model-apps/engine/managed/push-outcome.js');

const spec = {
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoCut', displayName: 'Contoso Cut', publisherPrefix: 'contoso' },
  app: { name: 'Cut App' },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } }],
  forms: [{ entity: 'contoso_project', name: 'Project', layout: 'auto' }],
  views: [{ entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name'] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
};

function command(org, root, { cutAfterBaseline, approve = true } = {}) {
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root, POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve, reject) => {
    // The suite launcher gives the test worker an inherited IPC channel; this child needs its own.
    const child = fork(path.join(__dirname, '..', 'helpers', 'configuration-command-child.js'), [], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let cut, result, failure, stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('message', async (m) => {
      if (m.cut) { cut = m.cut; return; }
      if (m.result) { result = m.result; return; }
      if (!m.request) return;
      try {
        const answer = await org.request(m.req);
        // Match the presentation of a saved Main form; the shared recording fake omits it.
        if (m.req.method === 'POST' && new URL(m.req.url).pathname.endsWith('/systemforms')) {
          for (const row of org.rowsOf('systemforms').values()) if (Number(row.data.type) === 2) row.data.formpresentation = 0;
        }
        if (child.connected) child.send({ reply: m.request, answer }, () => {});
      } catch (e) { failure = e; child.kill(); }
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (failure) return reject(failure);
      if (cut && !result && (signal === 'SIGKILL' || (process.platform === 'win32' && code === 1))) return resolve({ cut });
      if (code === 0 && result) return resolve(result);
      reject(new Error(`build worker exited without the expected result (${code}, ${signal}): ${stderr}`));
    });
    child.send({ start: { origin: org.origin, spec, appDir: path.join(root, 'app'), argv: approve ? ['--allow-destructive'] : [], cutAfterBaseline } });
  });
}

for (const [kind, set, name] of [['forms', 'systemforms', 'Project'], ['views', 'savedqueries', 'Open Projects'], ['apps', 'appmodules', 'Cut App']]) {
  test(`a killed build's ${kind} baseline halt gives an artifact-only recovery that keeps local edits in backup`, async () => {
    const org = createLifecycleOrg({ siteMapKeepsToken: true, newAppDefaults: true });
    const root = makeTempDir('killed-baseline-');
    const workspace = path.join(root, 'app', '.maker-workspace');
    const approve = kind !== 'apps';
    const { cut: id } = await command(org, root, { cutAfterBaseline: kind, approve });
    assert.ok(id, 'the worker died at the baseline rename');
    const named = () => [...org.rowsOf(set).values()].filter((row) => row.data.name === name).map((row) => row.id);
    assert.deepEqual(named(), [id], 'the first build already created the row');

    const copy = `${kind}/${id}.json`;
    const baseline = `.metadata/${kind}/${id}.baseline.json`;
    assert.deepEqual(fs.readFileSync(path.join(workspace, copy)), fs.readFileSync(path.join(workspace, baseline)));
    assert.equal(fs.existsSync(path.join(workspace, `.metadata/${kind}/${id}.meta.json`)), false);
    const local = JSON.parse(fs.readFileSync(path.join(workspace, copy), 'utf8'));
    local.description = 'Unsaved maker edit';
    fs.writeFileSync(path.join(workspace, copy), JSON.stringify(local));

    const blocked = await command(org, root, { approve });
    const message = blocked.thrown?.message || blocked.payload?.errors?.join('\n') || blocked.stderr;
    if (kind === 'apps') {
      assert.equal(blocked.exitCode, 1, message);
      assert.match(message, /preflight safety check could not run/);
    } else {
      assert.equal(blocked.thrown?.code, 'workspace-copy-unreadable', message);
      assert.match(message, /workspace's copy .* could not be read/);
    }
    assert.match(message, /missingHeader/);
    assert.doesNotMatch(message, /refetch with overwrite|clean the workspace|teardown/);
    const advice = /first back up the workspace[^\r\n]+\. Then move only `([^`]+)` and `([^`]+)` out of the workspace, if present, and run the same build again\./.exec(message);
    assert.deepEqual(advice?.slice(1), [copy, baseline], message);
    assert.deepEqual(named(), [id], 'the blocked rerun made no replacement row');

    if (!approve) {
      // Without a prior approval list, an already-authorized run reaches the app step instead of stopping at preflight.
      const appHalt = await command(org, root);
      assert.match(appHalt.thrown?.message ?? appHalt.stderr, /^app-shell failed: .*missingHeader/);
      assert.ok(appHalt.thrown.message.includes(advice[0]));
    }
    const backup = path.join(root, 'backup');
    fs.cpSync(workspace, backup, { recursive: true });
    for (const file of advice.slice(1)) fs.renameSync(path.join(workspace, file), path.join(root, path.basename(file)));

    if (!approve) {
      assert.match(message, /review the changes before authorizing them/);
      const unapproved = await command(org, root, { approve });
      assert.equal(unapproved.exitCode, 1, unapproved.stderr);
      assert.match(unapproved.stderr, /non-interactive run.*refusing to overwrite an existing app/);
      assert.deepEqual(named(), [id]);
    }
    const rebuilt = await command(org, root);
    assert.equal(rebuilt.exitCode, 0, rebuilt.stderr);
    assert.deepEqual(named(), [id], 'the advice lets the same build reuse and publish its row');
    assert.ok(org.rowsOf(set).get(id).published);
    assert.equal(JSON.parse(fs.readFileSync(path.join(backup, copy), 'utf8')).description, local.description);
    assert.notEqual(org.rowsOf(set).get(id).data.description, local.description);
  });
}

test('another baseline read error still gives the old unreadable-copy advice', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const error = Object.assign(new Error('digest does not match'), { code: 'WORKSPACE_BASELINE_CORRUPT', reason: 'digestMismatch', type: 'form', id });
  assert.equal(unreadableCopyHalt('form', id, { name: 'Project', entityLogicalName: 'contoso_project' }, error).message,
    `form 'Project' on contoso_project (${id}): the workspace's copy of it, forms/${id}.json, could not be read (digest does not match), `
    + 'so whether an earlier build left its create unfinished is not known. This build stopped before it changed anything of this form, there or in the workspace. '
    + 'Make sure that the files in the .maker-workspace folder can be read and that no other program holds them, then run the build again.');
});
