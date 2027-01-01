'use strict';
// Which capabilities each operation needs from its host, as data - so admission can refuse an operation the host cannot serve,
// by name, before any I/O, instead of failing on first use. Nothing here performs an operation, and nothing calls a port.
//
// A need is a QUALIFIED capability, not a name: `http` and `credentials` for a named audience; `storage` and `staging` for one
// purpose; `records` with the persistence, the coordination domain, and for each lease family the use the operation makes of it
// (and, where it helps a reader, the records it reads: `reads`, informational - every records offer reads every name). A host
// serves a need only with an offer that meets every qualifier (see satisfies), so a store that forgets on restart, or is
// coordinated within one process only, is not mistaken for the persistent one a local build relies on. The 'dataverse' audience
// is a NAMED audience: an offer for it is not proof that the credential is bound to this target - that is the binding's check.
//
// Two tables, because not everything is known at the same time:
//   ADMISSION  what can be known before ANY read: the input form, the profile, the admitted features (ADMISSION_FACTS) and the
//              operation's own options (OPERATION_FACTS: whether a plan is live; whether a build's phase selection includes
//              the pages phase). Admission checks these needs before the target, the approval and the credential binding.
//   LATER      what only becomes known after a read (LATER_FACTS), at one of three points (LATER_POINTS), in this order:
//                'spec'      the spec is in hand - at once for inline input, after the source snapshot for a folder, and in
//                            every case before any target I/O: whether the spec declares pages;
//                'target'    the live state of the app has been read, before any mutation: whether the app already exists;
//                'metadata'  a metadata read of the app: whether it met an ambiguous page navigation.
//              laterNeedsAt(op, point, facts) takes exactly the facts known at that point and answers the needs checked there,
//              before the step that would use them. Each condition declares the facts it reads (PREDICATES[...].reads) and is
//              evaluated over those alone, so no row can depend on a fact its point does not know yet.
// Every row is required either always or under a named condition, so a reader can see, per operation, exactly when a port is
// needed and why. Grants, browser or external modes, identity, artifact and row limits and the zero-mutation refusal are per-
// feature checks of the operations themselves: these tables do not, and cannot, enforce them.
//
// ADMISSION (TARGET = sdk, http and credentials for 'dataverse', clock and entropy; `sources` whenever the input is a folder):
//   operation          needs                                                         under
//   spec.validate/lint/render  -                                                     (pure: nothing for inline input)
//   app.plan           TARGET                                                        a live plan (livePlan is not false; a
//                                                                                    spec-only plan reads no target)
//                      storage scratch, storage preview (the dry run's provision)    always
//                      records { record: read }                                      local, with a local record feature
//   app.build          TARGET, storage scratch, authority                            always
//                      storage apply / storage preview                               local / hosting
//                      records { app: lock, record: upsert, snapshot: upsert }       local
//                      records { record: read }                                      local, with a local record feature
//   app.verify         TARGET, storage isolated-read                                 always
//                      records { record: read } reading last-applied.json (the       local
//                      deployed baseline) and managed-bindings.<sha256>.json (the
//                      managed binding manifest) - never the apply snapshot
//   app.read           TARGET, storage scratch                                       always
//                      staging download                                              local
//   app.teardown.plan  TARGET, storage scratch (native: the engine's own in-memory   always
//                      one, native-views.js - its spec is inline, so no sources)
//                      records {} reading page-ownership.<kind>.<sha256>.json (the   local
//                      page-ownership receipts) - no family: a read-only store
//                      (records-reader.js) meets it, and the operation's
//                      view narrows any store to those names
//   app.teardown       TARGET, storage scratch, authority                            always
//                      records { app: lock, record: replace, snapshot: upsert }      local (its fence is CREATED on an empty
//                                                                                    workspace before the first delete, and
//                                                                                    the snapshot removed once confirmed)
//   data.plan          TARGET, storage scratch                                       always
//   app.list           TARGET, storage scratch (native: a hosted engine's only)      always
//   data.add           TARGET, storage scratch, authority                            always
//
// LATER:
//   operation   need                         when                                              checked at
//   app.build   compiler                     the pages phase is selected and the spec has     'spec'
//                                            pages (willCompile)
//               records { pages: lock }      local, pages phase selected, the spec has pages   'spec'
//               records { pages: lock }      local, pages phase selected, no pages declared,   'target'
//                                            but the app exists (its old pages are inspected
//                                            and removed under that lock)
//   app.read    compiler                     a metadata read met an ambiguous page navigation  'metadata'
// Taking the pages lease (needsPagesLease) and compiling (willCompile) are separate facts: a skipped pages phase compiles
// nothing and locks nothing even when the spec has pages, and an existing app locks its pages with none declared.
//
// The records families and uses, from what the local scripts keep on disk (records.js gives each family's lock files and the
// records its lease covers): 'read' and 'lock' need the family present; 'upsert' a family that may CREATE an absent record
// (by compare-and-swap or by an upsert under its lease), replace it and remove it; 'replace' accepts a replace-only family too.

