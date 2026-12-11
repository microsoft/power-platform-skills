'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/logical-path.js against path.posix. These are LOGICAL names (a file's name inside an app folder, '/' separated, the
// same on every host), never host paths: the arithmetic is path.posix's, checked on the committed corpus and on seeded combinations of
// the segments that make it hard ('.', '..', '', dotted names, a backslash); the POSIX confinement check is this module's own rule,
// and the portable one is held equal, name for name, to the lexical half of scripts/host/page-file-targets.js's pageFileProblems.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { CORPUS, seeded, int, bareSupport } = require('./helpers/support-corpus.js');
const { joinPath, normalizePath, dirnamePath, basenamePath, extnamePath, confinePosixName, confinePortableName } = require('../../../../../plugins/model-apps/engine/support/logical-path.js');
const { pageFileProblems } = require('../../../../../plugins/model-apps/scripts/host/page-file-targets.js');

const TOKENS = ['', '', '.', '..', '...', 'a', 'b.c', '.d', 'e.', 'x.y.z', '..f', 'g..', '\\', 'h\\i', ' ', 'é', '😀.ts'];

function pathSamples(seed) {
  const next = seeded(seed);
  const out = [...CORPUS.paths];
  for (let i = 0; i < 6000; i += 1) {
    const parts = Array.from({ length: int(next, 7) }, () => TOKENS[int(next, TOKENS.length)]);
    out.push((next() < 0.3 ? '/' : '') + parts.join(next() < 0.15 ? '//' : '/') + (next() < 0.2 ? '/' : ''));
  }
  return out;
}

test('normalize, dirname, basename and extname answer what path.posix does', () => {
  const samples = pathSamples(501);
  for (const p of samples) {
    assert.equal(normalizePath(p), path.posix.normalize(p), `normalize ${JSON.stringify(p)}`);
    assert.equal(dirnamePath(p), path.posix.dirname(p), `dirname ${JSON.stringify(p)}`);
    assert.equal(basenamePath(p), path.posix.basename(p), `basename ${JSON.stringify(p)}`);
    assert.equal(extnamePath(p), path.posix.extname(p), `extname ${JSON.stringify(p)}`);
  }
});

test('join answers what path.posix.join does, for any number of parts', () => {
  const next = seeded(502);
  const samples = pathSamples(503);
  assert.equal(joinPath(), path.posix.join());
  for (let i = 0; i < 4000; i += 1) {
    const parts = Array.from({ length: int(next, 5) }, () => samples[int(next, samples.length)]);
    assert.equal(joinPath(...parts), path.posix.join(...parts), JSON.stringify(parts));
  }
  assert.throws(() => joinPath('a', 3), { code: 'SUPPORT_NOT_TEXT' });
  assert.throws(() => path.posix.join('a', 3), { code: 'ERR_INVALID_ARG_TYPE' }, 'path.posix refuses the same call');
  for (const fn of [normalizePath, dirnamePath, basenamePath, extnamePath]) assert.throws(() => fn(null), { code: 'SUPPORT_NOT_TEXT' });
});

test('confinement accepts a normalized relative name, and refuses each way out of the app folder with its reason', () => {
  for (const name of ['a', 'src/App.tsx', 'src/components/Grid.test.tsx', '.hidden', 'a/.b', 'a..b', '...', 'é/漢字.ts', ' a ']) {
    assert.equal(confinePosixName(name), name);
    assert.equal(normalizePath(name), name, 'every accepted name is already normal');
  }
  const refused = {
    '': 'empty',
    '/a': 'absolute',
    '/': 'absolute',
    '..': 'parent-segment',
    '../a': 'parent-segment',
    'a/../../b': 'parent-segment',
    'a/..': 'parent-segment',
    '.': 'dot-segment',
    './a': 'dot-segment',
    'a/./b': 'dot-segment',
    'a//b': 'empty-segment',
    'a/': 'empty-segment',
    'a\\b': 'backslash',
    '..\\a': 'backslash',
    'C:\\x': 'backslash',
    'a/\u0000b': 'nul',
  };
  for (const [name, reason] of Object.entries(refused)) {
    assert.throws(() => confinePosixName(name), (err) => err.code === 'SUPPORT_BAD_LOGICAL_PATH' && err.details.reason === reason, JSON.stringify(name));
  }
  assert.throws(() => confinePosixName(7), { code: 'SUPPORT_NOT_TEXT' });
});

