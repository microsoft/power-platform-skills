'use strict';
// The fold switch: while the writer is folded into the engine, many units change the tree at once, each in a branch of its own. Every
// ratchet baseline and every generated document would otherwise be edited by each of them, and every merge would conflict there. So,
// while FOLD_IN_PROGRESS is true:
//
//   - a ratchet that got BETTER than its baseline passes (an improvement, a key that is gone, a measure not recorded yet that its rule
//     allows); a ratchet that got WORSE still fails, exactly as before. Only the "lower the baseline" half is relaxed;
//   - a module moved by scripts/tests/helpers/move-module.js is a rename, not a gain and a loss: the moves it recorded in
//     scripts/tests/fold-moves/*.json are applied to every baseline key before it is compared, so the module's numbers follow it;
//   - the drift tests of the generated documents (docs/architecture/current-structure.md, docs/architecture/test-map.md) and of the
//     generated operation lists (engine/operations/index.js, engine/contract/request-operations.js, the operation rows of
//     engine/profiles/*.json) are skipped. Those files are regenerated once per merge by `move-module.js --integrate`;
//   - a route oracle recording names modules in its reach witness and its stack-derived frames (`by`, `from`, `createdBy`, a
//     file-naming `at`). It is read with the recorded moves applied (foldRecording, used by record-route-oracle.js readFixture
//     and the chain check of helpers/route-oracle-org.js), and its check also reads each module path in a frame as '<module>'
//     (route-oracle-recorder.js foldProvenance), for a module split in two. Every other byte is compared exactly. Integration
//     writes the moves into the recordings; a split module's scenarios are re-recorded.
//   - a library module split into port-taking logic may stay at its path as a binding that takes its Node ports from the one
//     shared factory, scripts/host/node/ports.js. That require is allowed (architecture.js mayBindNodePorts), the import-graph
//     measure does not follow it, and the Node adapters the factory hands out (scripts/host/node/*) may newly appear in an
//     operation's run closure (isFoldNodePort): they do the I/O the module did itself before the split. These three follow
//     FOLD_IN_PROGRESS, not the strict variable, because a binding is a legitimate state between units, not a number to lower.
//   - a split moves a measured use to a new key: the one-route ratchet (helpers/one-route.js compareOneRoute) passes a new key when
//     keys of the same name dropped by at least as much (listed as carried by a split), and creates-port.test.js holds today's
//     route to "loads no stable-identity module" instead of its exact module count and hash. Both follow relaxed(): the strict
//     integration run keeps the exact pins, and the integrator updates them once per merge.
//   - a module cut into parts in a folder of their own, its old file staying as the facade that re-exports them (FOLD_SPLITS:
//     scripts/lib/sdk-build.js into scripts/lib/build-writer/), is no move either: the old file still runs. An operation that ran the
//     old file now runs its parts, and takes data from them that was the old file's own; op-closure-baseline.js comparison passes a part
//     as carried by the split when the operation's recorded closure holds the file it was cut from. relaxed() only, like one-route.
//     Likewise, relaxed() only: a presence ratchet (architecture.js `presence`: ambient-use, leaf-aliases) carries a part's new key
//     when the same key naming the cut file is in its baseline (architecture.js splitCarried); the create-kinds register
//     (engine/tests/create-kinds-register.test.js) counts the parts' calls under the cut file, so their sum must equal its sites;
//     a route oracle reach marker that names a part matches a recorded frame of the cut file with the same function
//     (helpers/build-reach.js sameFrame).
//
// A unit therefore never edits a baseline or a generated file. The integrator merges, runs `node scripts/tests/helpers/move-module.js
// --integrate` (regenerates, folds the moves into the baselines, runs the three --lower commands) and then the whole suite with
// MODEL_APPS_FOLD_STRICT=1, which turns the relaxation off for that run, so each merge lands with exact baselines.
//
// The last unit of the fold sets FOLD_IN_PROGRESS to false, then deletes this switch, its uses and scripts/tests/fold-moves/.
const fs = require('node:fs');
const path = require('node:path');

const FOLD_IN_PROGRESS = true;
const STRICT_ENV = 'MODEL_APPS_FOLD_STRICT';
const MOVES_DIR = path.resolve(__dirname, '..', 'fold-moves');

/** While folding: a module under scripts/host/node/, the Node adapters the shared factory hands a split module's binding. */
function isFoldNodePort(rel, folding = FOLD_IN_PROGRESS) {
  return folding && /^scripts\/host\/node\//.test(rel);
}

