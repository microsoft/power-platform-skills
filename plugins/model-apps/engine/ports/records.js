'use strict';
// The `records` port: the state the plugin keeps for itself (fences, receipts, baselines, leases), in a namespace the host confines
// to the authorized tenant and the real resource (the workspace, the app) - never to the caller's say-so.
//
// Reads:
//   read(name)   -> { bytes, version } | null (absent) | { unreadable: kind }
//   probe(name)  -> { present: boolean } | { unreadable: kind } - readable plain-file evidence, without loading all the bytes
//   list(prefix) -> { entries: [{ name, version } | { name, problem }], complete: true } | { overflow: true } | { unreadable: kind }
//                  bounded; an entry the host cannot read or does not recognise is reported with a `problem`, never hidden.
//                  `complete: true` means a BOUNDED enumeration of every name under the prefix, REVALIDATED by a second
//                  enumeration that agreed with it - not a snapshot: it claims no single instant against other writers, and
//                  a listing that could not be revalidated is not complete. A host whose enumeration is stable by
//                  construction (nothing can change the names between two passes) may answer `complete: true` from one
//                  pass. No port in this contract offers a snapshot.
// Writes, by the ONE capability the port advertises in `writes` (never emulated, e.g. with a content hash):
//   'cas'          write(name, bytes, { ifVersion }) and remove(name, { ifVersion }); `ifVersion: null` is an exclusive create.
//                  Linearizable.
//   'under-lease'  createExclusive(name, bytes), replaceUnderLease(lease, name, bytes), removeUnderLease(lease, name) - what a file
//                  system can honestly give.
// Every write answers one of, distinctly:
//   { kind: 'done', version }  (a removal: { kind: 'done' }) - the COMPLETE change is durable for the restart and failure domain
//                  the store advertises, and any read-back it needs succeeded. Re-reading data still in a buffer is not proof.
//                  Its readable postcondition, for every write: a read that follows with no other writer between finds
//                  exactly the bytes written, at that version (a removal or a retirement: absent). A host that committed but
//                  cannot give that (a create that left a second name, a removal raced by a new file) answers `uncertain`.
//   { kind: 'conflict' }       the version did not match, or the name exists for an exclusive create. Nothing changed, with ONE
//                  narrow exception: an exclusive create of a quarantine marker or archive whose taken file's only other name
//                  is the staged name of that same file's own install (one cut between its link and that name's removal)
//                  removes the staged name first, as today's continuation does at that point. The record's bytes are untouched;
//                  a read that answered 'unsafe' (a second name) then reads it.
//   { kind: 'busy' }           another writer holds it - contention, and only contention. Nothing changed.
//   { kind: 'unreadable', unreadable? } the current record cannot be read, so nothing was judged or changed.
//   { kind: 'uncertain' }      it MAY have committed: the acknowledgment was lost after a possible commit. Never retried implicitly -
//                  the caller reads before it acts.
// A call that fails before any effect - an I/O error of the store, not one of the answers above - REJECTS, and changed nothing.
// Leases: withLease(name, { family, borrow? }, async (lease) => ...) lends an OPAQUE active handle and awaits the callback before it
// releases; it resolves { kind: 'held', value } (the callback's value), or { kind: 'busy' } / { kind: 'unreadable' } when the lease
// was not taken (busy: another holder has it; unreadable: its token cannot be judged); a lock file that cannot be created for a
// reason other than contention - a persistent I/O error of the folder - REJECTS withLease, and nothing is held. (On Windows a
// create refused with EPERM is a name another process is still deleting: the record family, which waits, counts it as
// contention and answers busy at the end of its bound; the app, pages and snapshot families, which answer at once, reject.) A callback that rejects
// rejects withLease, after the release. `family` names one row of LEASE_TABLE (below), the
// protocol the plugin's workspace files already follow on disk - a host gives that protocol, it does not invent its own. Every
// lock is a file in the workspace folder the store is confined to, made by an exclusive create; lockNames spells each one:
//
//   family    lease name             lock files, taken in this order (lockNames)      wait     live / dead / unknown / no-pid     unreadable token
//   record    the record's own name  '<record>.lock', beside the record file           bounded  busy / reclaim / busy / busy       never reclaimed
//   app       the app's unique name  'app-build.<sha256 of the lower-cased name>.lock' none*    busy / reclaim / busy / busy       never reclaimed
//   pages     the app's unique name  'app-pages.<sha256 of the lower-cased name>.lock', none     busy / reclaim / busy / busy       never reclaimed
//                                    then 'pages-<the name, case kept, every character
//                                    outside [A-Za-z0-9_-] spelled '_'>.lock'
//   snapshot  'apply-snapshot.json'  'apply-snapshot.lock' - ONE for the workspace     none     busy / reclaim / RECLAIM / RECLAIM fresh: busy;
//                                                                                                                                aged: reclaimed
//
// The pages locks are released in reverse, and when the second is refused the first is given back before the answer.
// * The app family starts as a build's start does (host/app-operation-lease.js withAppBuildLease): it takes the workspace lease
// ('apply-snapshot.lock') first - a bounded wait, a --clear-workspace in progress refused at once, every refusal busy - then its
// build lock, which answers at once, and lets the workspace lease go before the callback. A --clear-workspace holds that lease
// while it moves the folder, so no app lease is taken in a folder about to move. lockNames spells the lock the lease HOLDS.
//
// Holders. "dead" is a holder PROVEN gone (its process is known to have exited) - the only reclaim the record, app and pages
// locks ever make; "unknown" is one whose death cannot be proven (another machine, another pid namespace, a probe that failed),
// held however old by those three; "no-pid" is a readable token with a time and no process in it. The snapshot lock keeps
// today's rule, which this contract states rather than hides: its holder is alive exactly when its token has a numeric time
// and its pid is a live process HERE. So a token with a time and no pid is reclaimed at once, fresh or not, where every other
// family holds it; and an unknown holder - another machine's token, another pid namespace's - is judged by whether its pid
// happens to name a live process here, and reclaimed when it does not (the table's "unknown" is such a holder).
// A LOCAL lease is advisory: it excludes cooperating writers on ONE machine that take it through these lock files, and claims
// no coordination across machines nor against a writer that does not take it. Two weaknesses of today's rules are kept as
// they are, and no host or conformance case claims more: a snapshot lock's creator makes the file and then writes its token,
// so a creator paused between the two for longer than agedAfterMs can be reclaimed by age while it still runs; and a snapshot
// token whose pid is absent locally is reclaimed, whichever machine or pid namespace wrote it. An unreadable token proves
// nothing about its holder and is never reclaimed - except the snapshot lock's, whose holder creates the lock file and then
// writes its token: a fresh one is a holder caught in between (busy), one whose FILE is older than agedAfterMs is abandoned.
// Every reclaim is exclusive - a '<lock>.reclaim' claim file made by an exclusive create, so of several reclaimers one wins, and
// it re-reads the raw token it judged before it replaces it - and a release reads the lock, compares it with its own token, and
// removes it only when they are equal: two steps, not one, so a reclaim landing between them is not excluded.
// The record family waits its bound: it tries again a create another holder refused AND one that failed for a moment (on
// Windows a lock file being deleted while another process still has it open refuses a create), without blocking the JavaScript
// owner that must release, then answers busy (or unreadable) - or, for a create that kept failing for a reason other than
// contention, rejects with that error. The other families answer at once (the app family after its workspace lease, above).
// Case. The app lock and the first pages lock name the app in any case (its unique name is case-insensitive). The legacy pages
// lock keeps the case, so whether two spellings of it are ONE lock is the volume's answer - one file where the volume folds case,
// as NTFS does by default, two where it does not. A host takes the lock its volume takes; a conformance fixture measures that
// rule on its own volume and never assumes it from the platform or from how two strings compare.
//
// What a lease covers. RECORD_NAMESPACE (below) maps every canonical record name to the lease that covers it and the actions that
// lease permits, and leaseCovers(family, leaseName, record, action) is that table as a function: a write under a lease is
// authorized by the lease's family, its name and its handle - never by a name alone, and never by which family used a name first.
//   - The app and pages leases cover no record. (Page ownership and publish receipts are each written whole, atomically, inside
//     the phase that holds those leases; they take no lease of their own.)
//   - The snapshot lease covers the snapshot record: replaced, created as the first tombstone of an empty workspace (a teardown
//     erects its fence before its first delete), and removed once the teardown is confirmed.
//   - A record lease covers its own record: replaced and removed, and created when absent only where its writer creates it -
//     the configuration state, and the recovery records each written whole under their lease. A record of no known kind is
//     only replaced or removed. For the configuration state the same handle also covers its quarantine: the archiving marker
//     and the archive are made by createExclusive (an exclusive create needs no lease), the original state is removed only
//     once the archive reads back equal, and then THAT marker is replaced; a continuation creates a missing marker exclusively
//     or replaces an existing one. An archive is never replaced or removed under a lease, nor a marker removed.
// Nesting is the CALLER's obligation, since a store cannot see which caller holds what: the app lease is taken before the pages
// lease (a page build), before the configuration state's record lease (its recovery, which takes the snapshot lease inside it
// to invalidate, then goes on under the still-held record lease) and before the snapshot lease (a teardown fence) - each time
// the app lease of THAT operation's app, not a blanket prerequisite for unrelated records. LEASE_TABLE's `before` lists the
// families taken first. A store does not prove the nesting: the in-memory host, asked to, checks only that an active app
// lease on the parent app is held in the store when the nested lease is taken; each operation's own tests prove its order.
//
// Only an active handle on the same resource may `borrow` a held lease (a nested build): the same store, the same family, and
// the WHOLE ordered vector of lock files lockNames gives for the borrowed name, as the volume names them - so a pages lease
// taken on 'App' is not lent for 'APP' where the volume keeps case (the legacy lock is another file, never taken). It is
// released only by its holder, after its callback settled AND every borrower it lent the handle to settled - a borrower the
// holder did not await included. A borrow begun once the holder's callback has settled is refused.
// Declared, separately: `persistent` (the state survives a restart) and `coordination` (COORDINATION: which writers the store
// actually excludes). An in-memory store declares `persistent: false` and its real domain. `families` maps each lease family the
// store gives to what a holder of it may write (FAMILY_WRITES): 'cas' (a cas store: the family's records are written by
// compare-and-swap, a lease only excludes), 'upsert' (replaceUnderLease creates an absent record), 'replace' (it replaces only
// an existing one: an absent record is conflict) or 'none' (the lease excludes, and authorizes no write). A cas store refuses a
// write or remove of a record (by recordRule's family) whose family it advertises 'none' or does not give. An exclusive create
// (createExclusive) is the volume's own exclusion, needs no lease and is not a right `families` gives. Which records it may
// make is the namespace's rule (a row's `exclusive`, exclusiveCreateProblem): one the record family covers or one of no known
// kind - never the snapshot record, which its lease creates as its first tombstone, nor an unguarded kind, which only publish
// makes; either is misuse. A feature names the
// families and the write it needs, and is refused where the host cannot give them - never degraded to "records if present".
// Versions are opaque strings. A host that cannot give versions that never repeat - across a delete, a recreate and an old
// writer - advertises 'under-lease', not 'cas'.
//
// Unguarded writes. A store may grant, per record KIND (a RECORD_NAMESPACE row's `kind`), the unguarded actions that row
// names (its `unguarded`: what today's writers write without a lock of their own) - `unguarded: { [kind]: [action] }` -
// served by publish(name, bytes, { action, under? }) and retire(name, { under? }), each present exactly when an action it
// serves is granted. Any other action on a row is refused by the checker. The store authorizes against the grant as it was
// made, a frozen copy: an action not granted on a kind is misuse, under any lease. An unguarded write is whole and atomic,
// takes no lock of its own and detects no conflict between writers: the last one wins. 'create' publishes under a name
// owner.uniqueName minted (the same canonical bytes already there: done, a lost reply reconciled; other bytes: conflict).
// 'create-if-absent' publishes a name the caller derives: absent -> written, done; the same bytes there -> kept { version },
// nothing written, so a retry after a lost acknowledgement answers kept, never conflict; other bytes -> conflict. 'replace'
// writes whether or not the record is there (the first write creates it), never conflict: done { version } is the version
// of the canonical bytes now on disk, and a read now returns those canonical bytes. 'retire' removes (the Node host unlinks),
// and an absent record is done. A publication commits at its rename, a retirement at its removal; a kept writes nothing.
// Retry is a property of the ROW: its `rename` says whether a rename a sharing lock refuses is retried within its bound,
// which can wait ('retry': 'page-ownership', 'page-published', as today's writers do), or tried once ('once':
// 'deployed-baseline', best-effort, exactly as today); a rename that fails answers uncertain. publish -> done { version } |
// conflict | unreadable | uncertain (+ kept for 'create-if-absent'; no conflict for 'replace'); retire -> done | unreadable |
// uncertain: never busy. A row with `identity` binds its name's id to the body's `id` (identityProblem); breaking it is misuse.
// Canonical bytes. A store writes the CANONICAL form of the bytes it is given: a host that masks the secrets it noted (the
// Node host: the tokens this process obtained, as every record writer does today; never the quarantine archive, a verbatim
// copy) writes them masked. An answer by byte equality must not depend on which secrets a process noted, so a
// 'create-if-absent' or an exclusive create (createExclusive) of an input its masking would change is misuse, and nothing is
// written. 'create' (a name one process minted) compares the canonical form of its input with the record.
// One at a time. A host may stage a publication beside its record (the Node host's '<name>.tmp', as today's writer does),
// and nothing in an unguarded write orders two writers of one name: ONE publication at a time per name is the caller's
// PRECONDITION - a minted name's one writer, or callers that serialize themselves under the row's outer scope. A held lease
// serializes only the callers that take it and wait on each other; it is not a per-name writer queue, and a writer outside
// that lock can see a record absent before either rename, so 'create-if-absent' is not a volume-level exclusive install.
// Two publications that break the precondition end last-writer-wins.
// Outer scope. A row that names `outer` families is written only under a live lease of one of them: `under` must be a
// handle THIS store lent (found by identity in its own lease table, never an object of the right shape), still held, of a
// family the row names; one missing, ended, of another store or another family is misuse, and nothing is written. The store
// checks it again in the same synchronous step as the physical write, so a lease that ended while the write waited is
// refused and nothing is written; a write that committed while its lease was live stays done, its acknowledgement read later
// or not. A row without `outer` refuses `under`. Admission never substitutes an unguarded action
// for a leased write, nor the reverse; an unguarded need on a row with `outer` is met only by a store giving one of them.
// Owner service. `owner` (records-owner.js): stamp(), judge(stamp) -> 'alive' | 'dead' | 'unknown', expired(at, now) and
// uniqueName(kind). 'dead' only for a stamp the host decodes as its own, in exactly a shape it knows; every other stamp,
// including one that throws, is 'unknown', and 'unknown' is never dead. Expiry is a separate answer - an entry has expired
// when its age is at least OWNER_EXPIRY_MS (age >= window) - and never reclaims a lease.

