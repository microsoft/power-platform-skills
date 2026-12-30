'use strict'; // @test area=engine-core layer=unit kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// THE VENDORED SDK'S ERROR-CODE TABLE, written by the vendor build from the SDK's SOURCE at the vendored commit
// (scripts/_vendor-build/sdk-codes.js) to evals/model-apps/sdk/ — beside the plugin, not in it: nothing the plugin runs reads it, so
// it is not part of what a marketplace install copies. It is checked against what the plugin pins and what the bundle does:
//   - it is the table of the commit the bundle was built from;
//   - the bundle's OWN table — the object literal its `toSafeError` looks codes up in, read from the minified text — has exactly its
//     codes and rows, the codes the SDK only reports (never throws) included: those are invisible to `toSafeError` (each becomes
//     SDK_UNKNOWN_ERROR) and to the pin (thrown codes only), so this is the one check that a table missing one of them fails;
//   - the engine's pin (engine/sdk-safe-codes.json) is exactly its thrown codes and their messages — so an SDK update that adds a
//     thrown code or changes a message fails here, by code, until the pin is refreshed in the same change;
//   - the bundle's own `toSafeError` projects every code as the table says (helpers/safe-error-projection.js);
//   - every code is one the bundle scan (sdk-error-codes-real-bundle.test.js) classifies, save the ones that scan cannot see.
// The source and the bundle are read by two different readers from two different texts, so a code one of them drops shows as a
// difference rather than agreeing with itself.
//
// AN SDK UPDATE BEFORE IT IS VENDORED. With MODEL_APPS_SDK_CODES_TABLE and MODEL_APPS_SDK_CODES_CATALOG (the generated table file and
// the catalog folder of an SDK checkout) and MODEL_APPS_SDK_TRIAL_VENDOR (a directory holding an SDK core and adapters built from that
// checkout), the last case enumerates that source, holds that bundle's own table and its `toSafeError` to it, and lists — without
// failing — what the engine's pin would have to change. Unset, it is skipped with its reason, never passed silently.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { enumerateSdkCodes, pinnedProjection, pinDifferences } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/sdk-codes.js');
const { CODES_TABLE, CORE_FILE, codeListText } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js');
const { projectionDifferences } = require('../helpers/safe-error-projection.js');
const SDK = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');

const ts = loadVendoredTypeScript();
const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
const TABLE = JSON.parse(fs.readFileSync(CODES_TABLE, 'utf8'));
const PROVENANCE = JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8'));
const PIN = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'sdk-safe-codes.json'), 'utf8'));
const SCANNED = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'sdk-error-codes.json'), 'utf8'));

// Thrown codes the bundle scan cannot see: in the minified bundle they appear only as object KEYS (the safe-error table and the
// message map), never as a string literal, and the scan reads string literals. Both belong to the solution-promotion surface, which
// no skill calls. A code that leaves this list — the scan learned to see it, or the SDK dropped it — must be removed here.
const UNSCANNED = ['PROMOTION_DESTRUCTIVE_SCHEMA_CHANGE', 'PROMOTION_STEP_FAILED'];

const CODE_SHAPE = /^[A-Z][A-Z0-9_]*$/;

// The bundle's safe-error table, found by its SHAPE rather than by the name the minifier gave it: the one object literal whose every
// entry is a code keyed to a row holding a string `message` and a boolean `thrown`. A row is minified text such as
//   ANCESTOR_NOT_SERVED:{message:"An ancestor of an inspected command row is not served.",thrown:!1}
//   X:{message:"…",thrown:!0,unknown:!0,phase:"send"}
// where `!0` is true and `!1` false (a later SDK's rows also carry a `status` string). A value of any other form is reported, not
// skipped, so a row the bundler prints differently fails here instead of being read as absent.
function readBundledTable(text) {
  const sf = ts.createSourceFile('core.cjs', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const key = (p) => (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null);
  const value = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken && ts.isNumericLiteral(n.operand)) return Number(n.operand.text) === 0;
    throw new Error(`a row value the reader does not know: ${n.getText ? n.getText(sf) : ts.SyntaxKind[n.kind]}`);
  };
  const isRow = (n) => ts.isObjectLiteralExpression(n) && n.properties.every((p) => ts.isPropertyAssignment(p) && key(p))
    && n.properties.some((p) => key(p) === 'message' && ts.isStringLiteral(p.initializer))
    && n.properties.some((p) => key(p) === 'thrown');
  const found = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node) && node.properties.length > 1
      && node.properties.every((p) => ts.isPropertyAssignment(p) && CODE_SHAPE.test(key(p) || '') && isRow(p.initializer))) {
      found.push(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.equal(found.length, 1, 'the bundle has one safe-error table');
  const table = {};
  for (const p of found[0].properties) table[key(p)] = Object.fromEntries(p.initializer.properties.map((f) => [key(f), value(f.initializer)]));
  return table;
}

// Every code one table has and the other lacks, and every code whose rows differ; key order is the bundler's business.
function tableDifferences(bundled, listed) {
  const canonical = (row) => JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1))));
  const out = [];
  for (const code of [...new Set([...Object.keys(bundled), ...Object.keys(listed)])].sort()) {
    if (!listed[code]) out.push(`${code}: in the bundle's table, missing from the code table${bundled[code].thrown ? '' : ' (reported only)'}`);
    else if (!bundled[code]) out.push(`${code}: in the code table, not in the bundle's table`);
    else if (canonical(bundled[code]) !== canonical(listed[code])) out.push(`${code}: the bundle's row ${canonical(bundled[code])} differs from ${canonical(listed[code])}`);
  }
  return out;
}

