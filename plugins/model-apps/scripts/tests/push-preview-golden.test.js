'use strict'; // @test area=build layer=unit kind=golden
// `--preview-push` (lib/push-preview.js): what a push of each prepared artifact would do, read in a throwaway folder over a read-only
// client. Pinned here as a golden of plain data, captured from the module before it took its folder and its SDK loader as ports, so a
// change that alters one finding, one projected field, one SDK call or its order, or when the folder is made and removed fails: each
// case's SDK is scripted through the module's own `deps.makerSdk` seam and its every call traced, beside the folder's make and
// remove (engine/tests/helpers/push-preview-vectors.js). The comparison ignores how git checked the golden out (LF or CRLF).
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { assertGolden, normalizeEol, GOLDEN_DIR } = require('./helpers/golden.js');
const { pushPreviewCases, pushPreviewVectors } = require('../../engine/tests/helpers/push-preview-vectors.js');

const NAME = 'push-preview-vectors.json';
const vectorText = (v) => `${[
  JSON.stringify({ constants: v.constants }),
  ...v.run.map((r) => JSON.stringify(r)),
  ...v.staged.map((s) => JSON.stringify(s)),
  ...v.validate.map((x) => JSON.stringify({ validate: x })),
  ...v.plans.map((x) => JSON.stringify({ plan: x })),
  ...v.summaries.map((x) => JSON.stringify({ summary: x })),
].join('\n')}\n`;

// The Node folder: lib/temp-workspace.js's maker and fs.rmSync, both traced and neither touching the disk. The maker is replaced
// before the module is loaded (it may take it at load), and fs.rmSync is replaced for the case's own folder only.
function nodeObserver() {
  const observe = { trace: [] };
  const temp = require('../lib/temp-workspace.js');
  let n = 0;
  temp.makeTempWorkspace = (prefix) => {
    n += 1;
    observe.made = path.join('no-such-root', `${prefix}${n}`);
    observe.trace.push(`make ${prefix}`);
    return observe.made;
  };
  const rmSync = fs.rmSync;
  fs.rmSync = (dir, options) => {
    if (dir !== observe.made) return rmSync(dir, options);
    observe.trace.push(`remove <ws>${JSON.stringify(options) === '{"recursive":true,"force":true}' ? '' : ` ${JSON.stringify(options)}`}`);
    if (observe.removeFails) throw new Error('EBUSY');
    return undefined;
  };
  return observe;
}

test('the push preview findings, projections, SDK calls and throwaway folder match the golden (Node)', async () => {
  const observe = nodeObserver();
  assertGolden(NAME, vectorText(await pushPreviewVectors(require('../lib/push-preview.js'), pushPreviewCases(), observe)));
});

test('the golden compares the same under a CRLF checkout', () => {
  const lf = fs.readFileSync(path.join(GOLDEN_DIR, NAME), 'utf8').replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.notEqual(crlf, lf);
  assert.equal(normalizeEol(crlf), lf);
  assert.equal(normalizeEol(lf), lf);
});
