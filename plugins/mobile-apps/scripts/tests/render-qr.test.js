'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

const {
  EC_M_BLOCKS,
  encodeQr,
  formatInfoBits,
  qrToPng,
  renderQrPngFile,
  versionInfoBits,
} = require('../render-qr');

const RENDER_QR_SCRIPT = path.resolve(__dirname, '../render-qr.js');
const APP_DOCS_SCRIPT = path.resolve(__dirname, '../app-docs.js');

/** Parses a 1-bit grayscale PNG buffer and returns `{ width, height, pixel(x, y) }`. */
function decode1BitPng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(buf.subarray(0, 8), sig, 'valid PNG signature');

  let offset = 8;
  let width = 0;
  let height = 0;
  const idatParts = [];
  let sawIend = false;

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 1, '1-bit depth');
      assert.equal(data[9], 0, 'grayscale color type');
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
    }
  }
  assert.ok(sawIend, 'PNG must terminate with IEND');

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = Math.ceil(width / 8);
  assert.equal(raw.length, (rowBytes + 1) * height);

  return {
    width,
    height,
    // Returns 1 for white, 0 for black (1-bit grayscale convention).
    pixel(x, y) {
      const rowStart = y * (rowBytes + 1);
      assert.equal(raw[rowStart], 0, 'filter type None');
      return (raw[rowStart + 1 + (x >>> 3)] >>> (7 - (x & 7))) & 1;
    },
  };
}

test('ISO/IEC 18004 Level M capacity table, format info, and version info match the standard', () => {
  // Annex C Table C.1 — Level M format strings for masks 0..7
  const expectedFormatM = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
  for (let mask = 0; mask < 8; mask += 1) {
    assert.equal(formatInfoBits(mask), expectedFormatM[mask], `format info mask ${mask}`);
  }

  // Annex D Table D.1 — spot checks for version info strings (v7..v20)
  assert.equal(versionInfoBits(7), 0x07c94);
  assert.equal(versionInfoBits(8), 0x085bc);
  assert.equal(versionInfoBits(10), 0x0a4d3);
  assert.equal(versionInfoBits(20), 0x149a6);

  // Every version's (data + EC) codewords must match the exact free module capacity.
  for (let v = 1; v <= 20; v += 1) {
    const [ec, g1, d1, g2, d2] = EC_M_BLOCKS[v];
    const tableTotal = g1 * d1 + g2 * d2 + ec * (g1 + g2);
    const size = v * 4 + 17;
    const alignCount = v === 1 ? 0 : Math.floor(v / 7) + 2;
    const alignModules = v === 1 ? 0 : (alignCount * alignCount - 3) * 25 - (alignCount - 2) * 10;
    const timingModules = 2 * (size - 16);
    const finderAndFormat = 3 * 64 + 31;
    const versionModules = v >= 7 ? 36 : 0;
    const freeModules = size * size - finderAndFormat - timingModules - alignModules - versionModules;
    assert.equal(tableTotal, Math.floor(freeModules / 8), `version ${v} total codewords`);
  }
});

test('renders a valid 1-bit grayscale PNG with quiet zone and finder patterns across URL lengths', () => {
  for (const [text, expectedMinVersion] of [
    ['http://192.168.1.42:19006/', 2],
    ['https://example-8081.example.devtunnels.ms/?tenant=00000000-0000-4000-8000-000000000000', 6],
    ['https://contoso.example/connect?' + 'k=0123456789'.repeat(20), 10],
    ['https://contoso.example/app?name=Caf\u00e9-\u6771\u4eac', 3],
  ]) {
    const qr = encodeQr(text);
    assert.ok(qr.version >= expectedMinVersion, `${text.length} chars should use >= v${expectedMinVersion}`);
    const png = qrToPng(qr, { scale: 4, margin: 4 });
    const img = decode1BitPng(png);
    const expectedWidth = (qr.size + 8) * 4;
    assert.equal(img.width, expectedWidth);
    assert.equal(img.height, expectedWidth);

    // Outer 4-module quiet zone must be pure white (1).
    for (let x = 0; x < img.width; x += 1) {
      assert.equal(img.pixel(x, 0), 1);
      assert.equal(img.pixel(x, img.height - 1), 1);
    }
    // Top-left finder pattern center (module 3,3) is dark (0) and its 1-module ring (module 1,1) is white (1).
    assert.equal(img.pixel((4 + 3) * 4, (4 + 3) * 4), 0, 'finder center is black');
    assert.equal(img.pixel((4 + 1) * 4, (4 + 1) * 4), 1, 'finder inner ring is white');
    assert.equal(img.pixel((4 + 0) * 4, (4 + 0) * 4), 0, 'finder outer border is black');
  }
});

test('CLI creates missing parent directories and integrates cleanly with app-docs.js', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'render-qr-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const qrPath = path.join(root, '.expo', 'metro-qr.png');
  const lanUrl = 'http://192.168.1.42:19006/';
  const cli = spawnSync(process.execPath, [RENDER_QR_SCRIPT, '--text', lanUrl, '--output', qrPath], {
    encoding: 'utf8',
  });
  assert.equal(cli.status, 0, cli.stderr);
  const meta = JSON.parse(cli.stdout);
  assert.equal(meta.status, 'ok');
  assert.equal(meta.version, 2);
  assert.ok(fs.existsSync(qrPath), 'PNG written into newly created .expo/');

  // Feed the generated PNG straight into app-docs.js and verify the HTML plan embeds it.
  const initJson = path.join(root, 'init.json');
  fs.writeFileSync(initJson, JSON.stringify({ appName: 'QR Test App', dataPlatform: 'unknown', buildOrder: 'screens-first' }));
  assert.equal(
    spawnSync(process.execPath, [APP_DOCS_SCRIPT, '--working-dir', root, 'init', '--json-file', initJson], { encoding: 'utf8' }).status,
    0,
  );
  const phone = spawnSync(process.execPath, [
    APP_DOCS_SCRIPT, '--working-dir', root, 'phone', '--stage', 'qr', '--qr-image', qrPath, '--qr-url', lanUrl,
  ], { encoding: 'utf8' });
  assert.equal(phone.status, 0, phone.stderr);
  const html = fs.readFileSync(path.join(root, 'docs', 'create-app-plan.html'), 'utf8');
  assert.match(html, /data:image\/png;base64,iVBORw0KGgo/);
});

test('rejects empty, oversized, or malformed arguments with exit code 1', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'render-qr-err-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, 'out.png');

  assert.throws(() => renderQrPngFile({ text: '', output: out }), /non-empty/);
  assert.throws(() => renderQrPngFile({ text: 'http://localhost:8081', output: '   ' }), /non-empty/);
  assert.throws(() => renderQrPngFile({ text: 'a'.repeat(700), output: out }), /maximum supported/);
  assert.throws(() => renderQrPngFile({ text: 'http://localhost:8081', output: out, scale: 0 }), /--scale/);

  for (const args of [
    [],
    ['--text', 'http://localhost:8081'],
    ['--output', out],
    ['--text', 'http://localhost:8081', '--output', out, '--margin', ''],
    ['--text', 'http://localhost:8081', '--output', out, '--scale', '8px'],
    ['--bogus'],
  ]) {
    const run = spawnSync(process.execPath, [RENDER_QR_SCRIPT, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 1, args.join(' '));
  }
});