test('the code table is the one the vendor build writes, for the commit the bundle was built from', () => {
  assert.equal(TABLE.sdkCommit, PROVENANCE.commit);
  assert.equal(fs.readFileSync(CODES_TABLE, 'utf8').replace(/\r\n/g, '\n'), codeListText(TABLE.sdkCommit, TABLE.codes));
  assert.ok(Object.keys(TABLE.codes).length > 0);
});

test("the bundle's own table has exactly the code table's codes and rows, the reported-only codes included", () => {
  const bundled = readBundledTable(fs.readFileSync(path.join(VENDOR, CORE_FILE), 'utf8'));
  assert.ok(Object.values(bundled).some((row) => row.thrown === false), 'the bundle reports codes it never throws');
  assert.deepEqual(tableDifferences(bundled, TABLE.codes), []);
});

test("the engine's pinned safe codes are exactly the table's thrown codes and messages", () => {
  assert.deepEqual(pinDifferences(pinnedProjection(TABLE.codes), PIN), []);
});

test("the bundle's toSafeError projects every code in the table as the table says", () => {
  assert.deepEqual(projectionDifferences(SDK, TABLE.codes), []);
});

test('every code in the table is one the bundle scan classifies, save the ones it cannot see', () => {
  const unscanned = Object.keys(TABLE.codes).filter((code) => !Object.hasOwn(SCANNED, code));
  assert.deepEqual(unscanned, UNSCANNED);
});

test('the table comparison names a code either side lacks, a reported-only one included, and a row that differs', () => {
  const listed = { A_CODE: { message: 'a', thrown: true }, B_CODE: { message: 'b', thrown: false } };
  assert.deepEqual(tableDifferences({ ...listed, C_CODE: { thrown: false, message: 'c' } }, { A_CODE: listed.A_CODE }), [
    'B_CODE: in the bundle\'s table, missing from the code table (reported only)',
    'C_CODE: in the bundle\'s table, missing from the code table (reported only)',
  ]);
  assert.deepEqual(tableDifferences({ A_CODE: { thrown: true, message: 'a' } }, listed), ["B_CODE: in the code table, not in the bundle's table"]);
  assert.deepEqual(tableDifferences({ A_CODE: { message: 'a', thrown: true, unknown: true }, B_CODE: listed.B_CODE }, listed),
    ['A_CODE: the bundle\'s row {"message":"a","thrown":true,"unknown":true} differs from {"message":"a","thrown":true}']);
});

test('an SDK update before it is vendored: its source table against its bundle (MODEL_APPS_SDK_CODES_TABLE, MODEL_APPS_SDK_CODES_CATALOG, MODEL_APPS_SDK_TRIAL_VENDOR)', (t) => {
  const tableFile = process.env.MODEL_APPS_SDK_CODES_TABLE;
  const catalogDir = process.env.MODEL_APPS_SDK_CODES_CATALOG;
  const vendorDir = process.env.MODEL_APPS_SDK_TRIAL_VENDOR;
  if (!tableFile || !catalogDir || !vendorDir) {
    t.skip("set MODEL_APPS_SDK_CODES_TABLE and MODEL_APPS_SDK_CODES_CATALOG to an SDK checkout's generated table and catalog folder, and MODEL_APPS_SDK_TRIAL_VENDOR to an SDK bundle built from it");
    return;
  }
  const { codes, findings } = enumerateSdkCodes({ tableFile, catalogDir, ts });
  assert.deepEqual(findings, [], "the SDK's generated table and its catalog disagree");
  assert.deepEqual(tableDifferences(readBundledTable(fs.readFileSync(path.join(path.resolve(vendorDir), CORE_FILE), 'utf8')), codes), []);
  const run = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'safe-error-projection.js'), path.resolve(vendorDir)], {
    input: JSON.stringify(codes), encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
  const pinChanges = pinDifferences(pinnedProjection(codes), PIN);
  t.diagnostic(`${Object.keys(codes).length} codes; engine/sdk-safe-codes.json would change in ${pinChanges.length}${pinChanges.length ? `: ${pinChanges.join('; ')}` : ''}`);
});
