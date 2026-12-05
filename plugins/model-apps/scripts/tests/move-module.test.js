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
  'plugins/model-apps/scripts/tests/architecture-baselines/x.json': '{\n  "scripts/lib/a.js": 1\n}\n',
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
  assert.match(t, /path\.join\(ROOT, 'scripts', 'lib', 'a\.js'\)/, 'a join on a constant the tool could not resolve is not guessed at');
  assert.match(t, /lib\('lib', 'a\.js'\)/, 'a run naming part of it is not guessed at');
  assert.match(t, /'scripts\/lib\/a\.json'/, 'a longer path is not the moved one');
  assert.equal(read(root, 'plugins/model-apps/docs/notes.md'), 'See engine/support/a.js (support/a.js), [a](../engine/support/a.js), plugins/model-apps/engine/support/a.js and plugins/pcf/scripts/lib/a.js; not telemetry/lib/a.js.\n');
  assert.match(read(root, 'evals/model-apps/eval.js'), /require\('\.\.\/\.\.\/plugins\/model-apps\/engine\/support\/a\.js'\)/);
  assert.equal(read(root, 'evals/model-apps/engine/recordings/route-oracle/build/r.jsonl'), FILES['evals/model-apps/engine/recordings/route-oracle/build/r.jsonl'], 'a move never rewrites a recording');
  assert.equal(read(root, 'plugins/model-apps/scripts/tests/architecture-baselines/x.json'), FILES['plugins/model-apps/scripts/tests/architecture-baselines/x.json'], 'baselines are never rewritten');
  const left = there.residue.map((r) => `${r.file}:${r.line}`).sort();
  // telemetry/lib/a.js is another module, but the scan cannot tell; it lists the line for a person to read, and changes nothing.
  // plugins/pcf/scripts/lib/a.js in the notes is pcf's own path (followed by --pcf), not a reference left behind here.
  assert.deepEqual(left, ['scripts/tests/a.test.js:3', 'scripts/tests/a.test.js:4']);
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
  assert.equal(read(root, 'plugins/model-apps/scripts/tests/architecture-baselines/x.json'), '{\n  "engine/state/a.js": 1\n}\n', 'integration re-keys the baselines through the moves');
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

// --- integration re-keys the ratchet baselines through the recorded moves -------------------------------------------------

const BASE = 'plugins/model-apps/scripts/tests/architecture-baselines/';
const REKEY_MOVES = { 'plugins/model-apps/scripts/tests/fold-moves/U42.json': JSON.stringify({ moves: [['scripts/lib/a.js', 'scripts/host/a.js'], ['scripts/lib/b.js', 'engine/x/b.js'], ['scripts/lib/k.js', 'engine/x/k.js']] }) };
const json = (lines) => `${lines.join('\n')}\n`;

test('integration re-keys a moved baseline entry (a key, a list item) to its new path, keeps every value, re-sorts as the file had it, and a second run is a no-op', () => {
  const presence = json([
    '{',
    '  "notes": {',
    '    "scripts/lib/a.js": "kept as written: scripts/lib/a.js",',
    '    "scripts/lib/z.js": "z"',
    '  },',
    '  "groups": {',
    '    "uses": {',
    '      "scripts/lib/a.js <- scripts/lib/c.js :: f": 1,',
    '      "scripts/lib/b.js": 4,',
    '      "scripts/lib/c.js": 2',
    '    },',
    '    "same": {',
    '      "scripts/host/a.js": 1,',
    '      "scripts/lib/a.js": 1',
    '    }',
    '  },',
    '  "order": {',
    '    "z": 1,',
    '    "scripts/lib/a.js": 2,',
    '    "b": 3',
    '  }',
    '}',
  ]);
  const closure = json(['{', '  "executed": [', '    "scripts/host/x.js",', '    "scripts/lib/a.js",', '    "scripts/lib/c.js"', '  ],', '  "constants": [', '    "scripts/host/a.js",', '    "scripts/lib/a.js"', '  ]', '}']).replace(/\n/g, '\r\n');
  // A file with nothing to rename is never rewritten, even one not written as --lower writes it.
  const untouched = '{"scripts/lib/c.js":1}\n';
  // A move whose old file is still there (a split's binding left behind) renames nothing: both files are measured, each under its key.
  const kept = json(['{', '  "engine/x/k.js": 0,', '  "scripts/lib/k.js": 5', '}']);
  const { root, L } = tree({ ...REKEY_MOVES, [`${BASE}presence.json`]: presence, [`${BASE}closure.json`]: closure, [`${BASE}untouched.json`]: untouched, [`${BASE}kept.json`]: kept, 'plugins/model-apps/scripts/lib/k.js': 'module.exports = {};\n' });

  const report = mover.rekeyBaselines(L);
  assert.match(report.join('\n'), /re-keyed \d+ entries of scripts\/tests\/architecture-baselines\/presence\.json/);
  // Byte for byte: the renamed keys, the sorted "notes" and "uses" re-sorted ("engine/x/b.js" now first), the unsorted top level and
  // "order" kept in place, the note's text and every number as written, an equal duplicate collapsed into one.
  assert.equal(read(root, `${BASE}presence.json`), json([
    '{',
    '  "notes": {',
    '    "scripts/host/a.js": "kept as written: scripts/lib/a.js",',
    '    "scripts/lib/z.js": "z"',
    '  },',
    '  "groups": {',
    '    "uses": {',
    '      "engine/x/b.js": 4,',
    '      "scripts/host/a.js <- scripts/lib/c.js :: f": 1,',
    '      "scripts/lib/c.js": 2',
    '    },',
    '    "same": {',
    '      "scripts/host/a.js": 1',
    '    }',
    '  },',
    '  "order": {',
    '    "z": 1,',
    '    "scripts/host/a.js": 2,',
    '    "b": 3',
    '  }',
    '}',
  ]));
  // A sorted list stays sorted, an item renamed onto one already listed is kept once, and the file keeps its CRLF line endings.
  assert.equal(read(root, `${BASE}closure.json`), json(['{', '  "executed": [', '    "scripts/host/a.js",', '    "scripts/host/x.js",', '    "scripts/lib/c.js"', '  ],', '  "constants": [', '    "scripts/host/a.js"', '  ]', '}']).replace(/\n/g, '\r\n'));
  assert.equal(read(root, `${BASE}untouched.json`), untouched);
  assert.equal(read(root, `${BASE}kept.json`), kept);

  const once = snapshot(root);
  assert.deepEqual(mover.rekeyBaselines(L), [], 'nothing is left to rename');
  assert.deepEqual(snapshot(root), once, 'a second run writes nothing');
});

