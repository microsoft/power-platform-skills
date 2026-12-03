'use strict'; // @test area=gates layer=unit kind=golden
// The publication barrier's decisions over every request form it meets (engine/tests/helpers/publication-barrier-matrix.js makes
// them): sent as it came, sent trimmed, answered locally, or refused by a throw, with what it records and what the same request does
// once the holds are released, in every state a barrier can be in. Pinned as a golden of plain data captured from the barrier before
// it moved into the engine, so a fold that alters one decision, one word or one record fails. Regenerate (only for an intended
// change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { barrierMatrix } = require('../../engine/tests/helpers/publication-barrier-matrix.js');

const GOLDEN = path.join(__dirname, 'golden', 'publication-barrier-matrix.json');
// A Windows checkout (core.autocrlf) gives the committed golden CRLF line ends; the matrix is compared as LF text.
const readGolden = () => fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n');
// One row per line, so a difference names its row.
const text = ({ outcomes, records, rows }) => [
  '{',
  ` "outcomes": [\n${outcomes.map((o) => `  ${JSON.stringify(o)}`).join(',\n')}\n ],`,
  ` "records": [\n${records.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n ],`,
  ` "rows": {\n${Object.entries(rows).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n }`,
  '}',
  '',
].join('\n');
const foreignRealm = vm.createContext({});
const nodeBytes = {
  host: (u8) => Buffer.from(u8),
  plain: (u8) => u8,
  foreign: (u8) => vm.runInContext('(n) => new Uint8Array(n)', foreignRealm)(Array.from(u8)),
};

test('the publication barrier decides every request of the matrix as the golden holds (Node, library module)', async () => {
  const matrix = await barrierMatrix(require('../lib/publication-barrier.js'), nodeBytes);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(matrix));
  assert.equal(Object.keys(matrix.rows).length, 3300);
  assert.equal(text(matrix), readGolden());
});
