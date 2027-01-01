'use strict'; // @test area=build layer=unit kind=behaviour
// The create body worked out without sending it (host/create-request-body.js), over the REAL vendored SDK and a fake org.
//
// Today's route (no fifth argument) makes a throwaway SDK over the build's own connection: its bodies, its reads and its
// refusals are pinned here so they cannot drift. A handed dry create (`{ dry }`) is the only other route: it is asked once,
// and neither the throwaway opener nor the SDK's connection is looked up, so it cannot fall back to today's route. The
// shared capture (`captureCreateBody`) is what an opener runs over its own throwaway workspace: it keeps the push's first
// direct JSON POST to the family's collection, naming the row, and refuses every other shape of write as evidence.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const crb = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');
const throwaway = require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');

const ENTITIES = { contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } } };
const SOLUTION = 'ContosoReview';
const LANGUAGE = 1033;
const VIEW_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CHART_ID = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
const BOARD_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
const OTHER_ID = 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5';
const FAMILIES = {
  view: { kind: 'view', collection: 'savedqueries', idField: 'savedqueryid' },
  chart: { kind: 'chart', collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid' },
  dashboard: { kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' },
};
const METADATA_GET = "GET /EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode";
// Today's bodies, as sha256 of their canonical JSON, and the reads each push made to work its body out.
const PINNED = {
  view: { digest: '43d1d87c0d791b195d6aeb65619c9262a2b04b762382656f86a358490b7a25c0', reads: [METADATA_GET] },
  chart: { digest: '6be4db44c5ecf6af64c1114315322b486581a895b201d834542052264c425eca', reads: [] },
  dashboard: { digest: 'de58958e225686965e721bb116f5c03fc91e218650c932b84343ef3fc98edaff', reads: [] },
};

const digest = (body) => crypto.createHash('sha256').update(canonicalJson(body)).digest('hex');
const writesOf = (calls) => calls.filter((c) => c.method !== 'GET');
const readsOf = (calls) => calls.filter((c) => c.method === 'GET').map((c) => `${c.method} ${c.path}`);

// The build's SDK over a fake org, and one draft of each kind as the build's own createArtifact makes it. The dashboard is
// reseeded (every generated `{guid}` in its bag replaced, as a declared dashboard's draft is) and captioned (its tab and
// section renamed), so its create must carry members a fresh default does not hold.
async function world() {
  const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('create-body-build-')), instanceUrl: org.origin, httpClient: org.httpClient, solutionUniqueName: SOLUTION, languageCode: LANGUAGE });
  await sdk.initWorkspace();
  const view = await sdk.createArtifact('view', { id: VIEW_ID, name: 'Declared Items', entityLogicalName: 'contoso_item', columns: [{ name: 'contoso_name', width: 150 }, { name: 'contoso_code', width: 100 }] });
  const chart = await sdk.createArtifact('chart', { id: CHART_ID, name: 'By Kind', entityLogicalName: 'contoso_item', chartType: 'Pie', series: [{ attribute: 'contoso_name', aggregate: 'count' }], categories: [{ attribute: 'contoso_kind' }] });
  const fresh = await sdk.createArtifact('dashboard', { id: BOARD_ID, name: 'Overview' });
  let n = 0;
  const reseed = (x) => (Array.isArray(x) ? x.map(reseed)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, reseed(y)]))
      : typeof x === 'string' && /^\{[0-9a-f-]{36}\}$/i.test(x) ? `{d0d0d0d0-0000-4000-8000-${String(++n).padStart(12, '0')}}` : x);
  const dashboard = JSON.parse(JSON.stringify(reseed(fresh)).replace('"General"', '"Summary"').replace('"Section 1"', '"Headline Figures"'));
  assert.ok(n >= 2 && JSON.stringify(dashboard).includes('"Headline Figures"'), 'the dashboard draft is reseeded and captioned');
  return { org, sdk, drafts: { view, chart, dashboard } };
}

// What an opener supplies to the shared capture: a fresh SDK over its own throwaway workspace with the predicted SDK's
// language and solution, the pinned origin, and its GET-only read path.
function openerOver(org) {
  return {
    instanceUrl: org.origin,
    get: (url, options) => org.httpClient.get(url, options),
    make: (client) => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('create-body-dry-')), instanceUrl: org.origin, httpClient: client, solutionUniqueName: SOLUTION, languageCode: LANGUAGE }),
  };
}

