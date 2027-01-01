'use strict'; // @test area=build layer=unit kind=golden
// The captions `--verify` compares in a language a form's own read does not carry come from ONE translation export of the app's
// solution (host/translation-labels.js): the export is asked for once, its base64 archive opened, its workbook decoded as UTF-8 and
// read; anything it cannot read with certainty is a reason, never an answer. Pinned here as a golden of plain data, captured from
// the module before it took its URL parser and archive codec as ports and before it stopped using Buffer and TextDecoder, so a change
// that alters one reason, one request, one caption or which request is sent once fails: every refusal on the way (the client, the
// HTTP answer, the file, base64 Node would read leniently, archives damaged or too large, malformed UTF-8, byte order marks, a
// declared encoding), what a read export answers, and odd URLs (scripts/tests/helpers/translation-label-cases.js). The comparison
// ignores how git checked the golden out (LF or CRLF). Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { assertGolden, GOLDEN_DIR } = require('../helpers/golden.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { translationLabelCases } = require('../helpers/translation-label-cases.js');
const { translationLabelVectors } = require('../../../engine/tests/helpers/translation-label-vectors.js');
const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');
const { decodeUtf8Fatal } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');

const PURE_UTF8 = { decodeFatal: decodeUtf8Fatal };

const NAME = 'translation-labels-vectors.json';
const vectorText = (v) => `${[...v.reads.map((r) => JSON.stringify(r)), ...v.urls.map((u) => JSON.stringify(u))].join('\n')}\n`;

test('the translation export reasons, requests, captions and send-once rule match the golden (Node)', async () => {
  assertGolden(NAME, vectorText(await translationLabelVectors(require('../../../../../../plugins/model-apps/scripts/host/translation-labels.js'), translationLabelCases())));
});

test('the golden compares the same under a CRLF checkout', () => {
  // A Windows checkout may write the committed LF golden with CRLF: the shared reader gives the same text for both.
  const lf = readGoldenText(path.join(GOLDEN_DIR, NAME));
  const crlfFile = path.join(makeTempDir('golden-crlf-'), NAME);
  fs.writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
  assert.notEqual(fs.readFileSync(crlfFile, 'utf8'), lf);
  assert.equal(readGoldenText(crlfFile), lf);
  assert.ok(!lf.includes('\r\n'));
});

// The engine module over plain ports (engine/tests/helpers/translation-label-vectors.js): a url port that answers from the cases' table of
// Node's facts, the engine's own inflate as the archive codec and its own UTF-8 decoder — the same golden, in Node and INSIDE a hosted realm (the hosting worker's
// globals only), where neither Buffer, TextDecoder, URL nor zlib is there to be reached for.
test('the translation export over plain ports matches the golden (Node, the engine module and its pure codec)', async () => {
  const { translationLabelPortVectors } = require('../../../engine/tests/helpers/translation-label-vectors.js');
  const { PURE_CODEC } = require('../../../../../../plugins/model-apps/engine/codec/zip-read.js');
  assertGolden(NAME, vectorText(await translationLabelPortVectors(require('../../../../../../plugins/model-apps/engine/verify/translation-labels.js'), PURE_CODEC, translationLabelCases(), { utf8: PURE_UTF8 })));
});

// Each port and method is read ONCE, when the module is made: a getter-backed port set that answers undefined from its second read on
// (scripts/tests/helpers/flipping-ports.js) gives the same golden, and no port was read twice.
test('the translation export reads each port once, when it is made', async () => {
  const { translationLabelPortVectors } = require('../../../engine/tests/helpers/translation-label-vectors.js');
  const { PURE_CODEC } = require('../../../../../../plugins/model-apps/engine/codec/zip-read.js');
  let reads;
  const wrap = (ports) => { const flipped = flippingPorts(ports); reads = flipped.reads; return flipped.ports; };
  assertGolden(NAME, vectorText(await translationLabelPortVectors(require('../../../../../../plugins/model-apps/engine/verify/translation-labels.js'), PURE_CODEC, translationLabelCases(), { utf8: PURE_UTF8, wrap })));
  assert.deepEqual(readAgain(reads), []);
});

