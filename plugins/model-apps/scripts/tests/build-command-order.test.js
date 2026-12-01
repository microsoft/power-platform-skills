'use strict'; // @test area=build layer=unit kind=pin

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { appFiles, command, json, watch } = require('./helpers/build-command-capture.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { spec } = require('./helpers/route-oracle-org.js');
const store = require('../lib/apply-snapshot-store.js');
const journal = require('../lib/build-journal.js');
const engine = require('../lib/sdk-build.js');
const changedOnly = require('../lib/changed-only-flow.js');
const verify = require('../lib/verify-spec.js');
const pages = require('../lib/genpage-sdk.js');
const maker = require('../lib/maker-sdk.js');
const http = require('../lib/sdk-http-client.js');
const { TOKEN } = require('./helpers/reach-cli.js');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: today implicit inline page verify awaits its reader disposal before closing the journal and disposing the SDKs');

function pageSpec() {
  const app = spec();
  app.pages = [{ key: 'overview', name: 'Kitchen Page', purpose: 'A project overview.', dataSources: ['contoso_project'],
    source: { kind: 'tsx', codeFile: 'KitchenPage.tsx' } }];
  app.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Kitchen Page' });
  return app;
}

function fixture(t, { app = spec(), org = createLifecycleOrg(), reply, runAttempt, authVerdict, beforeCas, holdPageDisposal } = {}) {
  const files = appFiles(app);
  const trace = [];
  const states = [];
  const attempts = [];
  const orchestration = [];
  let generation;
  const approvalPath = path.join(files.workspace, 'destructive-approval.json');
  const approve = () => fs.writeFileSync(approvalPath, JSON.stringify({
    schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: {}, sitemapRemovals: [],
  }));
  const realRead = store.readSnapshot;
  const realCas = store.casWriteSnapshot;
  const createClient = http.createAzHttpClient;
  t.mock.method(http, 'createAzHttpClient', (env, opts) => {
    // The independently constructed page client owns its auth memo. Keep its actual transport and retry logic.
    assert.equal(typeof opts.request, 'function');
    return createClient(env, { ...opts, getToken: () => TOKEN, sleep: async () => {} });
  });
  watch(t, store, 'claimBaselineSnapshot', () => trace.push('claim'), (r) => { generation = r.generation; });
  watch(t, store, 'invalidateSnapshot', () => trace.push('invalidate'), (r) => { if (r.ok) generation = r.generation; });
  watch(t, store, 'readSnapshot', () => {}, (r) => {
    if (trace.at(-1) === 'journal close' || trace.at(-1) === 'approval consume' || trace.at(-1) === 'approval kept') {
      trace.push(r?.generation === generation ? 'generation held' : 'generation moved');
    }
  });
  watch(t, store, 'casWriteSnapshot', ([, , expected]) => {
    trace.push('CAS');
    assert.equal(expected, generation);
    beforeCas?.();
  }, (r) => trace.push(r.ok ? 'CAS pass' : 'CAS conflict'));
  watch(t, fs, 'unlinkSync', ([file]) => { if (file === approvalPath) trace.push('approval consume'); });
  watch(t, journal, 'openJournal', () => trace.push('journal open'), (opened) => {
    watch(t, opened, 'record', ([event]) => { if (event.phase === 'verify') trace.push(`journal verify ${event.status}`); });
    watch(t, opened, 'close', ([end]) => {
      trace.push('journal close');
      states.push(end);
    }, () => {
      if (fs.existsSync(approvalPath) && states.at(-1).verify === 'fail') trace.push('approval kept');
    });
  });
  watch(t, maker, 'createMakerSdk', () => {}, (sdk) => {
    watch(t, sdk, 'dispose', () => {
      trace.push('dispose SDK');
      if (attempts.some((opts) => sdk === opts.sdk || sdk === opts.provisionSdk)) trace.push('dispose build SDK');
    });
  });
  watch(t, engine, 'openBuildBindingGroups', () => trace.push('open groups'));
  const realChangedOnly = changedOnly.runChangedOnlyApply;
  t.mock.method(changedOnly, 'runChangedOnlyApply', ({ deps, ...args }) => realChangedOnly({
    ...args, deps: { ...deps, buildModelApp(...buildArgs) {
      orchestration.push('buildModelApp');
      return deps.buildModelApp(...buildArgs);
    } },
  }));
  const realBuild = engine.runSdkBuild;
  t.mock.method(engine, 'runSdkBuild', (...args) => {
    attempts.push(args[1]);
    trace.push(args[1].changedOnly?.fastApply ? 'fast attempt' : 'full attempt');
    return runAttempt ? runAttempt(realBuild, ...args) : realBuild(...args);
  });
  watch(t, verify, 'verifySpec', () => trace.push('verify'));
  // Only the verify's own page backend is traced: on the engine route the build's pages part makes one from the same factory before
  // the build completes, and what it reads is the build's (the same reads the earlier construction sent through its own client).
  const realPages = pages.makeGenpageSdk;
  t.mock.method(pages, 'makeGenpageSdk', function (...args) {
    const backend = Reflect.apply(realPages, this, args);
    if (!trace.slice(traceStart).includes('human complete')) return backend;
    trace.push('verify backend');
    watchVerifyBackend(backend);
    return backend;
  });
  function watchVerifyBackend(backend) {
    watch(t, backend, 'enumerateEnv', () => trace.push('verify page read'));
    const dispose = backend.dispose;
    t.mock.method(backend, 'dispose', function () {
      trace.push('dispose verify backend');
      if (!holdPageDisposal) return dispose.call(this);
      return holdPageDisposal.wait().then(async () => {
        const result = await dispose.call(this);
        trace.push('verify backend disposed');
        return result;
      });
    });
  }

  const entries = new Map();
  let writing;
  let traceStart;
  function run(args = []) {
    writing = false;
    traceStart = trace.length;
    const key = JSON.stringify(args);
    // Same CLI module for sequential invocations with the same arguments: module-local state is not reset.
    if (!entries.has(key)) entries.set(key, command('build-model-app.js', {
      org, trace, authVerdict,
      argv: ['--env', org.origin, '--spec', `@${files.specPath}`, '--apply', '--publish', '--non-interactive', '--allow-destructive', ...args],
      request: async (req, endpoint) => {
        if (endpoint === '/WhoAmI') trace.push('identity WhoAmI');
        if (endpoint === '/appmodules' && trace.at(-1) === 'identity WhoAmI') trace.push('identity app');
        if (endpoint.endsWith('.ExportTranslation')) trace.push('export translation');
        if (endpoint === '/uxagentprojects' && req.method === 'GET' && trace.slice(traceStart).includes('verify')) trace.push('verify page wire');
        if (req.method !== 'GET' && !writing && !endpoint.endsWith('.ExportTranslation')) {
          trace.push('first send');
          writing = true;
        }
        return reply?.(req, endpoint, trace);
      },
    }));
    return entries.get(key).run();
  }
  function move() {
    const snapshot = realRead(files.workspace);
    assert.ok(realCas(files.workspace, { ...snapshot, generation: 'another-generation' }, snapshot.generation).ok);
    trace.push('foreign generation');
  }
  const log = () => fs.readFileSync(path.join(files.workspace, 'build-log.jsonl'), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  const status = () => JSON.parse(fs.readFileSync(path.join(files.workspace, 'build-status.json'), 'utf8'));
  return { ...files, org, trace, states, attempts, orchestration, approve, approvalPath, run, move, log, status, snapshot: () => realRead(files.workspace) };
}

const only = (trace, ...events) => trace.filter((event) => events.includes(event));
// Steps that only the earlier build construction had: its per-attempt runner, its publication barrier and send observer, the binding groups it opened before an attempt, the two
// SDKs it made and disposed, and the second identity read (WhoAmI, then the app) it sent after a changed-only build. The engine route
// has none of them (its root owns its clients; the identity is the sign-in check's one answer, host/build-host-select.js
// engineBootstrap), so an order compares the steps a maker can see and both routes share: the journal, the sends, verify, the
// approval, the snapshot and the exit.
const CONSTRUCTION = new Set(['full attempt', 'fast attempt', 'open groups', 'dispose SDK', 'dispose build SDK', 'identity WhoAmI', 'identity app', 'barrier', 'observer']);
const shared = (list) => list.filter((event) => !CONSTRUCTION.has(event));
const assertOrder = (actual, expected, ...message) => assert.deepEqual(shared(actual), shared(expected), ...message);
const fullEvents = ['journal open', 'identity WhoAmI', 'identity app', 'claim', 'open groups', 'full attempt', 'first send',
  'human complete', 'verify', 'journal verify ok', 'journal close', 'approval consume', 'generation held', 'CAS', 'CAS pass', 'exit 0'];

function holdBoundary(label) {
  let arrived, release;
  const entered = new Promise((resolve) => { arrived = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  return {
    wait() { arrived(); return held; },
    async finish(run, checkWhileHeld) {
      try {
        await Promise.race([entered, run.then(({ stderr, payload }) =>
          assert.fail(`the command exited without reaching ${label}\n${stderr}\n${JSON.stringify(payload)}`))]);
        // Drain queued continuations while the answer is withheld. A caller that did not await
        // the answer can close the synchronous journal in this turn.
        await nextTurn();
        checkWhileHeld();
      } finally {
        release();
        await run;
      }
      return run;
    },
  };
}

test('today implicit inline page verify awaits its reader disposal before closing the journal and disposing the SDKs', async (t) => {
  const disposal = holdBoundary('inline page reader disposal');
  const f = fixture(t, { app: pageSpec(), holdPageDisposal: disposal });
  const r = await disposal.finish(f.run(), () => {
    assertOrder(only(f.trace, 'dispose verify backend', 'verify backend disposed', 'journal close', 'dispose build SDK'), ['dispose verify backend']);
    assert.equal(f.status().state, 'running');
  });
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.verify?.ok, true, 'the page-bearing build must verify even without the flag');
  const steps = ['first send', 'human complete', 'verify backend', 'verify', 'verify page read', 'verify page wire',
    'dispose verify backend', 'verify backend disposed', 'journal close', 'dispose build SDK', 'dispose build SDK', 'exit 0'];
  assertOrder(only(f.trace, ...steps, 'export translation'), steps);
  assert.deepEqual(f.org.unexpected, []);
});

test('today explicit inline verify asks for a translation export after a form read missing a caption, without reading any page', async (t) => {
  const org = createLifecycleOrg({ baseLanguage: 1033, provisionedLanguages: [1033, 3082] });
  const app = spec({ forms: [{ entity: 'contoso_project', name: 'Project', formType: 'Main', layout: 'explicit',
    tabs: [{ name: 'main', label: 'Resumen', sections: [
      { name: 'basics', label: 'Detalles', fields: ['contoso_name'] },
    ] }],
  }] });
  const f = fixture(t, { app, org, async reply(req, endpoint, trace) {
    if (endpoint === '/RetrieveProvisionedLanguages' && req.method === 'GET') return json({ RetrieveProvisionedLanguages: [1033, 3082] });
    if (endpoint.endsWith('.ExportTranslation')) {
      assert.equal(req.method, 'POST');
      assert.deepEqual(JSON.parse(req.body), { SolutionName: app.solution.uniqueName });
      return json({ error: { code: '0x80040220', message: 'Translation export is not permitted.' } }, 403);
    }
    if (trace.includes('verify') && endpoint.startsWith('/systemforms') && req.method === 'GET') {
      const answer = await org.request(req);
      const body = JSON.parse(answer.body);
      for (const row of body.value ?? [body]) {
        if (typeof row.formxml !== 'string') continue;
        // The build writes the requested LCID. Model a service read that exposes only its base language.
        const kept = row.formxml.replace(/(<label\b[^>]*languagecode=")3082(")/g, (_, start, end) => `${start}1033${end}`);
        if (kept !== row.formxml) trace.push('form read missing caption');
        row.formxml = kept;
      }
      return { ...answer, body: JSON.stringify(body) };
    }
  } });
  const r = await f.run(['--verify', '--language-code', '3082']);
  assert.equal(r.exit, 0, r.stderr);
  assert.match(r.payload.verify.unverified.join(' '), /translation export/i);
  // No page is read, by the verify's backend or on the wire. Whether the verify makes a page backend it then reads nothing through is
  // construction: the earlier one made and disposed one here, the engine route makes none.
  assertOrder(only(f.trace, 'verify', 'form read missing caption', 'export translation', 'verify page read', 'verify page wire', 'journal close'), [
    'verify', 'form read missing caption', 'export translation', 'journal close',
  ]);
  assert.deepEqual(org.unexpected, []);
});

test('today a fresh changed-only full build verifies, closes the journal and consumes approval before reading its new identity and committing', async (t) => {
  const f = fixture(t);
  f.approve();
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.changedOnly.decision, 'full');
  assert.equal(f.snapshot().eligible, true);
  assert.equal(fs.existsSync(f.approvalPath), false);
  assertOrder(only(f.trace, ...fullEvents), [
    ...fullEvents.slice(0, -3), 'identity WhoAmI', 'identity app', ...fullEvents.slice(-3),
  ]);
  assert.deepEqual(f.states.map((s) => [s.status, s.verify]), [['complete', 'pass']]);
});

test('today a changed-only pages fast build invalidates, writes, verifies and then re-blesses', async (t) => {
  const f = fixture(t, { app: pageSpec() });
  const seed = await f.run(['--changed-only']);
  assert.equal(seed.exit, 0, seed.stderr);
  f.approve();
  f.writePage('Edited');
  f.trace.length = 0;
  const r = await f.run(['--changed-only']);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.changedOnly.decision, 'fast');
  assert.equal(f.snapshot().eligible, true);
  assert.ok(fs.existsSync(f.approvalPath), 'the pages-only fast path leaves approval untouched');
  // The verify reads the pages on the wire before the journal closes. Through which backend is construction: the earlier one made the
  // verify a backend of its own, the engine route's verify reads through the pages part's.
  const steps = ['journal open', 'identity WhoAmI', 'identity app', 'invalidate', 'open groups', 'fast attempt', 'first send',
    'human complete', 'verify', 'verify page wire', 'journal close', 'generation held', 'CAS', 'CAS pass', 'exit 0'];
  assertOrder(only(f.trace, ...steps, 'full attempt', 'approval consume'), steps);
});

test('today changed-only noop opens a journal but does not enter the build, verify, or close the journal', async (t) => {
  const f = fixture(t);
  const seed = await f.run(['--changed-only']);
  assert.equal(seed.exit, 0, seed.stderr);
  f.approve();
  const generation = f.snapshot().generation;
  f.trace.length = 0;
  f.orchestration.length = 0;
  const logMark = f.log().length;
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.noop, true);
  assert.equal(f.snapshot().generation, generation);
  assert.deepEqual(f.orchestration, [], 'no build orchestration even though the command opened its SDKs');
  assert.deepEqual(f.log().slice(logMark).map((entry) => entry.event), ['run-start']);
  assert.equal(f.status().state, 'running');
  assert.ok(fs.existsSync(f.approvalPath));
  assertOrder(only(f.trace, ...fullEvents, 'fast attempt', 'dispose SDK'), [
    'journal open', 'identity WhoAmI', 'identity app', 'dispose SDK', 'dispose SDK', 'exit 0',
  ]);
});

