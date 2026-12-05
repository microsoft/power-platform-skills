'use strict';
// The `storage` port: the SDK's own workspace (the WorkspaceStorage contract in scripts/vendor/cds-maker-sdk.v2.d.ts).
//
// open({ role, purpose }) → { storage: WorkspaceStorage, release() }
//   role     STORAGE_ROLES, as today: 'provision', or 'scratch' (a solution-tagged session);
//   purpose  STORAGE_PURPOSES: 'apply' opens the PERSISTENT provision workspace and is the only purpose that does (and only under
//            the local profile); 'preview' (a dry run), 'isolated-read' (verify opens several readers) and 'scratch' each open a
//            fresh, temporary, bounded workspace that never writes the persistent one.
// An open that rejects cleans up its own partial allocation. Once it resolved, the caller awaits `release()` on every exit —
// failure, cancellation and success — after the session that owns the storage is drained; a child view never releases shared
// storage. The port declares the purposes it can serve in `purposes`, so an operation that needs one it cannot is refused at
// admission rather than on first use. A temporary purpose opens under either role (verify's isolated readers in a scratch
// session; a dry run's provision preview under the provision role). The storage an open handed out refuses every call once it
// was released. The drain-before-release and owner / child order are rules of the SDK session around the storage: the shared
// conformance suite does not exercise them, and an integration fixture over the real session must.

const {
  PORT_PROBLEMS, problem, portObject, takeMethod, readMember, ownData, ownArray, isText, checkUnique, taking, takingPort,
} = require('./shape.js');

/**
 * @typedef {'provision' | 'scratch'} StorageRole
 * @typedef {'apply' | 'preview' | 'isolated-read' | 'scratch'} StoragePurpose
 * @typedef {{ open(request: StorageRequest): Promise<StorageOpened>, purposes: ReadonlyArray<StoragePurpose> }} StoragePort
 * @typedef {{ role: StorageRole, purpose: StoragePurpose }} StorageRequest
 * @typedef {readonly [string, ...string[]]} WorkspaceKey a key's segments, at least one (the SDK's WorkspaceKey)
 * @typedef {object} WorkspaceStorage the SDK's WorkspaceStorage, method for method
 * @property {(key: WorkspaceKey) => Promise<string | null>} readText null: absent
 * @property {(key: WorkspaceKey, text: string) => Promise<void>} writeTextAtomic
 * @property {(key: WorkspaceKey) => Promise<void>} deleteFile
 * @property {(prefix: WorkspaceKey) => Promise<void>} deleteByPrefix
 * @property {(prefix: WorkspaceKey) => Promise<void>} [ensureContainer]
 * @property {(key: WorkspaceKey) => Promise<boolean>} [exists]
 * @typedef {{ storage: WorkspaceStorage, release(): Promise<void> | void }} StorageOpened
 */

const STORAGE_ROLES = Object.freeze(['provision', 'scratch']);
const STORAGE_PURPOSES = Object.freeze(['apply', 'preview', 'isolated-read', 'scratch']);
// The WorkspaceStorage methods the SDK calls, and the two it may do without.
const WORKSPACE_METHODS = Object.freeze(['readText', 'writeTextAtomic', 'deleteFile', 'deleteByPrefix']);
const WORKSPACE_OPTIONAL_METHODS = Object.freeze(['ensureContainer', 'exists']);

/**
 * Take a `storage` port: `open` read once and bound, and the declared `purposes` (a non-empty, unique subset of
 * STORAGE_PURPOSES) copied and frozen. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<StoragePort> | null }>}
 */
