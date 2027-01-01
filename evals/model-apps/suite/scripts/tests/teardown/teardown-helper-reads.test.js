'use strict'; // @test area=teardown layer=root kind=behaviour
// teardownModelApp, the exported teardown a caller hands its own SDK to, reads what it is handed in the order the command line's run
// always read it: the spec first, validated as the caller's own object, and nothing of the options or the deps before a refusal — an
// invalid spec, a teardown not authorized by allowDestructive. A caller's SDK getter that throws (no SDK in this process) is therefore
// never reached on a refusal, and a spec that is not an object, or that the engine cannot take as plain data, is answered, not thrown.
// Its `apply` option is read at each moment the command line's run read it — the printer, the authorization, the lease, the fence, the
// steps and the summary — so a caller that withdraws it before the steps start gets a preview, and nothing is deleted.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { teardownModelApp: productTeardownModelApp } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const teardownModelApp = answeringPreflight(productTeardownModelApp);

const SAMPLE = path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json');
const sample = () => JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const noSdk = () => ({ get sdk() { throw new Error('sdk not available'); } });

test('an invalid spec is answered without reading the SDK', async () => {
  const r = await teardownModelApp({}, {}, noSdk());
  assert.equal(r.ok, false);
  assert.equal(r.errors[0], 'solution.uniqueName is required');
});

test('a teardown not authorized is refused without reading the SDK', async () => {
  const r = await teardownModelApp(sample(), { apply: true, allowDestructive: false }, noSdk());
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /^teardown of \d+ artifact\(s\) requires --allow-destructive$/);
});

test('an invalid spec is answered without reading the options', async () => {
  const r = await teardownModelApp({}, { get apply() { throw new Error('apply read'); } }, {});
  assert.equal(r.ok, false);
  assert.equal(r.errors[0], 'solution.uniqueName is required');
});

test('no spec at all is answered in the contract\'s words, not thrown', async () => {
  assert.deepEqual(await teardownModelApp(undefined, { apply: true, allowDestructive: true }, {}), { ok: false, errors: ['spec is not an object'] });
});

test('a spec holding a cycle is answered as a refusal, not thrown, and nothing is deleted', async () => {
  const spec = sample();
  spec.app.loop = spec.app;
  const r = await teardownModelApp(spec, { apply: true, allowDestructive: true }, noSdk());
  assert.equal(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length === 1, JSON.stringify(r));
});

// An SDK that finds one of everything it is asked to resolve, so an apply deletes; every call recorded.
function presentSdk() {
  const calls = [];
  const sdk = new Proxy({}, {
    get(_target, method) {
      if (method === 'then' || typeof method !== 'string') return undefined;
      return async (...args) => {
        calls.push(method);
        if (method === 'resolveArtifact') return [{ id: '00000000-0000-4000-8000-0000000000a1', name: String(args[0]), appModuleIdUnique: 'unique-id', entity: args[1] && args[1].entity }];
        if (method === 'queryRecords') return [];
        return undefined;
      };
    },
  });
  return { sdk, calls, deletes: () => calls.filter((m) => /^(delete|remove)/i.test(m)) };
}
const ENV = 'https://contoso.crm.dynamics.com';

test('an apply its caller withdraws while a warning is told runs as a preview: nothing deleted', async () => {
  const spec = sample();
  spec.environmentVariables = [{ schemaName: 'new_office', name: 'Office', type: 'string' }];
  const opts = { env: ENV, apply: true, allowDestructive: true };
  const { sdk, deletes } = presentSdk();
  const r = await teardownModelApp(spec, opts, { sdk, warn: () => { opts.apply = false; } });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.deepEqual(deletes(), []);
});

test('an apply read as withdrawn after the authorization runs as a preview, the option read where the command line read it', async () => {
  let reads = 0;
  const opts = { env: ENV, allowDestructive: true, get apply() { reads += 1; return reads <= 2; } };
  const { sdk, deletes } = presentSdk();
  const r = await teardownModelApp(sample(), opts, { sdk });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.deepEqual(deletes(), []);
  assert.equal(reads, 6, 'the printer, the authorization, the lease, the fence, the steps and the summary');
});

test('the same apply not withdrawn deletes (the control)', async () => {
  const { sdk, deletes } = presentSdk();
  const r = await teardownModelApp(sample(), { env: ENV, apply: true, allowDestructive: true }, { sdk });
  assert.equal(r.dryRun, false);
  assert.ok(deletes().length > 0);
});
