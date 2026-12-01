'use strict'; // @test area=gates layer=unit kind=behaviour
// The seven library gates that kept a run's state in an AsyncLocalStorage of their own now take their ambient store from
// scripts/host/ambient-context.js (the command line's compatibility path) and read a run's own facet from its requests
// first (engine/context/request-scope.js). Two runs in one process, interleaved A, B, A, B with an await between each step,
// must never read each other's scope: through the command line's ambient enter on Node, through each run's scoped view on
// Node, and in a bare V8 realm, which has no async context at all — there an ambient enter is refused, a view still works,
// and a request a reader needs a facet for that carries none is refused before it is sent.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadBare } = require('./helpers/bare-context.js');
const { scopedClient, scopeOf, facetOf, requireFacet } = require('../../engine/context/request-scope.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');

const PLUGIN = path.join(__dirname, '..', '..');
const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const ORDER = ['A', 'B', 'A', 'B'];

// Two runs take turns in ORDER: `turn(who)` waits for that run's next turn, then yields to the event loop once (the await
// between steps); `done()` hands the turn on. Each run stays inside its own scope across all its turns, so both are open at once.
function lockstep(order = ORDER) {
  let at = 0;
  const parked = new Map();
  const nth = {};
  return {
    async turn(who) {
      const k = nth[who] || 0;
      nth[who] = k + 1;
      const idx = order.map((w, i) => (w === who ? i : -1)).filter((i) => i >= 0)[k];
      if (idx !== at) await new Promise((resolve) => parked.set(idx, resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
    done() {
      at += 1;
      const next = parked.get(at);
      if (next) { parked.delete(at); next(); }
    },
  };
}

// `each(who, step)` runs once per turn of `who`.
async function interleave(runs, order = ORDER) {
  const ls = lockstep(order);
  const turnsOf = (who) => order.filter((w) => w === who).length;
  await Promise.all(Object.entries(runs).map(([who, enter]) => enter(async (step) => {
    for (let k = 0; k < turnsOf(who); k += 1) {
      await ls.turn(who);
      try { await step(k); } finally { ls.done(); }
    }
  })));
}

// A client whose every request is judged by `read(method, url, options)` before it is "sent" (recorded): a reader that throws
// leaves the request unsent.
function recordingClient(read) {
  const sent = [];
  const client = {};
  for (const m of ['get', 'post', 'patch', 'delete']) {
    client[m] = async (url, ...rest) => {
      const options = rest[m === 'get' || m === 'delete' ? 0 : 1];
      const verdict = read(m.toUpperCase(), url, options);
      sent.push([m.toUpperCase(), url, verdict]);
      return { status: 204, headers: {}, body: null };
    };
  }
  return { client, sent };
}

// The relative-require closure of `entry` inside the plugin: the files a bare realm must be handed.
function closureOf(entry) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, req] of fs.readFileSync(file, 'utf8').matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
      const base = path.resolve(path.dirname(file), req);
      const hit = [base, `${base}.js`, path.join(base, 'index.js')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
      if (hit) walk(hit);
    }
  };
  walk(entry);
  return [...seen];
}

const codeOf = (fn) => { try { fn(); return null; } catch (e) { return e.code || e.message; } };

test('no gate of the seven reaches node:async_hooks itself; the ambient carrier is the only one that does', () => {
  for (const m of ['app-theme-reads', 'configuration-transport', 'creates-stable-build', 'managed-create-transport', 'managed-feature-contract', 'publication-barrier', 'workflow-effect-context']) {
    const source = fs.readFileSync(path.join(PLUGIN, 'scripts', 'lib', `${m}.js`), 'utf8');
    assert.doesNotMatch(source, /async_hooks|AsyncLocalStorage/, `${m} still names async_hooks`);
    assert.match(source, /new ambient\.Store\(\)/, `${m} makes its store through the ambient carrier`);
  }
});

