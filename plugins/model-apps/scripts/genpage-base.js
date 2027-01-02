#!/usr/bin/env node
'use strict';
// Record or check the base marker an upload compares against (#673).
//
//   node scripts/genpage-base.js record --page-id <id> --file <page.tsx> [--app-id <id>]
//        [--deployed-sha256 <hash>]
//   node scripts/genpage-base.js check --env <url> --app-id <id> --page-id <id> --file <local.tsx> [--keep]
// `check --keep` keeps what someone changed on the page since this maker's last upload or download: the next upload is held to the page as it is now (engine/state/genpage-base.js keepPage). Code that the file does not have is never kept so: it would be lost with the next upload.
//
// `record` without `--deployed-sha256` is the post-download case: the file IS the deployed page,
// so both hashes are the file's. `--deployed-sha256` binds a chosen local file to the hash `check`
// observed, which is not the local file's hash when the user picked a different base.
//
// `--app-id` is optional for `record`: a page needs no app, and a first page is created before the app that
// will hold it (apps.js create takes the page's id), so such a page is recorded with the page alone - a marker
// with no app, which host/genpage-base.js already allows. The first update that names the app the page was
// then placed in proves the page is in that app's navigation, goes ahead on that marker, and records the app.
// `check` still takes the app: it reads the deployed page the way an update of it would.
//
// `check` reads the deployed page, compares, and - only when the normalized texts differ - writes
// `<basename>.deployed.tsx` next to the local file for review. The reads and the comparison are the engine read operation
// page.baseCheck (engine/operations/page-base-check.js), run through the one pipeline over this machine's files and the page
// backend; the copy is written here, as a read operation writes nothing. `record` writes the marker, a local write, and stays here. The SDK's throwaway workspace is
// removed before the result is emitted. A folder it could not remove, which holds the page's source, is a `warnings` entry of the result.

