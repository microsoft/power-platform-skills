'use strict';
// Vectors over the two configuration registries a build keeps by object identity: the protected body's creation adapter
// (configuration-body-creates.js, keyed by the runtime's configuration context) and the create writer's bridge
// (configuration-create-bridge.js, keyed by the build's SDK). Each function takes the module's exports and answers a JSON text, and
// is self-contained (no closure, no require), so the same text runs in Node over the library binding and, stringified, in a bare V8
// realm over the engine half. Every answer, refusal message, code and marker is recorded, so a change in any of them shows.

async function bodyCreatesVectors(M) {
  const err = (e) => {
    if (e === null || typeof e !== 'object') return { thrown: String(e) };
    return {
      name: e.name, message: e.message, code: e.code === undefined ? '(none)' : e.code, settled: 'settled' in e ? String(e.settled) : '(none)',
      keys: Object.keys(e),
      symbols: Object.getOwnPropertySymbols(e).map((s) => {
        const d = Object.getOwnPropertyDescriptor(e, s);
        return { key: String(s), forKey: Symbol.keyFor(s), enumerable: d.enumerable, writable: d.writable, value: d.value, frozen: Object.isFrozen(d.value) };
      }),
    };
  };
  const settle = async (fn) => { try { return { value: await fn() }; } catch (e) { return { threw: err(e) }; } };
  const out = {};

  const answers = [null, undefined, 1, 'x', {}, { settled: 'done' }, { settled: 'done', result: null }, { settled: 'done', result: 's' },
    { settled: 'done', result: { outcome: 'created', id: 'a', childIds: { k: 'c' } } }, { settled: 'nothing', result: { outcome: 'updated' } },
    { settled: 'unknown', result: {} }, { settled: 'DONE', result: {} }, { result: { outcome: 'created' } }];
  out.family = answers.map((a) => {
    try {
      const r = M.familyAnswer(a);
      return { same: a !== null && typeof a === 'object' && r === a.result, value: r };
    } catch (e) { return { threw: err(e) }; }
  });

  // A bound adapter: the entrance is called once per create with its receiver, the descriptor as given and the checked work, and the
  // work is refused before it runs unless it is handed a grant and a writer whose `push` is an own callable data member.
  const ctx = {};
  const log = [];
  const writer = { push() { return 'pushed'; } };
  const grant = { g: 1 };
  let envelope = { settled: 'done', result: { outcome: 'created', id: 'row' } };
  const creates = {
    tag: 'entrance',
    async run(desc, work) {
      const tries = [];
      const pushGetter = Object.defineProperty({}, 'push', { get() { tries.push('getter-run'); return () => {}; } });
      for (const [label, g, w] of [['no grant', null, writer], ['string grant', 'g', writer], ['no writer', grant, undefined],
        ['push not callable', grant, { push: 1 }], ['push getter', grant, pushGetter], ['inherited push', grant, Object.create(writer)], ['ok', grant, writer]]) {
        tries.push({ label, answer: await settle(() => work(['i1', 'i2'], g, w)) });
      }
      log.push({ self: this === creates, args: arguments.length, desc, work: typeof work, tries });
      return envelope;
    },
  };
  out.unboundBefore = M.bodyCreatesOf(ctx);
  out.bind = await settle(() => M.bindBodyCreates(ctx, creates));
  const adapter = M.bodyCreatesOf(ctx);
  out.adapter = { frozen: Object.isFrozen(adapter), keys: Object.keys(adapter), same: M.bodyCreatesOf(ctx) === adapter };
  const work = (ids, g, w) => ({ ids, grant: g === grant, writer: w === writer, args: [ids, g, w].length });
  out.created = await settle(() => adapter.run({ kind: 'customapi', key: 'k1' }, work));
  envelope = { settled: 'unknown', result: { outcome: 'updated' } };
  out.unknown = await settle(() => adapter.run({ kind: 'customapi', key: 'k2' }, work));
  envelope = { settled: 'done', result: null };
  out.nullResult = await settle(() => adapter.run({ kind: 'customapi', key: 'k3' }, work));
  out.log = log;
  out.rebind = await settle(() => M.bindBodyCreates(ctx, creates));

  // Without an own callable `run` the context is still bound, to an adapter that refuses every create; a getter is never run.
  let getterRuns = 0;
  const unentranced = [['undefined', undefined], ['null', null], ['no run', {}], ['run not callable', { run: 'x' }],
    ['run getter', Object.defineProperty({}, 'run', { get() { getterRuns += 1; return async () => ({}); } })], ['inherited run', Object.create(creates)]];
  out.unentranced = [];
  for (const [label, given] of unentranced) {
    const c = {};
    const bound = await settle(() => M.bindBodyCreates(c, given));
    const a = M.bodyCreatesOf(c);
    out.unentranced.push({ label, bound, frozen: Object.isFrozen(a), answer: await settle(() => a.run({ kind: 'k' }, () => 'never')) });
  }
  out.getterRuns = getterRuns;
  out.other = [M.bodyCreatesOf({}), M.bodyCreatesOf(Object.create(ctx))];
  return JSON.stringify(out);
}

