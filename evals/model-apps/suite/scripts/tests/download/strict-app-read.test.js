'use strict'; // @test area=download layer=recorded kind=behaviour
// THE REGISTERED app.read IN THE STRICT REALM, over the real SDK, the real gate and the real page parser, against the command line's
// own requests. engine/operations/app-read.js is run as a host runs it — `createEngine(…).run({ op: 'app.read', … }, { invocation })`
// from the engine's bundle, in a realm with only the allowed ECMAScript globals (engine/tests/helpers/strict-realm.js, mode 'throw') —
// with the vendored SDK core in its bootstrap realm and every host port (helpers/memory-host.js: sources, staging, storage, clock,
// entropy, cancel, url, the http port) crossing the bridge (helpers/strict-sdk-realms.js). Nothing is played: the session root, its gate
// run and the run transport are the bundle's, and the SDK is the core.
//
// THE SDK PORT follows the hosting contract's realm rule (engine/ports/sdk.js): an SDK of the engine's own realm, or results the
// host's adapter marshalled into the engine's realm — never a live object graph of another realm. Here the core keeps a realm of its
// own, so the port is the host adapter's (case (b), engine/tests/helpers/sdk-marshalling-adapter.js); the engine's code is the same
// as for case (a). Case (a) — the core evaluated in the engine's realm with only the contract's globals — does not load the core:
// its bundled lodash finds the global object through `global`, `self` or `Function("return this")()` (no global names it, and the
// realm makes no code from text), and the core and its XML library read `globalThis` and `Function`, which that realm withholds.
// A planted test below shows the rule is enforced: a live object of the SDK's realm handed straight to the read-only facade is
// refused.
//
// THE ORACLE is the command line. The kitchen-sink app is built into the stateful fake environment (helpers/fake-lifecycle-org.js) and
// its page given a navigation the lexer has to guess at (an object literal divided by a number, read as a regex), so reading it back
// needs the page parser; then download-model-app.js main() downloads it, over the fake, and every request it sends is recorded in order
// with the answer it got. The realm's run is answered from that recording alone, through ONE GLOBAL ORDER: the n-th request the engine
// sends must be the n-th the command line sent — method, URL, body and every header but the token — or it is refused unsent. (The
// fake Web API under it keeps its own order per resource only; the order across resources is this file's check.) The engine must then
// have staged what the command line wrote: the same app-spec.json bytes, the same page files and the same baseline, and must have loaded
// the parser through its compiler port once.
//
// What this does not prove: the warnings and the command line's printed result (a safe answer carries no operation text; the
// differential oracle compares those), an earlier app-spec.json in the folder (the download's own tests and the differential oracle),
// or anything about a particular embedding engine (a `vm` context is Node's V8).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { sdkRealm, engineRealm, disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { createSdkAdapter } = require('../../../engine/tests/helpers/sdk-marshalling-adapter.js');
const { sharedEngine, recordDownload, hostAnswering, runInStrictRealm, runInNode, pagedApp, bytes } = require('../helpers/app-read-replay.js');

test.after(disposeSdkRealm);

// The command line's download of the kitchen-sink app (helpers/app-read-replay.js), recorded once for the file.
let recordingP = null;
const recorded = () => recordingP || (recordingP = recordDownload({ root: makeTempDir('strict-app-read-') }));

test('the registered app.read in the strict realm sends the command line\'s requests in its global order and stages the bytes it wrote', async () => {
  const { sent, files, pageId, app } = await recorded();
  const answering = hostAnswering(sent);
  const { answer, verdict, loads } = await runInStrictRealm(answering, app);

  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount(), sent.length, 'every request the command line sent, and no other');
  assert.ok(answering.auth.every(Boolean), 'every request carries a bearer token');
  assert.deepEqual(verdict.problems, []);
  // What the core asked of its host on this read: `globalThis`, through which it looks for a host `DOMParser` (it finds none and
  // uses the XML library's own, installing no XML global - the build no longer lets that library write `DOMParser`, `Node` or
  // `XMLSerializer` onto the realm); the reads it found absent (Buffer, TextEncoder, atob, btoa) it falls back from, as on a bare
  // host. No clock and no URL: the engine hands the SDK its time and its URL
  // parser as host functions made from the host's ports (engine/transport/sdk-host.js), so the SDK reads neither global.
  assert.deepEqual(verdict.coreTouches, ['installed Function', 'installed globalThis', 'read Buffer', 'read DOMParser', 'read TextEncoder', 'read atob', 'read btoa']);
  answering.host.assertDone();
  assert.equal(loads(), 1, 'the parser is loaded once, through the compiler port, for the page the lexer guessed on');

  const staged = answering.host.stagingState();
  assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(staged.spec)), 'the same app-spec.json bytes');
  const pages = Object.keys(files).filter((name) => name.startsWith('pages/')).sort();
  assert.deepEqual(Object.keys(staged.tree).sort(), pages);
  for (const name of pages) assert.ok(Buffer.from(files[name]).equals(bytes(staged.tree[name])), `the same bytes in ${name}`);
  // Settled by the parser: the lexer alone trusts nothing after its guess, so it would have left the page id where it is.
  assert.match(files[`pages/${pageId}/page.tsx`].toString('utf8'), /pageId:"PAGEREF_[a-z0-9_]+"/);
  // The memory host keeps the published spec as its baseline (the command line's host adds what it knows of the environment), so the
  // baseline is asserted written, not compared.
  assert.ok(bytes(staged.baseline).equals(bytes(staged.spec)), 'the baseline is written from the published spec');
  assert.deepEqual(Object.keys(files).sort(), ['.maker-workspace/last-applied.json', 'app-spec.json', ...pages].sort());
});

