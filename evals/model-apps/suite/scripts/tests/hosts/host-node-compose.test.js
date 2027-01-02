'use strict'; // @test area=hosts layer=unit kind=pin
// The Node host's ports composed the way the engine composes a host (engine/ports/capabilities.js composeHost): each adapter in
// scripts/host/node/ is offered, each passes its checker (a port that failed it would have no view and offer nothing), and what the
// local profile still lacks is named — the ports no Node adapter exists for yet. None of this is wired: no caller composes these
// adapters today. The default records grant is pinned (the needs name families, not grant actions). And no port, nor anything
// one of its methods answers or lends, hands out a raw Node object (a Buffer, a file-system Stats or Dirent, an
// event emitter or stream, a child process), which a hosted runtime could not give.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Stream } = require('node:stream');
const { ChildProcess } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { composeHost } = require('../../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { ADMISSION, ADMISSION_FACTS, OPERATION_FACTS, LATER_FACTS, admissionNeeds, laterNeeds, satisfies } = require('../../../../../../plugins/model-apps/engine/ports/requirements.js');
const { createNodeSources } = require('../../../../../../plugins/model-apps/scripts/host/node/sources.js');
const { createNodeHttp } = require('../../../../../../plugins/model-apps/scripts/host/node/http.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { createNodeEntropy } = require('../../../../../../plugins/model-apps/scripts/host/node/entropy.js');
const { createNodeStorage } = require('../../../../../../plugins/model-apps/scripts/host/node/storage.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { RECORD_NAMESPACE } = require('../../../../../../plugins/model-apps/engine/ports/records-namespace.js');

const BASE = makeTempDir('node-compose-');
const BINDING = Object.freeze({ tenant: 'tenant-1', subject: 'subject-1', generation: 'sign-in-1' });

function nodeHost(records = {}) {
  const workspace = path.join(BASE, `workspace-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'app-spec.json'), '{}\n');
  fs.writeFileSync(path.join(workspace, 'last-applied.json'), '{"schemaVersion":1}\n');
  const clock = createNodeClock();
  return {
    workspace,
    ports: {
      sources: createNodeSources({ root: workspace, profile: 'local' }).port,
      http: createNodeHttp({ clock, maxInFlightBytes: 1_000_000, allow: { dataverse: [] }, credentials: 'host', binding: BINDING, sign: () => 'Bearer x' }),
      clock,
      entropy: createNodeEntropy(),
      storage: createNodeStorage({ profile: 'local', workspaceDir: workspace }).port,
      records: createNodeRecords({ root: workspace, clock, ...records }).port,
      cancel: createNodeCancel().signal,
      url: createNodeUrl(),
    },
  };
}

// The ports the engine names that have no Node adapter yet. A port added here must come with its adapter in scripts/host/node/.
const NOT_YET = Object.freeze(['sdk', 'compiler', 'authority', 'staging', 'grant', 'warn', 'progress']);
// The local profile with every feature on: a folder input, the local record features, a live plan, a build with pages to compile
// into an app that exists, a read that meets an ambiguous navigation. Each operation is given exactly the facts it takes.
const POOL = Object.freeze({ input: 'folder', profile: 'local', localRecordFeatures: true, livePlan: true, pagesPhase: true, specPages: true, appExists: true, ambiguousPageNavigation: true });
const factsOf = (...schemas) => Object.fromEntries(schemas.flatMap((schema) => Object.keys(schema || {})).map((key) => [key, POOL[key]]));
// What each operation of the local profile still needs that the Node host does not offer (see the test below).
const LACKS = Object.freeze({
  'spec.validate': [], 'spec.lint': [], 'spec.render': [],
  'app.plan': ['sdk'],
  'app.build': ['sdk', 'authority', 'compiler'],
  'app.verify': ['sdk'],
  'app.read': ['sdk', 'staging download', 'compiler'],
  'app.teardown.plan': ['sdk'],
  'app.teardown': ['sdk', 'authority'],
  'data.plan': ['sdk'],
  'app.list': ['sdk'], // as a hosted engine runs it, as for data.plan: the command line's own list takes the environment port and no SDK
  'data.add': ['sdk', 'authority'],
});
const missingPorts = (views) => Object.keys(views).filter((key) => !views[key]).sort();
function lackingOf(offers) {
  const unmet = (needs) => needs.filter((need) => !offers.some((offer) => satisfies(offer, need)))
    .map((need) => need.capability + (need.families ? ` ${Object.entries(need.families).map(([f, u]) => `${f}:${u}`).join(',')}` : '') + (need.purpose ? ` ${need.purpose}` : ''));
  return Object.fromEntries(Object.keys(ADMISSION).map((op) => [op, [...unmet(admissionNeeds(op, factsOf(ADMISSION_FACTS, OPERATION_FACTS[op]))), ...unmet(laterNeeds(op, factsOf(ADMISSION_FACTS, OPERATION_FACTS[op], LATER_FACTS[op])))]]));
}

test('composed: every Node adapter is taken by its checker and offers what it declares; the ports with no Node adapter are the ones named', () => {
  const { ports } = nodeHost();
  const { views, offers } = composeHost(ports);
  for (const key of Object.keys(ports)) assert.ok(views[key], `the ${key} adapter passes its checker`);
  assert.deepEqual(missingPorts(views), [...NOT_YET].sort());
  const summary = offers.map((o) => [o.capability, o.audience || o.purpose || ''].filter(Boolean).join(' '));
  assert.deepEqual(summary, [
    'sources', 'http dataverse', 'credentials dataverse', 'clock', 'entropy',
    ...views.storage.purposes.map((p) => `storage ${p}`), 'records',
  ]);
  assert.ok(['scratch', 'apply', 'preview', 'isolated-read'].every((p) => views.storage.purposes.includes(p)), 'the local storage purposes');
  const records = offers.find((o) => o.capability === 'records');
  assert.deepEqual({ persistent: records.persistent, coordination: records.coordination, families: records.families },
    { persistent: true, coordination: 'workspace', families: { record: 'upsert', snapshot: 'upsert', app: 'none', pages: 'none' } });
  // The grant a page writer needs is pinned here, not by the needs below: the default Node grant is every unguarded action the
  // namespace names, on every kind it names them for.
  assert.deepEqual(views.records.unguarded, Object.fromEntries(RECORD_NAMESPACE.filter((row) => row.unguarded.length).map((row) => [row.kind, [...row.unguarded]])));
  assert.deepEqual(views.records.unguarded, { 'distrust-marker': ['create', 'retire'], 'page-ownership': ['create-if-absent', 'retire'], 'page-published': ['replace'], 'deployed-baseline': ['replace'] });
});

// What each operation of the local profile still needs that the Node host does not offer: the SDK and the authority for every
// operation that changes a target, the compiler for a build with pages and a read that must resolve a navigation, the staging
// for a read. The records needs are met: the app and pages scopes are offered as leases ('none' writes a lock serves), the
// record and snapshot families as whole upserts. The table is pinned so a port added later shows here as a need met. The needs
// name record families, not unguarded actions: a records port granted no page action at all leaves the table as it is, so the table
// says nothing of the grant (the test above pins it).
test('composed: what the local profile still lacks from the Node host, operation by operation', () => {
  assert.deepEqual(lackingOf(composeHost(nodeHost().ports).offers), LACKS);
  assert.deepEqual(lackingOf(composeHost(nodeHost({ unguarded: {} }).ports).offers), LACKS, 'the needs do not see the grant');
});

// A ratchet: a port may leave the "no Node adapter yet" list and a need may leave an operation's lacks, never join them — a new
// port the engine names, or a need the local profile newly lacks, comes with its Node adapter in the same change.
test('composed: the ports with no Node adapter, and each operation\'s lacks, only shrink', () => {
  const { views, offers } = composeHost(nodeHost().ports);
  assert.deepEqual(missingPorts(views).filter((key) => !NOT_YET.includes(key)), [], 'a port the engine names with no Node adapter');
  const lacking = lackingOf(offers);
  assert.deepEqual(Object.keys(lacking).filter((op) => !(op in LACKS)), [], 'an operation with no pinned lacks');
  for (const [op, needs] of Object.entries(lacking)) assert.deepEqual(needs.filter((need) => !LACKS[op].includes(need)), [], `${op} lacks more than before`);
});

// A raw Node object anywhere in a view, or in what a read answers: walked through own properties and prototypes' getters are not
// called; functions are not called. A Uint8Array is what a port hands out for bytes, never its Buffer subclass.
function nodeObjectsIn(value, where, seen = new Set(), found = []) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return found;
  seen.add(value);
  if (Buffer.isBuffer(value) || value instanceof fs.Stats || value instanceof fs.Dirent || value instanceof EventEmitter
    || value instanceof Stream || value instanceof ChildProcess) found.push(`${where} (${value.constructor && value.constructor.name})`);
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d && 'value' in d) nodeObjectsIn(d.value, `${where}.${String(key)}`, seen, found);
  }
  return found;
}

// Every method a view offers, called once the way a caller would, each answer — and each handle a call lends, before it is
// released — kept to be walked. What a call opens is closed here: the source snapshot and every storage handle are released, the
// leases end with their callbacks and the cancel subscription is undone. The records it writes are removed or retired again, but
// for the published pages, which no grant retires (a later build replaces them).
const APP = 'contoso_app';
const HEX = 'a'.repeat(64);
const utf8 = (text) => new TextEncoder().encode(text);
async function everyAnswer(views) {
  const answers = {};
  const keep = async (key, value) => { answers[key] = await value; return answers[key]; };
  const snapshot = await keep('sources.snapshot', views.sources.snapshot({ spec: 'app-spec.json', include: [], prefixes: [] }));
  if (snapshot.kind === 'handle') {
    await keep('sources.read', snapshot.read('app-spec.json'));
    await keep('sources.list', snapshot.list(''));
    await keep('sources.release', snapshot.release());
  }
  for (const purpose of views.storage.purposes) {
    const handle = await keep(`storage.open ${purpose}`, views.storage.open({ role: purpose === 'scratch' ? 'scratch' : 'provision', purpose }));
    const store = handle.storage;
    const at = (method) => `storage ${purpose}.${method}`;
    if (store.ensureContainer) await keep(at('ensureContainer'), store.ensureContainer(['compose']));
    await keep(at('writeTextAtomic'), store.writeTextAtomic(['compose', 'x.txt'], 'x'));
    await keep(at('readText'), store.readText(['compose', 'x.txt']));
    if (store.exists) await keep(at('exists'), store.exists(['compose', 'x.txt']));
    await keep(at('deleteFile'), store.deleteFile(['compose', 'x.txt']));
    await keep(at('deleteByPrefix'), store.deleteByPrefix(['compose']));
    await keep(at('release'), handle.release());
  }
  await keep('clock.now', views.clock.now());
  await keep('clock.sleep', views.clock.sleep(0, { cancel: views.cancel }));
  await keep('entropy.uuid', views.entropy.uuid());
  await keep('entropy.bytes', views.entropy.bytes(8));
  await keep('cancel.isCancelled', views.cancel.isCancelled());
  const undo = await keep('cancel.subscribe', views.cancel.subscribe(() => {}));
  undo();
  await keep('url.parse', views.url.parse('https://contoso.crm.dynamics.com/api/data/v9.2/'));
  // An origin the port does not allow: answered without a connection.
  await keep('http.send', views.http.send({ method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/', headers: {}, audience: 'dataverse',
    deadlineMs: views.clock.now() + 1000, maxResponseBytes: 0, cancel: views.cancel }));
  const records = views.records;
  await keep('records.read', records.read('last-applied.json'));
  await keep('records.probe', records.probe('last-applied.json'));
  await keep('records.list', records.list('last-applied'));
  await keep('records.createExclusive', records.createExclusive('compose/receipt', utf8('one')));
  await keep('records.withLease', records.withLease('compose/receipt', { family: 'record' }, async (lease) => {
    answers['records.lease'] = lease;
    await keep('records.replaceUnderLease', records.replaceUnderLease(lease, 'compose/receipt', utf8('two')));
    return keep('records.removeUnderLease', records.removeUnderLease(lease, 'compose/receipt'));
  }));
  await keep('records.withLease pages', records.withLease(APP, { family: 'pages' }, async (lease) => {
    const owned = `page-ownership.created.${HEX}.json`;
    await keep('records.publish create-if-absent', records.publish(owned, utf8('{}'), { action: 'create-if-absent', under: lease }));
    await keep('records.publish replace under', records.publish(`page-published.${HEX}.json`, utf8('{}'), { action: 'replace', under: lease }));
    return keep('records.retire under', records.retire(owned, { under: lease }));
  }));
  await keep('records.publish replace', records.publish('last-applied.json', utf8('{"schemaVersion":1}\n'), { action: 'replace' }));
  const stamp = await keep('records.owner.stamp', records.owner.stamp());
  await keep('records.owner.judge', records.owner.judge(stamp));
  await keep('records.owner.expired', records.owner.expired(0, 1));
  const marker = await keep('records.owner.uniqueName', records.owner.uniqueName('distrust-marker'));
  await keep('records.publish create', records.publish(marker.name, utf8(JSON.stringify({ id: marker.id })), { action: 'create' }));
  await keep('records.retire', records.retire(marker.name));
  return answers;
}

test('composed: no view, and nothing any of its methods answers or lends, is a raw Node object', async () => {
  const { ports } = nodeHost();
  const { views } = composeHost(ports);
  // The walk finds what it is for: a Buffer deep in a frozen answer, a Stats, an emitter.
  assert.deepEqual(nodeObjectsIn(Object.freeze({ a: { b: Buffer.from('x') }, s: fs.statSync(BASE), e: new EventEmitter() }), 'planted'), ['planted.a.b (Buffer)', 'planted.s (Stats)', 'planted.e (EventEmitter)']);
  assert.deepEqual(nodeObjectsIn(views, 'views'), []);
  const answers = await everyAnswer(views);
  const called = Object.keys(views).filter((port) => views[port]).flatMap((port) => Object.entries(views[port]).filter(([, v]) => typeof v === 'function').map(([m]) => `${port}.${m}`))
    .concat(Object.keys(views.records.owner).map((m) => `records.owner.${m}`));
  assert.deepEqual(called.filter((m) => !Object.keys(answers).some((key) => key === m || key.startsWith(`${m} `))), [], 'every method of every view is called');
  for (const key of ['storage.open apply', 'storage apply.readText', 'records.read', 'records.createExclusive', 'records.withLease pages', 'records.publish create', 'http.send']) assert.ok(answers[key] !== undefined, `${key} answered`);
  assert.ok(answers['records.read'].bytes instanceof Uint8Array, 'a record read answers bytes');
  assert.ok(answers['entropy.bytes'] instanceof Uint8Array && answers['entropy.bytes'].length === 8, 'entropy answers its bytes');
  assert.deepEqual(['createExclusive', 'withLease', 'withLease pages', 'publish create', 'publish replace', 'retire'].map((m) => answers[`records.${m}`].kind),
    ['done', 'held', 'held', 'done', 'done', 'done'], 'the records calls did what they were asked');
  assert.equal(answers['storage apply.readText'], 'x');
  assert.deepEqual(nodeObjectsIn(answers, 'answers'), []);
});

test('composed: a raw Node object handed out by a port fails the walk — a Buffer from entropy', async () => {
  const { ports } = nodeHost();
  const real = ports.entropy;
  const { views } = composeHost({ ...ports, entropy: { uuid: () => real.uuid(), bytes: (n) => Buffer.from(real.bytes(n)) } });
  assert.deepEqual(nodeObjectsIn(await everyAnswer(views), 'answers'), ['answers.entropy.bytes (Buffer)']);
});
