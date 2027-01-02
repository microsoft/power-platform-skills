'use strict'; // @test area=architecture layer=root kind=guard
// Guards the vendored SDK type declarations (scripts/vendor/cds-maker-sdk.d.ts). This repository is public, so the
// file ships as one self-contained declaration file with no comments, no module specifiers and no source map; see
// scripts/_vendor-build/dts-hygiene.js, which writes it and runs the same check before it does.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { stripComments, dtsProblems, exportedNames } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/dts-hygiene.js');

const VENDOR = path.resolve(PLUGIN_ROOT, 'scripts', 'vendor');
const DTS = path.join(VENDOR, 'cds-maker-sdk.d.ts');
const ts = loadVendoredTypeScript();
const committed = fs.readFileSync(DTS, 'utf8');

test('the committed declarations have no comment and no specifier', () => {
  assert.deepStrictEqual(dtsProblems(ts, committed), []);
  assert.ok(!fs.existsSync(`${DTS}.map`), 'no source map beside the declarations');
});

test('the check refuses every comment form and every specifier form', () => {
  const refused = {
    'line comment': 'declare const a: number; // note',
    'block comment': '/* note */ declare const a: number;',
    'doc comment': '/** note */\ndeclare const a: number;',
    'pinned banner': '/*! banner */\ndeclare const a: number;',
    'source map': 'declare const a: number;\n//# sourceMappingURL=x.d.ts.map',
    'triple slash': '/// <reference types="node" />\ndeclare const a: number;',
    'comment in a template literal type': 'type T = `${string}${/* note */ number}`;',
    'import from': "import { A } from 'x';\nexport { A };",
    'export from': "export { A } from 'x';",
    'export star': "export * from 'x';",
    'import type': "type T = import('x').A;",
    'import equals': "import A = require('x');",
    'ambient module': "declare module 'x' { const a: number; }",
    hashbang: '#!/opt/private/build/path\ndeclare const a: number;',
  };
  for (const [name, text] of Object.entries(refused)) {
    assert.notDeepStrictEqual(dtsProblems(ts, text), [], name);
  }
});

test('the check does not mistake comment-like text inside a string literal type for a comment', () => {
  assert.deepStrictEqual(dtsProblems(ts, "type Url = 'https://contoso.crm.dynamics.com/api/*';"), []);
});

test('stripping removes every comment form, including pinned banners, and keeps the declarations', () => {
  const stripped = stripComments(ts, '#!/opt/private/build/path\n/*! banner */\n/** doc */\ndeclare function f(a: number): void; // tail\nexport { f };\n');
  assert.deepStrictEqual(dtsProblems(ts, stripped), []);
  assert.match(stripped, /declare function f\(a: number\): void;/);
  assert.doesNotMatch(stripped, /#!|private/);
  assert.deepStrictEqual(exportedNames(ts, stripped), ['f']);
});

test('the declarations describe every runtime export of the vendored bundle, including the transport hook', () => {
  const names = exportedNames(ts, committed);
  const runtime = [
    ...Object.keys(require(path.join(VENDOR, 'cds-maker-sdk.node.cjs'))),
    ...Object.keys(require(path.join(VENDOR, 'cds-maker-sdk.core.cjs'))),
  ];
  assert.deepStrictEqual(
    runtime.filter((key) => !names.includes(key)),
    [],
  );
  for (const name of ['withTransport', 'withSessionTransport', 'createAuthoringSession']) {
    assert.ok(names.includes(name), name);
  }
});
