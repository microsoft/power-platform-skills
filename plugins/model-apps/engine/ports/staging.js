'use strict';
// The `staging` port: the local sink that reading an app under the `local` profile writes into. The engine fetches the app's
// parts from the target and hands them, one keyed entry at a time, to a staging session; nothing is visible in the maker's
// folder until `commit()`, and `abort()` (or never committing) leaves the previous copy exactly as it was. The engine never
// touches the maker's folder itself.
//
// open({ purpose: 'download' }) resolves a session:
//   write(key, bytes)  stage one entry under one of the keys below; the bytes are copied;
//   read(key)          the bytes staged under `key` in this session, or null;
//   commit()           publish the staged set, and acknowledge how far it got (below);
//   abort()            discard what this session staged and did not publish; it never touches what is visible.
//
// The keys (stagingKeyOf), each a file of the app folder:
//   'app-spec.json'                 the spec, the final validated bytes. Always due: a commit with no spec staged is refused at
//                                   'checks' — there is no copy without its spec.
//   'pages/<pageId>/<file>'         one file of the source tree: exactly three segments, the key a portable file name
//                                   (confinePortableName, engine/support/logical-path.js). A host refuses a key that is another
//                                   spelling of one already staged (the same file on a case-insensitive file system).
//   'managed-fragments.json'        the managed fragments file; a host that does not publish one refuses the key at write().
// The tree is due only when at least one page file was staged: a read of an app with no generative pages publishes no tree, and
// leaves the maker's pages/ as it was — it is never replaced by an empty one. The fragments step is due only when its key was
// staged. The deployed baseline is the host's own: it is written from the spec bytes staged, with the environment and the app
// the host was opened for, which a session never names.
//
// A host reserves each write's change of count and bytes (a replacement counts only its difference) against its own bounds
// before it writes, and refuses a write that would pass them; a write that failed part way leaves the session unable to commit.
//
// commit() acknowledges at the boundaries today's local download really has, in this order — it is NOT one atomic step:
//   1. 'checks': a refusal here ({ kind: 'refused' }) has replaced nothing;
//   2. 'fragments': the managed fragments file (when the read brought any), written whole;
//   3. 'tree': the source tree, published in one rename;
//   4. 'spec': the spec file written beside it;
//   5. the deployed baseline, best-effort ({ kind: 'published', baseline: 'written' | 'not-written' }): a baseline that could not
//      be written leaves the copy published, and only the next verify's drift comparison is weaker.
// A step that is not due is skipped, and never named in the answer. A failure from step 2 on is
// { kind: 'uncertain', confirmed, unknown }: every step up to `confirmed` (the last step known to
// have taken effect — 'checks' when none did) is visible, the step `unknown` failed with an effect that cannot be known (a
// write that failed part way, a rename that took effect and still reported an error, a tree swap whose roll-back failed), and
// no later step was tried. Nothing is claimed about `unknown` either way: the caller says what is known, and that running the
// same read again writes the rest once the cause is resolved. `unknown` is always a step after `confirmed`; the baseline is
// never one, since it is best-effort and its failure is the published answer above. A host that can do better (all of it at
// once) still answers within these kinds. After any commit, abort() discards only what was staged and never published; it
// never rewinds a step that became visible — there is no undo of the maker's folder.
//
// The port declares the purposes it serves and its bounds — at most `maxEntries` entries and `maxTotalBytes` bytes per session.
// Admission sees only that a sink for the purpose is there: how much a read stages is known only while it is consumed, so the
// engine checks each write against the declared bounds (stagingOverLimit) and aborts the session the moment one would pass them.
//
// The conformance suite engine/tests/port-conformance/staging.js holds a host to all of the above, by the files it makes visible
// and not only by its answers; the in-memory host (engine/tests/helpers/memory-host.js) and the Node host
// (scripts/host/node/staging.js) both run it. The engine's side — commit once, judge the answer against the steps due, and keep
// what it says across a cancellation — is engine/read/staging-publish.js.
const { confinePortableName } = require('../support/logical-path.js');
const { PORT_PROBLEMS, problem, portObject, takeMethod, readMember, ownData, ownArray, isText, checkUnique, takingPort, taking } = require('./shape.js');

