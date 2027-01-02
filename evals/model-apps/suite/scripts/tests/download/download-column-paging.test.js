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
const { measure } = require('../helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
const { makeTempDir } = require('../helpers/temp-dirs.js');

const NEXT = '&$skiptoken=page2';
// The one read that takes the place of the pages after the first in the download's own typed-column read: its authored columns, by name
// (engine/managed/later-pages.js SHORTENED). The fake answers it as the service does.
const NAMED = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat&\$filter=[^&]*$/;
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

// Downloads the `small` app twice — as the fake answers, and with each collection read whose URL a pattern matches answered as two
// pages — and answers both runs and how many reads of each pattern were split (a read of fewer than two rows is answered whole).
async function controlAndPaged(patterns) {
  const split = Object.fromEntries(Object.keys(patterns).map((name) => [name, 0]));
  let seconds = 0;
  let named = 0;
  const splitting = async (request, org) => {
    if (request.method !== 'GET') return undefined;
    if (NAMED.test(request.url)) { seconds += 1; named += 1; return undefined; }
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
  assert.equal(seconds, Object.values(split).reduce((a, b) => a + b, 0), 'every first page that linked on had its second page, or the columns it is read for, read');
  // Each run builds its own fake, which mints its own record ids: compared with the ids masked.
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(ID, '<id>');
  assert.deepEqual(
    { status: paged.status, stdout: paged.stdout, stderr: paged.stderr, requests: paged.requests, writes: paged.writes, spec: specOf(paged.run) },
    { status: control.status, stdout: control.stdout, stderr: control.stderr, requests: control.requests + seconds, writes: control.writes, spec: specOf(control.run) },
    'the same download, with one GET more for each second page',
  );
  return { ...split, named };
}

test('a download reads every page of a typed-column projection: a column on the second page keeps its options', { timeout: 240000 }, async () => {
  const split = await controlAndPaged({ text: /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=[^&]*$/ });
  assert.ok(split.text >= 1, `the projection was answered as two pages (${JSON.stringify(split)})`);
  assert.ok(split.named >= 1 && split.named < split.text, `the download's own read asked for its columns by name, the SDK's paged (${JSON.stringify(split)})`);
});

test('a download reads every page of the other collections it reads with a GET of its own', { timeout: 240000 }, async () => {
  const split = await controlAndPaged({ columns: /\/Attributes\?\$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName$/ });
  assert.ok(split.columns >= 1, `the column collection was answered as two pages (${JSON.stringify(split)})`);
});

// Every typed column's row is on page one, and its link to a later page cannot be followed or read: the spec is the one a download
// that read page one alone writes — every option kept — the download still succeeds, and a WARNING says the list was read short. A
// link back to page one is caught before it is sent (sent, the read-only session would refuse it and fail the download). A link that is
// followed is followed after the columns were asked for by name and that was refused too: two requests.
test('a download whose typed-column projection has a later page it cannot read keeps every option page one had', { timeout: 240000 }, async () => {
  // The download's own typed-column read (download-column-options.js), by its select: the SDK reads the same cast with a pager of
  // its own, which this does not test.
  const TEXT = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat$/;
  const json = { 'content-type': 'application/json' };
  const cases = {
    'outside the Web API root': { link: (url) => `${url.slice(0, url.indexOf('/api/data/'))}/api/other/x?$skiptoken=1`, follows: 0, reason: /outside the Web API root/ },
    'page one links to itself': { link: (url) => url, follows: 0, reason: /repeated @odata\.nextLink/ },
    'page two links to itself': { link: (url) => `${url}${NEXT}`, later: (request) => ({ statusCode: 200, headers: json, body: { value: [], '@odata.nextLink': request.url.replace(/%27/g, "'") } }), follows: 2, reason: /repeated @odata\.nextLink/ },
    403: { link: (url) => `${url}${NEXT}`, later: () => ({ statusCode: 403, headers: json, body: { error: { code: '0x80040220', message: 'denied' } } }), follows: 2, reason: /HTTP 403: denied/ },
    // In the collection, but with a query option the read-only session does not send: checked before it is handed over, not sent
    // (handed over, the session refuses it as a fault and fails the download).
    'a query option the session does not send': { link: (url) => `${url}&$count=true${NEXT}`, later: () => ({ statusCode: 200, headers: json, body: { value: [] } }), follows: 0, reason: /not a read this session sends/ },
  };
  const linking = (kind) => async (request, org) => {
    const { link, later } = kind;
    if (request.method !== 'GET') return undefined;
    if (request.url.endsWith(NEXT) || NAMED.test(request.url)) return later(request);
    if (!TEXT.test(request.url)) return undefined;
    const whole = await org.request(request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    kind.linked = (kind.linked || 0) + 1;
    return { statusCode: 200, headers: json, body: { ...body, '@odata.nextLink': link(request.url) } };
  };
  const root = makeTempDir('download-collection-paging-short-');
  const names = Object.keys(cases);
  const [control, ...runs] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    ...names.map((name) => measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, answer: linking(cases[name]) })),
  ]);
  assert.equal(control.status, 0, control.stderr);
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(ID, '<id>');
  names.forEach((name, i) => {
    const run = runs[i];
    assert.ok(cases[name].linked >= 1, `${name}: the text projection answered a link`);
    assert.deepEqual(
      { status: run.status, stdout: run.stdout, requests: run.requests, writes: run.writes, spec: specOf(run.run) },
      { status: 0, stdout: control.stdout, requests: control.requests + cases[name].follows * cases[name].linked, writes: control.writes, spec: specOf(control.run) },
      name,
    );
    const added = run.stderr.split('\n').filter((line) => !control.stderr.split('\n').includes(line));
    assert.ok(added.length >= 1 && added.every((line) => /WARNING/.test(line) && /Text: the column rows:/.test(line) && cases[name].reason.test(line)), `${name}: ${JSON.stringify(added)}`);
  });
});

