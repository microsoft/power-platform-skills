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
//   - a route oracle recording names modules in its stack-derived provenance only: the frames of `by`, `from`, `createdBy`
//     ([file, function]) and a file-naming `at` ('scripts/lib/x.js#fn'). Only the module PATH of those fields is folded
//     (foldProvenance): a recorded move renames it, and a path of a recorded split (its source or one of its products) reads as
//     '<split:source>', so a function that went from the source to a product compares equal. The function name after '#', the
//     frame's function, the number and order of frames, a path of a module neither moved nor split, and every other byte (stdout,
//     files, requests) are compared exactly. Integration writes the moves into the recordings; a split's scenarios are re-recorded.
//   - a library module split into port-taking logic may stay at its path as a binding that takes its Node ports from the one
//     shared factory, scripts/host/node/ports.js, or from one key's module of it, scripts/host/node/ports/<key>.js. That require is
//     allowed (architecture.js mayBindNodePorts), and the factory, its key modules and the adapters they require directly
//     (foldNodePorts, read from those files) may newly appear in an operation's run closure
//     (isFoldNodePort): they do the I/O the module did itself before the split. While relaxed the import-graph measure does not
//     follow a binding's edge to the factory (the binding's own built-ins are still compared as a set); the strict run follows it. A
//     binding's edge to one key's module is followed relaxed too: it charges the binding with that key's I/O, and nothing else.
//   - a ratchet compares SETS, not counts, after the moves are applied: the findings of today must be a subset of the baseline's
//     (each Node built-in of each file, each cycle, each ambient read, each construction site, each writer), so one finding removed
//     never pays for a different one added, and a file not in the baseline may bring none. A split, recorded with its products
//     ({ "splits": { "<source>": ["<product>", …] } } in its unit's fold-moves record), carries its source's findings to those
//     products only.
//   - a module cut into parts in a folder of their own, its old file staying as the facade that re-exports them (FOLD_SPLITS:
//     scripts/host/sdk-build.js into scripts/lib/build-writer/), is no move either: the old file still runs. An operation that ran the
//     old file now runs its parts, and takes data from them that was the old file's own; op-closure-baseline.js comparison passes a part
//     as carried by the split when the operation's recorded closure holds the file it was cut from. relaxed() only, like one-route.
//     Likewise, relaxed() only: a presence ratchet (architecture.js `presence`: ambient-use, leaf-aliases) carries a part's new key
//     when the same key naming the cut file is in its baseline (architecture.js splitCarried); the create-kinds register
//     (engine/tests/create-kinds-register.test.js) counts the parts' calls under the cut file, so their sum must equal its sites;
//     a route oracle reach marker that names a part matches a recorded frame of the cut file with the same function
//     (helpers/build-reach.js sameFrame).
//     The cut is also recorded as a split in scripts/tests/fold-moves/U03.json, so the relaxed sets (architecture.js
//     foldSetFindings) carry the file's findings to its parts and a recording's provenance folds both to '<split:…>'.
//
// Every relaxation above follows relaxed(): MODEL_APPS_FOLD_STRICT=1 turns ALL of them off (no move applied to a baseline, no
// provenance folded, no Node port allowed), so the strict run is the check of a state the fold may ship.
//
// A unit therefore never edits a baseline or a generated file. The integrator merges, runs `node scripts/tests/helpers/move-module.js
// --integrate` (regenerates, folds the moves into the baselines, runs the three --lower commands) and then the whole suite with
// MODEL_APPS_FOLD_STRICT=1, which turns the relaxation off for that run, so each merge lands with exact baselines.
//
// The last unit of the fold sets FOLD_IN_PROGRESS to false, then deletes this switch, its uses and scripts/tests/fold-moves/.
const fs = require('node:fs');
const path = require('node:path');

// The ship gate (fold-ship-gate.test.js) holds this true only while scripts/tests/fold-moves/ exists: the last unit deletes both.
const FOLD_IN_PROGRESS = true;
const STRICT_ENV = 'MODEL_APPS_FOLD_STRICT';
const MOVES_DIR = path.resolve(__dirname, '..', 'fold-moves');

// [the file a module was cut from, the parts it was cut into (lib/build-writer, now host/build-writer)]. Read by foldSplitOrigin.
const FOLD_SPLITS = Object.freeze([['scripts/host/sdk-build.js', /^scripts\/(?:lib|host)\/build-writer\/[^/]+\.js$/]]);

/** While folding: the file a module (plugin-relative) was cut out of, when it is a part of a FOLD_SPLITS cut; else null. */
function foldSplitOrigin(rel, folding = relaxed()) {
  if (!folding) return null;
  const split = FOLD_SPLITS.find(([, parts]) => parts.test(rel));
  return split ? split[0] : null;
}

