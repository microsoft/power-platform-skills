'use strict';
// How a test runs today's (ambient) build route now that the product has one route for an unnamed apply and reads no setting: it names the
// ambient host to the REAL selector (helpers/ambient-build-route.js), in this process through loadCli's `requires` and in a child through
// one test-only `--require` preload that targets the build entry's own selector import (helpers/ambient-route-preload.js). These tests
// hold that the presentation decides nothing (the selector's identity rule answers), touches nothing but that one import, and reaches
// every committed recording of the build command line and no other.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const select = require('../host/build-host-select.js');
const { namingAmbient, ambientSelector, ambientBuildRequires, AMBIENT_PRELOAD } = require('./helpers/ambient-build-route.js');

const hosts = (asked) => ({ ambient: Object.freeze({ host: 'ambient' }), engine: () => { asked.push('engine'); return ENGINE; } });
const ENGINE = Object.freeze({ host: 'engine' });

test('the real selector, shown the ambient host by name, answers the ambient host for an apply and never asks for the engine host', () => {
  for (const opts of [{ apply: true }, { apply: false }, { apply: true, previewPush: true }]) {
    const asked = [];
    const h = hosts(asked);
    assert.strictEqual(ambientSelector().selectBuildHost({ opts }, h), h.ambient, JSON.stringify(opts));
    assert.deepStrictEqual(asked, [], `${JSON.stringify(opts)}: the engine host is never asked for`);
  }
  // Control: the same input unnamed is the engine host's on an apply.
  const asked = [];
  assert.strictEqual(select.selectBuildHost({ opts: { apply: true } }, hosts(asked)), ENGINE);
});

test('the presentation adds an own host and nothing else: every other read reaches the command\'s own input, a named host passes untouched', () => {
  const h = hosts([]);
  let read = 0;
  const input = { env: 'https://contoso.crm.dynamics.com', opts: { apply: true }, get late() { read += 1; return this.env; } };
  const shown = namingAmbient(input, h);
  assert.ok(Object.prototype.hasOwnProperty.call(shown, 'host') && shown.host === h.ambient && 'host' in shown);
  assert.deepStrictEqual(Object.keys(shown).sort(), ['env', 'host', 'late', 'opts']);
  assert.strictEqual(shown.opts, input.opts, 'the same options object');
  assert.strictEqual(shown.late, input.env, 'a getter reads the command\'s own input');
  assert.strictEqual(read, 1);
  assert.ok(!Object.prototype.hasOwnProperty.call(input, 'host'), 'the command\'s input is not written');
  // An input that names a host is handed on as it is, so the selector's identity and refusal rules see exactly what the caller gave.
  const named = { host: ENGINE, opts: { apply: true } };
  assert.strictEqual(namingAmbient(named, h), named);
  const look = { host: { ...h.ambient }, opts: { apply: true } };
  assert.throws(() => ambientSelector().selectBuildHost(look, h), { code: 'build-host-refused' }, 'a look-alike is still refused');
  // A frozen input is shown through an object that inherits from it.
  const frozen = Object.freeze({ opts: Object.freeze({ apply: true }) });
  const over = namingAmbient(frozen, h);
  assert.ok(Object.prototype.hasOwnProperty.call(over, 'host') && over.host === h.ambient && over.opts === frozen.opts);
  assert.strictEqual(ambientSelector().selectBuildHost(frozen, h), h.ambient);
});

test('the loadCli requires replace the selector module with its own exports, only selectBuildHost wrapped', () => {
  const given = ambientBuildRequires()['./host/build-host-select.js'];
  assert.deepStrictEqual(Object.keys(given).sort(), Object.keys(select).sort());
  for (const key of Object.keys(select)) if (key !== 'selectBuildHost') assert.strictEqual(given[key], select[key], key);
  assert.notStrictEqual(given.selectBuildHost, select.selectBuildHost);
});