test('re-keying refuses a moved key whose new key is already there with a different value, and a file not written as --lower writes it; nothing is written', () => {
  const fine = json(['{', '  "scripts/lib/b.js": 1', '}']);
  const clash = json(['{', '  "groups": {', '    "g": {', '      "scripts/host/a.js": 1,', '      "scripts/lib/a.js": 2', '    }', '  }', '}']);
  const { root, L } = tree({ ...REKEY_MOVES, [`${BASE}a-fine.json`]: fine, [`${BASE}b-clash.json`]: clash });
  const before = snapshot(root);
  assert.throws(() => mover.rekeyBaselines(L), /b-clash\.json › groups › g › scripts\/lib\/a\.js -> scripts\/host\/a\.js refused: scripts\/host\/a\.js is already there with a different value/);
  assert.throws(() => mover.integrate(L, { run: () => assert.fail('nothing runs after a refusal') }), /refused/);
  assert.deepEqual(snapshot(root), before, 'the file planned before the clash is not written either');

  const loose = tree({ ...REKEY_MOVES, [`${BASE}loose.json`]: '{"scripts/lib/a.js":1}\n' });
  assert.throws(() => mover.rekeyBaselines(loose.L), /loose\.json refused: the file is not written as its --lower writes it/);
  assert.equal(read(loose.root, `${BASE}loose.json`), '{"scripts/lib/a.js":1}\n');
});

test('re-keying sends a binding left by a split, then moved by a later unit, to that unit\'s place when the split\'s product is measured apart', () => {
  // U02 moves the binding; U03 is the split recorded as a move. Read in file-name order, U03 wins, so the old key would land on
  // the split's product, which the baseline measures with another value: the binding's key goes to U02's place instead.
  const records = {
    'plugins/model-apps/scripts/tests/fold-moves/U02.json': JSON.stringify({ moves: [['scripts/lib/k.js', 'scripts/host/k.js']] }),
    'plugins/model-apps/scripts/tests/fold-moves/U03.json': JSON.stringify({ moves: [['scripts/lib/k.js', 'engine/x/k.js']] }),
  };
  const graph = json(['{', '  "engine/x/k.js": 0,', '  "scripts/lib/k.js": 5', '}']);
  const { root, L } = tree({ ...records, [`${BASE}graph.json`]: graph, 'plugins/model-apps/scripts/host/k.js': 'module.exports = {};\n' });
  mover.rekeyBaselines(L);
  assert.equal(read(root, `${BASE}graph.json`), json(['{', '  "engine/x/k.js": 0,', '  "scripts/host/k.js": 5', '}']));
  assert.deepEqual(mover.rekeyBaselines(L), [], 'a second run renames nothing');
});

test('the history records of old commits are never rewritten by a move (--repoint reads the same list); another fixture is', () => {
  const records = {
    'plugins/model-apps/scripts/tests/fixtures/verify-entry-captures.json': '{ "s": ["read scripts/lib/a.js#a load"] }\n',
    'plugins/model-apps/scripts/tests/fixtures/output-redaction-fe40289db.js.txt': '// see scripts/lib/a.js\n',
    'plugins/model-apps/scripts/tests/fixtures/writer-library-calls.json': '{ "m": "scripts/lib/a.js" }\n',
  };
  const control = 'plugins/model-apps/scripts/tests/fixtures/other.json';
  const { root, L } = tree({ ...FILES, ...records, [control]: '{ "m": "scripts/lib/a.js" }\n' });
  const moved = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99', git: false });
  assert.equal(moved.ok, true, moved.report.join('\n'));
  for (const [rel, text] of Object.entries(records)) assert.equal(read(root, rel), text, rel);
  assert.equal(read(root, control), '{ "m": "engine/support/a.js" }\n', 'a fixture not on the list follows the move, so the list is what keeps the records');
  for (const rel of Object.keys(records)) assert.ok(mover.NEVER.includes(rel.replace('plugins/model-apps/', '')), rel);
});

test('the route oracle\'s fold compare mode renames only a moved module\'s path in provenance, and keeps the symbol and every frame', () => {
  const moves = new Map([['scripts/lib/a.js', 'engine/state/a.js']]);
  const before = '{"h":1}\n{"ev":"reach","at":"scripts/lib/a.js#f","by":[["scripts/lib/a.js","f"],["scripts/lib/b.js","f"]]}\n{"ev":"send","path":"scripts/lib/a.js"}';
  const after = '{"h":1}\n{"ev":"reach","at":"engine/state/a.js#f","by":[["engine/state/a.js","f"],["scripts/lib/b.js","f"]]}\n{"ev":"send","path":"scripts/lib/a.js"}';
  const fold = (text) => recorder.foldProvenance(text, { env: {}, moves, splits: new Map() });
  assert.equal(fold(before), after, 'the moved path is renamed in by and at, the path outside provenance is not');
  assert.notEqual(fold(before.replace('a.js#f', 'a.js#g')), after, 'the symbol after # is still compared');
  assert.notEqual(fold(before.replace(',["scripts/lib/b.js","f"]', '')), after, 'a frame is never collapsed away');
  assert.notEqual(fold(before.replace(/scripts\/lib\/b\.js/, 'scripts/lib/z.js')), after, 'an unmoved module path is compared exactly');
  assert.equal(recorder.foldProvenance(before, { env: { [require('./helpers/fold-switch.js').STRICT_ENV]: '1' }, moves, splits: new Map() }), before, 'strict compares the bytes');
});

test('the route oracle\'s fold compare mode renames a moved module in the header\'s reach witness, and nothing else there', () => {
  const moves = new Map([['engine/features/solution/membership.js', 'engine/managed/membership.js']]);
  const splits = new Map([['scripts/lib/s.js', 'scripts/lib/s.js']]);
  const head = (a, b) => JSON.stringify({ schema: 1, summary: 'engine/features/solution/membership.js', inputs: { reach: { modules: [{ file: a, exports: ['ensureSolutionComponent'] }, { file: b, exports: ['f'] }] } } });
  const fold = (text) => recorder.foldProvenance(text, { env: {}, moves, splits });
  assert.equal(fold(head('engine/features/solution/membership.js', 'scripts/lib/s.js')), head('engine/managed/membership.js', 'scripts/lib/s.js'), 'the moved witness is renamed; a split keeps its path; the summary is not provenance');
  assert.notEqual(fold(head('engine/features/solution/other.js', 'scripts/lib/s.js')), head('engine/managed/membership.js', 'scripts/lib/s.js'), 'an unmoved witness is compared exactly');
  const strict = head('engine/features/solution/membership.js', 'scripts/lib/s.js');
  assert.equal(recorder.foldProvenance(strict, { env: { [require('./helpers/fold-switch.js').STRICT_ENV]: '1' }, moves, splits }), strict, 'strict compares the bytes');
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
  // A baseline outside the committed folder is read as written (architecture.js readBaseline), so it is written here as the
  // committed one reads under the fold: with every recorded move applied, or a moved file would read as a new one over budget.
  const base = fold.baselineOf(JSON.parse(fs.readFileSync(path.join(__dirname, 'architecture-baselines', 'size-budget.json'), 'utf8')), {});
  const [file, lines] = Object.entries(base.groups.linesOverBudget)[0];
  const write = (n) => fs.writeFileSync(path.join(dir, 'size-budget.json'), JSON.stringify({ ...base, groups: { ...base.groups, linesOverBudget: { ...base.groups.linesOverBudget, [file]: n } } }));
  write(lines + 500);
  assert.match(arch.ratchetFailure('size-budget', { baselineDir: dir }), /improved/);
  assert.equal(arch.ratchetFailure('size-budget', { baselineDir: dir, relaxed: true }), null);
  write(lines - 500);
  assert.match(arch.ratchetFailure('size-budget', { baselineDir: dir, relaxed: true }), /got worse/);
  assert.equal(fold.relaxed({ [fold.STRICT_ENV]: '1' }), false, 'the strict env turns the relaxation off');
});

