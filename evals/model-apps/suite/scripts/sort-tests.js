#!/usr/bin/env node
'use strict';
// ONE-OFF, run once on a clean tree as the last mechanical step: moves every test file that lies flat in scripts/tests into a
// folder named for its stamp's area (scripts/tests/<area>/), with `git mv`, and rewrites what named it by place. Delete this file
// after it has run.
//
//   node scripts/sort-tests.js            move, rewrite, regenerate
//   node scripts/sort-tests.js --check    print what it would change; write nothing
//
// What is rewritten:
//   - relative require() specifiers of every script that loads a moved file, or is one;
//   - `__dirname` in a moved file becomes SORTED_TESTS_DIR, its parent, so every path built on it (fixtures, goldens, helpers)
//     holds, and the relative paths a moved file writes in a template or a plain string get the extra '../';
//   - a string that is a moved file's bare name, in the suite, gets its folder ('x.test.js' -> 'build/x.test.js');
//   - `scripts/tests/x.test.js` wherever it is written (docs, ledgers, duration and oracle records, CI lists, comments, regexes);
//   - a block of lines keyed by path that was sorted is sorted again, since the folder changes the order;
//   - `scripts/tests/*.test.js` globs outside the workflows;
//   - the few places that list scripts/tests or build a test's path from its name (PATCHES): each must still be there, or the
//     script stops and says which.
// Left as they are: the append-only approved-change lists, and any fixture whose hash a test pins.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { tokenize } = require('./tests/helpers/architecture.js');
const { readStamp } = require('./tests/helpers/test-stamp.js');

const SUITE_DIR = path.join(__dirname, '..');
const REPO = path.resolve(SUITE_DIR, '..', '..', '..');
const SUITE = path.relative(REPO, SUITE_DIR).split(path.sep).join('/');
const TESTS = `${SUITE}/scripts/tests`;
const SCOPE = ['plugins/model-apps', 'plugins/pcf', 'evals/model-apps', 'evals/pcf', 'shared', 'scripts', '.github'];
// The name a moved file gives its old folder. test-impact.js knows it, so --changed follows the paths built on it.
const FOLDER = 'SORTED_TESTS_DIR';
const HEADER = `const ${FOLDER} = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start`;

