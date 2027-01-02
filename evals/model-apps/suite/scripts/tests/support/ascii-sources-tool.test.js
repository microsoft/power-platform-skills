'use strict'; // @test area=support layer=unit kind=guard
// The proof of helpers/ascii-sources.js, the tool that writes the shipped model-apps sources in ASCII (ascii-sources.test.js
// is the guard that keeps them so), built to its boundary (plugins/model-apps/AGENTS.md, "ASCII-only sources"): escape ordinary
// literals; replay only reviewed comment rewrites; refuse everything whose meaning depends on a consumer, a tag or a tooling
// directive. Most cases are planted sources and planted repositories, so they run without the plugin:
// - what the tool writes for a string and an untagged template, and that it evaluates to the same values;
// - one planted case per refusal: each is refused even when every comment rewrite is approved, and the source is left as it was;
// - one planted case per finding of the comparison, each asserting its rule's own message (removing the rule turns it red);
// - the planner on planted repositories: each refusal writes no file, a stale approval, a real pcf subset copy that drifts,
//   line-ending drift Git does not show, an omitted rewrite, an invalid byte, a staged mode change, a copy pair with a missing
//   end, a checkout filter that acts only on the output, a rewrite that changes Git's text-or-binary class, the comparison
//   gate reached through the planner, and the exact reviewed output passing with a rerun that writes nothing;
// (ascii-sources-sites.test.js holds the seven sites of the real tree that were written in ASCII by hand.)
// These cases are a sample of what can go wrong, not an exhaustive proof.
// This file is ASCII too: every non-ASCII character in it is written as an escape.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { REPO_ROOT } = require('../helpers/plugin-root.js');
const tool = require('../helpers/ascii-sources.js');

const { rewriteSource, compareSources, COMMENT_SPELLING, EXCEPTIONS, MANIFEST_PATH, approvalWhy, parseManifest } = tool;

const ELLIPSIS = '\u2026';
const DASH = '\u2014';
const E_ACUTE = '\u00e9';
const GRIN = '\u{1f600}';
const P = 'planted.js';
const APPROVE_ALL = { approve: () => null };
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// What a planted CommonJS source leaves in `module.exports`, run in a fresh context.
function exportsOf(source) {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports });
  return module.exports;
}

function rewritten(source, options = APPROVE_ALL) {
  const r = rewriteSource(source, P, options);
  assert.deepEqual(r.refusals, [], 'the planted source is rewritten without a refusal');
  assert.ok(!/[^\x00-\x7f]/.test(r.text), 'the rewrite is ASCII');
  assert.equal(rewriteSource(r.text, P, options).text, r.text, 'a second run changes nothing');
  assert.deepEqual(compareSources(source, r.text), [], 'the rewrite compares equal to the original');
  return r.text;
}

test('a string and an untagged template: each character becomes its escape, and every value is the same', () => {
  const source = `module.exports = { s: 'x ${DASH} y', t: \`n \${1} ${ELLIPSIS} ${GRIN}\`, d: "${E_ACUTE}", n: \`a\${\`${DASH}\`}\` };\n`;
  const out = rewritten(source, {});
  assert.equal(out, "module.exports = { s: 'x \\u2014 y', t: `n ${1} \\u2026 \\u{1f600}`, d: \"\\u00e9\", n: `a${`\\u2014`}` };\n");
  assert.deepEqual({ ...exportsOf(out) }, { ...exportsOf(source) });
});

test('a comment is rewritten only with an approval of exactly these input and output bytes', () => {
  const source = `// a ${DASH} b ${ELLIPSIS} c\nmodule.exports = '${E_ACUTE}';\n`;
  const want = "// a - b ... c\nmodule.exports = '\\u00e9';\n";
  const byDefault = rewriteSource(source, P);
  assert.equal(byDefault.text, source);
  assert.match(byDefault.refusals.map((x) => x.why).join('\n'), /^no manifest was given/m);
  const unapproved = rewriteSource(source, P, { approve: (i, o) => approvalWhy([], P, i, o) });
  assert.equal(unapproved.text, source);
  assert.match(unapproved.refusals.map((x) => x.why).join('\n'), /^a comment rewrite nobody has reviewed/m);
  const line = `${sha(source)} ${sha(want)} ${P}`;
  const approved = (text) => rewriteSource(text, P, { approve: (i, o) => approvalWhy(parseManifest(`# note\n${line}\n`).entries, P, i, o) });
  assert.equal(approved(source).text, want);
  assert.deepEqual(approved(source).comments, [{ line: 1, before: `// a ${DASH} b ${ELLIPSIS} c`, after: '// a - b ... c' }]);
  // The same approval on other bytes of the file, and another approved output for these bytes.
  const changed = source.replace("'", '"').replace("';", '";');
  assert.match(approved(changed).refusals.map((x) => x.why).join('\n'), /^the manifest approves other bytes of this file/m);
  const other = rewriteSource(source, P, { approve: (i, o) => approvalWhy(parseManifest(`${sha(source)} ${sha('x')} ${P}`).entries, P, i, o) });
  assert.match(other.refusals.map((x) => x.why).join('\n'), /^the manifest approves another output for these bytes/m);
  // An approval of these exact bytes for another path approves nothing here.
  const elsewhere = rewriteSource(source, P, { approve: (i, o) => approvalWhy(parseManifest(`${sha(source)} ${sha(want)} other.js`).entries, P, i, o) });
  assert.match(elsewhere.refusals.map((x) => x.why).join('\n'), /^a comment rewrite nobody has reviewed/m);
  assert.deepEqual(parseManifest('abc planted.js\n').problems.length, 1, 'a line that is not two digests and a path is a problem');
});

