'use strict';
// The parser-only structure gate (engine/pages/ast/structure.js) asks what the default export IS, not only that there is one: a host mounts a component, so the
// export must be a function or a class, directly or through a wrapper that returns one. It fails closed on any other shape, and on what TypeScript's parse
// accepts but its checker refuses in a module. The lexer path (page-structure.js) is the reference: every committed page passes both.
const { test } = require('node:test');
const assert = require('node:assert');
const { structureAst } = require('../../engine/pages/ast/structure.js');
const { findElisionMarker } = require('../../engine/features/pages/source-literals.js');
const { loadVendoredTypeScript } = require('../lib/typescript-compiler.js');
const { committedPages } = require('./helpers/page-corpus.js');

const ts = loadVendoredTypeScript();
const categories = (src) => structureAst(ts, src, { findElisionMarker }).categories;

const IMPORTS = "import * as React from 'react';\nimport { memo, forwardRef } from 'react';\nimport { observer } from 'mobx-react-lite';\n";

test('a default export the host can mount is accepted, in every shape the committed and generated pages use and the common wrappers', () => {
  const accepted = {
    'function declaration': 'export default function Page() { return null; }',
    'anonymous function declaration': 'export default function () { return null; }',
    'async function declaration': 'export default async function Page() { return null; }',
    'class declaration': 'export default class Page extends React.Component { render() { return null; } }',
    'arrow function': 'export default () => null;',
    'generic arrow function': 'export default <T,>(props: { x: T }) => null;',
    'function expression': 'export default (function Page() { return null; });',
    'class expression': 'export default (class extends React.Component {});',
    'name of a const arrow': 'const Page = () => null;\nexport default Page;',
    'name of a typed const arrow, cast': 'const Page: React.FC = (() => null) as React.FC;\nexport default Page as React.FC;',
    'name of a function declaration': 'function Page() { return null; }\nexport default Page;',
    'name of a class declaration': 'class Page extends React.Component {}\nexport default Page;',
    'name of a name of an arrow': 'const Inner = () => null;\nconst Page = Inner;\nexport default Page;',
    'memo(name)': 'const Page = () => null;\nexport default memo(Page);',
    'React.memo(arrow, compare)': 'export default React.memo(() => null, () => true);',
    'forwardRef with type arguments': 'export default forwardRef<HTMLDivElement, {}>((props, ref) => null);',
    'React.forwardRef(function)': 'export default React.forwardRef(function Page(props, ref) { return null; });',
    'observer(memo(name))': 'function Page() { return null; }\nexport default observer(memo(Page));',
    'name of a const holding memo(arrow)': 'const Page = memo(() => null);\nexport default Page;',
    'export { name as default }': 'const Page = () => null;\nexport { Page as default };',
  };
  for (const [label, body] of Object.entries(accepted)) assert.deepStrictEqual(categories(IMPORTS + body), [], label);
});

test('a default export the host cannot mount is refused as no default export, failing closed on any shape not known to be a component', () => {
  const refused = {
    'an element': 'export default <p>hello</p>;',
    'a fragment': 'export default <></>;',
    'a string literal': "export default 'Page';",
    'a number': 'export default 42;',
    'an object literal': 'export default { Page: () => null };',
    'a call that is not a known wrapper': 'const Page = () => null;\nexport default makePage(Page);',
    'a known wrapper around an element': 'export default memo(<p/>);',
    'a known wrapper with nothing to wrap': 'export default memo();',
    'a name the file does not declare': 'export default Page;',
    'an imported name': "import Page from './page';\nexport default Page;",
    'a name of an element': 'const Page = <p/>;\nexport default Page;',
    'a name declared without a value': 'let Page;\nexport default Page;',
    'names that only refer to each other': 'const A = B;\nconst B = A;\nexport default A;',
    'a member chain': 'const pages = { Home: () => null };\nexport default pages.Home;',
    'a re-export from another module': "export { default } from './page';",
    'export { name as default } of an element': 'const Page = <p/>;\nexport { Page as default };',
  };
  for (const [label, body] of Object.entries(refused)) assert.deepStrictEqual(categories(IMPORTS + body), ['no-default-export'], label);
});