const {
  PORT_PROBLEMS, problem, portObject, takeMethod, declared, readMember, ownData, ownArray, readableBytes, nonEmptyText,
  taking, takingPort, trusted,
} = require('./shape.js');
const {
  SNAPSHOT_RECORD, CONFIGURATION_STATE_RECORD, LEASE_ACTIONS, RECORD_NAMESPACE, OTHER_RECORD, UNGUARDED_ACTIONS, PUBLISH_ACTIONS,
  UNGUARDED_KINDS, identityProblem, unguardedAllows, exclusiveCreateProblem, recordRule,
} = require('./records-namespace.js');
const { ownedCopy } = require('../support/bytes.js');
const { sha256Hex } = require('../support/sha256.js');
const { readOwner, OWNER_VERDICTS, OWNER_EXPIRY_MS, ownerExpired, takeOwnerStamp, takeOwnerVerdict, takeOwnerName } = require('./records-owner.js');

/**
 * @typedef {'damaged' | 'denied' | 'not-a-file' | 'too-large' | 'unsafe'} RecordUnreadable
 * @typedef {{ bytes: Uint8Array, version: string } | { unreadable: RecordUnreadable }} RecordRead null: absent
 * @typedef {{ present: boolean } | { unreadable: RecordUnreadable }} RecordProbe
 * @typedef {{ kind: 'done', version?: string } | { kind: 'conflict' } | { kind: 'busy' } | { kind: 'uncertain' }
 *   | { kind: 'unreadable', unreadable?: RecordUnreadable }} RecordWriteOutcome the version exactly on a done that is not a removal
 * @typedef {{ kind: 'done', version: string } | { kind: 'kept', version: string } | { kind: 'conflict' }
 *   | { kind: 'unreadable', unreadable?: RecordUnreadable } | { kind: 'uncertain' }} RecordPublishOutcome an unguarded
 *   publication: never busy; kept only for 'create-if-absent', conflict never for 'replace'
 * @typedef {{ kind: 'done' } | { kind: 'unreadable', unreadable?: RecordUnreadable } | { kind: 'uncertain' }} RecordRetireOutcome
 *   an unguarded retirement: never busy, never a conflict
 * @typedef {{ entries: ReadonlyArray<{ name: string, version: string } | { name: string, problem: RecordUnreadable | 'unknown' }>,
 *   complete: true } | { overflow: true } | { unreadable: RecordUnreadable }} RecordList
 * @typedef {{ kind: 'held', value: unknown } | { kind: 'busy' } | { kind: 'unreadable' }} LeaseOutcome
 * @typedef {'record' | 'app' | 'pages' | 'snapshot'} LeaseFamily
 * @typedef {{ readonly __leaseHandle: 'opaque' }} LeaseHandle an opaque handle: only the host that lent it reads it
 *
 * What every `records` port has, whatever it can write:
 * @typedef {object} RecordsPortBase
 * @property {(name: string) => Promise<RecordRead | null>} read
 * @property {(name: string) => Promise<RecordProbe>} probe
 * @property {(prefix: string) => Promise<RecordList>} list
 * @property {<T>(name: string, options: { family: LeaseFamily, borrow?: object }, fn: (lease: LeaseHandle) => Promise<T>) => Promise<{ kind: 'held', value: T } | { kind: 'busy' } | { kind: 'unreadable' }>} withLease
 * @property {boolean} persistent
 * @property {'process' | 'workspace' | 'shared' | 'none'} coordination
 * @property {Readonly<Record<string, ReadonlyArray<'create' | 'replace' | 'create-if-absent' | 'retire'>>>} [unguarded] per record kind
 * @property {(name: string, bytes: Uint8Array, options: { action: 'create' | 'replace' | 'create-if-absent', under?: LeaseHandle }) => Promise<RecordPublishOutcome>} [publish]
 * @property {(name: string, options?: { under?: LeaseHandle }) => Promise<RecordRetireOutcome>} [retire]
 * @property {Readonly<{ stamp: () => object, judge: (stamp: object) => 'alive' | 'dead' | 'unknown', expired: (at: number, now: number) => boolean, uniqueName: (kind: string) => { name: string, id: string } }>} [owner]
 *
 * A compare-and-swap store: `writes: 'cas'`, its families written by version ('cas') or only excluded ('none').
 * @typedef {object} CasRecordsWrites
 * @property {'cas'} writes
 * @property {Readonly<Partial<Record<LeaseFamily, 'cas' | 'none'>>>} families
 * @property {(name: string, bytes: Uint8Array, options: { ifVersion: string | null }) => Promise<RecordWriteOutcome>} write ifVersion null: an exclusive create
 * @property {(name: string, options: { ifVersion: string }) => Promise<RecordWriteOutcome>} remove
 * @typedef {RecordsPortBase & CasRecordsWrites} CasRecordsPort
 *
 * A store that writes under its leases: `writes: 'under-lease'`, what a file system can honestly give.
 * @typedef {object} UnderLeaseRecordsWrites
 * @property {'under-lease'} writes
 * @property {Readonly<Partial<Record<LeaseFamily, 'upsert' | 'replace' | 'none'>>>} families
 * @property {(name: string, bytes: Uint8Array) => Promise<RecordWriteOutcome>} createExclusive
 * @property {(lease: LeaseHandle, name: string, bytes: Uint8Array) => Promise<RecordWriteOutcome>} replaceUnderLease
 * @property {(lease: LeaseHandle, name: string) => Promise<RecordWriteOutcome>} removeUnderLease
 * @typedef {RecordsPortBase & UnderLeaseRecordsWrites} UnderLeaseRecordsPort
 *
 * The port, discriminated on `writes`: a consumer narrows on it before it calls a write, and a branch declares only its own.
 * @typedef {CasRecordsPort | UnderLeaseRecordsPort} RecordsPort
 *
 * This implementation's limits: versions and names are opaque non-empty strings compared exactly; a listing's bound is the
 * caller's max (DEFAULT_MAX_ITEMS when none is given).
 */