const { STORAGE_PURPOSES } = require('./storage.js');
const { STAGING_PURPOSES, STAGING_LIMITS } = require('./staging.js');
const { COORDINATION, LEASE_FAMILIES, FAMILY_WRITES, UNGUARDED_KINDS, RECORD_NAMESPACE } = require('./records.js');

// The capabilities a need or an offer can name (support/capability-names.js, data an engine reads when it is built).
const { CAPABILITY_NAMES } = require('../support/capability-names.js');

// The audience every target operation talks to.
const TARGET_AUDIENCE = 'dataverse';

const BOOLEAN = Object.freeze([true, false]);
const fact = (values, after) => Object.freeze(after === undefined ? { values } : { values, after });
const ADMISSION_FACTS = Object.freeze({
  input: fact(Object.freeze(['inline', 'folder', 'none'])),
  profile: fact(Object.freeze(['local', 'hosting'])),
  localRecordFeatures: fact(BOOLEAN),
});
// An operation's own options, known at admission because the caller gave them.
const OPERATION_FACTS = Object.freeze({
  'app.plan': Object.freeze({ livePlan: fact(BOOLEAN) }),
  'app.build': Object.freeze({ pagesPhase: fact(BOOLEAN) }),
});
const LATER_POINTS = Object.freeze(['spec', 'target', 'metadata']);
const LATER_FACTS = Object.freeze({
  'app.build': Object.freeze({ specPages: fact(BOOLEAN, 'spec'), appExists: fact(BOOLEAN, 'target') }),
  'app.read': Object.freeze({ ambiguousPageNavigation: fact(BOOLEAN, 'metadata') }),
});

// A records family use and the family write levels that serve it.
const FAMILY_USES = Object.freeze({
  read: Object.freeze(FAMILY_WRITES),
  lock: Object.freeze(FAMILY_WRITES),
  upsert: Object.freeze(['cas', 'upsert']),
  replace: Object.freeze(['cas', 'upsert', 'replace']),
});
// A wider coordination domain serves a narrower need: 'process' < 'workspace' < 'shared'; 'none' coordinates nothing.
const COORDINATION_RANK = Object.freeze({ none: -1, process: 0, workspace: 1, shared: 2 });

// The named conditions, each with the facts it reads. `always` is a condition too, so every row reads the same way.
const predicate = (reads, test) => Object.freeze({ reads: Object.freeze(reads), test });
const PREDICATES = Object.freeze({
  always: predicate([], () => true),
  folderInput: predicate(['input'], (f) => f.input === 'folder'),
  livePlan: predicate(['livePlan'], (f) => f.livePlan !== false),
  local: predicate(['profile'], (f) => f.profile === 'local'),
  hosting: predicate(['profile'], (f) => f.profile === 'hosting'),
  localRecordFeatures: predicate(['profile', 'localRecordFeatures'], (f) => f.profile === 'local' && f.localRecordFeatures),
  willCompile: predicate(['pagesPhase', 'specPages'], (f) => f.pagesPhase && f.specPages),
  localPagesDeclared: predicate(['profile', 'pagesPhase', 'specPages'], (f) => f.profile === 'local' && f.pagesPhase && f.specPages),
  localPagesExisting: predicate(['profile', 'pagesPhase', 'specPages', 'appExists'],
    (f) => f.profile === 'local' && f.pagesPhase && !f.specPages && f.appExists),
  ambiguousPageNavigation: predicate(['ambiguousPageNavigation'], (f) => f.ambiguousPageNavigation),
});
// A condition sees only the facts it declares: one that reads anything else reads undefined.
const holds = (when, facts) => PREDICATES[when].test(Object.freeze(Object.fromEntries(PREDICATES[when].reads.map((k) => [k, facts[k]]))));

function deepFreeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}
const capability = (name, qualifiers = {}) => deepFreeze({ capability: name, ...qualifiers });
const records = (families, extra = {}) => capability('records', { persistent: true, coordination: 'workspace', families, ...extra });
const row = (need, when = 'always') => Object.freeze({ need, when });
const laterRow = (need, when, after) => Object.freeze({ need, when, after });

