'use strict'; // @test area=download layer=recorded kind=behaviour
// THE READ IN THE STRICT REALM: readModelApp (engine/read/model-app.js, app.read), bundled from the engine, run in a realm with only
// the allowed ECMAScript globals (engine/tests/helpers/strict-realm.js, mode 'throw': any other global, the clock, randomness or a
// global write is refused and recorded), over the recorded downloads — the lifecycle's own (no theme) and the theme family's five
// (without the capture, the app's theme, a header logo, the definitions in two pages, a failed second page). Each download is replayed
// from its stored in-order schedule first, through the command line, and must give its recorded merged trace, so the answers the read
// is given in the realm are the ones the recordings pin (helpers/read-recording.js). The realm's read must then answer what the
// command line's read answered — the result (spec, theme, refusal), the warning and progress lines, and the page tree — and ask for
// exactly the recorded answers: a request with no recorded answer fails, and so does a recorded answer never asked for.
//
// The same driver also runs under Node over the same fakes, and the two must agree exactly; that separates "the realm differs" from
// "the fakes differ from the real download". What this does not prove: the real SDK or the theme gate in the realm (the read is handed
// recorded answers; the gate's own strict checks are gate-pairs*.test.js), a page the parser would be asked for (no recorded download
// asks), or anything about a particular embedding engine (a `vm` context is Node's V8).
const { recordedDownloads, CODEC, DRIVER, codec, nodeRead } = require('../helpers/read-recording.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { createStrictRealm } = require('../../../engine/tests/helpers/strict-realm.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { readServices } = require('../../../../../../plugins/model-apps/engine/services.js');
const { THEME_PHASES } = require('../helpers/replay-lifecycle.js');
const { isRecordedTrace } = require('../helpers/seeded-names.js');

// The host's URL parser as the engine's url port takes it (engine/ports/url.js), crossing into the realm as JSON text only.
const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
const REALM_SERVICES = `(function (hostUrl, api) {
  'use strict';
  const parse = (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base)));
  return Object.freeze({ parseUrl: api.readServices({ url: { parse } }).facts.parseUrl });
})`;
const nodeServices = Object.freeze({ parseUrl: readServices({ url: { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) } }).facts.parseUrl });

const readBundle = bundleEngine({ entry: 'read/model-app.js' });
const servicesBundle = bundleEngine({ entry: 'services.js' });
const nodeDrive = vm.runInThisContext(DRIVER, { filename: 'read-recording-driver.js' })(codec, nodeRead, nodeServices);

// One realm per drive, so each is judged on its own record.
async function driveInRealm(record) {
  const realm = createStrictRealm({ mode: 'throw' });
  const read = realm.evaluate(readBundle.code, { filename: 'read-model-app.bundle.js', owner: 'engine', modules: readBundle.modules });
  const api = realm.evaluate(servicesBundle.code, { filename: 'services.bundle.js', owner: 'engine', modules: servicesBundle.modules });
  const realmCodec = realm.evaluate(CODEC, { filename: 'read-recording-codec.js', owner: 'driver' })();
  const services = realm.evaluate(REALM_SERVICES, { filename: 'realm-services.js', owner: 'driver' })(hostUrl, api);
  const drive = realm.evaluate(DRIVER, { filename: 'read-recording-driver.js', owner: 'driver' })(realmCodec, read.readModelApp, services);
  const out = JSON.parse(await drive(JSON.stringify(record)));
  return { out, late: await realm.drain(), leaks: realm.leaks() };
}

let downloadsP;
const downloads = () => downloadsP || (downloadsP = recordedDownloads(makeTempDir('strict-read-')));
const byPhase = async (phase) => {
  const found = (await downloads()).find((d) => d.phase === phase);
  assert.ok(found, `no recorded download for ${phase}`);
  return found;
};

