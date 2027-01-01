'use strict'; // @test area=features layer=root kind=behaviour
// The app's link to a persona's role is what makes the app appear for its people. The service answers the link with HTTP 204, whether the role
// had it or not (live-verified, on a published app and on a draft), so a refusal never proves that the link is there. The build takes a
// conflict (409, 412) or a duplicate key, which could be read as "already linked", as success only when it finds the link (engine/build/writer/security.js ensureAppAvailableToRole).
//
// The real vendored SDK over the stateful fake environment (helpers/direct-writer-route.js); the test answers the link itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute } = require('../helpers/direct-writer-route.js');
const { RETRY } = require('../../../../../../plugins/model-apps/engine/transport/retry-policy.js');
const { isTransientHalt } = require('../../../../../../plugins/model-apps/engine/build/build-halts.js');

const ROLE = 'Ticket Reader';
const SPEC = {
  solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
  app: { name: 'GA App', description: 'd' },
  entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'new_ticketname', displayName: 'Name' } }],
  personas: [{ persona: ROLE, jobs: [{ name: 'Read', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
};
const PHASES = ['solution', 'data-model', 'app-shell', 'security'];
const isLink = (req) => req.method === 'POST' && /\/appmoduleroles_association\/\$ref$/.test(req.url);
const isCheck = (req) => req.method === 'GET' && /RetrieveUnpublishedMultiple\(\)\?.*appmoduleroles_association\/any/.test(decodeURIComponent(req.url));
const roleIdOf = (org) => (org.find('roles', (row) => row.name === ROLE)[0] || { roleid: 'not made yet' }).roleid;
const answer = (status, code, message) => ({ statusCode: status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message } }) });
const REFUSALS = [
  ['a conflict (409)', answer(409, '0x80060882', 'The resource was changed by another request.')],
  ['a failed precondition (412)', answer(412, '0x80060882', 'The version of the existing record does not match the RowVersion property provided.')],
  ['a duplicate key (412)', answer(412, '0x80040237', 'A record with matching key values already exists.')],
  ['a duplicate key (400)', answer(400, '0x80060891', 'A record with matching key values already exists.')],
];

// One build whose link is answered with `refusal`: made first when `linked`, as when another run of the build had made it. `check` answers the read for the link.
async function build({ refusal, linked = false, check } = {}) {
  const seen = { links: 0, checks: 0 };
  const r = directWriterRoute({ transport: (request) => async (req) => {
    if (isCheck(req)) { seen.checks += 1; return check || request(req); }
    // The app's create links a role of its own (System Customizer): only the persona's is asked about here.
    if (!isLink(req) || !String(req.body).includes(roleIdOf(r.org))) return request(req);
    seen.links += 1;
    if (!refusal || linked) { const made = await request(req); return refusal || made; }
    return refusal;
  } });
  const run = await r.apply(SPEC, { phases: PHASES, emit: () => {}, warn: () => {} });
  const appId = r.org.find('appmodules', () => true)[0].appmoduleid;
  const roles = JSON.parse((await r.org.request({ method: 'GET', url: `${r.org.origin}/api/data/v9.0/appmodules(${appId})/appmoduleroles_association?$select=name`, headers: {} })).body).value.map((row) => row.name);
  return { ...seen, run, has: roles.includes(ROLE) };
}
const words = (run) => String(run.error && run.error.message);

for (const [what, refusal] of REFUSALS) {
  test(`${what} on the app's link, with no link there: the build stops, says for which role the link could not be confirmed, and is not run again by itself`, async () => {
    const b = await build({ refusal });
    assert.equal(b.has, false, 'the role is not linked (control)');
    assert.equal(b.run.result, undefined, 'the build does not say it is done');
    assert.match(words(b.run), /whether the role 'Ticket Reader' has the app could not be confirmed: the service refused the link \(.+\), and the link was not found\. .*Run the build again/);
    assert.deepEqual([b.run.error.code, b.run.error.retry], ['app-role-link-unproved', RETRY.NEVER]);
    assert.deepEqual([b.links, b.checks], [1, 1], 'sent once, looked for once');
  });

  test(`${what} on the app's link, with the link there: it is found, and the build goes on`, async () => {
    const b = await build({ refusal, linked: true });
    assert.equal(b.run.result && b.run.result.ok, true, words(b.run));
    assert.deepEqual([b.has, b.links, b.checks], [true, 1, 1]);
  });
}

for (const [what, check, again] of [
  ['is refused (403): it is not run again by itself', answer(403, '0x80040220', 'Principal user is missing prvReadAppModule privilege.'), false],
  ['meets a busy service (503): it may be run again', answer(503, '0x80072321', 'The service is unavailable.'), true],
]) {
  test(`a refused link is not taken as made when the read for it ${what}`, async () => {
    const b = await build({ refusal: REFUSALS[1][1], linked: true, check });
    assert.equal(b.run.result, undefined);
    assert.match(words(b.run), /whether the role 'Ticket Reader' has the app could not be confirmed: the service refused the link \(.+\), and the link could not be looked for \(.+\)/);
    assert.deepEqual([b.run.error.code, isTransientHalt(b.run.error)], ['app-role-link-unproved', again]);
  });
}

test('a refused link, and an account that is shown none of the apps: the build stops though the link is there', async () => {
  const b = await build({ refusal: REFUSALS[1][1], linked: true, check: { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' } });
  assert.equal(b.has, true, 'the role is linked (control)');
  assert.match(words(b.run), /could not be confirmed: .*the link was not found/);
  assert.equal(b.run.error.retry, RETRY.NEVER);
});

test('a link the service takes, new or there before, is not looked for', async () => {
  const b = await build();
  assert.equal(b.run.result && b.run.result.ok, true, words(b.run));
  assert.deepEqual([b.has, b.links, b.checks], [true, 1, 0]);
});
