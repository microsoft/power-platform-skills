'use strict'; // @test area=build layer=unit kind=pin
// When runSdkBuildPhases makes its decisions and its state, pinned by what an SDK double sees. Every selection decision of a step is made
// where it always was: as the step is reached, after the step before it has finished, so a caller that changes its phase list while the
// build runs sees each later decision made on the list as it is then. A statement that reads an option, the spec or an earlier phase's
// output runs where it always was too, after the steps before it, and what only an apply needs is read only after the dry run's return.
// (The closures and plain values once declared between phases are now made before the first step: allocations that read nothing.)
const test = require('node:test');
const assert = require('node:assert/strict');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const runSdkBuild = inOwnFolder(runSdkBuildInPlace);

const APP = '11111111-0000-4000-8000-000000000001';

// An SDK double that answers every call with nothing (an empty list for a query) and records each call as `method firstArgument`.
// `answers` replaces a method's answer.
function recordingSdk(log, answers = {}) {
  const methods = (prefix) => new Proxy({}, {
    get(_target, name) {
      if (name === 'then' || typeof name === 'symbol') return undefined;
      if (prefix === '' && name === 'dataverse') return dataverse;
      return async (...args) => {
        log.push(`${prefix}${String(name)}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`);
        const answer = answers[prefix + String(name)];
        if (answer) return answer(...args);
        return name === 'queryRecords' ? [] : null;
      };
    },
  });
  const dataverse = methods('dataverse.');
  return methods('');
}

// The simple mock of a whole build, recording each call by name into `log` too.
function loggedMockSdk(log) {
  const { sdk, calls } = makeSimpleMockSdk();
  const query = sdk.queryRecords;
  sdk.queryRecords = async (entity, ...rest) => (entity === 'systemform' ? [] : query(entity, ...rest));
  sdk.enrichDefaultViews = async (logical, cols, opts = {}) => {
    calls.push(['enrichDefaultViews', logical, opts]);
    const updated = [`defview-${logical}`];
    if (opts.publish !== false) return { updated };
    return { updated, results: [], pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: logical }, artifacts: [{ type: 'view', id: `defview-${logical}` }] }] };
  };
  sdk.fetchArtifactList = async (type, filter) => { calls.push(['fetchArtifactList', type, filter]); return []; };
  sdk.publishArtifact = async (type, id) => { calls.push(['publishArtifact', type, id]); return { type, id, shipped: true, publish: { kind: 'verified' } }; };
  sdk.publishArtifacts = async (targets) => { calls.push(['publishArtifacts', targets]); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  for (const [name, fn] of Object.entries(sdk)) {
    if (typeof fn !== 'function') continue;
    sdk[name] = (...args) => { log.push(`${name}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`); return fn.apply(sdk, args); };
  }
  return { sdk, calls };
}

// The caller's phase list. Once `arm()` is called, every question the build asks of it is recorded in `log` (`has <phase>`), and
// `remove` is taken out of it right after the build has asked for it `after` times: the caller changing its list while the build runs.
function watchedPhases(list, log, { remove, after = 1 } = {}) {
  const phases = [...list];
  let armed = false;
  let asked = 0;
  Object.defineProperty(phases, 'includes', {
    value(phase) {
      const answer = Array.prototype.includes.call(this, phase);
      if (armed) {
        log.push(`has ${phase}`);
        if (phase === remove && ++asked === after) this.splice(this.indexOf(phase), 1);
      }
      return answer;
    },
  });
  return { phases, arm: () => { if (armed) return; armed = true; if (remove && after === 0) phases.splice(phases.indexOf(remove), 1); } };
}

const minimalSpec = (extra = {}) => ({ solution: { uniqueName: 'ContosoSol', publisherPrefix: 'contoso' }, app: { name: 'Contoso' }, entities: [], ...extra });

// Two tables, each enriching its default views; the first has a form so the publish phase names it.
function twoTables(extra = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoSteps', displayName: 'Contoso Steps', publisherPrefix: 'cnt' },
    app: { name: 'Steps App' },
    entities: [
      { schemaName: 'cnt_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'cnt_name', displayName: 'Name' },
        columns: [{ schemaName: 'cnt_code', displayName: 'Code', type: 'Text' }] },
      { schemaName: 'cnt_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'cnt_name', displayName: 'Name' },
        columns: [{ schemaName: 'cnt_hours', displayName: 'Hours', type: 'Integer' }] },
    ],
    forms: [{ entity: 'cnt_project', name: 'Project', formType: 'Main' }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Items', subAreas: [{ entity: 'cnt_project' }, { entity: 'cnt_task' }] }] }] },
    ...extra,
  };
}

