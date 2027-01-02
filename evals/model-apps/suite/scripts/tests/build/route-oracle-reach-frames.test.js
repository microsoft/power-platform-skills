'use strict'; // @test area=build layer=recorded kind=behaviour
// The reach witness of the route recordings (helpers/route-oracle-recorder.js installReach) names the plugin frames that called a
// witnessed producer (`by`) and a write (`from`). It leaves out ONE frame of engine/support/required-ports.js: the arrow a taken port
// function is called through, which hands on the call and decides nothing — so a producer handed to the writer as a port is witnessed by
// the code that called it. Every other frame of that module is a caller like any other and stays: here a port behind a getter that
// writes when it is read is read by the required check (`examine`) on one take and by the optional take (`takeOptional`) on the other,
// and the two must be told apart.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { installReach, PLUGIN_DIR } = require('../helpers/route-oracle-recorder.js');
const { takePorts } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');

const PORTS = 'engine/support/required-ports.js';

function witness(t) {
  const load = Module._load;
  t.after(() => { Module._load = load; });
  const events = [];
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const reach = installReach({ emit: (e) => events.push(e), pluginDir: PLUGIN_DIR, fold, Module, spec: { sdk: ['pushArtifact'], sends: ['^POST '] } });
  const stamps = [];
  // A write as the transport stamps it: `from` is the plugin frames on the stack when it reached the port.
  function send() { stamps.push(reach.stamp('POST https://contoso.crm.dynamics.com/api/data/v9.2/contoso_things', send)); }
  const sdk = reach.sdk({ pushArtifact() { send(); } });
  return { events, stamps, sdk };
}

test('the reach witness tells a port read by the required check from one read by the optional take: only the forwarding arrow is left out', (t) => {
  const { events, stamps, sdk } = witness(t);
  const ports = { get probe() { sdk.pushArtifact(); return { go() {} }; } };
  takePorts('probe', ports, { probe: ['go'] });
  takePorts('probe', ports, {}, { probe: ['go'] });
  const reaches = events.filter((e) => e.ev === 'reach');
  assert.equal(reaches.length, 2);
  assert.equal(stamps.length, 2);
  const names = (frames) => frames.filter(([file]) => file === PORTS).map(([, name]) => name);
  assert.ok(names(reaches[0].by).includes('examine'), JSON.stringify(reaches[0].by));
  assert.ok(names(reaches[1].by).includes('takeOptional'), JSON.stringify(reaches[1].by));
  assert.notDeepEqual(reaches[0].by, reaches[1].by);
  assert.ok(names(stamps[0].from).includes('examine'), JSON.stringify(stamps[0].from));
  assert.ok(names(stamps[1].from).includes('takeOptional'), JSON.stringify(stamps[1].from));
  assert.notDeepEqual(stamps[0].from, stamps[1].from);
});

test('a port function called through what takePorts took is witnessed by its caller: the forwarding arrow is not a frame', (t) => {
  const { events, stamps, sdk } = witness(t);
  const taken = takePorts('probe', { write() { sdk.pushArtifact(); }, group: { write() { sdk.pushArtifact(); } } }, { write: null, group: ['write'] });
  taken.write();
  taken.group.write();
  const reaches = events.filter((e) => e.ev === 'reach');
  assert.equal(reaches.length, 2);
  for (const frames of [...reaches.map((r) => r.by), ...stamps.map((s) => s.from)]) {
    assert.deepEqual(frames.filter(([file]) => file === PORTS), [], JSON.stringify(frames));
  }
});