/**
 * Limits of this implementation: one purpose ('download'); each bound a positive safe integer.
 * @typedef {{ maxEntries: number, maxTotalBytes: number }} StagingLimits
 * @typedef {{ purpose: 'download' }} StagingRequest
 * @typedef {'checks' | 'fragments' | 'tree' | 'spec'} StagingStep the commit's steps, in order (the baseline is best-effort)
 * @typedef {{ kind: 'refused' }
 *   | { kind: 'uncertain', confirmed: 'checks' | 'fragments' | 'tree', unknown: 'fragments' | 'tree' | 'spec' }
 *   | { kind: 'published', baseline: 'written' | 'not-written' }} StagingCommit `unknown` is a step after `confirmed`
 * @typedef {object} StagingSession
 * @property {(key: string, bytes: Uint8Array) => Promise<void>} write
 * @property {(key: string) => Promise<Uint8Array | null>} read
 * @property {() => Promise<StagingCommit>} commit
 * @property {() => Promise<void>} abort
 * @typedef {object} StagingPort
 * @property {(request: StagingRequest) => Promise<StagingSession>} open
 * @property {ReadonlyArray<'download'>} purposes
 * @property {Readonly<StagingLimits>} limits
 */

const STAGING_PURPOSES = Object.freeze(['download']);
const STAGING_LIMITS = Object.freeze(['maxEntries', 'maxTotalBytes']);
const SESSION_METHODS = Object.freeze(['write', 'read', 'commit', 'abort']);
const COMMIT_KINDS = Object.freeze(['refused', 'uncertain', 'published']);
const STAGING_STEPS = Object.freeze(['checks', 'fragments', 'tree', 'spec']);
const BASELINE_STATES = Object.freeze(['written', 'not-written']);
const STAGING_KEYS = Object.freeze({ spec: 'app-spec.json', fragments: 'managed-fragments.json' });
const SPEC_KEY = Object.freeze({ kind: 'spec' });
const FRAGMENTS_KEY = Object.freeze({ kind: 'fragments' });

/**
 * What a staging key names (see the header): { kind: 'spec' }, { kind: 'fragments' }, { kind: 'page', pageId, file }, or null for a
 * key that is none of them. Lexical only: a collision with another staged key is the host's to refuse.
 * @param {unknown} key
 */
function stagingKeyOf(key) {
  if (typeof key !== 'string') return null;
  if (key === STAGING_KEYS.spec) return SPEC_KEY;
  if (key === STAGING_KEYS.fragments) return FRAGMENTS_KEY;
  const segments = key.split('/');
  // A portable name may hold an empty or a '.' folder segment ('pages//x', 'pages/./x'); a page key is exactly a folder and a file.
  if (segments.length !== 3 || segments[0] !== 'pages' || segments.some((segment) => segment === '' || segment === '.')) return null;
  try {
    confinePortableName(key);
  } catch {
    return null;
  }
  return Object.freeze({ kind: 'page', pageId: segments[1], file: segments[2] });
}

/**
 * The commit steps due for a session that staged `keys`, in order: 'fragments' when its key was staged, 'tree' when a page file
 * was, and always 'spec'. A key that names nothing is a defect of the caller and throws.
 * @param {Iterable<string>} keys
 * @returns {ReadonlyArray<'fragments' | 'tree' | 'spec'>}
 */
function stagingDue(keys) {
  const kinds = new Set();
  for (const key of keys) {
    const named = stagingKeyOf(key);
    if (named === null) throw new TypeError('staging: a staged key names the spec, a page file or the fragments file');
    kinds.add(named.kind);
  }
  return Object.freeze([...(kinds.has('fragments') ? ['fragments'] : []), ...(kinds.has('page') ? ['tree'] : []), 'spec']);
}

/**
 * Take a `staging` port: `open` bound once, the purposes and bounds copied and frozen. Calls nothing.
 * @param {unknown} port
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<StagingPort> | null }>}
 */
function takeStaging(port) {
  return takingPort('staging', (problems) => {
    if (!portObject(port, 'staging', problems)) return null;
    const open = takeMethod(port, 'open', 'staging', problems);
    const purposes = readMember(port, 'purposes', 'staging', problems);
    let list = null;
    if (!purposes.unreadable) {
      if (!purposes.present) problems.push(problem(PORT_PROBLEMS.MISSING, 'staging.purposes'));
      else {
        list = ownArray(purposes.value, 'staging.purposes', problems, { max: STAGING_PURPOSES.length });
        if (list) {
          if (list.length === 0) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'staging.purposes'));
          list.forEach((purpose, i) => { if (!STAGING_PURPOSES.includes(purpose)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `staging.purposes[${i}]`)); });
          checkUnique(list.filter(isText), 'staging.purposes', problems);
        }
      }
    }
    const limits = readMember(port, 'limits', 'staging', problems);
    let bounds = null;
    if (!limits.unreadable) {
      if (!limits.present) problems.push(problem(PORT_PROBLEMS.MISSING, 'staging.limits'));
      else {
        const fields = ownData(limits.value, 'staging.limits', problems, { allowed: STAGING_LIMITS, required: STAGING_LIMITS });
        if (fields) {
          for (const key of STAGING_LIMITS) {
            if (key in fields && !(Number.isSafeInteger(fields[key]) && fields[key] > 0)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `staging.limits.${key}`));
          }
          bounds = Object.freeze({ maxEntries: fields.maxEntries, maxTotalBytes: fields.maxTotalBytes });
        }
      }
    }
    if (!list || !bounds) return null;
    return Object.freeze({ open, purposes: Object.freeze(list), limits: bounds });
  });
}