const failure = (p) => p.then(() => assert.fail('the build did not halt'), (err) => err);
const eventsOf = (events) => events.map((e) => `${e.status}:${e.phase}`);

// ── Selection decisions, each where it always was ────────────────────────────────────────────────────────────────────────────────────────────

test('the publish step runs on the decision that deferred the publishes, made before the first step, whatever the list says later', async () => {
  // A solution found by its unique name ends its step as a reuse (`skip`); one not found is created and ends it as done (`ok`).
  for (const [what, list, change, published, found] of [
    ['publish taken out of the list during the solution read', ['solution', 'publish'], (phases) => phases.pop(), true, true],
    ['publish put into the list during the solution read', ['solution'], (phases) => phases.push('publish'), false, true],
    ['publish taken out of the list during the read of a solution not there', ['solution', 'publish'], (phases) => phases.pop(), true, false],
  ]) {
    const log = [];
    const events = [];
    const phases = [...list];
    const sdk = recordingSdk(log, {
      queryRecords: async (set) => { if (set === 'solution') { change(phases); return found ? [{ solutionid: 's' }] : []; } return []; },
      createPublisher: async () => ({ id: 'p' }),
    });
    await runSdkBuild(minimalSpec(), { sdk, apply: true, publish: true, phases, changedOnly: { resolvedAppId: APP }, emit: (e) => events.push(e) });
    assert.equal(log.includes('publishArtifact app'), published, what);
    assert.equal(log.some((c) => c.startsWith('createSolution')), !found, what);
    const solution = found ? 'skip:solution' : 'ok:solution';
    assert.deepEqual(eventsOf(events), published ? ['start:solution', solution, 'start:publish', 'ok:publish'] : ['start:solution', solution], what);
  }
});

test('the solution version step asks whether the solution phase is selected after the solution step has run', async () => {
  const spec = minimalSpec({ solution: { uniqueName: 'ContosoSol', publisherPrefix: 'contoso', version: '1.0.0.1' } });
  for (const remove of [undefined, 'solution']) {
    const log = [];
    const { phases, arm } = watchedPhases(['solution'], log, { remove, after: 0 });
    const sdk = recordingSdk(log, { queryRecords: async (set) => { if (set === 'solution') { arm(); return [{ solutionid: 's' }]; } return []; } });
    const run = runSdkBuild(spec, { sdk, apply: true, phases });
    if (remove) {
      await run;
      assert.deepEqual(log.filter((l) => !l.startsWith('has ') || l === 'has solution'), ['queryRecords solution', 'has solution'], 'the version is not read once the list no longer holds the solution phase');
    } else {
      await failure(run);
      assert.ok(log.includes('getSolution ContosoSol'), 'with the phase still listed, the version step reads the solution');
    }
  }
});

test('the field security profiles step asks whether the data-model phase is selected after the data model step has run', async () => {
  const spec = minimalSpec({ fieldSecurityProfiles: [{ key: 'pii', name: 'PII', permissions: [] }] });
  for (const remove of [undefined, 'data-model']) {
    const log = [];
    const { phases, arm } = watchedPhases(['solution', 'data-model'], log, { remove });
    const sdk = recordingSdk(log, { queryRecords: async (set) => { if (set === 'solution') { arm(); return [{ solutionid: 's' }]; } return set === 'organization' ? [{ languagecode: 1033 }] : []; } });
    const run = runSdkBuild(spec, { sdk, apply: true, phases, languageCode: 1033 });
    if (remove) {
      await run;
      assert.equal(log.some((l) => /fieldSecurityProfile/.test(l)), false, 'no profile is read once the list no longer holds the data-model phase');
    } else {
      await failure(run);
      assert.ok(log.includes('findArtifact fieldSecurityProfile'), 'with the phase still listed, the profile is read');
    }
  }
});

test('the configuration step asks whether the data-model phase is selected after the field security profiles step has run', async () => {
  const spec = minimalSpec({ environmentVariables: [{ schemaName: 'contoso_Mode', type: 'string', defaultValue: 'a' }] });
  const configurationRead = (l) => /environmentvariable/i.test(l);
  for (const remove of [undefined, 'data-model']) {
    const log = [];
    const { phases, arm } = watchedPhases(['solution', 'data-model'], log, { remove, after: 2 });
    const sdk = recordingSdk(log, { queryRecords: async (set) => { if (set === 'solution') { arm(); return [{ solutionid: 's' }]; } return set === 'organization' ? [{ languagecode: 1033 }] : []; } });
    await runSdkBuild(spec, { sdk, apply: true, phases, languageCode: 1033 }).catch(() => null);
    assert.equal(log.some(configurationRead), !remove, remove ? 'no configuration is read once the list no longer holds the data-model phase' : 'with the phase still listed, the configuration is read');
  }
});

