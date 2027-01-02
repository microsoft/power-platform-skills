'use strict';
// The page-ownership records a teardown reads on this machine, composed once for every teardown route that reads them through the
// engine: the build's workspace, READ-ONLY (node/records-reader.js), its listing bounded by this machine's limits (node-command-run.js
// LOCAL_RECORD_LIMITS, far past any build's workspace: the command line's own reader read every name, so a hosted runtime's are not
// used), and the workspace folder's own name for a refusal to say. A workspace that is not there is read as no records and is never
// made. There is no fallback to the command line's own reader: a records read this composition refuses is the teardown's refusal.
const path = require('node:path');
const { LOCAL_RECORD_LIMITS, recordStoreLimits } = require('./node-command-run.js');
const { createNodeRecordReader } = require('./node/records-reader.js');
const { createNodeClock } = require('./node/clock.js');
const { dataverseOrigin } = require('./dataverse-auth.js');
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { checkedRecords, pageNamesOf, createPageReaders } = require('../../engine/teardown/page-readers.js');

// The workspace folder's own name, which a refusal says ('.maker-workspace' unless --workspace named another): a name the engine
// would not take as one (a drive's root has none; a control character is no name to print) is left unsaid, never refused.
function folderName(root) {
  const name = path.basename(root);
  return name && name !== '.' && name !== '..' && name.length <= 255 && !/[\\/\u0000-\u001f\u007f-\u009f]/.test(name) ? name : undefined;
}

/**
 * @param {{ workspaceDir: string, clock: object }} options `clock`: the run's clock port (node/clock.js)
 * @returns {{ records: object, recordLimits: object, recordFolder: string | undefined }} the records port, and the limits and folder
 *   name the invocation hands the run (native-views.js recordLimitsOf, recordFolderOf)
 */
function teardownRecords({ workspaceDir, clock }) {
  const root = path.resolve(workspaceDir);
  const records = vouching(createNodeRecordReader({ root, clock, limits: recordStoreLimits(LOCAL_RECORD_LIMITS) }).port);
  return { records, recordLimits: LOCAL_RECORD_LIMITS, recordFolder: folderName(root) };
}

// The port with each record this user's own account does not know handed on as `unvouched` (engine/state/page-ownership-records.js, THE SECOND PROOF). A record that is
// no JSON object, or that already says so, is handed on as it is: the engine's reader judges it.
function vouching(port) {
  const read = async (name) => {
    const answer = await port.read(name);
    if (!answer || !answer.bytes) return answer;
    let record;
    try { record = JSON.parse(Buffer.from(answer.bytes).toString('utf8')); } catch { return answer; }
    if (!record || typeof record !== 'object' || Array.isArray(record) || madeHere(record)) return answer;
    return { ...answer, bytes: new Uint8Array(Buffer.from(JSON.stringify({ ...record, unvouched: true }))) };
  };
  return Object.freeze({ ...port, read });
}
const madeHere = ({ environmentFingerprint: environment, appUniqueName: app, pageId: id }) => {
  try { return require('./made-here-account.js').read({ environment, app, id }) !== null; } catch { return false; }
};

/**
 * The page-ownership readers the engine's teardown apply hands the command line's runner (scripts/host/sdk-teardown.js
 * `opts.pageReaders`): the same composition and the same checks as the preview's (host/app-teardown-plan.js), so the apply refuses
 * what its preview refused. Made LAZILY, at the first read: the entry hands these on before the spec is validated (runTeardownApp
 * validates it), and a malformed spec must be refused there, in today's words, never by a page-name map made from it here. The
 * environment's origin is not taken from the run: it is the same canonicalisation (dataverseOrigin) of the same --env text that
 * openTeardownApply canonicalises for the run's transport, so the records are bound to the environment the run talks to.
 * @param {{ env: string, spec: object, workspaceDir: string }} options
 * @returns {{ ownership: () => Promise<object>, pendingCreations: () => Promise<object[]> }}
 */
function teardownPageReaders({ env, spec, workspaceDir }) {
  let readers = null;
  const built = () => {
    if (readers === null) {
      const { records, recordLimits, recordFolder } = teardownRecords({ workspaceDir, clock: createNodeClock() });
      readers = createPageReaders(checkedRecords(records, { limits: recordLimits, folder: recordFolder }), {
        origin: dataverseOrigin(String(env)), appUniqueName: appUniqueName(spec), pageNames: pageNamesOf(spec),
      });
    }
    return readers;
  };
  return { ownership: () => built().ownership(), pendingCreations: () => built().pendingCreations() };
}

module.exports = { teardownRecords, teardownPageReaders };
