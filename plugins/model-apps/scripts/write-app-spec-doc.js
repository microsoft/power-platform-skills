#!/usr/bin/env node
'use strict';
// write-app-spec-doc: render `model-app-plan.md` - the readable design document - from an App Spec.
//
// /app-builder Phase 1 used to write this document freehand from a prose checklist, which produced an
// abbreviated counts summary that drifted from the spec. Rendering it deterministically means the
// document is always complete and always matches what will actually build, and can be regenerated
// after any spec edit.
//
// Usage:
//   node write-app-spec-doc.js --spec @<working-dir>/app-spec.json [--env <orgUrl>] [--out <path>]
//
// Output: { "ok": true, "docPath": "...", "bytes": N, "warnings": [...] }
// `warnings` echoes the design gaps rendered into the document (no jobs, unmapped jobs, no pages, a new table no role is
// given access to, a roleGrants[] entry the build refuses - in lint's words - and, with --env, what the environment says
// about who can open the app) so the orchestrator can surface them in chat rather than leaving them buried in a file the
// user may not open.
//
// --env <orgUrl> labels the document with the environment AND reads, read-only, which security roles the app has associated
// with it there (engine/features/app/app-roles.js), so the document can say who can already open the app and keep that apart from the privileges
// on the tables the spec introduces. A spec with no personas[] authors no role, and who can open an app that already exists is
// decided by the roles associated with it - so without the read the document says what the spec authors and nothing more.
// The read never costs the document: a read that cannot be made (no sign-in, no permission, a URL that is no Dataverse
// environment) is reported in the document and in `warnings` as "not checked", and the command still writes it and exits 0.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { lazyExport } = require('../engine/support/lazy-functions.js');
const { withThrowawaySdk } = require('./host/throwaway-sdk.js');
const { nodeTransport } = require('./host/node-transport.js');
const { appRolesOf } = require('../engine/features/app/app-roles.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');
const { createNodeStateFiles } = require('./host/node/state-files.js');

// The design gaps the document calls out (engine/features/app/design-gaps.js), re-exported: the engine's `spec.render` returns them
// beside the document, and existing callers of this module keep the function where they found it.

// What the environment holds of the app's roles, for the app this spec names. Never throws and never writes: a read that cannot be made is an answer
// ({ state: 'unreadable', reason }) the document words as "not checked" - `--env` has only ever labelled the document, and must not start to fail it.
// `getToken` is the one-process dispatcher's (host/engine-node-host.js): the engine's token for this run, in place of this process's own memo.
async function discoverAppAccess(env, spec, { getToken } = {}) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const named = s.app && typeof s.app === 'object' && !Array.isArray(s.app) ? s.app : {};
  const prefix = s.solution && typeof s.solution === 'object' ? s.solution.publisherPrefix : undefined;
  const hasText = (v) => typeof v === 'string' && v.trim() !== '';
  // appUniqueName derives `<prefix>_<name>` and does not refuse a spec that has no name: it would look up an app called "contoso_undefined".
  if (!hasText(named.uniqueName) && !(hasText(named.name) && hasText(prefix))) {
    return { state: 'unreadable', appUnique: '', reason: 'the spec does not name the app (it needs app.uniqueName, or app.name and solution.publisherPrefix)' };
  }
  // Loaded here, not when the module does: it is the build engine's own derivation (app.uniqueName, else the publisher prefix and the app's name), so the
  // app looked up is the app the build would find - and the engine is a large module that a run without --env has no use for.
  const { appUniqueName } = require('../engine/contract/app-unique-name.js');
  const appUnique = appUniqueName(s);
  let origin;
  try {
    origin = requireDataverseOrigin(env);
  } catch (err) {
    return { state: 'unreadable', appUnique, reason: composedText(err.message).slice(0, 200) };
  }
  try {
    return await withThrowawaySdk({ env: origin, prefix: 'app-doc-', clientDeps: { ...nodeTransport(origin), ...(getToken ? { getToken } : {}) } }, (make) => appRolesOf(make(), appUnique));
  } catch (err) {
    // The HTTP client could not be made, or the SDK would not start: appRolesOf answers its own failures, so this is what is left.
    return { state: 'unreadable', appUnique, reason: (err && err.message ? composedText(err.message) : 'read failed').slice(0, 200) };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/write-app-spec-doc.js --spec @<app-folder>/app-spec.json [--env <orgUrl>] [--out <path>]';
  const flagError = validateFlags(argv, { known: ['spec', 'env', 'out'], needValue: ['spec', 'env', 'out'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const specArg = flags.spec || positional[0];
  if (!specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  // The engine's `spec.writeDoc` reads the spec, reads the environment (only when --env was given, and before anything is drawn or
  // written), draws the document and its design gaps, and writes it through this process's files port: beside the spec, which is the
  // working directory the skill created in Phase 0, unless --out names another place.
  const input = { specFile: specArg.startsWith('@') ? specArg.slice(1) : specArg, ...(flags.out ? { out: flags.out } : {}), ...(flags.env ? { envUrl: flags.env } : {}) };
  // The writes' own errors are marked, so a refused write (a link at the document's folder or name) is printed and exits 1 from here as it
  // always was, even when main() is called in-process; anything else still rejects main().
  const writeErrors = new WeakSet();
  const marking = (write) => (...args) => { try { return write(...args); } catch (err) { if (err !== null && typeof err === 'object') writeErrors.add(err); throw err; } };
  const files = createNodeStateFiles();
  const engine = createNodeEngine({ env: process.env, environment: { readAppAccess: discoverAppAccess }, files: { ...files, safeDir: marking(files.safeDir), writeSafe: marking(files.writeSafe) } });
  const envelope = await engine.run({ op: 'spec.writeDoc', input });
  // A spec that cannot be read is the operation's refusal, printed in its own words; a write the files port refused is printed the same
  // way; anything else that failed is thrown with its cause, which the catch below prints as it always has.
  if (!envelope.ok && envelope.error.code === 'SPEC_INVALID' && !('cause' in envelope.error)) {
    emitResult(false, new Error(envelope.error.message));
    return;
  }
  if (!envelope.ok) {
    try {
      rethrow(envelope);
    } catch (err) {
      if (!writeErrors.has(err)) throw err;
      emitResult(false, err instanceof Error ? err : new Error(String(err)));
      return;
    }
  }
  emitResult(true, { ok: true, ...envelope.result });
}

if (require.main === module) main().catch((err) => emitResult(false, err instanceof Error ? err : new Error(String(err))));

module.exports = { main, designGaps: undefined, discoverAppAccess }; lazyExport(module.exports, 'designGaps', () => require('../engine/features/app/design-gaps.js').designGaps);