test('confinement refuses a name that differs only by case from another in the set, or from a folder one of them is in', () => {
  const set = ['src/App.tsx', 'src/components/Grid.tsx', 'README.md', 'straße/x'];
  assert.equal(confinePosixName('src/App.tsx', set), 'src/App.tsx', 'the same name is not a collision');
  assert.equal(confinePosixName('src/new.ts', set), 'src/new.ts');
  for (const [name, other] of [['src/app.tsx', 'src/App.tsx'], ['readme.md', 'README.md'], ['SRC/new.ts', 'src'], ['src/Components/x.ts', 'src/components'], ['Src', 'src'], ['STRASSE/y', 'straße'], ['src/APP.TSX/z', 'src/App.tsx']]) {
    assert.throws(
      () => confinePosixName(name, set),
      (err) => err.code === 'SUPPORT_BAD_LOGICAL_PATH' && err.details.reason === 'case-collision' && err.details.other === other,
      name,
    );
  }
  assert.throws(() => confinePosixName('a', 'src/App.tsx'), { code: 'SUPPORT_BAD_OPTION' });
});

test('the POSIX check admits names a disk cannot keep; the portable check refuses them as today\'s page-file policy does', () => {
  // Counterexamples: each passes the POSIX-only check, and pageFileProblems refuses it.
  const cases = {
    'C:/a.tsx': 'absolute', 'C:a.tsx': 'absolute', 'x./a.tsx': 'unportable', 'x /a.tsx': 'unportable', 'NUL.tsx': 'unportable',
    'COM\u00b9.tsx': 'unportable', 'x/a:b.tsx': 'unportable', 'lpt3.d.tsx': 'unportable', 'a\u0001.tsx': 'unportable', 'a\u0000.tsx': 'unportable',
    'REPORT~1.tsx': 'unportable', 'a<b.tsx': 'unportable', '\\\\server\\x.tsx': 'absolute', '/a.tsx': 'absolute', '../a.tsx': 'traversal',
    'a\\b.tsx': 'backslash', '': 'empty',
  };
  for (const [name, reason] of Object.entries(cases)) {
    if (!['/', '\\'].includes(name[0]) && !name.includes('..') && !name.includes('\\') && !name.includes('\u0000') && name) assert.equal(confinePosixName(name), name, `POSIX admits ${JSON.stringify(name)}`);
    assert.equal(pageFileProblems([name])[0].code, reason, `today's policy: ${JSON.stringify(name)}`);
    assert.throws(() => confinePortableName(name), (err) => err.code === 'SUPPORT_BAD_LOGICAL_PATH' && err.details.reason === reason, JSON.stringify(name));
  }
  // Two spellings of one name after NFC and case folding are one file: the decomposed é beside the precomposed one, and case twins.
  assert.throws(() => confinePortableName('e\u0301.tsx', ['\u00e9.tsx']), (err) => err.details.reason === 'collision' && err.details.other === '\u00e9.tsx');
  assert.throws(() => confinePortableName('Pages/A.tsx', ['./pages//a.tsx']), (err) => err.details.reason === 'collision');
  assert.equal(confinePortableName('pages/a.tsx', ['pages/b.tsx']), 'pages/a.tsx');
  // Names that name no file are refused, though today's policy reaches them only through its .tsx rule.
  for (const name of ['.', './', 'a/', 'a/.']) assert.throws(() => confinePortableName(name), (err) => err.details.reason === 'not-a-file', JSON.stringify(name));
  assert.throws(() => confinePortableName(7), { code: 'SUPPORT_NOT_TEXT' });
  assert.throws(() => confinePortableName('a', 'b'), { code: 'SUPPORT_BAD_OPTION' });
});

test('the portable check refuses the two folder conflicts a real folder raises and a whole-name comparison misses', () => {
  const refusal = (reason, other) => (err) => err.code === 'SUPPORT_BAD_LOGICAL_PATH' && err.details.reason === reason && err.details.other === other;
  // One folder spelled two ways: a case-insensitive disk makes the second name land in the first's folder, under its spelling.
  for (const [name, set, other] of [
    ['SUPPORT/two.tsx', ['support/one.tsx'], 'support'],
    ['e\u0301/two.tsx', ['\u00e9/one.tsx'], '\u00e9'],
    ['a/B/x.tsx', ['./a//b/y.tsx'], 'a/b'],
  ]) {
    assert.deepEqual(pageFileProblems([...set, name]), [], `today's lexical check misses ${JSON.stringify(name)}`);
    assert.throws(() => confinePortableName(name, set), refusal('folder-collision', other), JSON.stringify(name));
  }
  // One name as a file and as a folder: the first write makes the folder impossible, or the folder the file.
  for (const [name, set, other] of [['a.tsx/b.tsx', ['a.tsx'], 'a.tsx'], ['a.tsx', ['a.tsx/b.tsx'], 'a.tsx/b.tsx'], ['A.TSX', ['./a.tsx//b/c.tsx'], './a.tsx//b/c.tsx']]) {
    assert.deepEqual(pageFileProblems([...set, name]), [], `today's lexical check misses ${JSON.stringify(name)}`);
    assert.throws(() => confinePortableName(name, set), refusal('file-folder', other), JSON.stringify(name));
  }
  // The same folder spelled the same way, however it is written, is one folder and no conflict.
  assert.equal(confinePortableName('support/two.tsx', ['support/one.tsx', './support//three.tsx']), 'support/two.tsx');
});