const TARGET_SET = [
  capability('sdk'), capability('http', { audience: TARGET_AUDIENCE }), capability('credentials', { audience: TARGET_AUDIENCE }),
  capability('clock'), capability('entropy'),
];
const TARGET = Object.freeze(TARGET_SET.map((need) => row(need)));
const LIVE_TARGET = Object.freeze(TARGET_SET.map((need) => row(need, 'livePlan')));
const SOURCES = row(capability('sources'), 'folderInput');
const SCRATCH = row(capability('storage', { purpose: 'scratch' }));
const AUTHORITY = row(capability('authority'));
const RECORD_FEATURES = row(records({ record: 'read' }), 'localRecordFeatures');
const rows = (...list) => Object.freeze(list);

/** The admission table (see the header). `mutates` says whether the operation may change the target. */
const ADMISSION = Object.freeze({
  'spec.validate': Object.freeze({ mutates: false, needs: rows(SOURCES) }),
  'spec.lint': Object.freeze({ mutates: false, needs: rows(SOURCES) }),
  'spec.render': Object.freeze({ mutates: false, needs: rows(SOURCES) }),
  'app.plan': Object.freeze({
    mutates: false,
    needs: rows(SOURCES, ...LIVE_TARGET, SCRATCH, row(capability('storage', { purpose: 'preview' })), RECORD_FEATURES),
  }),
  'app.build': Object.freeze({
    mutates: true,
    needs: rows(
      SOURCES, ...TARGET, SCRATCH, AUTHORITY,
      row(capability('storage', { purpose: 'apply' }), 'local'),
      row(capability('storage', { purpose: 'preview' }), 'hosting'),
      row(records({ app: 'lock', record: 'upsert', snapshot: 'upsert' }), 'local'),
      RECORD_FEATURES,
    ),
  }),
  'app.verify': Object.freeze({
    mutates: false,
    needs: rows(
      SOURCES, ...TARGET, row(capability('storage', { purpose: 'isolated-read' })),
      row(records({ record: 'read' }, { reads: ['last-applied.json', 'managed-bindings.<sha256>.json'] }), 'local'),
    ),
  }),
  'app.read': Object.freeze({ mutates: false, needs: rows(SOURCES, ...TARGET, SCRATCH, row(capability('staging', { purpose: 'download' }), 'local')) }),
  'app.teardown.plan': Object.freeze({
    mutates: false,
    needs: rows(SOURCES, ...TARGET, SCRATCH, row(records({}, { reads: ['page-ownership.<kind>.<sha256>.json'] }), 'local')),
  }),
  'app.teardown': Object.freeze({
    mutates: true,
    needs: rows(SOURCES, ...TARGET, SCRATCH, AUTHORITY, row(records({ app: 'lock', record: 'replace', snapshot: 'upsert' }), 'local')),
  }),
  'data.plan': Object.freeze({ mutates: false, needs: rows(SOURCES, ...TARGET, SCRATCH) }),
  'app.list': Object.freeze({ mutates: false, needs: rows(SOURCES, ...TARGET, SCRATCH) }),
  'data.add': Object.freeze({ mutates: true, needs: rows(SOURCES, ...TARGET, SCRATCH, AUTHORITY) }),
});

/** The later table (see the header): needs that only become known after a read, each with the point it is checked at. */
const LATER = Object.freeze({
  ...Object.fromEntries(Object.keys(ADMISSION).map((op) => [op, Object.freeze({ needs: rows() })])),
  'app.build': Object.freeze({
    needs: rows(
      laterRow(capability('compiler'), 'willCompile', 'spec'),
      laterRow(records({ pages: 'lock' }), 'localPagesDeclared', 'spec'),
      laterRow(records({ pages: 'lock' }), 'localPagesExisting', 'target'),
    ),
  }),
  'app.read': Object.freeze({ needs: rows(laterRow(capability('compiler'), 'ambiguousPageNavigation', 'metadata')) }),
});

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function readOperation(table, op) {
  if (typeof op !== 'string' || !own(table, op)) throw new TypeError('requirements: not a known operation');
  return table[op];
}

