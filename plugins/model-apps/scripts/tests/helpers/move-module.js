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
//                      repoint, regenerate the generated files, fold the moves into the ratchet baselines (--lower)
//
// Every move is recorded in scripts/tests/fold-moves/<unit>.json ({ "moves": [[from, to], …] }), one file per unit, so the
// records of two units never conflict. The ratchets read their baselines through those records (fold-switch.js), which is
// why a unit never edits a baseline. A module moved back where it came from drops its record.
//
// What is rewritten, in the plugin (scripts, engine, hooks, skills, agents, review-agents, references, docs, its root files)
// and in evals/model-apps:
//   - a relative path in a string ('./x.js', '../lib/x', require.resolve, path.join(__dirname, '../lib/x.js')) that loads a
//     moved file, or any relative path in a moved file, recomputed from the new places (an omitted '.js' stays omitted);
//   - a run of joined segments: path.join(__dirname, '..', 'lib', 'x.js'), or ('scripts', 'lib', 'x.js') from the root;
//   - a plugin-relative path anywhere in the text (comments, Markdown, JSON): scripts/lib/x.js, ../scripts/lib/x.js,
//     plugins/model-apps/scripts/lib/x.js, with / or \ separators;
//   - the short form prose uses, 'lib/x.js' for scripts/lib/x.js and 'support/x.js' for engine/support/x.js, into the new
//     short form (or the full path where the new place has none), so a move and its move back leave the text as it was.
// Never touched: the ratchet baselines, the generated documents, the recordings, the vendored bundles, fold-moves/ (each is
// regenerated or re-recorded at integration). A form the tool cannot rewrite (a dynamic require, a path built from a
// variable and a segment) is listed in the report with its file and line; in product code it stops the move (--force goes
// on), in tests, docs and evaluations it does not.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
  // The tool's own source and test name example paths.
  'scripts/tests/helpers/move-module.js',
  'scripts/tests/move-module.test.js',
];
const NEVER_EVALS = ['engine/recordings/'];
// Code that runs as the product: a reference the tool cannot rewrite here would break the plugin, so it stops the move.
const PRODUCT = /^(?:scripts\/(?!tests\/)[^/]+\.c?js$|scripts\/(?:lib|host)\/|engine\/(?!tests\/)|hooks\/)/;

const posix = (p) => p.split(path.sep).join('/');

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
    return NEVER_EVALS.some((p) => rel.startsWith(p));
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

// Relative specs and joined runs, from the tokens of a JavaScript file. Returns [start, end, replacement] edits.
function codeEdits(text, oldAbs, newAbs, moves, rooted = new Map()) {
  const edits = [];
  let tokens;
  try { tokens = arch.tokenize(text); } catch { return edits; }
  const oldDir = path.dirname(oldAbs);
  const newDir = path.dirname(newAbs);
  const fileMoved = oldAbs !== newAbs;
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type !== 'string' || t.start === undefined) continue;
    // A run of string segments joined by commas, as path.join(…) takes them.
    let m = k;
    while (tokens[m + 1] && tokens[m + 1].value === ',' && tokens[m + 2] && tokens[m + 2].type === 'string' && tokens[m + 2].start !== undefined) m += 2;
    const run = [];
    for (let x = k; x <= m; x += 2) run.push(tokens[x]);
    const segs = run.map((r) => r.value);
    const prev = tokens[k - 1];
    const afterDirname = prev && prev.value === ',' && tokens[k - 2] && tokens[k - 2].type === 'name' && tokens[k - 2].value === '__dirname';
    if (run.length > 1 && !(prev && prev.value === ',' && tokens[k - 2] && tokens[k - 2].type === 'string')) {
      if (afterDirname && segs.every((s) => !/[\\]/.test(s))) {
        const hit = resolveSpec(oldDir, segs.join('/'));
        if (hit && (fileMoved || moves.has(hit.target))) {
          const spec = relativeSpec(newDir, placeOf(moves, hit.target), hit.strip).replace(/^\.\//, '');
          const q = t.quote;
          const next = spec.split('/').map((s) => `${q}${s}${q}`).join(', ');
          const now = text.slice(t.start, run[run.length - 1].end);
          if (next !== now) edits.push([t.start, run[run.length - 1].end, next]);
        }
        k = m;
        continue;
      }
      // A run from the plugin root, e.g. path.join(PLUGIN_ROOT, 'scripts', 'lib', 'x.js'): rewritten when it names a moved
      // module whole. A run that names only part of one ('lib', 'x.js') is not guessed at; the residue scan lists it.
      const whole = rooted.get(segs.join('/'));
      if (whole && segs.every((s) => !/[\\/]/.test(s))) {
        const q = t.quote;
        edits.push([t.start, run[run.length - 1].end, whole.split('/').map((s) => `${q}${s}${q}`).join(', ')]);
      }
      k = m;
      continue;
    }
    if (run.length === 1 && /^\.\.?\//.test(t.value) && !/\\/.test(t.value)) {
      const hit = resolveSpec(oldDir, t.value);
      if (hit && (fileMoved || moves.has(hit.target))) {
        const spec = relativeSpec(newDir, placeOf(moves, hit.target), hit.strip);
        if (spec !== t.value) edits.push([t.start, t.end, `${t.quote}${spec}${t.quote}`]);
      }
    }
  }
  return edits;
}

