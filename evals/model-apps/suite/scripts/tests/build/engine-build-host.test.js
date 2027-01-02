'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The production engine build host (host/engine-build-host.js): before its root admits anything it takes one look at its input, the own
// data slot holding the environment, makes the six production parts once over that environment and hands the same input to the production
// root (host/build-root.js createBuildHost), whose admission decides everything else. The host is loaded here through the test loader
// (helpers/engine-host-fixture.js), which binds its parts to a socket that refuses every connection, so no case can reach a network.
const { test } = require('node:test');
const assert = require('node:assert');
const https = require('node:https');
const { engineHostOver, refusingSocket } = require('../helpers/engine-host-fixture.js');
const { engineInput } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
const hostModule = require('../../../../../../plugins/model-apps/scripts/host/engine-build-host.js');
const path = require('node:path');
const { engineEntryOver, tokenFor, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { spec: oracleSpec, makeOrg } = require('../helpers/route-oracle-org.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier, describeWithheld } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const ENV = 'https://contoso.crm.dynamics.com';
const SPEC = { schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Host Probe' }, entities: [] };
const refusal = { code: 'build-host-refused' };

// The engine input the command makes, its bootstrap reads counted.
function actualInput(counts, overrides = {}) {
  const bootstrap = { whoAmI: async () => { counts.bootstrap += 1; return { status: 200 }; }, provisionedLanguages: async () => { counts.bootstrap += 1; return [1033]; } };
  const input = engineInput({
    env: ENV, spec: SPEC, workspaceDir: 'ws', authoringLanguageCode: 1033, throttle: undefined, opts: { apply: true, ...overrides },
    seal: () => Object.freeze({}), gates: { workflow: () => false, managed: () => false }, bootstrap,
  });
  return input;
}

// The same input with every member but `env` turned into a getter that says when it is read; `env` stays the fixed data slot it was.
function watched(input, trace, change = {}) {
  const out = {};
  for (const key of Reflect.ownKeys(input)) {
    if (key === 'env') Object.defineProperty(out, key, Object.getOwnPropertyDescriptor(input, key));
    else Object.defineProperty(out, key, { enumerable: true, get: () => { trace.push(`read ${String(key)}`); return key in change ? change[key] : input[key]; } });
  }
  return Object.freeze(out);
}

// `make` run with every look at an own descriptor of the input counted: the host's one sanctioned look is the descriptor of `env`.
async function makeTraced(host, input, trace, ...extra) {
  const own = Object.getOwnPropertyDescriptor;
  Object.getOwnPropertyDescriptor = function (target, key) { if (target === input) trace.push(`slot ${String(key)}`); return own(target, key); };
  try {
    return await host.make(input, ...extra);
  } finally {
    Object.getOwnPropertyDescriptor = own;
  }
}

test('the engine host looks only at the environment\'s own data slot, makes the production parts once over it, and hands the same input to one production root, whose admission reads first', async () => {
  for (const [what, change, why] of [['a plan', { apply: false }, /only an apply runs on the engine route/], ['a preview', { previewPush: true }, /a preview runs on the plan host/], ['another route', { route: 'plan' }, /not an engine input/]]) {
    const trace = [];
    const counts = { bootstrap: 0 };
    const { socket, counted } = refusingSocket();
    const fixture = engineHostOver(socket, { trace });
    assert.deepStrictEqual(fixture.log.required, [], `${what}: loading the host requires none of the root's modules`);
    const input = watched(actualInput(counts), trace, change);
    await assert.rejects(makeTraced(fixture.host, input, trace), (e) => e.code === 'build-host-refused' && why.test(e.message), what);
    const admitted = change.route ? ['read route'] : change.apply === false ? ['read route', 'read apply'] : ['read route', 'read apply', 'read previewPush'];
    assert.deepStrictEqual(trace, ['slot env', 'parts', 'root', ...admitted], `${what}: one look at env, one set of parts, one root, then the root's admission`);
    assert.deepStrictEqual(fixture.log.parts, [[ENV]], `${what}: the parts were made once, from the environment alone`);
    assert.strictEqual(fixture.log.roots.length, 1, `${what}: one root`);
    assert.strictEqual(fixture.log.roots[0], input, `${what}: the root was handed the input itself`);
    assert.deepStrictEqual(fixture.log.required, ['engine-build-parts', 'build-root'], `${what}: the root's modules were required as the host made it`);
    assert.deepStrictEqual([counts.bootstrap, counted.connections], [0, 0], `${what}: no bootstrap read, no connection`);
  }
});

test('an engine input whose environment is not a fixed own string is refused before any getter, trap or coercion runs, and before any part is made', async () => {
  const touched = { n: 0 };
  const touch = (value) => () => { touched.n += 1; return value; };
  const fixed = (value, extra = {}) => { const o = {}; Object.defineProperty(o, 'env', { value, enumerable: true, writable: false, configurable: false }); return Object.freeze(Object.assign(o, extra)); };
  const allTraps = Object.fromEntries(['get', 'has', 'getOwnPropertyDescriptor', 'ownKeys', 'getPrototypeOf', 'defineProperty', 'set', 'deleteProperty', 'isExtensible', 'preventExtensions', 'apply', 'construct', 'setPrototypeOf']
    .map((trap) => [trap, () => { touched.n += 1; throw new Error(`the ${trap} trap ran`); }]));
  let flip = 0;
  const cases = [
    ['no input', undefined],
    ['a null input', null],
    ['a string input', ENV],
    ['no environment', Object.freeze({ route: 'engine' })],
    ['an inherited environment', Object.freeze(Object.create(fixed(ENV)))],
    ['an environment getter', Object.freeze(Object.defineProperty({}, 'env', { enumerable: true, get: touch(ENV) }))],
    ['a changing environment getter', Object.freeze(Object.defineProperty({}, 'env', { enumerable: true, get: () => { touched.n += 1; flip += 1; return flip % 2 ? ENV : 'https://other.crm.dynamics.com'; } }))],
    ['a writable environment', Object.seal(Object.defineProperty({}, 'env', { value: ENV, enumerable: true, writable: true, configurable: false }))],
    ['a configurable environment', Object.preventExtensions(Object.defineProperty({}, 'env', { value: ENV, enumerable: true, writable: false, configurable: true }))],
    ['a proxy whose every trap throws', new Proxy(fixed(ENV), allTraps)],
    ['a proxy over a function whose every trap throws', new Proxy(function input() {}, allTraps)],
    ['an environment object that turns into a string', fixed({ toString: touch(ENV), valueOf: touch(ENV), [Symbol.toPrimitive]: touch(ENV) })],
    ['a blank environment', fixed('  ')],
    ['an empty environment', fixed('')],
    ['a numeric environment', fixed(42)],
    ['a boxed string environment', fixed(Object.freeze(new String(ENV)))],
  ];
  for (const [what, input] of cases) {
    const { socket, counted } = refusingSocket();
    const fixture = engineHostOver(socket);
    await assert.rejects(fixture.host.make(input), refusal, what);
    assert.deepStrictEqual({ touched: touched.n, parts: fixture.log.parts.length, roots: fixture.log.roots.length, required: fixture.log.required, connections: counted.connections },
      { touched: 0, parts: 0, roots: 0, required: [], connections: 0 }, `${what}: nothing ran, nothing was made`);
  }
});

test('the engine host takes its input alone: a second argument is refused unread, and the module hands out no other way to make a host', async () => {
  const trace = [];
  const counts = { bootstrap: 0 };
  const { socket, counted } = refusingSocket();
  const fixture = engineHostOver(socket, { trace });
  const read = [];
  const deps = new Proxy({ host: socket }, { get: (t, key) => { read.push(String(key)); return t[key]; }, has: (t, key) => { read.push(String(key)); return key in t; } });
  for (const extra of [[deps], [undefined], [deps, deps]]) {
    await assert.rejects(makeTraced(fixture.host, watched(actualInput(counts), trace), trace, ...extra), refusal);
  }
  assert.deepStrictEqual({ read, trace, parts: fixture.log.parts.length, required: fixture.log.required, bootstrap: counts.bootstrap, connections: counted.connections },
    { read: [], trace: [], parts: 0, required: [], bootstrap: 0, connections: 0 }, 'nothing of the input or of what came beside it was read; nothing was made');
  assert.deepStrictEqual(Object.keys(hostModule), ['engineBuildHost'], 'the module exports the host identity alone');
  assert.ok(Object.isFrozen(hostModule.engineBuildHost) && Object.keys(hostModule.engineBuildHost).join() === 'make', 'a frozen host with make alone');
});

test('the fixture stops before any host exists when its socket is not its own https agent', () => {
  for (const socket of [undefined, {}, { agents: {} }, { agents: { https: {} } }, { agents: Object.create({ https: new https.Agent() }) }, Object.create({ agents: { https: new https.Agent() } })]) {
    assert.throws(() => engineHostOver(socket), /needs a socket with its own https agent/);
  }
});

const WITNESS_FACTORY = path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'build-host-for-test.js');
const pathOf = (url) => url.slice(new URL(url).origin.length);
const refuseTableCreate = (req) => (req.method === 'POST' && /\/EntityDefinitions$/.test(req.url)
  ? { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'refused here' } }) } : null);