// A plugin-shaped folder: an entry named like the build command, its selector, a look-alike entry and another importer of the selector.
function shapedPlugin() {
  const root = makeTempDir('ambient-pin-');
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(path.join(scripts, 'host'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other', 'host'), { recursive: true });
  const selector = "exports.selectBuildHost = (input, hosts) => (Object.prototype.hasOwnProperty.call(input, 'host') && input.host === hosts.ambient ? 'ambient' : 'engine'); exports.marker = {};";
  fs.writeFileSync(path.join(scripts, 'host', 'build-host-select.js'), selector);
  fs.writeFileSync(path.join(root, 'other', 'host', 'build-host-select.js'), selector);
  const probe = (spec) => `const s = require(${JSON.stringify(spec)}); const raw = require(require.resolve(${JSON.stringify(spec)})); module.exports = { route: s.selectBuildHost({ opts: { apply: true } }, { ambient: {}, engine: () => ({}) }), same: s === raw, marker: s.marker === raw.marker };`;
  fs.writeFileSync(path.join(scripts, 'build-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(scripts, 'verify-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(root, 'other', 'build-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(scripts, 'indirect.js'), `require('./build-model-app.js'); const s = require('./host/build-host-select.js'); module.exports = { viaOther: s.selectBuildHost({ opts: { apply: true } }, { ambient: {}, engine: () => ({}) }) };`);
  return root;
}

test('the child preload names the ambient host to the build entry\'s own selector import and to nothing else, reading no environment', () => {
  const root = shapedPlugin();
  const code = `
    // Node's own module loader asks for its settings as each module loads (WATCH_REPORT_DEPENDENCIES, NODE_*); nothing else may be read.
    const NODE_OWN = /^(WATCH_REPORT_DEPENDENCIES$|NODE_)/;
    const reads = [];
    const real = process.env;
    process.env = new Proxy(real, { get(t, k) { if (typeof k === 'string' && !NODE_OWN.test(k)) reads.push(k); return Reflect.get(t, k); }, has(t, k) { if (typeof k === 'string' && !NODE_OWN.test(k)) reads.push('in ' + k); return Reflect.has(t, k); } });
    require(${JSON.stringify(AMBIENT_PRELOAD)});
    const out = {
      entry: require(${JSON.stringify(path.join(root, 'scripts', 'build-model-app.js'))}),
      other: require(${JSON.stringify(path.join(root, 'scripts', 'verify-model-app.js'))}),
      notScripts: require(${JSON.stringify(path.join(root, 'other', 'build-model-app.js'))}),
      indirect: require(${JSON.stringify(path.join(root, 'scripts', 'indirect.js'))}).viaOther,
    };
    process.env = real;
    process.stdout.write(JSON.stringify({ out, reads }));`;
  const run = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  assert.strictEqual(run.status, 0, run.stderr);
  const { out, reads } = JSON.parse(run.stdout);
  assert.deepStrictEqual(out.entry, { route: 'ambient', same: false, marker: true }, 'the build entry\'s import: the ambient host named, every other export the module\'s own');
  assert.deepStrictEqual(out.other, { route: 'engine', same: true, marker: true }, 'another entry\'s import is the module itself');
  assert.deepStrictEqual(out.notScripts, { route: 'engine', same: true, marker: true }, 'an entry of that name outside a scripts folder is not the build entry');
  assert.strictEqual(out.indirect, 'engine', 'another importer in the same folder is not touched');
  assert.deepStrictEqual(reads, [], 'the preload reads no environment');
});

test('the recorder hands no committed recording the ambient preload: each of the build command line runs the product\'s own route', () => {
  const { buildRoutePreloads, AMBIENT_PRELOAD: given, PLUGIN_DIR } = require('./helpers/route-oracle-recorder.js');
  const { buildRouteOf } = require('./record-route-oracle.js');
  assert.strictEqual(given, AMBIENT_PRELOAD);
  const root = require('./helpers/recordings-dir.js').recordingsDir('route-oracle');
  const count = { build: 0, product: 0, none: 0 };
  for (const operation of fs.readdirSync(root).filter((name) => fs.statSync(path.join(root, name)).isDirectory())) {
    for (const file of fs.readdirSync(path.join(root, operation)).filter((name) => name.endsWith('.jsonl'))) {
      const text = fs.readFileSync(path.join(root, operation, file), 'utf8');
      const header = JSON.parse(text.slice(0, text.indexOf('\n')));
      const { entry } = header.source;
      // Every recording was made on the product route (source.route 'product') and is replayed with nothing injected, as it was recorded.
      const route = buildRouteOf(header);
      const runsBuild = entry === 'scripts/build-model-app.js';
      const build = runsBuild && route === undefined;
      assert.deepStrictEqual(buildRoutePreloads(entry, route), build ? [AMBIENT_PRELOAD] : [], `${operation}/${file} (${entry})`);
      count[build ? 'build' : runsBuild ? 'product' : 'none'] += 1;
      if (!runsBuild) assert.throws(() => buildRoutePreloads(entry, 'ambient'), /chooses no build route/, `${operation}/${file}: no route is named for it`);
    }
  }
  assert.deepStrictEqual(count, { build: 0, product: 103, none: 17 }, '76 build, 7 data, 2 inline-verify and 18 plan recordings run the build command line on the product\'s own route; 17 others do not');
  const BUILD = 'scripts/build-model-app.js';
  assert.deepStrictEqual(buildRoutePreloads(BUILD, null), [], 'null: the product\'s own selection, nothing injected');
  const copy = path.join(path.dirname(PLUGIN_DIR), 'a-copy');
  assert.deepStrictEqual(buildRoutePreloads(BUILD, 'ambient', copy), [path.join(copy, path.relative(PLUGIN_DIR, AMBIENT_PRELOAD))], 'a plugin copy runs its own preload');
  for (const value of ['engine', 'Ambient', '', 'none', true]) assert.throws(() => buildRoutePreloads(BUILD, value), /a build route is/, JSON.stringify(value));
});

test('a recording made on the product route is given no build preload, whatever its operation', () => {
  const { buildRoutePreloads } = require('./helpers/route-oracle-recorder.js');
  const { buildRouteOf } = require('./record-route-oracle.js');
  const BUILD = 'scripts/build-model-app.js';
  const header = (entry, source = {}) => ({ source: { sha: 'x', entry, level: 'command-line', ...source } });
  // The recorder's switch (header source.route 'product') on the build command line: the product's own route, nothing injected.
  assert.strictEqual(buildRouteOf(header(BUILD, { route: 'product' })), null);
  assert.deepStrictEqual(buildRoutePreloads(BUILD, buildRouteOf(header(BUILD, { route: 'product' }))), []);
  assert.strictEqual(buildRouteOf(header(BUILD)), undefined, 'a build recording that names no route of its own keeps the ambient host');
  assert.deepStrictEqual(buildRoutePreloads(BUILD, buildRouteOf(header(BUILD))), [AMBIENT_PRELOAD]);
  // Another command line on the product route (the teardown recordings) is named no build route: buildRoutePreloads refuses one.
  for (const entry of ['scripts/teardown-model-app.js', 'scripts/verify-model-app.js']) {
    assert.strictEqual(buildRouteOf(header(entry, { route: 'product' })), undefined, entry);
    assert.deepStrictEqual(buildRoutePreloads(entry, buildRouteOf(header(entry, { route: 'product' }))), [], entry);
  }
});

test('a new recording is made only on the product route: a scenario module that does not name it is refused before anything runs', () => {
  const { sourceOf, SCENARIOS } = require('./record-route-oracle.js');
  // Without the refusal such a module's header would carry no source.route, buildRouteOf would answer undefined, and the recorder
  // would run the build command line through the ambient host's preload — the route the product no longer has.
  for (const mod of [{ entry: 'scripts/build-model-app.js' }, { entry: 'scripts/build-model-app.js', route: 'ambient' }, { entry: 'scripts/verify-model-app.js', route: '' }]) {
    assert.throws(() => sourceOf(mod, {}, 'x'), /records only on the product route/, JSON.stringify(mod));
  }
  let scenarios = 0;
  for (const operation of fs.readdirSync(SCENARIOS).filter((name) => fs.existsSync(path.join(SCENARIOS, name, 'scenarios.js')))) {
    const mod = require(path.join(SCENARIOS, operation, 'scenarios.js'));
    for (const scenario of Object.values(mod.scenarios)) {
      assert.strictEqual(sourceOf(mod, scenario, 'x').route, 'product', operation);
      scenarios += 1;
    }
  }
  assert.ok(scenarios >= 120, `${scenarios} committed scenarios record on the product route`);
});
