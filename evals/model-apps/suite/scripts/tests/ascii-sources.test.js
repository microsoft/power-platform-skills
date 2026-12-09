'use strict'; // @test area=architecture layer=unit kind=guard
// The shipped model-apps JavaScript is ASCII. V8 holds a script's source as a one-byte string only when every character is
// Latin-1, and Node reads a module as UTF-8, so one em dash in a comment made the whole source a two-byte string for as long as
// its functions live: about twice the memory the engine's sources need. helpers/ascii-sources.js writes a non-ASCII character in
// an ordinary string or untagged template as an escape of the same character, and replays reviewed comment rewrites (its
// manifest); this guard keeps every file in its scope ASCII: the engine, the host scripts, the hooks, and the files pcf copies
// from model-apps.
// To fix a failure, follow plugins/model-apps/AGENTS.md, "ASCII-only sources": run the tool's --check from the repository root;
// write by hand in ASCII what it refuses (a regular expression, a tagged template, a JSDoc block or a comment that looks like a
// directive), or review a comment rewrite with --propose and add its manifest line; commit that as the input; then run --write,
// --check and --verify <input commit>, and commit what --write changed (the pcf copies with it) as a commit of its own.
//
// The exceptions are listed in the tool, each with why; the vendored SDK files are among them because they are pinned by their
// SHA-256 and change only through the vendor build, so this guard also checks they are still byte for byte what was pinned.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT, PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { scopeFiles, exceptionFor, EXCEPTIONS } = require('./helpers/ascii-sources.js');

const hasNonAscii = (buf) => buf.some((byte) => byte > 0x7f);
const files = scopeFiles(REPO_ROOT);

test('every shipped .js / .cjs / .mjs file in scope is ASCII, but for the listed exceptions', () => {
  assert.ok(files.length > 900, `the scope is found (${files.length} files)`);
  const offenders = [];
  for (const rel of files) {
    if (exceptionFor(rel)) continue;
    const buf = fs.readFileSync(path.join(REPO_ROOT, rel));
    const at = buf.findIndex((byte) => byte > 0x7f);
    if (at >= 0) offenders.push(`${rel}:${buf.subarray(0, at).toString('latin1').split('\n').length}`);
  }
  assert.deepEqual(offenders, [], 'run `node evals/model-apps/suite/scripts/tests/helpers/ascii-sources.js --check` from the repository root, write what it refuses in ASCII by hand (or review it with --propose), commit that input, then --write and commit its output on its own (plugins/model-apps/AGENTS.md, "ASCII-only sources")');
});

test('every exception is still needed: it exists and still holds a non-ASCII byte', () => {
  for (const e of EXCEPTIONS) {
    const held = e.path ? [e.path] : files.filter((rel) => rel.startsWith(e.prefix));
    assert.ok(held.length > 0, `${e.path || e.prefix} is in scope`);
    assert.ok(held.some((rel) => hasNonAscii(fs.readFileSync(path.join(REPO_ROOT, rel)))), `${e.path || e.prefix} still holds a non-ASCII byte (else remove the exception)`);
  }
});

test('the vendored SDK files the guard leaves as they are are still the pinned bytes', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.provenance.json'), 'utf8'));
  for (const e of EXCEPTIONS.filter((x) => x.path && x.path.includes('/vendor/'))) {
    const pinned = provenance.files[path.posix.basename(e.path)];
    assert.ok(pinned, `${e.path} is pinned in the provenance`);
    const bytes = fs.readFileSync(path.join(REPO_ROOT, e.path));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pinned.sha256, `${e.path} is byte-identical to its pin`);
  }
});