const COORDINATION = Object.freeze(['process', 'workspace', 'shared', 'none']);
const LEASE_FAMILIES = Object.freeze(['record', 'app', 'pages', 'snapshot']);
const RECORD_WRITES = Object.freeze(['cas', 'under-lease']);
const WRITE_METHODS = Object.freeze({ cas: ['write', 'remove'], 'under-lease': ['createExclusive', 'replaceUnderLease', 'removeUnderLease'] });
const RECORD_OUTCOMES = Object.freeze(['done', 'conflict', 'busy', 'unreadable', 'uncertain']);
// Why a record (or the record behind a write) cannot be read: a damaged or unknown format, access refused, something that is not a
// plain file where one was expected, larger than the store's bound, or a name the store refuses as unsafe.
const RECORD_UNREADABLE_KINDS = Object.freeze(['damaged', 'denied', 'not-a-file', 'too-large', 'unsafe']);
const LEASE_OUTCOMES = Object.freeze(['held', 'busy', 'unreadable']);
const FAMILY_WRITES = Object.freeze(['cas', 'upsert', 'replace', 'none']);
// What each `writes` capability lets a family declare: a cas store writes no record under a lease, an under-lease store has no cas.
const FAMILY_WRITES_BY_CAPABILITY = Object.freeze({ cas: Object.freeze(['cas', 'none']), 'under-lease': Object.freeze(['upsert', 'replace', 'none']) });
// The snapshot lock's holder writes its token just after it creates the lock; past this age an unreadable token is abandoned.
const SNAPSHOT_UNREADABLE_AGED_MS = 5 * 60 * 1000;

