'use strict'; // @test area=build layer=root kind=guard
// How a test puts a build on the old route seam (helpers/old-route-seam.js) now that the product has one build route and reads no
// setting: in this process through loadCli's `requires` (oldRouteSeam, or a file-wide useOldRouteSeam the command harnesses read) and in
// a child through one test-only `--require` preload that targets the build entry's own import of its host choice
// (helpers/old-route-seam-preload.js). These tests hold that the seam replaces that one export and nothing else, that every use names why,
// that the preload touches nothing but that one import, and that no committed recording is replayed on it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const select = require('../host/build-host-select.js');
const { seamSelector, oldRouteSeam, oldRouteHost, seamRequires, SEAM_PRELOAD } = require('./helpers/old-route-seam.js');

const hosts = (asked) => ({ engine: () => { asked.push('engine'); return ENGINE; }, plan: () => { asked.push('plan'); return PLAN; } });
const ENGINE = Object.freeze({ host: 'engine' });
const PLAN = Object.freeze({ host: 'plan' });

test('the seam answers its own host for every invocation and never asks for the engine or the plan host; the product never answers it', () => {
  for (const opts of [{ apply: true }, { apply: false }, { apply: true, previewPush: true }]) {
    const asked = [];
    const host = seamSelector().buildHostOf({ opts }, hosts(asked));
    assert.strictEqual(host, oldRouteHost(), JSON.stringify(opts));
    assert.strictEqual(host.testSeam, true);
    assert.deepStrictEqual(asked, [], `${JSON.stringify(opts)}: no product host is asked for`);
  }
  // Control: the product's own choice, from the invocation alone, is never the seam, and an input naming the seam's host is refused.
  assert.strictEqual(select.buildHostOf({ opts: { apply: true } }, hosts([])), ENGINE);
  assert.strictEqual(select.buildHostOf({ opts: { apply: false } }, hosts([])), PLAN);
  assert.throws(() => select.buildHostOf({ opts: { apply: true }, host: oldRouteHost() }, hosts([])), { code: 'build-host-refused' });
  assert.throws(() => select.buildHostOf({ opts: { apply: true, previewPush: true } }, hosts([])), { code: 'build-host-refused' });
});

test('the loadCli requires replace the host choice module with its own exports, only buildHostOf replaced, and only with a reason', () => {
  const given = oldRouteSeam('a reason long enough to say why')['./host/build-host-select.js'];
  assert.deepStrictEqual(Object.keys(given).sort(), Object.keys(select).sort());
  for (const key of Object.keys(select)) if (key !== 'buildHostOf') assert.strictEqual(given[key], select[key], key);
  assert.notStrictEqual(given.buildHostOf, select.buildHostOf);
  for (const reason of [undefined, '', 'short', 42]) assert.throws(() => oldRouteSeam(reason), /reason/, JSON.stringify(reason));
  assert.deepStrictEqual(seamRequires(false), {}, 'a harness adds nothing for a build that is not on the seam');
  assert.deepStrictEqual(seamRequires(), {}, 'this file did not opt in, so the harnesses default to the product\'s own choice');
});