// --- the tool rewrites a string only when it names a moved file --------------------------------------------

test('a string that names no moved file is never touched: requireDowngrade, \'../\', bare arrays and prose in code', () => {
  const holder = [
    "const SCRIPTS = path.join(__dirname, '..');",
    "const downgraded = requireDowngrade('lib/a.js');",
    "const up = '../';",
    "const parts = ['lib', 'a.js'];",
    "const message = 'see lib/a.js for the rule';",
    "const table = [{ file: 'lib/a.js' }];",
    "const sibling = path.join(__dirname, 'local.js');",
    '',
  ].join('\n');
  const { root, L } = tree({ ...FILES, 'plugins/model-apps/scripts/tests/held.test.js': holder, 'plugins/model-apps/scripts/tests/local.js': '' });
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  const lines = read(root, 'plugins/model-apps/scripts/tests/held.test.js').split('\n');
  assert.equal(lines[1], "const downgraded = requireDowngrade('lib/a.js');", 'a downgrade loads a file of an older release, which no move moves');
  assert.equal(lines[2], "const up = '../';");
  assert.equal(lines[3], "const parts = ['lib', 'a.js'];");
  assert.equal(lines[4], "const message = 'see lib/a.js for the rule';");
  assert.equal(lines[5], "const table = [{ file: 'lib/a.js' }];", 'a bare string beside a declared constant is a label as often as a path: listed, not rewritten');
  assert.equal(lines[6], "const sibling = path.join(__dirname, 'local.js');", 'a single-segment join to a file that did not move');
  // The array and the prose may name a.js, but the tool cannot know: listed for a person to read (in a test, so the move goes on).
  assert.deepEqual(r.residue.filter((x) => x.file === 'scripts/tests/held.test.js').map((x) => x.line), [4, 5, 6], 'the downgrade is no reference left behind');
});

test('a stand-in keyed by the spec a product file writes follows the move, a list of SCRIPTS-relative paths is listed, and back', () => {
  // The two forms a real three-module move left broken: halt-retry-policy's ENGINE_FILES list (several paths, each its own
  // string, read beside SCRIPTS) and teardown-model-app's require stand-in (`id === './lib/x.js'`, the spec written by the
  // entry it loads, not a path from the test). A spec no consumer of a moved module writes ('./c.js') stays as it is.
  const holder = [
    "const SCRIPTS = path.join(__dirname, '..');",
    "const LIST = ['lib/c.js', 'lib/a.js', '../engine/support/s.js'];",
    "const load = (id) => { if (id === './lib/a.js') return require('../lib/a.js'); if (id === './c.js') return 3; return null; };",
    '',
  ].join('\n');
  const files = {
    ...FILES,
    'plugins/model-apps/scripts/entry.js': "const a = require('./lib/a.js');\nmodule.exports = a;\n",
    'plugins/model-apps/engine/support/c.js': 'module.exports = 4;\n',
    'plugins/model-apps/engine/support/user.js': "module.exports = require('./c.js');\n",
    'plugins/model-apps/scripts/tests/held.test.js': holder,
  };
  const { root, L } = tree(files);
  const before = snapshot(root);
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  const lines = read(root, 'plugins/model-apps/scripts/tests/held.test.js').split('\n');
  assert.equal(lines[1], "const LIST = ['lib/c.js', 'lib/a.js', '../engine/support/s.js'];", 'a list is not a provable base: a person edits it');
  assert.equal(lines[2], "const load = (id) => { if (id === '../engine/build/a.js') return require('../../engine/build/a.js'); if (id === './c.js') return 3; return null; };");
  assert.equal(read(root, 'plugins/model-apps/scripts/entry.js').split('\n')[0], "const a = require('../engine/build/a.js');");
  assert.deepEqual(r.residue.filter((x) => x.file === 'scripts/tests/held.test.js').map((x) => x.line), [2], 'the list is left to a person, the stand-in is not');
  const back = mover.moveBatch(L, [['engine/build/a.js', 'scripts/lib/a.js']], { unit: 'U99', git: false });
  assert.equal(back.ok, true, back.report.join('\n'));
  assert.deepEqual(snapshot(root), before, 'the move back restores every byte');
});

test('a bare string beside an imported or declared base is never guessed at: the output-token-writers tables and an error message stay, listed', () => {
  // The shape that broke: the test imports SCRIPTS_DIR from a helper, keeps writers as 'lib/x.js' labels it re-keys itself,
  // and compares an error message to 'lib/a.js'. None of them is a path the tool can prove, so none is rewritten.
  const holder = [
    "const { SCRIPTS_DIR } = require('./helpers/production-scripts.js');",
    "const OTHER = path.join(__dirname, '..', '..', 'engine');",
    "const WRITERS = ['host/node/records.js', 'lib/a.js', 'lib/c.js'];",
    "const GUARDED_WRITERS = { 'lib/a.js': /write/ };",
    "assert.equal(err.msg, 'lib/a.js');",
    "const label = '../lib/a.js';",
    "const loaded = require('../lib/a.js');",
    '',
  ].join('\n');
  const files = {
    ...FILES,
    'plugins/model-apps/scripts/tests/helpers/production-scripts.js': "const SCRIPTS_DIR = path.join(__dirname, '..', '..');\nmodule.exports = { SCRIPTS_DIR };\n",
    'plugins/model-apps/scripts/tests/writers.test.js': holder,
  };
  const { root, L } = tree(files);
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/state/a.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  const lines = read(root, 'plugins/model-apps/scripts/tests/writers.test.js').split('\n');
  assert.deepEqual(lines.slice(0, 6), holder.split('\n').slice(0, 6), 'labels, tables, messages and a relative string outside a require stay as written');
  assert.equal(lines[6], "const loaded = require('../../engine/state/a.js');", 'a relative require is proven from its own folder');
  assert.deepEqual(r.residue.filter((x) => x.file === 'scripts/tests/writers.test.js').map((x) => x.line), [3, 4, 5, 6], 'each is listed for a person');

  // The same label in product code is no reference the tool can prove either: it stops the move unless --force.
  const product = tree({ ...FILES, 'plugins/model-apps/scripts/lib/table.js': "const SCRIPTS = path.join(__dirname, '..');\nmodule.exports = [{ file: 'lib/a.js' }];\n" });
  const refused = mover.moveBatch(product.L, [['scripts/lib/a.js', 'engine/state/a.js']], { unit: 'U99', git: false });
  assert.equal(refused.ok, false);
  assert.match(refused.report.join('\n'), /scripts\/lib\/table\.js:2/);
});

test('a rewrite whose target would not exist after the move is not made: a folder the batch empties is listed', () => {
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/scripts/lib/state/x.js': "const here = path.join(__dirname, '..', 'state');\nconst lib = path.join(__dirname, '..');\nmodule.exports = { here, lib };\n",
  });
  const r = mover.moveBatch(L, [['scripts/lib/state/x.js', 'engine/state/x.js']], { unit: 'U99', git: false, force: true });
  assert.equal(r.ok, true, r.report.join('\n'));
  const lines = read(root, 'plugins/model-apps/engine/state/x.js').split('\n');
  assert.equal(lines[0], "const here = path.join(__dirname, '..', 'state');", 'scripts/lib/state is gone after the move: no path is made up for it');
  assert.equal(lines[1], "const lib = path.join(__dirname, '..', '..', 'scripts', 'lib');", 'a folder that still exists is recomputed from the new place');
  assert.deepEqual(r.residue.filter((x) => x.file === 'scripts/lib/state/x.js').map((x) => x.line), [1], 'listed under the path it was planned at');
});

