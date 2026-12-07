'use strict';
// A child process for build-phase-table.test.js: one build retried through the real retry driver (build-model-app.js), whose first attempt
// halts on a view the SDK answers with a fresh table's lag. It sees the state each attempt made by wrapping the attempt-state factory
// (state/attempt-state.js) BEFORE the build is loaded — the build takes the factory as it loads — so the build reads no option for it and
// hands nothing to an observer: the wrapper only keeps the objects the factory returned. It checks what the two attempts share and what
// each made anew, and prints `ok`; a failed check ends it with the assertion.
//
//   node attempt-state-retry-child.js
const { PLUGIN_ROOT } = require('./plugin-root.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const states = [];
const factory = require('../../../../../../plugins/model-apps/engine/state/attempt-state.js');
const createAttemptState = factory.createAttemptState;
factory.createAttemptState = (members) => {
  const state = createAttemptState(members);
  states.push(state);
  return state;
};

const { inOwnWorkspace } = require('./own-app-folder.js');
const { makeSimpleMockSdk } = require('./mock-sdk.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { buildModelApp: buildModelAppInPlace } = require('./build-host-for-test.js');
const buildModelApp = inOwnWorkspace(buildModelAppInPlace);

const desk = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
const LAG_WORDS = "The column, fetchxml, has invalid fetch.  Error : 'new_ticket' entity doesn't contain attribute with Name = 'new_customerid' and NameMapping = 'Logical' (look up";
const lagAnswer = () => new (require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js').ConnectionError)('https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid', 400, LAG_WORDS, { error: { code: '0x80041103', message: LAG_WORDS } });

async function main() {
  const { sdk } = makeSimpleMockSdk();
  let failed = 0;
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type === 'view' && failed === 0) { failed += 1; throw lagAnswer(); }
    return push(type, ...rest);
  };
  const bags = [];
  const outcomes = [];
  const runBuild = async (spec, opts) => {
    bags.push(opts);
    try {
      const result = await runSdkBuild(spec, opts);
      outcomes.push(result);
      return result;
    } catch (err) {
      outcomes.push(err);
      throw err;
    }
  };
  const journal = { path: 'x', record: () => undefined, close: () => undefined };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal, runBuild });
  assert.equal(r.ok, true, 'the second attempt finished the build');
  assert.equal(bags.length, 2, 'the retry driver ran the build twice');
  const [first, second] = bags;
  const [halt, result] = outcomes;
  assert.ok(halt instanceof Error, 'the first attempt halted');
  assert.notEqual(second, first, 'each attempt gets an options bag of its own');
  for (const shared of ['createdTables', 'publicationBarrier', 'retryFreshRead', 'sdk', 'throttle', 'emit', 'creates']) {
    assert.ok(first[shared], `${shared} is handed to the first attempt`);
    assert.equal(second[shared], first[shared], `${shared} is the caller's, the same object in both attempts`);
  }
  assert.ok(first.createdTables instanceof Set && first.createdTables.size > 0, 'the tables the first attempt created are known to the second');
  assert.equal(second.owedLengths, Array.isArray(halt.owedLengths) ? halt.owedLengths : first.owedLengths, 'the lengths the second attempt is handed are the ones the first owed');
  assert.notEqual(result, halt);
  // What each attempt actually made, as the build handed it to its steps.
  assert.equal(states.length, 2, 'each attempt made the state its steps share');
  const [made1, made2] = states;
  assert.notEqual(made2, made1);
  assert.equal(made2.result, result, 'the second attempt\'s state holds the result the build returned');
  for (const own of ['result', 'runner', 'owed', 'dataModel', 'savedOnTable', 'chartsToPublish', 'pendingAiReconfirm', 'fieldSecurityIds']) {
    assert.notEqual(made2[own], made1[own], `${own} is made new for the second attempt`);
  }
  assert.notEqual(made2.result.created, made1.result.created, 'the second attempt does not fill the first attempt\'s record of what was made');
  assert.equal(made2.createdTables, first.createdTables, 'the tables the build created are the caller\'s set in both attempts');
  assert.equal(made1.createdTables, first.createdTables);
  assert.equal(made2.owed.barrier, made1.owed.barrier, 'the publication barrier is the caller\'s in both attempts');
  assert.equal(made2.retryFreshRead, first.retryFreshRead);
}

main().then(() => { console.log('ok'); }, (err) => { console.error(err && err.stack || err); process.exitCode = 1; });
