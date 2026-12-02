'use strict'; // @test area=build layer=unit kind=behaviour
// The build's notes part the engine now holds (engine/build/writer/run-notes.js setupNotes) in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) does what it does under Node: the members it puts on
// the attempt state, where the theme run comes from on each route (the composition's `themeRun` default on the ambient route, the
// lease's theme port on the engine route, called with the same SDK), the notes it keeps, and how a fresh-table read marks a failure. Traces
// cross realms, so they are compared as JSON text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
const node = require('../../engine/build/writer/run-notes.js');

const text = (value) => JSON.stringify(value, null, 1);

async function trace(setupNotes, route) {
  const events = [];
  const provision = { name: 'provision-sdk' };
  const run = {
    spec: { app: { theme: { primary: '#0F6CBD' } } },
    opts: {},
    ops: route === 'engine' ? { theme: { open: (base) => { events.push(['theme.open', base]); return 'lease-run'; } } } : undefined,
    provision,
    has: (phase) => phase === 'app-shell',
    runner: null,
    result: { created: {} },
    appPublication: null,
    defaults: { themeRun: (sdk) => { events.push(['defaults.themeRun', sdk === provision]); return 'composed-run'; } },
    attemptState: {
      createdTables: new Set(['new_ticket']),
      retryFreshRead: async (err, table) => { events.push(['retryFreshRead', table]); return true; },
    },
  };
  setupNotes(run);
  events.push(['members', Object.keys(run).sort()]);
  events.push(['declaresTheme', run.declaresTheme]);
  events.push(['themeRunOf', run.themeRunOf()]);
  run.noteSaved('New_Ticket', 'view Open');
  run.noteDescribed('new_ticket', 'chart By Area');
  run.noteUnchangedManagedView('new_ticket', 'k1');
  events.push(['savedOnTable', [...run.savedOnTable.get('new_ticket')]]);
  events.push(['describedCharts', [...run.describedCharts.get('new_ticket')]]);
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
  return events;
}

for (const route of ['ambient', 'engine']) {
  test(`the build's notes part, ${route} route: bare V8 does what Node does`, async () => {
    const bare = loadBare({ notes: 'build/writer/run-notes.js' }).exports.notes;
    const expected = await trace(node.setupNotes, route);
    assert.equal(text(await trace(bare.setupNotes, route)), text(expected));
    assert.deepEqual(expected.find((e) => e[0] === 'themeRunOf'), ['themeRunOf', route === 'engine' ? 'lease-run' : 'composed-run']);
    assert.deepEqual(expected.find((e) => e[0] === 'refused'), ['refused', ['refused', 'new_ticket']]);
    assert.equal(expected.some((e) => e[0] === 'retryFreshRead'), false);
  });
}