/** True when an improvement may pass without its baseline being lowered, and the generated-file drift tests are skipped. */
function relaxed(env = process.env) {
  return FOLD_IN_PROGRESS && env[STRICT_ENV] !== '1';
}

// The shared Node factory, its one-key modules (scripts/host/node/ports/<key>.js) and the adapters each of them requires itself, e.g.
// require('./state-files.js') in ports.js, or require('../state-files.js') in ports/files.js -> scripts/host/node/state-files.js. Read
// from the files so the set is exactly what the factory hands out; any other adapter is a new I/O module and is reported.
const PORTS = 'scripts/host/node/ports.js';
const PORT_KEYS_DIR = 'scripts/host/node/ports';
// One set per plugin root (a fixture tree has its own factory), read with either quote: require("./x.js") is the same require.
const NODE_PORTS = new Map();
function foldNodePorts(pluginRoot = path.resolve(__dirname, '..', '..', '..')) {
  const root = path.resolve(pluginRoot);
  if (NODE_PORTS.has(root)) return NODE_PORTS.get(root);
  const read = (rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : '');
  const adapters = (text, up) => [...text.matchAll(new RegExp(`require\\(\\s*(['"])${up}([A-Za-z0-9_-]+\\.js)\\1\\s*\\)`, 'g'))].map((m) => `scripts/host/node/${m[2]}`);
  const keysDir = path.join(root, PORT_KEYS_DIR);
  const keys = fs.existsSync(keysDir) ? fs.readdirSync(keysDir).filter((f) => f.endsWith('.js')).map((f) => `${PORT_KEYS_DIR}/${f}`) : [];
  const set = new Set([PORTS, ...adapters(read(PORTS), '\\./'), ...keys.flatMap((key) => [key, ...adapters(read(key), '\\.\\./')])]);
  NODE_PORTS.set(root, set);
  return set;
}

/** While relaxed: the shared factory, one of its key modules, or an adapter one of them requires directly. Never under the strict variable. */
function isFoldNodePort(rel, env = process.env) {
  return relaxed(env) && foldNodePorts().has(rel);
}

/** The strict variable as a child process must inherit it: a test that spawns a check with an env of its own adds this. */
function strictEnv(env = process.env) {
  return env[STRICT_ENV] === undefined ? {} : { [STRICT_ENV]: env[STRICT_ENV] };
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
// `field` is 'moves' (model-apps paths) or 'pcf' (the moves of the pcf byte copies, paths in plugins/pcf).
function readMoves(dir = MOVES_DIR, field = 'moves') {
  if (!fs.existsSync(dir)) return new Map();
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const key = `${field}|${path.resolve(dir)}|${names.map((n) => { const s = fs.statSync(path.join(dir, n)); return `${n}:${s.size}:${s.mtimeMs}`; }).join('|')}`;
  if (!MOVES_CACHE.has(key)) MOVES_CACHE.set(key, resolveMoves(dir, names, field));
  return MOVES_CACHE.get(key);
}

function resolveMoves(dir, names, field) {
  const raw = new Map();
  for (const name of names) {
    for (const [from, to] of JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))[field] || []) raw.set(from, to);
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
 * Every recorded split: a path of the split (its source, renamed through the moves, or one of its products) -> its source.
 * From `{ "splits": { "<source>": ["<product>", …] } }` in the fold-moves records.
 * @returns {Map<string, string>}
 */
// Cached per state of the folder, as readMoves is: the host-node check asks it once per library file.
const SPLITS_CACHE = new Map();
function readSplits(dir = MOVES_DIR) {
  if (!fs.existsSync(dir)) return new Map();
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const key = `${path.resolve(dir)}|${names.map((n) => { const s = fs.statSync(path.join(dir, n)); return `${n}:${s.size}:${s.mtimeMs}`; }).join('|')}`;
  if (!SPLITS_CACHE.has(key)) SPLITS_CACHE.set(key, resolveSplits(dir));
  return SPLITS_CACHE.get(key);
}

function resolveSplits(dir) {
  const out = new Map();
  const moves = readMoves(dir);
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    for (const [source, products] of Object.entries(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).splits || {})) {
      for (const p of [source, moves.get(source) || source, ...products]) {
        out.set(moves.get(p) || p, source);
        // A product that moved on may leave a binding at its old path (scripts/host/build-writer/steps.js after its
        // body went to engine/build/writer/steps.js). That file is still part of the split: it shares the source's
        // budget. A recording's frame is renamed through the moves before it is looked up, so this adds no provenance.
        if (moves.has(p) && !out.has(p)) out.set(p, source);
      }
    }
  }
  return out;
}

