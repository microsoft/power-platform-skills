'use strict';
// The record namespace of a workspace (engine/ports/records.js states the contract it serves): every canonical record name,
// the lease that covers it and what that lease permits, whether an exclusive create may make it, and the unguarded actions a
// store may grant on it. records.js re-exports all of it; records-owner.js reads it to check a minted name's kind.

const { trusted, readableBytes, nonEmptyText } = require('./shape.js');
const { decodeUtf8Fatal } = require('../support/utf8.js');
const SNAPSHOT_RECORD = 'apply-snapshot.json';
const CONFIGURATION_STATE_RECORD = 'configuration-create-state.v1.json';
// What may be done to a record under the lease that covers it: 'create' (replaceUnderLease of an absent record), 'replace' (of
// one that is there) and 'remove'. An exclusive create (createExclusive) needs no lease and is never listed.
const LEASE_ACTIONS = Object.freeze(['create', 'replace', 'remove']);
const HEX64 = '[0-9a-f]{64}';
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// `kind` names the row; `unguarded` lists the unguarded actions a store may grant on it (today's writers write those records
// without a lock of their own); `identity` binds a name's id (the pattern's one capture) to its body's `id`; `outer` lists the
// lease families one of which an unguarded write of the kind must run under (records.js, "Outer scope"); `rename` says how a
// 'replace' or 'create-if-absent' of the kind commits: 'retry' (today's writer retries a rename a sharing lock refuses, within
// its bound) or 'once' (one rename, never retried). `exclusive` says whether
// createExclusive may make the record: one the record family covers, which today's writers create exclusively (the quarantine
// marker and archive) or which a store may plant whole before its lease first writes it. The snapshot record is created only
// under the snapshot lease (its first tombstone) and an unguarded kind only by publish (under a minted name, or its own), so neither is ever
// created exclusively: that would be a writer outside the protocol its records keep.
const namespaceRow = (kind, names, pattern, family, under, actions, what, { unguarded = [], identity = false, outer = [], rename = null } = {}) => Object.freeze({
  kind, names, match: new RegExp(`^${pattern}$`), family, under, actions: Object.freeze(actions), what,
  unguarded: Object.freeze(unguarded), identity, exclusive: family === 'record', outer: Object.freeze(outer), rename,
});
const RECORDS_WRITTEN_WHOLE = ['create', 'replace', 'remove'];
/**
 * The canonical record names of a workspace, each with the family whose lease covers it, the lease's name ('self': the record's
 * own; otherwise the record whose lease it is — a derived sibling right under that handle) and the actions that lease permits.
 * `names` spells the pattern for a reader; `match` is it. A name no row matches is OTHER_RECORD: a record of no known kind,
 * which its own record lease replaces or removes and never creates.
 */
