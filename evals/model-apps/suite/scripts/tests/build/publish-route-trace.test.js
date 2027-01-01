'use strict'; // @test area=build layer=root kind=golden
// Every publish route this change leaves alone, and every governed route whose publish is answered as before, asks of the product exactly
// what it asked on the build before this change; a governed publish answered with a failure differs by one thing only, the load of the
// module that classifies that answer. Each route is one fresh process started as a maker starts it, traced from before the first module of
// its plugin loads (helpers/publish-route-trace.js): every request and answer as sent, every file write in order, the raw stdout and
// stderr, the real exit status, the order of first module loads, each read of the SDK bundle's exports and of the HTTP client's members,
// every wait, and the clock, randomness and id calls per file — compared whole, with nothing normalized away but the one value a pcf push
// records of the Node that ran it, verified first (helpers/pcf-receipt-span.js). The routes left alone are a
// dry run of the build and of the teardown, builds whose reads or a create are throttled, a raw request's publish (answered, and answered
// 503), a provisioning run, a publish an SDK caller makes on its own through the single and the plural member (each answered, and answered
// 503) and the pcf plugin's push (published, its publish step a deadlock victim sent again, and answered 503) and upgrade. The governed
// routes are a build, its rebuild, a teardown and an app create with --publish (all answered), and a build whose publish is throttled (the
// faulted route). The baseline stores each part's digest (fixtures/publish-route-trace.base.json). On a rebuild,
// the leased push guard's pre-read runs one extra SDK cache-age check, with no extra network request or file write. The plan asks Windows who
// its user is while it loads, and the wait for that answer has a limit: one timer, its only wait (host/windows-folder-acl.js ASKED EARLY).
// A rebuild reads once per kind whether another account left an unpublished change on a declared view or chart (engine/build/writer/others-work.js). Every apply first asks, in one read, for the forms that are saved and not published (engine/build/writer/unpublished-forms.js).
// A build that creates the app notes it in this user's private folder before it is sent (host/made-here-account.js), in a file that a thread has made ready beside the build on Windows (host/private-account-folder.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ROUTES, PCF_ROUTES, LAZY, traceRoutes, traceRoute, lazyLoadOf, differences, normalizeOwnerStart } = require('../helpers/publish-route-trace.js');
const receipts = require('../helpers/pcf-receipt-span.js');
// The base, recorded on Windows: its paths keep that system's separators, so on another system there is no base to compare with.
const fixture = require('../fixtures/publish-route-trace.base.json')[process.platform];
const noBase = fixture ? false : `the base was recorded on ${Object.keys(require('../fixtures/publish-route-trace.base.json')).join(', ')}, not ${process.platform}`;

let traced = null;
async function trace() {
  if (!traced) traced = await traceRoutes({ workDir: makeTempDir('publish-route-trace-') });
  return traced;
}
const isPublish = (line) => /"ev":"send"/.test(line) && /"op":"POST [^"]*\/PublishXml"/.test(line);
const publishes = (parts) => parts.stream.filter(isPublish).length;
const isPublishAll = (entry) => entry[0] === 'send' && entry[1] === 'POST' && /\/PublishAllXml$/.test(entry[2]);
// Each route's publish sends and exit status, as the base made them. A raw request answered 503 exits 1; a direct publish answered 503 is
// handed back by the SDK as a failed publish, which its caller prints, and exits 0. The throttled build's refusal is sent again after its
// wait. A pcf push whose pac run lost its publish step to a deadlock sends PublishAllXml itself: again after a victim, once after a 503.
// The pcf upgrade pins the project's dependencies and exits 1, since the project it was given has no node_modules to build with.
const PUBLISHES = Object.freeze({
  build: [5, 0],
  rebuild: [3, 0],
  'build, publish throttled': [6, 0],
  'build, reads throttled': [2, 0],
  'build, create throttled': [0, 1],
  teardown: [1, 0],
  'app create --publish': [1, 0],
  plan: [0, 0],
  'teardown plan': [0, 0],
  'dataverse.request PublishXml': [1, 0],
  'dataverse.request PublishXml answered 503': [1, 1],
  'entities.provision --apply': [1, 0],
  'direct publishArtifact': [1, 0],
  'direct publishArtifact answered 503': [1, 0],
  'direct publishArtifacts': [1, 0],
  'direct publishArtifacts answered 503': [1, 0],
});
const PCF_PUBLISHES = Object.freeze({
  'pcf-push published': [0, 0],
  'pcf-push publish deadlock, sent again': [2, 0],
  'pcf-push publish deadlock, answered 503': [1, 1],
  'pcf-upgrade --apply': [0, 1],
});

