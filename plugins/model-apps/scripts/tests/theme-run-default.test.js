'use strict'; // @test area=build layer=root kind=transition
// The ambient route's theme run is the composition's (engine/ports/writer.js WRITER_DEFAULTS themeRun; on the local route
// lib/sdk-build.js nodeWriterDefaults, which answers lib/app-theme-reads.js ambientThemeRunFor of the SDK it is handed): the build asks
// for it where it looked the ambient run up itself before — the same run, at the same moment, between the same requests. Pinned over
// the real vendored SDK and the theme fake (helpers/app-theme-server.js), as app-theme-port-lock.test.js runs the theme path: a changed
// theme (an apply and the proof that follows). On the engine route the lease's theme port answers instead, and the default is never asked.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inOwnFolder } = require('./helpers/own-app-folder.js');
const { membershipSpec, APP } = require('./helpers/app-membership-sdk.js');
const { appThemeServer } = require('./helpers/app-theme-server.js');
const { createPassthroughCreates } = require('../lib/creates-passthrough.js');
const owner = require('../lib/app-theme-reads.js');
const { runSdkBuild } = require('../lib/sdk-build.js');

const THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const THEME_CHANGED = { basePaletteColor: '#0F6CBD', appHeader: { background: '#445566', foreground: '#FFFFFF' } };
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const specWith = (theme) => {
  const built = membershipSpec({ hidden: false, mainForms: false });
  built.app.theme = theme;
  return built;
};

test('the ambient theme run is asked for between the same requests as before, of the provision SDK, and is one run per SDK', async (t) => {
  const server = appThemeServer(t, { engine: true });
  await server.sdk.initWorkspace();
  await server.sdk.fetchArtifact('app', APP);
  const opts = () => ({ apply: true, phases: ['app-shell'], creates: createPassthroughCreates(), warn: () => {} });
  await inOwnFolder(runSdkBuild)(specWith(THEME), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk });
  const mark = server.theme.requests.length;
  const asked = [];
  const runs = [];
  const real = owner.ambientThemeRunFor;
  t.mock.method(owner, 'ambientThemeRunFor', (sdk) => {
    const run = real(sdk);
    runs.push(run);
    const sent = server.theme.requests.slice(mark);
    asked.push({ afterRequests: sent.length, last: (sent[sent.length - 1] || '').replace(GUID, '<id>').split(' ').slice(0, 2).join(' '), sdk: sdk === server.sdk ? 'provision' : 'another' });
    return run;
  });
  await inOwnFolder(runSdkBuild)(specWith(THEME_CHANGED), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk });
  assert.deepStrictEqual(asked, EXPECTED);
  assert.ok(runs.every((run) => run === runs[0]), 'one run per SDK');
});

test('the build asks the composition\'s themeRun default for it, at the same moments, and never looks the ambient run up itself', async (t) => {
  const { entriesOver } = require('../../engine/build/entry-pair.js');
  const { runSdkBuild: writerBody } = require('../lib/build-writer/entry.js');
  const { nodeWriterPorts, nodeWriterDefaults } = require('../lib/sdk-build.js');
  const server = appThemeServer(t, { engine: true });
  await server.sdk.initWorkspace();
  await server.sdk.fetchArtifact('app', APP);
  const opts = () => ({ apply: true, phases: ['app-shell'], creates: createPassthroughCreates(), warn: () => {} });
  await inOwnFolder(runSdkBuild)(specWith(THEME), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk });
  const mark = server.theme.requests.length;
  const asked = [];
  const real = owner.ambientThemeRunFor;
  let ambient = 0;
  t.mock.method(owner, 'ambientThemeRunFor', () => { ambient += 1; throw new Error('the ambient theme run was looked up'); });
  const themeRun = (sdk) => {
    const sent = server.theme.requests.slice(mark);
    asked.push({ afterRequests: sent.length, last: (sent[sent.length - 1] || '').replace(GUID, '<id>').split(' ').slice(0, 2).join(' '), sdk: sdk === server.sdk ? 'provision' : 'another' });
    return real(sdk);
  };
  const composed = entriesOver(writerBody, { portsOf: nodeWriterPorts, defaults: Object.freeze({ ...nodeWriterDefaults, themeRun }) });
  await inOwnFolder(composed.runSdkBuild)(specWith(THEME_CHANGED), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk });
  assert.deepStrictEqual(asked, EXPECTED);
  assert.equal(ambient, 0);
});

// Captured from the build before the theme run became the composition's default: the apply asks after the solution's components are
// read, the proof after the sitemap is found — 12 and 71 requests into the measured build.
const EXPECTED = [
  { afterRequests: 12, last: 'GET /solutioncomponents?$select=objectid,componenttype,rootcomponentbehavior&$filter=_solutionid_value', sdk: 'provision' },
  { afterRequests: 71, last: 'GET /sitemaps?$select=sitemapid&$filter=sitemapnameunique', sdk: 'provision' },
];
