'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/ports/requirements.js: the two requirement tables. The expected needs are written out again here as plain reasoning
// over the facts — never read from the module's own lists — and every operation is checked under every combination of facts.
// The host offers used to probe `missing*` are spelled out here too, so a need the implementation forgot to list (a capability,
// an audience, a records family or a write level it does not know) fails by name instead of passing by omission.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ADMISSION_FACTS, OPERATION_FACTS, LATER_FACTS, LATER_POINTS, ADMISSION, LATER, PREDICATES,
  admissionNeeds, laterNeeds, laterNeedsAt, missingAtAdmission, missingLater, missingLaterAt, satisfies,
} = require('../../../../../plugins/model-apps/engine/ports/requirements.js');
const { capabilitiesOf } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createMemoryHost } = require('./helpers/memory-host.js');

const OPS = ['spec.validate', 'spec.lint', 'spec.render', 'app.plan', 'app.build', 'app.verify', 'app.read', 'app.teardown.plan', 'app.teardown', 'data.plan', 'app.list', 'data.add'];
const MUTATES = new Set(['app.build', 'app.teardown', 'data.add']);
const SHA = 'a'.repeat(64);

const records = (families, extra = {}) => ({ capability: 'records', persistent: true, coordination: 'workspace', families, ...extra });
const storage = (purpose) => ({ capability: 'storage', purpose });
const TARGET = [
  { capability: 'sdk' }, { capability: 'http', audience: 'dataverse' }, { capability: 'credentials', audience: 'dataverse' },
  { capability: 'clock' }, { capability: 'entropy' },
];

// The facts each operation is admitted with, and the later facts it learns, with the point each becomes known at — written out.
const COMMON_KEYS = ['input', 'profile', 'localRecordFeatures'];
const OWN_KEYS = { 'app.plan': ['livePlan'], 'app.build': ['pagesPhase'] };
const LATER_KEYS = { 'app.build': { specPages: 'spec', appExists: 'target' }, 'app.read': { ambiguousPageNavigation: 'metadata' } };
const POINTS = ['spec', 'target', 'metadata'];
const admissionKeys = (op) => [...COMMON_KEYS, ...(OWN_KEYS[op] || [])];
const keysAt = (op, point) => [...admissionKeys(op), ...Object.entries(LATER_KEYS[op] || {}).filter(([, at]) => POINTS.indexOf(at) <= POINTS.indexOf(point)).map(([k]) => k)];
const allKeys = (op) => [...admissionKeys(op), ...Object.keys(LATER_KEYS[op] || {})];

// What admission can know before any read: the input form, the profile, the admitted features, and the operation's own options —
// whether a plan is live, whether a build's phase selection includes the pages phase.
function expectedAtAdmission(op, f) {
  const out = [];
  if (f.input === 'folder') out.push({ capability: 'sources' });
  if (op.startsWith('spec.')) return out;
  // A plan with livePlan: false is the spec-only listing: it reads no target, so it needs none of the target set.
  if (!(op === 'app.plan' && f.livePlan === false)) out.push(...TARGET);
  const local = f.profile === 'local';
  switch (op) {
    case 'app.plan':
      out.push(storage('scratch'), storage('preview'));
      if (local && f.localRecordFeatures) out.push(records({ record: 'read' }));
      break;
    case 'app.build':
      out.push(storage('scratch'), { capability: 'authority' });
      out.push(local ? storage('apply') : storage('preview'));
      if (local) out.push(records({ app: 'lock', record: 'upsert', snapshot: 'upsert' }));
      if (local && f.localRecordFeatures) out.push(records({ record: 'read' }));
      break;
    case 'app.verify':
      // Its local baseline is the last-applied spec, and a managed form's verification reads the managed binding manifest —
      // not the apply snapshot.
      out.push(storage('isolated-read'));
      if (local) out.push(records({ record: 'read' }, { reads: ['last-applied.json', 'managed-bindings.<sha256>.json'] }));
      break;
    case 'app.read':
      out.push(storage('scratch'));
      if (local) out.push({ capability: 'staging', purpose: 'download' });
      break;
    case 'app.teardown.plan':
      out.push(storage('scratch'));
      if (local) out.push(records({}, { reads: ['page-ownership.<kind>.<sha256>.json'] }));
      break;
    case 'app.teardown':
      // The fence is erected before the first delete, on an empty workspace too: the first tombstone is CREATED, and the
      // snapshot is removed once the teardown is confirmed. A replace-only snapshot family cannot do either.
      out.push(storage('scratch'), { capability: 'authority' });
      if (local) out.push(records({ app: 'lock', record: 'replace', snapshot: 'upsert' }));
      break;
    case 'data.plan':
    case 'app.list':
      out.push(storage('scratch'));
      break;
    case 'data.add':
      out.push(storage('scratch'), { capability: 'authority' });
      break;
    default:
      throw new Error(`no expectation for ${op}`);
  }
  return out;
}