test('configuration write: the ambient scope of one run is not the other\'s (Node)', async () => {
  const CT = require('../lib/configuration-transport.js');
  const seen = [];
  await interleave({
    A: (steps) => CT.withConfigurationWrite(() => steps(() => { seen.push(['A', CT.inConfigurationWrite(), CT.configurationSendOnce('POST', API)]); })),
    B: (steps) => steps(() => { seen.push(['B', CT.inConfigurationWrite(), CT.configurationSendOnce('POST', API)]); }),
  });
  assert.deepEqual(seen, [['A', true, true], ['B', false, false], ['A', true, true], ['B', false, false]]);
  // Outside every run nothing is in scope, as before: a request there keeps its ordinary retry.
  assert.equal(CT.configurationSendOnce('PATCH', API), false);
});

// The configuration gate over a shared client, each run through its own view: Node and bare V8 run the same steps.
async function configurationViews({ CT, scope }) {
  const { client, sent } = recordingClient((method, url, options) => CT.configurationSendOnce(method, url, scope.scopeOf(options)));
  const views = { A: scope.scopedClient(client, CT.configurationWriteFacets()), B: scope.scopedClient(client, { anotherRun: true }) };
  await interleave({
    A: (steps) => steps((k) => (k === 0 ? views.A.post(`${API}/a`, {}) : views.A.patch(`${API}/a`, {}))),
    B: (steps) => steps((k) => (k === 0 ? views.B.post(`${API}/b`, {}) : views.B.delete(`${API}/b`))),
  });
  await client.post(`${API}/plain`, {});
  return JSON.parse(JSON.stringify(sent));
}
const CONFIGURATION_SENT = [
  ['POST', `${API}/a`, true], ['POST', `${API}/b`, false], ['PATCH', `${API}/a`, true], ['DELETE', `${API}/b`, false], ['POST', `${API}/plain`, false],
];

test('configuration write: each run\'s view carries its own scope over one shared client (Node)', async () => {
  const CT = require('../lib/configuration-transport.js');
  assert.deepEqual(await configurationViews({ CT, scope: { scopedClient, scopeOf } }), CONFIGURATION_SENT);
});

test('bare V8: views keep the runs apart, an ambient enter is refused, and a request without the facet a reader needs is not sent', async () => {
  const entry = path.join(PLUGIN, 'scripts', 'lib', 'configuration-transport.js');
  const files = [...closureOf(entry), path.join(PLUGIN, 'engine', 'context', 'request-scope.js')];
  assert.ok(files.includes(path.join(PLUGIN, 'scripts', 'host', 'ambient-context.js')));
  const bare = loadBare({ files, entry });
  const CT = bare.exports;
  const scope = bare.load(path.join(PLUGIN, 'engine', 'context', 'request-scope.js'));
  const ambient = bare.load(path.join(PLUGIN, 'scripts', 'host', 'ambient-context.js')).ambient;
  assert.equal(ambient.available, false);

  assert.deepEqual(await configurationViews({ CT, scope }), CONFIGURATION_SENT);

  let ran = false;
  assert.equal(codeOf(() => CT.withConfigurationWrite(() => { ran = true; })), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  assert.equal(CT.inConfigurationWrite(), false);

  // A reader that cannot judge a request without its facet: the plain client's request fails loudly and is not sent; a
  // view's request goes.
  const { client, sent } = recordingClient((method, url, options) => scope.requireFacet(options, 'configurationWrite'));
  await assert.rejects(client.post(`${API}/plain`, {}), (e) => e.code === 'RUN_SCOPE_MISSING' && e.facet === 'configurationWrite');
  assert.deepEqual(sent, []);
  await scope.scopedClient(client, CT.configurationWriteFacets()).post(`${API}/scoped`, {});
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['POST', `${API}/scoped`, true]]);
});

test('workflow effect: each run reads its own effect, ambient and through its view (Node)', async () => {
  const W = require('../lib/workflow-effect-context.js');
  const effect = (id) => ({ id, request: { method: 'PATCH' } });
  const seen = [];
  await interleave({
    A: (steps) => W.runWithWorkflowEffect(effect('A'), () => steps(() => { seen.push(['A', W.currentWorkflowEffect().id]); })),
    B: (steps) => W.runWithWorkflowEffect(effect('B'), () => steps(() => { seen.push(['B', W.currentWorkflowEffect().id]); })),
  });
  assert.deepEqual(seen, [['A', 'A'], ['B', 'B'], ['A', 'A'], ['B', 'B']]);
  assert.equal(W.currentWorkflowEffect(), null);

  const { client, sent } = recordingClient((method, url, options) => { const ctx = facetOf(options, 'workflowEffect'); return ctx ? ctx.effect.id : null; });
  const views = { A: scopedClient(client, W.workflowEffectFacets(effect('A'))), B: scopedClient(client, W.workflowEffectFacets(effect('B'))) };
  await interleave({
    A: (steps) => steps(() => views.A.patch(`${API}/a`, {})),
    B: (steps) => steps(() => views.B.patch(`${API}/b`, {})),
  });
  await client.patch(`${API}/plain`, {});
  assert.deepEqual(sent.map(([, url, id]) => [url.slice(API.length), id]), [['/a', 'A'], ['/b', 'B'], ['/a', 'A'], ['/b', 'B'], ['/plain', null]]);
});