// A download whose reads of views and forms come one row a page: the command line follows each continuation link, through the SDK's
// own pager (queryRecords with `paginate`) and through a raw pager over the Dataverse client (collectionRows). The registered operation
// follows every one of them too, in the command line's order, in Node and in the strict realm, through the real composition (the
// session root, the gate run's views, the checked transport, the sending client): each page chain belongs to the logical call that
// read its first page, never to the per-request ticket. Before, the first follow was refused and the read still answered success,
// with fewer requests and another spec.
test('a download read in pages, on the SDK\'s pager and a raw one, follows every link the command line followed and stages its bytes', async () => {
  const { sent, files, app } = await recordDownload({ root: makeTempDir('strict-app-read-paged-'), ...pagedApp() });
  const follows = sent.filter((request) => /[?&]\$skiptoken=/.test(request.url));
  assert.ok(follows.some((request) => request.url.includes('/savedqueries?$select=savedqueryid%2C')), 'the SDK\'s pager follows a link');
  assert.ok(follows.some((request) => request.url.includes('/systemforms?$select=formid,name,type,')), 'a raw pager follows a link');
  for (const [host, run] of [['node', runInNode], ['strict realm', runInStrictRealm]]) {
    const answering = hostAnswering(sent);
    const { answer } = await run(answering, app);
    assert.equal(answer.ok, true, `${host}: ${JSON.stringify(answer)}`);
    assert.deepEqual(answering.offOrder, [], host);
    assert.equal(answering.sentCount(), sent.length, `${host}: every request the command line sent, its ${follows.length} follows among them`);
    const staged = answering.host.stagingState();
    assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(staged.spec)), `${host}: the same app-spec.json bytes`);
    const pages = Object.keys(files).filter((name) => name.startsWith('pages/')).sort();
    assert.deepEqual(Object.keys(staged.tree).sort(), pages, host);
    for (const name of pages) assert.ok(Buffer.from(files[name]).equals(bytes(staged.tree[name])), `${host}: the same bytes in ${name}`);
  }
});
test('planted: two of the command line\'s requests swapped in the order are refused at the first, though each still has its answer', async () => {
  const { sent, app } = await recorded();
  // The first two go to different resources, so the fake Web API's per-resource queues alone would answer them in either order.
  assert.notEqual(new URL(sent[0].url).pathname, new URL(sent[1].url).pathname);
  const swapped = [sent[1], sent[0], ...sent.slice(2)];
  const answering = hostAnswering(sent, swapped);
  const { answer } = await runInStrictRealm(answering, app);
  assert.equal(answer.ok, false);
  assert.match(answering.offOrder[0] || '', /^request 1: GET .+, where the command line sent GET /);
});

