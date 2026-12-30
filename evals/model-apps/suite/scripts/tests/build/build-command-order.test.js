'use strict'; // @test area=build layer=unit kind=pin

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { appFiles, command, json, watch } = require('../helpers/build-command-capture.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { spec } = require('../helpers/route-oracle-org.js');
const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const writeSnapshot = store.casWriteSnapshot;
const journal = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
const engine = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const changedOnly = require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js');
const verify = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const pages = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const maker = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const http = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { TOKEN } = require('../helpers/reach-cli.js');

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
  // The build's own two SDKs are the root's bases (host/build-root-bases.js): the only SDKs made with the scope lineage's call-entry
  // reader (`callEntryOf`). Every other SDK a run makes (a throwaway reader, the reclaim workspace) is traced as `dispose SDK` alone.
  watch(t, maker, 'createMakerSdk', () => {}, (sdk, [options]) => {
    const build = typeof options?.callEntryOf === 'function';
    watch(t, sdk, 'dispose', () => {
      trace.push('dispose SDK');
      if (build) trace.push('dispose build SDK');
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
        // The fresh app's identity, read once when the build ends (host/changed-only-flow.js endDeps.before), after the verify is journalled.
        if (endpoint === '/appmodules' && req.method === 'GET' && /\$select=appmoduleid&/.test(req.url) &&
          trace.slice(traceStart).some((event) => event.startsWith('journal verify'))) trace.push('new identity read');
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

// Every order below is the engine route's, pinned as it is: nothing a run does is filtered out of it. The steps only the earlier build
// construction had are still traced (`full attempt` / `fast attempt`: the build body's two-argument entry, host/sdk-build.js
// runSdkBuild), and `only` keeps them in every trace it compares, so one that comes back fails the order it lands in rather than passing
// unseen. The run's one identity is the sign-in check's WhoAmI (engine/build/host-select.js engineBootstrap); a fresh app's id is read
// once more when the build ends (`new identity read`); and the root disposes its two SDKs (`dispose build SDK`) when it ends, after any
// inline verify's page reader is disposed and before the journal closes.
const NEVER = new Set(['full attempt', 'fast attempt']);
const only = (trace, ...events) => trace.filter((event) => events.includes(event) || NEVER.has(event));
const fullEvents = ['identity WhoAmI', 'journal open', 'claim', 'open groups', 'first send', 'human complete', 'verify', 'journal verify ok',
  'new identity read', 'dispose build SDK', 'dispose build SDK', 'journal close', 'approval consume', 'generation held', 'CAS', 'CAS pass', 'exit 0'];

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
    assert.deepEqual(only(f.trace, 'dispose verify backend', 'verify backend disposed', 'journal close', 'dispose build SDK'), ['dispose verify backend']);
    assert.equal(f.status().state, 'running');
  });
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.verify?.ok, true, 'the page-bearing build must verify even without the flag');
  const steps = ['first send', 'human complete', 'verify backend', 'verify', 'verify page read', 'verify page wire',
    'dispose verify backend', 'verify backend disposed', 'dispose build SDK', 'dispose build SDK', 'journal close', 'exit 0'];
  assert.deepEqual(only(f.trace, ...steps, 'export translation'), steps);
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
  // No page is read, by the verify's backend or on the wire. The verify still makes its page backend and disposes it before the journal
  // closes: it asks for one whether or not a page is declared (host/engine-build-deps.js, `withGenpage(lease, true, …)`).
  assert.deepEqual(only(f.trace, 'verify backend', 'verify', 'form read missing caption', 'export translation', 'verify page read', 'verify page wire', 'dispose verify backend', 'journal close'), [
    'verify backend', 'verify', 'form read missing caption', 'export translation', 'dispose verify backend', 'journal close',
  ]);
  assert.deepEqual(org.unexpected, []);
});