test('today a generation moved during the build is detected after journal and approval, before fresh identity', async (t) => {
  let f;
  f = fixture(t, { reply(req, endpoint) { if (req.method === 'POST' && endpoint === '/appmodules') f.move(); } });
  f.approve();
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 1, r.stderr);
  assert.match(r.payload.errors.join(' '), /workspace changed while this build ran/);
  assert.equal(f.snapshot().eligible, false);
  assert.equal(fs.existsSync(f.approvalPath), false);
  assertOrder(only(f.trace, ...fullEvents, 'generation moved', 'foreign generation', 'exit 1'), [
    ...fullEvents.slice(0, 7), 'foreign generation', ...fullEvents.slice(7, 12), 'generation moved', 'exit 1',
  ]);
});

// The generation is moved at the last moment it can be, as the snapshot commit starts. The earlier construction also re-read the
// identity there (WhoAmI, then the app) and was first pinned with the move made during that read; the engine route sends no such read
// (the identity is the sign-in check's one answer), so the move is made where both routes still have a step: the commit itself.
test('today a generation moved after provisional completion loses CAS', async (t) => {
  let f;
  let moved = false;
  f = fixture(t, { beforeCas() { if (!moved) { moved = true; f.move(); } } });
  f.approve();
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 1, r.stderr);
  assert.match(r.payload.errors.join(' '), /workspace changed while this build ran/);
  assert.equal(f.snapshot().eligible, false);
  assert.equal(fs.existsSync(f.approvalPath), false);
  assertOrder(only(f.trace, ...fullEvents, 'foreign generation', 'CAS conflict', 'exit 1'), [
    ...fullEvents.slice(0, -3), 'CAS', 'foreign generation', 'CAS conflict', 'exit 1',
  ]);
});

