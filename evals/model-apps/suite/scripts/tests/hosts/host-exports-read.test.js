'use strict'; // @test area=hosts layer=unit kind=guard
// A TRIPWIRE on what the Node host's modules export (scripts/host/**): every exported name is read by some other file.
//
// WHY. An export no file reads is a promise nobody holds the module to. It reads as part of the module's surface, it outlives the
// code it was added for, and whoever changes it must first prove that nothing depends on it. The host's modules compose the ports a
// run is given, so their surface is kept to what is used: a constant or a helper only its own module reads is not exported.
//
// HOW. Every module here ends with one `module.exports = { … };` object; its top-level keys are the exported names. A name is read
// when it appears as a whole word in any OTHER .js file of this plugin (tests included: a test reaches a module's internals through
// its exports, so an export only a test reads is kept), of pcf, or of the repository's evaluation code.
//
// KNOWN LIMITS. A mention in a comment, or another identifier with the same name, counts as a read: this can miss an unread export
// and never reports a read one. A member reached only by a computed key (`host[name]`) is not seen as read; none is today.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT, REPO_ROOT: MODEL_APPS_REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// The plugin's own lexer: blanks comments, strings, templates and regular expressions and keeps every offset, so text inside one
// is never read as an export.
const { blankLiterals } = require('../../../../../../plugins/model-apps/engine/features/pages/source-literals.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const REPO_ROOT = path.resolve(MODEL_APPS_REPO_ROOT, '.');
const HOST_DIR = path.join(PLUGIN_ROOT, 'scripts', 'host');
// Generated bundles and installed packages are not readers of the host's modules.
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', '.git']);

// Modules that moved here from scripts/lib keeping the export statement their old path had: an engine module's (or the vendored SDK's) names spread with the
// Node pieces bound in, or the object an engine factory returns. That statement is the shape their importers were promised (and what
// Node's CommonJS name detection offers an `import` of them), so it is kept as it was rather than written out key by key: a spread
// follows the engine module's names as they change, and writing them out would make this check demand that every engine name
// nobody reads through the binding be dropped — a change of surface, not of form. Each must still be one this check cannot read,
// and must be under scripts/host, so the list cannot go stale.
const BINDING_SHAPED = new Set([
  'scripts/host/ai-app-settings.js',
  'scripts/host/app-components.js',
  'scripts/host/app-spec.js',
  'scripts/host/content-hash.js',
  'scripts/host/maker-sdk.js',
  'scripts/host/page-bindings.js',
  'scripts/host/power-apps-service-client.js',
  'scripts/host/retry-policy.js',
  'scripts/host/sdk-build.js',
  'scripts/host/sdk-bundle.js',
  'scripts/host/sdk-first.js',
  'scripts/host/sdk-http-client.js',
  'scripts/host/workspace-configuration-memory.js',
]);

// Names that modules moved here from scripts/lib unchanged still export although nothing else reads them. Moving a module keeps its
// surface as it was (dropping a name is a change of surface, made apart from a move), so each is listed here by module and name, and
// must still be exported and still unread, so the list cannot go stale.
const KEPT_UNREAD = new Set([
  'scripts/host/app-operation-lease.js: canonicalAppOf',
]);

// The listed modules the walk of scripts/host did not meet. An exemption outliving its module (deleted, renamed or moved back) would
// silently exempt whatever later takes that path, so each must name a module that is there.
function staleExemptions(listed, seen) {
  return [...listed].filter((relative) => !seen.has(relative)).sort();
}

test('an exemption naming a module the host folder does not have is reported', () => {
  const listed = new Set(['scripts/host/a.js', 'scripts/host/gone.js']);
  assert.deepEqual(staleExemptions(listed, new Set(['scripts/host/a.js', 'scripts/host/b.js'])), ['scripts/host/gone.js']);
  assert.deepEqual(staleExemptions(listed, new Set(['scripts/host/a.js', 'scripts/host/gone.js'])), []);
});

function sourcesUnder(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!SKIPPED_DIRS.has(entry.name)) sourcesUnder(path.join(dir, entry.name), out); } else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) out.push(path.join(dir, entry.name));
  }
  return out;
}

// The exported names of a module's source, from its closing object:
//   module.exports = { makeThing, publicName: localName, table: Object.freeze({ one, two }) };
//   module.exports = {
//     makeThing,
//     publicName: other.localName,
//   };
// Only the top level is split (a comma inside a nested bracket belongs to a value), and a key is what stands before its ':'.
// Returns null for any other form — a spread, no such object, or an export made beside it (OTHER_EXPORTS, or a second whole
// assignment) — so a module that stops exporting this way is reported rather than read as exporting less than it does.
const OTHER_EXPORTS = [
  /\bmodule\s*\.\s*exports\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*=(?!=)/, // module.exports.x = …   module.exports['x'] = …
  /(?<![.\w$])exports\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*=(?!=)/, // exports.x = …
  /\bObject\s*\.\s*(?:assign|defineProperty|defineProperties)\s*\(\s*(?:module\s*\.\s*)?exports\b/, // Object.assign(module.exports, …)
];
function exportedNames(text) {
  const source = blankLiterals(text);
  if (OTHER_EXPORTS.some((form) => form.test(source)) || (source.match(/\bmodule\s*\.\s*exports\s*=(?!=)/g) || []).length !== 1) return null;
  const at = source.lastIndexOf('\nmodule.exports = {');
  if (at < 0) return null;
  const open = source.indexOf('{', at);
  const entries = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if ('{[('.includes(ch)) depth += 1;
    else if ('}])'.includes(ch)) {
      depth -= 1;
      if (depth === 0) { entries.push(source.slice(from, i)); break; }
    } else if (ch === ',' && depth === 1) { entries.push(source.slice(from, i)); from = i + 1; }
  }
  if (depth !== 0) return null;
  const names = entries.map((entry) => entry.trim()).filter(Boolean).map((entry) => entry.split(':')[0].trim());
  return names.every((name) => /^[A-Za-z_$][\w$]*$/.test(name)) ? names : null;
}

