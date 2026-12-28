'use strict';
// Bulk data repair (`scripts/data-fix.js plan|apply|resume|revert`): the plugin's half of the SDK's planDataFix /
// applyDataFix. The SDK owns the algorithm - the GET-only plan, one PATCH per row conditional on the token the plan read,
// the per-row classification (applied / conflict / gone / failed / unknown / notAttempted), `remaining` and `revert`.
// This module adds only what a maker's repair needs around it, and never re-implements a row write:
//
//   1. Planning is GET-only twice over: the SDK reads through a GET-only reader, and the SDK this module plans with sits
//      on a transport that refuses every other method before it is sent (engine/support/readonly-operations.js).
//   2. A plan is bound to WHERE and WHO: the environment's origin and organization id, and the signed-in user id, both
//      read from WhoAmI. The digest covers the plan and that binding, and an apply needs the same digest back, from the
//      same organization and user - approving one review never authorizes a different plan, org or person.
//   3. Everything that holds business data (the plan's before/after values, row names, the filter text, the server's
//      per-row error text) is written ONLY to files nobody but the current user can read (scripts/host/private-folder.js, through the `operations` port). What
//      this module returns - and so what the CLI prints - is counts, codes, ids and paths.
//   4. A durable journal: an entry is written BEFORE a write is sent and another AFTER its result. Between them, a batch
//      journal (`batches-NNN-<phase>.jsonl`, through the SDK's per-batch seam `beforeBatch` / `afterBatch`) records each
//      batch's INTENT - its rows and a digest of them - on the disk before the batch is sent, and its OUTCOME after its
//      answer. A send with no result means the process died while rows may have been written; the next run settles it
//      from that batch journal by reading only, never by sending again (data/fix-batch-log.js): a row whose batch was opened
//      and has no outcome is `unknown`, a row no batch was opened for is `notAttempted`. A send with no batch journal (a
//      journal written before it existed, or a stop before its first byte) cannot be settled, so the operation refuses to
//      continue and the maker plans afresh (a new plan reads the rows as they now are: rows already written read as
//      unchanged).
//   5. `resume` sends only the last result's `remaining` - the SDK's notAttempted rows - and never retries an
//      `unknown` row. `revert` sends the results' own revert plans (conditional on the tokens OUR writes produced) and
//      needs its own, fresh consent. A revert the SDK stopped before a row was written (a refusal before its first
//      write, or a 403/throttle stop that left rows notAttempted) can be CONTINUED: the rows still pending get a new
//      review and a new digest, and a row the revert already wrote - or whose outcome is unknown - is never sent again.
//      A forward write the SDK gives no inverse for (an `unknown` row, or one acknowledged without the token it
//      produced) is never treated as undone: the revert reports it as `unrevertible` (see fix-outcomes.js unrevertibleOf).
//   6. One writer at a time. Every write takes a lease on the environment and table; a repair bound to an app
//      (`appUniqueName`) also takes THE SAME build lease a build of that app takes - the app's lock in the build's
//      workspace (scripts/host/app-operation-lease.js applyWorkspaceOf: `<appDir>/.maker-workspace`, or the `workspaceDir` the
//      build was given). The lease scope of an operation's first write is recorded, and every later write of it
//      (resume, revert) must name the same app and workspace: a revert that left out `--app` would otherwise write
//      while a build of the app is running.
//   7. Each result carries the attempt's own `summary` AND the whole operation's `operation` - every row's outcome
//      folded across its runs, so an `unknown` row from an earlier run is never hidden by a later clean one. Its
//      `status` is one word (OPERATION_SUCCESS lists the ones that mean every planned change was made); the CLI exits
//      non-zero on any other.
//
// Its I/O comes as ports (createDataFixRunner): `files` (paths, reads and listings of the operation folder), `clock` (the times its
// records carry) and `operations` (the private files, the exclusive plan folder, the leases and the platform the lease scope folds
// case on); scripts/host/data-fix-runner.js hands it the Node ones. What it decides, and every word and file it writes, is unchanged.
const { sha256 } = require('../support/hash.js');
const { GUID_RE, readOnlyHttpClient, isNonEmptyString, findingOf } = require('../support/readonly-operations.js');
const { takePorts } = require('../support/required-ports.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them
const { ROW_STATUSES, PLAN_SOURCE, withBatchJournal, DataFixRunnerError, canonical, pad, resultSummary, textInParts, foldRows, zeroCounts, zeroVerification, operationOf, unrevertibleOf, withUnrevertible, unrevertibleText, refusedBeforeWrite, rowIdsOf, interruptedSend, refuseUnknownOutcome, unjournaledRevertState, refuseLostSend, sayingLate, batchLogNameOf, usableName, resultEntriesWritten, lateFrom } = require('./fix-outcomes.js');
// The batch journal's modules (data/fix-batch-log.js and what it loads, data/fix-revert-state.js) are NOT loaded here: a run that neither
// writes nor reads a batch journal - a plan, an approval, a revert's review of a folder written before the journal existed, every
// command that is not a data fix - loads the modules it loaded before the journal existed, and no more (batchModules below loads them on
// the routes that write or read one).

const MAX_ROWS = 50000;
const OPERATIONS_DIR = '.data-fix';
const PLAN_FILE = 'plan.json';
const REVIEW_FILE = 'review.txt';
const APPROVAL_FILE = 'approval.json';
const JOURNAL_RE = /^journal-(\d{3})-(apply|resume|revert)-(send|result)\.json$/;
const RESULT_RE = /^result-(\d{3})-(apply|resume|revert)\.json$/;
// A send's batch journal (data/fix-batch-log.js batchLogName), told from the folder's listing alone: no file is probed for it.
const BATCH_LOG_RE = /^batches-(\d{3})-(apply|resume|revert)\.jsonl$/;
const digestOf = (value) => sha256(canonical(value));
// The operation statuses that mean every planned change was made (or there was none to make). Anything else -
// unknown, failed, conflicted, partial, unverified, unrevertible - is a repair (or revert) that did not do what was
// approved. `nothingToRevert` is a proven no-op only: no forward write may have been made.
const OPERATION_SUCCESS = Object.freeze(['repaired', 'reverted', 'nothingToWrite', 'nothingToRevert']);

// The request the SDK takes, checked before anything is read. The SDK's own default for a filter plan is 5000 rows;
// this wrapper requires the maker to say how many rows the filter may select, so a too-wide filter is refused by a
// number the maker chose, not by a default they never saw.
function checkRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new DataFixRunnerError('DATA_FIX_REQUEST_INVALID', 'The data fix request must be an object.');
  const allowed = new Set(['table', 'filter', 'set', 'maxRows', 'rows']);
  const extra = Object.keys(request).filter((k) => !allowed.has(k));
  if (extra.length) throw new DataFixRunnerError('DATA_FIX_REQUEST_INVALID', `The data fix request has unknown keys: ${extra.join(', ')}.`);
  if (!isNonEmptyString(request.table)) throw new DataFixRunnerError('DATA_FIX_REQUEST_INVALID', 'The data fix request needs `table`, a table logical name.');
  const byFilter = request.filter !== undefined;
  const byRows = request.rows !== undefined;
  if (byFilter === byRows) throw new DataFixRunnerError('DATA_FIX_REQUEST_INVALID', 'The data fix request needs exactly one of `filter` (with `set` and `maxRows`) or `rows`.');
  if (byFilter) {
    if (!Number.isInteger(request.maxRows) || request.maxRows < 1 || request.maxRows > MAX_ROWS) {
      throw new DataFixRunnerError('DATA_FIX_MAX_ROWS_REQUIRED', `A filter plan needs an explicit \`maxRows\`, an integer 1..${MAX_ROWS}: the most rows the filter may select.`);
    }
    return { table: request.table, filter: request.filter, set: request.set, maxRows: request.maxRows };
  }
  if (request.set !== undefined || request.maxRows !== undefined) throw new DataFixRunnerError('DATA_FIX_REQUEST_INVALID', 'A rows plan carries each row\'s own `set`; `set` and `maxRows` belong to a filter plan.');
  return { table: request.table, rows: request.rows };
}