// Places that list the folder or build a test's path from its name: after the move they must look into the area folders. Each
// replacement keeps the number of lines, which resorted() relies on. `__dirname` in a moved file is rewritten after these.
const found = (folder, name) => `fs.readdirSync(${folder}, { recursive: true }).map((one) => path.join(${folder}, one)).find((one) => path.basename(one) === ${name})`;
const PATCHES = [
  {
    file: `${TESTS}/own-temp-folder.test.js`,
    find: [
      'const LONGEST_FILE = fs.readdirSync(__dirname)',
      "  .filter((name) => name.endsWith('.test.js'))",
      '  .sort((a, b) => b.length - a.length || a.localeCompare(b))',
      "  .find((name) => fs.readFileSync(path.join(__dirname, name), 'utf8').includes(\"require('./helpers/own-temp-folder.js')\"));",
    ].join('\n'),
    replace: [
      'const LONGEST_FILE = fs.readdirSync(__dirname, { recursive: true })',
      "  .filter((found) => found.endsWith('.test.js') && fs.readFileSync(path.join(__dirname, found), 'utf8').includes(\"require('../helpers/own-temp-folder.js')\"))",
      '  .map((found) => path.basename(found))',
      '  .sort((a, b) => b.length - a.length || a.localeCompare(b))[0];',
    ].join('\n'),
  },
  {
    file: `${TESTS}/route-oracle-build.test.js`,
    find: 'const file = path.join(__dirname, `route-oracle-check-${part}.test.js`);',
    replace: `const file = ${found('__dirname', '`route-oracle-check-${part}.test.js`')};`,
  },
  {
    file: `${TESTS}/zip-read-codec.test.js`,
    find: 'path.join(__dirname, `${name}.test.js`)],',
    replace: `${found('__dirname', '`${name}.test.js`')}],`,
  },
  {
    file: `${TESTS}/app-rerun-cli.test.js`,
    find: '...fs.readdirSync(tests).filter((n) => /^app-(rerun|create)[\\w.-]*\\.js$/.test(n)).map((n) => path.join(tests, n)),',
    replace: '...fs.readdirSync(tests, { recursive: true }).filter((n) => !/^(helpers|fixtures|golden)\\b/.test(n) && /^app-(rerun|create)[\\w.-]*\\.js$/.test(path.basename(n))).map((n) => path.join(tests, n)),',
  },
  {
    file: `${TESTS}/schedule-replay.test.js`,
    find: 'assert.ok(fs.existsSync(path.join(__dirname, name)), `${source} names',
    replace: 'assert.ok(fs.readdirSync(__dirname, { recursive: true }).some((one) => path.basename(one) === name), `${source} names',
  },
  {
    file: `${TESTS}/teardown-older-callers.test.js`,
    find: 'const SELF = new Set([path.basename(__filename), ',
    replace: "const SELF = new Set([path.relative(__dirname, __filename).split(path.sep).join('/'), ",
  },
  {
    file: `${TESTS}/helpers/bare-engine-swap.js`,
    find: '...suites.map((name) => path.join(tests, `${name}.test.js`))];',
    replace: `...suites.map((name) => require('node:fs').readdirSync(tests, { recursive: true }).map((one) => path.join(tests, one)).find((one) => path.basename(one) === \`\${path.basename(name)}.test.js\`))];`,
  },
  {
    file: `${TESTS}/helpers/configuration-foldb-bare.js`,
    find: "const pinFiles = () => fs.readdirSync(path.join(__dirname, '..')).filter((name) => PIN_FILE.test(name))",
    replace: "const pinFiles = () => fs.readdirSync(path.join(__dirname, '..'), { recursive: true }).map((name) => path.basename(name)).filter((name) => PIN_FILE.test(name))",
  },
  {
    file: `${TESTS}/helpers/configuration-recover-cases.js`,
    find: 'const pinFiles = () => fs.readdirSync(TESTS).filter((name) => PIN_FILE.test(name))',
    replace: 'const pinFiles = () => fs.readdirSync(TESTS, { recursive: true }).map((name) => path.basename(name)).filter((name) => PIN_FILE.test(name))',
  },
  {
    file: `${TESTS}/helpers/configuration-recover-cases.js`,
    find: "read = (name) => fs.readFileSync(path.join(TESTS, `${name}.test.js`), 'utf8')",
    replace: `read = (name) => fs.readFileSync(${found('TESTS', '`${name}.test.js`')}, 'utf8')`,
  },
  {
    file: `${TESTS}/helpers/op-closure-wide.js`,
    find: "return fs.readdirSync(TESTS).filter((f) => f.endsWith('.test.js')",
    replace: "return fs.readdirSync(TESTS, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.test.js')",
  },
  {
    file: `${TESTS}/helpers/capability-ledger.js`,
    find: 'return all.find((f) => f === own) ||',
    replace: "return all.find((f) => f === own || (f.startsWith('scripts/tests/') && f.endsWith(`/${own.slice('scripts/tests/'.length)}`))) ||",
  },
  {
    file: `${TESTS}/helpers/capability-ledger.js`,
    find: '  const own = `scripts/tests/${base}.test.js`;',
    replace: "  const own = [...facts.tests.keys()].find((f) => f.startsWith('scripts/tests/') && f.endsWith(`/${base}.test.js`));",
  },
];