// What only becomes known later. A build compiles only when its pages phase is selected AND the spec has pages (after the spec);
// it takes the pages lease under `local` whenever its pages phase is selected and there are pages to write OR an existing app
// whose old pages it must inspect or remove — known after the spec when the spec has pages, else after the live app state is read,
// and either way before any mutation. Reading an app needs the compiler when a metadata read met an ambiguous page navigation.
function expectedLater(op, f) {
  const out = [];
  if (op === 'app.build' && f.pagesPhase) {
    if (f.specPages) out.push({ capability: 'compiler', after: 'spec' });
    if (f.profile === 'local' && f.specPages) out.push({ ...records({ pages: 'lock' }), after: 'spec' });
    if (f.profile === 'local' && !f.specPages && f.appExists) out.push({ ...records({ pages: 'lock' }), after: 'target' });
  }
  if (op === 'app.read' && f.ambiguousPageNavigation) out.push({ capability: 'compiler', after: 'metadata' });
  return out;
}

const VALUES = {
  input: ['inline', 'folder', 'none'], profile: ['local', 'hosting'], localRecordFeatures: [true, false], livePlan: [true, false],
  pagesPhase: [true, false], specPages: [true, false], appExists: [true, false], ambiguousPageNavigation: [true, false],
};
function* combos(keys) {
  function* walk(i, acc) {
    if (i === keys.length) { yield { ...acc }; return; }
    for (const value of VALUES[keys[i]]) yield* walk(i + 1, { ...acc, [keys[i]]: value });
  }
  yield* walk(0, {});
}
const canon = (needs) => needs.map((n) => JSON.stringify(n, Object.keys(n).sort().concat(Object.keys(n.families || {}).sort()))).sort();
const pick = (f, keys) => Object.fromEntries(keys.map((k) => [k, f[k]]));

// A host that offers everything any row can need, written out by hand.
const FULL = Object.freeze([
  { capability: 'sources' }, ...TARGET,
  storage('apply'), storage('preview'), storage('isolated-read'), storage('scratch'),
  { capability: 'records', persistent: true, coordination: 'workspace', families: { record: 'upsert', app: 'none', pages: 'none', snapshot: 'upsert' } },
  { capability: 'staging', purpose: 'download', limits: { maxEntries: 100, maxTotalBytes: 1_000_000 } }, { capability: 'compiler' }, { capability: 'authority' },
]);