// What each recorded download must show, so a drive that compares equal also exercised what it is meant to.
const EXPECT = {
  download: (result) => assert.equal(result.ok, true),
  'theme-off': (result) => { assert.equal(result.ok, true); assert.equal('theme' in result.spec.app, false); },
  theme: (result) => { assert.equal(result.ok, true); assert.equal(result.spec.app.theme.basePaletteColor, '#0F6CBD'); },
  'theme-logo': (result) => { assert.equal(result.ok, true); assert.ok(result.spec.app.theme.logo, 'the theme names its logo'); },
  'theme-paged': (result) => { assert.equal(result.ok, true); assert.ok(result.spec.app.theme, 'the paged definitions gave the theme'); },
  'theme-failed-page': (result) => assert.equal(result.ok, false),
};

// A theme phase recorded later is driven here too: it cannot be added to the replays without a row.
test('every recorded download has a row here: the lifecycle download and each theme phase', () => {
  assert.deepEqual(Object.keys(EXPECT), ['download', ...THEME_PHASES]);
});

for (const phase of Object.keys(EXPECT)) {
  test(`${phase}: the bundled read in the strict realm answers the recorded download's read, from its recorded answers alone`, async () => {
    const { record, text, trace } = await byPhase(phase);
    assert.ok(trace, `no stored in-order trace for ${phase}`);
    // Byte for byte but for the seeded names' stream position, which the machine's temp folder moves (helpers/seeded-names.js).
    if (!isRecordedTrace(trace, text)) assert.equal(text, trace, `${phase}: the replay is not the recorded download (its merged trace differs)`);
    assert.equal(record.themeReads, phase !== 'download' && phase !== 'theme-off', 'the theme port is handed in exactly when the theme is captured');
    assert.equal(record.parserCalls, 0, 'the recorded download did not ask for the page parser');
    const recorded = codec.decode(record.result, {});
    EXPECT[phase](recorded);

    const { out, late, leaks } = await driveInRealm(record);
    assert.deepEqual(late, [], 'work still running after the read settled touched the host');
    assert.deepEqual(leaks, [], 'the realm trapped a read, a call or a write');
    assert.equal(out.threw, undefined, `the read threw in the realm: ${out.threw && out.threw.message}`);
    assert.deepEqual(out.unexpected, [], 'the read asked for something the recorded download did not');
    assert.deepEqual(out.unused, [], 'a recorded answer was never asked for');
    assert.deepEqual(JSON.parse(await nodeDrive(JSON.stringify(record))), out, 'the same drive under Node answers differently');

    // Against the command line's read: the same result, but for the page tree, which the command line's sink holds and the
    // in-memory sink hands back as `pageFiles` (only on success).
    const realmResult = codec.decode(out.result, {});
    const { pageFiles, ...rest } = realmResult;
    assert.deepEqual(codec.encode(rest), record.result, 'the result differs from the command line\'s read');
    assert.deepEqual(out.lines, record.lines, 'the warning or progress lines differ');
    if (recorded.ok) assert.deepEqual(codec.encode(pageFiles), codec.encode(record.tree), 'the page tree differs');
    else assert.equal(pageFiles, undefined);
  });
}

// A member the recording never names is absent from its fake, so the answer taken away is one of a member asked more than once,
// whose other answers keep it present: the read then asks for the answer that is gone, and is told there is none.
test('planted: a recorded answer taken away is a request the realm\'s read names; one added is named as never asked for', async () => {
  const { record } = await byPhase('theme');
  const key = (e) => `${e.call} ${JSON.stringify(e.args)}`;
  const gets = record.log.filter((e) => e.call === 'sdk.dataverse.get');
  const at = record.log.findIndex((e) => e.call === 'sdk.dataverse.get' && gets.filter((g) => key(g) === key(e)).length === 1);
  assert.ok(at >= 0, 'the theme download made a Dataverse read it made once');
  const missing = { ...record, log: record.log.filter((_, i) => i !== at) };
  const short = await driveInRealm(missing);
  assert.deepEqual(short.out.unexpected, [key(record.log[at])]);
  assert.deepEqual(short.leaks, []);
  const extra = { call: 'sdk.dataverse.get', args: codec.encode(['/never-asked']), answer: codec.encode({ status: 200, body: {} }) };
  const long = await driveInRealm({ ...record, log: [...record.log, extra] });
  assert.deepEqual(long.out.unexpected, []);
  assert.deepEqual(long.out.unused, [`sdk.dataverse.get ${JSON.stringify(extra.args)}`]);
});