/** Check a `staging` port's shape. */
const checkStaging = (port) => takeStaging(port).problems;

/**
 * Take what `open` resolved with: a session whose four methods are each read once and bound. Calls nothing.
 * @param {unknown} session
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<StagingSession> | null }>}
 */
function takeStagingSession(session) {
  return takingPort('staging.session', (problems) => {
    if (!portObject(session, 'staging.session', problems)) return null;
    const taken = {};
    for (const name of SESSION_METHODS) taken[name] = takeMethod(session, name, 'staging.session', problems);
    return Object.freeze(taken);
  });
}

/** Check a staging session's shape. */
const checkStagingSession = (session) => takeStagingSession(session).problems;

/**
 * Take what `commit()` resolved with (see the header for each kind). Calls nothing. With `due` (stagingDue of what was staged), an
 * `uncertain` answer is held to the steps really due: `confirmed` is 'checks' or a due step, and `unknown` the first due step after
 * it — an answer naming a step that had nothing to do, or skipping one, is malformed.
 * @param {unknown} value
 * @param {ReadonlyArray<'fragments' | 'tree' | 'spec'>} [due]
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<StagingCommit> | null }>}
 */
function takeStagingCommit(value, due) {
  return taking('commit', (problems) => {
    const fields = ownData(value, 'commit', problems, { allowed: ['kind', 'baseline', 'confirmed', 'unknown'], required: ['kind'] });
    if (!fields || !('kind' in fields)) return null;
    if (!COMMIT_KINDS.includes(fields.kind)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.kind')); return null; }
    const extra = (keys) => { for (const key of keys) if (key in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `commit.${key}`)); };
    if (fields.kind === 'refused') { extra(['baseline', 'confirmed', 'unknown']); return Object.freeze({ kind: 'refused' }); }
    if (fields.kind === 'uncertain') {
      extra(['baseline']);
      for (const key of ['confirmed', 'unknown']) if (!(key in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, `commit.${key}`));
      if (!('confirmed' in fields) || !('unknown' in fields)) return null;
      // The last confirmed step is any but the spec (a confirmed spec is a published copy); the unknown one comes after it.
      const confirmed = STAGING_STEPS.indexOf(fields.confirmed);
      const unknown = STAGING_STEPS.indexOf(fields.unknown);
      if (confirmed < 0 || confirmed === STAGING_STEPS.length - 1) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.confirmed')); return null; }
      if (unknown <= confirmed) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.unknown')); return null; }
      if (due !== undefined) {
        const at = fields.confirmed === 'checks' ? -1 : due.indexOf(fields.confirmed);
        if (fields.confirmed !== 'checks' && at < 0) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.confirmed')); return null; }
        if (due[at + 1] !== fields.unknown) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.unknown')); return null; }
      }
      return Object.freeze({ kind: 'uncertain', confirmed: fields.confirmed, unknown: fields.unknown });
    }
    extra(['confirmed', 'unknown']);
    if (!('baseline' in fields)) { problems.push(problem(PORT_PROBLEMS.MISSING, 'commit.baseline')); return null; }
    if (!BASELINE_STATES.includes(fields.baseline)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'commit.baseline'));
    return Object.freeze({ kind: 'published', baseline: fields.baseline });
  });
}

/** Check what `commit()` resolved with. */
const checkStagingCommit = (value, due) => takeStagingCommit(value, due).problems;

/**
 * Which declared bound a session would pass with `entries` entries of `bytes` bytes staged in all, or null. Both arguments are
 * the engine's own (the taken port's limits and its own running count): a malformed one is a defect and throws.
 * @param {Readonly<StagingLimits>} limits
 * @param {{ entries: number, bytes: number }} counts
 * @returns {'maxEntries' | 'maxTotalBytes' | null}
 */
function stagingOverLimit(limits, { entries, bytes }) {
  if (![entries, bytes, limits.maxEntries, limits.maxTotalBytes].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new TypeError('staging: the counts and bounds are non-negative safe integers');
  }
  if (entries > limits.maxEntries) return 'maxEntries';
  if (bytes > limits.maxTotalBytes) return 'maxTotalBytes';
  return null;
}

module.exports = {
  STAGING_PURPOSES, STAGING_LIMITS, COMMIT_KINDS, STAGING_STEPS, STAGING_KEYS, stagingKeyOf, stagingDue, checkStaging, takeStaging, checkStagingSession, takeStagingSession,
  checkStagingCommit, takeStagingCommit, stagingOverLimit,
};