const freezeAll = (rows) => Object.freeze(Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, Object.freeze({
  ...row, holders: Object.freeze(row.holders), unreadable: Object.freeze(row.unreadable), before: Object.freeze(row.before),
})])));
// How a holder of each kind is judged (see the header): an owner stamp for the record, app and pages locks; today's numeric time
// and pid liveness for the snapshot lock, under which a token with no pid is no live process.
const LEASE_HOLDERS = Object.freeze(['live', 'dead', 'unknown', 'no-pid']);
const OWNER_HOLDERS = { live: 'busy', dead: 'reclaim', unknown: 'busy', 'no-pid': 'busy' };
const SNAPSHOT_HOLDERS = { live: 'busy', dead: 'reclaim', unknown: 'reclaim', 'no-pid': 'reclaim' };
const NEVER_AGED = { fresh: 'unreadable', aged: 'unreadable', agedAfterMs: null };
/**
 * The disk protocol of each lease family, as data (see the header): the wait ('bounded' | 'none'), what each kind of holder
 * (LEASE_HOLDERS) means, the unreadable-token rule, the most a holder of the family writes on disk (RECORD_NAMESPACE says which
 * records, and how), and the families whose lease the caller takes BEFORE this one when both are held.
 */
const LEASE_TABLE = freezeAll({
  record: { wait: 'bounded', holders: OWNER_HOLDERS, unreadable: NEVER_AGED, writes: 'upsert', before: ['app'] },
  app: { wait: 'none', holders: OWNER_HOLDERS, unreadable: NEVER_AGED, writes: 'none', before: [] },
  pages: { wait: 'none', holders: OWNER_HOLDERS, unreadable: NEVER_AGED, writes: 'none', before: ['app'] },
  snapshot: { wait: 'none', holders: SNAPSHOT_HOLDERS, unreadable: { fresh: 'busy', aged: 'reclaim', agedAfterMs: SNAPSHOT_UNREADABLE_AGED_MS }, writes: 'upsert', before: ['app'] },
});

