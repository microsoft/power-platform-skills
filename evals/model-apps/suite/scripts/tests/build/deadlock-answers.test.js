'use strict'; // @test area=build layer=root kind=behaviour
// A publish that SQL ended as a deadlock victim (HTTP 500, 0x80044150, "... Sql Number: 1205") is sent again before the build does anything else about it
// (engine/transport/http-client.js DEADLOCK_WAITS_MS), and nothing the build says afterwards claims that nothing was published: one such publish was measured to
// have put a form live. Builds over the real SDK, the plugin's own client and the stateful fake of helpers/publish-once-env.js, faulted at its socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES, DEADLOCK } = require('../helpers/publish-once-env.js');

const NEW_APP = ORDER.plainTables + 1; // the publish of the app the build has just made, by the SDK's create
const made = (env) => env.wire.filter((r) => r.method === 'POST' && /^\/appmodules$/.test(r.where)).length;
const appDeletes = (env) => env.wire.filter((r) => r.method === 'DELETE' ? /^\/appmodules\(/.test(r.where) : /\$batch$/.test(r.where)).length;

async function faulted(at, every) {
  const clientWaits = [];
  const env = environment({ observer: { clientDeps: { sleep: async (ms) => { clientWaits.push(ms); } } } });
  const mark = env.arm({ at, every, answer: async () => DEADLOCK() });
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

test('what is said after the last deadlock does not claim that the old copy is still served, or that nothing was published', async () => {
  const warned = [];
  const env = environment({ observer: { clientDeps: { sleep: async () => {} } } });
  env.arm({ at: ORDER.sdkApp, every: true, answer: async () => DEADLOCK() });
  const run = await build(env);
  assert.equal(run.halt, null, run.halt && run.halt.message);
  const said = run.out.warnings.filter((line) => /publish .*FAILED/.test(line));
  assert.ok(said.length, run.out.warnings.join('\n'));
  for (const line of said) {
    assert.match(line, /SAVED and whether it was published is not confirmed/);
    assert.doesNotMatch(line, /still serves|before anything of it was applied/);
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
    assert.deepEqual([deadlocked(clean), publishedCopy(clean, true)], [false, 'but the runtime still serves the previously published copy'], route);
    for (const answers of [[DEADLOCK(), refused], [DEADLOCK(), DEADLOCK(), DEADLOCK(), DEADLOCK()]]) {
      const failure = await publish(answers, options);
      assert.equal(deadlocked(failure), true, route);
      assert.equal(provedUnapplied(failure), true, `${route}: it may be sent again`);
      assert.match(publishedCopy(failure, true), /^and whether it was published is not confirmed/, route);
    }
  }
});