// THE REALM RULE IS ENFORCED, NOT ASSUMED: the read-only facade the operation holds, built in the engine's realm from its bundle,
// is handed by an SDK of the engine's realm (a test double) the same answer twice — once as plain data of the engine's realm, once
// as a plain object of the SDK's realm crossed straight in (a live foreign-realm object, as an unmarshalled sdk port would hand it).
// The first is the owned copy; the second is refused by the facade's copy, which admits only this realm's prototypes and compares
// them by identity: nothing of the foreign object is read (not even its prototype's `constructor`, which the bridge would record),
// so the engine realm records nothing here. engine/tests/read-only-session.test.js makes the same refusal with no bridge at all.
// The bridge here does not answer the SDK realm's plain prototypes as the engine's (marshalsPlainData false): that mapping stands for
// a host that marshals, and this control is the port that does not.
test('planted: a live object of the SDK\'s realm handed straight to the read-only facade is refused; the same data of the engine\'s realm is copied', async () => {
  const { realm: outer } = sdkRealm();
  const side = engineRealm({ more: { readOnly: 'transport/read-only-session.js' }, marshalsPlainData: false });
  const foreign = vm.runInContext('({ logicalName: "account", rows: [1, 2] })', outer.context);
  const mark = side.realm.events.length;
  const drive = side.realm.evaluate(`(function (readOnly, foreign) {
    'use strict';
    const makeError = (code, message) => { const e = new Error(message); e.code = code; return e; };
    const surface = readOnly.READ_MODEL_APP_SURFACE;
    const facadeOver = (answer) => {
      const sdk = { dataverse: {} };
      for (const name of surface.members) sdk[name] = async () => answer;
      for (const name of surface.dataverse) sdk.dataverse[name] = async () => answer;
      return readOnly.readOnlyFacade(sdk, { makeError }).facade;
    };
    const member = surface.members[0];
    const outcome = (p) => p.then((v) => 'copied ' + JSON.stringify(v), (e) => 'refused ' + e.code);
    return Promise.all([outcome(facadeOver({ logicalName: 'account', rows: [1, 2] })[member]('account', 'x')), outcome(facadeOver(foreign)[member]('account', 'x'))]);
  })`, { filename: 'strict-app-read-planted.js', owner: 'driver' });
  const [own, crossed] = await drive(side.readOnly, side.bridge.toInner(foreign));
  assert.equal(own, 'copied {"logicalName":"account","rows":[1,2]}');
  assert.equal(crossed, 'refused SESSION_RESULT_UNAPPROVED');
  assert.deepEqual([...new Set(side.realm.events.slice(mark).map((e) => `${e.kind} ${e.name}`))], []);
});

// THE ADAPTER'S OWN LINE, over a stand-in core whose answers are made in a realm of their own: data crosses as data of the
// engine's realm (-0, NaN and undefined kept), an SDK error as a twin of the adapter's class with its primitive fields, and a
// function, an accessor, a class instance or a cycle is refused by the adapter before the engine sees any of it.
test('the sdk adapter hands the engine data and error twins, and refuses a function, an accessor, a class instance and a cycle', async () => {
  const { realm } = sharedEngine();
  const context = vm.createContext();
  const answers = vm.runInContext(`({
    plain: { a: [1, -0, NaN], b: undefined, c: 'text' },
    fn: { a: () => 1 },
    accessor: Object.defineProperty({}, 'a', { get() { return 1; }, enumerable: true }),
    instance: { at: new Date(0) },
    cycle: (() => { const o = {}; o.self = o; return o; })(),
  })`, context);
  class SdkError extends Error { constructor(code, message) { super(message); this.name = new.target.name; this.code = code; } }
  class ConnectionError extends SdkError { constructor(url, statusCode, message) { super('CONNECTION_ERROR', message); this.url = url; this.statusCode = statusCode; } }
  class InvalidArgumentError extends SdkError {}
  const records = { queryRecords: async (kind) => { if (kind === 'throw') throw new ConnectionError('https://contoso.crm.dynamics.com/x', 503, 'down'); return answers[kind]; } };
  const core = { SdkError, ConnectionError, InvalidArgumentError, createDataverseConnection: () => ({}), createRecordsApi: () => records };
  const engine = sharedEngine();
  const { core: adapted } = createSdkAdapter({ realm, bridge: engine.bridge, core, sdkContext: context });
  const api = adapted.createRecordsApi(adapted.createDataverseConnection({}));
  const plain = await api.queryRecords('plain');
  assert.equal(Object.getPrototypeOf(plain), realm.evaluate('Object.prototype', { filename: 'strict-app-read-proto.js', owner: 'driver' }));
  assert.ok(Object.is(plain.a[1], -0) && Number.isNaN(plain.a[2]) && Object.hasOwn(plain, 'b') && plain.b === undefined && plain.c === 'text');
  const failure = await api.queryRecords('throw').then(() => null, (e) => e);
  assert.ok(failure instanceof adapted.ConnectionError && failure instanceof adapted.SdkError);
  assert.deepEqual({ code: failure.code, name: failure.name, url: failure.url, statusCode: failure.statusCode, message: failure.message },
    { code: 'CONNECTION_ERROR', name: 'ConnectionError', url: 'https://contoso.crm.dynamics.com/x', statusCode: 503, message: 'down' });
  for (const [kind, what] of [['fn', 'a function'], ['accessor', "an accessor \\('a'\\)"], ['instance', 'a class instance'], ['cycle', 'a cycle']]) {
    const refused = await api.queryRecords(kind).then(() => null, (e) => e);
    assert.match(refused && refused.message, new RegExp(`^sdk adapter: ${what} is not plain data`), kind);
  }
});
