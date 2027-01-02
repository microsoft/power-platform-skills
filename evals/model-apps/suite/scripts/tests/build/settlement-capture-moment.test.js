'use strict'; // @test area=build layer=root kind=behaviour
// When the build takes each managed settlement it is handed (scripts/host/sdk-build.js nodeWriterDefaults): the declared form's reconcile
// and the declared dashboard's settle were taken by their feature parts when those loaded, with the writer, so a library export replaced
// after the writer has loaded — before the build, or at its first POST — does not reach the build, which settles with the export as
// it stood when the writer loaded. Recorded from the build before the parts were handed their settlements: the same sends, the same
// POSTs, the replacement never called. (The declared rule's and process flow's settlements were looked up where the part used them,
// and still are: writer-settlement-defaults.test.js.)
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { libOrHost } = require('../helpers/lib-or-host.js');
// The settlement functions the build takes when the writer loads, each replaced BEFORE the writer loads by a strict function that hands
// on only a bare call (`this` undefined) and throws for any other: the parts destructured these at their top and called them bare, so
// the build must still call them so, whatever group it is handed them in.
const BARE = [
  ['form-layout-reconcile', 'reconcileDeclaredForm'],
  ['dashboard-reconcile', 'settleDeclaredDashboard'],
  ['dashboard-reconcile', 'publishDeclaredDashboard'],
  ['dashboard-recovery-workspace', 'withDashboardWorkspaceScope'],
  ['dashboard-recovery-workspace', 'boundCoordinator'],
  ['dashboard-plain-publication', 'openPlainDashboardPublication'],
];
const bareCalls = {};
for (const [file, name] of BARE) {
  const binding = require(libOrHost(file));
  const real = binding[name];
  binding[name] = function bareOnly(...args) {
    if (this !== undefined) throw new Error(`${name} was called with a receiver`);
    bareCalls[name] = (bareCalls[name] || 0) + 1;
    return real(...args);
  };
}
const { mainRun, ok } = require('../helpers/engine-entry-route.js');
const { withoutCreationRecord } = require('../helpers/creation-record-requests.js');
const { spec: orgSpec } = require('../helpers/route-oracle-org.js');

const FORM = orgSpec({ forms: [{ entity: 'contoso_project', name: 'Declared Project', formType: 'Main', reconcile: 'declared',
  tabs: [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', fields: ['contoso_name'] }] }] }] });
const DASHBOARD = orgSpec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
  dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] });
// The languages a dashboard's tiles are captioned in, which the organisation does not model: its base language only
//   GET .../RetrieveProvisionedLanguages -> { "RetrieveProvisionedLanguages": [1033] }
const LANGUAGES = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ RetrieveProvisionedLanguages: [1033] }) };

const CASES = [
  { name: 'a declared form', file: 'form-layout-reconcile', method: 'reconcileDeclaredForm', app: FORM, sends: 62, posts: 18 },
  { name: 'a declared dashboard', file: 'dashboard-reconcile', method: 'settleDeclaredDashboard', app: DASHBOARD, sends: 63, posts: 19 },
];

for (const c of CASES) {
  for (const when of ['after the writer loads', 'at the first POST']) {
    test(`${c.name}: its settlement replaced ${when} does not reach the build`, async (t) => {
      const binding = require(libOrHost(c.file));
      const real = binding[c.method];
      let called = 0;
      const replace = () => { binding[c.method] = () => { called += 1; throw new Error('the replacement was reached'); }; };
      t.after(() => { binding[c.method] = real; });
      if (when === 'after the writer loads') replace();
      let posted = false;
      const answer = async (req) => {
        if (when === 'at the first POST' && !posted && req.method === 'POST') { posted = true; replace(); }
        return req.method === 'GET' && /\/RetrieveProvisionedLanguages(\(\))?$/.test(req.url) ? LANGUAGES : null;
      };
      const run = await mainRun(t, c.app, { answer });
      ok(run);
      assert.equal(called, 0);
      assert.equal(binding[c.method] === real, false, 'the export was replaced');
      const wire = withoutCreationRecord(run.route.wire);
      assert.deepEqual([wire.length, wire.filter((w) => w.method === 'POST').length], [c.sends, c.posts]);
    });
  }
}

// Each case's build, with every function above called bare or the build stopped by the throw: the same sends and POSTs as above.
test('the settlements taken when the writer loads are called bare, as their parts called them', async (t) => {
  const answer = async (req) => (req.method === 'GET' && /\/RetrieveProvisionedLanguages(\(\))?$/.test(req.url) ? LANGUAGES : null);
  for (const c of CASES) {
    const before = bareCalls[c.method] || 0;
    const run = await mainRun(t, c.app, { answer });
    ok(run);
    const wire = withoutCreationRecord(run.route.wire);
    assert.deepEqual([wire.length, wire.filter((w) => w.method === 'POST').length], [c.sends, c.posts], c.name);
    assert.ok((bareCalls[c.method] || 0) > before, `${c.method} was called`);
  }
  assert.ok(bareCalls.publishDeclaredDashboard > 0 && bareCalls.withDashboardWorkspaceScope > 0, JSON.stringify(bareCalls));
});