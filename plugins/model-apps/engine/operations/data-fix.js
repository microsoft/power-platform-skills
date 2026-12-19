'use strict';
// data.fix - the bulk data repair of existing rows as an engine operation: the command line's `data-fix.js plan|apply|resume|revert`.
// A plan reads only (GET) and records the plan privately under `<appDir>/.data-fix/<planId>/`; an apply or a resume WRITES the rows the
// approved plan names, and a revert writes back what an apply changed. What a data fix writes, records and refuses, and why, is said in
// engine/data/fix-runner.js, which this operation runs unchanged: the operation only hands it its ports and picks the verb.
//
// Its I/O is its three ports, each method pinned once by the engine before run() (bindings.js pinPorts) and handed to the runner's
// factory once, before anything is read (createDataFixRunner reads each method once through takePorts): a host that lacks one is
// refused CAPABILITY_UNAVAILABLE, naming it, before any file is read or any request is sent.
//   environment - withSession(work): runs `work({ origin, httpClient, makeSdk })` over the host's connection to the environment and
//     ends that connection after (the command line's throwaway SDK workspace); `makeSdk(httpClient)` builds a Maker SDK over a client;
//     planRequest(): a plan's request, { table, filter, set, maxRows } or { table, rows }, the host's own object (read by `plan` only);
//   files - the operation folder's paths and reads: join, resolve, basename, dirname, readText, readdir, mkdirp;
//   journal - the operation's private files and leases: exists, mkdirNew, createPrivate, appendPrivate (a record added to the end of a
//     private file, on the disk before it returns: the batch journal - the first record makes the file, exclusively and private, and each
//     later one is added only to that same file), readLines (each whole line of a file, in order, a chunk at a time, until the caller
//     answers false; SYNCHRONOUS: every line is handed over before it returns - a reader settling a stopped send answers each line in
//     turn and refuses a readLines that answers a promise, since what it reads must be whole before it decides anything; it answers true when
//     the file ended with a whole line, so a file written whole - a result - is refused when its last line was cut short), acquireLease,
//     releaseLease, withAppBuildLease, applyWorkspaceOf, platform; and now() (ms), the clock the recorded
//     times are read from.
//
// A plan's request is read through the environment port, by reference, and is not in the input: a plan of named rows can name 50,000 of
// them, and the engine copies its input once (the host's encoder) and keeps a snapshot of it, so a request in the input would be two
// more copies of every row. The runner reads it in place; the host must keep it unchanged until the operation settles. It is read once,
// when the plan starts, and the runner lets go of it once the SDK has read it, so a host that also lets go (the command line's does)
// frees the rows while the plan is digested, written and rendered for review.
//
// A refusal of the runner's own (DATA_FIX_*) is thrown, as the runner throws it: under the command line's full diagnostics it rides the
// envelope's OPERATION_FAILED as its cause, so the command line prints it exactly as it did before there was an operation.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
// The runner (and what it requires) is loaded when a data fix runs, not with the engine (lazy-functions.js).
const { createDataFixRunner } = lazyFunctions(() => require('../data/fix-runner.js'));

const FILES = ['join', 'resolve', 'basename', 'dirname', 'readText', 'readdir', 'mkdirp'];
const JOURNAL = ['exists', 'mkdirNew', 'createPrivate', 'appendPrivate', 'readLines', 'acquireLease', 'releaseLease', 'withAppBuildLease', 'applyWorkspaceOf', 'platform', 'now'];
const VERBS = ['plan', 'apply', 'resume', 'revert'];