test('the facts are split: admission knows the input, the profile, the features and the operation\'s own options; the rest comes later, each at its point', () => {
  assert.deepEqual(Object.keys(ADMISSION_FACTS).sort(), [...COMMON_KEYS].sort());
  assert.deepEqual(Object.fromEntries(Object.entries(OPERATION_FACTS).map(([op, facts]) => [op, Object.keys(facts)])), OWN_KEYS);
  assert.deepEqual(Object.fromEntries(Object.entries(LATER_FACTS).map(([op, facts]) => [op, Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, v.after]))])), LATER_KEYS);
  assert.deepEqual([...LATER_POINTS], POINTS);
  const facts = { input: 'inline', profile: 'local', localRecordFeatures: false };
  assert.throws(() => admissionNeeds('app.read', { ...facts, ambiguousPageNavigation: true }), TypeError, 'a later fact is not admitted early');
  assert.throws(() => admissionNeeds('app.build', { ...facts, pagesPhase: true, specPages: true }), TypeError);
  assert.throws(() => admissionNeeds('app.build', facts), TypeError, 'the build\'s phase selection is an admission fact');
  assert.throws(() => admissionNeeds('app.verify', { ...facts, livePlan: true }), TypeError, 'an option of another operation');
  assert.throws(() => laterNeedsAt('app.build', 'spec', { ...facts, pagesPhase: true, specPages: true, appExists: true }), TypeError, 'the live app state is not known at the spec');
  assert.throws(() => laterNeedsAt('app.build', 'metadata', { ...facts, pagesPhase: true, specPages: true, appExists: true }), TypeError, 'a point the build does not have');
});

test('every condition reads only facts known where its row is checked', () => {
  const known = (op, point) => new Set(point === null ? admissionKeys(op) : keysAt(op, point));
  for (const op of OPS) {
    for (const r of ADMISSION[op].needs) for (const fact of PREDICATES[r.when].reads) assert.ok(known(op, null).has(fact), `${op} ${r.when} reads ${fact} at admission`);
    for (const r of LATER[op].needs) for (const fact of PREDICATES[r.when].reads) assert.ok(known(op, r.after).has(fact), `${op} ${r.when} reads ${fact} at ${r.after}`);
  }
});

test('the admission table holds the eleven operations, and exactly the three that mutate', () => {
  assert.deepEqual(Object.keys(ADMISSION).sort(), [...OPS].sort());
  for (const op of OPS) assert.equal(ADMISSION[op].mutates, MUTATES.has(op), op);
  assert.deepEqual(Object.keys(LATER).sort(), [...OPS].sort());
});

test('admission: every operation, under every combination of its admission facts, needs exactly the expected qualified needs', () => {
  let cases = 0;
  for (const op of OPS) {
    for (const facts of combos(admissionKeys(op))) {
      assert.deepEqual(canon([...admissionNeeds(op, facts)]), canon(expectedAtAdmission(op, facts)), `${op} ${JSON.stringify(facts)}`);
      cases += 1;
    }
  }
  assert.equal(cases, OPS.length * 12 + 2 * 12);
});

test('later: every operation, under every combination of all its facts, needs exactly the expected later needs, each saying when', () => {
  for (const op of OPS) {
    for (const facts of combos(allKeys(op))) {
      assert.deepEqual(canon([...laterNeeds(op, facts)]), canon(expectedLater(op, facts)), `${op} ${JSON.stringify(facts)}`);
      // At each point, with only the facts known there, exactly the needs checked at that point.
      for (const point of POINTS.filter((p) => !LATER_KEYS[op] || Object.values(LATER_KEYS[op]).includes(p))) {
        if (!LATER_KEYS[op]) { assert.throws(() => laterNeedsAt(op, point, pick(facts, admissionKeys(op))), TypeError, `${op} has no later point`); continue; }
        const at = expectedLater(op, facts).filter((n) => n.after === point);
        assert.deepEqual(canon([...laterNeedsAt(op, point, pick(facts, keysAt(op, point)))]), canon(at), `${op} at ${point} ${JSON.stringify(facts)}`);
      }
    }
  }
});