// Neither the throwaway opener nor the SDK's connection may be reached on the dry route: each lookup is recorded and throws.
function trapAmbient(sdk) {
  const reached = [];
  const saved = throwaway.withThrowawaySdk;
  throwaway.withThrowawaySdk = () => { reached.push('withThrowawaySdk'); throw new Error('the throwaway opener was asked'); };
  const trapped = new Proxy(sdk, {
    get(target, key, receiver) {
      if (key === 'dataverse') { reached.push('dataverse'); throw new Error('the SDK connection was looked up'); }
      return Reflect.get(target, key, receiver);
    },
  });
  return { sdk: trapped, reached, restore: () => { throwaway.withThrowawaySdk = saved; } };
}

test('today\'s route answers the pinned create body of a view, a chart and a reseeded, captioned dashboard, reading only the view\'s table and writing nothing', async () => {
  const { org, sdk, drafts } = await world();
  for (const kind of ['view', 'chart', 'dashboard']) {
    const mark = org.calls.length;
    const body = await crb.expectedCreateBody(sdk, FAMILIES[kind], drafts[kind].id, drafts[kind]);
    const calls = org.calls.slice(mark);
    assert.equal(digest(body), PINNED[kind].digest, `${kind} body`);
    assert.deepEqual(readsOf(calls), PINNED[kind].reads, `${kind} reads`);
    assert.deepEqual(writesOf(calls), [], `${kind} wrote nothing`);
  }
});

test('today\'s route keeps its refusals: no connection, a first write to another collection or naming no row, a row the draft does not hold, a member the SDK cannot set', async () => {
  const { org, sdk, drafts } = await world();
  const cases = [
    [{ languageCode: LANGUAGE }, FAMILIES.view, VIEW_ID, drafts.view, 'the SDK exposes no connection to serialise the create with', []],
    [sdk, { ...FAMILIES.view, collection: 'savedqueryvisualizations' }, VIEW_ID, drafts.view, `the push's first write was not one create of ${VIEW_ID}`, [METADATA_GET]],
    [sdk, { ...FAMILIES.view, idField: 'formid' }, VIEW_ID, drafts.view, `the push's first write was not one create of ${VIEW_ID}`, [METADATA_GET]],
    [sdk, FAMILIES.view, OTHER_ID, drafts.view, `Artifact view/${OTHER_ID} not found in workspace`, []],
    [sdk, FAMILIES.dashboard, BOARD_ID, { ...drafts.dashboard, notAMember: 1 }, `Path /notAMember not found in dashboard/${BOARD_ID}`, []],
  ];
  for (const [s, family, id, draft, message, reads] of cases) {
    const mark = org.calls.length;
    await assert.rejects(crb.expectedCreateBody(s, family, id, draft), (err) => err.message === message, message);
    assert.deepEqual(readsOf(org.calls.slice(mark)), reads, message);
    assert.deepEqual(writesOf(org.calls.slice(mark)), [], message);
  }
});

test('a handed dry create is asked once with the kind, row and draft, never the throwaway opener or the SDK connection, and answers today\'s canonical bytes', async () => {
  const { org, sdk, drafts } = await world();
  for (const kind of ['view', 'chart', 'dashboard']) {
    const asked = [];
    const dry = (k, id, artifact) => { asked.push([k, id, artifact]); return crb.captureCreateBody(openerOver(org), k, id, artifact); };
    const trap = trapAmbient(sdk);
    const mark = org.calls.length;
    let body;
    try {
      body = await crb.expectedCreateBody(trap.sdk, FAMILIES[kind], drafts[kind].id, drafts[kind], { dry });
    } finally {
      trap.restore();
    }
    assert.deepEqual(trap.reached, [], `${kind}: nothing of today's route was reached`);
    assert.deepEqual(asked, [[kind, drafts[kind].id, drafts[kind]]], `${kind}: asked once`);
    assert.equal(digest(body), PINNED[kind].digest, `${kind} body`);
    assert.deepEqual(readsOf(org.calls.slice(mark)), PINNED[kind].reads, `${kind} reads`);
    assert.deepEqual(writesOf(org.calls.slice(mark)), [], `${kind} wrote nothing`);
  }
});