test('the build command runs its real body on the production root over the socket the fixture bound: each request carries its own audience\'s token, the root\'s evidence is of that same socket, and the root ends once whether the build succeeds or fails; a send kept past the end goes nowhere', async (t) => {
  for (const fails of [false, true]) {
    const what = fails ? 'a failing build' : 'a succeeding build';
    const route = engineEntryOver(t, { answer: fails ? refuseTableCreate : null });
    const { run, fixture, result } = route.apply(oracleSpec());
    const outcome = await result.then((r) => r, (error) => ({ thrown: error }));
    if (fails) assert.match(String(outcome.thrown && outcome.thrown.message), /refused here/, what);
    else assert.strictEqual(outcome.ok, true, `${what}: ${JSON.stringify(outcome).slice(0, 400)}`);
    assert.ok(!run.calls.includes('sdk'), `${what}: the command's own SDK was never made (${run.calls})`);
    assert.deepStrictEqual(route.signIn, ['auth', 'WhoAmI'], `${what}: the sign-in check's one WhoAmI, on the command's own request`);
    assert.strictEqual(route.ambientSockets.attempts, 0, `${what}: nothing was sent on Node's global agent`);
    assert.ok(route.wire.length > 0 && route.wire.every((w) => w.url.startsWith(`${ENVIRONMENT}/`) && !/WhoAmI/.test(w.url)), `${what}: every request went to the environment, none for the identity`);
    assert.deepStrictEqual([...new Set(route.tokens.map((k) => k.audience))], [ENVIRONMENT], `${what}: only the environment's token was asked for`);
    assert.deepStrictEqual(route.wire.filter((w) => w.headers.Authorization !== `Bearer ${tokenFor(ENVIRONMENT)}`), [], `${what}: no request carried another audience's token`);
    const log = fixture.log;
    assert.deepStrictEqual([log.parts.length, log.writeRoots.length, log.built.length], [1, 1, 1], `${what}: one set of parts, one write root, one root`);
    const attempts = log.writeRoots[0].evidence.attempts();
    assert.deepStrictEqual(attempts.map((a) => a.request).sort(), route.wire.map((w) => `${w.method} ${pathOf(w.url)}`).sort(), `${what}: the root's evidence is the socket's own requests, one for one`);
    assert.ok(attempts.every((a) => a.delivery === 'flushed'), `${what}: each was handed over whole`);
    assert.strictEqual(log.ends.length, 1, `${what}: the root ended once`);
    assert.strictEqual(Boolean(log.ends[0].thrown), fails, `${what}: the root ended with the build's outcome`);
    const agent = route.socket.agents.https;
    assert.deepStrictEqual([Object.keys(agent.sockets).length, Object.keys(agent.freeSockets).length], [0, 0], `${what}: no connection was left open when the command answered`);
    const sent = route.wire.length;
    const kept = await log.writeRoots[0].transport.http.send({ method: 'GET', url: `${ENVIRONMENT}/api/data/v9.2/WhoAmI`, headers: {} }).then((r) => r, (e) => ({ thrown: e }));
    assert.strictEqual(kept && kept.kind, 'not-sent', `${what}: a send kept past the root's end is not sent (${JSON.stringify(kept)})`);
    assert.strictEqual(route.wire.length, sent, `${what}: and nothing reached the socket`);
  }
  assert.strictEqual(require.cache[WITNESS_FACTORY], undefined, 'no witness root factory was loaded');
});