test('the Quick Find step and the default-view enrichment each ask whether the views phase is selected after the step before has run', async () => {
  const spec = twoTables({ entities: twoTables().entities.map((e, i) => (i === 0 ? { ...e, quickFind: { findColumns: ['cnt_name'] } } : e)) });
  const quickFind = (log) => log.includes('fetchArtifactList view');
  const enriched = (log) => log.some((l) => l.startsWith('enrichDefaultViews'));
  for (const [remove, after, wantQuickFind, wantEnrichment] of [[undefined, 1, true, true], ['views', 1, false, false], ['views', 2, true, false]]) {
    const log = [];
    const { phases, arm } = watchedPhases(['solution', 'views'], log, { remove, after });
    const { sdk } = loggedMockSdk(log);
    const query = sdk.queryRecords;
    sdk.queryRecords = async (set, ...rest) => { if (set === 'solution') arm(); return query(set, ...rest); };
    await runSdkBuild(spec, { sdk, apply: true, phases, createdTables: new Set(spec.entities.map((e) => e.schemaName.toLowerCase())) }).catch(() => null); // as in the run that made them: the SDK gives their views the whole set
    assert.equal(enriched(log), wantEnrichment, `enrichment, ${remove ? `the phase removed after question ${after}` : 'the phase listed'}`);
    assert.equal(quickFind(log), wantQuickFind, `the Quick Find view list, ${remove ? `the phase removed after question ${after}` : 'the phase listed'}`);
  }
});

test('the questions the build asks of the phase list after the solution step: each step\'s own, in order, and the recovery\'s only when it has a store', async () => {
  const log = [];
  const { phases, arm } = watchedPhases(['solution'], log);
  const sdk = recordingSdk(log, { queryRecords: async (set) => { if (set === 'solution') { arm(); return [{ solutionid: 's' }]; } return []; } });
  await runSdkBuild(minimalSpec(), { sdk, apply: true, phases });
  assert.deepEqual(log, [
    'queryRecords solution', 'has data-model', 'has data-model', 'has sample-data', 'has web-resources', 'has views', 'has views', 'has views',
    'has charts', 'has forms', 'has business-rules', 'has business-process-flows', 'has commands', 'has dashboards', 'has app-shell', 'has pages',
    'has pages', 'has app-shell', 'has app-shell', 'has ai-features', 'has security',
  ]);
});

// ── State read from options, the spec and earlier phases, each where it always was ───────────────────────────────────────────────────────────

test('the form order is projected from the spec after the steps before the forms: a malformed forms list fails after the solution is made', async () => {
  const log = [];
  const sdk = recordingSdk(log, { createPublisher: async () => ({ id: 'p' }), createSolution: async () => ({ id: 's' }) });
  const err = await failure(runSdkBuild(minimalSpec({ forms: 'bad' }), { sdk, apply: true, phases: ['solution'] }));
  assert.ok(err instanceof TypeError, String(err));
  assert.deepEqual(log, ['queryRecords solution', 'queryRecords publisher', 'createPublisher', 'createSolution']);
});

// Options that throw when an apply-only member is read, and count every read of them.
function applyOnlyOptions(base, reads, { throwing = true } = {}) {
  // An apply names its own folder, so the helper that gives one leaves these options as they are rather than copying (and so reading) them.
  const opts = { ...base, ...(base.apply ? { appDir: makeTempDir('build-steps-') } : {}) };
  for (const name of ['createdTables', 'retryFreshRead', 'managedArtifacts']) {
    Object.defineProperty(opts, name, {
      enumerable: true,
      get() {
        reads.push(name);
        if (throwing) throw new Error(`apply-only option read: ${name}`);
        return undefined;
      },
    });
  }
  return opts;
}

test('a dry run reads none of the options only an apply needs', async () => {
  const reads = [];
  const r = await runSdkBuild(minimalSpec(), applyOnlyOptions({ sdk: recordingSdk([]), phases: [], livePlan: false }, reads));
  assert.ok(Array.isArray(r.plan), 'the dry run returns its plan');
  assert.deepEqual(reads, []);
});

// Each read of an apply-only option, in order with the build's progress events: where in the build every read happens.
const readsAndEvents = (trail) => ({ reads: (name) => trail.push(`read ${name}`), emit: (e) => trail.push(`${e.status}:${e.phase}`) });
const SOLUTION_PROLOGUE = ['read managedArtifacts', 'read createdTables', 'read retryFreshRead', 'read managedArtifacts'];

