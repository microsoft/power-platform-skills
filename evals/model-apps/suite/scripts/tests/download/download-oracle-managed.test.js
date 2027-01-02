'use strict'; // @test area=download layer=recorded kind=golden
// What the managed download (`--include-managed --managed-manifest <store>`) answers today, as its goldens hold it. The goldens were
// recorded from the command line before its managed read moves onto the engine's app.read, and download-oracle.test.js replays every
// case against them byte for byte; this file names the facts in them that the move must keep, so a re-recorded golden that loses one
// fails here by name, not only as a byte difference.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { CASES, goldenFile } = require('../helpers/download-oracle.js');

const golden = (name) => JSON.parse(fs.readFileSync(goldenFile(name), 'utf8'));
// The streams are recorded as text, or as bytes when they are not text (download-oracle.js bytesRecord).
const text = (stream) => (typeof stream === 'string' ? stream : Buffer.from(stream.base64 || '', 'base64').toString('utf8'));
const answer = (name) => JSON.parse(text(golden(name).stdout));
const MANAGED_ARGS = ['--include-managed', '--managed-manifest', '<store>'];
const STORE = /^store\/managed-bindings\.[0-9a-f]{64}\.json$/;
const NONE = { restored: [], stale: [] };

test('every managed case is recorded, names the store as <store>, and its store is copied into the work folder', () => {
  const managed = Object.keys(CASES).filter((name) => name.startsWith('managed-'));
  assert.deepEqual(managed.sort(), [
    'managed-bpf', 'managed-configuration', 'managed-custom-api', 'managed-dashboard', 'managed-flag-alone', 'managed-form', 'managed-fragments', 'managed-persona', 'managed-persona-refused', 'managed-rule',
    'managed-stale-form', 'managed-stale-view', 'managed-store-changed', 'managed-unusable', 'managed-views-charts',
  ]);
  for (const name of managed.filter((n) => n !== 'managed-flag-alone')) {
    const record = golden(name);
    assert.deepEqual(record.argv.slice(-3), MANAGED_ARGS, `${name}: argv`);
    assert.equal(Object.keys(record.files).filter((file) => STORE.test(file)).length, 1, `${name}: the store`);
  }
});

test('a proved declaration of each family is restored, and only its own family', () => {
  const restored = {
    'managed-views-charts': { managedViews: { restored: ['contoso_item/Items'], omitted: [] }, managedCharts: { restored: ['contoso_item/By Kind'], omitted: [] } },
    'managed-form': { managedForms: { restored: ['contoso_item/main/item'], stale: [] } },
    'managed-dashboard': { managedDashboards: { restored: ['status board'], stale: [] } },
    'managed-rule': { managedRules: { restored: ['contoso_item/Hide notes for B'], stale: [] } },
    'managed-bpf': { managedBpfs: { restored: ['contoso_item/Item flow'], stale: [] } },
  };
  for (const [name, families] of Object.entries(restored)) {
    const out = answer(name);
    assert.equal(golden(name).exit, 0, name);
    assert.equal(out.ok, true, name);
    for (const family of ['managedForms', 'managedDashboards', 'managedRules', 'managedBpfs']) assert.deepEqual(out[family], families[family] || NONE, `${name}: ${family}`);
    for (const family of ['managedViews', 'managedCharts']) if (families[family]) assert.deepEqual(out[family], families[family], `${name}: ${family}`);
  }
  // Today a restored rule is still counted among what the download does not round-trip.
  assert.match(text(golden('managed-rule').stderr), /NOTE: this download does not reconstruct[^\n]*businessRules/);
  // A flow whose securityRoles name a persona is restored with that persona, proved from the role the build made for it.
  const roled = answer('managed-persona');
  assert.equal(golden('managed-persona').exit, 0);
  assert.deepEqual(roled.managedBpfs, { restored: ['contoso_item/Item flow'], stale: [], personas: [{ name: 'Dispatcher', flows: ['contoso_item/Item flow'] }] });
  assert.match(text(golden('managed-persona').stderr), /NOTE: persona 'Dispatcher' was written from its role as it is now/);
  const roledSpec = JSON.parse(golden('managed-persona').files['out/app-spec.json'].text);
  assert.deepEqual(roledSpec.personas.map((p) => p.persona), ['Dispatcher']);
  assert.deepEqual(roledSpec.businessProcessFlows.map((f) => f.securityRoles), [{ personas: ['Dispatcher'] }]);
});