test('today a fresh changed-only full build verifies, reads its new identity once and releases its SDKs before closing the journal, consuming approval and committing', async (t) => {
  const f = fixture(t);
  f.approve();
  const r = await f.run(['--changed-only', '--verify']);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(r.payload.changedOnly.decision, 'full');
  assert.equal(f.snapshot().eligible, true);
  assert.equal(fs.existsSync(f.approvalPath), false);
  assert.deepEqual(only(f.trace, ...fullEvents), fullEvents);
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
  const steps = ['identity WhoAmI', 'journal open', 'invalidate', 'open groups', 'first send', 'human complete', 'verify backend', 'verify',
    'verify page read', 'verify page wire', 'dispose verify backend', 'journal verify ok', 'dispose build SDK', 'dispose build SDK', 'journal close',
    'generation held', 'CAS', 'CAS pass', 'exit 0'];
  assert.deepEqual(only(f.trace, ...steps, 'approval consume', 'new identity read'), steps);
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
  assert.deepEqual(only(f.trace, ...fullEvents, 'invalidate', 'verify backend', 'dispose SDK'), [
    'identity WhoAmI', 'journal open', 'dispose SDK', 'dispose build SDK', 'dispose SDK', 'dispose build SDK', 'exit 0',
  ]);
});

test('a full build refused for its spec, or for a source file it names, leaves the last build\'s record: the next changed-only run has nothing to do', async (t) => {
  const app = pageSpec();
  const f = fixture(t, { app });
  assert.equal((await f.run(['--changed-only'])).exit, 0);
  const page = path.join(path.dirname(f.specPath), 'KitchenPage.tsx');
  const [good, source] = [fs.readFileSync(f.specPath), fs.readFileSync(page)];
  const write = (change) => () => { const s = structuredClone(app); change(s); fs.writeFileSync(f.specPath, JSON.stringify(s)); };
  const rows = write((s) => { s.sampleData = { contoso_project: [{ contoso_name: 'Acme' }, { contoso_name: 'ACME' }] }; });
  for (const [what, spoil, args, words] of [
    ['sample rows', rows, ['--sample-data'], /one value to Dataverse/],
    ['sample rows, the data stage alone', rows, ['--sample-data', '--stage', 'data'], /one value to Dataverse/],
    ['a view on a table the spec does not have', write((s) => { s.views = [{ entity: 'contoso_nothing', name: 'Lost', columns: ['contoso_name'] }]; }), [], /contoso_nothing/],
    ['a page whose file is not there', () => fs.unlinkSync(page), [], /KitchenPage\.tsx/],
  ]) {
    const [snapshot, status, logged] = [f.snapshot(), f.status(), f.log().length];
    spoil();
    f.trace.length = 0;
    const refused = await f.run(args);
    assert.equal(refused.exit, 1, `${what}: ${refused.stderr}`);
    assert.match(refused.payload.errors.join('\n'), words, what);
    assert.deepEqual(only(f.trace, 'journal open', 'invalidate', 'open groups', 'first send', 'journal close'), [], `${what}: nothing was opened, marked or sent`);
    assert.deepEqual([f.snapshot(), f.status(), f.log().length], [snapshot, status, logged], `${what}: the records are as they were`);
    fs.writeFileSync(f.specPath, good);
    fs.writeFileSync(page, source);
    const next = await f.run(['--changed-only']);
    assert.deepEqual([next.exit, next.payload.noop], [0, true], `${what}: ${next.stderr}`);
  }
  // A build that starts still marks the record before the first thing it sends.
  f.trace.length = 0;
  const built = await f.run([]);
  assert.equal(built.exit, 0, built.stderr);
  assert.deepEqual(only(f.trace, 'journal open', 'invalidate', 'first send').slice(0, 3), ['journal open', 'invalidate', 'first send']);
  assert.equal(f.snapshot().eligible, false);
});

