'use strict'; // @test area=build layer=unit kind=behaviour
// helpers/reach-cli.js engineRouteOver puts the build's hosts on an in-memory socket and, while it is open, refuses every connection on
// Node's global agent and answers the token reads with a fake token, so a build that ignored its socket fails without leaving the
// machine. Two routes can be open at once (a run left pending with `until`, and another beside it), and beside an engine answer
// (helpers/engine-answer.js), and they may be closed in either order: each must put back only its own doubles, never drop one that is
// still open, and leave none behind once every one has closed.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const https = require('node:https');
const path = require('node:path');
const { engineRouteOver, TOKEN } = require('../helpers/reach-cli.js');
const { engineAnswer } = require('../helpers/engine-answer.js');

const realAuth = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));
const request = async () => ({ statusCode: 404, body: '' });
const connect = () => https.globalAgent.createConnection({ host: 'contoso.example', port: 443 });
const originals = () => ({ connection: https.globalAgent.createConnection, getAuthToken: realAuth.getAuthToken, getPowerAppsTokenAsync: realAuth.getPowerAppsTokenAsync });
const restoreAll = (was) => {
  https.globalAgent.createConnection = was.connection;
  Object.assign(realAuth, { getAuthToken: was.getAuthToken, getPowerAppsTokenAsync: was.getPowerAppsTokenAsync });
};

for (const order of [['first', 'second'], ['second', 'first']]) {
  test(`two build routes closed ${order.join(' then ')}: the one still open still refuses and answers its token, and every double ends as it began`, async () => {
    const was = originals();
    const routes = {};
    try {
      routes.first = engineRouteOver(request);
      routes.second = engineRouteOver(request);
      routes[order[0]].close();
      assert.throws(connect, /reach-cli: the build opened a connection on Node's global agent/, 'the route still open refuses a connection on the global agent');
      assert.strictEqual(realAuth.getAuthToken('https://contoso.crm.dynamics.com'), TOKEN, 'and still answers the token read');
      assert.strictEqual(await realAuth.getPowerAppsTokenAsync(), TOKEN);
      routes[order[1]].close();
      assert.deepStrictEqual(originals(), was, 'nothing of either route is left on the global agent or the token reads');
    } finally {
      for (const route of Object.values(routes)) route.close();
      restoreAll(was);
    }
  });

  test(`a build route and an engine answer released ${order.join(' then ')}: the one still live still refuses, and the global agent ends as it began`, () => {
    const was = originals();
    const route = engineRouteOver(request);
    const answer = engineAnswer(() => ({ statusCode: 404, body: '' }));
    const live = { route: /reach-cli: the build opened a connection/, answer: /the engine route opened a connection/ };
    const release = { route: () => route.close(), answer: () => answer.restore() };
    const names = order[0] === 'first' ? ['route', 'answer'] : ['answer', 'route'];
    try {
      answer.install();
      release[names[0]]();
      assert.throws(connect, live[names[1]], `the ${names[1]} still live refuses a connection on the global agent`);
      release[names[1]]();
      assert.deepStrictEqual(originals(), was, 'nothing of either is left on the global agent or the token reads');
    } finally {
      route.close();
      answer.close();
      restoreAll(was);
    }
  });
}