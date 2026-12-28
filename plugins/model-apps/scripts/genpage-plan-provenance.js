#!/usr/bin/env node
'use strict';
// Deterministic provenance gate for planner-authored markdown.
//
// WHY this is a script: the orchestrator is an AI workflow and `genpage-plan.md` /
// `genpage-edit-plan.md` may already exist from an earlier run. Checking "file exists" after a
// planner invocation accepts stale approved content if the planner failed to write this time. The
// contract is two-part:
//   1. `prepare` quarantines the old authoritative file BEFORE the planner is re-invoked, so the file
//      existing afterwards means this invocation wrote it.
//   2. `verify` proves the written file targets exactly what the approved plan named and,
//      for an edit, contains the same ordered change list.
//   3. For a create plan, `verify` also compares the semantic records both documents carry - what was assumed, each page's
//      relationship and filter decisions, the lookups it uses (host/genpage-plan-semantics.js) - and, with
//      `--require-assumptions`, requires them of a newly authored plan; with `--lookup-metadata <file>` it checks the observed
//      lookups against the saved metadata read, and with `--require-observed-lookups` no lookup may still be planned.
//
// Why not a hash of the whole approved body: the planner hands back a PREVIEW for approval and then
// writes a DIFFERENT document. The preview is
//   ## Genpage Plan / ### Pages (N total) / ### Data Strategy ...   (full prefixed names)
// and the written plan is
//   # Genpage Plan / ## User Requirements / ... / ## Pages / ... / ## Per-Page Specifications   (suffixes)
// (agents/genpage-planner.md Steps 5 and 6; the edit planner likewise, Steps 3 and 4). No two such
// documents hash equal, so a hash gate halted every approved run. What both documents DO state is
// what the run will touch - the page files of a create, the page id and proposed changes of an edit.
// Compare those structured fields, not contextual text or the whole document.

const fs = require('node:fs');
const path = require('node:path');
const { pagesTables } = require('./host/page-file-targets.js');
const { sha256 } = require('../engine/support/hash.js');
const { makeWritesBlocking, composedJson } = require('./host/output-redaction.js');

// The gate is the engine's plan-provenance rule (engine/features/pages/plan-provenance.js) over the Node host, required at the point of
// use so a usage refusal loads neither. What the host works with is taken now, when this script is loaded, as the gate always took it:
// the `fs` and `path` modules and the Pages-table reader the library exported at start-up.
const NODE = Object.freeze({ fs, path, pagesTables });
const host = () => require('./host/plan-provenance-node.js').planProvenanceHost(NODE);

// What a plan document targets - the create plan's page files, or the edit plan's page id: { kind, targets } or null. `options`:
// { kind: 'create' | 'edit' | null, doc: 'preview' | 'written' | null }.
function planTargets(text, options = {}) {
  return host().planTargets(text, options);
}

// `{ planPath }`: quarantines an earlier plan at that path before the planner runs again. Every failure is an `ok:false` result.
function preparePlanProvenance(input) {
  return host().preparePlanProvenance(input);
}

// `{ planPath, approvedPlan, requireAssumptions, requireObservedLookups, lookupMetadataPath }`: proves the written plan is the approved one.
function verifyPlanProvenance(input) {
  return host().verifyPlanProvenance(input);
}
const USAGE = 'Usage: node genpage-plan-provenance.js prepare --plan <path> OR verify --plan <path> --approved @<approved-plan-file> '
  + '[--require-assumptions] [--require-observed-lookups --lookup-metadata <lookup-metadata.json>]';
const VALUE_FLAGS = ['plan', 'approved', 'lookup-metadata'];
const BOOLEAN_FLAGS = ['require-assumptions', 'require-observed-lookups'];

// `prepare --plan <path>` / `verify --plan <path> --approved @<file> [--require-assumptions] [--require-observed-lookups]
// [--lookup-metadata <path>]`. Every flag is declared: an unknown one - `--require-assumption`, a typo that would otherwise drop
// the gate it names without a word - a stray word, or a boolean flag given a value is a usage error (`usage` set), never ignored.
// A value flag takes the next word whatever it is, as before, so a missing --plan value still reads as "--plan is required".
function parseArgv(argv) {
  const out = { command: argv[0] || '' };
  for (let i = 1; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) { out.usage = out.usage || `unexpected argument '${key}'`; continue; }
    const name = key.slice(2);
    if (BOOLEAN_FLAGS.includes(name)) { out[name] = true; continue; }
    if (!VALUE_FLAGS.includes(name)) { out.usage = out.usage || `unknown flag ${key}`; continue; }
    if (name === 'lookup-metadata' && (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))) { out.usage = out.usage || '--lookup-metadata needs a path'; continue; }
    out[name] = argv[i + 1];
    i += 1;
  }
  if (out.command === 'prepare' && [...BOOLEAN_FLAGS, 'lookup-metadata', 'approved'].some((name) => out[name] !== undefined)) {
    out.usage = out.usage || 'prepare takes --plan only';
  }
  return out;
}

function main() {
  const args = parseArgv(process.argv.slice(2));
  let result;
  let usage = false;
  if (args.usage) {
    result = { ok: false, error: `${args.usage} \u2014 ${USAGE}` };
    usage = true;
  } else if (args.command === 'prepare') {
    result = host().preparePlanProvenance({ planPath: args.plan });
  } else if (args.command === 'verify') {
    let approvedPlan;
    try {
      const gate = host();
      approvedPlan = gate.readApprovedPlan(args.approved);
      result = gate.verifyPlanProvenance({
        planPath: args.plan,
        approvedPlan,
        requireAssumptions: args['require-assumptions'] === true,
        requireObservedLookups: args['require-observed-lookups'] === true,
        lookupMetadataPath: args['lookup-metadata'] || null,
      });
    } catch (e) {
      result = { ok: false, action: 'verify', error: `could not read the approved plan: ${e.message}` };
    }
  } else {
    result = { ok: false, error: USAGE };
  }

  // A mismatch carries both change lists whole, and the process exits right after the write: it is made blocking
  // first, or a pipe on Linux and macOS takes only what fits at once (host/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  process.stdout.write(composedJson(result) + '\n');
  process.exit(result.ok ? 0 : (!usage && (args.command === 'prepare' || args.command === 'verify') ? 3 : 1));
}

if (require.main === module) main();

module.exports = { preparePlanProvenance, verifyPlanProvenance, planTargets, sha256 };