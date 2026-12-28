'use strict';
// A review-only text check of what the strict page tooling adds to this public repository: no wording that only makes sense next to a
// private document (a label such documents give), and no pointer a reader outside cannot follow (an internal host, a private working
// folder, a private document's file name). It is no gate and no hook: strict-page-wording.test.js runs it over the strict page
// files as they are and, when STRICT_PAGE_WORDING_BASE names the revision the tooling was changed from, over the text changed since
// then and the commit messages after it. Both matchers are put together at run time, so this file never holds what it looks for.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const word = (...parts) => parts.join('');
// A label private documents give and public text must not lean on.
const PHRASES = [new RegExp(word('accept', 'ance', '\\s+', 'sheet'), 'i')];
// A pointer a reader outside cannot follow: an internal host, a private working folder, a private document named by its own file name.
const POINTERS = [
  new RegExp(word('\\.', 'ghe', '\\.', 'com\\b'), 'i'),
  new RegExp(word('session', '-state[\\\\/]'), 'i'),
  new RegExp(word('\\b(?:design|ruling|review|build|owner-decision|lookahead|redesign)', '-pr[A-Z]', '-[\\w-]+\\.md\\b')),
];

/**
 * Every hit in `text` (`source` names where it came from): [rejection]. `P`: helpers/strict-page-rules.js plan; each matcher family is
 * asked of the plan before it is used, so an omitted family is never run over the text.
 */
function scan(text, { P, source }) {
  const out = [];
  const lines = String(text).split(/\r?\n/);
  const families = [['word.phrase', PHRASES], ['word.pointer', POINTERS]].filter(([id]) => P.on(id));
  lines.forEach((line, i) => {
    for (const [id, list] of families) {
      if (list.some((re) => re.test(line))) out.push(P.reject(id, { event: `${source}:${i + 1}`, side: 'text', why: line.trim().slice(0, 200) }));
    }
  });
  return out;
}

const git = (cwd, args) => childProcess.execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const top = (cwd) => git(cwd, ['rev-parse', '--show-toplevel']).trim();

/** The strict page files of this checkout, as they are (helpers and tests), each { source, text }. */
function currentFiles(testsDir) {
  const helpers = path.join(testsDir, 'helpers');
  const named = (dir) => fs.readdirSync(dir).filter((n) => /^strict-page-.*\.js$/.test(n)).sort().map((n) => path.join(dir, n));
  return [...named(helpers), ...named(testsDir)].map((f) => ({ source: path.relative(testsDir, f).replace(/\\/g, '/'), text: fs.readFileSync(f, 'utf8') }));
}

/**
 * What changed since `base`, as text a reader sees: each added line of the diff (with the name of its file), every changed file name, and
 * every commit message after `base`. Untracked files of the checkout are read whole.
 */
function changedText(cwd, base) {
  const root = top(cwd);
  const out = [];
  const diff = git(root, ['diff', '--no-color', '--unified=0', base, '--']);
  let file = null;
  for (const line of diff.split('\n')) {
    const m = /^\+\+\+ b\/(.*)$/.exec(line);
    if (m) { file = m[1]; out.push({ source: `name ${file}`, text: file }); continue; }
    if (line.startsWith('+') && !line.startsWith('+++') && file) out.push({ source: file, text: line.slice(1) });
  }
  for (const f of git(root, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
    out.push({ source: `name ${f}`, text: f });
    out.push({ source: f, text: fs.readFileSync(path.join(root, f), 'utf8') });
  }
  const messages = git(root, ['log', '--format=%H%n%B%x00', `${base}..HEAD`]).split('\0').map((m) => m.trim()).filter(Boolean);
  for (const m of messages) out.push({ source: `message ${m.slice(0, 12)}`, text: m.split('\n').slice(1).join('\n') });
  return out;
}

/** The lines of one file at one revision (`git show <rev>:<path>`), for a historical input that is never committed as a fixture. */
const linesAt = (cwd, rev, file) => git(top(cwd), ['show', `${rev}:${file}`]).split(/\r?\n/);

module.exports = { scan, currentFiles, changedText, linesAt, PHRASES, POINTERS };