test('today explicit verify failure exits nonzero, records complete with failed verify and leaves consent and the baseline ineligible', async (t) => {
  const f = fixture(t, { reply(req, endpoint, trace) {
    if (trace.includes('verify') && endpoint === '/appmodules' && req.method === 'GET') {
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' };
    }
  } });
  f.approve();
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 1, r.stderr);
  assert.equal(r.payload.ok, true);
  assert.equal(r.payload.verify.ok, false);
  assert.equal(f.snapshot().eligible, false);
  assert.equal(fs.existsSync(f.approvalPath), true);
  assertOrder(only(f.trace, ...fullEvents, 'approval kept', 'journal verify error', 'exit 1'), [
    ...fullEvents.slice(0, 9), 'journal verify error', 'journal close', 'approval kept', 'generation held', 'exit 1',
  ]);
  assert.deepEqual(f.states.map((s) => [s.status, s.verify]), [['complete', 'fail']]);
  assert.deepEqual(f.log().slice(-2).map((s) => [s.event, s.status, s.verify]), [
    ['step', 'error', undefined], ['run-end', 'complete', 'fail'],
  ]);
  assert.equal(f.status().state, 'done');
});


test('today a terminal halt waits for the owed default-view publish answer before closing the journal and disposing the SDKs', async (t) => {
  const settlement = holdBoundary('owed default-view publication');
  // Refuse the next artifact after enrichment, before the real SDK's pre-app table publish can pay the debt.
  const app = spec({ charts: [{ entity: 'contoso_project', name: 'By Status', chartType: 'Column', groupBy: 'contoso_status' }] });
  app.entities[0].columns.push({ schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] });
  const org = createLifecycleOrg();
  const f = fixture(t, { app, org, async reply(req, endpoint, trace) {
    if (req.method === 'PATCH' && endpoint.startsWith('/savedqueries(')) {
      const answer = await org.request(req);
      if (answer.statusCode >= 200 && answer.statusCode < 300) trace.push('default view saved');
      return answer;
    }
    if (req.method === 'POST' && endpoint === '/savedqueryvisualizations') {
      trace.push('chart create refused');
      return json({ error: { code: '0x80040203', message: 'Chart create refused for this build.' } }, 400);
    }
    if (req.method === 'POST' && endpoint === '/PublishXml' &&
        JSON.parse(req.body).ParameterXml.includes('<entity>contoso_project</entity>')) {
      trace.push('publish sent');
      const answer = await org.request(req);
      await settlement.wait();
      trace.push('publish answered');
      return answer;
    }
  } });
  const r = await settlement.finish(f.run(), () => {
    assert.ok(f.trace.indexOf('default view saved') !== -1);
    assert.ok(f.trace.lastIndexOf('default view saved') < f.trace.indexOf('chart create refused'), f.trace.join(' → '));
    assertOrder(only(f.trace, 'chart create refused', 'publish sent', 'publish answered', 'journal close', 'dispose build SDK'), [
      'chart create refused', 'publish sent',
    ]);
    assert.equal(f.status().state, 'running');
  });
  assert.equal(r.exit, 1, r.stderr);
  assert.match(`${r.stderr}\n${JSON.stringify(r.payload)}`, /Chart create refused for this build/);
  assertOrder(only(f.trace, 'chart create refused', 'publish sent', 'publish answered', 'journal close', 'dispose build SDK', 'exit 1'), [
    'chart create refused', 'publish sent', 'publish answered', 'journal close', 'dispose build SDK', 'dispose build SDK', 'exit 1',
  ]);
  assert.equal(f.status().state, 'halted');
  assert.deepEqual(org.unexpected, []);
});

