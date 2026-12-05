'use strict';
// The fold's move tool: moves a batch of modules and rewrites every reference to them, so a unit of the fold moves code
// without hand-editing requires, and two units moving different files merge cleanly.
//
//   node scripts/tests/helpers/move-module.js --unit U05 <from> <to> [<from> <to> …]   move a batch (plugin-relative paths)
//   node scripts/tests/helpers/move-module.js --unit U05 --csv <inventory.csv>         move the rows of the inventory whose
//                                                                                     `unit` column is U05 (columns path,
//                                                                                     destination; the destination's first
//                                                                                     engine/….js path is used)
//   … --dry-run        print the plan (moves, rewrites, what could not be rewritten) and change nothing
//   … --pcf            also move the plugins/pcf byte copy of a moved file and update COPY_SETS in the repository's
//                      scripts/validate-plugin-copies.js, in the same change (a move of a copied file refuses without it)
//   … --force          move even when the destination fails the engine rules, or product code keeps a reference the tool
//                      cannot rewrite (the report still lists them)
//   node scripts/tests/helpers/move-module.js --check <file>[=<destination>] …          the engine file rule and the tier
//                      rule for a module, at its library path or already moved, against the planned destinations; exit 1
//                      on any finding. A builder runs it before a move to see what is left to purify.
//   node scripts/tests/helpers/move-module.js --repoint                                rewrite every reference still
//                      naming the old path of any recorded move (after a merge brings in another unit's moves)
//   node scripts/tests/helpers/move-module.js --integrate                              the integrator's step after a merge:
//                      repoint, regenerate the generated files, rename the recorded moves in the ratchet baselines' keys
//                      (a rename only; it refuses a collision), then fold the moves into them (--lower)
//   node scripts/tests/helpers/move-module.js --verify-move <rev> [--allow <file>]     prove commit <rev> is a pure move by
//                      REPLAYING it: in a temporary worktree (inside the repository's git directory) at <rev>'s parent, the
//                      batch each changed fold-moves/<unit>.json records is moved with this tool (--pcf on), and the result
//                      is compared with <rev>'s tree. Identical: exit 0. Every difference is printed as a "hand edit" with
//                      its hunk, exit 1. --allow names a file of repository-relative paths (one per line, # comments) whose
//                      hand edits a reviewer accepts; they are printed as allowed. Nothing under fold-moves/ can be allowed.
//                      A commit made with an older version of the tool shows what the versions do differently as hand
//                      edits: intended. The integrator runs it on each unit's move commit.
//
// Every move is recorded in scripts/tests/fold-moves/<unit>.json ({ "moves": [[from, to], …], "pcf": [[from, to], …] }), one
// file per unit, so the records of two units never conflict. The ratchets read their baselines through those records
// (fold-switch.js), which is why a unit never edits a baseline. A module moved back where it came from drops its record.
//
// The rule: a string is changed only when, from a base the tool can PROVE for that string, it resolves to a file this batch
// moves, and the rewritten target exists after the move. Nothing is guessed. In code (.js), read token by token (comments
// and template literals are not code strings), the provable bases are:
//   - the holder's own folder, for a relative require / require.resolve / import / from ('./x.js', '../lib/x'); in a moved
//     file every relative require is recomputed from the new place (an omitted '.js' stays omitted);
//   - __dirname, for a run of joined segments of any length: path.join(__dirname, 'x.js'), path.join(__dirname, '..', 'lib',
//     'x.js'); in a moved file a join naming a folder that still exists after the batch is recomputed too;
//   - a constant the file declares (const SCRIPTS = path.join(__dirname, '..')) or imports by name from a relative helper
//     (const { SCRIPTS_DIR } = require('./helpers/production-scripts.js')), for the arguments of a join on it;
//   - a require stand-in (id === './lib/x.js', case './lib/x.js':): the folder of the product files that write that very spec
//     as a relative require, when they all agree on what it becomes.
// Not proven, so never rewritten and LISTED: a bare string beside a constant (a label, a table { file: 'lib/x.js' }, an error
// message), a relative string outside a require, a join on a constant the tool could not resolve, a backslash path, a
// template literal, a dynamic require. A string passed to requireDowngrade / downgradeScripts names a file of an OLD release
// and is neither rewritten nor listed.
// Anywhere (Markdown, JSON, YAML, comments and strings of code): a plugin-relative path (scripts/lib/x.js,
// ../scripts/lib/x.js, plugins/model-apps/scripts/lib/x.js; the plugin root is its only base, as the repository's own
// scripts/ holds no file of that name), with / and, outside code, \ or \\ separators. In Markdown only, also the short form
// prose uses ('lib/x.js' for scripts/lib/x.js), so a move and its move back leave the text as it was. A test file stays a
// test file (*.test.js): no move turns one into product code.
// Never touched: the ratchet baselines, the generated documents, the recordings, the vendored bundles, fold-moves/ (each is
// regenerated or re-recorded at integration), and captured evidence — records of old commits, evaluation fixtures' recorded
// runs, and regions of live files marked as recorded (EVIDENCE_EVALS, KEEP_BEGIN). A sorted JSON list it renames an entry of
// (SORTED_JSON) is re-sorted.
// What the tool cannot rewrite is listed in the report with its file and line. A listed reference in CODE of product files
// (not tests, docs or evaluations) stops the move unless --force; a listed one in a comment never stops it (a comment cannot
// break the plugin, and it is fixed by hand or by the next unit). A batch is atomic, its pcf step included: any refusal
// changes nothing, and an error part-way undoes every step already written, in both plugins.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const util = require('node:util');
const arch = require('./architecture.js');
const fold = require('./fold-switch.js');