test('the reader of a module\'s exports takes shorthand, renamed and nested entries, on one line or several, and refuses another form', () => {
  assert.deepEqual(exportedNames("const a = 1;\nmodule.exports = { a, b: c, table: Object.freeze({ one, two }), list: [1, 2] };\n"), ['a', 'b', 'table', 'list']);
  assert.deepEqual(exportedNames("x();\nmodule.exports = {\n  a,\n  b: other.c,\n};\n"), ['a', 'b']);
  assert.deepEqual(exportedNames("// module.exports = { old };\nconst a = 1;\nmodule.exports = { a };\n"), ['a']);
  assert.equal(exportedNames("x();\nmodule.exports = { ...other, a };\n"), null);
  assert.equal(exportedNames("x();\nmodule.exports = make();\n"), null);
  assert.equal(exportedNames("x();\nexports.a = 1;\n"), null);
  // An export made beside the closing object would not be among its keys, so the module is reported, not read short.
  for (const beside of ['module.exports.b = 1;', "module.exports['b'] = 1;", 'exports.b = 1;', 'Object.assign(module.exports, { b });', "Object.defineProperty(module.exports, 'b', { value: 1 });"]) {
    assert.equal(exportedNames(`const a = 1;\nmodule.exports = { a };\n${beside}\n`), null, beside);
    assert.equal(exportedNames(`const a = 1;\n${beside}\nmodule.exports = { a };\n`), null, `${beside} before the object`);
  }
  assert.equal(exportedNames("module.exports = first;\nmodule.exports = { a };\n"), null, 'a second whole assignment');
  // Text in a comment or a string is not an export, and a comparison is not an assignment.
  assert.deepEqual(exportedNames("// module.exports.b = 1;\nconst s = 'module.exports.c = 1; exports.d = 2';\nif (module.exports.e === 1) s();\nmodule.exports = { a };\n"), ['a']);
});

test('every name a scripts/host module exports is read by another file of the plugin, of pcf or of the evaluation code', () => {
  const modules = sourcesUnder(HOST_DIR);
  assert.ok(modules.length > 40, 'the host folder is read');
  // name -> the modules that export it -> whether another file reads it.
  const exported = new Map();
  const unreadable = [];
  const seen = new Set();
  for (const file of modules) {
    const names = exportedNames(fs.readFileSync(file, 'utf8'));
    const relative = path.relative(PLUGIN_ROOT, file).split(path.sep).join('/');
    seen.add(relative);
    if (BINDING_SHAPED.has(relative)) { assert.equal(names, null, `${relative} now ends with one readable module.exports object: take it off BINDING_SHAPED`); continue; }
    if (names === null) { unreadable.push(relative); continue; }
    for (const name of names) {
      if (!exported.has(name)) exported.set(name, new Map());
      exported.get(name).set(file, false);
    }
  }
  assert.deepEqual(unreadable, [], 'each host module ends with one module.exports object this check can read');
  assert.deepEqual(staleExemptions(BINDING_SHAPED, seen), [], 'take a module that is no longer under scripts/host off BINDING_SHAPED');

  const readers = [
    ...['scripts', 'engine', 'hooks', 'skills'].flatMap((dir) => sourcesUnder(path.join(PLUGIN_ROOT, dir))),
    ...sourcesUnder(path.join(REPO_ROOT, 'plugins', 'pcf')),
    ...sourcesUnder(path.join(REPO_ROOT, 'evals')),
  ];
  for (const file of readers) {
    // This file's own examples and messages are not a use of anything.
    if (file === __filename) continue;
    const words = new Set(fs.readFileSync(file, 'utf8').match(/[A-Za-z_$][\w$]*/g));
    for (const [name, owners] of exported) {
      if (!words.has(name)) continue;
      for (const owner of owners.keys()) if (owner !== file) owners.set(owner, true);
    }
  }
  const unread = [];
  for (const [name, owners] of exported) {
    for (const [owner, read] of owners) if (!read) unread.push(`${path.relative(PLUGIN_ROOT, owner).split(path.sep).join('/')}: ${name}`);
  }
  assert.deepEqual([...KEPT_UNREAD].filter((entry) => !unread.includes(entry)).sort(), [], 'take a name that is read now, or no longer exported, off KEPT_UNREAD');
  assert.deepEqual(unread.filter((entry) => !KEPT_UNREAD.has(entry)).sort(), [], 'stop exporting a name only its own module reads (or delete it, if nothing reads it at all)');
});