function bridgeVectors(M) {
  const err = (e) => (e !== null && typeof e === 'object' ? { name: e.name, message: e.message, keys: Object.keys(e) } : { thrown: String(e) });
  const attempt = (fn) => { try { return { value: fn() }; } catch (e) { return { threw: err(e) }; } };
  const out = {};
  const client = { post() {}, get() {} };
  const apiUrl = (p) => `https://contoso.example/api/data/v9.2${p}`;
  const reader = { r: 1 };
  const sleep = () => Promise.resolve();

  out.refused = [
    ['no args', () => M.attachConfigurationCreateBridge()],
    ['null sdk', () => M.attachConfigurationCreateBridge(null, { httpClient: client, apiUrl })],
    ['number sdk', () => M.attachConfigurationCreateBridge(1, { httpClient: client, apiUrl })],
    ['function sdk', () => M.attachConfigurationCreateBridge(() => {}, { httpClient: client, apiUrl })],
    ['no options', () => M.attachConfigurationCreateBridge({})],
    ['no client', () => M.attachConfigurationCreateBridge({}, { apiUrl })],
    ['client without post', () => M.attachConfigurationCreateBridge({}, { httpClient: { get() {} }, apiUrl })],
    ['no apiUrl', () => M.attachConfigurationCreateBridge({}, { httpClient: client })],
    ['apiUrl string', () => M.attachConfigurationCreateBridge({}, { httpClient: client, apiUrl: 'x' })],
  ].map(([label, fn]) => ({ label, answer: attempt(fn) }));

  const view = (b) => (b === null ? null : {
    frozen: Object.isFrozen(b), keys: Object.keys(b), httpClient: b.httpClient === client, apiUrl: b.apiUrl === apiUrl, url: b.apiUrl('/customapis'),
    workspaceDir: b.workspaceDir, reader: b.reader === null ? null : b.reader === reader, environmentUrl: b.environmentUrl,
    authoringLanguageCode: b.authoringLanguageCode, sleep: b.sleep === null ? null : b.sleep === sleep,
  });
  const cases = [
    ['minimal', {}],
    ['full', { workspaceDir: 'C:\\work\\app', reader, environmentUrl: 'https://contoso.crm.dynamics.com', authoringLanguageCode: 1033, sleep }],
    ['blank strings', { workspaceDir: '   ', environmentUrl: '' }],
    ['wrong types', { workspaceDir: 7, reader: 0, environmentUrl: {}, authoringLanguageCode: '1033', sleep: 'later' }],
    ['unsafe language', { authoringLanguageCode: 1.5 }],
    ['huge language', { authoringLanguageCode: 2 ** 53 }],
    ['negative language', { authoringLanguageCode: -1 }],
  ];
  out.attached = cases.map(([label, extra]) => {
    const sdk = {};
    const attached = attempt(() => M.attachConfigurationCreateBridge(sdk, Object.assign({ httpClient: client, apiUrl }, extra)));
    return { label, attached, bridge: view(M.configurationCreateBridgeOf(sdk)), sdkKeys: Object.keys(sdk) };
  });
  // A second attach replaces the first for the same SDK.
  const sdk = {};
  M.attachConfigurationCreateBridge(sdk, { httpClient: client, apiUrl, workspaceDir: 'first' });
  M.attachConfigurationCreateBridge(sdk, { httpClient: client, apiUrl, workspaceDir: 'second' });
  out.replaced = view(M.configurationCreateBridgeOf(sdk));
  out.same = M.configurationCreateBridgeOf(sdk) === M.configurationCreateBridgeOf(sdk);
  out.unattached = [undefined, null, 0, 'sdk', {}, Object.create(sdk)].map((s) => M.configurationCreateBridgeOf(s));
  return JSON.stringify(out);
}

