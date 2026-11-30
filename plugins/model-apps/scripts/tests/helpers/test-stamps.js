'use strict';
// Test stamps: line 1 of a test file says what part of the plugin it covers, which layer it drives and what kind of test it
// is, so a change can find the tests it touches, and the tests that go when the old build route goes, without reading every
// file. The label meanings live in one place, AGENTS.md "Test stamps"; this module holds the allowed values, reads the stamps
// and renders docs/architecture/test-map.md from them.
//
//   node scripts/tests/helpers/test-stamps.js           print the map
//   node scripts/tests/helpers/test-stamps.js --write   rewrite docs/architecture/test-map.md
//   node scripts/tests/helpers/test-stamps.js --check   exit 1 when the committed map is stale
//
// test-stamps.test.js fails when a test file has no valid stamp, when the list of older unstamped files grows or names a file
// that was not unstamped when the stamps came in, and when the committed map drifts from the stamps.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pluginTestFiles } = require('../../run-tests.js');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..', '..');
const DOC = path.join(PLUGIN_ROOT, 'docs', 'architecture', 'test-map.md');
const UNSTAMPED = path.join(PLUGIN_ROOT, 'scripts', 'tests', 'architecture-baselines', 'unstamped-tests.json');
const UNSTAMPED_ORIGIN = path.join(PLUGIN_ROOT, 'scripts', 'tests', 'architecture-baselines', 'unstamped-tests-origin.json');

// The list of older unstamped files only shrinks. The ceiling sits here, apart from the list, so adding a name to the list
// alone fails; a file leaves the list when it is stamped, and the ceiling is lowered with it.
const UNSTAMPED_CEILING = 488;
// A count alone lets an older file that was stamped be swapped for a new unstamped one. So the list may only name files on
// the frozen origin, the names it held when the stamps came in, and that file is pinned by its digest here: a name added to
// it fails until this line is changed too, in the guard's own code where a review sees it.
const UNSTAMPED_ORIGIN_DIGEST = '627b7fec6d7bca439afeaeb21844cbace4e9712223a95cf7eb50a6a2ab3af552';

const LABELS = Object.freeze({
  area: Object.freeze(['architecture', 'build', 'cli', 'download', 'engine-core', 'features', 'gates', 'genpage', 'hosts', 'support', 'teardown']),
  layer: Object.freeze(['unit', 'root', 'entry', 'recorded']),
  kind: Object.freeze(['behaviour', 'golden', 'guard', 'pin', 'transition']),
});
const KEYS = Object.keys(LABELS);

// Line 1 is the stamp, after the `'use strict';` directive or alone (a comment before the directive keeps it a directive):
//   'use strict'; // @test area=build layer=root kind=behaviour
//   // @test area=build layer=root kind=behaviour
const STAMP = /^(?:'use strict';[ \t]*)?\/\/ @test area=(\S+) layer=(\S+) kind=(\S+)[ \t]*$/;
const TEMPLATE = `'use strict'; // @test ${KEYS.map((k) => `${k}=<${LABELS[k].join('|')}>`).join(' ')}`;

// Every test file the suite runs (scripts/run-tests.js's own discovery), as plugin-relative paths with forward slashes.
function testFiles(root = PLUGIN_ROOT) {
  const engineTests = path.join(root, 'engine', 'tests');
  const files = [
    ...pluginTestFiles(path.join(root, 'scripts', 'tests')),
    ...(fs.existsSync(engineTests) ? pluginTestFiles(engineTests, path.join('engine', 'tests')) : []),
  ];
  return files.map((f) => f.split(path.sep).join('/')).sort();
}

// { stamp: { area, layer, kind } } for a valid stamp, { problem } for a line 1 that tries to be one and is not, {} for none.
function readStamp(text) {
  const first = String(text).split('\n', 1)[0].replace(/\r$/, '');
  if (!first.includes('@test')) return {};
  const m = STAMP.exec(first);
  if (!m) return { problem: `line 1 is not a stamp of the form: ${TEMPLATE}` };
  const stamp = { area: m[1], layer: m[2], kind: m[3] };
  const bad = KEYS.filter((k) => !LABELS[k].includes(stamp[k]));
  if (bad.length) return { problem: bad.map((k) => `${k}=${stamp[k]} is not one of ${LABELS[k].join(', ')}`).join('; ') };
  return { stamp };
}

function readUnstamped(file = UNSTAMPED) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).files;
}

// sha256 of the names joined by '\n', in the order the file holds them.
function listDigest(names) {
  return crypto.createHash('sha256').update(names.join('\n')).digest('hex');
}