test('theme reads: each run\'s writes are counted on its own scope, ambient and through its view (Node)', async () => {
  const { guardAppThemeReads, markThemeReadGuarded, withThemeReadScope, themeReadFacets } = require('../lib/app-theme-reads.js');
  const APP = '11111111-1111-4111-8111-111111111111';
  const { client } = recordingClient(() => null);
  const guard = guardAppThemeReads(client);
  const sdk = markThemeReadGuarded({}, guard);
  const scopes = {};
  // A writes on both its turns, B on its first only: a count that leaked from one scope to the other would show.
  await interleave({
    A: (steps) => withThemeReadScope(sdk, { appId: APP }, (scope) => { scopes.A = scope; return steps(() => guard.post(`${API}/a`, {})); }),
    B: (steps) => withThemeReadScope(sdk, { appId: APP }, (scope) => { scopes.B = scope; return steps((k) => (k === 0 ? guard.delete(`${API}/b`) : null)); }),
  });
  assert.notEqual(scopes.A, scopes.B);
  assert.deepEqual([scopes.A.writes, scopes.B.writes], [2, 1]);

  const runs = { A: themeReadFacets(sdk, { appId: APP }), B: themeReadFacets(sdk, { appId: APP }) };
  const views = { A: scopedClient(guard, runs.A.facets), B: scopedClient(guard, runs.B.facets) };
  await interleave({
    A: (steps) => steps(() => views.A.post(`${API}/a`, {})),
    B: (steps) => steps((k) => (k === 0 ? views.B.delete(`${API}/b`) : null)),
  });
  await guard.post(`${API}/plain`, {});
  assert.deepEqual([runs.A.scope.writes, runs.B.scope.writes], [2, 1]);
  // Another guard's facet is not this guard's scope: a request carrying it is counted on neither.
  const other = guardAppThemeReads(recordingClient(() => null).client);
  const foreign = themeReadFacets(markThemeReadGuarded({}, other), { appId: APP });
  await scopedClient(guard, foreign.facets).post(`${API}/foreign`, {});
  assert.deepEqual([runs.A.scope.writes, runs.B.scope.writes, foreign.scope.writes], [2, 1, 0]);
});

test('managed create set: each run is screened by its own set (Node)', async () => {
  const { createDeferredManagedCreateGate, runWithManagedCreateSet, inManagedCreateSet } = require('../lib/managed-create-transport.js');
  const gate = createDeferredManagedCreateGate();
  gate.bind({ snapshot() {}, sealRowDispatch() {} });
  const setOf = (who) => ({ entries: [{ token: who }], classify: () => null, label: `set ${who}`, deleteCode: `refused-${who}` });
  const seen = [];
  const run = (who) => (steps) => runWithManagedCreateSet(setOf(who), () => steps(() => {
    seen.push([who, inManagedCreateSet(), codeOf(() => gate.screen({ method: 'DELETE', url: `${API}/${who}` }))]);
  }));
  const results = {};
  await interleave({ A: (steps) => run('A')(steps).then((r) => { results.A = r; }), B: (steps) => run('B')(steps).then((r) => { results.B = r; }) });
  // Its own refusal first; then its own latch (an earlier local failure), never the other run's.
  assert.deepEqual(seen.map(([who, inside, code]) => [who, inside, code]), [
    ['A', true, 'refused-A'], ['B', true, 'refused-B'], ['A', true, 'managed-create-request-mismatch'], ['B', true, 'managed-create-request-mismatch'],
  ]);
  assert.equal(results.A.localError.code, 'refused-A');
  assert.equal(results.B.localError.code, 'refused-B');
  assert.equal(inManagedCreateSet(), false);
  assert.equal(gate.screen({ method: 'DELETE', url: `${API}/outside` }), null);
});