test('protected configuration is restored without its values, defaults or connection, and says so', () => {
  const out = answer('managed-configuration');
  assert.deepEqual(out.managedEnvironmentVariables.restored, ['contoso_apibase', 'contoso_shape']);
  assert.deepEqual(out.managedEnvironmentVariables.withheld.map((w) => [w.key, w.fields, w.code]), [
    ['contoso_apibase', ['defaultValue', 'value'], 'fields-withheld'],
    ['contoso_shape', ['defaultValue', 'valueSchema'], 'fields-withheld'],
  ]);
  const stderr = text(golden('managed-configuration').stderr);
  assert.match(stderr, /NOTE: managed environment variable contoso_apibase was restored without defaultValue, value:/);
  assert.match(stderr, /NOTE: managed connection reference contoso_sp was restored without connection:/);
  const spec = golden('managed-configuration').files['out/app-spec.json'].text;
  for (const secret of ['https://value.contoso.example', 'https://default.contoso.example', 'contoso-connection-1']) assert.ok(!spec.includes(secret), secret);
  // A Custom API is restored whole, its request parameter and response property included.
  const api = answer('managed-custom-api');
  assert.equal(golden('managed-custom-api').exit, 0);
  assert.deepEqual(api.managedCustomApis, { restored: ['contoso_ping'], omitted: [] });
  const apiSpec = JSON.parse(golden('managed-custom-api').files['out/app-spec.json'].text);
  assert.deepEqual(apiSpec.customApis.map((a) => [a.uniqueName, a.requestParameters.map((p) => p.uniqueName), a.responseProperties.map((p) => p.uniqueName)]), [['contoso_Ping', ['In'], ['Out']]]);
});

test('a declaration edited after its proof is left out with a warning, and the rest is still restored', () => {
  const view = answer('managed-stale-view');
  assert.deepEqual(view.managedViews.restored, []);
  assert.deepEqual(view.managedViews.omitted.map((o) => [o.key, o.code]), [['contoso_item/Items', 'changed']]);
  assert.deepEqual(view.managedCharts.restored, ['contoso_item/By Kind']);
  assert.match(text(golden('managed-stale-view').stderr), /WARNING: managed view contoso_item\/Items was not restored: it was changed since its last build proved it/);
  const form = answer('managed-stale-form');
  assert.deepEqual(form.managedForms.restored, []);
  assert.deepEqual(form.managedForms.stale.map((s) => s.key), ['contoso_item/main/item']);
  assert.match(text(golden('managed-stale-form').stderr), /WARNING: managed form contoso_item\/main\/item was not restored: the cell:contoso_kind this build bound/);
  // A persona whose role holds a privilege no table carries leaves only its flow out, named by the privilege's name; the run
  // still succeeds and writes the spec.
  const persona = answer('managed-persona-refused');
  assert.equal(golden('managed-persona-refused').exit, 0);
  assert.equal(persona.ok, true);
  assert.deepEqual(persona.managedBpfs.stale.map((s) => s.key), ['contoso_item/Item flow']);
  assert.match(persona.managedBpfs.stale[0].reason, /holds 1 privilege\(s\) no table carries \(prvExportToExcel\)/);
  assert.ok(golden('managed-persona-refused').files['out/app-spec.json'], 'the spec is written');
});