// The edges of the body adapter: an entrance or a work that throws or rejects (each passes through as it was thrown, never re-typed as
// an unknown outcome), an entrance replaced after the bind (the bind took the one it was handed), a null context, and the checked work
// handed a null writer or no grant.
async function bodyCreatesEdgeVectors(M) {
  const err = (e) => (e !== null && typeof e === 'object' ? { name: e.name, message: e.message, code: e.code === undefined ? '(none)' : e.code, keys: Object.keys(e) } : { thrown: String(e) });
  const settle = async (fn) => { try { return { value: await fn() }; } catch (e) { return { threw: err(e) }; } };
  const out = {};
  const grant = { g: 1 };
  const writer = { push() { return 'pushed'; } };
  const bound = (run) => { const c = {}; M.bindBodyCreates(c, { run }); return M.bodyCreatesOf(c); };
  out.entranceThrows = await settle(() => bound(() => { throw Object.assign(new Error('entrance threw'), { code: 'E1' }); }).run({ kind: 'k' }, () => 'w'));
  out.entranceRejects = await settle(() => bound(async () => { throw Object.assign(new Error('entrance rejected'), { code: 'E2' }); }).run({ kind: 'k' }, () => 'w'));
  out.entranceThrowsValue = await settle(() => bound(() => { throw 'plain'; }).run({ kind: 'k' }, () => 'w'));
  const viaWork = (work) => bound(async (desc, w) => ({ settled: 'done', result: { value: await w(['i'], grant, writer) } })).run({ kind: 'k' }, work);
  out.workThrows = await settle(() => viaWork(() => { throw Object.assign(new Error('work threw'), { code: 'W1' }); }));
  out.workRejects = await settle(() => viaWork(async () => { throw Object.assign(new Error('work rejected'), { code: 'W2' }); }));
  out.workAnswers = await settle(() => viaWork(() => 'worked'));
  const creates = { run: async () => ({ settled: 'done', result: { by: 'first' } }) };
  const ctx = {};
  M.bindBodyCreates(ctx, creates);
  creates.run = async () => ({ settled: 'done', result: { by: 'second' } });
  out.replacedAfterBind = await settle(() => M.bodyCreatesOf(ctx).run({ kind: 'k' }, () => 'w'));
  // A context that cannot key a table is refused by the host's own table: only the error's class is recorded, as its words are the
  // host's and differ between versions.
  const nameOnly = (a) => (a.threw && a.threw.name ? { threw: { name: a.threw.name } } : a);
  out.nullContext = nameOnly(await settle(() => M.bindBodyCreates(null, undefined)));
  out.undefinedContext = nameOnly(await settle(() => M.bindBodyCreates(undefined, undefined)));
  out.of = [null, undefined].map((c) => { try { return { value: M.bodyCreatesOf(c) }; } catch (e) { return { threw: err(e) }; } });
  const checked = async (g, w) => {
    let handed;
    const a = bound(async (desc, work) => { handed = await settle(() => work(['i'], g, w)); return { settled: 'done', result: {} }; });
    await a.run({ kind: 'k' }, () => 'ran');
    return handed;
  };
  out.checked = { nullWriter: await checked(grant, null), noGrant: await checked(undefined, writer), both: await checked(grant, writer) };
  return JSON.stringify(out);
}