const RECORD_NAMESPACE = Object.freeze([
  namespaceRow('snapshot', SNAPSHOT_RECORD, 'apply-snapshot\\.json', 'snapshot', 'self', RECORDS_WRITTEN_WHOLE,
    'the apply snapshot: its generation fence and teardown tombstone'),
  namespaceRow('distrust-marker', 'apply-snapshot.distrust.<id>.json', 'apply-snapshot\\.distrust\\.([a-z0-9._-]{1,128})\\.json', null, 'self', [],
    'a distrust marker: one per refusal, created and retired without a lease, never rewritten',
    { unguarded: ['create', 'retire'], identity: true }),
  namespaceRow('configuration-state', CONFIGURATION_STATE_RECORD, 'configuration-create-state\\.v1\\.json', 'record', 'self', RECORDS_WRITTEN_WHOLE,
    'the configuration create state, created when absent; removed only by its quarantine'),
  namespaceRow('quarantine-marker', 'configuration-create-state.quarantine.<guid>.json', `configuration-create-state\\.quarantine\\.${GUID}\\.json`, 'record',
    CONFIGURATION_STATE_RECORD, ['replace'], 'a quarantine marker: made exclusively, then replaced under the state lease'),
  namespaceRow('quarantine-archive', 'configuration-create-state.unreadable.<guid>.bin', `configuration-create-state\\.unreadable\\.${GUID}\\.bin`, 'record',
    CONFIGURATION_STATE_RECORD, [], 'a quarantine archive: made exclusively, never changed under a lease'),
  ...['web-resource-unconfirmed', 'dashboard-creation', 'managed-bindings', 'journal'].map((prefix) => namespaceRow(prefix,
    `${prefix}.<sha256>.json`, `${prefix.replace(/-/g, '\\-')}\\.${HEX64}\\.json`, 'record', 'self', RECORDS_WRITTEN_WHOLE,
    'a record written whole under its own lease: created by its first entry, removed with its last')),
  namespaceRow('page-ownership', 'page-ownership.<created|teardown|pending>.<sha256>.json', `page-ownership\\.(?:created|teardown|pending)\\.${HEX64}\\.json`,
    null, 'self', [], 'a page-ownership record: created if absent and retired, under the pages lease (a build) or the app lease (a teardown)',
    { unguarded: ['create-if-absent', 'retire'], outer: ['pages', 'app'], rename: 'retry' }),
  namespaceRow('page-published', 'page-published.<sha256>.json', `page-published\\.${HEX64}\\.json`, null, 'self', [],
    'the pages an app published: replaced whole under the pages lease', { unguarded: ['replace'], outer: ['pages'], rename: 'retry' }),
  namespaceRow('deployed-baseline', 'last-applied.json', 'last-applied\\.json', null, 'self', [],
    'the deployed baseline: replaced whole without a lease, best-effort (a download writes it without the build lease)',
    { unguarded: ['replace'], rename: 'once' }),
]);
const OTHER_RECORD = Object.freeze({
  kind: null, names: '<any other name>', match: null, family: 'record', under: 'self', actions: Object.freeze(['replace', 'remove']),
  what: 'a record of no known kind', unguarded: Object.freeze([]), identity: false, exclusive: true, outer: Object.freeze([]), rename: null,
});
// The unguarded actions (see the header), the ones `publish` serves, and the record kinds a store may grant any of them on: an
// action is granted only on a row that names it.
const UNGUARDED_ACTIONS = Object.freeze(['create', 'replace', 'create-if-absent', 'retire']);
const PUBLISH_ACTIONS = Object.freeze(['create', 'replace', 'create-if-absent']);
const UNGUARDED_KINDS = Object.freeze(RECORD_NAMESPACE.filter((row) => row.unguarded.length).map((row) => row.kind));

/**
 * Why `bytes` cannot be published as the record `name` under the identity rule, or null when they can (or the kind binds none):
 * the body must be UTF-8 JSON, an object whose `id` is exactly the id spelled in the name.
 * @param {string} name TRUSTED
 * @param {Uint8Array} bytes TRUSTED
 * @returns {string | null}
 */
function identityProblem(name, bytes) {
  const rule = recordRule(name);
  trusted(readableBytes(bytes), 'identityProblem: (name, bytes)');
  if (!rule.identity) return null;
  const id = rule.match.exec(name)[1];
  const text = decodeUtf8Fatal(bytes);
  let body;
  try { body = text === null ? undefined : JSON.parse(text); } catch { body = undefined; }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return `${rule.kind}: the body is not a JSON object`;
  return body.id === id ? null : `${rule.kind}: the body's id is not the id in its name`;
}

/**
 * Whether a store's taken `unguarded` grant lets `action` (TRUSTED, one of UNGUARDED_ACTIONS) be done on `name` (TRUSTED).
 * @param {Readonly<Record<string, ReadonlyArray<string>>> | undefined} granted
 */
function unguardedAllows(granted, name, action) {
  trusted(nonEmptyText(name) && UNGUARDED_ACTIONS.includes(action), 'unguardedAllows: (granted, name, action)');
  const rule = recordRule(name);
  return Boolean(rule.kind && granted && Object.prototype.hasOwnProperty.call(granted, rule.kind) && granted[rule.kind].includes(action));
}

/**
 * Why createExclusive may not make the record `name`, or null when it may (the row's `exclusive`).
 * @param {string} name TRUSTED
 * @returns {string | null}
 */
function exclusiveCreateProblem(name) {
  const rule = recordRule(name);
  if (rule.exclusive) return null;
  return rule.family === null ? `${name} is a ${rule.kind}, written unguarded, never created exclusively`
    : `${name} is the ${rule.kind} record, created only under its ${rule.family} lease`;
}

/**
 * The namespace row of the record `name`: the first row that matches, or OTHER_RECORD.
 * @param {string} name TRUSTED
 */
function recordRule(name) {
  trusted(nonEmptyText(name), 'recordRule: (name)');
  for (const row of RECORD_NAMESPACE) if (row.match.test(name)) return row;
  return OTHER_RECORD;
}


module.exports = {
  SNAPSHOT_RECORD, CONFIGURATION_STATE_RECORD, LEASE_ACTIONS, RECORD_NAMESPACE, OTHER_RECORD, UNGUARDED_ACTIONS, PUBLISH_ACTIONS,
  UNGUARDED_KINDS, identityProblem, unguardedAllows, exclusiveCreateProblem, recordRule,
};