test('a name list that is sparse or cannot be read is a coded refusal in both checks', () => {
  const hostile = { get name() { throw new Error('secondary'); }, get message() { throw new Error('secondary'); } };
  const throwing = ['a.tsx'];
  Object.defineProperty(throwing, 0, { get() { throw hostile; } });
  for (const names of [Array(1), [, 'b.tsx'], throwing, new Proxy([], { get() { throw hostile; } }), ['a', 3]]) {
    assert.throws(() => confinePortableName('a.tsx', names), { code: 'SUPPORT_BAD_OPTION' });
    assert.throws(() => confinePosixName('a', names), { code: 'SUPPORT_BAD_OPTION' });
  }
});

test('the portable check answers what pageFileProblems answers, name for name, over generated plans', () => {
  // pageFileProblems also refuses page-only rules (a shell-unsafe character, a name that is not .tsx); those names are left out of
  // the plan before it is compared, since a refused name never enters its collision set either. It trims each name; the generated
  // names are their own trim. No working directory is passed, so only its lexical checks run — the ones this helper claims.
  const TOKENS = ['a', 'A', 'b', 'Page', 'page', 'C:', 'c:x', 'x.', 'x ', ' x', 'NUL', 'nul.d', 'CoM\u00b2', 'lpt0', 'Com10', 'conx', 'a:b',
    'a\u0001', 'a\u007f', 'e\u0301', '\u00e9', '\u00c9', '..', '.', '', '~1', 'R~1', '\\', 'a\\b', 'a b', '$x', 'a;b', '\u212a', 'k', '\u0130', 'i', 'ß', 'SS', '-', '_x', 'Page.tsx'];
  const next = seeded(611);
  let compared = 0;
  const seen = new Set();
  for (let plan = 0; plan < 3000; plan += 1) {
    const names = Array.from({ length: 1 + int(next, 4) }, () => {
      const parts = Array.from({ length: 1 + int(next, 3) }, () => TOKENS[int(next, TOKENS.length)]);
      const lead = next() < 0.1 ? (next() < 0.5 ? '/' : '\\') : '';
      return lead + parts.join('/') + (next() < 0.8 ? (next() < 0.5 ? '.tsx' : '.TSX') : '');
    }).filter((name) => name === name.trim());
    const kept = names.filter((name) => !['shell', 'extension'].includes((pageFileProblems([name])[0] || {}).code));
    const accepted = [];
    // What pageFileProblems is shown: every name, except one this helper refuses for a folder conflict, which today's lexical check
    // does not see (it would answer [] for it, and then hold it in its collision set where this helper does not).
    const plan = [];
    for (const name of kept) {
      const before = pageFileProblems(plan).length;
      const problems = pageFileProblems([...plan, name]);
      const expected = problems.length > before ? problems[problems.length - 1].code : null;
      let actual = null;
      try {
        confinePortableName(name, accepted);
        accepted.push(name);
      } catch (err) {
        assert.equal(err.code, 'SUPPORT_BAD_LOGICAL_PATH');
        actual = err.details.reason;
      }
      if (actual === 'folder-collision' || actual === 'file-folder') {
        assert.equal(expected, null, JSON.stringify({ name, before: plan }));
        seen.add(actual);
      } else {
        assert.equal(actual, expected, JSON.stringify({ name, before: plan }));
        plan.push(name);
        seen.add(expected);
      }
      compared += 1;
    }
  }
  assert.ok(compared > 3000, `${compared} names compared`);
  assert.deepEqual([...seen].sort(), [null, 'absolute', 'backslash', 'collision', 'empty', 'traversal', 'unportable', 'folder-collision', 'file-folder'].sort(), 'every answer is reached');
});

test('the logical-path helpers run in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('logical-path');
  assert.equal(module.joinPath('src', '../lib', 'x.ts'), 'lib/x.ts');
  assert.equal(module.extnamePath('a/b.test.tsx'), '.tsx');
  assert.equal(module.confinePosixName('src/x.ts', ['src/y.ts']), 'src/x.ts');
  assert.throws(() => module.confinePortableName('NUL.tsx'), { code: 'SUPPORT_BAD_LOGICAL_PATH' });
});
