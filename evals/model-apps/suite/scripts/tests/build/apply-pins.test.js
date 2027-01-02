'use strict'; // @test area=build layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The apply half's pins (record-apply-pins.js), the parts quick enough to run on every change: the dispatcher's answers for the build,
// the retained export's reads of its caller's deps object, the build entry's rules and its --authorize refusals, and the engine's base64
// decode against Node's lenient one. The sweep and the
// capture table take minutes; `node scripts/tests/record-apply-pins.js --check` runs them.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runFolderNormaliser } = require('../helpers/run-folder.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const FIXTURES = path.join(SORTED_TESTS_DIR, 'fixtures', 'apply-pins');
// What a run prints names its folder whichever way it reached it (a temp folder under a short name or a link), so every stream is
// read with that folder as a token, as the recorder reads it.
const streams = (r, dir) => { const toRun = runFolderNormaliser(dir); return { stdout: toRun(r.stdout.replace(/\r\n/g, '\n')), stderr: toRun(r.stderr.replace(/\r\n/g, '\n')) }; };
const read = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };

test('the dispatcher answers app.build as it did, whatever it is handed', () => {
  const pinned = read('dispatcher.json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
    fs.writeFileSync(path.join(dir, 'string.json'), '"not an object"');
    fs.writeFileSync(path.join(dir, 'no-app.json'), '{"schemaVersion":2}');
    fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify([['app.build', '--spec', '@no-app.json', '--apply'], ['app.build']]));
    for (const [name, want] of Object.entries(pinned)) {
      const r = spawnSync(process.execPath, [path.join(PLUGIN, 'scripts', 'modelapps.js'), ...want.args], { cwd: dir, encoding: 'utf8', env });
      assert.deepEqual({ status: r.status, signal: r.signal, ...streams(r, dir) },
        { status: want.status, signal: want.signal, stdout: want.stdout, stderr: want.stderr }, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildModelApp reads its caller\'s deps, clock and draw in the pinned order, and returns the writer\'s own result', () => {
  const pinned = read('exports.json');
  for (const [which, want] of Object.entries(pinned)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-test-'));
    try {
      const r = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'apply-export-probe.js'), dir, which], { cwd: PLUGIN, encoding: 'utf8', env });
      const { stdout, stderr } = streams(r, dir);
      assert.equal(r.status, 0, stderr);
      assert.deepEqual(JSON.parse(stdout.trim()), want, which);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

// helpers/apply-selection-probe.js: each call reaches the implementation in place before its argument was read, as the code before the
// apply moved called it (a call reads its callee first); this answer is that code's. Which function the entry hands on to the
// changed-only flow and the engine's build deps is pinned with the capture table (record-apply-pins.js `captures`, its `handed` rows).
test('an apply selects its stderr writer, path.resolve and envelope maker before it reads their argument', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-test-'));
  try {
    const r = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'apply-selection-probe.js'), dir], { cwd: PLUGIN, encoding: 'utf8', env });
    const { stdout, stderr } = streams(r, dir);
    assert.equal(r.status, 0, stderr);
    assert.deepEqual(JSON.parse(stdout.trim()), {
      writer: { tag: 'selected-first', line: '⚠ probe: the identity check was inconclusive\n', receiver: 'stderr' },
      resolve: { tag: 'selected-first', value: 'probe-app', receiver: 'path' },
      confinedReader: 'probe-app',
      stopped: true,
      appDirReads: 1,
      envelope: {
        tag: 'installed-by-read-1',
        orgIdReadsAtCall: 2,
        identity: { orgId: 'org-probe', envUrl: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_probe', appId: 'app-probe', solutionUniqueName: 'S' },
        receiver: 'module',
      },
      changedOnly: 'full',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the build entry\'s rules answer as pinned: the --authorize grammar, the outcome classifier, the preflight reads, the export shapes', () => {
  const r = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'apply-rule-probe.js'), path.join(FIXTURES, 'rule-cases.json')], { cwd: PLUGIN, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim());
  const pinned = read('rules.json');
  for (const key of Object.keys(pinned)) assert.deepEqual(got[key], pinned[key], key);
  assert.deepEqual(Object.keys(got), Object.keys(pinned));
});

test('the command line refuses each malformed --authorize key as pinned, before it reads an identity', () => {
  const pinned = read('authorize.json');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({
      schemaVersion: 2, solution: { uniqueName: 'Desk', publisherPrefix: 'new' }, app: { name: 'Desk' },
      entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [{ schemaName: 'new_salary', type: 'money', displayName: 'Salary' }] }],
      views: [{ entity: 'new_ticket', name: 'Open', reconcile: 'declared', columns: ['new_name'] }],
    }));
    for (const [name, want] of Object.entries(pinned)) {
      const r = spawnSync(process.execPath, [path.join(PLUGIN, 'scripts', 'build-model-app.js'), '--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', ...want.args], { cwd: dir, encoding: 'utf8', timeout: 60000, env });
      assert.deepEqual({ status: r.status, signal: r.signal, ...streams(r, dir) }, { status: want.status, signal: want.signal, stdout: want.stdout, stderr: want.stderr }, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine decodes a file\'s base64 text as Node\'s Buffer did, for every pinned input', () => {
  const { decodeBase64, encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
  const pinned = read('base64.json');
  for (const [name, { input, hex }] of Object.entries(pinned.decode)) {
    assert.equal(Array.from(decodeBase64(input), (b) => b.toString(16).padStart(2, '0')).join(''), hex, name);
  }
  // The translation export's reader is handed the lease's own bytes, and encodes them as Buffer did. (A value that is not bytes — a
  // string, an array, an ArrayBuffer, which Buffer.from coerced — is refused now; nothing hands one.)
  assert.equal(encodeBase64(Buffer.from([0, 1, 2, 250, 255])), pinned.encode.buffer.base64);
  assert.equal(encodeBase64(new Uint8Array([104, 105])), pinned.encode.uint8array.base64);
  for (const name of ['arraybuffer', 'string-utf8', 'number', 'null']) {
    assert.throws(() => encodeBase64({ arraybuffer: new Uint8Array([1]).buffer, 'string-utf8': 'h', number: 42, null: null }[name]), { name: 'SupportError' }, name);
  }
});
