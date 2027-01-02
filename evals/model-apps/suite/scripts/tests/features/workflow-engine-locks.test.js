'use strict'; // @test area=features layer=root kind=pin

// What a declared business rule and a declared business process flow send today, pinned before the engine route learns to send
// them over its lease's workflow port: the ambient build's workflow traffic, read from the command-line recordings. The engine route
// takes both in: a declared rule or flow is not refused at its entry, and the build goes on to read the lease's SDK.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const kit = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const skip = recordingsSkip('route-oracle');

// One line per request to the workflows table, in send order: method, the path below the API root with any query reduced to `?`,
// whether it carried If-Match, and what came back.
function workflowTraffic(name) {
  const lines = kit.linesOf(path.join(kit.ORACLE, 'build'), name);
  const answers = new Map(lines.filter((l) => l.ev === 'answer').map((l) => [`${l.op}#${l.call}#${l.attempt}`, l]));
  return lines.filter((l) => l.ev === 'send' && /\/workflows/.test(l.url)).map((s) => {
    const a = answers.get(`${s.op}#${s.call}#${s.attempt}`);
    const at = s.url.replace(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.\d/, '').replace(/\?.*$/, '?');
    return `${s.method} ${at} ${s.headers.some(([k]) => k === 'If-Match') ? 'if-match' : '-'} ${!a ? 'none' : a.lost ? 'lost' : a.status}`;
  });
}

const RULE = '93353558-8c29-5b40-8d93-4ef9ed410c68';
const FLOW = 'c7950c4e-b1c0-5762-a556-f59b1dbc306a';
const ruleRead = [`GET /workflows(${RULE})? - 200`, `GET /workflows(${RULE})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson - 200`];
const find = 'GET /workflows? - 200';

test('a declared rule is found, created through the process API, read back and activated once against the version it read', { skip }, () => {
  assert.deepEqual(workflowTraffic('workflow-rule-new'), [
    find, find, 'POST /workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson - 200',
    find, ...ruleRead, find, ...ruleRead, `PATCH /workflows(${RULE}) if-match 204`,
    find, find, ...ruleRead,
  ]);
});

test('a declared process flow is created Draft by a plain POST, read back and activated once against the version it read', { skip }, () => {
  // The third find asks whether another flow already holds the new flow's backing table.
  assert.deepEqual(workflowTraffic('bpf-new'), [
    find, find, find, 'POST /workflows - 201',
    find, `GET /workflows(${FLOW})? - 200`, find, `GET /workflows(${FLOW})? - 200`, `PATCH /workflows(${FLOW}) if-match 204`,
    find, find, `GET /workflows(${FLOW})? - 200`,
  ]);
});

test('a rule whose stored activation was never sent sends that activation once, and creates nothing', { skip }, () => {
  // The rule is found and read twice before the activation: the second time is the reclaim's own proof, read under its lock.
  assert.deepEqual(workflowTraffic('workflow-rule-unsent-resumed'), [
    find, ...ruleRead, find, ...ruleRead, `PATCH /workflows(${RULE}) if-match 204`, find, find, ...ruleRead,
  ]);
});

test('the engine route takes a declared rule or flow in: the build is not refused at its entry and goes on to the lease\'s SDK', async (t) => {
  const { BUILD_ENTRY_CODES } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
  const { createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
  const was = { rules: DECLARED_FEATURES.rules, bpf: DECLARED_FEATURES.bpf };
  t.after(() => Object.assign(DECLARED_FEATURES, was));
  DECLARED_FEATURES.rules = true;
  DECLARED_FEATURES.bpf = true;
  const used = [];
  const workflow = Object.freeze({
    effect: async () => { used.push('effect'); throw new Error('a workflow effect was run'); },
    bindStore: () => { used.push('bindStore'); return true; },
  });
  const touched = [];
  const sdk = new Proxy({}, { get: (_t, key) => { touched.push(String(key)); return undefined; } });
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Port Probe' },
    entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  };
  const rule = { reconcile: 'declared', entity: 'contoso_order', name: 'Hide total' };
  const flow = { reconcile: 'declared', entity: 'contoso_order', name: 'Order flow' };
  for (const [what, extra] of [['a declared rule', { businessRules: [rule] }], ['a declared flow', { businessProcessFlows: [flow] }]]) {
    const pair = createEngineEntry();
    const sealed = pair.seal(Object.freeze({ configuration, workflow }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: { configurationView } });
    const dir = makeTempDir('wf-engine-lock-');
    const opts = { apply: true, env: 'https://contoso.crm.dynamics.com', workspaceDir: dir, appDir: dir, genpage: Object.freeze({ dispose: async () => ({}) }) };
    await assert.rejects(pair.run({ ...spec, ...extra }, opts, sealed),
      (e) => e.code !== BUILD_ENTRY_CODES.REFUSED && /^solution failed/.test(e.message), `${what}: its build runs, and stops only at the solution phase on this bare SDK`);
  }
  assert.deepEqual(used, ['bindStore', 'bindStore'], 'each build binds its store through the port as it opens, and runs no workflow effect');
  assert.ok(touched.includes('queryRecords'), 'the lease\'s SDK is read');
});