test('an apply whose solution read fails reads the apply-only options only where it always did: none of them after the failing step', async () => {
  const trail = [];
  const { reads, emit } = readsAndEvents(trail);
  const sdk = recordingSdk([], { queryRecords: async (set) => { if (set === 'solution') throw new Error('solution read refused'); return []; } });
  const err = await failure(runSdkBuild(minimalSpec(), applyOnlyOptions({ sdk, apply: true, phases: ['solution'], emit }, { push: reads }, { throwing: false })));
  assert.match(err.message, /solution read refused/);
  // The first is the prologue's own read; the three after it, the copy of the options the binding store is opened with.
  assert.deepEqual(trail, [...SOLUTION_PROLOGUE, 'start:solution', 'error:solution']);
});

test('an apply reads each apply-only option where, and the number of times, it always did', async () => {
  // Whether the solution is found (the step ends as a reuse) or created (it ends as done), the reads are the same.
  for (const [found, ended] of [[true, 'skip:solution'], [false, 'ok:solution']]) {
    const trail = [];
    const { reads, emit } = readsAndEvents(trail);
    const sdk = recordingSdk([], { queryRecords: async (set) => (set === 'solution' && found ? [{ solutionid: 's' }] : []), createPublisher: async () => ({ id: 'p' }) });
    await runSdkBuild(minimalSpec(), applyOnlyOptions({ sdk, apply: true, phases: ['solution'], emit }, { push: reads }, { throwing: false }));
    // The set of tables this build created and the fresh-read retry are read once more after the solution step, before the data model.
    assert.deepEqual(trail, [...SOLUTION_PROLOGUE, 'start:solution', ended, 'read createdTables', 'read retryFreshRead'], ended);
  }
});

// ── What a halt owes, from real steps ────────────────────────────────────────────────────────────────────────────────────────────────────────

const savedDefaults = (logical) => ['view', `defview-${logical}`, [`default views of ${logical}`]];

test('a publish step that fails owes the default-view publishes the views step deferred, except what the barrier withholds', async () => {
  for (const blocked of [[], ['cnt_task']]) {
    const { sdk } = loggedMockSdk([]);
    sdk.publishArtifacts = async () => { throw new Error('envelope refused'); };
    sdk.publishArtifact = async () => { throw new Error('publish down'); };
    // Withheld once the app is written (an app holding a form of a withheld table is not written), before the publish step.
    const publicationBarrier = createPublicationBarrier();
    const emit = (e) => { if (e.phase === 'publish' && e.status === 'start') for (const table of blocked) publicationBarrier.block(table, 'held for the test'); };
    const halt = await failure(runSdkBuild(twoTables(), { sdk, apply: true, publish: true, publicationBarrier, emit }));
    assert.equal(halt.phase, 'publish', String(halt));
    assert.deepEqual(halt.owedPublishes, [savedDefaults('cnt_project'), savedDefaults('cnt_task')].filter(([, id]) => !blocked.some((t) => id.endsWith(t))), `withheld: ${blocked}`);
    assert.equal(halt.owedPaid, false);
  }
});

test('a halt\'s debts are settled once: the barrier is asked once for each table owed, and the error carries those answers', async () => {
  const { sdk } = loggedMockSdk([]);
  sdk.publishArtifacts = async () => { throw new Error('envelope refused'); };
  sdk.publishArtifact = async () => { throw new Error('publish down'); };
  const publicationBarrier = createPublicationBarrier();
  const asked = [];
  const allow = publicationBarrier.allow;
  publicationBarrier.allow = function (logical, reason, ...rest) {
    if (reason === 'settle after a halt') asked.push(logical);
    return allow.call(this, logical, reason, ...rest);
  };
  const halt = await failure(runSdkBuild(twoTables(), { sdk, apply: true, publish: true, publicationBarrier }));
  assert.equal(halt.phase, 'publish', String(halt));
  assert.deepEqual(asked, ['cnt_project', 'cnt_task']);
  assert.deepEqual(halt.owedPublishes, [savedDefaults('cnt_project'), savedDefaults('cnt_task')]);
});

