'use strict'; // @test area=engine-core layer=unit kind=behaviour
// THE SDK'S ERROR-CODE TABLE, READ FROM ITS SOURCE (scripts/_vendor-build/sdk-codes.js).
//
// The vendor build reads the SDK's generated safe-error table and the catalog it is generated from, so the code list the engine pins
// comes from the SDK itself rather than from the codes the plugin already knows. These cases hold the reader to that: both table
// layouts the SDK has used are read, a disagreement between the table and its catalog is reported per code, and any shape the
// reader does not know is refused by name instead of being guessed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { enumerateSdkCodes, pinnedProjection, pinDifferences, EnumerationError } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/sdk-codes.js');

const ts = loadVendoredTypeScript();

// The two inputs the reader is given, in a folder of their own with names of the test's choosing (the caller names them; the reader
// knows nothing of an SDK checkout's layout). `rows` is the generated table's body, `catalog` one area file's body.
function sdkTree(t, { rows, catalog, table = true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-codes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tableFile = path.join(root, 'table.ts');
  const catalogDir = path.join(root, 'catalog');
  fs.mkdirSync(catalogDir, { recursive: true });
  if (table) {
    fs.writeFileSync(tableFile, [
      'export interface Row { readonly message: string; readonly thrown: boolean; }',
      '// prettier-ignore',
      'export const TABLE: { readonly [code: string]: Row } = {',
      ...rows,
      '};',
      '',
    ].join('\n'));
  }
  fs.writeFileSync(path.join(catalogDir, 'entry.ts'), 'export function registry(area: string) { return { error: () => 0, both: () => 0, reported: () => 0 }; }\n');
  fs.writeFileSync(path.join(catalogDir, 'core.ts'), [
    "import { registry } from './entry';",
    "const core = registry('core');",
    'export const ERRORS = [',
    ...catalog,
    '];',
    '',
  ].join('\n'));
  return { tableFile, catalogDir };
}

const OLD_ROWS = [
  "  AMBIGUOUS_ARTIFACT: { message: 'More than one row matches.', thrown: true },",
  "  ANCESTOR_NOT_SERVED: { message: 'An ancestor is not served.', thrown: false },",
  "  PROMOTION_STAGE_UNKNOWN: { message: \"The stage's outcome is unknown.\", thrown: true, phase: 'stage', unknown: true },",
  "  ROW_GONE: { message: 'The row is gone.', thrown: true, recoverable: false, transient: true, unknown: false },",
];
const OLD_CATALOG = [
  "  core.error('AMBIGUOUS_ARTIFACT', ['SdkError'], 'conflict', 'More than one row matches.', { today: { embeds: [], at: ['x.ts:1'] } }),",
  "  core.reported('ANCESTOR_NOT_SERVED', 'warning', 'An ancestor is not served.'),",
  "  core.both('PROMOTION_STAGE_UNKNOWN', ['SdkError'], 'unknownOutcome', \"The stage's outcome is unknown.\", { evidence: { phase: 'stage', unknown: true } }),",
  "  core.error('ROW_GONE', ['SdkError'], 'notFound', 'The row is gone.', { evidence: { recoverable: false, transient: true, unknown: false } }),",
];

test('the earlier table layout is read with every field, sorted by code, and agrees with its catalog', (t) => {
  const { codes, findings } = enumerateSdkCodes({ ...sdkTree(t, { rows: [...OLD_ROWS].reverse(), catalog: OLD_CATALOG }), ts });
  assert.deepEqual(findings, []);
  assert.deepEqual(Object.keys(codes), ['AMBIGUOUS_ARTIFACT', 'ANCESTOR_NOT_SERVED', 'PROMOTION_STAGE_UNKNOWN', 'ROW_GONE']);
  assert.deepEqual(codes.PROMOTION_STAGE_UNKNOWN, { message: "The stage's outcome is unknown.", thrown: true, phase: 'stage', unknown: true });
  assert.deepEqual(codes.ROW_GONE, { message: 'The row is gone.', thrown: true, recoverable: false, transient: true, unknown: false });
  assert.deepEqual(codes.ANCESTOR_NOT_SERVED, { message: 'An ancestor is not served.', thrown: false });
});

test('the later table layout, with a status in every row, is read and compared with the catalog status', (t) => {
  const rows = [
    "  AMBIGUOUS_ARTIFACT: { message: 'More than one row matches.', thrown: true, status: 'conflict' },",
    "  ANCESTOR_NOT_SERVED: { message: 'An ancestor is not served.', thrown: false, status: 'warning' },",
    "  PROMOTION_STAGE_UNKNOWN: { message: \"The stage's outcome is unknown.\", thrown: true, status: 'unknownOutcome', phase: 'stage', unknown: true },",
    "  ROW_GONE: { message: 'The row is gone.', thrown: true, status: 'refusal', recoverable: false, transient: true, unknown: false },",
  ];
  const { codes, findings } = enumerateSdkCodes({ ...sdkTree(t, { rows, catalog: OLD_CATALOG }), ts });
  assert.equal(codes.AMBIGUOUS_ARTIFACT.status, 'conflict');
  // The catalog says 'notFound' for ROW_GONE: in this layout the status is part of the row, so the stale table is reported.
  assert.deepEqual(findings, [{ code: 'ROW_GONE', finding: 'the generated row differs from the catalog entry' }]);
});

test('every way the table and its catalog disagree is reported per code, and nothing is resolved', (t) => {
  const rows = [
    "  AMBIGUOUS_ARTIFACT: { message: 'Another message.', thrown: true },",
    "  EXTRA_IN_TABLE: { message: 'Only in the table.', thrown: true },",
    "  PROMOTION_STAGE_UNKNOWN: { message: \"The stage's outcome is unknown.\", thrown: false, phase: 'stage', unknown: true },",
    "  ROW_GONE: { message: 'The row is gone.', thrown: true, recoverable: false, transient: true },",
  ];
  const { codes, findings } = enumerateSdkCodes({ ...sdkTree(t, { rows, catalog: OLD_CATALOG }), ts });
  assert.deepEqual(findings, [
    { code: 'AMBIGUOUS_ARTIFACT', finding: 'the generated row differs from the catalog entry' },
    { code: 'ANCESTOR_NOT_SERVED', finding: 'in the catalog, not in the generated table' },
    { code: 'EXTRA_IN_TABLE', finding: 'in the generated table, not in the catalog' },
    { code: 'PROMOTION_STAGE_UNKNOWN', finding: 'the generated row differs from the catalog entry' },
    { code: 'ROW_GONE', finding: 'the generated row differs from the catalog entry' },
  ]);
  assert.equal(codes.AMBIGUOUS_ARTIFACT.message, 'Another message.', 'the table is what the runtime answers with, so it is what is listed');
});

test('a shape the reader does not know is refused by name, never guessed', async (t) => {
  const refused = (label, tree, pattern) => assert.throws(() => enumerateSdkCodes({ ...sdkTree(t, tree), ts }),
    (err) => err instanceof EnumerationError && pattern.test(err.message), label);
  refused('a computed message', { rows: ["  A_CODE: { message: TEXT, thrown: true },"], catalog: [] }, /table\.ts A_CODE 'message': a value that is not a string literal/);
  refused('a message built from pieces', { rows: ["  A_CODE: { message: 'a' + 'b', thrown: true },"],   catalog: [] }, /A_CODE 'message': a value that is not a string literal/);
  refused('a field the reader does not know', { rows: ["  A_CODE: { message: 'm', thrown: true, severity: 'high' },"], catalog: [] }, /A_CODE: an unknown field 'severity'/);
  refused('a flag that is not a boolean literal', { rows: ["  A_CODE: { message: 'm', thrown: 1 },"], catalog: [] }, /'thrown' is not a boolean literal/);
  refused('a row without thrown', { rows: ["  A_CODE: { message: 'm' },"], catalog: [] }, /A_CODE: a row needs a 'message' and a 'thrown'/);
  refused('a code listed twice', { rows: ["  A_CODE: { message: 'm', thrown: true },", "  A_CODE: { message: 'n', thrown: true },"], catalog: [] }, /A_CODE: the code is listed twice/);
  refused('a spread into the table', { rows: ['  ...OTHER,'], catalog: [] }, /SpreadAssignment/);
  refused('a key that is not a code', { rows: ["  'a code': { message: 'm', thrown: true },"], catalog: [] }, /a key that is not an upper-case code/);
  refused('rows of two layouts in one table', {
    rows: ["  A_CODE: { message: 'm', thrown: true, status: 'refusal' },", "  B_CODE: { message: 'm', thrown: true },"], catalog: [],
  }, /1 of 2 rows carry a status/);
  refused('no table file', { rows: [], catalog: [], table: false }, /no generated safe-error table at/);
  refused('a catalog template that is not a literal', {
    rows: [], catalog: ["  core.error('A_CODE', ['SdkError'], 'refusal', TEMPLATE),"],
  }, /A_CODE template: a value that is not a string literal/);
  refused('a catalog code catalogued twice', {
    rows: [], catalog: ["  core.reported('A_CODE', 'warning', 'm'),", "  core.reported('A_CODE', 'warning', 'm'),"],
  }, /A_CODE: the code is catalogued twice/);
  refused('a catalog evidence field the reader does not know', {
    rows: [], catalog: ["  core.error('A_CODE', ['SdkError'], 'refusal', 'm', { evidence: { retryAfter: 'soon' } }),"],
  }, /A_CODE: an unknown evidence field 'retryAfter'/);
  refused('a second object-literal declaration beside the table', {
    rows: ["  A_CODE: { message: 'm', thrown: true },", '};', 'export const OTHER = {'], catalog: [],
  }, /table\.ts: expected one object-literal declaration \(the table\), found 2/);
  const { tableFile, catalogDir } = sdkTree(t, { rows: [], catalog: [] });
  assert.throws(() => enumerateSdkCodes({ tableFile, ts }), /both the generated table file and the catalog folder must be named/);
  assert.throws(() => enumerateSdkCodes({ tableFile, catalogDir: path.join(catalogDir, 'absent'), ts }), /no error catalog folder at/);
});

test('the pinned projection keeps the thrown codes with their message and declared unknown, and its differences are named', (t) => {
  const { codes } = enumerateSdkCodes({ ...sdkTree(t, { rows: OLD_ROWS, catalog: OLD_CATALOG }), ts });
  const projection = pinnedProjection(codes);
  assert.deepEqual(projection, {
    AMBIGUOUS_ARTIFACT: { message: 'More than one row matches.' },
    PROMOTION_STAGE_UNKNOWN: { message: "The stage's outcome is unknown.", unknown: true },
    ROW_GONE: { message: 'The row is gone.', unknown: false },
  });
  assert.deepEqual(pinDifferences(projection, projection), []);
  assert.deepEqual(pinDifferences(projection, {
    ANCESTOR_NOT_SERVED: { message: 'An ancestor is not served.' },
    PROMOTION_STAGE_UNKNOWN: { message: "The stage's outcome is unknown." },
    ROW_GONE: { message: 'The row is gone.', unknown: false },
  }), [
    'AMBIGUOUS_ARTIFACT: thrown by the SDK, missing from the pinned table',
    'ANCESTOR_NOT_SERVED: pinned, but not a thrown code of the SDK',
    "PROMOTION_STAGE_UNKNOWN: the pinned row differs from the SDK's",
  ]);
});