// The edges of the bridge: a null options object, a language code of 0 (kept, not read as absent), and a client that is null or whose
// `post` is no function.
function bridgeEdgeVectors(M) {
  const err = (e) => (e !== null && typeof e === 'object' ? { name: e.name, message: e.message, keys: Object.keys(e) } : { thrown: String(e) });
  const attempt = (fn) => { try { return { value: fn() }; } catch (e) { return { threw: err(e) }; } };
  const apiUrl = (p) => `https://contoso.example/api/data/v9.2${p}`;
  const client = { post() {} };
  const out = {};
  // A null options object fails on its destructuring: only the error's class is recorded, as the words are the host's own.
  const nullOptions = attempt(() => M.attachConfigurationCreateBridge({}, null));
  out.nullOptions = nullOptions.threw && nullOptions.threw.name ? { threw: { name: nullOptions.threw.name } } : nullOptions;
  out.nullClient = attempt(() => M.attachConfigurationCreateBridge({}, { httpClient: null, apiUrl }));
  out.postNotFunction = attempt(() => M.attachConfigurationCreateBridge({}, { httpClient: { post: 'x' }, apiUrl }));
  const sdk = {};
  out.zeroLanguage = attempt(() => M.attachConfigurationCreateBridge(sdk, { httpClient: client, apiUrl, authoringLanguageCode: 0 }));
  const b = M.configurationCreateBridgeOf(sdk);
  out.zeroLanguageBridge = b === null ? null : { authoringLanguageCode: b.authoringLanguageCode, keys: Object.keys(b) };
  return JSON.stringify(out);
}

// The two configuration modules that hold no table, called (not only loaded): the child SDK's refusals and its re-based transport,
// and the exact edit's refusal of a non-exact run, its pass of a plan and its re-typing of a terminal's failure.
async function childAndEditVectors(childSdk, exactEditOf) {
  const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
  const err = (e) => (e !== null && typeof e === 'object'
    ? { name: e.name, message: e.message, code: e.code === undefined ? '(none)' : e.code, gate: e[GATE_REFUSAL] === undefined ? '(none)' : e[GATE_REFUSAL] }
    : { thrown: String(e) });
  const attempt = (fn) => { try { return { value: fn() }; } catch (e) { return { threw: err(e) }; } };
  const settle = async (fn) => { try { return { value: await fn() }; } catch (e) { return { threw: err(e) }; } };
  const out = {};
  const dataverse = { post: (...a) => ['post', a.length], get: () => 'get' };
  const sdk = { withTransport: (wrap) => { const piece = wrap(); return { keys: Object.keys(piece).sort(), post: piece.post('x', 'y'), same: piece === dataverse }; } };
  out.child = [
    ['no child', () => childSdk(sdk, undefined)],
    ['child without client', () => childSdk(sdk, {})],
    ['client without post', () => childSdk(sdk, { dataverse: { get() {} } })],
    ['no sdk', () => childSdk(null, { dataverse })],
    ['sdk cannot re-base', () => childSdk({}, { dataverse })],
    ['re-based', () => childSdk(sdk, { dataverse })],
  ].map(([label, fn]) => ({ label, answer: attempt(fn) }));
  const through = {
    pushThrough: (writer, grant) => Promise.resolve(['pushed', writer, grant]),
    unsentAsGate: (e) => Object.assign(new Error(`as gate: ${e && e.message}`), { code: 'GATE_SCOPE_REFUSED' }),
    refuseUnsent: (message) => { throw Object.assign(new Error(message), { code: 'unsent' }); },
  };
  const seen = [];
  const edits = (mode) => ({
    run: async (target, work) => {
      seen.push(target);
      if (mode === 'fail') throw new Error('terminal failed');
      return { result: await (mode === 'exact' ? work('w', 'g', { plan: 1 }) : work('w', 'g')) };
    },
  });
  const fn = async (plan, push) => ({ plan, pushed: await push() });
  out.edit = {
    frozen: Object.isFrozen(exactEditOf(edits('exact'), through)),
    exact: await settle(() => exactEditOf(edits('exact'), through).update({ kind: 'k', key: 'a', id: '{AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA}' }, fn)),
    ordinary: await settle(() => exactEditOf(edits('ordinary'), through).update({ kind: 'k', key: 'b', id: 'not-a-guid' }, fn)),
    failed: await settle(() => exactEditOf(edits('fail'), through).update({ kind: 'k', key: 'c', id: null }, fn)),
    seen,
  };
  return JSON.stringify(out);
}

module.exports = { bodyCreatesVectors, bridgeVectors, bodyCreatesEdgeVectors, bridgeEdgeVectors, childAndEditVectors };
