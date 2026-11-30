'use strict'; // @test area=download layer=root kind=transition
// The download's theme capture on its two routes, over the fake environment the recorded theme downloads read
// (helpers/replay-lifecycle.js, the theme family): the ambient guard (lib/app-theme-reads.js, which the build and verify still
// use) and the explicit theme read session the command line now captures through (lib/download-theme-reads.js). For each recorded
// case — the app's theme, a theme naming a header logo, the definitions in two pages, a failed second page — the same
// downloadAppTheme is run on each route over the same answers, and both must give the same capture and send the same requests,
// in the same order, with the same headers. The schedule replays (schedule-replay-theme.test.js) pin the whole download, as
// recorded before the switch; this pins the two routes against each other, so a change to either shows here.

require('./helpers/replay-determinism.js');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { openLifecycle, seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ } = require('./helpers/replay-lifecycle.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../lib/maker-sdk.js');
const { ambientThemeReads, isThemeReadGuarded } = require('../lib/app-theme-reads.js');
const { openDownloadThemeReads } = require('../lib/download-theme-reads.js');
const { downloadAppTheme, createAppThemeRun } = require('../../engine/features/app/app-theme.js');
const { main: downloadMain } = require('../download-model-app.js');
const { makeDownloadSdk } = require('./helpers/handed-sdk-download.js');
const { olderCase } = require('./helpers/older-read-golden.js');
const OLDER = require('./golden/older-read/download-theme-route.json');

const TOKEN = 'download-theme-route-token-0123456789';
const READ_INCOMPLETE = 'APP_THEME_READ_INCOMPLETE';
let lc;
let appId;
before(async () => {
  lc = await openLifecycle({ root: makeTempDir('download-theme-route-') });
  await lc.phase('build', { eager: true });
  seedAppTheme(lc.org);
  appId = lc.org.find('appmodules', (row) => row.uniquename === 'contoso_kitchensink')[0].appmoduleid;
});
after(() => { if (lc) lc.dispose(); });

// The fake numbers each paged read it answers (`$skiptoken=page<read>-<page>`, fake-lifecycle-org.js pageReads), so the second
// route's link names a later read than the first route's: the read's number is not compared, the page's is.
const pageNamed = (url) => url.replace(/([?&]\$skiptoken=page)\d+-/, '$1#-');

// What a download's client is made over (the command line's `transport` seam), every request it hands the socket recorded.
// `arm(answer)`: from then on, `answer(req)` answers a request in the fake's place when it returns anything.
function tapped() {
  const sent = [];
  let answer = () => undefined;
  const transport = {
    request: (req) => {
      sent.push({ method: req.method, url: pageNamed(req.url), headers: { ...req.headers }, body: req.body });
      const instead = answer(req);
      return instead !== undefined ? instead : lc.org.request(req);
    },
    getToken: () => TOKEN,
    sleep: async () => {},
  };
  return { sent, transport, arm: (fn) => { answer = fn; } };
}

// One capture on `route`: the SDK made as the download makes it on that route, then downloadAppTheme, its sends counted from
// the capture's start (the SDK's own set-up is not the capture).
async function capture(route, answer) {
  const { sent, transport, arm } = tapped();
  const workspaceStorage = createNodeWorkspaceStorage(makeTempDir('download-theme-route-ws-'));
  const origin = lc.org.origin;
  let sdk;
  let reads;
  if (route === 'ambient') {
    sdk = createMakerSdk({ workspaceStorage, instanceUrl: origin, httpClient: createAzHttpClient(origin, transport), themeReads: true });
    reads = ambientThemeReads;
  } else {
    const session = openDownloadThemeReads(transport, (more) => createAzHttpClient(origin, { ...transport, ...more }));
    ({ sdk, themeReads: reads } = session.adopt(createMakerSdk({ workspaceStorage, instanceUrl: origin, httpClient: session.base, callEntryOf: session.callEntryOf })));
  }
  await sdk.initWorkspace();
  sent.length = 0;
  if (answer) arm(answer());
  const result = await downloadAppTheme({ sdk, appId, themeRun: createAppThemeRun(reads) });
  return { result, sent };
}

async function assertSameCapture(expect) {
  const ambient = await capture('ambient');
  const explicit = await capture('explicit');
  assert.ok(ambient.sent.length > 0, 'the capture read the environment');
  assert.ok(ambient.sent.every((r) => r.method === 'GET'), 'a capture only reads');
  assert.deepEqual(explicit.sent, ambient.sent, 'the same requests, in the same order, with the same headers');
  assert.deepEqual(explicit.result, ambient.result);
  expect(explicit);
}