test('every route, from a cold start, asks exactly what it asked before; a failed governed publish adds only the load that classifies it', { skip: noBase }, async () => {
  assert.deepEqual(Object.keys(fixture), [...ROUTES.map((r) => r.name), ...PCF_ROUTES.map((r) => r.name)]);
  const tip = await trace();
  assert.deepEqual(differences(fixture, tip), [], 'each part of each route is the base\'s');
  assert.deepEqual(tip.plan.waits, [['timeout scripts/host/windows-folder-acl.js', 1000]], 'the plan\'s one wait');
  // What is compared is what was sent and how each process ended.
  assert.deepEqual(Object.fromEntries(ROUTES.map((r) => [r.name, [publishes(tip[r.name]), tip[r.name].exit.status]])), PUBLISHES);
  assert.deepEqual(Object.fromEntries(PCF_ROUTES.map((r) => [r.name, [tip[r.name].stream.filter(isPublishAll).length, tip[r.name].exit.status]])), PCF_PUBLISHES);
  // A push that publishes leaves a receipt whose Node version was verified before it was replaced; no pcf route has an unverified one.
  for (const route of PCF_ROUTES) assert.deepEqual(tip[route.name].unverified, [], `${route.name}: every receipt verified`);
  for (const name of ['pcf-push published', 'pcf-push publish deadlock, sent again']) {
    assert.deepEqual(tip[name].tree.filter(([file]) => file.endsWith('/pcf-receipt.json')).map(([, digest]) => digest.slice(0, 8)), ['receipt:'], `${name}: the receipt as left`);
  }
  // The module that classifies a failed governed answer is loaded once on the faulted route, after its failed answer, and nowhere else.
  const loads = (parts) => parts.modules.filter((m) => m[0] === LAZY);
  for (const route of ROUTES) {
    if (route.faulted) {
      assert.equal(loads(tip[route.name]).length, 1, `${route.name}: one load of ${LAZY}`);
      assert.ok(lazyLoadOf(tip[route.name].modules) >= 0, `${route.name}: ${LAZY} is loaded after a failed answer: ${JSON.stringify(loads(tip[route.name]))}`);
    } else {
      assert.deepEqual(loads(tip[route.name]), [], `${route.name}: ${LAZY} is not loaded`);
    }
  }
});