test('changed-only validates the full fallback strictly but warns on fast and no-op runs that do not load rows', async (t) => {
  const app = pageSpec();
  app.sampleData = { contoso_project: [{ contoso_name: 'Acme' }, { contoso_name: 'ACME' }] };
  const f = fixture(t, { app });
  const planned = ['--changed-only', '--sample-data'];
  const rejected = await f.run(planned);
  assert.equal(rejected.exit, 1, rejected.stderr);
  assert.match(rejected.payload.errors.join('\n'), /one value to Dataverse/);
  assert.equal(f.attempts.length, 0, 'refused before the writer');
  assert.equal(f.snapshot(), null, 'refused before claiming a baseline');

  const seed = await f.run(['--changed-only']);
  assert.equal(seed.exit, 0, seed.stderr);
  assert.equal(seed.payload.changedOnly.decision, 'full');
  assert.match(seed.payload.warnings.join('\n'), /A full build that loads these rows would stop/);
  const baseline = writeSnapshot(f.workspace, { ...f.snapshot(), sampleDataApplied: true }, f.snapshot().generation);
  assert.ok(baseline.ok, 'an eligible baseline from an earlier apply that loaded these rows');

  f.orchestration.length = 0;
  const noop = await f.run(planned);
  assert.equal(noop.exit, 0, noop.stderr);
  assert.equal(noop.payload.changedOnly.decision, 'noop');
  assert.match(noop.payload.warnings.join('\n'), /A full build that loads these rows would stop/);
  assert.deepEqual(f.orchestration, [], 'the no-op did not build');

  f.writePage('Edited');
  const fast = await f.run(planned);
  assert.equal(fast.exit, 0, fast.stderr);
  assert.equal(fast.payload.changedOnly.decision, 'fast');
  assert.match(fast.payload.warnings.join('\n'), /A full build that loads these rows would stop/);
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
  assert.deepEqual(only(f.trace, ...fullEvents, 'generation moved', 'foreign generation', 'exit 1'), [
    ...fullEvents.slice(0, 5), 'foreign generation', ...fullEvents.slice(5, 8), ...fullEvents.slice(9, 13), 'generation moved', 'exit 1',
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
  assert.deepEqual(only(f.trace, ...fullEvents, 'foreign generation', 'CAS conflict', 'exit 1'), [
    ...fullEvents.slice(0, -2), 'foreign generation', 'CAS conflict', 'exit 1',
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
  assert.deepEqual(only(f.trace, ...fullEvents, 'approval kept', 'journal verify error', 'exit 1'), [
    ...fullEvents.slice(0, 7), 'journal verify error', 'dispose build SDK', 'dispose build SDK', 'journal close', 'approval kept', 'generation held', 'exit 1',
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
    assert.deepEqual(only(f.trace, 'chart create refused', 'publish sent', 'publish answered', 'journal close', 'dispose build SDK'), [
      'chart create refused', 'publish sent',
    ]);
    assert.equal(f.status().state, 'running');
  });
  assert.equal(r.exit, 1, r.stderr);
  assert.match(`${r.stderr}\n${JSON.stringify(r.payload)}`, /Chart create refused for this build/);
  assert.deepEqual(only(f.trace, 'chart create refused', 'publish sent', 'publish answered', 'journal close', 'dispose build SDK', 'exit 1'), [
    'chart create refused', 'publish sent', 'publish answered', 'dispose build SDK', 'dispose build SDK', 'journal close', 'exit 1',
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
  assert.deepEqual(only(f.trace, 'journal open', 'first send', 'verify', 'dispose build SDK', 'journal close', 'approval consume', 'exit 1'), [
    'journal open', 'first send', 'dispose build SDK', 'dispose build SDK', 'journal close', 'exit 1',
  ]);
  assert.deepEqual(f.states.map((s) => s.status), ['halt']);
  assert.equal(f.status().state, 'halted');
  const next = await f.run(['--verify']);
  assert.equal(next.exit, 0, next.stderr);
});

// A key whose index failed long ago, and an edit that has nothing to do with it: the build neither caused the failure nor repairs it.
test('a key whose index has failed is a warning of the build, which keeps its exit and its record, and a failure of the verify command', async (t) => {
  let failed = false;
  const app = pageSpec();
  const project = app.entities[0];
  project.columns = [...(project.columns || []), { schemaName: 'contoso_Code', displayName: 'Code', type: 'Text' }];
  project.alternateKeys = [{ schemaName: 'contoso_CodeKey', displayName: 'Code Key', columns: ['contoso_Code'] }];
  const reply = async (req, endpoint) => {
    if (!failed || req.method !== 'GET' || !/\/Keys$/.test(endpoint) || !endpoint.includes(`'${project.schemaName.toLowerCase()}'`)) return undefined;
    const answer = await f.org.request(req);
    const body = JSON.parse(answer.body);
    return json({ ...body, value: body.value.map((key) => ({ ...key, EntityKeyIndexStatus: 'Failed' })) });
  };
  const f = fixture(t, { app, reply });
  assert.equal((await f.run(['--changed-only', '--verify'])).exit, 0);
  assert.equal(f.snapshot().eligible, true);
  const told = new RegExp(`alternate-key: ${project.schemaName}\\.${project.alternateKeys[0].schemaName} \u2014 the key is there, but its index could not be built \\(Failed\\).*change or remove the repeated rows`);

  failed = true;
  f.writePage('Edited');
  const edited = await f.run(['--changed-only', '--verify']);
  assert.equal(edited.exit, 0, edited.stderr);
  assert.equal(edited.payload.changedOnly.decision, 'fast', 'the page alone is built');
  assert.equal(edited.payload.verify.ok, true);
  assert.equal(edited.payload.verify.present, edited.payload.verify.total);
  assert.equal(edited.payload.verify.warnings.length, 1);
  assert.match(edited.stderr, told);
  assert.equal(f.snapshot().eligible, true, 'the record stays');
  const again = await f.run(['--changed-only', '--verify']);
  assert.deepEqual([again.exit, again.payload.changedOnly.decision], [0, 'noop'], 'nothing left to build');
  // A full build ends the same way.
  const full = await f.run(['--verify']);
  assert.deepEqual([full.exit, full.payload.verify.ok, full.payload.verify.warnings.length], [0, true, 1], full.stderr);

  const verified = await command('verify-model-app.js', { org: f.org, trace: [], argv: ['--env', f.org.origin, '--spec', `@${f.specPath}`], request: (req, endpoint) => reply(req, endpoint) }).run();
  assert.equal(verified.exit, 1, verified.stderr);
  assert.equal(verified.payload.missing.length, 1);
  assert.match(verified.payload.missing[0], /its index could not be built \(Failed\)/);
});

test('today an early auth refusal opens no gates, SDK or journal and the next invocation in that workspace can build', async (t) => {
  let calls = 0;
  const f = fixture(t, { authVerdict: () => ++calls === 1 ? { ok: false, error: 'sign in first' } : { ok: true } });
  watch(t, require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js'), 'createPublicationBarrier', () => f.trace.push('barrier'));
  // No `createAttemptSendObserver` watch: the engine route never makes that observer (its send windows are opened by its dispatch
  // facets, host/dispatch-facets.js), so a watch on it could not show it was live in the positive control below.
  const first = await f.run(['--verify']);
  assert.equal(first.exit, 1);
  // The whole trace, nothing filtered: the sign-in check's own WhoAmI is the only send (helpers/build-command-capture.js sends it when the
  // check is handed the engine route's bootstrap request), and no barrier, observer, binding group, SDK or journal is made.
  assert.deepEqual(f.trace, ['transport', 'auth', 'identity WhoAmI', 'exit 1']);
  assert.equal(first.payload.error, 'sign in first');
  f.trace.length = 0;
  const second = await f.run(['--verify']);
  assert.equal(second.exit, 0, second.stderr);
  // The positive control: every step the refusal above must not have taken is traced on a run that builds.
  assert.deepEqual(only(f.trace, 'barrier', 'journal open', 'open groups', 'journal close', 'dispose build SDK', 'exit 0'), [
    'barrier', 'journal open', 'open groups', 'dispose build SDK', 'dispose build SDK', 'journal close', 'exit 0',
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
  // The root disposes its SDKs when it ends, before the journal closes, so the late fault finds them already released.
  assert.deepEqual(only(f.trace, 'human complete', 'verify backend', 'verify', 'dispose verify backend', 'journal close', 'approval consume', 'CAS', 'dispose build SDK', 'exit 1'), [
    'human complete', 'verify backend', 'verify', 'dispose verify backend', 'dispose build SDK', 'dispose build SDK', 'journal close', 'approval consume', 'CAS', 'exit 1',
  ]);
  const next = await f.run(['--changed-only', '--verify']);
  assert.equal(next.exit, 0, next.stderr);
});
