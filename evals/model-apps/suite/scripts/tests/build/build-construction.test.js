'use strict'; // @test area=build layer=entry kind=guard

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { runFolderRelative } = require('../helpers/run-folder.js');

// These are the ambient stores allocated while loading each graph, not scopes opened by running the producer.
// Anything not listed here (a client, gate, store factory, timer or listener) must not be constructed by a require.
const rows = {
  // The two entries require the barrier where a build or a verify uses it, so requiring an entry constructs no barrier store: it is
  // constructed once, by its module's first require, as before. The configuration write, the workflow effect context, the managed create
  // set and the publication barrier keep no store at all.
  'scripts/build-model-app.js': [],
  'scripts/verify-model-app.js': [],
  'scripts/host/sdk-build.js': [],
  'scripts/host/configuration-build.js': [],
  'scripts/host/configuration-create-bridge.js': [],
  'scripts/host/configuration-create-writer.js': [],
  'scripts/host/configuration-protected.js': [],
  'scripts/host/configuration-create-bindings.js': [],
  'scripts/host/configuration-artifacts.js': [],
  'scripts/host/configuration-transport.js': [],
  'scripts/host/deferred-workflow-gate.js': [],
  'scripts/host/workflow-drive.js': [],
  'scripts/host/workflow-effect-context.js': [],
  'scripts/host/rule-settlement.js': [],
  'scripts/host/bpf-settlement.js': [],
  'scripts/host/managed-create-context.js': [],
  'scripts/host/managed-create-transport.js': [],
  'scripts/host/creates-stable-build.js': [],
  'engine/features/web-resources/web-resource-reconcile.js': [],
  'engine/features/web-resources/web-resource-reconcile.js': [],
  'scripts/host/create-request-body.js': [],
  'scripts/host/dashboard-reconcile.js': [],
  'scripts/host/dashboard-recovery-workspace.js': [],
  'scripts/host/managed-feature-contract.js': [],
  'scripts/host/managed-scope-publisher.js': [],
  'scripts/host/form-layout-reconcile.js': [],
  'scripts/host/publication-barrier.js': [],
  'scripts/host/app-theme-reads.js': [],
  'scripts/host/genpage-sdk.js': [],
  'scripts/host/command-state-run.js': [],
  'scripts/host/sdk-first.js': [],
  'engine/features/app/app-theme.js': [],
};

function constructions(...targets) {
  const child = spawnSync(process.execPath, [require.resolve('../helpers/build-import-child.js'), ...targets], {
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

const httpEntries = new Set(['scripts/build-model-app.js', 'scripts/verify-model-app.js']);
for (const [file, stores] of Object.entries(rows)) {
  test(`requiring ${file} constructs only its existing ambient resources`, () => {
    const expected = Object.fromEntries(stores.map((name) => [`AsyncLocalStorage: scripts/lib/${name}.js`, 1]));
    if (httpEntries.has(file)) Object.assign(expected, constructions('node:http', 'node:https'));
    assert.deepEqual(constructions(file), expected);
  });
}

test('requiring only HTTP and HTTPS attributes all listeners to Node agents', () => {
  const counts = constructions('node:http', 'node:https');
  assert.ok(counts['node agent listener'] > 0, 'HTTP and HTTPS should construct agent listeners');
  assert.deepEqual(Object.keys(counts), ['node agent listener'], 'built-ins must not produce other listener labels');
});

function fixtureListenerCounts(t, fixtures) {
  // Node loads files by their real paths, including when the system temp folder is a symlink.
  const run = realpathSync(mkdtempSync(path.join(tmpdir(), 'model-apps-listeners-')));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const plugin = path.join(run, 'plugin');
  const scripts = path.join(plugin, 'scripts');
  mkdirSync(scripts, { recursive: true });
  const helper = path.join(run, 'build-import-child.js');
  copyFileSync(require.resolve('../helpers/build-import-child.js'), helper);
  writeFileSync(path.join(run, 'plugin-root.js'), `module.exports = { PLUGIN_ROOT: ${JSON.stringify(plugin)} };\n`);

  const relative = runFolderRelative(plugin);
  const targets = fixtures.map(([name, source]) => {
    const file = path.join(scripts, name);
    writeFileSync(file, source);
    return relative(file);
  });
  const counts = JSON.parse(execFileSync(process.execPath, [helper, ...targets], {
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  }));
  // Node versions can install different numbers of their own agent listeners.
  delete counts['node agent listener'];
  return counts;
}

function assertFixtureListeners(t, fixtures, message) {
  const counts = fixtureListenerCounts(t, fixtures);
  const expected = Object.fromEntries(fixtures.map(([name, , count]) => [`listener: scripts/${name}`, count]));
  assert.deepEqual(counts, expected, message);
}

test('attributes a process listener to the registering module', (t) => {
  assertFixtureListeners(t, [['process-listener.js', `
    // An application function called Agent can also have a built-in caller.
    const { AsyncResource } = require('node:async_hooks');
    new AsyncResource('register-listener').runInAsyncScope(function Agent() {
      process.on('fixture-event', () => {});
    });
  `, 1]], 'process listener belongs to scripts/process-listener.js');
});

test('attributes listeners added to the shared HTTPS agent to the registering module', (t) => {
  assertFixtureListeners(t, [['shared-agent.js', `
    const { globalAgent } = require('node:https');
    globalAgent.on('free', () => {});
    globalAgent.once('free', () => {});
  `, 2]], 'both shared HTTPS agent listeners belong to scripts/shared-agent.js');
});

test('attributes Node stream and server listeners outside agent construction to their modules', (t) => {
  assertFixtureListeners(t, [
    ['stream-listener.js', `
      const { Readable } = require('node:stream');
      new Readable({ read() {} }).on('data', () => {});
    `, 1],
    ['server-listener.js', `
      require('node:http').createServer(() => {});
    `, 3],
  ], 'stream and server listeners belong to scripts/stream-listener.js and scripts/server-listener.js');
});

test('attributes a listener registered by a module during agent construction to that module', (t) => {
  assertFixtureListeners(t, [['nested-agent.js', `
    const { AsyncResource } = require('node:async_hooks');
    const { Agent } = require('node:https');
    let registered = false;
    class FixtureAgent extends Agent {
      // Node's constructor reads this method before installing its own listeners.
      get on() {
        if (!registered) {
          registered = true;
          process.on('fixture-event', () => {});
        }
        return () => {};
      }
    }
    // Keep a built-in caller above the Agent chain so only the fixture origin disqualifies the listener.
    new AsyncResource('construct-agent').runInAsyncScope(Reflect.construct, Reflect, Agent, [], FixtureAgent);
  `, 1]], 'listener registered during agent construction belongs to scripts/nested-agent.js');
});

for (const scheme of ['http', 'https']) {
  test(`attributes direct ${scheme.toUpperCase()} agent construction to the constructing module`, (t) => {
    const name = `${scheme}-agent.js`;
    const counts = fixtureListenerCounts(t, [[name, `
      const { Agent } = require('node:${scheme}');
      new Agent();
    `]]);
    const label = `listener: scripts/${name}`;
    assert.ok(counts[label] > 0, `direct ${scheme.toUpperCase()} agent listeners belong to scripts/${name}`);
    assert.deepEqual(Object.keys(counts), [label]);
  });
}
