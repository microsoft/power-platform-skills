'use strict'; // @test area=build layer=root kind=behaviour
// The root's Power Apps credential check is handed to the connections part for one read only (host/build-root.js availabilityFor):
// it refuses, asking nothing, once that read has settled, and an answer that arrives after the read settled is refused too, so a
// part that started the check and did not wait for it cannot act on the answer after its read is over (start pac, say). Here a
// stand-in part starts the check, lets its read settle with no connections, and only then is the check's answer released.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const org = require('../helpers/route-oracle-org.js');
const { secureBuildRoot, fakeCli } = require('../helpers/secure-build-root.js');
const { makers: PRODUCTION } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');

const SHAREPOINT = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const SPEC = org.spec({ minimumPluginVersion: '2.21.0', connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' }] });

test('the root\'s check refuses an answer that comes after its read settled, as ended, and asks nothing when called again: no pac, no Azure CLI', async (t) => {
  const fake = fakeCli(t);
  fake.set({ mode: 'fail' });
  fake.setPac({ rows: [] });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  // The write parts' check, held until released: frozen, as the root takes only a frozen one.
  const check = Object.freeze(async function powerAppsAvailability(...given) {
    calls.push(given);
    await gate;
    return Object.freeze({ code: 'POWER_APPS_TOKEN_UNAVAILABLE', message: 'no credential' });
  });
  // A connections part that starts the check it is handed and does not wait for it: its read settles, answering no connections.
  const kept = [];
  const connections = async (_t, _task, availability) => {
    const pending = availability();
    pending.catch(() => {});
    kept.push({ availability, pending });
    return [];
  };
  const refs = [];
  const r = await secureBuildRoot({
    managed: false, spec: SPEC, compat: true, connections, makers: { configuration: PRODUCTION.configuration },
    seal: (ops, ref) => { refs.push(ref); return Object.freeze({}); }, extra: { dispatch: D_KIT, managedCreate: MC_KIT, powerAppsAvailability: check },
  });
  let late;
  let again;
  try {
    // Inside the attempt, so its lease is live and not cancelled: only the read is over when the answer comes.
    await r.built.withAttempt('attempt', async () => {
      await refs[refs.length - 1].connections();
      assert.deepEqual([kept.length, calls], [1, [[]]], 'the check was started, and asked once, before the read settled');
      release();
      late = await kept[0].pending.then(() => null, (error) => error);
      again = await kept[0].availability().then(() => null, (error) => error);
    });
  } finally {
    release();
    await r.close();
  }
  for (const [what, error] of [['the late answer', late], ['a call after the read settled', again]]) {
    assert.equal(error && error.code, 'CANCELLED', `${what}: ${error && error.message}`);
    assert.match(error.message, /the read it was handed to has ended/, what);
  }
  assert.equal(calls.length, 1, 'the call after the read settled was refused before it asked');
  assert.deepEqual([fake.launches().length, fake.pac().length], [0, 0], 'no Azure CLI and no pac was started');
});