test('in code, a path after ./ or ../ is relative to a base the code chooses, not plugin-relative: listed, never respelled', () => {
  // The shape that broke a move back: a table of paths the test later joins to SCRIPTS ('../engine/support/a.js' is
  // engine/support/a.js from scripts/). Reading its tail as plugin-relative made it '../scripts/lib/a.js'.
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/scripts/tests/table.test.js': "const FILES = ['../engine/support/a.js', 'lib/c.js'];\nconst ALSO = './engine/support/a.js';\nmodule.exports = { FILES, ALSO };\n",
  });
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  const before = read(root, 'plugins/model-apps/scripts/tests/table.test.js');
  const back = mover.moveBatch(L, [['engine/support/a.js', 'scripts/lib/a.js']], { unit: 'U99', git: false });
  assert.equal(back.ok, true, back.report.join('\n'));
  assert.equal(read(root, 'plugins/model-apps/scripts/tests/table.test.js'), before, 'the strings stay as written');
  assert.deepEqual(back.residue.filter((x) => x.file === 'scripts/tests/table.test.js').map((x) => x.line), [1, 2], 'and are listed for a hand edit');
});

test('backslash paths: a doubled separator is read past its whole width in text, and never rewritten in code; a stand-in on the right of !== follows', () => {
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/docs/win.json': '{"a":"plugins\\\\model-apps\\\\scripts\\\\lib\\\\a.js","b":"..\\\\scripts\\\\lib\\\\a.js"}\n',
    'plugins/model-apps/scripts/tests/win.test.js': "const p = 'scripts\\\\lib\\\\a.js';\nconst stand = (id) => ('./lib/a.js' !== id ? null : require('../lib/a.js'));\n",
    'plugins/model-apps/scripts/entry.js': "module.exports = require('./lib/a.js');\n",
  });
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.equal(read(root, 'plugins/model-apps/docs/win.json'), '{"a":"plugins\\\\model-apps\\\\engine\\\\support\\\\a.js","b":"..\\\\engine\\\\support\\\\a.js"}\n');
  const t = read(root, 'plugins/model-apps/scripts/tests/win.test.js').split('\n');
  assert.equal(t[0], "const p = 'scripts\\\\lib\\\\a.js';", 'a backslash path in code is its own escaping: listed, not rewritten');
  assert.equal(t[1], "const stand = (id) => ('../engine/support/a.js' !== id ? null : require('../../engine/support/a.js'));");
  assert.deepEqual(r.residue.filter((x) => x.file === 'scripts/tests/win.test.js').map((x) => x.line), [1]);
});

test('on the real tree, moving apply-snapshot-store leaves the output-token-writers tables as written and lists them', () => {
  const L = mover.layout(path.join(__dirname, '..', '..'));
  const abs = (rel) => path.resolve(L.pluginRoot, rel);
  const plan = mover.planRewrites(L, new Map([[abs('scripts/host/apply-snapshot-store.js'), abs('engine/state/apply-snapshot-store.js')]]));
  const file = plan.files.find((f) => f.abs === abs('scripts/tests/output-token-writers.test.js'));
  assert.ok(file, 'its require is rewritten');
  const before = file.before.split('\n');
  const after = file.after.split('\n');
  const changed = before.map((line, i) => (line === after[i] ? null : after[i].trim())).filter(Boolean);
  assert.deepEqual(changed, ["const { writeFileAtomic } = require('../../engine/state/apply-snapshot-store.js');"]);
  const listed = plan.residue.filter((x) => x.file === 'scripts/tests/output-token-writers.test.js').map((x) => before[x.line - 1]);
  assert.ok(listed.some((line) => /const WRITERS = /.test(line)) && listed.some((line) => /'host\/apply-snapshot-store\.js': \//.test(line)), 'both tables are listed');
});

test('a reference the tool cannot resolve in product code refuses the move unless --force, and nothing changes', () => {
  const files = { ...FILES, 'plugins/model-apps/scripts/lib/dyn.js': "const n = 'a';\nmodule.exports = () => require(`./${n}.js`) && require(`./a.js`);\n" };
  const { root, L } = tree(files);
  const before = snapshot(root);
  const refused = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js']], { unit: 'U99', git: false });
  assert.equal(refused.ok, false);
  assert.match(refused.report.join('\n'), /product code keeps a reference the tool cannot rewrite: scripts\/lib\/dyn\.js:2/);
  assert.deepEqual(snapshot(root), before, 'a refusal changes nothing');
  const forced = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js']], { unit: 'U99', git: false, force: true });
  assert.equal(forced.ok, true, forced.report.join('\n'));
});

test('a batch is atomic: two sources for one destination are refused, and a failure after any step undoes every step in both plugins', () => {
  const { root, L } = tree({
    ...FILES,
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n      ['scripts/lib/c.js', 'scripts/lib/c.js'],\n    ].map(([source, copy]) => ({ source, copy })),\n  },\n];\n",
    'plugins/pcf/scripts/lib/c.js': 'module.exports = 3;\n',
  });
  const before = snapshot(root);
  const dup = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/x.js'], ['scripts/lib/c.js', 'engine/build/x.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(dup.ok, false);
  assert.deepEqual(snapshot(root), before);
  let steps = 0;
  for (let failAt = 1; ; failAt += 1) {
    let n = 0;
    let threw = false;
    try {
      mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js'], ['scripts/lib/c.js', 'engine/build/c.js']], { unit: 'U99', git: false, pcf: true, onStep: () => { n += 1; if (n === failAt) { threw = true; throw new Error('step'); } } });
    } catch { /* the seam's own error */ }
    if (!threw) { steps = failAt - 1; break; }
    assert.deepEqual(snapshot(root), before, `a failure after step ${failAt} is undone`);
  }
  assert.ok(steps > 4, 'the batch has steps in both plugins');
});

