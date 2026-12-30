'use strict'; // @test area=gates layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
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
const { barrierMatrix } = require('../../../engine/tests/helpers/publication-barrier-matrix.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'publication-barrier-matrix.json');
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
  const matrix = await barrierMatrix(require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js'), nodeBytes);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(matrix));
  assert.equal(Object.keys(matrix.rows).length, 3300);
  assert.equal(text(matrix), readGolden());
});

// The same matrix on the engine's own barrier in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in, no Buffer, no URL), made
// over a handed-in url parse and the engine's hostBytes port (helpers/publication-barrier-hosted.js): every decision, word and record
// must be the golden's, and nothing may reach outside the realm. The rows that differ, by the host's say, are the bodies of a plain
// and of another realm's Uint8Array: Node, whose bytes are a Buffer, cannot read them and screens them as unreadable; the realm's
// bytes are its Uint8Arrays, so it reads them — and each such row must then be exactly the decision Node makes for the same bytes as
// a Buffer (the host-bytes row). Reading them turns "unreadable" into "screened as read": a publish of a held table read so is
// withheld as the Buffer's is, never sent.
test('the engine barrier decides the matrix as the golden in a bare-V8 realm; only the bodies Node cannot read are read, as its Buffer\'s', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: { barrier: 'gates/publication-barrier.js', hostBytes: 'ports/host-bytes.js', utf8: 'support/utf8.js', scope: 'context/request-scope.js' },
    helpers: { matrix: 'publication-barrier-matrix.js', hosted: 'publication-barrier-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedBarrierMatrix)((t, base) => nodeUrlFacts(t, base))));
  const golden = JSON.parse(readGolden());
  const decode = ({ outcomes, records }, row) => [outcomes[row[0]], records[row[1]], row[2], row[3], outcomes[row[4]]];
  assert.deepEqual(Object.keys(bare.rows), Object.keys(golden.rows));
  const differ = [];
  const turns = new Map();
  for (const [key, row] of Object.entries(golden.rows)) {
    const want = decode(golden, row);
    const got = decode(bare, bare.rows[key]);
    if (JSON.stringify(got) === JSON.stringify(want)) continue;
    differ.push(key);
    const [part, state, form, name] = key.split('|');
    assert.equal(part, 'B', key);
    assert.ok(form === 'plain-bytes' || form === 'foreign-bytes', key);
    assert.deepEqual(got, decode(golden, golden.rows[`B|${state}|host-bytes|${name}`]), `${key}: read as the host's bytes`);
    const turn = `${want[0][0]} -> ${got[0][0]}`;
    turns.set(turn, (turns.get(turn) || 0) + 1);
  }
  // 36 bodies of each of the two forms Node cannot read. "answered -> sent": a request Node refused as unreadable that the realm
  // reads, finds touches no pin and names no scope held from it, and sends (a pin's own create and a permit's own publish among
  // them; under a create pin, whose screen reads a body through the host's reader alone, a $batch among them). A $batch the publish
  // screen alone reads is not among them: that screen reads a $batch's bytes by their internal slots whatever the host holds them as
  // (support/bytes.js anyBytesView), so Node withholds a held publish in one as the realm does. Nothing turns from withheld to a send
  // of a held scope: each such row is the Buffer's own decision, checked above.
  assert.equal(differ.length, 72);
  assert.deepEqual(Object.fromEntries(turns), { 'answered -> answered': 20, 'answered -> sent': 52 });
  assert.deepEqual(hosted.trespass(), []);
});

// The permit's fault boundary on the engine's barrier in the bare-V8 realm, the engine's default reader fault ('halt'): a permitted
// publish of a held table while another table is held too, with the address parser or the byte reader throwing at its n-th read
// (helpers/publication-barrier-hosted.js hostedPermitFaults). A fault before the permit has seen the request (the two address reads
// that learn it is a publish and whose permit it is) halts it and leaves the permit as it was; every later one — its targets, the
// final screen past the permit's own hold — halts it and refuses the permit for good, told once.
test('in a bare-V8 realm a port fault once the permit has seen the request refuses it for good, told once; before, it is untouched', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: { barrier: 'gates/publication-barrier.js', hostBytes: 'ports/host-bytes.js', utf8: 'support/utf8.js', scope: 'context/request-scope.js' },
    helpers: { matrix: 'publication-barrier-matrix.js', hosted: 'publication-barrier-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const rows = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedPermitFaults)((t, base) => nodeUrlFacts(t, base))));
  const halted = (n) => `halted gate-scope-refused: port read ${n} failed`;
  const untouched = (name, n) => ({ name, first: halted(n), toldFirst: [], again: 'sent', told: ['dispatch'], sent: 1 });
  const refused = (name, n) => ({ name, first: halted(n), toldFirst: ['refused'], again: 'answered 409', told: ['refused'], sent: 0 });
  assert.deepEqual(rows, [
    untouched('address read 1', 1), untouched('address read 2', 2), refused('address read 3', 3), refused('address read 4', 4),
    refused('body read 1', 1), refused('body read 2', 2),
  ]);
  assert.deepEqual(hosted.trespass(), []);
});