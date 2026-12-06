'use strict'; // @test area=cli layer=entry kind=pin
// What verify's command line takes from this plugin's Node modules, when, and how it calls it, pinned from the code before its logic
// moved into the engine (fixtures/verify-entry-captures.json, recorded by helpers/record-verify-captures.js): for a run over the command
// line and over the dispatcher, every member it reads — at the entry's load or where the code first needs it (a lazy group, all its
// names together) — and every call of one, with its receiver and argument count, in order. A member read earlier or later, a handed
// function called as a method, or an argument added or dropped fails. And the same run watched wider (the fixture's `extended`): the
// dispatcher's own reads and calls — where it makes the run's token getter — and each lookup and call of an output stream's `write`, in
// order with the rest: a line written later than the base wrote it, or a token getter made after the workspace check, fails.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { captureScenario, FIXTURE } = require('./helpers/record-verify-captures.js');

// The fixture is a history record and names each module where it was then, e.g.
//   "read scripts/lib/<module>.js#readTranslationLabels load"
// (the module's old path is left out of this comment on purpose: a search-and-replace of moved paths would rewrite a written-out
// one to where it is now, and the example would no longer show an old path), so a module a recorded move took elsewhere (helpers/module-history.js
// readMoves) is compared where it is now.
const MOVES = require('./helpers/module-history.js').readMoves();
const movedEvent = (event) => event.replace(/\bscripts\/[\w./-]+\.js(?=#)/g, (file) => MOVES.get(file) || file);
const movedTable = (table) => Object.fromEntries(Object.entries(table).map(([name, events]) => [name, events.map(movedEvent)]));
const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const scenarios = movedTable(recorded.scenarios);
const extended = movedTable(recorded.extended);
const PLUGIN = path.join(PLUGIN_ROOT);
// The fixture was recorded at a commit from before app.plan ran in the engine; since then the dispatcher makes app.plan's files port
// (host/engine-node-host.js defaultFiles over host/build-plan-ports.js) with the defaults of every run, a verify's too. That is the
// dispatcher's plan, not verify's, and is left out of what is compared.
const PLAN_FILES_PORT = 'scripts/host/build-plan-ports.js#';
const notThePlanFilesPort = (event) => !event.includes(PLAN_FILES_PORT);

// The command line's own run with the theme lookup (its lazy require and method call), the dispatcher's, and a refused spec.
for (const scenario of ['themed-app', 'dispatch-themed-app', 'refused-spec']) {
  test(`${scenario}: what the command takes from its Node modules, when and how`, () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-captures-test-'));
    try {
      assert.ok(scenarios[scenario].length > 0 && extended[scenario].length > 0, `the fixture has ${scenario}`);
      const { events, extended: wider } = captureScenario(PLUGIN, scenario, scratch);
      assert.deepEqual(events, scenarios[scenario]);
      assert.deepEqual(wider.filter(notThePlanFilesPort), extended[scenario]);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
}