test('a pcf copy whose relative require would not resolve inside pcf is refused, not copied', () => {
  const { root, L } = tree({
    ...FILES,
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n      ['scripts/lib/a.js', 'scripts/lib/a.js'],\n    ].map(([source, copy]) => ({ source, copy })),\n  },\n];\n",
    'plugins/pcf/scripts/lib/a.js': FILES['plugins/model-apps/scripts/lib/a.js'],
  });
  const before = snapshot(root);
  // a.js requires engine/support/s.js, which pcf does not have.
  const r = mover.moveBatch(L, [['scripts/lib/a.js', 'engine/build/a.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(r.ok, false, r.report.join('\n'));
  assert.match(r.report.join('\n'), /pcf/);
  assert.deepEqual(snapshot(root), before);
});

test('the COPY_SETS subset entry (dataverse-auth.js) moves with its source, and is not copied as bytes', () => {
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/scripts/lib/dataverse-auth.js': 'module.exports = { full: 1, part: 2 };\n',
    'plugins/pcf/scripts/lib/dataverse-auth.js': 'module.exports = { part: 2 };\n',
    // A pcf module of its own that requires the hand-kept part: it follows the part.
    'plugins/pcf/scripts/check.js': "module.exports = require('./lib/dataverse-auth.js');\n",
    // The shape of the real entry: repository-relative paths, one per line.
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n    ].map(([source, copy]) => ({ source, copy })),\n    subset: {\n      source: 'plugins/model-apps/scripts/lib/dataverse-auth.js',\n      copy: 'plugins/pcf/scripts/lib/dataverse-auth.js',\n      exceptExport: 'emitResult',\n    },\n  },\n];\n",
  });
  const refused = mover.moveBatch(L, [['scripts/lib/dataverse-auth.js', 'engine/data/dataverse-auth.js']], { unit: 'U99', git: false });
  assert.equal(refused.ok, false, 'a subset source is a pcf-copied file too');
  const r = mover.moveBatch(L, [['scripts/lib/dataverse-auth.js', 'engine/data/dataverse-auth.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.match(read(root, 'scripts/validate-plugin-copies.js'), /source: 'plugins\/model-apps\/engine\/data\/dataverse-auth\.js',\n      copy: 'plugins\/pcf\/engine\/data\/dataverse-auth\.js'/);
  // Kept at its source's path, the hand-kept part moves with it as a verbatim copy there does — with its own bytes, never the source's.
  assert.equal(fs.existsSync(path.join(root, 'plugins/pcf/scripts/lib/dataverse-auth.js')), false);
  assert.equal(read(root, 'plugins/pcf/engine/data/dataverse-auth.js'), 'module.exports = { part: 2 };\n', 'the hand-kept part keeps its own bytes');
  assert.equal(read(root, 'plugins/pcf/scripts/check.js'), "module.exports = require('../engine/data/dataverse-auth.js');\n");
});

test('a COPY_SETS subset copy kept at another path than its source stays there, and only the source path it names changes', () => {
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/scripts/lib/dataverse-auth.js': 'module.exports = { full: 1, part: 2 };\n',
    'plugins/pcf/scripts/auth-part.js': 'module.exports = { part: 2 };\n',
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n    ].map(([source, copy]) => ({ source, copy })),\n    subset: {\n      source: 'plugins/model-apps/scripts/lib/dataverse-auth.js',\n      copy: 'plugins/pcf/scripts/auth-part.js',\n      exceptExport: 'emitResult',\n    },\n  },\n];\n",
  });
  const r = mover.moveBatch(L, [['scripts/lib/dataverse-auth.js', 'scripts/host/dataverse-auth.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.match(read(root, 'scripts/validate-plugin-copies.js'), /source: 'plugins\/model-apps\/scripts\/host\/dataverse-auth\.js',\n      copy: 'plugins\/pcf\/scripts\/auth-part\.js'/);
  assert.equal(read(root, 'plugins/pcf/scripts/auth-part.js'), 'module.exports = { part: 2 };\n');
});

test('the engine checks refuse a folder with no tier rule, a move into engine/tests is not held to the engine rules, and a cycle is found', () => {
  const { root, L } = tree({
    ...FILES,
    'plugins/model-apps/scripts/lib/p.js': "module.exports = require('./q.js');\n",
    'plugins/model-apps/scripts/lib/q.js': "module.exports = require('./p.js');\n",
  });
  const findings = (file, dest, batch) => mover.checkPlaced(L, [{ file, dest }], mover.plannedPlaces(L, batch))[0].findings.map((x) => x.message).join('\n');
  assert.match(findings('scripts/lib/c.js', 'engine/nowhere/c.js'), /no (tier )?rule/);
  assert.match(findings('scripts/lib/impure.js', 'engine/tests/impure.js'), /engine\/tests\/ has no rule/, '--check: engine/tests is no engine folder to check against');
  const abs = (rel) => path.resolve(L.pluginRoot, rel);
  const batch = new Map([[abs('scripts/lib/p.js'), abs('engine/support/p.js')], [abs('scripts/lib/q.js'), abs('engine/support/q.js')]]);
  assert.match(findings('scripts/lib/p.js', 'engine/support/p.js', batch), /cycle/);
  const tests = mover.moveBatch(L, [['scripts/lib/impure.js', 'engine/tests/impure.js']], { unit: 'U99', git: false });
  assert.equal(tests.ok, true, `engine/tests is test code, held to no engine rule: ${tests.report.join('\n')}`);
  assert.ok(fs.existsSync(path.join(root, 'plugins', 'model-apps', 'engine', 'tests', 'impure.js')));
});

// --- a move that empties a folder, and proving a commit is a pure move ---------------------------------------------------

const { execFileSync } = require('node:child_process');
function gitTree(files) {
  const t = tree(files);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fold', '-c', 'user.email=fold@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: t.root, encoding: 'utf8' });
  git('init', '-q');
  // A recent git starts `git maintenance run --auto` detached after a commit, and its .git/objects/maintenance.lock comes and goes
  // while a test snapshots the tree (seen on macOS runners): the fixture repo runs no automatic maintenance, for every git call in it.
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { ...t, git };
}
const commitAll = (git, message) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message); };
const edit = (L, rel, fn) => { const abs = path.join(L.pluginRoot, ...rel.split('/')); fs.writeFileSync(abs, fn(fs.readFileSync(abs, 'utf8'))); };

const STATE = {
  ...FILES,
  'plugins/model-apps/scripts/lib/state/x.js': 'module.exports = 1;\n',
  'plugins/model-apps/scripts/lib/state/y.js': "module.exports = require('./x.js') + 1;\n",
  'plugins/model-apps/scripts/lib/uses-state.js': "module.exports = [require('./state/x.js'), require('./state/y')];\n",
};

test('--repoint after a move that emptied a folder rewrites nothing and exits 0, and leaves no folder behind', () => {
  const { root, L } = tree(STATE);
  const r = mover.moveBatch(L, [['scripts/lib/state/x.js', 'engine/state/x.js'], ['scripts/lib/state/y.js', 'engine/state/y.js']], { unit: 'U99', git: false });
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.ok(!fs.existsSync(path.join(L.pluginRoot, 'scripts', 'lib', 'state')), 'the move removed the emptied folder');
  const lines = [];
  assert.equal(mover.main(['--repoint'], { pluginRoot: L.pluginRoot, out: (s) => lines.push(s) }), 0, lines.join('\n'));
  assert.match(lines.join('\n'), /repointed 0 file\(s\) over 2 recorded move/);
  assert.ok(!fs.existsSync(path.join(L.pluginRoot, 'scripts', 'lib', 'state')), 'the shims\' folder is gone again');
  assert.match(read(root, 'plugins/model-apps/scripts/lib/uses-state.js'), /require\('\.\.\/\.\.\/engine\/state\/y'\)/);
});

test('--verify-move replays the recorded batch on the parent: the tool\'s own commit passes, one that empties a folder included', () => {
  const { L, git } = gitTree(STATE);
  const r = mover.moveBatch(L, [['scripts/lib/state/x.js', 'engine/state/x.js'], ['scripts/lib/state/y.js', 'engine/state/y.js'], ['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99' });
  assert.equal(r.ok, true, r.report.join('\n'));
  commitAll(git, 'move');
  const pure = mover.verifyMove(L, 'HEAD');
  assert.equal(pure.ok, true, pure.report.join('\n'));
  const lines = [];
  assert.equal(mover.main(['--verify-move', 'HEAD'], { pluginRoot: L.pluginRoot, out: (s) => lines.push(s) }), 0, lines.join('\n'));
  assert.ok(!fs.existsSync(path.join(L.repoRoot, '.git', 'fold-verify')), 'the replay worktree is removed');
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'and unregistered');
});

