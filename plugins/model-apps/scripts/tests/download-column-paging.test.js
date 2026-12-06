'use strict'; // @test area=download layer=entry kind=behaviour
// A download reads each table's typed-column options from one projection per column type
// (`GET /EntityDefinitions(LogicalName='<table>')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=...`). The
// service pages a projection like any collection: a table with many columns of one type answers some of their rows on a later page
// behind `@odata.nextLink`. Reading the first page alone dropped those columns' options, each with an "its row was missing" warning.
// Here the real command line downloads the `small` app (helpers/memory-budget.js) from the repository's fake Dataverse twice: once as
// the fake answers, and once with the text-column projection answered as two pages — the same download, one GET more.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('./helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
const { makeTempDir } = require('./helpers/temp-dirs.js');

const PROJECTION = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=[^&]*$/;
const NEXT = '&$skiptoken=page2';

test('a download reads every page of a typed-column projection: a column on the second page keeps its options', { timeout: 240000 }, async () => {
  const split = { first: 0, second: 0 };
  // The projection answered as two pages: the first holds the first row and links to the second, which holds the rest.
  const splitProjection = async (request, org) => {
    if (request.method !== 'GET') return undefined;
    const second = request.url.endsWith(NEXT);
    if (!second && !PROJECTION.test(request.url)) return undefined;
    const whole = await org.request(second ? { ...request, url: request.url.slice(0, -NEXT.length) } : request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || body.value.length < 2) return whole;
    split[second ? 'second' : 'first'] += 1;
    const value = second ? body.value.slice(1) : body.value.slice(0, 1);
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: second ? { value } : { value, '@odata.nextLink': `${request.url}${NEXT}` } };
  };
  const root = makeTempDir('download-column-paging-');
  const [control, paged] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, answer: splitProjection }),
  ]);
  assert.equal(control.status, 0, control.stderr);
  assert.ok(split.first >= 1 && split.second === split.first, `the projection was answered as two pages (${JSON.stringify(split)})`);
  // Each run builds its own fake, which mints its own record ids: compared with the ids masked.
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>');
  assert.deepEqual(
    { status: paged.status, stdout: paged.stdout, stderr: paged.stderr, requests: paged.requests, writes: paged.writes, spec: specOf(paged.run) },
    { status: control.status, stdout: control.stdout, stderr: control.stderr, requests: control.requests + split.second, writes: control.writes, spec: specOf(control.run) },
    'the same download, with one GET more for each second page',
  );
});