test('a form left out only for a managed handler script goes to the fragments file', () => {
  const out = answer('managed-fragments');
  const file = 'out/.maker-workspace/managed-fragments-20260101T000000Z-000000.json';
  assert.deepEqual(out.managedForms.stale.map((s) => s.reason), ["its onload handler library 'contoso_/scripts/item.js' was not downloaded: it is managed"]);
  assert.deepEqual(out.managedFragments, { file: `<work>/${file}`, keys: [{ family: 'form', key: 'contoso_item/main/item' }] });
  const fragments = JSON.parse(golden('managed-fragments').files[file].text);
  assert.deepEqual(fragments.items.map((item) => [item.family, item.key, item.needs]), [['form', 'contoso_item/main/item', [{ webResource: 'contoso_/scripts/item.js' }]]]);
});

test('a store that changes while read, or is not a store, fails the download before it writes; --include-managed alone is a usage error', () => {
  for (const [name, code] of [['managed-store-changed', 'managed-manifest-changed'], ['managed-unusable', 'managed-manifest-unusable']]) {
    const record = golden(name);
    assert.equal(record.exit, 1, name);
    assert.equal(answer(name).code, code, name);
    assert.ok(!Object.keys(record.files).some((file) => file.startsWith('out/') && file !== 'out/'), `${name}: nothing written`);
  }
  const alone = golden('managed-flag-alone');
  assert.equal(alone.exit, 1);
  assert.match(text(alone.stderr), /--include-managed and --managed-manifest <file> are given together/);
});

// The managed download reads through app.read's read-only session, widened for a managed restore by exactly what one needs
// (read-policy.js MANAGED_READ_ADDITIONS). Held both ways against what the goldens request: everything a managed case reads is
// admitted by the managed policy, what the plain policy refuses is only a listed addition, and every listed addition is read by at
// least one case, so a target added without a case to need it fails here, and so does a case that reads one the list lacks.
// WhoAmI is the sign-in probe, sent before and outside the session, so neither policy is asked about it.
test('the managed read targets are exactly the ones the managed goldens read beyond a plain download', () => {
  const { readShapeRefusal, MANAGED_READ_ADDITIONS } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const added = new Map([
    ...MANAGED_READ_ADDITIONS.entitySets, ...Object.keys(MANAGED_READ_ADDITIONS.boundFunctions), ...Object.keys(MANAGED_READ_ADDITIONS.unboundFunctions),
    ...Object.entries(MANAGED_READ_ADDITIONS.rowNavigations).flatMap(([set, navigations]) => navigations.map((n) => `${set}/${n}`)),
    ...(MANAGED_READ_ADDITIONS.metadata.entityDefinitions ? ['EntityDefinitions'] : []),
  ].map((target) => [target, []]));
  // The target a request names: the bound function it calls, else the navigation of a row it reads (`<set>/<navigation>`), else the
  // entity set (or EntityDefinitions) it reads.
  const target = (url) => {
    const path = new URL(url).pathname.replace(/^\/api\/data\/v9\.\d\//, '');
    const call = /\/(Microsoft\.Dynamics\.CRM\.\w+)(?:\(\))?$/.exec(path);
    const navigation = /^(\w+)\([^)]*\)\/(\w+)$/.exec(path);
    return call ? call[1] : navigation ? `${navigation[1]}/${navigation[2]}` : /^\w+/.exec(path)[0];
  };
  for (const name of Object.keys(CASES).filter((n) => n.startsWith('managed-'))) {
    for (const line of golden(name).requests) {
      // "GET https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid [h1]"
      const [, method, url] = /^(\S+) (\S+) \[h\d+\]$/.exec(line);
      if (/\/WhoAmI$/.test(url)) continue;
      const request = { method, url };
      assert.equal(readShapeRefusal(request, { origin, signed: false, operation: 'app.read', managed: true }), null, `${name}: ${url}`);
      if (readShapeRefusal(request, { origin, signed: false, operation: 'app.read' }) === null) continue;
      assert.ok(added.has(target(url)), `${name} reads ${target(url)}, which a plain download does not and the managed list does not name`);
      added.get(target(url)).push(name);
    }
  }
  for (const [listed, cases] of added) assert.notEqual(cases.length, 0, `${listed} is admitted for a managed restore, but no managed case reads it`);
});