// The comparison sees one more of anything: a module loaded once more, a member of the HTTP client read once more, or one more POST, is a
// different trace, and only the part that holds it differs. On the faulted route a second load of the classifying module, or that load
// made before any answer failed, is a difference too.
test('one more load, one more read of the HTTP client, or one more POST is a different trace from the base\'s', { skip: noBase }, async () => {
  const tip = await trace();
  const changed = (name, part, at, entry) => {
    const copy = JSON.parse(JSON.stringify(tip));
    copy[name][part].splice(at, 0, entry);
    return differences(fixture, copy);
  };
  // A load: the build loads the classifying module after its last answer, as a faulted route does.
  const last = tip.build.modules[tip.build.modules.length - 1];
  assert.deepEqual(changed('build', 'modules', tip.build.modules.length, [LAZY, last[1], 503]), ['build modules']);
  const throttled = 'build, publish throttled';
  const lazy = lazyLoadOf(tip[throttled].modules);
  assert.ok(lazy >= 0, 'the throttled build loads the classifying module after its refusal');
  assert.deepEqual(changed(throttled, 'modules', lazy, tip[throttled].modules[lazy]), [`${throttled} modules`]);
  const early = JSON.parse(JSON.stringify(tip));
  early[throttled].modules[lazy] = [LAZY, 0, null];
  assert.deepEqual(differences(fixture, early), [`${throttled} modules`]);
  // A getter.
  const read = tip.build.client.findIndex((entry) => / get postRaw$/.test(entry));
  assert.ok(read >= 0, 'the build reads the client\'s postRaw');
  assert.deepEqual(changed('build', 'client', read, tip.build.client[read]), ['build client']);
  // A POST, on a command-line route and on a pcf command.
  const name = 'dataverse.request PublishXml answered 503';
  const publish = tip[name].stream.findIndex(isPublish);
  assert.ok(publish >= 0, 'the raw request sends its publish');
  assert.deepEqual(changed(name, 'stream', publish, tip[name].stream[publish]), [`${name} stream`]);
  const push = 'pcf-push publish deadlock, answered 503';
  const sent = tip[push].stream.findIndex(isPublishAll);
  assert.ok(sent >= 0, 'the push sends its publish');
  assert.deepEqual(changed(push, 'stream', sent, tip[push].stream[sent]), [`${push} stream`]);
});

// The trace observes and changes nothing: the route run without its first preload sends, writes, prints and ends exactly as traced.
test('a route traced and the same route untraced send, write, print and end the same', async () => {
  const tip = await trace();
  const route = ROUTES.find((r) => r.name === 'app create --publish');
  const plain = await traceRoute(route, makeTempDir('publish-route-untraced-'), { preload: false });
  assert.deepEqual(plain.stream, tip[route.name].stream);
  assert.deepEqual(plain.exit, tip[route.name].exit);
});

test('only a well-formed Linux start on the traced process owner record is normalized', () => {
  const token = '11111111-2222-3333-4444-555555555555';
  const event = (start, rest = {}) => ({ ev: 'mark', op: 'writeFileSync', path: '<tempdir-1>/.owner.json.<pid>.tvfby7bag2.tmp',
    data: { text: JSON.stringify({ v: 1, pid: '<pid>', at: 10, host: 'oracle-host', platform: 'linux', ns: 'pid:[42]', start, ...rest }) } });
  const valid = normalizeOwnerStart(event(`${token}:123`));
  assert.deepEqual(valid, event('<start>'));
  assert.deepEqual(normalizeOwnerStart(event(`${token}:456`)), valid);
  for (const bad of [event(undefined), event(`${token}:123x`), event(`${token}:123`, { pid: 17 }),
    event(`${token}:123`, { host: 'another-host' }), { ...event(`${token}:123`), path: '<tempdir-1>/other.json' }]) {
    assert.notDeepEqual(normalizeOwnerStart(bad), valid);
  }
});

// The pcf comparison digests the Node version a push records as a placeholder in one place only: the verified `tool.node` value of the
// project's receipt and of the staged file proven renamed to it. Each run below is a push's writes as the trace holds them: the staged
// receipt written through one descriptor (in the chunks given), its rename, another file, and the files the run left.
const RECEIPT = path.join('<work>', 'project', 'pcf-receipt.json');
const STAGED = path.join('<work>', 'project', '.pcf-receipt-<pid>-1735732800004-92ddef1.tmp');
const OTHER = path.join('<work>', 'project', 'notes.json');
const receiptOf = (version, tool = { pac: 'pac pcf push', node: version }) => `${JSON.stringify({ schemaVersion: 1, tool, registered: { ok: true } }, null, 2)}\n`;
function pushRun(version, { text = receiptOf(version), cuts = [], other = '{}\n', orphan = null } = {}) {
  const bytes = Buffer.from(text);
  const bounds = [0, ...cuts, bytes.length];
  const stream = [['open', STAGED, 'wx'], ...bounds.slice(1).map((end, i) => ['write-fd', STAGED, bytes.subarray(bounds[i], end), 1]), ['rename', STAGED, RECEIPT], ['write', OTHER, Buffer.from(other)]];
  if (orphan) stream.push(['write', path.join('<work>', 'project', '.pcf-receipt-<pid>-1735732800009-5a.tmp'), Buffer.from(orphan)]);
  const digested = receipts.digestStream(stream, { version, receipt: RECEIPT });
  const left = (file, data) => receipts.digestFile(file, Buffer.from(data), { version, proven: digested.proven, unverified: digested.unverified });
  return { stream: digested.stream, tree: [left(RECEIPT, text), left(OTHER, other)], unverified: digested.unverified };
}
const A = 'v26.13.0';
const B = 'v20.20.2';