test('a build\'s compiler and its pages lease are separate facts: a skipped pages phase compiles nothing; an existing app takes the lease to clear its old pages', () => {
  const local = { input: 'none', profile: 'local', localRecordFeatures: false };
  assert.deepEqual([...laterNeedsAt('app.build', 'spec', { ...local, pagesPhase: false, specPages: true })], [], 'pages declared, pages phase not selected');
  assert.deepEqual([...laterNeedsAt('app.build', 'target', { ...local, pagesPhase: false, specPages: true, appExists: true })], []);
  const clearing = laterNeedsAt('app.build', 'target', { ...local, pagesPhase: true, specPages: false, appExists: true });
  assert.deepEqual(plainOf(clearing), [{ ...records({ pages: 'lock' }), after: 'target' }], 'no pages declared, an existing app');
  assert.equal(missingLaterAt('app.build', 'target', { ...local, pagesPhase: true, specPages: false, appExists: true }, FULL), null);
  const noPagesFamily = FULL.map((o) => (o.capability === 'records' ? { ...o, families: { record: 'upsert', app: 'none', snapshot: 'upsert' } } : o));
  assert.equal(missingLaterAt('app.build', 'target', { ...local, pagesPhase: true, specPages: false, appExists: true }, noPagesFamily).capability, 'records');
  assert.equal(missingLaterAt('app.build', 'target', { ...local, pagesPhase: true, specPages: false, appExists: false }, noPagesFamily), null, 'a new app with no pages takes no pages lease');
});
const plainOf = (list) => JSON.parse(JSON.stringify(list));

test('the full hand-written host satisfies every need; each offer withdrawn is reported exactly where a need depends on it', () => {
  for (const op of OPS) {
    for (const facts of combos(allKeys(op))) {
      const early = pick(facts, admissionKeys(op));
      assert.equal(missingAtAdmission(op, early, FULL), null, `${op} with everything`);
      assert.equal(missingLater(op, facts, FULL), null, `${op} later with everything`);
      for (let i = 0; i < FULL.length; i += 1) {
        const offer = FULL[i];
        const without = FULL.filter((_, j) => j !== i);
        const key = JSON.stringify(offer);
        const same = (n) => n.capability === offer.capability && (n.audience === undefined || n.audience === offer.audience) && (n.purpose === undefined || n.purpose === offer.purpose);
        const wantEarly = expectedAtAdmission(op, early).some(same);
        const wantLater = expectedLater(op, facts).some(same);
        const early1 = missingAtAdmission(op, early, without);
        const later1 = missingLater(op, facts, without);
        assert.equal(early1 !== null, wantEarly, `${op} without ${key} at admission ${JSON.stringify(early)}`);
        if (early1) assert.ok(same(early1), `${op}: reported ${JSON.stringify(early1)} for the withdrawn ${key}`);
        assert.equal(later1 !== null, wantLater, `${op} without ${key} later ${JSON.stringify(facts)}`);
        if (later1) assert.ok(same(later1), `${op}: reported ${JSON.stringify(later1)} later for the withdrawn ${key}`);
      }
    }
  }
});