// A halt that arrives while the run is mid-write. The earlier construction was first pinned with a cancellation thrown at its
// per-attempt runner, a boundary only it had (the engine route runs one root, not attempts); here the first write is held until the
// test lets it go and is then refused, so the halt reaches both routes the same way: from the service, on a pending send.
test('today a halt reported from a pending write halts the journal, keeps approval and the next invocation builds', async (t) => {
  const release = new AbortController();
  let entered;
  const pending = new Promise((resolve) => { entered = resolve; });
  let held = false;
  const f = fixture(t, { async reply(req) {
    if (req.method === 'GET' || held) return undefined;
    held = true;
    entered();
    await new Promise((resolve) => release.signal.addEventListener('abort', resolve, { once: true }));
    return json({ error: { code: '0x80040203', message: 'Stopped for this build.' } }, 400);
  } });
  f.approve();
  const run = f.run(['--verify']);
  await Promise.race([pending, run.then(() => assert.fail('the command exited before the held write'))]);
  release.abort();
  const first = await run;
  assert.equal(first.exit, 1, first.stderr);
  assert.match(`${first.stderr}\n${JSON.stringify(first.payload)}`, /Stopped for this build/);
  assert.equal(fs.existsSync(f.approvalPath), true);
  assertOrder(only(f.trace, 'journal open', 'first send', 'verify', 'journal close', 'approval consume', 'exit 1'), [
    'journal open', 'first send', 'journal close', 'exit 1',
  ]);
  assert.deepEqual(f.states.map((s) => s.status), ['halt']);
  assert.equal(f.status().state, 'halted');
  const next = await f.run(['--verify']);
  assert.equal(next.exit, 0, next.stderr);
});