// Tampering cases, each riding in a commit whose record says it is a move: every one is a hand edit.
const TAMPER = {
  'the set baseline changed, and "splits" injected into the record': (L) => {
    edit(L, 'scripts/tests/fold-moves/baseline/sets.json', (t) => t.replace('[]', '["scripts/lib/a.js"]'));
    edit(L, 'scripts/tests/fold-moves/U99.json', (t) => t.replace('{', '{\n  "splits": { "scripts/lib/a.js": ["scripts/lib/b.js"] },'));
  },
  'the set baseline deleted': (L) => fs.rmSync(path.join(L.movesDir, 'baseline', 'sets.json')),
  'a require rewritten to the wrong depth': (L) => edit(L, 'scripts/tests/a.test.js', (t) => t.replace("require('../../engine/support/a.js')", "require('engine/support/a.js')")),
  'a value turned into a path': (L) => edit(L, 'scripts/lib/c.js', (t) => t.replace('module.exports = 3;', "const mode = 'support/a';\nmodule.exports = 3;")),
  'a word inside the moved file turned into a path': (L) => edit(L, 'engine/support/a.js', (t) => t.replace('{ a: s }', "{ a: s, kind: '../../scripts/lib/flag' }")),
};
const BASELINED = { ...FILES, 'plugins/model-apps/scripts/tests/fold-moves/baseline/sets.json': '{ "files": [] }\n' };

