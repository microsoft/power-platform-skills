'use strict'; // @test area=build layer=entry kind=pin
// A next-page link the service hands back is followed as the raw Dataverse client followed it before the engine's request seam
// (engine/transport/dataverse-requests.js) sent through the SDK's request call: the same-origin check is the raw client's, and the
// link is sent as written, so Node puts on the wire what it put there before. Command level, over the route oracle's organisation:
// each run's requests, writes, request lines and ending are the ones recorded from the code before the seam
// (helpers/request-seam-commands.js). The wire level of the same links is pinned in engine/tests/dataverse-request-wire.test.js.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const org = require('../helpers/route-oracle-org.js');
const { specs } = require('../fixtures/route-oracle/build/scenarios.js');
const { buildRun, createRun, summary, expected, pageWith, rowsOf } = require('../helpers/request-seam-commands.js');

process.env.POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT = '1';

const SCRIPT = 'var Contoso = Contoso || {}; Contoso.version = 1;';
const declared = (name) => org.spec({ minimumPluginVersion: '2.21.0', webResources: [{ name, type: 'js', content: SCRIPT, reconcile: 'declared' }] });
const API = `${org.ENVIRONMENT}/api/data/v9.0`;
// The declared web resource's name lookup (engine/features/web-resources/web-resource-reconcile.js), its first page empty with a
// next-page link, and the page that link names empty too: the resource is new.
const pagedLookup = (link) => [
  { op: /^GET \/webresourceset\?.*name eq 'contoso_project\.js'/, answer: pageWith(link) },
  { op: /^GET \/webresourceset\?rv2=2$/, answer: pageWith() },
];

const withDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seam-continuations-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

for (const [name, link] of [
  ['build, a next-page link with the default port written out', `${org.ENVIRONMENT}:443/api/data/v9.0/webresourceset?rv2=2`],
  ['build, a next-page link with a fragment', `${API}/webresourceset?rv2=2#bookmark`],
  ['build, a next-page link ending in a space', `${API}/webresourceset?rv2=2 `],
]) {
  test(`${name}: followed, and the build goes on as it did`, () => withDir(async (dir) => {
    const run = await buildRun(dir, declared('contoso_project.js'), { inject: pagedLookup(link) });
    const got = summary(run.sent, { exit: run.exit }, dir);
    assert.ok(got.reads.includes(`GET ${API}/webresourceset?rv2=2`), 'the second page was read');
    assert.deepStrictEqual(got, expected(name, got));
  }));
}

// The unique-name lookup of an app create (engine/features/app/app-create.js sitemapsNamed) continues at a same-origin link
// outside the Web API root: followed, and the app is created. The page the app opens is made first by a build over the same
// organisation (the oracle's page-new spec).
test('apps.js create, the unique-name lookup continues outside the Web API root: followed, and the app is created as it was', () => withDir(async (dir) => {
  const shared = {};
  const seed = await buildRun(path.join(dir, 'seed'), specs.pageSpec(), { files: specs.PAGE_FILES, shared });
  assert.strictEqual(seed.exit, 0, seed.result.stderr);
  const pages = await rowsOf(shared, '/uxagentprojects?$select=uxagentprojectid');
  assert.strictEqual(pages.length, 1, 'the seed made one page');
  const page = pages[0].uxagentprojectid;
  const run = await createRun({ env: org.ENVIRONMENT, name: 'Review Paged', solution: 'ContosoOracleBuild', pageIds: [page], uniqueName: 'contoso_reviewpaged', publish: false }, {
    shared,
    inject: [
      { op: /^GET \/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?.*contoso_reviewpaged/, answer: pageWith(`${org.ENVIRONMENT}/continuations/modelapps-review`) },
      { op: /^GET https:\/\/contoso\.crm\.dynamics\.com\/continuations\/modelapps-review$/, answer: pageWith() },
    ],
  });
  const got = summary(run.sent, { exit: run.exit }, dir);
  assert.ok(got.reads.includes(`GET ${org.ENVIRONMENT}/continuations/modelapps-review`), 'the second page was read');
  assert.deepStrictEqual(got, expected('apps.js create, the unique-name lookup continues outside the Web API root', got));
}));