test('the pcf comparison replaces only the receipt\'s verified tool.node value, and any other change to the bytes is a difference', () => {
  // The same push on two Node versions is the same trace; the receipt is verified, in its staged write and as left.
  const genuine = pushRun(A);
  assert.deepEqual(pushRun(B), genuine);
  assert.deepEqual(genuine.unverified, []);
  assert.match(genuine.stream[1][2], /^receipt:/);
  assert.match(genuine.tree[0], /^receipt:/);
  const differs = (a, b, what) => assert.notDeepEqual(a, b, what);
  const unverified = (run, what) => assert.notDeepEqual(run.unverified, [], what);
  // The runtime's version anywhere but the receipt's tool.node value is compared as raw bytes.
  differs(pushRun(A, { other: `{"tool":{"node":${JSON.stringify(A)}}}\n` }), pushRun(B, { other: `{"tool":{"node":${JSON.stringify(B)}}}\n` }), 'a file other than the receipt holding the version');
  differs(pushRun(A, { text: receiptOf(A, { pac: 'pac pcf push', node: A, runtime: A }) }), pushRun(B, { text: receiptOf(B, { pac: 'pac pcf push', node: B, runtime: B }) }), 'a sibling of tool.node holding the version');
  differs(pushRun(A, { orphan: receiptOf(A) }), pushRun(B, { orphan: receiptOf(B) }), 'a staged receipt never renamed');
  // Every byte around the value is compared as written.
  differs(pushRun(A, { text: receiptOf(A).replace(`"node": "${A}"`, `"node":  "${A}"`) }), genuine, 'the spaces around the value');
  differs(pushRun(A, { cuts: [10] }), genuine, 'the same receipt written in two chunks');
  // A receipt whose tool.node cannot be verified is a difference itself, and nothing in it is replaced.
  unverified(pushRun(A, { text: receiptOf('v0.0.0') }), 'a tool.node that is not the runtime\'s version');
  unverified(pushRun(A, { text: receiptOf(A).replace(`"${A}"`, `"${A.replace('.', '\\u002e')}"`) }), 'the version written with an escape');
  unverified(pushRun(A, { text: receiptOf(A).replace('"node"', '"no\\u0064e"') }), 'the node key written with an escape');
  unverified(pushRun(A, { text: receiptOf(A).replace('"pac"', '"node"') }), 'a second node key');
  unverified(pushRun(A, { text: receiptOf(A).replace('"registered"', '"tool"') }), 'a second tool key');
  unverified(pushRun(A, { text: receiptOf(A, { pac: 'pac pcf push', node: '<node-version>' }) }), 'the placeholder itself as tool.node');
  const inside = Buffer.from(receiptOf(A)).indexOf(A) + 2;
  unverified(pushRun(A, { cuts: [inside] }), 'a chunk boundary inside the value');
  // The placeholder written literally is a byte like any other.
  differs(pushRun(A, { other: '"<node-version>"\n' }), pushRun(A, { other: `${JSON.stringify(A)}\n` }), 'the literal placeholder in another file');
});
