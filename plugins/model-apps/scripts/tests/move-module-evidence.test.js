'use strict'; // @test area=architecture layer=unit kind=behaviour
// The move tool (helpers/move-module.js) leaves captured evidence as it was recorded — an evaluation fixture's recorded run, a
// record of an old commit, a region of a live file marked as recorded — and re-sorts a sorted JSON list it renamed an entry of.
// A separate file from move-module.test.js, which is already long-running.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const mover = require('./helpers/move-module.js');

const BEGIN = `// ${mover.KEEP_BEGIN}`;
const END = `// ${mover.KEEP_END}`;

function tree(files) {
  const root = makeTempDir('move-evidence-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return { root, L: mover.layout(path.join(root, 'plugins', 'model-apps')) };
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const move = (L) => mover.moveBatch(L, [['scripts/lib/a.js', 'scripts/host/a.js']], { unit: 'U99', git: false });

const BASE = {
  'plugins/model-apps/scripts/lib/a.js': 'module.exports = 1;\n',
};

test('an evaluation fixture\'s recorded run keeps the paths it ran, wherever the fixture is; other evaluation files are repointed', () => {
  const log = '- Command: node scripts\\lib\\a.js custom-api\n- Command: node plugins/model-apps/scripts/lib/a.js x\n';
  const results = '{"command":"node \'D:/repo/plugins/model-apps/scripts/lib/a.js\' custom-api"}\n';
  const files = {
    ...BASE,
    'evals/model-apps/genpage/fixtures/1-case/workflow-log.md': log,
    'evals/model-apps/genpage/fixtures/1-case/tool-results.json': results,
    'evals/model-apps/app-builder/fixtures/deep/er/2-case/tool-results.json': results,
    'evals/model-apps/genpage/notes.md': 'See plugins/model-apps/scripts/lib/a.js.\n',
    'evals/model-apps/genpage/fixtures/1-case/expected.json': '{"file":"plugins/model-apps/scripts/lib/a.js"}\n',
  };
  const { root, L } = tree(files);
  const r = move(L);
  assert.equal(r.ok, true, r.report.join('\n'));
  for (const rel of ['evals/model-apps/genpage/fixtures/1-case/workflow-log.md', 'evals/model-apps/genpage/fixtures/1-case/tool-results.json',
    'evals/model-apps/app-builder/fixtures/deep/er/2-case/tool-results.json']) {
    assert.equal(read(root, rel), files[rel], `${rel} is a recorded run`);
  }
  assert.equal(r.residue.filter((x) => /tool-results|workflow-log/.test(x.file)).length, 0, 'a recorded run is not listed as left behind');
  assert.equal(read(root, 'evals/model-apps/genpage/notes.md'), 'See plugins/model-apps/scripts/host/a.js.\n');
  assert.equal(read(root, 'evals/model-apps/genpage/fixtures/1-case/expected.json'), '{"file":"plugins/model-apps/scripts/host/a.js"}\n', 'only the two recorded-run files are evidence');
});

test('a record of an old commit on the never list keeps its paths', () => {
  const rel = 'plugins/model-apps/scripts/tests/fixtures/write-scripts-captures.json';
  const files = { ...BASE, [rel]: '{"by":"scripts/lib/a.js"}\n' };
  const { root, L } = tree(files);
  assert.equal(move(L).ok, true);
  assert.equal(read(root, rel), files[rel]);
});

// Records of what a named older commit or the released plugin did hold that commit's paths: the five below are compared with today's
// tree by tests that translate on their own side, and two of them are replayed against their commit by their recorders.
test('a record of a named older commit or of the released plugin keeps its paths; a fixture beside it is repointed', () => {
  const records = [
    'plugins/model-apps/scripts/tests/fixtures/teardown-plan-released/provenance.json',
    'plugins/model-apps/scripts/tests/fixtures/teardown-plan-released/set/record.json',
    'plugins/model-apps/scripts/tests/fixtures/genpage-backend-captures.json',
    'plugins/model-apps/scripts/tests/fixtures/stable-publication-edges.json',
    'plugins/model-apps/scripts/tests/fixtures/dashboard-old-path-shapes.json',
    'plugins/model-apps/scripts/tests/fixtures/configuration-recovery-captures.json',
  ];
  const beside = 'plugins/model-apps/scripts/tests/fixtures/live-pin.json';
  const text = '{"file":"scripts/lib/a.js"}\n';
  const files = { ...BASE, [beside]: text, ...Object.fromEntries(records.map((rel) => [rel, text])) };
  const { root, L } = tree(files);
  const r = move(L);
  assert.equal(r.ok, true, r.report.join('\n'));
  for (const rel of records) assert.equal(read(root, rel), text, rel);
  assert.equal(read(root, beside), '{"file":"scripts/host/a.js"}\n', 'only the listed records are kept');
});

// The recorders that read a named commit keep that commit's input paths (their recorded labels), so the move must leave those
// constants alone: each sits in a marked region of the real helper, which the tool keeps as it is.
test('the recorders of named commits keep their input paths in a marked region', () => {
  const helpers = path.join(__dirname, 'helpers');
  for (const [file, constant] of [['record-genpage-backend-captures.js', 'const FILES = '], ['record-stable-publication-edges.js', 'const OLD_PATHS = '],
    ['dashboard-old-path-shapes.js', 'const PATHS = ']]) {
    const text = fs.readFileSync(path.join(helpers, file), 'utf8');
    const at = text.indexOf(constant);
    assert.ok(at !== -1, `${file} names ${constant.trim()}`);
    assert.ok(/scripts\/lib\//.test(text.slice(at, text.indexOf('\n', at))), `${file}: ${constant.trim()} keeps the recorded lib paths`);
    assert.ok(mover.keptRegions(text, file).some(([start, end]) => start <= at && at < end), `${file}: ${constant.trim()} is in a kept region`);
  }
});

test('a marked region keeps its text and lists nothing, while the same file is repointed outside it', () => {
  const rel = 'plugins/model-apps/scripts/tests/helpers/recorder.js';
  const kept = [
    BEGIN,
    "const SCOPE = ['spawn: through the exports of scripts/lib/a.js'];",
    '// a module since moved is named where it is now (lib/a.js was its place then)',
    END,
  ].join('\n');
  const files = {
    ...BASE,
    [rel]: `'use strict';\nconst a = require('../../lib/a.js');\n${kept}\nconst LIVE = 'scripts/lib/a.js';\n`,
    'plugins/model-apps/docs/n.md': `<!-- ${mover.KEEP_BEGIN} -->\nwas scripts/lib/a.js\n<!-- ${mover.KEEP_END} -->\nnow scripts/lib/a.js\n`,
  };
  const { root, L } = tree(files);
  const r = move(L);
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.equal(read(root, rel), `'use strict';\nconst a = require('../../host/a.js');\n${kept}\nconst LIVE = 'scripts/host/a.js';\n`);
  assert.equal(r.residue.filter((x) => x.file.endsWith('recorder.js')).length, 0, r.residue.map((x) => `${x.file}:${x.line}`).join('\n'));
  assert.equal(read(root, 'plugins/model-apps/docs/n.md'), files['plugins/model-apps/docs/n.md'].replace('now scripts/lib/a.js', 'now scripts/host/a.js'));
});

test('a misplaced marker stops the move and changes nothing', () => {
  const cases = {
    'left open': `${BEGIN}\nconst x = 'scripts/lib/a.js';\n`,
    'an end with no begin': `const x = 'scripts/lib/a.js';\n${END}\n`,
    'a begin inside a region': `${BEGIN}\n${BEGIN}\n${END}\n`,
  };
  for (const [what, text] of Object.entries(cases)) {
    const rel = 'plugins/model-apps/scripts/tests/t.test.js';
    const { root, L } = tree({ ...BASE, [rel]: text, 'plugins/model-apps/docs/n.md': 'scripts/lib/a.js\n' });
    assert.throws(() => move(L), /move-module: (keep as recorded|end keep)/, what);
    assert.equal(read(root, rel), text, what);
    assert.equal(read(root, 'plugins/model-apps/docs/n.md'), 'scripts/lib/a.js\n', what);
    assert.ok(fs.existsSync(path.join(root, 'plugins', 'model-apps', 'scripts', 'lib', 'a.js')), what);
  }
  // Prose ABOUT the markers (not a comment line of its own) is no marker.
  assert.deepEqual(mover.keptRegions(`const s = '${mover.KEEP_BEGIN}';\n`, 'x.js'), []);
});

test('a sorted JSON list the move renames an entry of is re-sorted with every line\'s own bytes; an unsorted one keeps its order', () => {
  const durations = 'plugins/model-apps/scripts/tests/helpers/test-durations.json';
  const pins = 'plugins/model-apps/scripts/tests/golden/page-upload-pins.json';
  const durationsText = [
    '{',
    '  "why": "seconds per file",',
    '  "seconds": {',
    '    "engine/tests/b.test.js": 0.6,',
    '    "scripts/lib/a.js": 1.5,',
    '    "scripts/lib/z.js": 0.1',
    '  }',
    '}',
    '',
  ].join('\r\n');
  const pinsText = [
    '{',
    ' "about": "captures",',
    ' "captures": [',
    '  "fs:readFileSync | run | bare | 2",',
    '  "scripts/lib/a.js:f | import | bare | 1",',
    '  "scripts/lib/z.js:g | run | module | 1"',
    ' ],',
    ' "cases": {',
    '  "one": { "trace": ["scripts/lib/a.js:f"] }',
    ' }',
    '}',
    '',
  ].join('\n');
  const files = { ...BASE, 'plugins/model-apps/scripts/lib/z.js': '', [durations]: durationsText, [pins]: pinsText };
  const { root, L } = tree(files);
  const r = move(L);
  assert.equal(r.ok, true, r.report.join('\n'));
  assert.equal(read(root, durations), [
    '{',
    '  "why": "seconds per file",',
    '  "seconds": {',
    '    "engine/tests/b.test.js": 0.6,',
    '    "scripts/host/a.js": 1.5,',
    '    "scripts/lib/z.js": 0.1',
    '  }',
    '}',
    '',
  ].join('\r\n'), 'already in order: only the rename');
  const r2 = mover.moveBatch(L, [['scripts/lib/z.js', 'engine/support/z.js']], { unit: 'U98', git: false });
  assert.equal(r2.ok, true, r2.report.join('\n'));
  assert.equal(read(root, durations), [
    '{',
    '  "why": "seconds per file",',
    '  "seconds": {',
    '    "engine/support/z.js": 0.1,',
    '    "engine/tests/b.test.js": 0.6,',
    '    "scripts/host/a.js": 1.5',
    '  }',
    '}',
    '',
  ].join('\r\n'), 'the renamed key moves to its place, the commas follow, and the CRLF line ends stay');
  assert.equal(read(root, pins), [
    '{',
    ' "about": "captures",',
    ' "captures": [',
    '  "engine/support/z.js:g | run | module | 1",',
    '  "fs:readFileSync | run | bare | 2",',
    '  "scripts/host/a.js:f | import | bare | 1"',
    ' ],',
    ' "cases": {',
    '  "one": { "trace": ["scripts/host/a.js:f"] }',
    ' }',
    '}',
    '',
  ].join('\n'), 'the list is re-sorted; the cases, which are not a sorted list, are only renamed');

  const unsorted = '{\n  "seconds": {\n    "scripts/lib/a.js": 1,\n    "engine/tests/b.test.js": 2\n  }\n}\n';
  const t = tree({ ...BASE, [durations]: unsorted });
  assert.equal(move(t.L).ok, true);
  assert.equal(read(t.root, durations), unsorted.replace('scripts/lib/a.js', 'scripts/host/a.js'), 'a list that was not sorted is not sorted by the tool');
});

test('a sorted list the tool cannot read one entry per line refuses the move and changes nothing', () => {
  const durations = 'plugins/model-apps/scripts/tests/helpers/test-durations.json';
  const text = '{ "seconds": { "scripts/lib/a.js": 1, "engine/x.test.js": 2 } }\n';
  const { root, L } = tree({ ...BASE, [durations]: text });
  assert.throws(() => move(L), /cannot re-sort/);
  assert.equal(read(root, durations), text);
  assert.ok(fs.existsSync(path.join(root, 'plugins', 'model-apps', 'scripts', 'lib', 'a.js')));
});