const TEXT = /\.(?:c?js|mjs|ts|json|jsonc|md|txt|ya?ml|ps1|sh)$/i;
const MAX_TEXT = 1536 * 1024;
const SCAN_DIRS = ['scripts', 'engine', 'hooks', 'skills', 'agents', 'review-agents', 'references', 'docs', 'commands', 'shared'];
// Plugin-relative paths the tool never rewrites: each is regenerated, re-recorded or folded at integration.
const NEVER = [
  'scripts/vendor/',
  'scripts/tests/architecture-baselines/',
  'scripts/tests/fold-moves/',
  'docs/architecture/current-structure.md',
  'docs/architecture/test-map.md',
  // A record of an old commit names each file where it was then (helpers/record-writer-library-calls.js --check compares it with
  // that commit), so a path that has since gone must stay written as it was.
  'scripts/tests/fixtures/writer-library-calls.json',
  // Two more records of old commits: the verify entry's captures (helpers/record-verify-captures.js --check compares the
  // fixture with a fresh capture read through the recorded moves) and a copy of a source file as it was at one commit. A
  // rewrite of either makes the record say something that commit never said.
  'scripts/tests/fixtures/verify-entry-captures.json',
  'scripts/tests/fixtures/output-redaction-fe40289db.js.txt',
  // The captures the write-scripts recorder took at one commit: each names the module that wrote, where it was then.
  'scripts/tests/fixtures/write-scripts-captures.json',
  // Records of what a named older commit or the released plugin did, each holding that commit's paths: the page-ownership records the
  // released writer wrote (its provenance names the writer's file), the page backend's captures (record-genpage-backend-captures.js
  // --check replays them against their commit), the stable creates' edges (record-stable-publication-edges.js, run on their commit),
  // the dashboard paths' call surface and the recovery command's captures, both recorded from the code before its fold. A test that
  // holds today's tree to one translates on its own side (fold-switch.js currentPath); the recorders' own input paths are kept by
  // KEEP_BEGIN regions.
  'scripts/tests/fixtures/teardown-plan-released/',
  'scripts/tests/fixtures/genpage-backend-captures.json',
  'scripts/tests/fixtures/stable-publication-edges.json',
  'scripts/tests/fixtures/dashboard-old-path-shapes.json',
  'scripts/tests/fixtures/configuration-recovery-captures.json',
  // A workspace an older release wrote, with the provenance of how it was made: it names the modules that made it, where they were then.
  'scripts/tests/fixtures/workspace-format-1/',
  // The tool's own source and tests name example paths (and the keep markers below, in strings).
  'scripts/tests/helpers/move-module.js',
  'scripts/tests/move-module.test.js',
  'scripts/tests/move-module-evidence.test.js',
];
const NEVER_EVALS = ['engine/recordings/'];
// Captured evidence is never rewritten: a path in it names a file where it was when the run, commit or recording happened, and a
// rewrite makes the record say something that never happened. Two kinds besides the lists above:
//   - an evaluation fixture's tool-results.json and workflow-log.md (evals/<plugin>/<skill>/fixtures/<case>/…) hold the commands
//     one recorded run of a skill made, e.g. `- Command: node scripts\lib\feature-flags.js --list`, whatever folder it is in;
//   - a region of a live file between a comment line holding KEEP_BEGIN and one holding KEEP_END (`// move-module: keep as
//     recorded` … `// move-module: end keep`), for prose a recording carries in its header (the route oracle's SCOPE) or an example
//     quoting such a record. Code outside a region is repointed as usual, so a file is never frozen whole for one quotation. A
//     region left open, an end with no begin, or a begin inside a region stops the tool: a misplaced marker would silently
//     freeze, or silently expose, the rest of the file.
const EVIDENCE_EVALS = /(?:^|\/)fixtures\/(?:[^/]+\/)*(?:tool-results\.json|workflow-log\.md)$/;
const KEEP_BEGIN = 'move-module: keep as recorded';
const KEEP_END = 'move-module: end keep';
// A marker counts only as the whole text of a comment line (//, #, /* or *, <!--), so prose ABOUT the markers is no marker.
const markerLine = (marker) => new RegExp(`^\\s*(?://|#|/?\\*|<!--)\\s*${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
// Sorted JSON lists a rename can put out of order, by plugin-relative path -> the top-level key of the list, an object (its keys)
// or an array (its strings), one entry per line. Each is written sorted in code-unit order by its own writer, and a test compares
// it with that order (run-tests.test.js "the record is sorted by file"; page-upload-pins.test.js compares the sorted capture list),
// so the tool re-sorts a list it renamed an entry of — only when it was sorted before, and keeping every line's own bytes.
const SORTED_JSON = new Map([
  ['scripts/tests/helpers/test-durations.json', 'seconds'],
  ['scripts/tests/golden/page-upload-pins.json', 'captures'],
]);
// Code that runs as the product: a reference the tool cannot rewrite here would break the plugin, so it stops the move.
const PRODUCT = /^(?:scripts\/(?!tests\/)[^/]+\.c?js$|scripts\/(?:lib|host)\/|engine\/(?!tests\/)|hooks\/)/;

const posix = (p) => p.split(path.sep).join('/');
const isTestFile = (rel) => /\.test\.c?js$/.test(rel);

function layout(pluginRoot) {
  const repoRoot = path.resolve(pluginRoot, '..', '..');
  return {
    pluginRoot,
    repoRoot,
    plugin: path.basename(pluginRoot),
    evalsRoot: path.join(repoRoot, 'evals', path.basename(pluginRoot)),
    pcfRoot: path.join(repoRoot, 'plugins', 'pcf'),
    copiesFile: path.join(repoRoot, 'scripts', 'validate-plugin-copies.js'),
    movesDir: path.join(pluginRoot, 'scripts', 'tests', 'fold-moves'),
  };
}

const relOf = (L, abs) => posix(path.relative(L.pluginRoot, abs));
const absOf = (L, rel) => path.join(L.pluginRoot, ...rel.replace(/\\/g, '/').split('/'));

function walk(dir, skip, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const abs = path.join(dir, entry.name);
    if (skip(abs, entry.isDirectory())) continue;
    if (entry.isDirectory()) walk(abs, skip, out);
    else if (TEXT.test(entry.name)) out.push(abs);
  }
  return out;
}

// Every file a reference to a module can live in: the plugin's own folders and root files, the evaluations, and the CI
// workflows (their path filters name plugin files as plugins/<plugin>/..., and a test pins those filters).
function scanFiles(L) {
  const skipPlugin = (abs, isDir) => {
    const rel = relOf(L, abs) + (isDir ? '/' : '');
    return NEVER.some((p) => rel === p || rel.startsWith(p));
  };
  const files = [];
  for (const dir of SCAN_DIRS) walk(path.join(L.pluginRoot, dir), skipPlugin, files);
  for (const entry of fs.existsSync(L.pluginRoot) ? fs.readdirSync(L.pluginRoot, { withFileTypes: true }) : []) {
    if (entry.isFile() && TEXT.test(entry.name)) files.push(path.join(L.pluginRoot, entry.name));
  }
  walk(path.join(L.repoRoot, '.github', 'workflows'), () => false, files);
  walk(L.evalsRoot, (abs, isDir) => {
    const rel = posix(path.relative(L.evalsRoot, abs)) + (isDir ? '/' : '');
    return NEVER_EVALS.some((p) => rel.startsWith(p)) || (!isDir && EVIDENCE_EVALS.test(rel));
  }, files);
  return files.filter((abs) => fs.statSync(abs).size <= MAX_TEXT);
}

// --- rewriting ---------------------------------------------------------------------------------------------------------

const isFile = (abs) => { try { return fs.statSync(abs).isFile(); } catch { return false; } };

// How a relative spec names its file, so the rewritten spec names it the same way: 'x' (no extension), 'x.js', or 'dir'
// (a folder's index.js).
function resolveSpec(fromDir, spec) {
  const base = path.resolve(fromDir, spec);
  if (isFile(base)) return { target: base, strip: '' };
  for (const ext of ['.js', '.cjs', '.json']) if (isFile(base + ext)) return { target: base + ext, strip: ext };
  if (isFile(path.join(base, 'index.js'))) return { target: path.join(base, 'index.js'), strip: `${path.sep}index.js` };
  return null;
}

function relativeSpec(fromDir, target, strip) {
  const written = strip && target.endsWith(strip) ? target.slice(0, -strip.length) : target;
  const rel = posix(path.relative(fromDir, written));
  return rel.startsWith('.') ? rel : `./${rel}`;
}

// The new place of a file: where the batch moves it, or where it is.
const placeOf = (moves, abs) => moves.get(path.resolve(abs)) || path.resolve(abs);

const isDir = (abs) => { try { return fs.statSync(abs).isDirectory(); } catch { return false; } };
const unstripped = (abs, strip) => (strip && abs.endsWith(strip) ? abs.slice(0, -strip.length) : abs);
const tokensOf = (text) => { try { return arch.tokenize(text); } catch { return null; } };

// Calls whose argument names a file in ANOTHER tree: requireDowngrade('lib/managed-bindings.js') loads the released version's
// scripts/lib/managed-bindings.js (helpers/downgrade-release.js), which no move here moves. Their strings are never rewritten,
// and their lines are not residue.
const FOREIGN_CALLS = new Set(['requireDowngrade', 'downgradeScripts']);
const FOREIGN_LINE = /\b(?:requireDowngrade|downgradeScripts)\s*\(/;

// The callee of the call whose '(' is tokens[k]: 'require', 'require.resolve', 'path.join', 'posix.join', …
function calleeAt(tokens, k) {
  const name = tokens[k - 1];
  if (!name || name.type !== 'name') return null;
  if (tokens[k - 2] && tokens[k - 2].value === '.' && tokens[k - 3] && tokens[k - 3].type === 'name') return `${tokens[k - 3].value}.${name.value}`;
  return name.value;
}
const isJoin = (callee) => Boolean(callee) && callee !== 'require.resolve' && /(?:^|\.)(?:join|resolve)$/.test(callee);

// The directories a file names through a constant, built by path.join / path.resolve from __dirname or from another such
// constant (const SCRIPTS = path.join(__dirname, '..'); const LIB = path.join(SCRIPTS, 'lib')), and the same constants
// imported from a helper by destructuring (const { SCRIPTS_DIR } = require('./helpers/production-scripts.js')), read one
// level deep. A string the file joins to one of them, or keeps in a table it joins to one later ({ file: 'lib/sdk-build.js' }
// read as path.join(SCRIPTS, rel)), is resolved from that directory. Only UPPER_CASE names are followed into a helper: a
// destructured function is not a directory, and reading every helper of every test would make a plan slow.
const BASES = new Map();
function declaredBases(text, abs, tokens = tokensOf(text), depth = 0) {
  const bases = new Map([['__dirname', path.dirname(abs)]]);
  if (!tokens) return bases;
  for (let k = 0; k + 3 < tokens.length; k += 1) {
    if (tokens[k].type !== 'name' || !/^(?:const|let|var)$/.test(tokens[k].value)) continue;
    if (tokens[k + 1].value === '{') {
      if (depth) continue;
      const names = [];
      let j = k + 2;
      while (tokens[j] && tokens[j].value !== '}') {
        if (tokens[j].type === 'name') {
          if (tokens[j + 1] && tokens[j + 1].value === ':' && tokens[j + 2] && tokens[j + 2].type === 'name') { names.push([tokens[j].value, tokens[j + 2].value]); j += 3; continue; }
          names.push([tokens[j].value, tokens[j].value]);
        }
        j += 1;
      }
      const [eq, req, open, spec, close] = tokens.slice(j + 1, j + 6);
      if (!names.some(([n]) => /^[A-Z][A-Z0-9_]*$/.test(n))) continue;
      if (!eq || eq.value !== '=' || !req || req.value !== 'require' || !open || open.value !== '(' || !spec || spec.type !== 'string' || !close || close.value !== ')' || !spec.value.startsWith('.')) continue;
      const hit = resolveSpec(path.dirname(abs), spec.value);
      if (!hit || !/\.c?js$/.test(hit.target)) continue;
      const key = `${hit.target}|${fs.statSync(hit.target).mtimeMs}`;
      if (!BASES.has(key)) BASES.set(key, declaredBases(fs.readFileSync(hit.target, 'utf8'), hit.target, undefined, depth + 1));
      const theirs = BASES.get(key);
      for (const [exported, local] of names) if (exported !== '__dirname' && theirs.has(exported)) bases.set(local, theirs.get(exported));
      continue;
    }
    const name = tokens[k + 1];
    if (name.type !== 'name' || tokens[k + 2].value !== '=') continue;
    let j = k + 3;
    while (tokens[j] && tokens[j + 1] && tokens[j].type === 'name' && tokens[j + 1].value === '.') j += 2; // path. / path.posix.
    if (!tokens[j] || !/^(?:join|resolve)$/.test(tokens[j].value) || !tokens[j + 1] || tokens[j + 1].value !== '(') continue;
    const from = tokens[j + 2];
    if (!from || from.type !== 'name' || !bases.has(from.value)) continue;
    const segs = [];
    j += 3;
    while (tokens[j] && tokens[j].value === ',' && tokens[j + 1] && tokens[j + 1].type === 'string' && !tokens[j + 1].value.includes('\\')) { segs.push(tokens[j + 1].value); j += 2; }
    if (tokens[j] && tokens[j].value === ')') bases.set(name.value, path.resolve(bases.get(from.value), ...segs));
  }
  return bases;
}

/**
 * The edits of a JavaScript file. A string is changed only when, from a base the tool can prove for that string, it resolves
 * to a file this batch moves (or the file holding it moves), and the rewritten target exists after the move:
 *   - a relative require (require, require.resolve, import, from): its base is the holder's own folder;
 *   - a run joined to __dirname (path.join(__dirname, '..', 'lib', 'x.js'), path.resolve(__dirname, 'x.js')); in a moved file
 *     such a run is recomputed from the new place whatever it names, a folder that still exists after the move included;
 *   - a run joined to a constant the file declares and the tool resolved (declaredBases: const SCRIPTS = path.join(__dirname,
 *     '..'), or an UPPER_CASE constant imported from a relative helper), as that join's own arguments;
 *   - a require stand-in keyed by the spec a product file writes (if (id === './lib/x.js'), case './lib/x.js':): its base is
 *     that product file's folder, proven by the product file writing exactly that spec for the moved module — and only when
 *     every product file writing it writes it for one change.
 * Anything else that could name a moved file — a relative string outside a require, a bare 'lib/x.js' beside a declared
 * constant (a label, a table, a message), a join on a constant the tool could not resolve — is never guessed at: it is
 * returned in `unproven` (its offsets) for the residue list. Never touched: an argument of a call into another tree
 * (FOREIGN_CALLS), a string with a backslash, a template literal. Returns [start, end, replacement] edits.
 */
function codeEdits(text, oldAbs, newAbs, moves, { consumers = new Map(), tokens = tokensOf(text), bases = declaredBases(text, oldAbs, tokens), unproven = [] } = {}) {
  const edits = [];
  if (!tokens) return edits;
  const oldDir = path.dirname(oldAbs);
  const newDir = path.dirname(newAbs);
  const fileMoved = oldAbs !== newAbs;
  const named = [...bases].filter(([n]) => n !== '__dirname');
  // After the batch: a moved file is at its destination, a file nothing moves is where it is, a folder exists while one of its
  // files stays (a move removes the folder it empties).
  const movedAway = (abs) => moves.has(abs) && moves.get(abs) !== abs;
  const fileAfter = (abs) => [...moves.values()].includes(abs) || (isFile(abs) && !movedAway(abs));
  const dirAfter = (abs) => [...moves.values()].some((to) => to.startsWith(abs + path.sep)) || (isDir(abs) && walk(abs, () => false).some((f) => !movedAway(path.resolve(f))));
  // A string that may name a moved file but is in no position the tool can prove: listed, never rewritten.
  const suspect = (tok) => {
    const v = tok.value;
    if (/^\.\.?\//.test(v)) {
      const hit = resolveSpec(oldDir, v);
      if (hit && (moves.has(hit.target) || (fileMoved && /\.[A-Za-z0-9]+$/.test(v)))) unproven.push(tok.start);
      return;
    }
    if (!/^[A-Za-z0-9_@-][^\s]*\/[^\s]*[^\s/]$/.test(v)) return;
    for (const [, base] of named) {
      const hit = resolveSpec(base, v);
      if (hit && moves.has(hit.target)) { unproven.push(tok.start); return; }
    }
  };
  // The new path in the form the old one was written: one string ('../lib/x.js'), or a run of segments ('..', 'lib', 'x.js')
  // with the original separator, so a move and its move back give the same bytes.
  const emit = (run, spec) => {
    const q = run[0].quote;
    const s = spec || '.';
    if (run.length === 1 && (run[0].value.includes('/') || !s.includes('/'))) return `${q}${s}${q}`;
    const sep = run.length > 1 ? text.slice(run[0].end, run[1].start) : ', ';
    return s.split('/').map((seg) => `${q}${seg}${q}`).join(sep);
  };
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type !== 'string' || t.start === undefined) continue;
    const at = k;
    while (tokens[k + 1] && tokens[k + 1].value === ',' && tokens[k + 2] && tokens[k + 2].type === 'string' && tokens[k + 2].start !== undefined) k += 2;
    const run = [];
    for (let x = at; x <= k; x += 2) run.push(tokens[x]);
    const segs = run.map((r) => r.value);
    if (segs.some((s) => s.includes('\\'))) continue;
    const prev = tokens[at - 1];
    const callee = prev && prev.value === '(' ? calleeAt(tokens, at - 1) : null;
    if (callee && FOREIGN_CALLS.has(callee)) continue;
    const baseName = prev && prev.value === ',' && tokens[at - 2] && tokens[at - 2].type === 'name' && tokens[at - 3] && tokens[at - 3].value === '(' && isJoin(calleeAt(tokens, at - 3)) ? tokens[at - 2].value : null;
    const end = run[run.length - 1].end;
    const now = text.slice(t.start, end);
    const push = (spec) => { const next = emit(run, spec); if (next !== now) edits.push([t.start, end, next]); };
    if (baseName === '__dirname') {
      const hit = resolveSpec(oldDir, segs.join('/'));
      const dir = path.resolve(oldDir, ...segs);
      if (hit && (fileMoved || moves.has(hit.target))) {
        const target = placeOf(moves, hit.target);
        if (fileAfter(target)) push(posix(path.relative(newDir, unstripped(target, hit.strip))));
        else unproven.push(t.start);
      } else if (!hit && fileMoved && isDir(dir)) {
        if (dirAfter(dir)) push(posix(path.relative(newDir, dir)));
        else unproven.push(t.start);
      }
      continue;
    }
    if (baseName) {
      const base = bases.get(baseName);
      const hit = base ? resolveSpec(base, segs.join('/')) : null;
      if (hit && moves.has(hit.target)) push(posix(path.relative(base, unstripped(placeOf(moves, hit.target), hit.strip))));
      else if (!base) run.forEach(suspect);
      continue;
    }
    // A run of strings that is not a join's arguments is either segments (['lib', 'a.js']) or a list (['lib/a.js', '../x.js']):
    // each string is read on its own, and only a relative require or a require stand-in is ever rewritten.
    run.forEach((one, i) => {
      const v = one.value;
      const own = (spec) => { const next = `${one.quote}${spec}${one.quote}`; if (next !== text.slice(one.start, one.end)) edits.push([one.start, one.end, next]); };
      const loads = run.length === 1 && (callee === 'require' || callee === 'require.resolve' || callee === 'import' || (prev && prev.type === 'name' && prev.value === 'from'));
      if (loads && /^\.\.?\//.test(v)) {
        const hit = resolveSpec(oldDir, v);
        if (hit && (moves.has(hit.target) || fileMoved)) own(relativeSpec(newDir, placeOf(moves, hit.target), hit.strip));
        return;
      }
      if (/^\.\.?\//.test(v) && !resolveSpec(oldDir, v) && compared(tokens, at + 2 * i)) {
        // The spec a product file writes, not a path from here: it follows that file's own rewrite when all agree.
        const next = consumers.get(v);
        if (next && next.size === 1) { own([...next][0]); return; }
        if (next && next.size > 1 && [...next].some((s) => s !== v)) unproven.push(one.start);
        return;
      }
      suspect(one);
    });
  }
  return edits;
}

// A string compared for equality (id === './x.js', id !== './x.js', './x.js' === id, './x.js' !== id, case './x.js':): how a
// require stand-in tells modules apart. `k` is the string's own token.
function compared(tokens, k) {
  const v = (i) => (tokens[i] ? tokens[i].value : '');
  if (v(k - 1) === 'case') return true;
  if (v(k - 1) === '=' && v(k - 2) === '=' && (v(k - 3) === '=' || v(k - 3) === '!')) return true;
  return (v(k + 1) === '=' || v(k + 1) === '!') && v(k + 2) === '=' && v(k + 3) === '=';
}

// Every relative require spec a product file writes, with what it becomes after the moves: spec -> Set of new specs. A spec that
// stays as it is (a file nothing moves, requiring a module nothing moves) is in the set too, so a stand-in keyed by a spec two
// product files write for two different changes — or for one change and for none — is never rewritten.
function consumerSpecs(L, files, moves) {
  const out = new Map();
  for (const abs of files) {
    if (!/\.c?js$/.test(abs) || !PRODUCT.test(relOf(L, abs))) continue;
    const tokens = tokensOf(fs.readFileSync(abs, 'utf8'));
    if (!tokens) continue;
    const dir = path.dirname(path.resolve(abs));
    const newDir = path.dirname(placeOf(moves, abs));
    for (let k = 2; k + 1 < tokens.length; k += 1) {
      const t = tokens[k];
      if (t.type !== 'string' || !/^\.\.?\//.test(t.value) || tokens[k - 1].value !== '(' || tokens[k + 1].value !== ')' || calleeAt(tokens, k - 1) !== 'require') continue;
      const hit = resolveSpec(dir, t.value);
      if (!hit) continue;
      const moved = moves.has(hit.target) || newDir !== dir;
      if (!out.has(t.value)) out.set(t.value, new Set());
      out.get(t.value).add(moved ? relativeSpec(newDir, placeOf(moves, hit.target), hit.strip) : t.value);
    }
  }
  return out;
}

// A plugin-relative path written in the text, bounded so 'scripts/lib/a.js' is not part of 'scripts/lib/a.json' or of
// plugins/pcf/scripts/lib/a.js (pcf's own copy). Before it: a non-path character, or a '/' that follows 'model-apps', '.'
// or '..' (plugins/model-apps/scripts/…, ./scripts/…, ../scripts/…). In code (`relative: false`) only the plugin's name may
// lead: '../engine/x.js' there is relative to a base the code chooses (a table it joins to SCRIPTS later), which only
// codeEdits can prove; read as plugin-relative its tail would be respelled wrong.
function pathEdits(text, pairs, { short = false, plugin = 'model-apps', seps = ['/', '\\\\', '\\'], relative = true } = {}) {
  const lead = new RegExp(`(?:^|[^A-Za-z0-9_-])(?:${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${relative ? '|\\.\\.?' : ''})$`);
  const edits = [];
  for (const [from, to] of pairs) {
    for (const sep of seps) {
      const a = from.split('/').join(sep);
      const b = to.split('/').join(sep);
      let at = text.indexOf(a);
      while (at !== -1) {
        const before = at === 0 ? '' : text[at - 1];
        const after = text.slice(at + a.length, at + a.length + 2);
        const okAfter = !after || !/^[A-Za-z0-9_\\/-]/.test(after) && !/^\.[A-Za-z0-9]/.test(after);
        let okBefore = !before || !/[A-Za-z0-9_.\\/-]/.test(before);
        // The separator before is the one this form is written with ('\\\\' is two characters), so the word before it is read
        // past the whole separator: plugins\\\\model-apps\\\\scripts\\\\lib\\\\a.js, ..\\\\scripts\\\\lib\\\\a.js.
        if (!okBefore && !short && text.slice(at - sep.length, at) === sep) {
          okBefore = lead.test(text.slice(Math.max(0, at - sep.length - plugin.length - 1), at - sep.length));
        }
        if (okBefore && okAfter) edits.push([at, at + a.length, b]);
        at = text.indexOf(a, at + a.length);
      }
    }
  }
  return edits;
}

// A short form keeps a folder ('support/x.js'): a bare file name ('app.js', for engine/app.js) would match every mention of it.
const shortOf = (p) => (/^scripts\/(?:lib|host)\//.test(p) ? p.slice('scripts/'.length) : /^engine\/(?!tests\/)[^/]+\//.test(p) ? p.slice('engine/'.length) : null);

function applyEdits(text, edits) {
  const sorted = edits.sort((x, y) => x[0] - y[0]);
  let out = '';
  let pos = 0;
  for (const [s, e, r] of sorted) {
    if (s < pos) continue; // two passes found one span (a relative spec that also reads as a path): the first wins
    out += text.slice(pos, s) + r;
    pos = e;
  }
  return out + text.slice(pos);
}

// The code of a JavaScript file with its comments blanked (line breaks kept), so the residue scan can tell a reference the
// code still makes from one a comment makes. A comment cannot break the plugin, so only the first stops a move of product
// code. Strings and templates are skipped whole; a regular expression literal is read as code, which can only make a comment
// look like code, never the other way round.
function withoutComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i += 1; continue; }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && text[j] !== c && !(c !== '`' && text[j] === '\n')) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

// What the tool cannot rewrite: the old folder and the module's name side by side in a form left after the rewrite, e.g.
// lib('lib', 'x.js'), path.join(LIB, 'x.js') next to a 'lib', `${root}/lib/x.js`, 'scripts\\lib\\x.js', a short prose path
// in code, or a require of a computed path (a template literal included). `code` says the reference is in code, not in a
// comment (JavaScript files only); in product code such a reference stops the move.
function residue(text, rel, pairs, moved = new Map(), plugin = 'model-apps', { js = /\.(?:c?js|mjs|ts)$/.test(rel) } = {}) {
  const found = [];
  // A path into another plugin (a CI filter naming plugins/pcf/scripts/lib/x.js) is that plugin's reference, not this one's.
  const foreign = new RegExp(`plugins/(?!${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/)[A-Za-z0-9_-]+/[^\\s'"\`]*`, 'g');
  const lines = text.split('\n').map((line) => line.replace(foreign, ''));
  const codeLines = js ? withoutComments(text).split('\n').map((line) => line.replace(foreign, '')) : [];
  const dynamic = /\brequire(?:\.resolve)?\s*\(\s*[^'"\s)]/;
  for (const [from] of pairs) {
    const parts = from.split('/');
    const base = parts[parts.length - 1].replace(/\.(?:c?js|json)$/, '');
    const dir = parts[parts.length - 2];
    if (!dir) continue;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The module's own extension may follow its name, or nothing; 'lib/a.json' is not 'lib/a.js'.
    const ext = esc(path.posix.extname(from));
    // When the new folder has the old folder's name (scripts/lib/state/x.js -> engine/state/x.js), 'state/x' is also the rewritten
    // path, so the old one is told apart by one more segment: 'lib/state/x'.
    const destParts = (moved.get(from) || '').split('/');
    const sameName = destParts.length > 1 && destParts[destParts.length - 2] === dir && parts.length > 2;
    const lead = sameName ? `${esc(parts[parts.length - 3])}(?:['"]\\s*,\\s*['"]|[/\\\\]{1,2})${esc(dir)}` : esc(dir);
    const adjacent = new RegExp(`(?:^|[^A-Za-z0-9_-])${lead}(?:['"]\\s*,\\s*['"]|[/\\\\]{1,2})${esc(base)}(?:${ext})?(?![A-Za-z0-9_.-])`);
    const named = new RegExp(`(?:^|[^A-Za-z0-9_-])${esc(base)}(?:${ext})?(?![A-Za-z0-9_.-])`);
    // A computed require that already names the new folder next to the module (path.join(__dirname, …, 'support',
    // 'stages.js'), rewritten above) is not residue.
    const there = destParts.length > 1 ? new RegExp(`(?:^|[^A-Za-z0-9_-])${esc(destParts[destParts.length - 2])}(?:['"]\\s*,\\s*['"]|[/\\\\]{1,2})${esc(base)}`) : null;
    lines.forEach((line, i) => {
      if (FOREIGN_LINE.test(line)) return;
      const code = js ? codeLines[i] || '' : '';
      const item = { file: rel, line: i + 1, module: from, text: line.trim().slice(0, 160) };
      if (adjacent.test(line)) found.push({ ...item, code: js && adjacent.test(code) });
      else if (dynamic.test(line) && named.test(line) && !(there && there.test(line))) found.push({ ...item, dynamic: true, code: js && dynamic.test(code) });
    });
  }
  return found;
}

// A residue line that stops the move: a reference in the code of a product file (not in a comment, a test, a doc or an
// evaluation), which would break the plugin.
const blocks = (r) => r.product && r.code;

/**
 * The kept regions of a file (see KEEP_BEGIN): [startOffset, endOffset, firstLine, lastLine] each, marker lines included.
 * Throws on a region left open, an end with no begin, or a begin inside a region.
 */
function keptRegions(text, rel) {
  if (!text.includes(KEEP_BEGIN) && !text.includes(KEEP_END)) return [];
  const begin = markerLine(KEEP_BEGIN);
  const end = markerLine(KEEP_END);
  const regions = [];
  let open = null;
  let offset = 0;
  text.split('\n').forEach((line, i) => {
    if (begin.test(line)) {
      if (open) throw new Error(`${rel}:${i + 1}: "${KEEP_BEGIN}" inside the region opened at line ${open.line}`);
      open = { at: offset, line: i + 1 };
    } else if (end.test(line)) {
      if (!open) throw new Error(`${rel}:${i + 1}: "${KEEP_END}" with no "${KEEP_BEGIN}" before it`);
      regions.push([open.at, offset + line.length, open.line, i + 1]);
      open = null;
    }
    offset += line.length + 1;
  });
  if (open) throw new Error(`${rel}:${open.line}: "${KEEP_BEGIN}" is never closed by "${KEEP_END}"`);
  return regions;
}

// One sorted list of a SORTED_JSON file, read line by line so a re-sort keeps every other byte (indent, spacing, line ends): the
// list opens on a line of its own (`  "seconds": {`, ` "captures": [`) and closes on a line at the same indent (`  },`, ` ]`), and
// each line between is exactly one entry (`    "engine/tests/a.test.js": 0.6,`, `  "lib/x.js:f | import | bare | 1"`).
// Anything else is refused: re-sorting a list the tool cannot read entry by entry would be a guess.
function readSortedList(text, key, rel) {
  const lines = text.split('\n');
  const open = lines.findIndex((l) => new RegExp(`^(\\s*)"${key}"\\s*:\\s*[[{]\\r?$`).test(l));
  if (open === -1) throw new Error(`${rel}: no "${key}" list opening on a line of its own; cannot re-sort it`);
  const indent = /^\s*/.exec(lines[open])[0];
  const isArray = lines[open].trimEnd().endsWith('[');
  const closing = new RegExp(`^${indent}${isArray ? '\\]' : '\\}'},?\\r?$`);
  const close = lines.findIndex((l, i) => i > open && closing.test(l));
  if (close === -1) throw new Error(`${rel}: the "${key}" list is never closed at its own indent; cannot re-sort it`);
  const items = lines.slice(open + 1, close).map((line, i) => {
    const cr = line.endsWith('\r');
    const body = (cr ? line.slice(0, -1) : line).replace(/,\s*$/, '');
    let sortKey;
    try {
      const parsed = JSON.parse(isArray ? `[${body}]` : `{${body}}`);
      const entries = isArray ? parsed : Object.keys(parsed);
      if (entries.length === 1 && typeof entries[0] === 'string') sortKey = entries[0];
    } catch { /* refused below */ }
    if (sortKey === undefined) throw new Error(`${rel}:${open + i + 2}: not one "${key}" entry on its own line; cannot re-sort it`);
    return { sortKey, body, cr };
  });
  return { lines, open, close, items };
}

function resortList(before, after, key, rel) {
  if (!inOrder(readSortedList(before, key, rel).items.map((x) => x.sortKey))) return after;
  const list = readSortedList(after, key, rel);
  const sorted = [...list.items].sort((a, b) => codeUnitSort(a.sortKey, b.sortKey));
  const lines = sorted.map((x, i) => `${x.body}${i < sorted.length - 1 ? ',' : ''}${x.cr ? '\r' : ''}`);
  return [...list.lines.slice(0, list.open + 1), ...lines, ...list.lines.slice(list.close)].join('\n');
}

/**
 * The rewrites a batch of moves makes, without writing anything.
 * @param {Map<string,string>} moves absolute old path -> absolute new path
 * @returns {{ files: { abs: string, to: string, before: string, after: string }[], residue: object[] }}
 */
function planRewrites(L, moves) {
  const files = [];
  const left = [];
  // A file outside the plugin (none today) has no plugin-relative path to rewrite.
  const pairs = [...moves].map(([a, b]) => [relOf(L, a), relOf(L, b)]).filter(([a]) => !a.startsWith('..'));
  const rooted = new Map(pairs);
  // A plugin-relative path (scripts/lib/x.js) is proven when the plugin root is the only base it names a file from: the repository
  // root has a scripts/ folder of its own, so a path that also names a file there is left to the residue list.
  const rootPairs = pairs.filter(([a]) => !fs.existsSync(path.join(L.repoRoot, a)));
  // Markdown names modules in a short form too: 'lib/stages.js' for scripts/lib/stages.js, 'support/refusal.js' for
  // engine/support/refusal.js. In prose a short form becomes the new place's short form, so a move back restores the text
  // exactly. Never in code: there a short path is a path from some directory, which codeEdits resolves or the residue lists.
  // The short match never follows a '/' (scripts/lib/…, plugins/pcf/scripts/lib/…, ../support/… are a longer path).
  const shortPairs = pairs.filter(([a]) => shortOf(a)).map(([a, b]) => [shortOf(a), shortOf(b) || b]);
  const scanned = scanFiles(L);
  const consumers = consumerSpecs(L, scanned, moves);
  for (const abs of scanned) {
    const before = fs.readFileSync(abs, 'utf8');
    const to = placeOf(moves, abs);
    const js = /\.(?:c?js|mjs|ts)$/.test(abs);
    const rel = abs.startsWith(L.pluginRoot + path.sep) ? relOf(L, abs) : posix(path.relative(L.repoRoot, abs));
    // Captured evidence inside a live file (KEEP_BEGIN … KEEP_END): no rewrite starts there and no residue is listed from there.
    const kept = keptRegions(before, rel);
    const inKept = (at) => kept.some(([s, e]) => at >= s && at < e);
    const lineKept = (line) => kept.some(([, , a, b]) => line >= a && line <= b);
    const unproven = [];
    const edits = js ? codeEdits(before, path.resolve(abs), to, moves, { consumers, unproven }) : [];
    // In code a backslash path is never rewritten (its escaping is the code's own business): it is left to the residue list.
    const textEdits = [...pathEdits(before, rootPairs, { plugin: L.plugin, ...(js ? { seps: ['/'], relative: false } : {}) }), ...(/\.md$/i.test(abs) ? pathEdits(before, shortPairs, { short: true, plugin: L.plugin }) : [])];
    const allEdits = [...edits, ...textEdits].filter(([s]) => !inKept(s));
    let after = allEdits.length ? applyEdits(before, allEdits) : before;
    if (after !== before && SORTED_JSON.has(rel)) after = resortList(before, after, SORTED_JSON.get(rel), rel);
    const stale = (pairs.length ? residue(after, rel, pairs, rooted, L.plugin, { js }) : []).filter((r) => !lineKept(r.line));
    // A string codeEdits could not prove is listed by its line, unless a plugin-relative rewrite (scripts/lib/x.js) took it.
    const lines = before.split('\n');
    for (const s of unproven) {
      if (inKept(s)) continue;
      if (textEdits.some(([a]) => a >= s && a <= before.indexOf(before[s], s + 1))) continue;
      const line = before.slice(0, s).split('\n').length;
      if (stale.some((r) => r.line === line)) continue;
      stale.push({ file: rel, line, module: '(unproven)', text: lines[line - 1].trim().slice(0, 160), code: true, unproven: true });
    }
    left.push(...stale.map((r) => ({ ...r, product: PRODUCT.test(rel) })));
    if (after !== before || to !== path.resolve(abs)) files.push({ abs, to, before, after });
  }
  return { files, residue: left };
}

// --- the engine pre-check --------------------------------------------------------------------------------------------

// The planned place of every module: the recorded moves, then the batch, as absolute paths.
function plannedPlaces(L, batch = new Map()) {
  const planned = new Map();
  for (const [a, b] of fold.readMoves(L.movesDir)) planned.set(absOf(L, a), absOf(L, b));
  for (const [a, b] of batch) planned.set(a, b);
  return planned;
}

/**
 * The engine file rule and the tier rule for each file at its planned place.
 * @param {{ file: string, dest?: string }[]} items plugin-relative
 * @returns {{ file: string, dest: string, findings: object[] }[]}
 */
function checkPlaced(L, items, planned) {
  const engineRoot = path.join(L.pluginRoot, 'engine');
  const place = (abs) => planned.get(path.resolve(abs)) || path.resolve(abs);
  const inEngine = (abs) => {
    const r = path.relative(engineRoot, place(abs));
    return !r.startsWith('..') && !path.isAbsolute(r) && !r.startsWith(`tests${path.sep}`);
  };
  const sdk = absOf(L, arch.VENDORED_SDK);
  const keyOf = (abs) => relOf(L, place(abs));
  // Who requires each file today, to hold the requires INTO a moved module to the tier rule as well.
  const graph = arch.buildGraph(L.pluginRoot);
  const results = [];
  for (const { file, dest } of items) {
    const abs = absOf(L, file);
    const destAbs = dest ? absOf(L, dest) : place(abs);
    const destKey = relOf(L, destAbs);
    const findings = [];
    if (!destKey.startsWith('engine/')) {
      findings.push({ line: 0, rule: 'not-engine', message: `${destKey} is not under engine/; give a destination as ${file}=engine/<folder>/<name>.js` });
      results.push({ file, dest: destKey, findings });
      continue;
    }
    const layerParts = destKey.slice('engine/'.length).split('/');
    const layer = layerParts.length > 1 ? layerParts[0] : '(engine root)';
    const resolveTarget = (spec) => arch.resolveRelative(abs, spec) || path.resolve(path.dirname(abs), spec);
    const local = new Map([[path.resolve(abs), destAbs]]);
    const where = (t) => local.get(path.resolve(t)) || place(t);
    findings.push(...arch.engineFileFindings(fs.readFileSync(abs, 'utf8'), {
      file: destKey,
      layer,
      resolveTarget,
      inEngine: (t) => { const r = path.relative(engineRoot, where(t)); return !r.startsWith('..') && !path.isAbsolute(r) && !r.startsWith(`tests${path.sep}`); },
      sdk,
    }).map((f) => ({ line: f.line, rule: f.rule, message: f.message })));
    // The tier rule, both ways: what the module requires, and what requires it, at their planned places.
    const unit = arch.engineUnitOf(destKey);
    // A folder with no rule would pass every tier check below (nothing to compare with); the engine graph check refuses it,
    // so the pre-check does too.
    if (unit === 'tests' || !arch.ENGINE_GRAPH_RULES[unit]) findings.push({ line: 0, rule: 'unruled', message: `engine/${unit}${unit.endsWith('.js') ? '' : '/'} has no rule in ENGINE_GRAPH_RULES (scripts/tests/helpers/architecture.js): choose a ruled folder, or add its rule first` });
    const allow = (fromKey, toKey) => arch.engineUnitAllows(arch.engineUnitOf(fromKey), arch.engineUnitOf(toKey), arch.ENGINE_SAME_TIER_ALLOWED, { from: fromKey, to: toKey });
    const node = graph.get(file);
    for (const e of node ? node.edges : []) {
      const to = typeof e === 'string' ? e : e.to;
      const toAbs = absOf(L, to);
      if (!inEngine(toAbs) && !local.has(path.resolve(toAbs))) continue;
      const toKey = relOf(L, where(toAbs));
      if (!toKey.startsWith('engine/') || allow(destKey, toKey)) continue;
      findings.push({ line: 0, rule: 'tier', message: `${destKey} (${unit}) would require ${toKey} (${arch.engineUnitOf(toKey)}); ENGINE_GRAPH_RULES does not allow it` });
    }
    for (const other of graph.values()) {
      if (other.key === file) continue;
      const edges = [...other.edges].map((e) => (typeof e === 'string' ? e : e.to));
      if (!edges.includes(file)) continue;
      const fromKey = keyOf(absOf(L, other.key));
      if (!fromKey.startsWith('engine/') || fromKey.startsWith('engine/tests/') || allow(fromKey, destKey)) continue;
      findings.push({ line: 0, rule: 'tier', message: `${fromKey} (${arch.engineUnitOf(fromKey)}) requires it, and may not require ${unit}` });
    }
    for (const f of findings) if (f.rule === 'outside-engine') f.message += '; that module is not planned into engine/ yet: move it first, or in the same batch';
    results.push({ file, dest: destKey, findings });
  }
  // A cycle through a checked module, among the engine modules at their planned places (the batch's own included): the tier
  // rule allows a require inside one folder, so two modules moved into one folder may close a cycle no tier check sees.
  const batchPlace = new Map(items.map(({ file, dest }) => [path.resolve(absOf(L, file)), dest ? path.resolve(absOf(L, dest)) : place(absOf(L, file))]));
  const at = (key) => relOf(L, batchPlace.get(path.resolve(absOf(L, key))) || place(absOf(L, key)));
  const isEngine = (key) => key.startsWith('engine/') && !key.startsWith('engine/tests/');
  const edges = new Map();
  for (const node of graph.values()) {
    const from = at(node.key);
    if (!isEngine(from)) continue;
    edges.set(from, [...node.edges].map((e) => at(typeof e === 'string' ? e : e.to)).filter(isEngine));
  }
  for (const r of results) {
    if (!isEngine(r.dest)) continue;
    const prev = new Map([[r.dest, null]]);
    const queue = [r.dest];
    let chain = null;
    while (queue.length && !chain) {
      const v = queue.shift();
      for (const w of edges.get(v) || []) {
        if (w === r.dest) { chain = [w]; for (let x = v; x !== null; x = prev.get(x)) chain.unshift(x); break; }
        if (!prev.has(w)) { prev.set(w, v); queue.push(w); }
      }
    }
    if (chain) r.findings.push({ line: 0, rule: 'cycle', message: `${chain.join(' -> ')}: a require cycle at the planned places` });
  }
  return results;
}

// --- moving ------------------------------------------------------------------------------------------------------------

function inGit(L) {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: L.pluginRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch {
    return false;
  }
}

// git mv refuses a file git does not track; asked before anything moves, so the refusal leaves the tree as it was.
function tracked(L, abs) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', abs], { cwd: L.pluginRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function moveFile(L, from, to, git) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // git mv keeps the history with the file; a fixture tree outside a repository is renamed directly.
  if (git) execFileSync('git', ['mv', from, to], { cwd: L.pluginRoot, stdio: 'ignore' });
  else fs.renameSync(from, to);
}

// Removes the folders a move or a write left empty, up to `root`.
function pruneDirs(root, dir) {
  let d = dir;
  while (d.startsWith(root + path.sep) && fs.existsSync(d) && fs.readdirSync(d).length === 0) { fs.rmdirSync(d); d = path.dirname(d); }
}

// The writes of one batch, undone in reverse order when a later one fails: a batch either lands whole, in both plugins, or
// leaves both as they were. `onStep` is a test seam that may throw after any step, to prove the undo.
function journal({ git, onStep = () => {} }) {
  const steps = [];
  return {
    // The folder a move empties goes with it (git keeps no empty folder either), so the tree after a move is the tree git
    // checks out; the undo's move back recreates it.
    move(Lx, a, b) { moveFile(Lx, a, b, git); steps.push({ move: [a, b], L: Lx }); pruneDirs(Lx.pluginRoot, path.dirname(a)); onStep('move', b); },
    write(abs, text) {
      // The highest folder this write creates, so the undo removes exactly the folders it made (fold-moves/, the first time).
      let made = null;
      for (let d = path.dirname(abs); !fs.existsSync(d); d = path.dirname(d)) made = d;
      steps.push({ write: abs, before: fs.existsSync(abs) ? fs.readFileSync(abs) : null, made });
      if (text === null) { if (fs.existsSync(abs)) fs.rmSync(abs); } else { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, text); }
      onStep('write', abs);
    },
    undo() {
      for (const step of steps.reverse()) {
        try {
          if (step.move) { const [a, b] = step.move; moveFile(step.L, b, a, git); pruneDirs(step.L.pluginRoot, path.dirname(b)); } else if (step.before === null) { if (fs.existsSync(step.write)) fs.rmSync(step.write); if (step.made) pruneDirs(path.dirname(step.made), path.dirname(step.write)); } else fs.writeFileSync(step.write, step.before);
        } catch { /* undo the rest even when one step cannot be: the report says the batch failed */ }
      }
    },
  };
}

// The unit's record: a move of a path this unit already moved replaces that record (Z->X then X->Y is Z->Y), and a move
// back where it started drops it, so a round trip leaves the file as it was. `key` is 'moves' (model-apps paths) or 'pcf'
// (the pcf copies that moved with them, pcf-relative), so --repoint can follow both plugins. Returns [file, text or null].
function recordText(L, unit, pairs, key = 'moves', current) {
  const file = path.join(L.movesDir, `${unit}.json`);
  const record = current !== undefined ? (current ? JSON.parse(current) : {}) : fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const moves = record[key] || [];
  for (const [from, to] of pairs) {
    const prior = moves.findIndex(([, b]) => b === from);
    if (prior === -1) { moves.push([from, to]); continue; }
    if (moves[prior][0] === to) moves.splice(prior, 1);
    else moves[prior] = [moves[prior][0], to];
  }
  if (moves.length) record[key] = moves; else delete record[key];
  if (!Object.keys(record).some((k) => record[k].length)) return [file, null];
  const ordered = { moves: record.moves || [], ...Object.fromEntries(Object.entries(record).filter(([k]) => k !== 'moves')) };
  return [file, `${JSON.stringify(ordered, null, 2)}\n`];
}

function recordMoves(L, unit, pairs, key = 'moves') {
  const [file, text] = recordText(L, unit, pairs, key);
  if (text === null) { if (fs.existsSync(file)) fs.rmSync(file); return null; }
  fs.mkdirSync(L.movesDir, { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// The pcf copies of model-apps files, from the 'pcf-from-model-apps' set of COPY_SETS in the repository's
// scripts/validate-plugin-copies.js: its verbatim rows ([model-apps source, pcf copy], each relative to its plugin), and its
// subset entry (a hand-kept part of a source, checked by exports rather than bytes, today dataverse-auth.js), whose paths are
// repository-relative. The subset copy is never overwritten: a move of its source changes the source path it names, and moves the
// copy only when it is kept at its source's own path (as a verbatim copy there does), so pcf's modules that require it — among them
// verbatim copies of model-apps modules, whose requires the batch rewrites — still find it, with its own bytes.
function copySets(L) {
  if (!fs.existsSync(L.copiesFile)) return { verbatim: [], subset: null };
  const text = fs.readFileSync(L.copiesFile, 'utf8');
  const start = text.indexOf("name: 'pcf-from-model-apps'");
  if (start === -1) return { verbatim: [], subset: null };
  const next = text.indexOf("name: '", start + 1);
  const set = text.slice(start, next === -1 ? undefined : next);
  const end = set.indexOf('].map(');
  // Each row reads: ['scripts/lib/output-redaction.js', 'scripts/lib/output-redaction.js'],
  const verbatim = [...set.slice(0, end === -1 ? undefined : end).matchAll(/\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]/g)].map((m) => [m[1], m[2]]);
  // subset: { source: 'plugins/model-apps/scripts/lib/dataverse-auth.js', copy: 'plugins/pcf/scripts/lib/dataverse-auth.js', …
  const sub = /subset:\s*\{\s*source:\s*'plugins\/[^/']+\/([^']+)'\s*,\s*copy:\s*'([^']+)'/.exec(set);
  return { verbatim, subset: sub ? { source: sub[1], copy: sub[2] } : null };
}
const copyPairs = (L) => copySets(L).verbatim;

function pcfPlan(L, pairs) {
  const { verbatim, subset } = copySets(L);
  const plan = [];
  for (const [from, to] of pairs) {
    if (subset && subset.source === from) {
      const copy = subset.copy.replace(/^plugins\/pcf\//, '');
      plan.push({ from, to, subset: true, copy, copyTo: copy === from ? to : copy });
      continue;
    }
    const row = verbatim.find(([source]) => source === from);
    if (!row) continue;
    // A copy kept at the source's own path moves with it; a copy kept elsewhere stays, and only its source column changes.
    plan.push({ from, to, copy: row[1], copyTo: row[1] === from ? to : row[1] });
  }
  return plan;
}

/**
 * The pcf side of a batch, planned before anything is written: the copies kept at their source's path move with it, pcf's
 * own references to them are rewritten as the model-apps ones were (pcf's plugin and evals/pcf), COPY_SETS names the new
 * paths, and every verbatim copy whose source the batch moved or rewrote takes the source's new bytes. A copy whose relative
 * requires would not resolve inside pcf is refused rather than copied, and so is a pcf product reference the tool cannot
 * rewrite.
 * @returns {{ problems: string[], residue: object[], moves: Map<string,string>, files: object[], copies: [string, string][], copiesText: string }}
 */
function planPcf(L, plan, touched, modelFiles, { git = false } = {}) {
  const P = layout(L.pcfRoot);
  const problems = [];
  let copiesText = fs.readFileSync(L.copiesFile, 'utf8');
  const moves = new Map();
  // copySets reads the rows with a pattern that allows any spacing; the rewrite is an exact replace, so a row written in another
  // form (a line break inside the brackets, double quotes) would silently keep its old path. Refuse instead.
  const swap = (from, to, what) => {
    if (!copiesText.includes(from)) { problems.push(`scripts/validate-plugin-copies.js: ${what} is not written as ${from}, so the tool cannot rewrite it: write it in that form first`); return; }
    copiesText = copiesText.replace(from, to);
  };
  for (const p of plan) {
    if (p.subset) {
      swap(`source: 'plugins/${L.plugin}/${p.from}'`, `source: 'plugins/${L.plugin}/${p.to}'`, `the subset entry of ${p.from}`);
      if (p.copy !== p.copyTo) swap(`copy: 'plugins/pcf/${p.copy}'`, `copy: 'plugins/pcf/${p.copyTo}'`, `the subset copy of ${p.from}`);
    } else {
      swap(`['${p.from}', '${p.copy}']`, `['${p.to}', '${p.copyTo}']`, `the COPY_SETS row of ${p.from}`);
    }
    const copyAbs = path.resolve(absOf(P, p.copy));
    const copyToAbs = path.resolve(absOf(P, p.copyTo));
    if (copyAbs === copyToAbs) continue;
    if (!fs.existsSync(copyAbs)) problems.push(`plugins/pcf/${p.copy} (the copy of ${p.from}) does not exist`);
    else if (fs.existsSync(copyToAbs)) problems.push(`plugins/pcf/${p.copyTo} exists already`);
    // Asked before anything moves, as for the model-apps side: git mv of an untracked copy would fail half-way through the batch.
    else if (git && !tracked(P, copyAbs)) problems.push(`plugins/pcf/${p.copy} is not tracked by git, so git mv cannot move it: add it first`);
    else moves.set(copyAbs, copyToAbs);
  }
  const { files, residue: left } = moves.size ? planRewrites(P, moves) : { files: [], residue: [] };
  const residue = left.map((r) => ({ ...r, file: `plugins/pcf/${r.file}` }));
  for (const r of residue.filter(blocks)) problems.push(`pcf product code keeps a reference the tool cannot rewrite: ${r.file}:${r.line} (${r.module}): ${r.text}`);
  // The rows after the batch: every verbatim copy whose source moved or was rewritten takes the source's new bytes.
  const { verbatim } = copySets(L);
  const after = new Map(verbatim.map(([s, c]) => {
    const p = plan.find((x) => !x.subset && x.from === s);
    return p ? [p.to, p.copyTo] : [s, c];
  }));
  const planned = new Map(modelFiles.map((f) => [path.resolve(f.to), f.after]));
  const copies = [];
  for (const source of touched) {
    const copy = after.get(source);
    if (!copy) continue;
    const bytes = planned.has(path.resolve(absOf(L, source))) ? planned.get(path.resolve(absOf(L, source))) : null;
    copies.push([path.resolve(absOf(P, copy)), bytes, source]);
  }
  // What pcf will hold once the batch lands, to resolve each copy's relative requires in.
  const gone = new Set(moves.keys());
  const arriving = new Set([...moves.values(), ...copies.map(([abs]) => abs)]);
  const exists = (abs) => (isFile(abs) && !gone.has(abs)) || arriving.has(abs);
  for (const [abs, bytes, source] of copies) {
    const text = bytes !== null ? bytes : fs.readFileSync(absOf(L, source), 'utf8');
    for (const { spec, line } of arch.scanSource(text).requires) {
      if (!spec.startsWith('.')) continue;
      const base = path.resolve(path.dirname(abs), spec);
      if (![base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js')].some(exists)) {
        problems.push(`the pcf copy ${posix(path.relative(L.repoRoot, abs))} would require '${spec}' (line ${line}), which pcf does not have: copy that module into pcf (a COPY_SETS row) first, or leave ${source} where it is`);
      }
    }
  }
  return { problems, residue, moves, files, copies, copiesText, P };
}

/**
 * Moves a batch. `pairs` are plugin-relative [from, to]. Everything is checked and planned first, in both plugins; then the
 * writes land through one journal, and a failure in any of them undoes the others, so a refused or failed batch changes
 * nothing anywhere.
 * @returns {{ ok: boolean, report: string[], residue: object[], rewritten: string[] }}
 */
function moveBatch(L, pairs, { unit, dryRun = false, pcf = false, force = false, git = inGit(L), record = true, onStep } = {}) {
  const report = [];
  const problems = [];
  const moves = new Map();
  const destinations = new Map();
  for (const [from, to] of pairs) {
    const a = path.resolve(absOf(L, from));
    const b = path.resolve(absOf(L, to));
    if (moves.has(a)) problems.push(`${from} is moved twice in this batch`);
    if (destinations.has(b)) problems.push(`${to} is the destination of both ${destinations.get(b)} and ${from}`);
    destinations.set(b, from);
    if (!isFile(a)) problems.push(`${from} does not exist`);
    else if (fs.existsSync(b)) problems.push(`${to} exists already`);
    else if (path.relative(L.pluginRoot, b).startsWith('..')) problems.push(`${to} is outside the plugin`);
    else if (/^scripts\/vendor\//.test(from) || /^scripts\/vendor\//.test(to)) problems.push(`${from}: the vendored bundles do not move`);
    else if (git && !tracked(L, a)) problems.push(`${from} is not tracked by git, so git mv cannot move it: add it first`);
    // A test file stays a test file: a "move" of a guard test to lib/evil.js would delete the guard while the record calls it a
    // move. (Test tooling may still move between lib/ and tests/helpers/: it is no test the runner would stop running.) Not
    // even --force crosses this line.
    else if (isTestFile(from) !== isTestFile(to)) problems.push(`${from} -> ${to}: a test file moves only to another test file (*.test.js)`);
    moves.set(a, b);
  }
  const unstamped = path.join(L.pluginRoot, 'scripts', 'tests', 'architecture-baselines', 'unstamped-tests.json');
  if (fs.existsSync(unstamped)) {
    const listed = JSON.stringify(JSON.parse(fs.readFileSync(unstamped, 'utf8')));
    for (const [from] of pairs) if (listed.includes(`"${from}"`) || listed.includes(`"${path.posix.basename(from)}"`)) problems.push(`${from} is an older unstamped test, pinned by its origin digest: it does not move`);
  }
  const copied = pcfPlan(L, pairs);
  const copySources = new Set(copyPairs(L).map(([s]) => s));
  if (copied.length && !pcf) problems.push(`${copied.map((c) => c.from).join(', ')} ${copied.length > 1 ? 'are' : 'is'} copied into plugins/pcf: move with --pcf, so the copy and COPY_SETS move in the same change`);
  // The destination is held to the engine rules before anything moves, against every planned place.
  const engineBound = pairs.filter(([, to]) => to.startsWith('engine/') && !to.startsWith('engine/tests/') && /\.c?js$/.test(to));
  if (engineBound.length) {
    const checked = checkPlaced(L, engineBound.map(([file, dest]) => ({ file, dest })), plannedPlaces(L, moves));
    for (const r of checked) for (const f of r.findings) (force ? report : problems).push(`${r.file} -> ${r.dest}:${f.line || ''} ${f.rule}: ${f.message}`);
  }
  const { files, residue: left } = planRewrites(L, moves);
  // A COPY_SETS source the batch moves or rewrites (a module it requires moved) has a pcf copy that must follow in this change.
  const touchedCopies = files.filter((f) => copySources.has(relOf(L, f.abs)) && (f.after !== f.before || f.to !== path.resolve(f.abs))).map((f) => relOf(L, f.to));
  const unmoved = touchedCopies.filter((s) => !copied.some((c) => c.to === s));
  if (unmoved.length && !pcf) problems.push(`${unmoved.join(', ')}: copied into plugins/pcf and rewritten by this move: move with --pcf, so the copy follows in the same change`);
  for (const r of left.filter(blocks)) (force ? report : problems).push(`product code keeps a reference the tool cannot rewrite: ${r.file}:${r.line} (${r.module}): ${r.text}`);
  const pcfSide = pcf && (copied.length || touchedCopies.length) ? planPcf(L, copied, touchedCopies, files, { git }) : null;
  if (pcfSide) problems.push(...pcfSide.problems);
  const rewritten = files.filter((f) => f.after !== f.before).map((f) => posix(path.relative(L.repoRoot, f.to)));
  const listing = [...left, ...(pcfSide ? pcfSide.residue : [])].map((r) => `not rewritten${r.product ? r.code ? ' (product code)' : ' (product comment)' : ''}: ${r.file}:${r.line} (${r.module}${r.dynamic ? ', dynamic require' : ''}): ${r.text}`);
  if (problems.length && !dryRun) return { ok: false, report: [...problems.map((p) => `refused: ${p}`), 'nothing was changed', ...report, ...listing], residue: left, rewritten: [] };
  report.push(...problems.map((p) => `would refuse: ${p}`));
  for (const [from, to] of pairs) report.push(`${dryRun ? 'would move' : 'moved'} ${from} -> ${to}`);
  report.push(`${dryRun ? 'would rewrite' : 'rewrote'} ${rewritten.length} file(s)`);
  report.push(...listing);
  if (dryRun) return { ok: !problems.length, report, residue: left, rewritten };

  const j = journal({ git, onStep });
  let recorded = null;
  try {
    for (const [a, b] of moves) j.move(L, a, b);
    for (const f of files) if (f.after !== f.before) j.write(f.to, f.after);
    let recordBody;
    if (record && unit) {
      [recorded, recordBody] = recordText(L, unit, pairs);
      j.write(recorded, recordBody);
    }
    if (pcfSide) {
      const P = pcfSide.P;
      for (const [a, b] of pcfSide.moves) j.move(P, a, b);
      for (const f of pcfSide.files) if (f.after !== f.before) j.write(f.to, f.after);
      j.write(L.copiesFile, pcfSide.copiesText);
      for (const [abs, , source] of pcfSide.copies) j.write(abs, fs.readFileSync(absOf(L, source)));
      if (record && unit && pcfSide.moves.size) {
        const pcfMoved = [...pcfSide.moves].map(([a, b]) => [relOf(P, a), relOf(P, b)]);
        [recorded, recordBody] = recordText(L, unit, pcfMoved, 'pcf', recordBody);
        j.write(recorded, recordBody);
      }
      report.push(`pcf: ${copied.length} COPY_SETS entr(ies) moved, ${pcfSide.moves.size} copy(ies) moved, ${pcfSide.copies.length} refreshed from their source`);
    }
    if (record && unit) report.push(recordBody !== null ? `recorded in ${posix(path.relative(L.pluginRoot, recorded))}` : `the round trip left no record for ${unit}`);
  } catch (err) {
    j.undo();
    return { ok: false, report: [`failed: ${err.message}; every change of this batch was undone, in both plugins`], residue: left, rewritten: [] };
  }
  return { ok: true, report, residue: left, rewritten };
}

// Every recorded move whose old path is still referenced somewhere: rewrite the references (no file moves; the module is
// already at its new place).
function repoint(L, { dryRun = false } = {}) {
  const own = repointIn(L, fold.readMoves(L.movesDir), dryRun);
  if (path.resolve(L.pcfRoot) === path.resolve(L.pluginRoot)) return own;
  const pcf = repointIn(layout(L.pcfRoot), pcfMoves(L), dryRun, 'pcf');
  return { ok: true, report: [...own.report, ...pcf.report], residue: [...own.residue, ...pcf.residue], rewritten: [...own.rewritten, ...pcf.rewritten] };
}

// The pcf copies every unit moved (the 'pcf' key of each record), resolved as the model-apps moves are: a copy moved twice, by
// two units, is at its last place, and one moved back is no move.
function pcfMoves(L) {
  return fold.readMoves(L.movesDir, 'pcf');
}

function repointIn(L, recorded, dryRun, label = '') {
  const moves = new Map();
  for (const [a, b] of recorded) if (!isFile(absOf(L, a)) && isFile(absOf(L, b))) moves.set(path.resolve(absOf(L, a)), path.resolve(absOf(L, b)));
  const tag = label ? ` (${label})` : '';
  if (!moves.size) return { ok: true, report: [`nothing to repoint${tag}`], residue: [], rewritten: [] };
  // A relative require of the OLD path no longer resolves (the file is gone), so the relative pass works from a view in
  // which the old path still answers: resolveSpec sees the moved file at its old name through this shim.
  // Several moves may share an old folder that the moves emptied (two modules out of scripts/lib/state/): the shims recreate it
  // once, and the cleanup removes exactly the folders the shims created, each once, deepest first, whatever order the moves
  // come in. A folder that was there before (empty or not) is never removed.
  const shim = [];
  const made = new Set();
  for (const [a, b] of moves) {
    for (let d = path.dirname(a); !fs.existsSync(d); d = path.dirname(d)) made.add(d);
    fs.mkdirSync(path.dirname(a), { recursive: true });
    fs.copyFileSync(b, a);
    shim.push(a);
  }
  let plan;
  try {
    plan = planRewrites(L, moves);
  } finally {
    for (const a of shim) if (fs.existsSync(a)) fs.rmSync(a);
    for (const d of [...made].sort((x, y) => y.length - x.length)) if (fs.existsSync(d) && fs.readdirSync(d).length === 0) fs.rmdirSync(d);
  }
  // The shims are copies of the moved files, which are already rewritten at their new place: neither their rewrites nor their
  // residue is a reference left behind.
  const shimRel = new Set(shim.map((a) => relOf(L, a)));
  const files = plan.files.filter((f) => !shim.includes(path.resolve(f.abs)));
  const residue = plan.residue.filter((r) => !shimRel.has(r.file));
  const report = [];
  const rewritten = [];
  for (const f of files) {
    if (f.after === f.before) continue;
    // A file that is not moved keeps its place; only its text is rewritten.
    if (!dryRun) fs.writeFileSync(f.abs, f.after);
    rewritten.push(posix(path.relative(L.repoRoot, f.abs)));
  }
  report.push(`${dryRun ? 'would repoint' : 'repointed'} ${rewritten.length} file(s) over ${moves.size} recorded move(s)${tag}`);
  for (const r of residue) report.push(`not rewritten${tag}${r.product ? r.code ? ' (product code)' : ' (product comment)' : ''}: ${r.file}:${r.line} (${r.module}): ${r.text}`);
  return { ok: true, report, residue, rewritten };
}

// The integrator's step after a merge. Each command is the generator or ratchet the plugin already has; run from the plugin.
const INTEGRATE = [
  ['scripts/tests/helpers/operations-catalog.js', '--write'],
  ['scripts/tests/helpers/architecture-map.js', '--write'],
  ['scripts/tests/helpers/test-stamps.js', '--write'],
  ['scripts/tests/helpers/architecture.js', '--lower'],
  ['scripts/tests/helpers/op-closure-baseline.js', '--lower'],
  ['scripts/tests/helpers/read-closure-baseline.js', '--lower'],
];

// The route oracle's recordings name modules in their stack-derived provenance. A recorded move is the same rename a fresh
// recording would make there, so integration writes it into the provenance; nothing else in them changes, the source sha included.
function renameRecordings(L) {
  const moves = fold.readMoves(L.movesDir);
  const root = path.join(L.evalsRoot, 'engine', 'recordings', 'route-oracle');
  if (!moves.size || !fs.existsSync(root)) return [];
  let n = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.name.endsWith('.jsonl')) continue;
      const text = fs.readFileSync(abs, 'utf8');
      // Only the module paths of the provenance (fold-switch.js renameProvenance): a moved path in stdout or a written file is
      // data the plugin produced, and a change there must show.
      const next = fold.renameProvenance(text, moves);
      if (next !== text) { fs.writeFileSync(abs, next); n += 1; }
    }
  };
  walk(root);
  return [`renamed the recorded moves in ${n} route oracle recording(s)`];
}

// The strict run reads each ratchet baseline exactly as committed (fold-switch.js baselineOf), while the ratchets measure a moved
// module at its new path. The --lower commands cannot carry an entry across: they drop the old key as gone and refuse the new one
// as a new entry (an allowance only a person may add), so after every move strict mode failed on modules that merely moved.
// Integration therefore renames, BEFORE lowering, each baseline entry that names a recorded move's old path — an object key, or a
// string item of a list (the operation closures are lists of paths) — to the new path, when the old file is gone. A rename only:
//   - every value is kept as written (a count, a note, a nested list's other items), and a string value is never rewritten;
//   - an entry whose new key already exists with a DIFFERENT value refuses the whole step (nothing written): merging the two
//     would either drop a measure or grant one, and that is a person's decision. Equal values collapse into one, which only ever
//     removes an allowance;
//   - one exception to that refusal: an old path recorded by two units, the first a split recorded as a move that left a
//     binding at the old path (scripts/lib/build-writer/run.js -> engine/build/writer/run.js), the second a move of that
//     binding (-> scripts/host/build-writer/run.js). The records are read in file-name order, not in the order the units ran,
//     so the old key may resolve to the split's product, which the baseline already measures under its own key with another
//     value: two files measured at once, so the old one is not that one. Its key then goes to the old path's other recorded
//     destination, when exactly one is free;
//   - an object or list whose keys / items were in code-unit order (the order every --lower writes) is re-sorted after the
//     rename; any other keeps its order, the renamed entry in its own place;
//   - a file is rewritten only when something in it was renamed, with its own line endings, and only when it reads as its writer
//     writes it (JSON.stringify(value, null, 2) + '\n'); otherwise the rewrite would change bytes that were not renamed, so it
//     refuses. A second run finds nothing to rename (each recorded move maps to its final place) and writes nothing.
const BASELINES_REL = 'scripts/tests/architecture-baselines';
const inOrder = (list) => list.every((x, i) => i === 0 || list[i - 1] <= x);
const codeUnitSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function rekeyValue(value, moves, where, renamed, alternatives = new Map()) {
  if (Array.isArray(value)) {
    const strings = value.every((v) => typeof v === 'string');
    const out = [];
    // A list of paths is a set: an item renamed onto one already listed (or onto another renamed item) is the same entry, kept
    // once. Items that are not renamed stay exactly as they are, repeats included.
    const kept = new Set(value.filter((v) => typeof v === 'string' && fold.renameString(v, moves) === v));
    const added = new Set();
    for (const item of value) {
      if (typeof item !== 'string') { out.push(rekeyValue(item, moves, `${where}[]`, renamed, alternatives)); continue; }
      const next = fold.renameString(item, moves);
      if (next === item) { out.push(item); continue; }
      renamed.push(`${where}: ${item} -> ${next}`);
      if (kept.has(next) || added.has(next)) continue;
      added.add(next);
      out.push(next);
    }
    return strings && inOrder(value) ? out.sort(codeUnitSort) : out;
  }
  if (!value || typeof value !== 'object') return value;
  const keys = Object.keys(value);
  const targetOf = new Map(keys.map((k) => [k, fold.renameString(k, moves)]));
  for (const key of keys) {
    const next = targetOf.get(key);
    const others = alternatives.get(key) || [];
    if (next === key || !others.length) continue;
    const clash = keys.some((k) => k !== key && targetOf.get(k) === next && !util.isDeepStrictEqual(value[k], value[key]));
    if (!clash) continue;
    const taken = new Set(targetOf.values());
    const free = others.filter((o) => !taken.has(o));
    if (free.length === 1) targetOf.set(key, free[0]);
  }
  const out = new Map();
  for (const key of keys) {
    const next = targetOf.get(key);
    const inner = rekeyValue(value[key], moves, `${where} › ${next}`, renamed, alternatives);
    if (next !== key) renamed.push(`${where} › ${key} -> ${next}`);
    if (out.has(next)) {
      if (!util.isDeepStrictEqual(out.get(next), inner)) {
        throw new Error(`re-keying ${where} › ${key} -> ${next} refused: ${next} is already there with a different value (${JSON.stringify(out.get(next))} vs ${JSON.stringify(inner)}); merging them is a hand edit`);
      }
      continue;
    }
    out.set(next, inner);
  }
  const order = inOrder(keys) ? [...out.keys()].sort(codeUnitSort) : [...out.keys()];
  const result = {};
  for (const key of order) result[key] = out.get(key);
  return result;
}

// Old path (gone) -> every OTHER place a unit's record sends it, each followed through the moves to where it is now: the
// candidates rekeyValue may use when the resolved place is already measured under another value. Raw records, as
// fold-switch.js resolveMoves reads them (`{ "moves": [[from, to], …] }` in fold-moves/<unit>.json).
function otherDestinations(dir, recorded, moves) {
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    for (const [from, to] of JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).moves || []) {
      if (!moves.has(from)) continue;
      const place = recorded.get(to) || to;
      if (place === from || place === moves.get(from)) continue;
      const list = out.get(from) || [];
      if (!list.includes(place)) list.push(place);
      out.set(from, list);
    }
  }
  return out;
}

function rekeyBaselines(L, recorded = fold.readMoves(L.movesDir)) {
  const dir = path.join(L.pluginRoot, ...BASELINES_REL.split('/'));
  // Only a move whose old path is GONE renames anything. A split's product that moved on may leave a binding at its old path
  // (scripts/lib/build-writer/run.js after its body went to engine/build/writer/run.js): both files are still measured, each under
  // its own key, so an entry for the old path describes a file that is still there and is not this module's at a new place.
  const moves = new Map([...recorded].filter(([from]) => !fs.existsSync(absOf(L, from))));
  if (!moves.size || !fs.existsSync(dir)) return [];
  const alternatives = otherDestinations(L.movesDir, recorded, moves);
  const writes = [];
  const report = [];
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const abs = path.join(dir, name);
    const text = fs.readFileSync(abs, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const value = JSON.parse(text);
    const renamed = [];
    const next = rekeyValue(value, moves, name, renamed, alternatives);
    if (!renamed.length) continue;
    const written = (v) => `${JSON.stringify(v, null, 2)}\n`.replace(/\n/g, eol);
    if (written(value) !== text) throw new Error(`re-keying ${BASELINES_REL}/${name} refused: the file is not written as its --lower writes it, so a rewrite would change more than the renamed entries`);
    writes.push([abs, written(next)]);
    report.push(`re-keyed ${renamed.length} entr${renamed.length === 1 ? 'y' : 'ies'} of ${BASELINES_REL}/${name} through the recorded moves`, ...renamed.map((r) => `  ${r}`));
  }
  // Every file is planned before any is written, so a refusal in the last file leaves the first one as it was too.
  for (const [abs, text] of writes) fs.writeFileSync(abs, text);
  return report;
}

function integrate(L, { run = (args) => execFileSync(process.execPath, args, { cwd: L.pluginRoot, stdio: 'inherit', env: { ...process.env, [fold.STRICT_ENV]: '1' } }) } = {}) {
  // The baselines are re-keyed first: a refusal there then stops integration before anything at all is written.
  const rekeyed = rekeyBaselines(L);
  const report = [...repoint(L).report];
  report.push(...renameRecordings(L));
  report.push(...rekeyed);
  for (const args of INTEGRATE) {
    if (!fs.existsSync(path.join(L.pluginRoot, args[0]))) { report.push(`skipped ${args.join(' ')} (not in this tree)`); continue; }
    run(args);
    report.push(`ran ${args.join(' ')}`);
  }
  report.push(`now run the whole suite with ${fold.STRICT_ENV}=1; a module split in two still names its old path in a recorded frame: re-record those scenarios (node scripts/tests/record-route-oracle.js --only <name>)`);
  return { ok: true, report };
}

// --- proving a commit is a pure move -------------------------------------------------------------------------------------

// The unit records (fold-moves/<unit>.json, not the baseline) of one commit: unit -> { text, body }.
function recordsAt(git, rev, movesRel) {
  const out = new Map();
  const listed = git(['ls-tree', '-r', '--name-only', rev, '--', `${movesRel}/`]).split('\n').filter(Boolean);
  for (const file of listed) {
    const rest = file.slice(movesRel.length + 1);
    if (rest.includes('/') || !rest.endsWith('.json')) continue;
    const text = git(['show', `${rev}:${file}`]);
    let body = {};
    try { body = JSON.parse(text); } catch { /* a broken record replays as none, and its text shows as a hand edit */ }
    out.set(rest.slice(0, -'.json'.length), { text, body });
  }
  return out;
}

// The batch a unit's record says the commit moved: each [origin, place] of the record after the commit, from where the record
// before it had that origin (a second hop of the same unit starts at the first hop's place), and a pair the commit dropped
// moved back to its origin. In the record's own order, so the replayed record lists them as the tool appended them.
function batchOf(was, is) {
  const before = new Map(was);
  const after = new Map(is);
  const batch = [];
  for (const [origin, place] of is) { const at = before.get(origin) || origin; if (at !== place) batch.push([at, place]); }
  for (const [origin, place] of was) if (!after.has(origin) && place !== origin) batch.push([place, origin]);
  return batch;
}

/**
 * Whether commit `rev` is what this tool makes of the moves it records, and nothing else: a REPLAY, not a judgement of lines.
 * In a temporary worktree at the commit's first parent, every unit record the commit changed is turned back into its batch
 * (batchOf) and moved with this tool (--pcf on, so a COPY_SETS row and a pcf copy are replayed as the tool writes them; the
 * engine checks are not the question here, so they are forced). The replayed tree is then compared with the commit's tree:
 * identical is a pure move; every other difference is a hand edit, printed with its hunk (commit side +, replay side -), and
 * fails. The records and the baseline under fold-moves/ may differ only as the tool writes them, so they can never be allowed.
 * A commit made with an older version of the tool shows what the versions do differently as hand edits too: that is intended,
 * the reviewer then reads each one (or replays with the version that made it).
 * @param {{ allow?: string[] }} options repository-relative paths whose hand edits a reviewer accepts; printed as allowed
 */
function verifyMove(L, rev, { allow = [], git: run = (args, cwd = L.repoRoot) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }) } = {}) {
  const git = (args, cwd) => run(args, cwd);
  const commit = git(['rev-parse', '--verify', `${rev}^{commit}`]).trim();
  const parent = git(['rev-parse', '--verify', `${commit}^1`]).trim();
  const movesRel = posix(path.relative(L.repoRoot, L.movesDir));
  const pluginRel = posix(path.relative(L.repoRoot, L.pluginRoot));
  const before = recordsAt(git, parent, movesRel);
  const after = recordsAt(git, commit, movesRel);
  const units = [...new Set([...before.keys(), ...after.keys()])].sort().filter((u) => (before.get(u) || {}).text !== (after.get(u) || {}).text);
  const report = [`${rev} (${commit.slice(0, 12)}): replayed on its parent ${parent.slice(0, 12)}`];
  const findings = [];
  // The worktree goes inside the repository's own git directory: never a system temporary folder, and never a folder of the
  // tree being compared.
  const common = path.resolve(L.repoRoot, git(['rev-parse', '--git-common-dir']).trim());
  const work = path.join(common, 'fold-verify', `${process.pid}-${Date.now().toString(36)}`);
  let replayTree;
  git(['worktree', 'add', '--detach', '--force', work, parent]);
  try {
    const W = layout(path.join(work, ...pluginRel.split('/')));
    for (const unit of units) {
      const batch = batchOf(((before.get(unit) || {}).body || {}).moves || [], ((after.get(unit) || {}).body || {}).moves || []);
      if (!batch.length) { report.push(`${unit}: its record changed, but it records no move to replay`); continue; }
      report.push(`${unit}: ${batch.map(([a, b]) => `${a} -> ${b}`).join(', ')}`);
      const r = moveBatch(W, batch, { unit, pcf: true, force: true, git: true });
      if (!r.ok) findings.push(`${unit}: the tool refuses this batch at the parent:\n${r.report.map((l) => `    ${l}`).join('\n')}`);
    }
    git(['add', '-A'], work);
    replayTree = git(['write-tree'], work).trim();
  } finally {
    try { git(['worktree', 'remove', '--force', work]); } catch { /* removed below */ }
    fs.rmSync(work, { recursive: true, force: true });
    try { git(['worktree', 'prune']); } catch { /* a stale entry is pruned by the next run */ }
    const holder = path.dirname(work);
    if (fs.existsSync(holder) && !fs.readdirSync(holder).length) fs.rmdirSync(holder);
  }
  const allowed = new Set(allow.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')));
  const differ = git(['diff', '--no-renames', '--name-only', replayTree, commit]).split('\n').filter(Boolean);
  const accepted = [];
  for (const file of differ) {
    const hunk = git(['diff', '--no-renames', '--no-color', replayTree, commit, '--', file]).split('\n').filter((l) => !/^(?:diff --git|index |--- |\+\+\+ )/.test(l)).join('\n');
    if (allowed.has(file) && !file.startsWith(`${movesRel}/`)) { accepted.push(`allowed hand edit: ${file}\n${hunk}`); continue; }
    findings.push(`hand edit: ${file}${file.startsWith(`${movesRel}/`) ? ' (fold-moves/ differs only as the tool writes it: never allowed)' : ''}\n${hunk}`);
  }
  report.push(...accepted, ...findings);
  report.push(findings.length ? `NOT a pure move: ${findings.length} finding(s)` : `a pure move${accepted.length ? ` (with ${accepted.length} allowed hand edit(s))` : ''}`);
  return { ok: !findings.length, report };
}

// --- the command line --------------------------------------------------------------------------------------------------

function csvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// The rows of an inventory CSV for one unit: [path, first engine/….js path of the destination].
function pairsFromCsv(file, unit) {
  const [head, ...rows] = csvRows(fs.readFileSync(file, 'utf8'));
  const col = (name) => head.indexOf(name);
  const pairs = [];
  for (const r of rows) {
    if (r[col('unit')] !== unit) continue;
    const m = /^(engine\/[^\s,;]+?\.c?js)\b/.exec(r[col('destination')] || '');
    if (m && r[col('path')] !== m[1]) pairs.push([r[col('path')], m[1]]);
  }
  return pairs;
}

function main(argv, { pluginRoot = arch.PLUGIN_ROOT, out = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const L = layout(pluginRoot);
  const flags = new Set(argv.filter((a) => /^--(?:dry-run|pcf|force|repoint|integrate|check)$/.test(a)));
  const valueOf = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
  const positional = argv.filter((a, i) => !a.startsWith('--') && !['--unit', '--csv', '--verify-move', '--allow'].includes(argv[i - 1]));
  let result;
  if (argv.includes('--verify-move')) {
    const rev = valueOf('--verify-move');
    if (!rev) { out('--verify-move needs a commit (e.g. --verify-move HEAD)'); return 2; }
    const allowFile = valueOf('--allow');
    const allow = allowFile ? fs.readFileSync(allowFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
    result = verifyMove(L, rev, { allow });
  } else if (flags.has('--check')) {
    // file=dest (a note after the destination, as the inventory writes it, is dropped), a bare file (checked where it is),
    // or --csv <inventory> --unit <id> for a unit's whole batch.
    const items = positional.map((p) => { const [file, dest] = p.replace(/\\/g, '/').split('='); return { file, dest: dest && dest.trim().split(/\s+/)[0] }; });
    if (valueOf('--csv')) items.push(...pairsFromCsv(valueOf('--csv'), valueOf('--unit')).map(([file, dest]) => ({ file, dest })));
    // Every destination named in one check counts as planned, so modules that move together are checked together.
    const batch = new Map(items.filter((i) => i.dest).map((i) => [path.resolve(absOf(L, i.file)), path.resolve(absOf(L, i.dest))]));
    const checked = checkPlaced(L, items, plannedPlaces(L, batch));
    const report = [];
    for (const r of checked) {
      report.push(`${r.findings.length ? 'FAIL' : 'PASS'} ${r.file} -> ${r.dest}`);
      for (const f of r.findings) report.push(`  ${f.line ? `line ${f.line} ` : ''}${f.rule}: ${f.message}`);
    }
    result = { ok: checked.every((r) => !r.findings.length), report };
  } else if (flags.has('--repoint')) {
    result = repoint(L, { dryRun: flags.has('--dry-run') });
  } else if (flags.has('--integrate')) {
    result = integrate(L);
  } else {
    const unit = valueOf('--unit');
    if (!unit || !/^[A-Za-z0-9_-]+$/.test(unit)) { out('a move needs --unit <id> (the fold unit it belongs to, e.g. U05)'); return 2; }
    const csv = valueOf('--csv');
    const pairs = csv ? pairsFromCsv(csv, unit) : [];
    for (let i = 0; i + 1 < positional.length; i += 2) pairs.push([positional[i].replace(/\\/g, '/'), positional[i + 1].replace(/\\/g, '/')]);
    if (!pairs.length || (!csv && positional.length % 2)) { out('nothing to move: give <from> <to> pairs, or --csv <file> with rows for the unit'); return 2; }
    result = moveBatch(L, pairs, { unit, dryRun: flags.has('--dry-run'), pcf: flags.has('--pcf'), force: flags.has('--force') });
  }
  for (const line of result.report) out(line);
  return result.ok ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, moveBatch, repoint, integrate, rekeyBaselines, NEVER, checkPlaced, plannedPlaces, planRewrites, recordMoves, pairsFromCsv, layout, pathEdits, codeEdits, declaredBases, verifyMove, INTEGRATE, KEEP_BEGIN, KEEP_END, keptRegions, SORTED_JSON };