test('a handed dry create that is not a function, rejects, or answers no create of the row fails and never falls back to today\'s route', async () => {
  const { sdk, drafts } = await world();
  const failure = new Error('the dry workspace could not be opened');
  const ofRow = (id) => ({ name: 'Declared Items', savedqueryid: id });
  const cases = [
    [{ dry: 'yes' }, /not a function/],
    [{}, /not a function/],
    [{ dry: undefined }, /not a function/],
    [null, /not a function/],
    [{ dry: async () => { throw failure; } }, (err) => err === failure],
    [{ dry: async () => ofRow(OTHER_ID) }, new RegExp(`no create body of ${VIEW_ID}`)],
    [{ dry: async () => ({ name: 'Declared Items' }) }, new RegExp(`no create body of ${VIEW_ID}`)],
    [{ dry: async () => [ofRow(VIEW_ID)] }, new RegExp(`no create body of ${VIEW_ID}`)],
    [{ dry: async () => JSON.stringify(ofRow(VIEW_ID)) }, new RegExp(`no create body of ${VIEW_ID}`)],
  ];
  for (const [options, expected] of cases) {
    const trap = trapAmbient(sdk);
    try {
      await assert.rejects(crb.expectedCreateBody(trap.sdk, FAMILIES.view, VIEW_ID, drafts.view, options), expected);
    } finally {
      trap.restore();
    }
    assert.deepEqual(trap.reached, [], String(expected));
  }
  // What the dry create answered is the caller's own copy: changing it afterwards cannot change the body returned.
  const answered = ofRow(VIEW_ID);
  const body = await crb.expectedCreateBody(sdk, FAMILIES.view, VIEW_ID, drafts.view, { dry: async () => answered });
  answered.name = 'Changed';
  assert.equal(body.name, 'Declared Items');
});