test('records are qualified: persistence, coordination domain, families and each family\'s write level all count', () => {
  const local = { input: 'none', profile: 'local', localRecordFeatures: true };
  const factsOf = (op) => ({ ...local, ...(op === 'app.plan' ? { livePlan: true } : {}), ...(op === 'app.build' ? { pagesPhase: true } : {}) });
  const withRecords = (offer) => [...FULL.filter((o) => o.capability !== 'records'), offer];
  const base = FULL.find((o) => o.capability === 'records');
  const degraded = {
    'not persistent': { ...base, persistent: false },
    'one process only': { ...base, coordination: 'process' },
    'no coordination': { ...base, coordination: 'none' },
    'no snapshot family': { ...base, families: { record: 'upsert', app: 'none', pages: 'none' } },
    'no app lock': { ...base, families: { record: 'upsert', pages: 'none', snapshot: 'upsert' } },
    'record replaces only': { ...base, families: { ...base.families, record: 'replace' } },
    'snapshot replaces only': { ...base, families: { ...base.families, snapshot: 'replace' } },
    'snapshot writes nothing': { ...base, families: { ...base.families, snapshot: 'none' } },
  };
  // Written out per operation: which degradation leaves which local operation without what it needs.
  const refuses = {
    'app.plan': ['not persistent', 'one process only', 'no coordination'],
    'app.build': ['not persistent', 'one process only', 'no coordination', 'no snapshot family', 'no app lock', 'record replaces only', 'snapshot replaces only', 'snapshot writes nothing'],
    'app.verify': ['not persistent', 'one process only', 'no coordination'],
    'app.teardown.plan': ['not persistent', 'one process only', 'no coordination'],
    'app.teardown': ['not persistent', 'one process only', 'no coordination', 'no snapshot family', 'no app lock', 'snapshot replaces only', 'snapshot writes nothing'],
    'app.read': [], 'data.plan': [], 'app.list': [], 'data.add': [],
  };
  for (const [op, refused] of Object.entries(refuses)) {
    for (const [name, offer] of Object.entries(degraded)) {
      const missing = missingAtAdmission(op, factsOf(op), withRecords(offer));
      assert.equal(missing !== null && missing.capability === 'records', refused.includes(name), `${op}: ${name}`);
    }
  }
  assert.equal(missingAtAdmission('app.plan', factsOf('app.plan'), withRecords({ ...base, coordination: 'shared' })), null, 'a wider domain serves a narrower need');
  const pagesLock = { ...local, localRecordFeatures: false, pagesPhase: true, specPages: true, appExists: false };
  assert.equal(missingLater('app.build', pagesLock, withRecords({ ...base, families: { record: 'upsert', app: 'none', snapshot: 'upsert' } })).capability, 'records', 'pages need the pages lock');
});

