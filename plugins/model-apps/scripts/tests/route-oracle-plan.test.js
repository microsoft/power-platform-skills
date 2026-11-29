'use strict';
// The plan recordings of the route oracle (evals/.../route-oracle/plan, scenarios in fixtures/route-oracle/plan/scenarios.js):
// the build command line's dry run and --preview-push, recorded on the product's own host selection. record-route-oracle.js
// --check replays them byte for byte; this file pins what a dry run must never do whatever host runs it — send a write, change
// the app folder, or leave a temporary folder behind — and that each is a recording of the product's selection, so a later
// change of route is measured against them rather than re-recorded around.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(require('./helpers/recordings-dir.js').recordingsDir('route-oracle'), 'plan');
const { scenarios } = require('./fixtures/route-oracle/plan/scenarios.js');

function read(name) {
  const [header, ...events] = fs.readFileSync(path.join(ROOT, `${name}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { header, events };
}
const recorded = () => fs.readdirSync(ROOT).filter((f) => f.endsWith('.jsonl')).map((f) => f.replace(/\.jsonl$/, '')).sort();
const sha256 = (text) => require('crypto').createHash('sha256').update(text, 'utf8').digest('hex');

test('every plan scenario is recorded, on the build command line, with the product\'s own host selection', () => {
  assert.deepStrictEqual(recorded(), Object.keys(scenarios).sort());
  for (const name of recorded()) {
    const { source } = read(name).header;
    assert.deepStrictEqual([source.entry, source.selection], ['scripts/build-model-app.js', 'product'], name);
  }
});

test('a dry run sends no write: every request it sends is a GET', () => {
  for (const name of recorded()) {
    const writes = read(name).events.filter((e) => e.ev === 'send' && e.method !== 'GET').map((e) => e.op);
    assert.deepStrictEqual(writes, [], name);
  }
});

// The run folder holds the app folder (and, for a linked workspace, the workspace beside it). After the run every file in it is
// the file the run started with — same path, same bytes (a large file is recorded by its digest) — and none is added.
test('a dry run leaves the app folder as it found it and no temporary folder behind', () => {
  for (const name of recorded()) {
    const { header, events } = read(name);
    const before = new Map(header.inputs.files.map((f) => [f.path, f.text !== undefined ? sha256(f.text) : f.base64 !== undefined ? require('crypto').createHash('sha256').update(Buffer.from(f.base64, 'base64')).digest('hex') : null]));
    const after = new Map(events.filter((e) => e.ev === 'file').map((e) => [e.path, e.sha256 || sha256(e.text)]));
    assert.deepStrictEqual([...after.keys()].sort(), [...before.keys()].sort(), `${name}: the files in the run folder`);
    for (const [file, digest] of after) assert.strictEqual(digest, before.get(file), `${name}: ${file} changed`);
    for (const ev of ['temp-left', 'home-left']) assert.deepStrictEqual(events.find((e) => e.ev === ev).entries, [], `${name}: ${ev}`);
    assert.deepStrictEqual(events.find((e) => e.ev === 'end'), { ev: 'end', status: 0 }, `${name}: a dry run ends 0, whatever it could read`);
  }
});

test('a push preview attempts no write and reports what it previewed', () => {
  const previews = recorded().filter((n) => n.startsWith('preview-'));
  assert.deepStrictEqual(previews, ['preview-app', 'preview-form', 'preview-nothing', 'preview-view']);
  for (const name of previews) {
    const out = JSON.parse(read(name).events.filter((e) => e.ev === 'stdout').map((e) => e.text).join(''));
    assert.strictEqual(out.pushPreview.writeAttempts, 0, name);
    assert.ok(out.pushPreview.previews.length > 0, `${name}: something was previewed`);
  }
  for (const name of recorded().filter((n) => !n.startsWith('preview-'))) {
    const out = JSON.parse(read(name).events.filter((e) => e.ev === 'stdout').map((e) => e.text).join(''));
    assert.strictEqual(out.pushPreview, undefined, `${name}: no preview unless asked`);
  }
});

test('a folder bound to another environment is named on the dry run, which still plans', () => {
  const { events } = read('plan-folder-elsewhere');
  const stderr = events.filter((e) => e.ev === 'stderr').map((e) => e.text).join('');
  assert.match(stderr, /workspace belongs to: https:\/\/fabrikam\.crm\.dynamics\.com/);
  assert.match(stderr, /dry run — 0 to create, 6 already present/);
});