test('dashboard create receipt: each run\'s exact create is noted on its own receipt, ambient and through its view (Node)', async () => {
  const { createAttemptSendObserver } = require('../lib/managed-feature-contract.js');
  const roots = { A: '11111111-2222-4333-8444-555555555555', B: '66666666-7777-4888-8999-aaaaaaaaaaaa' };
  const bodyOf = (who) => JSON.stringify({ formid: roots[who] });
  const sha = (who) => createHash('sha256').update(bodyOf(who)).digest('hex');
  const make = () => {
    const notes = [];
    const observer = createAttemptSendObserver();
    const send = observer.wrap(async () => ({ statusCode: 204, headers: {}, body: '' }));
    const storeOf = (who) => ({
      noteDashboardCreateDispatch(token) { notes.push(['dispatch', who, token]); return { dispatchToken: `d-${who}` }; },
      noteDashboardCreateAnswer(token) { notes.push(['answer', who, token]); },
    });
    const receipt = (who) => ({ store: storeOf(who), token: who, sendEpoch: 1, rootId: roots[who], bodySha256: sha(who) });
    return { notes, observer, send, receipt };
  };
  const createOf = (who) => ({ method: 'POST', url: `${API}/systemforms`, body: bodyOf(who) });
  // Each run sends its own create, then the other's body: only its own is its receipt's.
  const plan = { A: ['A', 'B'], B: ['B', 'A'] };
  const EXPECTED = [['dispatch', 'A', 'A'], ['answer', 'A', 'A'], ['dispatch', 'B', 'B'], ['answer', 'B', 'B']];

  const ambient = make();
  await interleave({
    A: (steps) => ambient.observer.withDashboardCreateReceipt(ambient.receipt('A'), () => steps((k) => ambient.send(createOf(plan.A[k])))),
    B: (steps) => ambient.observer.withDashboardCreateReceipt(ambient.receipt('B'), () => steps((k) => ambient.send(createOf(plan.B[k])))),
  });
  assert.deepEqual(ambient.notes, EXPECTED);

  // Through each run's view of one shared client: the client stamps the scope on the request the observer sees.
  const viewed = make();
  const client = createAzHttpClient(ORG, { getToken: () => 'token', sleep: async () => {}, request: viewed.send });
  const runs = { A: viewed.observer.dashboardReceiptFacets(viewed.receipt('A')), B: viewed.observer.dashboardReceiptFacets(viewed.receipt('B')) };
  const views = { A: scopedClient(client, runs.A.facets), B: scopedClient(client, runs.B.facets) };
  await interleave({
    A: (steps) => steps((k) => views.A.post(`${API}/systemforms`, bodyOf(plan.A[k]))),
    B: (steps) => steps((k) => views.B.post(`${API}/systemforms`, bodyOf(plan.B[k]))),
  });
  runs.A.settle();
  runs.B.settle();
  assert.deepEqual(viewed.notes, EXPECTED);
  // A receipt another observer made is not this observer's: its create passes as one without a receipt.
  const stranger = make();
  const foreign = stranger.observer.dashboardReceiptFacets(stranger.receipt('A'));
  await scopedClient(client, foreign.facets).post(`${API}/systemforms`, bodyOf('A'));
  assert.deepEqual([viewed.notes.length, stranger.notes.length], [4, 0]);
});