/**
 * Whether a lease of `family` named `leaseName` permits `action` on the record `record` - the namespace, and nothing else.
 * @param {'record' | 'app' | 'pages' | 'snapshot'} family TRUSTED
 * @param {string} leaseName TRUSTED
 * @param {string} record TRUSTED
 * @param {'create' | 'replace' | 'remove'} action TRUSTED
 */
function leaseCovers(family, leaseName, record, action) {
  trusted(LEASE_FAMILIES.includes(family) && nonEmptyText(leaseName) && LEASE_ACTIONS.includes(action), 'leaseCovers: (family, leaseName, record, action)');
  const rule = recordRule(record);
  return rule.family === family && leaseName === (rule.under === 'self' ? record : rule.under) && rule.actions.includes(action);
}

/**
 * Why a lease of `family` cannot be taken on `name`, or null when it can: the snapshot lease is taken on the snapshot record and
 * nothing else; a record lease is taken only on a record the record family covers by its own name.
 * @param {'record' | 'app' | 'pages' | 'snapshot'} family TRUSTED
 * @param {string} name TRUSTED
 * @returns {string | null}
 */
function leaseNameProblem(family, name) {
  trusted(LEASE_FAMILIES.includes(family) && nonEmptyText(name), 'leaseNameProblem: (family, name)');
  if (family === 'snapshot') return name === SNAPSHOT_RECORD ? null : `the snapshot lease is the workspace's one, taken on ${SNAPSHOT_RECORD}`;
  if (family !== 'record') return null;
  const rule = recordRule(name);
  if (rule.family === null) return `${name} is a ${rule.kind}, written without a lease`;
  if (rule.family !== 'record') return `${name} is covered by the ${rule.family} lease`;
  return rule.under === 'self' ? null : `${name} is covered by the record lease of ${rule.under}`;
}

/**
 * The lock files a lease of `family` on `name` takes, in the order it takes them (and releases them in reverse), spelled as the
 * workspace's scripts spell them. Two leases contend exactly when the VOLUME takes two of these names for one file: exact names
 * always, and names that differ only in case on a volume that folds case. The app's names are lower-cased before hashing (no
 * trimming, no Unicode normalization); the legacy pages name keeps the case and spells every character outside [A-Za-z0-9_-] '_'.
 * @param {'record' | 'app' | 'pages' | 'snapshot'} family TRUSTED
 * @param {string} name TRUSTED: a name leaseNameProblem accepts for the family
 * @returns {ReadonlyArray<string>}
 */
function lockNames(family, name) {
  trusted(LEASE_FAMILIES.includes(family) && nonEmptyText(name) && leaseNameProblem(family, name) === null, 'lockNames: (family, name)');
  if (family === 'record') return Object.freeze([`${name}.lock`]);
  if (family === 'snapshot') return Object.freeze(['apply-snapshot.lock']);
  const app = sha256Hex(name.toLowerCase());
  if (family === 'app') return Object.freeze([`app-build.${app}.lock`]);
  return Object.freeze([`app-pages.${app}.lock`, `pages-${name.replace(/[^A-Za-z0-9_-]/g, '_')}.lock`]);
}

