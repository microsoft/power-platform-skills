'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// An unnamed apply on the real command line, as a maker runs it: build-model-app.js in its own process. Node builds have one route, the
// build engine, chosen by the selector (engine/build/host-select.js) from the invocation alone. No environment variable chooses it: a
// build-route variable left in a maker's shell, whatever it holds, is never read and changes nothing — the run selects the engine and ends
// exactly as the same run with no such variable does.
//
// The child is shut off from every service (helpers/no-service-preload.js: no az, no pac, no connection), so the apply stops at its sign-in
// check; a passive witness (helpers/selection-witness-preload.js) notes what the product's own selection chose and every look-up of a
// build-route variable name, by anyone in the process.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ENTRY = path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js');
const NO_SERVICE = path.join(SORTED_TESTS_DIR, 'helpers', 'no-service-preload.js');
const WITNESS = path.join(SORTED_TESTS_DIR, 'helpers', 'selection-witness-preload.js');
const VARIABLE = 'POWER_PLATFORM_SKILLS_MODEL_APPS_BUILD_ROUTE';
const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Route Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
};

// One apply in a child of its own: its own temporary folder and home, a PATH with nothing on it, telemetry opted out, and `value` as the
// build-route variable (`undefined`: not set at all).
function apply(t, value, extra = []) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'build-route-ignored-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = (name) => { const at = path.join(root, name); fs.mkdirSync(at, { recursive: true }); return at; };
  const [app, home, temp, bin] = ['app', 'home', 'temp', 'bin'].map(dir);
  fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(SPEC, null, 2)}\n`);
  const logs = { noService: path.join(root, 'no-service.json'), witness: path.join(root, 'witness.json') };
  const env = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT']) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    PATH: bin,
    TEMP: temp, TMP: temp, TMPDIR: temp, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    NO_SERVICE_LOG: logs.noService, SELECTION_WITNESS_LOG: logs.witness,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    ...(value === undefined ? {} : { [VARIABLE]: value }),
  });
  const res = spawnSync(process.execPath, ['--require', NO_SERVICE, '--require', WITNESS, ENTRY, '--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', '--apply', '--non-interactive', ...extra], { cwd: app, env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const witness = JSON.parse(read(logs.witness) || '{}');
  const local = (text) => String(text).split(root).join('<root>');
  return {
    outcome: { status: res.status, stdout: local(res.stdout), stderr: local(res.stderr), attempts: JSON.parse(read(logs.noService) || '[]') },
    selections: witness.selections, routeReads: witness.routeReads,
  };
}

test('an unnamed apply selects the build engine, and a build-route variable of any value is never read and changes nothing', (t) => {
  const unset = apply(t, undefined);
  assert.deepStrictEqual(unset.selections, [{ named: false, route: 'engine' }], 'with no variable set: the engine');
  assert.ok(unset.outcome.attempts.length > 0 && unset.outcome.status !== 0, `the apply went on to its sign-in check (control): ${JSON.stringify(unset.outcome)}`);
  for (const value of ['engine', 'ambient', '', 'Ambient', ' ambient', 'ambient\n', '1', 'engine,ambient', 'sk-live-0123456789abcdef']) {
    const run = apply(t, value);
    const label = `${VARIABLE}=${JSON.stringify(value)}`;
    assert.deepStrictEqual(run.selections, [{ named: false, route: 'engine' }], `${label}: the engine is selected`);
    assert.deepStrictEqual(run.routeReads, [], `${label}: no build-route variable is read`);
    assert.deepStrictEqual(run.outcome, unset.outcome, `${label}: the run ends as it does with no variable`);
  }
  assert.deepStrictEqual(unset.routeReads, [], 'with no variable set: none is looked up either');
});

test('a data-stage apply selects the build engine too, whatever the variable holds', (t) => {
  const unset = apply(t, undefined, ['--stage', 'data']);
  assert.deepStrictEqual(unset.selections, [{ named: false, route: 'engine' }]);
  const run = apply(t, 'ambient', ['--stage', 'data']);
  assert.deepStrictEqual([run.selections, run.routeReads, run.outcome], [[{ named: false, route: 'engine' }], [], unset.outcome]);
});