test('records: an unguarded grant and the owner service are qualifiers — met only as offered, never substituted, never degraded', () => {
  const base = FULL.find((o) => o.capability === 'records');
  const granted = { ...base, unguarded: { 'distrust-marker': ['create', 'retire'] }, owner: true };
  const need = (extra) => ({ capability: 'records', persistent: true, coordination: 'workspace', families: {}, ...extra });
  const markers = need({ unguarded: { 'distrust-marker': ['create'] }, owner: true });
  assert.equal(satisfies(granted, markers), true);
  assert.equal(satisfies(base, markers), false, 'a store that writes every kind under a lease does not stand in for an unguarded create');
  assert.equal(satisfies({ ...granted, unguarded: { 'distrust-marker': ['retire'] } }, markers), false, 'retire is not create');
  assert.equal(satisfies({ ...granted, owner: false }, markers), false, 'no owner service');
  assert.equal(satisfies({ ...granted, owner: undefined }, need({ owner: true })), false);
  // And the reverse: an unguarded grant does not stand in for a leased family write.
  assert.equal(satisfies({ ...granted, families: { record: 'upsert', app: 'none', pages: 'none', snapshot: 'none' } }, need({ families: { snapshot: 'upsert' } })), false);
  assert.equal(satisfies(granted, need({})), true, 'a need that names neither is met by an offer that has both');
  // A kind written under an outer scope needs a store that gives one of its families as well as the grant.
  const pageNeed = need({ unguarded: { 'page-published': ['replace'] } });
  const pageOffer = { ...granted, unguarded: { 'page-published': ['replace'] } };
  assert.equal(satisfies(pageOffer, pageNeed), true);
  assert.equal(satisfies({ ...pageOffer, families: { record: 'upsert', app: 'none', snapshot: 'upsert' } }, pageNeed), false, 'no pages lease to write it under');
  assert.equal(satisfies({ ...pageOffer, unguarded: { 'deployed-baseline': ['replace'] }, families: { record: 'upsert' } }, { ...pageNeed, unguarded: { 'deployed-baseline': ['replace'] } }), true, 'a kind with no outer scope');
  for (const bad of [{ snapshot: ['create'] }, { 'distrust-marker': [] }, { 'distrust-marker': ['create', 'create'] }, { 'distrust-marker': ['replace'] }, null]) {
    assert.throws(() => missingAtAdmission('app.plan', { input: 'none', profile: 'local', localRecordFeatures: true, livePlan: true }, [...FULL.filter((o) => o.capability !== 'records'), { ...base, unguarded: bad }]), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => missingAtAdmission('app.plan', { input: 'none', profile: 'local', localRecordFeatures: true, livePlan: true }, [...FULL.filter((o) => o.capability !== 'records'), { ...base, owner: 'yes' }]), TypeError);
  const offers = capabilitiesOf(createMemoryHost({ records: { writes: 'under-lease', unguarded: { 'distrust-marker': ['create', 'retire'] }, owner: true } }).ports);
  const offered = offers.find((o) => o.capability === 'records');
  assert.deepEqual({ unguarded: { ...offered.unguarded }, owner: offered.owner }, { unguarded: { 'distrust-marker': ['create', 'retire'] }, owner: true });
  const plain = capabilitiesOf(createMemoryHost({ records: { writes: 'under-lease' } }).ports).find((o) => o.capability === 'records');
  assert.deepEqual(['unguarded' in plain, 'owner' in plain], [false, false], 'an offer is unchanged where the port grants neither');
});

test('a plan with livePlan: false reads no target: a host with no target set still serves it', () => {
  const offline = FULL.filter((o) => !['sdk', 'http', 'credentials', 'clock', 'entropy'].includes(o.capability));
  const facts = { input: 'inline', profile: 'local', localRecordFeatures: false };
  assert.equal(missingAtAdmission('app.plan', { ...facts, livePlan: false }, offline), null);
  assert.deepEqual(missingAtAdmission('app.plan', { ...facts, livePlan: true }, offline), { capability: 'sdk' });
});

test('http and credentials are needed for the target audience; storage and staging for their purpose: another serves nothing', () => {
  const facts = { input: 'inline', profile: 'hosting', localRecordFeatures: false };
  const other = FULL.map((o) => (o.audience ? { ...o, audience: 'graph' } : o));
  assert.deepEqual(missingAtAdmission('data.plan', facts, other), { capability: 'http', audience: 'dataverse' });
  assert.equal(satisfies({ capability: 'http', audience: 'graph' }, { capability: 'http', audience: 'dataverse' }), false);
  assert.equal(satisfies({ capability: 'storage', purpose: 'scratch' }, { capability: 'storage', purpose: 'preview' }), false);
  assert.throws(() => missingAtAdmission('app.read', { ...facts, profile: 'local' }, [{ capability: 'staging' }]), TypeError, 'a staging offer names its purpose and its bounds');
});

test('the memory host and a shaped SDK alone: a local app.read lacks its staging sink, a local app.build its persistent records', () => {
  const host = createMemoryHost();
  const offers = capabilitiesOf({ ...host.ports, sdk: { core: {}, attestation: { sha256: SHA, byteLength: 1 } } });
  const local = { input: 'none', profile: 'local', localRecordFeatures: false };
  assert.deepEqual(missingAtAdmission('app.read', local, offers), { capability: 'staging', purpose: 'download' });
  assert.equal(missingAtAdmission('app.build', { ...local, pagesPhase: false }, offers).capability, 'records');
  assert.equal(missingAtAdmission('data.plan', { ...local, profile: 'hosting' }, offers), null);
  host.assertDone();
});

test('an unknown operation, a malformed fact or a malformed offer list is the engine\'s own defect and throws', () => {
  const facts = { input: 'none', profile: 'local', localRecordFeatures: false };
  const plan = { ...facts, livePlan: true };
  for (const op of ['app.deploy', '', 'toString', '__proto__', 1]) assert.throws(() => admissionNeeds(op, facts), TypeError, String(op));
  assert.throws(() => admissionNeeds('app.plan', null), TypeError);
  assert.throws(() => admissionNeeds('app.plan', { ...plan, input: 'yes' }), TypeError);
  assert.throws(() => admissionNeeds('app.plan', { ...plan, extra: true }), TypeError);
  assert.throws(() => admissionNeeds('app.plan', { input: 'none', profile: 'local', livePlan: true }), TypeError);
  assert.throws(() => admissionNeeds('app.plan', Object.assign(Object.create(plan), {})), TypeError);
  assert.throws(() => laterNeeds('app.build', { ...facts, pagesPhase: true }), TypeError, 'later needs the later facts too');
  assert.throws(() => missingAtAdmission('app.plan', plan, [{ capability: 'storage.scratch' }]), TypeError);
  assert.throws(() => missingAtAdmission('app.plan', plan, 'sdk'), TypeError);
  assert.equal(Object.isFrozen(admissionNeeds('app.plan', plan)), true);
  assert.ok(admissionNeeds('app.build', { ...facts, pagesPhase: true }).every(Object.isFrozen));
});

test('a fact is read once, as an own data property: an accessor cannot pass as \'folder\' and then be read as \'none\'', () => {
  const reads = { input: 0 };
  const facts = { profile: 'local', localRecordFeatures: false };
  Object.defineProperty(facts, 'input', { enumerable: true, get() { reads.input += 1; return reads.input === 1 ? 'folder' : 'none'; } });
  assert.throws(() => admissionNeeds('data.plan', facts), TypeError, 'an accessor fact');
  // A proxy that answers one descriptor and then another is read once: what was judged is what decides.
  const seen = { n: 0 };
  const shifting = new Proxy({ input: 'folder', profile: 'local', localRecordFeatures: false }, {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'input') { seen.n += 1; return { value: seen.n === 1 ? 'folder' : 'none', writable: true, enumerable: true, configurable: true }; }
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get(target, key) { return key === 'input' ? 'none' : Reflect.get(target, key); },
  });
  const needs = admissionNeeds('data.plan', shifting);
  assert.equal(seen.n, 1, 'the fact was read more than once');
  assert.ok(needs.some((n) => n.capability === 'sources'), 'the folder input that was judged lost its sources need');
});