// Every finding, as one line naming the file and what to do. Empty when the tree is in order.
function stampFindings({
  root = PLUGIN_ROOT,
  unstamped = readUnstamped(),
  ceiling = UNSTAMPED_CEILING,
  origin = readUnstamped(UNSTAMPED_ORIGIN),
  originDigest = UNSTAMPED_ORIGIN_DIGEST,
} = {}) {
  const findings = [];
  const files = testFiles(root);
  const present = new Set(files);
  const older = new Set(unstamped);
  if (unstamped.length > ceiling) {
    findings.push(`architecture-baselines/unstamped-tests.json lists ${unstamped.length} files, above its ceiling of ${ceiling}: nothing may be added to it; stamp the new file instead (${TEMPLATE})`);
  } else if (unstamped.length < ceiling) {
    findings.push(`architecture-baselines/unstamped-tests.json shrank to ${unstamped.length}: lower UNSTAMPED_CEILING in scripts/tests/helpers/test-stamps.js to ${unstamped.length}`);
  }
  if (listDigest(origin) !== originDigest) {
    findings.push('architecture-baselines/unstamped-tests-origin.json is not the list the stamps came in with: it is frozen; stamp the new file instead of adding it there');
  }
  const allowed = new Set(origin);
  for (const f of unstamped) {
    if (!allowed.has(f)) findings.push(`architecture-baselines/unstamped-tests.json names ${f}, which was not on it when the stamps came in: stamp the new file instead`);
  }
  if (older.size !== unstamped.length) findings.push('architecture-baselines/unstamped-tests.json names a file twice');
  if (unstamped.join('\n') !== [...unstamped].sort().join('\n')) findings.push('architecture-baselines/unstamped-tests.json is not sorted');
  for (const f of unstamped) if (!present.has(f)) findings.push(`${f} is gone: remove it from architecture-baselines/unstamped-tests.json and lower UNSTAMPED_CEILING`);
  for (const f of files) {
    const { stamp, problem } = readStamp(fs.readFileSync(path.join(root, f), 'utf8'));
    if (problem) findings.push(`${f}: ${problem}`);
    else if (stamp && older.has(f)) findings.push(`${f} is stamped: remove it from architecture-baselines/unstamped-tests.json and lower UNSTAMPED_CEILING`);
    else if (!stamp && !older.has(f)) findings.push(`${f} has no stamp: make line 1 ${TEMPLATE}`);
  }
  return findings;
}

const TRANSITION = 'transition';

function renderMap(root = PLUGIN_ROOT) {
  const stamped = [];
  for (const f of testFiles(root)) {
    const { stamp } = readStamp(fs.readFileSync(path.join(root, f), 'utf8'));
    if (stamp) stamped.push({ file: f, ...stamp });
  }
  const order = (k) => (a, b) => LABELS[k].indexOf(a[k]) - LABELS[k].indexOf(b[k]);
  const byFile = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const sorted = stamped.slice().sort((a, b) => order('area')(a, b) || order('layer')(a, b) || order('kind')(a, b) || byFile(a, b));
  const out = [];
  const p = (s = '') => out.push(s);
  p('# Test map');
  p();
  p('<!-- Generated by scripts/tests/helpers/test-stamps.js from the stamp on line 1 of each test file. Do not edit by hand:');
  p('     run `node scripts/tests/helpers/test-stamps.js --write` from plugins/model-apps and commit the result. -->');
  p();
  p('Every stamped test file of the model-apps plugin, by area, then layer, then kind. The labels are explained in');
  p('[AGENTS.md, "Test stamps"](../../AGENTS.md). Tests of kind `transition` are listed apart, at the end: they compare the');
  p('engine route with the old build route, or still drive the old route through its test seam, and retire when that seam is');
  p('ported.');
  p();
  p(`${stamped.length} stamped files; ${testFiles(root).length - stamped.length} older files carry no stamp yet.`);
  p();
  p('| Area | ' + LABELS.kind.join(' | ') + ' | Files |');
  p('|---|' + LABELS.kind.map(() => '---:|').join('') + '---:|');
  for (const area of LABELS.area) {
    const here = stamped.filter((s) => s.area === area);
    if (!here.length) continue;
    p(`| ${area} | ${LABELS.kind.map((k) => here.filter((s) => s.kind === k).length).join(' | ')} | ${here.length} |`);
  }
  p();
  const list = (rows, heading, withKind) => {
    let area = null;
    let layer = null;
    let kind = null;
    for (const s of rows) {
      if (s.area !== area) { area = s.area; layer = null; kind = null; p(`${heading} ${area}`); p(); }
      if (s.layer !== layer) { layer = s.layer; kind = null; p(`- ${layer}`); }
      if (withKind && s.kind !== kind) { kind = s.kind; p(`  - ${kind}`); }
      p(`${withKind ? '    ' : '  '}- \`${s.file}\``);
      const next = rows[rows.indexOf(s) + 1];
      if (!next || next.area !== area) p();
    }
  };
  p('## By area');
  p();
  list(sorted.filter((s) => s.kind !== TRANSITION), '###', true);
  p('## Retire when the test seam is ported');
  p();
  p('These compare the engine route with the old build route, or cover the old route itself. Each goes when the old route\'s');
  p('test seam is ported; a behaviour they still hold moves into a root or unit test first.');
  p();
  list(sorted.filter((s) => s.kind === TRANSITION), '###', false);
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

module.exports = { DOC, UNSTAMPED, UNSTAMPED_ORIGIN, UNSTAMPED_CEILING, LABELS, TEMPLATE, testFiles, readStamp, readUnstamped, listDigest, stampFindings, renderMap };

if (require.main === module) {
  const text = renderMap();
  const arg = process.argv[2];
  if (arg === '--write') {
    fs.writeFileSync(DOC, text);
    process.stdout.write(`wrote ${path.relative(process.cwd(), DOC)}\n`);
  } else if (arg === '--check') {
    const committed = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n') : '';
    if (committed !== text) {
      process.stderr.write('docs/architecture/test-map.md is stale: run `node scripts/tests/helpers/test-stamps.js --write` from plugins/model-apps and commit it\n');
      process.exitCode = 1;
    } else {
      process.stdout.write('test-map.md ok\n');
    }
  } else {
    process.stdout.write(text);
  }
}