test('the app\'s theme: the same capture and the same sends on both routes', async () => {
  await assertSameCapture(({ result }) => {
    assert.equal(result.status, 'captured', JSON.stringify(result));
    assert.equal(result.theme.basePaletteColor, '#0F6CBD');
  });
});

test('a theme naming a header logo: the logo follow-up read is the explicit route\'s too', async () => {
  pointThemeAtLogo(lc.org);
  await assertSameCapture(({ result, sent }) => {
    assert.equal(result.status, 'captured', JSON.stringify(result));
    assert.ok(sent.some((r) => r.url.includes('/webresourceset?') && decodeURIComponent(r.url).includes("'contoso_/images/logo.svg'")), 'the logo was read');
  });
});

test('the theme\'s setting definitions in two pages: both routes read the second page and capture the theme whole', async () => {
  lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1 });
  await assertSameCapture(({ result, sent }) => {
    assert.equal(result.status, 'captured', JSON.stringify(result));
    assert.equal(sent.filter((r) => r.url.includes('$skiptoken=')).length, 1, 'the second page was read');
  });
});

test('a second page that fails: both routes refuse the capture as incomplete, after the same sends', async () => {
  lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } });
  try {
    await assertSameCapture(({ result }) => assert.deepEqual(result, { status: 'refused', code: READ_INCOMPLETE }));
  } finally {
    lc.org.pageReads({});
  }
});

