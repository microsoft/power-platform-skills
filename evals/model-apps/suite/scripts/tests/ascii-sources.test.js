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
// The exceptions are listed in the tool, each with why. The vendored SDK files are not among them: the vendor build writes them in
// ASCII (its banner included), so they are held like any other file, and this guard also checks they are still the pinned bytes.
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

// Named here, not taken from the exceptions: an empty list must not make this check pass vacuously.
const VENDORED_SDK = [
  'plugins/model-apps/scripts/vendor/cds-maker-sdk.v2.core.cjs',
  'plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs',
  'plugins/pcf/scripts/vendor/cds-maker-sdk.v2.core.cjs',
];

test('the vendored SDK files are ASCII, are not excepted, and are still the pinned bytes', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.provenance.json'), 'utf8'));
  for (const rel of VENDORED_SDK) {
    assert.equal(exceptionFor(rel), null, `${rel} is not an exception`);
    const pinned = provenance.files[path.posix.basename(rel)];
    assert.ok(pinned, `${rel} is pinned in the provenance`);
    const bytes = fs.readFileSync(path.join(REPO_ROOT, rel));
    assert.equal(hasNonAscii(bytes), false, `${rel} is ASCII`);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), pinned.sha256, `${rel} is byte-identical to its pin`);
  }
});