test('publication send permit: each run publishes under its own permit, ambient and through its view (Node)', async () => {
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const tables = { A: 'contact', B: 'account' };
  const publishOf = (who) => ({ ParameterXml: `<importexportxml><entities><entity>${tables[who]}</entity></entities></importexportxml>` });
  const make = () => {
    const barrier = createPublicationBarrier();
    for (const who of ['A', 'B']) barrier.hold(who, [{ type: 'table', table: tables[who] }], [], `${who}'s publish is being sent`);
    const wire = [];
    const client = createAzHttpClient(ORG, {
      getToken: () => 'token', sleep: async () => {},
      request: barrier.gateRequest(async (req) => { wire.push(String(req.body).match(/<entity>(\w+)<\/entity>/)[1]); return { statusCode: 204, headers: {}, body: '' }; }),
    });
    const events = [];
    const permit = (who) => ({ token: who, scope: { type: 'table', table: tables[who] }, onDispatch: () => events.push(`dispatch ${who}`), onRefused: () => events.push(`refused ${who}`) });
    return { barrier, client, wire, events, permit };
  };
  const status = (p) => p.then((r) => r.status, (e) => e.code || e.message);

  // Turn 1 opens the permits; turn 2 publishes, each run its own table.
  const ambient = make();
  const answers = [];
  await interleave({
    A: (steps) => ambient.barrier.withSendPermit(ambient.permit('A'), () => steps((k) => (k ? status(ambient.client.post(`${API}/PublishXml`, publishOf('A'))).then((s) => answers.push(['A', s])) : null))),
    B: (steps) => ambient.barrier.withSendPermit(ambient.permit('B'), () => steps((k) => (k ? status(ambient.client.post(`${API}/PublishXml`, publishOf('B'))).then((s) => answers.push(['B', s])) : null))),
  });
  assert.deepEqual(ambient.events, ['dispatch A', 'dispatch B']);
  assert.deepEqual(ambient.wire, ['contact', 'account']);
  assert.deepEqual(answers.map(([w, s]) => [w, s]), [['A', 204], ['B', 204]]);

  const viewed = make();
  const views = { A: scopedClient(viewed.client, viewed.barrier.sendPermitFacets(viewed.permit('A'))), B: scopedClient(viewed.client, viewed.barrier.sendPermitFacets(viewed.permit('B'))) };
  await interleave({
    A: (steps) => steps((k) => (k ? views.A.post(`${API}/PublishXml`, publishOf('A')) : null)),
    B: (steps) => steps((k) => (k ? views.B.post(`${API}/PublishXml`, publishOf('B')) : null)),
  });
  assert.deepEqual(viewed.events, ['dispatch A', 'dispatch B']);
  assert.deepEqual(viewed.wire, ['contact', 'account']);
  // Without a permit a held table's publish is not sent, through the plain client as before.
  await status(viewed.client.post(`${API}/PublishXml`, publishOf('A')));
  assert.deepEqual(viewed.wire, ['contact', 'account']);
});

test('stable create runs: the carrier keeps two interleaved runs apart on Node, and refuses an enter on a host without one', async () => {
  // creates-stable-build.js opens its per-create run around a reconciler's execute and reads it from the reconciler's
  // callbacks, never from a transport: it constructs `new ambient.Store()` and calls run / getStore on it as it did on
  // AsyncLocalStorage, so the carrier itself is what is checked here.
  const { ambient } = require('../host/ambient-context.js');
  const store = new ambient.Store();
  const seen = [];
  await interleave({
    A: (steps) => store.run({ id: 'A' }, () => steps(() => { seen.push(['A', store.getStore().id]); })),
    B: (steps) => store.run({ id: 'B' }, () => steps(() => { seen.push(['B', store.getStore().id]); })),
  });
  assert.deepEqual(seen, [['A', 'A'], ['B', 'B'], ['A', 'A'], ['B', 'B']]);
  assert.equal(store.getStore(), undefined);

  const file = path.join(PLUGIN, 'scripts', 'host', 'ambient-context.js');
  const bare = loadBare({ files: [file], entry: file }).exports.ambient;
  const none = new bare.Store();
  assert.equal(none.getStore(), undefined);
  assert.equal(codeOf(() => none.run({ id: 'A' }, () => {})), 'RUN_SCOPE_MISSING');
});

test('requireFacet: a request that carries no scope, or a scope without the facet, is refused by name', () => {
  assert.equal(codeOf(() => requireFacet({}, 'workflowEffect')), 'RUN_SCOPE_MISSING');
  let options;
  scopedClient({ get: (url, o) => { options = o; } }, { other: 1 }).get(API);
  assert.equal(codeOf(() => requireFacet(options, 'workflowEffect')), 'RUN_SCOPE_MISSING');
  assert.equal(facetOf(options, 'other'), 1);
  assert.equal(facetOf(options, 'workflowEffect'), undefined);
});