// An error the real SDK propagates out of the capture keeps its own code on the explicit route, as on the ambient one: the
// latch only turns a capture that would conclude into APP_THEME_READ_INCOMPLETE, never the code of a refusal
// (theme-read-session.js, difference (b)). `answer` makes, per route, what answers the capture's first request.
test('the real SDK\'s own errors: a 412 on the first app lookup, and a rejection that is not an Error, keep their codes on both routes', async () => {
  const firstOnly = (respond) => () => { let done = false; return (req) => (done ? undefined : (done = true, respond(req))); };
  const cases = [
    ['a 412 on the first app lookup', firstOnly(() => Promise.resolve({ statusCode: 412, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060882', message: 'The version of the existing record does not match.' } }) })), 'VERSION_CONFLICT', 1],
    ['a socket rejection with a string', firstOnly(() => Promise.reject('cancelled')), 'CONNECTION_ERROR'],
  ];
  for (const [name, answer, code, sends] of cases) {
    const ambient = await capture('ambient', answer);
    const explicit = await capture('explicit', answer);
    assert.deepEqual(ambient.result, { status: 'refused', code }, name);
    assert.deepEqual(explicit.result, ambient.result, name);
    assert.deepEqual(explicit.sent, ambient.sent, `${name}: the same sends`);
    assert.ok(ambient.sent.every((r) => r.method === 'GET'), `${name}: a capture only reads`);
    if (sends) assert.equal(ambient.sent.length, sends, `${name}: one GET`);
  }
});

// A theme read scope settles in the turns it always has: work beside it (another read, a marker) keeps its order.
test('a theme read scope that succeeds and one that fails settle in their usual turns beside other work', async () => {
  const session = openDownloadThemeReads({ request() { throw new Error('no request is sent'); } }, (more) => createAzHttpClient(lc.org.origin, { ...more, getToken: () => 'unused' }));
  const { sdk, themeReads } = session.adopt({ withTransport(wrap) { return { dataverse: wrap(session.base) }; } });
  const log = [];
  const ok = themeReads.open(sdk, { appId }, () => Promise.resolve('ok')).then((v) => log.push(v));
  const no = themeReads.open(sdk, { appId }, () => Promise.reject(new Error('read failed'))).catch((e) => log.push(e.message));
  const marker = new Promise((r) => { let i = 0; const tick = () => { log.push(++i); if (i === 6) r(); else queueMicrotask(tick); }; queueMicrotask(tick); });
  await Promise.all([ok, no, marker]);
  assert.deepEqual(log, [1, 2, 3, 4, 'ok', 'read failed', 5, 6]);
});

// A theme read scope observes its work's promise once, as it always has: a `then` read a second time could answer differently.
test('a theme read scope observes its work\'s fulfilled promise once: a `then` that may be read only once', async () => {
  const session = openDownloadThemeReads({ request() { throw new Error('no request is sent'); } }, (more) => createAzHttpClient(lc.org.origin, { ...more, getToken: () => 'unused' }));
  const { sdk, themeReads } = session.adopt({ withTransport(wrap) { return { dataverse: wrap(session.base) }; } });
  const p = Promise.resolve('ok');
  let reads = 0;
  Object.defineProperty(p, 'then', { get() { reads += 1; if (reads > 1) throw new Error('its then was read twice'); return Promise.prototype.then; } });
  const got = await Promise.resolve().then(() => themeReads.open(sdk, { appId }, () => p)).then((v) => v, (e) => e.message);
  assert.deepEqual([got, reads], ['ok', 1]);
});

test('the command line\'s download SDK: --include-capabilities gives the explicit port, on which alone the capture runs; a client handed in ready-made gets none', async () => {
  const { transport } = tapped();
  const made = await makeDownloadSdk(lc.org.origin, { transport, themeReads: true, languageCode: 1033 });
  try {
    assert.ok(made.themeReads && made.themeReads !== ambientThemeReads && made.themeReads.guarded(made.sdk));
    // The SDK is not under the ambient guard, so the ambient route — the one the build and verify use — cannot read a theme on it.
    assert.equal(isThemeReadGuarded(made.sdk), false);
    assert.deepEqual(await downloadAppTheme({ sdk: made.sdk, appId, themeRun: createAppThemeRun(ambientThemeReads) }), { status: 'refused', code: READ_INCOMPLETE });
    assert.equal((await downloadAppTheme({ sdk: made.sdk, appId, themeRun: createAppThemeRun(made.themeReads) })).status, 'captured');
  } finally {
    made.cleanup();
  }
  // Without --include-capabilities, or with a client the download did not make (it cannot be put under the session's fence): no port,
  // so a capture asked for is refused as unreadable rather than read unjudged.
  for (const deps of [{ transport }, { httpClient: createAzHttpClient(lc.org.origin, transport), themeReads: true }]) {
    const plain = await makeDownloadSdk(lc.org.origin, { ...deps, languageCode: 1033 });
    try {
      assert.equal(plain.themeReads, undefined);
      assert.deepEqual(await downloadAppTheme({ sdk: plain.sdk, appId, themeRun: undefined }), { status: 'refused', code: READ_INCOMPLETE });
    } finally {
      plain.cleanup();
    }
  }
});

// ---- the command line, over the real SDK, strict and --allow-lossy-download ------------------------------------------------------------
// The whole download (download-model-app.js main → the engine's app.read), for a history the recorded theme downloads do not hold: a
// request that never answers (its promise rejects, as a dropped connection does) rather than one answered with an error status. For
// each history and mode it gives the exit, the printed result, the stderr and the files the older read gave. The older read is pinned
// by golden/older-read/download-theme-route.json, recorded on it before it was removed: its explicit theme route's outcome, and what
// its ambient route (the vendored SDK over the strict theme read policy, the capture through the ambient port, as the download made
// it before the switch) sent and gave beside it — the same requests and outcome for every history but the continuation to another
// collection (below).
const interrupted = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
// A reset as the command line's socket (makeRequest) reports one: an answer object naming Node's code, which the client sends again.
const reset = () => ({ error: 'read ECONNRESET', code: 'ECONNRESET' });
const isLogoLookup = (url) => url.includes('/webresourceset?') && decodeURIComponent(url).includes("'contoso_/images/logo.svg'");
const isDefinitionsRead = (url) => url.includes('/settingdefinitions?') && decodeURIComponent(url).includes("'CustomThemeDefinition'");
const LOGO_CONTINUATION = '&$skiptoken=logo-2';
const CROSS_CONTINUATION = '/webresourceset?$select=settingdefinitionid,uniquename,displayname&$skiptoken=cross-2';
function cliTransport(history) {
  const sent = [];
  let logoLookups = 0;
  let logoResets = 0;
  let crossPage = null;
  const request = async (req) => {
    sent.push({ method: req.method, url: pageNamed(req.url), headers: { ...req.headers }, body: req.body });
    if (history === 'definitions' && req.url.includes('/settingdefinitions?') && req.url.includes('$skiptoken=')) throw interrupted();
    if (history === 'logo' && req.url.endsWith(LOGO_CONTINUATION)) throw interrupted();
    if (history === 'logoReset' && isLogoLookup(req.url) && logoResets++ < 6) return reset();
    if (history === 'logoLost' && isLogoLookup(req.url)) return reset();
    if (history === 'definitionsReset' && isDefinitionsRead(req.url)) return reset();
    if (history === 'cross' && req.url.endsWith(CROSS_CONTINUATION)) return crossPage;
    const res = await lc.org.request(req);
    if (history === 'cross' && req.url.includes('/settingdefinitions?') && !req.url.includes('$skiptoken=')) {
      // The definitions arrive on the "next page", which is under another collection: a first page with no rows, then
      // the real rows answered for the other collection's URL.
      const body = typeof res.body === 'string' ? JSON.parse(res.body) : { ...res.body };
      crossPage = { ...res, body: typeof res.body === 'string' ? JSON.stringify({ value: body.value }) : { value: body.value } };
      const first = { value: [], '@odata.nextLink': `${req.url.split('/settingdefinitions?')[0]}${CROSS_CONTINUATION}` };
      return { ...res, body: typeof res.body === 'string' ? JSON.stringify(first) : first };
    }
    if (history === 'logo' && isLogoLookup(req.url) && logoLookups++ === 0) {
      const body = typeof res.body === 'string' ? JSON.parse(res.body) : { ...res.body };
      body['@odata.nextLink'] = `${req.url}${LOGO_CONTINUATION}`;
      return { ...res, body: typeof res.body === 'string' ? JSON.stringify(body) : body };
    }
    return res;
  };
  return { sent, transport: { request, getToken: () => TOKEN, sleep: async () => {} } };
}
function filesOf(dir) {
  if (!fs.existsSync(dir)) return {};
  const out = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath || entry.path, entry.name);
    out[path.relative(dir, full).replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  }
  return out;
}
async function cli(history, allowLossy) {
  const { sent, transport } = cliTransport(history);
  const outDir = makeTempDir('download-theme-cli-');
  const stderr = [];
  let emitted = null;
  let exitCode = null;
  const EXIT = Symbol('exit');
  const write = process.stderr.write;
  process.stderr.write = (text) => { stderr.push(String(text)); return true; };
  try {
    await downloadMain({
      argv: ['--env', lc.org.origin, '--app', 'contoso_kitchensink', '--out', outDir, '--include-capabilities', ...(allowLossy ? ['--allow-lossy-download'] : [])],
      stderr: { write: (text) => { stderr.push(String(text)); return true; } },
      exit: (code) => { exitCode = code; throw EXIT; },
      emitResult: (ok, payload) => { emitted = { ok, payload }; },
      preflightAuth: async () => ({ ok: true }),
      transport,
    });
  } catch (e) {
    if (e !== EXIT) throw e;
  } finally {
    process.stderr.write = write;
  }
  const mask = (text) => text.split(JSON.stringify(outDir).slice(1, -1)).join('<out>').split(outDir).join('<out>');
  const spec = fs.existsSync(path.join(outDir, 'app-spec.json')) ? JSON.parse(fs.readFileSync(path.join(outDir, 'app-spec.json'), 'utf8')) : null;
  return { exitCode, emitted: mask(JSON.stringify(emitted)), stderr: mask(stderr.join('')), sent, files: filesOf(outDir), spec };
}
const HISTORIES = {
  logo: { setup: () => pointThemeAtLogo(lc.org), captured: true },
  definitions: { setup: () => { pointThemeAtLogo(lc.org); lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1 }); }, captured: false, code: 'CONNECTION_ERROR' },
  failedPage: { setup: () => { pointThemeAtLogo(lc.org); lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } }); }, captured: false, code: READ_INCOMPLETE },
  success: { setup: () => pointThemeAtLogo(lc.org), captured: true },
  logoReset: { setup: () => pointThemeAtLogo(lc.org), captured: true, logoLookups: 8 },
  logoLost: { setup: () => pointThemeAtLogo(lc.org), captured: false, code: 'CONNECTION_ERROR', logoLookups: 12 },
  definitionsReset: { setup: () => pointThemeAtLogo(lc.org), captured: false, code: 'CONNECTION_ERROR' },
};
// The older read's outcome for one history and mode, as recorded (the output folder's separator this platform's:
// helpers/older-read-golden.js).
const older = (key) => olderCase(OLDER, key);
const outcome = (run) => ({ exitCode: run.exitCode, emitted: run.emitted, stderr: run.stderr, files: run.files });