/**
 * Take a `records` port: the read and lease methods, the declarations, the write methods of the advertised capability - and no
 * write method of the other one, so a method that merely exists is never taken for a capability. Each method is read once and
 * bound; the declarations are copied. Calls nothing.
 * @param {unknown} port
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<RecordsPort> | null }>}
 */
function takeRecords(port) {
  return takingPort('records', (problems) => {
    if (!portObject(port, 'records', problems)) return null;
    const taken = {};
    for (const name of ['read', 'probe', 'list', 'withLease']) taken[name] = takeMethod(port, name, 'records', problems);
    taken.persistent = declared(port, 'persistent', 'records', problems, [true, false]);
    taken.coordination = declared(port, 'coordination', 'records', problems, COORDINATION);
    const writes = declared(port, 'writes', 'records', problems, RECORD_WRITES);
    taken.writes = writes;
    const families = readMember(port, 'families', 'records', problems);
    if (!families.unreadable) {
      if (!families.present) problems.push(problem(PORT_PROBLEMS.MISSING, 'records.families'));
      else {
        const map = ownData(families.value, 'records.families', problems, { allowed: LEASE_FAMILIES });
        if (map) {
          const given = Object.keys(map);
          if (given.length === 0) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'records.families'));
          // A family's write must be one the advertised capability has; when the capability itself is wrong, any of them is.
          const allowed = writes === undefined ? FAMILY_WRITES : FAMILY_WRITES_BY_CAPABILITY[writes];
          for (const family of given) if (!allowed.includes(map[family])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `records.families.${family}`));
          taken.families = Object.freeze(Object.fromEntries(given.map((family) => [family, map[family]])));
        }
      }
    }
    takeUnguarded(port, taken, problems);
    if (writes === undefined) return null;
    for (const name of WRITE_METHODS[writes]) taken[name] = takeMethod(port, name, 'records', problems);
    for (const name of WRITE_METHODS[writes === 'cas' ? 'under-lease' : 'cas']) {
      const other = readMember(port, name, 'records', problems);
      if (other.present) problems.push(problem(PORT_PROBLEMS.UNADVERTISED, `records.${name}`));
    }
    return Object.freeze(taken);
  });
}

/**
 * Read a port's owner service, unguarded grant (eligible kinds and actions only, each list non-empty without repeats) and the
 * methods the grant requires into `taken`: `publish` exactly with a publishing action, `retire` with 'retire', and the owner
 * service (which mints the names) with 'create'. The owner service may be offered on its own.
 */
function takeUnguarded(port, taken, problems) {
  const owner = readOwner(port, problems);
  if (owner) taken.owner = owner;
  const member = readMember(port, 'unguarded', 'records', problems);
  let actions = [];
  if (member.present) {
    const map = ownData(member.value, 'records.unguarded', problems, { allowed: UNGUARDED_KINDS });
    if (map) {
      const grant = {};
      for (const kind of Object.keys(map)) {
        const at = `records.unguarded.${kind}`;
        const list = ownArray(map[kind], at, problems, { max: UNGUARDED_ACTIONS.length });
        if (!list) continue;
        const eligible = RECORD_NAMESPACE.find((row) => row.kind === kind).unguarded;
        if (list.length === 0 || new Set(list).size !== list.length
          || list.some((action) => !eligible.includes(action))) {
          problems.push(problem(PORT_PROBLEMS.BAD_VALUE, at));
          continue;
        }
        grant[kind] = Object.freeze([...list]);
        actions = actions.concat(list);
      }
      taken.unguarded = Object.freeze(grant);
    }
  }
  if (actions.includes('create') && !owner) problems.push(problem(PORT_PROBLEMS.MISSING, 'records.owner'));
  for (const [name, needed] of [['publish', actions.some((action) => PUBLISH_ACTIONS.includes(action))], ['retire', actions.includes('retire')]]) {
    if (needed) taken[name] = takeMethod(port, name, 'records', problems);
    else if (readMember(port, name, 'records', problems).present) problems.push(problem(PORT_PROBLEMS.UNADVERTISED, `records.${name}`));
  }
}

/** Check a `records` port's shape. */
const checkRecords = (port) => takeRecords(port).problems;

/**
 * Take what `read(name)` resolved with: null (absent; value null, no problem), the bytes COPIED with their version, or the kind
 * of unreadability. Bytes of any realm are accepted.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<RecordRead> | null }>}
 */
function takeRecordRead(value) {
  return taking('read', (problems) => {
    if (value === null) return null;
    const fields = ownData(value, 'read', problems, { allowed: ['bytes', 'version', 'unreadable'] });
    if (!fields) return null;
    if ('unreadable' in fields) {
      for (const key of ['bytes', 'version']) if (key in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `read.${key}`));
      if (!RECORD_UNREADABLE_KINDS.includes(fields.unreadable)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'read.unreadable'));
      return Object.freeze({ unreadable: fields.unreadable });
    }
    for (const key of ['bytes', 'version']) if (!(key in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, `read.${key}`));
    const bytesOk = 'bytes' in fields && readableBytes(fields.bytes);
    if ('bytes' in fields && !bytesOk) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'read.bytes'));
    if ('version' in fields && !nonEmptyText(fields.version)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'read.version'));
    if (problems.length) return null;
    return Object.freeze({ bytes: ownedCopy(fields.bytes), version: fields.version });
  });
}

/** Check what `read(name)` resolved with. */
const checkRecordRead = (value) => takeRecordRead(value).problems;

