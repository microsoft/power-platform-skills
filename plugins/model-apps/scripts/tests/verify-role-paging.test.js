'use strict'; // @test area=cli layer=entry kind=behaviour
// A verify proves each persona's role is associated with the app from the app's association rows
// (`GET /appmodules(<id>)/appmoduleroles_association?$select=roleid`). The service pages that list: an app with many roles, or a
// small page size, answers some of its roles on a later page behind `@odata.nextLink`. Reading the first page alone reported such a
// role "not associated" and failed the verify (exit 1) although the app has it. Here the real command line verifies the `persona`
// spec (helpers/memory-budget.js) against the repository's fake Dataverse twice: once as the fake answers, and once with the
// association answered as two pages, the role on the second — the same verify, one GET more.
const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('./helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook.
require('./helpers/temp-dirs.js');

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
