'use strict'; // @test area=build layer=root kind=behaviour
// What one publish does to another of the same session. A publish whose answer left open whether it ran is never sent again, and a refusal of
// a LATER send of it proves nothing - but only of that publish: every publish has one verb and one URL, so the client tells them apart by
// what they publish. Each expectation of a publish that is not the one in doubt is what release 2.30.0 does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishSession, publishXml, GOVERNED, ORG, DONE, UNAVAILABLE, REFUSED } = require('../helpers/publish-session.js');

for (const how of ['governed', 'direct']) {
  test(`a 503 on one table's ${how} publish leaves another table's publish its sign-in refresh on a 401`, async () => {
    const s = publishSession({ answers: { contoso_project: [UNAVAILABLE], contoso_task: [REFUSED, DONE] } });
    assert.equal((await s[how]('contoso_project')).status, 503);
    assert.equal((await s[how]('contoso_task')).status, 204);
    assert.deepEqual(s.sent, ['contoso_project', 'contoso_task', 'contoso_task'], 'the publish in doubt is sent once; the refused one once more');
    assert.deepEqual(s.credentials.filter((c) => c === 'fresh'), ['fresh']);
  });
}

test('a governed publish that names a table left in doubt keeps the protection: alone, among others, in another case, or with everything', async () => {
  for (const [what, publish] of [
    ['the same table', (s) => s.governed('contoso_project')],
    ['an envelope that holds it', (s) => s.governed(['contoso_task', 'contoso_project'])],
    ['the same table in another case', (s) => s.governed('Contoso_Project')],
  ]) {
    const s = publishSession({ answers: { contoso_project: [UNAVAILABLE, REFUSED, DONE], 'contoso_task+contoso_project': [REFUSED, DONE], Contoso_Project: [REFUSED, DONE] } });
    await s.governed('contoso_project');
    assert.equal((await publish(s)).status, 401, what);
    assert.equal(s.sent.length, 2, `${what}: sent once, not after a refresh (${s.sent.join(', ')})`);
    assert.deepEqual(s.credentials.filter((c) => c === 'fresh'), [], what);
  }
});

// PublishAllXml publishes everything, whatever its body holds: a body that names a table does not make it that table's publish.
for (const action of ['PublishAllXml', 'Microsoft.Dynamics.CRM.PublishAllXml']) {
  test(`${action} with a body that names one table stands for everything: a table left in doubt doubts it, and it leaves every table in doubt`, async () => {
    const all = (s) => s.sdk[GOVERNED](() => s.sdk.dataverse.post(`/${action}`, publishXml('contoso_task')));
    const after = publishSession({ answers: { contoso_project: [UNAVAILABLE], contoso_task: [REFUSED, DONE] } });
    await after.governed('contoso_project');
    assert.equal((await all(after)).status, 401, 'the 401 proves nothing of the publish in doubt');
    assert.deepEqual(after.sent, ['contoso_project', 'contoso_task'], 'sent once, not again after a refresh');
    const before = publishSession({ answers: { contoso_task: [UNAVAILABLE], contoso_project: [REFUSED, DONE] } });
    assert.equal((await all(before)).status, 503);
    assert.equal((await before.governed('contoso_project')).status, 401);
    assert.deepEqual(before.sent, ['contoso_task', 'contoso_project']);
  });
}

