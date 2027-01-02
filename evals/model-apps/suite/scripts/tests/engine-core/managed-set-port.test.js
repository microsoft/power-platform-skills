'use strict'; // @test area=engine-core layer=root kind=behaviour
// A protected configuration item's managed sets under the managed port a build root hands the managed create context
// (`ctx.managedPort`), and through the context's own `run` when none is handed. The owed publication of a duplicate
// detection rule goes through the port (`set`): its own requests through the child the port hands the set (its
// `dataverse.post` / `patch` and nothing else), never through the SDK connection the configuration step holds. A protected
// create or edit is the primary set of its own operation, run only through that operation's opener (the seam): through the
// port's own run or update it is refused before anything is prepared, marked or sent. With no port the requests are today's.

const test = require('node:test');
const assert = require('node:assert/strict');
const { API, configSpec, configHarness, withContext, configPass, savedUnpublishedRule, shapeOf } = require('../helpers/protected-config-harness.js');
const { writesOnce } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

// A port that runs each set through the context's own run, handing the send a child whose only members are dataverse.post and
// dataverse.patch (over a client of its own on the same org); any other read of the child fails the set. `sets`: each set's
// label and its argument names, in order; `sent`: the child's requests. The child's client is bound when the port is made,
// before any test watches the configuration step's connection.
function portOver() {
  const own = {};
  const sets = [];
  const sent = [];
  const only = (target, members) => new Proxy(target, {
    get(t, k) {
      if (typeof k === 'symbol' || k === 'then') return undefined;
      if (!members.includes(k)) throw new Error(`the set's child has no member ${k}`);
      return t[k];
    },
  });
  const dataverse = only({
    post: (p, ...rest) => { sent.push(`POST ${String(p).split('?')[0]}`); return own.post(p, ...rest); },
    patch: (p, ...rest) => { sent.push(`PATCH ${String(p).split('?')[0]}`); return own.patch(p, ...rest); },
  }, ['post', 'patch']);
  const child = only({ dataverse }, ['dataverse']);
  return { sets, sent, make: (ctx, h) => {
    own.post = inChild(h.sdk.dataverse.post.bind(h.sdk.dataverse));
    own.patch = inChild(h.sdk.dataverse.patch.bind(h.sdk.dataverse));
    return { set: (args, send) => { sets.push([args.label, Object.keys(args).sort().join(',')]); return ctx.run(args, () => send(child)); } };
  } };
}
// The writes made on the SDK connection the configuration step holds (the hookup's own `dataverse`): the SDK's request client,
// watched on the transport the SDK sends through (`h.httpClient`). Two other senders share that transport and are told apart:
//   - the port's child, whose client is the SDK's own raw client: by a flag it holds while it hands its request over. A request
//     reaches the transport in the caller's own turn, so the flag is set exactly while the child's own write is dispatched;
//   - the SDK session's own pushes (an artifact create): the session marks every write it sends as sent once
//     (engine/transport/answer-evidence.js writesOnce), which the request client never does.
let childSending = 0;
const inChild = (send) => (...args) => { childSending += 1; try { return send(...args); } finally { childSending -= 1; } };
function watchConnection(h) {
  const writes = [];
  const transport = h.httpClient;
  for (const m of ['post', 'patch', 'delete']) {
    const real = transport[m];
    // The transport is handed the absolute URL (`<origin>/api/data/v9.0/duplicaterules(...)/...?$select=...`); the path after the
    // API root is what the client was asked for. Its options are the last argument: after the body, or after the URL for a DELETE.
    transport[m] = function watched(url, ...rest) {
      const options = m === 'delete' ? rest[0] : rest[1];
      if (childSending === 0 && !writesOnce(options)) writes.push(`${m.toUpperCase()} ${String(url).split('?')[0].replace(/^https?:\/\/[^/]+\/api\/data\/v[0-9.]+/, '')}`);
      return real.call(this, url, ...rest);
    };
  }
  return writes;
}
const ids = (requests) => requests.map((r) => `${r.method} ${r.path}`);
const ADDS_A_CHILD = { ...API, description: 'Adds two numbers', requestParameters: [...API.requestParameters, { uniqueName: 'B', type: 'string' }] };

// A create, then an edit adding a child (whose solution membership the edit set adds), in one harness.
async function createThenEdit() {
  const h = await configHarness();
  const writes = watchConnection(h);
  const created = await configPass(h, configSpec());
  const edited = await configPass(h, configSpec({ customApis: [ADDS_A_CHILD] }));
  assert.deepEqual(h.org.unexpected, []);
  return { h, writes, requests: shapeOf([...created, ...edited]) };
}
const PORT_REFUSED = /\(create-port-set-unsupported\)/;
const failureText = (err) => `${err && err.code} ${err && err.message} ${JSON.stringify(err)}`;
const writesOf = (requests) => requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
// One pass under `port` that must be refused for its protected create or edit, sending nothing: no write on the org, on the
// configuration step's connection or through the port.
async function refusedUnderPort(h, port, spec) {
  const later = withContext(h, port.make);
  const writes = watchConnection(later);
  const mark = h.org.requests.length;
  let failure = null;
  await configPass(later, spec).catch((err) => { failure = err; });
  assert.ok(failure, 'the pass is refused');
  assert.match(failureText(failure), PORT_REFUSED, failureText(failure));
  assert.deepEqual(writesOf(h.org.requests.slice(mark)), [], 'nothing reached the org');
  assert.deepEqual(writes, [], 'nothing on the configuration step\'s connection');
  assert.deepEqual([port.sets, port.sent], [[], []], 'nothing through the port');
  assert.deepEqual(h.org.unexpected, []);
  return later;
}