test('records: a read-only store meets a need for reads only — never a lock, a family use, an unguarded action or the owner service', () => {
  const reader = { capability: 'records', persistent: true, coordination: 'workspace', families: {}, readOnly: true };
  const local = { input: 'inline', profile: 'local', localRecordFeatures: false };
  const others = FULL.filter((o) => o.capability !== 'records');
  assert.equal(missingAtAdmission('app.teardown.plan', local, [...others, reader]), null, 'the teardown preview reads receipts and nothing else');
  for (const op of ['app.plan', 'app.build', 'app.verify', 'app.teardown']) {
    const facts = { ...local, input: 'folder', localRecordFeatures: true, ...(op === 'app.build' ? { pagesPhase: true } : {}), ...(op === 'app.plan' ? { livePlan: true } : {}) };
    const missing = missingAtAdmission(op, facts, [...FULL.filter((o) => o.capability !== 'records'), reader]);
    assert.equal(missing && missing.capability, 'records', `${op} is not served by a reader`);
  }
  for (const need of [records({ record: 'read' }), records({ snapshot: 'read' }), records({ app: 'lock' }), records({ pages: 'lock' }),
    records({}, { owner: true }), records({}, { unguarded: { 'page-ownership': ['retire'] } })]) {
    assert.equal(satisfies(reader, need), false, JSON.stringify(need));
  }
  assert.equal(satisfies(reader, records({})), true);
  assert.equal(satisfies({ ...reader, persistent: false }, records({})), false, 'a reader of a store that does not persist');
  assert.equal(satisfies({ ...reader, coordination: 'process' }, records({})), false);
  // A full store also reads: the operation narrows it to its names itself.
  assert.equal(missingAtAdmission('app.teardown.plan', local, FULL), null);
  for (const bad of [{ ...reader, readOnly: false }, { ...reader, families: { record: 'upsert' } }, { ...reader, owner: true }, { ...reader, unguarded: {} }]) {
    assert.throws(() => missingAtAdmission('app.teardown.plan', local, [...others, bad]), /read-only records offer/);
  }
});