// WhoAmI is the standard Dataverse function: GET <origin>/api/data/v9.2/WhoAmI answers
//   { "BusinessUnitId": "<guid>", "UserId": "<guid>", "OrganizationId": "<guid>" }
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/whoami
// Anything else is refused: an identity that cannot be read cannot bind a plan.
async function readIdentity(httpClient, origin) {
  let res;
  try {
    res = await httpClient.get(`${origin}/api/data/v9.2/WhoAmI`);
  } catch (err) {
    throw new DataFixRunnerError('DATA_FIX_IDENTITY_UNREADABLE', 'Reading who is signed in (WhoAmI) failed in transport.');
  }
  const body = res && res.body;
  const userId = body && body.UserId;
  const organizationId = body && body.OrganizationId;
  if (!res || res.status !== 200 || !GUID_RE.test(String(userId)) || !GUID_RE.test(String(organizationId))) {
    throw new DataFixRunnerError('DATA_FIX_IDENTITY_UNREADABLE', `Reading who is signed in (WhoAmI) did not return a user and an organization (HTTP ${res && res.status}).`);
  }
  return { environment: { origin, organizationId: organizationId.toLowerCase() }, actor: { userId: userId.toLowerCase() } };
}

function sameIdentity(a, b) {
  if (a.environment.origin !== b.environment.origin || a.environment.organizationId !== b.environment.organizationId) return 'environment';
  if (a.actor.userId !== b.actor.userId) return 'actor';
  return null;
}

// Counts only: this is what the CLI prints, so it never carries a value, a row name or the filter text.
function planSummary(plan) {
  return {
    table: plan.table.logicalName,
    selection: plan.selection.by === 'filter' ? { by: 'filter', maxRows: plan.selection.maxRows, matched: plan.selection.matched } : { ...plan.selection },
    columns: plan.columns.map((c) => c.logicalName),
    counts: { write: plan.rows.length, unchanged: plan.unchanged.length, excluded: plan.excluded.length, missing: plan.missing.length, staleSinceRead: plan.staleSinceRead.length },
  };
}

