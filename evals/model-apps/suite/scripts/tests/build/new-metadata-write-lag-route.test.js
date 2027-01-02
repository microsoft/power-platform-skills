'use strict'; // @test area=build layer=root kind=behaviour
// The rule of new-metadata-write-lag-real-bundle.test.js through the build command's own entry and root, whose gates let each request through once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeOrg } = require('../helpers/route-oracle-org.js'); // first: it sets the id source of the organisation the others load
const { engineEntryOver } = require('../helpers/engine-entry-route.js');
const { appFolder } = require('../helpers/build-command-harness.js');

const PROJECT = 'contoso_project';
const OF_PROJECT = /"(?:returnedtypecode|objecttypecode)":"contoso_project"/;
const NO_TABLE = (table) => ({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80041102', message: `The entity with a name = '${table}' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 16217993 and timestamp 16217993` } }) });
const declared = (s) => s.views.forEach((v, i) => Object.assign(v, { reconcile: 'declared', key: `v${i}` }));

// Each request of the command's own route is let through its gates once. Off (sent again below them): the gate refuses the second send, which the SDK reads as a write whose answer was lost, and
// the build stops for good. A dashboard's create is sealed to one send there, so it is final, and says so at once.
test('through the command itself, what is sent again passes its gates anew', async (t) => {
  const { kitchenSinkSpec, PAGE_SOURCE } = require('../helpers/lifecycle-harness.js');
  const ROUTE = [
    ['a view', /savedqueries$/, 'POST', () => {}, OF_PROJECT], ['a declared view', /savedqueries$/, 'POST', declared, OF_PROJECT], ['a default view', /savedqueries\(/, 'PATCH'], ['a chart', /savedqueryvisualizations$/, 'POST'],
    ['a form', /systemforms$/, 'POST', () => {}, OF_PROJECT], ['a command', /appactions$/, 'POST'], ['the components of the app', /AddAppComponents$/, 'POST'], ['an alternate key', /Keys$/, 'POST'],
    ['a dashboard', /systemforms$/, 'POST', () => {}, /Kitchen Overview/],
  ];
  for (const [what, when, method, change = () => {}, body = /./] of ROUTE) {
    const sent = [];
    const answered = (req, text) => {
      if (req.method !== method || !when.test(new URL(req.url).pathname) || !body.test(text || '')) return null;
      sent.push(`${req.url} ${text}`);
      return sent.length <= 2 && sent[0] === sent[sent.length - 1] ? { ...NO_TABLE(PROJECT), status: 400 } : null;
    };
    const route = engineEntryOver(t, { org: makeOrg(), answer: answered });
    const spec = kitchenSinkSpec();
    change(spec);
    const folder = appFolder(spec);
    fs.writeFileSync(path.join(folder.appDir, 'KitchenPage.tsx'), PAGE_SOURCE);
    const own = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => own(fn, ms >= 900 && ms <= 11000 ? 0 : ms, ...rest);
    let ended;
    try { ended = await route.main(spec, { argv: ['--publish', '--non-interactive'], folder }).result; } finally { globalThis.setTimeout = own; }
    if (what === 'a dashboard') {
      assert.match(ended.thrown.message, /^dashboards failed: The create for dashboard "Kitchen Overview" was refused \(HTTP 400\)/);
      assert.equal(sent.length, 1);
      continue;
    }
    assert.equal(ended.exitCode, 0, `${what}: ${ended.thrown && ended.thrown.message}`);
    assert.ok(sent.filter((one) => one === sent[0]).length >= 2, `${what}: sent again as it was`);
  }
});
