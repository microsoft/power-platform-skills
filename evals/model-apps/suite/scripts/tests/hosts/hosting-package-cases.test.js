'use strict'; // @test area=hosts layer=root kind=guard
// The case list of the hosting package (.github/hosting-package/cases.json) and the portable cases (portable-cases.json), which a service runs
// again in its own script engine. A case counts as shown only by what is named for it, so the list is held to the tests that are really there
// and to what the portable cases do: in this process, and from the single hosted script in a realm that has only the language.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const { bundleEngine } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'bundle-engine.js'));

const FOLDER = path.join(REPO_ROOT, '.github', 'hosting-package');
const { cases } = require(path.join(FOLDER, 'cases.json'));
const portable = require(path.join(FOLDER, 'portable-cases.json')).cases;
const RUNNER = fs.readFileSync(path.join(FOLDER, 'portable-runner.js'), 'utf8');
const CORE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs');
// The cases of the contract that have an engine part. A case is added or taken away in the contract first, then here.
const CONTRACT = ['C01', 'C06', 'C08', 'C13', 'C14', 'C15', 'C17', 'C18', 'C20', 'C29', 'C31', 'C33', 'C36', 'C40', 'C45', 'C47', 'C50', 'C51'];
const OPEN = require(path.join(PLUGIN_ROOT, 'engine', 'index.js')).PROFILES.hosting.operations;

test('the list has every package case of the contract once, and each says what it applies to and how far it is shown', () => {
  assert.deepEqual(cases.map((c) => c.id), CONTRACT);
  for (const c of cases) {
    const evidence = [...(c.tests || []), ...portable.filter((p) => p.id === c.id)];
    assert.ok(c.appliesTo.length > 0, c.id);
    if (c.state === 'proven') assert.ok(evidence.length > 0 && c.missing === undefined, `${c.id}: proven, by something, with nothing missing`);
    else if (c.state === 'partly') assert.ok(evidence.length > 0 && c.missing, `${c.id}: partly, by something, and what is missing is said`);
    else assert.ok(c.state === 'open' && evidence.length === 0 && c.missing, `${c.id}: open, by nothing, and why is said`);
    // A case nobody shows can not belong to an operation a host can already call.
    if (c.state === 'open') assert.deepEqual(c.appliesTo.filter((op) => OPEN[op] === 'on'), [], c.id);
  }
  assert.deepEqual(portable.filter((p) => !CONTRACT.includes(p.id)), []);
});

test('each test a case names is there, by its file and its words', () => {
  for (const { id, tests = [] } of cases) {
    for (const { file, test: words } of tests) {
      const at = path.join(REPO_ROOT, ...file.split('/'));
      assert.ok(fs.existsSync(at), `${id}: ${file}`);
      if (words === undefined) continue;
      assert.ok(fs.readFileSync(at, 'utf8').includes(`test('${words.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`), `${id}: ${file} has no test '${words}'`);
    }
  }
});

const here = () => {
  require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
  return vm.runInThisContext(RUNNER)(require(path.join(PLUGIN_ROOT, 'engine', 'index.js')), require(CORE));
};
// The realm of a service: the language and nothing else. The SDK file is CommonJS that requires nothing, so a function gives it `exports`.
const bare = () => {
  const context = vm.createContext({});
  const evaluate = (code, filename) => vm.runInContext(code, context, { filename });
  const engine = evaluate(bundleEngine().code, 'engine.js');
  const core = evaluate(`(function () { const module = { exports: {} }; (function (module, exports) {${fs.readFileSync(CORE, 'utf8')}\n})(module, module.exports); return module.exports; })()`, 'sdk.js');
  return evaluate(RUNNER, 'portable-runner.js')(engine, core);
};

for (const [where, make] of [['under Node', here], ['from the single script in a realm with only the language', bare]]) {
  test(`each portable case passes ${where}`, { timeout: 240000 }, async () => {
    const runner = make();
    for (const given of portable) {
      const { passed, runs } = JSON.parse(await runner.run(JSON.stringify(given)));
      assert.ok(passed, `${given.id} ${given.name}: ${JSON.stringify(runs.map((r) => ({ ...r, answer: r.answer.error || r.answer.result })), null, 1).slice(0, 3000)}`);
      assert.equal(runs.length, given.replies === undefined ? 1 : 2, given.name);
    }
  });
}

test('a portable case fails when the answer, a request or a reply is another one', async () => {
  const runner = here();
  const passes = async (change) => {
    const given = JSON.parse(JSON.stringify(portable.find((p) => p.id === 'C47')));
    change(given);
    return JSON.parse(await runner.run(JSON.stringify(given))).passed;
  };
  assert.equal(await passes(() => {}), true);
  const first = (given) => Object.keys(given.replies)[0];
  for (const [what, change] of Object.entries({
    'another status': (g) => { g.answer.result.status = 'nothing'; },
    'a member more': (g) => { g.answer.result.more = 1; },
    'a request that was not sent': (g) => { g.sends.push('POST /api/data/v9.0/contoso_tasks'); },
    'a request nobody expected': (g) => { g.sends.pop(); },
    'no reply to a request': (g) => { delete g.replies[first(g)]; },
    'a refused read': (g) => { g.replies[first(g)][0] = { status: 403, body: {} }; },
    'no way to sign': (g) => { g.signing = []; },
  })) assert.equal(await passes(change), false, what);
});
