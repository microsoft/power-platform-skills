'use strict'; // @test area=build layer=root kind=behaviour
// The rule of busy-rule-switch-real-bundle.test.js through the build command's own entry and root, where the requests of the SDK carry the scope their gates gave them. Seen live there: somebody saved the rule while the build
// waited, and the SDK's delete of its draft took that save with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeOrg } = require('../helpers/route-oracle-org.js'); // first: it sets the id source of the organisation the others load
const { engineEntryOver } = require('../helpers/engine-entry-route.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { KITCHEN_SINK_GRANT_KEYS, kitchenSinkSpec, PAGE_SOURCE } = require('../helpers/lifecycle-harness.js');

const LOCKED = { statusCode: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80071151', message: 'Cannot start another [WorkflowSetState] because there is a previous [WorkflowSetState] running at this moment.' } }) };
const RULE = /\/workflows\(([0-9a-f-]{36})\)$/i;

// An environment and an app folder. `build`: the command, whose switch of the spec's one rule is answered busy `times` times; `onWait` is what happens in the environment during each wait.
function environment(t) {
  const sent = [];
  let times = 0;
  const org = makeOrg({ org: { hostsRules: true } });
  const route = engineEntryOver(t, { org, answer: (req, text) => {
    if (!RULE.test(new URL(req.url).pathname) || req.method === 'GET') return null;
    const isSwitch = /"statecode":1/.test(text || '');
    sent.push([isSwitch ? 'switch' : req.method, Object.entries(req.headers).find(([name]) => name.toLowerCase() === 'if-match')?.[1]]);
    return isSwitch && sent.filter(([what]) => what === 'switch').length <= times ? LOCKED : null;
  } });
  const spec = kitchenSinkSpec();
  spec.businessRules = [{ entity: 'contoso_project', name: 'Hide headcount', conditions: [{ field: 'contoso_name', operator: 'Equals', value: 'x' }], actions: [{ type: 'SetVisibility', field: 'contoso_headcount', visible: false }] }];
  const folder = appFolder(spec);
  fs.writeFileSync(path.join(folder.appDir, 'KitchenPage.tsx'), PAGE_SOURCE);
  const rules = () => [...org.rowsOf('workflows').values()].filter((row) => row.data.category === 2);
  async function build(busy, onWait = () => {}) {
    sent.length = 0;
    times = busy;
    const own = { setTimeout: globalThis.setTimeout, now: Date.now };
    let ahead = 0;
    globalThis.setTimeout = (fn, ms, ...rest) => {
      if (!(ms >= 900 && ms <= 11000)) return own.setTimeout(fn, ms, ...rest);
      ahead += ms;
      if (sent.length) onWait(rules()[0]);
      return own.setTimeout(fn, 0, ...rest);
    };
    Date.now = () => own.now() + ahead;
    const { run, result } = route.main(spec, { argv: ['--publish', '--non-interactive', ...(rules().length ? ['--allow-destructive'] : []), ...KITCHEN_SINK_GRANT_KEYS.flatMap((key) => ['--authorize', key])], folder });
    let ended;
    try { ended = await result; } finally { globalThis.setTimeout = own.setTimeout; Date.now = own.now; }
    return { sent: [...sent], code: ended.exitCode, error: String(ended.thrown?.message ?? ''), said: run.cli.stderrText() + run.cli.stdoutText(), rules: rules().map((row) => [row.data.statecode, row.data.description || null]) };
  }
  return { build };
}
const VERSION = /^W\/"\d+"$/;
const savedByColleague = (row) => { if (row.data.description) return; row.version += 100000; row.data.versionnumber = row.version; row.data.description = 'changed by a colleague'; };

test('somebody saves the draft during the wait: the SDK\'s delete of it carries the version of the first look, so what was saved stays, and the stop says so and nothing else', async (t) => {
  const { build } = environment(t);
  const stopped = await build(Infinity, savedByColleague);
  assert.deepEqual(stopped.sent.map(([what]) => what), ['switch', 'DELETE']);
  assert.match(stopped.sent[1][1], VERSION);
  assert.deepEqual(stopped.rules, [[0, 'changed by a colleague']]);
  assert.match(stopped.error, /^business-rules failed: Dataverse was busy when .* and somebody changed it while the build waited\. The build did not switch it and kept it as it is now: look at it in Power Apps before you run the same command again, which then switches on what is there\.$/);
  assert.doesNotMatch(stopped.error + stopped.said, /lost or ambiguous|reconcile it/);
  const next = await build(0);
  assert.deepEqual([next.code, next.rules], [0, [[1, 'changed by a colleague']]], next.error);
});

test('a lock that never ends: the draft nobody has touched is taken back at its version, and the same command makes it again', async (t) => {
  const { build } = environment(t);
  const stopped = await build(Infinity);
  const [what, version] = stopped.sent.at(-1);
  assert.equal(what, 'DELETE');
  assert.match(version, VERSION);
  assert.deepEqual(stopped.rules, []);
  assert.deepEqual([(await build(0)).code, (await build(0)).rules], [0, [[1, null]]]);
});

test('a lock that ends: the rule is switched on at its version, and the first wait is said however short it is', async (t) => {
  const { build } = environment(t);
  const { sent, code, error, said, rules } = await build(1);
  assert.equal(code, 0, error);
  assert.deepEqual([sent.map(([what]) => what), rules], [['switch', 'switch'], [[1, null]]]);
  assert.match(sent[1][1], VERSION);
  assert.match(said, /Dataverse was busy .*waiting \d s before doing it again .* If you end the command now, the rule or flow stays as it is, and the same command goes on from there\./);
});
