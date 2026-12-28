'use strict'; // @test area=support layer=entry kind=guard
// The ordered comparison's own proof (helpers/create-ordered-comparison.js over helpers/create-ordered-trace-preload.js). Both runs here use
// this checkout's plugin, so every run of a scenario must be the same as the one before it, and every deliberate change made to the second
// run (helpers/page-upload-rerun-child.js, `perturb`) must be found, at the event where it was made:
//   - a command line naming another id: one character of the fixed app id;
//   - one unrelated file left behind by an upload that failed;
//   - one byte of the request whose answer is then lost, changed before it is sent;
//   - a module loaded that the run does not load;
//   - an environment read, a random draw, a timer, one byte of a request header or body, one byte of stderr, a look for the telemetry
//     consent file, and a record module touching the record folder on a route that keeps no record.
// A trace that does not reach the end of its run is a difference too.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { SCENARIOS, SUPPLEMENTAL, compareScenario, runOnce, differences } = require('./helpers/create-ordered-comparison.js');

const APP_ID = '22222222-2222-4222-8222-222222222222';
const scenario = (key) => {
  const sc = SCENARIOS.find((s) => s.key === key);
  assert.ok(sc, `no scenario ${key}`);
  return sc;
};
const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'ordered-'));
let rootCount = 0;
const freshRoot = () => path.join(roots, String((rootCount += 1)));
const compare = (key, perturb) => compareScenario(scenario(key), { baseTree: PLUGIN_ROOT, headTree: PLUGIN_ROOT, root: freshRoot(), perturb });
// The main thread's events as the comparison shows them: [thread, ...facts] with the attribution dropped.
const mainEvents = (run) => run.events.filter((e) => e[1] === 0).map((e) => JSON.stringify([e[1], ...e.slice(2, e[e.length - 1] === 'record' ? -1 : undefined)]));
// The single difference a perturbation may cause, found in the main thread's trace.
const onlyTraceDifference = (r) => {
  assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1));
  const [d] = r.differences;
  assert.equal(d.section, 'trace');
  assert.equal(d.thread, 'main');
  return d;
};
// The first difference a perturbation that changes what the run goes on to do (an id it sends, a draw that moves every later draw) causes:
// the main thread's trace, where it was made. What follows from it (the output, the exit, the files) may differ too.
const firstTraceDifference = (r) => {
  const [d] = r.differences;
  assert.ok(d, 'the change was found');
  assert.equal(d.section, 'trace', JSON.stringify(r.differences, null, 1));
  assert.equal(d.thread, 'main');
  return d;
};
const firstIndex = (run, predicate) => {
  const at = mainEvents(run).findIndex((e) => predicate(JSON.parse(e)));
  assert.ok(at >= 0, 'the run has no such event');
  return at;
};
const isWriteDispatch = (e) => e[1] === 'dispatch' && e[2] !== 'GET';

process.on('exit', () => fs.rmSync(roots, { recursive: true, force: true, maxRetries: 5 }));

describe('two runs of one tree are the same', { concurrency: 4 }, () => {
  for (const key of ['script:upload/create-placed', 'dispatch:upload/create', 'script:upload/placed-lost-batch', 'dispatch:command/add-to-app']) {
    it(key, async () => {
      const r = await compare(key);
      assert.deepEqual(r.differences, []);
      assert.ok(r.base.events.length > 100, 'the trace is a whole run');
    });
  }
});