test('the comment table: sequences win over single characters, the result is plain ASCII, and no spelling can end a block comment', () => {
  const out = rewritten(`/* fa\u00e7ade; n\u00b2; idle \u2500\u2500\u25b6 open; 1\u20137; a \u2192 b; x \u2208 S; \u00a714 */\nmodule.exports = 1;\n`);
  assert.equal(out, '/* facade; n^2; idle --> open; 1-7; a -> b; x in S; section 14 */\nmodule.exports = 1;\n');
  for (const [ch, spelling] of Object.entries(COMMENT_SPELLING)) {
    const at = `U+${ch.codePointAt(0).toString(16)}`;
    assert.ok(!/[^\x00-\x7f]/.test(spelling), `${at} is spelled in ASCII`);
    assert.ok(spelling.length > 0 && !spelling.includes('*/') && !spelling.startsWith('/') && !spelling.endsWith('*'), `${at}: ${JSON.stringify(spelling)}`);
  }
});

// [name, source, the refusal's own message]. Every comment rewrite is approved here, so each refusal is the rule's own; every
// case also asserts the source is left as it was.
const REFUSALS = [
  // Regular expressions and tagged templates: refused whatever reads them, with no analysis of the receiver, the tag or its binding.
  ['a regular expression whose .test() is read', `module.exports = /a${E_ACUTE}/.test('x');`, /^in a regular expression literal: an escape changes its \.source/],
  ['a regular expression moved under another receiver (.source read)', `const r = /caf${E_ACUTE}/;\nmodule.exports = r.source;`, /^in a regular expression literal/],
  ['a regular expression with the u flag, above the BMP', `module.exports = /${GRIN}+/u;`, /^in a regular expression literal/],
  ['a String.raw template', `module.exports = String.raw\`a${ELLIPSIS}\`;`, /^in the text of a tagged template/],
  ['String.raw written through an alias', `const S = String;\nS.raw = (s) => s.raw.join('|');\nmodule.exports = String.raw\`a${ELLIPSIS}\`;`, /^in the text of a tagged template/],
  ['String.raw written through a qualified name', `globalThis.String.raw = (s) => s.raw.join('|');\nmodule.exports = String.raw\`a${ELLIPSIS}\`;`, /^in the text of a tagged template/],
  ['a template with any other tag', `module.exports = tag\`a${ELLIPSIS}\`;`, /^in the text of a tagged template/],
  ['a tagged template inside a substitution of an untagged one', `module.exports = \`x\${tag\`${E_ACUTE}\`}\`;`, /^in the text of a tagged template/],
  // JSDoc blocks, whatever they hold.
  ['a JSDoc block of prose', `/** a ${DASH} b */\nmodule.exports = 1;`, /^in a JSDoc block \(\/\*\* \.\.\. \*\/\)/],
  ['a JSDoc type with a quoted brace', `/** @type {'}' | '${DASH}'} */\nmodule.exports = 1;`, /^in a JSDoc block/],
  ['a multiline JSDoc type', `/**\n * @param {{\n *   a: '${DASH}',\n * }} x\n */\nmodule.exports = (x) => x;`, /^in a JSDoc block/],
  ['a JSDoc pragma argument', `/** @jsxImportSource caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a JSDoc block/],
  ['an @-pragma of a block comment', `/* @flow caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a pragma \(@flow, @jsx/],
  // The directive screen: a logical line that starts with @, #, !, / or an identifier-like word and : or =.
  ['a custom @tag line', `// @custom-tag caf${E_ACUTE}\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("@custom-tag/],
  ['an @word on a later line of a block', `/*\n * prose\n * @custom-tag caf${E_ACUTE}\n */\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("@custom-tag/],
  ['a key: value line', `// idOf: spec ${DASH} name\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("idOf:/],
  ['a key=value line', `// present=false ${DASH} no\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive/],
  ['a # line', `/* x\n   #583 ${DASH} a */\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("#583/],
  ['a ! line', `/* x\n   !important ${DASH} */\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("!important/],
  ['a / line', `/* x\n   /path ${DASH} */\nmodule.exports = 1;`, /^in a comment with a line that starts like a directive \("\/path/],
  // The known directives.
  ['a shebang line', `#!/usr/bin/env node ${E_ACUTE}\nmodule.exports = 1;`, /^in a shebang line/],
  ['a //# pragma (a source map URL)', `module.exports = 1;\n//# sourceMappingURL=caf${E_ACUTE}.map`, /^in a pragma \(\/\/# or \/\/@/],
  ['a //@ pragma', `module.exports = 1;\n//@ sourceURL=caf${E_ACUTE}.js`, /^in a pragma \(\/\/# or \/\/@/],
  ['a /*! license header', `/*! caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a license header/],
  ['a triple-slash directive', `/// <reference path="caf${E_ACUTE}.d.ts" />\nmodule.exports = 1;`, /^in a triple-slash directive/],
  ['an @license comment', `/* @license MIT caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a (?:pragma|license or copyright header)/],
  ['a copyright line', `// Copyright 2024 caf${E_ACUTE}\nmodule.exports = 1;`, /^in a license or copyright header/],
  ['a TypeScript directive', `// x @ts-ignore caf${E_ACUTE}\nmodule.exports = 1;`, /^in a TypeScript directive/],
  ['an ESLint block directive', `/* eslint-disable caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a lint, coverage or formatter directive/],
  ['an ESLint line directive', `// eslint-disable-next-line caf${E_ACUTE}\nmodule.exports = 1;`, /^in a lint, coverage or formatter directive/],
  ['a coverage directive', `/* istanbul ignore next caf${E_ACUTE} */\nmodule.exports = 1;`, /^in a lint, coverage or formatter directive/],
  ['a bundler annotation', `module.exports = /* x #__PURE__ caf${E_ACUTE} */ f();`, /^in a bundler annotation/],
  ['a webpack magic comment', `module.exports = import(/* x webpackChunkName: "caf${E_ACUTE}" */ './x.js');`, /^in a bundler annotation/],
  ['an unknown -ignore directive', `// sonar-ignore caf${E_ACUTE}\nmodule.exports = 1;`, /^in a comment that looks like a directive this tool does not know/],
  // Everything else it cannot prove.
  ['right after a backslash in a string', `module.exports = 'a\\${E_ACUTE}';`, /^right after a backslash/],
  ['U+2028 in a string', `module.exports = 'a\u2028b';`, /^a line terminator \(U\+2028 \/ U\+2029\)/],
  ['U+2029 in a comment', `// a\u2029b\nmodule.exports = 1;`, /^a line terminator \(U\+2028 \/ U\+2029\)/],
  ['an identifier', `const caf${E_ACUTE} = 1; module.exports = caf${E_ACUTE};`, /^outside any literal or comment/],
  ['a space between tokens', 'module.exports = 1;\u00a0', /^outside any literal or comment/],
  ['a comment character the table does not list', `// a snowman \u2603\nmodule.exports = 1;`, /^a comment character COMMENT_SPELLING does not list$/],
  ['a byte-order mark', `\ufeffmodule.exports = '${DASH}';`, /^the file starts with a byte-order mark$/],
  ['a file the parser cannot read', `module.exports = ('${DASH}';`, /^the parser cannot read the file/],
];
for (const [name, source, why] of REFUSALS) {
  test(`refuses: ${name}`, () => {
    const r = rewriteSource(source, P, APPROVE_ALL);
    assert.equal(r.text, source, 'the source is left as it was');
    assert.ok(r.refusals.some((x) => why.test(x.why)), JSON.stringify(r.refusals.map((x) => x.why)));
  });
}

test('prose that passes the directive screen is spelled when approved', () => {
  for (const comment of [`// see a ${DASH} b`, `// <cell x="1"> ${DASH} y`, `// re-check ${DASH} later`, `/* region ${DASH} the map */`, `/*\n * prose ${DASH} more\n */`, `// (x: y) ${DASH}`]) {
    rewritten(`${comment}\nmodule.exports = 1;\n`);
  }
});

// [name, original, a wrong rewrite, the message of the rule that catches it].
const FINDINGS = [
  ['a number written another way (0x10 -> 16): same value, other text', 'x = 0x10;', 'x = 16;', /^a token changed: "0x10" became "16"$/],
  ['a space added between tokens', 'x = 1;', 'x  = 1;', /^the text between tokens changed/],
  ['a comment moved past a token', `/* a ${DASH} b */ x = 1;`, 'x /* a - b */ = 1;', /^the token stream differs: a Block comment became a name$/],
  ['a token removed', 'x = 1;;', 'x = 1;', /^the token stream differs: \d+ tokens and comments became \d+$/],
  ['a string whose value changed', `x = '${E_ACUTE}';`, "x = '\\u00e8';", /^a string's value "\u00e9" became "\u00e8"$/],
  ['a string escape in upper case', `x = '${E_ACUTE}';`, "x = '\\u00E9';", /^a string: U\+00E9 at 1 is not written as \\u00e9 \(the escape this tool writes\)$/],
  ['a string escape written as \\x', `x = '${E_ACUTE}';`, "x = '\\xe9';", /^a string: U\+00E9 at 1 is not written as \\u00e9/],
  ['a value changed in the syntax tree', `x = '${E_ACUTE}';`, "x = '\\u00e8';", /^the value "\u00e9" became "\u00e8"$/],
  ['a template whose text changed', `x = \`${E_ACUTE}\`;`, 'x = `\\u00e8`;', /^a template's value "\u00e9" became "\u00e8"$/],
  ['a template escape in upper case', `x = \`${E_ACUTE}\`;`, 'x = `\\u00E9`;', /^a template's text: U\+00E9 at \d+ is not written as \\u00e9/],
  ['the raw text of a tagged template (its token)', `x = tag\`${E_ACUTE}\`;`, 'x = tag`\\u00e9`;', /^the raw text of a tagged template changed$/],
  ['the raw text of String.raw (its syntax tree)', `x = String.raw\`a${E_ACUTE}\`;`, 'x = String.raw`a\\u00e9`;', /^a tagged template's raw text "a\u00e9" became "a\\\\u00e9"$/],
  ['a regular expression written with an escape (its token)', `x = /${E_ACUTE}/;`, 'x = /\\u00e9/;', /^a regular expression literal changed \(this tool never rewrites one\)$/],
  ['a regular expression whose flags changed (its syntax tree)', `x = /a/i;`, 'x = /a/;', /^a regular expression changed in the syntax tree/],
  ['a comment not spelled by the table', `// a ${DASH} b\nx = 1;`, '// a -- b\nx = 1;', /^a comment is not the original spelled by COMMENT_SPELLING$/],
  ['a JSDoc block changed', `/** a ${DASH} b */\nx = 1;`, '/** a - b */\nx = 1;', /^a protected comment changed \(a JSDoc block/],
  ['a screened comment changed', `// key: a ${DASH} b\nx = 1;`, '// key: a - b\nx = 1;', /^a protected comment changed \(a comment with a line that starts like a directive/],
  ['a directive written with an escape', "'use strict'; x = 1;", "'use stric\\u0074'; x = 1;", /^a directive changed$/],
  ['a line terminator written as an escape', "x = 'a\u2028b';", "x = 'a\\u2028b';", /^the line terminators changed \(1 became 0/],
  ['a character left non-ASCII', `x = '${E_ACUTE}';`, `x = '${E_ACUTE}' ;`, /^the rewrite still holds a non-ASCII character$/],
];
for (const [name, before, after, what] of FINDINGS) {
  test(`the comparison finds: ${name}`, () => {
    const found = compareSources(before, after).map((f) => f.what);
    assert.ok(found.some((w) => what.test(w)), JSON.stringify(found));
  });
}

test('the comparison finds nothing in the tool\'s own rewrite', () => {
  assert.deepEqual(compareSources(`x = '${E_ACUTE}'; // ${DASH}`, "x = '\\u00e9'; // -"), []);
  assert.deepEqual(compareSources(`x = \`a${E_ACUTE}\${y}\`;`, 'x = `a\\u00e9${y}`;'), []);
});

// ---------------------------------------------------------------------------------------------------------------------------
// The planner on planted repositories: plugins/model-apps/engine/*.js in scope, one pcf byte copy of a.js, the manifest, and a
// stub of scripts/validate-plugin-copies.js (the copy set the planner reads from the input commit).

const STUB = [
  "'use strict';",
  "const COPY_SETS = [{ name: 'pcf-from-model-apps', verbatim: [{ source: 'plugins/model-apps/engine/a.js', copy: 'plugins/pcf/engine/a.js' }] }];",
  'module.exports = { COPY_SETS, checkSubset: () => [] };',
  '',
].join('\n');

function plantRepo(files, { stub = STUB, attributes = null } = {}) {
  const root = makeTempDir('ascii-sources-repo-');
  const put = (rel, bytes) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), bytes); };
  put('scripts/validate-plugin-copies.js', stub);
  put(MANIFEST_PATH, '# no approvals\n');
  if (attributes) put('.gitattributes', attributes);
  // Each listed exception holds a non-ASCII byte, as the real ones do; an exception with nothing to except is itself a problem.
  for (const e of EXCEPTIONS) put(e.path || `${e.prefix}held.js`, `// ${e.path || e.prefix} ${E_ACUTE}\n`);
  for (const [rel, bytes] of Object.entries(files)) put(rel, bytes);
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'input');
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  return { root, git, put, commit, read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'), bytes: (rel) => fs.readFileSync(path.join(root, rel)) };
}

// Every file of the planted working tree (not .git), by its SHA-256: a refusal must leave all of them as they were.
function snapshot(root) {
  const out = {};
  const walk = (rel) => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (ent.name === '.git') continue;
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(child);
      else out[child] = sha(fs.readFileSync(path.join(root, child)));
    }
  };
  walk('');
  return out;
}

const A_JS = `module.exports = '${E_ACUTE}';\n`;
const A_OUT = "module.exports = '\\u00e9';\n";
const BASE = { 'plugins/model-apps/engine/a.js': A_JS, 'plugins/pcf/engine/a.js': A_JS, 'plugins/model-apps/engine/ascii.js': 'module.exports = 1;\n' };
const quiet = () => {};
const logged = () => { const lines = []; return { lines, log: (l) => lines.push(l), text: () => lines.join('\n') }; };

// The plants the boundary names, each in b.js beside a.js (which alone --write would change): --write refuses and writes no file.
const PLANTS = [
  ['a reviewed literal moved under another receiver', `const r = /caf${E_ACUTE}/;\nmodule.exports = r.source;\n`, /in a regular expression literal/],
  ['an aliased write to String.raw', `const S = String;\nS.raw = (s) => s.raw.join('|');\nmodule.exports = String.raw\`a${ELLIPSIS}\`;\n`, /in the text of a tagged template/],
  ['a qualified write to String.raw', `globalThis.String.raw = (s) => s.raw.join('|');\nmodule.exports = String.raw\`a${ELLIPSIS}\`;\n`, /in the text of a tagged template/],
  ['a JSDoc type with a quoted brace', `/** @type {'}' | '${DASH}'} */\nmodule.exports = 1;\n`, /in a JSDoc block/],
  ['a multiline JSDoc type', `/**\n * @param {{\n *   a: '${DASH}',\n * }} x\n */\nmodule.exports = (x) => x;\n`, /in a JSDoc block/],
  ['a JSDoc pragma argument', `/** @jsxImportSource caf${E_ACUTE} */\nmodule.exports = 1;\n`, /in a JSDoc block/],
  ['a line pragma argument', `// @custom-tag caf${E_ACUTE}\nmodule.exports = 1;\n`, /in a comment with a line that starts like a directive/],
];
for (const [name, source, why] of PLANTS) {
  test(`--write refuses and writes no file: ${name}`, () => {
    const repo = plantRepo({ ...BASE, 'plugins/model-apps/engine/b.js': source });
    const before = snapshot(repo.root);
    const out = logged();
    const r = tool.write(repo.root, out.log);
    assert.ok(r.problems > 0 && r.written === 0, out.text());
    assert.match(out.text(), new RegExp(`^REFUSED plugins/model-apps/engine/b\\.js:\\d+:\\d+ .*${why.source}`, 'm'));
    assert.deepEqual(snapshot(repo.root), before);
  });
}

test('--write, then --verify: the exact output passes, a rerun writes nothing, and --check is clean', () => {
  const repo = plantRepo(BASE);
  const input = repo.git('rev-parse', 'HEAD');
  assert.deepEqual(tool.check(repo.root, quiet).wouldChange, 2, '--check names the two files --write would change');
  const out = logged();
  const first = tool.write(repo.root, out.log);
  assert.equal(out.lines[0], `input commit: ${input}`);
  assert.deepEqual([first.problems, first.written], [0, 2], out.text());
  assert.equal(repo.read('plugins/model-apps/engine/a.js'), A_OUT);
  assert.equal(repo.read('plugins/pcf/engine/a.js'), A_OUT);
  const before = snapshot(repo.root);
  assert.equal(tool.write(repo.root, quiet).written, 0, 'a rerun on the completed plan writes nothing');
  assert.deepEqual(snapshot(repo.root), before);
  assert.equal(tool.check(repo.root, quiet).problems, 0);
  repo.git('add', '-u', '--', 'plugins');
  assert.equal(tool.verify(repo.root, input, quiet, { load: false }).problems, 0);
  assert.equal(tool.write(repo.root, quiet).written, 0, 'and once the output is staged');
});

test('--verify: an omitted rewrite, a change outside the scope, an added or untracked path, and copy drift are each found', () => {
  const repo = plantRepo({ ...BASE, 'plugins/model-apps/engine/b.js': `module.exports = '${DASH}';\n` });
  const input = repo.git('rev-parse', 'HEAD');
  assert.equal(tool.write(repo.root, quiet).written, 3);
  assert.equal(tool.verify(repo.root, input, quiet, { load: false }).problems, 0);
  const problems = (mutate, undo) => {
    mutate();
    const out = logged();
    tool.verify(repo.root, input, out.log, { load: false });
    undo();
    return out.text();
  };
  const b = 'plugins/model-apps/engine/b.js';
  const bOut = repo.read(b);
  assert.match(problems(() => repo.put(b, `module.exports = '${DASH}';\n`), () => repo.put(b, bOut)), /^NOT THE PLANNED OUTPUT plugins\/model-apps\/engine\/b\.js: .*\(it is still the input: a rewrite is missing\)/m);
  assert.match(problems(() => repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 2;\n'), () => repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 1;\n')), /^NOT THE PLANNED OUTPUT plugins\/model-apps\/engine\/ascii\.js/m);
  assert.match(problems(() => repo.put('scripts/validate-plugin-copies.js', `${STUB}// changed\n`), () => repo.put('scripts/validate-plugin-copies.js', STUB)), /^NOT TOOL OUTPUT scripts\/validate-plugin-copies\.js/m);
  assert.match(problems(() => repo.put('plugins/model-apps/engine/new.js', '// new\n'), () => fs.rmSync(path.join(repo.root, 'plugins/model-apps/engine/new.js'))), /^ADDED plugins\/model-apps\/engine\/new\.js/m);
  assert.match(problems(() => repo.put('notes.txt', 'x\n'), () => fs.rmSync(path.join(repo.root, 'notes.txt'))), /^UNTRACKED notes\.txt/m);
  assert.match(problems(() => fs.rmSync(path.join(repo.root, b)), () => repo.put(b, bOut)), /^MISSING plugins\/model-apps\/engine\/b\.js/m);
  assert.equal(tool.verify(repo.root, input, quiet, { load: false }).problems, 0, 'every mutation was undone');
  // With both trees loaded, what a module exports is compared too.
  repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 2;\n');
  const loaded = logged();
  tool.verify(repo.root, input, loaded.log);
  assert.match(loaded.text(), /^EXPORTS DIFFER plugins\/model-apps\/engine\/ascii\.js /m);
});

test('--write and --check: an unexpected staged or uncommitted change is refused, and nothing is written', () => {
  const repo = plantRepo(BASE);
  repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 2;\n');
  repo.git('add', 'plugins/model-apps/engine/ascii.js');
  repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 1;\n');
  repo.put('README.md', 'x\n');
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^STAGED plugins\/model-apps\/engine\/ascii\.js/m);
  assert.match(out.text(), /^UNTRACKED README\.md/m);
  assert.deepEqual(snapshot(repo.root), before);
});

test('copy drift: a pcf verbatim copy that is not a byte copy of its source is refused', () => {
  const repo = plantRepo({ ...BASE, 'plugins/pcf/engine/a.js': `module.exports = '${E_ACUTE}' ;\n` });
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^COPY DRIFT plugins\/pcf\/engine\/a\.js: in HEAD it is not a byte copy of plugins\/model-apps\/engine\/a\.js/m);
});

test('a file in scope that is a byte copy of a file outside it is refused', () => {
  const repo = plantRepo({ ...BASE, 'shared/a.js': A_JS.replace('\n', '\r\n') });
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^REFUSED plugins\/model-apps\/engine\/a\.js: a byte copy of shared\/a\.js/m);
});

test('an input byte that is not UTF-8 is refused, and nothing is written', () => {
  const repo = plantRepo({ ...BASE, 'plugins/model-apps/engine/b.js': Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a]) });
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^REFUSED plugins\/model-apps\/engine\/b\.js: not valid UTF-8$/m);
  assert.deepEqual(snapshot(repo.root), before);
});

test('a reviewed comment rewrite is replayed; once its file changes, its approval is stale and nothing is written', () => {
  const C = 'plugins/model-apps/engine/c.js';
  const source = `// a ${DASH} b\nmodule.exports = 1;\n`;
  const repo = plantRepo({ ...BASE, [C]: source });
  const proposal = logged();
  const before = snapshot(repo.root);
  const proposed = tool.propose(repo.root, [C], proposal.log);
  assert.deepEqual(snapshot(repo.root), before, '--propose writes nothing');
  assert.match(proposal.text(), /^=== plugins\/model-apps\/engine\/c\.js\n@@ line 1\n- \/\/ a \u2014 b\n\+ \/\/ a - b$/m);
  assert.deepEqual(proposed.lines, [`${sha(source)} ${sha('// a - b\nmodule.exports = 1;\n')} ${C}`]);
  // Unreviewed: refused.
  assert.match((() => { const o = logged(); tool.check(repo.root, o.log); return o.text(); })(), /^REFUSED plugins\/model-apps\/engine\/c\.js:1:\d+ a comment rewrite nobody has reviewed/m);
  // Reviewed (the manifest line committed in the input): replayed.
  repo.put(MANIFEST_PATH, `# reviewed\n${proposed.lines[0]}\n`);
  const reviewed = repo.commit('review');
  assert.equal(tool.write(repo.root, quiet).written, 3);
  assert.equal(repo.read(C), '// a - b\nmodule.exports = 1;\n');
  assert.equal(tool.verify(repo.root, reviewed, quiet, { load: false }).problems, 0);
  // The file changes in a later input: the approval is of other bytes, so the file is refused and nothing is written.
  repo.git('checkout', '-q', '--', '.');
  repo.put(C, `// a ${DASH} b\nmodule.exports = 2;\n`);
  repo.commit('change');
  const stale = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^REFUSED plugins\/model-apps\/engine\/c\.js:1:\d+ the manifest approves other bytes of this file/m);
  assert.deepEqual(snapshot(repo.root), stale);
});

test('line endings: the planner compares checkout bytes, so a line-ending change Git does not show is found', () => {
  const repo = plantRepo(BASE, { attributes: '*.js text eol=crlf\n' });
  // Check the files out again, so the working tree holds Git's checkout form (CRLF).
  for (const rel of repo.git('ls-files').split('\n')) fs.rmSync(path.join(repo.root, rel));
  repo.git('checkout', '-q', '--', '.');
  assert.ok(repo.bytes('plugins/model-apps/engine/a.js').includes('\r\n'), 'the checkout form is CRLF');
  const input = repo.git('rev-parse', 'HEAD');
  // The input with LF endings: git diff shows no change (it compares the normalised content), the planner does.
  repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 1;\n');
  assert.equal(repo.git('diff', '--', '.'), '', 'git diff shows no change');
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^CHANGED plugins\/model-apps\/engine\/ascii\.js: .*\(its line endings differ - a change Git may not show\)/m);
  repo.put('plugins/model-apps/engine/ascii.js', 'module.exports = 1;\r\n');
  // The output is written in checkout form; one file of it then written with LF is found by --verify.
  assert.equal(tool.write(repo.root, quiet).written, 2);
  assert.equal(repo.read('plugins/model-apps/engine/a.js'), A_OUT.replace('\n', '\r\n'));
  repo.git('add', '-u', '--', 'plugins');
  assert.equal(tool.verify(repo.root, input, quiet, { load: false }).problems, 0);
  repo.put('plugins/model-apps/engine/a.js', A_OUT);
  assert.equal(repo.git('diff', '--', '.'), '', 'git diff shows no change');
  const verified = logged();
  tool.verify(repo.root, input, verified.log, { load: false });
  assert.match(verified.text(), /^NOT THE PLANNED OUTPUT plugins\/model-apps\/engine\/a\.js: .*\(its line endings differ - a change Git may not show\)/m);
});

test('file mode and type: an index entry with the input blob but another mode is found by --write and --verify, and a path that is no longer a file is not followed', () => {
  const ascii = 'plugins/model-apps/engine/ascii.js';
  const repo = plantRepo(BASE);
  const input = repo.git('rev-parse', 'HEAD');
  // The same blob, staged as 100755: `git diff --cached` names no content change, only the mode.
  repo.git('update-index', '--chmod=+x', ascii);
  assert.match(repo.git('ls-files', '-s', ascii), /^100755 /);
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^STAGED MODE plugins\/model-apps\/engine\/ascii\.js: the index holds mode 100755, HEAD has 100644$/m);
  assert.deepEqual(snapshot(repo.root), before);
  repo.git('update-index', '--chmod=-x', ascii);
  // The completed output, staged, then one file's mode changed in the index: --verify finds it.
  assert.equal(tool.write(repo.root, quiet).written, 2);
  repo.git('add', '-u', '--', 'plugins');
  assert.equal(tool.verify(repo.root, input, quiet, { load: false }).problems, 0);
  repo.git('update-index', '--chmod=+x', 'plugins/model-apps/engine/a.js');
  const verified = logged();
  tool.verify(repo.root, input, verified.log, { load: false });
  assert.match(verified.text(), new RegExp(`^STAGED MODE plugins/model-apps/engine/a\\.js: the index holds mode 100755, ${input} has 100644$`, 'm'));
  repo.git('update-index', '--chmod=-x', 'plugins/model-apps/engine/a.js');
  if (process.platform !== 'win32') {
    // Where Git records the executable bit (core.filemode), a working-tree mode change is found too.
    fs.chmodSync(path.join(repo.root, ascii), 0o755);
    const exec = logged();
    tool.verify(repo.root, input, exec.log, { load: false });
    assert.match(exec.text(), /^MODE plugins\/model-apps\/engine\/ascii\.js: /m);
    fs.chmodSync(path.join(repo.root, ascii), 0o644);
  }
  // A file replaced by a folder is refused, not read through.
  fs.rmSync(path.join(repo.root, ascii));
  fs.mkdirSync(path.join(repo.root, ascii));
  fs.writeFileSync(path.join(repo.root, ascii, 'inner.js'), 'module.exports = 1;\n');
  const typed = logged();
  tool.verify(repo.root, input, typed.log, { load: false });
  assert.match(typed.text(), /^NOT A REGULAR FILE plugins\/model-apps\/engine\/ascii\.js: the working tree holds a folder /m);
});

test('a named copy pair with an end that is not a planned regular file is a problem, never skipped, and nothing is written', () => {
  const gone = [
    "'use strict';",
    "const COPY_SETS = [{ name: 'pcf-from-model-apps', verbatim: [{ source: 'plugins/model-apps/engine/gone.js', copy: 'plugins/pcf/engine/a.js' }] }];",
    'module.exports = { COPY_SETS, checkSubset: () => [] };',
    '',
  ].join('\n');
  const repo = plantRepo(BASE, { stub: gone });
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^COPY UNCHECKABLE plugins\/pcf\/engine\/a\.js: plugins\/model-apps\/engine\/gone\.js is not a planned regular file in HEAD/m);
  assert.deepEqual(snapshot(repo.root), before);
  // The source is in the commit, but as a symbolic link (mode 120000): still not a planned regular file.
  const linked = plantRepo(BASE, { stub: gone });
  linked.put('link-target.txt', 'plugins/model-apps/engine/a.js');
  const oid = linked.git('hash-object', '-w', 'link-target.txt');
  fs.rmSync(path.join(linked.root, 'link-target.txt'));
  linked.git('update-index', '--add', '--cacheinfo', `120000,${oid},plugins/model-apps/engine/gone.js`);
  linked.git('commit', '-qm', 'a link');
  const linkedBefore = snapshot(linked.root);
  const linkedOut = logged();
  assert.equal(tool.write(linked.root, linkedOut.log).written, 0);
  assert.match(linkedOut.text(), /^COPY UNCHECKABLE plugins\/pcf\/engine\/a\.js: plugins\/model-apps\/engine\/gone\.js is not a planned regular file/m);
  assert.deepEqual(snapshot(linked.root), linkedBefore);
  // The subset copy's source, likewise.
  const subsetGone = [
    "'use strict';",
    "const COPY_SETS = [{ name: 'pcf-from-model-apps', verbatim: [], subset: { source: 'plugins/model-apps/engine/gone.js', copy: 'plugins/pcf/engine/a.js' } }];",
    'module.exports = { COPY_SETS, checkSubset: () => [] };',
    '',
  ].join('\n');
  const sub = plantRepo(BASE, { stub: subsetGone });
  const subBefore = snapshot(sub.root);
  const subOut = logged();
  assert.equal(tool.write(sub.root, subOut.log).written, 0);
  assert.match(subOut.text(), /^COPY UNCHECKABLE plugins\/pcf\/engine\/a\.js: plugins\/model-apps\/engine\/gone\.js is not a planned regular file in HEAD; the subset copy cannot be checked/m);
  assert.deepEqual(snapshot(sub.root), subBefore);
});

// A driver may be named `unset` or `unspecified`: check-attr then prints the same strings it prints for a disabled or absent
// attribute, and Git still runs the driver. Each name is planted; the smudge also records each run, to show the tool never ran it.
for (const driver of ['asciionly', 'unset', 'unspecified']) {
  test(`a checkout filter that leaves the input as it is but would change the ASCII output is refused, and nothing is written (driver "${driver}")`, () => {
    const repo = plantRepo(BASE, { attributes: `a.js filter=${driver}\n` });
    // The smudge upper-cases a blob that is all ASCII and passes any other through: the input (it holds an e-acute) checks out as
    // its blob, the planned output would not.
    const smudge = path.join(repo.root, '.git', 'smudge.js');
    const ran = path.join(repo.root, '.git', 'smudge-ran');
    fs.writeFileSync(smudge, [
      `require('fs').appendFileSync(${JSON.stringify(ran)}, 'ran\\n');`,
      'const chunks = [];',
      "process.stdin.on('data', (c) => chunks.push(c)).on('end', () => {",
      '  const b = Buffer.concat(chunks);',
      "  process.stdout.write(b.every((c) => c < 0x80) ? b.toString('latin1').toUpperCase() : b);",
      '});',
      '',
    ].join('\n'));
    const slash = (p) => p.split(path.sep).join('/');
    repo.git('config', `filter.${driver}.smudge`, `"${slash(process.execPath)}" "${slash(smudge)}"`);
    const a = 'plugins/model-apps/engine/a.js';
    // check-attr's own words for the two ambiguous names are the ones it uses for "no filter".
    assert.equal(repo.git('check-attr', 'filter', '--', a), `${a}: filter: ${driver}`);
    // The fixture, proved: Git runs the driver, checks the input out unchanged and the planned output out transformed.
    assert.equal(repo.git('cat-file', '--filters', `HEAD:${a}`), A_JS.trim());
    repo.put('planned-output.txt', A_OUT);
    const outOid = repo.git('hash-object', '-w', 'planned-output.txt');
    fs.rmSync(path.join(repo.root, 'planned-output.txt'));
    assert.equal(repo.git('cat-file', '--filters', `--path=${a}`, outOid), A_OUT.toUpperCase().trim());
    assert.ok(fs.existsSync(ran), 'Git ran the driver');
    fs.rmSync(ran);
    const before = snapshot(repo.root);
    const out = logged();
    assert.equal(tool.write(repo.root, out.log).written, 0);
    assert.match(out.text(), new RegExp(`^REFUSED plugins/model-apps/engine/a\\.js: the checkout attribute filter=${driver} applies to it`, 'm'));
    assert.match(out.text(), new RegExp(`^REFUSED plugins/pcf/engine/a\\.js: the checkout attribute filter=${driver} applies to it`, 'm'));
    assert.deepEqual(snapshot(repo.root), before);
    assert.ok(!fs.existsSync(ran), 'the tool read the attribute first and never ran the driver');
  });
}

test('default --verify: a working tree that fails the file-type preflight is reported and none of its modules is loaded', () => {
  const sub = 'plugins/model-apps/engine/sub';
  const repo = plantRepo({ ...BASE, [`${sub}/c.js`]: 'module.exports = 3;\n' });
  const input = repo.git('rev-parse', 'HEAD');
  assert.equal(tool.write(repo.root, quiet).written, 2);
  repo.git('add', '-u', '--', 'plugins');
  // Outside the repository: modules that leave a mark when they are loaded.
  const outside = makeTempDir('ascii-sources-outside-');
  const marker = path.join(outside, 'loaded');
  const marking = `require('fs').appendFileSync(${JSON.stringify(marker)}, __filename + '\\n');\nmodule.exports = 3;\n`;
  fs.mkdirSync(path.join(outside, 'sub'));
  fs.writeFileSync(path.join(outside, 'sub', 'c.js'), marking);
  fs.mkdirSync(path.join(outside, 'extra'));
  fs.writeFileSync(path.join(outside, 'extra', 'x.js'), marking);
  const run = () => { const o = logged(); const r = tool.verify(repo.root, input, o.log); return { r, text: o.text() }; };
  assert.equal(run().r.problems, 0, 'the clean output passes with loading');
  assert.ok(!fs.existsSync(marker));
  // A tracked folder replaced by a link (a junction on Windows, which needs no privilege) to the marking modules.
  fs.rmSync(path.join(repo.root, sub), { recursive: true });
  fs.symlinkSync(path.join(outside, 'sub'), path.join(repo.root, sub), 'junction');
  let v = run();
  assert.match(v.text, /^NOT A REGULAR FILE plugins\/model-apps\/engine\/sub\/c\.js: its folder plugins\/model-apps\/engine\/sub is not a folder/m);
  assert.match(v.text, /^NOT LOADED: the working tree failed the file-type preflight/m);
  assert.equal(v.r.loaded, 0);
  assert.ok(!fs.existsSync(marker), 'no module behind the link was loaded');
  fs.rmSync(path.join(repo.root, sub));
  fs.mkdirSync(path.join(repo.root, sub));
  fs.writeFileSync(path.join(repo.root, sub, 'c.js'), 'module.exports = 3;\n');
  // An untracked link that a loader would walk into.
  fs.symlinkSync(path.join(outside, 'extra'), path.join(repo.root, 'plugins/model-apps/engine/extra'), 'junction');
  v = run();
  assert.match(v.text, /^NOT A REGULAR FILE plugins\/model-apps\/engine\/extra: a link or special file/m);
  assert.match(v.text, /^NOT LOADED: /m);
  assert.equal(v.r.loaded, 0);
  assert.ok(!fs.existsSync(marker));
  fs.rmSync(path.join(repo.root, 'plugins/model-apps/engine/extra'));
  // A tracked file replaced by a folder of the same name that holds a module (the loader would walk into it).
  const ascii = 'plugins/model-apps/engine/ascii.js';
  fs.rmSync(path.join(repo.root, ascii));
  fs.mkdirSync(path.join(repo.root, ascii));
  fs.writeFileSync(path.join(repo.root, ascii, 'inner.js'), marking);
  v = run();
  assert.match(v.text, /^NOT A REGULAR FILE plugins\/model-apps\/engine\/ascii\.js: the working tree holds a folder /m);
  assert.match(v.text, /^NOT LOADED: /m);
  assert.equal(v.r.loaded, 0);
  assert.ok(!fs.existsSync(marker), 'no module in the folder was loaded');
  fs.rmSync(path.join(repo.root, ascii), { recursive: true });
  // A tracked file replaced by a file link, where the platform lets an unprivileged process make one.
  fs.writeFileSync(path.join(outside, 'ascii.js'), marking);
  let linked = true;
  try { fs.symlinkSync(path.join(outside, 'ascii.js'), path.join(repo.root, ascii), 'file'); } catch (error) { if (error.code !== 'EPERM') throw error; linked = false; }
  if (linked) {
    v = run();
    assert.match(v.text, /^NOT A REGULAR FILE plugins\/model-apps\/engine\/ascii\.js: the working tree holds a symbolic link/m);
    assert.match(v.text, /^NOT LOADED: /m);
    assert.equal(v.r.loaded, 0);
    assert.ok(!fs.existsSync(marker));
  }
});

test("the comparison gate: a non-ASCII directive prologue reaches it, beside a rewritable file, and neither file is written", () => {
  const b = 'plugins/model-apps/engine/b.js';
  // A string literal standing first in a script is a directive: escaping it changes the directive's text, which nothing but the
  // comparison of the parsed sources catches (it is an ordinary string literal to the rewriter).
  const repo = plantRepo({ ...BASE, [b]: `'caf${E_ACUTE}';\nmodule.exports = 1;\n` });
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^REFUSED plugins\/model-apps\/engine\/b\.js:1:\d+ the rewrite does not compare equal: a directive changed$/m);
  assert.deepEqual(snapshot(repo.root), before, 'neither b.js nor a.js (which alone --write would change) is written');
});

test("Git's text detection: a rewrite that would turn a file Git classes as binary into text is refused", () => {
  // Git classes a file binary when its non-printable bytes outnumber its printable bytes >> 7 (git convert.c). Two control bytes
  // and 254 printable ones: 254 >> 7 = 1 < 2, binary. Escaping the e-acute (2 bytes) as \u00e9 (6) makes 258: 258 >> 7 = 2, text.
  const head = `module.exports = ['${E_ACUTE}', '\u0001\u0001', '`;
  const tail = "'];\n";
  const printable = Buffer.byteLength(head + tail) - 3;
  const flips = `${head}${'x'.repeat(254 - printable)}${tail}`;
  const repo = plantRepo({ ...BASE, 'plugins/model-apps/engine/b.js': flips });
  const before = snapshot(repo.root);
  const out = logged();
  assert.equal(tool.write(repo.root, out.log).written, 0);
  assert.match(out.text(), /^REFUSED plugins\/model-apps\/engine\/b\.js: Git's text detection classes its output as text and its input as binary/m);
  assert.deepEqual(snapshot(repo.root), before);
});

// The real subset copy: pcf's dataverse-auth.js and the model-apps file it copies functions from, with every module they load,
// checked by the repository's own subset rule (scripts/validate-plugin-copies.js checkSubset) on the planned tree.
function subsetFixture() {
  const sourceRel = 'plugins/model-apps/scripts/host/dataverse-auth.js';
  const copyRel = 'plugins/pcf/scripts/host/dataverse-auth.js';
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(REPO_ROOT, sourceRel))}); require(${JSON.stringify(path.join(REPO_ROOT, copyRel))}); process.stdout.write(JSON.stringify(Object.keys(require.cache)))`], {
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const files = {};
  for (const abs of JSON.parse(r.stdout)) {
    const rel = path.relative(REPO_ROOT, abs).split(path.sep).join('/');
    if (rel.startsWith('plugins/')) files[rel] = fs.readFileSync(abs);
  }
  assert.ok(files[sourceRel] && files[copyRel], 'both files are in the fixture');
  const validator = path.join(REPO_ROOT, 'scripts', 'validate-plugin-copies.js');
  const stub = [
    "'use strict';",
    `const real = require(${JSON.stringify(validator)});`,
    "const subset = real.COPY_SETS.find((s) => s.name === 'pcf-from-model-apps').subset;",
    "module.exports = { COPY_SETS: [{ name: 'pcf-from-model-apps', verbatim: [], subset }], checkSubset: real.checkSubset };",
    '',
  ].join('\n');
  return { files, stub, copyRel };
}

test('a real pcf subset copy: no drift is found in the copy as it is, and a drifted function is refused with nothing written', () => {
  const { files, stub, copyRel } = subsetFixture();
  const clean = plantRepo(files, { stub });
  const cleanRun = logged();
  tool.check(clean.root, cleanRun.log);
  assert.doesNotMatch(cleanRun.text(), /^SUBSET DRIFT/m);
  const text = files[copyRel].toString('utf8');
  const at = text.indexOf('{', text.indexOf('function peekAuthToken('));
  assert.ok(at > 0, 'peekAuthToken is in the copy');
  // A file the tool would rewrite is planted beside the drift, so "nothing written" is the planner's refusal, not an empty plan.
  const drifted = plantRepo({ ...files, [copyRel]: `${text.slice(0, at + 1)} void 0;${text.slice(at + 1)}`, 'plugins/model-apps/engine/rewritten.js': A_JS }, { stub });
  const before = snapshot(drifted.root);
  const out = logged();
  assert.equal(tool.write(drifted.root, out.log).written, 0);
  assert.match(out.text(), /^SUBSET DRIFT plugins\/pcf\/scripts\/host\/dataverse-auth\.js: export-drift peekAuthToken/m);
  assert.deepEqual(snapshot(drifted.root), before);
});
