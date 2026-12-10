'use strict';
// What a vendored SDK's `toSafeError` makes of every code in an enumerated code table (scripts/_vendor-build/sdk-codes.js), and
// where that differs from what the table says it should be:
//   - a THROWN code projects as itself, with the table's message and the table's evidence fields (phase, recoverable, transient,
//     unknown) when the row has them;
//   - a code the SDK only REPORTS (in a result, never thrown) is not one a thrown error may name, so it becomes SDK_UNKNOWN_ERROR;
//   - a code only an error the SDK MINTED may carry (MINTED_ONLY) becomes SDK_UNKNOWN_ERROR on any other error, the plain
//     SdkError these checks build included.
// `status`, the catalog's own classification, is not part of the safe projection.
//
// Run as a program (`node safe-error-projection.js <vendor-dir>`, the table as JSON on stdin) it loads THAT directory's bundle in a
// process of its own: a second SDK core in the test's process would share the `window` the first one's adapters installed.
const fs = require('node:fs');
const path = require('node:path');

const NODE_FILE = 'cds-maker-sdk.node.cjs';
const CORE_FILE = 'cds-maker-sdk.v2.core.cjs';
const UNKNOWN = { code: 'SDK_UNKNOWN_ERROR', message: 'The operation failed.' };
// A message the projection must never carry: a thrown error's own words are not safe text.
const PRIVATE_TEXT = 'private text the projection must not carry';
// PUSH_SAVED_NOT_RECORDED (later SDK commits) says a write was saved, so the SDK's toSafeError projects it as itself only on the
// error a push minted for its own acknowledged writes, and as SDK_UNKNOWN_ERROR on any other error carrying the code.
const MINTED_ONLY = new Set(['PUSH_SAVED_NOT_RECORDED']);

function expectedProjection(code, row) {
  if (!row.thrown || MINTED_ONLY.has(code)) return UNKNOWN;
  const { thrown, status, ...safe } = row;
  return { code, ...safe };
}

// Key order is the SDK's business, so both sides are compared with their keys sorted.
function canonical(value) {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

function projectionDifferences(sdk, codes) {
  const differences = [];
  for (const [code, row] of Object.entries(codes)) {
    const got = JSON.parse(JSON.stringify(sdk.toSafeError(new sdk.SdkError(code, PRIVATE_TEXT))));
    const want = expectedProjection(code, row);
    if (canonical(got) !== canonical(want)) differences.push(`${code}: toSafeError gives ${canonical(got)}, the table says ${canonical(want)}`);
  }
  return differences;
}

// The adapters file is required first, as host/sdk-bundle.js does (an older bundle's adapters install the headless `window` its core reads at load).
function loadVendored(vendorDir) {
  const adapters = require(path.join(vendorDir, NODE_FILE));
  const core = require(path.join(vendorDir, CORE_FILE));
  return { ...core, ...adapters };
}

module.exports = { projectionDifferences, expectedProjection, loadVendored };

if (require.main === module) {
  const codes = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(projectionDifferences(loadVendored(path.resolve(process.argv[2])), codes)));
}
