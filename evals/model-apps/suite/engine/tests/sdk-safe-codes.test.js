'use strict'; // @test area=architecture layer=unit kind=guard
// engine/sdk-safe-codes.json pins the maker SDK's own table of safe error messages: the codes its toSafeError projects as
// themselves (the rest become SDK_UNKNOWN_ERROR), each with the fixed message the SDK gives it. Under `diagnostics: 'safe'` the
// engine takes the message for an SDK error from this pinned copy, never from the object toSafeError returned — so a substitute
// SDK, or a getter on what it returns, cannot put any text into an envelope. This test re-reads the vendored bundle and fails
// when its table and the pinned copy differ, so a vendored SDK update refreshes the pin in the same change.

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const VENDORED = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.v2.core.cjs');
const PINNED = path.join(PLUGIN_ROOT, 'engine', 'sdk-safe-codes.json');

// The bundle's table is minified object-literal text, one entry per code, e.g.
//   AMBIGUOUS_ARTIFACT:{message:"More than one row matches …",thrown:!0},…,X:{message:"…",thrown:!0,unknown:!0,phase:"send"}
// where `!0` is true and `!1` false. Only `thrown: true` entries are projected as their own code (the SDK's hW), so only those are
// pinned; `unknown` is the one other field the projection copies from the table (bW). A message is a JSON string literal.
function readVendoredTable() {
  const text = fs.readFileSync(VENDORED, 'utf8');
  // Found by its first entry, not its name: the minifier renames the table with every SDK update (`var Lb={` became `var Cs={`).
  const found = /var [\w$]+=\{AMBIGUOUS_ARTIFACT:\{message:/.exec(text);
  assert.ok(found, 'the vendored SDK still declares its safe-message table');
  const start = found.index;
  const end = text.indexOf('};', start);
  const body = text.slice(start, end);
  const entry = /([A-Z][A-Z0-9_]*):\{message:("(?:[^"\\]|\\.)*"),thrown:(!0|!1)((?:,[a-z]+:(?:!0|!1|"[^"]*"))*)\}/g;
  const table = {};
  let count = 0;
  for (const m of body.matchAll(entry)) {
    count += 1;
    if (m[3] !== '!0') continue;
    const pinned = { message: JSON.parse(m[2]) };
    const unknown = /,unknown:(!0|!1)/.exec(m[4]);
    if (unknown) pinned.unknown = unknown[1] === '!0';
    table[m[1]] = pinned;
  }
  assert.equal(count, (body.match(/:\{message:"/g) || []).length, 'every entry of the table was read');
  return table;
}

test('the pinned SDK safe codes are exactly the thrown codes of the vendored SDK, with its fixed messages', () => {
  const vendored = readVendoredTable();
  if (process.env.UPDATE_SDK_SAFE_CODES === '1') fs.writeFileSync(PINNED, JSON.stringify(vendored, null, 2) + '\n');
  const pinned = JSON.parse(fs.readFileSync(PINNED, 'utf8'));
  assert.ok(Object.keys(pinned).length > 100, 'the table is not empty');
  assert.deepEqual(pinned, vendored, 'the vendored SDK changed its safe messages (UPDATE_SDK_SAFE_CODES=1 to refresh the pin)');
});