// Each attempt of a retried build owes what IT left unpublished, even when the SDK rejects both attempts with the very same error
// object: what an attempt owes belongs to that attempt, not to the error it halts on.
test('a retried build halting twice on the same error object owes the second attempt\'s publishes, and its settlement publishes them', async () => {
  const { buildModelApp: buildModelAppInPlace } = require('../helpers/build-host-for-test.js');
  const { inOwnWorkspace } = require('../helpers/own-app-folder.js');
  const { ConnectionError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const buildModelApp = inOwnWorkspace(buildModelAppInPlace);
  const { sdk, calls } = loggedMockSdk([]);
  const unavailable = new ConnectionError('https://contoso.crm.dynamics.com/api/data/v9.2/savedqueryvisualizations', 503, 'Service Unavailable', {});
  let chartLookups = 0;
  const find = sdk.findArtifact;
  sdk.findArtifact = async (kind, ...rest) => {
    if (kind !== 'chart') return find(kind, ...rest);
    chartLookups += 1;
    throw unavailable;
  };
  // The first attempt's enrichments leave nothing to publish; the second's leave each table's default views saved and unpublished.
  sdk.enrichDefaultViews = async (logical, cols, o = {}) => {
    calls.push(['enrichDefaultViews', logical, o]);
    const updated = [`defview-${logical}`];
    if (chartLookups === 0) return { updated };
    return { updated, results: [], pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: logical }, artifacts: [{ type: 'view', id: `defview-${logical}` }] }] };
  };
  // Every answer of the SDK, a rejection too, arrives in an event of its own.
  for (const [name, fn] of Object.entries(sdk)) {
    if (typeof fn !== 'function') continue;
    sdk[name] = (...args) => {
      let answer;
      try { answer = fn.apply(sdk, args); } catch (err) { answer = Promise.reject(err); }
      if (!answer || typeof answer.then !== 'function') return answer;
      return new Promise((resolve, reject) => answer.then((v) => setImmediate(() => resolve(v)), (e) => setImmediate(() => reject(e))));
    };
  }
  const publicationBarrier = createPublicationBarrier();
  const asked = [];
  const allow = publicationBarrier.allow;
  publicationBarrier.allow = function (logical, reason, ...rest) {
    if (reason === 'settle after a halt') asked.push(logical);
    return allow.call(this, logical, reason, ...rest);
  };
  const spec = twoTables({ charts: [{ entity: 'cnt_project', name: 'By Code', chartType: 'Column', groupBy: 'cnt_code' }] });
  spec.entities[0].columns[0] = { schemaName: 'cnt_code', displayName: 'Code', type: 'Choice', options: ['Alpha', 'Beta'] };
  const journal = { path: 'x', record: () => undefined, close: () => undefined };
  const halt = await failure(buildModelApp(spec, { apply: true, publish: true, env: 'https://contoso.crm.dynamics.com', maxRetries: 1, retryDelayMs: 0 }, { sdk, journal, publicationBarrier, warn: () => undefined }));
  assert.equal(halt, unavailable, 'the last halt is the SDK\'s own error');
  assert.equal(chartLookups, 2, 'two attempts, each halted by the chart lookup');
  assert.equal(halt.owedPaid, false);
  assert.deepEqual(halt.owedPublishes, [savedDefaults('cnt_project'), savedDefaults('cnt_task')]);
  assert.deepEqual(asked.slice(0, 2), ['cnt_project', 'cnt_task'], 'the barrier is asked about each table the second attempt owes');
  const settled = calls.filter(([m]) => m === 'publishArtifacts');
  assert.equal(settled.length, 1, 'the settlement submits one publish');
  assert.deepEqual(settled[0][1].map(({ type, id }) => [type, id]).sort(), [['view', 'defview-cnt_project'], ['view', 'defview-cnt_task']]);
});

test('a halt after the publish step has run owes nothing more, and says the earlier debts are paid', async () => {
  const { sdk } = loggedMockSdk([]);
  sdk.setAppAiFeatures = async () => ({ applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [] });
  let published = false;
  const emit = (e) => {
    if (e.phase === 'publish' && e.status === 'ok') published = true;
    if (published && e.phase === 'ai-features') throw new Error('late failure');
  };
  const late = await failure(runSdkBuild(twoTables({ ai: { appFeatures: { formFill: true } } }), { sdk, apply: true, publish: true, emit }));
  assert.match(late.message, /late failure/);
  assert.deepEqual(late.owedPublishes, []);
  assert.equal(late.owedPaid, true);
});

test('a data-model step that cannot set a new table\'s name column length owes it on the halt', async () => {
  const { sdk } = loggedMockSdk([]);
  const spec = twoTables();
  spec.entities[1].primaryAttribute.maxLength = 120;
  sdk.updateColumn = async () => { throw new Error('length update refused'); };
  const halt = await failure(runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'], emit: (e) => { if (e.phase === 'views') throw new Error('stop after the data model'); } }));
  assert.ok(Array.isArray(halt.owedLengths), String(halt));
  assert.deepEqual(halt.owedLengths.map(({ table, asked }) => [table, asked]), [['cnt_task', 120]]);
});