test('a dry answer is copied once and the copy is what is checked and returned: a getter, a toJSON, a Proxy or a later change cannot show one id to the check and another to the caller', async () => {
  const { sdk, drafts } = await world();
  const run = (answer) => crb.expectedCreateBody(sdk, FAMILIES.view, VIEW_ID, drafts.view, { dry: async () => answer });
  let reads = 0;
  const shifting = { name: 'Declared Items', get savedqueryid() { reads += 1; return reads === 1 ? OTHER_ID : VIEW_ID; } };
  await assert.rejects(run(shifting), new RegExp(`no create body of ${VIEW_ID}`), 'a getter showing another id to the copy');
  let later = 0;
  const flipping = { name: 'Declared Items', get savedqueryid() { later += 1; return later === 1 ? VIEW_ID : OTHER_ID; } };
  const flipped = await run(flipping).then((b) => b, (err) => err);
  assert.ok(flipped instanceof Error || flipped.savedqueryid === VIEW_ID, 'a getter that changes after its first read never leaks another id');
  await assert.rejects(run({ name: 'Declared Items', savedqueryid: VIEW_ID, toJSON: () => ({ savedqueryid: 'zz', evil: 1 }) }), new RegExp(`no create body of ${VIEW_ID}`), 'a toJSON answering another body');
  await assert.rejects(run({ name: 'Declared Items', savedqueryid: VIEW_ID, toJSON: () => { throw new Error('unserialisable'); } }), new RegExp(`no create body of ${VIEW_ID}`), 'an answer that cannot be copied');
  let proxyReads = 0;
  const proxy = new Proxy({ name: 'Declared Items', savedqueryid: VIEW_ID }, { get: (t, k, r) => { if (k === 'savedqueryid') proxyReads += 1; return proxyReads > 1 && k === 'savedqueryid' ? OTHER_ID : Reflect.get(t, k, r); } });
  const viaProxy = await run(proxy).then((b) => b, (err) => err);
  assert.ok(viaProxy instanceof Error || viaProxy.savedqueryid === VIEW_ID, 'a Proxy never shows the check one id and the caller another');
  const answered = { name: 'Declared Items', savedqueryid: VIEW_ID };
  const body = await crb.expectedCreateBody(sdk, FAMILIES.view, VIEW_ID, drafts.view, { dry: async () => { setImmediate(() => { answered.savedqueryid = OTHER_ID; }); return answered; } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(body, { name: 'Declared Items', savedqueryid: VIEW_ID }, 'an answer changed after the call cannot change the body returned');
});

test('only an absent fifth argument selects today\'s route: an explicit undefined is absence, and a handed dry is read exactly once and called unbound', async () => {
  const { org, sdk, drafts } = await world();
  const mark = org.calls.length;
  const body = await crb.expectedCreateBody(sdk, FAMILIES.view, VIEW_ID, drafts.view, undefined);
  assert.equal(digest(body), PINNED.view.digest);
  assert.deepEqual(readsOf(org.calls.slice(mark)), PINNED.view.reads);
  const reads = [];
  let self = 'unset';
  const options = new Proxy({ dry: function dry() { self = this; return { name: 'Declared Items', savedqueryid: VIEW_ID }; } }, {
    get: (t, k, r) => { reads.push(k); return Reflect.get(t, k, r); },
  });
  const trap = trapAmbient(sdk);
  try {
    await crb.expectedCreateBody(trap.sdk, FAMILIES.view, VIEW_ID, drafts.view, options);
  } finally {
    trap.restore();
  }
  assert.deepEqual(reads, ['dry'], 'the options are read once, for `dry` only');
  assert.equal(self, undefined, 'the dry create is called as a plain function, never as a method of the options');
  assert.deepEqual(trap.reached, []);
});

// Today's route as a trace: every URL parsed (the string and its base), every member read of the build's SDK and its
// connection, and every member read or call on the throwaway SDK — the SDK itself (its `dataverse` getter included) and its
// `dataverse` — each prefixed with how many promises the call had made by then. Generated once by running this test's
// ambientTrace over the file as it was before the opener's strict capture was added (the same route that file had,
// unchanged; its content swapped in for the run, then restored), and pinned here: the route must keep parsing the same
// strings at the same points and never ask the throwaway SDK for its API root. A change to the vendored SDK may move the
// counts; re-pin only after checking that this file itself made no new parse, read or call.
//
// The counts are of every promise made, Node's own included, and the throwaway SDK saves its workspace through fs/promises, for
// which Node 20 to 24 make more promises than Node 26 does (plain promises and awaits make the same count on each). So the trace
// below carries Node 26's counts, and EARLIER_NODE_COUNTS the counts of the same lines on Node 20, 22 and 24, as measured on each;
// the lines themselves are the same on every version. Re-pinned for the newer SDK bundle, whose own create and push make more
// promises: every line is the same, and the counts were measured on Node 26 and 24.
// Re-pinned again for the bundle from SDK commit 4e3a1001250e (connection-scoped collection-name cache, typed schema outcomes):
// every line is the same and only the counts after the throwaway SDK's first create moved, measured on Node 26 and 24.
// The build's SDK is then asked for its request port (engine/transport/dataverse-requests.js) instead of its `dataverse` getter: the
// capture's reads of the connection (its URL, transport and solution) are made by the request client the port keeps, which this
// spy does not reach, so those lines left the trace. Every other line and every count is the same, on Node 26 and 24.
const AMBIENT_TRACE = [
  'view',
  '1 sdk.Symbol(power-platform-skills.model-apps.dataverse-request-port)',
  '3 sdk.languageCode',
  '3 sdk.languageCode',
  '3 URL https://contoso.crm.dynamics.com | undefined',
  '5 throwaway.initWorkspace',
  '5 throwaway.initWorkspace()',
  '364 throwaway.createArtifact',
  '364 throwaway.createArtifact()',
  '469 throwaway.pushArtifact',
  '469 throwaway.pushArtifact()',
  "554 URL https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode | undefined",
  "554 URL https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode | undefined",
  "555 URL https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode | undefined",
  '571 URL https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid | https://service-root.invalid/api/data/v9.0/',
  '582 URL https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid | https://contoso.crm.dynamics.com',
  "582 today's body",
  'chart',
  '1 sdk.Symbol(power-platform-skills.model-apps.dataverse-request-port)',
  '3 sdk.languageCode',
  '3 sdk.languageCode',
  '3 URL https://contoso.crm.dynamics.com | undefined',
  '5 throwaway.initWorkspace',
  '5 throwaway.initWorkspace()',
  '363 throwaway.createArtifact',
  '363 throwaway.createArtifact()',
  '468 throwaway.pushArtifact',
  '468 throwaway.pushArtifact()',
  '550 URL https://contoso.crm.dynamics.com/api/data/v9.0/savedqueryvisualizations?$select=savedqueryvisualizationid | https://service-root.invalid/api/data/v9.0/',
  '563 URL https://contoso.crm.dynamics.com/api/data/v9.0/savedqueryvisualizations?$select=savedqueryvisualizationid | https://contoso.crm.dynamics.com',
  "563 today's body",
  'dashboard',
  '1 sdk.Symbol(power-platform-skills.model-apps.dataverse-request-port)',
  '3 sdk.languageCode',
  '3 sdk.languageCode',
  '3 URL https://contoso.crm.dynamics.com | undefined',
  '5 throwaway.initWorkspace',
  '5 throwaway.initWorkspace()',
  '364 throwaway.createArtifact',
  '364 throwaway.createArtifact()',
  '470 throwaway.updateElement',
  '470 throwaway.updateElement()',
  '743 throwaway.getArtifact',
  '743 throwaway.getArtifact()',
  '813 throwaway.pushArtifact',
  '813 throwaway.pushArtifact()',
  '895 URL https://contoso.crm.dynamics.com/api/data/v9.0/systemforms?$select=formid | https://service-root.invalid/api/data/v9.0/',
  '908 URL https://contoso.crm.dynamics.com/api/data/v9.0/systemforms?$select=formid | https://contoso.crm.dynamics.com',
  "908 today's body",
];

const EARLIER_NODE_COUNTS = Object.freeze({
  view: [1, 3, 3, 3, 5, 5, 388, 388, 566, 566, 676, 676, 677, 693, 704, 704],
  chart: [1, 3, 3, 3, 5, 5, 387, 387, 565, 565, 672, 685, 685],
  dashboard: [1, 3, 3, 3, 5, 5, 388, 388, 567, 567, 963, 963, 1058, 1058, 1165, 1178, 1178],
});
const COUNTED = /^(\d+) /;
// A trace as its lines without their counts, and its counts by kind.
const linesOf = (trace) => trace.map((line) => line.replace(COUNTED, ''));
const countsOf = (trace) => {
  const counts = {};
  let kind;
  for (const line of trace) {
    const m = COUNTED.exec(line);
    if (m) counts[kind].push(Number(m[1])); else counts[(kind = line)] = [];
  }
  return counts;
};

async function ambientTrace(drafts, sdk) {
  const async_hooks = require('node:async_hooks');
  const trace = [];
  let n = 0;
  let on = false;
  const hook = async_hooks.createHook({ init(id, type) { if (on && type === 'PROMISE') n += 1; } });
  const RealURL = globalThis.URL;
  globalThis.URL = class extends RealURL {
    constructor(input, base) { if (on) trace.push(`${n} URL ${input} | ${base}`); super(input, base); }
  };
  // A member read where the SDK places it (engine/support/sdk-families.js) is the same member: traced under its own name, as a read
  // of it by name is, so the trace holds what the route reads, not which of the two ways it reaches it.
  const PLACED = Symbol.for('power-platform-skills.model-apps.sdk-families');
  const member = (tag, k, v, self) => {
    if (on) trace.push(`${n} ${tag}.${String(k)}`);
    return typeof v === 'function' ? function (...args) { if (on) trace.push(`${n} ${tag}.${String(k)}()`); return v.apply(self, args); } : v;
  };
  // The families, and each family's members, are found as OWN data (sdk-families.js), so the spy answers that lookup with the
  // same traced values as its `get`. The stand-ins' targets are empty, so a frozen family table breaks no Proxy invariant.
  const own = (answer) => (_t, k) => { const v = answer(k); return v === undefined ? undefined : { value: v, writable: false, enumerable: true, configurable: true }; };
  const traced = (fam, tag) => { const at = (m) => (Object.prototype.hasOwnProperty.call(fam, m) ? member(tag, m, fam[m], fam) : undefined); return new Proxy({}, { get: (_m, m) => member(tag, m, fam[m], fam), getOwnPropertyDescriptor: own(at) }); };
  const placed = (v, tag) => { const at = (family) => (v[family] && typeof v[family] === 'object' ? traced(v[family], tag) : v[family]); return new Proxy({}, { get: (_f, family) => at(family), getOwnPropertyDescriptor: own(at) }); };
  const spy = (target, tag) => new Proxy(target, {
    getOwnPropertyDescriptor(t, k) {
      const own = Reflect.getOwnPropertyDescriptor(t, k);
      return k === PLACED && own && 'value' in own && own.value && typeof own.value === 'object' ? { ...own, value: placed(own.value, tag) } : own;
    },
    get(t, k) {
      const v = Reflect.get(t, k);
      if (k === PLACED && v && typeof v === 'object') return placed(v, tag);
      if (on) trace.push(`${n} ${tag}.${String(k)}`);
      if (k === 'dataverse' && v && typeof v === 'object') return spy(v, tag === 'sdk' ? 'connection' : `${tag}.dataverse`);
      return typeof v === 'function' ? function (...args) { if (on) trace.push(`${n} ${tag}.${String(k)}()`); return v.apply(t, args); } : v;
    },
  });
  const saved = throwaway.withThrowawaySdk;
  // The whole throwaway SDK is behind a spy (every member, the `dataverse` getter included, and its connection's): the
  // recipe on today's route reads only what it read before.
  throwaway.withThrowawaySdk = (options, run) => saved(options, (make) => run((extra) => spy(make(extra), 'throwaway')));
  hook.enable();
  try {
    for (const kind of ['view', 'chart', 'dashboard']) {
      trace.push(kind);
      n = 0;
      on = true;
      const body = await crb.expectedCreateBody(spy(sdk, 'sdk'), FAMILIES[kind], drafts[kind].id, drafts[kind]);
      on = false;
      trace.push(`${n} ${digest(body) === PINNED[kind].digest ? 'today\'s body' : 'another body'}`);
    }
  } finally {
    on = false;
    hook.disable();
    globalThis.URL = RealURL;
    throwaway.withThrowawaySdk = saved;
  }
  return trace;
}

test('today\'s route parses the same URLs and reads the same members, at the same promise counts, and asks the throwaway SDK nothing', async () => {
  const { sdk, drafts } = await world();
  const trace = await ambientTrace(drafts, sdk);
  assert.deepEqual(linesOf(trace), linesOf(AMBIENT_TRACE));
  assert.deepEqual(countsOf(trace), Number(process.versions.node.split('.')[0]) >= 26 ? countsOf(AMBIENT_TRACE) : EARLIER_NODE_COUNTS);
});

// A stand-in SDK whose push is `push(client)`, for the shapes of write the vendored SDK does not send but the capture must refuse.
const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
function stubOpener(push, { reads = [], apiUrl = API } = {}) {
  return {
    instanceUrl: ORIGIN,
    get: async (url) => { reads.push(url); return {}; },
    make: (client) => ({ dataverse: { apiUrl: (path) => `${apiUrl}/${path.replace(/^\//, '')}` }, initWorkspace: async () => {}, createArtifact: async () => ({}), pushArtifact: () => push(client) }),
  };
}

test('the capture keeps the push\'s first direct JSON POST to the family collection naming the row, never acknowledged as sent, as a snapshot', async () => {
  const settled = [];
  const sent = { name: 'Declared Items', savedqueryid: VIEW_ID };
  const body = await crb.captureCreateBody(stubOpener(async (client) => {
    assert.deepEqual(Object.keys(client).sort(), ['delete', 'get', 'patch', 'post', 'put'], 'reads and the four writes only: no HEAD, no raw request');
    await client.post(`${API}/savedqueries?$select=savedqueryid`, sent).then(() => settled.push('sent'), (err) => settled.push(err.message));
    sent.name = 'Changed after the write';
    throw new Error('the push stopped at its refused write');
  }), 'view', VIEW_ID, {});
  assert.deepEqual(body, { name: 'Declared Items', savedqueryid: VIEW_ID });
  assert.equal(settled.length, 1);
  assert.notEqual(settled[0], 'sent', 'the captured write is refused to the push, never acknowledged');
});

test('the capture refuses every other write as evidence: another origin, collection, row or verb, a batch, a read sent as a POST, a body that is no JSON object, no write, or a second write even when swallowed', async () => {
  const row = { name: 'Declared Items', savedqueryid: VIEW_ID };
  const post = (url, body = row) => async (client) => { await client.post(url, body); };
  const cases = [
    ['another origin', post('https://fabrikam.crm.dynamics.com/api/data/v9.2/savedqueries')],
    ['no versioned API root', post(`${ORIGIN}/savedqueries`)],
    ['another API version than the SDK\'s own root', post(`${ORIGIN}/api/data/v9.0/savedqueries`)],
    ['userinfo before the host', post('https://maker:secret@contoso.crm.dynamics.com/api/data/v9.2/savedqueries')],
    ['an explicit port', post('https://contoso.crm.dynamics.com:443/api/data/v9.2/savedqueries')],
    ['the host in another case', post('https://Contoso.crm.dynamics.com/api/data/v9.2/savedqueries')],
    ['the host with a trailing dot', post('https://contoso.crm.dynamics.com./api/data/v9.2/savedqueries')],
    ['an encoded slash after the collection', post(`${API}/savedqueries%2F..%2Fsavedqueries`)],
    ['an encoded slash before the collection', post(`${ORIGIN}/api/data/v9.2%2Fsavedqueries`)],
    ['a dot segment back into the collection', post(`${API}/x/../savedqueries`)],
    ['another collection', post(`${API}/savedqueryvisualizations`)],
    ['a path under the collection', post(`${API}/savedqueries/Microsoft.Dynamics.CRM.RetrieveTotalRecordCount`)],
    ['a batch', post(`${API}/$batch`, `--batch_1\r\nGET ${API}/savedqueries HTTP/1.1\r\n--batch_1--`)],
    ['another row', post(`${API}/savedqueries`, { ...row, savedqueryid: OTHER_ID })],
    ['no row', post(`${API}/savedqueries`, { name: 'Declared Items' })],
    ['a body that is no JSON object', post(`${API}/savedqueries`, '[1]')],
    ['a body that is no JSON', post(`${API}/savedqueries`, 'name=Declared Items')],
    ['a PATCH', async (client) => { await client.patch(`${API}/savedqueries(${VIEW_ID})`, row); }],
    ['a PUT', async (client) => { await client.put(`${API}/savedqueries(${VIEW_ID})`, row); }],
    ['a DELETE', async (client) => { await client.delete(`${API}/savedqueries(${VIEW_ID})`); }],
    ['a PATCH of the collection', async (client) => { await client.patch(`${API}/savedqueries`, row); }],
    ['a PUT of the collection', async (client) => { await client.put(`${API}/savedqueries`, row); }],
    ['a DELETE of the collection', async (client) => { await client.delete(`${API}/savedqueries`, row); }],
    ['no write', async () => {}],
  ];
  for (const [label, push] of cases) {
    await assert.rejects(crb.captureCreateBody(stubOpener(push), 'view', VIEW_ID, {}), Error, label);
  }
  // A second write is refused without its body being read, and spoils the capture even though the push swallowed both refusals.
  const touched = [];
  const unread = new Proxy({}, { get: (t, k) => { touched.push(k); return undefined; }, ownKeys: () => { touched.push('ownKeys'); return []; } });
  await assert.rejects(crb.captureCreateBody(stubOpener(async (client) => {
    await client.post(`${API}/savedqueries`, row).catch(() => {});
    await client.post(`${API}/savedqueries`, unread).catch(() => {});
  }), 'view', VIEW_ID, {}), /more than once/);
  assert.deepEqual(touched, [], 'the second write\'s body is never read');
  await assert.rejects(crb.captureCreateBody(stubOpener(async () => {}), 'form', VIEW_ID, {}), /no create of a form/);
  // The SDK's own API root is the one pinned, and it must itself sit directly on the pinned origin: a root elsewhere is no
  // create of the row even when the push posts under it.
  for (const apiUrl of ['https://fabrikam.crm.dynamics.com/api/data/v9.2', `${ORIGIN}/org/api/data/v9.2`, undefined]) {
    await assert.rejects(crb.captureCreateBody(stubOpener(post(`${apiUrl}/savedqueries`), { apiUrl }), 'view', VIEW_ID, {}), /not one create/, String(apiUrl));
  }
});

test('captures over the real SDK write nothing, read only through the opener, and simultaneous captures keep their own bodies', async () => {
  const { org, drafts } = await world();
  const mark = org.calls.length;
  const second = { ...drafts.view, id: OTHER_ID, name: 'Other Items' };
  const [one, two] = await Promise.all([
    crb.captureCreateBody(openerOver(org), 'view', VIEW_ID, drafts.view),
    crb.captureCreateBody(openerOver(org), 'view', OTHER_ID, second),
  ]);
  assert.equal(digest(one), PINNED.view.digest);
  assert.deepEqual([one.savedqueryid, one.name, two.savedqueryid, two.name], [VIEW_ID, 'Declared Items', OTHER_ID, 'Other Items']);
  assert.deepEqual(readsOf(org.calls.slice(mark)), [METADATA_GET, METADATA_GET]);
  assert.deepEqual(writesOf(org.calls.slice(mark)), []);
});