describe('each deliberate change is found at the event where it was made', { concurrency: 4 }, () => {
  it('one character of the fixed app id: at the first event that names the app', async () => {
    const r = await compare('script:upload/create-placed', { kind: 'guid-character', id: APP_ID });
    const d = firstTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, (e) => JSON.stringify(e).includes(APP_ID)));
    assert.ok(d.base.includes(APP_ID), d.base);
    assert.ok(d.head.includes(`${APP_ID.slice(0, -1)}0`) && !d.head.includes(APP_ID), d.head);
  });

  it('a file left behind by an upload that failed: in the files, and nowhere else', async () => {
    const r = await compare('script:upload/placed-lost-batch', { kind: 'leave-file', name: 'left-behind.txt' });
    assert.equal(r.base.exit.status, 1, 'the upload fails');
    assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1));
    const [d] = r.differences;
    assert.equal(d.section, 'files');
    assert.deepEqual(d.missing, []);
    assert.equal(d.extra.length, 1);
    assert.match(d.extra[0], /^work\/left-behind\.txt [0-9a-f]{16}:5$/);
  });

  it('a request changed before its answer is lost: at that request', async () => {
    const r = await compare('script:upload/placed-lost-batch', { kind: 'request-before-lost' });
    const d = onlyTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, isWriteDispatch));
    assert.match(d.base, /^\[0,"dispatch","POST","[^"]*\/\$batch"/);
    assert.match(d.head, /^\[0,"dispatch","POST","[^"]*\/\$batch"/);
    assert.ok(r.head.events.some((e) => e[2] === 'lost'), 'the answer was lost');
  });

  it('a module loaded that the run does not load: at that load', async () => {
    const before = await runOnce(scenario('dispatch:upload/create'), PLUGIN_ROOT, freshRoot());
    const loaded = new Set(before.events.filter((e) => e[2] === 'load').map((e) => e[3]));
    const module = fs.readdirSync(path.join(PLUGIN_ROOT, 'scripts', 'host')).filter((f) => f.endsWith('.js')).sort().find((f) => !loaded.has(`<PLUGIN>/scripts/host/${f}`));
    const r = await compare('dispatch:upload/create', { kind: 'load', module });
    const d = onlyTraceDifference(r);
    assert.ok(d.head.startsWith(`[0,"load","<PLUGIN>/scripts/host/${module}"`), d.head);
  });

  it('an environment read: at the read', async () => {
    const d = onlyTraceDifference(await compare('dispatch:upload/create', { kind: 'getter', name: 'ORDERED_TRACE_EXTRA' }));
    assert.equal(d.head, '[0,"env","get","ORDERED_TRACE_EXTRA"]');
  });

  it('a random id drawn: at the draw', async () => {
    const r = await compare('dispatch:upload/create', { kind: 'draw' });
    const d = firstTraceDifference(r);
    assert.equal(d.headIndex, firstIndex(r.head, (e) => e[1] === 'draw'));
    assert.match(d.head, /^\[0,"draw","randomUUID","[0-9a-f-]{36}"\]$/);
  });

  it('a timer armed: at the timer (and the time it moved the clock by shows in what the run writes)', async () => {
    const d = firstTraceDifference(await compare('dispatch:upload/create', { kind: 'wait' }));
    assert.equal(d.head, '[0,"timer","setTimeout",0]');
  });

  it('one byte of a request header: at the first request', async () => {
    const r = await compare('script:upload/create', { kind: 'header-byte' });
    const d = onlyTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, (e) => e[1] === 'dispatch'));
    assert.match(d.head, /^\[0,"dispatch",/);
  });

  it('one byte of a request body: at the first write', async () => {
    const r = await compare('script:upload/create', { kind: 'body-byte' });
    const d = onlyTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, isWriteDispatch));
    assert.match(d.head, /^\[0,"dispatch","POST",/);
  });

  it('one byte of stderr: in stderr, and nowhere else', async () => {
    const r = await compare('script:upload/refused-before-read', { kind: 'stderr-byte' });
    assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1));
    assert.equal(r.differences[0].section, 'stderr');
    assert.equal(r.differences[0].index, r.base.stderr.length);
  });

  it('a look for the telemetry consent file: at that look', async () => {
    const d = onlyTraceDifference(await compare('dispatch:upload/create', { kind: 'telemetry' }));
    assert.equal(d.head, '[0,"fs","existsSync","<ROOT>/config/config.json","ok"]');
  });

  it('a record module touching the record folder on a route that keeps no record: at its first event', async () => {
    const d = onlyTraceDifference(await compare('dispatch:upload/create', { kind: 'record-operation' }));
    assert.equal(d.why, 'a record event on a route that keeps no record');
    assert.match(d.head, /^\[0,"load","<ROOT>\/harness\/perturb\/scripts\/host\/create-intent-store\.js"/);
  });

  it('the same record events are the record\'s own on an upload that places a fresh page', async () => {
    const r = await compare('script:upload/create-placed', { kind: 'record-operation' });
    assert.deepEqual(r.differences, []);
    assert.ok(r.head.events.some((e) => e[e.length - 1] === 'record'), 'the head run has record events');
  });
});

describe('a placed create the service refuses before it writes makes its record, retires it and says nothing of it', { concurrency: 2 }, () => {
  for (const sc of SUPPLEMENTAL) {
    it(sc.key, async () => {
      const run = await runOnce(sc, PLUGIN_ROOT, freshRoot());
      assert.deepEqual(run.exit, { status: 1, signal: null }, 'the upload fails');
      assert.equal(run.service.requests.filter((r) => r === 'POST /$batch').length, 1, 'one batch, refused');
      assert.deepEqual(run.service.pages.map((p) => p.name), ['Overview', 'alpha', 'Existing'], 'no page made');
      assert.equal(run.service.app.publishAttempts, 0, 'nothing placed');
      assert.equal(run.recordsAtFirstBatch.length, 1, 'the record was there as the batch went out');
      assert.deepEqual(run.files.filter((f) => f.startsWith('config/model-apps/page-create/') && !f.endsWith('/')), [], 'and is gone');
      assert.doesNotMatch(`${run.stdout}${run.stderr}`, /record/, 'nothing said of it');
      assert.match(`${run.stdout}${run.stderr}`, /was not created \(nothing was written\): HTTP 400 .*: injected/);
    });
  }
});

it('a trace that does not reach the end of its run is a difference', async () => {
  const sc = scenario('dispatch:command/list');
  const run = await runOnce(sc, PLUGIN_ROOT, freshRoot());
  assert.deepEqual(differences(sc, run, run), []);
  const cut = { ...run, events: run.events.filter((e) => !['exit', 'end'].includes(e[2])) };
  assert.deepEqual(differences(sc, run, cut).map((d) => [d.section, d.run]), [['incomplete', 'head']]);
});