function git(args) {
  const result = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 27 });
  if (result.status !== 0) throw new Error(`git ${args.slice(0, 3).join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The new relative specifier from `fromDir` to `target`, written as the old one was (with or without its extension).
function specifier(fromDir, target, old) {
  let out = path.posix.relative(fromDir, target);
  if (!out.startsWith('.')) out = `./${out}`;
  if (!/\.(js|cjs|mjs|json)$/.test(old)) out = out.replace(/\.(js|cjs|mjs|json)$/, '').replace(/\/index$/, '');
  return out;
}

// The string tokens that are the argument of require( ) or require.resolve( ).
function requireArguments(tokens) {
  const out = [];
  for (let k = 0; k < tokens.length; k += 1) {
    if (tokens[k].type !== 'name' || tokens[k].value !== 'require') continue;
    const at = tokens[k + 1]?.value === '.' && tokens[k + 2]?.value === 'resolve' ? k + 3 : k + 1;
    if (tokens[at]?.value === '(' && tokens[at + 1]?.type === 'string') out.push(tokens[at + 1]);
  }
  return out;
}

// The relative paths a moved file writes elsewhere than in a require(): 5 '../' from scripts/tests is the repository's root.
const REPOSITORY_UP = /^(\.\.\/){5}(?!\.\.\/)/;
const SIBLING = /^\.\/(helpers|fixtures|golden)\//;

// One script's new text, and whether it needs HEADER. `file` and the keys of `moved` are repository-relative posix names.
function rewriteScript(source, file, moved, present) {
  const here = moved.get(file);
  const inSuite = file.startsWith(`${TESTS}/`);
  const tokens = tokenize(source);
  const edits = [];
  const loads = new Set(requireArguments(tokens));
  for (const token of loads) {
    const spec = token.value;
    if (!spec.startsWith('.')) continue;
    const base = path.posix.join(path.posix.dirname(file), spec);
    const target = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, `${base}/index.js`].find((candidate) => present.has(candidate));
    // A prefix that is completed at run time (require('../../plugins/' + name)) is read as any other string, below.
    if (!target) loads.delete(token);
    if (!target || (!here && !moved.has(target))) continue;
    const next = specifier(path.posix.dirname(here || file), moved.get(target) || target, spec);
    edits.push([token.start + 1, token.end - 1, next]);
  }
  if (inSuite) {
    const names = new Map([...moved].map(([from, to]) => [path.posix.basename(from), to.slice(TESTS.length + 1)]));
    tokens.forEach((token, at) => {
      if (token.type !== 'string' || loads.has(token)) return;
      const name = token.value.replace(/^\.\//, '');
      // A path joined onto __dirname starts where it did (SORTED_TESTS_DIR); any other relative path is read from the file's folder.
      const fromFile = here && !(tokens[at - 1]?.value === ',' && tokens[at - 2]?.value === '__dirname');
      if (names.has(name)) edits.push([token.start + 1, token.end - 1, names.get(name)]);
      else if (fromFile && SIBLING.test(token.value)) edits.push([token.start + 1, token.end - 1, `../${token.value.slice(2)}`]);
      else if (fromFile && REPOSITORY_UP.test(token.value)) edits.push([token.start + 1, token.end - 1, `../${token.value}`]);
    });
  }
  let out = source;
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + text + out.slice(end);
  if (inSuite) {
    // `${SUITE}x.test.js`, where the file declares SUITE as the suite's scripts/tests/ folder.
    const areas = new Map([...moved].map(([from, to]) => [path.posix.basename(from), path.posix.basename(path.posix.dirname(to))]));
    for (const [, constant] of source.matchAll(new RegExp(`const (\\w+) = ['"]${escape(TESTS)}/['"];`, 'g'))) {
      out = out.replace(new RegExp(`\\$\\{${constant}\\}([\\w.-]+\\.test\\.js)`, 'g'), (whole, name) => (areas.has(name) ? `\${${constant}}${areas.get(name)}/${name}` : whole));
    }
  }
  if (!here) return { text: out, header: false };
  // Templates are not string tokens, so the relative paths in them are matched in the text.
  out = out.replace(/(?<!__dirname,\s*)`\.\/(helpers|fixtures|golden)\//g, '`../$1/').replace(/(?<!__dirname,\s*)`((?:\.\.\/){5})(?!\.\.\/)/g, '`../$1');
  // Which `__dirname` are the variable (not in a string or a comment, not a property as in `global.__dirname`): number each,
  // and see which numbers the tokenizer reads as such names.
  let n = 0;
  const marked = out.replace(/\b__dirname\b/g, () => `__dirname_${n++}_`);
  const read = tokenize(marked);
  const code = new Set(read.filter((token, at) => token.type === 'name' && read[at - 1]?.value !== '.' && !(read[at + 1]?.value === ':' && ['{', ','].includes(read[at - 1]?.value))).map((token) => token.value));
  n = 0;
  let used = false;
  out = out.replace(/\b__dirname\b/g, (word) => {
    if (!code.has(`__dirname_${n++}_`)) return word;
    used = true;
    return FOLDER;
  });
  if (used && source.includes(FOLDER)) throw new Error(`${file} already uses the name ${FOLDER}`);
  return { text: out, header: used };
}

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

function withHeader(text) {
  const first = text.indexOf('\n') + 1;
  return `${text.slice(0, first)}${HEADER}${eolOf(text)}${text.slice(first)}`;
}

// A line of a list or a table keyed by a string: `'x',`, `"x": 1,`, `{ file: "x", ... },`, `\`x\`,`.
const ENTRY_LINE = /^(\s*)(\{ file: )?(['"`])((?:(?!\3).)*)\3/;

// A new folder changes where a path sorts. Each run of entry lines that was sorted by key before, and whose lines changed, is
// sorted again (stably); commas stay where they were. `before` and `after` have the same lines, changed in place.
function resorted(before, after) {
  const eol = eolOf(after);
  const old = before.split(/\r?\n/);
  const lines = after.split(/\r?\n/);
  if (old.length !== lines.length) throw new Error('resorted() needs the same lines before and after');
  // `${MA}x` sorts by what MA holds, so constants the file declares as strings are put into the keys.
  const constants = new Map([...before.matchAll(/^const (\w+) = (['"])(.*?)\2;/gm)].map((match) => [match[1], match[3]]));
  const shape = (line) => {
    const match = ENTRY_LINE.exec(line);
    return match && { kind: `${match[1]}|${match[2] || ''}|${match[3]}`, key: match[4].replace(/\$\{(\w+)\}/g, (whole, name) => constants.get(name) ?? whole) };
  };
  let resortedAny = false;
  for (let start = 0; start < lines.length;) {
    const first = shape(old[start]);
    let end = start + 1;
    while (first && end < old.length && shape(old[end])?.kind === first.kind) end += 1;
    const run = old.slice(start, end);
    const sortedBefore = first && run.every((line, at) => at === 0 || shape(run[at - 1]).key <= shape(line).key);
    if (end - start > 1 && sortedBefore && run.some((line, at) => line !== lines[start + at])) {
      resortedAny = true;
      const commas = lines.slice(start, end).map((line) => /,\s*$/.test(line));
      const sorted = lines.slice(start, end)
        .map((line) => ({ line: line.replace(/,\s*$/, ''), key: shape(line).key }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      sorted.forEach((one, at) => { lines[start + at] = commas[at] ? `${one.line},` : one.line; });
    }
    start = end;
  }
  return resortedAny ? lines.join(eol) : after;
}

// Every `scripts/tests/<name>` of a moved file written in `text`, with any separator ('/', '\', '\\'), gets its area.
function rewritePaths(text, file, moved, pcfNames) {
  const areas = new Map([...moved].map(([from, to]) => [path.posix.basename(from), path.posix.basename(path.posix.dirname(to))]));
  const inPcf = file.startsWith('plugins/pcf/') || file.startsWith('evals/pcf/');
  const skip = (name, before) => !areas.has(name)
    // A path into another plugin names that plugin's own test of the same name.
    || /plugins[\\/]+(?!model-apps[\\/])[\w-]+[\\/]+(?:[\w.-]+[\\/]+)*$/.test(before)
    || (inPcf && pcfNames.has(name) && !/(?:model-apps|suite)[\\/]+$/.test(before));
  let out = text.replace(/\bscripts(\/|\\{1,4})tests\1([\w.-]+\.test\.js)/g, (whole, sep, name, offset, all) => (
    skip(name, all.slice(Math.max(0, offset - 120), offset)) ? whole : `scripts${sep}tests${sep}${areas.get(name)}${sep}${name}`));
  // In a regular expression: scripts\/tests\/x\.test\.js
  out = out.replace(/\bscripts\\\/tests\\\/((?:[\w-]|\\\.)+?)\\\.test\\\.js/g, (whole, stem, offset, all) => {
    const name = `${stem.replace(/\\\./g, '.')}.test.js`;
    return skip(name, all.slice(Math.max(0, offset - 120), offset)) ? whole : `scripts\\/tests\\/${areas.get(name)}\\/${stem}\\.test\\.js`;
  });
  // path.join(..., 'scripts', 'tests', 'x.test.js')
  out = out.replace(/(['"])scripts\1(\s*,\s*)\1tests\1\2\1([\w.-]+\.test\.js)\1/g, (whole, q, comma, name, offset, all) => (
    skip(name, all.slice(Math.max(0, offset - 120), offset)) ? whole : [`scripts`, 'tests', areas.get(name), name].map((part) => `${q}${part}${q}`).join(comma)));
  if (!file.startsWith('.github/')) {
    out = out.replace(new RegExp(`(${escape(SUITE)}/scripts/tests/|(?<![\\w/-])scripts/tests/)\\*\\.test\\.js`, 'g'), (whole, prefix) => (
      file.startsWith('plugins/model-apps/') || file.startsWith('evals/model-apps/') ? `${prefix}**/*.test.js` : whole));
  }
  return out;
}

// The approved-change lists are append-only: CI refuses an entry of the base commit that was edited, so their entries keep
// naming tests by the paths they had.
const APPEND_ONLY = new Set(['approved-changes.json', 'raw-post-500-changes.json', 'cumulative-data-fix.json'].map((name) => `${TESTS}/fixtures/${name}`));

function main(argv) {
  const check = argv.includes('--check');
  if (!check && git(['status', '--porcelain']).trim()) throw new Error('the tree is not clean: commit or stash first, so the move is one reviewable change');
  const present = new Set(git(['ls-files', '-z']).split('\0').filter(Boolean));
  const moved = new Map();
  for (const file of present) {
    if (!file.startsWith(`${TESTS}/`) || !file.endsWith('.test.js') || file.slice(TESTS.length + 1).includes('/')) continue;
    const { stamp } = readStamp(fs.readFileSync(path.join(REPO, file), 'utf8'));
    if (!stamp) throw new Error(`${file} has no valid stamp: there is no folder for it`);
    moved.set(file, `${TESTS}/${stamp.area}/${path.posix.basename(file)}`);
  }
  if (!moved.size) throw new Error('nothing to move: the tests are sorted already');
  const pcfNames = new Set([...present].filter((f) => f.startsWith('plugins/pcf/') && f.endsWith('.test.js')).map((f) => path.posix.basename(f)));

  // A fixture whose hash a test pins (frozen code copied for comparison) is left as it is, byte for byte.
  const pinned = new Set([...present].filter((file) => file.startsWith(`${SUITE}/`) && /\.(js|json)$/.test(file))
    .flatMap((file) => fs.readFileSync(path.join(REPO, file), 'utf8').match(/\b[0-9a-f]{64}\b/g) || []));
  const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

  const edited = new Map();
  for (const file of present) {
    if (!SCOPE.some((folder) => file.startsWith(`${folder}/`)) || /\/(vendor|_vendor-build)\//.test(file) || APPEND_ONLY.has(file)) continue;
    const bytes = fs.readFileSync(path.join(REPO, file));
    if (bytes.includes(0)) continue;
    const source = bytes.toString('utf8');
    if (Buffer.compare(Buffer.from(source, 'utf8'), bytes) !== 0) continue; // not UTF-8 text: rewriting it would change its bytes
    let out = source;
    const data = /\/(fixtures|golden|recordings)\//.test(file);
    if (data && (pinned.has(sha(bytes)) || pinned.has(sha(source.replace(/\r\n/g, '\n'))))) continue;
    // This file, fixtures, goldens and recordings are data: their paths are rewritten, their code is left as recorded.
    const script = /\.(js|cjs|mjs)$/.test(file) && !data && file !== `${SUITE}/scripts/sort-tests.js`;
    for (const patch of PATCHES.filter((one) => one.file === file)) {
      const [find, replace] = [patch.find, patch.replace].map((text) => text.replace(/\n/g, eolOf(out)));
      if (!out.includes(find)) throw new Error(`${file} no longer holds ${JSON.stringify(patch.find)}: update PATCHES in sort-tests.js`);
      out = out.replace(find, () => replace);
    }
    const patched = out;
    let header = false;
    if (script) ({ text: out, header } = rewriteScript(out, file, moved, present));
    if (file !== `${SUITE}/scripts/sort-tests.js`) out = rewritePaths(out, file, moved, pcfNames);
    if (out !== patched && !file.endsWith('.md')) out = resorted(patched, out);
    if (header) out = withHeader(out);
    if (out !== source) edited.set(file, out);
  }
  // pcf holds verbatim copies of some of the suite's helpers (scripts/validate-plugin-copies.js): each takes its source's new text.
  for (const set of require(path.join(REPO, 'scripts', 'validate-plugin-copies.js')).COPY_SETS) {
    for (const { source, copy } of set.verbatim || []) if (edited.has(source)) edited.set(copy, edited.get(source));
  }

  const byArea = {};
  for (const to of moved.values()) {
    const area = path.posix.basename(path.posix.dirname(to));
    byArea[area] = (byArea[area] || 0) + 1;
  }
  process.stdout.write(`${moved.size} files to move (${Object.entries(byArea).map(([area, n]) => `${area} ${n}`).join(', ')}); ${edited.size} files to rewrite\n`);
  if (check) {
    for (const file of [...edited.keys()].filter((f) => !moved.has(f)).sort()) process.stdout.write(`  ${file}\n`);
    return;
  }
  // The repository's .gitignore ignores every folder named `build/`, so scripts/tests/build would be ignored, and a new test
  // in it silently left out of every commit. It is taken back out of the ignore rules before anything moves into it.
  const folders = [...new Set([...moved.values()].map((to) => path.posix.dirname(to)))];
  const ignored = folders.filter((folder) => spawnSync('git', ['check-ignore', '-q', '--no-index', `${folder}/new.test.js`], { cwd: REPO }).status === 0);
  if (ignored.length) {
    const ignoreFile = path.join(REPO, '.gitignore');
    const held = fs.readFileSync(ignoreFile, 'utf8');
    const eol = held.includes('\r\n') ? '\r\n' : '\n';
    const lines = ['# Test folders named for their area (evals/model-apps/suite), which the rules above would ignore.', ...ignored.map((folder) => `!/${folder}/`)];
    fs.writeFileSync(ignoreFile, `${held}${held.endsWith('\n') ? '' : eol}${lines.join(eol)}${eol}`);
    const still = ignored.filter((folder) => spawnSync('git', ['check-ignore', '-q', '--no-index', `${folder}/new.test.js`], { cwd: REPO }).status === 0);
    if (still.length) throw new Error(`.gitignore still ignores ${still.join(', ')}`);
  }
  for (const folder of folders) {
    fs.mkdirSync(path.join(REPO, folder), { recursive: true });
    const files = [...moved].filter(([, to]) => path.posix.dirname(to) === folder).map(([from]) => from);
    // In groups, so that one command line stays within Windows' limit.
    for (let at = 0; at < files.length; at += 100) git(['mv', '--', ...files.slice(at, at + 100), `${folder}/`]);
  }
  for (const [file, text] of edited) fs.writeFileSync(path.join(REPO, moved.get(file) || file), text);
  // What is generated from the file names and from the code is generated again.
  for (const generator of [['test-stamps.js', '--write'], ['architecture-map.js', '--write'], ['operations-catalog.js', '--write']]) {
    const result = spawnSync(process.execPath, [path.join('scripts', 'tests', 'helpers', generator[0]), generator[1]], { cwd: SUITE_DIR, stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${generator[0]} ${generator[1]} failed`);
  }
  git(['add', '-u']);
  if (ignored.length) git(['add', '.gitignore']);
  process.stdout.write(git(['-c', 'diff.renameLimit=10000', 'diff', '--cached', '--shortstat', '-M30%']));
  process.stdout.write('Staged. Review, run the whole suite (node scripts/run-tests.js), then commit.\n');
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
