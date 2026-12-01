'use strict'; // @test area=architecture layer=unit kind=behaviour
// The fold's move tool (helpers/move-module.js) on a fixture plugin: a move rewrites every reference it can and lists the rest,
// a move back leaves the tree as it was, the engine rules are checked before anything moves, --repoint follows another unit's
// moves, and --pcf moves the pcf copy with its COPY_SETS row. Also the rest of the fold switch (helpers/fold-switch.js): the
// moves record, a ratchet that improves passes while a worse one fails, and the route oracle's compare mode (foldProvenance).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const mover = require('./helpers/move-module.js');
const recorder = require('./helpers/route-oracle-recorder.js');
const fold = require('./helpers/fold-switch.js');
const arch = require('./helpers/architecture.js');

const FILES = {
  'plugins/model-apps/engine/support/s.js': 'module.exports = { s: 1 };\n',
  'plugins/model-apps/scripts/lib/a.js': "'use strict';\nconst { s } = require('../../engine/support/s.js');\nmodule.exports = { a: s };\n",
  'plugins/model-apps/scripts/lib/b.js': "const { a } = require('./a');\nconst other = require('./c.js');\nmodule.exports = { b: a, other };\n",
  'plugins/model-apps/scripts/lib/c.js': 'module.exports = 3;\n',
  'plugins/model-apps/scripts/lib/impure.js': "const fs = require('node:fs');\nmodule.exports = () => fs.readFileSync(process.argv[2]);\n",
  'plugins/model-apps/scripts/tests/a.test.js': [
    "const a = require('../lib/a.js');",
    "const joined = path.join(__dirname, '..', 'lib', 'a.js');",
    "const rooted = path.join(ROOT, 'scripts', 'lib', 'a.js');",
    "const helper = lib('lib', 'a.js');",
    "const json = 'scripts/lib/a.json';",
    '',
  ].join('\n'),
  'plugins/model-apps/docs/notes.md': 'See scripts/lib/a.js (lib/a.js), [a](../scripts/lib/a.js), plugins/model-apps/scripts/lib/a.js and plugins/pcf/scripts/lib/a.js; not telemetry/lib/a.js.\n',
  'evals/model-apps/eval.js': "const a = require('../../plugins/model-apps/scripts/lib/a.js');\n",
  'evals/model-apps/engine/recordings/route-oracle/build/r.jsonl': '{"by":[["scripts/lib/a.js","f"]]}\n',
  'plugins/model-apps/scripts/tests/architecture-baselines/x.json': '{"scripts/lib/a.js":1}\n',
};

function tree(files = FILES) {
  const root = makeTempDir('move-module-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return { root, L: mover.layout(path.join(root, 'plugins', 'model-apps')) };
}

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else out[path.relative(root, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(root);
  return out;
}

const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');

test('a move rewrites requires, joined segments and written paths, lists what it cannot rewrite, and a move back restores the tree', () => {
  const { root, L } = tree();
  const before = snapshot(root);
  const there = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99', git: false });
  assert.equal(there.ok, true, there.report.join('\n'));
  assert.match(read(root, 'plugins/model-apps/engine/support/a.js'), /require\('\.\/s\.js'\)/, 'the moved file\'s own require is recomputed');
  assert.match(read(root, 'plugins/model-apps/scripts/lib/b.js'), /require\('\.\.\/\.\.\/engine\/support\/a'\)/, 'an omitted .js stays omitted');
  const t = read(root, 'plugins/model-apps/scripts/tests/a.test.js');
  assert.match(t, /require\('\.\.\/\.\.\/engine\/support\/a\.js'\)/);
  assert.match(t, /path\.join\(__dirname, '\.\.', '\.\.', 'engine', 'support', 'a\.js'\)/);
  assert.match(t, /path\.join\(ROOT, 'engine', 'support', 'a\.js'\)/, 'a run that names the module whole from the root');
  assert.match(t, /lib\('lib', 'a\.js'\)/, 'a run naming part of it is not guessed at');
  assert.match(t, /'scripts\/lib\/a\.json'/, 'a longer path is not the moved one');
  assert.equal(read(root, 'plugins/model-apps/docs/notes.md'), 'See engine/support/a.js (support/a.js), [a](../engine/support/a.js), plugins/model-apps/engine/support/a.js and plugins/pcf/scripts/lib/a.js; not telemetry/lib/a.js.\n');
  assert.match(read(root, 'evals/model-apps/eval.js'), /require\('\.\.\/\.\.\/plugins\/model-apps\/engine\/support\/a\.js'\)/);
  assert.equal(read(root, 'evals/model-apps/engine/recordings/route-oracle/build/r.jsonl'), FILES['evals/model-apps/engine/recordings/route-oracle/build/r.jsonl'], 'a move never rewrites a recording');
  assert.equal(read(root, 'plugins/model-apps/scripts/tests/architecture-baselines/x.json'), FILES['plugins/model-apps/scripts/tests/architecture-baselines/x.json'], 'baselines are never rewritten');
  const left = there.residue.map((r) => `${r.file}:${r.line}`).sort();
  // telemetry/lib/a.js is another module, but the scan cannot tell; it lists the line for a person to read, and changes nothing.
  // plugins/pcf/scripts/lib/a.js in the notes is pcf's own path (followed by --pcf), not a reference left behind here.
  assert.deepEqual(left, ['scripts/tests/a.test.js:4']);
  assert.deepEqual(JSON.parse(read(root, 'plugins/model-apps/scripts/tests/fold-moves/U99.json')).moves, [['scripts/lib/a.js', 'engine/support/a.js']]);

  const back = mover.moveBatch(L, [['engine/support/a.js', 'scripts/lib/a.js']], { unit: 'U99', git: false });
  assert.equal(back.ok, true, back.report.join('\n'));
  // The line the tool could not rewrite were not changed either way, so the round trip is exact.
  const after = snapshot(root);
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), 'the round trip leaves no record and no file behind');
  for (const k of Object.keys(before)) assert.equal(after[k], before[k], k);
});