function takeStorage(port) {
  return takingPort('storage', (problems) => {
    if (!portObject(port, 'storage', problems)) return null;
    const open = takeMethod(port, 'open', 'storage', problems);
    const purposes = readMember(port, 'purposes', 'storage', problems);
    if (purposes.unreadable) return null;
    if (!purposes.present) { problems.push(problem(PORT_PROBLEMS.MISSING, 'storage.purposes')); return null; }
    const list = ownArray(purposes.value, 'storage.purposes', problems, { max: STORAGE_PURPOSES.length });
    if (!list) return null;
    if (list.length === 0) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'storage.purposes'));
    list.forEach((purpose, i) => { if (!STORAGE_PURPOSES.includes(purpose)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `storage.purposes[${i}]`)); });
    checkUnique(list.filter(isText), 'storage.purposes', problems);
    return Object.freeze({ open, purposes: Object.freeze(list) });
  });
}

/** Check a `storage` port's shape. */
const checkStorage = (port) => takeStorage(port).problems;

/**
 * Take an open request. `apply` is the provision workspace by definition, so { role: 'scratch', purpose: 'apply' } is refused.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<StorageRequest> | null }>}
 */
function takeStorageRequest(value) {
  return taking('open', (problems) => {
    const fields = ownData(value, 'open', problems, { allowed: ['role', 'purpose'], required: ['role', 'purpose'] });
    if (!fields) return null;
    if ('role' in fields && !STORAGE_ROLES.includes(fields.role)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'open.role'));
    if ('purpose' in fields && !STORAGE_PURPOSES.includes(fields.purpose)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'open.purpose'));
    else if (fields.purpose === 'apply' && fields.role !== 'provision') problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'open.role'));
    return Object.freeze({ role: fields.role, purpose: fields.purpose });
  });
}

/** Check an open request. */
const checkStorageRequest = (value) => takeStorageRequest(value).problems;

/**
 * Take a WorkspaceStorage object: the four methods the SDK always calls, and the two optional ones when present, each read once
 * and bound to the object. It is an object with methods (possibly a class instance), so it is read like a port. Calls nothing.
 * @param {unknown} storage
 * @param {string} [at] TRUSTED: where its problems are named
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<WorkspaceStorage> | null }>}
 */
function takeWorkspaceStorage(storage, at = 'storage') {
  return takingPort(at, (problems) => {
    if (!portObject(storage, at, problems)) return null;
    const out = {};
    for (const name of WORKSPACE_METHODS) out[name] = takeMethod(storage, name, at, problems);
    for (const name of WORKSPACE_OPTIONAL_METHODS) {
      const fn = takeMethod(storage, name, at, problems, { optional: true });
      if (fn) out[name] = fn;
    }
    return Object.freeze(out);
  });
}

/** Check a WorkspaceStorage object. */
const checkWorkspaceStorage = (storage, at) => takeWorkspaceStorage(storage, at).problems;

/**
 * Take what `open()` resolved with: { storage, release }, the storage taken as above and `release` bound to the answer.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<StorageOpened> | null }>}
 */
function takeStorageOpened(value) {
  return taking('opened', (problems) => {
    const fields = ownData(value, 'opened', problems, { allowed: ['storage', 'release'], required: ['storage', 'release'] });
    if (!fields) return null;
    if ('release' in fields && typeof fields.release !== 'function') problems.push(problem(PORT_PROBLEMS.NOT_A_FUNCTION, 'opened.release'));
    const storage = 'storage' in fields ? takeWorkspaceStorage(fields.storage, 'opened.storage') : null;
    if (storage) problems.push(...storage.problems);
    if (problems.length) return null;
    const release = fields.release;
    return Object.freeze({ storage: storage.port, release: () => Reflect.apply(release, value, []) });
  });
}

/** Check what `open()` resolved with. */
const checkStorageOpened = (value) => takeStorageOpened(value).problems;

module.exports = {
  STORAGE_ROLES, STORAGE_PURPOSES, WORKSPACE_METHODS, WORKSPACE_OPTIONAL_METHODS,
  checkStorage, takeStorage, checkStorageRequest, takeStorageRequest, checkWorkspaceStorage, takeWorkspaceStorage,
  checkStorageOpened, takeStorageOpened,
};