/** Take what `probe(name)` resolved with. */
function takeRecordProbe(value) {
  return taking('probe', (problems) => {
    const fields = ownData(value, 'probe', problems, { allowed: ['present', 'unreadable'] });
    if (!fields) return null;
    const has = ['present', 'unreadable'].filter((key) => key in fields);
    if (has.length !== 1) { problems.push(problem(has.length ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, 'probe')); return null; }
    if (has[0] === 'present' && typeof fields.present !== 'boolean') problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'probe.present'));
    if (has[0] === 'unreadable' && !RECORD_UNREADABLE_KINDS.includes(fields.unreadable)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'probe.unreadable'));
    return Object.freeze({ [has[0]]: fields[has[0]] });
  });
}

/** Check what `probe(name)` resolved with. */
const checkRecordProbe = (value) => takeRecordProbe(value).problems;

/**
 * Take what a write or a removal resolved with. A `done` carries the new version, except for a removal, which has none.
 * @param {unknown} value
 * @param {{ removal?: boolean }} [options] TRUSTED: whether the engine asked for a removal (a boolean; anything else throws)
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<RecordWriteOutcome> | null }>}
 */
function takeRecordWrite(value, options = {}) {
  const removal = options.removal === undefined ? false : options.removal;
  trusted(typeof removal === 'boolean', 'takeRecordWrite: options.removal is a boolean');
  return takeOutcome(value, removal, RECORD_OUTCOMES);
}

// A write's outcome among `kinds`; 'kept' (a create-if-absent's only extra) carries a version as a done does.
function takeOutcome(value, removal, kinds) {
  return taking('write', (problems) => {
    const fields = ownData(value, 'write', problems, { allowed: ['kind', 'version', 'unreadable'], required: ['kind'] });
    if (!fields || !('kind' in fields)) return null;
    if (!kinds.includes(fields.kind)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'write.kind')); return null; }
    const versioned = (fields.kind === 'done' || fields.kind === 'kept') && !removal;
    if (versioned && !('version' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'write.version'));
    if ('version' in fields && (!versioned || !nonEmptyText(fields.version))) problems.push(problem(versioned ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.UNKNOWN_PROPERTY, 'write.version'));
    if ('unreadable' in fields && (fields.kind !== 'unreadable' || !RECORD_UNREADABLE_KINDS.includes(fields.unreadable))) problems.push(problem(fields.kind === 'unreadable' ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.UNKNOWN_PROPERTY, 'write.unreadable'));
    const out = { kind: fields.kind };
    if ('version' in fields) out.version = fields.version;
    if ('unreadable' in fields) out.unreadable = fields.unreadable;
    return Object.freeze(out);
  });
}

/** Check what a write or a removal resolved with. */
const checkRecordWrite = (value, options) => takeRecordWrite(value, options).problems;

/**
 * Take what an unguarded `publish` of `action` (or, with `retire: true`, a `retire`) resolved with: as a write or a removal,
 * never busy; kept only for a create-if-absent; a replace or a retire never a conflict (an absent record is retired).
 * @param {unknown} value
 * @param {{ retire?: boolean, action?: 'create' | 'replace' | 'create-if-absent' }} [options] TRUSTED (action: 'create' by default)
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<RecordPublishOutcome | RecordRetireOutcome> | null }>}
 */
function takeRecordPublish(value, options = {}) {
  const retire = options.retire === undefined ? false : options.retire;
  const action = options.action === undefined ? 'create' : options.action;
  trusted(typeof retire === 'boolean' && PUBLISH_ACTIONS.includes(action) && !(retire && options.action !== undefined),
    'takeRecordPublish: options are { retire } or { action }');
  const taken = takeOutcome(value, retire, action === 'create-if-absent' && !retire ? [...RECORD_OUTCOMES, 'kept'] : RECORD_OUTCOMES);
  const refused = taken.value && (taken.value.kind === 'busy' || ((retire || action === 'replace') && taken.value.kind === 'conflict'));
  if (taken.problems.length || !refused) return taken;
  return Object.freeze({ problems: Object.freeze([problem(PORT_PROBLEMS.BAD_VALUE, retire ? 'retire.kind' : 'publish.kind')]), value: null });
}

/**
 * Take what `list(prefix)` resolved with: the entries copied into frozen records, in the host's order.
 * @param {unknown} value
 * @param {{ max?: number, bounds?: ReadonlyArray<string> }} [options] TRUSTED: `max`, the most entries a listing may hold (a
 *   non-negative safe integer; anything else throws); `bounds`, given only by a caller that reports WHICH bound a listing met, the
 *   names an overflow may carry as `bound` (`{ overflow: true, bound }`). Without it an overflow is the bare `{ overflow: true }`,
 *   exactly as before - a host or a caller that never heard of `bound` sees no change.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<RecordList> | null }>}
 */
