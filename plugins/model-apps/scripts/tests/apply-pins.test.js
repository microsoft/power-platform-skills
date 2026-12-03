'use strict'; // @test area=build layer=entry kind=pin
// The apply half's pins (record-apply-pins.js), the parts quick enough to run on every change: the dispatcher's answers for the build,
// the retained export's reads of its caller's deps object, and the engine's base64 decode against Node's lenient one. The sweep and the
// capture table take minutes; `node scripts/tests/record-apply-pins.js --check` runs them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(__dirname, '..', '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'apply-pins');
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
      assert.deepEqual({ status: r.status, signal: r.signal, stdout: r.stdout.replace(/\r\n/g, '\n'), stderr: r.stderr.replace(/\r\n/g, '\n') },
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
      const r = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'apply-export-probe.js'), dir, which], { cwd: PLUGIN, encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout.trim()), want, which);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the engine decodes a file\'s base64 text as Node\'s Buffer did, for every pinned input', () => {
  const { decodeBase64, encodeBase64 } = require('../../engine/support/base64.js');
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