const admissionSchema = (op) => Object.freeze({ ...ADMISSION_FACTS, ...(own(OPERATION_FACTS, op) ? OPERATION_FACTS[op] : {}) });
const laterSchema = (op) => (own(LATER_FACTS, op) ? LATER_FACTS[op] : Object.freeze({}));
const pointsOf = (op) => LATER_POINTS.filter((point) => Object.values(laterSchema(op)).some((f) => f.after === point));
function schemaAt(op, point) {
  const later = Object.entries(laterSchema(op)).filter(([, f]) => LATER_POINTS.indexOf(f.after) <= LATER_POINTS.indexOf(point));
  return Object.freeze({ ...admissionSchema(op), ...Object.fromEntries(later) });
}

// Facts are made by the engine, so a missing, inherited, accessor or unexpected one is the engine's own defect, not a host's: it
// throws. Each is read ONCE, as an own data property's value, so what was judged is what decides.
function readFacts(facts, schema) {
  if (facts === null || typeof facts !== 'object') throw new TypeError('requirements: the facts are an object');
  for (const key of Reflect.ownKeys(facts)) if (typeof key !== 'string' || !own(schema, key)) throw new TypeError('requirements: a fact this table does not take here');
  const read = {};
  for (const key of Object.keys(schema)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(facts, key);
    if (descriptor === undefined || !own(descriptor, 'value') || !schema[key].values.includes(descriptor.value)) {
      throw new TypeError(`requirements: the fact ${key} is missing, not a plain value, or not one of its values`);
    }
    read[key] = descriptor.value;
  }
  return Object.freeze(read);
}

const needsOf = (list, facts) => Object.freeze(list.filter((r) => holds(r.when, facts)).map((r) => (r.after === undefined ? r.need : deepFreeze({ ...r.need, after: r.after }))));

/**
 * What `op` needs under its admission facts, before any read.
 * @param {string} op
 * @param {object} facts exactly ADMISSION_FACTS and the operation's OPERATION_FACTS
 * @returns {ReadonlyArray<Readonly<object>>}
 */
function admissionNeeds(op, facts) {
  const operation = readOperation(ADMISSION, op);
  return needsOf(operation.needs, readFacts(facts, admissionSchema(op)));
}

/**
 * What `op` needs at one later point, from exactly the facts known there; each need carries `after` (the point).
 * @param {string} op
 * @param {'spec' | 'target' | 'metadata'} point one of the operation's own points
 * @param {object} facts the admission facts and the later facts known at `point`
 * @returns {ReadonlyArray<Readonly<object>>}
 */
function laterNeedsAt(op, point, facts) {
  const operation = readOperation(LATER, op);
  if (!pointsOf(op).includes(point)) throw new TypeError('requirements: not a later point of this operation');
  return needsOf(operation.needs.filter((r) => r.after === point), readFacts(facts, schemaAt(op, point)));
}

/**
 * Every later need of `op`, once all its facts are known; each carries `after`.
 * @param {string} op
 * @param {object} facts the admission facts and every later fact of the operation
 * @returns {ReadonlyArray<Readonly<object>>}
 */
function laterNeeds(op, facts) {
  const operation = readOperation(LATER, op);
  return needsOf(operation.needs, readFacts(facts, Object.freeze({ ...admissionSchema(op), ...laterSchema(op) })));
}

const isAudience = (value) => typeof value === 'string' && value.length > 0;
// An unguarded grant (records.js): eligible kinds, each with a non-empty list of its row's eligible actions, without repeats.
const unguardedGrant = (grant) => grant !== null && typeof grant === 'object' && Object.keys(grant).every((kind) => {
  const actions = grant[kind];
  const eligible = UNGUARDED_KINDS.includes(kind) ? RECORD_NAMESPACE.find((r) => r.kind === kind).unguarded : [];
  return Array.isArray(actions) && actions.length > 0 && new Set(actions).size === actions.length && actions.every((a) => eligible.includes(a));
});

const outerOf = (kind) => RECORD_NAMESPACE.find((r) => r.kind === kind).outer;

