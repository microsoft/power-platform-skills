'use strict'; // @test area=download layer=entry kind=behaviour
// A download reads each table's typed-column options from one projection per column type
// (`GET /EntityDefinitions(LogicalName='<table>')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=...`). The
// service pages a projection like any collection: a table with many columns of one type answers some of their rows on a later page
// behind `@odata.nextLink`. Reading the first page alone dropped those columns' options, each with an "its row was missing" warning.
// Here the real command line downloads the `small` app (helpers/memory-budget.js) from the repository's fake Dataverse twice: once as
// the fake answers, and once with chosen collections answered as two pages — the same download, one GET more for each second page.
// The download's other collections it reads with a single GET of its own are read to their end the same way (the second test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('./helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
const { makeTempDir } = require('./helpers/temp-dirs.js');

const NEXT = '&$skiptoken=page2';
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

// Downloads the `small` app twice — as the fake answers, and with each collection read whose URL a pattern matches answered as two
// pages — and answers both runs and how many reads of each pattern were split (a read of fewer than two rows is answered whole).
async function controlAndPaged(patterns) {
  const split = Object.fromEntries(Object.keys(patterns).map((name) => [name, 0]));
  let seconds = 0;
  const splitting = async (request, org) => {
    if (request.method !== 'GET') return undefined;
    const second = request.url.endsWith(NEXT);
    const name = second ? null : Object.keys(patterns).find((n) => patterns[n].test(request.url));
    if (!second && !name) return undefined;
    const whole = await org.request(second ? { ...request, url: request.url.slice(0, -NEXT.length) } : request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || body.value.length < 2) return whole;
    if (second) seconds += 1; else split[name] += 1;
    const value = second ? body.value.slice(1) : body.value.slice(0, 1);
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: second ? { value } : { value, '@odata.nextLink': `${request.url}${NEXT}` } };
  };
  const root = makeTempDir('download-collection-paging-');
  const [control, paged] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, answer: splitting }),
  ]);
  assert.equal(control.status, 0, control.stderr);
  assert.equal(seconds, Object.values(split).reduce((a, b) => a + b, 0), 'every first page that linked on had its second page read');
  // Each run builds its own fake, which mints its own record ids: compared with the ids masked.
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(ID, '<id>');
  assert.deepEqual(
    { status: paged.status, stdout: paged.stdout, stderr: paged.stderr, requests: paged.requests, writes: paged.writes, spec: specOf(paged.run) },
    { status: control.status, stdout: control.stdout, stderr: control.stderr, requests: control.requests + seconds, writes: control.writes, spec: specOf(control.run) },
    'the same download, with one GET more for each second page',
  );
  return split;
}

test('a download reads every page of a typed-column projection: a column on the second page keeps its options', { timeout: 240000 }, async () => {
  const split = await controlAndPaged({ text: /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=[^&]*$/ });
  assert.ok(split.text >= 1, `the projection was answered as two pages (${JSON.stringify(split)})`);
});

test('a download reads every page of the other collections it reads with a GET of its own', { timeout: 240000 }, async () => {
  const split = await controlAndPaged({ columns: /\/Attributes\?\$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName$/ });
  assert.ok(split.columns >= 1, `the column collection was answered as two pages (${JSON.stringify(split)})`);
});