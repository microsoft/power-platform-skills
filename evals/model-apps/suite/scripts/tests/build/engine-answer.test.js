'use strict'; // @test area=build layer=unit kind=behaviour
// helpers/engine-answer.js refuses every connection on Node's global agent while an install is live, so a send that ignored the engine
// socket fails without leaving the machine. Two answers can be live at once (a test that loads two commands, or two harness runs that
// overlap), and their restores may come in either order: each must put back only its own guard, never drop a guard that is still
// live, and leave no ended guard behind once every install has ended.
const test = require('node:test');
const assert = require('node:assert');
const https = require('node:https');
const { engineAnswer } = require('../helpers/engine-answer.js');

const answer = () => ({ statusCode: 404, body: '' });
const connect = () => https.globalAgent.createConnection({ host: 'contoso.example', port: 443 });

for (const order of [['first', 'second'], ['second', 'first']]) {
  test(`two engine answers restored ${order.join(' then ')}: a live install still refuses, and the global agent ends as it began`, () => {
    const original = https.globalAgent.createConnection;
    const answers = { first: engineAnswer(answer), second: engineAnswer(answer) };
    try {
      answers.first.install();
      answers.second.install();
      answers[order[0]].restore();
      const live = answers[order[1]];
      const before = live.ambientSockets.attempts;
      assert.throws(connect, /global agent/, 'the install still live refuses a connection on the global agent');
      assert.strictEqual(live.ambientSockets.attempts, before + 1, 'and the refusal is the live install\'s');
      live.restore();
      assert.strictEqual(https.globalAgent.createConnection, original, 'nothing of either install is left on the global agent');
    } finally {
      answers.first.close();
      answers.second.close();
      https.globalAgent.createConnection = original;
    }
  });
}