function takeRecordList(value, options = {}) {
  const { max, bounds } = options;
  trusted(max === undefined || (Number.isSafeInteger(max) && max >= 0), 'takeRecordList: options.max is a non-negative safe integer');
  trusted(bounds === undefined || (Array.isArray(bounds) && bounds.every(nonEmptyText)), 'takeRecordList: options.bounds is a list of bound names');
  return taking('list', (problems) => {
    const fields = ownData(value, 'list', problems, { allowed: ['entries', 'complete', 'overflow', 'unreadable', ...(bounds ? ['bound'] : [])] });
    if (!fields) return null;
    if (bounds && 'bound' in fields) {
      // Only beside an overflow, and only one of the caller's names: a bound is a reason for the overflow, never a listing.
      const keys = Object.keys(fields);
      if (keys.length !== 2 || !('overflow' in fields)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list')); return null; }
      if (fields.overflow !== true) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list.overflow'));
      if (!bounds.includes(fields.bound)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list.bound'));
      return Object.freeze({ overflow: true, bound: fields.bound });
    }
    if ('overflow' in fields || 'unreadable' in fields) {
      const keys = Object.keys(fields);
      if (keys.length !== 1) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list')); return null; }
      if ('overflow' in fields && fields.overflow !== true) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list.overflow'));
      if ('unreadable' in fields && !RECORD_UNREADABLE_KINDS.includes(fields.unreadable)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list.unreadable'));
      return Object.freeze({ [keys[0]]: fields[keys[0]] });
    }
    if (!('entries' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'list.entries'));
    // `complete: true` is the host saying the listing is a bounded enumeration that a second one revalidated (never a snapshot);
    // anything else is not a listing the engine can use.
    if (fields.complete !== true) problems.push(problem('complete' in fields ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, 'list.complete'));
    const entries = 'entries' in fields ? ownArray(fields.entries, 'list.entries', problems, max === undefined ? {} : { max }) : null;
    if (!entries) return null;
    const names = [];
    const copies = [];
    entries.forEach((entry, i) => {
      const at = `list.entries[${i}]`;
      const item = ownData(entry, at, problems, { allowed: ['name', 'version', 'problem'], required: ['name'] });
      if (!item) return;
      if ('name' in item && !nonEmptyText(item.name)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.name`));
      else if ('name' in item) names.push(item.name);
      const has = ['version', 'problem'].filter((key) => key in item);
      if (has.length !== 1) problems.push(problem(has.length ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, at));
      else if (has[0] === 'version' && !nonEmptyText(item.version)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.version`));
      else if (has[0] === 'problem' && !(RECORD_UNREADABLE_KINDS.includes(item.problem) || item.problem === 'unknown')) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.problem`));
      if (has.length === 1) copies.push(Object.freeze({ name: item.name, [has[0]]: item[has[0]] }));
    });
    // Names are exact (a record store is not assumed case-insensitive), so only an exact repeat is a duplicate here.
    const seen = new Set();
    names.forEach((name, i) => { if (seen.has(name)) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `list.names[${i}]`)); seen.add(name); });
    return Object.freeze({ entries: Object.freeze(copies), complete: true });
  });
}

/** Check what `list(prefix)` resolved with. */
const checkRecordList = (value, options) => takeRecordList(value, options).problems;

/**
 * Take the options of a lease request: { family, borrow? }. `borrow` is an opaque handle and is kept as the very object given.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<{ family: string, borrow?: object }> | null }>}
 */
function takeLeaseOptions(value) {
  return taking('lease', (problems) => {
    const fields = ownData(value, 'lease', problems, { allowed: ['family', 'borrow'], required: ['family'] });
    if (!fields) return null;
    if ('family' in fields && !LEASE_FAMILIES.includes(fields.family)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'lease.family'));
    if ('borrow' in fields && fields.borrow !== undefined && (fields.borrow === null || typeof fields.borrow !== 'object')) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'lease.borrow'));
    const out = { family: fields.family };
    if (fields.borrow !== undefined) out.borrow = fields.borrow;
    return Object.freeze(out);
  });
}

/** Check the options of a lease request. */
const checkLeaseOptions = (value) => takeLeaseOptions(value).problems;

/**
 * Take what `withLease` resolved with. The callback's value is the caller's own: it is not judged and is kept as given.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<LeaseOutcome> | null }>}
 */
function takeLeaseOutcome(value) {
  return taking('lease', (problems) => {
    const fields = ownData(value, 'lease', problems, { allowed: ['kind', 'value'], required: ['kind'] });
    if (!fields || !('kind' in fields)) return null;
    if (!LEASE_OUTCOMES.includes(fields.kind)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'lease.kind'));
    else if (fields.kind !== 'held' && 'value' in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, 'lease.value'));
    // `held` carries the callback's value as an own property, even when that value is undefined.
    else if (fields.kind === 'held' && !('value' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'lease.value'));
    return Object.freeze(fields.kind === 'held' ? { kind: 'held', value: fields.value } : { kind: fields.kind });
  });
}

/** Check what `withLease` resolved with. */
const checkLeaseOutcome = (value) => takeLeaseOutcome(value).problems;

module.exports = {
  COORDINATION, LEASE_FAMILIES, RECORD_WRITES, WRITE_METHODS, RECORD_OUTCOMES, RECORD_UNREADABLE_KINDS, LEASE_OUTCOMES,
  FAMILY_WRITES, FAMILY_WRITES_BY_CAPABILITY, LEASE_TABLE, LEASE_HOLDERS, SNAPSHOT_UNREADABLE_AGED_MS, lockNames,
  SNAPSHOT_RECORD, CONFIGURATION_STATE_RECORD, LEASE_ACTIONS, RECORD_NAMESPACE, OTHER_RECORD, recordRule, leaseCovers, leaseNameProblem,
  checkRecords, takeRecords, checkRecordRead, takeRecordRead, checkRecordProbe, takeRecordProbe, checkRecordWrite, takeRecordWrite,
  checkRecordList, takeRecordList, checkLeaseOptions, takeLeaseOptions, checkLeaseOutcome, takeLeaseOutcome,
  UNGUARDED_ACTIONS, PUBLISH_ACTIONS, UNGUARDED_KINDS, identityProblem, unguardedAllows, exclusiveCreateProblem,
  takeRecordPublish,
  OWNER_VERDICTS, OWNER_EXPIRY_MS, ownerExpired, takeOwnerStamp, takeOwnerVerdict, takeOwnerName,
};
