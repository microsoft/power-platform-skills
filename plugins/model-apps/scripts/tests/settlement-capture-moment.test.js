'use strict'; // @test area=build layer=root kind=transition
// When the build takes each managed settlement it is handed (scripts/lib/sdk-build.js nodeWriterDefaults): the declared form's reconcile
// and the declared dashboard's settle were taken by their feature parts when those loaded, with the writer, so a library export replaced
// after the writer has loaded — before the build, or at its first POST — does not reach the build, which settles with the export as
// it stood when the writer loaded. Recorded from the build before the parts were handed their settlements: the same sends, the same
// POSTs, the replacement never called. (The declared rule's and process flow's settlements were looked up where the part used them,
// and still are: writer-settlement-defaults.test.js.)
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mainRun, ok } = require('./helpers/engine-entry-route.js');
const { spec: orgSpec } = require('./helpers/route-oracle-org.js');

const FORM = orgSpec({ forms: [{ entity: 'contoso_project', name: 'Declared Project', formType: 'Main', reconcile: 'declared',
  tabs: [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', fields: ['contoso_name'] }] }] }] });
const DASHBOARD = orgSpec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
  dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] });
// The languages a dashboard's tiles are captioned in, which the organisation does not model: its base language only
//   GET .../RetrieveProvisionedLanguages -> { "RetrieveProvisionedLanguages": [1033] }
const LANGUAGES = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ RetrieveProvisionedLanguages: [1033] }) };

const CASES = [
  { name: 'a declared form', file: 'form-layout-reconcile', method: 'reconcileDeclaredForm', app: FORM, sends: 69, posts: 18 },
  { name: 'a declared dashboard', file: 'dashboard-reconcile', method: 'settleDeclaredDashboard', app: DASHBOARD, sends: 70, posts: 19 },
];

for (const c of CASES) {
  for (const when of ['after the writer loads', 'at the first POST']) {
    test(`${c.name}: its settlement replaced ${when} does not reach the build`, async (t) => {
      const binding = require(`../lib/${c.file}.js`);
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
      assert.deepEqual([run.route.wire.length, run.route.wire.filter((w) => w.method === 'POST').length], [c.sends, c.posts]);
    });
  }
}