test('a protected create under a handed port is refused before anything is prepared, marked or sent; the next pass without one makes today\'s create', async () => {
  const today = await createThenEdit();
  const h = await configHarness();
  await refusedUnderPort(h, portOver(), configSpec());
  const later = withContext(h, null);
  const writes = watchConnection(later);
  const created = await configPass(later, configSpec());
  assert.deepEqual(shapeOf(created), today.requests.slice(0, shapeOf(created).length), 'nothing was left behind: the create is today\'s, from the start');
  assert.ok(writes.includes('POST /AddSolutionComponent'), 'on the configuration step\'s connection, as today');
});

test('a protected edit under a handed port is refused before anything is prepared, marked or sent; the next pass without one makes today\'s edit', async () => {
  const today = await createThenEdit();
  const h = await configHarness();
  const created = await configPass(h, configSpec());
  await refusedUnderPort(h, portOver(), configSpec({ customApis: [ADDS_A_CHILD] }));
  const later = withContext(h, null);
  const writes = watchConnection(later);
  const edited = await configPass(later, configSpec({ customApis: [ADDS_A_CHILD] }));
  assert.deepEqual(shapeOf([...created, ...edited]), today.requests, 'nothing was left behind: the edit is today\'s');
  assert.ok(writes.includes('POST /AddSolutionComponent'), 'the edit adds the new child\'s membership on the configuration step\'s connection, as today');
});

test('a rule\'s owed publication goes through the handed port\'s child, once; with no port, through the configuration step\'s connection', async () => {
  const runs = [];
  for (const withPort of [false, true]) {
    const h = await configHarness();
    const { spec, ruleId } = await savedUnpublishedRule(h);
    const port = withPort ? portOver() : null;
    const later = withContext(h, port ? port.make : null);
    const writes = watchConnection(later);
    const requests = await configPass(later, spec);
    const publish = `POST /duplicaterules(${ruleId})/Microsoft.Dynamics.CRM.PublishDuplicateRule`;
    if (port) {
      assert.deepEqual(port.sets.map(([label, names]) => [label, names]), [['configuration publish duplicateRule email', 'attempts,classify,deleteCode,label']]);
      assert.deepEqual(port.sent, [publish]);
      assert.deepEqual(writes, [], 'nothing is written on the configuration step\'s connection');
    } else {
      assert.deepEqual(writes, [publish]);
    }
    runs.push(shapeOf(requests));
  }
  assert.deepEqual(runs[1], runs[0], 'the same requests, in the same order');
});

test('a member the managed create context does not have as its port key is never taken for a port, even an object with set and creates', async () => {
  const h = await configHarness();
  const { spec, ruleId } = await savedUnpublishedRule(h);
  const later = withContext(h, null);
  const trap = () => { throw new Error('a decoy was taken for the port'); };
  later.ctx.managed = { set: trap, creates: { run: trap } };
  const writes = watchConnection(later);
  await configPass(later, spec);
  assert.deepEqual(writes, [`POST /duplicaterules(${ruleId})/Microsoft.Dynamics.CRM.PublishDuplicateRule`], 'today\'s publication, on the configuration step\'s connection');
});

test('a publication through a port whose child is not complete — own data dataverse with own data post and patch functions — is refused typed, nothing sent anywhere', async () => {
  const called = [];
  const fn = (m) => (p) => { called.push(`${m} ${p}`); return Promise.resolve({}); };
  const good = () => ({ post: fn('POST'), patch: fn('PATCH') });
  const getter = (o, k, v) => Object.defineProperty(o, k, { get: () => v, enumerable: true, configurable: true });
  const children = {
    'no child': undefined,
    'a null child': null,
    'a child without dataverse': {},
    'a null dataverse': { dataverse: null },
    'a dataverse without patch': { dataverse: { post: fn('POST') } },
    'a dataverse without post': { dataverse: { patch: fn('PATCH') } },
    'a post that is not a function': { dataverse: { post: 'POST', patch: fn('PATCH') } },
    'a dataverse behind a getter': getter({}, 'dataverse', good()),
    'an inherited dataverse': Object.create({ dataverse: good() }),
    'a post behind a getter': { dataverse: getter({ patch: fn('PATCH') }, 'post', fn('POST')) },
    'inherited post and patch': { dataverse: Object.create(good()) },
    'a primitive child': 'child',
  };
  for (const [name, child] of Object.entries(children)) {
    const h = await configHarness();
    const { spec, ruleId } = await savedUnpublishedRule(h);
    const sets = [];
    const later = withContext(h, (ctx) => ({ set: (args, send) => { sets.push(args.label); return ctx.run(args, () => send(child)); } }));
    const writes = watchConnection(later);
    const mark = h.org.requests.length;
    let failure = null;
    await configPass(later, spec).catch((err) => { failure = err; });
    assert.deepEqual(sets, ['configuration publish duplicateRule email'], name);
    assert.ok(failure, `${name}: the pass is not completed`);
    assert.match(failureText(failure), /create-port-child-incomplete/, `${name}: ${failureText(failure)}`);
    assert.deepEqual(writesOf(h.org.requests.slice(mark)), [], `${name}: nothing reached the org`);
    assert.deepEqual(writes, [], `${name}: nothing on the configuration step's connection`);
    assert.deepEqual(called, [], `${name}: nothing through the child`);
    const after = withContext(h, null);
    const afterWrites = watchConnection(after);
    await configPass(after, spec);
    assert.deepEqual(afterWrites, [`POST /duplicaterules(${ruleId})/Microsoft.Dynamics.CRM.PublishDuplicateRule`], `${name}: the publication is still owed and made, once, as today`);
  }
});