// An offer is what capabilitiesOf makes, or a hand-written equivalent. A malformed one is the engine's own defect: it throws.
function readOffer(offer) {
  if (offer === null || typeof offer !== 'object' || !CAPABILITY_NAMES.includes(offer.capability)) throw new TypeError('requirements: not a capability offer');
  if ((offer.capability === 'http' || offer.capability === 'credentials') && !isAudience(offer.audience)) throw new TypeError('requirements: an http offer names its audience');
  if (offer.capability === 'storage' && !STORAGE_PURPOSES.includes(offer.purpose)) throw new TypeError('requirements: a storage offer names its purpose');
  if (offer.capability === 'staging') {
    const { limits } = offer;
    if (!STAGING_PURPOSES.includes(offer.purpose) || limits === null || typeof limits !== 'object'
      || STAGING_LIMITS.some((key) => !(Number.isSafeInteger(limits[key]) && limits[key] > 0))) {
      throw new TypeError('requirements: a staging offer names its purpose and its bounds');
    }
  }
  if (offer.capability === 'records') {
    const { persistent, coordination, families } = offer;
    if (typeof persistent !== 'boolean' || !COORDINATION.includes(coordination) || families === null || typeof families !== 'object'
      || Object.keys(families).some((family) => !LEASE_FAMILIES.includes(family) || !FAMILY_WRITES.includes(families[family]))) {
      throw new TypeError('requirements: a records offer declares its persistence, coordination and families');
    }
    if (offer.unguarded !== undefined && !unguardedGrant(offer.unguarded)) throw new TypeError('requirements: a records offer grants unguarded actions per eligible kind');
    if (offer.owner !== undefined && typeof offer.owner !== 'boolean') throw new TypeError('requirements: a records offer says whether it has the owner service');
    if (offer.readOnly !== undefined && (offer.readOnly !== true || Object.keys(families).length || offer.unguarded !== undefined || offer.owner !== undefined)) {
      throw new TypeError('requirements: a read-only records offer has no family, unguarded grant or owner service');
    }
  }
  return offer;
}

function readOffers(offers) {
  if (!Array.isArray(offers)) throw new TypeError('requirements: the offers are a list');
  return offers.map(readOffer);
}

/**
 * Whether `offer` meets every qualifier of `need`. A records need's `reads` is informational: every records offer reads every
 * name. A staging offer's bounds are not judged here - the size of what is staged is known only while it is consumed, and the
 * engine checks it then against the bounds the port declared (staging.js stagingOverLimit).
 * @param {object} offer
 * @param {object} need
 * @returns {boolean}
 */
function satisfies(offer, need) {
  if (offer.capability !== need.capability) return false;
  if (need.audience !== undefined && offer.audience !== need.audience) return false;
  if (need.purpose !== undefined && offer.purpose !== need.purpose) return false;
  if (need.capability !== 'records') return true;
  // A read-only store meets a need for reads only: never a family use (a lock, a snapshot read, a write), an unguarded action or the
  // owner service - whatever the rest of this function would conclude from its (empty) declarations.
  if (offer.readOnly === true && (Object.keys(need.families).length || need.unguarded !== undefined || need.owner === true)) return false;
  if (need.persistent && offer.persistent !== true) return false;
  if (COORDINATION_RANK[offer.coordination] < COORDINATION_RANK[need.coordination]) return false;
  if (need.owner === true && offer.owner !== true) return false;
  // Each unguarded action a need names must be granted on that kind: never substituted by a leased write, nor the reverse. A
  // kind written under an outer scope (its row's `outer`) also needs a store that gives one of those lease families.
  if (need.unguarded !== undefined && !Object.keys(need.unguarded).every((kind) => offer.unguarded !== undefined && own(offer.unguarded, kind)
    && need.unguarded[kind].every((action) => offer.unguarded[kind].includes(action))
    && (outerOf(kind).length === 0 || outerOf(kind).some((family) => own(offer.families, family))))) return false;
  return Object.keys(need.families).every((family) => own(offer.families, family) && FAMILY_USES[need.families[family]].includes(offer.families[family]));
}

const firstUnmet = (needs, offers) => needs.find((need) => !offers.some((offer) => satisfies(offer, need))) || null;

/** The first admission need of `op` that no offer meets, or null. */
const missingAtAdmission = (op, facts, offers) => firstUnmet(admissionNeeds(op, facts), readOffers(offers));

/** The first need of `op` checked at `point` that no offer meets, or null. */
const missingLaterAt = (op, point, facts, offers) => firstUnmet(laterNeedsAt(op, point, facts), readOffers(offers));

/** The first later need of `op`, at any point, that no offer meets, or null. */
const missingLater = (op, facts, offers) => firstUnmet(laterNeeds(op, facts), readOffers(offers));

module.exports = {
  CAPABILITY_NAMES, TARGET_AUDIENCE, ADMISSION_FACTS, OPERATION_FACTS, LATER_FACTS, LATER_POINTS, FAMILY_USES, PREDICATES, ADMISSION, LATER,
  admissionNeeds, laterNeedsAt, laterNeeds, missingAtAdmission, missingLaterAt, missingLater, satisfies,
};