module.exports = {
  id: 'data.fix',
  summary: 'Repair existing rows in bulk: plan a change (read only), apply or resume an approved plan, or revert an applied one.',
  mutates: true,
  capabilities: ['environment', 'files', 'journal'],
  conditionalCapabilities: [],
  calls: { environment: ['withSession', 'planRequest'], files: FILES, journal: JOURNAL },
  services: [],
  conditionalServices: [],
  uses: [],
  features: 'none',
  input: {
    type: 'object',
    required: ['verb', 'appDir'],
    properties: {
      verb: { type: 'string', description: 'plan | apply | resume | revert' },
      appDir: { type: 'string', description: 'the app folder the plan is recorded under (<appDir>/.data-fix/<planId>/)' },
      planId: { type: 'string', description: 'apply, resume, revert: the plan id `plan` answered' },
      approve: { type: 'string', description: 'apply, resume: the plan digest the maker approved; revert: the revert digest its review answered' },
      appUniqueName: { type: 'string', description: 'the app whose build lease the writes run under' },
      workspaceDir: { type: 'string', description: 'the workspace of that app\'s build lease' },
      options: { type: 'any', description: '{ batchSize, maxThrottleWaitMs }' },
    },
  },
  // The verb is checked at admission, before any port or hook is read, so its refusal says nothing changed.
  admit(input) {
    return VERBS.includes(input.verb) ? [] : { message: `verb must be one of ${VERBS.join(', ')}.`, findings: [{ code: 'invalid', path: ['verb'] }], details: { field: 'verb' } };
  },
  async run({ input, ports }) {
    // The engine has already read each declared method once (bindings.js) and refused a missing one before this runs; the runner's
    // factory is handed those methods as the ports it takes once, written as direct calls so every crossing is one the engine pinned.
    const files = {
      join: (...a) => ports.files.join(...a),
      resolve: (...a) => ports.files.resolve(...a),
      basename: (...a) => ports.files.basename(...a),
      dirname: (...a) => ports.files.dirname(...a),
      readText: (...a) => ports.files.readText(...a),
      readdir: (...a) => ports.files.readdir(...a),
      mkdirp: (...a) => ports.files.mkdirp(...a),
    };
    const operations = {
      exists: (...a) => ports.journal.exists(...a),
      mkdirNew: (...a) => ports.journal.mkdirNew(...a),
      createPrivate: (...a) => ports.journal.createPrivate(...a),
      appendPrivate: (...a) => ports.journal.appendPrivate(...a),
      readLines: (...a) => ports.journal.readLines(...a),
      acquireLease: (...a) => ports.journal.acquireLease(...a),
      releaseLease: (...a) => ports.journal.releaseLease(...a),
      withAppBuildLease: (...a) => ports.journal.withAppBuildLease(...a),
      applyWorkspaceOf: (...a) => ports.journal.applyWorkspaceOf(...a),
      platform: (...a) => ports.journal.platform(...a),
    };
    const runner = createDataFixRunner({ files, clock: { now: (...a) => ports.journal.now(...a) }, operations });
    const { verb, appDir } = input;
    return ports.environment.withSession(async ({ origin, httpClient, makeSdk }) => {
      const base = { origin, httpClient, makeSdk, appDir };
      if (verb === 'plan') return runner.planDataFix({ ...base, request: ports.environment.planRequest() });
      const common = { ...base, planId: input.planId, approve: input.approve, appUniqueName: input.appUniqueName, workspaceDir: input.workspaceDir, options: input.options || {} };
      if (verb === 'apply') return runner.applyApprovedPlan(common);
      if (verb === 'resume') return runner.resumeRemaining(common);
      return runner.revertApplied(common);
    });
  },
  // The answer (result-schema.js): a plan's id, digest, folder, review file and counts; a write's phase, operation record and result
  // file, what was left, whether it needs approval, how to go on, a revert's digest and rows. Bounded copies of the runner's own answer:
  // its business values (before/after, row names, the filter) go only to the private files, never to this answer. The files' paths are
  // the host's own folders, so a safe answer says only that there is one.
  result: R.object({
    planId: R.requested,
    planDigest: R.requested,
    folder: R.presence,
    review: R.presence,
    summary: R.requested,
    gets: R.count,
    phase: R.requested,
    operation: R.requested,
    resultFile: R.presence,
    nothingRemaining: R.boolean,
    approvalNeeded: R.boolean,
    continuation: R.requested,
    revertDigest: R.requested,
    rows: R.requested,
    unrevertible: R.requested,
  }),
  VERBS,
};