// A plugin-shaped folder: an entry named like the build command, its host choice, a look-alike entry and another importer of the module.
function shapedPlugin() {
  const root = makeTempDir('old-route-seam-');
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(path.join(scripts, 'host'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other', 'host'), { recursive: true });
  const choice = "exports.buildHostOf = () => 'engine'; exports.marker = {};";
  fs.writeFileSync(path.join(scripts, 'host', 'build-host-select.js'), choice);
  fs.writeFileSync(path.join(root, 'other', 'host', 'build-host-select.js'), choice);
  const named = "(h) => (h && h.testSeam === true ? 'seam' : h)";
  const probe = (spec) => `const s = require(${JSON.stringify(spec)}); const raw = require(require.resolve(${JSON.stringify(spec)})); module.exports = { route: (${named})(s.buildHostOf({ opts: { apply: true } }, {})), same: s === raw, marker: s.marker === raw.marker };`;
  fs.writeFileSync(path.join(scripts, 'build-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(scripts, 'verify-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(root, 'other', 'build-model-app.js'), probe('./host/build-host-select.js'));
  fs.writeFileSync(path.join(scripts, 'indirect.js'), `require('./build-model-app.js'); const s = require('./host/build-host-select.js'); module.exports = { viaOther: s.buildHostOf({ opts: { apply: true } }, {}) };`);
  return root;
}

test('the child preload puts the build entry\'s own host choice import on the seam and nothing else, reading no environment', () => {
  const root = shapedPlugin();
  const code = `
    // Node's own module loader asks for its settings as each module loads (WATCH_REPORT_DEPENDENCIES, NODE_*); nothing else may be read.
    const NODE_OWN = /^(WATCH_REPORT_DEPENDENCIES$|NODE_)/;
    const reads = [];
    const real = process.env;
    process.env = new Proxy(real, { get(t, k) { if (typeof k === 'string' && !NODE_OWN.test(k)) reads.push(k); return Reflect.get(t, k); }, has(t, k) { if (typeof k === 'string' && !NODE_OWN.test(k)) reads.push('in ' + k); return Reflect.has(t, k); } });
    require(${JSON.stringify(SEAM_PRELOAD)});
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
  assert.deepStrictEqual(out.entry, { route: 'seam', same: false, marker: true }, 'the build entry\'s import: the seam\'s host, every other export the module\'s own');
  assert.deepStrictEqual(out.other, { route: 'engine', same: true, marker: true }, 'another entry\'s import is the module itself');
  assert.deepStrictEqual(out.notScripts, { route: 'engine', same: true, marker: true }, 'an entry of that name outside a scripts folder is not the build entry');
  assert.strictEqual(out.indirect, 'engine', 'another importer in the same folder is not touched');
  assert.deepStrictEqual(reads, [], 'the preload reads no environment');
});

test('the recorder hands no committed recording the seam preload: each of the build command line runs the product\'s own route', () => {
  const { buildRoutePreloads, SEAM_PRELOAD: given, PLUGIN_DIR } = require('./helpers/route-oracle-recorder.js');
  const { buildRouteOf } = require('./record-route-oracle.js');
  assert.strictEqual(given, SEAM_PRELOAD);
  const root = require('./helpers/recordings-dir.js').recordingsDir('route-oracle');
  const count = { seam: 0, product: 0, none: 0 };
  for (const operation of fs.readdirSync(root).filter((name) => fs.statSync(path.join(root, name)).isDirectory())) {
    for (const file of fs.readdirSync(path.join(root, operation)).filter((name) => name.endsWith('.jsonl'))) {
      const text = fs.readFileSync(path.join(root, operation, file), 'utf8');
      const header = JSON.parse(text.slice(0, text.indexOf('\n')));
      const { entry } = header.source;
      // Every recording was made on the product route (source.route 'product') and is replayed with nothing injected, as it was recorded.
      const route = buildRouteOf(header);
      const runsBuild = entry === 'scripts/build-model-app.js';
      const seam = runsBuild && route === undefined;
      assert.deepStrictEqual(buildRoutePreloads(entry, route), seam ? [SEAM_PRELOAD] : [], `${operation}/${file} (${entry})`);
      count[seam ? 'seam' : runsBuild ? 'product' : 'none'] += 1;
      if (!runsBuild) assert.throws(() => buildRoutePreloads(entry, 'seam'), /chooses no build host/, `${operation}/${file}: no route is named for it`);
    }
  }
  assert.deepStrictEqual(count, { seam: 0, product: 103, none: 17 }, '76 build, 7 data, 2 inline-verify and 18 plan recordings run the build command line on the product\'s own route; 17 others do not');
  const BUILD = 'scripts/build-model-app.js';
  assert.deepStrictEqual(buildRoutePreloads(BUILD, null), [], 'null: the product\'s own choice, nothing injected');
  const copy = path.join(path.dirname(PLUGIN_DIR), 'a-copy');
  assert.deepStrictEqual(buildRoutePreloads(BUILD, 'seam', copy), [path.join(copy, path.relative(PLUGIN_DIR, SEAM_PRELOAD))], 'a plugin copy runs its own preload');
  for (const value of ['engine', 'ambient', 'Seam', '', 'none', true]) assert.throws(() => buildRoutePreloads(BUILD, value), /a build route is/, JSON.stringify(value));
});

test('a recording made on the product route is given no build preload, whatever its operation', () => {
  const { buildRoutePreloads } = require('./helpers/route-oracle-recorder.js');
  const { buildRouteOf } = require('./record-route-oracle.js');
  const BUILD = 'scripts/build-model-app.js';
  const header = (entry, source = {}) => ({ source: { sha: 'x', entry, level: 'command-line', ...source } });
  // The recorder's switch (header source.route 'product') on the build command line: the product's own route, nothing injected.
  assert.strictEqual(buildRouteOf(header(BUILD, { route: 'product' })), null);
  assert.deepStrictEqual(buildRoutePreloads(BUILD, buildRouteOf(header(BUILD, { route: 'product' }))), []);
  assert.strictEqual(buildRouteOf(header(BUILD)), undefined, 'a build recording that names no route of its own would be replayed on the seam');
  assert.deepStrictEqual(buildRoutePreloads(BUILD, buildRouteOf(header(BUILD))), [SEAM_PRELOAD]);
  // Another command line on the product route (the teardown recordings) is named no build route: buildRoutePreloads refuses one.
  for (const entry of ['scripts/teardown-model-app.js', 'scripts/verify-model-app.js']) {
    assert.strictEqual(buildRouteOf(header(entry, { route: 'product' })), undefined, entry);
    assert.deepStrictEqual(buildRoutePreloads(entry, buildRouteOf(header(entry, { route: 'product' }))), [], entry);
  }
});

test('a new recording is made only on the product route: a scenario module that does not name it is refused before anything runs', () => {
  const { sourceOf, SCENARIOS } = require('./record-route-oracle.js');
  // Without the refusal such a module's header would carry no source.route, buildRouteOf would answer undefined, and the recorder
  // would run the build command line on the seam — a construction the product no longer has.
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