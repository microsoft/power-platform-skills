'use strict'; // @test area=teardown layer=unit kind=pin
// The teardown preview's schedule, pinned in microtask turns. The command line's preview reads its page-ownership records from the
// disk synchronously, and the planner's code is moved into the engine piece by piece; a moved function that awaited an answer the
// command line gives at once would add a promise turn and move every microtask that follows it. A ticker that queues itself once
// per turn counts the turns before each call the preview makes and before its answer: the sequence below is what the command line's
// preview does, and must stay what it does.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runTeardown: productRunTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);
const { recordPageCreation } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { isFormScan, noFormRows } = require('../helpers/form-scan.js');

const ENV = 'https://contoso.crm.dynamics.com';
const OWN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const RECEIPTED = '77777777-7777-4777-8777-777777777777';
const APP = '33333333-3333-4333-8333-333333333333';
const LAYER = '44444444-4444-4444-8444-444444444444';
const SITEMAP = '55555555-5555-4555-8555-555555555555';
const spec = () => ({
  solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' },
  app: { name: 'Contoso Pages', uniqueName: 'contoso_pages' },
  pages: [{ key: 'overview', name: 'Overview' }, { key: 'detail', name: 'Detail' }],
});
const navigationXml = (ids) => `<SiteMap><Area><Group>${ids.map((id) => `<SubArea GenPageId="${id}" />`).join('')}</Group></Area></SiteMap>`;

function ticking() {
  let ticks = 0;
  let running = true;
  const spin = () => { if (running) { ticks += 1; queueMicrotask(spin); } };
  queueMicrotask(spin);
  const marks = [];
  return { mark: (what) => marks.push(`${what}@${ticks}`), stop: () => { running = false; }, marks };
}

function world(t, ticker) {
  const rows = [{ uxagentprojectid: OWN, name: 'Overview' }, { uxagentprojectid: OTHER, name: 'Contoso Draft' }, { uxagentprojectid: RECEIPTED, name: 'Detail' }];
  return {
    resolveArtifact: async (kind) => { ticker.mark(`resolve:${kind}`); return kind === 'app' ? [{ id: APP, name: 'Contoso Pages', appModuleIdUnique: LAYER }] : []; },
    queryRecords: async (entity, options) => {
      ticker.mark(`query:${entity}`);
      if (entity === 'webresource') {
        const pages = [{ key: 'overview', name: 'Overview', pageId: OWN }, { key: 'draft', name: 'Overview', pageId: OTHER }];
        return [{ webresourceid: 'manifest-id', content: Buffer.from(JSON.stringify({ schemaVersion: 1, pages })).toString('base64') }];
      }
      if (entity === 'appmodule') return [{ appmoduleid: APP, appmoduleidunique: LAYER, uniquename: 'contoso_pages' }];
      if (entity === 'appmodulecomponent') return [{ objectid: SITEMAP, componenttype: 62 }];
      if (entity === 'sitemap') return [{ sitemapxml: navigationXml([OWN]) }];
      t.diagnostic(`unmodelled query ${entity} ${JSON.stringify(options)}`);
      return [];
    },
    dataverse: {
      get: async (url) => {
        ticker.mark(`get:${url.split('?')[0]}`);
        if (isFormScan(url)) return noFormRows();
        if (url.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) {
          const asked = url.match(/uxagentprojectid eq [0-9a-f-]{36}/gi).map((c) => c.slice('uxagentprojectid eq '.length).toLowerCase());
          return { status: 200, body: { value: rows.filter((r) => asked.includes(r.uxagentprojectid)).map((r) => ({ ...r, componentstate: 0 })) } };
        }
        if (url.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: [{ appmoduleid: APP, appmoduleidunique: LAYER, componentstate: 1 }] } };
        if (url.startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: [{ sitemapid: SITEMAP, sitemapnameunique: 'contoso_pages', sitemapxml: navigationXml([OWN]), componentstate: 1 }] } };
        throw new Error(`unexpected test read: ${url}`);
      },
    },
  };
}

test('the preview keeps the command line\'s schedule: no promise turn is added before a call or before its answer', async (t) => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-teardown-schedule-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  recordPageCreation(workspaceDir, 'contoso_pages', 'detail', RECEIPTED, 'Detail', ENV);
  const ticker = ticking();
  const pending = runTeardown(spec(), { apply: false, workspaceDir, env: ENV }, { sdk: world(t, ticker), emit: (e) => ticker.mark(`emit:${e.n}`) });
  const result = await pending;
  ticker.mark('answer');
  ticker.stop();
  assert.equal(result.dryRun, true);
  assert.ok(result.plan.some((line) => line.includes(`${RECEIPTED} "Detail" (would delete)`)), result.plan.join('\n'));
  assert.ok(result.plan.some((line) => line.includes(`${OTHER} "Contoso Draft" (kept`)), result.plan.join('\n'));
  // Without the answers of the preflight (engine/teardown/preflight.js), which come after the look at the workspace's records and take 14 turns here; the app is
  // found for them.
  const look = ticker.marks.findIndex((mark) => mark.startsWith('resolve:app@'));
  assert.ok(look >= 0);
  assert.deepEqual([...ticker.marks.slice(0, look), ...ticker.marks.slice(look + 1).map((mark) => mark.replace(/@(\d+)$/, (_, turn) => `@${turn - 14}`))], EXPECTED_MARKS);
});

// Measured on the command line's preview before any of its code moved.
const EXPECTED_MARKS = [
  'query:webresource@0',
  'get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@1',
  'query:appmodule@4',
  'query:appmodulecomponent@5',
  'query:sitemap@7',
  'query:appmodule@9',
  'get:/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@10',
  'query:appmodulecomponent@13',
  'get:/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@15',
  'get:/systemforms@20',
  'get:/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@24',
  'emit:1@31', 'emit:2@31', 'emit:2@31', 'emit:2@31', 'emit:3@31', 'emit:4@31', 'emit:5@31',
  'answer@34',
];
