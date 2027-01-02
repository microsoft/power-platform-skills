'use strict'; // @test area=download layer=unit kind=behaviour
// engine/transport/read-policy.js against the WIRE: every request of the recorded model-app download, exactly as the HTTP client
// hands it to the port — method, URL as sent (percent-encoded or not, as the SDK built it), headers and body — must be admitted by
// the read policy, both before signing (admitCall) and as it leaves (admitSend). The recorded trace prints its targets decoded
// (helpers/schedule-replay.js `targetOf`), so it cannot be fed to the policy; this test runs the lifecycle's phases up to the download
// over the same recorded fake environment, captures each request at the client's final send, and first proves the capture IS the
// recorded download (the decoded targets equal the trace's, in order), so a policy that refuses the real wire form of a recorded read
// fails here.

require('../helpers/replay-determinism.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openLifecycle, storedFor, runSet, PHASES, THEME_PHASES } = require('../helpers/replay-lifecycle.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { createReadPolicy, readShapeRefusal, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');

const skip = recordingsSkip('schedule-replay');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const API_ROOT = /^\/api\/data\/v\d+\.\d+/;
const refusal = (code, message) => Object.assign(new Error(message), { code });

// The trace's target of a send (as helpers/schedule-replay.js prints it): the path and query after the API root, decoded.
const decodedTarget = (url) => { const u = new URL(url); return decodeURIComponent(u.pathname + u.search).replace(API_ROOT, ''); };
// The trace prints each send as `sN GET /target #<body digest>`.
const recordedTargets = (trace) => trace.split('\n').map((line) => /^s\d+ (\S+) (.*) #\S+$/.exec(line)).filter(Boolean).map((m) => ({ method: m[1], target: m[2] }));

test('every request of the recorded download, exactly as sent, is an admitted read — and a write beside it is not', { skip }, async () => {
  const stored = PHASES.slice(0, PHASES.indexOf('download') + 1).map((phase) => ({ phase, ...storedFor(phase, 'in-order') }));
  assert.ok(stored.every((s) => s.trace !== null), 'the in-order recordings are present');
  let phase = null;
  const wire = [];
  const observer = {
    // The function the HTTP client calls for every attempt: what it is given is what leaves.
    transport: (request) => (req) => {
      if (phase === 'download') wire.push({ method: req.method, url: req.url, headers: { ...req.headers }, body: req.body });
      return request(req);
    },
  };
  const lc = await openLifecycle({ observer, root: makeTempDir('read-policy-wire-') });
  for (const s of stored) {
    phase = s.phase;
    await lc.phase(s.phase, { eager: true });
  }

  const recorded = recordedTargets(stored[stored.length - 1].trace);
  assert.ok(recorded.length > 100, 'the recorded download was read');
  assert.deepEqual(wire.map((r) => ({ method: r.method, target: decodedTarget(r.url) })), recorded, 'the capture is the recorded download, in order');
  assert.ok(wire.some((r) => r.url.includes(' ')) && wire.some((r) => r.url.includes('%20')), 'the wire carries both framings the SDK sends');

  const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
  for (const request of wire) {
    assert.doesNotThrow(() => policy.admitSend(null, request), `${request.method} ${request.url}`);
    const { Authorization, ...unsigned } = request.headers;
    assert.equal(typeof Authorization, 'string');
    assert.doesNotThrow(() => policy.admitCall(null, { ...request, headers: unsigned }), `${request.method} ${request.url}`);
  }
  // The same requests with a write's method are not reads.
  for (const request of wire.slice(0, 5)) {
    assert.throws(() => policy.admitSend(null, { ...request, method: 'PATCH' }), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED);
  }
});

test('every request of the recorded theme downloads (--include-capabilities), exactly as sent, is an admitted read — its setting reads included', { skip }, async () => {
  // The theme family's downloads after the plain one (theme-off is the lifecycle's own download again, covered above): each phase's
  // capture is proved to be its recording before the policy is asked about it.
  const themed = THEME_PHASES.slice(1);
  const wire = Object.fromEntries(themed.map((p) => [p, []]));
  let at = -1; // -1: the family's set-up and theme-off; then the index in THEME_PHASES of the phase running
  const observer = {
    transport: (request) => (req) => {
      const phase = THEME_PHASES[at];
      if (wire[phase]) wire[phase].push({ method: req.method, url: req.url, headers: { ...req.headers }, body: req.body });
      return request(req);
    },
  };
  at = 0;
  await runSet('in-order', { family: 'theme', root: makeTempDir('read-policy-theme-wire-'), observer, onPhase: () => { at += 1; } });

  const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
  const sent = [];
  for (const phase of themed) {
    const { trace } = storedFor(phase, 'in-order');
    assert.ok(trace !== null, `${phase} is recorded`);
    assert.deepEqual(wire[phase].map((r) => ({ method: r.method, target: decodedTarget(r.url) })), recordedTargets(trace), `${phase}: the capture is the recorded download, in order`);
    for (const request of wire[phase]) {
      assert.doesNotThrow(() => policy.admitSend(null, request), `${phase}: ${request.method} ${request.url}`);
      const { Authorization, ...unsigned } = request.headers;
      assert.doesNotThrow(() => policy.admitCall(null, { ...request, headers: unsigned }), `${phase}: ${request.method} ${request.url}`);
      sent.push(request);
    }
  }
  // The theme's own read shapes are on the wire (so the shapes added for them are exercised), and the continuation of the paged read.
  const setting = sent.find((r) => r.url.includes('/RetrieveSetting(SettingName='));
  const unpublished = sent.find((r) => r.url.includes('/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'));
  assert.ok(setting && unpublished, 'the setting reads and the unpublished app settings read were sent');
  assert.ok(wire['theme-paged'].some((r) => r.url.includes('$skiptoken=')), 'the second page of setting definitions was read');

  // Negative controls, each beside an admitted request: the shapes admit those reads and nothing near them.
  const near = (request, url) => ({ ...request, url });
  const root = setting.url.slice(0, setting.url.indexOf('/RetrieveSetting('));
  for (const url of [
    `${root}/RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='contoso_kitchensink',Extra='x')`, // a parameter more
    `${root}/RetrieveSetting(AppUniqueName='contoso_kitchensink',SettingName='CustomThemeDefinition')`, // not the framed order
    `${root}/RetrieveSetting(SettingName='CustomThemeDefinition')/value`, // a segment after the Function
    `${root}/RetrieveSetting(SettingName=@p)?@p='CustomThemeDefinition'`, // a parameter alias (and a query option not a read's)
    `${root}/SaveSettingValue(SettingName='CustomThemeDefinition')`, // the setting WRITE, framed like the read
    `${root}/RetrieveSetting(SettingName='Custom%20Theme')`, // percent-encoded path
    `${root}/appsettings(503181a7-a143-451a-884a-263286f1d13f)/Microsoft.Dynamics.CRM.RetrieveUnpublished()`, // not a recorded form
  ]) {
    assert.notEqual(readShapeRefusal(near(setting, url), { origin: ORIGIN, signed: true, operation: 'app.read' }), null, url);
  }
  assert.throws(() => policy.admitSend(null, { ...unpublished, method: 'PATCH' }), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED);
});
