'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The verify pass takes its host ports when a pass starts (engine/support/required-ports.js portsOnUse): a host that lacks one is
// refused with a typed PORT_MISSING naming every missing member, in the order VERIFY_PORTS lists them, before the pass looks at
// `read` at all — so a verify over an incomplete host neither reads nor reports.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVerifySpec, VERIFY_PORTS } = require('../../../../../plugins/model-apps/engine/verify/verify-spec.js');

const PORTS = () => ({
  pageRefs: { extractNavTargets: () => [], strayPageRefs: () => [] },
  webResources: { contentState: () => ({ state: 'same' }) },
  aiSettings: { proveAppOverride: async () => ({ proven: true }) },
  loadStableViewIdentity: () => () => null,
});

// A `read` that records every member the pass looks up, and answers nothing.
function watchedRead() {
  const touched = [];
  const read = new Proxy({}, { get: (_, key) => { touched.push(String(key)); return undefined; } });
  return { read, touched };
}

test('the ports the verify pass takes are the four it uses, frozen', () => {
  assert.deepEqual(VERIFY_PORTS, {
    pageRefs: ['extractNavTargets', 'strayPageRefs'],
    webResources: ['contentState'],
    aiSettings: ['proveAppOverride'],
    loadStableViewIdentity: null,
  });
  assert.ok(Object.isFrozen(VERIFY_PORTS) && Object.values(VERIFY_PORTS).every((v) => v === null || Object.isFrozen(v)));
  assert.ok(Object.isFrozen(createVerifySpec(PORTS())));
});

test('a host with no ports is refused when a pass starts, every member named, before any read', async () => {
  const { verifySpec } = createVerifySpec({});
  const { read, touched } = watchedRead();
  await assert.rejects(verifySpec({ entities: [{ schemaName: 'contoso_item' }] }, read), (e) => e instanceof TypeError && e.code === 'PORT_MISSING'
    && e.ports.join() === 'pageRefs.extractNavTargets,pageRefs.strayPageRefs,webResources.contentState,aiSettings.proveAppOverride,loadStableViewIdentity');
  assert.deepEqual(touched, []);
});

for (const [missing, strip] of [
  ['pageRefs.extractNavTargets', (p) => { delete p.pageRefs.extractNavTargets; }],
  ['pageRefs.strayPageRefs', (p) => { delete p.pageRefs.strayPageRefs; }],
  ['webResources.contentState', (p) => { p.webResources = {}; }],
  ['aiSettings.proveAppOverride', (p) => { p.aiSettings.proveAppOverride = 'not a function'; }],
  ['loadStableViewIdentity', (p) => { delete p.loadStableViewIdentity; }],
]) {
  test(`a host without ${missing} is refused naming it alone, before any read, even on a spec that would never call it`, async () => {
    const ports = PORTS();
    strip(ports);
    const { verifySpec } = createVerifySpec(ports);
    const { read, touched } = watchedRead();
    await assert.rejects(verifySpec({}, read, { concurrency: 1 }), (e) => e.code === 'PORT_MISSING' && e.ports.join() === missing);
    assert.deepEqual(touched, []);
  });
}

test('a port is taken from the host once, at the first pass, not again on each pass', async () => {
  const ports = PORTS();
  let reads = 0;
  const host = { ...ports, get pageRefs() { reads++; return ports.pageRefs; } };
  const { verifySpec } = createVerifySpec(host);
  assert.equal(reads, 0);
  // `{}` as the read has none of the members a pass calls, so each pass ends in a TypeError of its own once ports are taken.
  await assert.rejects(verifySpec({}, {}), (e) => e.code !== 'PORT_MISSING');
  await assert.rejects(verifySpec({}, {}), (e) => e.code !== 'PORT_MISSING');
  assert.equal(reads, 1);
});
