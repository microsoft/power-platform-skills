'use strict'; // @test area=build layer=root kind=behaviour
// A publish that SQL ended as a deadlock victim (HTTP 500, 0x80044150, "... Sql Number: 1205") is sent again before the build does anything else about it
// (engine/transport/http-client.js DEADLOCK_WAITS_MS), and nothing the build says afterwards claims that nothing was published: one such publish was measured to
// have put a form live. Builds over the real SDK, the plugin's own client and the stateful fake of helpers/publish-once-env.js, faulted at its socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES, DEADLOCK, SWALLOWED, NOT_SWALLOWED, assertOwedStop } = require('../helpers/publish-once-env.js');

const NEW_APP = ORDER.plainTables + 1; // the publish of the app the build has just made, by the SDK's create
const made = (env) => env.wire.filter((r) => r.method === 'POST' && /^\/appmodules$/.test(r.where)).length;
const appDeletes = (env) => env.wire.filter((r) => r.method === 'DELETE' ? /^\/appmodules\(/.test(r.where) : /\$batch$/.test(r.where)).length;

async function faulted(at, every, answer = DEADLOCK) {
  const clientWaits = [];
  const env = environment({ observer: { clientDeps: { sleep: async (ms) => { clientWaits.push(ms); } } } });
  const mark = env.arm({ at, every, answer: async () => answer() });
  const before = appDeletes(env);
  const run = await build(env);
  const sent = publishesSince(env, mark);
  assert.match(scopes(sent[at].xml), at === NEW_APP ? SHAPES.sdkApp : /./);
  return { run, sent, clientWaits, made: made(env), deleted: appDeletes(env) - before };
}

test('a new app whose publish loses a deadlock is published again: the app is not deleted and made again', async () => {
  const healthy = environment();
  const mark = healthy.arm();
  assert.equal((await build(healthy)).halt, null);
  const t = await faulted(NEW_APP, false);
  assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
  assert.deepEqual([t.clientWaits, t.made], [[3000], 1]);
  assert.deepEqual(t.run.waits, [], 'the build ran no phase again');
  assert.equal(t.deleted, appDeletes(healthy), 'nothing was taken away that a healthy build keeps');
  assert.equal(t.sent.length, publishesSince(healthy, mark).length + 1, 'one publish more than a healthy build');
});

test('a new app whose publish loses every deadlock is removed and made again, as before, once the four sends are used up', async () => {
  const t = await faulted(NEW_APP, true);
  assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
  assert.deepEqual([sendsInARow(t.sent, NEW_APP), t.clientWaits, t.made], [4, [3000, 6000, 12000], 2]);
});

test('what is said after the last deadlock does not claim that nothing was published', async () => {
  const warned = [];
  const env = environment({ observer: { clientDeps: { sleep: async () => {} } } });
  env.arm({ at: ORDER.sdkApp, every: true, answer: async () => DEADLOCK() });
  const run = await build(env);
  assert.equal(run.halt, null, run.halt && run.halt.message);
  const said = run.out.warnings.filter((line) => /publish .*FAILED/.test(line));
  assert.ok(said.length, run.out.warnings.join('\n'));
  for (const line of said) {
    assert.match(line, /SAVED and whether it was published is not confirmed/);
    assert.doesNotMatch(line, /still serves|did not put it live|before anything of it was applied/);
  }
});

test('a publish that lost a deadlock stays one that may have published, also when a later send of it was refused outright', async () => {
  const P = '../../../../../../plugins/model-apps/';
  const { createAzHttpClient } = require(`${P}scripts/host/sdk-http-client.js`);
  const { GOVERNED_ANSWER } = require(`${P}engine/transport/send-hooks.js`);
  const { rule, deadlocked, provedUnapplied, PUBLISH_RESPONSE } = require(`${P}engine/transport/governed-answer.js`);
  const { publishedCopy } = require(`${P}engine/transport/retry-policy.js`);
  const refused = { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"No access."}}' };
  const publish = async (answers, options) => {
    const http = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'TOK', request: async () => answers.shift(), sleep: async () => {} });
    const answer = await http.post('https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', { ParameterXml: '<importexportxml/>' }, options);
    return Object.assign(new Error('the publish failed'), { [PUBLISH_RESPONSE]: answer });
  };
  for (const [route, options] of [['governed', { [GOVERNED_ANSWER]: rule }], ['not governed', undefined]]) {
    const clean = await publish([refused], options);
    assert.deepEqual([deadlocked(clean), publishedCopy(clean, true)], [false, 'but this publish did not put it live'], route);
    for (const answers of [[DEADLOCK(), refused], [DEADLOCK(), DEADLOCK(), DEADLOCK(), DEADLOCK()], [SWALLOWED(), refused], [DEADLOCK(), SWALLOWED(), DEADLOCK(), SWALLOWED()]]) {
      const failure = await publish(answers, options);
      assert.equal(deadlocked(failure), true, route);
      assert.equal(provedUnapplied(failure), true, `${route}: it may be sent again`);
      assert.match(publishedCopy(failure, true), /^and whether it was published is not confirmed/, route);
    }
  }
});

test('a swallowed deadlock on a publish is the same deadlock: the build publishes again, and once the four sends are used up it stops with its new app kept', async () => {
  for (const at of [NEW_APP, ORDER.envelope]) {
    const once = await faulted(at, false, SWALLOWED);
    assert.equal(once.run.halt, null, once.run.halt && once.run.halt.message);
    // The pinned app's publish, which follows the new app's own, names the same app, so it stands beside it in a healthy build too.
    assert.deepEqual([sendsInARow(once.sent, at), once.clientWaits, once.run.waits, once.made], [at === NEW_APP ? 3 : 2, [3000], [], 1]);
  }
  const always = await faulted(NEW_APP, true, SWALLOWED);
  assert.deepEqual([sendsInARow(always.sent, NEW_APP), always.clientWaits, always.made], [4, [3000, 6000, 12000], 1]);
  assert.match(always.run.halt.message, /it was saved, and its publish failed, and whether it was published is not confirmed .*\. This run does not publish it again\. .*run the same command again: it finishes the app this build created/);
});

test('that code without those words stays an unknown outcome, and nothing but a publish is sent again for the words', async () => {
  const env = environment({ observer: { clientDeps: { sleep: async () => {} } } });
  const mark = env.arm({ at: ORDER.envelope, every: true, answer: async () => NOT_SWALLOWED() });
  assertOwedStop(await build(env), env, mark, 'envelope');

  const P = '../../../../../../plugins/model-apps/';
  const { createAzHttpClient } = require(`${P}scripts/host/sdk-http-client.js`);
  const { judgeFailure, RETRY, retryPolicyFor } = require(`${P}engine/transport/retry-policy.js`);
  let sends = 0;
  const http = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'TOK', request: async () => { sends += 1; return SWALLOWED(); }, sleep: async () => {} });
  const url = 'https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries';
  const answer = await http.post(url, { name: 'Open items' });
  assert.equal(sends, 1, 'a create is not sent again');
  const failure = Object.assign(new Error(`HTTP 500 from ${url}: ${answer.body.error.message}`), { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 500, url, cause: answer.body });
  assert.notEqual(judgeFailure(failure).transient, true, 'and no phase runs again for it');
  assert.equal(retryPolicyFor(failure), RETRY.NEVER);
  sends = 0;
  await http.delete('https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(11111111-1111-1111-1111-111111111111)');
  assert.equal(sends, 1, 'nor is a delete');
});