test('today an early auth refusal opens no gates, SDK or journal and the next invocation in that workspace can build', async (t) => {
  let calls = 0;
  const f = fixture(t, { authVerdict: () => ++calls === 1 ? { ok: false, error: 'sign in first' } : { ok: true } });
  watch(t, require('../lib/publication-barrier.js'), 'createPublicationBarrier', () => f.trace.push('barrier'));
  watch(t, require('../lib/managed-feature-contract.js'), 'createAttemptSendObserver', () => f.trace.push('observer'));
  const first = await f.run(['--verify']);
  assert.equal(first.exit, 1);
  // The sign-in check's own WhoAmI is the only send (helpers/build-command-capture.js sends it when the check is handed the engine
  // route's bootstrap request): nothing else is read or written, and no journal is opened.
  assert.deepEqual(shared(f.trace), ['transport', 'auth', 'exit 1']);
  assert.equal(first.payload.error, 'sign in first');
  f.trace.length = 0;
  const second = await f.run(['--verify']);
  assert.equal(second.exit, 0, second.stderr);
  assertOrder(only(f.trace, 'barrier', 'observer', 'journal open', 'journal close', 'dispose SDK', 'exit 0'), [
    'barrier', 'observer', 'journal open', 'journal close', 'dispose SDK', 'dispose SDK', 'exit 0',
  ]);
});

test('today a late snapshot failure after successful work leaves a complete journal and consumed approval, but releases SDKs and the next invocation builds', async (t) => {
  const fault = new Error('snapshot storage stopped');
  let cas = 0;
  const f = fixture(t, { beforeCas() { if (++cas === 1) throw fault; } });
  f.approve();
  const first = await f.run(['--changed-only', '--verify']);
  assert.equal(first.exit, 1, first.stderr);
  assert.equal(first.thrown, fault);
  assert.equal(fs.existsSync(f.approvalPath), false);
  assert.equal(f.snapshot().eligible, false);
  assert.deepEqual(f.states.map((s) => [s.status, s.verify]), [['complete', 'pass']]);
  // A verify with no page to read: whether it made (and disposed) a page backend is construction (see the translation-export case).
  assertOrder(only(f.trace, 'human complete', 'verify', 'journal close', 'approval consume', 'CAS', 'dispose SDK', 'exit 1'), [
    'human complete', 'verify', 'journal close', 'approval consume', 'CAS', 'dispose SDK', 'dispose SDK', 'exit 1',
  ]);
  const next = await f.run(['--changed-only', '--verify']);
  assert.equal(next.exit, 0, next.stderr);
});