// The provenance of a recording line: frames of `by` / `from` / `createdBy` ([file, function, …]) and an `at` naming a file
// ('scripts/lib/x.js#fn'; an `at` like 'sdk.createWebResource' names no file and has no '/'). A recorded line reads e.g.
//   {"ev":"reach","n":1,"at":"scripts/lib/a.js#settle","within":null,"by":[["scripts/lib/a.js","settle"],["scripts/build.js","main"]]}
const FRAME_KEYS = ['by', 'from', 'createdBy'];
function foldModule(file, moves, splits) {
  const now = moves.get(file) || file;
  return splits.has(now) ? `<split:${splits.get(now)}>` : now;
}

/**
 * A recording's text with only the module paths of its provenance folded (see the header): renamed through the recorded moves,
 * and a split's paths read as '<split:source>'. Function names, frame counts and order, and every other field stay as they are.
 * Off the fold, or under the strict variable, the text as it is.
 */
function foldProvenance(text, { env = process.env, moves = readMoves(), splits = readSplits() } = {}) {
  return relaxed(env) ? renameProvenance(text, moves, splits) : text;
}

/** The fold of foldProvenance, whatever the switch says: integration writes the recorded moves into the recordings with it. */
function renameProvenance(text, moves, splits = new Map()) {
  if (!moves.size && !splits.size) return text;
  const frames = (list) => (Array.isArray(list) ? list.map((f) => (Array.isArray(f) && typeof f[0] === 'string' ? [foldModule(f[0], moves, splits), ...f.slice(1)] : f)) : list);
  return text.split('\n').map((line) => {
    if (!line.startsWith('{') || !/"(?:by|from|createdBy|at|reach)":/.test(line)) return line;
    let value;
    try { value = JSON.parse(line); } catch { return line; }
    const before = JSON.stringify(value);
    for (const key of FRAME_KEYS) if (key in value) value[key] = frames(value[key]);
    if (typeof value.at === 'string' && value.at.includes('/')) value.at = value.at.replace(/^[^#]+/, (file) => foldModule(file, moves, splits));
    // The header's reach witness (inputs.reach.modules[].file) names the modules the recorder wraps to prove a producer ran: a
    // moved module is that same module at its new path, so it is renamed through the moves. Never through a split: a split's
    // binding keeps its path and its exports, so the witness still names a file that exists.
    const reached = value.inputs && value.inputs.reach && value.inputs.reach.modules;
    if (Array.isArray(reached)) for (const m of reached) if (m && typeof m.file === 'string') m.file = moves.get(m.file) || m.file;
    // move-module: keep as recorded
    // Its transport list (inputs.reach.transport) names the transport a send's plugin frames skip: path prefixes
    // ('engine/transport/') and whole modules ('scripts/lib/managed-feature-contract.js', as a recording made before that module
    // moved holds it). A whole module that moved is renamed the same way; a prefix names no moved file and stays.
    // move-module: end keep
    const transport = value.inputs && value.inputs.reach && value.inputs.reach.transport;
    if (Array.isArray(transport)) value.inputs.reach.transport = transport.map((t) => (typeof t === 'string' && moves.get(t)) || t);
    const after = JSON.stringify(value);
    // A line whose provenance did not change keeps its exact bytes (its key order and spacing included).
    return after === before ? line : after;
  }).join('\n');
}

/**
 * One module path as foldProvenance reads it in a recording: renamed through the recorded moves, a split's path as
 * '<split:source>'. Lets a table that names a module where it lives now (a route oracle reach marker) be compared with a
 * folded recording. Off the fold, or under the strict variable, the path as it is.
 */
function foldPath(rel, { env = process.env, moves = readMoves(), splits = readSplits() } = {}) {
  return relaxed(env) ? foldModule(rel, moves, splits) : rel;
}

/** A recording as read while the fold is on: its provenance folded (foldProvenance), every other byte as recorded. */
function foldRecording(text, env = process.env) {
  return foldProvenance(text, { env });
}

/**
 * Where a module a record names by an older path is now: the recorded moves applied to that one path, or the path itself. A test that
 * holds today's tree to a record of an older commit translates on this side, so the record keeps the paths that commit had.
 */
function currentPath(rel, moves = readMoves()) {
  return moves.get(rel) || rel;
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

// A baseline as compared: with the recorded moves applied while relaxed, exactly as committed under the strict variable (the
// integrator's run, which must see the baselines --integrate wrote).
function baselineOf(value, env = process.env) {
  return relaxed(env) ? renameDeep(value) : value;
}

module.exports = { FOLD_IN_PROGRESS, STRICT_ENV, MOVES_DIR, PORTS, relaxed, strictEnv, foldNodePorts, isFoldNodePort, foldSplitOrigin, driftSkip, readMoves, readSplits, currentPath, renameString, renameDeep, baselineOf, foldProvenance, foldPath, renameProvenance, foldRecording };
