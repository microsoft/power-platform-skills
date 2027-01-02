'use strict'; // @test area=build layer=unit kind=behaviour
// The build's notes part the engine now holds (engine/build/writer/run-notes.js setupNotes) in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) does what it does under Node: the members it puts on
// the attempt state, where the theme run comes from on each route (the composition's `themeRun` default on the ambient route, the
// lease's theme port on the engine route, called with the same SDK), when the theme step runs and how a composition that handed no
// theme run is refused there, the notes it keeps, and how the fresh-table reads mark a failure, read again while the allowance lasts,
// plan again and throw the lag a plan kept. Traces cross realms, so they are compared as JSON text. A theme step that applies a theme
// is the theme's own (theme-run-default.test.js runs it over the theme fake on Node).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { takeWriterDefaults } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const node = require('../../../../../../plugins/model-apps/engine/build/writer/run-notes.js');

const text = (value) => JSON.stringify(value, null, 1);
const ROUTES = ['ambient', 'engine', 'ambient, no theme run handed'];

// The service's answer while a table this invocation created is not in the metadata cache yet (lib/transport/retry-policy.js
// isFreshTableLag), as the SDK raises it: a ConnectionError whose cause is the OData body. Made anew for each read: the mark is put on it.
const lag = () => Object.assign(new Error('HTTP 404: not in the MetadataCache'), {
  code: 'CONNECTION_ERROR',
  statusCode: 404,
  cause: { error: { code: '0x80041102', message: "The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 1 and timestamp 1" } },
});

async function trace(setupNotes, route) {
  const events = [];
  const provision = { name: 'provision-sdk' };
  let allowance = 2;
  const run = {
    spec: { app: { theme: { primary: '#0F6CBD' } } },
    opts: {},
    ops: route === 'engine' ? { theme: { open: (base) => { events.push(['theme.open', base]); return 'lease-run'; } } } : undefined,
    provision,
    has: (phase) => phase === 'app-shell',
    runner: {
      async run(phase, label, fn) {
        events.push(['runner.run', phase, label]);
        try {
          return await fn();
        } catch (error) {
          events.push(['runner.failed', error.code, error.message]);
          throw error;
        }
      },
    },
    result: { created: {} },
    appPublication: null,
    defaults: route.endsWith('no theme run handed')
      ? takeWriterDefaults('runSdkBuild', { publicationBarrier: () => ({}), commandStateObserver: () => ({}) })
      : { themeRun: (sdk) => { events.push(['defaults.themeRun', sdk === provision]); return 'composed-run'; } },
    attemptState: {
      createdTables: new Set(['new_ticket']),
      retryFreshRead: async (err, table) => { events.push(['retryFreshRead', table, allowance]); allowance -= 1; return allowance >= 0; },
    },
  };
  setupNotes(run);
  events.push(['members', Object.keys(run).sort()]);
  events.push(['declaresTheme', run.declaresTheme]);
  try {
    events.push(['themeRunOf', run.themeRunOf()]);
  } catch (error) {
    events.push(['themeRunOf refused', error.code, [...error.ports]]);
  }
  // No app id yet: the theme step waits for one, and runs nothing.
  await run.ensureThemeApplied(null);
  events.push(['theme without an app', run.themeDone]);
  if (route.endsWith('no theme run handed')) {
    // The step runs, and the run is asked before the theme sends anything (the SDK here has no method to send with).
    const refused = await run.ensureThemeApplied('app-1').then(() => null, (error) => [error.code, error.transient]);
    events.push(['theme refused', refused, run.themeDone, run.themeAppId, run.result.created.appTheme === undefined]);
  }
  run.noteSaved('New_Ticket', 'view Open');
  run.noteDescribed('new_ticket', 'chart By Area');
  run.noteUnchangedManagedView('new_ticket', 'k1');
  events.push(['savedOnTable', [...run.savedOnTable.get('new_ticket')]]);
  events.push(['describedCharts', [...run.describedCharts.get('new_ticket')]]);
  events.push(['viewAsksForTable', run.viewAsksForTable({ reconcile: 'declared', entity: 'new_ticket', name: 'x' }), run.viewAsksForTable({ entity: 'new_ticket' })]);
  run.markIncomplete({ what: 'pin' });
  events.push(['incomplete', run.incomplete.length]);
  let reads = 0;
  const value = await run.readFresh('New_Ticket', async () => { reads += 1; return 'row'; });
  events.push(['readFresh', value, reads]);
  // A refusal that is not the fresh-table lag is thrown as it is, marked with the created table it was a read of, and never retried.
  const refused = await run.readFresh('New_Ticket', async () => { throw Object.assign(new Error('refused'), { statusCode: 403 }); })
    .then(() => null, (err) => [err.message, err.freshTable]);
  events.push(['refused', refused]);
  const other = await run.readFresh('account', async () => { throw new Error('other'); }).then(() => null, (err) => [err.message, err.freshTable === undefined]);
  events.push(['not created', other]);
  // The lag of a created table is read again in place while the invocation's allowance lasts.
  let lagged = 0;
  const caughtUp = await run.readFresh('New_Ticket', async () => { lagged += 1; if (lagged === 1) throw lag(); return 'row after the lag'; });
  events.push(['lagging read', caughtUp, lagged]);
  // A plan that kept the lag by value is planned again while the allowance lasts, then returned as it is; throwFreshLag throws what it kept.
  let plans = 0;
  const kept = await run.planFresh('New_Ticket', async () => { plans += 1; return { unknown: [{ cause: lag() }], plan: plans }; });
  events.push(['planFresh', kept.plan, plans]);
  const thrown = (() => { try { run.throwFreshLag('New_Ticket', kept); return null; } catch (err) { return [err.code, err.statusCode, err.freshTable]; } })();
  events.push(['throwFreshLag', thrown]);
  events.push(['throwFreshLag, nothing kept', (() => { run.throwFreshLag('New_Ticket', { unknown: [{ cause: new Error('other') }] }); return 'returned'; })()]);
  // The allowance is spent: the lag is thrown, marked.
  const spent = await run.readFresh('New_Ticket', async () => { throw lag(); }).then(() => null, (err) => [err.code, err.freshTable]);
  events.push(['lag, allowance spent', spent]);
  return events;
}

