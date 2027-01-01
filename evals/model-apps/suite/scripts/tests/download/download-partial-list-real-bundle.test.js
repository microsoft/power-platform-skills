'use strict'; // @test area=download layer=root kind=behaviour
// A list a download reads of a table's columns is paged like any collection (engine/managed/later-pages.js). When page one holds every
// row and the link to page two is refused (403), the download writes exactly the files a healthy one writes — every row it needs was
// read — so the maker is told only that the list could not be read in full, and that only a column on a page not read may lack what
// the list carries. The warnings for a read that failed outright ("every Choice column rebuilds as Text", "File columns without their
// size", "column labels in ONE language") are not printed: they are not true here.
// Over the real vendored SDK, the plugin's own HTTP client and the stateful fake Dataverse of the lifecycle matrix
// (helpers/fake-lifecycle-org.js, helpers/lifecycle-harness.js): one build, then a healthy download and one download per list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, appUniqueName } = require('../helpers/lifecycle-harness.js');

const spec = {
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: 'ContosoAssets', displayName: 'Contoso Assets', publisherPrefix: 'contoso', description: 'Assets.' },
  app: { name: 'Asset Register', description: 'The assets the company owns.' },
  entities: [{
    schemaName: 'contoso_asset', displayName: 'Asset', pluralName: 'Assets', description: 'A thing the company owns.',
    primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [
      { schemaName: 'contoso_serial', displayName: 'Serial', type: 'Text' },
      { schemaName: 'contoso_stage', displayName: 'Stage', type: 'Choice', options: ['New', 'In use'] },
      { schemaName: 'contoso_contract', displayName: 'Contract', type: 'File', maxSizeKb: 2048 },
      { schemaName: 'contoso_photo', displayName: 'Photo', type: 'Image', maxSizeKb: 4096 },
    ],
  }],
  appShell: { areas: [{ label: 'Assets', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_asset', title: 'Assets' }] }] }] },
};
const APP = appUniqueName(spec);
const NEXT = '&$skiptoken=page2';
const json = { 'content-type': 'application/json; odata.metadata=minimal' };

// The download's own reads of each list, by decoded path and query: the SDK reads some of the same casts with a select of its own.
const TABLE = "/EntityDefinitions(LogicalName='contoso_asset')/Attributes";
const LISTS = {
  columns: (where) => where.endsWith(`${TABLE}?$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName`),
  choices: (where) => where.includes(`${TABLE}/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?`) && where.includes('IsGlobal'),
  File: (where) => where.includes(`${TABLE}/Microsoft.Dynamics.CRM.FileAttributeMetadata?`),
  Image: (where) => where.includes(`${TABLE}/Microsoft.Dynamics.CRM.ImageAttributeMetadata?`),
};

let walkP;
const walk = () => walkP || (walkP = (async () => {
  const org = createLifecycleOrg();
  // `split` names the list whose page one links to a page two, which is refused: every row stays on page one.
  const env = { split: null, linked: 0 };
  const request = async (req) => {
    const where = decodeURIComponent(req.url);
    if (req.method === 'GET' && env.split && where.endsWith(NEXT)) {
      return { statusCode: 403, headers: json, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing a privilege.' } }) };
    }
    const res = await org.request(req);
    if (req.method !== 'GET' || !env.split || !LISTS[env.split](where) || res.statusCode !== 200) return res;
    env.linked += 1;
    return { ...res, body: JSON.stringify({ ...JSON.parse(res.body), '@odata.nextLink': `${req.url}${NEXT}` }) };
  };
  env.root = makeTempDir('download-partial-list-');
  env.harness = createLifecycleHarness({ ...org, request }, env.root);
  const build = await env.harness.measure(() => env.harness.build(spec));
  if (build.error) throw build.error;
  assert.equal(build.value.result.ok, true, JSON.stringify(build.value.result.errors));
  return env;
})());

// Every file a download wrote, by its path under the folder.
function filesOf(dir) {
  const out = {};
  const visit = (sub) => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = path.join(sub, entry.name);
      if (entry.isDirectory()) visit(rel); else out[rel.split(path.sep).join('/')] = fs.readFileSync(path.join(dir, rel), 'utf8');
    }
  };
  visit('');
  return out;
}

// One download of the built environment, page one of `list` linking on to a refused page two (none for the healthy one).
async function downloadWith(name, list) {
  const env = await walk();
  env.split = list;
  env.linked = 0;
  try {
    const step = await env.harness.measure(() => env.harness.download(APP, path.join(env.root, name)));
    if (step.error) throw step.error;
    assert.deepEqual(step.unexpected, [], `every request the download ${name} sent is one the fake models`);
    assert.equal(step.value.emitted.ok, true, JSON.stringify(step.value.emitted));
    return { ...step.value, linked: env.linked, files: filesOf(step.value.dir), warnings: step.value.stderr.split('\n').filter((l) => /^WARNING:/.test(l)) };
  } finally {
    env.split = null;
  }
}

const LACKS = {
  columns: ['column list', "its labels and description fall back to ONE language, and the flags and type name that tell a lookup's synthetic '<lookup>name' column or a column of a type the App Spec cannot express from the rest were not read for it"],
  choices: ['Choice/MultiChoice option-set list', 'it is captured WITHOUT its type or options, and is named in the warning for columns captured without a type'],
  File: ['File column list', 'it is captured without its maximum size, and is named in the warning for File/Image columns that came back incomplete'],
  Image: ['Image column list', 'it is captured without its maximum size or primary-image flag, and is named in the warning for File/Image columns that came back incomplete'],
};
const READ_IN_PART = (list, reason) => `WARNING: the ${LACKS[list][0]} could not be read in full for 1 table(s) (contoso_asset (${reason}: HTTP 403: Principal user is missing a privilege.)). Every row that was read is kept with what it carries; only a column whose row was on a page not read may lack it — ${LACKS[list][1]}. Re-run the download to read the whole list before a cross-environment rebuild.`;
const REASONS = { columns: 'the column rows', choices: 'the choice column rows', File: 'the file and image column rows', Image: 'the file and image column rows' };

test('a list read in part, every row on page one: the same files as a healthy download, and a warning that says only that', { timeout: 120000 }, async () => {
  const healthy = await downloadWith('healthy', null);
  assert.equal(healthy.linked, 0);
  const asset = healthy.spec.entities[0].columns.map((c) => `${c.schemaName} ${c.type}`).sort();
  assert.deepEqual(asset, ['contoso_contract File', 'contoso_photo Image', 'contoso_serial Text', 'contoso_stage Choice'], 'precondition: each list has a row to read');
  for (const list of Object.keys(LISTS)) {
    const run = await downloadWith(`partial-${list}`, list);
    assert.equal(run.linked, 1, `${list}: page one of the list linked on once`);
    assert.deepEqual(run.files, healthy.files, `${list}: every file is the healthy download's, byte for byte`);
    assert.deepEqual(run.warnings, [...healthy.warnings, READ_IN_PART(list, REASONS[list])], list);
  }
});