test('a long chain of names bound to one another is answered: followed when short, refused as too deep when long, never a thrown stack overflow', () => {
  // Each link is its own top-level statement, so the syntax tree stays shallow and the parse's own depth guard never fires; only the walk from name to name is
  // long. 20,000 links overflowed the stack of the recursive walk this replaced (it gave out near 10,000).
  const chain = (links, link) => {
    let src = `${IMPORTS}const a0 = () => null;\n`;
    for (let k = 1; k <= links; k += 1) src += `const a${k} = ${link(`a${k - 1}`)};\n`;
    return `${src}export default a${links};\n`;
  };
  assert.deepStrictEqual(categories(chain(20000, (prev) => prev)), ['too-deep'], 'names only');
  assert.deepStrictEqual(categories(chain(20000, (prev) => `memo(${prev})`)), ['too-deep'], 'each name a wrapper around the last');
  assert.deepStrictEqual(categories(chain(100, (prev) => prev)), [], 'a short chain of names is followed');
  assert.deepStrictEqual(categories(chain(100, (prev) => `memo(${prev})`)), [], 'a short chain of wrappers is followed');
  // Past the walk's fixed bound and far short of any stack limit: the answer does not depend on how much stack the host has.
  assert.deepStrictEqual(categories(chain(1000, (prev) => prev)), ['too-deep'], 'past the bound');
});

test('a default export the lexer path does not read in its layout is refused too, as no default export, with a detail saying to write it on one line', () => {
  // Valid TypeScript, all of it, and the parser alone would accept every one; the lexer's export recognizer (source-literals.js DEFAULT_EXPORT,
  // NAMED_DEFAULT_EXPORT) refuses them, and the gate may accept nothing the lexer path refuses.
  const refused = {
    'export, newline, default function': 'export\ndefault function Page() { return null; }',
    'export, CRLF, default class': 'export\r\ndefault class Page extends React.Component {}',
    'export, line comment, default async function': 'export // x\ndefault async function Page() { return null; }',
    'export, block comment holding a line break, default': 'const Page = () => null;\nexport /* x\n */ default Page;',
    'export, newline, { name as default }': 'const Page = () => null;\nexport\n{ Page as default };',
    'export default, no space, parenthesized arrow': 'export default(() => null);',
    'decorator before export on its line': 'declare const dec: any;\n@dec export default class Page extends React.Component {}',
    'decorator after export default': 'declare const dec: any;\nexport default @dec class Page extends React.Component {}',
    'export default, escaped name': 'const Page = () => null;\nexport default \\u0050age;',
    'export { name as "default" }': 'const Page = () => null;\nexport { Page as "default" };',
  };
  for (const [label, body] of Object.entries(refused)) {
    const r = structureAst(ts, IMPORTS + body, { findElisionMarker });
    assert.deepStrictEqual(r.categories, ['no-default-export'], label);
    assert.match(r.details.join('\n'), /must be written on one line/, label);
  }
  // The layouts the lexer path does read stay accepted: a comment on the line, a break AFTER `default`, a break inside the braces, a decorator on the line before.
  const accepted = {
    'export, block comment, default function': 'export /* x */ default function Page() { return null; }',
    'export default, newline, function': 'export default\nfunction Page() { return null; }',
    'export default, line comment, name': 'const Page = () => null;\nexport default // x\nPage;',
    'export { name as default } across lines': 'const Page = () => null;\nexport {\n  Page as default,\n};',
    'decorator on the line before export default class': 'declare const dec: any;\n@dec\nexport default class Page extends React.Component {}',
  };
  for (const [label, body] of Object.entries(accepted)) assert.deepStrictEqual(categories(IMPORTS + body), [], label);
  // A default export the host cannot mount keeps the plain refusal: the detail is only for one it could mount, written in a layout the checks do not read.
  assert.deepStrictEqual(structureAst(ts, `${IMPORTS}export\ndefault 42;`, { findElisionMarker }).details, []);
});

test('what the parse accepts but TypeScript refuses in a module is refused: a reserved word as a name, an empty type parameter list', () => {
  // `static` is reserved in strict mode, and a module is strict: the compiler's binder reports it, and the emitted `class static` throws at load.
  const reserved = 'class static { m() {} }\nexport default function Page() { return null; }';
  assert.notDeepStrictEqual(categories(reserved), [], 'class static');
  assert.notDeepStrictEqual(categories('const let = 1;\nexport default function Page() { return null; }'), [], 'const let');
  // TypeScript parses `<>` and erases it; its checker reports "Type parameter list cannot be empty".
  assert.notDeepStrictEqual(categories('function f<>() {}\nexport default function Page() { return null; }'), [], 'empty type parameters');
  assert.notDeepStrictEqual(categories('const x = f<>();\nexport default function Page() { return null; }'), [], 'empty type arguments');
  // A property, a method or an object key may be named by a reserved word; that is not a binding, and stays accepted.
  assert.deepStrictEqual(categories('const o = { static: 1, let: 2 };\nclass C { static() {} }\nexport default function Page() { return o.static; }'), []);
});

test('every committed page passes the parser-only structure gate', () => {
  const pages = committedPages();
  assert.ok(pages.length >= 61);
  for (const { id, source } of pages) assert.deepStrictEqual(categories(source), [], id);
});