// A plugin-relative path written in the text, bounded so 'scripts/lib/a.js' is not part of 'scripts/lib/a.json' or of
// plugins/pcf/scripts/lib/a.js (pcf's own copy). Before it: a non-path character, or a '/' that follows 'model-apps', '.'
// or '..' (plugins/model-apps/scripts/…, ./scripts/…, ../scripts/…).
function pathEdits(text, pairs, { short = false, plugin = 'model-apps' } = {}) {
  const lead = new RegExp(`(?:^|[^A-Za-z0-9_-])(?:${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|\\.\\.?)$`);
  const edits = [];
  for (const [from, to] of pairs) {
    for (const sep of ['/', '\\\\', '\\']) {
      const a = from.split('/').join(sep);
      const b = to.split('/').join(sep);
      let at = text.indexOf(a);
      while (at !== -1) {
        const before = at === 0 ? '' : text[at - 1];
        const after = text.slice(at + a.length, at + a.length + 2);
        const okAfter = !after || !/^[A-Za-z0-9_\\/-]/.test(after) && !/^\.[A-Za-z0-9]/.test(after);
        let okBefore = !before || !/[A-Za-z0-9_.\\/-]/.test(before);
        if (!okBefore && !short && (before === '/' || before === '\\')) {
          okBefore = lead.test(text.slice(Math.max(0, at - plugin.length - 2), at - 1));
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

// What the tool cannot rewrite: the old folder and the module's name side by side in a form left after the rewrite, e.g.
// lib('lib', 'x.js'), path.join(LIB, 'x.js') next to a 'lib', `${root}/lib/x.js`, or a require of a computed path.
function residue(text, rel, pairs, moved = new Map(), plugin = 'model-apps') {
  const found = [];
  // A path into another plugin (a CI filter naming plugins/pcf/scripts/lib/x.js) is that plugin's reference, not this one's.
  const foreign = new RegExp(`plugins/(?!${plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/)[A-Za-z0-9_-]+/[^\\s'"\`]*`, 'g');
  const lines = text.split('\n').map((line) => line.replace(foreign, ''));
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
    const dest = (moved.get(from) || '').split('/');
    const there = dest.length > 1 ? new RegExp(`(?:^|[^A-Za-z0-9_-])${esc(dest[dest.length - 2])}(?:['"]\\s*,\\s*['"]|[/\\\\]{1,2})${esc(base)}`) : null;
    lines.forEach((line, i) => {
      if (adjacent.test(line)) found.push({ file: rel, line: i + 1, module: from, text: line.trim().slice(0, 160) });
      else if (/\brequire\s*\(\s*[^'"`\s)]/.test(line) && named.test(line) && !(there && there.test(line))) found.push({ file: rel, line: i + 1, module: from, text: line.trim().slice(0, 160), dynamic: true });
    });
  }
  return found;
}

/**
 * The rewrites a batch of moves makes, without writing anything.
 * @param {Map<string,string>} moves absolute old path -> absolute new path
 * @returns {{ files: { abs: string, to: string, before: string, after: string }[], residue: object[] }}
 */
function planRewrites(L, moves) {
  const files = [];
  const left = [];
  const pairs = [];
  for (const [a, b] of moves) {
    pairs.push([relOf(L, a), relOf(L, b)]);
    // A file outside the plugin (none today) has no plugin-relative path to rewrite.
  }
  const textPairs = pairs.filter(([a]) => !a.startsWith('..'));
  const rooted = new Map(textPairs);
  // Comments and docs name modules in a short form: 'lib/stages.js' for scripts/lib/stages.js, 'support/refusal.js' for
  // engine/support/refusal.js. A short form becomes the new place's short form, so a move back restores the text exactly. The
  // short match is strict, never after a '/' (scripts/lib/…, plugins/pcf/scripts/lib/…, ../support/… are a longer path, which
  // the full pair or the relative-spec pass handles, or which is not this plugin's).
  const shortPairs = textPairs.filter(([a]) => shortOf(a)).map(([a, b]) => [shortOf(a), shortOf(b) || b]);
  for (const abs of scanFiles(L)) {
    const before = fs.readFileSync(abs, 'utf8');
    const to = placeOf(moves, abs);
    const edits = /\.(?:c?js|mjs|ts)$/.test(abs) ? codeEdits(before, path.resolve(abs), to, moves, rooted) : [];
    const textEdits = [...pathEdits(before, textPairs, { plugin: L.plugin }), ...pathEdits(before, shortPairs, { short: true, plugin: L.plugin })];
    const after = edits.length || textEdits.length ? applyEdits(before, [...edits, ...textEdits]) : before;
    const rel = abs.startsWith(L.pluginRoot + path.sep) ? relOf(L, abs) : posix(path.relative(L.repoRoot, abs));
    const stale = textPairs.length ? residue(after, rel, textPairs, new Map(textPairs), L.plugin) : [];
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
      inEngine: (t) => { const r = path.relative(engineRoot, where(t)); return !r.startsWith('..') && !path.isAbsolute(r); },
      sdk,
    }).map((f) => ({ line: f.line, rule: f.rule, message: f.message })));
    // The tier rule, both ways: what the module requires, and what requires it, at their planned places.
    const unit = arch.engineUnitOf(destKey);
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

function moveFile(L, from, to, git) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // git mv keeps the history with the file; a fixture tree outside a repository is renamed directly.
  if (git) execFileSync('git', ['mv', from, to], { cwd: L.pluginRoot, stdio: 'ignore' });
  else fs.renameSync(from, to);
}

// The unit's record: a move of a path this unit already moved replaces that record (Z->X then X->Y is Z->Y), and a move
// back where it started drops it, so a round trip leaves the file as it was. `key` is 'moves' (model-apps paths) or 'pcf'
// (the pcf copies that moved with them, pcf-relative), so --repoint can follow both plugins.
function recordMoves(L, unit, pairs, key = 'moves') {
  const file = path.join(L.movesDir, `${unit}.json`);
  const record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const moves = record[key] || [];
  for (const [from, to] of pairs) {
    const prior = moves.findIndex(([, b]) => b === from);
    if (prior === -1) { moves.push([from, to]); continue; }
    if (moves[prior][0] === to) moves.splice(prior, 1);
    else moves[prior] = [moves[prior][0], to];
  }
  if (moves.length) record[key] = moves; else delete record[key];
  if (!Object.keys(record).some((k) => record[k].length)) { if (fs.existsSync(file)) fs.rmSync(file); return null; }
  fs.mkdirSync(L.movesDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ moves: record.moves || [], ...(record.pcf ? { pcf: record.pcf } : {}) }, null, 2)}\n`);
  return file;
}

// The pcf copy pairs ([model-apps source, pcf copy], repository-relative inside each plugin) from COPY_SETS.
function copyPairs(L) {
  if (!fs.existsSync(L.copiesFile)) return [];
  const text = fs.readFileSync(L.copiesFile, 'utf8');
  const start = text.indexOf("name: 'pcf-from-model-apps'");
  if (start === -1) return [];
  const end = text.indexOf('].map(', start);
  const block = text.slice(start, end === -1 ? undefined : end);
  // Each row reads: ['scripts/lib/output-redaction.js', 'scripts/lib/output-redaction.js'],
  return [...block.matchAll(/\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]/g)].map((m) => [m[1], m[2]]);
}

function pcfPlan(L, pairs) {
  const copies = copyPairs(L);
  const plan = [];
  for (const [from, to] of pairs) {
    const row = copies.find(([source]) => source === from);
    if (!row) continue;
    // A copy kept at the source's own path moves with it; a copy kept elsewhere stays, and only its source column changes.
    plan.push({ from, to, copy: row[1], copyTo: row[1] === from ? to : row[1] });
  }
  return plan;
}

// The pcf side of a batch, in the same change: the copies kept at their source's path move with it, pcf's own references to
// them are rewritten as the model-apps ones were (pcf's plugin and evals/pcf), COPY_SETS names the new paths, and every copy
// whose source the batch moved or rewrote takes the source's new bytes (the copies are verbatim: validate-plugin-copies.js).
// Returns the pcf references the tool could not rewrite.
function applyPcf(L, plan, touched, git, pcfMoved = []) {
  let text = fs.readFileSync(L.copiesFile, 'utf8');
  const P = layout(L.pcfRoot);
  const pcfMoves = new Map();
  for (const p of plan) {
    text = text.replace(`['${p.from}', '${p.copy}']`, `['${p.to}', '${p.copyTo}']`);
    const copyAbs = path.resolve(absOf(P, p.copy));
    const copyToAbs = path.resolve(absOf(P, p.copyTo));
    if (copyAbs !== copyToAbs && fs.existsSync(copyAbs)) pcfMoves.set(copyAbs, copyToAbs);
  }
  const { files, residue: left } = pcfMoves.size ? planRewrites(P, pcfMoves) : { files: [], residue: [] };
  for (const [a, b] of pcfMoves) moveFile(P, a, b, git);
  pcfMoved.push(...[...pcfMoves].map(([a, b]) => [relOf(P, a), relOf(P, b)]));
  for (const f of files) if (f.after !== f.before) fs.writeFileSync(f.to, f.after);
  fs.writeFileSync(L.copiesFile, text);
  const rows = copyPairs(L);
  for (const source of touched) {
    for (const [s, copy] of rows) if (s === source) fs.copyFileSync(absOf(L, s), absOf(P, copy));
  }
  return left.map((r) => ({ ...r, file: `plugins/pcf/${r.file}` }));
}

/**
 * Moves a batch. `pairs` are plugin-relative [from, to].
 * @returns {{ ok: boolean, report: string[], residue: object[], rewritten: string[] }}
 */
function moveBatch(L, pairs, { unit, dryRun = false, pcf = false, force = false, git = inGit(L), record = true } = {}) {
  const report = [];
  const problems = [];
  const moves = new Map();
  for (const [from, to] of pairs) {
    const a = path.resolve(absOf(L, from));
    const b = path.resolve(absOf(L, to));
    if (!isFile(a)) problems.push(`${from} does not exist`);
    else if (fs.existsSync(b)) problems.push(`${to} exists already`);
    else if (path.relative(L.pluginRoot, b).startsWith('..')) problems.push(`${to} is outside the plugin`);
    else if (/^scripts\/vendor\//.test(from) || /^scripts\/vendor\//.test(to)) problems.push(`${from}: the vendored bundles do not move`);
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
  if (problems.length && !dryRun) return { ok: false, report: [...problems.map((p) => `refused: ${p}`), ...report], residue: [], rewritten: [] };
  const { files, residue: left } = planRewrites(L, moves);
  // A COPY_SETS source the batch moves or rewrites (a module it requires moved) has a pcf copy that must follow in this change.
  const touchedCopies = files.filter((f) => copySources.has(relOf(L, f.abs)) && (f.after !== f.before || f.to !== path.resolve(f.abs))).map((f) => relOf(L, f.to));
  const unmoved = touchedCopies.filter((s) => !copied.some((c) => c.to === s));
  if (unmoved.length && !pcf) {
    const why = `${unmoved.join(', ')}: copied into plugins/pcf and rewritten by this move: move with --pcf, so the copy follows in the same change`;
    if (!dryRun) return { ok: false, report: [`refused: ${why}`], residue: left, rewritten: [] };
    problems.push(why);
  }
  const productLeft = left.filter((r) => r.product);
  if (productLeft.length && !force && !dryRun) {
    return { ok: false, report: [...productLeft.map((r) => `refused: product code keeps a reference the tool cannot rewrite: ${r.file}:${r.line} (${r.module}): ${r.text}`)], residue: left, rewritten: [] };
  }
  const rewritten = files.filter((f) => f.after !== f.before).map((f) => posix(path.relative(L.repoRoot, f.to)));
  report.push(...problems.map((p) => `would refuse: ${p}`));
  for (const [from, to] of pairs) report.push(`${dryRun ? 'would move' : 'moved'} ${from} -> ${to}`);
  report.push(`${dryRun ? 'would rewrite' : 'rewrote'} ${rewritten.length} file(s)`);
  for (const r of left) report.push(`not rewritten${r.product ? ' (product)' : ''}: ${r.file}:${r.line} (${r.module}${r.dynamic ? ', dynamic require' : ''}): ${r.text}`);
  if (dryRun) return { ok: !problems.length && (force || !productLeft.length), report, residue: left, rewritten };
  for (const [a, b] of moves) moveFile(L, a, b, git);
  for (const f of files) if (f.after !== f.before) fs.writeFileSync(f.to, f.after);
  let file = record && unit ? recordMoves(L, unit, pairs) : null;
  if (touchedCopies.length) {
    const pcfMoved = [];
    const pcfLeft = applyPcf(L, copied, touchedCopies, git, pcfMoved);
    if (record && unit && pcfMoved.length) file = recordMoves(L, unit, pcfMoved, 'pcf');
    report.push(`pcf: ${copied.length} copy(ies) moved with COPY_SETS, ${touchedCopies.length} refreshed from their source`);
    for (const r of pcfLeft) report.push(`not rewritten (pcf): ${r.file}:${r.line} (${r.module}): ${r.text}`);
  }
  if (record && unit) report.push(file ? `recorded in ${posix(path.relative(L.pluginRoot, file))}` : `the round trip left no record for ${unit}`);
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

// The pcf copies every unit moved (the 'pcf' key of each record), in record order.
function pcfMoves(L) {
  if (!fs.existsSync(L.movesDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(L.movesDir).filter((n) => n.endsWith('.json')).sort()) {
    out.push(...(JSON.parse(fs.readFileSync(path.join(L.movesDir, name), 'utf8')).pcf || []));
  }
  return out;
}

function repointIn(L, recorded, dryRun, label = '') {
  const moves = new Map();
  for (const [a, b] of recorded) if (!isFile(absOf(L, a)) && isFile(absOf(L, b))) moves.set(path.resolve(absOf(L, a)), path.resolve(absOf(L, b)));
  const tag = label ? ` (${label})` : '';
  if (!moves.size) return { ok: true, report: [`nothing to repoint${tag}`], residue: [], rewritten: [] };
  // A relative require of the OLD path no longer resolves (the file is gone), so the relative pass works from a view in
  // which the old path still answers: resolveSpec sees the moved file at its old name through this shim.
  const shim = [];
  for (const [a, b] of moves) { fs.mkdirSync(path.dirname(a), { recursive: true }); fs.copyFileSync(b, a); shim.push(a); }
  let plan;
  try {
    // The moved files themselves are already rewritten at their new place: hold them still.
    plan = planRewrites(L, moves);
  } finally {
    for (const a of shim) fs.rmSync(a);
    for (const a of shim) { let d = path.dirname(a); while (d.startsWith(L.pluginRoot) && d !== L.pluginRoot && fs.readdirSync(d).length === 0) { fs.rmdirSync(d); d = path.dirname(d); } }
  }
  const files = plan.files.filter((f) => !shim.includes(path.resolve(f.abs)));
  const report = [];
  const rewritten = [];
  for (const f of files) {
    if (f.after === f.before) continue;
    // A file that is not moved keeps its place; only its text is rewritten.
    if (!dryRun) fs.writeFileSync(f.abs, f.after);
    rewritten.push(posix(path.relative(L.repoRoot, f.abs)));
  }
  report.push(`${dryRun ? 'would repoint' : 'repointed'} ${rewritten.length} file(s) over ${moves.size} recorded move(s)${tag}`);
  for (const r of plan.residue) report.push(`not rewritten${tag}${r.product ? ' (product)' : ''}: ${r.file}:${r.line} (${r.module}): ${r.text}`);
  return { ok: true, report, residue: plan.residue, rewritten };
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

// The route oracle's recordings name modules in their reach witness and their stack frames. A recorded move is the same rename a
// fresh recording would make, so integration writes it into the recordings; nothing else in them changes, the source sha included.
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
      const next = fold.renameString(text, moves);
      if (next !== text) { fs.writeFileSync(abs, next); n += 1; }
    }
  };
  walk(root);
  return [`renamed the recorded moves in ${n} route oracle recording(s)`];
}

function integrate(L, { run = (args) => execFileSync(process.execPath, args, { cwd: L.pluginRoot, stdio: 'inherit', env: { ...process.env, [fold.STRICT_ENV]: '1' } }) } = {}) {
  const report = [...repoint(L).report];
  report.push(...renameRecordings(L));
  for (const args of INTEGRATE) {
    if (!fs.existsSync(path.join(L.pluginRoot, args[0]))) { report.push(`skipped ${args.join(' ')} (not in this tree)`); continue; }
    run(args);
    report.push(`ran ${args.join(' ')}`);
  }
  report.push(`now run the whole suite with ${fold.STRICT_ENV}=1; a module split in two still names its old path in a recorded frame: re-record those scenarios (node scripts/tests/record-route-oracle.js --only <name>)`);
  return { ok: true, report };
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
  const positional = argv.filter((a, i) => !a.startsWith('--') && !['--unit', '--csv'].includes(argv[i - 1]));
  let result;
  if (flags.has('--check')) {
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

module.exports = { main, moveBatch, repoint, integrate, checkPlaced, plannedPlaces, planRewrites, recordMoves, pairsFromCsv, layout, pathEdits, codeEdits, INTEGRATE };