test('a hold an earlier run left in the workspace keeps the real body\'s publish of its table off the wire, and the root and the warning name the table; once the hold is cleared the next run publishes the table once', async (t) => {
  const spec = oracleSpec();
  const folder = appFolder(spec);
  const TABLE = 'contoso_project';
  const opened = () => openBuildBindingGroups(spec, { apply: true, env: ENVIRONMENT, workspaceDir: folder.workspaceDir, appDir: folder.appDir, barrier: createPublicationBarrier() });
  // The earlier run: a managed change of the table's main form was prepared and never proved.
  const token = opened().store.prepareAttempt({ family: 'form', key: `${TABLE}/main`, baseGeneration: null, root: { kind: 'form', key: `${TABLE}/main`, id: '11111111-1111-4111-8111-111111111111' },
    knownScopes: [{ type: 'table', table: TABLE }], declarationSha256: 'e'.repeat(64) });
  const tablePublishes = (wire) => wire.filter((w) => /\/PublishXml$/.test(w.url) && new RegExp(`<entity>${TABLE}</entity>`).test(w.body || ''));
  const org = makeOrg();
  const held = engineEntryOver(t, { org });
  const first = held.apply(spec, { folder });
  await assert.rejects(first.result, { code: 'publication-withheld' });
  assert.deepStrictEqual(tablePublishes(held.wire), [], 'the held table\'s publish never left');
  const withheld = first.fixture.log.built[0].withheld();
  assert.deepStrictEqual(withheld.map((w) => w.table), [TABLE], 'the root names the held table');
  assert.ok(withheld.every((w) => first.run.cli.stderr.some((line) => line.includes(describeWithheld(w)))), `the warning names it: ${first.run.cli.stderr.join('')}`);
  // The maker clears the hold: the attempt that never sent is retired.
  opened().store.retireUnsentAttempt({ token, baseGeneration: null });
  const cleared = engineEntryOver(t, { org });
  const second = cleared.apply(spec, { folder });
  const out = await second.result;
  assert.strictEqual(out.ok, true, JSON.stringify(out).slice(0, 400));
  assert.strictEqual(tablePublishes(cleared.wire).length, 1, 'the table is published once');
  assert.deepStrictEqual(second.fixture.log.built[0].withheld(), [], 'nothing is withheld');
});