test('a move into a folder of the same name (lib/state/x -> engine/state/x) is not refused by its own rewritten paths', () => {
  const { root, L } = tree({
    'plugins/model-apps/scripts/lib/state/x.js': 'module.exports = 1;\n',
    'plugins/model-apps/scripts/lib/x.js': "// its logic is state/x.js\nmodule.exports = require('./state/x.js');\n",
  });
  const r = mover.moveBatch(L, [['scripts/lib/state/x.js', 'engine/state/x.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.match(read(root, 'plugins/model-apps/scripts/lib/x.js'), /require\('\.\.\/\.\.\/engine\/state\/x\.js'\)/);
});

test('a move into engine/ is held to the engine rules first, and --check gives the same verdict without moving', () => {
  const { root, L } = tree();
  const refused = mover.moveBatch(L, [['scripts/lib/impure.js', 'engine/support/impure.js']], { unit: 'U99', git: false });
  assert.equal(refused.ok, false);
  assert.match(refused.report.join('\n'), /node-builtin[\s\S]*process/);
  assert.ok(fs.existsSync(path.join(root, 'plugins', 'model-apps', 'scripts', 'lib', 'impure.js')), 'nothing moved');

  const lines = [];
  const code = mover.main(['--check', 'scripts/lib/a.js=engine/support/a.js', 'scripts/lib/impure.js=engine/support/impure.js', 'scripts/lib/b.js=engine/support/b.js'], { pluginRoot: L.pluginRoot, out: (s) => lines.push(s) });
  assert.equal(code, 1);
  const text = lines.join('\n');
  assert.match(text, /^PASS scripts\/lib\/a\.js -> engine\/support\/a\.js$/m);
  assert.match(text, /^FAIL scripts\/lib\/impure\.js/m);
  assert.match(text, /^FAIL scripts\/lib\/b\.js[\s\S]*'\.\/c\.js', outside engine\/.*not planned into engine/m, 'b may follow a (same check) but not c, which stays in the library');
  assert.doesNotMatch(text, /'\.\/a'/, 'a, checked in the same batch, counts as planned into engine/');
});

test('the tier rule is checked both ways at the planned places', () => {
  const { L } = tree({
    ...FILES,
    'plugins/model-apps/engine/features/tables/t.js': "require('../forms/f.js');\n",
    'plugins/model-apps/engine/features/forms/f.js': '',
    'plugins/model-apps/scripts/lib/up.js': "require('../../engine/features/forms/f.js');\n",
  });
  const [r] = mover.checkPlaced(L, [{ file: 'scripts/lib/up.js', dest: 'engine/support/up.js' }], mover.plannedPlaces(L));
  assert.match(r.findings.map((f) => f.message).join('\n'), /engine\/support\/up\.js \(support\) would require engine\/features\/forms\/f\.js/);
});

test('--repoint rewrites what still names another unit\'s moved module, and a pcf-copied module moves only with --pcf', () => {
  const { root, L } = tree({
    ...FILES,
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n      ['scripts/lib/c.js', 'scripts/lib/c.js'],\n    ].map(([source, copy]) => ({ source, copy })),\n  },\n];\n",
    'plugins/pcf/scripts/lib/c.js': 'module.exports = 3;\n',
  });
  // Another unit moved a.js (its branch merged): the file and the record arrive, the references here are stale.
  fs.mkdirSync(path.join(root, 'plugins', 'model-apps', 'engine', 'state'), { recursive: true });
  fs.renameSync(path.join(root, 'plugins', 'model-apps', 'scripts', 'lib', 'a.js'), path.join(root, 'plugins', 'model-apps', 'engine', 'state', 'a.js'));
  fs.mkdirSync(L.movesDir, { recursive: true });
  fs.writeFileSync(path.join(L.movesDir, 'U42.json'), JSON.stringify({ moves: [['scripts/lib/a.js', 'engine/state/a.js']] }));
  const r = mover.repoint(L);
  assert.equal(r.ok, true);
  assert.match(read(root, 'plugins/model-apps/scripts/lib/b.js'), /require\('\.\.\/\.\.\/engine\/state\/a'\)/);
  assert.match(read(root, 'plugins/model-apps/docs/notes.md'), /See engine\/state\/a\.js/);
  assert.ok(!fs.existsSync(path.join(root, 'plugins', 'model-apps', 'scripts', 'lib', 'a.js')), 'the shim the relative pass reads through is gone');
  const ran = [];
  mover.integrate(L, { run: (args) => ran.push(args[0]) });
  assert.equal(read(root, 'evals/model-apps/engine/recordings/route-oracle/build/r.jsonl'), '{"by":[["engine/state/a.js","f"]]}\n', 'integration writes the moves into the recordings');
  assert.deepEqual(ran, [], 'the generators are not in the fixture, so none is run');

  const refused = mover.moveBatch(L, [['scripts/lib/c.js', 'engine/support/c.js']], { unit: 'U99', git: false });
  assert.equal(refused.ok, false);
  assert.match(refused.report.join('\n'), /copied into plugins\/pcf: move with --pcf/);
  const moved = mover.moveBatch(L, [['scripts/lib/c.js', 'engine/support/c.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(moved.ok, true, moved.report.join('\n'));
  assert.match(read(root, 'scripts/validate-plugin-copies.js'), /\['engine\/support\/c\.js', 'engine\/support\/c\.js'\]/);
  assert.equal(read(root, 'plugins/pcf/engine/support/c.js'), read(root, 'plugins/model-apps/engine/support/c.js'));
  assert.ok(!fs.existsSync(path.join(root, 'plugins', 'pcf', 'scripts', 'lib', 'c.js')));
});

test('the route oracle\'s fold compare mode reads a module path in a stack frame as <module>, and nothing else', () => {
  const before = '{"h":1}\n{"ev":"reach","at":"sdk.x","by":[["scripts/lib/a.js","f"],["scripts/lib/b.js","f"],["scripts/build-model-app.js","main"]]}\n{"ev":"send","path":"scripts/lib/a.js"}';
  const after = '{"h":1}\n{"ev":"reach","at":"sdk.x","by":[["engine/state/a.js","f"],["scripts/build-model-app.js","main"]]}\n{"ev":"send","path":"scripts/lib/a.js"}';
  assert.equal(recorder.foldProvenance(before), recorder.foldProvenance(after), 'a move (and the repeat it collapses) is not a change');
  assert.notEqual(recorder.foldProvenance(before.replace('"f"]', '"g"]')), recorder.foldProvenance(after), 'a function name is still compared');
  assert.notEqual(recorder.foldProvenance(after.replace('"path":"scripts/lib/a.js"', '"path":"engine/state/a.js"')), recorder.foldProvenance(after), 'a path outside a frame is still compared');
});

test('the moves record: two units moving one module resolve to its last place, a move back is no move, and a rename runs once', () => {
  const dir = makeTempDir('fold-moves-');
  fs.writeFileSync(path.join(dir, 'U01.json'), JSON.stringify({ moves: [['scripts/lib/a.js', 'engine/state/a.js'], ['scripts/lib/b.js', 'engine/data/b.js']] }));
  fs.writeFileSync(path.join(dir, 'U02.json'), JSON.stringify({ moves: [['engine/state/a.js', 'engine/data/a.js'], ['engine/data/b.js', 'scripts/lib/b.js']] }));
  const moves = fold.readMoves(dir);
  assert.equal(moves.get('scripts/lib/a.js'), 'engine/data/a.js');
  assert.equal(moves.has('scripts/lib/b.js'), false);
  assert.equal(fold.renameString('scripts/lib/a.js; engine/state/a.js; scripts/lib/a.json', moves), 'engine/data/a.js; engine/data/a.js; scripts/lib/a.json');
});

test('under the fold switch a ratchet that improves passes unrecorded, and one that gets worse still fails', () => {
  const dir = makeTempDir('fold-baselines-');
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'architecture-baselines', 'size-budget.json'), 'utf8'));
  const [file, lines] = Object.entries(base.groups.linesOverBudget)[0];
  const write = (n) => fs.writeFileSync(path.join(dir, 'size-budget.json'), JSON.stringify({ ...base, groups: { ...base.groups, linesOverBudget: { ...base.groups.linesOverBudget, [file]: n } } }));
  write(lines + 500);
  assert.match(arch.ratchetFailure('size-budget', { baselineDir: dir }), /improved/);
  assert.equal(arch.ratchetFailure('size-budget', { baselineDir: dir, relaxed: true }), null);
  write(lines - 500);
  assert.match(arch.ratchetFailure('size-budget', { baselineDir: dir, relaxed: true }), /got worse/);
  assert.equal(fold.relaxed({ [fold.STRICT_ENV]: '1' }), false, 'the strict env turns the relaxation off');
});