const path = require('node:path');
const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth.js');
const { lazyFunctions } = require('../engine/support/lazy-functions.js'); const { makeGenpageSdk } = lazyFunctions(() => require('./host/genpage-sdk.js'));
const { nodeTransport } = require('./host/node-transport.js');
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const { writeFileSafe } = require('./host/safe-fs.js');
const {
  pageHash,
  writeMarker, keepPage, recordedSettings,
  readPlainText,
  markerPath,
} = require('./host/genpage-base.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { nodePorts } = require('./host/node/ports.js');

const USAGE = 'Usage: node scripts/genpage-base.js record --page-id <id> --file <page.tsx> [--app-id <id>] [--deployed-sha256 <hash>]\n'
  + '       node scripts/genpage-base.js check --env <url> --app-id <id> --page-id <id> --file <local.tsx> [--keep]';

const RECORD_FLAGS = ['app-id', 'page-id', 'file', 'deployed-sha256'];
const CHECK_FLAGS = ['env', 'app-id', 'page-id', 'file']; // each with a value; `--keep` has none
const SHA256_RE = /^[0-9a-fA-F]{64}$/;

function required(flags, names, emit) {
  for (const name of names) {
    if (typeof flags[name] !== 'string' || !flags[name].trim()) {
      return emit(false, { error: `--${name} is required\n${USAGE}` });
    }
  }
  return null;
}

function record(flags, emit) {
  const missing = required(flags, ['page-id', 'file'], emit);
  if (missing) return missing;
  let text;
  try {
    text = readPlainText(path.resolve(flags.file));
  } catch (e) {
    return emit(false, { error: e.message });
  }
  const localSha256 = pageHash(text);
  let deployedSha256 = localSha256;
  if (typeof flags['deployed-sha256'] === 'string') {
    if (!SHA256_RE.test(flags['deployed-sha256'])) {
      return emit(false, { error: '--deployed-sha256 must be a sha256 hex hash from genpage-base.js check' });
    }
    deployedSha256 = flags['deployed-sha256'].toLowerCase();
  }
  try {
    const body = writeMarker(flags.file, {
      version: 1,
      pageId: flags['page-id'],
      // No key for a page no app holds yet: the marker then records the page alone (see the header).
      ...(flags['app-id'] ? { appId: flags['app-id'] } : {}),
      deployedSha256,
      localSha256,
      source: 'download', settings: recordedSettings({ codeFile: flags.file, pageId: flags['page-id'], deployedSha256 }),
    });
    return emit(true, {
      ok: true,
      marker: markerPath(flags.file),
      pageId: body.pageId,
      ...(body.appId ? { appId: body.appId } : {}),
      deployedSha256: body.deployedSha256,
      localSha256: body.localSha256,
      source: body.source,
      recordedAt: body.recordedAt,
    });
  } catch (e) {
    return emit(false, { error: e.message });
  }
}

async function check(flags, emit, deps) {
  const missing = required(flags, ['env', 'app-id', 'page-id', 'file'], emit);
  if (missing) return missing;
  const makeBackend = deps.makeGenpageSdk || makeGenpageSdk;
  // The page backend is made at the operation's first page read: a local file that cannot be read makes none, and a backend that cannot be made is a deployed page that cannot be read.
  let genpage, page;
  let leftOnDisk = null;
  let answer;
  try {
    // The local profile with full diagnostics, over this machine's files (read and path methods only) and the page backend.
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment', 'files'],
      files: nodePorts().files,
      environment: {
        pageRead: async (pageId) => {
          genpage = makeBackend(flags.env, nodeTransport(flags.env));
          return (page = await genpage.read(pageId));
        },
      },
    });
    answer = await engine.run({ op: 'page.baseCheck', input: { pageId: flags['page-id'], appId: flags['app-id'], file: flags.file } });
  } finally {
    // Before any emit, which ends the process: the SDK's throwaway workspace, which holds the page source, would stay on disk. Awaited: the folder is removed once the storage calls the backend had under way have settled.
    // A folder it could not remove (`{ left }`) is a warning in the result: a check that read a page and left its source in the temp directory says so.
    try { if (genpage && typeof genpage.dispose === 'function') leftOnDisk = leftOnDiskWarning(await genpage.dispose()); } catch { /* leave the temp dir */ }
  }
  if (!answer.ok) {
    // The local file is not a plain readable file: its message, as the script printed it. Anything else is the engine's refusal or a
    // fault, rethrown as it was thrown.
    if (answer.error.code === 'INVALID_INPUT' && answer.error.details && answer.error.details.field === 'file') return emit(false, { error: answer.error.message });
    throw 'cause' in answer.error ? answer.error.cause : Object.assign(new Error(answer.error.message), { code: answer.error.code });
  }
  const { comparison, deployedSha256, localSha256, contentSame, lines, deployedText, deployedCopyPath, downloadError } = answer.result;
  const keep = (flags.keep === true || flags.keep === 'true') && page; // read as the upload reads its switches
  const refused = keep ? keepPage({ codeFile: flags.file, pageId: flags['page-id'], appId: flags['app-id'], page, localSha256 }) : null;
  let deployedCopy, copyError;
  if (deployedText !== undefined && (!keep || refused)) {
    try {
      deployedCopy = writeFileSafe(deployedCopyPath, deployedText, { encoding: 'utf8' });
    } catch (e) {
      copyError = e.message;
    }
  }
  const payload = {
    ...comparison, ...(keep && !refused ? { kept: true } : {}),
    deployedSha256,
    localSha256,
    contentSame,
    ...(lines ? { lines } : {}),
    ...(deployedCopy ? { deployedCopy } : {}),
    ...(copyError ? { copyError } : {}),
    ...(leftOnDisk ? { warnings: [leftOnDisk] } : {}),
  };
  if (downloadError) {
    return emit(false, {
      ok: false,
      code: 'deployed-unreadable',
      error: `cannot read the deployed page ${flags['page-id']} (${downloadError})`,
      ...payload,
    });
  }
  if (refused) return emit(false, { ok: false, ...refused, ...payload });
  return emit(true, { ok: true, ...payload });
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const emit = deps.emit || emitResult;
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];
  if (command !== 'record' && command !== 'check') {
    return emit(false, { error: `expected 'record' or 'check'\n${USAGE}` });
  }
  if (positional.length > 1) {
    return emit(false, { error: `unexpected argument '${positional[1]}'\n${USAGE}` });
  }
  const known = command === 'record' ? RECORD_FLAGS : CHECK_FLAGS;
  const flagError = validateFlags(argv, { known: command === 'check' ? [...known, 'keep'] : known, needValue: known });
  if (flagError) return emit(false, { error: `${flagError}\n${USAGE}` });
  if (command === 'record') return record(flags, emit);
  return check(flags, emit, deps);
}

if (require.main === module) {
  main().catch((e) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`${e && e.message ? e.message : e}\n`);
    process.exit(1);
  });
}

module.exports = { main };