test('what a publish leaves in doubt is read from all of its targets, and one whose targets cannot be read stands for everything', () => {
  const { sendKeys } = require('../../../../../../plugins/model-apps/engine/transport/send-hooks.js');
  const doubts = (first, second) => { const left = new Set(sendKeys('POST', 'u', first).leaves); return sendKeys('POST', 'u', second).meets.some((key) => left.has(key)); };
  const xml = (inner) => JSON.stringify({ ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const task = xml('<entities><entity>contoso_task</entity></entities>');
  const app = (id) => xml(`<appmodules><appmodule>${id}</appmodule></appmodules>`);
  assert.equal(doubts(task, app('0a')), false, 'a table and an app');
  assert.equal(doubts(app('{0A}'), app('0a')), true, 'one app, its id written two ways');
  assert.equal(doubts(xml('<entities><entity>0a</entity></entities>'), app('0a')), false, 'one name of two kinds');
  assert.equal(doubts(xml('<webresources><webresource>{0A}</webresource></webresources><sitemaps><sitemap>0b</sitemap></sitemaps>'), xml('<sitemaps><sitemap>0b</sitemap></sitemaps>')), true, 'one of several groups');
  for (const everything of [null, '{}', 'not json', xml('<entities><entity>contoso_&#116;ask</entity></entities>'), xml(''), xml('<entities><entity>contoso_task</entity><entity/></entities>'), xml('<notatarget>x</notatarget>'), xml('<entities><notatarget>x</notatarget></entities>'), xml('<entity>x</entity>'), xml('<entities><appmodule>0a</appmodule></entities>'), JSON.stringify({ ParameterXml: '<entities><entity>x</entity></entities>' }), xml('<entities><entity id="1">contoso_task</entity></entities>')]) {
    assert.equal(doubts(everything, task), true, `${everything} then a table`);
    assert.equal(doubts(task, everything), true, `a table then ${everything}`);
  }
  assert.deepEqual(sendKeys('POST', 'https://contoso.crm.dynamics.com/api/data/v9.0/accounts', undefined).meets, ['POST https://contoso.crm.dynamics.com/api/data/v9.0/accounts'], 'any other request is its verb and URL');
});

test('a publish of everything with no body, a name not written plainly and a transport that rejects each leave the table in doubt: a later 401 is not refreshed', async () => {
  const all = (s, body) => s.sdk.dataverse.httpClient.post(`${ORG}/api/data/v9.2/PublishAllXml`, body).catch((e) => e);
  for (const [what, answers, first] of [
    ['no body', { '(everything)': [UNAVAILABLE] }, (s) => all(s, undefined)],
    ['an empty body', { '(everything)': [UNAVAILABLE] }, (s) => all(s, {})],
    ['a name written as a reference', { 'contoso_&#116;ask': [UNAVAILABLE] }, (s) => s.governed('contoso_&#116;ask')],
    ['an element that names no target', { x: [UNAVAILABLE] }, (s) => s.sdk.dataverse.post('/PublishXml', { ParameterXml: '<importexportxml><notatarget><entity>x</entity></notatarget></importexportxml>' })],
    ['a rejected transport', { contoso_task: [() => { throw new Error('the socket failed'); }, REFUSED, DONE] }, (s) => s.governed('contoso_task').catch((e) => e)],
  ]) {
    const s = publishSession({ answers: { contoso_task: [REFUSED, DONE], ...answers } });
    await first(s);
    assert.equal((await s.governed('contoso_task')).status, 401, what);
    assert.equal(s.sent.length, 2, `${what}: ${s.sent.join(', ')}`);
    assert.deepEqual(s.credentials.filter((c) => c === 'fresh'), [], what);
  }
});

test('a request a gate refused before it was handed off leaves nothing in doubt: the next publish of that table is refreshed and sent again', async () => {
  const s = publishSession({ answers: { contoso_task: [() => { throw Object.assign(new Error('a request was not handed off'), { code: 'gate-scope-refused' }); }, REFUSED, DONE] } });
  await s.governed('contoso_task').catch((e) => e);
  assert.equal((await s.governed('contoso_task')).status, 204);
});

// What the build watches while its publish runs is that publish alone. `watched`: the ways the build makes one - the SDK's publish of an
// artifact with a recorder's tap (transport/retry-policy.js witnessPublish) and a raw one (the session's governed publish) - held at the
// service until the direct publish beside it has been answered.
const { PROTECTED } = require('../helpers/publish-session.js');
const { witnessPublish } = require('../../../../../../plugins/model-apps/engine/transport/retry-policy.js');
const VIEW = '11111111-1111-4111-8111-111111111111';
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
async function withView(sdk) {
  await sdk.initWorkspace();
  await sdk.createArtifact('view', { id: VIEW, name: 'Active Projects', entityLogicalName: 'contoso_project', columns: [{ name: 'contoso_name', width: 200 }] });
}
const WATCHED = {
  'an SDK publish': (s) => witnessPublish((tap) => s.sdk.publishArtifact('view', VIEW, undefined, tap)),
  'a raw publish': (s) => s.governed('contoso_project'),
};
for (const [label, publish] of Object.entries(WATCHED)) {
  test(`a direct publish made while ${label} is watched waits out a throttle that names no delay, as it does alone`, async () => {
    const alone = publishSession({ answers: { contoso_task: [PROTECTED(), DONE] } });
    assert.equal((await alone.direct('contoso_task')).status, 204);
    assert.deepEqual([alone.sent, alone.waits], [['contoso_task', 'contoso_task'], [1000]], 'alone: sent once more after the schedule\'s wait');

    const [seen, release] = [deferred(), deferred()];
    const s = publishSession({ answers: { contoso_project: [async () => { seen.resolve(); await release.promise; return DONE(); }], contoso_task: [PROTECTED(), DONE] } });
    await withView(s.sdk);
    const watched = publish(s);
    await seen.promise;
    const direct = await s.direct('contoso_task');
    release.resolve();
    assert.equal(direct.status, 204);
    assert.deepEqual([s.sent, s.waits], [['contoso_project', ...alone.sent], alone.waits]);
    const answered = await watched;
    assert.ok(answered.status === 204 || answered.value.publish.kind === 'submitted', 'the watched publish is answered');
  });

  test(`${label} stays watched while a direct publish runs beside it: a throttle that names no delay leaves it open, sent once`, async () => {
    const [seen, release] = [deferred(), deferred()];
    const s = publishSession({ answers: { contoso_task: [async () => { seen.resolve(); await release.promise; return DONE(); }], contoso_project: [PROTECTED(), DONE] } });
    await withView(s.sdk);
    const direct = s.direct('contoso_task');
    await seen.promise;
    const answered = await publish(s);
    release.resolve();
    await direct;
    assert.ok(answered.status === 429 || answered.value.publish.kind === 'failed');
    assert.deepEqual([s.sent, s.waits], [['contoso_task', 'contoso_project'], []]);
  });
}

test('a watched publish that waits before it is sent claims no other: a direct publish made meanwhile is its own, and the later one is still governed', async () => {
  const s = publishSession({ answers: { contoso_task: [PROTECTED(), DONE], contoso_project: [PROTECTED(), DONE] } });
  const go = deferred();
  const watched = s.sdk[GOVERNED](async (own) => { await go.promise; return own(() => s.sdk.dataverse.post('/PublishXml', publishXml('contoso_project'))); });
  assert.equal((await s.direct('contoso_task')).status, 204, 'as alone: waited out and sent once more');
  assert.deepEqual([s.sent, s.waits], [['contoso_task', 'contoso_task'], [1000]]);
  go.resolve();
  assert.equal((await watched).status, 429, 'a throttle that names no delay leaves the watched one open');
  assert.deepEqual([s.sent, s.waits], [['contoso_task', 'contoso_task', 'contoso_project'], [1000]]);
});

test('an options object handed to a watched publish is left as it was, frozen or not, and a direct publish that reuses it is sent as its own', async () => {
  for (const options of [{ headers: { Prefer: 'odata.continue-on-error' } }, Object.freeze({ headers: { Prefer: 'odata.continue-on-error' } })]) {
    const s = publishSession({ answers: { contoso_project: [PROTECTED()], contoso_task: [PROTECTED(), DONE] } });
    const before = Object.getOwnPropertyDescriptors(options);
    assert.equal((await s.governed('contoso_project', options)).status, 429);
    assert.deepEqual(Object.getOwnPropertyDescriptors(options), before);
    assert.deepEqual(Reflect.ownKeys(options), ['headers']);
    assert.equal((await s.direct('contoso_task', options)).status, 204);
    assert.deepEqual([s.sent, s.waits], [['contoso_project', 'contoso_task', 'contoso_task'], [1000]]);
  }
});

test('control: a healthy watched publish is the very request a direct one is', async () => {
  const s = publishSession();
  await withView(s.sdk);
  const requestsOf = async (publish) => { s.requests.splice(0); await publish(s); return s.requests.splice(0); };
  const sdkPublish = await requestsOf((x) => x.sdk.publishArtifact('view', VIEW));
  assert.equal(sdkPublish.length, 1);
  assert.deepEqual(await requestsOf(WATCHED['an SDK publish']), sdkPublish);
  assert.deepEqual(await requestsOf(WATCHED['a raw publish']), await requestsOf((x) => x.direct('contoso_project')));
  assert.deepEqual(s.waits, []);
});