test('the translation export over plain ports matches the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'verify/translation-labels.js', zip: 'codec/zip-read.js', utf8: 'support/utf8.js' }, helpers: { vectors: 'translation-label-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.translationLabelPortVectors);
  const vectors = await run(copy.toHost(hosted.engine.subject), copy.toHost(hosted.engine.zip).PURE_CODEC, translationLabelCases(), { utf8: { decodeFatal: copy.toHost(hosted.engine.utf8).decodeUtf8Fatal } });
  assertGolden(NAME, vectorText(vectors));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

test('a host that hands the translation export too few ports is refused by name, before anything is asked', () => {
  const { createTranslationLabels } = require('../../../../../../plugins/model-apps/engine/verify/translation-labels.js');
  const calls = [];
  const url = { parse: () => { calls.push('url.parse'); return null; } };
  const codec = { inflateRaw: () => { calls.push('codec.inflateRaw'); } };
  const utf8 = { decodeFatal: () => { calls.push('utf8.decodeFatal'); return ''; } };
  const all = ['url.parse', 'codec.inflateRaw', 'utf8.decodeFatal'];
  for (const [ports, missing] of [[undefined, all], [null, all], [{}, all], [{ url, utf8 }, ['codec.inflateRaw']], [{ codec, utf8 }, ['url.parse']], [{ url, codec }, ['utf8.decodeFatal']], [{ url: null, codec, utf8 }, ['url.parse']], [{ url: {}, codec, utf8 }, ['url.parse']], [{ url, codec: { inflateRaw: 'x' }, utf8 }, ['codec.inflateRaw']], [{ url, codec, utf8: { decodeFatal: null } }, ['utf8.decodeFatal']]]) {
    assert.throws(() => createTranslationLabels(ports), (err) => err.code === 'PORT_MISSING' && /createTranslationLabels/.test(err.message) && JSON.stringify(err.ports) === JSON.stringify(missing));
  }
  const made = createTranslationLabels({ url, codec, utf8 });
  assert.deepEqual(Object.keys(made).sort(), ['isTranslationExport', 'readTranslationLabels']);
  assert.deepEqual(calls, [], 'checking and making ask nothing');
});

// A valid export whose workbook is large (here a 31 MiB comment after the last sheet, which deflates to a few kilobytes) is read by the
// Node binding in the memory the released module needed: its bytes become text in ONE native call, as before the move. Under a 40 MiB
// heap the released module answers the captions; a decoder that holds the text twice over runs out of memory and the process dies.
test('a large valid export is read under the heap the released module needed (Node binding)', () => {
  const { spawnSync } = require('node:child_process');
  const { workbookXml, exportZip, exportAnswer } = require('../helpers/translation-export.js');
  const id = '11111111-1111-1111-1111-111111111111';
  const xml = workbookXml({ captions: [{ entity: 'account', id, texts: { 1033: 'Name', 3082: 'Nombre' } }], sheetsAfter: `<!--${'a'.repeat(31 * 1024 * 1024)}-->` });
  const answer = JSON.stringify(exportAnswer(exportZip(xml)));
  const child = "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',(c)=>{s+=c;});process.stdin.on('end',async()=>{"
    + "const {readTranslationLabels}=require(process.argv[1]);const a=JSON.parse(s);s='';"
    + "const r=await readTranslationLabels({post:async()=>a},'contoso_app');"
    + `process.stdout.write(JSON.stringify(r.ok?{ok:true,languages:[...r.languages],lookup:r.lookup('account','${id}')}:r,(k,v)=>v instanceof Map?[...v]:v));});`;
  const run = spawnSync(process.execPath, ['--max-old-space-size=40', '-e', child, path.join(PLUGIN_ROOT, 'scripts', 'host', 'translation-labels.js')], {
    input: answer,
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(run.status, 0, run.stderr.slice(0, 400));
  // The released module's answer for this export, recorded from it under the same heap.
  assert.equal(run.stdout, `{"ok":true,"languages":[1033,3082],"lookup":{"found":true,"ambiguous":false,"texts":[[1033,"Name"],[3082,"Nombre"]]}}`);
});