// The maker's review: every row's before and after, in a private file. Values are rendered as JSON so an empty string,
// null and a number stay distinguishable.
//
// The rows' lines are joined a block at a time, not all at once: a plan can hold 50,000 rows, and every line of the text, held as its own
// string of parts until one join, took about twice the finished text's memory on top of it. This was the plan's largest moment, and a
// plan made through the engine has the engine's code in memory as well. Joining each block's lines with '\n' and then the blocks with
// '\n' gives the same text as joining every line.
const REVIEW_BLOCK_ROWS = 500;
function reviewText(plan, title) {
  const head = [title, `table: ${plan.table.logicalName}`, `rows to write: ${plan.rows.length}`, ''];
  if (plan.selection.by === 'filter') head.splice(2, 0, `filter: ${plan.selection.filter} (maxRows ${plan.selection.maxRows}, matched ${plan.selection.matched})`);
  const blocks = [head.join('\n')];
  for (let start = 0; start < plan.rows.length; start += REVIEW_BLOCK_ROWS) {
    const lines = [];
    for (const row of plan.rows.slice(start, start + REVIEW_BLOCK_ROWS)) {
      lines.push(`${row.id}  ${row.name === null ? '(no name)' : JSON.stringify(row.name)}`);
      for (const column of Object.keys(row.after)) lines.push(`  ${column}: ${JSON.stringify(row.before[column])} -> ${JSON.stringify(row.after[column])}`);
    }
    blocks.push(lines.join('\n'));
  }
  const tail = [];
  for (const [label, list] of [['unchanged', plan.unchanged], ['missing', plan.missing], ['staleSinceRead', plan.staleSinceRead]]) {
    if (list.length) tail.push('', `${label}: ${list.join(', ')}`);
  }
  if (plan.excluded.length) tail.push('', 'excluded:', ...plan.excluded.map((e) => `  ${e.id} ${e.column}: ${e.reason}`));
  if (tail.length) blocks.push(tail.join('\n'));
  return `${blocks.join('\n')}\n`;
}

// Moves a record's plan into a holder for the send (sendJournaled), so the record no longer reaches it.
function takePlan(record) {
  const held = { plan: record.plan };
  record.plan = null;
  return held;
}

/**
 * The data fix over its ports. `files`: join, resolve, basename, dirname, readText, readdir, mkdirp. `clock`: now (ms). `operations`:
 * exists, mkdirNew (an exclusive, non-recursive make: a plan folder that exists already is an error), createPrivate(dir, name, text - or, for a result, its parts),
 * appendPrivate(file, text) (adds a record to the end of a private file - the batch journal - and resolves once it is on the disk: its first
 * call for a file makes it, exclusively and private, and each later one adds only to that same file), readLines(file, onLine) (calls
 * onLine with each whole line of a file, in order, until it answers false; a last line with no line end is not given; it is synchronous: every line is given before it returns; true when the file ended with a whole line), acquireLease(root, { file }) and releaseLease(lease) (the apply-snapshot store's), withAppBuildLease(args, operation) and
 * applyWorkspaceOf(args) (the app's build lease), platform(). A port that is absent is refused (PORT_MISSING) before anything is done.
 * Each port and method is read once, here (takePorts), so the lease released in a `finally` is the one checked.
 */
