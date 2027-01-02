'use strict'; // @test area=cli layer=entry kind=behaviour
// A verify proves each persona's role is associated with the app from the app's association rows
// (`GET /appmodules(<id>)/appmoduleroles_association?$select=roleid`). The service pages that list: an app with many roles, or a
// small page size, answers some of its roles on a later page behind `@odata.nextLink`. Reading the first page alone reported such a
// role "not associated" and failed the verify (exit 1) although the app has it. Here the real command line verifies the `persona`
// spec (helpers/memory-budget.js) against the repository's fake Dataverse twice: once as the fake answers, and once with the
// association answered as two pages, the role on the second — the same verify, one GET more.
const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('../helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
require('../helpers/temp-dirs.js');

const ASSOCIATION = /\/appmoduleroles_association\?\$select=roleid$/;
const NEXT = '&$skiptoken=page2';

test('verify reads every page of an app\'s role associations: a role on the second page is associated', { timeout: 240000 }, async () => {
  const split = { first: 0, second: 0 };
  // The association read answered as two pages: the first holds no role and links to the second, which holds what the fake answered.
  const splitAssociation = async (request, org) => {
    if (request.method !== 'GET') return undefined;
    if (ASSOCIATION.test(request.url)) {
      const whole = await org.request(request);
      const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
      if (whole.statusCode !== 200 || !body || !(body.value || []).length) return whole;
      split.first += 1;
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value: [], '@odata.nextLink': `${request.url}${NEXT}` } };
    }
    if (request.url.endsWith(NEXT)) {
      split.second += 1;
      return org.request({ ...request, url: request.url.slice(0, -NEXT.length) });
    }
    return undefined;
  };
  const [control, paged] = await Promise.all([
    measure({ command: 'verify', input: 'persona', traceGc: false }),
    measure({ command: 'verify', input: 'persona', traceGc: false, answer: splitAssociation }),
  ]);
  assert.equal(control.status, 0, control.stderr);
  assert.deepEqual(split, { first: 1, second: 1 }, 'the app\'s roles were read, and answered as two pages');
  assert.deepEqual(
    { status: paged.status, stdout: paged.stdout, stderr: paged.stderr, requests: paged.requests, writes: paged.writes },
    { status: control.status, stdout: control.stdout, stderr: control.stderr, requests: control.requests + 1, writes: 0 },
    'the same verify, with one GET more: the second page',
  );
});

// The app's roles are all on page one, and its link to a later page cannot be followed or read: the verify ends exactly as one that
// read page one alone (each role it needs was read). A link back to page one is caught before it is sent — sent, a read-only session
// refuses it as a link it did not issue and fails the run.
test('verify: a later page of the role associations that cannot be read keeps the roles page one had', { timeout: 240000 }, async () => {
  const cases = {
    'outside the Web API root': { link: (url) => `${url.slice(0, url.indexOf('/api/data/'))}/api/other/roles?$skiptoken=1`, follows: 0 },
    'page one links to itself': { link: (url) => url, follows: 0 },
    'page two links to itself': { link: (url) => `${url}${NEXT}`, later: (request) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value: [], '@odata.nextLink': request.url } }), follows: 1 },
    403: { link: (url) => `${url}${NEXT}`, later: () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'denied' } } }), follows: 1 },
    // In the collection, but with a query option a download's read-only session does not send. Verify reads through no such session, so
    // nothing refuses it: it is followed, and its answer read, as any other link in the collection.
    'a query option the download session does not send': { link: (url) => `${url}&$count=true${NEXT}`, later: () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value: [] } }), follows: 1 },
  };
  const linking = ({ link, later }) => async (request, org) => {
    if (request.method !== 'GET') return undefined;
    if (request.url.endsWith(NEXT)) return later(request);
    if (!ASSOCIATION.test(request.url)) return undefined;
    const whole = await org.request(request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { ...body, '@odata.nextLink': link(request.url) } };
  };
  const names = Object.keys(cases);
  const [control, ...runs] = await Promise.all([
    measure({ command: 'verify', input: 'persona', traceGc: false }),
    ...names.map((name) => measure({ command: 'verify', input: 'persona', traceGc: false, answer: linking(cases[name]) })),
  ]);
  assert.equal(control.status, 0, control.stderr);
  names.forEach((name, i) => assert.deepEqual(
    { status: runs[i].status, stdout: runs[i].stdout, stderr: runs[i].stderr, requests: runs[i].requests, writes: runs[i].writes },
    { status: 0, stdout: control.stdout, stderr: control.stderr, requests: control.requests + cases[name].follows, writes: 0 },
    name,
  ));
});