// The read by name is a shorter way and never the last word: whatever is wrong with its answer, the download goes back to the link page one
// gave and reads on, and its files and its output are those of a download whose list was one page. (Every kind of wrong answer:
// download-schema-metadata.test.js.)
test('a download whose columns, asked for by name, are refused or not answered whole reads the pages instead and loses nothing', { timeout: 240000 }, async () => {
  const TEXT = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat$/;
  const json = { 'content-type': 'application/json' };
  const ok = (body) => ({ statusCode: 200, headers: json, body });
  const cases = {
    'refused with 400': () => ({ statusCode: 400, headers: json, body: { error: { code: '0x80060888', message: 'The filter is not supported.' } } }),
    'refused with 401': () => ({ statusCode: 401, headers: json, body: { error: { code: '0x80072560', message: 'Unauthorized' } } }),
    'nested too deep': () => ok(`{"value":${'['.repeat(1100)}${']'.repeat(1100)}}`),
    'one column missing': (body) => ok({ value: body.value.slice(1) }),
    'no body': () => ({ statusCode: 200, headers: {}, body: '' }),
    'a link of its own': (body, url) => ok({ ...body, '@odata.nextLink': `${url}&$skiptoken=2` }),
  };
  const counts = {};
  const answering = (name) => {
    const seen = counts[name] = { lists: 0, asked: 0, seconds: 0 };
    // Page one holds nothing the download keeps, so every option it writes came from the page after it.
    return async (request, org) => {
      if (request.method !== 'GET') return undefined;
      const parsed = async (url) => { const whole = await org.request({ ...request, url }); return typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body; };
      if (NAMED.test(request.url)) { seen.asked += 1; return cases[name](await parsed(request.url), request.url); }
      const list = request.url.endsWith(NEXT) ? request.url.slice(0, -NEXT.length) : request.url;
      if (!TEXT.test(list)) return undefined;
      if (list !== request.url) { seen.seconds += 1; return ok(await parsed(list)); }
      seen.lists += 1;
      return ok({ value: [], '@odata.nextLink': `${request.url}${NEXT}` });
    };
  };
  const root = makeTempDir('download-collection-fallback-');
  const names = Object.keys(cases);
  const [control, ...runs] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    ...names.map((name) => measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, answer: answering(name) })),
  ]);
  assert.equal(control.status, 0, control.stderr);
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(ID, '<id>');
  names.forEach((name, i) => {
    const { lists, asked, seconds } = counts[name];
    assert.ok(lists >= 1 && asked === lists && seconds === lists, `${name}: ${lists} lists, ${asked} asked by name, ${seconds} read on`);
    assert.deepEqual(
      { status: runs[i].status, stdout: runs[i].stdout, stderr: runs[i].stderr, requests: runs[i].requests, spec: specOf(runs[i].run) },
      { status: 0, stdout: control.stdout, stderr: control.stderr, requests: control.requests + 2 * lists, spec: specOf(control.run) },
      name,
    );
  });
});
test('a download whose typed-column list is 40 pages sends one request more than one whose list is a single page, and writes the same spec', { timeout: 240000 }, async () => {
  const OWN = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat(?:&\$skiptoken=(\d+))?$/;
  const lists = new Set();
  let pages = 0;
  // The authored rows are on the first page, and 39 pages of the platform's own columns follow.
  const long = async (request, org) => {
    const at = request.method === 'GET' ? OWN.exec(request.url) : null;
    if (!at) return undefined;
    pages += 1;
    const page = Number(at[1] || 1);
    const list = request.url.replace(/&\$skiptoken=\d+$/, '');
    lists.add(list);
    const whole = await org.request({ ...request, url: list });
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    const value = page === 1 ? body.value : [{ LogicalName: `contoso_platform${page}`, MaxLength: 1, FormatName: { Value: 'Text' }, AutoNumberFormat: null }];
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value, ...(page < 40 ? { '@odata.nextLink': `${list}&$skiptoken=${page + 1}` } : {}) } };
  };
  const root = makeTempDir('download-collection-long-');
  const [control, ran] = await Promise.all([
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true }),
    measure({ command: 'download', input: 'small', traceGc: false, root, keep: true, answer: long }),
  ]);
  assert.equal(control.status, 0, control.stderr);
  assert.ok(lists.size >= 1, 'the download read a typed-column list');
  assert.equal(pages, lists.size, 'only the first page of each list was asked for');
  const specOf = (run) => fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8').replace(ID, '<id>');
  assert.deepEqual(
    { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, requests: ran.requests, writes: ran.writes, spec: specOf(ran.run) },
    { status: 0, stdout: control.stdout, stderr: control.stderr, requests: control.requests + lists.size, writes: control.writes, spec: specOf(control.run) },
  );
});