function createDataFixRunner(ports) {
  const { files, clock, operations } = takePorts('createDataFixRunner', ports, {
    files: ['join', 'resolve', 'basename', 'dirname', 'readText', 'readdir', 'mkdirp'],
    clock: ['now'],
    operations: ['exists', 'mkdirNew', 'createPrivate', 'appendPrivate', 'readLines', 'acquireLease', 'releaseLease', 'withAppBuildLease', 'applyWorkspaceOf', 'platform'],
  });
  const isoNow = () => new Date(clock.now()).toISOString();

  const operationsRoot = (appDir) => files.join(files.resolve(appDir), OPERATIONS_DIR);
  function operationDir(appDir, planId) {
    if (!GUID_RE.test(String(planId))) throw new DataFixRunnerError('DATA_FIX_PLAN_ID_INVALID', 'The plan id must be the GUID `plan` printed.');
    return files.join(operationsRoot(appDir), String(planId).toLowerCase());
  }

  function writePrivateJson(dir, name, value) {
    return operations.createPrivate(dir, name, `${JSON.stringify(value, null, 2)}\n`);
  }
  const isEmpty = (file) => { try { return files.readText(file) === ''; } catch { return false; } };
  const recordAt = (dir, base) => usableName(base, (name) => operations.exists(files.join(dir, name)), (name) => isEmpty(files.join(dir, name)));
  function readJson(file, code) {
    try {
      return JSON.parse(files.readText(file));
    } catch {
      throw new DataFixRunnerError(code, `${files.basename(file)} is missing or unreadable in ${files.dirname(file)}.`);
    }
  }

  /**
   * Plans a data fix, GET-only, and records it privately under `<appDir>/.data-fix/<planId>/`.
   * @param {object} args
   * @param {string} args.origin - the environment's https origin
   * @param {object} args.httpClient - the SDK's HttpClient for `origin`
   * @param {(httpClient: object) => object} args.makeSdk - builds a Maker SDK over the given HttpClient
   * @param {string} args.appDir - the user's app directory
   * @param {object} args.request - the SDK request: {table, filter, set, maxRows} or {table, rows}. Taken: once checked, `args.request`
   *   is set to undefined (below).
   * @returns {Promise<{planId, planDigest, folder, review, summary, gets}>}
   */
  async function planDataFix(args) {
    const { origin, httpClient, makeSdk, appDir } = args;
    // A plan of named rows can name 50,000 of them, and the SDK needs the request only to read them. An async function keeps its
    // arguments, and every variable it has set, until it returns, so the request is taken out of `args` here and `checked` is dropped
    // once the SDK has read: what is left of the request is then free while the plan is digested, written and rendered for review,
    // the plan's largest moments.
    let checked = checkRequest(args.request);
    args.request = undefined;
    const readOnly = readOnlyHttpClient(httpClient);
    const identity = await readIdentity(readOnly.client, origin);
    const plan = await familiesOf(makeSdk(readOnly.client)).records.planDataFix(checked);
    const recorded = { table: checked.table, by: checked.filter !== undefined ? 'filter' : 'rows', ...(checked.maxRows ? { maxRows: checked.maxRows } : {}) };
    checked = null;
    if (readOnly.stats.refusedWrites > 0) {
      throw new DataFixRunnerError('DATA_FIX_PLAN_NOT_READ_ONLY', 'Planning attempted a write; it was refused before it was sent, and no plan was recorded.');
    }
    if (!plan || plan.kind !== 'dataFixPlan' || !GUID_RE.test(String(plan.planId))) throw new DataFixRunnerError('DATA_FIX_PLAN_INVALID', 'The SDK returned something that is not a data fix plan.');
    const planDigest = digestOf({ ...identity, plan });
    const dir = operationDir(appDir, plan.planId);
    files.mkdirp(files.dirname(dir));
    operations.mkdirNew(dir);
    writePrivateJson(dir, PLAN_FILE, { kind: 'dataFixOperation', version: 1, planDigest, ...identity, request: recorded, plan });
    const review = operations.createPrivate(dir, REVIEW_FILE, reviewText(plan, `Data fix plan ${plan.planId}`));
    return { planId: plan.planId.toLowerCase(), planDigest, folder: dir, review, summary: planSummary(plan), gets: readOnly.stats.gets };
  }

  function loadPlan(dir) {
    const record = readJson(files.join(dir, PLAN_FILE), 'DATA_FIX_PLAN_NOT_FOUND');
    const { planDigest, environment, actor, plan } = record;
    if (!plan || !environment || !actor || digestOf({ environment, actor, plan }) !== planDigest) {
      throw new DataFixRunnerError('DATA_FIX_PLAN_TAMPERED', 'The recorded plan no longer matches its digest; plan again.');
    }
    return record;
  }

  /**
   * Records the maker's approval of a plan: the digest they were shown, checked against the recorded plan, from the
   * organization and user the plan was read as. Throws DATA_FIX_APPROVAL_MISMATCH (details.field: digest | environment |
   * actor) otherwise; nothing is written then.
   */
  async function approvePlan({ origin, httpClient, appDir, planId, digest }) {
    const dir = operationDir(appDir, planId);
    const record = loadPlan(dir);
    if (digest !== record.planDigest) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', 'The approved digest is not this plan\'s digest; review the plan and approve the digest `plan` printed.', { field: 'digest' });
    const identity = await readIdentity(httpClient, origin);
    const field = sameIdentity(identity, record);
    if (field) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', `The plan was read in another ${field === 'actor' ? 'user\'s session' : 'environment'}; it can be approved only there.`, { field });
    const { name, there } = recordAt(dir, APPROVAL_FILE);
    if (there) {
      const prior = readJson(files.join(dir, name), 'DATA_FIX_APPROVAL_UNREADABLE');
      if (prior.planDigest !== record.planDigest) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', 'A different approval is already recorded for this plan.', { field: 'digest' });
      return { approval: files.join(dir, name), alreadyApproved: true };
    }
    return { alreadyApproved: false, approval: writePrivateJson(dir, name, { planDigest: record.planDigest, ...identity, rows: record.plan.rows.length, approvedAt: isoNow() }) };
  }

  // The operation's journal entries and results, in sequence order, and the names of its batch journals - each told from the folder's
  // listing, which is read twice, as it always was: no file is probed for. In a folder that holds a batch journal, two files of one
  // sequence number are refused, whichever the folder lists first: which of them a reader saw last would otherwise decide what the
  // operation did. A folder with none is read exactly as before the batch journal existed.
  function journalOf(dir, all = false) {
    const batches = new Set();
    const entries = files.readdir(dir).map((name) => {
      if (BATCH_LOG_RE.test(name)) batches.add(name);
      return JOURNAL_RE.exec(name);
    }).filter(Boolean).map((m) => ({ seq: Number(m[1]), phase: m[2], event: m[3], name: m[0] })).sort((a, b) => a.seq - b.seq);
    const results = files.readdir(dir).map((name) => RESULT_RE.exec(name)).filter(Boolean)
      .map((m) => ({ seq: Number(m[1]), phase: m[2], name: m[0] })).sort((a, b) => a.seq - b.seq);
    if (batches.size) {
      const twice = (list) => list.some((e, i) => i > 0 && list[i - 1].seq === e.seq);
      if (twice(entries) || twice(results)) throw new DataFixRunnerError('DATA_FIX_JOURNAL_UNREADABLE', 'The operation\'s journal holds two records of one step; nothing was sent. Plan again.');
      refuseLostSend(entries, batches);
    }
    return { entries: resultEntriesWritten(entries, results, (name) => isEmpty(files.join(dir, name)), (name, code) => readJson(files.join(dir, name), code), all), results, batches, next: entries.length ? entries[entries.length - 1].seq + 1 : 1 };
  }

  // The batch journal's modules, loaded on the first route that writes or reads a batch journal (and only then: see the requires above).
  let loaded = null;
  function batchModules() {
    if (!loaded) {
      const { createBatchLog, writesOf } = require('./fix-batch-log.js');
      const batchLog = createBatchLog({ files, operations, isoNow, readJson, writePrivateJson, journalOf });
      const { createRevertState } = require('./fix-revert-state.js');
      loaded = { batchLog, writesOf, revertState: createRevertState({ files, readJson, batchLog }) };
    }
    return loaded;
  }

  // The journal a write continues from: when its last send has no result, settled from what that send left (fix-batch-log.js) -
  // or refused when the folder's listing holds no batch journal of that send, as a send with no result always was - and then held
  // to the lease scope of the operation's first write. A send with no batch journal is refused before the lease scope is read, in
  // the order the build before the batch journal refused it.
  async function settledJournal(dir, record, scope, run, all) {
    const journal = journalOf(dir, all);
    const send = interruptedSend(journal);
    if (send && (!journal.batches.has(batchLogNameOf(send)) || send !== journal.entries[journal.entries.length - 1])) refuseUnknownOutcome(journal);
    checkLeaseScope(dir, journal, scope);
    if (send) Object.assign(run, { sent: true }, send.phase === 'revert' ? { verb: 'revert' } : {}); // by an earlier run
    return !send ? journal : batchModules().batchLog.settleInterrupted(dir, journal, send, record);
  }
  // Sends one plan through the SDK with a journal entry on each side of it. The send entry carries the binding the caller
  // gives - the lease scope included (see withOperationLease) - so every later write of the operation can be held to it.
  //
  // The plan comes in a holder (`held.plan`) that the send empties, and the SDK's result is turned into its file's text and summary
  // inside applyAndRender, whose frame ends before that text is written. With 50,000 rows the recorded plan, the result and the
  // result's text are each tens of MB: a plan or a result still reachable from a waiting caller's frame while the text is written is
  // what decides whether a heap of 80 MB is enough. The text is handed to its private file in PARTS (fix-outcomes.js textInParts:
  // slices of the one text), so it is not encoded into one more buffer of its size, and the host gives the file the result's name
  // once it is whole. What the file holds, and what is read and thrown, and in what order, is what it always was.
  //
  // The SDK is called ONCE for the whole plan, as it always was; the batch journal rides on its per-batch seam (fix-batch-log.js
  // batchJournal, made at the SDK's first batch callback: fix-outcomes.js withBatchJournal). `source` names the plan sent (fix-batch-log.js
  // sourcePlan), and the journal's header carries it and the send entry's own time: the clock is read once for both. What each row writes
  // is taken from the plan then (writesOf), held for the journal in place of the plan, and let go of once the SDK has answered.
  async function sendJournaled({ dir, journal, phase, sdk, held, options, binding, source, run }) {
    const seq = journal.next;
    const at = isoNow();
    const planId = held.plan.planId;
    const rows = held.plan.rows.length;
    writePrivateJson(dir, `journal-${pad(seq)}-${phase}-send.json`, { seq, phase, ...binding, planId, rows, at });
    const seam = withBatchJournal(options, held.plan, (plan) => batchModules().batchLog.batchJournal(dir, { seq, phase, planId, rows, source, at }, batchModules().writesOf(plan)), run);
    let rendered;
    try {
      rendered = await applyAndRender(sdk, held, seam.options, run);
    } catch (err) {
      if (!refusedBeforeWrite(err)) throw err;
      // The refusal is printed, so only a real code (findingOf's check) or the SDK's error class name is named in it -
      // never free text standing where a code should be.
      const { code } = findingOf(err, 'DATA_FIX_REFUSED');
      const label = code !== 'DATA_FIX_REFUSED' || !/^[A-Za-z]+Error$/.test(String(err.name)) ? code : err.name;
      writePrivateJson(dir, `journal-${pad(seq + 1)}-${phase}-result.json`, { seq: seq + 1, phase, refusedBeforeWrite: { code: label }, at: isoNow() });
      throw lateFrom(err.cause, new DataFixRunnerError(code, `The SDK refused the ${phase} before writing anything: ${label}.`, { refusedBeforeWrite: true }));
    } finally {
      seam.release();
    }
    if (rendered.unrendered) throw rendered.unrendered.err;
    const resultFile = operations.createPrivate(dir, `result-${pad(seq + 1)}-${phase}.json`, textInParts(rendered.text));
    if (rendered.unsummarised) throw rendered.unsummarised.err;
    const { summary } = rendered;
    rendered = null;
    writePrivateJson(dir, `journal-${pad(seq + 1)}-${phase}-result.json`, { seq: seq + 1, phase, result: files.basename(resultFile), summary, at: isoNow() });
    // Only the summary leaves: the caller reads the operation's results back from their files.
    return { summary, resultFile };
  }

  // The SDK's write of `held.plan`, and its result as the text of its file and its summary. A throw of the SDK's is thrown as it is (the
  // caller tells a refusal before the first write from any other); a throw of the rendering is handed back, to be thrown where it
  // always was - the text's before anything is written, the summary's after the result file. The result is rendered ONCE.
  async function applyAndRender(sdk, held, options, run) {
    let plan = held.plan;
    held.plan = null;
    const result = await sdk.applyDataFix(plan, options);
    [plan, run.sent] = [null, true];
    let text;
    try {
      text = `${JSON.stringify(result, null, 2)}\n`;
    } catch (err) {
      return { unrendered: { err } };
    }
    try {
      return { text, summary: resultSummary(result) };
    } catch (err) {
      return { text, unsummarised: { err } };
    }
  }

  // The lease scope of a write: the app whose build lease it holds (lower-cased: host/app-operation-lease.js compares app
  // names without regard to case) and that lease's workspace folder - or neither, for a repair bound to no app. The
  // folder is compared as its resolved path, case-folded on Windows, where two spellings name one folder.
  function leaseScopeOf({ appDir, appUniqueName, workspaceDir }) {
    if (!isNonEmptyString(appUniqueName)) return { app: null, workspace: null };
    const folder = files.resolve(operations.applyWorkspaceOf({ appDir, workspaceDir }));
    return { app: appUniqueName.toLowerCase(), workspace: operations.platform() === 'win32' ? folder.toLowerCase() : folder };
  }

  // Every write of an operation is made under the lease scope of its first write: a resume or revert that named no app
  // (or another workspace) would take a different lock, and could write while a build of the app is applying.
  function checkLeaseScope(dir, journal, scope) {
    const first = journal.entries.find((e) => e.event === 'send');
    if (!first) return;
    const recorded = readJson(files.join(dir, first.name), 'DATA_FIX_JOURNAL_UNREADABLE').leaseScope || { app: null, workspace: null };
    if (recorded.app !== scope.app || recorded.workspace !== scope.workspace) {
      throw new DataFixRunnerError('DATA_FIX_LEASE_MISMATCH', recorded.app
        ? 'This plan was first written under an app\'s build lease; every later write of it needs the same --app and --workspace as that first write. Nothing was sent.'
        : 'This plan was first written without --app; every later write of it must leave out --app and --workspace too. Nothing was sent.');
    }
  }

  // One writer per plan's table, and - for a repair bound to an app - no write while a build of that app is applying.
  // The environment-and-table lease is always taken; when an app is named, the app's build lease (the very lock a build
  // takes, in the build's workspace) is taken inside it. A held build lock is DATA_FIX_BUSY with a fixed message: the
  // lease's own refusal quotes the lock's path. Both are released however the operation ends.
  async function withOperationLease({ appDir, appUniqueName, workspaceDir, origin, table }, operation) {
    const root = operationsRoot(appDir);
    const lease = operations.acquireLease(root, { file: `data-fix.${sha256(`${origin}|${table}`).slice(0, 16)}.lock` });
    if (!lease.ok) throw new DataFixRunnerError('DATA_FIX_BUSY', `Another data fix of ${table} in this environment is running (${lease.reason}).`);
    try {
      if (!isNonEmptyString(appUniqueName)) return await operation();
      let entered = false;
      try {
        return await operations.withAppBuildLease({ workspaceDir: operations.applyWorkspaceOf({ appDir, workspaceDir }), appUniqueName }, () => {
          entered = true;
          return operation();
        });
      } catch (err) {
        // Only a refusal to TAKE the lease is mapped; an error the operation itself threw passes through unchanged.
        if (!entered && err && err.code === 'build-locked') {
          throw new DataFixRunnerError('DATA_FIX_BUSY', 'A build of this app (or another data fix bound to it) holds its build lease; nothing was written. Run the repair again after it finishes.');
        }
        throw err;
      }
    } finally {
      operations.releaseLease(lease);
    }
  }

  // The forward (apply, resume) results, each with its file's name: a plan a later send carried is named by the result it came from.
  function forwardNamed(dir, journal) {
    return journal.results.filter((r) => r.phase !== 'revert').map((r) => ({ name: r.name, result: readJson(files.join(dir, r.name), 'DATA_FIX_RESULT_UNREADABLE') }));
  }
  const forwardResults = (dir, journal) => forwardNamed(dir, journal).map((r) => r.result);

  async function bindAndCheck({ origin, httpClient, dir, approve }) {
    const record = loadPlan(dir);
    if (approve !== record.planDigest) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', 'The approved digest is not this plan\'s digest.', { field: 'digest' });
    const identity = await readIdentity(httpClient, origin);
    const field = sameIdentity(identity, record);
    if (field) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', `This plan was read in another ${field === 'actor' ? 'user\'s session' : 'environment'}.`, { field });
    return { record, binding: { planDigest: record.planDigest, ...identity } };
  }

  /**
   * Applies an approved plan once. `approve` is the plan digest; the approval is recorded first when it is not already.
   * `appUniqueName` binds the repair to that app's build lease, in `workspaceDir` when the build was given one (else the
   * app folder's `.maker-workspace`, as the build's own default).
   * @returns {Promise<{planId, phase:'apply', summary, operation, resultFile}>}
   */
  async function applyApprovedPlan({ origin, httpClient, makeSdk, appDir, appUniqueName, workspaceDir, planId, approve, options }, run) {
    const dir = operationDir(appDir, planId);
    await approvePlan({ origin, httpClient, appDir, planId, digest: approve });
    const { record, binding } = await bindAndCheck({ origin, httpClient, dir, approve });
    if (!record.plan.rows.length) {
      return { planId: record.plan.planId, phase: 'apply', summary: { complete: true, counts: zeroCounts(), nothingToWrite: true }, operation: { status: 'nothingToWrite', counts: zeroCounts(), verification: zeroVerification(), rows: 0 } };
    }
    const leaseScope = leaseScopeOf({ appDir, appUniqueName, workspaceDir });
    return withOperationLease({ appDir, appUniqueName, workspaceDir, origin, table: record.plan.table.logicalName }, async () => {
      const journal = await settledJournal(dir, record, leaseScope, run);
      // Every send has its result here (settledJournal); only a result the SDK refused before writing lets the plan be applied again.
      if (journal.entries.some((e) => e.phase === 'apply' && e.event === 'result' && !isRefusal(dir, e))) {
        throw new DataFixRunnerError('DATA_FIX_ALREADY_APPLIED', 'This plan was already applied; use `resume` for its remaining rows or `revert`.');
      }
      // Only the plan's id and its rows' ids are kept past the send: the recorded plan (every row's before and after) moves into the
      // send's holder, which the send empties (sendJournaled says why). Read through `record`, never into a local of this frame.
      const [recordedId, planRows] = [record.plan.planId, rowIdsOf(record)];
      const { summary, resultFile } = await sendJournaled({ dir, journal, phase: 'apply', sdk: makeSdk(httpClient), held: takePlan(record), options, binding: { ...binding, leaseScope }, source: PLAN_SOURCE, run });
      const operation = operationOf('apply', foldRows(planRows, forwardResults(dir, journalOf(dir))));
      return { planId: recordedId, phase: 'apply', summary, operation, resultFile };
    });
  }

  const isRefusal = (dir, entry) => { try { return !!JSON.parse(files.readText(files.join(dir, entry.name))).refusedBeforeWrite; } catch { return false; } };

  /**
   * Continues an applied plan with the last result's `remaining` - its notAttempted rows only (the same tokens the plan
   * read, so a row another writer changed meanwhile is a conflict, never overwritten). An `unknown` row is never sent
   * again, and it stays in the operation's outcome: a clean resume after it is still not a repaired operation. Refused
   * once a revert of the plan was sent (DATA_FIX_REVERTED). Needs the plan digest again.
   */
  async function resumeRemaining({ origin, httpClient, makeSdk, appDir, appUniqueName, workspaceDir, planId, approve, options }, run) {
    const dir = operationDir(appDir, planId);
    const { record, binding } = await bindAndCheck({ origin, httpClient, dir, approve });
    const leaseScope = leaseScopeOf({ appDir, appUniqueName, workspaceDir });
    return withOperationLease({ appDir, appUniqueName, workspaceDir, origin, table: record.plan.table.logicalName }, async () => {
      const journal = await settledJournal(dir, record, leaseScope, run);
      // A revert put rows back to their values before the fix; resuming the fix now would write over that restore.
      if (journal.entries.some((e) => e.phase === 'revert' && e.event === 'send')) {
        throw new DataFixRunnerError('DATA_FIX_REVERTED', 'A revert of this plan was sent, so it cannot be resumed. Plan again to repair the rows as they are now.');
      }
      // Settled: the folds below read only the rows' ids, so this call's own parse of the plan keeps them in place of every row's before and after (tens of MB
      // at 50,000 rows) before the forward results are read again. A `rows` that is not an array is left for the fold to refuse as it always did.
      if (Array.isArray(record.plan.rows)) record.plan = { planId: record.plan.planId, rows: rowIdsOf(record) };
      const next = remainingOf(dir, journal, record);
      if (next.nothingRemaining) return next.nothingRemaining;
      const { summary, resultFile } = await sendJournaled({ dir, journal, phase: 'resume', sdk: makeSdk(httpClient), held: next.held, options, binding: { ...binding, leaseScope }, source: next.source, run });
      const operation = operationOf('apply', foldRows(record.plan.rows, forwardResults(dir, journalOf(dir))));
      return { planId: record.plan.planId, phase: 'resume', summary, operation, resultFile };
    });
  }

  // What a resume sends: the last forward result's `remaining`, in a holder the send empties, and the source it is recorded at - or,
  // when nothing remains, the resume's answer. The forward results are read in this frame, which ends before the send: a resume
  // after a stopped 50,000-row apply would otherwise hold every earlier result (tens of MB each) through the send and through the
  // re-read after it. What is read, checked and thrown, and in what order, is what it always was.
  function remainingOf(dir, journal, record) {
    const named = forwardNamed(dir, journal);
    const results = named.map((r) => r.result);
    if (!results.length) throw new DataFixRunnerError('DATA_FIX_NOT_APPLIED', 'This plan has not been applied; apply it first.');
    const last = results[results.length - 1];
    if (!last.remaining || !last.remaining.rows.length) {
      const operation = operationOf('apply', foldRows(record.plan.rows, results));
      return { nothingRemaining: { planId: record.plan.planId, phase: 'resume', nothingRemaining: true, summary: { nothingRemaining: true, ...resultSummary(last) }, operation } };
    }
    // `remaining` is the SDK's; this only refuses to trust it past its contract - every row in it must have been
    // notAttempted in that result.
    const notAttempted = new Set(last.outcomes.filter((o) => o.status === 'notAttempted').map((o) => o.id.toLowerCase()));
    if (!last.remaining.rows.every((row) => notAttempted.has(row.id.toLowerCase()))) {
      throw new DataFixRunnerError('DATA_FIX_REMAINING_INVALID', 'The recorded remaining rows include a row that was attempted; nothing was sent. Plan again.');
    }
    return { held: { plan: last.remaining }, source: { file: named[named.length - 1].name, member: 'remaining' } };
  }

  // Where a revert stands, from its journal. In a folder that holds no batch journal this is read exactly as it was before the batch
  // journal existed (data/fix-outcomes.js unjournaledRevertState); in one that does, by data/fix-revert-state.js, which tells each send's
  // plan by the source its batch journal names rather than by the plan's id.
  async function revertStateOf(dir, journal, reverts) {
    if (journal.batches.size) return batchModules().revertState(dir, journal, reverts);
    return unjournaledRevertState(journal.entries, reverts, (name, code) => readJson(files.join(dir, name), code));
  }

  /**
   * Reverts what this plan's applies wrote, from their own revert plans. Without `approve` it records a private review
   * and returns the revert digest; with `approve` equal to that digest it sends the revert plans, each row conditional
   * on the token our write produced (a row changed since is a conflict, never overwritten). A revert the SDK stopped
   * before every row was attempted is continued the same way - review (a new digest, covering only the rows still
   * pending), then approve.
   */
  async function revertApplied({ origin, httpClient, makeSdk, appDir, appUniqueName, workspaceDir, planId, approve, options }, run) {
    const dir = operationDir(appDir, planId);
    const record = loadPlan(dir);
    const identity = await readIdentity(httpClient, origin);
    const field = sameIdentity(identity, record);
    if (field) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', `This plan was applied in another ${field === 'actor' ? 'user\'s session' : 'environment'}.`, { field });
    const leaseScope = leaseScopeOf({ appDir, appUniqueName, workspaceDir });
    return withOperationLease({ appDir, appUniqueName, workspaceDir, origin, table: record.plan.table.logicalName }, async () => {
      const journal = await settledJournal(dir, record, leaseScope, run);
      const forward = forwardNamed(dir, journal);
      const reverts = forward.filter((r) => r.result.revert && r.result.revert.rows.length).map((r) => ({ source: { file: r.name, member: 'revert' }, plan: r.result.revert }));
      const plans = reverts.map((e) => e.plan);
      const { counts: unrevertible, rows: unrevertibleRows } = unrevertibleOf(record.plan.rows, forward.map((r) => r.result), plans);
      if (!plans.length) {
        // Nothing can be sent. Only when no forward write may have been made is that a successful no-op.
        const status = unrevertible.rows ? 'unrevertible' : 'nothingToRevert';
        return { planId: record.plan.planId, phase: 'revert', summary: { [status === 'unrevertible' ? 'nothingRevertible' : 'nothingToRevert']: true }, unrevertible, operation: { status, counts: zeroCounts(), verification: zeroVerification(), rows: 0, unrevertible } };
      }
      const state = await revertStateOf(dir, journal, reverts).catch(async (err) => { // an entry that could not be read: an empty one is skipped and its send settled, before anything is sent; any other is refused again
        if (err.code === 'DATA_FIX_JOURNAL_UNREADABLE') return revertStateOf(dir, await settledJournal(dir, record, leaseScope, run, true), reverts);
        throw err;
      });
      if (state.sent && !state.pending.length) {
        throw new DataFixRunnerError('DATA_FIX_ALREADY_REVERTED', 'A revert of this plan was already sent and none of its rows is left to send.', { operation: withUnrevertible(state.operation, unrevertible) });
      }
      // The first revert's digest covers the forward revert plans (as before); a continuation's covers only the plans
      // still pending and the journal position it continues from, so approving an earlier revert never authorizes it.
      const sending = state.sent ? state.pending : reverts;
      const toSend = sending.map((e) => e.plan);
      const revertDigest = digestOf({ ...identity, planDigest: record.planDigest, revert: toSend, ...(state.sent ? { continues: state.lastSeq } : {}) });
      const rows = toSend.reduce((n, p) => n + p.rows.length, 0);
      if (approve === undefined) {
        const { name, there } = recordAt(dir, `revert-review-${revertDigest.slice(0, 12)}.txt`);
        const title = state.sent ? `Continuation of the revert of data fix ${record.plan.planId}` : `Revert of data fix ${record.plan.planId}`;
        const review = there ? files.join(dir, name) : operations.createPrivate(dir, name, toSend.map((p) => reviewText(p, title)).join('\n') + unrevertibleText(unrevertibleRows));
        return { planId: record.plan.planId, phase: 'revert', approvalNeeded: true, continuation: state.sent, revertDigest, rows, unrevertible, review, operation: withUnrevertible(state.operation, unrevertible) };
      }
      if (approve !== revertDigest) throw new DataFixRunnerError('DATA_FIX_APPROVAL_MISMATCH', 'The approved digest is not this revert\'s digest; run revert without --approve to review it.', { field: 'digest' });
      const binding = { planDigest: record.planDigest, revertDigest, ...identity, leaseScope };
      const summaries = [];
      for (const { plan, source } of sending) {
        // eslint-disable-next-line no-await-in-loop
        const { summary } = await sendJournaled({ dir, journal: journalOf(dir), phase: 'revert', sdk: makeSdk(httpClient), held: { plan }, options, binding, source, run });
        summaries.push(summary);
      }
      const counts = Object.fromEntries(ROW_STATUSES.map((s) => [s, summaries.reduce((n, x) => n + x.counts[s], 0)]));
      const { operation } = await revertStateOf(dir, journalOf(dir), reverts);
      return { planId: record.plan.planId, phase: 'revert', summary: { complete: summaries.every((x) => x.complete), counts, parts: summaries }, unrevertible, operation: withUnrevertible(operation, unrevertible) };
    });
  }

  return { planDataFix: sayingLate('plan', planDataFix), approvePlan: sayingLate('apply', approvePlan), applyApprovedPlan: sayingLate('apply', applyApprovedPlan), resumeRemaining: sayingLate('resume', resumeRemaining), revertApplied: sayingLate('revert', revertApplied) };
}

module.exports = {
  MAX_ROWS,
  OPERATIONS_DIR,
  OPERATION_SUCCESS,
  DataFixRunnerError,
  canonical,
  checkRequest,
  readIdentity,
  createDataFixRunner,
};