for (const [name, tamper] of Object.entries(TAMPER)) {
  test(`--verify-move fails ${name}`, () => {
    const { L, git } = gitTree(BASELINED);
    assert.equal(mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99' }).ok, true);
    tamper(L);
    commitAll(git, 'move and edit');
    const r = mover.verifyMove(L, 'HEAD');
    assert.equal(r.ok, false, r.report.join('\n'));
    assert.match(r.report.join('\n'), /hand edit: /);
  });
}

test('--verify-move fails an edit with no move, a stray in-folder rename with an edit, and a test "moved" into lib', () => {
  const { L, git } = gitTree({ ...FILES, 'plugins/model-apps/scripts/tests/guard.test.js': "check('foo', 'bar');\n" });
  edit(L, 'scripts/tests/guard.test.js', (t) => t.replace("check('foo', 'bar')", "check('foo/bar')"));
  commitAll(git, 'no move');
  const noMove = mover.verifyMove(L, 'HEAD');
  assert.equal(noMove.ok, false);
  assert.match(noMove.report.join('\n'), /hand edit: plugins\/model-apps\/scripts\/tests\/guard\.test\.js\n[^]*\+check\('foo\/bar'\)/);

  assert.equal(mover.moveBatch(L, [['scripts/lib/c.js', 'scripts/lib/d.js']], { unit: 'U99' }).ok, true);
  edit(L, 'scripts/lib/b.js', (t) => t.replace('b: a', 'b: other'));
  commitAll(git, 'rename and edit');
  assert.match(mover.verifyMove(L, 'HEAD').report.join('\n'), /hand edit: plugins\/model-apps\/scripts\/lib\/b\.js/);

  git('mv', 'plugins/model-apps/scripts/tests/guard.test.js', 'plugins/model-apps/scripts/lib/evil.js');
  const rec = path.join(L.movesDir, 'U98.json');
  fs.writeFileSync(rec, `${JSON.stringify({ moves: [['scripts/tests/guard.test.js', 'scripts/lib/evil.js']] }, null, 2)}\n`);
  commitAll(git, 'guard away');
  const intoLib = mover.verifyMove(L, 'HEAD');
  assert.equal(intoLib.ok, false);
  assert.match(intoLib.report.join('\n'), /refuses this batch[^]*a test file moves only to another test file/);
});

test('--verify-move passes what the tool writes: a pcf move with its COPY_SETS row, a stand-in, a __dirname folder join, a list, a second hop, other units\' records', () => {
  const { L, git } = gitTree({
    ...FILES,
    'scripts/validate-plugin-copies.js': "const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n      ['scripts/lib/c.js', 'scripts/lib/c.js'],\n    ].map(([source, copy]) => ({ source, copy })),\n  },\n];\n",
    'plugins/pcf/scripts/lib/c.js': 'module.exports = 3;\n',
    'plugins/pcf/scripts/use-c.js': "module.exports = require('./lib/c.js');\n",
    'plugins/model-apps/scripts/entry.js': "const a = require('./lib/a.js');\nmodule.exports = a;\n",
    'plugins/model-apps/scripts/lib/dir.js': "const lib = path.join(__dirname, '..', 'lib');\nmodule.exports = lib;\n",
    'plugins/model-apps/scripts/tests/held.test.js': "const LIST = ['lib/c.js', 'lib/a.js', '../engine/support/s.js'];\nconst load = (id) => (id === './lib/a.js' ? require('../lib/a.js') : null);\n",
  });
  const step = (pairs, unit, opts = {}) => {
    const r = mover.moveBatch(L, pairs, { unit, ...opts });
    assert.equal(r.ok, true, r.report.join('\n'));
    commitAll(git, `${unit} ${pairs.map((p) => p.join('>')).join(' ')}`);
    const v = mover.verifyMove(L, 'HEAD');
    assert.equal(v.ok, true, v.report.join('\n'));
  };
  step([['scripts/lib/c.js', 'engine/support/c.js']], 'U98', { pcf: true });
  assert.match(read(L.repoRoot, 'scripts/validate-plugin-copies.js'), /\['engine\/support\/c\.js', 'engine\/support\/c\.js'\]/);
  step([['scripts/lib/a.js', 'engine/support/a.js'], ['scripts/lib/dir.js', 'engine/support/dir.js']], 'U99', { force: true });
  step([['engine/support/a.js', 'engine/build/a.js']], 'U99');
  step([['engine/build/a.js', 'scripts/lib/a.js']], 'U99');
});

test('--verify-move --allow accepts the listed hand edits and prints them, but never one under fold-moves/', () => {
  const { root, L, git } = gitTree(BASELINED);
  assert.equal(mover.moveBatch(L, [['scripts/lib/a.js', 'engine/support/a.js']], { unit: 'U99' }).ok, true);
  TAMPER['a value turned into a path'](L);
  edit(L, 'scripts/tests/fold-moves/baseline/sets.json', (t) => t.replace('[]', '["x"]'));
  commitAll(git, 'move and edits');
  const allow = path.join(root, 'allow.txt');
  fs.writeFileSync(allow, '# accepted after reading\nplugins/model-apps/scripts/lib/c.js\n');
  const lines = [];
  assert.equal(mover.main(['--verify-move', 'HEAD', '--allow', allow], { pluginRoot: L.pluginRoot, out: (s) => lines.push(s) }), 1, 'the baseline edit is never allowed');
  assert.match(lines.join('\n'), /allowed hand edit: plugins\/model-apps\/scripts\/lib\/c\.js/);
  fs.appendFileSync(allow, 'plugins/model-apps/scripts/tests/fold-moves/baseline/sets.json\n');
  lines.length = 0;
  assert.equal(mover.main(['--verify-move', 'HEAD', '--allow', allow], { pluginRoot: L.pluginRoot, out: (s) => lines.push(s) }), 1);
  assert.match(lines.join('\n'), /hand edit: plugins\/model-apps\/scripts\/tests\/fold-moves\/baseline\/sets\.json \(fold-moves\/ differs only as the tool writes it: never allowed\)/);
});

test('the relaxed sets cover every product file: a new hook with child_process, and an entry script swapping fs for child_process, both fail', () => {
  const { L } = tree({
    'plugins/model-apps/scripts/build.js': "const fs = require('node:fs');\nmodule.exports = fs;\n",
    'plugins/model-apps/scripts/host/node/ports.js': "module.exports = {};\n",
    'plugins/model-apps/hooks/run.js': "module.exports = require('../scripts/build.js');\n",
  });
  const recorded = arch.measureFoldSets(L.pluginRoot, { folding: true });
  assert.deepEqual(recorded.builtins['scripts/build.js'], ['fs']);
  fs.writeFileSync(path.join(L.pluginRoot, 'scripts', 'build.js'), "const cp = require('node:child_process');\nmodule.exports = cp;\n");
  fs.writeFileSync(path.join(L.pluginRoot, 'hooks', '__syn_evil.js'), "const cp = require('node:child_process');\nconst fs = require('node:fs');\nmodule.exports = [cp, fs];\n");
  const findings = arch.foldSetFindings(arch.measureFoldSets(L.pluginRoot, { folding: true }), recorded, { splits: new Map() }).join('\n');
  assert.match(findings, /builtins › scripts\/build\.js requires Node built-in child_process\b/, 'an equal-count swap in an entry script');
  assert.match(findings, /hardIo › hooks\/run\.js reaches Node built-in child_process\b/, 'what a hook reaches');
  assert.match(findings, /builtins › hooks\/__syn_evil\.js requires Node built-in child_process\b/, 'a new hook');
});

test('the Node factory\'s own files are read per plugin root and with either quote', () => {
  const a = tree({ 'plugins/model-apps/scripts/host/node/ports.js': "module.exports = { s: require(\"./state-files.js\") };\n" });
  const b = tree({ 'plugins/model-apps/scripts/host/node/ports.js': "module.exports = { r: require('./records.js') };\n" });
  assert.deepEqual([...fold.foldNodePorts(a.L.pluginRoot)].sort(), ['scripts/host/node/ports.js', 'scripts/host/node/state-files.js']);
  assert.deepEqual([...fold.foldNodePorts(b.L.pluginRoot)].sort(), ['scripts/host/node/ports.js', 'scripts/host/node/records.js']);
});

test('the factory\'s key modules and the adapters each requires are its own files; a deeper file, or what an adapter requires, is not', () => {
  const { L } = tree({
    'plugins/model-apps/scripts/host/node/ports.js': "module.exports = { k: () => require('./ports/k.js') };\n",
    'plugins/model-apps/scripts/host/node/ports/k.js': "module.exports = { kPort: () => require('../k-adapter.js') };\n",
    'plugins/model-apps/scripts/host/node/ports/deep/x.js': "module.exports = require('../../x-adapter.js');\n",
    'plugins/model-apps/scripts/host/node/k-adapter.js': "module.exports = require('./beyond.js');\n",
  });
  assert.deepEqual([...fold.foldNodePorts(L.pluginRoot)].sort(),
    ['scripts/host/node/k-adapter.js', 'scripts/host/node/ports.js', 'scripts/host/node/ports/k.js']);
});

test('--pcf refuses a COPY_SETS row it cannot rewrite exactly, and an untracked pcf copy, before anything moves', () => {
  const sets = (row) => `const COPY_SETS = [\n  {\n    name: 'pcf-from-model-apps',\n    verbatim: [\n      ${row},\n    ].map(([source, copy]) => ({ source, copy })),\n  },\n];\n`;
  const { root, L } = tree({ ...FILES, 'scripts/validate-plugin-copies.js': sets("[ 'scripts/lib/c.js',\n        'scripts/lib/c.js' ]"), 'plugins/pcf/scripts/lib/c.js': 'module.exports = 3;\n' });
  const before = snapshot(root);
  const r = mover.moveBatch(L, [['scripts/lib/c.js', 'engine/support/c.js']], { unit: 'U99', git: false, pcf: true });
  assert.equal(r.ok, false, r.report.join('\n'));
  assert.match(r.report.join('\n'), /the COPY_SETS row of scripts\/lib\/c\.js is not written as/);
  assert.deepEqual(snapshot(root), before);

  const g = gitTree({ ...FILES, 'scripts/validate-plugin-copies.js': sets("['scripts/lib/c.js', 'scripts/lib/c.js']") });
  fs.mkdirSync(path.join(g.root, 'plugins', 'pcf', 'scripts', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(g.root, 'plugins', 'pcf', 'scripts', 'lib', 'c.js'), 'module.exports = 3;\n');
  const gBefore = snapshot(g.root);
  const u = mover.moveBatch(g.L, [['scripts/lib/c.js', 'engine/support/c.js']], { unit: 'U99', pcf: true });
  assert.equal(u.ok, false, u.report.join('\n'));
  assert.match(u.report.join('\n'), /plugins\/pcf\/scripts\/lib\/c\.js is not tracked by git/);
  assert.deepEqual(snapshot(g.root), gBefore, 'refused before git mv moved the model-apps file');
});

test('a ratchet that is not relaxed reads its baseline as committed, whatever the environment says', () => {
  const seen = [];
  const was = fold.baselineOf;
  fold.baselineOf = (value, env) => { seen.push(fold.relaxed(env)); throw new Error('stop before measuring'); };
  try {
    for (const relaxed of [false, true]) assert.throws(() => arch.ratchetFailure('import-graph', { relaxed }), /stop before measuring/);
  } finally {
    fold.baselineOf = was;
  }
  assert.deepEqual(seen, [false, fold.relaxed()]);
});

// --- the fold switch: strict reaches every check, relaxed is measured on sets, pins and budgets follow only recorded moves -----

test('the strict variable reaches the route oracle runner the kit spawns, and nothing else of the parent\'s environment does', () => {
  const kit = require('./helpers/route-oracle-kit.js');
  const work = makeTempDir('fold-kit-');
  const probe = path.join(work, 'probe.js');
  fs.writeFileSync(probe, `process.stdout.write(String(process.env.${fold.STRICT_ENV}));\n`);
  const was = process.env[fold.STRICT_ENV];
  try {
    process.env[fold.STRICT_ENV] = '1';
    assert.equal(kit.runner([], { work, runnerPath: probe }).out, '1');
    delete process.env[fold.STRICT_ENV];
    assert.equal(kit.runner([], { work, runnerPath: probe }).out, 'undefined');
  } finally {
    if (was === undefined) delete process.env[fold.STRICT_ENV]; else process.env[fold.STRICT_ENV] = was;
  }
});

test('nothing bypasses a strict run: the Node-port exemption names only the factory and its own files, and a baseline is read as committed', () => {
  const strict = { [fold.STRICT_ENV]: '1' };
  assert.equal(fold.isFoldNodePort(fold.PORTS, {}), true);
  assert.equal(fold.isFoldNodePort(fold.PORTS, strict), false);
  assert.equal(fold.isFoldNodePort('scripts/host/node/anything-else.js', {}), false, 'not a whole folder');
  assert.equal(fold.isFoldNodePort('scripts/host/node/ports/scratch.js', {}), true, 'a key module');
  assert.equal(fold.isFoldNodePort('scripts/host/node/ports/scratch.js', strict), false);
  assert.equal(fold.isFoldNodePort('scripts/host/node/ports/anything-else.js', {}), false, 'not a whole key folder');
  const ports = fold.foldNodePorts();
  assert.ok(ports.size > 1 && [...ports].every((p) => p.startsWith('scripts/host/node/')), [...ports].join(', '));
  const baseline = { groups: { x: { 'scripts/lib/a.js': 1 } } };
  assert.equal(fold.baselineOf(baseline, strict), baseline, 'strict reads the committed bytes, moves or not');
});

test('relaxed is "no worse" on sets: a swap of one built-in for another, and a new library file with child_process, both fail', () => {
  const recorded = { builtins: { 'scripts/lib/a.js': ['node:fs'], 'scripts/lib/s.js': ['node:fs', 'node:path'] }, hardIo: {}, ambient: {}, cycleEdges: ['scripts/lib/p.js -> scripts/lib/q.js'] };
  const none = new Map();
  const same = { builtins: { 'scripts/lib/a.js': ['node:fs'] }, hardIo: {}, ambient: {}, cycleEdges: [] };
  assert.deepEqual(arch.foldSetFindings(same, recorded, { splits: none }), [], 'fewer is fine');
  const swap = { ...same, builtins: { 'scripts/lib/a.js': ['node:path'] } };
  assert.match(arch.foldSetFindings(swap, recorded, { splits: none }).join('\n'), /scripts\/lib\/a\.js requires Node built-in node:path/, 'one removed never pays for another added');
  const fresh = { ...same, builtins: { ...same.builtins, 'scripts/lib/new.js': ['node:child_process'] } };
  assert.match(arch.foldSetFindings(fresh, recorded, { splits: none }).join('\n'), /scripts\/lib\/new\.js requires Node built-in node:child_process\b/);
  const cycle = { ...same, cycleEdges: ['scripts/lib/q.js -> scripts/lib/p.js'] };
  assert.match(arch.foldSetFindings(cycle, recorded, { splits: none }).join('\n'), /cycles › scripts\/lib\/q\.js -> scripts\/lib\/p\.js/);
  // A split: its recorded products share the source's budget; an unrelated file does not.
  const splits = new Map([['scripts/lib/s.js', 'scripts/lib/s.js'], ['engine/state/s.js', 'scripts/lib/s.js'], ['scripts/lib/s-binding.js', 'scripts/lib/s.js']]);
  const split = { ...same, builtins: { 'scripts/lib/s-binding.js': ['node:fs'], 'scripts/lib/other.js': ['node:path'] } };
  assert.deepEqual(arch.foldSetFindings(split, recorded, { splits }), [arch.foldSetFindings(split, recorded, { splits })[0]]);
  assert.match(arch.foldSetFindings(split, recorded, { splits }).join('\n'), /^builtins › scripts\/lib\/other\.js requires Node built-in node:path/);
});

test('a route into the Node factory through a library binding is found, relaxed or strict; strict also reports the binding', () => {
  const { L } = tree({
    'plugins/model-apps/scripts/host/node/ports.js': "const fs = require('node:fs');\nmodule.exports = { files: () => fs };\n",
    'plugins/model-apps/scripts/lib/binding.js': "module.exports = require('../host/node/ports.js').files();\n",
    // A test helper may require Node adapters itself (it is in the ring), so the check follows it: the route below is how an
    // engine test (outside the ring) reached ports.js while the binding's own edge was skipped.
    'plugins/model-apps/scripts/tests/helpers/h.js': "module.exports = require('../../lib/binding.js');\n",
    'plugins/model-apps/engine/tests/t.test.js': "require('../../scripts/tests/helpers/h.js');\n",
  });
  const found = (folding) => arch.checkHostNodeImports(L.pluginRoot, { folding }).map((v) => `${v.file}: ${v.message}`).join('\n');
  const route = /engine\/tests\/t\.test\.js: .*scripts\/lib\/binding\.js -> scripts\/host\/node\/ports\.js/;
  // Not recorded as a split: any library file requiring the factory is a new route to Node I/O, relaxed too.
  assert.match(found(true), /scripts\/lib\/binding\.js: requires '\.\.\/host\/node\/ports\.js'/, 'an unsplit library file gets no exemption');
  fs.mkdirSync(path.join(L.pluginRoot, 'scripts', 'tests', 'fold-moves'), { recursive: true });
  fs.writeFileSync(path.join(L.pluginRoot, 'scripts', 'tests', 'fold-moves', 'U99.json'), JSON.stringify({ moves: [], splits: { 'scripts/lib/binding.js': ['engine/state/binding.js'] } }));
  const relaxed = found(true);
  assert.doesNotMatch(relaxed, /scripts\/lib\/binding\.js:/, 'relaxed: a recorded split\'s binding may take its ports from the factory');
  assert.match(relaxed, route, 'but a route through it is followed');
  const strict = found(false);
  assert.match(strict, /scripts\/lib\/binding\.js: requires '\.\.\/host\/node\/ports\.js'/);
  assert.match(strict, route);
});

test('relaxed, a split\'s binding moved unchanged into scripts/host/ is measured as before the move; another host module and strict follow the factory', () => {
  const { L } = tree({
    'plugins/model-apps/scripts/host/node/ports.js': "const fs = require('node:fs');\nmodule.exports = { files: () => fs };\n",
    'plugins/model-apps/scripts/host/binding.js': "module.exports = require('./node/ports.js').files();\n",
    'plugins/model-apps/scripts/host/other.js': "module.exports = require('./node/ports.js').files();\n",
  });
  fs.mkdirSync(path.join(L.pluginRoot, 'scripts', 'tests', 'fold-moves'), { recursive: true });
  fs.writeFileSync(path.join(L.pluginRoot, 'scripts', 'tests', 'fold-moves', 'U99.json'), JSON.stringify({
    moves: [['scripts/lib/binding.js', 'scripts/host/binding.js']],
    splits: { 'scripts/lib/binding.js': ['engine/state/binding.js'], 'scripts/host/other-source.js': ['scripts/host/other.js'] },
  }));
  const reach = (folding) => arch.measures['import-graph'](L.pluginRoot, { folding }).groups.hardIoKinds;
  assert.equal(reach(true)['scripts/host/binding.js'], 0, 'the moved binding\'s require of the factory is not followed while relaxed');
  assert.equal(reach(true)['scripts/host/other.js'], 1, 'a host module that was never a library binding is charged with the factory');
  assert.equal(reach(false)['scripts/host/binding.js'], 1, 'strict follows the edge');
  assert.equal(arch.measureFoldSets(L.pluginRoot, { folding: true }).hardIo['scripts/host/binding.js'], undefined);
});
