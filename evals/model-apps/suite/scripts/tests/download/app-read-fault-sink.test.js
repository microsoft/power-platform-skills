'use strict'; // @test area=download layer=root kind=behaviour
// EVERY REFUSAL OF THE ENGINE FAULTS THE SESSION — A THEME READ SCOPE'S TOO. A theme capture keeps a latch of its own (it serves the
// capture's verdict: engine/gates/theme-reads.js); it is no substitute for the session's fault (engine/gates/session-fault.js). So a
// request the engine refuses inside a theme read scope, even one the SDK or the feature code catches and swallows, ends the read as a
// failure that published nothing.
//
// The probe is composed (helpers/app-read-replay.js): the recorded command-line download of a themed app replayed through the
// registered operation in Node. The SDK core handed to the run is the vendored one with `withTransport` tapped: the transport the
// theme call read its settings through is remembered, and when a LATER call reads through another transport, the stale theme
// transport is asked once more for the same URL and its answer swallowed. Its scope is closed by then, so the engine refuses it unsent.
//
// The controls: what a theme read answers (a link that leaves the settings collection, a later page the service fails) is the reader's
// to judge, as it is on the command line — with the theme read lossy, the registered read sends, answers and stages what the command
// line did, in Node and in the strict realm.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordDownload, hostAnswering, runInNode, runInStrictRealm, stagedBytes, bytes } = require('../helpers/app-read-replay.js');
const { seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ } = require('../helpers/app-theme-seed.js');

test.after(disposeSdkRealm);

const THEME_READ = /settingdefinitions|appsettings/i;

// The vendored core, its `withTransport` tapped as the header says. `trail` collects what the swallowed stale read was answered.
function staleThemeCore(core, trail) {
  let theme = null;
  let fired = false;
  const tapped = Object.create(null);
  for (const key of Object.keys(core)) tapped[key] = core[key];
  tapped.withTransport = (over, live) => core.withTransport(over, (transport) => {
    const own = live(transport);
    const seen = Object.create(own, {
      get: {
        value: (url, ...rest) => {
          if (THEME_READ.test(String(url))) theme = { transport: seen, url };
          else if (theme && theme.transport !== seen && !fired) {
            fired = true;
            theme.transport.get(theme.url).then(() => trail.push('answered'), (error) => trail.push(`refused: ${error && error.message}`));
          }
          return own.get(url, ...rest);
        },
      },
    });
    return seen;
  });
  return tapped;
}

test('a request the engine refuses in a theme read scope, swallowed by its caller, fails the read and publishes nothing', async () => {
  const { sent, app } = await recordDownload({ root: makeTempDir('app-read-fault-theme-'), seed: (org) => seedAppTheme(org), download: { includeCapabilities: true } });
  assert.ok(sent.some((x) => THEME_READ.test(x.url)), 'the command line read the theme');
  const trail = [];
  const answering = hostAnswering(sent);
  const ports = (given) => ({ ...given, sdk: { ...given.sdk, core: staleThemeCore(given.sdk.core, trail) } });
  const { answer } = await runInNode(answering, app, { input: { includeCapabilities: true }, diagnostics: 'full', ports });
  assert.equal(trail.length, 1, 'the stale theme transport was asked once');
  assert.match(trail[0], /^refused: .*not sent: its scope is closed/, 'the engine refused it unsent, and its caller swallowed that');
  assert.deepEqual(answering.offOrder, [], 'nothing off the recorded order was sent');
  assert.equal(answering.sentCount(), sent.length, 'the rest of the read was sent as the command line sent it');
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(answer.error.message, /its scope is closed/);
  assert.equal(stagedBytes(answering.host).spec, null, 'nothing published');
});

// A settings page answering a link to another collection of the same environment, and a settings page the service fails.
const CROSS = '/webresourceset?$select=settingdefinitionid,uniquename,displayname&$skiptoken=cross-2';
const ANSWERS = {
  'a link out of the settings collection': {
    seed: (org) => { seedAppTheme(org); pointThemeAtLogo(org); },
    rewrite: (sent, answer) => {
      if (!sent.url.includes('/settingdefinitions?') || sent.url.includes('$skiptoken=')) return answer;
      return { ...answer, body: JSON.stringify({ value: [], '@odata.nextLink': `${sent.url.split('/settingdefinitions?')[0]}${CROSS}` }) };
    },
  },
  'an HTTP 400 on page 2 of the settings': {
    seed: (org) => { seedAppTheme(org); pointThemeAtLogo(org); org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } }); },
  },
};

for (const [label, { seed, rewrite = null }] of Object.entries(ANSWERS)) {
  test(`the control, ${label} in a lossy theme read: the registered read does what the command line did`, async () => {
    const download = { includeCapabilities: true, allowLossy: true };
    const { sent, files, emitted, app } = await recordDownload({ root: makeTempDir('app-read-fault-control-'), seed, rewrite, download });
    assert.ok(emitted && emitted.ok, 'the command line published');
    for (const [host, run] of [['node', runInNode], ['strict realm', runInStrictRealm]]) {
      const answering = hostAnswering(sent);
      const { answer } = await run(answering, app, { input: download });
      assert.deepEqual(answering.offOrder, [], host);
      assert.equal(answering.sentCount(), sent.length, `${host}: every request the command line sent, and no other`);
      assert.equal(answer.ok, true, `${host}: ${JSON.stringify(answer)}`);
      assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(answering.host.stagingState().spec)), `${host}: the same app-spec.json bytes`);
    }
  });
}