// Its sends are its own (the engine's read plan). A reset read is sent again as the older client sent it: the run is handed the
// reading of the command line's socket (host/app-read-download.js), whose words diagnose the reset (answer-evidence.js mayResend), so
// logoReset is the older read's logoReset — the lookup sent six times, the sixth answered — and not its logoLost.
for (const [history, { setup, captured, code, logoLookups }] of Object.entries(HISTORIES)) {
  for (const allowLossy of [false, true]) {
    test(`the command line, ${history}${allowLossy ? ', --allow-lossy-download' : ', strict'}: the older read's exit, output and files`, async () => {
      setup();
      try {
        const was = older(`${history}${allowLossy ? ', --allow-lossy-download' : ', strict'}`);
        assert.equal(was.ambientSame, true, 'the older read sent the same requests and gave the same outcome on its two theme routes');
        // The SDK's lookup sent six times (the client's retries of a reset), then the capture's strict one: answered, it is
        // followed by the export of the logo (one more lookup); reset too, it is sent six times and the download stops.
        if (logoLookups) assert.equal(was.ambientLogoLookups, logoLookups, 'the older read\'s logo lookups');
        if (history === 'definitionsReset') assert.equal(was.ambientDefinitionsReads, 6, 'the older read\'s definitions read');
        const engine = await cli(history, allowLossy);
        assert.ok(engine.sent.every((r) => r.method === 'GET'), 'a download only reads');
        if (history === 'logo') assert.ok(engine.sent.some((r) => r.url.endsWith(LOGO_CONTINUATION)), 'the interrupted continuation was asked for');
        if (history === 'logoReset') assert.equal(engine.sent.filter((r) => isLogoLookup(r.url)).length, logoLookups, 'the logo lookups');
        assert.deepEqual(outcome(engine), was.explicit);
        // main reports the download's outcome through its result printer (which exits 1 on a failure), not through `exit`.
        assert.equal(engine.exitCode, null, engine.stderr);
        if (captured) {
          assert.match(engine.emitted, /^\{"ok":true/, engine.stderr);
          assert.equal(engine.spec.app.theme.logo.webResourceName, 'contoso_/images/logo.svg');
        } else if (allowLossy) {
          assert.match(engine.emitted, /^\{"ok":true/, engine.stderr);
          assert.equal('theme' in engine.spec.app, false, 'the theme is left out');
          assert.match(engine.stderr, /app\.theme was LEFT OUT/);
        } else {
          assert.match(engine.emitted, new RegExp(`^\\{"ok":false,"payload":\\{"ok":false,"code":"${code}"`));
          assert.deepEqual(engine.files, {}, 'a strict download that cannot capture the theme writes nothing');
        }
      } finally {
        lc.org.pageReads({});
      }
    });
  }
}

// One of the two approved activation differences (safety strengthenings; see theme-read-session.js), at the command line: the
// theme definitions read answers a continuation link to ANOTHER collection. The older read's ambient route fetched it and took its
// rows (recorded); its explicit route, and the command line now, refuse the link before it is fetched, so the capture is refused: a
// strict download writes nothing, a lossy one leaves the theme out. Real services do not send such links. The negative control — the
// same-path check planted away gives the ambient route's sends back — is gate-pairs-theme.test.js ("a continuation link to another
// collection").
for (const allowLossy of [false, true]) {
  test(`the command line, a continuation to another collection${allowLossy ? ', --allow-lossy-download' : ', strict'}: refused unfetched, as the older read's explicit route; its ambient route fetched it`, async () => {
    pointThemeAtLogo(lc.org);
    const was = older(`cross${allowLossy ? ', --allow-lossy-download' : ', strict'}`);
    assert.ok(was.ambientCross > 0, 'the older read\'s ambient route fetched the other collection');
    assert.equal(was.ambientSame, false);
    assert.equal(was.explicitCross, 0, 'its explicit route never sent it');
    const engine = await cli('cross', allowLossy);
    assert.equal(engine.sent.filter((r) => r.url.endsWith(CROSS_CONTINUATION)).length, 0, 'the other collection is never sent for');
    assert.ok(engine.sent.every((r) => r.method === 'GET'), 'a download only reads');
    assert.deepEqual(outcome(engine), was.explicit);
    if (allowLossy) {
      assert.match(engine.emitted, /^\{"ok":true/, engine.stderr);
      assert.equal('theme' in engine.spec.app, false, 'the theme is left out');
      assert.match(engine.stderr, /app\.theme was LEFT OUT/);
    } else {
      assert.match(engine.emitted, /^\{"ok":false,"payload":\{"ok":false,"code":"APP_THEME_READ_INCOMPLETE"/);
      assert.deepEqual(engine.files, {}, 'a strict download that cannot capture the theme writes nothing');
    }
  });
}
