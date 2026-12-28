'use strict'; // @test area=build layer=root kind=behaviour
// What one publish does to another of the same session. A publish whose answer left open whether it ran is never sent again, and a refusal of
// a LATER send of it proves nothing - but only of that publish: every publish has one verb and one URL, so the client tells them apart by
// what they publish. Each expectation of a publish that is not the one in doubt is what release 2.30.0 does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishSession, DONE, UNAVAILABLE, REFUSED } = require('./helpers/publish-session.js');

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

test('what a publish leaves in doubt is read from all of its targets, and one whose targets cannot be read stands for everything', () => {
  const { sendKeys } = require('../../../../../plugins/model-apps/engine/transport/send-hooks.js');
  const doubts = (first, second) => { const left = new Set(sendKeys('POST', 'u', first).leaves); return sendKeys('POST', 'u', second).meets.some((key) => left.has(key)); };
  const xml = (inner) => JSON.stringify({ ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const task = xml('<entities><entity>contoso_task</entity></entities>');
  const app = (id) => xml(`<appmodules><appmodule>${id}</appmodule></appmodules>`);
  assert.equal(doubts(task, app('0a')), false, 'a table and an app');
  assert.equal(doubts(app('{0A}'), app('0a')), true, 'one app, its id written two ways');
  assert.equal(doubts(xml('<entities><entity>0a</entity></entities>'), app('0a')), false, 'one name of two kinds');
  for (const everything of ['{}', 'not json', xml(''), xml('<entities><entity>contoso_task</entity><entity/></entities>'), xml('<entities><entity id="1">contoso_task</entity></entities>')]) {
    assert.equal(doubts(everything, task), true, `${everything} then a table`);
    assert.equal(doubts(task, everything), true, `a table then ${everything}`);
  }
  assert.deepEqual(sendKeys('POST', 'https://contoso.crm.dynamics.com/api/data/v9.0/accounts', null).meets, ['POST https://contoso.crm.dynamics.com/api/data/v9.0/accounts'], 'any other request is its verb and URL');
});
