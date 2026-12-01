#!/usr/bin/env node
'use strict';
// write-app-spec-doc: render `model-app-plan.md` — the readable design document — from an App Spec.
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
// given access to, a roleGrants[] entry the build refuses — in lint's words — and, with --env, what the environment says
// about who can open the app) so the orchestrator can surface them in chat rather than leaving them buried in a file the
// user may not open.
//
// --env <orgUrl> labels the document with the environment AND reads, read-only, which security roles the app has associated
// with it there (engine/features/app/app-roles.js), so the document can say who can already open the app and keep that apart from the privileges
// on the tables the spec introduces. A spec with no personas[] authors no role, and who can open an app that already exists is
// decided by the roles associated with it — so without the read the document says what the spec authors and nothing more.
// The read never costs the document: a read that cannot be made (no sign-in, no permission, a URL that is no Dataverse
// environment) is reported in the document and in `warnings` as "not checked", and the command still writes it and exits 0.

const path = require('node:path');
const { assertSafeOutputDir, writeFileSafe } = require('./lib/safe-fs.js');
const { parseArgs, validateFlags, readJsonArg, emitResult, requireDataverseOrigin } = require('./lib/dataverse-auth.js');
const { migrateAppSpec } = require('./lib/app-spec.js');
const { designGaps } = require('../engine/features/app/design-gaps.js');
const { withThrowawaySdk } = require('./lib/throwaway-sdk.js');
const { nodeTransport } = require('./host/node-transport.js');
const { appRolesOf } = require('../engine/features/app/app-roles.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');

// The design gaps the document calls out (engine/features/app/design-gaps.js), re-exported: the engine's `spec.render` returns them
// beside the document, and existing callers of this module keep the function where they found it.

// What the environment holds of the app's roles, for the app this spec names. Never throws and never writes: a read that cannot be made is an answer
// ({ state: 'unreadable', reason }) the document words as "not checked" — `--env` has only ever labelled the document, and must not start to fail it.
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
  // app looked up is the app the build would find — and the engine is a large module that a run without --env has no use for.
  const { appUniqueName } = require('../engine/contract/app-unique-name.js');
  const appUnique = appUniqueName(s);
  let origin;
  try {
    origin = requireDataverseOrigin(env);
  } catch (err) {
    return { state: 'unreadable', appUnique, reason: String(err.message).slice(0, 200) };
  }
  try {
    return await withThrowawaySdk({ env: origin, prefix: 'app-doc-', clientDeps: { ...nodeTransport(origin), ...(getToken ? { getToken } : {}) } }, (make) => appRolesOf(make(), appUnique));
  } catch (err) {
    // The HTTP client could not be made, or the SDK would not start: appRolesOf answers its own failures, so this is what is left.
    return { state: 'unreadable', appUnique, reason: (err && err.message ? String(err.message) : 'read failed').slice(0, 200) };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/write-app-spec-doc.js --spec @<app-folder>/app-spec.json [--env <orgUrl>] [--out <path>]';
  const flagError = validateFlags(argv, { known: ['spec', 'env', 'out'], needValue: ['spec', 'env', 'out'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const specArg = flags.spec || positional[0];
  if (!specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  let spec;
  try {
    spec = migrateAppSpec(readJsonArg('@' + specPath));
  } catch (e) {
    emitResult(false, new Error(`cannot read app spec at ${specPath}: ${e.message}`));
    return;
  }

  // The environment is read only when --env was given, and before anything is rendered: both the document and the warnings say what it answered.
  // The document and its design gaps are the engine's `spec.render` (view `doc`); this script reads the spec and writes the file.
  const envelope = await createNodeEngine({ env: process.env, environment: { readAppAccess: discoverAppAccess } })
    .run({ op: 'spec.render', input: { view: 'doc', spec, ...(flags.env ? { envUrl: flags.env } : {}) } });
  if (!envelope.ok) rethrow(envelope);
  // The gaps come back with the document, BEFORE anything is written: a failure computing them used to leave a written document
  // behind and then exit with a raw stack, so the caller saw a crash next to a file that looked fine.
  const { markdown, gaps: warnings } = envelope.result;
  // Default next to the spec, which is the working directory the skill created in Phase 0.
  const docPath = flags.out ? path.resolve(flags.out) : path.join(path.dirname(specPath), 'model-app-plan.md');
  // A link at the document directory, or at the document name, would put the plan wherever
  // it points. Refuse that instead of following it. A normal directory is created if missing.
  try {
    assertSafeOutputDir(path.dirname(docPath), { create: true });
    writeFileSafe(docPath, markdown, { encoding: 'utf8' });
  } catch (e) {
    emitResult(false, e instanceof Error ? e : new Error(String(e)));
    return;
  }

  emitResult(true, { ok: true, docPath, bytes: Buffer.byteLength(markdown, 'utf8'), warnings });
}

if (require.main === module) main().catch((err) => emitResult(false, err instanceof Error ? err : new Error(String(err))));

module.exports = { main, designGaps, discoverAppAccess };