// [the file a module was cut from, the parts it was cut into]. Read by foldSplitOrigin.
const FOLD_SPLITS = Object.freeze([['scripts/lib/sdk-build.js', /^scripts\/lib\/build-writer\/[^/]+\.js$/]]);

/** While folding: the file a module (plugin-relative) was cut out of, when it is a part of a FOLD_SPLITS cut; else null. */
function foldSplitOrigin(rel, folding = FOLD_IN_PROGRESS) {
  if (!folding) return null;
  const split = FOLD_SPLITS.find(([, parts]) => parts.test(rel));
  return split ? split[0] : null;
}

/** True when an improvement may pass without its baseline being lowered, and the generated-file drift tests are skipped. */
function relaxed(env = process.env) {
  return FOLD_IN_PROGRESS && env[STRICT_ENV] !== '1';
}

/** The `skip` option of a drift test: false, or the reason it is skipped. */
function driftSkip(env = process.env) {
  return relaxed(env) ? `fold in progress (scripts/tests/helpers/fold-switch.js): regenerated by move-module.js --integrate; ${STRICT_ENV}=1 runs it` : false;
}

/**
 * Every recorded move, old plugin-relative path -> new, read from scripts/tests/fold-moves/*.json (`{ "moves": [[from, to], …] }`).
 * A path moved twice (by two units) resolves to where it is now; a path moved back to where it started is no move.
 * @returns {Map<string, string>}
 */
// One map per state of the folder (its files' names, sizes and times), so the many readers of one test process share it, and
// share the rename pattern built from it, while the move tool, which writes a record and reads again, sees its own write.
const MOVES_CACHE = new Map();
function readMoves(dir = MOVES_DIR) {
  if (!fs.existsSync(dir)) return new Map();
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const key = `${path.resolve(dir)}|${names.map((n) => { const s = fs.statSync(path.join(dir, n)); return `${n}:${s.size}:${s.mtimeMs}`; }).join('|')}`;
  if (!MOVES_CACHE.has(key)) MOVES_CACHE.set(key, resolveMoves(dir, names));
  return MOVES_CACHE.get(key);
}

function resolveMoves(dir, names) {
  const raw = new Map();
  for (const name of names) {
    for (const [from, to] of JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).moves || []) raw.set(from, to);
  }
  const moves = new Map();
  for (const [from, first] of raw) {
    const seen = new Set([from]);
    let to = first;
    while (raw.has(to) && !seen.has(to)) {
      seen.add(to);
      to = raw.get(to);
    }
    if (to !== from) moves.set(from, to);
  }
  return moves;
}

// A path inside a key or a message is bounded by characters that cannot be part of a path: 'scripts/lib/a.js -> scripts/lib/b.js'
// renames both ends; 'scripts/lib/a.json' is not 'scripts/lib/a.js'.
const PATH_CHAR = /[A-Za-z0-9_./-]/;
// One pass over the text, so a new path that is also an old one (a -> b while b -> c) is not renamed twice.
// The pattern is built once per map: baselines hold thousands of strings and the map may hold hundreds of moves.
const PATTERNS = new WeakMap();
function renameString(text, moves) {
  if (!moves.size || typeof text !== 'string') return text;
  let re = PATTERNS.get(moves);
  if (!re) {
    const alts = [...moves.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    re = new RegExp(`(?<!${PATH_CHAR.source})(?:${alts.join('|')})(?![A-Za-z0-9_/-])`, 'g');
    PATTERNS.set(moves, re);
  }
  return text.replace(re, (from) => moves.get(from));
}

/**
 * A recording read while the fold is on: every recorded move applied to its text, so the module paths a recording names (its
 * reach witness, the frames of its provenance) are today's. Off the fold, or with no move recorded, the text as it is.
 */
function foldRecording(text, env = process.env) {
  return relaxed(env) ? renameString(text, readMoves()) : text;
}

/** A copy of a baseline with every recorded move applied to its keys and string values. */
function renameDeep(value, moves = readMoves()) {
  if (!moves.size) return value;
  if (typeof value === 'string') return renameString(value, moves);
  if (Array.isArray(value)) return value.map((v) => renameDeep(v, moves));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[renameString(k, moves)] = renameDeep(v, moves);
    return out;
  }
  return value;
}

module.exports = { FOLD_IN_PROGRESS, STRICT_ENV, MOVES_DIR, relaxed, isFoldNodePort, foldSplitOrigin, driftSkip, readMoves, renameString, renameDeep, foldRecording };
