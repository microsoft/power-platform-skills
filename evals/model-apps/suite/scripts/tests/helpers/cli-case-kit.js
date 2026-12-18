'use strict';
// Small builders for the per-script characterization cases (helpers/cli-characterization.js runCases). Every input a case needs is
// written into the run's own folder by its `setup`, from the committed samples and evaluation fixtures or as a small invalid mutation,
// so no case reads or writes anything a sibling case or the repository depends on.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BOM = '\uFEFF';

/**
 * A committed input as every system sees it. A Windows checkout with core.autocrlf=true has CRLF where Linux and macOS have LF, and
 * the scripts report sizes, digests and offsets of what they read, so every committed text input reaches a script with LF endings
 * (a file committed with CRLF too: the recording is of the script, not of how the file was committed). Bytes that are not UTF-8 text
 * are passed through unchanged.
 */
function committed(from) {
  const buf = fs.readFileSync(from);
  const text = buf.toString('utf8');
  if (text.includes('\0') || !Buffer.from(text, 'utf8').equals(buf)) return buf;
  return text.replace(/\r\n/g, '\n');
}

/** Writes `text` at `rel` under the run's folder (making its folders) and answers the absolute path. */
function write(ctx, rel, text) {
  const file = path.join(ctx.run, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** Copies a committed file (an absolute path) to `rel` under the run's folder and answers the new path. */
function copy(ctx, from, rel) {
  return write(ctx, rel, committed(from));
}

/** Copies a committed folder's files, recursively and hidden ones included, to `rel` under the run's folder. */
function copyDir(ctx, from, rel) {
  for (const f of filesUnder(from, /./)) copy(ctx, path.join(from, f), path.posix.join(rel, f));
  return path.join(ctx.run, rel);
}

/** The same file with a UTF-8 byte order mark in front: what Notepad and PowerShell 5.1's `Out-File -Encoding utf8` write. */
function withBom(ctx, from, rel) {
  return write(ctx, rel, BOM + committed(from));
}

/** Files under `dir` (recursively, hidden ones included) whose name matches `re`, as paths relative to `dir` with '/', sorted. */
function filesUnder(dir, re) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (re.test(e.name)) out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * Committed files under `dir` whose name matches `re`, in the same form as filesUnder. Asked of git rather than walked:
 * a folder that something makes and removes under the genpage fixtures while the suite runs (capture-fixture.test.js once did, with
 * `2-capture-cli-test-<timestamp>`; it now captures into a tree of its own) is a race a walk loses (ENOENT when the case copies a page already removed). Only committed
 * fixtures are the corpus the goldens record, so an untracked folder is not a case either way.
 */
function committedFilesUnder(dir, re) {
  const listed = execFileSync('git', ['ls-files', '-z', '--', '.'], { cwd: dir, encoding: 'utf8' }).split('\0').filter(Boolean);
  return listed.filter((rel) => re.test(path.posix.basename(rel))).sort();
}

/**
 * The command-line contract cases of one script: `[label, argv, extra?]` rows become cases with the id `contract/<label>`.
 * `extra` may carry setup, env or a preload, like any case.
 */
function contract(script, rows, common = {}) {
  return rows.map(([label, argv, extra = {}]) => ({ ...common, ...extra, script, id: `contract/${label}`, argv }));
}

module.exports = { BOM, committed, write, copy, copyDir, withBom, filesUnder, committedFilesUnder, contract };