for (const route of ROUTES) {
  test(`the build's notes part, ${route} route: bare V8 does what Node does`, async () => {
    const bare = loadBare({ notes: 'build/writer/run-notes.js' }).exports.notes;
    const expected = await trace(node.setupNotes, route);
    assert.equal(text(await trace(bare.setupNotes, route)), text(expected));
    // The case itself, so a trace that went the same wrong way in both still fails.
    const find = (name) => expected.find((e) => e[0] === name);
    if (route.endsWith('no theme run handed')) {
      assert.deepEqual(find('themeRunOf refused'), ['themeRunOf refused', 'PORT_MISSING', ['themeRun']]);
      assert.deepEqual(find('theme refused'), ['theme refused', ['PORT_MISSING', false], false, null, true]);
      assert.deepEqual(find('runner.run'), ['runner.run', 'app-shell', 'app theme (Preview)']);
    } else {
      assert.deepEqual(find('themeRunOf'), ['themeRunOf', route === 'engine' ? 'lease-run' : 'composed-run']);
      assert.equal(find('runner.run'), undefined, 'no theme step without an app id');
    }
    assert.deepEqual(find('refused'), ['refused', ['refused', 'new_ticket']]);
    assert.deepEqual(find('lagging read'), ['lagging read', 'row after the lag', 2]);
    assert.deepEqual(find('planFresh'), ['planFresh', 2, 2]);
    assert.deepEqual(find('throwFreshLag'), ['throwFreshLag', ['CONNECTION_ERROR', 404, 'new_ticket']]);
    assert.deepEqual(find('lag, allowance spent'), ['lag, allowance spent', ['CONNECTION_ERROR', 'new_ticket']]);
    assert.deepEqual(expected.filter((e) => e[0] === 'retryFreshRead').map((e) => e[2]), [2, 1, 0, -1], 'asked at each lag: yes, yes, then no (the plan returned, the read thrown)');
  });
}