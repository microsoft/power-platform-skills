'use strict'; // @test area=genpage layer=entry kind=behaviour
// Contract tests for the literal/comment blanker that backs the promotion gate and the eval's
// effect scoper. These checks load no TypeScript parser, so this hand-rolled lexer stands in for a TSX
// parser — which makes its FALSE-POSITIVE behaviour (wrongly rejecting a real page) as important as
// its ability to reject prose. The corpus test below runs it over every .tsx the repo ships.

const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { blankLiterals, ofTakesOperand, blankNonCodePreservingTemplateExpressions, commentRanges, endsMidStatement, findElisionMarker, hasDefaultExport, hasUnbalancedBrackets, scanTemplateExpressionEnd, expressionPosition, opensTypeParameters, elementFailsAt, elementChildren, isTrivia, isSingleLineTrivia, trimTrivia, TRIVIA_CLASS, WS, AMBIGUITY_KINDS, ANGLE_AFTER, ANGLE_AFTER_LINE_BREAK, NO_MEMBER_BEFORE, RESERVED_WORDS, TYPE_PARAMETER_MODIFIERS, MEMBER_NAME_OPERATORS } = require('../../../../../../plugins/model-apps/engine/features/pages/source-literals.js');
const { navReferencedKeys, strayPageRefs, resolvePageRefs } = require('../../../../../../plugins/model-apps/scripts/host/pageref-resolver.js');
const { pageStructureProblems } = require('../../../../../../plugins/model-apps/scripts/host/page-structure.js');
// These tests hold the lexer to its own rules — what it reads for certain, what it reports as a guess, and what a guess costs a page — so they read pages with
// the lexer alone. Where the lexer guesses, the gates ask the TypeScript parser (typescript-views.js), which parser-check.test.js tests.
require('../../../../../../plugins/model-apps/scripts/host/typescript-views.js').setParserCheck(false);

const { loadTypescriptOracle, loadBabelOracle } = require('../helpers/typescript-oracle.js');
const { FRAMES, tokenVocabulary, programsFor, cleanSourceFile, readingAt, isElement, SIGNATURE_ENDINGS, HIDING_ENDINGS, CERTAIN_ELEMENTS, GUESSED_ELEMENTS, HIDDEN_TEXT_ELEMENTS, UNREAD_LIST_ELEMENTS, MEMBER_ELEMENT_FRAMES, NO_MEMBER_ELEMENT_FRAMES, signaturePages, elementPages, SIGNATURE_FRAMES, DECOYS, signaturePage, EXACT_DEFAULTS, UNREAD_DEFAULTS, UNTERMINATED_DEFAULTS, PROSE_SHAPED_LINES, PROSE_OPEN_LINES, PROSE_HIDING_ELEMENTS, proseElements, PARAMETER_MODIFIERS } = require('../helpers/angle-frames.js');
const { FUNCTION_TYPE_DECLARATIONS, ELEMENT_LOOKALIKE_PAGES } = require('../helpers/misread-page.js');
const { judgeDirect } = require('../helpers/jsx-element-fuzz.js');
const { BASE_TOKENS, ALL_TOKENS, tokenTexts, drawnTexts, memberTexts, keywordTexts, keywordPairTexts, bracketTexts, wordTexts, numberWordTexts, importTypeTexts, drawnImportTypeTexts, accessorNameTexts, drawnAccessorNameTexts, tupleTexts } = require('../helpers/type-member-texts.js');

function parseDiagnosticMessages(ts, code) {
  return ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    .parseDiagnostics
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

function assertTsParses(ts, code, label) {
  assert.deepEqual(parseDiagnosticMessages(ts, code), [], label);
}

function assertTsRejects(ts, code, pattern, label) {
  assert.match(parseDiagnosticMessages(ts, code).join('\n'), pattern, label);
}

test('blanks comments, strings and template bodies while preserving offsets', () => {
  const src = 'const a = "hi"; // note\nconst b = `t${x}`; /* c */ const d = 1;';
  const out = blankLiterals(src);
  assert.equal(out.length, src.length, 'offsets must map 1:1');
  assert.ok(!/hi|note|t\$\{x\}|c\b/.test(out.replace('const d = 1;', '')), `leaked: ${out}`);
  assert.ok(out.includes('const d = 1;'), 'real code survives');
  assert.equal((out.match(/\n/g) || []).length, 1, 'newlines preserved');
});

test('an apostrophe in JSX text does not run away', () => {
  // JSX text IS blanked (it is text, not code) — the hazard is a stray apostrophe being read as a
  // string opener and blanking everything AFTER it too, which would hide the real export.
  const src = "export default function P(){ return <p>it's fine</p>; }\nconst after = 1;";
  const out = blankLiterals(src);
  assert.equal(out.length, src.length);
  assert.ok(out.includes('export default function P()'), 'code before the JSX survives');
  assert.ok(out.includes('const after = 1;'), 'code after the JSX survives');
  assert.ok(!out.includes("it's fine"), 'the JSX text itself is blanked');
  assert.ok(hasDefaultExport(src));
});

test('a quoted string that would span a newline is left alone', () => {
  // JS strings cannot contain a raw newline, so hitting one means the quote was not an opener.
  const src = "export default function P(){ return <p>don't</p>; }\nconst after = 1;";
  assert.ok(blankLiterals(src).includes('const after = 1;'));
});

test('hasDefaultExport rejects mentions that are not statements', () => {
  for (const bait of [
    // Prose in a failed worker response: the words appear in code position but not as a statement.
    'The worker says export default GeneratedComponent is required.\n',
    'const prose = "export default GeneratedComponent";\n',
    "const prose = 'export default P';\n",
    '/* export default */\nThis is prose\n',
    '// export default function P(){}\nconst x = 1;\n',
    'const t = `\nexport default Foo\n`;\n',
    'export default;\n',
    'export function P() {}\n',
    '',
  ]) {
    assert.equal(hasDefaultExport(bait), false, `wrongly accepted: ${JSON.stringify(bait)}`);
  }
});

test('hasDefaultExport accepts every legitimate spelling', () => {
  for (const ok of [
    'export default function P(){ return null; }\n',
    'export default async function P(){ return null; }\n',
    'export default class P {}\n',
    'const P = () => null;\nexport default P;\n',
    'export default memo(function P(){ return null; });\n',
    'export default {\n  render() { return null; }\n};\n',
    'function P(){}\nexport { P as default };\n',
    "export { default } from './P';\n",
    '/**\n * export default is required\n */\nexport default function P(){ return null; }\n',
  ]) {
    assert.equal(hasDefaultExport(ok), true, `wrongly rejected: ${JSON.stringify(ok)}`);
  }
});

test('JSX text is text, not code — the false-positive cases that block real users', () => {
  // Each of these is ordinary generated-page content that a regex-only scanner misreads.
  const cases = {
    'URL in JSX text (`//` is not a comment)': 'export default function P() {\n  return <p>https://contoso.com/help</p>;\n}\n',
    'numbered JSX text (`)` is not a bracket)': 'export default function P() {\n  return <p>1) Review details</p>;\n}\n',
    'regex literal (`(` is not a bracket)': 'const re = /\\(/;\nexport default function P(){ return <div/>; }\n',
    'regex with a character class': 'const re = /[/(]/g;\nexport default function P(){ return <div/>; }\n',
    'astral char (offsets must stay UTF-16 aligned)': 'const e = "\u{1F600}(";\nexport default function P(){ return <div/>; }\n',
    'nested element inside a .map() expression': 'export default function P(){ return <div>{items.map(x => { return (<section>{x}</section>); })}</div>; }\n',
    'TSX generic arrow (`<K extends …>` is not JSX)': 'const f = <K extends keyof T>(k: K) => k;\nexport default function P(){ return <div/>; }\n',
    'TSX generic arrow, comma form': 'const f = <T,>(x: T) => x;\nexport default function P(){ return <div/>; }\n',
    'generic arrow with an object constraint': 'const pick = <T extends { id: string }>(x: T) => x.id;\nexport default function P(){ return <div/>; }\n',
    // The one-parameter form needs the comma in a .tsx file: `<T>(x: T): T => x` is an element to TypeScript there (see opensTypeParameters).
    'generic arrow with a return-type annotation': 'const f = <T,>(x: T): T => x;\nexport default function P(){ return <div/>; }\n',
    'generic arrow, braces on both sides': 'const f = <T extends { a: { b: string } }>(x: T): { r: T } => ({ r: x });\nexport default function P(){ return <div/>; }\n',
    // `;` inside an object type is not a statement terminator, and the `>` of a function type's `=>`
    // is not the generic's closing angle — both are depth-sensitive.
    'object-type constraint with semicolons': 'const getId = <T extends { id: string; name: string }>(row: T) => row.id;\nexport default function P(){ return <div/>; }\n',
    'function-type constraint (contains its own `=>`)': 'const debounce = <T extends (...args: unknown[]) => void>(fn: T) => fn;\nexport default function P(){ return <div/>; }\n',
    'return object type with semicolons': 'const toOption = <T,>(v: T): { key: string; value: T } => ({ key: String(v), value: v });\nexport default function P(){ return <div/>; }\n',
    'generic with a nested type argument': 'const f = <T extends Record<string, number>>(x: T) => x;\nexport default function P(){ return <div/>; }\n',
    'generic with a default type parameter': 'const f = <T extends Record<string, unknown> = Record<string, never>>(x: T) => x;\nexport default function P(){ return <div/>; }\n',
    'type parameters split across lines': 'const f = <\n  T extends object\n>(x: T) => x;\nexport default function P(){ return <div/>; }\n',
    'JSX text containing an open paren': 'export default function P(){ return <button>(</button>; }\n',
    'JSX text containing balanced parens': 'export default function P(){ return <div>(text) here</div>; }\n',
    'JSX text containing an arrow': 'export default function P(){ return <p>(a) => b</p>; }\n',
    // Ordinary Fluent UI V9 / Dataverse page shapes — `<` after an identifier is a type argument,
    // not JSX, and must not switch modes.
    'useState with a generic argument': 'const [rows, setRows] = useState<Item[]>([]);\nexport default function P(){ return <div/>; }\n',
    'useRef with a union generic': 'const ref = useRef<HTMLDivElement | null>(null);\nexport default function P(){ return <div/>; }\n',
    'comparison inside a JSX expression': 'export default function P(){ return <div>{a < b ? <X/> : <Y/>}</div>; }\n',
    'generic component with children': 'export default function P(){ return <List<Item> items={x}><Row/></List>; }\n',
    'JSX comment': 'export default function P(){ return <div>{/* note */}<A/></div>; }\n',
    // A signature may carry its own trivia; a `;` or `(` inside a comment or string is not structural.
    'comment inside the type-parameter list': 'const preserveRow = <T extends Record<string, unknown>, // preserve fields; do not widen\n>(row: T) => row;\nexport default function P(){ return <div/>; }\n',
    'block comment inside the signature': 'const f = <T /* keep wide */ extends object>(x: T) => x;\nexport default function P(){ return <div/>; }\n',
    'string literal type in a constraint': 'const pickKey = <T extends { kind: "a" | "b" }>(x: T) => x.kind;\nexport default function P(){ return <div/>; }\n',
    'JSX with an explicit type argument': 'export default function P(){ return <Table<Row> rows={r} />; }\n',
    'fragment': 'export default function P(){ return <><span>a</span><span>b</span></>; }\n',
    'comparison operators': 'const b = a < c && c > a;\nexport default function P(){ return <div/>; }\n',
    // #542. A `//` or `/* */` comment BETWEEN ATTRIBUTES in a JSX opening tag is valid TSX and a
    // natural thing for a generator to emit when explaining an attribute. `jsxTag` mode had no
    // comment handling at all, so an apostrophe inside one was read as an attribute-value quote,
    // which then ran to EOF (the attribute scanner does not stop at a newline, because a JSX
    // attribute value legitimately may span lines). That blanked the real `export default` and
    // miscounted every bracket after it, so promotion rejected a complete page as "truncated" —
    // and because promotion is transactional, one such page blocked the whole batch.
    'in-tag line comment': 'export default function P(){ return <button\n  type="button"\n  // wins over the base border shorthand\n  className={x}\n>hi</button>; }\n',
    'in-tag line comment with an apostrophe': 'export default function P(){ return <button\n  type="button"\n  // wins over Griffel\'s atomic output\n  className={x}\n>hi</button>; }\n',
    'in-tag block comment with an apostrophe': 'export default function P(){ return <button\n  type="button"\n  /* Griffel\'s atomic output wins */\n  className={x}\n>hi</button>; }\n',
    'in-tag comment containing a quote and a bracket': 'export default function P(){ return <button\n  // don\'t count this ( or this "\n  className={x}\n>hi</button>; }\n',
    'in-tag comment before a self-closing tag': 'export default function P(){ return <div><Icon\n  // Griffel\'s output\n  aria-hidden\n/></div>; }\n',
    // The other position a `//` can appear inside a tag WITHOUT being a comment: a template-literal
    // TYPE argument. Its content is data, so it must be consumed whole — otherwise the comment
    // branch above blanks to end of line and rejects a valid module.
    'template-literal type argument containing `//`': 'export default function P(){ return <C<`https://${string}`> />; }\n',
    'template-literal type argument containing `/*`': 'export default function P(){ return <C<`a/*b`> />; }\n',
  };
  for (const [name, code] of Object.entries(cases)) {
    assert.equal(hasDefaultExport(code), true, `default export missed: ${name}`);
    assert.equal(hasUnbalancedBrackets(code), false, `falsely unbalanced: ${name}`);
  }
});

test('a large inline generic signature stays within the lookahead window', () => {
  // The generic-vs-JSX scan is bounded so a stray `<` cannot make it walk the whole file. The bound
  // has to clear a realistic signature: this one carries a 34-member inline return object type.
  const members = Array.from({ length: 34 }, (_, i) => `field${i}: string;`).join(' ');
  const code = `const wide = <T,>(v: T): { ${members} } => ({} as never);\nexport default function P(){ return <div/>; }\n`;
  assert.equal(hasDefaultExport(code), true);
  assert.equal(hasUnbalancedBrackets(code), false);
});

test('hasUnbalancedBrackets flags a truncated write but tolerates JSX and generics', () => {
  assert.equal(hasUnbalancedBrackets('export default function P() {\n  return <div>\n'), true);
  assert.equal(hasUnbalancedBrackets('const a = (1;\n'), true);
  // `<` / `>` are never counted: JSX and TS generics make them legitimately unbalanced.
  assert.equal(hasUnbalancedBrackets('const x: Array<Record<string, number>> = [];\nexport default () => <div a={1} />;\n'), false);
  // Brackets inside strings/comments must not count.
  assert.equal(hasUnbalancedBrackets('const s = "{{{"; // )))\nexport default () => null;\n'), false);
  // ...but blanking a comment must not become a way to HIDE a real defect. A template-literal type
  // argument in a tag is consumed as data, so a malformed expression after it on the same line is
  // still visible. (When the `//` inside the template was mistaken for a comment, the rest of the
  // line — including this `{(}` — was blanked and the file read as balanced.)
  assert.equal(hasUnbalancedBrackets('export default function P() {\n  return <C<`https://${string}`> value={(} />;\n}\n'), true);
});

// A cut that leaves every bracket balanced: inside JSX, a string, a template or a comment, or right
// after a token that needs more. A complete module ends in plain code.
test('endsMidStatement catches a cut that leaves every bracket balanced', () => {
  const ok = 'import * as React from "react";\nconst Inner = () => null;\n';
  for (const [what, code] of [
    ['inside a tag name', 'export default (props) => <GeneratedCompo'],
    ['inside an attribute string', 'export default (props) => <GeneratedComponent title="x'],
    ['inside JSX text', 'export default () => <div>Loading'],
    ['inside a JSX expression', 'export default () => <div>{count'],
    ['inside a closing tag', 'export default () => <div>ok</div'],
    ['inside a self-closing tag', 'export default () => <Icon /'],
    ['inside a template', `${ok}export default Inner;\nconst note = \`unfinished`],
    ['inside a block comment', `${ok}export default Inner;\n/* trailing`],
    ['inside a string', `${ok}export default Inner;\nconst s = "abc`],
    ['inside a regex', `${ok}export default Inner;\nconst r = /ab`],
    ['after an operator', `${ok}export default Inner;\nconst total = count *`],
    ['after a dot', `${ok}export default React.`],
    ['after `new`', `${ok}export default Inner;\nconst x = new`],
    ['after `=>`', 'export default (props) =>'],
    // A statement keyword cannot end a module either: cut right after one, following a complete export.
    ['after a trailing `export`', `${ok}export default Inner;\nexport`],
    ['after a trailing `export const`', `${ok}export default Inner;\nexport const`],
    ['after a trailing `function`', `${ok}export default Inner;\nfunction`],
  ]) {
    assert.equal(endsMidStatement(code), true, what);
  }
  for (const [what, code] of [
    ['a normal page', `${ok}export default Inner;\n`],
    ['JSX as the last thing', 'export default () => <div>ok</div>'],
    ['a self-closing tag as the last thing', 'export default () => <Icon />'],
    ['a line comment as the last thing', `${ok}export default Inner; // done`],
    ['a postfix increment as the last thing', 'let x = 0;\nx++'],
    ['a non-null assertion as the last thing', 'const y = x!'],
    ['a regex as the last thing', 'const r = /a+/'],
    ['a complete template as the last thing', 'const t = `a ${b} c`'],
    // A keyword reached as a property, and `void` as a type, can end a statement.
    ['a type ending in void', `${ok}export default Inner;\ntype Handler = (e: Event) => void`],
    ['a declared function returning void', `${ok}export default Inner;\ndeclare function track(e: string): void`],
    ['a keyword-named property as the last thing', `${ok}export default Inner;\nexport const w = counts.new`],
    ['an optional keyword-named property as the last thing', `${ok}export default Inner;\nexport const w = counts?.new`],
    ['a property named delete as the last thing', `${ok}export default Inner;\nexport const d = api.delete`],
    ['a property named default as the last thing', `${ok}export default Inner;\nexport const e = mod.default`],
    ['a debugger statement as the last thing', `${ok}export default Inner;\ndebugger`],
  ]) {
    assert.equal(endsMidStatement(code), false, what);
  }
});

// Ground truth from a real parser: for each valid module, the gates accept the whole module, and any
// prefix they accept (a cut the gates cannot see) must itself parse — a syntactically complete module,
// such as `export default React` cut from `export default React.memo(Inner);`. The modules are plain
// JavaScript because Node's parser takes no JSX or TypeScript, and each ends with its default export:
// a cut inside code AFTER a complete export can stop at a point that balances and ends on a name
// (`…\nfunction helper() `), which only the build's compile step catches — a documented limit. A
// child process runs the scan, since vm.SourceTextModule needs --experimental-vm-modules.
test('every prefix the gates accept is a module a real parser accepts', () => {
  const modules = [
    'function GeneratedComponent() { return 1; }\nexport default GeneratedComponent;\n',
    'const GeneratedComponent = () => { const a = [1, 2]; return a.map((x) => x * 2); };\nexport default GeneratedComponent;\n',
    'export default function GeneratedComponent(props) { const s = `a ${props.b} c`; return s.replace(/\\/*$/, ""); }\n',
    'import * as React from "react";\nconst Inner = () => null;\nexport default React.memo(Inner);\n',
    'export default async (x) => { await x; return x; };\n',
    'export default class Page { render() { return null; } }\n',
    'const Header = () => null, GeneratedComponent = () => Header;\nexport default GeneratedComponent;\n',
    'export default (async (x) => x);\n',
    'let count = 0;\nfor (const x of [1, 2]) if (x) /\\(/.test(String(x)) && count++;\nexport default function P() { return count; }\n',
    'const counts = { new: 3 }, total = 8;\nconst pct = Math.round((counts.new / total) * 100);\nexport default function P() { return `${pct}% new`; }\n',
    'import { a as b } from "./x";\nconst { c: GeneratedComponent } = b;\nexport default GeneratedComponent;\n',
  ];
  const script = `
    const vm = require('node:vm');
    const sl = require(${JSON.stringify(require.resolve('../../../../../../plugins/model-apps/engine/features/pages/source-literals.js'))});
    const parses = (code) => { try { new vm.SourceTextModule(code); return true; } catch { return false; } };
    const accepts = (code) => sl.hasDefaultExport(code) && !sl.hasUnbalancedBrackets(code) && !sl.endsMidStatement(code);
    const out = { unparsable: [], rejected: [], brokenCuts: [] };
    for (const m of ${JSON.stringify(modules)}) {
      if (!parses(m)) { out.unparsable.push(m); continue; }
      if (!accepts(m)) out.rejected.push(m);
      for (let L = 1; L < m.length; L += 1) {
        const p = m.slice(0, L);
        if (accepts(p) && !parses(p)) out.brokenCuts.push(p);
      }
    }
    process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.unparsable, [], 'every sample module is valid JavaScript');
  assert.deepEqual(out.rejected, [], 'no complete module is refused');
  assert.deepEqual(out.brokenCuts, [], 'no prefix that fails to parse is accepted');
});

// Inside `${…}` a `/` is a regex or a division depending on the CODE before it. A comment's last word
// is not that code, in either direction.
test('a closed TypeScript type assertion inside a template expression is an operand before division', () => {
  const code = [
    'import React from "react";',
    'const total = 12, count = 2;',
    'const label = `${total as NonNullable<number> / count}/month`;',
    'const GeneratedComponent = () => React.createElement("span", null, label);',
    'export default GeneratedComponent;',
  ].join('\n');
  assert.equal(hasDefaultExport(code), true);
  assert.equal(hasUnbalancedBrackets(code), false);
  assert.equal(endsMidStatement(code), false);
});

test('an arrow before a regex is not mistaken for a generic close', () => {
  const code = 'const pattern = count<limit ? () => /\\(/ : () => /none/;\nexport default function P(){ return null; }';
  assert.equal(hasDefaultExport(code), true);
  assert.equal(hasUnbalancedBrackets(code), false);
  assert.equal(endsMidStatement(code), false);
});

test('spaced type arguments after a type assertion are operands before division', () => {
  const code = [
    'const total = 12, count = 2;',
    'const label = `${total as NonNullable< number > / count}/month`;',
    'const GeneratedComponent = () => label;',
    'export default GeneratedComponent;',
  ].join('\n');
  assert.equal(hasDefaultExport(code), true);
  assert.equal(hasUnbalancedBrackets(code), false);
  assert.equal(endsMidStatement(code), false);
});

test('a complete multiline JSX self-closing tag at EOF is not mid-statement', () => {
  const code = 'export default () => <div\n  title="Ready"\n/>';
  assert.equal(endsMidStatement(code), false);
});

test('a comment inside a template expression does not decide what a following slash is', () => {
  const exprEnd = (src) => scanTemplateExpressionEnd(src, src.indexOf('${') + 2);
  // The comment ends in `:`, which would read as a regex start — but `total / count` is a division.
  const division = 'const label = `${total // per row, then:\n  / count} items`;';
  assert.equal(exprEnd(division), division.indexOf('} items'));
  // The comment ends in a plain word, which would read as division — but this is a regex, and the
  // `}` inside it must not close the expression.
  const regex = 'const s = `${\n  // drop a trailing brace\n  /\\}$/.test(v)\n}`;';
  assert.equal(exprEnd(regex), regex.lastIndexOf('}'));
  // Same with a block comment, and with no comment at all.
  const block = 'const s = `${ /* brace: */ /\\}$/.test(v) }`;';
  assert.equal(exprEnd(block), block.lastIndexOf('}'));
  assert.equal(exprEnd('`${a /* c */} tail`'), '`${a /* c */} tail`'.indexOf('} tail'), 'a `}` right after a comment still closes');
  assert.equal(exprEnd('`${a / b} tail`'), '`${a / b} tail`'.indexOf('} tail'));
  // ...and the page as a whole keeps its export.
  const page = `${division}\nexport default function Page() { return null; }\n`;
  assert.equal(hasDefaultExport(page), true);
  assert.equal(hasUnbalancedBrackets(page), false);
});

// A `${…}` body is code and is read by the full lexer, JSX included. A brace scanner that knew no JSX
// took the `/` of `</span>` for a regex that swallowed the closing `}`, and an apostrophe in JSX text
// for a string; either way the template never ended and the page's export was blanked with it.
test('JSX inside a template expression is read as JSX', () => {
  const exprEnd = (src) => scanTemplateExpressionEnd(src, src.indexOf('${') + 2);
  for (const expr of [
    '<span>Save</span>',
    "<p>it's here</p>",
    '<a href={u}>go</a>',
    'items.map((i) => <li key={i}>{i}</li>)',
    '<Icon />',
  ]) {
    const line = `const x = \`\${${expr}}\`;`;
    assert.equal(exprEnd(line), line.lastIndexOf('}'), expr);
    const page = `${line}\nexport default function GeneratedComponent() { return 1; }\n`;
    assert.equal(hasDefaultExport(page), true, expr);
    assert.equal(hasUnbalancedBrackets(page), false, expr);
  }
  // Plain braces inside the expression nest; the expression ends at the brace that closes it.
  const obj = 'const s = `${fmt({ a: 1, b: { c: 2 } })} tail`;';
  assert.equal(exprEnd(obj), obj.indexOf('} tail'));
  // Output cut off inside the expression still terminates, without throwing.
  assert.equal(exprEnd('const x = `${<p>unfinished'), 'const x = `${<p>unfinished'.length);
});

// A keyword read back before a `/` or `<` means an expression starts — unless it is only a property
// NAME, or what precedes is a postfix operator ending an operand.
test('a keyword-named property or a postfix operator is an operand, not an expression start', () => {
  const at = (src) => expressionPosition(src, src.length);
  assert.equal(at('return '), true);
  assert.equal(at('x = typeof '), true);
  assert.equal(at('counts.new '), false, 'a property named `new`');
  assert.equal(at('counts?.in '), false, 'optional chaining reaches a property too');
  assert.equal(at('counts.\n  new '), false, 'across a line break');
  assert.equal(at('[...new '), true, "a spread's `...new` is the keyword");
  assert.equal(at('closed! '), false, 'a non-null assertion ends the operand');
  assert.equal(at('return !'), true, 'a prefix `!` starts one');
  assert.equal(at('(!!'), true);
  assert.equal(at('i++ '), false);
  assert.equal(at('i-- '), false);
  assert.equal(at('a + '), true, 'a binary `+` does not end an operand');
  // A `)` ends an operand, unless it closes a statement head: then a statement starts after it.
  assert.equal(at('(a + b) '), false);
  assert.equal(at('counts.get(k)! '), false, 'a non-null assertion on a call result');
  assert.equal(at('if (bad) '), true);
  assert.equal(at('if (bad) !'), true, 'the `!` after an `if (…)` head is a prefix `!`');
  assert.equal(at('for (const x of xs) '), true);
  assert.equal(at('for await (const x of xs) '), true, 'the head keyword sits before `await`');
  assert.equal(at('while (next(a, (b))) '), true, 'nested parentheses in the head');
  assert.equal(at('obj.if(a) '), false, 'a method named `if` is not a statement head');
  assert.equal(at('"a" '), false, 'a string literal ends an operand: `"a" / 2` divides');
  assert.equal(at('x) '), false, 'a `)` with no `(` to match ends an operand');
  // End to end: each divides, so the page is complete; the prefix `!` still opens a regex.
  for (const body of [
    'const pct = <Text>{counts.new / total}</Text>;',
    'const pct = <Text>{closed! / total}</Text>;',
    'const pct = `${Math.round((counts.new / total) * 100)}% new`;',
    'const half = <Text>{i++ / 2}</Text>;',
    'const noParen = (s) => !/\\(/.test(s);',
    'if (bad) !/\\(/.test(s) || warn();',
    'if (s) /\\(/.test(s) && warn();',
    'async function run() { for await (const x of items) /\\(/.test(String(x)); }',
    'const pct = counts.get("new")! / total;',
  ]) {
    const code = `export default function P() {\n  ${body}\n  return <div/>;\n}\n`;
    assert.equal(hasDefaultExport(code), true, body);
    assert.equal(hasUnbalancedBrackets(code), false, body);
  }
});

// A write cut off INSIDE its export statement matches the export pattern and balances, because the
// cut came before any bracket was opened. The export has to be complete.
test('hasDefaultExport requires the export itself to be complete', () => {
  const imp = 'import * as React from "react";\n';
  for (const [what, code] of [
    ['a function declaration', `${imp}export default function GeneratedComponent(props: P) {\n  return <div/>;\n}\n`],
    ['a generator with generics, defaults and destructuring', `${imp}export default function* gen<T>(a = (1), { b }: { b: T }): Iterable<T> { yield b; }\n`],
    ['an anonymous function', 'export default function (props) { return null; }\n'],
    ['a class', 'export default class Page extends React.Component<P> { render() { return null; } }\n'],
    ['a declared name', 'const GeneratedComponent = () => null;\nexport default GeneratedComponent;\n'],
    ['a declared name at EOF, no semicolon', 'const GeneratedComponent = () => null;\nexport default GeneratedComponent'],
    ['a hoisted function declared after', 'export default Page;\nfunction Page() { return null; }\n'],
    ['an imported name', 'import Page from "./page";\nexport default Page;\n'],
    ['a destructured name', 'const { Page } = lib;\nexport default Page;\n'],
    ['a name with $', 'const $Page = () => null;\nexport default $Page;\n'],
    ['a name, then another statement', 'const A = 1;\nexport default A; const b = 2;\n'],
    ['an expression', 'const P = () => null;\nexport default React.memo(P);\n'],
    ['an async arrow', 'export default async (x) => { return x; };\n'],
    // A `{` where a TYPE is expected is not the body; the body comes after it.
    ['an object return type, then the body', 'export default function P(props): { id: string } {\n  return { id: "x" };\n}\n'],
    ['a union of object types', 'export default function P(): { a: 1 } | { b: 2 } { return { a: 1 }; }\n'],
    ['a generic return type', 'export default async function P(): Promise<{ ok: boolean }> { return { ok: true }; }\n'],
    ['a function-type return', 'export default function P(): () => { c: 1 } { return () => ({ c: 1 }); }\n'],
    ['a type predicate', 'export default function isX(x: unknown): x is { d: 1 } { return !!x; }\n'],
    ['type parameters holding a function type', 'export default function P<T extends (a: string) => void>(cb: T) { cb("x"); }\n'],
    ['the body brace on its own line', 'export default function P(props)\n{\n  return null;\n}\n'],
    ['a class with an object type argument', 'export default class Foo extends React.Component<{ id: string }> { render() { return null; } }\n'],
    ['a class extending a call', 'export default class Foo extends mixin({ a: 1 }) { }\n'],
    ['an abstract class', 'export default abstract class Foo { }\n'],
    ['an async arrow with a bare parameter', 'export default async x => x;\n'],
    ['a name that is also a modifier', 'const async = () => null;\nexport default async;\n'],
    ['a renamed import', 'import { X as Page } from "./x";\nexport default Page;\n'],
    ['a namespace import', 'import * as Page from "./x";\nexport default Page;\n'],
    ['a destructured key alias', 'const { a: Page } = lib;\nexport default Page;\n'],
    ['an array destructuring', 'const [Page] = list;\nexport default Page;\n'],
    ['a generator declared with the star on its name', 'function *Page() { yield 1; }\nexport default Page;\n'],
    // A later declarator of a list, even past a comma inside type arguments.
    ['a later declarator', 'const Header = () => null, GeneratedComponent = () => null;\nexport default GeneratedComponent;\n'],
    ['a later declarator with a type', 'let count = 0, GeneratedComponent: React.FC = () => null;\nexport default GeneratedComponent;\n'],
    ['a declarator after type arguments', 'const cache = new Map<string, number>(), Page = () => null;\nexport default Page;\n'],
    ['a bare let declarator', 'let count = 0, Page;\nPage = () => null;\nexport default Page;\n'],
    ['a definite-assignment declarator', 'let count = 0, Page!: React.FC;\nPage = () => null;\nexport default Page;\n'],
    ['a pattern as a later declarator', 'const a = 1, { Page } = lib;\nexport default Page;\n'],
    ['an expression ending in a type assertion', 'const P = () => null;\nexport default P as React.FC;\n'],
    ['a parenthesized function expression at the end', 'export default (function P() { return null; })'],
    ['a parenthesized typed function expression at the end', 'export default (function P(): void { })'],
    ['a parenthesized name at the end', 'function GeneratedComponent() { return 1; }\nexport default (GeneratedComponent)'],
    ['a parenthesized async arrow at the end', 'export default (async (x) => x)'],
    ['a parenthesized ternary at the end', 'const A = 1, B = 2;\nexport default (ok ? A : B)'],
    ['a parenthesized object at the end', 'export default ({ a: 1 })'],
    ['a parenthesized arrow with a return type at the end', 'export default ((props: P): JSX.Element => <Page {...props} />)'],
    ['a typed arrow export', 'export default (props: P): JSX.Element => <Page {...props} />;\n'],
    ['an untyped arrow export with a return type', 'export default (props): JSX.Element => <Page {...props} />;\n'],
    ['a ternary after a leading group', 'const a = 1, b = 2, c = 3;\nexport default (a) ? b : c'],
    ['a spread inside a call in the group', 'const f = (...x) => x, args = [];\nexport default (f(...args))'],
    ['an arrow with its body', 'export default (props) => null;\n'],
    ['an array pattern inside an object pattern', 'const { a: [Page] } = lib;\nexport default Page;\n'],
    // A member chain followed by a line break is a complete statement (a cut would have removed it).
    ['a member chain on its own line', 'import * as React from "react";\nexport default React.memo\n'],
    ['a syntactically complete member chain at EOF (documented cut limit)', 'import * as React from "react";\nconst Inner = () => null;\nexport default React.memo'],
    ['a syntactically complete partial member name at EOF (documented cut limit)', 'import * as React from "react";\nconst Inner = () => null;\nexport default React.mem'],
    ['a member chain at EOF', 'const pages = { Home: () => null };\nexport default pages.Home'],
    ['an imported namespace member chain at EOF', 'import * as UI from "@fluentui/react-components";\nexport default UI.Spinner'],
    ['a typed object member chain at EOF', 'const pages: Record<string, () => null> = { Home: () => null };\nexport default pages.Home'],
    ['a return type naming a property like a statement word', 'export default function P(): Schema.module { return null as any; }\n'],
    // Overload signatures come before the body; any complete `export default` will do.
    ['overloads', 'export default function f(x: string): string;\nexport default function f(x: any) { return x; }\n'],
    // Identifiers may be non-ASCII.
    ['a non-ASCII function name', 'export default function Página(props) { return null; }\n'],
    ['a non-ASCII exported name', 'const Página = () => null;\nexport default Página;\n'],
    ['an exported name starting non-ASCII', 'const Ñame = () => null;\nexport default Ñame;\n'],
  ]) {
    assert.equal(hasDefaultExport(code), true, what);
  }
  for (const [what, code] of [
    ['cut after the parameter list', `${imp}export default function GeneratedComponent(props: P)`],
    ['cut after a return type', `${imp}export default function GeneratedComponent(props: P): JSX.Element`],
    ['cut after an object return type', `${imp}export default function GeneratedComponent(props): { id: string }`],
    ['cut after a union return type', `${imp}export default function P(): { a: 1 } | { b: 2 }`],
    ['cut after the type parameters', `${imp}export default function P<T extends { id: string }>`],
    ['cut inside the type parameters', `${imp}export default function P<T`],
    ['cut after the name', `${imp}export default function GeneratedComponent`],
    ['cut inside the keyword', `${imp}export default func`],
    ['cut in a class header', `${imp}export default class Page extends React.Component<P>`],
    ['cut after a class type argument', `${imp}export default class Foo extends React.Component<{ id: string }>`],
    ['a header followed by another statement', `${imp}export default function GeneratedComponent()\nconst x = { a: 1 };`],
    ['a header followed by an if', `${imp}export default function GeneratedComponent()\nif (true) { return 1; }`],
    ['a header followed by a try', `${imp}export default function GeneratedComponent()\ntry { run(); } catch (e) { log(e); }`],
    ['a header followed by a with', `${imp}export default function GeneratedComponent()\nwith (obj) { return 1; }`],
    ['a header followed by an interface', `${imp}export default function GeneratedComponent()\ninterface Foo { a: number }`],
    ['a header followed by an enum', `${imp}export default function GeneratedComponent()\nenum Foo { A }`],
    ['a header followed by a namespace', `${imp}export default function GeneratedComponent()\nnamespace Foo { export const x = 1; }`],
    ['a header followed by a module', `${imp}export default function GeneratedComponent()\nmodule Foo { }`],
    ['a header followed by a declare', `${imp}export default function GeneratedComponent()\ndeclare const x: number;`],
    ['cut in an abstract class header', `${imp}export default abstract class Foo`],
    ['cut inside the keyword after abstract', `${imp}export default abstract clas`],
    ['cut right after async', `${imp}export default async`],
    ['cut inside the keyword after async', `${imp}export default async functi`],
    ['cut at an arrow', `${imp}export default (props) =>`],
    ['cut at an async arrow', `${imp}export default async (x) =>`],
    ['only an overload signature', 'export default function f(x: string): string;\nexport default function f(x: any)'],
    ['cut mid-name', 'const GeneratedComponent = () => null;\nexport default GeneratedComp'],
    ['a name the module never has', 'export default Page;\n'],
    ['a name only a string mentions', 'const s = "Page";\nexport default Page;\n'],
    // Mentioned, but never bound at module level.
    ['cut to the `as` of an import', 'import * as React from "react";\nexport default as'],
    ['a name only a parameter binds', 'const f = (a) => a.id;\nexport default a'],
    ['a name only a property carries', 'const o = { Page: 1 };\nexport default Page;\n'],
    ['a name that is only a destructuring key', 'const { Page: other } = lib;\nexport default Page;\n'],
    ['a name renamed away on import', 'import { Page as Other } from "./x";\nexport default Page;\n'],
    ['a name inside a destructuring that never closes', 'const { Page\nexport default Page;\n'],
    ['the `as` of a renamed import', 'import { Button as FluentButton } from "@fluentui/react-components";\nexport default as'],
    ['the `type` keyword of an import', 'import { type Foo } from "./x";\nexport default type'],
    ['a name only an array literal holds', 'const list = [a, Page];\nexport default Page;\n'],
    ['a const declarator with no initializer', 'const Header = 1, as\nexport default as'],
    ['a computed destructuring key', 'const { [GeneratedComponent]: x } = obj;\nexport default GeneratedComponent;\n'],
    // An expression that stops at a token needing more.
    ['cut after a dot', 'import * as React from "react";\nexport default React.'],
    ['cut after an optional dot', 'import * as React from "react";\nexport default React?.'],
    ['cut after a member dot at EOF', 'const pages = { Home: () => null };\nexport default pages.'],
    ['cut after an optional member dot at EOF', 'const pages = { Home: () => null };\nexport default pages?.'],
    ['cut after `as`', 'const P = () => null;\nexport default P as'],
    ['cut after `as` and a namespace', 'const P = () => null;\nexport default P as React.'],
    ['cut after `satisfies`', 'const P = () => null;\nexport default P satisfies'],
    ['cut after `?`', 'const P = () => null;\nexport default ok ?'],
    ['cut after `&&`', 'const P = () => null;\nexport default ok &&'],
    // An arrow cut off after parameters that cannot be an expression.
    ['cut after empty arrow parameters', 'export default ()'],
    ['cut after typed arrow parameters', 'export default (props: { a: string })'],
    ['cut after optional typed arrow parameters', 'export default (props?: P)'],
    ['cut after spread arrow parameters', 'export default (...args)'],
    ['cut before the arrow of a typed arrow', 'export default (props: P): JSX.Element'],
    ['cut before the arrow of an untyped arrow with a return type', 'export default (props): JSX.Element'],
    ['cut before the arrow of a destructuring arrow with a return type', 'export default ({ id }): JSX.Element'],
    ['cut after parameters with a later rest parameter', 'export default (a, ...rest)'],
    // Not a legal arrow: no line break may come between `async` and its parameters (a SyntaxError).
    ['async, a line break, then an arrow', 'export default async\n(x) => x;\n'],
  ]) {
    assert.equal(hasDefaultExport(code), false, what);
  }
});

// A default export may be a generic arrow. In a .tsx file TypeScript reads the `<` after `export default` by its rule for a `<` where an assignment expression starts
// (parser.ts, isParenthesizedArrowFunctionExpressionWorker, the JSX branch, https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts; opensTypeParameters in
// source-literals.js): type parameters when, after an optional `const`, the first name is followed by a `,`, an `=`, or `extends` and a token that is not `=`, `>` or `/`, and
// an element otherwise. The export pattern took no `<` after `default`, so a complete page whose default export is a generic arrow was refused as having no default export.
// [what, page]
const GENERIC_ARROW_EXPORTS = [
  ['a trailing comma and a block body', 'type Props<T> = { items: T[] };\nexport default <T,>(props: Props<T>) => {\n  return <div>{props.items.length}</div>;\n};\n'],
  ['a constraint and an element body', 'export default <T extends object>(p: T) => <div/>;\n'],
  ['a const modifier', 'export default <const T,>(p: T) => <div/>;\n'],
  ['a const modifier and a constraint', 'export default <const T extends readonly unknown[]>(p: T) => <div>{p.length}</div>;\n'],
  ['a default and a trailing comma', 'export default <T = string,>(p: T) => null;\n'],
  ['a default', 'export default <T = string>(p: T) => null;\n'],
  ['a constraint and a default', 'export default <T extends object = {}>(p: T) => null;\n'],
  ['two type parameters', 'export default <T, U extends T>(p: T, q: U) => null;\n'],
  ['a return type', 'export default <T,>(p: T): JSX.Element => <div/>;\n'],
  ['an object return type', 'export default <T,>(p: T): { a: T; b: string } => ({ a: p, b: "" });\n'],
  ['a generic return type', 'export default <T,>(p: T): Promise<Array<T>> => Promise.resolve([p]);\n'],
  ['a parenthesised function type for the return type', 'export default <T,>(p: T): ((x: T) => T) => (x) => x;\n'],
  ['a function type for the return type', 'export default <T,>(p: T): (x: T) => T => (x) => x;\n'],
  ['a type predicate for the return type', 'export default <T,>(p: unknown): p is T => p !== null;\n'],
  ['a conditional return type', 'export default <T,>(p: T): T extends string ? "s" : "o" => null as never;\n'],
  ['a constraint that is a function type', 'export default <T extends (a: string) => void>(cb: T) => null;\n'],
  ['a constraint that is an object type', 'export default <T extends { id: string; name: string }>(row: T) => <div>{row.id}</div>;\n'],
  ['nested type arguments', 'export default <T extends Record<string, Array<number>>>(p: T) => null;\n'],
  ['type parameters across lines, with a comment', 'export default <\n  T extends object, // the row\n>(p: T) => null;\n'],
  ['a destructured parameter', 'export default <T,>({ items }: { items: T[] }) => <ul>{items.length}</ul>;\n'],
  ['a rest parameter', 'export default <T,>(...args: T[]) => null;\n'],
  ['no parameters', 'export default <T,>() => null;\n'],
  ['a default value that is an element with a parenthesis in its text', 'export default <T,>(p = <b>(</b>) => p;\n'],
  ['a comment before the "<"', 'export default /* the page */ <T,>(p: T) => null;\n'],
  ['a line break before the "<"', 'export default\n<T,>(p: T) => null;\n'],
  ['no semicolon at the end of the file', 'export default <T,>(p: T) => null'],
  ['a name beyond ASCII', 'export default <Τύπος,>(p: Τύπος) => null;\n'],
  ['an async arrow with a block body', 'export default async <T,>(p: T) => {\n  await Promise.resolve(p);\n  return null;\n};\n'],
  ['an async arrow with a return type', 'export default async <T extends object>(p: T): Promise<null> => null;\n'],
  ['an import, and a string that holds the same head', 'import * as React from "react";\nconst label = "<T,>";\nexport default <T,>(p: T) => <p>{label}</p>;\n'],
  // A `>` in a string or template type is no end of the type parameters, nor of a return type.
  ['a string type and a template type that hold ">"', 'export default <T extends "a>b" | `c${string}>`>(p: T): "x>y" => "x>y";\n'],
  ['a mapped return type', 'export default <T,>(p: T): { [K in keyof T]: T[K] } => p;\n'],
  ['an assertion for the return type', 'export default <T,>(p: unknown): asserts p is T => {};\n'],
  ['a return type named like a statement word, through a qualified name', 'export default <T,>(p: T): Schema.module => null as never;\n'],
  ['a name written with an escape', 'export default <\\u0054,>(p: \\u0054) => p;\n'],
  ['CRLF line endings', 'import * as React from "react";\r\nexport default <T extends object>(props: T): JSX.Element => {\r\n  return <div>ok</div>;\r\n};\r\n'],
];
// A line break before the arrow is an error that TypeScript's checker reports (TS1200), not its parser, so the page compiles; Babel's parser refuses it.
const GENERIC_ARROW_EXPORT_LINE_BREAK = 'export default <T,>(p: T)\n=> null;\n';
// What stays refused: a generic arrow cut off before its body (its brackets balance, so no other check sees the cut), a `<` that TypeScript reads as an element (no
// component the host can mount, or no page that parses at all), and prose. [what, page]
const GENERIC_ARROW_REFUSALS = [
  ['cut after the parameter list', 'import * as React from "react";\nexport default <T,>(props: P<T>)'],
  ['cut before the arrow, after a return type', 'export default <T,>(props: P<T>): JSX.Element'],
  ['cut inside the return type', 'export default <T,>(props: P<T>): Promise<'],
  ['cut at the arrow', 'export default <T,>(props: P<T>) =>'],
  ['cut after the arrow and a space', 'export default <T,>(props: P<T>) => '],
  ['cut after the arrow and a line break', 'export default <T,>(props: P<T>) =>\n'],
  ['cut after the type parameters', 'export default <T extends object>'],
  ['cut after the type parameters and their trailing comma', 'export default <T,>'],
  ['cut inside the type parameters', 'export default <T,'],
  ['cut inside a constraint that holds an arrow', 'export default <T extends (a: string) => void'],
  ['cut right after the "<"', 'export default <'],
  ['cut inside the parameter list', 'export default <T,>(props: P<T>'],
  ['a parameter list, then another statement', 'export default <T,>(props: P<T>)\nconst f = () => 1;\n'],
  ['a return type, then another statement', 'export default <T,>(props: P<T>): X\nconst f = () => 1;\n'],
  ['a return type and a semicolon', 'export default <T,>(props: P<T>): X;\nf(() => 1);\n'],
  ['a body cut at an operator', 'export default <T,>(p: T) => p +'],
  ['a body cut at a cast', 'export default <T,>(p: T) => p as'],
  ['an async arrow cut after the parameter list', 'export default async <T,>(props: P<T>)'],
  ['an async arrow cut at the arrow', 'export default async <T,>(p: T) =>'],
  ['an async arrow cut inside a constraint that holds an arrow', 'export default async <T extends (a: string) => void'],
  ['an element', 'export default <div/>;\n'],
  ['an element with text', 'export default <div>Hello</div>;\n'],
  ['a fragment', 'export default <></>;\n'],
  ['one type parameter and no comma: an element in .tsx', 'export default <T>(x) => x;\n'],
  ['one type parameter and no comma, with a typed parameter', 'export default <T>(x: T) => x;\n'],
  ['`extends` and then `>`: an element', 'export default <T extends>x</T>;\n'],
  ['a constraint and no parameter list', 'export default <T extends X>text</T>;\n'],
  ['a variance modifier, which the rule reads as an element', 'export default <in T,>(x: T) => x;\n'],
  ['`await` for the name, which is no identifier in an export', 'export default <await,>(x) => x;\n'],
  ['prose that writes a generic arrow', 'The page says export default <T,>(props: P<T>) => null is required.\n'],
  ['a generic arrow in a string', 'const s = "export default <T,>(p: T) => null";\n'],
  ['a generic arrow in a comment', '// export default <T,>(p: T) => null\nconst x = 1;\n'],
  ['a generic arrow in a template', 'const t = `\nexport default <T,>(p: T) => null\n`;\n'],
];
// `yield` for the name: TypeScript's parser takes it for an identifier outside a generator (its strict-mode error is the binder's), but whether it is one takes the
// function around it, which the lexer does not track, so the rule's answer is the guess `generic` and the element is read (opensTypeParameters). Refused, as before.
const GENERIC_ARROW_GUESSED = 'export default <yield,>(x) => x;\n';

test('hasDefaultExport accepts a complete generic-arrow default export, sync and async', () => {
  for (const [what, code] of [...GENERIC_ARROW_EXPORTS, ['a line break before the arrow', GENERIC_ARROW_EXPORT_LINE_BREAK]]) {
    assert.equal(hasDefaultExport(code), true, what);
    // The whole gate accepts the page: the brackets balance and nothing is cut off.
    assert.deepStrictEqual(pageStructureProblems(code), [], what);
  }
});

test('hasDefaultExport still refuses a generic arrow cut off before its body, an element and prose', () => {
  for (const [what, code] of [...GENERIC_ARROW_REFUSALS, ['`yield` for the name', GENERIC_ARROW_GUESSED]]) {
    assert.equal(hasDefaultExport(code), false, what);
    assert.match(pageStructureProblems(code).join('\n'), /no complete default export/, what);
  }
  // Unchanged around it: an async arrow whose `<` the rule reads as an element is no generic arrow (TypeScript reads `async<T>(x: T)` as a call, and the page compile
  // refuses the arrow after it), so it is judged as it always was — an `=>` and something after it — and an async arrow with no type parameters too.
  assert.equal(hasDefaultExport('export default async <T>(x: T) => x;\n'), true);
  assert.equal(hasDefaultExport('export default async (x) => x;\n'), true);
  assert.equal(hasDefaultExport('export default async (x) =>'), false);
  // `async` and a line break: `async` is an exported name, and what follows is another statement.
  assert.equal(hasDefaultExport('export default async\n<T,>(x: T) => x;\n'), false);
  // A complete export elsewhere in the page still counts, whatever the generic arrow before it is.
  assert.equal(hasDefaultExport('export default <T,>(p: T)\nexport default function Page() { return null; }\n'), true);
});

// The return type of a generic arrow is read to its end as TypeScript reads a type, and the arrow's `=>` must come right after it. A return type may hold an `=>` of its
// own — a function or constructor type, `(p): (x: T) => T => …` — so the first `=>` after the colon is not always the arrow's, and a write cut off right after such a type
// has no arrow and no body. And any word may name a type (TypeScript reads a type's name as an identifier name): `module`, `namespace` and `declare` are names in a type,
// not the start of a statement. [what, page]
const GENERIC_ARROW_RETURN_TYPES = [
  ['a type alias named `module`, async', 'type module<T> = Promise<T>;\nexport default async <T,>(p: T): module<T> => p;\n'],
  ['a type alias named `namespace`, async', 'type namespace<T> = Promise<T>;\nexport default async <T,>(p: T): namespace<T> => p;\n'],
  ['a type alias named `declare`', 'type declare = string;\nexport default <T,>(p: T): declare => "";\n'],
  ['an assertion about a parameter named `module`', 'export default <T,>(module: unknown): asserts module is T => {};\n'],
  ['a type predicate about a parameter named `module`', 'export default <T,>(module: unknown): module is T => true;\n'],
  ['a union of names that are keywords elsewhere', 'type type = 1; type async = 2; type of = 3;\nexport default <T,>(p: T): type | async | of => 1;\n'],
  ['a function type whose one parameter is a name, then the arrow', 'export default <T,>(p: T): (A) => T => p as never;\n'],
  ['a parenthesised union, then the arrow', 'export default <T,>(p: T): (A | B) => p as never;\n'],
  ['a parenthesised object type with members, then the arrow', 'export default <T,>(p: T): ({ a: T; b: string }) => ({ a: p, b: "" });\n'],
  ['a parenthesised tuple type that is no binding pattern, then the arrow', 'export default <T,>(p: T): ([T, T][]) => [[p, p]];\n'],
  ['a constructor type for the return type', 'export default <T,>(p: T): new () => T => null as never;\n'],
  ['an abstract constructor type for the return type', 'export default <T,>(p: T): abstract new () => T => null as never;\n'],
  ['a generic function type for the return type', 'export default <T,>(p: T): <U>(x: U) => U => (x) => x;\n'],
  ['a function type that returns a function type', 'export default <T,>(p: T): (x: T) => (y: T) => T => (x) => (y) => y;\n'],
  ['a function type in a branch of a conditional type', 'export default <T,>(p: T): T extends string ? (x: T) => T : never => null as never;\n'],
  ['type arguments on a dotted name, and an array', 'export default <T,>(p: T): A.B.C<D>[] => [];\n'],
  ['a leading "|"', 'export default <T,>(p: T): | "a" | "b" => "a";\n'],
  ['an async function type for the return type', 'export default async <T,>(p: T): Promise<(x: T) => T> => (x) => x;\n'],
  // A parenthesised object type whose key is an index signature's or a mapped type's: no binding pattern (the key holds no expression), so the parentheses hold a type and
  // the arrow follows them.
  ['a parenthesised index signature', 'export default <T,>(p: T): ({ [key: string]: T }) => ({ item: p });\n'],
  ['a parenthesised index signature, async', 'export default async <T,>(p: T): ({ [key: string]: T }) => ({ item: p });\n'],
  ['a parenthesised index signature with a number key', 'export default <T,>(p: T): ({ [index: number]: T }) => [p];\n'],
  ['a parenthesised index signature with a symbol key', 'export default <T,>(p: T): ({ [key: symbol]: T }) => ({});\n'],
  ['a parenthesised index signature with a template key', 'export default <T,>(p: T): ({ [key: `data-${string}`]: T }) => ({});\n'],
  ['a parenthesised mapped type', 'export default <T extends object>(p: T): ({ [K in keyof T]: boolean }) => null as never;\n'],
  ['a parenthesised mapped type, async', 'export default async <T extends object>(p: T): ({ [K in keyof T]: boolean }) => null as never;\n'],
  ['a parenthesised mapped type with its keys remapped', 'export default <T extends object>(p: T): ({ [K in keyof T as `get${string & K}`]: () => T[K] }) => null as never;\n'],
  ['a parenthesised optional mapped type', 'export default <T extends object>(p: T): ({ [K in keyof T]?: T[K] }) => ({});\n'],
  // A binding pattern with a computed key is a function type's parameter: the arrow follows the function type.
  ['a function type whose parameter has a computed key', 'export default <T,>(p: T): ({ [key]: value }: Record<string, T>) => void => () => {};\n'],
];
// [what, page]: cut off right after a type that holds an `=>`, or a return type that takes the arrow for its own, or no body after the arrow.
const GENERIC_ARROW_RETURN_TYPE_REFUSALS = [
  ['cut after a function type for the return type', 'export default <T,>(p: T): (x: T) => T'],
  ['cut after a constructor type', 'export default <T,>(p: T): new () => T'],
  ['cut after an abstract constructor type', 'export default <T,>(p: T): abstract new () => T'],
  ['cut after a generic function type', 'export default <T,>(p: T): <U>(x: U) => U'],
  ['cut after a function type that returns an object type', 'export default <T,>(p: T): (x: T) => { a: T }'],
  ['cut after a function type that returns a tuple', 'export default <T,>(p: T): (x: T) => [T, T]'],
  ['cut after a function type whose one parameter is a name', 'export default <T,>(p: T): (A) => T'],
  ['cut after a function type in a branch of a conditional type', 'export default <T,>(p: T): T extends string ? (x: T) => T : never'],
  ['an async arrow cut after a function type for the return type', 'export default async <T,>(p: T): (x: T) => T'],
  // TypeScript reads these return types as function types, which take the `=>` that was meant for the arrow.
  ['one name in parentheses, which is a function type', 'export default <T,>(p: T): (A) => p;\n'],
  ['a binding pattern in parentheses, which is a function type', 'export default <T,>(p: T): ({ a: T }) => p;\n'],
  // A computed key that holds an expression is a binding pattern's — `K in T` is an expression, unlike `K in keyof T` — so these are function types too.
  ['a binding pattern with a computed key in parentheses', 'export default <T,>(p: T): ({ [key]: value }) => p;\n'],
  ['a binding pattern whose computed key is an `in` expression', 'export default <T,>(p: T): ({ [K in T]: boolean }) => p;\n'],
  ['a binding pattern whose computed key has a cast', 'export default <T,>(p: T): ({ [K in Keys as X]: boolean }) => p;\n'],
  ['cut after a function type whose parameter has a computed key', 'export default <T,>(p: T): ({ [key]: value }: Record<string, T>) => void'],
  // A function type after a `|` must be parenthesised (TS1385).
  ['a function type after "|"', 'export default <T,>(p: T): A | (x: T) => B => p;\n'],
  // No body after the arrow: TypeScript reports `Expression expected`.
  ['a semicolon for the body', 'export default <T,>() => ;\n'],
  ['a declaration after the arrow', 'export default <T,>() =>\nconst x = 1;\n'],
  ['a statement word after the arrow', 'export default <T,>() => return 1;\n'],
  ['an operator after the arrow', 'export default <T,>() => * 2;\n'],
  ['an async arrow with a semicolon for the body', 'export default async <T,>() => ;\n'],
];
// [what, body]: what may follow the arrow — a block, or anything that begins an expression, a word that is a keyword elsewhere included.
const GENERIC_ARROW_BODIES = [
  ['an empty block', '{}'], ['a number', '0'], ['a name that is a keyword elsewhere', 'module'], ['`type`', 'type'], ['`let`, a name to the parser', 'let'],
  ['`this`', 'this'], ['`new`', 'new Map()'], ['`typeof`', 'typeof p'], ['a class', 'class {}'], ['a function', 'function () {}'], ['`void`', 'void 0'],
  ['a dynamic import', 'import("./x")'], ['a prefix increment', '++n'], ['a negative number', '-1'], ['a negation', '!p'], ['an array', '[p]'],
  ['a parenthesised expression', '(p)'], ['a regular expression', '/re/.test("s")'], ['a template', '`t`'], ['a string', '"s"'], ['an element', '<div/>'],
  ['a generic arrow', '<U,>(u: U) => u'], ['a fraction', '.5'],
];

test('hasDefaultExport reads a generic arrow\'s return type to its end, and wants a body after the arrow', () => {
  for (const [what, code] of GENERIC_ARROW_RETURN_TYPES) {
    assert.equal(hasDefaultExport(code), true, what);
    assert.deepStrictEqual(pageStructureProblems(code), [], what);
  }
  for (const [what, code] of GENERIC_ARROW_RETURN_TYPE_REFUSALS) {
    assert.equal(hasDefaultExport(code), false, what);
    assert.match(pageStructureProblems(code).join('\n'), /no complete default export/, what);
  }
  for (const [what, body] of GENERIC_ARROW_BODIES) {
    const code = `let n = 0;\nexport default <T,>(p: T) => ${body};\n`;
    assert.equal(hasDefaultExport(code), true, what);
    assert.deepStrictEqual(pageStructureProblems(code), [], what);
  }
});

// A default value in a binding pattern of a function type's parameter is read as TypeScript reads it, a generic call's type arguments included: the comma between them
// (`f<T, U>()`) is the call's, so the pattern is read, the parentheses hold the function type's parameters, its `=>` is its own, and a write cut right after that
// function type — no arrow, no body — is refused, as the page compile refuses it (TypeScript: `'=>' expected`). The type arguments are read strictly, each to its end
// with what its groups hold; where TypeScript reads a comparison instead (no list of types between `<` and `>`, or a `>` that nothing can follow), the value ends at its
// first comma, as JavaScript reads it. [what, default value]
const GENERIC_CALL_DEFAULTS = [
  ['a generic call', 'f<T,T>()'],
  ['a generic call with a space after the comma', 'f<T, U>()'],
  ['an instantiation expression', 'f<T, U>'],
  ['a tagged template with type arguments', 'f<T, U>`t`'],
  ['a call whose parenthesis is on the next line', 'f<T, U>\n(x)'],
  ['a trailing comma in the type arguments', 'f<T,>()'],
  ['nested type arguments', 'f<A<B<C>>, D>()'],
  ['a union, an array, literal types and a conditional type', 'f<T | U, V[], "a", -1, T extends U ? X : Y>()'],
  ['a tuple, an indexed access, a parenthesised type and a type query', 'f<[T, U], T[K], (T), typeof a.b>()'],
  ['`keyof`, `readonly` and an empty object type', 'f<keyof T, readonly U[], {}>()'],
  ['what JavaScript reads as two comparisons', 'x < y, z > (w)'],
  ['type arguments after a call, a parenthesised callee, a string and a property named `in`', 'g()<T, U>() + (f)<T, U>() + "s"<T, U>() + a.in<T, U>()'],
];
// [what, default value]: no list of types, so TypeScript reads a comparison, the value ends at the first comma and the next element is another binding — the pattern is
// read either way, and the parentheses hold the function type's parameters.
const COMPARISON_DEFAULTS = [
  ['a sum between the angle brackets', 'x < y + 1, z = q > (w)'],
  ['a comparison and a default after it', 'x < y, z = q > w'],
];
// [what, default value]: a list of types that what follows cannot follow — a name, a sign, a bracket, a `!` — is a comparison to TypeScript
// (canFollowTypeArgumentsInExpression), so `> w` is part of a binding, which no binding is: the braces make no pattern, and TypeScript refuses them as a type as well.
const COMPARISON_REFUSALS = [
  ['a name after the list', 'x < y, z > w'], ['a name after a generic name', 'f<T, U> w'], ['a sign after the list', 'f<T, U> -1'], ['a plus after the list', 'f<T, U> + 1'],
  ['a bracket after the list', 'f<T, U> [0]'], ['a brace after the list', 'f<T, U> {}'], ['a negation after the list', 'f<T, U> !x'],
];
// [what, default value]: a type argument that the strict reading does not read — a function type, an object type with members — leaves the value read to its first comma, as
// before: the pattern then reads as none, and a write cut right after such a function type is still accepted (the page compile refuses it; AGENTS.md, "TSX source lexer —
// known limits").
const UNREAD_GENERIC_CALL_DEFAULTS = [
  ['a function type for a type argument', 'f<(x: T) => U, V>()'],
  ['an object type with a member for a type argument', 'f<{ a: T }, U>()'],
];
// [what, default value]: values that TypeScript's parser or Babel's refuses in a parameter although the lexer cannot see why — a legacy octal number (TypeScript), a word
// strict code reserves (Babel) — with a generic call's type arguments before or around them. The page that only the function type's reading accepts, `({ a = V }: R) =>
// | X | null => …`, stays refused as it was: reading the type arguments only ever refuses more (genericArrowIsComplete).
const REFUSED_VALUE_DEFAULTS = [
  ['a legacy octal number in the call', 'f<T, U>(010)'], ['`await` before the call', 'await f<T, U>()'], ['`let` in the call', 'f<T, U>(let)'],
  ['`yield` in the call', 'f<T, U>(yield)'], ['`await` after the call', 'f<T, U>() + await x'],
];

test('a generic call\'s type arguments in a default value of a function type\'s parameter are read as TypeScript reads them', () => {
  const ts = loadTypescriptOracle();
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  const pages = (value) => ({
    cuts: [
      `export default <T,>(p: T): ({ a = ${value} }) => T`,
      `export default <T,>(p: T): ({ a = ${value}, b }) => T`,
      `export default async <T,>(p: T): ([a = ${value}]) => T`,
    ],
    complete: [
      `export default <T,>(p: T): ({ a = ${value} }) => T => null as never;\n`,
      `export default async <T,>(p: T): ([a = ${value}]) => T => null as never;\n`,
      // The function type's return type starts with a `|`, which begins no body: only the function type's reading takes it.
      `export default <T,>(p: T): ({ a = ${value} }: R) => | X | null => () => null;\n`,
    ],
  });
  for (const [what, value] of [...GENERIC_CALL_DEFAULTS, ...COMPARISON_DEFAULTS]) {
    const { cuts, complete } = pages(value);
    for (const code of cuts) {
      assert.equal(hasDefaultExport(code), false, `${what}: the cut is refused: ${JSON.stringify(code)}`);
      if (ts) assert.equal(parses(code), false, `TypeScript refuses ${JSON.stringify(code)}`);
    }
    for (const code of complete.slice(0, 2)) {
      assert.equal(hasDefaultExport(code), true, `${what}: ${JSON.stringify(code)}`);
      assert.deepStrictEqual(pageStructureProblems(code), [], what);
      if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
    }
    // Known limit, pinned: the page only the function type's reading accepts is accepted where the value reads the same to its first comma (a comparison: no type
    // arguments are passed over), and refused where the type arguments had to be passed over to read it — as it was before they were read — although TypeScript parses it.
    const comparison = COMPARISON_DEFAULTS.some(([name]) => name === what);
    assert.equal(hasDefaultExport(complete[2]), comparison, `${what}: ${JSON.stringify(complete[2])}`);
    if (ts) assert.equal(parses(complete[2]), true, `TypeScript parses ${JSON.stringify(complete[2])}`);
  }
  // A value TypeScript or Babel refuses in a parameter: every cut is still refused, the page that only the function type's reading accepts stays refused, and one of the
  // two parsers refuses it too.
  for (const [what, value] of REFUSED_VALUE_DEFAULTS) {
    const { cuts, complete } = pages(value);
    for (const code of cuts) assert.equal(hasDefaultExport(code), false, `${what}: the cut is refused: ${JSON.stringify(code)}`);
    assert.equal(hasDefaultExport(complete[2]), false, `${what}: ${JSON.stringify(complete[2])}`);
    if (ts && babel) assert.ok(!parses(complete[2]) || !babelParses(complete[2]), `TypeScript or Babel refuses ${JSON.stringify(complete[2])}`);
  }
  // With the call in parentheses the default value is passed over whole, as it always was.
  assert.equal(hasDefaultExport('export default <T,>(p: T): ({ a = (f<T,T>()) }) => T'), false);
  assert.equal(hasDefaultExport('export default <T,>(p: T): ({ a = (f<T,T>()) }) => T => null as never;\n'), true);
  // No pattern, so no function type takes the `=>`: the `|` after it begins no body.
  for (const [what, value] of COMPARISON_REFUSALS) {
    const code = pages(value).complete[2];
    assert.equal(hasDefaultExport(code), false, `${what}: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(code), false, `TypeScript refuses ${JSON.stringify(code)}`);
  }
  // Known limit, pinned: a type argument the strict reading does not read.
  for (const [what, value] of UNREAD_GENERIC_CALL_DEFAULTS) {
    const { cuts, complete } = pages(value);
    assert.equal(hasDefaultExport(cuts[0]), true, `${what}: the cut is accepted, a known limit`);
    for (const code of complete.slice(0, 2)) assert.equal(hasDefaultExport(code), true, `${what}: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(cuts[0]), false, `TypeScript refuses ${JSON.stringify(cuts[0])}`);
  }
});

// Known limit, pinned as it is (AGENTS.md, "TSX source lexer — known limits"): a mapped type whose key type is in parentheses (or brackets) and whose member type is a
// name, inside a parenthesised return type, is refused although TypeScript and Babel parse it, sync and async — a fail-closed reading, kept on purpose. Both parsers
// try the braces as a binding pattern first, whose computed key `[K in (keyof T)]` is an expression to them, and `(keyof T)` — two names side by side in
// parentheses — is none: the pattern fails, and the parentheses hold a type. The gate takes any group in a computed key for an operand, so `K in (keyof T)` reads as an
// expression, the braces as a binding pattern, the parentheses as a function type's parameters and the arrow as that function type's: the page reads as cut off.
// Reading such braces as a mapped type would make the gate accept a page on the strength of every token in the key and member types, which it does not check as the
// parsers do (an escaped keyword, a legacy octal number, a string escape): a reading that tried accepted pages TypeScript or Babel refuses. [what, mapped type]
const PARENTHESISED_MAPPED_TYPES = [
  ['a key type in parentheses', '{ [K in (keyof T)]: boolean }'],
  ['a key type in two pairs of parentheses', '{ [K in ((keyof T))]: boolean }'],
  ['a key type in parentheses, remapped', '{ [K in (keyof T) as K]: boolean }'],
  ['a parenthesised conditional key type', '{ [K in (T extends object ? keyof T : never)]: boolean }'],
  ['a key type in a tuple', '{ [K in [keyof T]]: boolean }'],
  ['a key type in parentheses and a union', '{ [K in (keyof T) | "extra"]: boolean }'],
  ['an object type with a member for the key type', '{ [K in ({ a: keyof T })]: boolean }'],
  ['a constructor type for the key type', '{ [K in (new () => T)]: boolean }'],
];
// [what, mapped type]: the same key types where the braces make no binding pattern for another reason — an index with no argument after the group, a `?`, a modifier,
// no member type, a `;`, a member type that is no name — hold a mapped type, as TypeScript reads them.
const PARENTHESISED_MAPPED_TYPES_READ = [
  ['an array of a parenthesised key type', '{ [K in (keyof T)[]]: boolean }'],
  ['an optional mapped type', '{ [K in (keyof T)]?: T[K] }'],
  ['`readonly` and `?`', '{ readonly [K in (keyof T)]?: T[K] }'],
  ['`-readonly` and `-?`', '{ -readonly [K in (keyof T)]-?: T[K] }'],
  ['`+readonly` and `+?`', '{ +readonly [K in (keyof T)]+?: T[K] }'],
  ['no type for the members', '{ [K in (keyof T)] }'],
  ['a semicolon after the member', '{ [K in (keyof T)]: boolean; }'],
  ['an indexed access for the member type', '{ [K in (keyof T)]: T[K] }'],
];
// [what, page]: the rewrites the limit names — the key type without its parentheses, no parentheses around the return type, a type alias.
const PARENTHESISED_MAPPED_TYPE_REWRITES = [
  ['the key type without its parentheses', 'export default <T extends object>(p: T): ({ [K in keyof T]: boolean }) => null as never;\n'],
  ['the key type without its parentheses, async', 'export default async <T extends object>(p: T): ({ [K in keyof T]: boolean }) => null as never;\n'],
  ['no parentheses around the return type', 'export default <T extends object>(p: T): { [K in (keyof T)]: boolean } => null as never;\n'],
  ['a type alias', 'type Flags<T> = { [K in (keyof T)]: boolean };\nexport default <T extends object>(p: T): Flags<T> => null as never;\n'],
];
// [what, return type, then what follows it]: TypeScript reads each of these one way, which the gate reads too.
const MAPPED_KEY_NEIGHBOURS = [
  // A key type that is an expression too: `K in (T)` is one, and so is `K in (Extract<keyof T, string>)` — an instantiation expression, whose type arguments TypeScript
  // reads as types (parseTypeArgumentsInExpression) — so the braces are a binding pattern and the arrow is the function type's.
  ['an expression in parentheses', '({ [K in (T)]: boolean })', false],
  ['an instantiation expression in parentheses', '({ [K in (Extract<keyof T, string>)]: boolean })', false],
  // No `K in`: the key is no expression and no mapped type's, and TypeScript refuses the braces either way.
  ['a parenthesised key type with no name', '({ [(keyof T)]: boolean })', false],
  ['a key type that is no type', '({ [K in (keyof T foo)]: boolean })', false],
  // A parenthesised type holds one type: a `,` after the mapped type is an error, and so is a `,` that ends its member (parseSemicolon wants a `;`).
  ['a second parameter after the braces', '({ [K in (keyof T)]: boolean }, b)', false],
  ['a comma after the member', '({ [K in (keyof T)]: boolean, })', false],
  ['the key type without parentheses', '({ [K in keyof T]: boolean })', true],
  ['the return type without parentheses', '{ [K in (keyof T)]: boolean }', true],
  // A `;` and a member after the mapped one make no binding pattern: the parentheses hold a type, which TypeScript parses
  // (only its checker refuses a member beside a mapped one).
  ['a member after the mapped one', '({ [K in (keyof T)]: boolean; b: string })', true],
];

test('known limit: a mapped type whose key type is in parentheses, inside a parenthesised return type, is refused although TypeScript parses it', () => {
  const ts = loadTypescriptOracle();
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  for (const [what, mapped] of PARENTHESISED_MAPPED_TYPES) {
    for (const modifier of ['', 'async ']) {
      const code = `export default ${modifier}<T extends object>(p: T): (${mapped}) => null as never;\n`;
      assert.equal(hasDefaultExport(code), false, `${what}: refused, a known limit: ${JSON.stringify(code)}`);
      assert.match(pageStructureProblems(code).join('\n'), /no complete default export/, what);
      if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
      if (babel) assert.equal(babelParses(code), true, `Babel parses ${JSON.stringify(code)}`);
      // The other half of the same reading: the page that only a function type's reading takes is accepted, and TypeScript refuses it (so does the page compile).
      const asFunctionType = `export default ${modifier}<T extends object>(p: T): (${mapped}) => | T | null => () => null;\n`;
      assert.equal(hasDefaultExport(asFunctionType), true, `${what}: ${JSON.stringify(asFunctionType)}`);
      if (ts) assert.equal(parses(asFunctionType), false, `TypeScript refuses ${JSON.stringify(asFunctionType)}`);
    }
  }
  // The page cut right after such a return type reads the same way, and is refused.
  assert.equal(hasDefaultExport('export default <T extends object>(p: T): ({ [K in (keyof T)]: boolean }) => T'), false);
  for (const [what, mapped] of PARENTHESISED_MAPPED_TYPES_READ) {
    for (const modifier of ['', 'async ']) {
      const code = `export default ${modifier}<T extends object>(p: T): (${mapped}) => null as never;\n`;
      assert.equal(hasDefaultExport(code), true, `${what}: ${JSON.stringify(code)}`);
      assert.deepStrictEqual(pageStructureProblems(code), [], what);
      if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
    }
  }
  for (const [what, code] of PARENTHESISED_MAPPED_TYPE_REWRITES) {
    assert.deepStrictEqual(pageStructureProblems(code), [], `${what}: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
    if (babel) assert.equal(babelParses(code), true, `Babel parses ${JSON.stringify(code)}`);
  }
  for (const [what, returnType, expected] of MAPPED_KEY_NEIGHBOURS) {
    const code = `export default <T extends object>(p: T): ${returnType} => null as never;\n`;
    assert.equal(hasDefaultExport(code), expected, `${what}: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(code), expected, `TypeScript reads ${JSON.stringify(code)} the same`);
  }
});

// Known limit, pinned as it is (AGENTS.md, "TSX source lexer — known limits"): a computed key that starts with a regular expression is taken for no expression, although
// TypeScript and Babel read one — a fail-closed reading, kept on purpose. A function type whose parameter has such a key reads as a parenthesised type, its `=>` as the
// arrow and a leading `|` of its own return type as no body, so the page is refused although both parsers parse it, sync and async; by the same reading a write cut
// right after such a function type is accepted (TypeScript refuses it, and so does the page compile). Reading the key as an expression would accept such a page
// whatever its regular expression's flags are, and Babel refuses an unknown, repeated or clashing flag that TypeScript's parser takes (its checker refuses it).
// [what, page]
const REGEX_KEY_PAGES = [
  ['a computed key that starts with a regular expression', 'export default <T,>(p: T): ({ [/key/.source]: value }: Record<string, T>) => | typeof value | null => () => null;\n'],
  ['the same, async', 'export default async <T,>(p: T): ({ [/key/.source]: value }: Record<string, T>) => | typeof value | null => () => null;\n'],
  ['a regular expression with flags and an index', 'export default <T,>(p: T): ({ [/k/gi[0]]: value }: Record<string, T>) => | T | null => () => null;\n'],
];
// [what, flags]: flags Babel refuses and TypeScript's parser takes.
const REGEX_KEY_BAD_FLAGS = [['an unknown flag', 'x'], ['a repeated flag', 'gg'], ['`u` with `v`', 'uv'], ['an upper-case flag', 'G'], ['a letter beyond ASCII', 'ü']];

test('known limit: a computed key that starts with a regular expression is no expression to the gate, whatever its flags', () => {
  const ts = loadTypescriptOracle();
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  for (const [what, code] of REGEX_KEY_PAGES) {
    assert.equal(hasDefaultExport(code), false, `${what}: refused, a known limit: ${JSON.stringify(code)}`);
    assert.match(pageStructureProblems(code).join('\n'), /no complete default export/, what);
    if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
    if (babel) assert.equal(babelParses(code), true, `Babel parses ${JSON.stringify(code)}`);
  }
  for (const [what, flags] of REGEX_KEY_BAD_FLAGS) {
    const code = `export default <T,>(p: T): ({ [/k/${flags}.source]: v }: R) => | T | null => () => null;\n`;
    assert.equal(hasDefaultExport(code), false, `${what}: refused: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(code), true, `TypeScript's parser takes ${JSON.stringify(code)}`);
    if (babel) assert.equal(babelParses(code), false, `Babel refuses ${JSON.stringify(code)}`);
  }
  // By the same reading a page cut right after such a function type, or whose arrow the function type takes, is accepted, as it always was; TypeScript refuses it.
  for (const code of ['export default <T,>(p: T): ({ [/k/]: v }) => T', 'export default <T,>(p: T): ({ [/k/]: v }) => p;\n', 'export default <T,>(p: T): ({ [K in /k/]: v }) => p;\n']) {
    assert.equal(hasDefaultExport(code), true, `accepted, a known limit: ${JSON.stringify(code)}`);
    if (ts) assert.equal(parses(code), false, `TypeScript refuses ${JSON.stringify(code)}`);
  }
  // The rewrites: no leading `|`, the key written as a string, a type alias for the function type; and an arrow without type parameters keeps its reading.
  for (const code of [
    'export default <T,>(p: T): ({ [/key/.source]: value }: Record<string, T>) => typeof value | null => () => null;\n',
    'export default <T,>(p: T): ({ ["key"]: value }: Record<string, T>) => | typeof value | null => () => null;\n',
    'type Pick1<T> = (pair: Record<string, T>) => | T | null;\nexport default <T,>(p: T): Pick1<T> => () => null;\n',
    'export default (p: T): ({ [/key/.source]: value }: Record<string, T>) => | typeof value | null => () => null;\n',
  ]) {
    assert.deepStrictEqual(pageStructureProblems(code), [], code);
    if (ts) assert.equal(parses(code), true, `TypeScript parses ${JSON.stringify(code)}`);
  }
  // A group that holds an expression is one, as TypeScript reads it: these are function types that take the arrow, refused here and by TypeScript.
  for (const code of ['(a + b)', 'keyof(T)'].map((key) => `export default <T,>(p: T): ({ [${key}]: v }) => p;\n`)) {
    assert.equal(hasDefaultExport(code), false, code);
    if (ts) assert.equal(parses(code), false, `TypeScript refuses ${JSON.stringify(code)}`);
  }
});

// With the TypeScript parser oracle set (and Babel's, where set): across the key types a page writes — each in no, one and two pairs of parentheses, in a tuple, in an
// array and in a union — and the shapes of a mapped type (modifiers, `?`, `as`, no type, a `;`), the gate accepts no page either parser refuses, and the pages
// TypeScript parses that it refuses are the known limit above: a key type in a group, whose braces read as a binding pattern.
test('mapped types in a parenthesised return type: the gate accepts no page TypeScript refuses, and refuses one it parses only where the key type is in a group', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) { t.skip('TYPESCRIPT_ORACLE_PATH is not set'); return; }
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  const types = ['keyof T', 'T', 'T | U', 'keyof T & string', 'T[number]', 'T[]', '"a" | "b"', '-1', 'typeof x', 'A.B<C>', 'readonly T[]', 'unique symbol',
    'T extends U ? keyof T : never', '[T, U]', '[]', '{}', 'Record<string, T>', 'Array<keyof T>'];
  const members = ['[K in X]: boolean', '[K in X]?: T[K]', 'readonly [K in X]: boolean', '-readonly [K in X]-?: boolean', '[K in X]', '[K in X]: boolean;', '[K in X as (K)]: boolean'];
  let accepted = 0;
  let limit = 0;
  for (const type of types) {
    for (const shape of ['X', '(X)', '((X))', '(X)[]', '[X]', '(X) | U']) {
      for (const member of members) {
        for (const tail of [' => null as never;\n', ' => T']) {
          const code = `export default <T extends object>(p: T): ({ ${member.replace('X', shape.replace('X', type))} })${tail}`;
          if (hasDefaultExport(code)) {
            accepted += 1;
            assert.equal(parses(code), true, `TypeScript refuses ${JSON.stringify(code)}`);
            if (babel) assert.equal(babelParses(code), true, `Babel refuses ${JSON.stringify(code)}`);
          } else if (parses(code)) {
            limit += 1;
            assert.ok(shape !== 'X' && shape !== '(X)[]', `refused, and TypeScript parses ${JSON.stringify(code)}`);
          }
        }
      }
    }
  }
  // Both readings are met, many times.
  assert.ok(accepted > 1000 && limit > 50, `accepted ${accepted}, refused as the known limit ${limit}`);
});

// `await` in the key of a parenthesised mapped type. TypeScript parses a return type outside the await context — an `async` arrow's too — so `await` there is a name unless
// a word, a number or a string follows it on its line: `K in (await)` is an expression, the braces are a binding pattern, and the parentheses hold a function type's
// parameters, which take the arrow's `=>` (`'=>' expected`). Babel refuses `await` as a name in a module. The gate never reads such a key as a mapped type's: the cut is
// refused, and a function type with a `|` after its `=>` is accepted, as TypeScript reads both. [what, key type]
const AWAIT_MAPPED_KEYS = [
  ['`await` in parentheses', '(await)'], ['`await` in two pairs of parentheses', '((await))'], ['`await` in a tuple', '[await]'], ['`await` and a non-null assertion', '(await!)'],
  ['`await` in parentheses, remapped', '(await) as K'], ['`await` in parentheses and a union', '(await) | U'], ['`await` before a line break', '(await\n)'],
];

test('`await` in the key of a parenthesised mapped type leaves the braces a binding pattern, as TypeScript reads them, sync and async', () => {
  const ts = loadTypescriptOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  for (const [what, key] of AWAIT_MAPPED_KEYS) {
    for (const modifier of ['', 'async ']) {
      const head = `export default ${modifier}<T,>(p: T): ({ [K in ${key}]: boolean })`;
      // [page, whether it is accepted]: the cut and a page whose `=>` the function type takes are refused; the arrow after the function type's own return type is not.
      for (const [code, expected] of [[`${head} => T`, false], [`${head} => null as never;\n`, false], [`${head} => | T | U => null as never;\n`, true]]) {
        assert.equal(hasDefaultExport(code), expected, `${what}: ${JSON.stringify(code)}`);
        if (ts) assert.equal(parses(code), expected, `TypeScript reads ${JSON.stringify(code)} the same`);
      }
    }
  }
  // A `/` after `await` divides, to TypeScript, where `await` is a name, and the page is refused, as TypeScript refuses it (the gate reads no regular expression as a
  // key's operand: the known limit above).
  for (const modifier of ['', 'async ']) {
    const code = `export default ${modifier}<T,>(p: T): ({ [K in await /r/]: boolean }) => | T | U => null as never;\n`;
    assert.equal(hasDefaultExport(code), false, code);
    if (ts) assert.equal(parses(code), false, `TypeScript refuses ${JSON.stringify(code)}`);
  }
});

// [what, mapped type, TypeScript parses the page, Babel parses it]: what a key or member type may hold — types only TypeScript's parser takes and leaves to its checker
// (a predicate, a JSDoc type, a reserved word for a type's name, `readonly` before a name, a type parameter named by a word strict code reserves), types both parsers
// take, and tokens whose spelling only a parser checks (an escaped keyword, a legacy octal number, consecutive numeric separators, a string escape out of range) beside
// their valid neighbours. The known limit above reads every such page's braces as a binding pattern, so no token in them can make the gate accept the page.
const MAPPED_TYPE_TOKENS = [
  ['a predicate for the key type', '{ [K in (asserts x)]: boolean }', true, false], ['a predicate of `this` for the key type', '{ [K in (asserts this)]: boolean }', true, false],
  ['a predicate with `is` for the key type', '{ [K in (asserts x is T)]: boolean }', true, false],
  ['a JSDoc nullable key type', '{ [K in (?T)]: boolean }', true, false], ['the JSDoc unknown type', '{ [K in (?)]: boolean }', true, false],
  ['the JSDoc any type', '{ [K in (*)]: boolean }', true, false], ['a JSDoc function type', '{ [K in (function(x): T)]: boolean }', true, false],
  ['`function` for a type', '{ [K in (function)]: boolean }', true, false], ['a reserved word for a type', '{ [K in (if)]: boolean }', true, false],
  ['`delete` for a type', '{ [K in (delete)]: boolean }', true, false], ['`class` for a type', '{ [K in (class)]: boolean }', true, false],
  ['`readonly` before a name', '{ [K in (readonly T)]: boolean }', true, false], ['`readonly` twice', '{ [K in (readonly readonly T[])]: boolean }', true, false],
  ['`infer` and a word strict code reserves', '{ [K in (infer yield)]: boolean }', true, false],
  ['a type parameter named `yield`', '{ [yield in (keyof T)]: boolean }', true, false], ['a type parameter named `static`', '{ [static in (keyof T)]: boolean }', true, false],
  ['`readonly` before an array type', '{ [K in (readonly T[])]: boolean }', true, true], ['`readonly` before an array of tuples', '{ [K in (readonly [T][])]: boolean }', true, true],
  ['`infer` and a name', '{ [K in (T extends Array<infer U> ? U : never)]: boolean }', true, true], ['`keyof this`', '{ [K in (keyof this)]: boolean }', true, true],
  ['an escaped reserved word for the member type', '{ [K in (keyof T)]: \\u0069f }', true, false],
  ['an escaped reserved word in the `as` clause', '{ [K in (keyof T) as \\u0069f]: boolean }', true, false],
  ['a reserved word in the `as` clause', '{ [K in (keyof T) as if]: boolean }', true, false],
  ['a legacy octal number in the `as` clause', '{ [K in (keyof T) as 01]: boolean }', false, false],
  ['consecutive numeric separators in the `as` clause', '{ [K in (keyof T) as 1__0]: boolean }', false, false],
  ['a string escape out of range in the `as` clause', '{ [K in (keyof T) as "\\u{110000}"]: boolean }', false, false],
  ['an escaped name for the member type', '{ [K in (keyof T)]: \\u0054 }', true, true], ['a number in the `as` clause', '{ [K in (keyof T) as 1]: boolean }', true, true],
  ['an octal number in the `as` clause', '{ [K in (keyof T) as 0o1]: boolean }', true, true], ['a numeric separator in the `as` clause', '{ [K in (keyof T) as 1_0]: boolean }', true, true],
];

test('known limit: a parenthesised mapped type is refused whatever its key and member types spell, what only one parser takes or neither does included', () => {
  const ts = loadTypescriptOracle();
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  for (const [what, mapped, typescriptParses, babelParsesIt] of MAPPED_TYPE_TOKENS) {
    for (const modifier of ['', 'async ']) {
      const code = `export default ${modifier}<T,>(p: T): (${mapped}) => null as never;\n`;
      assert.equal(hasDefaultExport(code), false, `${what}: refused: ${JSON.stringify(code)}`);
      if (ts) assert.equal(parses(code), typescriptParses, `TypeScript ${typescriptParses ? 'parses' : 'refuses'} ${JSON.stringify(code)}`);
      if (babel) assert.equal(babelParses(code), babelParsesIt, `Babel ${babelParsesIt ? 'parses' : 'refuses'} ${JSON.stringify(code)}`);
    }
  }
});

// The mapped types of a parenthesised return type, their key types drawn from a vocabulary that holds what a key may be — a type, an expression, both or neither, `await`
// and the words strict code reserves, the JSDoc types, predicates, reserved words, escaped words, numbers and strings a parser refuses — each in parentheses, in two
// pairs, in a tuple, remapped and in a union: the page that only the mapped type's reading accepts is refused for every one of them. With both parser oracles set, both
// parsers parse many of those pages (the known limit).
test('mapped types in a parenthesised return type: a key type in a group is never read as a mapped type\'s, whatever the group holds', () => {
  const ts = loadTypescriptOracle();
  const babel = loadBabelOracle();
  const parses = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length === 0;
  const babelParses = (code) => {
    try {
      babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
      return true;
    } catch {
      return false;
    }
  };
  const atoms = ['keyof T', 'T', 'await', 'await x', 'await\n', 'yield', 'yield x', 'let', 'static', 'async', 'of', 'asserts', 'asserts x', 'asserts x is T', 'this is T', 'x is T',
    'this', 'super', 'null', 'void', 'void 0', 'typeof', 'typeof x', 'typeof await', 'delete', 'delete x', 'new', 'new X', 'if', 'const', 'class', 'enum', 'function', '?T', 'T?', '?', '!T',
    'T!', '*', '-1', '1n', '"a"', 'readonly T', 'readonly T[]', 'readonly [T]', 'unique symbol', 'infer U', 'infer yield', 'T[]', 'T[number]', 'T[if]', '[T]', '[if]', '[]', '{}',
    'A.B<C>', 'A<if>', 'A<>', 'T extends U ? X : Y', 'T | U', 'x.y', 'f()', 'f(await)', 'a + b', 'a ? b', 'x!', '!x', '/re/', '/re/gg', 'x as T', 'f<T>', 'a < b', 'x in y',
    'keyof await', 'keyof yield', 'keyof if', '\\u0061wait', '\\u0061wait x', '\\u0069f', 'keyof \\u0069f', '\\u0054', '01', '1__0', '0o1', '1_0', '"\\u{110000}"', '"\\u0041"'];
  let limit = 0;
  for (const atom of atoms) {
    for (const shape of ['(X)', '((X))', '[X]', '(X) as K', '(X) | U']) {
      for (const modifier of ['', 'async ']) {
        const code = `export default ${modifier}<T,>(p: T): ({ [K in ${shape.replace('X', atom)}]: boolean }) => null as never;\n`;
        assert.equal(hasDefaultExport(code), false, JSON.stringify(code));
        if (ts && babel && parses(code) && babelParses(code)) limit += 1;
      }
    }
  }
  if (ts && babel) assert.ok(limit >= 60, `refused, and both parsers parse it: ${limit}`);
});

// An arrow with no type parameters is read as it always was (defaultExportIsComplete reads it, not genericArrowIsComplete), whatever its return type holds.
test('an arrow without type parameters keeps its reading of a return type', () => {
  for (const type of ['({ [key: string]: T })', '({ [K in keyof T]: boolean })', '({ [key]: value })', '(x: T) => T', 'module<T>', '(A) => T']) {
    assert.equal(hasDefaultExport(`export default (p: T): ${type} => null as never;\n`), true, type);
  }
});

// The reading recurses once per level of a return type that nests function types, conditional types or prefix operators; past a depth no page has, the return type is
// refused rather than read, and the text is never read twice per level: a deep or long return type neither throws nor takes long.
test('hasDefaultExport refuses a return type nested deeper than any page has, without overflowing the stack', () => {
  const started = Date.now();
  for (const deep of ['(x: T) => '.repeat(20000), 'T extends U ? X : '.repeat(20000), 'keyof '.repeat(20000), '!'.repeat(20000)]) {
    assert.equal(hasDefaultExport(`export default <T,>(p: T): ${deep}T => p;\n`), false);
  }
  // Long, but flat: a union of 20,000 members, and a group 20,000 deep, which is passed over as a whole.
  assert.equal(hasDefaultExport(`export default <T,>(p: T): ${'"a" | '.repeat(20000)}"b" => "b";\n`), true);
  assert.equal(hasDefaultExport(`export default <T,>(p: T): ${'('.repeat(20000)}T${')'.repeat(20000)} => p;\n`), true);
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
});

// The pages above, and a matrix of heads, parameter lists, return types and bodies, sync and async, against TypeScript 5.8 — the compiler the SDK builds a page with — and
// Babel. The gate accepts exactly the pages TypeScript parses as an arrow with type parameters, and refuses every text cut off between the `<` and the end of the arrow,
// which TypeScript refuses too. Babel parses every page the gate accepts as such an arrow as well; it also takes `<T>(x) => x` for one, which TypeScript reads as an
// element in .tsx, so it is no judge of the refusals. A second matrix holds return types of every form TypeScript's parser reads — names that are keywords elsewhere,
// predicates, function and constructor types that hold an `=>` of their own, parenthesised types that are and are not function types, conditional types, JSDoc forms — with
// every cut of each, and a third the first token of the body.
test('TypeScript and Babel: the gate accepts exactly the generic-arrow default exports TypeScript parses, and refuses every cut before the body', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  // What TypeScript reads `export default` as: 'error' where the page does not parse.
  const typeScriptReads = (code) => {
    const source = ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (source.parseDiagnostics.length > 0) return 'error';
    const exported = source.statements.find((statement) => ts.isExportAssignment(statement));
    if (!exported) return 'no export';
    if (ts.isArrowFunction(exported.expression)) return exported.expression.typeParameters ? 'generic arrow' : 'arrow';
    return ts.SyntaxKind[exported.expression.kind];
  };
  const refusedByTypeScript = (reading) => reading === 'error' || reading === 'no export' || /^Jsx/.test(reading);
  for (const [what, code] of GENERIC_ARROW_EXPORTS) assert.strictEqual(typeScriptReads(code), 'generic arrow', what);
  assert.strictEqual(typeScriptReads(GENERIC_ARROW_EXPORT_LINE_BREAK), 'generic arrow');
  for (const [what, code] of GENERIC_ARROW_REFUSALS) assert.ok(refusedByTypeScript(typeScriptReads(code)), `${what}: TypeScript reads ${typeScriptReads(code)}`);
  assert.strictEqual(typeScriptReads(GENERIC_ARROW_GUESSED), 'generic arrow', 'the one refusal TypeScript parses: a guess of the lexer');

  const GENERIC_HEADS = ['<T,>', '<T extends object>', '<const T,>', '<const T extends readonly unknown[]>', '<T = string>', '<T extends object = {}>', '<T, U extends T>',
    '<T extends (a: string) => void>', '<T extends Record<string, Array<number>>>', '<\n  T,\n>', '<T /* c */,>', '<T extends X>'];
  // Heads the rule reads as an element: `<T>`, `<T extends>`, a modifier, a tag name, a fragment.
  const ELEMENT_HEADS = ['<T>', '<T extends>', '<in T,>', '<div>', '<>'];
  const PARAMETERS = ['()', '(p: T)', '({ a }: { a: T }, ...rest: T[])', '(p = <b>(</b>)'];
  const RETURNS = ['', ': JSX.Element', ': { a: T; b: string }', ': Promise<Array<T>>', ': ((x: T) => T)'];
  const BODIES = [' => null', ' => <div/>', ' => {\n  return null;\n}'];
  const exports = [];
  for (const head of [...GENERIC_HEADS, ...ELEMENT_HEADS]) exports.push(['', head]);
  // After `async` a `<` is never an element, and one the rule reads as an element is judged as before (above): only the generic heads.
  for (const head of GENERIC_HEADS) exports.push(['async ', head]);
  let accepted = 0;
  let cuts = 0;
  for (const [modifier, head] of exports) {
    for (const parameters of PARAMETERS) {
      for (const returns of RETURNS) {
        for (const body of BODIES) {
          const code = `export default ${modifier}${head}${parameters}${returns}${body};\n`;
          const reading = typeScriptReads(code);
          assert.ok(reading === 'generic arrow' || refusedByTypeScript(reading), `${JSON.stringify(code)}: TypeScript reads ${reading}`);
          assert.strictEqual(pageStructureProblems(code).length === 0, reading === 'generic arrow', `${JSON.stringify(code)}: TypeScript reads ${reading}`);
          if (reading === 'generic arrow') accepted += 1;
        }
        // Every cut from the `<` to the end of the arrow. TypeScript reads no arrow in any of them: it reports an error, or reads what is left as something else
        // (`export default async <T` is the comparison `async < T`, which is no component either).
        const whole = `export default ${modifier}${head}${parameters}${returns} => null;\n`;
        const arrowEnd = whole.lastIndexOf('=>') + 2;
        for (let end = whole.indexOf('<') + 1; end <= arrowEnd; end += 1) {
          const cut = whole.slice(0, end);
          assert.ok(!/arrow$/.test(typeScriptReads(cut)), `${JSON.stringify(cut)}: TypeScript reads an arrow in the cut`);
          assert.strictEqual(hasDefaultExport(cut), false, JSON.stringify(cut));
          cuts += 1;
        }
      }
    }
  }
  assert.ok(accepted >= 1000, `generic-arrow pages accepted: ${accepted}`);

  for (const [what, code] of GENERIC_ARROW_RETURN_TYPES) assert.strictEqual(typeScriptReads(code), 'generic arrow', what);
  for (const [what, code] of GENERIC_ARROW_RETURN_TYPE_REFUSALS) assert.ok(refusedByTypeScript(typeScriptReads(code)), `${what}: TypeScript reads ${typeScriptReads(code)}`);
  for (const [what, body] of GENERIC_ARROW_BODIES) assert.strictEqual(typeScriptReads(`let n = 0;\nexport default <T,>(p: T) => ${body};\n`), 'generic arrow', what);
  // [return type, whether Babel reads it too]. TypeScript's parser reads a keyword as a type's name and the JSDoc forms, which only its checker refuses; Babel refuses them.
  const RETURN_TYPES = [
    ['T', true], ['module', true], ['module<T>', true], ['namespace', true], ['declare', true], ['type', true], ['async', true], ['of', true], ['is', true], ['asserts', true],
    ['A.B.C<D>[]', true], ['A.if', true], ['T[K]', true], ['T[][]', true], ['Promise<Array<T>>', true], ['Map<string, (x: T) => T>', true],
    ['if', false], ['const', false], ['default', false], ['class', false], ['function', false], ['let', false], ['yield', false],
    ['void', true], ['null', true], ['undefined', true], ['true', true], ['-1', true], ['1n', true], ['"s"', true], ['`a${string}`', true], ['unique symbol', true], ['this', true],
    ['keyof T', true], ['readonly T[]', true], ['infer U', true], ['typeof p', true], ['typeof p.x<T>', true], ['import("x").Y<T>', true], ['typeof import("x")', true],
    ['A | B', true], ['| A | B', true], ['& A', true], ['A & B | C', true], ['T extends U ? X : Y', true], ['A extends B ? C : D extends E ? F : G', true],
    ['T extends string ? (x: T) => T : never', true],
    ['{ a: T; b: string }', true], ['{ [K in keyof T]: T[K] }', true], ['[a: T, b?: string, ...rest: T[]]', true], ['{}', true],
    ['p is T', true], ['module is T', true], ['this is T', true], ['asserts p', true], ['asserts p is T', true], ['asserts this', true], ['asserts module is T', true],
    ['(x: T) => T', true], ['() => void', true], ['(...a: T[]) => void', true], ['(this: Window) => void', true], ['(a?) => void', true], ['({ a }: X) => void', true],
    ['(x: T) => (y: T) => T', true], ['(x: T) => { a: T }', true], ['(x: T) => [T, T]', true], ['<U>(x: U) => U', true], ['new () => T', true], ['abstract new () => T', true],
    ['(A) => T', true], ['(x: T) => x is T', true], ['(public x) => void', false], ['(a = 1) => void', false],
    ['(A | B)', true], ['(A[])', true], ['((x: T) => T)', true], ['({ a: T; b: string })', true], ['([A, B][])', true], ['({ a: T })', true], ['({ a })', true], ['({})', true], ['([A, B])', true],
    ['?string', false], ['string?', false], ['!string', false], ['T!', false], ['*', false], ['function(string): number', false],
    ['A | (x: T) => B', true], ['A & new () => B', true], ['keyof', true], ['new', true], ['this.x', true], ['A\n[]', true], ['Promise\n<T>', true], ['T\nextends U ? X : Y', true],
    ['p\nis T', true], ['A || B', true],
    // Parenthesised object types whose key is an index signature's or a mapped type's (no expression, so no binding pattern): types, and the arrow follows.
    ['({ [key: string]: T })', true], ['({ [index: number]: T })', true], ['({ [key: symbol]: T })', true], ['({ [key: `data-${string}`]: T })', true],
    ['({ [key: string]: T; a: T })', true], ['({ [key: string, x]: T })', false], ['({ [K in keyof T]: boolean })', true],
    ['({ [K in keyof T as `get${string & K}`]: () => T[K] })', true], ['({ [K in keyof T]?: T[K] })', true], ['({ readonly [K in keyof T]: T[K] })', true],
    ['({ -readonly [K in keyof T]-?: T[K] })', true],
    // A computed key that holds an expression makes a binding pattern, and the parentheses a function type's parameters: these take the arrow (TypeScript refuses the
    // pages), and with a return type of their own they are function types followed by the arrow.
    ['({ [k]: v })', true], ['({ [K in T]: boolean })', true], ['({ [K in Keys as X]: boolean })', true], ['({ [K in "a" | "b"]: boolean })', true],
    ['({ ["a"]: v, [f(x)]: w })', true], ['({ [a ? b : c]: v })', true], ['({ [k as K]: v })', true], ['({ [typeof k]: v })', true], ['({ [k!]: v })', true],
    ['({ [-1]: v })', true], ['({ [K in Union<A>]: v })', true], ['({ [k]: v }: X) => void', true], ['({ [k]: v = 1, ["s"]: w }: X) => void', true],
    ['({ [a ? b : c]: v }) => T', true], ['({ [K in T]: v }) => T', true], ['({ [new X()]: v }: X) => void', true],
  ];
  const RETURN_BODIES = [' => null', ' => (x: T) => x', ' => {\n  return null as never;\n}'];
  const returnPage = (modifier, type, body) => `export default ${modifier}<T,>(p: T): ${type}${body};\n`;
  let returnPages = 0;
  for (const modifier of ['', 'async ']) {
    for (const [type] of RETURN_TYPES) {
      for (const body of RETURN_BODIES) {
        const code = returnPage(modifier, type, body);
        const reading = typeScriptReads(code);
        assert.strictEqual(pageStructureProblems(code).length === 0, reading === 'generic arrow', `${JSON.stringify(code)}: TypeScript reads ${reading}`);
        if (reading === 'generic arrow') returnPages += 1;
      }
      // Every cut from the end of the parameter list to the end of the arrow.
      const whole = returnPage(modifier, type, ' => null');
      const arrowEnd = whole.lastIndexOf('=>') + 2;
      for (let end = whole.indexOf('):') + 1; end <= arrowEnd; end += 1) {
        const cut = whole.slice(0, end);
        assert.ok(!/arrow$/.test(typeScriptReads(cut)), `${JSON.stringify(cut)}: TypeScript reads an arrow in the cut`);
        assert.strictEqual(hasDefaultExport(cut), false, JSON.stringify(cut));
        cuts += 1;
      }
    }
  }
  assert.ok(returnPages >= 400, `pages with a return type accepted: ${returnPages}`);
  // The first token after the arrow: a block or what begins an expression is a body; a `;`, a closing bracket, an operator or a word that only begins a statement is none.
  const BODY_STARTS = [...GENERIC_ARROW_BODIES.map(([, body]) => body), ';', ')', ']', '}', ',', ':', '?', '=', '*', '%', '|', '&', '^', '>', '.x', '...x', '=> 1', '@d class {}',
    'break', 'case', 'catch', 'const x = 1', 'continue', 'debugger', 'default', 'do', 'else', 'enum', 'export', 'extends', 'finally', 'for', 'if', 'in', 'instanceof', 'return 1',
    'switch', 'throw p', 'try', 'var x', 'while', 'with', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'async', 'await p', 'yield', 'null',
    'true', 'false', 'super.x', 'delete p.x'];
  for (const body of BODY_STARTS) {
    // A `;` ends each page: a page that ends in a word some statements need more after (`let`, `yield`) is read as cut off, whatever comes before it (DANGLING_TAIL).
    const code = `let n = 0;\nexport default <T,>(p: T) => ${body};\n`;
    const reading = typeScriptReads(code);
    assert.strictEqual(hasDefaultExport(code), reading === 'generic arrow', `${JSON.stringify(code)}: TypeScript reads ${reading}`);
  }
  t.diagnostic(`${accepted} generic-arrow pages accepted as TypeScript parses them, ${returnPages} with a return type; ${cuts} cuts refused; ${BODY_STARTS.length} body starts`);

  const babel = loadBabelOracle();
  if (!babel) return t.diagnostic('no Babel parser oracle: set BABEL_ORACLE_PATH to an @babel/parser package to compare the readings');
  const babelReads = (code) => {
    let tree;
    try {
      tree = babel.parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
    } catch {
      return 'error';
    }
    const exported = tree.program.body.find((statement) => statement.type === 'ExportDefaultDeclaration');
    if (!exported) return 'no export';
    const value = exported.declaration;
    return value.type === 'ArrowFunctionExpression' && value.typeParameters ? 'generic arrow' : value.type;
  };
  for (const [what, code] of GENERIC_ARROW_EXPORTS) assert.strictEqual(babelReads(code), 'generic arrow', what);
  assert.strictEqual(babelReads(GENERIC_ARROW_EXPORT_LINE_BREAK), 'error', 'Babel refuses a line break before the arrow');
  for (const [modifier, head] of exports.filter(([, head]) => !ELEMENT_HEADS.includes(head))) {
    for (const parameters of PARAMETERS) {
      for (const returns of RETURNS) {
        for (const body of BODIES) {
          const code = `export default ${modifier}${head}${parameters}${returns}${body};\n`;
          assert.strictEqual(babelReads(code), 'generic arrow', JSON.stringify(code));
        }
      }
    }
  }
  for (const [what, code] of GENERIC_ARROW_RETURN_TYPES) assert.strictEqual(babelReads(code), 'generic arrow', what);
  for (const modifier of ['', 'async ']) {
    for (const [type, babelReadsIt] of RETURN_TYPES) {
      if (!babelReadsIt) continue;
      for (const body of RETURN_BODIES) {
        const code = returnPage(modifier, type, body);
        if (pageStructureProblems(code).length === 0) assert.strictEqual(babelReads(code), 'generic arrow', JSON.stringify(code));
      }
    }
  }
});

test('endsMidStatement distinguishes dangling operators from postfix and JSX or regex closers', () => {
  for (const [what, code] of [
    ['relational greater-than needs a right operand', 'const count = 1;\nexport default () => count >'],
    ['division slash needs a right operand', 'const count = 1;\nexport default () => count /'],
    ['JSX followed by dangling division slash needs a right operand', 'export default () => <div>Hi</div> /'],
    ['prefix bang needs its operand', 'const count = 1;\nexport default () => !'],
  ]) {
    assert.equal(endsMidStatement(code), true, what);
  }
  for (const [what, code] of [
    ['a JSX tag can end with >', 'export default () => <div />'],
    ['a regex literal can end with /', 'const re = /a+/;\nexport default re'],
    ['a postfix non-null assertion can end with !', 'const count = 1;\nexport default count!'],
  ]) {
    assert.equal(endsMidStatement(code), false, what);
  }
});

test('findElisionMarker treats any bare ellipsis line as elision, even parser-valid multiline spread', () => {
  // Documented limit: without a full parser, a line containing only `...` can be either a legal
  // multiline spread/rest or an elided block. The gate fails closed; generators should write
  // `...rows` on one line instead.
  for (const [what, code] of [
    ['multiline array spread', [
      'const rows = [1, 2];',
      'const copy = [',
      '  ...',
      '  rows',
      '];',
      'const GeneratedComponent = () => copy.length ? null : null;',
      'export default GeneratedComponent;',
    ].join('\n')],
    ['multiline object spread', 'const base = { title: "Ready" };\nconst copy = {\n  ...\n  base\n};\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['multiline call spread', 'const rows = [1, 2];\ncollect<number>(\n  ...\n  rows\n);\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['multiline optional call spread', 'const rows = [1, 2];\ncollect?.(\n  ...\n  rows\n);\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['multiline non-null call spread', 'const rows = [1, 2];\ncollect!(\n  ...\n  rows\n);\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['rest-parameter arrow with return type', 'const f = (\n  ...\n  args\n): number => args.length;\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['ternary object spread', 'const copy = ready ? { a: 1,\n  ...\n  base\n} : {};\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['case block elision', 'switch (kind) {\n  case 1: {\n    ...\n    renderRows();\n  }\n}\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['array ternary elision', 'const rows = [ready ?\n  ...\n  rows : []];\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;'],
    ['executable template elision', [
      'const GeneratedComponent = () => {',
      '  const title = `${(() => {',
      '    ...',
      '  })()}`;',
      '  return null;',
      '};',
      'export default GeneratedComponent;',
    ].join('\n')],
  ]) {
    assert.match(findElisionMarker(code) || '', /bare `\.\.\.` line/, what);
  }
  assert.equal(findElisionMarker('const { a, ...rest } = o;\nexport default rest;'), null, 'same-line object rest remains ordinary code');
  assert.equal(findElisionMarker('const rows = [...items];\nexport default rows;'), null, 'same-line array spread remains ordinary code');
});

test('TypeScript parser oracle documents tricky lexer snippets and adversarial neighbours', (t) => {
  const oracle = loadTypescriptOracle();
  if (!oracle) {
    t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
    return;
  }
  const valid = {
    'multiline object spread after {': [
      'const base = { title: "Ready" };',
      'const copy = {',
      '  ...',
      '  base',
      '};',
      'const GeneratedComponent = () => null;',
      'export default GeneratedComponent;',
    ].join('\n'),
    'generic instantiation default export at EOF': 'function Page<T>() { return null; }\nexport default Page<string>',
    'type alias with nested type arguments at EOF': 'const GeneratedComponent = () => null;\nexport default GeneratedComponent;\ntype Rows = Record<string, Array<number>>',
    'multiline cast type arguments before division in a template': [
      'const total = 12, count = 2;',
      'const label = `${total as NonNullable<',
      '  number',
      '> / count}/month`;',
      'const GeneratedComponent = () => null;',
      'export default GeneratedComponent;',
    ].join('\n'),
    'function type inside type arguments before division in a template': 'const total = 12, count = 2;\nconst label = `${total as ReturnType<() => number> / count}/month`;\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;',
    'self-closing JSX callback at EOF': 'import { Input } from "@fluentui/react-components";\nexport default () => <Input onChange={() => console.log("changed")} />',
    'TSX generic arrow with comma': 'const f = <T,>(x: T) => x;\nexport default f;',
    'relational chain a < b > c': 'const x = a < b > c;\nexport default x;',
    'nested type arguments before division': 'const total = 12, count = 2;\nconst label = `${total as Record<string, Array<number>> / count}/month`;\nexport default label;',
    'regex after statement-head paren': 'const value = 1;\nif (ready) /x/.test(value);\nexport default value;',
    'regex after return keyword': 'function f(){ return /x/; }\nexport default f;',
    'call spread split across lines': 'const y = fn(\n  ...\n  args\n);\nexport default y;',
    'array spread split across lines': 'const y = [\n  ...\n  rows\n];\nexport default y;',
    'arrow rest params': 'const f = (...args) => args.length;\nexport default f;',
    'object rest destructuring': 'const { a, ...rest } = o;\nexport default rest;',
    'non-null assertion at EOF': 'const x = y!;\nexport default x!',
    'non-null assertion before division at EOF': 'const z = x! / y;\nexport default z',
    'self-closing JSX with relational attribute at EOF': 'const x = 2;\nexport default () => <A b={x > 1} />',
    'self-closing JSX with block callback at EOF': 'export default () => <A b={() => { console.log("x"); }} />',
  };
  for (const [label, code] of Object.entries(valid)) assertTsParses(oracle, code, label);
  assertTsRejects(oracle, 'const GeneratedComponent = () => (\n  ...\n  renderRows()\n);\nexport default GeneratedComponent;', /Expression expected|Declaration or statement expected/, 'grouping parens do not allow spread');
  assertTsRejects(oracle, 'export default function GeneratedComponent() {\n  ...\n  renderRows();\n  return null;\n}', /Declaration or statement expected/, 'block elision is not TypeScript');
  assertTsRejects(oracle, 'const x = a >', /Expression expected/, 'dangling relational greater-than is not TypeScript');
});

test('navigation regex after relational greater-than remains visible', () => {
  const code = 'const marker = `${lo<hi && count > /}/.source.length ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;';
  assert.deepEqual(navReferencedKeys(code), ['details']);
});

// A cast's type may be one constituent of an intersection or union, so the check for "type arguments in a cast"
// walks back over the others to the `as`: missing it read `/ count}/` as a regex, and the page lost its default
// export. And angle brackets around an expression operator are comparisons even after a cast — pairing them as type
// arguments hid a navigation call. Every expectation matches TypeScript's parser.
test('a cast\'s type arguments reach its `as` or `satisfies` through unions, intersections and conditional types, and never span an expression operator', () => {
  const brand = 'type Brand<T> = { readonly __brand: T };\nconst total = 12, count = 2;\n';
  const complete = {
    'intersection cast before division': `${brand}const label = \`\${total as number & Brand<"USD"> / count}/month\`;\nexport default () => <p>{label}</p>;`,
    'union cast with a qualified name before division': 'namespace B { export type C<D> = D; }\nconst value = 4, n = 2;\nconst v = `${value as string | B.C<number> / n}/month`;\nexport default () => <p>{v}</p>;',
    'a qualified constituent before the name': 'namespace B { export type C = number; }\ntype Z<Q> = Q;\nconst value = 4, n = 2;\nconst v = `${value as B.C | Z<number> / n}/month`;\nexport default () => <p>{v}</p>;',
  };
  for (const [label, code] of Object.entries(complete)) {
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(hasUnbalancedBrackets(code), false, label);
    assert.equal(endsMidStatement(code), false, label);
  }
  assert.equal(endsMidStatement(`${brand}export default () => total as number & Brand<"USD"> / count /`), true,
    'a division cut after its slash is still dangling');
  const nav = 'const lo = 0, hi = 2, count = 3;\nconst marker = `${lo as number < hi && count > /}/.source.length ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default function Page() { return null; }';
  assert.deepEqual(navReferencedKeys(nav), ['details'], 'a primitive takes no type arguments, and `&&` is no type operator');
  // Without the `&&`, only the primitive rule tells the comparison apart. TypeScript reads `lo as number` and two
  // comparisons around the regex `/}/`; inside a template substitution the `/` was read as a division, and its `}`
  // closed the substitution over the navigation call.
  const primitive = 'const lo = 0, hi = 2;\nconst marker = `${lo as number < hi > /}/.source.length ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default function Page() { return null; }';
  assert.deepEqual(navReferencedKeys(primitive), ['details'], '`number` takes no type arguments');
  // A property's `:` reads like an annotation, so only the operator rule tells `lo < hi && count >` from type
  // arguments there. TypeScript reads two comparisons around the regex `/}/`.
  const property = 'const lo = 0, hi = 2, count = 3, s = "";\nconst o = { ok: lo < hi && count > /}/.test(s) };\nexport default function Page() { return null; }';
  assert.equal(hasDefaultExport(property), true);
  assert.equal(hasUnbalancedBrackets(property), false);
  assert.equal(endsMidStatement(property), false);
  const propertyNav = 'const lo = 0, hi = 2, count = 3;\nconst marker = `${({ ok: lo < hi && count > /}/.source.length }).ok ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default function Page() { return null; }';
  assert.deepEqual(navReferencedKeys(propertyNav), ['details']);
  // `=` (a type parameter's default) and `+` (a mapped-type modifier) are type syntax too, so only `&&`, `||` and
  // `??` end a type-argument match; a string-literal constituent is stepped over; and the walk has no count limit.
  const d = 'const total = 12, count = 2;\n';
  const union = Array.from({ length: 17 }, (_, i) => `T${i}`);
  for (const [label, code] of Object.entries({
    'a type parameter default in a cast': `${d}const label = \`\${total as ReturnType<<T = unknown>(x: T) => number> / count}/month\`;\nexport default () => <p>{label}</p>;`,
    'a mapped-type modifier in a cast': `${d}const label = \`\${total as ReturnType<(x: { +readonly [K in "v"]: number }) => number> / count}/month\`;\nexport default () => <p>{label}</p>;`,
    'eighteen union constituents': `${union.map((n) => `type ${n} = number;`).join('\n')}\ntype Z<Q> = Q;\n${d}const v = \`\${total as ${union.join(' | ')} | Z<number> / count}/month\`;\nexport default () => <p>{v}</p>;`,
  })) {
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(endsMidStatement(code), false, label);
  }
  assert.equal(endsMidStatement(`${d}export default () => total as ReturnType<<T = unknown>(x: T) => number> / count /`), true);
  assert.equal(endsMidStatement(`${d}export default () => total satisfies "n/a" | NonNullable<number> / count /`), true);
  assert.equal(findElisionMarker(`${d}export default function Page() {\n  const avg = total satisfies "n/a" | NonNullable<number> / count; // TODO: render chart\n  return null;\n}`),
    'a TODO/FIXME comment', 'the comment after a division is a comment, not a regex');
  // `+`, `:` and the like are an expression's at the outer level of a would-be type-argument span. Taking them for type
  // syntax paired `start < anchor + padding` in one property with `end > /}/` in the next, across the `,` and the
  // `:` between, and the page read as unbalanced.
  const siblings = 'const start = 1, anchor = 4, padding = 1, end = 9;\nconst text = "value }";\nconst bounds = {\n  startsBefore: start < anchor + padding,\n  endsAfter: end > /}/.exec(text)!.index,\n};\nexport default () => <p>{String(bounds.endsAfter)}</p>;';
  assert.equal(hasUnbalancedBrackets(siblings), false);
  assert.equal(endsMidStatement(siblings), false);
  const siblingsNav = 'const start = 1, anchor = 4, end = 9;\nconst text = "value }";\nconst marker = `${({ a: start < anchor, b: end > /}/.exec(text)!.index }).b ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default () => null;';
  assert.deepEqual(navReferencedKeys(siblingsNav), ['details']);
  // A `<` inside a group the `>` is outside of closes nothing there: `({ a: lo < hi }).a > /}/` compares twice,
  // although the `<` follows a property's `:`.
  const grouped = 'const lo = 0, hi = 2;\nconst marker = `${({ a: lo < hi }).a > /}/.source.length ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default () => null;';
  assert.deepEqual(navReferencedKeys(grouped), ['details']);
  // Only a cast gives type-argument context. A `:` was taken for an annotation's, but a division never follows an
  // annotation's type, and each `:` matched was a ternary's, a property's or a case clause's.
  const ternary = 'const skipStart = false, start = 1, anchor = 4, padding = 1, end = 9;\nconst text = "value }";\nconst checks = [\n  skipStart ? true : start < Math.max(anchor + padding, 0),\n  end > /}/.exec(text)!.index,\n];\nexport default () => <p>{checks.every(Boolean) ? "match" : "no match"}</p>;';
  assert.equal(hasUnbalancedBrackets(ternary), false);
  assert.equal(endsMidStatement(ternary), false);
  const ternaryNav = 'const skip = false, start = 1, anchor = 4, end = 9;\nconst text = "value }";\nconst marker = `${[skip ? true : start < Math.max(anchor, 0), end > /}/.exec(text)!.index][1] ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}`;\nexport default () => null;';
  assert.deepEqual(navReferencedKeys(ternaryNav), ['details']);
  const callArgs = 'const f = (a: boolean, b: boolean) => a && b;\nconst start = 1, anchor = 4, end = 9, text = "v }";\nconst r = f(start < Math.max(anchor, 0), end > /}/.exec(text)!.index);\nexport default () => <p>{String(r)}</p>;';
  assert.equal(hasUnbalancedBrackets(callArgs), false);
  // A conditional type's `:` at the outer level of a cast's type arguments is type syntax.
  const conditional = `${d}const label = \`\${total as ReturnType<() => number extends number ? number : never> / count}\`;\nexport default () => null;`;
  assert.equal(hasDefaultExport(conditional), true);
  assert.equal(endsMidStatement(conditional), false);
  // TypeScript attaches type arguments only to a plain type name on the same line as the `<`. After an indexed type,
  // a literal, or a line break, the `<` is a comparison.
  const cmp = 'const low = 1, high = 4, count = 9, text = "value }";\n';
  for (const [label, code] of Object.entries({
    'an indexed type before `<`': `type Row = { qty: number };\ntype Key = "qty";\n${cmp}const allowed = low as Row[Key] < high && count > /}/.exec(text)!.index;\nexport default () => <p>{String(allowed)}</p>;`,
    'a literal type before `<`': `${cmp}const allowed = low as 0 | 1 < high && count > /}/.exec(text)!.index;\nexport default () => <p>{String(allowed)}</p>;`,
    'a line break before `<`': `type Count = number;\n${cmp}const allowed = low as Count\n  < high && count > /}/.exec(text)!.index;\nexport default () => <p>{String(allowed)}</p>;`,
    'a CRLF line break before `<`': `type Count = number;\r\n${cmp.replace('\n', '\r\n')}const allowed = low as Count\r\n  < high && count > /}/.exec(text)!.index;\r\nexport default () => <p>{String(allowed)}</p>;`,
  })) {
    assert.equal(hasUnbalancedBrackets(code), false, label);
    assert.equal(endsMidStatement(code), false, label);
  }
  assert.deepEqual(navReferencedKeys(`type Row = { qty: number };\ntype Key = "qty";\n${cmp}const m = \`\${low as Row[Key] < high && count > /}/.exec(text)!.index ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}\`;\nexport default () => null;`), ['details']);
  // An indexed type is still a constituent before the head: `Row[Key] & Brand<"x">` casts.
  const indexedEarlier = `type Row = { qty: number };\ntype Key = "qty";\ntype Brand<T> = { __b: T };\n${d}const label = \`\${total as Row[Key] & Brand<"x"> / count}/month\`;\nexport default () => <p>{label}</p>;`;
  assert.equal(endsMidStatement(indexedEarlier), false);
  assert.equal(hasDefaultExport(indexedEarlier), true);
  // A cast whose type is itself conditional: the walk steps back over `extends … ? … :` to the `as`.
  const direct = `type Value = number | undefined;\n${d}const label = \`\${total as Value extends undefined ? 0 : NonNullable<Value> / count}/month\`;\nexport default () => <p>{label}</p>;`;
  assert.equal(hasDefaultExport(direct), true);
  assert.equal(endsMidStatement(direct), false);
  assert.equal(endsMidStatement(`type Value = number | undefined;\n${d}export default () => total as Value extends undefined ? 0 : NonNullable<Value> / count /`), true);
  // Each part of the conditional may be a union: the true branch, the constraint, the checked type.
  const vd = `type Value = number | undefined;\n${d}`;
  for (const [label, code] of Object.entries({
    'a union true branch': `${vd}const label = \`\${total as Value extends undefined ? 0 | 1 : NonNullable<Value> / count}/month\`;\nexport default () => <p>{label}</p>;`,
    'a union constraint': `${vd}const label = \`\${total as Value extends string | undefined ? 0 : NonNullable<Value> / count}/month\`;\nexport default () => <p>{label}</p>;`,
    'a union checked type': `${vd}const label = \`\${total as number | Value extends undefined ? 0 : NonNullable<Value> / count}/month\`;\nexport default () => <p>{label}</p>;`,
  })) {
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(endsMidStatement(code), false, label);
  }
  assert.equal(endsMidStatement(`${vd}export default () => total as Value extends undefined ? 0 | 1 : NonNullable<Value> / count /`), true);
  assert.deepEqual(navReferencedKeys(`${vd}const m = \`\${total as Value extends undefined ? 0 | 1 : NonNullable<Value> / count / 2 ? Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_details" }) : ""}\`;\nexport default () => null;`), ['details']);
  // A negative literal keeps its sign, and every part may lead with its operator: right after `as` or `satisfies`, the
  // checked type, the constraint after `extends`, and either branch. A false branch may chain another conditional.
  const parts = {
    'a signed literal branch': 'Value extends undefined ? -1 | 0 : NonNullable<Value>',
    'a leading-union true branch': 'Value extends undefined ? | 0 | 1 : NonNullable<Value>',
    'a leading-union false branch': 'Value extends undefined ? 0 : | 1 | NonNullable<Value>',
    'a leading-intersection false branch': 'Value extends undefined ? 0 : & NonNullable<Value>',
    'a leading-union constraint': 'Value extends | undefined | null ? 0 : NonNullable<Value>',
    'a leading-union checked type': '| Value extends undefined ? 0 : NonNullable<Value>',
    'a conditional chained in the false branch': 'Value extends undefined ? 0 : Value extends null ? 1 : NonNullable<Value>',
  };
  for (const [label, type] of Object.entries(parts)) {
    const code = `${vd}const label = \`\${total as ${type} / count}/month\`;\nexport default () => <p>{label}</p>;`;
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(endsMidStatement(code), false, label);
    assert.equal(endsMidStatement(`${vd}export default () => total as ${type} / count /`), true, `${label}, cut`);
  }
  for (const keyword of ['as', 'satisfies']) {
    const code = `type Z<Q> = Q;\n${vd}const label = \`\${total ${keyword} | number | Z<number> / count}/month\`;\nexport default () => null;`;
    assert.equal(hasDefaultExport(code), true, `a leading union after \`${keyword}\``);
    assert.equal(endsMidStatement(code), false, `a leading union after \`${keyword}\``);
  }
  // `as` and `satisfies` are contextual keywords, so each may name a type. With type arguments of its own, or before
  // `?`, `:` or `extends`, such a name is a constituent, never the cast keyword; so is one within a longer name
  // (`E.as`), and one inside an index (`Row[as | Key]`) is never reached.
  for (const [label, [alias, type]] of Object.entries({
    'a generic named `satisfies`': ['type satisfies<T> = T;\n', 'satisfies<number> & NonNullable<Value>'],
    'a generic named `as`': ['type as<T> = T;\n', 'as<number> | NonNullable<Value>'],
    'a constraint named `satisfies`': ['type satisfies = undefined;\n', 'Value extends satisfies ? 0 : NonNullable<Value>'],
    'a checked type named `as`': ['type as = number | undefined;\n', 'as extends undefined ? 0 : NonNullable<Value>'],
    'a true branch named `as`': ['type as = 0;\n', 'Value extends undefined ? as : NonNullable<Value>'],
  })) {
    const code = `${alias}${vd}const label = \`\${total as ${type} / count}/month\`;\nexport default () => <p>{label}</p>;`;
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(endsMidStatement(code), false, label);
    assert.equal(endsMidStatement(`${alias}${vd}export default () => total as ${type} / count /`), true, `${label}, cut`);
  }
  // An index is stepped over whole, its brackets matched, so nothing inside one is read as part of the cast's type:
  // a string key, a second index, a nested one, or a union key holding a type named `as` anywhere in it.
  const row = 'type as = "price";\ntype Key = "qty";\ntype Keys = ["price"];\ntype Row = { price: number; qty: number; tax: number };\n';
  for (const [label, type] of Object.entries({
    'a string index': 'Row["qty"] & NonNullable<Value>',
    'a double index': 'Row["tax"]["toFixed"] & NonNullable<Value>',
    'a nested index': 'Row[Keys[0] | Key] & NonNullable<Value>',
    'an index led by a type named `as`': 'Row[as | Key] & NonNullable<Value>',
    'an index holding a type named `as` in the middle': 'Row["tax" | as | Key] & NonNullable<Value>',
  })) {
    const code = `${row}${vd}const label = \`\${total as ${type} / count}/month\`;\nexport default () => <p>{label}</p>;`;
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(endsMidStatement(code), false, label);
    assert.equal(endsMidStatement(`${row}${vd}export default () => total as ${type} / count /`), true, `${label}, cut`);
  }
  // No cast at all: a type alias whose type holds a keyword-named type keeps the regex on the next line a regex.
  for (const [label, code] of Object.entries({
    'a member named `as`': 'enum E { as, b }\ntype Z<Q> = Q;\ntype T = E.as | Z<number>\n/}/.test("a}") && console.log(1);\nexport default () => null;',
    'an index led by a type named `as`': `${row}type Z<T> = T;\ntype Price = Row[as | Key] & Z<number>\n/}/.test("}");\nexport default () => <p>Ready</p>;`,
    'an index holding a type named `as` in the middle': `${row}type Price = Row["tax" | as | Key] & NonNullable<number>\n/}/.test("}");\nexport default () => <p>Ready</p>;`,
    'an index with a comment before `as`': `${row}type Price = Row[/* selected columns */ as | Key] & NonNullable<number>\n/}/.test("}");\nexport default () => <p>Ready</p>;`,
    'a tuple led by a type named `as`': `${row}type Z<T> = T;\ntype Pair = [as | Key] & Z<number>\n/}/.test("}");\nexport default () => <p>Ready</p>;`,
  })) {
    assert.equal(hasUnbalancedBrackets(code), false, label);
    assert.equal(endsMidStatement(code), false, label);
  }
  // A leading operator decides nothing by itself: after `)` it is an expression's `|`, and the `/` starts a regex.
  const notCast = `${vd}const bits = (count) | total < count || count > /}/.exec("a}")!.index;\nexport default () => null;`;
  assert.equal(hasUnbalancedBrackets(notCast), false);
  assert.equal(endsMidStatement(notCast), false);
});

test('endsMidStatement treats non-JSX final type argument lists as documented incomplete tails', () => {
  // Documented limit: without a full parser, a final `>` can be a type-argument close or the end
  // of a relational expression. Only recorded JSX tag closes finish a file; type-argument tails need
  // a semicolon.
  const incomplete = {
    'generic instantiation default export at EOF': 'function Page<T>() { return null; }\nexport default Page<string>',
    'generic instantiation with trivia before type arguments': 'function Page<T>() { return null; }\nexport default Page /* c */ <string>',
    'type alias with nested type arguments at EOF': 'const GeneratedComponent = () => null;\nexport default GeneratedComponent;\ntype Rows = Record<string, Array<number>>',
    'type alias with object type argument at EOF': 'const GeneratedComponent = () => null;\nexport default GeneratedComponent;\ntype Rows = Array<{ id: string; label: string }>',
    'generic-looking arrow expression at EOF': 'export default () => a<b + c>',
    'cast type arguments at EOF': 'const v = [1];\nexport default v as unknown as Array<number>',
    'satisfies type arguments at EOF': 'const counts = { a: 1 };\nexport default counts satisfies Record<string, number>',
  };
  for (const [label, code] of Object.entries(incomplete)) assert.equal(endsMidStatement(code), true, label);
  assert.equal(endsMidStatement('function Page<T>() { return null; }\nexport default Page<string>;'), false, 'semicolon makes the documented limit explicit');
  assert.equal(endsMidStatement('const GeneratedComponent = () => null;\nexport default GeneratedComponent;\ntype Rows = Array<{ id: string; label: string }>;'), false, 'semicolon makes a type alias complete');
  assert.equal(endsMidStatement('const x = a >'), true, 'dangling relational greater-than still needs a right operand');
  assert.equal(endsMidStatement('const x = a < b > c'), false, 'a complete relational chain is an operand');
});

test('cast and annotation type arguments still make a following slash division', () => {
  const complete = {
    'cast type arguments before division in a template': 'const total = 12, count = 2;\nconst label = `${total as Record<string, Array<number>> / count}/month`;\nexport default label;',
    'annotation type arguments before division': 'const total: Record<string, Array<number>> = {};\nconst label = total / count;\nexport default label;',
    'non-null assertion at EOF': 'const x = y!;\nexport default x!',
    'non-null assertion before division at EOF': 'const z = x! / y;\nexport default z',
  };
  for (const [label, code] of Object.entries(complete)) assert.equal(endsMidStatement(code), false, label);
});

test('template expression slash classification handles multiline and nested type arguments', () => {
  for (const [label, code] of Object.entries({
    'multiline type arguments before division': [
      'const total = 12, count = 2;',
      'const label = `${total as NonNullable<',
      '  number',
      '> / count}/month`;',
      'const GeneratedComponent = () => null;',
      'export default GeneratedComponent;',
    ].join('\n'),
    'function type arrow inside type arguments before division': 'const total = 12, count = 2;\nconst label = `${total as ReturnType<() => number> / count}/month`;\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;',
    'regex after statement-head paren': 'const value = 1;\nif (ready) /x/.test(value);\nexport default value;',
    'regex after return keyword': 'function f(){ return /x/; }\nexport default f;',
  })) {
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(hasUnbalancedBrackets(code), false, label);
    assert.equal(endsMidStatement(code), false, label);
  }
});

test('endsMidStatement accepts self-closing JSX EOF tags using recorded tag closes', () => {
  for (const [label, code] of Object.entries({
    'callback attribute': 'import { Input } from "@fluentui/react-components";\nexport default () => <Input onChange={() => console.log("changed")} />',
    'relational expression attribute': 'const x = 2;\nexport default () => <A b={x > 1} />',
    'block callback attribute containing a semicolon': 'export default () => <A b={() => { console.log("x"); }} />',
  })) {
    assert.equal(hasDefaultExport(code), true, label);
    assert.equal(hasUnbalancedBrackets(code), false, label);
    assert.equal(endsMidStatement(code), false, label);
  }
});

test('every committed .tsx the repo ships is accepted (false-positive corpus)', () => {
  // A false positive here would block a real user mid-build, so this is the load-bearing test:
  // the samples the worker is told to copy, and every eval fixture artifact.
  //
  // Enumerate through `git ls-files` rather than walking the directory: capture-fixture.test.js
  // creates and deletes transient `capture-cli-test-<timestamp>` fixture directories while this
  // suite runs, and a plain walk races with it (EBUSY on Windows). Only committed files are the
  // contract anyway.
  const listed = execFileSync('git', ['ls-files', '-z', '*.tsx'], {
    cwd: path.resolve(REPO_ROOT),
    encoding: 'utf8',
  }).split('\0').filter(Boolean);

  const repoRoot = path.resolve(REPO_ROOT);
  const files = listed
    .filter((p) => p.startsWith('plugins/model-apps/samples/') || p.startsWith('evals/model-apps/genpage/fixtures/'))
    .map((p) => path.join(repoRoot, p));
  assert.ok(files.length >= 20, `expected a real corpus, found ${files.length}`);

  const rejected = files.filter((f) => {
    const code = fs.readFileSync(f, 'utf8');
    return !hasDefaultExport(code) || hasUnbalancedBrackets(code);
  });
  assert.deepEqual(rejected, [], 'these real pages would have been rejected');
});

test('ECMAScript line terminators end // comments without hiding executable navigation', () => {
  for (const term of ['\r', '\n', '\r\n', '\u2028', '\u2029']) {
    const code = `// inert${term}navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})`;
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], JSON.stringify(term));
  }
});

test('page structure accepts default exports after every ECMAScript line terminator', () => {
  const { pageStructureProblems } = require('../../../../../../plugins/model-apps/scripts/host/page-structure.js');
  for (const term of ['\r', '\n', '\r\n', '\u2028', '\u2029']) {
    const code = `// header${term}export default function Page() { return null; }\n`;
    assert.deepStrictEqual(pageStructureProblems(code), [], JSON.stringify(term));
  }
});

test('string and regex literal line-terminator rules follow ECMAScript', () => {
  const ls = 'const s = "a\u2028b";\nexport default function Page() { return null; }\n';
  const ps = 'const s = "a\u2029b";\nexport default function Page() { return null; }\n';
  assert.equal(hasDefaultExport(ls), true, 'LS is legal inside string literals since ES2019');
  assert.equal(hasDefaultExport(ps), true, 'PS is legal inside string literals since ES2019');
  assert.equal(hasDefaultExport('const s = "a\rb";\nexport default function Page() { return null; }\n'), true, 'CR ends the broken string so later code remains visible');
  assert.deepStrictEqual(navReferencedKeys('const r = /a\u2028/;\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"})'), ['detail'], 'raw LS terminates a regex literal scan');
});

// A backslash continues a string across ONE line terminator, and CR LF is one terminator — so `"a\<CR><LF>b"` is a
// complete string (https://tc39.es/ecma262/#prod-LineContinuation). The string scan skipped the character after
// the backslash, the CR, and read the LF as a raw line break inside the string: the quote was refused, every quote
// after it paired the other way round, and a complete page failed as truncated. A page saved with CRLF endings and
// wrapped through a long string (generated text, an SVG path, a CSV) is exactly this shape.
const STRING_CONTINUATION_TERMINATORS = ['\n', '\r', '\r\n', '\u2028', '\u2029'];

test('a backslash continues a string across CRLF as it does across LF, CR, LS and PS', () => {
  const { pageStructureProblems } = require('../../../../../../plugins/model-apps/scripts/host/page-structure.js');
  for (const quote of ['"', "'"]) {
    for (const term of STRING_CONTINUATION_TERMINATORS) {
      const code = `const text=${quote}a\\${term}b${quote}; export default function Page(){return <p>{text}</p>;}`;
      const what = `${quote} + ${JSON.stringify(term)}`;
      assert.equal(hasDefaultExport(code), true, what);
      assert.equal(endsMidStatement(code), false, what);
      assert.equal(hasUnbalancedBrackets(code), false, what);
      assert.deepStrictEqual(pageStructureProblems(code), [], what);
      // The string is blanked as one token, the continuation included; line terminators stay, as everywhere in the mask.
      assert.equal(blankLiterals(code).slice(0, code.indexOf(';')), `const text=${quote}  ${term} ${quote}`, what);
    }
  }
  // A page saved with CRLF endings: backslash, CR, LF inside a double-quoted string.
  const crlfPage = 'const text="a\\' + '\r\n' + 'b"; export default function Page(){return <p>{text}</p>;}';
  assert.deepStrictEqual(pageStructureProblems(crlfPage), []);
  // Continuations may repeat, and may start a string.
  assert.equal(hasDefaultExport('const t = "a\\\r\nb\\\r\nc\\\r\n"; export default () => null;'), true);
  // Inside a `${…}` body, where the same lexer runs, and inside a type-parameter lookahead (skipTrivia) — where a `;` or a
  // `>` in the continued string must not end the parameter list the lookahead is judging.
  assert.equal(hasDefaultExport('const t = `${"a\\\r\nb"}`; export default () => null;'), true);
  for (const inside of [';', '>', ')']) {
    const generic = `const id = <T extends "a\\\r\nb${inside}c",>(x: T) => x;\r\nexport default () => <p>{id("z")}</p>;`;
    assert.equal(hasDefaultExport(generic), true, `generic arrow with ${inside} in a continued string`);
    assert.equal(endsMidStatement(generic), false, inside);
    const ts = loadTypescriptOracle();
    if (ts) assertTsParses(ts, generic, `TypeScript accepts the generic arrow with ${inside}`);
  }
  const ts = loadTypescriptOracle();
  if (ts) assertTsParses(ts, crlfPage, 'TypeScript accepts the CRLF page');
});

// The control for the test above: a string that really is unterminated is still refused, whatever precedes the
// break — a continuation does not make a following raw line break legal, and an escaped backslash is not one.
test('a string that is still unterminated after a CRLF continuation is refused', () => {
  const { pageStructureProblems } = require('../../../../../../plugins/model-apps/scripts/host/page-structure.js');
  const page = ' export default function Page(){return <p>{text}</p>;}';
  const refused = {
    'raw LF after a CRLF continuation': `const text="a\\\r\nb\n";${page}`,
    'raw CRLF after a CRLF continuation': `const text="a\\\r\nb\r\n";${page}`,
    'raw CR after a CR continuation': `const text="a\\\rb\r";${page}`,
    'raw CRLF after an escaped backslash': `const text="a\\\\\r\nb";${page}`,
    'the string never closes': `const text="a\\\r\nb;${page}`,
    'the file ends after the continuation': 'const text="a\\\r\n',
    'the file ends after the backslash and CR': 'const text="a\\\r',
    'the file ends after the backslash': 'const text="a\\',
  };
  for (const [what, code] of Object.entries(refused)) {
    assert.notDeepStrictEqual(pageStructureProblems(code), [], what);
  }
  const ts = loadTypescriptOracle();
  if (ts) {
    for (const [what, code] of Object.entries(refused)) {
      assert.notDeepStrictEqual(parseDiagnosticMessages(ts, code), [], `TypeScript rejects ${what}`);
    }
  }
});

// Navigation after a CRLF continuation is read like any other: the continuation must not pair the quotes the other way
// round and turn the next call's strings into code. The same boundary inside a quoted KEY (`"page\<CRLF>Type"`) must
// still let the call be seen — the key decodes to `pageType`.
test('a CRLF continuation does not hide a navigation call after it or inside its quoted key', () => {
  for (const term of STRING_CONTINUATION_TERMINATORS) {
    const label = JSON.stringify(term);
    const call = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
    assert.deepStrictEqual(navReferencedKeys(`const text="a\\${term}b"; ${call}`), ['detail'], `after a string with ${label}`);
    assert.deepStrictEqual(navReferencedKeys(`const text='a\\${term}b'; ${call}`), ['detail'], `after a single-quoted string with ${label}`);
    // A template needs no pairing — a line break is ordinary template text — but the continuation must not disturb its `${…}`.
    assert.deepStrictEqual(navReferencedKeys(`const text=\`a\\${term}b \${${call.replace('PAGEREF_detail', 'PAGEREF_inside')}} c\\${term}d\`; ${call}`), ['detail', 'inside'], `in a template with ${label}`);
    assert.deepStrictEqual(navReferencedKeys(`const text=\`a\\${term}b\`; ${call}`), ['detail'], `after a template with ${label}`);
    assert.deepStrictEqual(navReferencedKeys(`navigateTo({"page\\${term}Type":"generative",pageId:"PAGEREF_detail"})`), ['detail'], `key with ${label}`);
    assert.deepStrictEqual(navReferencedKeys(`navigateTo({pageType:"generative","page\\${term}Id":"PAGEREF_detail"})`), ['detail'], `pageId key with ${label}`);
    assert.deepStrictEqual(navReferencedKeys(`navigateTo({pageType:"generative",pageId:"PAGEREF_det\\${term}ail"})`), [], `a value with ${label} is not the canonical token`);
  }
});

// ─── Where the lexer is guessing ──────────────────────────────────────────────────────────────────────────────
//
// A lexer with no parser decides some things by heuristic: whether a `/` is a regex or a division, whether a `<` opens a JSX element, how a
// JSX tag with type arguments is scanned. A wrong guess blanks real code or reads text as code, and from there on the mask is not what the
// page means. `onAmbiguity(at, kind)` reports each such decision, as data, with the offset of the `/`, `<` or construct it could not read
// for certain. The tokenization is the same with or without a listener — the other gates depend on it — and a caller that must not trust
// what it cannot be sure of (the navigation reader) takes the earliest offset as a frontier.
//
// One test per kind: what makes the reading a guess, a raw example at its exact offset, and the nearby code that is NOT a guess.
function ambiguities(code) {
  const found = [];
  const blanked = blankNonCodePreservingTemplateExpressions(code, { onAmbiguity: (at, kind) => found.push([at, kind]) });
  assert.strictEqual(blanked, blankNonCodePreservingTemplateExpressions(code), `listening changes nothing the lexer blanks: ${JSON.stringify(code)}`);
  // A kind the list does not name would have no wording in the report a page author reads (see pageref-resolver's AMBIGUITY_TEXT).
  for (const [, kind] of found) assert.ok(AMBIGUITY_KINDS.includes(kind), `an unlisted kind: ${kind}`);
  return found;
}
const earliestAmbiguity = (code) => ambiguities(code).reduce((first, now) => (first === null || now[0] < first[0] ? now : first), null);
// [code, the text that starts at the offset the earliest ambiguity is reported at]
function assertAmbiguous(kind, cases) {
  for (const [code, at] of cases) assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf(at), kind], JSON.stringify(code));
}
function assertCertain(codes) {
  for (const code of codes) assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
}

// To this lexer `}` begins an expression, so a `/` after one opens a regex. That is right after a BLOCK's `}`
//   if (ok) { go(); }
//   /abc/.test(text);
// and wrong after an OBJECT literal's, or a function expression's, which divides:
//   const count = {valueOf(){return 12;}}/2; const half = total / 2;
// The two read alike. A wrong reading blanks real code up to the next `/` on the line, and a `/*` after that opens a comment that runs on
// to the next `*/` — hiding calls from every check that reads the mask. The same holds for a `<` that could open a JSX element.
test('ambiguity brace: a "/" or "<" right after a "}" is block or object, regex or division', () => {
  assertAmbiguous('brace', [
    ['const count = {valueOf(){return 12;}}/2; const half = total / 2;', '/2; const half'],
    ['if (ok) { go(); }\n/abc/.test(text);', '/abc/'],
    ['if (ok) { go(); } /* c */ /abc/.test(text);', '/abc/'],
    ['if (ok) { go(); }\n// }\n/abc/.test(text);', '/abc/'],
    ['const f = () => { go(); }\n/re/.test(x);', '/re/'],
    ['a = {}/1; b = c / 2;\nif (x) { }\n/re/.test(y);', '/1; b'],
    ['const s = `${ {a:1}/2; /x/ }`;', '/2; /x/'],
    ['const s = `a ${ if (x) { }\n/re/.test(y) } b`;', '/re/'],
    ['if (ok) { go(); }\n<div>text</div>;', '<div>'],
  ]);
  assertCertain([
    'const half = total / 2; const r = /x/;', 'const r = /x/;', 'f(/x/)', 'a = [/x/]', 'a = b ? /x/ : /y/', 'return /x/.test(s)',
    'a = b / 2 / 3', 'a = (b) / 2 / 3', 'x = y[0] / 2 / 3;', 'x = "}" / 2 / 3;', "x = '}' / 2 / 3;", '// }\n/x/.test(y)', '/* } */ /x/.test(y)', 'x = /}/ / 2',
    'const a = <p>{x}/{y}</p>;', 'const a = <Foo a={x}/>;', 'const a = <p>{x}</p>;', 'const a = `{x}/{y}/`;',
    // A `/` after a `}` with no closing `/` on its line cannot be a regex, so it divides: not a guess.
    'const n = {a: 1}/2;\nconst m = 3;',
  ]);
});

// `)` closes an `if (…)`, `for (…)` or `while (…)` head, after which a `/` begins a regex, or it ends an operand, after which it divides. The
// lexer finds the matching `(` by looking back at most 2,000 characters; past that it cannot tell.
//   if (true /* …2,100 characters… */) /navigateTo({…})/.test(text);
test('ambiguity paren: a "/" or "<" after a ")" whose "(" is out of reach is head or operand', () => {
  const far = (n) => `if (true /*${'x'.repeat(n)}*/)`;
  assertAmbiguous('paren', [
    [`${far(2100)} /abc/.test(text);`, '/abc/'],
    [`${far(2100)} <div/>;`, '<div/>'],
    [`const v = (${'a + '.repeat(600)}1) / 2 / 3;`, '/ 2 / 3'],
  ]);
  assertCertain([
    `${far(1500)} /abc/.test(text);`, `const v = (${'a + '.repeat(400)}1) / 2 / 3;`,
    '(a + b) / 2 / 3', 'if (x) /re/.test(y)', 'while (x) /re/.test(y)', 'for (const k of ks) /re/.test(k)', 'for await (const k of ks) /re/.test(k)',
    'if (a) { } else if (b) /x/.test(c)', 'foo(x) / 2 / 3', 'const a = foo(x) < 3 && 1;', 'if (x) <div/>;',
  ]);
});

// `await` and `yield` are keywords where a regex may follow and names where a division does; `type`, `get`, `async`, `as` … are keywords
// in a declaration or an assertion and names anywhere else. Which one it is depends on the grammar around it.
//   const yield = 12; const count = yield/2; const re = /\/*$/;
// `of` is one too, but only in a `for` head, which the lexer finds: anywhere else it is a name for certain (the test after this one).
const CONTEXTUAL_WORDS = ['of', 'await', 'yield', 'let', 'async', 'static', 'get', 'set', 'as', 'satisfies', 'type', 'from', 'declare', 'abstract', 'readonly',
  'keyof', 'infer', 'is', 'asserts', 'override', 'accessor', 'using', 'out', 'module', 'namespace', 'global', 'unique', 'implements'];
test('ambiguity keyword: a "/" or "<" after a word that is a keyword in some places and a name in others', () => {
  for (const word of CONTEXTUAL_WORDS.filter((w) => w !== 'of')) {
    assertAmbiguous('keyword', [[`var ${word} = 12; var count = ${word}/2; var re = /x/;`, '/2; var re']]);
  }
  // A `<` after `async` on its line is code, whatever follows it (the next test). After a line break `async` is a name, and what follows is a guess unless it cannot be an element:
  // `<T,>(x: T) => x` cannot, and is code there as everywhere.
  assertAmbiguous('keyword', [['const f = async\n<T extends X>text</T>;', '<T extends X>'], ['const f = async\n<div>x</div>;', '<div>'], ['const c = yield/2; const re = /\\/*$/;', '/2; const re']]);
  assertCertain([
    'a.of / 2 / 3', 'obj?.get / 2 / 3', 'a.type / 2 / 3', 'ofx / 2 / 3', 'typeofx / 2 / 3', 'return /x/.test(s)', 'typeof /x/.test(s)', 'x = new /x/', 'a = await_ / 2 / 3',
    'const f = (x) => x < 3;',
  ]);
});

// `of` is the keyword in one place only: right after what the head of a `for (… of …)` or `for await (… of …)` binds (TypeScript's
// parseForOrForInOrForOfStatement, https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts). Outside every for head it is a name,
// for certain, so a `/` after it divides and a `<` compares or opens type arguments. Read as the keyword, `type of<T> = T;` opened an element
// at `<T>` whose text ran on over the next statement, and `fn<of<List<() => Row>>>()` one at `<of` whose type arguments the lexer could only guess.
// The word is outside every for head when the nearest bracket left open before it is a `[` or a `{`, a `(` that neither `for` nor `await` stands before, or none.
test('"of" is a name outside a for head, for certain, and the keyword after what a for head binds', () => {
  const names = [
    'type of<T> = T;\nconst x = fn<of<List<() => Row>>>();\n', 'import type { of } from "./t";\nconst x = fn<of<List<() => Row>>>();\n',
    'type of<T> = T;\nconst x = fn<of<List<Row>>>();\n', 'let v: Map<string, of<List<() => Row>>>;\n', 'const c = of < 2 && of / 2;',
    'for (const [a = of / 2] of xs) {}', 'for (const {a = of / 2 / 3} of xs) {}', 'for (const x of xs) of / 2 / 3;', 'for (const x of xs) { of / 2 / 3; }',
    'for (const x of xs.map(() => of / 2 / 3)) {}', 'for (const x of [of / 2 / 3]) {}', 'for (;;) of / 2 / 3;', 'if (of / 2 / 3) {}', 'x = {a: of / 2 / 3};', 'const e = <A x={of / 2 / 3}>{of / 2 / 3}</A>;', 'const y = x.of < y; const w = 1;',
  ];
  for (const code of names) assert.strictEqual(blankLiterals(code), code.replace('"./t"', '"   "'), `nothing but the string is blanked: ${JSON.stringify(code)}`);
  assertCertain([...names, 'const of = 12; const count = of/2; const re = /\\/*$/;', 'f(of / 2, /x/)', 'const t = `${of / 2 / 3}`; const r = /x/;',
    'const o = { of }; class C { of() { return /x/; } }']);
  assert.ok(blankLiterals('const of = 12; const count = of/2; const re = /navigateTo/;').includes('count = of/2; const re = /          /'), 'a division, then the regex');
  // After what the head binds — a name, a member, a pattern — the keyword, as it always was: a regex or an element follows. A guess (`keyword`).
  for (const code of [
    'for (const x of /navigateTo/.exec(s)) {}', 'for (x.y of /navigateTo/.exec(s)) {}', 'for (const [a, b] of /navigateTo/.exec(s)) {}',
    'async function f() { for await (const x of /navigateTo/.exec(s)) {} }', 'for (const x of <A>navigateTo</A>.props.items) {}',
  ]) {
    assert.ok(!blankLiterals(code).includes('navigateTo'), `read as a regex or an element: ${JSON.stringify(code)}`);
    assertAmbiguous('keyword', [[code, code.includes('/navigateTo') ? '/navigateTo' : '<A>']]);
  }
});

// Inside a for head nothing proves the word a name, whatever stands before it: a binding can end in a name the lexer reads no word of (a letter
// beyond ASCII, a combining mark), in TypeScript's non-null `!`, or in any type after `as` or `satisfies` — `x as enum` included, which TypeScript
// and Babel parse and a JSDoc typedef can even make check — and in each the `of` is the keyword. Read as a name there, the regex after it was code,
// with no guess to say so, and the navigation oracle rewrote the call written inside it. So there, and where the scan cannot reach the bracket, the
// lexer reads exactly as it did before it told a name from the keyword: the keyword, and a guess.
test('"of" inside a for head, or past the reach of the scan, reads exactly as it did before the lexer told a name from the keyword', () => {
  const regex = '/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/';
  const bindings = ['const π', 'const café', 'let x\u0301', 'x!', 'obj.x!', 'obj[0]!', '(x)!', 'x as Array<T>', 'x as ns.Box<T>', 'x satisfies Array<T>',
    'x as "a"', 'x as `a${string}`', 'x as const', 'x as void', 'x satisfies void', 'x as enum', 'x satisfies enum', 'x as keyof enum', 'ąconst', `const x /*${'y'.repeat(2100)}*/`];
  for (const binding of bindings) {
    for (const eol of [' ', '\n', '\r\n']) {
      for (const code of [`let x; for (${binding}${eol}of ${regex}.source) {}`, `async function f() { let x; for await (${binding}${eol}of <A>navigateTo</A>) {} }`]) {
        assert.ok(!blankLiterals(code).includes('navigateTo'), `read as a regex or an element: ${JSON.stringify(code)}`);
        assertAmbiguous('keyword', [[code, code.includes(regex) ? regex : '<A>']]);
      }
    }
  }
  // The reading of the lexer that took `of` for the keyword everywhere, recorded: the view and every guess, whatever stands before the word in the
  // head — the `(`, `const`, an operator, a `;`, `in`, another `of` — and a head written with an escape.
  const before = [
    ['for (of of /navigateTo/.source) {}', 'for (of of /          /.source) {}', [[11, 'keyword']]],
    ['for (const of of /navigateTo/.source) {}', 'for (const of of /          /.source) {}', [[17, 'keyword']]],
    ['for (const x of of / 2 / 3) {}', 'for (const x of of /   / 3) {}', [[19, 'keyword']]],
    ['for (x as enum of /navigateTo/.source) {}', 'for (x as enum of /          /.source) {}', [[18, 'keyword']]],
    ['for (of = 1; of < 2; of++) {}', 'for (of = 1; of < 2; of++) {}', [[16, 'jsx-open']]],
    ['for (a = of / 2 / 3;;) {}', 'for (a = of /   / 3;;) {}', [[12, 'keyword']]],
    ['for (;of / 2 / 3;) {}', 'for (;of /   / 3;) {}', [[9, 'keyword']]],
    ['for (const x in of / 2 / 3) {}', 'for (const x in of /   / 3) {}', [[19, 'keyword']]],
    ['for (x in of) /navigateTo/.test(k);', 'for (x in of) /          /.test(k);', []],
    ['for (const x of fn<of<T>>()) {}', 'for (const x of fn<of<T>     {}', [[21, 'keyword']]],
    ['f\\u006fr (x of /navigateTo/.source) {}', 'f\\u006fr (x of /          /.source) {}', [[1, 'identifier'], [15, 'keyword']]],
  ];
  for (const [code, view, found] of before) {
    assert.strictEqual(blankNonCodePreservingTemplateExpressions(code), view, JSON.stringify(code));
    assert.deepStrictEqual(ambiguities(code), found, JSON.stringify(code));
  }
  // Past the reach of the scan the bracket is unknown, so a name outside every head is read so too.
  const far = `/*${'y'.repeat(2100)}*/`;
  for (const [code, end] of [[`const a = 1; ${far} of / 2 / 3; const r = /x/;`, ' of /   / 3; const r = / /;'], [`f(${far} of / 2 / 3);`, ' of /   / 3);']]) {
    assert.ok(blankNonCodePreservingTemplateExpressions(code).endsWith(end), JSON.stringify(code.slice(-30)));
    assertAmbiguous('keyword', [[code, '/ 2 / 3']]);
  }
});
// A `(` after the word `for` or `await` is always a possible head, whatever stands before the word: a dot before it looks like a property
// (`a.for(…)`), but it may be the decimal point of a number that ends the statement before, and a line break, a comment or a line separator between
// them leaves the next statement a loop — `const n = 1.⏎for (const x of /re/.source)` is valid TypeScript, and its `of` is the keyword. Read
// as a property there, the `of` was a name for certain, the regex after it code, and the navigation oracle rewrote the call written inside it.
// So no exception to a head proves a name: such an `of` reads as it did before the lexer told a name from the keyword — the keyword, and a guess.
test('"of" after a "(" that the word "for" or "await" stands before is the keyword and a guess, even where the word looks like a property', () => {
  const regex = '/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/';
  for (const number of ['1.', '0.', '1_000.', '1..x', '.5', '1e3', '0x1', '1n']) {
    for (const sep of ['\n', '\r\n', '\u2028', '\u2029', '/*\n*/', '// c.\n']) {
      for (const code of [`const n = ${number}${sep}for (const x of ${regex}.source) {}`,
        `async function f() { const n = ${number}${sep}for await (const x of <A>navigateTo</A>) {} }`]) {
        assert.ok(!blankLiterals(code).includes('navigateTo'), `read as a regex or an element: ${JSON.stringify(code)}`);
        assertAmbiguous('keyword', [[code, code.includes(regex) ? regex : '<A>']]);
      }
    }
  }
  assertAmbiguous('keyword', ['a.for(of / 2 / 3);', 'a?.for(of / 2 / 3);', 'a . for (of / 2 / 3);', 'a.\nfor(of / 2 / 3);', 'x.await(of / 2 / 3);',
    '({ for(a = of / 2 / 3) {} });', 'class C { for(a = of / 2 / 3) {} }', 'f(πfor(of / 2 / 3));'].map((code) => [code, '/ 2 / 3']));
  // A `(` after any other word read whole, or after no word, is no head: a name, for certain.
  assertCertain(['xfor(of / 2 / 3);', 'forx(of / 2 / 3);', '$for(of / 2 / 3);', 'awaitx(of / 2 / 3);', 'f(of / 2 / 3);', 'f()(of / 2 / 3);',
    'const n = 1.\nf(of / 2 / 3);', 'const n = 1.\n[of / 2 / 3];']);
});

// With the TypeScript parser oracle set: pages that put `of` before a regex, an element, a division or type arguments in and out of for and for-await heads, nested in brackets,
// after tokens of every kind before the `for` or the `(` (numbers that end in a decimal point, strings, templates, a regex, a member dot, a
// non-ASCII or escaped name, comments, line breaks and line separators, a label), at the top and in an async generator. Wherever the lexer's rule
// says an `of` is a name for certain, TypeScript does not read it as the keyword of a for-of statement, and every for-of keyword before a `/` or a
// `<` is read with a guess at it or before it.
test('oracle: an "of" that the lexer calls a name for certain is never the keyword of a for-of statement, wherever it stands', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) { t.skip('TYPESCRIPT_ORACLE_PATH is not set'); return; }
  const contexts = ['for (const x @) {}', 'for (x! @) {}', 'for (x as enum @) {}', 'for (const π @) {}', 'for /* c */ (const x @) {}', 'for await (const x @) {}',
    'for (const [a = @] of xs) {}', 'for (a = @;;) {}', 'for (const x of f(@)) {}', 'for(@);', 'f(@);', '[@];', 'x = {a: @};', 'a.for(@);', 'x.await(@);',
    'const v = @;'];
  const prefixes = ['1.', '1..x', '.5', '0x1', '1n', '"s."', '`${a}`', '/a./g', 'a', 'π', 'a\\u0062', 'a.', 'a?.', '<B/>'];
  const seps = ['', ' ', '\n', '\r\n', '\u2028', '/*\n*/', ';'];
  let pages = 0;
  let keywords = 0;
  let names = 0;
  for (const wrap of ['@@', 'async function* f() { L: { @@ } }']) {
    for (const context of contexts) {
      for (const prefix of prefixes) {
        for (const sep of seps) {
          for (const tail of ['/navigateTo/.source', '<A>navigateTo</A>', '/ 2', '<T>(x)']) {
            const code = wrap.replace('@@', () => `const n = ${prefix}${sep}${context.replace('@', () => `of ${tail}`)}`);
            const sf = ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            if (sf.parseDiagnostics.length) continue;
            pages += 1;
            const forOf = new Set();
            (function visit(node) {
              if (ts.isForOfStatement(node)) forOf.add(ts.skipTrivia(code, node.initializer.end));
              ts.forEachChild(node, visit);
            })(sf);
            const view = blankLiterals(code);
            const found = ambiguities(code);
            for (const word of code.matchAll(/(?<![\w$.\\])of(?![\w$])/g)) {
              const at = word.index;
              if (view.slice(at, at + 2) !== 'of' || ofTakesOperand(view, at + 1).operand) continue;
              names += 1;
              assert.ok(!forOf.has(at), `a name for certain where TypeScript reads the for-of keyword: ${JSON.stringify(code)} at ${at}`);
            }
            for (const at of forOf) {
              const next = at + 2 + /^\s*/.exec(code.slice(at + 2))[0].length;
              if (code[next] !== '/' && code[next] !== '<') continue;
              keywords += 1;
              assert.ok(found.some(([offset]) => offset <= next), `a for-of keyword read with no guess: ${JSON.stringify(code)} at ${at}`);
            }
          }
        }
      }
    }
  }
  // The sweep reaches what it is for: pages TypeScript parses, for-of keywords before a regex or an element, and names the rule proves.
  assert.ok(pages > 1000 && keywords > 500 && names > 500, JSON.stringify({ pages, keywords, names }));
});

// `async` and a `<` on its line. TypeScript's rule for `.tsx` steps over `async` (parser.ts, isParenthesizedArrowFunctionExpressionWorker,
// https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts): with no line break before the `<`, the next tokens decide — a comma, `=` or `extends` and a token that is not
// `=`, `>` or `/` — as they do for any `<`, and a generic shape is the head of an async generic arrow. Every other is no arrow, and `async` is then an ordinary token: a method named `async`
// that has type parameters (`const o = { async<T>(x: T) { return x; } }`, `class C { async<T>(x: T) {} }`) or the identifier, after which a `<` is a comparison or the type arguments of
// a call. An element starts where an expression does, and nothing starts one after `async`: so the text after the `<` is code in every reading that parses, whatever the head of the
// rule is, and the page is not guessed at. After a line break `async` is a name and the `<` goes on its statement: a head that cannot be an element is type parameters there too
// (`<T,>`, or a parameter list and an arrow), and one that can (`<T extends X>text</T>`) keeps the guess.
test('ambiguity keyword: a "<" after `async` on its line is code, for certain, whatever follows it; after a line break it is a guess', () => {
  assertCertain([
    'const f = async <T,>(x: T) => x;', 'const f = async <T extends X>(x: T) => x;', 'const f = async <T = X>(x: T) => x;', 'const f = async <const T,>(x: T) => x;',
    // A parameter list and a colon after the constraint leaves JSX text open (`<T extends X>(x: T): T</T>`) and an arrow's return type: but with `async` before it only the arrow parses.
    'const f = async <T extends X>(x: T): T => x;', 'const f = async <T extends X>(x: T): Array<T> => [x];',
    'export default async <T,>(x: T) => x;', 'const f = [async <T,>(x: T) => x];', 'run(async <T,>(x: T) => x);', 'const o = { f: async <T,>(x: T) => x };',
    'const f = cond ? async <T,>(x: T) => x : null;', 'const f = async /* c */ <T,>(x: T) => x;', 'const f = async<T,>(x: T) => x;',
    'const f = async\u00a0<T,>(x: T) => x;', 'const f = async\u0085<T,>(x: T) => x;', 'const f = async\u200b<T,>(x: T) => x;', 'const f = async\t<T,>(x: T) => x;',
    // A method named `async` has type parameters of its own — with a head of every kind, an element's included, for the `<` after `async` is never an element — and a property named so is no
    // keyword at all.
    'class C { async<T,>(x: T) { return x; } }', 'const v = a.async <T,>(x);',
    'const o = { async<T>(x: T) { return x; } };', 'const o = { async <T>(x: T) { return x; } };', 'const o = { async<T extends X>(x: T) { return x; } };', 'class C { async<T>(x: T) { return x; } }',
    'class C { static async<T>(x: T) { return x; } }', 'class C { async\u0085<T>(x: T) { return x; } }', 'const o = { async/* c */<T>(x: T) { return x; } };', 'const o = { async<T,>(x: T) { return x; } };',
    // The identifier `async` and a comparison or the type arguments of a call, and the shapes that parse in no reading as an element.
    'const f = async < b;', 'const f = async<T>(x);', 'const f = async <T extends X>(x);', 'const f = async <div>x</div>;', 'const f = async <T>x</T>;', 'const f = async <T extends X>text</T>;',
    'const f = async <T extends>x</T>;', 'const f = async <T extends/>;', 'const f = async <b/>;',
    // The rule asks whether `await` and `yield` are identifiers, which the function around them decides; after `async` the `<` is code either way.
    'const f = async <await,>(x: T) => x;', 'const f = async <yield,>(x: T) => x;',
    // After a line break `async` is a name, and a head that cannot be an element is code whatever it is: `async` ends the statement and an arrow follows.
    'const f = async\n<T,>(x: T) => x;', 'const f = async /*\n*/ <T,>(x: T) => x;', 'const f = async\u2028<T,>(x: T) => x;', 'const f = async\n<T extends X>(x: T) => x;',
  ]);
  assertAmbiguous('keyword', [
    ['const f = async\n<T extends X>text</T>;', '<T extends X>'], ['const f = async /*\n*/ <T extends X>text</T>;', '<T extends X>'], ['const f = async\u2028<T extends X>text</T>;', '<T extends X>'],
    ['const f = async\n<div>x</div>;', '<div>'], ['const f = async\n<T extends>x</T>;', '<T extends>'], ['const f = async\n<T extends/>;', '<T extends/>'],
  ]);
  // Spelled with an escape the word is not `async`.
  assertAmbiguous('identifier', [['const f = \\u0061sync <T,>(x: T) => x;', '\\u0061sync']]);
  // A word cut short by a letter beyond ASCII or by `#` is not `async` either.
  assertAmbiguous('identifier', [['const f = éasync <T extends X>text</T>;', '<T extends X>'], ['class C { #async = 1; m() { return this.#async <T extends X>text</T>; } }', '<T extends X>']]);
});

// The premise, against TypeScript: after `async` and a `<` on its line TypeScript never reads an element, whatever the head after the `<` is — an async arrow's type parameters, a method named
// `async` that has type parameters (an object literal's or a class's), or the identifier `async` and a comparison or the type arguments of a call — with every kind of trivia between them.
// (After a line break the same text is not an arrow: `async` is a name there, and `<T,>(x: T) => x` begins the next statement or continues this one.)
test('TypeScript: a "<" after `async` on its line is never an element, and the lexer reads the text after it as the code it is', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const separators = ['', ' ', '\t', '\v', '\f', '\u00a0', '\u0085', '\u1680', '\u2000', '\u200b', '\u202f', '\u205f', '\u3000', '\ufeff', ' /* c */ '];
  // Every head kind: the generic shapes of the rule, an element's shapes (a name, `div`, a constraint with and without a parameter list, a `/>`), a method's, a call's type arguments.
  const heads = [
    '<T,>(x: T) => MARK', '<T extends X>(x: T) => MARK', '<T = X>(x: T) => MARK', '<const T,>(x: T) => MARK', '<T extends X = Y>(x: T) => MARK', '<T, U>(x: T, y: U) => MARK',
    '<T>(x: T) { return MARK; }', '<T>(x: T): T { return MARK; }', '<T extends X>(x: T) { return MARK; }', '<T,>(x: T) { return MARK; }', '<T>(MARK)', '<T extends X>(MARK)',
    '<T>MARK</T>', '<div>MARK</div>', '<T extends X>MARK</T>', '<T extends>MARK</T>', '<T extends/>', '<b/>', '<await>MARK</await>', '<yield,>(x: T) => MARK',
  ];
  const frames = [
    'const f = @;', 'export default @;', 'foo(@);', 'const f = [@];', 'const f = { k: @ };', 'const f = c ? @ : null;', 'let f; f = @;', '@;',
    'const o = { @ };', 'const o = { a: 1, @ };', 'class C { @ }', 'class C { static @ }', 'class C { x = 1; @ }', 'const o = { async };',
  ];
  const after = ' const re = /navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/; navigateTo({pageType:"generative",pageId:"PAGEREF_detail"});';
  let parsed = 0;
  const asElement = [];
  const heard = new Set();
  for (const frame of frames) {
    for (const separator of separators) {
      for (const head of heads) {
        const code = `declare const T: any, X: any, Y: any, x: any, c: any, foo: any, MARK: any; ${frame.replace('@', `async${separator}${head}`)}${after}`;
        const source = cleanSourceFile(ts, code);
        if (!source) continue;
        parsed += 1;
        const at = code.indexOf('<');
        if (isElement(readingAt(ts, source, at))) { asElement.push(code); continue; }
        heard.add(head);
        assert.deepStrictEqual(ambiguities(code), [], `no guess: ${JSON.stringify(code)}`);
        // The regex after it is a regex, and the one call is the code that it is.
        assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the regex is data and only the real call is code: ${JSON.stringify(code)}`);
      }
    }
  }
  assert.deepStrictEqual(asElement, [], 'TypeScript reads an element after `async` and a `<` on its line');
  assert.ok(parsed >= 600, `only ${parsed} programs parsed`);
  // Every head kind that can be code was met: the generic ones, a method's, a call's, and the element-shaped ones that parse as a comparison.
  for (const head of ['<T,>(x: T) => MARK', '<T extends X>(x: T) => MARK', '<T>(x: T) { return MARK; }', '<T>(MARK)', '<T extends X>(MARK)']) assert.ok(heard.has(head), `a program with the head ${head} parses`);
});

// After a `>` the lexer cannot tell a comparison, the end of a cast's type arguments, a JSX tag and the `>` of an arrow apart without parsing:
//   const half = total as Types . Alias<number> / 2; const re = /\/*$/;    a division, but its type name is spelled in a way the scan misses
// The `>` of `=>`, which is always an arrow, is certain, and so is the `>` that closes the type arguments of a cast whose `as` or `satisfies` the lexer can prove is the keyword of one (below).
test('ambiguity angle: a "/" or "<" after a ">" that is not the ">" of an arrow', () => {
  assertAmbiguous('angle', [
    ['const half = total as Types . Alias<number> / 2; const re = /x/;', '/ 2; const re'],
    ['const c = 3 >/x/.test("x");', '/x/.test'],
    ['const a = 1 > <div>x</div>;', '<div>'],
  ]);
  assertCertain([
    'const f = () => /x/.test(s);', 'const f = (a) => <div/>;', 'a >= /x/.test(b)', 'const a = 5 >> 1 / 2 / 3;', 'const f = async () => /x/.exec(s);',
    'const a = total as Alias<number>;', 'const a = <div>x</div>;',
    'const half = total as Alias<number> / 2; const re = /x/;', 'const half = total satisfies Alias<number> / 2; const re = /x/;', 'const lt = total as Alias<number> < limit; const re = /x/;',
  ]);
});

// The `>` that ends a cast's type arguments is read with certainty, and TypeScript puts the operator after it together by itself: `x as A<B>>= y` is `x as A<B>`, then `>=`. So a run of `>`
// before the last `=` is never one operator the lexer can name (`>=`, `>>=`, `>>>=`, and any count beyond): it is a guess, whatever the first of them is, wherever the text after the `<`
// leaves both readings open — a head with a constraint and a parameter list that a `:` follows, JSX text after a comparison and an arrow's return type after an assignment. Where the head
// settles it, nothing is said: with no parameter list it is an element in every program that parses (an initialiser there would be an arrow with no parameters, an error), and where the rule
// reads an element both readings agree. A lone `>` before the `<` is the `angle` guess, said by the token's own class too.
test('ambiguity operator: a run of ">" and a "=" before a "<" is a guess whatever the count, since the first ">" may end type arguments', () => {
  for (const operator of ['>=', '>>=', '>>>=', '>>>>=']) {
    for (const head of ['x as A<B>', 'x satisfies A<B>', 'x as A<B<C>>', 'v ', 'a ']) {
      const code = `const k = ${head}${operator}<T extends X>(x: T): MARK</T>;${REGEX_STATEMENT}\n`;
      assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), 'operator'], JSON.stringify(code));
      assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), `the element is read, and the regex after it is data: ${JSON.stringify(code)}`);
      const element = `const k = ${head}${operator}<T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
      assert.deepStrictEqual(ambiguities(element), [], JSON.stringify(element));
      assert.ok(!maskOf(element).includes('MARK') && !maskOf(element).includes('navigateTo'), `the element is read, and the regex after it is data: ${JSON.stringify(element)}`);
    }
  }
  // Where the rule reads an element anyway, there is nothing to guess: `<T extends>` and `<div>` are elements either way.
  assertCertain(['const k = x as A<B>>= <div>MARK</div>;', 'const k = x as A<B>>>= <T extends>MARK</T>;', 'const k = a >>= <div>MARK</div>;']);
  // A `>` that is not the end of `=>` and is not followed by `=` is the `angle` guess, said once — unless it closes the type arguments of a cast the lexer can prove is one, which a `<` after it compares.
  for (const code of ['const k = x as A<B>> <T extends X>MARK</T>;', 'const k = x as A<B>>><T extends X>MARK</T>;']) {
    assert.deepStrictEqual(ambiguities(code), [[code.indexOf('<T'), 'angle']], JSON.stringify(code));
  }
  assertCertain(['const k = x as A<B><T extends X>MARK</T>;']);
  // A closer followed by an operator of its own is that operator: the closer is a token of its own (TypeScript's scanner never puts a `>` together with what follows).
  assertCertain(['const k = x as A<B>== <T extends X>MARK</T>;', 'const k = x as A<B>!= <T extends X>MARK</T>;', 'const k = x as A<B>&& <T extends X>MARK</T>;']);
});

// A `>` — or `>>`, `>>>` — that is an operator for certain, because it follows a cast's closer, a regex or an element this lexer read, is a comparison or a shift, and the operand
// after a binary operator is a unary expression: a `<` there opens an element and nothing else, whatever the rule would read for the head (`<T extends X>`). Read by the rule,
// the element's text was code and the regex after it held a token that was rewritten.
test('a "<" after a ">" that is an operator for certain opens an element: the regex after it is data', () => {
  for (const before of ['const k = x as A<B> > ', 'const k = /x/ > ', 'const k = <b/> > ', 'const k = x as A<B> >> ', 'const k = x as A<B> >>> ', 'const k = /x/ >> ',
    'const k = x satisfies A<B> > ', 'const k = x as A<B<C>> > ']) {
    const code = `${before}<T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), `the element is read, and the regex after it is data: ${JSON.stringify(code)}`);
  }
});

// `*` before a `<`. After `function` the parser reads an optional `*`, an optional name and then type parameters (parser.ts, parseFunctionExpression and parseFunctionDeclaration,
// https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts), so a `<` there opens them whatever follows: `function* <T>(x: T) {}`. A lexer that took the `*` for a
// multiplication read `<T>(x: T) {…}` as an element, and the `</T>` in a string after it for its closing tag. After `yield` in a generator the delegation's operand is an assignment
// expression, where the rule applies (`yield* <T,>(x: T) => x`), and outside one `yield` is a name and the `*` multiplies (`yield * <T extends X>text</T>`): a guess where the text after
// the `<` may be an element. Any other `*` multiplies.
const CALL_IN_A_STRING = `const s = '</T>;navigateTo({pageType:"generative",pageId:"PAGEREF_detail"});//';`;
test('a "<" after `function*` opens type parameters, for certain: the text after it is code, and a closing tag in a later string closes nothing', () => {
  for (const code of [
    'const g = function* <T>(x: T) { yield x; };', 'const g = async function* <T>(x: T) { yield x; };', 'export default function* <T>(x: T) { yield x; }', 'export default async function* <T>(x: T) { yield x; }',
    'const g = function*<T>(x: T) { yield x; };', 'const g = function * <T>(x: T) { yield x; };', 'const g = function\n*\n<T>(x: T) { yield x; };', 'const g = function /* c */ * /* d */ <T>(x: T) { yield x; };',
    'const g = function\u0085*\u200b<T>(x: T) { yield x; };', 'const g = function\u2028*\u2029<T>(x: T) { yield x; };', 'const g = (function* <T>(x: T) { yield x; });', 'f(function* <T>(x: T) { yield x; });',
    'const g = function* <T extends X>(x: T) { yield x; };', 'const g = function* <T,>(x: T) { yield x; };', 'const g = function* <T = X>(x: T) { yield x; };', 'const g = function* <const T>(x: T) { yield x; };',
    'export default function* <T>() {}', 'const g = { m: function* <T>(x: T) { yield x; } };',
  ]) {
    const page = `${code}\n${CALL_IN_A_STRING}\nexport default function P() { return null; }\n`;
    assert.deepStrictEqual(ambiguities(page), [], JSON.stringify(page));
    assert.ok(!maskOf(page).includes('navigateTo'), `the call is in a string: ${JSON.stringify(page)}`);
    assert.ok(maskOf(page).includes('yield') || !code.includes('yield'), `the body is code: ${JSON.stringify(page)}`);
  }
  // A name between them is the usual place for type parameters, and is not asked: `function* name<T>` is read as it always was.
  assertCertain(['const g = function* name<T>(x: T) { yield x; };', 'function* name<T>(x: T) { yield x; }', 'export default function* name<T>() {}']);
});

test('a "<" after `yield*` is a guess where the rule reads a generic and an element may compile; after another "*" it is an element, and a property named like a keyword multiplies', () => {
  // The rule reads these as constraints, and a name `yield` outside a generator multiplies by an element: both compile where the text after the head may be either — a parameter list and a
  // colon is an arrow's return type or JSX text — and which is not known.
  assertAmbiguous('operator', [
    ['function* g() { yield * <T extends X>(x: T): MARK; }', '<T extends'], ['function* g() { yield\n* <T extends X>(x: T): MARK; }', '<T extends'],
    ['function* g() { yield/* c */*/* d */<T extends X>(x: T): MARK; }', '<T extends'], ['function* g() { yield\u0085*\u200b<T extends X>(x: T): MARK; }', '<T extends'],
    ['function* g() { yield* <T extends X>(x: T): MARK; }', '<T extends'],
  ]);
  // A head that cannot be an element is type parameters, in a generator and outside one, and a head that is no more than an element's is an element: there is nothing to guess.
  assertCertain([
    'function* g() { yield* <T,>(x: T) => MARK; }', 'function* g() { yield\n* <T,>(x: T) => MARK; }', 'function* g() { yield/* c */*/* d */<T,>(x: T) => MARK; }',
    'function* g() { yield\u0085*\u200b<T,>(x: T) => MARK; }', 'function* g() { yield* <T extends X>(x: T) => MARK; }', 'function* g() { yield* <T = X>(x: T) => MARK; }',
    'function* g() { yield * <T extends X>MARK</T>; }', 'function* g() { yield\n* <T extends X>MARK</T>; }', 'function* g() { yield* <T extends X>(MARK)</T>; }',
  ]);
  // Where the rule reads an element, both readings are the element: nothing to guess.
  assertCertain(['function* g() { yield* <div>MARK</div>; }', 'function* g() { yield * <T extends>MARK</T>; }']);
  // A multiplication: an element is the operand, whatever follows its name. A property is no keyword.
  assertCertain([
    'const k = a * <T extends X>MARK</T>;', 'const k = a*<T extends X>MARK</T>;', 'const k = 2 * <T extends X>MARK</T>;', 'const k = f(x) * <T extends X>MARK</T>;', 'const k = a[0] * <T extends X>MARK</T>;',
    'const k = obj.function * <T extends X>MARK</T>;', 'const k = obj.function * <b>MARK</b>;', 'const k = obj?.function * <T extends X>MARK</T>;', 'const k = obj.\nfunction * <T extends X>MARK</T>;',
    'const k = obj.yield * <T extends X>MARK</T>;', 'const k = obj\n.yield * <T extends X>MARK</T>;', 'const k = functionx * <T extends X>MARK</T>;', 'const k = xfunction * <T extends X>MARK</T>;',
    'const k = a ** <T extends X>MARK</T>;', 'const k = a! * <T extends X>MARK</T>;',
  ].map((code) => `${code}\n`));
  for (const code of ['const k = obj.function * <T extends X>MARK</T>;', 'const k = obj.yield * <T extends X>MARK</T>;', 'const k = a * <T extends X>MARK</T>;']) assert.ok(!maskOf(code).includes('MARK'), `the element is read: ${code}`);
  // A keyword cut short by `#` or a letter beyond ASCII is not the word: the `*` after it is read as a guess where the rule reads a generic and an element may compile.
  assertAmbiguous('identifier', [['const k = éfunction * <T extends X>(x: T): MARK;', '<T extends'], ['class C { #function = 1; m() { return this.#function * <T extends X>(x: T): MARK; } }', '<T extends']]);
  assertCertain(['const k = éfunction * <T,>(x: T) => MARK;', 'class C { #function = 1; m() { return this.#function * <T,>(x: T) => MARK; } }', 'const k = éfunction * <T extends X>MARK</T>;']);
});

// A keyword spelled with a Unicode escape is a plain identifier (`\u0069f` is a name, not `if`), and a name that merely CONTAINS a keyword —
// `ñreturn`, `#new` — is not that keyword. Reading such a word back from a `/` takes the keyword for it, or misses the cast it ends:
//   var Al\u0069as = 12; var q = Al\u0069as/2; var re = /\/*$/;
test('ambiguity identifier: a Unicode escape in code, or a keyword-looking word cut by a non-ASCII letter or "#"', () => {
  assertAmbiguous('identifier', [
    ['var Al\\u0069as = 12; var q = 1;', '\\u0069as'],
    ['var \\u0069f = 1;', '\\u0069f'],
    ['const q = total as Al\\u0069as<number> / 2; const re = /x/;', '\\u0069as'],
    ['const q = ñreturn /x/.test(s) / 2;', '/x/.test'],
    ['class A { #new = 1; f() { return this.#new / 2 / 3; } }', '/ 2 / 3'],
  ]);
  assertCertain([
    'const s = "\\u0069";', 'const r = /\\u0069/;', '// \\u0069\n', 'const t = `\\u0069`;', 'const a = <a b="\\u0069" />;', "const s = '\\u{69}';",
    'return\u00a0/x/.test(s)', 'const q = x.return / 2 / 3;', 'const a = <p>\\u0069</p>;',
  ]);
});

// A JSX tag may carry TypeScript type arguments. For names — `<DataGridRow<Row>`, unions, arrays, nested arguments — the tag scan and
// TypeScript agree, and the shipped samples use them. They differ where the arguments hold a string or template type (escapes, line
// continuations: a JSX attribute has neither), an object type, or a function type (its `=>` is not an angle bracket). The string
//   <Component<"quote\"\<LF>/*"> onClick={…} />
// ends early, and the `/*` after it opens a comment over a real handler. The frontier is the element's `<`; the types are not scanned.
test('ambiguity jsx-type-arguments: type arguments the tag scan reads by the wrong rules are marked at the element\'s "<"', () => {
  assertAmbiguous('jsx-type-arguments', [
    ['const a = <Component<"quote\\"\\\n/*"> onClick={() => navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})} />;', '<Component'],
    ['const a = <Foo<"a"> b={1} />;', '<Foo'],
    ["const a = <Foo<'a'> b={1} />;", '<Foo'],
    ['const a = <Link<`https://${string}`> to={u} />;', '<Link'],
    ['const a = <Foo<{ a: string }> b={1} />;', '<Foo'],
    ['const a = <Foo<() => void> b={1} />;', '<Foo'],
    ['const a = <A b={<B<"x"> />} />;', '<B<"x">'],
  ]);
  assertCertain([
    'const a = <DataGridBody<Account>>{x}</DataGridBody>;', 'const a = <DataGridRow<Row> key={1}>x</DataGridRow>;', 'const a = <Select<string | number> items={r} />;',
    'const a = <Table<Array<Row>> rows={r} />;', 'const a = <Table<Row[]> rows={r} />;', 'const a = <Foo<A, B> x={1} />;', 'const a = <Foo<A.B> x={1} />;',
    'const a = <Component prop={1} />;', 'const a = <A></A>;', 'const a = <>{x}</>;', 'const a = <A b={<C/>} d="x" />;', 'const a = <A b={x < y} />;',
    'const f = <T,>(x: T) => x;', 'const a = <A b="x" c=\'y\' />;', 'const a = <A b={() => c} />;',
  ]);
});

// A JSX attribute string is read by two rules. TypeScript scans an attribute value by the character right after the `=`
// (scanner.ts, scanJsxAttributeValue, https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/scanner.ts). A quote there starts a JSX string — no escapes, a line break allowed, ended by
// the next quote — which is how Babel and esbuild read every attribute string. Anything else goes to scan(), which skips all trivia, white space of every kind and comments, and reads a JavaScript
// string: a backslash escapes the character after it, and a raw line break is an error. So in
//   <C x= '\'/>;navigateTo({ … });//' />
// TypeScript reads ONE string, `'\'/>;navigateTo({ … });//'`, and the call is text; the other compilers end it at the second quote and find a real call. The lexer reads the JSX string, and where a
// backslash makes the JavaScript string end at another quote it reports the quote (`jsx-attribute`). Where the readings end together — no backslash, an escape that moves nothing, a line
// continuation — or the quote follows the `=` at once, every compiler reads the same string, and there is nothing to report.
const JSX_ATTRIBUTE_TAIL = 'const b = 1;//';
test('ambiguity jsx-attribute: a string written after white space or a comment that follows its "=", whose backslash moves its end, is marked at its quote', () => {
  const after = (between, quote = "'") => `const a = <C x=${between}${quote}\\${quote}/>;${JSX_ATTRIBUTE_TAIL}${quote} />;`;
  assertAmbiguous('jsx-attribute', [
    [after(' '), "'\\'/>"],
    [after(' ', '"'), '"\\"/>'],
    [after('   '), "'\\'/>"],
    [after('\t'), "'\\'/>"],
    [after('\n'), "'\\'/>"],
    [after('\r\n'), "'\\'/>"],
    [after('\u2028'), "'\\'/>"],
    [after('/* c */'), "'\\'/>"],
    [after(' /* c */ '), "'\\'/>"],
    [after(' // c\n'), "'\\'/>"],
    // Every character TypeScript skips there but a regular expression's `\s` does not, and one that it does: each is trivia to TypeScript, so each is a string that follows white space.
    [after('\u0085'), "'\\'/>"], [after('\u200B'), "'\\'/>"], [after('\u00A0'), "'\\'/>"], [after('\uFEFF'), "'\\'/>"],
    ['const a = <C x =  \'\\\'/>;const b = 1;//\' />;', "'\\'/>"],
    // A second attribute, a string whose backslash-quote is in the middle, and an element in a container: the same rule at each quote that does not follow its `=`.
    ['const a = <C y="1" x= \'\\\'/>;const b = 1;//\' />;', "'\\'/>"],
    ["const a = <C x= 'it\\'s' y=\"z\" />;", "'it\\'s'"],
    ["const a = <A b={<C x= '\\'/>} />;const b = 1;//' />;", "'\\'/>"],
    // A line break after a backslash-quote is not a line continuation, and the string goes on to the end of the line, where TypeScript reports it: the quote is where the readings differ.
    ["const a = <C x= '\\'\nb' />;", "'\\'\n"],
  ]);
  assertCertain([
    // A quote right after the `=`: a JSX string to every compiler, whatever it holds.
    after(''), after('', '"'), "const a = <C x='a\\' y=\"b\\\" />;", 'const a = <C x="\\" />;',
    // After trivia, with no backslash: both readings end at the same quote.
    'const a = <C x= "ab" y= \'cd\' />;', 'const a = <C x=\n"ab" />;', 'const a = <C x=/* c */"ab" />;', 'const a = <C x= "" />;',
    // With a backslash that moves nothing: an escaped backslash, an escape of another character, a line continuation (of every kind of line break).
    'const a = <C x= "a\\\\" />;', 'const a = <C x= "c\\n" y= \'\\\\\' />;', 'const a = <C x= "\\u0041\\x41\\0" />;', 'const a = <C x= "a\\\nb" />;', 'const a = <C x= "a\\\r\nb" />;',
    'const a = <C x= "a\\\u2028b" />;', 'const a = <C x= "a\\\u2029b" />;', 'const a = <C x= "\\\\\\\\" />;',
    // A raw line break with no backslash: TypeScript rejects the page (an unterminated string), and the others read a JSX string, so it is read as they do and nothing is reported.
    'const a = <C x= "a\nb" />;', 'const a = <C x= "a\rb" />;', "const a = <C x= 'a\nb' y=\"c\" />;", 'const a = <C x= "a\u2028b" />;',
    // Not an attribute: a string in an expression container, in JSX text, or in the type arguments of a tag (the latter is `jsx-type-arguments`).
    "const a = <C x={ 'a\\' } />;", 'const a = <p>a \\" "b" it\'s</p>;', 'const a = <C x={"\\""} y= "b" />;',
  ]);
  assert.deepStrictEqual(ambiguities('const a = <Foo<"a"> b= "c" />;').map(([, kind]) => kind), ['jsx-type-arguments'], 'a string in type arguments is no attribute string');
  // The lexer reads what it always did, and listening changes nothing it blanks: the call in the first example is code to it, and only the frontier is new.
  const hidden = `const a = <C x= '\\'/>;navigateTo({pageType:"generative",pageId:"PAGEREF_detail"});${JSX_ATTRIBUTE_TAIL}' />;`;
  assert.ok(blankNonCodePreservingTemplateExpressions(hidden).includes('navigateTo'), 'read as the others read it, the call is code');
  assert.deepStrictEqual(navReferencedKeys(hidden), ['detail'], 'and the reader sees it, after the frontier');
});

// The same strings, against both parsers: where the quote follows the `=` at once, or the readings end together, TypeScript and Babel agree on what is a call; where a backslash moves the end,
// TypeScript reads one string and Babel an element and a call (or the page is one only TypeScript parses), and the lexer names it. (esbuild reads a JSX string like Babel does.) Babel is
// optional: BABEL_ORACLE_PATH points at an `@babel/parser` package.
const JSX_ATTRIBUTE_CALL = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
// A string with `"` for its quote cannot hold a call written with `"`, so the call is written with `'`.
const JSX_ATTRIBUTE_CALL_SINGLE_QUOTED = "navigateTo({pageType:'generative',pageId:'PAGEREF_detail'})";
// [what, page, whether the lexer names a guess, the calls TypeScript reads (null: it rejects the page), the calls Babel reads (null: it rejects the page)]
const JSX_ATTRIBUTE_PAGES = [
  ['a space, then a backslash-quote', `const e = <C x= '\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, 1],
  ['a space, then a backslash-quote, double quotes', `const e = <C x= "\\"/>;${JSX_ATTRIBUTE_CALL_SINGLE_QUOTED};//" />;`, true, 0, 1],
  ['a block comment, then a backslash-quote', `const e = <C x=/* c */'\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, 1],
  ['a line comment, then a backslash-quote', `const e = <C x= // c\n'\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, 1],
  ['a no-break space, then a backslash-quote', `const e = <C x=\u00a0'\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, 1],
  ['a second attribute after trivia', `const e = <C a="1" x= '\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, 1],
  // A next-line character and a zero-width space are trivia to TypeScript only: Babel does not parse the page.
  ['a next-line character, then a backslash-quote', `const e = <C x=\u0085'\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, null],
  ['a zero-width space, then a backslash-quote', `const e = <C x=\u200b'\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, true, 0, null],
  // An escaped quote in the middle: TypeScript's string runs to the last quote, and Babel cannot parse what is left of the element.
  ['an escaped quote in the middle of the value', `const e = <C x= 'it\\'s' y= "z" />;${JSX_ATTRIBUTE_CALL};`, true, 1, null],
  ['the quote right after the "="', `const e = <C x='\\'/>;${JSX_ATTRIBUTE_CALL};//' />;`, false, 1, 1],
  ['the quote right after the "=", double quotes', `const e = <C x="\\"/>;${JSX_ATTRIBUTE_CALL};//" />;`, false, 1, 1],
  ['a space, then no backslash', `const e = <C x= "ab" y= 'cd' />;${JSX_ATTRIBUTE_CALL};`, false, 1, 1],
  ['a space, then an escaped backslash', `const e = <C x= "a\\\\" />;${JSX_ATTRIBUTE_CALL};`, false, 1, 1],
  ['a space, then another escape', `const e = <C x= "c\\n" y= '\\\\' />;${JSX_ATTRIBUTE_CALL};`, false, 1, 1],
  ['a space, then a line continuation', `const e = <C x= "a\\\nb" />;${JSX_ATTRIBUTE_CALL};`, false, 1, 1],
  ['a space, then a CRLF line continuation', `const e = <C x= "a\\\r\nb" />;${JSX_ATTRIBUTE_CALL};`, false, 1, 1],
  // A raw line break in the string with no backslash: TypeScript reports an unterminated string, and Babel takes it. The lexer reads it as Babel does and names nothing.
  ['a space, then a raw line break', `const e = <C x= "a\nb" />;${JSX_ATTRIBUTE_CALL};`, false, null, 1],
];
test('TypeScript and Babel: a JSX attribute string after trivia is a JavaScript string to one and a JSX string to the other, and the lexer names exactly the pages where a call differs', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const typeScriptCalls = (code) => {
    const source = ts.createSourceFile('page.tsx', `declare const C: any, navigateTo: any;\n${code}\n`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (source.parseDiagnostics.length > 0) return null;
    let calls = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') calls += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return calls;
  };
  for (const [what, code, guess, theirs] of JSX_ATTRIBUTE_PAGES) {
    assert.strictEqual(typeScriptCalls(code), theirs, `${what}: the calls TypeScript reads`);
    assert.deepStrictEqual(ambiguities(code).map(([, kind]) => kind), guess ? ['jsx-attribute'] : [], what);
    // Where the lexer names no guess and TypeScript parses the page, the call the lexer reads as code is the one TypeScript reads.
    if (!guess && theirs !== null) assert.strictEqual(blankNonCodePreservingTemplateExpressions(code).split('navigateTo(').length - 1, theirs, `${what}: no guess, and the same calls`);
  }
  const babel = loadBabelOracle();
  if (!babel) return t.diagnostic('no Babel parser oracle: set BABEL_ORACLE_PATH to an @babel/parser package to compare the readings');
  const babelCalls = (code) => {
    let tree;
    try {
      tree = babel.parse(`declare const C: any, navigateTo: any;\n${code}\n`, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
    } catch {
      return null;
    }
    let calls = 0;
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'CallExpression' && node.callee && node.callee.name === 'navigateTo') calls += 1;
      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'start' || key === 'end') continue;
        const child = node[key];
        if (Array.isArray(child)) child.forEach(visit); else if (child && typeof child.type === 'string') visit(child);
      }
    };
    visit(tree.program);
    return calls;
  };
  for (const [what, code, guess, theirs, others] of JSX_ATTRIBUTE_PAGES) {
    assert.strictEqual(babelCalls(code), others, `${what}: the calls Babel reads`);
    // Both parse the page: the lexer names a guess exactly where they read other calls.
    if (theirs !== null && others !== null) assert.strictEqual(theirs !== others, guess, `${what}: a guess exactly where the compilers read other calls`);
  }
});

// A `<` where an expression starts is an element or a generic arrow. The lexer recognises an element by a letter, `_`, `$` or `>` right after
// the `<`; JSX also allows space after it and names beyond ASCII.
//   const a = < div>x</div>;        const b = <Ñ>x</Ñ>;
test('ambiguity jsx-open: a "<" where an element may start that the lexer does not read as one', () => {
  assertAmbiguous('jsx-open', [
    ['const a = < div>x</div>;', '< div'],
    ['const a = <Ñ>x</Ñ>;', '<Ñ'],
    ['const a = <p>a <Ñ/></p>;', '<Ñ/'],
    ['const a = <p>a < div/></p>;', '< div'],
  ]);
  assertCertain(['a < b', 'if (a < 3) {}', 'const f = <T,>(x: T) => x;', 'for (let i = 0; i < n; i++) {}', 'const a = b <c;', 'const a = <p>a</p>;', 'const a = <p>a <b/></p>;']);
  // A `<` where an element may start as an attribute's value, and a closing tag that holds anything but a name and comments, are the same: the lexer does not read them as TypeScript does.
  assertAmbiguous('jsx-open', [
    ['const a = <A x=< B/>>text</A>;', '< B'],
    ['const a = <A x=<Ñ/>>text</A>;', '<Ñ'],
    ['const a = <A></A b>;', '</A b>'],
    ['const a = <A></A "x">;', '</A "x">'],
    ['const a = <A></A{x}>;', '</A{x}>'],
    ['const a = <A></\\u0041>;', '</\\u0041>'],
    ['const a = <A></A:>;', '</A:>'],
  ]);
});

// An attribute's value may be an element or a fragment: after the `=` — with white space and comments between, which TypeScript's scanner skips before a value that is no quote right after
// the `=` (scanner.ts, scanJsxAttributeValue) — a `<` begins it (parser.ts, parseJsxAttributeValue), and type arguments come only right after the tag's name (tryParseTypeArguments).
//   const e = <A x=<B/>>text</A>; const re = /navigateTo({ … })/;
// Read as type arguments, the `/>` of `<B/>` ended the OUTER tag, `>text</A>` was code, and the regex after it — a regex to TypeScript — was read as code, and its token rewritten. The value is lexed as
// the element it is, in a frame of its own, and the tag that holds it goes on when it ends.
const ATTRIBUTE_VALUE_ELEMENTS = [
  '<B/>', '<B />', '<B></B>', '<B>t</B>', '<></>', '<>t</>', '<B x="1" />', '<B y=<C/> />', '<B y=<C></C>>t</B>', '<B>{1}</B>', '<B>{"</A>"}</B>', '<B>{/* </A> */ 1}</B>', '<B<T> />', '<B.C/>', '<B>a > b</B>',
  '<B x={1} />', '<B {...p} />', '<B/* c */x="1" />', '<B>t<D/>u</B>', '<B>{<C/>}</B>', '<B y= <C/> >t</B>', '<B-c/>', '<this/>', "<B x='1' />", '<B>\'</B>', '<B>a &gt; b</B>',
];
test('an element or a fragment written as an attribute value is read as an element: its end is its own, and the tag that holds it goes on', (t) => {
  const callAfter = `${REGEX_STATEMENT} ${READ_CALL};`;
  const programs = [];
  for (const value of ATTRIBUTE_VALUE_ELEMENTS) {
    for (const gap of ['', ' ', '\n', '/* c */', ' /* > */ ', '// c\n', '\u00a0', '\u0085', '\u200b']) {
      for (const [outer, label] of [['<A x=@>text</A>', 'closed'], ['<A x=@ />', 'self-closing'], ['<A x=@ y="1" z={2}>text</A>', 'more attributes'], ['<A y="1" x=@>text</A>', 'after an attribute'], ['<A.B x=@>text</A.B>', 'dotted']]) {
        programs.push({ code: `const e = ${outer.replace('@', `${gap}${value}`)};${callAfter}`, label: `${label}, ${JSON.stringify(gap)}, ${value}` });
      }
    }
  }
  for (const { code, label } of programs) {
    assert.deepStrictEqual(ambiguities(code), [], label);
    const mask = maskOf(code);
    assert.strictEqual(mask.split('navigateTo(').length - 1, 1, `${label}: the regex is data, and only the real call is code`);
    assert.ok(!mask.includes('text'), `${label}: the text of the outer element is text`);
  }
  // Where the call is real code — after the element, with nothing misread — the reader sees it and rewrites it.
  const real = `const e = <A x=<B/>>text</A>; ${READ_CALL};\n`;
  assert.deepStrictEqual(navReferencedKeys(real), ['detail']);
  assert.deepStrictEqual(strayPageRefs(real), []);
  // The same text inside a template, an expression container and an attribute container, and as a child of another element: the depth of the elements around it is not its own.
  for (const code of [
    `const s = \`\${<A x=<B/>>text</A>}\`;${callAfter}`, `const e = <p>{<A x=<B/>>text</A>}</p>;${callAfter}`, `const e = <p q={<A x=<B/>>text</A>} />;${callAfter}`,
    `const f = () => <A x=<B/>>text</A>;${callAfter}`,
    `const e = <p><A x=<B/>>text</A></p>;${callAfter}`, `const e = <p><q><A x=<B/> /></q>text</p>;${callAfter}`, `const e = <p>a<A x=<B><C/></B>>text</A>b</p>;${callAfter}`,
    `const e = <p><A x=<B y=<C/>/>>text</A></p>;${callAfter}`, `const e = <><A x=<B/>>text</A></>;${callAfter}`,
  ]) {
    assert.deepStrictEqual(ambiguities(code), [], code);
    assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the regex is data: ${code}`);
  }
  // A string after white space or a comment keeps its guess inside a value, as anywhere (`jsx-attribute`), and type arguments after the name are still type arguments.
  assertAmbiguous('jsx-attribute', [["const a = <A x=<B y= '\\'/>>text</A>;const b = 1;//' />;", "'\\'/>"]]);
  assertCertain(['const a = <A x=<B<T> y="1" />>text</A>;', 'const a = <A<T> x=<B/>>text</A>;', 'const a = <A<T> x=<B<U>/>>text</A>;', 'const a = <A x=<B/> y=<C/>>text</A>;']);
  // The type arguments of the element in a value are its own: a guess about them is reported at that element's `<`, not at the tag that holds it.
  assertAmbiguous('jsx-type-arguments', [['const a = <A x=<B<{ a: 1 }>/> />;', '<B<'], ['const a = <A<{ a: 1 }> x=<B/> />;', '<A<']]);
  // A `<` after an `=` inside the type arguments of a tag is part of a type — a function type's parameter initializer — and no attribute's value: the guess about the arguments stands.
  assertAmbiguous('jsx-type-arguments', [['const e = <Fn<(a = <T,>(x: T) => x) => void> />;', '<Fn<'], ['const e = <Fn<(a = <T extends X>(x: T) => x) => void> />;', '<Fn<']]);
  // What the lexer counts of a value's type arguments ends with the value: the `<` of two comparisons in a function type's initializers are never closed, and the string after the value is an attribute
  // of the tag that holds it, not a part of type arguments (which would move the guess to that tag).
  assertAmbiguous('jsx-type-arguments', [['const e = <A x=<Fn<(a = x < y, b = z < w) => void> /> y="1" />;', '<Fn<']]);
  // TypeScript reads each of them as an element with no diagnostic, and the regex after it as a regex.
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  let parsed = 0;
  for (const { code, label } of programs) {
    const source = ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (source.parseDiagnostics.length > 0) continue;
    parsed += 1;
    let calls = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') calls += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.strictEqual(calls, 1, `${label}: the one call TypeScript reads`);
  }
  assert.ok(parsed >= programs.length * 0.6, `only ${parsed} of ${programs.length} programs parse`);
});

// A closing tag is `</`, an optional name and a `>`, and TypeScript scans what is between them as ordinary tokens: white space of every kind and comments stand before the name, around the dots of
// a dotted one and before the `>` (parser.ts, parseJsxClosingElement, https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts). A search for the first `>` ended the tag inside a comment:
//   const e = <A></A /*> navigateTo({ … }); */>;
// and read the rest of the comment as code, and a call in it as a real call. A comment in a closing tag is blanked and heard like any other, and a tag that holds anything else is a guess (`jsx-open`).
test('a closing tag is read as TypeScript reads it: white space and comments stand in it, and a ">" in a comment ends nothing', (t) => {
  const closings = [
    ['a block comment after the name', '<A></A /*> @ */>'], ['a block comment before the name', '<A></ /*> @ */ A>'], ['a line comment', '<A></A // > @\n>'], ['both', '<A></ /* > */ A // >\n>'],
    ['a dotted name with comments', '<A.B></A /*> @ */ . /* > */ B>'], ['a fragment with a comment', '<></ /*> @ */>'], ['a namespaced name', '<a:b></a:b /*> @ */>'], ['a dashed name', '<a-b></a-b /*> @ */>'],
    ['white space of every kind', '<A></\u0085A\u2028\u00a0\u200b>'], ['a nested element', '<A><B></B /*> @ */></A /*> @ */>'], ['text with a closing tag in it', '<A>x </A /*> @ */>'],
    ['this', '<this></this /*> @ */>'], ['a comment with a closing tag in it', '<A></A /* </A> @ */>'], ['an expression container', '<A>{1}</A /*> @ */>'],
    // A line comment ends at any line terminator TypeScript knows (ts.isLineBreak), and a name is read as a name: parts beyond ASCII, a letter beyond the BMP, the zero-width joiner.
    ['a line comment ended by CR', '<A></A // > @\r>'], ['a line comment ended by U+2028', '<A></A // > @\u2028>'], ['a line comment ended by U+2029', '<A></A // > @\u2029>'],
    ['a name beyond ASCII', '<A\u00d1></A\u00d1 /*> @ */>'], ['a letter beyond the BMP', '<A\u{1d4b3}></A\u{1d4b3} /*> @ */>'], ['a zero-width joiner', '<A\u200d></A\u200d /*> @ */>'],
    ['a middle dot', '<A\u00b7b></A\u00b7b /*> @ */>'], ['a dashed namespaced name', '<a-b:c-d></a-b:c-d /*> @ */>'],
  ];
  const programs = closings.map(([what, tag]) => [what, `const e = ${tag.replaceAll('@', READ_CALL)};${REGEX_STATEMENT}\n${READ_CALL};`, tag.includes('@')]);
  for (const [what, code, hasCall] of programs) {
    assert.deepStrictEqual(ambiguities(code), [], what);
    // The calls in the comments are comments, the regex is data, and the one call after them is code.
    assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `${what}: only the real call is code`);
    if (hasCall) assert.ok(commentRanges(code).some(({ text }) => text.includes('navigateTo(')), `${what}: the call is in a comment the lexer heard`);
  }
  // The comments are heard: a comment in a closing tag that says TODO is an elision marker like any other.
  assert.strictEqual(findElisionMarker('const e = <A></A /* TODO: fill in */>;'), 'a TODO/FIXME comment');
  assert.deepStrictEqual(commentRanges('const e = <A></A /* c */ // d\n>;').map((c) => c.text), ['/* c */', '// d']);
  // A token in such a comment is a stray one, as in any comment, and the call after the element is not hidden.
  const tokenInComment = `const e = <A></A /*> ${READ_CALL}; */>;\n${READ_CALL};`;
  assert.deepStrictEqual(strayPageRefs(tokenInComment).map((r) => [r.token, r.line, 'frontier' in r]), [['PAGEREF_detail', 1, false]]);
  assert.deepStrictEqual(navReferencedKeys(tokenInComment), ['detail']);
  // A tag with anything but a name and comments in it is not read: the first `>` ends it, and the guess is reported. A name has one `:` and starts with an identifier start (TS1005, TS1003).
  assertAmbiguous('jsx-open', [['const a = <A></A b>;', '</A b>'], ['const a = <A><B></B x></A>;', '</B x>'], ['const a = <A></a:b:c>;', '</a:b:c>'], ['const a = <A></1A>;', '</1A>']]);
  // A closing tag with no `>` before the end of the source is unterminated, a cut page, and nothing there is a guess.
  for (const cut of ['const e = <A></A', 'const e = <A></A /* c', 'const e = <A></', 'const e = <A></A // c', 'const e = <A></A.']) {
    assert.strictEqual(endsMidStatement(cut), true, cut);
    assert.deepStrictEqual(ambiguities(cut), [], cut);
  }
  // TypeScript reads each as one element and no call but the real one.
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const [what, code] of programs) {
    const source = ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    assert.deepStrictEqual(source.parseDiagnostics.map((d) => d.code), [], `TypeScript parses: ${what}`);
    let calls = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') calls += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.strictEqual(calls, 1, `${what}: the one call TypeScript reads`);
  }
  for (const code of ['const e = <A></A b>;', 'const e = <A></A "x">;', 'const e = <A></A{x}>;', 'const e = <A></\\u0041>;', 'const e = <A></A:>;']) {
    assert.ok(ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.length > 0, `TypeScript rejects ${code}`);
  }
});

// A hashbang. TypeScript's scanner skips a `#!` at the very start of the file, to the end of its line, as trivia (scanner.ts, scan(): `pos === 0` and isShebangTrivia, whose /^#!.*/ stops at a line
// terminator); anywhere else — after a byte order mark, a space, a line break — a `#!` is an error. So it is a comment in effect: blanked and heard as one. Read as code, `#!navigateTo({ … });` was a call.
test('a hashbang at the start of the file is a comment to the end of its line; anywhere else a "#!" is no hashbang', (t) => {
  const page = (first) => `${first}\nexport default () => null;\n`;
  for (const line of ['#!/usr/bin/env node', '#!', `#!${READ_CALL};`, `#!${READ_CALL}; // TODO: x`, '#! /* not a comment opener', '#!/* x */']) {
    const code = page(line);
    assert.deepStrictEqual(ambiguities(code), [], line);
    assert.strictEqual(maskOf(code).split('\n')[0].trim(), '', `${line}: blanked`);
    assert.strictEqual(blankLiterals(code).length, code.length, 'offsets map 1:1');
    assert.deepStrictEqual(commentRanges(code).map((c) => [c.start, c.end]), [[0, line.length]], `${line}: heard as a comment`);
    assert.strictEqual(hasDefaultExport(code), true, `${line}: the export on the next line is the page's`);
    assert.strictEqual(endsMidStatement(code), false, line);
    assert.deepStrictEqual(pageStructureProblems(code), line.includes('TODO') ? ['contains a TODO/FIXME comment — the page is incomplete'] : [], line);
  }
  // Every line terminator ends it: LF, CR, CR LF, LS, PS; a hashbang with nothing after it is a hashbang.
  for (const terminator of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    const code = `#!x${terminator}export default () => null;`;
    assert.deepStrictEqual(commentRanges(code).map((c) => [c.start, c.end]), [[0, 3]], JSON.stringify(terminator));
    assert.strictEqual(hasDefaultExport(code), true, JSON.stringify(terminator));
  }
  assert.deepStrictEqual(commentRanges('#!x').map((c) => [c.start, c.end]), [[0, 3]]);
  // A token in a hashbang is a stray one, reported on its line as one in a comment is, and the call after it is as ever.
  const withToken = `#!${READ_CALL};\nexport default () => { ${READ_CALL}; return null; };\n`;
  assert.deepStrictEqual(maskOf(withToken).split('navigateTo(').length - 1, 1, 'the call in the hashbang is not code');
  assert.deepStrictEqual(strayPageRefs(withToken).map((r) => [r.token, r.line, r.column, 'frontier' in r]), [['PAGEREF_detail', 1, withToken.indexOf('PAGEREF_') + 1, false]]);
  assert.deepStrictEqual(navReferencedKeys(withToken), ['detail']);
  // Only at offset 0: after a byte order mark, white space or a line break it is not a hashbang, and is code as it was.
  for (const lead of ['\uFEFF', ' ', '\n', '\t', '\r\n']) {
    const code = `${lead}#!${READ_CALL};\nexport default () => null;\n`;
    assert.deepStrictEqual(commentRanges(code), [], JSON.stringify(lead));
    assert.ok(maskOf(code).includes('navigateTo('), `${JSON.stringify(lead)}: a "#!" there is code, as it is to a lexer that has no rule for it`);
  }
  assert.deepStrictEqual(commentRanges('const a = 1; #!x\n'), []);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const parse = (code) => ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls = (source) => {
    let n = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') n += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return n;
  };
  assert.deepStrictEqual(parse(withToken).parseDiagnostics.map((d) => d.code), [], 'TypeScript parses a page with a hashbang');
  assert.strictEqual(calls(parse(withToken)), 1, 'and reads one call in it: the one after the hashbang');
  for (const lead of ['\uFEFF', ' ', '\n']) assert.ok(parse(`${lead}#!x\nexport default 1;`).parseDiagnostics.some((d) => d.code === 18026), `TypeScript rejects a "#!" after ${JSON.stringify(lead)} (TS18026)`);
});

// A `<` where an expression starts is an element or a generic arrow's type parameters, and in a .tsx file TypeScript tells them apart by the
// next few tokens, with no look-ahead window (parser.ts, `isParenthesizedArrowFunctionExpressionWorker`, the `LanguageVariant.JSX` branch,
// TypeScript 5.8). After an optional `const`, the token after the first identifier is
//   `extends`, and the token after that is not `=`, `>` or `/`    <T extends unknown>(x: T) => x      <T extends>x</T>      <T extends/>
//   `,` or `=`                                                     <T,>(x: T) => x      <T = string>(x: T) => x
// and anything else is an element: `<T>` is JSX in TSX (a generic arrow needs the comma or a constraint), as is `<div data-active={e}>`.
// What a text-reading look-ahead did instead — find a parameter list and a later `=>` — took JSX text for parameters:
//   const check = isVisible(<div data-active={enabled}>(a): Title</div>) ? (() => /navigateTo({…})/.test(text)) : (() => false);
// The rule is the one for a `<` where an expression starts, and the lexer cannot always tell that from a type: there a `/` after `extends` starts a constraint (the next test).
const opens = (code, at = code.indexOf('<')) => opensTypeParameters(code, at);
const GENERIC = { generic: true, ambiguity: null };
const ELEMENT = { generic: false, ambiguity: null };
test('a "<" that starts an expression opens type parameters only by the TSX rule: after an optional const, the token after the first identifier', () => {
  for (const code of [
    '<T,>(x: T) => x', '<T = string,>(x: T) => x', '<T = string>(x: T) => x', '<T=string>(x: T) => x', '<T extends unknown>(x: T) => x',
    '<const T,>(x: T) => x', '<const T extends string>(x: T) => x', '<const T = string>(x: T) => x', '<T extends Record<string, unknown>>(x: T) => x',
    '<K extends keyof V = keyof V>(k: K) => k', '<T extends { a: number }>(x: T): T => x', '<T extends (a: A) => B>(f: T) => f',
    // Trivia between the tokens does not matter: TypeScript's scanner skips it.
    '<T /* a */ , /* b */ >(x: T) => x', '<T // a\n  ,>(x: T) => x', '<T\n  extends\n  X>(x: T) => x', '<T extends/* c */X>(x) => x', '<const /* c */ T,>(x) => x',
    // A name that is a keyword somewhere else is an identifier here, and the word is the whole name.
    '<of,>(x: of) => x', '<type,>(x) => x', '<extends1,>(x) => x', '<Extends,>(x) => x', '<T_1,>(x) => x', '<$T,>(x) => x',
  ]) assert.deepStrictEqual(opens(code), GENERIC, code);
  for (const code of [
    // `<T>` is JSX in TSX: a generic arrow with no comma and no constraint is not one there.
    '<T>text</T>', '<T>x</T>', '<T />', '<T/>', '<T extends>text</T>', '<T extends=1>x</T>', '<T extends="x" />', '<T extends>(x: T) => x',
    '<div>text</div>', '<div data-active={e}>(a): Title</div>', '<div className="x" onClick={() => go()}>t</div>', '<Foo.Bar x={1}/>', '<a:b x="1"/>', '<Foo-bar x/>',
    '<T x={1}>x</T>', '<T x>x</T>', '<T {...props}/>', '<>x</>', '<>', '<const>x</const>', '<const x>x</const>', '<this x/>',
    // A reserved word is not an identifier to TypeScript, so what follows it does not matter: an element, never type parameters.
    '<this,>(x) => x', '<class = 1>(x) => x', '<new extends X>(x) => x', '<typeof,>(x) => x',
    // A name that merely STARTS with a keyword is not the keyword.
    '<T extendsX>x</T>', '<T extendsX,>(x) => x', '<T extends1,>x</T>',
  ]) assert.deepStrictEqual(opens(code), ELEMENT, code);
});

// `<T extends` and a `/` is an element where an expression starts, by the rule; but in a type the `<` opens type parameters, and parseTypeParameter reads a constraint that starts no type as an
// expression, where a `/` starts a regex (only the checker objects): `let f: <T extends />;…[/]/>(a: T) => T` is a function type whose constraint is the regex `/>;…[/]/`, and the `/>` that
// ends the element's tag is the regex's first characters. The lexer does not know which of the two it is in, so the head is a guess, read as an element — unless the regex does not close on its
// line: TypeScript's scanner ends one at a line break (reScanSlashToken) and reports it unterminated (TS1161, a parse error), so no type has the text and the element is certain. `/=` is one token to
// TypeScript's scanner, not the `/` the rule names: type parameters in both.
test('`<T extends` and a `/` is an element where an expression starts and type parameters in a type, so it is a guess where its regex closes on the line, and an element where it does not; `/=` is type parameters in both', (t) => {
  const GUESS = { generic: false, ambiguity: 'generic' };
  const GUESSED = ['<T extends /x/>(a: T) => T', '<T extends />;f();[/]/>(a: T) => T', '<T extends/* c *//x/>(a: T) => T', '<T extends\n/x/>(a: T) => T', '<T extends />; const r = a / b;', '<T extends /[/]/>(a: T) => T', '<T extends /\\//>(a: T) => T',
    '<T extends /x/g>(a: T) => T', '<T extends />; const r = a />(a: T) => T;', '<T extends />; // c / d\n', `<T extends /${'a'.repeat(2500)}`];
  for (const code of GUESSED) assert.deepStrictEqual(opens(code), GUESS, code.slice(0, 60));
  // The regex that no `/` closes on its line: the end of the text, or a line break of any kind first — a backslash does not carry a regex over one, as it does a string.
  const ELEMENTS = ['<T extends/>', '<T extends />', '<const T extends />', '<T extends\n/>', '<T extends />;\nf();[/]/>(a: T) => T', '<T extends />;\r\n/x/', '<T extends />;\u2028/x/', '<T extends />;\u2029/x/',
    '<T extends /\\\n/>', '<T extends /[/>;', '<T extends /\\/>;', '<T extends /* c */ />;', '<T extends // c\n/>;\n/x/'];
  for (const code of ELEMENTS) assert.deepStrictEqual(opens(code), ELEMENT, JSON.stringify(code));
  for (const code of ['<T extends /=x/>(a: T) => a', '<T extends/=x/>(a: T) => a']) assert.deepStrictEqual(opens(code), GENERIC, code);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const reading = (code) => {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${JSON.stringify(code)}`);
    return readingAt(ts, source, code.indexOf('<'));
  };
  for (const code of ['const e = <T extends />;', 'const e = <T extends/>;', 'const e = <const T extends />;']) assert.ok(isElement(reading(code)), `an element: ${JSON.stringify(code)}`);
  for (const code of ['let f: <T extends />;f();[/]/>(a: T) => T;', 'let f: <T extends /x/>(a: T) => T;', 'type F = <T extends /x/>(a: T) => T;']) assert.strictEqual(reading(code), 'FunctionType', code);
  assert.strictEqual(reading('interface I { <T extends />;f();[/]/>(a: T): T }'), 'CallSignature');
  assert.strictEqual(reading('const f = <T extends /=x/>(a: T) => a;'), 'ArrowFunction');
  assert.strictEqual(reading('let f: <T extends /=x/>(a: T) => T;'), 'FunctionType');
  // Where its regex does not close on the line the text is no type in any place a type stands: the regex is unterminated (TS1161). A regex that closes leaves both — the pairs above.
  for (const [what, frame] of [['an annotation', (head) => `let f: ${head}`], ['a type alias', (head) => `type F = ${head}`], ['an interface', (head) => `interface I { ${head} }`], ['a parameter', (head) => `function g(a: ${head}) {}`],
    ['a construct signature', (head) => `interface I { new ${head} }`], ['an argument', (head) => `g<${head}>()`], ['a union', (head) => `let f: A | ${head}`]]) {
    for (const head of ['<T extends />;', '<T extends/>;', '<T extends />;\nconst x = a / b;', '<T extends /x', '<T extends /\\\n/>(a: T) => T;']) {
      assert.match(parseDiagnosticMessages(ts, frame(head)).join('\n'), /Unterminated regular expression literal/, `${what}: ${JSON.stringify(head)} is no type`);
    }
  }
  for (const code of ['const e = <T extends />;', 'const e = <T extends/>;\nconst r = a / b;', 'const e = <div><T extends /></div>;']) assertTsParses(ts, code, `the element ${JSON.stringify(code)} parses`);
  // The same text where the regex closes on its line is a function type that TypeScript parses: both readings compile, and the head is a guess.
  for (const code of ['let f: <T extends />;f();[/]/>(a: T) => T;', 'let f: <T extends />; const r = a />(a: T) => T;']) assert.strictEqual(reading(code), 'FunctionType', code);
});

// A `>` in JSX text does not compile: TypeScript reports TS1382, "Unexpected token. Did you mean `{'>'}` or `&gt;`?" (the test after next checks it against the
// parser). So the `=>` after a parameter list cannot be JSX text, `<Name>(…) =>` is no element in any page that compiles, and what it is — a generic
// function type — is certain wherever it appears: an annotation `const a: <T>(x: T) => T = f`, a member `onPick: <K>(key: K) => void`, a parameter type,
// the right side of an alias with type parameters. The parameter list is found by its parentheses, strings and comments skipped.
test('a "<Name>" followed by a parameter list and "=>" is a generic function type, for certain: a ">" in JSX text does not compile', () => {
  for (const code of [
    '<T>(x: T) => T', '<const T>(x: T) => T', '<T>() => T', '<T> /* c */ ( x : T ) /* c */ => T', '<T>\n(x: T)\n=> T', '<T>(cb: (a: number) => void) => T',
    '<T>(x: ")") => T', "<T>(x: ')') => T", '<T>(x: `)`) => T', '<T>(x = (1), y: T) => T', '<T>(x: T = f(1)) => T', '<T>([a, b]: P) => T',
    '<T>(...rest: T[]) => T',
    // A type-parameter list in the head is decided by the rule above: a comma, a default, a constraint.
    '<T, U>(x: T) => U', '<T = string>(x: T) => T', '<T extends X>(x: T) => T', '<const T,>(x: T) => T',
  ]) assert.deepStrictEqual(opens(code), GENERIC, code);
  // Wherever it stands, the type is code, and what follows it is read as code.
  assertCertain([
    'const a: <T>(x: T) => T = f;', 'interface P { onPick: <K>(key: K) => void; }', 'function g(cb: <U>(x: U) => void) {}', 'class C { handler: <T>(x: T) => void = f; }',
    'type H<A> = <T>(x: T) => T;', 'type H<A, B = A> = <T extends A>(x: T) => B;', 'let m: { cb: <T>(x: T) => void };', 'const m: Map<string, <T>(x: T) => T> = new Map();',
    'const a = <T>(x: T) => x;', 'type\nFn = <T>(x: T) => T;', 'a.type Fn = <T>(x: T) => T;',
  ]);
  // The same words as JSX text with no `=>` after the parentheses stay an element, for certain: they are not a parameter list.
  for (const code of [
    '<b>(optional)</b>', '<b>(1) of (2)</b>', '<b>(a) b</b>', '<b>(a)</b>', '<b>(a, b)</b>', '<b>({count})</b>', '<b>(<i>x</i>)</b>', '<b>(it\'s)</b>', '<b>(</b>', '<b>(a</b>',
    '<T>x</T>', '<T> (x)</T>', '<T>[x]</T>',
    // TypeScript reads one token after `const` as the name, whatever it is; a name that is not one has no shape to ask about.
    '<const 1>(x: T) => x',
    // An arrow written as an entity is text, and the page compiles: it is not the shape.
    '<T>(x: T) =&gt; x</T>',
    // The list has to start right after the `>`: text before it is JSX text, and an arrow in it does not compile.
    '<T>x (a) => y</T>', '<T>"s" (a) => y</T>',
  ]) assert.deepStrictEqual(opens(code), ELEMENT, code);
});

// The premise, checked against TypeScript's own parser: a `>` in JSX text is an error (TS1382) whatever the words around it, so the `=>` after the
// parameter list of `<Name>(…) =>` is never JSX text in a page that compiles; the types the shape is read as are valid; and the colon form is
// valid as both JSX text and a call signature, which is why it stays a guess.
test('TypeScript rejects ">" in JSX text (TS1382), so "<Name>(…) =>" is a type in every page that compiles', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const diagnosticCodes = (code) => ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).parseDiagnostics.map((d) => d.code);
  for (const code of [
    'const a = <T>(x: T) => x</T>;', 'const a = <span>(required) => x</span>;', 'const a = <b>(a, b) => c</b>;',
    'const a = <T>(x: T) => navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})</T>;',
  ]) assert.ok(diagnosticCodes(code).includes(1382), `TS1382, an element whose text holds "=>": ${code}`);
  assertTsParses(ts, 'const a = <T>(x: T) =&gt; x</T>;', 'the arrow written as an entity is text');
  for (const code of [
    'const a: <T>(x: T) => T = f;', 'interface P { onPick: <K>(key: K) => void; }', 'function g(cb: <U>(x: U) => void) {}', 'type H<A> = <T>(x: T) => T;',
    'class C { handler: <T>(x: T) => void = f; }', 'const m: Map<string, <T>(x: T) => T> = new Map();', 'let m: { cb: <T>(x: T) => void };', 'type Fn = <T>(x: T) => T;',
  ]) assertTsParses(ts, code, `a generic function type: ${code}`);
  for (const code of ['const a = <span>(required): Name</span>;', 'interface Callable { <T>(x: T): T }', 'type Callable = { <T>(x: T): T };']) assertTsParses(ts, code, `the colon form: ${code}`);
});

// Directly after the head of a type alias, `type Name =` at a statement start, a `<` is the type parameters of a function type and nothing else: a
// type has no JSX, and `type Name` — two names side by side — cannot be an expression, so no other reading of the line remains. (TypeScript:
// parseTypeAliasDeclaration; `type` begins a declaration only when a name follows it on the same line.) That is certain whatever follows the `<`, which
// settles what the shape above cannot: a `:` after the parameter list, and a list too long to scan. Anywhere else those two are the `generic` guess.
test('a "<" directly after `type Name =` at a statement start is a function type for certain, whatever follows it', () => {
  const colon = '<T>(x: T): T;';
  assertCertain([
    `type Fn = ${colon}`, `type Fn=${colon}`, `type Fn\n  = ${colon}`, `type /* a */ Fn /* b */ = /* c */ ${colon}`, 'type Fn = <T extends { a: number }>(x: T): T;',
    'type Fn = <const T>(x: T): T;', `type Fn = <T>(${'x: number, '.repeat(300)}) => T;`,
    // The statement starts the line: the start of the file, a `;`, a block's `{` or `}`, or a line break where ASI ended the one before.
    `type Fn = ${colon}\nconst a = 1;`, `const a = 1; type Fn = ${colon}`, `function f() { type Fn = ${colon} return 1; }`, `if (ok) { go(); } type Fn = ${colon}`,
    `const a = 1\ntype Fn = ${colon}`, `const a = f()\n\n  type Fn = ${colon}`,
    // `export` and `declare` come before `type` and leave it the start of the declaration.
    `export type Fn = ${colon}`, `declare type Fn = ${colon}`, `export declare type Fn = ${colon}`, `const a = 1; export type Fn = ${colon}`, `export\ntype Fn = ${colon}`,
    // A name that merely contains a keyword is a name.
    `type typeFn = ${colon}`, `type Fn_ = ${colon}`, `type $ = ${colon}`,
  ]);
  // A call after it is a call: the type is code.
  const code = `type Fn = ${colon}\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n`;
  assert.ok(blankNonCodePreservingTemplateExpressions(code).includes('navigateTo'));
  assert.deepStrictEqual(navReferencedKeys(code), ['detail']);
  // Not directly after a type alias head: the colon form is the guess, at the `<`.
  assertAmbiguous('generic', [
    ['type\nFn = <T>(x: T): T;', '<T>'],
    // `type` is not the word, or not a declaration's: a longer name, a property, a name before it on the line, another keyword.
    ['mytype Fn = <T>(x: T): T;', '<T>'],
    ['a.type Fn = <T>(x: T): T;', '<T>'],
    ['foo type Fn = <T>(x: T): T;', '<T>'],
    ['const Fn = <T>(x: T): T;', '<T>'],
    ['const type = <T>(x: T): T;', '<T>'],
    ['type 1Fn = <T>(x: T): T;', '<T>'],
    ['let Fn: any; Fn = <T>(x: T): T;', '<T>(x: T): T;'],
    ['export const Fn = <T>(x: T): T;', '<T>'],
    ['export default <T>(x: T): T;', '<T>'],
    // A head with type parameters ends in a `>`, which is the question this answers for a `<`: it is not read.
    ['type Fn<A> = <T>(x: T): T;', '<T>(x: T): T'],
    // An `=` that is the last character of another operator is not the head's. (`==`, `<=` and `!=` are comparisons, whose operand is an element: certain.)
    ...['>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**=', '<<=', '>>=', '&&=', '||=', '??='].map((operator) => [`type Fn ${operator} <T>(x: T): T;`, '<T>']),
    // `export` and `declare` before `type` do not make it a statement start where nothing starts one.
    ['foo export type Fn = <T>(x: T): T;', '<T>'],
    ['a.export type Fn = <T>(x: T): T;', '<T>'],
    // A property is not a keyword, and a line break would make it a statement start: `a.` LF `type …` is a member.
    ['a.\ntype Fn = <T>(x: T): T;', '<T>'],
    ['a?.\ntype Fn = <T>(x: T): T;', '<T>'],
    ['a.\nexport type Fn = <T>(x: T): T;', '<T>'],
    // The head ends in a `=`: anything else before the `<` is not it.
    ['type Fn: <T>(x: T): T;', '<T>'],
    ['type Fn(<T>(x: T): T);', '<T>'],
    // A parameter list too long to scan is a guess, except after the head.
    [`const long: <T>(${'x: number, '.repeat(300)}) => T = f;`, '<T>'],
  ]);
  // A word that is cut short is not the word: an escape, a private name's `#`, a letter beyond ASCII. The escape is an `identifier` guess of its
  // own, which comes first, so what is asked here is that the `<` is a guess too.
  for (const text of [
    'type Fn\\u0031 = <T>(x: T): T;', 'type Fnñ = <T>(x: T): T;', 'ñtype Fn = <T>(x: T): T;', '#type Fn = <T>(x: T): T;', 'ñexport type Fn = <T>(x: T): T;',
    't\\u0079pe Fn = <T>(x: T): T;',
  ]) assert.ok(ambiguities(text).some(([at, kind]) => at === text.indexOf('<T>') && kind === 'generic'), `the "<" is a guess: ${JSON.stringify(text)}`);
});

// What no rule settles: `<Name>(…)` followed by a `:` is the call signature of a type (`interface Callable { <T>(x: T): T }`) or JSX text that starts
// with a parenthesis (`<span>(required): Name</span>`) — both compile — and TypeScript tells them apart by whether a type or an expression is being
// parsed. The parameter list may also run past the window. Both are guesses (`generic`), and the element is read.
test('ambiguity generic: "<Name>(…)" followed by ":", or a parameter list too long to scan', () => {
  assert.deepStrictEqual(opens('<T>(x: T): T;'), { generic: false, ambiguity: 'generic' });
  assert.deepStrictEqual(opens('<span>(required): Name</span>'), { generic: false, ambiguity: 'generic' });
  assert.deepStrictEqual(opens('<const T>(x: T): T;'), { generic: false, ambiguity: 'generic' });
  assert.deepStrictEqual(opens(`<T>(${'x: number, '.repeat(300)}) => x`), { generic: false, ambiguity: 'generic' });
  assert.deepStrictEqual(opens(`<T>(${'x: number, '.repeat(300)}) b</T>`), { generic: false, ambiguity: 'generic' }, 'too long to scan, whatever follows');
  assertAmbiguous('generic', [
    ['const a = <span>(required): Name</span>;', '<span>'],
    ['export default function Page() { return <span>(required): Name</span>; }', '<span>'],
    ['interface Callable {\n  <T>(x: T): T;\n}', '<T>'],
    ['type Callable = { <T>(x: T): T };', '<T>'],
    [`const long: <T>(${'x: number, '.repeat(300)}) => T = f;`, '<T>'],
  ]);
  assertCertain([
    'const a = <span>(optional)</span>;', 'const a = <span>(a) b</span>;', 'type Fn = <T>(x: T) => T;', 'const f = <T,>(x: T) => x;', 'interface P { onPick: <K>(key: K) => void; }',
    'const a = <div data-active={e}>(a): Title</div>;', 'const f = <T extends { a: number }>(x: T): T => x;', 'const a = <div>text</div>;',
    'const a = <div className="x" onClick={() => go()}>t</div>;',
  ]);
});

// The words that start the tokens may be written with a Unicode escape, which TypeScript cooks before it looks for the keyword: `<\u0054,>` is `<T,>`
// and `ext\u0065nds` is `extends`. The lexer reads them the same way and reports that it did (`identifier`).
test('ambiguity identifier: a Unicode escape in the tokens that decide a "<"', () => {
  assert.deepStrictEqual(opens('<\\u0054,>(x) => x'), { generic: true, ambiguity: 'identifier' });
  assert.deepStrictEqual(opens('<T ext\\u0065nds X>(x) => x'), { generic: true, ambiguity: 'identifier' });
  assert.deepStrictEqual(opens('<c\\u006fnst T,>(x) => x'), { generic: true, ambiguity: 'identifier' });
  assert.deepStrictEqual(opens('<T\\u{31}>x</T\\u{31}>'), { generic: false, ambiguity: 'identifier' });
  assertAmbiguous('identifier', [['const f = <\\u0054,>(x) => x;', '<\\u0054']]);
});

// TypeScript asks the question above only where an assignment expression starts. The operand of a unary or binary operator is parsed as a unary
// expression, where a `<` is always an element (`parseUpdateExpression`): `cond && <T extends X>text</T>` is JSX whatever follows the name.
test('a "<" after a unary or binary operator opens an element whatever follows its name; where an assignment expression starts it may not', () => {
  const mask = (code) => blankNonCodePreservingTemplateExpressions(code);
  for (const before of ['cond &&', 'cond ||', 'cond ??', '!', 'a +', 'a -', 'a *', 'a %', 'a **', 'a |', 'a &', 'a ^', '~', '+', '-']) {
    // `extends` here is an attribute of the element, and `(a): MARK` is its text: TypeScript reads an element, a rule that stopped at the
    // tokens after the name would read type parameters.
    for (const code of [`const e = ${before} <T extends X>MARK</T>;`, `const e = ${before} <T extends X>(a): MARK</T>;`, `const e = ${before} <T extends X Y>MARK</T>;`]) {
      assert.ok(!mask(code).includes('MARK'), `an element, whose text is not code: ${code}`);
      assert.deepStrictEqual(ambiguities(code), [], code);
    }
  }
  for (const code of [
    'const f = <T extends X>(x: T) => MARK;', 'const f = (<T extends X>(x: T) => MARK);', 'foo(a, <T extends X>(x: T) => MARK);', 'const f = [<T extends X>(x: T) => MARK];',
    'const f = a ? <T extends X>(x: T) => MARK : b;', 'const f = a ? b : <T extends X>(x: T) => MARK;', 'const f = () => <T extends X>(x: T) => MARK;',
    'function g() { return <T extends X>(x: T) => MARK; }', 'x = <T extends X>(x: T) => MARK;', 'x += <T extends X>(x: T) => MARK;', 'x ||= <T extends X>(x: T) => MARK;',
  ]) {
    assert.ok(mask(code).includes('MARK'), `a generic arrow, whose body is code: ${code}`);
    assert.deepStrictEqual(ambiguities(code), [], code);
  }
});

// The page that took JSX text for parameters. The `<div …>` is an element (its name is followed by an attribute), so `(a): Title` is text, and
// the regex after the later `=>` is a regex: data, not a call.
test('JSX text that looks like parameters is text, so the regex after it stays data and the page is read with certainty', () => {
  const mask = (code) => blankNonCodePreservingTemplateExpressions(code);
  const page = [
    'const isVisible = (node: any) => !!node.props["data-active"];',
    'const check = isVisible(<div data-active={enabled}>(a): Title</div>) ? (() => /navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.test(text)) : (() => false);',
    '',
  ].join('\n');
  assert.ok(!mask(page).includes('navigateTo'), 'the regex is data');
  assert.ok(mask(page).includes('isVisible'), 'the code around it is code');
  assert.deepStrictEqual(ambiguities(page), []);
  // A generic arrow ahead of a real call leaves the call a call.
  const arrow = 'const id = <T,>(x: T) => x;\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n';
  assert.ok(mask(arrow).includes('navigateTo'));
  assert.deepStrictEqual(ambiguities(arrow), []);
  assert.deepStrictEqual(navReferencedKeys(arrow), ['detail']);
  // So does a generic function type, wherever it stands — the rule would call its `<T>` an element, but a `>` in JSX text does not compile.
  const type = 'type Fn = <T>(x: T) => T;\nconst a: <T>(x: T) => T = f;\ninterface P { onPick: <K>(key: K) => void; }\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n';
  assert.ok(mask(type).includes('navigateTo'));
  assert.deepStrictEqual(ambiguities(type), []);
  assert.deepStrictEqual(navReferencedKeys(type), ['detail']);
  // JSX text that starts with a parenthesis and a colon is an element that compiles, and so is a call signature: the guess is reported, the element
  // is read right (the call after it is code), and the call is not trusted.
  const label = 'const label = <span>(required): Name</span>;\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n';
  assert.ok(mask(label).includes('navigateTo'), 'the element is read right: what follows it is code');
  assert.deepStrictEqual(earliestAmbiguity(label), [label.indexOf('<span>'), 'generic']);
  const signature = 'interface Callable { <T>(x: T): T }\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n';
  assert.ok(!mask(signature).includes('navigateTo'), 'read as the element the rule opens, whose text runs on over the call');
  assert.deepStrictEqual(earliestAmbiguity(signature), [signature.indexOf('<T>'), 'generic']);
});

// A quote that starts no string by the end of its line — a string cannot span a raw line break — is read as an ordinary character instead.
// That is a fallback, not a reading: code that is not valid, or code after a misread.
test('ambiguity fallback: a quote with no closing quote on its line', () => {
  assertAmbiguous('fallback', [["const a = 'unterminated\nconst b = 1;", "'unterminated"], ['const a = "x" + "it\nconst b = 2;', '"it']]);
  assertCertain(['const a = "ok";', "const a = 'it\\'s';", "const a = <p>it's</p>;", "// it's\nconst a = 1;", 'const a = `it\'s`;', 'const a = "a\\\nb";']);
});

// Operators the position table does not know. After a spread `...` an expression starts, so a `/` is a regex; the table reads a division.
// And in `a+++/x/` the third `+` is a binary operator after a postfix `++`, but the table takes any doubled sign for a postfix. In `<<` the
// second `<` follows an operator, where an element may start, so before a name it is read as the start of an element — which it is not,
// and `1<<n>x</n>` swallows the rest of the page as a tag: a guess where the text after the `<` may be an element. Where it cannot be one (`1<<n;`,
// `1<<n)`, `1 <<n,`) the shift is read as the shift it is, with nothing guessed, as is a shift followed by anything else (`1 << 3`, `x <<= 2`).
test('ambiguity operator: a "/" after a spread or a run of three signs, and a "<" after a "<"', () => {
  assertAmbiguous('operator', [
    ['const m = [.../a/.exec("a")]; const n = /b/;', '/a/.exec'],
    ['const b = a+++/x/.test("x");', '/x/.test'],
    ['const b = a---/x/.test("x");', '/x/.test'],
    ['const m = 1<<n>x</n>; const q = x > y;', '<n>'],
    ['const m = 1 <<n>x</n>; const q = x > y;', '<n>'],
  ]);
  assertCertain([
    'const a = i++ / 2 / 3;', 'const a = x + +/x/.test(s);', 'const a = [...rest];', 'const a = 1.5 / 2 / 3;', 'const a = b-- / 2 / 3;', 'const a = x - -/y/.test(s);',
    'const a = 1 << 3;', 'x <<= 2;', 'x <<= (y);', 'flags & (1 << 2)', 'const a = b << c / 2 / 3;', 'const a = 1 << 3 < 4;', 'a <= b', 'a << /x/.source.length',
    // A shift by a name, where the name is followed by something no tag can have after its name: an element cannot parse, so the `<` is no tag.
    'const m = 1<<n; const q = x > y;', 'const m = 1 <<n; const q = x > y;', 'const m = (1<<k) | 2;', 'const m = a<<b, c;', 'const m = [1<<a, 1<<b];', 'const m = f(1<<a);', 'const m = 1<<a | 1<<b;',
    'const m = x<<y;\n',
  ]);
});

// A line break between an operand and a `/` or `<` decides nothing by itself: whether the statement ended at the break is the question
// ASI answers (ECMA-262 §12.10, https://tc39.es/ecma262/#sec-automatic-semicolon-insertion) wherever the next token cannot continue it, and in a
// TYPE context — a type alias, an annotated declaration with no initializer, an overload signature — a `/` or `<` cannot continue it, while in
// an expression they can. The same words are a division in one and a regex in the other, and which it is needs a parser:
//   type Value = number
//   /navigateTo({…})/.exec(text)
// (a block comment that holds a line break is a line break to the grammar). A division written on the next line is a guess only where a regex
// could close on its line, as it is everywhere else; and an operator or an opening bracket before the break leaves nothing to decide.
test('ambiguity newline: a "/" or "<" on a later line than the operand before it', () => {
  assertAmbiguous('newline', [
    ['type Value = number\n/abc/.test(x);', '/abc/'],
    ['type Value=number\n/abc/.exec(text);', '/abc/'],
    ['let n: number\n/abc/.test(x);', '/abc/'],
    ['declare function f(x: number)\n/abc/.test(x);', '/abc/'],
    ['type Names = string[]\n/abc/.test(x);', '/abc/'],
    ['type K = "a"\n/abc/.test(x);', '/abc/'],
    ['const a = b\n/abc/.test(x);', '/abc/'],
    ['const a = b[0]\n/abc/.test(x);', '/abc/'],
    ['const a = foo(x)\n/abc/.test(x);', '/abc/'],
    ['const a = "x"\n/abc/.test(x);', '/abc/'],
    ['const a = `x`\n/abc/.test(x);', '/abc/'],
    ['const a = 1\n/abc/.test(x);', '/abc/'],
    ['const a = b\n\n\n/abc/.test(x);', '/abc/'],
    ['const a = b // note\n/abc/.test(x);', '/abc/'],
    ['const a = b /* one\ntwo */ /abc/.test(x);', '/abc/'],
    ['const a = b\r\n/abc/.test(x);', '/abc/'],
    ['const a = b\r/abc/.test(x);', '/abc/'],
    ['const a = b\u2028/abc/.test(x);', '/abc/'],
    ['const a = b\u2029/abc/.test(x);', '/abc/'],
    ['const a = b\n/ 2 / 3;', '/ 2 / 3'],
    ['const a = b\n<div/>;', '<div/>'],
    ['const a = b\n<T extends X>text</T>;', '<T extends X>'],
  ]);
  assertCertain([
    // The break is before an operand-free position: an operator, an opening bracket, a comma or a statement end leaves an expression.
    'x = 1;\n/abc/.test(x);', 'foo(x);\n/abc/.test(y);', 'const a = b +\n/abc/.test(x);', 'const a = [\n/abc/,\n/def/\n];', 'f(\n/abc/\n)',
    'const a = b ?\n/x/ : /y/;', 'const a = b ||\n<div/>;', 'return\n/abc/.test(x);', 'const f = () =>\n/abc/.test(x);', 'const f = (a) =>\n<div/>;',
    // No break: an operand and its division, a regex that cannot close, a `<` that opens no element.
    'const a = b / 2 / 3;', 'const a = b\n/ 2;', 'const a = b\n< 3;', 'const a = b\n<= 3;', 'const a = b <\n3;',
    'const a = (b\n) / 2 / 3;', 'const a = b /* inline */ / 2 / 3;',
    // A head that cannot be an element is type parameters on a later line too: the statement ended, and an arrow begins the next.
    'const a = b\n<T,>(x: T) => x;', 'const a = b\n<T extends X>(x: T) => x;',
  ]);
});

// ASI and the restricted productions of ECMA-262 §12.10.1 decide what a `!`, a `++`, a `--` and a keyword before a line break are, and
// TypeScript's parser reads them the same way (parser.ts, TypeScript 5.8):
//   postfix `!` (the non-null assertion)  parseMemberExpressionRest:  `token() === ExclamationToken && !scanner.hasPrecedingLineBreak()`
//   postfix `++` and `--`                 parseUpdateExpression:      `(token() === PlusPlusToken || …) && !scanner.hasPrecedingLineBreak()`
//   break, continue, return               canParseSemicolon():         `… || scanner.hasPrecedingLineBreak()` — the label or expression is dropped
//   throw                                 parseThrowStatement:        a line break after `throw` ends it with no expression (an error in JavaScript)
//   yield                                 parseYieldExpression:       `!scanner.hasPrecedingLineBreak() && …`
// So after a line break a `!` is a PREFIX operator, a `++` is a prefix increment, and a `/` after either is a regex; on the same line as an
// operand they are postfix and the `/` divides. Each regex below holds a call that is code if the `/` is read as a division.
const HIDDEN = 'navigateTo({pageType:"generative",pageId:"PAGEREF_x"})';
const maskOf = (code) => blankNonCodePreservingTemplateExpressions(code);
test('a "!" or "++" or "--" after a line break is a prefix operator, so a "/" after it is a regex; on the line of its operand it is postfix', () => {
  for (const code of [
    `x\n!/${HIDDEN}/.test(y)`, `x\n! /${HIDDEN}/.test(y)`, `x\n\n!/${HIDDEN}/.test(y)`, `x /* c\n */ !/${HIDDEN}/.test(y)`, `x\r!/${HIDDEN}/.test(y)`,
    `x\u2028!/${HIDDEN}/.test(y)`, `foo(a)\n!/${HIDDEN}/.test(y)`, `type Value = number\n!/${HIDDEN}/.test(y)`,
    `x\n++/${HIDDEN}/.lastIndex`, `x\n--/${HIDDEN}/.lastIndex`, `x\n++\n/${HIDDEN}/.lastIndex`, `x /* c\n */ ++/${HIDDEN}/.lastIndex`,
    `let n = 0; ++/${HIDDEN}/.lastIndex`, `let n = 0;\n++\n/${HIDDEN}/.lastIndex;`, `n = ++/${HIDDEN}/.lastIndex`, `n = [--/${HIDDEN}/.lastIndex]`,
    `if (ok) ++/${HIDDEN}/.lastIndex;`,
  ]) {
    assert.ok(!maskOf(code).includes('navigateTo'), `read as a regex, whose body is not code: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
  }
  // On the line of the operand each is postfix, and the `/` after it is a division whose operands are code.
  for (const code of [`x! /${HIDDEN}/ 2`, `foo(a)! /${HIDDEN}/ 2`, `i++ /${HIDDEN}/ 2`, `i-- /${HIDDEN}/ 2`, `x /* c */ ++ /${HIDDEN}/ 2`, `a[0]++ /${HIDDEN}/ 2`]) {
    assert.ok(maskOf(code).includes('navigateTo'), `read as a division, whose operands are code: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
  }
  // The break comes after the postfix operator: the `/` after it is the question a line break leaves open.
  assertAmbiguous('newline', [['x!\n/abc/.test(y);', '/abc/'], ['i++\n/abc/.test(y);', '/abc/'], ['i--\n/abc/.test(y);', '/abc/']]);
  // A run of three signs is still a guess about which are operators.
  assertAmbiguous('operator', [['const b = a+++/x/.test("x");', '/x/.test']]);
});

test('a "break" or "continue" before a line break ends its statement, so a "/" after it is a regex; "throw" and "yield" there are guesses', () => {
  for (const word of ['break', 'continue', 'return']) {
    for (const gap of ['\n', '\r\n', '\u2028', ' /* c\n */ ']) {
      const code = `${word}${gap}/${HIDDEN}/.test(y)`;
      assert.ok(!maskOf(code).includes('navigateTo'), `${word}: read as a regex: ${JSON.stringify(code)}`);
      assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    }
  }
  // A property of that name is not the keyword: nothing ends, and the `/` divides.
  for (const word of ['break', 'continue', 'throw']) {
    const code = `a.${word}\n/${HIDDEN}/ 2`;
    assert.ok(maskOf(code).includes('navigateTo'), `${word}: a property is an operand`);
  }
  // `throw /x/` has an operand, a regex, and is certain; after a line break it is an error in JavaScript and ends in TypeScript.
  assert.ok(!maskOf(`throw /${HIDDEN}/.test(y)`).includes('navigateTo'));
  assert.deepStrictEqual(ambiguities(`throw /${HIDDEN}/.test(y)`), []);
  assertAmbiguous('newline', [[`throw\n/abc/.test(y);`, '/abc/'], ['throw /* c\n */ /abc/.test(y);', '/abc/']]);
  assert.ok(!maskOf(`throw\n/${HIDDEN}/.test(y)`).includes('navigateTo'), 'read as a regex, as TypeScript reads it');
  // `yield` is a keyword only inside a generator: a guess, whatever follows the line break.
  assertAmbiguous('keyword', [['function* g() { yield\n/abc/.test(y); }', '/abc/'], ['function* g() { yield /abc/.test(y); }', '/abc/']]);
});

// A word that starts an expression before a `/`, so the `/` is a regex. The list was missing `throw`, `default` (as in `export default /x/`)
// and `extends` (`class A extends /x/ {}`), each a reserved word, so each is certain.
test('throw, default and extends are followed by an expression, so a "/" after one is a regex, unless the word is a property', () => {
  for (const code of [`throw /${HIDDEN}/.test(y);`, `export default /${HIDDEN}/;`, `class A extends /${HIDDEN}/ {}`]) {
    assert.ok(!maskOf(code).includes('navigateTo'), `read as a regex: ${code}`);
    assert.deepStrictEqual(ambiguities(code), [], code);
  }
  for (const code of [`a.throw /${HIDDEN}/ 2`, `a.default /${HIDDEN}/ 2`, `a?.extends /${HIDDEN}/ 2`, `a.\n  default /${HIDDEN}/ 2`]) {
    assert.ok(maskOf(code).includes('navigateTo'), `a property is an operand: ${code}`);
  }
});

// What a position table can say about the character before a `/` that is not a word, a bracket or an operator it knows. After a quote, a
// back-tick or an identifier that ends in a letter beyond ASCII the operand has ended: certain. After a character that begins nothing in code (`#`, `@`, a control character) there is
// no grammar to ask. After a `/` it depends on whether that `/` was a division operator (a regex follows) or the end of a regex (a division follows), which the output does not show:
// but the lexer read it, and knows (the next test).
test('a "/" after a character that begins nothing in code is a guess; after a quote or a name beyond ASCII it is not', () => {
  assertAmbiguous('fallback', [
    ['const a = # / 2 / 3;', '/ 2 / 3'],
    ['const a = @ / 2 / 3;', '/ 2 / 3'],
    ['const a = \u0001 / 2 / 3;', '/ 2 / 3'],
  ]);
  assertCertain([
    'const Ñ = 1; const q = Ñ / 2 / 3;', 'const a = "x" / 2 / 3;', "const a = 'x' / 2 / 3;", 'const a = `x` / 2 / 3;', 'const a = /x/ / 2;',
    'const a = 1. / 2 / 3;', 'const a = b.c / 2 / 3;',
  ]);
});

// In the lexer's output a regex keeps the `/` that opens it and the `/` that closes it, an element keeps its `>`, and a division is a bare `/`:
//   const n = /x/ / 2;       const e = <b/> / 2;       const r = a / /y/;
// look alike to a scan of the output, which could only guess at the `/` or `<` after them (`operator`, `angle`). The lexer read each of them, so it knows where a regex ended, where an
// element ended and which `/` it took for the division operator: a `/` after the end of a regex or of a whole element divides, a `/` after a division begins a regex, and a `<` after a regex
// or an element is a comparison, never an element — each certain, whatever the line breaks (a regex or an element is no type, and a `/` or `<` continues an expression across a line
// break: ASI inserts nothing before it). The regex after each decision holds the text of a call: it must be data, and the one real call must be code.
const READ_CALL = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
test('a "/" or "<" after a regex or an element the lexer read, or after a "/" it read as a division, is read by what it read: nothing is guessed', (t) => {
  const cases = [
    // A division after the end of a regex, then a regex that holds a call, and a real call.
    [`const n = /x/ / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex and a division'],
    [`const n = /x/ /2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex and a division, no space'],
    [`const n = /x/ / ${READ_CALL} / 2;`, 'a regex divided by a call'],
    [`const n = /x/\n/ 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex and a division on the next line'],
    [`const n = /x/ /* c */ / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex and a division after a comment'],
    [`const n = /x/g / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex with flags'],
    // The flags are part of the literal, whatever they spell: TypeScript's scanner takes every identifier part after the closing slash, and a word that they spell is no keyword (an unknown flag is the checker's error).
    [`const n = /x/in / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags spell `in`'],
    [`const n = /x/is /2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags spell `is`'],
    [`const n = /x/instanceof / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags spell `instanceof`'],
    [`const n = /x/gimsuyd / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex with every flag'],
    [`const n = /x/g\n/ 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex with flags and a division on the next line'],
    [`const n = /x/is\n/ 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags spell a contextual word and a division on the next line'],
    [`const n = /x/g < 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex with flags, compared'],
    [`const n = /x/is <b; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags spell a contextual word, compared, with a name next to the `<`'],
    [`const n = /x/$ / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flag is a dollar sign'],
    [`const n = /x/é / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flag is a letter beyond ASCII'],
    [`const n = /x/𝒜 / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flag is a letter beyond the basic plane'],
    [`const n = /x/\u200c / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flag is a zero-width non-joiner'],
    [`const n = /x/g\u200d / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex whose flags end in a zero-width joiner'],
    [`const n = /[/]/ / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex with a class'],
    // A division after the end of a whole element: self-closing, with a closing tag, a fragment, nested.
    [`const n = <b/> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a self-closing element and a division'],
    [`const n = <b/> /2; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element and a division, no space'],
    [`const n = <b>t</b> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element with a closing tag and a division'],
    [`const n = <>t</> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a fragment and a division'],
    [`const n = <a><b/></a> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a nested element and a division'],
    [`const n = <b/>\n/ 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element and a division on the next line'],
    [`const n = <b/> / ${READ_CALL} / 2;`, 'an element divided by a call'],
    [`const n = <b>{1}</b> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element with an expression and a division'],
    [`const f = () => <b/> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element in an arrow body'],
    [`const n = \`\${<b/> / 2}\`; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element in a template substitution'],
    [`const n = <p>{<b/> / 2}</p>; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element in an expression container'],
    // A regex after a division, and an element after one.
    [`const n = a / /${READ_CALL}/.source; ${READ_CALL};`, 'a division by a regex that holds a call'],
    [`const n = a / /${READ_CALL}/ / 2; ${READ_CALL};`, 'a division by a regex, divided'],
    [`const n = /x/ / /${READ_CALL}/; ${READ_CALL};`, 'a regex, divided by a regex'],
    [`const n = a /\n/${READ_CALL}/.source; ${READ_CALL};`, 'a division by a regex on the next line'],
    [`const n = a / <b>text</b>; const re = /${READ_CALL}/; ${READ_CALL};`, 'a division by an element'],
    [`const n = a / <T extends X>text</T>; const re = /${READ_CALL}/; ${READ_CALL};`, 'a division by an element with a constraint'],
    [`const k = a as A<B> / /${READ_CALL}/.source; ${READ_CALL};`, 'a cast divided by a regex that holds a call'],
    [`const k = a as A<B> /2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a cast divided, no space'],
    [`const k = a satisfies A<B> / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a satisfies cast divided'],
    [`const n = a /\n<b>text</b>; const re = /${READ_CALL}/; ${READ_CALL};`, 'a division by an element on the next line'],
    // A `<` after the end of a regex or of an element is a comparison.
    [`const n = /x/ < 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex compared'],
    [`const n = /x/\n< 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex compared on the next line'],
    [`const n = /x/ <b; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex compared, with a name next to the `<`'],
    [`const n = <b/> < y; const re = /${READ_CALL}/; ${READ_CALL};`, 'an element compared'],
    // A postfix `!` after the end of an operand is the same operand: what stands before it decides. (An element takes none: `<b/>!` is an error.)
    [`const n = /x/! / 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex asserted non-null and divided'],
    [`const n = /x/!\n/ 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex asserted non-null and divided on the next line'],
    [`const n = /x/! < 2; const re = /${READ_CALL}/; ${READ_CALL};`, 'a regex asserted non-null and compared'],
  ];
  for (const [code, what] of cases) {
    assert.deepStrictEqual(ambiguities(code), [], what);
    const mask = maskOf(code);
    // A regex or an element in the line is not code, and a call that is not in a regex is: the regex that holds the text of a call is data, the real call is the one call that remains.
    const calls = mask.split('navigateTo(').length - 1;
    assert.strictEqual(calls, code.includes(`/${READ_CALL}/`) ? 1 : code.split(`${READ_CALL}`).length - 1, `${what}: the calls the lexer reads as code`);
  }
  // The elements and regexes that lie before the decision are read as always: a `/` after something else is as it was.
  assertAmbiguous('angle', [['const k = f<A> / 2; const re = /x/;', '/ 2; const re']]);
  assertAmbiguous('newline', [['let v: number\n/x/.test(z);', '/x/.test'], ['const a = b\n/ 2 / 3;', '/ 2 / 3']]);
  // A `/` that closes no regex on its line divides wherever it stands — after a `}` too, where a regex could have started — and the `/` after it begins a regex: nothing is guessed.
  const afterObject = `const n = {} /\n/${READ_CALL}/.source;`;
  assert.deepStrictEqual(ambiguities(afterObject), []);
  assert.ok(!maskOf(afterObject).includes('navigateTo('), 'the regex that holds a call is data');
  // TypeScript reads each of them as the lexer does: it parses (but for a comparison with an element, which it rejects) and holds exactly one call, the real one.
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const objectSource = ts.createSourceFile('page.tsx', afterObject, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assert.deepStrictEqual(objectSource.parseDiagnostics.map((d) => d.code), [], 'TypeScript parses a division by a regex on the next line');
  for (const [code, what] of cases) {
    const source = ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    if (what === 'an element compared') { assert.ok(source.parseDiagnostics.length > 0, `${what}: TypeScript rejects it`); continue; }
    assert.deepStrictEqual(source.parseDiagnostics.map((d) => d.code), [], `TypeScript parses: ${what}`);
    let real = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') real += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.strictEqual(real, 1, `${what}: the one call TypeScript reads`);
  }
});

// The truncation gate asks the same question at the end of the module: a `!`, `++` or `--` that is a PREFIX operator, after a line break or
// where an expression starts, needs its operand, and a postfix one does not.
test('endsMidStatement reads a "!", "++" or "--" after a line break as a prefix operator that needs its operand', () => {
  for (const [what, code] of [
    ['a prefix bang after a line break', 'const count = 1;\nexport default count\n!'],
    ['a prefix bang after a block comment with a line break', 'const count = 1;\nexport default count /* c\n */ !'],
    ['a prefix increment after a line break', 'let count = 1;\nexport default count\n++'],
    ['a prefix decrement after a line break', 'let count = 1;\nexport default count\n--'],
    ['a prefix increment where an expression starts', 'let count = 1;\nexport default () => ++'],
    ['a prefix decrement where an expression starts', 'let count = 1;\nexport default () => --'],
  ]) {
    assert.equal(endsMidStatement(code), true, what);
  }
  for (const [what, code] of [
    ['a postfix non-null assertion on the line of its operand', 'const count = 1;\nexport default count!'],
    ['a postfix increment on the line of its operand', 'let count = 1;\nexport default count++'],
    ['a postfix decrement on the line of its operand', 'let count = 1;\nexport default count--'],
    ['a postfix increment after a call', 'let count = 1;\nexport default next()++'],
  ]) {
    assert.equal(endsMidStatement(code), false, what);
  }
});

// The kinds are named once, by the lexer, so a caller that words them (the report on a navigation token) cannot miss one: each kind has an
// example that reports it first, and `ambiguities` refuses a kind that is not on the list.
test('AMBIGUITY_KINDS names every kind the lexer reports, each with an example that reports it first', () => {
  const examples = {
    brace: 'const count = {valueOf(){return 12;}}/2; const half = total / 2;',
    paren: `if (true /*${'x'.repeat(2100)}*/) /abc/.test(text);`,
    keyword: 'const yield = 12; const count = yield/2; const re = /x/;',
    angle: 'const half = total as Types . Alias<number> / 2; const re = /x/;',
    identifier: 'var Al\\u0069as = 12;',
    operator: 'const m = [.../a/.exec("a")]; const n = /b/;',
    newline: 'type Value = number\n/abc/.test(text);',
    generic: 'const a = <span>(a): Title</span>;',
    'jsx-type-arguments': 'const a = <Foo<"a"> b={1} />;',
    'jsx-attribute': "const a = <C x= '\\'/>;const b = 1;//' />;",
    'jsx-open': 'const a = < div>x</div>;',
    fallback: "const a = 'unterminated\nconst b = 1;",
  };
  assert.deepStrictEqual(Object.keys(examples).sort(), [...AMBIGUITY_KINDS].sort());
  for (const [kind, code] of Object.entries(examples)) assert.strictEqual(earliestAmbiguity(code)[1], kind, kind);
  assert.ok(Object.isFrozen(AMBIGUITY_KINDS), 'the list is not edited by a caller');
  assert.strictEqual(new Set(AMBIGUITY_KINDS).size, AMBIGUITY_KINDS.length, 'no kind twice');
});

// The corpus the pages are modelled on: no sample and no fixture page may hit a guess, because a guess halts a page that holds a navigation
// token after it. A hit would be a false reject of a page a real user was told to write.
test('no committed page hits an ambiguity: the realistic corpus is read with certainty', () => {
  const root = path.resolve(REPO_ROOT);
  const files = execFileSync('git', ['ls-files', '-z', '*.tsx'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(files.length >= 60, `expected a real corpus, found ${files.length}`);
  const hits = [];
  for (const file of files) {
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    const first = earliestAmbiguity(code);
    if (first) hits.push(`${file}: ${first[1]} at ${first[0]}`);
  }
  assert.deepStrictEqual(hits, [], 'these committed pages hit a lexer guess');
});

// ─── What a `<` opens where the arrow rule alone does not settle it ───────────────────────────────────────────────────

const REGEX_STATEMENT = ' const re = /navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/;';

// `<Name>(…) =>` is a generic function type — a type, and code — in every page that compiles, unless the ELEMENT reading of its text can parse: in a .tsx file
// TypeScript has no other reading of a `<` in an expression, and in a type there is no JSX. So the question for each is whether the element reading provably
// fails, and it is answered by reading the element's text, from the `>` of `<Name>` to the `=>`, the way TypeScript's parser reads the children of an element
// (source-literals.js, elementFailsAt). The element reading fails for these reasons, the diagnostic TypeScript 5.8 reports for each being checked in the test
// after next:
//   TS1382  a `>` in the text of an element's children, at any depth: the arrow's own, a nested arrow's, the `>` that ends the tag of `Array<T>`
//   TS1381  a `}` in the text
//   TS1005  an expression container that starts with a name and a `:`, as `{ label: T }` does: no expression has a name followed by a colon; or with two names side by side
//           (`{ readonly current: T }`), a bracket and a `:` (`{ [k: string]: T }`, `{ [K in keyof T]: T }`), a name, a `(` and a name and a `:` (`{ m(x: T): T }`), a quoted
//           name and a `:` (`{ 'a': T }`) or a quoted name and a call (`{ 'a'(x: T): T }`: a string is called as a name is) — the colon, or the second name, is the first
//           token TypeScript cannot take
//   TS1109  one that starts with a name, a `?` and a `:`, as `{ a?: T }` does, or has the same `?:` after a bracket, a quoted name or a call's `(`
//   TS1003  a `<` followed by a character that cannot start a tag name (`Array<{ a: T }>`, `Array<(y: T) => void>`), or a tag name followed by a token that is
//           no attribute (`Record<string, T>` has a `,`, `Array<T[]>` a `[`, `Array<T | U>` a `|`)
// A container that holds nothing but names, numbers, `.`, `,` and white space is skipped, and the text goes on: `({ a }: P) =>` fails at the arrow's own `>` (TS1382).
const ELEMENT_READING_FAILS = [
  ['a `>` in the text: the arrow itself', 1382, [
    '<T>(x: T) => T', '<T>() => T', '<T>(x: ")") => T', "<T>(x: ')') => T", '<T>(x: `)`) => T', '<T>(cb: (a: number) => void) => T', '<T>(x: "a\\"b") => T',
    '<T>(x = (1), y: T) => T', '<T> /* c */ (x: T) /* c */ => T', '<T>\n(x: T)\n=> T', '<T>(x: T /* > */) => T',
  ]],
  // A container that is skipped — its content is names, numbers, `.` and `,` — leaves the arrow's `>` in the text.
  ['a `>` in the text: after a container that is skipped', 1382, [
    '<T>({ a }: P) => T', '<T>({ a, b }: P) => T', '<T>(x: {}) => T', '<T>({}: P) => T', '<T>({ ...rest }: P) => T', '<T>({\n  a,\n  b\n}: P) => T',
    '<T>(x: { }) => T',
  ]],
  ['a `>` in the text: the end of a nested tag', 1382, [
    '<T>(x: Array<T>) => T', '<T>(item: Array<T>) => React.ReactNode', '<T>(x: Promise<T>) => void', '<T>(x: Array<keyof T>) => T', '<T>(x: Array<React.ReactNode>) => T',
    '<T>(x: Foo<Bar.Baz>) => T', '<T>(x: A<B>, y: C<D>) => T',
  ]],
  // The type arguments of a nested tag are read when they are only names, dots and commas, which TypeScript parses as types; the `>` after them ends the tag.
  ['a `>` in the text: after a nested tag with type arguments', 1382, [
    '<T>(x: Array<Array<T>>) => T', '<T>(x: Promise<Array<T>>) => void', '<T>(x: Array<Record<string, T>>) => T', '<T>(x: Array<Foo.Bar<T>>) => T', '<T>(x: A<B<C<D>>>) => T',
    '<T>(x: Array< Array<T> >) => T',
  ]],
  ['a `}` in the text', 1381, ['<T>(x: "}") => T', '<T>(x: Array<T>, y: "}") => T']],
  ['an expression container that starts with a name and a colon', 1005, [
    '<T>(value: { label: T }) => string', '<T>(v: {a: T; b: U}) => T', '<T>(o: {\n  a: number\n}) => T', '<T>(o: { a: number, b: string }) => T', '<T>(o: { $a: T }) => T',
    '<T>(o: { type: T }) => T',
  ]],
  ['an expression container that starts with a name, a `?` and a colon', 1109, ['<T>(v: { a?: T }) => T', '<T>(v: {a ?: T}) => T', '<T>(v: { a?\n: T }) => T']],
  // Two names side by side are no expression, unless the first can start one (`typeof a`, `new A`, `async a => a`, `function f() {}`) or the second continues it (`a in b`, `a as T`).
  ['an expression container that starts with two names', 1005, [
    '<T>(value: { readonly current: T }) => T', '<T>(v: { readonly a?: T }) => T', '<T>(o: { get a(): T }) => T', '<T>(o: { set a(v: T) }) => T', '<T>(o: { readonly\n  a: T }) => T',
  ]],
  // A bracket and a colon: after a name inside it (`[k: string]`) or after the bracket (`[K in keyof T]:`, `[a]:`).
  ['an expression container that starts with a bracket', 1005, [
    '<T>(m: { [k: string]: T }) => T', '<T>(m: { [k: number]: T }) => T', '<T>(m: { readonly [k: string]: T }) => T', '<T>(m: { [K in keyof T]: T[K] }) => T', '<T>(m: { [a]: T }) => T',
    '<T>(m: { [Symbol.iterator]: T }) => T', '<T>(m: { [k : string]: T }) => T', '<T>(m: { readonly [K in keyof T]: T[K] }) => T', '<T>(m: { readonly [K in keyof T]?: T[K] }) => T',
  ]],
  ['an expression container that starts with a bracket, `?` and a colon', 1109, ['<T>(m: { [K in keyof T]?: T[K] }) => T', '<T>(m: { [a]?: T }) => T']],
  // A name, `(`, and a typed argument, or none: a call whose argument or whose result is followed by a colon, which no expression has. (`async (x: T) => x`, `function (x: T) {}`
  // and `yield (x: T) => x` are not calls: an arrow and a function.)
  ['an expression container that starts with a call and a colon', 1005, [
    '<T>(o: { m(x: T): T }) => T', '<T>(o: { m(): T }) => T', '<T>(o: { m(x): T }) => T', '<T>(o: { m(x: T, y: U): T }) => T', '<T>(o: { new (x: T): T }) => T', '<T>(o: { m (x: T) : T }) => T',
    '<T>(o: { readonly(x: T): T }) => T', '<T>(o: { m(x: T): { a: T } }) => T',
  ]],
  ['an expression container that starts with a call and `?:`', 1109, ['<T>(o: { m(x?: T): T }) => T', '<T>(o: { m(x ?: T): T }) => T', '<T>(o: { new (): T }) => T']],
  ['an expression container that starts with a quoted name and a colon', 1005, [
    "<T>(o: { 'a': T }) => T", '<T>(o: { "a": T }) => T', '<T>(o: { "a" : T }) => T', "<T>(o: { 'a\\'b': T }) => T", '<T>(o: { "a}b": T }) => T', "<T>(o: { 'a': { b: T } }) => T",
  ]],
  ['an expression container that starts with a quoted name, `?` and a colon', 1109, ["<T>(o: { 'a'?: T }) => T", '<T>(o: { "a" ?: T }) => T']],
  // A quoted name is a string, and a string followed by a `(` is a call of it: a method signature with a quoted name fails as one with a name does. The string is read with its escapes
  // (`'a\'b'`, `"a}b"`, `'a(b'`), which a JSX string has none of: the container's end is the `}` that follows it, not one inside it.
  ['an expression container that starts with a quoted name and a call', 1005, [
    "<T>(o: { 'a'(y: T): T }) => T", '<T>(o: { "a"(y: T): T }) => T', "<T>(o: { 'a'(): T }) => T", '<T>(o: { "a"(): T }) => T', "<T>(o: { 'a'(x, y): T }) => T", "<T>(o: { 'a' (y: T) : T }) => T",
    "<T>(o: { 'a'(y: T) }) => T", "<T>(o: { 'a'(y): T }) => T",
    "<T>(o: { 'a\\'b'(y: T): T }) => T", '<T>(o: { "a\\"b"(y: T): T }) => T', "<T>(o: { 'a}b'(y: T): T }) => T", "<T>(o: { 'a(b'(y: T): T }) => T", "<T>(o: { 'a'(y: T): T; 'b'(): T }) => T",
    '<T>(o: { "a\\\\"(y: T): T }) => T',
  ]],
  ['an expression container that starts with a quoted name, a call and `?:`', 1109, ["<T>(o: { 'a'(x?: T): T }) => T", '<T>(o: { "a"(x ?: T): T }) => T']],
  // A number is an expression a colon cannot follow, in every form the scanner reads as one literal.
  ['an expression container that starts with a number and a colon', 1005, ['<T>(o: { 1: T }) => T', '<T>(o: { 1.5: T }) => T', '<T>(o: { 0x1: T }) => T', '<T>(o: { 1e3 : T }) => T', '<T>(o: { .5: T }) => T', '<T>(o: { 1_0: T }) => T']],
  ['an expression container that starts with a number, `?` and a colon', 1109, ['<T>(o: { 1?: T }) => T', '<T>(o: { 1 ?: T }) => T']],
  // A comment is trivia to TypeScript's scanner wherever white space is, so the reading of a container goes past it: the same shapes, with comments before and between their tokens.
  ['an expression container that has a comment before or between the tokens of a name and a colon', 1005, [
    '<T>(o: { /* c */ a: T }) => T', '<T>(o: { a /* c */ : T }) => T', '<T>(o: { a/* c */: T }) => T', '<T>(o: { // c\n a: T }) => T', '<T>(o: { /* } */ a: T }) => T', '<T>(o: { /* c */ readonly a: T }) => T',
    '<T>(o: { readonly /* c */ a: T }) => T', '<T>(m: { [/* c */ k: string]: T }) => T', '<T>(m: { [k /* c */ : string]: T }) => T', '<T>(m: { [a /* c */ ]: T }) => T',
    '<T>(o: { m(/* c */ x: T): T }) => T', '<T>(o: { m(x /* c */): T }) => T', '<T>(o: { 1 /* c */ : T }) => T', '<T>(o: { /* c */ "a": T }) => T',
  ]],
  ['an expression container that has a comment between a name and `?:`', 1109, ['<T>(o: { a /* c */ ?: T }) => T', '<T>(o: { a? /* c */ : T }) => T']],
  // `/` and `>` are two tokens of a self-closing tag, with trivia between them: the tag ends at the `>`, and what follows is the text of the element.
  ['a `>` in the text: after a self-closing tag with trivia between its `/` and its `>`', 1382, [
    '<T>(x: "<b / >") => T', '<T>(x: "<b /\t>") => T', '<T>(x: "<b /\u0085>") => T', '<T>(x: "<b /\u2028>") => T', '<T>(x: "<b / /* c */ >") => T', "<T>(x: '<b x=\"1\" / >') => T",
    '<T>(x: "<A.B / >") => T',
  ]],
  ['a `<` and then a character that cannot start a tag name', 1003, [
    '<T>(x: Array<{ a: T }>) => T', '<T>(x: Array<(y: T) => void>) => T', '<T>(x: Array<[T]>) => T', '<T>(x: Array<"a" | "b">) => T', "<T>(x: Array<'a'>) => T",
    '<T>(x: Array<`a`>) => T', '<T>(x: Array< { a: T }>) => T',
  ]],
  ['a tag name and then a token that is no attribute', 1003, [
    '<T>(m: Record<string, T>) => T[]', '<T>(x: Array<T[]>) => T', '<T>(x: Array<T | U>) => T', '<T>(x: Array<T & U>) => T', '<T>(x: Map<string, Array<T>>) => T',
    '<T>(x: Array<T extends U ? 1 : 2>) => T',
  ]],
];

// What stays a guess: the element reading may compile, or cannot be shown to fail from what a lexical reading of the text knows. It is read as the type
// it almost always is — a page that holds one is complete to the structure gate — and the guess is reported (`generic`), so a call after it is refused, naming the kind.
const ELEMENT_READING_UNSURE = [
  // A container with a character in it that could open a nested construct holding a `}` — an object, a string, a template, a regex, a comment, an escape, an element — and none of the shapes
  // read, is not skipped: it may end elsewhere than at its first `}`.
  '<T>(x: { <U>(y: U): U }) => T', "<T>(x: { 'a'?(y: T): T }) => T", "<T>(x: { 'a'<U>(y: U): T }) => T", '<T>(x: { (y: { a: T }): T }) => T', '<T>(x: { function (y: T) {} }) => T', '<T>(x: { a, `b` }) => T',
  '<T>(x: A<a-b>) => T', '<T>(x: A<a:b>) => T', '<T>(x: A<b /* c */>) => T', '<T>(x: A<b {...c}>) => T', '<T>(x: A<b<{ a: T }>>) => T',
  // The text between the `>` of `<Name>` and the parenthesis is the element's text too: a comment there is text, and a `</` in it is a closing tag.
  '<T> /* </ */ (x: T) => T',
];
// ... and what is no type for certain, whichever way the element reads: a type argument that is two names fails at the second (typeStartFails), so the head is the element.
const TYPE_READING_FAILS = ['<T>(x: A<b c={d}>) => T', '<T>(x: A<b c=<d/>>) => T'];

const ELEMENT_READING_GUESS = { generic: false, ambiguity: 'generic' };
const TYPE_READING_GUESS = { generic: true, ambiguity: 'generic' };

test('"<Name>(…) =>" is a function type for certain wherever its element reading cannot parse, and a read type with a guess where that cannot be shown', () => {
  for (const [reason, , bodies] of ELEMENT_READING_FAILS) for (const body of bodies) assert.deepStrictEqual(opens(body), GENERIC, `${reason}: ${body}`);
  for (const body of ELEMENT_READING_UNSURE) assert.deepStrictEqual(opens(body), TYPE_READING_GUESS, body);
  for (const body of TYPE_READING_FAILS) assert.deepStrictEqual(opens(body), ELEMENT, body);
  // An element that is not followed by an arrow is no function type: a parameter-like text in an element, which compiles. The colon form, and a list too long to scan, are
  // what no rule settles: the element is read, and it is a guess.
  for (const body of ['<W>({() => 1})</W>', '<W>({ a }: X) </W>', '<b>(optional)</b>']) assert.deepStrictEqual(opens(body), ELEMENT, body);
  // A list whose first token is a `<` holds no parameters (TS1003 in every type), so the element is certain even with an arrow after the `)`: in the first the arrow is text in an attribute
  // string, which has no escapes, and TypeScript parses one element with no diagnostic.
  for (const body of ['<Wrapper>(<Child x="\\" y=") =>" />)</Wrapper>', '<W>(<b>x</b>) => 1', '<W>(<>x</>) => 1']) assert.deepStrictEqual(opens(body), ELEMENT, body);
  for (const body of ['<span>(required): Name</span>', '<T>(x: T): T', `<T>(${'x: number, '.repeat(300)}) => T`]) assert.deepStrictEqual(opens(body), ELEMENT_READING_GUESS, body);
  // The head of the type decides first where it can: a comma, a default or a constraint is a generic's, and a type alias head is a type's.
  for (const body of ['<T,>(x: Array<T>) => T', '<T extends X>(x: Array<T>) => T', '<T = string>(x: Array<T>) => T']) assert.deepStrictEqual(opens(body), GENERIC, body);
  assertCertain(['type F = <T>(x: Array<T>) => T;', 'type F = <T>(x: T): T;', 'export type F = <T>(o: { a: T }) => T;', 'declare type F = <T>(x: Map<string, T>) => void;']);
});

// `elementFailsAt(text, from, arrow)` reads the text of an element from `from` — just past the `>` of `<Name>` — the way TypeScript's parser reads the children of an
// element, up to and including the `>` of the `=>` at `arrow`. It answers the offset of the first character TypeScript's parser rejects, or -1 where this reading
// cannot say. `§` marks the offset expected, and a text with no mark is one that is not decided.
test('elementFailsAt: the text of an element is read token by token, and what cannot be told is left undecided', () => {
  const decide = (marked) => {
    const text = marked.replace('§', '');
    return [elementFailsAt(text, 0, text.lastIndexOf('=>')), marked.includes('§') ? marked.indexOf('§') : -1];
  };
  const punctuation = [...'()[]{},|&;?!*+%^~="\'`'];
  const decided = [
    // The text of the children: a `>` or a `}` is an error wherever it stands, the `>` of the arrow being the last place where one can.
    '(x: T) =§> T', '() =§> T', '(a§>b) => T', '(x: "§}") => T', '(a§} b) => T', '(x: ")") =§> T', '(x: T /* §> */) => T',
    // An expression container is read for what no expression has: a name and a colon, and a name, a `?` and a colon.
    '({ label§: T }) => T', '({label§:T}) => T', '({\n  a§: T\n}) => T', '({ $a§: T }) => T', '({ a_1 §: T }) => T', '({ a ?§: T }) => T', '({ a?§: T }) => T', '({ a ?\n§: T }) => T',
    // Two names side by side: the failure is at the second, unless the first can start an expression (`typeof a`, `new A`, `async a => a`) or the second continues one (`a in b`).
    '({ readonly §current: T }) => T', '({ a §b }) => T', '({ a\n§b }) => T', '({ get §a(): T }) => T', '({ as §T }) => T', '({ a §b, c }) => T', '({ x §null }) => T',
    '({ typeof a }) =§> T', '({ void a }) =§> T', '({ delete a }) =§> T', '({ await a }) =§> T', '({ yield a }) =§> T', '({ new A }) =§> T', '({ async a }) =§> T', '({ function f }) =§> T',
    '({ class A }) =§> T', '({ import x }) =§> T', '({ a in b }) =§> T', '({ a instanceof B }) =§> T', '({ a as T }) =§> T', '({ a satisfies T }) =§> T', '({ a\nas T }) =§> T',
    // A bracket: a name and a colon in it, or the bracket and a colon (and a `?` before the colon).
    '({ [k§: string]: T }) => T', '({ [ k §: string]: T }) => T', '({ readonly [k§: string]: T }) => T', '({ [K in keyof T]§: T[K] }) => T', '({ [a]§: T }) => T', '({ [a]?§: T }) => T',
    '({ [K in keyof T]?§: T[K] }) => T', '({ readonly [K in keyof T]§: T[K] }) => T', '({ [a, b]§: T }) => T',
    // A call: a name, a `(`, and a typed argument, or arguments of names, or none, then the colon that no call is followed by.
    '({ m(x§: T): T }) => T', '({ m ( x §: T): T }) => T', '({ m(x?§: T): T }) => T', '({ m()§: T }) => T', '({ m() §: T }) => T', '({ m(x)§: T }) => T', '({ m(x, y)§: T }) => T',
    '({ new (x§: T): T }) => T', '({ new ()§: T }) => T',
    // A quoted name: a string with escapes, which may hold a `}`, and then a colon.
    "({ 'a'§: T }) => T", '({ "a"§: T }) => T', '({ "a" §: T }) => T', "({ 'a\\'b'§: T }) => T", '({ "a}b"§: T }) => T', '({ "a"?§: T }) => T',
    // A container that holds nothing but names, numbers, `.`, `,` and white space is skipped, and the text goes on: the arrow's `>` is the next error.
    '({ a }) =§> T', '({}) =§> T', '({ }) =§> T', '({ a, b }) =§> T', '({ ...a }) =§> T', '({ a.b }) =§> T', '({ 1 }) =§> T', '({\n  a,\n  b\n}) =§> T', '({ a }: P) =§> T', '({ a }{ b }) =§> T',
    // A container that holds nothing that could open a nested construct with a `}` of its own — no brace, quote, back-tick, `/`, backslash or `<` — is skipped whatever it holds, and the text
    // goes on: the arrow's `>` is the next error. (If what it holds is no expression, TypeScript reports that inside it, before.)
    '({ a ? b : c }) =§> T', '({ a ?. b }) =§> T', '({ a?.5 : b }) =§> T', '({ a ?? b }) =§> T', '({ a.b: T }) =§> T', '({ (x: T): T }) =§> T', '({ a = 1 }) =§> T',
    '({ [Symbol.iterator](): T }) =§> T', '({ -readonly [K in keyof T]: T }) =§> T', '({ async (x: T) => x }) =§> T', '({ yield (x: T) => x }) =§> T', '({ async (x: T): T => x }) =§> T',
    '({ a\u00A0b }) =§> T', '({ \u00A0a: T }) =§> T', '({ m?(x: T): T }) =§> T', '({() => 1}) =§> T', '({ x => x }) =§> T', '({ a, b ? c : d }) =§> T',
    // What follows a skipped container is read as the text it is.
    '({ a }§>) => T', '({ a }§}) => T', '({ a }<§() => T', '({ a }<b>x) =§> T',
    // A `<` is followed by a tag name, and nothing else that this reads can follow it: with white space and line breaks between, too.
    ...punctuation.flatMap((c) => [`(a<§${c}) => T`, `(a< §${c}) => T`, `(a<\n§${c}) => T`]),
    // A tag: the name, a member name, and the `>` that ends it, after which the text goes on; a self-closing tag leaves the text as it was, and trivia of every kind may stand between its `/` and its `>`.
    '(<b>x) =§> T', '(<b/>x) =§> T', '(<b />x) =§> T', '(<A.B.C>x) =§> T', '(<_a$1>x) =§> T', '(< b>x) =§> T',
    '(<b / >x) =§> T', '(<b /\n>x) =§> T', '(<b /\r\n>x) =§> T', '(<b /\t>x) =§> T', '(<b /\u2028>x) =§> T', '(<b / /* c */ >x) =§> T', '(<b / // c\n>x) =§> T',
    '(<b x="1" / >x) =§> T', '(<A.B x / >x) =§> T', '(<b / /* > */ >x) =§> T', '(<b / // >\n>x) =§> T',
    // After the `/` of a tag, a token that is no `>` is where TypeScript wants it (TS1005).
    '(<b /§x>y) => T', '(<b / §x>y) => T', '(<b / /* c */ §x>y) => T', '(<b / §/>y) => T', '(<b /§{x}>y) => T',
    // A comment is trivia where a container reads a token: before and after the name, a colon, a bracket, a call.
    '({ /* c */ a§: T }) => T', '({ a /* c */ §: T }) => T', '({ // c\n a§: T }) => T', '({ /* } */ a§: T }) => T', '({ a/* c */§: T }) => T', '({ a /* c */ ?§: T }) => T',
    '({ [/* c */ k§: string]: T }) => T', '({ [k /* c */ §: string]: T }) => T', '({ [a /* c */ ]§: T }) => T', '({ m(/* c */ x§: T): T }) => T', '({ m(x /* c */)§: T }) => T',
    '({ m(/* c */)§: T }) => T', '({ readonly /* c */ §a: T }) => T', '({ /* c */ readonly §a: T }) => T', '({ 1 /* c */ §: T }) => T',
    '({ a /* } */ }) =§> T', '({ a, /* c */ b }) =§> T', '({ /* c */ }) =§> T', '({ a // }\n }) =§> T', '({ ...a /* } */ }) =§> T',
    // A run with nothing that could hide a `}` is skipped whatever it holds, and a comment in it is passed over whole: a `}` in the comment is no end.
    '({ (x: T): T // c\n }) =§> T', '({ (x: T): T /* c */ }) =§> T', '({ (/* } */ x: T): T }) =§> T', '({ a = 1 /* } */ }) =§> T', '({ (y: T) => y // }\n }) =§> T', '({ [Symbol.iterator](): T /* } */ }) =§> T',
    // A `{` where an attribute may start begins a spread, which wants its dots at once, so anything else there is an error at that token; a `<` after an attribute or after a closed list of
    // type arguments is no attribute name.
    '(<b {§a}>y) => T', '(<b { §a }>y) => T', '(<b {§}>y) => T', '(<b x="1" {§a}>y) => T', '(<b\n{\n§a}>y) => T', '(<b x §<T>>y) => T', '(<b<T> §<U>>y) => T', '(<b x="1" §<T>>y) => T',
    // A number and a colon, as a name and a colon, in every form the scanner reads as one literal.
    '({ 1§: T }) => T', '({ 1.5§: T }) => T', '({ 0x1§: T }) => T', '({ 1e3 §: T }) => T', '({ .5§: T }) => T', '({ 1?§: T }) => T', '({ 1_0§: T }) => T', '({ 1 ?§: T }) => T',
    // Attributes: names, a string with no escapes (a backslash is text, a `>` or a `}` in it is text), the `=` with white space BEFORE it.
    '(<b x>y) =§> T', '(<b x y z>y) =§> T', '(<b x-y>y) =§> T', '(<b x="1">y) =§> T', "(<b x='1'>y) =§> T", '(<b x ="1">y) =§> T', '(<b x="\\">y) =§> T', '(<b x="a>b">y) =§> T',
    '(<b x="}">y) =§> T', '(<b x="1"y="2">y) =§> T', '(<b x="a\nb">y) =§> T', '(<b\nx\n="1"\n>y) =§> T',
    // A value that is no string, container or element: TypeScript expects `{` or a JSX element there. `=>` and `==` are tokens of their own, so there is no value at all.
    '(<b x=§1>y) => T', '(<b x=§a>y) => T', '(<b x= §-1>y) => T', '(<b x=§`a`>y) => T', '(<b x§=>y) => T', '(<b x§==1>y) => T', '(<b x=§1 =>',
    // What cannot start an attribute, after the name and after an attribute.
    ...punctuation.filter((c) => c !== '{').flatMap((c) => [`(<b §${c}>y) => T`, `(<b x §${c}>y) => T`, `(<b x="1" §${c}>y) => T`]),
    // The type arguments of a tag, read when they are only names, dots and commas.
    '(<b<T>>x) =§> T', '(<b<T, U>>x) =§> T', '(<b<A.B<C>>>x) =§> T', '(<b <T> x>x) =§> T', '(<b<T> x="1">x) =§> T', '(<b<T>§,>x) => T', '(<b<\nT\n>>x) =§> T',
  ];
  for (const marked of decided) {
    const [got, expected] = decide(marked);
    assert.strictEqual(got, expected, JSON.stringify(marked));
  }
  const undecided = [
    // A container that holds a character that could open a nested construct with a `}` of its own — a comment, a `<` that starts an element or type parameters, a quote, a brace — and none of
    // the shapes read: it may end elsewhere than at its first `}`.
    '({ <U>(x: U): U }) => T', '({ function (x: T) {} }) => T',     '({ a, \'b\' }) => T', '({ (x: { a: T }): T }) => T', '({ a, `b` }) => T',
    // A backslash begins an identifier escape (`a\u0062` is `ab`), which this reading does not decode: a container that holds one is not skipped.
    '({ a\\u0062 }) => T', '({ \\u0061: T }) => T',
    // A comment that runs past the text: its end is not known, and nothing after it is.
    '({ a /* c }) => T', '({ a // c }) => T', '({ /* c }) => T',
    // A closing tag, a fragment, a comment, and what TypeScript reads as something other than a tag name or this does not read: `.`, `:`, `-`, a digit, `@`, `#`, an escape, a letter
    // beyond ASCII, a second `<`.
    '(</b>) => T', '(< /b>) => T', '(<>x</>) => T', '(< >) => T', '(a</* c */b>) => T', '(a<.b) => T', '(a<:b) => T', '(a<-b) => T', '(a<1) => T', '(a<@b) => T', '(a<#b) => T', '(a<\\u0062>) => T',
    '(a<é>) => T', '(a<<b) => T',
    // A name that continues with `-` or `:`, or a member name cut short.
    '(<a-b>x) => T', '(<a:b>x) => T', '(<A.>x) => T', '(<A.-b>x) => T',
    // In a tag: a self-closing tag with something else after the slash, a spread, a comment, an attribute value that is a container or an element, an unterminated
    // string, a comment before a value, a namespaced or a member attribute name, a name beyond ASCII.
    '(<b {...p}>y) => T', '(<b { ...p }>y) => T', '(<b {/* c */ a}>y) => T', '(<b {\u00A0a}>y) => T', '(<b {.a}>y) => T', '(<b /* c */ x>y) => T', '(<b // c\n x>y) => T',
    '(<b x={1}>y) => T', '(<b x=<c/>>y) => T', '(<b x="unterminated>y) => T',
    '(<b x= /* c */ "1">y) => T', '(<b x:y="1">z) => T', '(<b x.y>z) => T', '(<b é>z) => T',
    // A string that does not follow the `=` at once is an ordinary JavaScript string to TypeScript, with escapes, and ends where JSX's would not: `x = "a\"` goes on.
    '(<b x = "1">y) => T', "(<b x = '1'>y) => T", '(<b\nx\n=\n"1"\n>y) => T', '(<b x= "1">y) => T', '(<b x = "a\\">y) => T',
    // Type arguments that are not only names, dots and commas, or are not closed. (A `<` after an attribute or after a closed list is no attribute name, and is decided.)
    '(<b<{ a: T }>>y) => T', '(<b<T[]>>y) => T', '(<b<"a">>y) => T', '(<b<T) => T', '(<b<A . B>>y) => T', '(<b<A<B><C>>>y) => T', '(<b<A.>>y) => T',
    // The arrow itself inside a tag or an attribute string: the `>` is not text there, and nothing can be said.
    '(<b x=") =>" />)', '(<b =>', "(<b x=') =>' />)", '(<b x y =>',
  ];
  for (const text of undecided) assert.strictEqual(elementFailsAt(text, 0, text.lastIndexOf('=>')), -1, JSON.stringify(text));
});

// ─── White space beyond ASCII where the reading looks at a character ─────────────────────────────────────────────────────────────────────────────────────────────
//
// TypeScript's scanner skips trivia between the tokens of a tag — not only ASCII white space but the no-break space, U+0085, U+2028, the zero-width space, the byte order mark and
// every other character `isWhiteSpaceSingleLine` and `isLineBreak` name — where the TEXT of an element has none: a character there is text. The reading knows ASCII white space
// only, so a character beyond ASCII where a token could start or end is one it cannot tell from trivia (or from a letter that continues a name, as `é` does): it says nothing, -1.
// Each test puts such characters at one kind of place at which the reading looks at a character.
const TRIVIA_ASCII = ['\t', '\n', '\v', '\f', '\r', ' '];
const TRIVIA_BEYOND_ASCII = ['\u0085', '\u00A0', '\u1680', ...Array.from({ length: 12 }, (_, i) => String.fromCharCode(0x2000 + i)), '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF'];
const BEYOND_ASCII = [...TRIVIA_BEYOND_ASCII, '\u00E9'];
const elementFails = (text) => elementFailsAt(text, 0, text.lastIndexOf('=>'));
const visible = (text) => text.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const failsAtMark = (marked) => [elementFails(marked.replace('§', '')), marked.indexOf('§')];

test('elementFailsAt, the text of an element: a character beyond ASCII is text, nothing in it is skipped, so the ">" or "}" after it is still the error', () => {
  for (const c of BEYOND_ASCII) {
    for (const marked of [`(a${c}b) =§> T`, `(${c}§>) => T`, `(${c}§}) => T`, `(${c}${c}x: T${c}) =§> T`, `(x: "${c}§}") => T`]) {
      const [got, want] = failsAtMark(marked);
      assert.strictEqual(got, want, visible(marked));
    }
  }
});

test('elementFailsAt, after a "<": a character beyond ASCII is not read, as TypeScript skips trivia there and it may hide a tag name; ASCII white space is', () => {
  for (const marked of ['(a< b>) =§> T', '(a<\tb>) =§> T', '(a<\nb>) =§> T']) {
    const [got, want] = failsAtMark(marked);
    assert.strictEqual(got, want, visible(marked));
  }
  for (const c of BEYOND_ASCII) {
    for (const text of [`(a<${c}b>) => T`, `(a< ${c}b>) => T`, `(a<\n${c}b>) => T`, `(a<${c}) => T`, `(a<${c}>) => T`, `(a<${c}${c}b>) => T`]) assert.strictEqual(elementFails(text), -1, visible(text));
  }
});

test('elementFailsAt, an expression container: a name and a colon are read with ASCII white space only; a character beyond ASCII leaves nothing that can hide a "}", so the container is skipped', () => {
  for (const marked of ['({ a§: T }) => T', '({\ta §: T}) => T', '({ a ?§: T }) => T', '({ a ? §: T }) => T', '({\na\n?\n§: T}) => T']) {
    const [got, want] = failsAtMark(marked);
    assert.strictEqual(got, want, visible(marked));
  }
  // TypeScript skips trivia beyond ASCII between the tokens of a container, so the first-name rules do not read a name, a `?` or a colon with one beside it. What such a container cannot be is a
  // string, a template, a regex, a comment, an object or an element — nothing that holds a `}` of its own — so it ends at its first `}` whatever it holds, and the expression parser either reads
  // it or reports an error inside it, before the arrow: the arrow's `>` is where the text goes on to fail.
  for (const c of BEYOND_ASCII) {
    for (const text of [`({${c}a: T}) => T`, `({ ${c}a: T}) => T`, `({a${c}: T}) => T`, `({a ${c}: T}) => T`, `({a${c}?: T}) => T`, `({a?${c}: T}) => T`, `({a ?${c}: T}) => T`, `({a ? ${c}: T}) => T`]) {
      assert.strictEqual(elementFails(text), text.lastIndexOf('=>') + 1, visible(text));
    }
  }
});

test('elementFailsAt, a tag: a character beyond ASCII after the name, between attributes or before an "=" is not read, and after a "/" it is trivia like any other; ASCII white space is read', () => {
  for (const marked of ['(<b >x) =§> T', '(<b x="1"\ty="2">z) =§> T', '(<b x\t="1">y) =§> T', '(<b x \n§=>y) => T', '(<b />x) =§> T']) {
    const [got, want] = failsAtMark(marked);
    assert.strictEqual(got, want, visible(marked));
  }
  for (const c of BEYOND_ASCII) {
    for (const text of [
      // After the name.
      `(<b${c}>y) => T`, `(<b${c}x>y) => T`, `(<b${c}/>y) => T`, `(<b ${c}>y) => T`,
      // Between attributes, and after an attribute with no value.
      `(<b x="1"${c}y="2">z) => T`, `(<b x${c}y>z) => T`, `(<b x="1" ${c}y>z) => T`, `(<b x${c}>z) => T`,
      // Between an attribute's name and its `=`, where an ASCII space is skipped: `x` and the character beyond ASCII and `=>` is not an attribute with no value.
      `(<b x${c}="1">y) => T`, `(<b x ${c}="1">y) => T`, `(<b x${c}=>y) => T`, `(<b x${c}==1>y) => T`, `(<b x${c}={1}>y) => T`,
    ]) assert.strictEqual(elementFails(text), -1, visible(text));
  }
  // After a `/`, the `>` of a self-closing tag follows past trivia of every kind, beyond ASCII too (the scanner reads the `/` and the `>` as two tokens, parseExpected(SlashToken) and then
  // parseExpected(GreaterThanToken)): the tag ends there, and the arrow's `>` is the next error. A character that is no trivia is a token where the `>` should be (TS1005).
  for (const c of TRIVIA_BEYOND_ASCII) {
    for (const text of [`(<b /${c}>y) => T`, `(<b / ${c}>y) => T`, `(<b x="1" /${c}>y) => T`, `(<b /${c}${c}>y) => T`, `(<b /${c}/* c */${c}>y) => T`]) assert.strictEqual(elementFails(text), text.lastIndexOf('=>') + 1, visible(text));
  }
  for (const marked of ['(<b /§é>y) => T', '(<b / §é>y) => T', '(<b x="1" /§é>y) => T', '(<b /\u00A0§é>y) => T']) {
    const [got, want] = failsAtMark(marked);
    assert.strictEqual(got, want, visible(marked));
  }
});

// The attribute value is the place where a reading is most tempted to say more than it knows. TypeScript reads a JSX string only when its quote is the very next character after the `=`
// (scanJsxAttributeValue looks at that position and skips nothing); in any other case it calls scan(), which skips ALL trivia and then reads an ordinary token. So `x=` and a
// no-break space and `"a"` is an attribute with a value, and a reading that takes the character for a value that is no value calls a compiling element unparseable.
test('elementFailsAt, where an attribute value starts: a character beyond ASCII right after the "=" or after ASCII white space is not read, for TypeScript skips trivia there', () => {
  for (const c of BEYOND_ASCII) {
    for (const text of [
      `(<b x=${c}"1">y) => T`, `(<b x=${c}'1'>y) => T`, `(<b x=${c}{1}>y) => T`, `(<b x=${c}<c/>>y) => T`, `(<b x=${c}1>y) => T`, `(<b x=${c}y>y) => T`, `(<b x=${c}>y) => T`,
      `(<b x= ${c}{1}>y) => T`, `(<b x=\n${c}{1}>y) => T`, `(<b x=\t ${c}"1">y) => T`, `(<b x =${c}"1">y) => T`,
      // The element this decided wrongly: the second attribute's string has no escapes, so the `)` and the arrow in it are inside it and the element compiles.
      `(<C x=${c}"a" /><D p="\\" q=") =>" />)`, `(<C x= ${c}{1} /><D p="\\" q=") =>" />)`,
    ]) assert.strictEqual(elementFails(text), -1, visible(text));
  }
  // Every UTF-16 code unit beyond ASCII, there: undecided, whatever it is.
  const decided = [];
  for (let unit = 0x80; unit <= 0xffff; unit += 1) {
    const c = String.fromCharCode(unit);
    if (elementFails(`(<b x=${c}"1">y) => T`) !== -1 || elementFails(`(<b x= ${c}{1}>y) => T`) !== -1) decided.push(unit.toString(16));
  }
  assert.deepStrictEqual(decided, []);
  // ASCII there is decided: what TypeScript's scanner returns as a token other than a string, a `{` or a `<` is no value (TS1145), and the error is at that character.
  // (A quote and a `{` or `<` are values, `/` may begin a comment, and `=` and `>` after the name make a token of their own — each of those is read elsewhere or not at all.)
  for (const c of ['1', 'a', '_', '$', '-', '.', ':', ';', ',', '(', ')', '[', ']', '!', '?', '@', '#', '\\', '`', '|', '&', '*', '+', '%', '^', '~', '\u0000', '\u0001', '\u001f', '\u007f']) {
    const [got, want] = failsAtMark(`(<b x=§${c}y>z) => T`);
    assert.strictEqual(got, want, visible(c));
  }
  for (const c of ['"', "'", '{', '<', '/']) assert.strictEqual(elementFails(`(<b x=${c}y>z) => T`), -1, visible(c));
});

test('elementFailsAt, the type arguments of a tag: a character beyond ASCII where a name starts or ends, after a comma or after a closed list is not read; ASCII white space is', () => {
  for (const marked of ['(<b< T >>x) =§> T', '(<b<\tT,\nU>>x) =§> T', '(<b<A.B , C<D>>>x) =§> T']) {
    const [got, want] = failsAtMark(marked);
    assert.strictEqual(got, want, visible(marked));
  }
  for (const c of BEYOND_ASCII) {
    for (const text of [`(<b<${c}T>>x) => T`, `(<b<T${c}>>x) => T`, `(<b<T${c},U>>x) => T`, `(<b<T,${c}U>>x) => T`, `(<b<T>${c}>x) => T`, `(<b<A.${c}B>>x) => T`, `(<b<A${c}.B>>x) => T`, `(<b<T<${c}U>>>x) => T`]) {
      assert.strictEqual(elementFails(text), -1, visible(text));
    }
  }
});

// The claims above, against TypeScript: the characters it skips as trivia are the ones the tests use; each of them stands where an attribute value starts in an element that
// compiles, and the reading says nothing of it; and the ASCII characters at that place that the reading decides are errors TypeScript reports there.
test('TypeScript: its trivia beyond ASCII is the set the tests above use; each of them can start an attribute value that compiles, and the ASCII characters read as no value are errors', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const skipped = [];
  for (let unit = 0x80; unit <= 0xffff; unit += 1) if (ts.isWhiteSpaceSingleLine(unit) || ts.isLineBreak(unit)) skipped.push(String.fromCharCode(unit));
  assert.deepStrictEqual(skipped, TRIVIA_BEYOND_ASCII, 'a character TypeScript skips that the tests do not use');
  assert.deepStrictEqual(TRIVIA_ASCII.filter((c) => !(ts.isWhiteSpaceSingleLine(c.charCodeAt(0)) || ts.isLineBreak(c.charCodeAt(0)))), []);
  for (let unit = 0; unit < 0x80; unit += 1) {
    assert.strictEqual(ts.isWhiteSpaceSingleLine(unit) || ts.isLineBreak(unit), TRIVIA_ASCII.includes(String.fromCharCode(unit)), `U+${unit.toString(16)}`);
  }
  for (const c of [...TRIVIA_ASCII, ...TRIVIA_BEYOND_ASCII]) {
    for (const inner of [`<C x=${c}"a" />`, `<C x=${c}'a' />`, `<C x=${c}{1} />`, `<C x= ${c}{1} />`, `<C x${c}="a" />`]) {
      const text = `(${inner}<D p="\\" q=") =>" />)`;
      assertTsParses(ts, `const e = <W>${text}</W>;`, `TypeScript parses ${visible(text)}`);
      assert.strictEqual(elementFails(text), -1, `and the reading says nothing of ${visible(text)}`);
    }
  }
  const asciiTexts = [];
  for (let unit = 0; unit < 0x80; unit += 1) {
    const c = String.fromCharCode(unit);
    if (!TRIVIA_ASCII.includes(c) && !'"\'{</'.includes(c)) asciiTexts.push(`(<b x=${c}y>z) => T`);
  }
  const stats = judgeDirect(ts, (text, arrow) => elementFailsAt(text, 0, arrow), asciiTexts);
  assert.deepStrictEqual([stats.unsound, stats.unjustified], [[], []], 'a character read as no value that TypeScript reads as one, or reports an error for only later');
  assert.ok(stats.invalid >= 115, `${stats.invalid} ASCII characters were read as no value`);
});

// The rule that tells a generic arrow's type parameters from an element reads the tokens after a `<` the way TypeScript's scanner does, so it skips the trivia TypeScript skips
// between them. White space by JavaScript's definition (`\s`) is all of it but two characters: the next-line character (U+0085) and the zero-width space (U+200B), which TypeScript
// skips and `\s` does not match. A reader that used `\s` took the first for a token, `<T extends` and U+0085 and `>` for a constraint, and read an element as a generic arrow —
// and the regex after the element as code.
test('the TSX rule and the generic function type read past every character TypeScript skips between tokens, U+0085 and U+200B among them', () => {
  for (const c of [...TRIVIA_ASCII, ...TRIVIA_BEYOND_ASCII]) {
    for (const code of [
      `<T${c}extends${c}X>(x: T) => x`, `<T${c},>(x: T) => x`, `<${c}T,>(x: T) => x`, `<const${c}T,>(x: T) => x`, `<T${c}= string>(x: T) => x`, `<T${c}${c}extends${c}${c}X>(x: T) => x`,
    ]) assert.deepStrictEqual(opens(code), GENERIC, visible(code));
    for (const code of [`<T extends${c}>text</T>`, `<T${c}extends${c}>text</T>`, `<T${c}x>text</T>`, `<${c}T>text</T>`]) assert.deepStrictEqual(opens(code), ELEMENT, visible(code));
    // `extends` and a `/` is the guess whatever is between them where the regex closes on its line, and an element where it does not (the test of the rule above says why).
    assert.deepStrictEqual(opens(`<T extends${c}/>`), ELEMENT, visible(`<T extends${c}/>`));
    assert.deepStrictEqual(opens(`<T extends${c}/x/>(a: T) => T`), { generic: false, ambiguity: 'generic' }, visible(`<T extends${c}/x/>(a: T) => T`));
    // A generic function type has trivia between its `>`, its parameter list and its arrow: the list is found, and the type is certain.
    for (const code of [`<T>${c}(x: T) => T`, `<T>(x: T)${c}=> T`, `<T>${c}(x: T)${c}=> T`]) assert.deepStrictEqual(opens(code), GENERIC, visible(code));
  }
});

test('TypeScript: the rule skips exactly the characters its scanner skips between tokens, over every UTF-16 code unit', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const wrong = [];
  for (let unit = 0x80; unit <= 0xffff; unit += 1) {
    const c = String.fromCharCode(unit);
    const skipped = ts.isWhiteSpaceSingleLine(unit) || ts.isLineBreak(unit);
    // After the `>` of `<T>` no name can take the character in: it is skipped, or it is the token that is no parameter list. Every code unit is asked here, the characters that
    // can continue a name (U+200C, U+200D, a combining mark) too, for those are not trivia and must not be read as it.
    if (opens(`<T>${c}(x: T) => T`).generic !== skipped) wrong.push(`U+${unit.toString(16)} before a parameter list`);
    // A character that continues a name belongs to the first name, whatever the Unicode tables of the engine and of the TypeScript package say of it: not the question here.
    if (ts.isIdentifierPart(unit, ts.ScriptTarget.Latest) || /^\p{ID_Continue}$/u.test(c)) continue;
    // `<T` and the character and `,>`: type parameters when the character is skipped and the comma is the next token, and an element when it is a token of its own.
    if (opens(`<T${c},>(x: T) => x`).generic !== skipped) wrong.push(`U+${unit.toString(16)} between T and a comma`);
  }
  assert.deepStrictEqual(wrong, []);
});

// ─── The white space of the whole file is TypeScript's ───────────────────────────────────────────────────────────────────────────────────────
//
// One helper decides what white space is — isTrivia — and every scan of the lexer and the resolver uses it, backward and forward, in a test of a character and in a regular expression.
// JavaScript's `\s` (and `trim`) lacks U+0085 and U+200B, which TypeScript skips between tokens: `if` U+0085 `(true) /navigateTo({…})/;` is an `if` whose statement is a regex, and a
// lexer that did not know the character read no `if`, a division, and a call.
const TYPESCRIPT_WHITE_SPACE = [...TRIVIA_ASCII, ...TRIVIA_BEYOND_ASCII];
test('isTrivia is exactly the characters TypeScript skips between tokens — JavaScript\'s white space but for two, U+0085 and U+200B, which it adds — and trimTrivia trims by it', () => {
  const javascript = [];
  const typescript = [];
  for (let unit = 0; unit <= 0xffff; unit += 1) {
    const c = String.fromCharCode(unit);
    if (/\s/.test(c)) javascript.push(c);
    if (isTrivia(c)) typescript.push(c);
    assert.strictEqual(isTrivia(c), TYPESCRIPT_WHITE_SPACE.includes(c), `U+${unit.toString(16)}`);
    assert.strictEqual(isSingleLineTrivia(c), TYPESCRIPT_WHITE_SPACE.includes(c) && !'\n\r\u2028\u2029'.includes(c), `single line, U+${unit.toString(16)}`);
  }
  assert.deepStrictEqual(typescript.filter((c) => !javascript.includes(c)), ['\u0085', '\u200b'], 'TypeScript skips two characters `\\s` lacks');
  assert.deepStrictEqual(javascript.filter((c) => !typescript.includes(c)), [], 'and every character `\\s` has');
  for (const value of [undefined, null, '', 'ab', 12]) assert.strictEqual(isTrivia(value), false, `not a character: ${String(value)}`);
  assert.strictEqual(trimTrivia('\u0085\u200b \t a b \u2028\ufeff'), 'a b');
  assert.strictEqual(trimTrivia('\u0085\u200b'), '');
  assert.strictEqual(trimTrivia(' a\u200bb '), 'a\u200bb');
  assert.ok(new RegExp(`^${WS}+$`).test(TYPESCRIPT_WHITE_SPACE.join('')), 'WS is the same set as a regular expression');
  assert.ok(new RegExp(`^[${TRIVIA_CLASS}]+$`).test(TYPESCRIPT_WHITE_SPACE.join('')), 'and TRIVIA_CLASS is its class');
});

test('TypeScript: isTrivia agrees with its scanner over every UTF-16 code unit', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const wrong = [];
  for (let unit = 0; unit <= 0xffff; unit += 1) {
    const c = String.fromCharCode(unit);
    if (isTrivia(c) !== (ts.isWhiteSpaceSingleLine(unit) || ts.isLineBreak(unit))) wrong.push(`U+${unit.toString(16)}`);
    if (isSingleLineTrivia(c) !== ts.isWhiteSpaceSingleLine(unit)) wrong.push(`single line, U+${unit.toString(16)}`);
  }
  assert.deepStrictEqual(wrong, []);
});

// Every place the lexer asks whether a character is white space, with the two characters that differ: a head's `(`, the `/` or `<` after a token, the word before a `(`, the cast that ends before
// a `/`, the `.` before a property named like a keyword, `as` and `satisfies` before a type, and a `type Name =`. Each is read through U+0085 and U+200B as through a space.
test('every scan of the lexer reads U+0085 and the zero-width space as white space: a head, a `/` or `<` after a token, a word, a property, a cast', () => {
  for (const c of ['\u0085', '\u200b', '\u00a0', '\ufeff', '\u3000']) {
    // A statement head: `if`, `while`, `for`, `with` and `for await`, before the `(` and between the `)` and the regex, which is read for certain — the regex is data.
    for (const head of ['if', 'while', 'with']) {
      const code = `${head}${c}(x)${c}/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.test(s);\n`;
      assert.deepStrictEqual(ambiguities(code), [], visible(code));
      assert.ok(!maskOf(code).includes('navigateTo'), `${head}: the regex is data: ${visible(code)}`);
    }
    for (const code of [
      `for${c}(;;)${c}/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.test(s);\n`, `async function f() { for${c}await${c}(y of x)${c}/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.test(s); }\n`,
    ]) {
      assert.deepStrictEqual(ambiguities(code), [], visible(code));
      assert.ok(!maskOf(code).includes('navigateTo'), `the regex is data: ${visible(code)}`);
    }
    // A keyword before a `/` or a `<`: an expression starts. A name before one: it divides or compares.
    for (const word of ['return', 'typeof', 'throw', 'delete', 'void', 'in']) {
      const code = `function f(x) { ${word}${c}/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.test(s); }\n`;
      assert.ok(!maskOf(code).includes('navigateTo'), `${word}: the regex is data: ${visible(code)}`);
    }
    // `of` is the keyword, and a guess, in a `for` head, and a name outside every one: it divides there, for certain.
    const forOf = `for${c}(const${c}y${c}of${c}/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/.exec(s)) {}\n`;
    assert.ok(!maskOf(forOf).includes('navigateTo'), `of: the regex is data: ${visible(forOf)}`);
    assertCertain([`function f(x) { const k = of${c}/ 2 / 3; }`, `f${c}(${c}of${c}/ 2 / 3);`]);
    assertAmbiguous('keyword', [[`for${c}(;${c}of${c}/ 2 / 3;) {}`, '/ 2 / 3'], [`a${c}.${c}for${c}(${c}of${c}/ 2 / 3);`, '/ 2 / 3']]);
    // A property named like a keyword is no keyword, with the `.` and the word apart: `obj.${c}return / 2 / 3` divides, with no regex.
    assertCertain([`const k = obj.${c}return / 2 / 3;`, `const k = obj${c}.${c}new / 2 / 3;`, `const k = obj?.${c}delete / 2 / 3;`, `const k = a${c}+${c}b / 2 / 3;`]);
    // `type`, `export` and `declare` before a type alias head, and a name with the white space between them.
    assertCertain([`type${c}Fn${c}=${c}<T>(x: T) => T;`, `export${c}type${c}Fn = <T>(x: T) => T;`, `declare${c}type Fn = <T>(x: T) => T;`]);
    // A cast that ends before a `/`: a division, with the type name and the `as` apart by white space — certain, so a scan that did not take `c` for white space would leave the guess.
    assert.deepStrictEqual(ambiguities(`const half = total${c}as${c}Alias<number>${c}/ 2; const re = /x/;`), [], 'a cast: a division, certain');
    assert.deepStrictEqual(ambiguities(`const half = total${c}satisfies${c}A.B<number>${c}< 2; const re = /x/;`), [], 'a cast: a comparison, certain');
  }
  // An unknown character beyond ASCII where a keyword's `(` should stand is no head and no certainty: a guess. (A letter, a mark or a digit beyond ASCII ends a name: certain.)
  assert.deepStrictEqual(ambiguities('const k = f\u2060(a) / 2 / 3;').map(([, kind]) => kind), ['identifier'], 'a character that is no letter and no white space before a "("');
  assertCertain(['const k = café(a) / 2 / 3;', 'const k = f(a)(b) / 2 / 3;', 'const k = a[0](b) / 2 / 3;', 'const k = (a)(b) / 2 / 3;']);
});

// The lexer's own source, and the resolver's, hold no `\s` or `trim(` in code: a test of white space is isTrivia, a regular expression's is WS (source-literals.js), a trim is trimTrivia. A
// new one fails here, so it cannot arrive with the characters TypeScript skips and JavaScript does not. The comments are the lexer's (a `\s` in a comment says why it is not used); the
// allowlist names each use that is no white space test, with the reason, and a stale entry fails too.
const commentRangesOf = (source) => commentRanges(source);
// Each file by its path from the plugin folder; the messages and the allowlist name it by its file name.
const WHITE_SPACE_FILES = ['engine/features/pages/source-literals.js', 'engine/features/pages/pageref-resolver.js', 'engine/features/pages/page-structure.js'];
const WHITE_SPACE_ALLOWED = [
  { file: 'pageref-resolver.js', text: '[\\s\\S]', reason: 'the complement idiom: any character at all, a string\'s escape or line continuation — no white space is tested' },
];
test('no code of the lexer, the resolver or the structure gate tests white space with `\\s` or `trim(`: it is isTrivia, WS and trimTrivia, and each exception is named', () => {
  const found = [];
  const used = new Set();
  for (const rel of WHITE_SPACE_FILES) {
    const file = path.basename(rel);
    const source = fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
    const code = source.split('');
    for (const { start, end } of commentRangesOf(source)) for (let k = start; k < end; k += 1) if (!'\n\r\u2028\u2029'.includes(code[k])) code[k] = ' ';
    let text = code.join('');
    for (const allowed of WHITE_SPACE_ALLOWED.filter((entry) => entry.file === file)) {
      if (text.includes(allowed.text)) used.add(`${allowed.file} ${allowed.text}`);
      text = text.split(allowed.text).join(' '.repeat(allowed.text.length));
    }
    for (const match of text.matchAll(/\\[sS]|\.(?:trim|trimStart|trimEnd|trimLeft|trimRight)\(/g)) found.push(`${file}:${text.slice(0, match.index).split('\n').length}: ${match[0]}`);
  }
  assert.deepStrictEqual(found, [], 'JavaScript\'s white space where TypeScript\'s is meant');
  assert.deepStrictEqual(WHITE_SPACE_ALLOWED.filter((entry) => !used.has(`${entry.file} ${entry.text}`)), [], 'an allowlist entry that matches nothing');
});

// The scan above trusts the lexer's idea of where comments are. Where TypeScript is available, its parser's is the same: the comments that lead a token of the file, found through the tree
// (a bare scanner cannot tell a regular expression from a division).
test('TypeScript: the comments the lexer finds in its own source and the resolver\'s are the ones its parser finds', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  for (const rel of WHITE_SPACE_FILES) {
    const file = path.basename(rel);
    const source = fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const theirs = new Map();
    const visit = (node) => {
      if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
      const children = node.getChildren(tree);
      if (children.length === 0) {
        // The comments before a token that start a line, and those after one on its own line.
        for (const range of [...(ts.getLeadingCommentRanges(source, node.getFullStart()) || []), ...(ts.getTrailingCommentRanges(source, node.getEnd()) || [])]) theirs.set(range.pos, range.end);
      } else children.forEach(visit);
    };
    visit(tree);
    const ours = commentRangesOf(source).map(({ start, end }) => [start, end]);
    assert.deepStrictEqual(ours, [...theirs].sort((a, b) => a[0] - b[0]), `${file}: the comments`);
    assert.ok(ours.length > 10, `${file}: ${ours.length} comments`);
  }
});
test('TypeScript: the element reading of a "<Name>(…) =>" that is a type fails to parse, for the reason the rule gives; the types are valid; the unsure shapes can compile', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const diagnostics = (code) => ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX).parseDiagnostics;
  const asElement = (body) => `const e = ${body}</${body.match(/^<(\w+)>/)[1]}>;`;
  for (const [reason, code, bodies] of ELEMENT_READING_FAILS) {
    for (const body of bodies) {
      assert.ok(diagnostics(asElement(body)).some((d) => d.code === code), `${reason}, TS${code}: ${body}`);
      assertTsParses(ts, `export {};\nlet v: ${body};`, `a valid type: ${body}`);
    }
  }
  // These compile as JSX, so no rule may call them a type; the first is the page that read an arrow in an attribute string as a function type's.
  for (const code of [
    'const e = <Wrapper>(<Child x="\\" y=") =>" />)</Wrapper>;', 'const e = <W>({() => 1})</W>;', 'const e = <W>({ a }: X) </W>;', 'const e = <span>(required): Name</span>;',
    "const e = <Wrapper>(<Child x='\\' y=') =>' />)</Wrapper>;",
  ]) assertTsParses(ts, code, `an element: ${code}`);
  // The seven declarations a rule that asked only for a `<` or `{` before the arrow refused as truncated: each is a valid type, and an element that holds it is not.
  for (const [name, declaration] of FUNCTION_TYPE_DECLARATIONS) assertTsParses(ts, `import * as React from "react";\n${declaration}`, name);
  // TypeScript scans an attribute string by JSX's rules — no escapes — only when its quote comes right after the `=` (scanJsxAttributeValue looks at the character at that
  // position, with no white space skipped); after white space it is an ordinary JavaScript string, with escapes. So `x="a\"` ends at its second quote and the arrow after it
  // is text (TS1382), and `x = "a\"` goes on past the backslash-quote and is unterminated (TS1002): the reading leaves the second undecided.
  const text = (attribute) => `const e = <T>(<b ${attribute}/> ) => T</T>;`;
  assert.ok(diagnostics(text('x="a\\"')).some((d) => d.code === 1382), 'x="a\\" is a JSX string that ends at the second quote');
  assert.ok(!diagnostics(text('x = "a\\"')).some((d) => d.code === 1382) && diagnostics(text('x = "a\\"')).some((d) => d.code === 1002), 'x = "a\\" is a JavaScript string that goes on');
});

// Generic function types whose parameter lists hold type arguments, object types or a comma between type arguments are types, and code: a page that holds one is complete to
// the structure gate, no guess is named, and a call after it is a call.
test('a generic function type with type arguments, an object type or a comma in its parameter list is code: the page is complete and a call after it is read', () => {
  for (const [name, declaration] of FUNCTION_TYPE_DECLARATIONS) {
    const code = `import * as React from "react";\n${declaration}\nexport default function Page() {\n  navigateTo({pageType:"generative", pageId:"PAGEREF_detail"});\n  return null;\n}\n`;
    assert.deepStrictEqual(ambiguities(code), [], name);
    assert.ok(maskOf(code).includes('navigateTo'), `${name}: the call after it is code`);
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], name);
    assert.deepStrictEqual(pageStructureProblems(code), [], `${name}: the page is complete`);
  }
  for (const [, , bodies] of ELEMENT_READING_FAILS) {
    for (const body of bodies) assertCertain([`const a: ${body} = f;`, `interface P { m: ${body}; }`, `function g(cb: ${body}) {}`]);
  }
  // What is not provably a type is read as one and reported at the `<`, and the call after it is not trusted: the guess is named, and the page is complete.
  for (const body of ELEMENT_READING_UNSURE) {
    const code = `const a: ${body} = f;\nnavigateTo({pageType:"generative", pageId:"PAGEREF_detail"});\n`;
    assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<'), 'generic'], body);
  }
});

// The page that read an arrow in an attribute string as a function type's: TypeScript reads one element with no diagnostic, and the regex after it is a regex. The parameter list's first token
// is a `<`, which no parameter starts with, so the `<` is an element for certain (parameterListMayStart): the regex after it is read as a regex, and its token is never rewritten.
test('"<Name>(…) =>" with the arrow in a nested attribute string: the element is certain, so a regex after it is never rewritten', () => {
  const nested = `const element = <Wrapper>(<Child x="\\" y=") =>" />)</Wrapper>;${REGEX_STATEMENT}\n`;
  assert.deepStrictEqual(ambiguities(nested), []);
  assert.deepStrictEqual(opens('<Wrapper>(<Child x="\\" y=") =>" />)</Wrapper>'), ELEMENT);
  assert.strictEqual(maskOf(nested).split('navigateTo').length - 1, 0, 'the token in the regex is data');
  // The JSX look-alikes that compile are elements, read right and with no guess: the regex after each is a regex, and its token is no call.
  for (const { name, code } of ELEMENT_LOOKALIKE_PAGES) {
    assert.deepStrictEqual(ambiguities(code), [], name);
    assert.strictEqual(maskOf(code).split('navigateTo').length - 1, 1, `${name}: only the real call is code`);
  }
});

// TypeScript's rule asks of the first name after the `<` whether it is an identifier (parser.ts, `isIdentifier()`), and two words are not one in some contexts:
// `await` inside an async function (and at the top level of a module), `yield` inside a generator. TypeScript 5.8:
//   async function p() { const e = <await extends SomeType>text</await>; }      JsxElement
//   function p() { const e = <await extends SomeType>(x: await) => x; }          ArrowFunction
//   function* g() { const e = <yield extends SomeType>text</yield>; }            JsxElement
// This lexer does not track what function a `<` is in, so it is a guess (`generic`), and the element is read. The token after `const` is read as the name
// without that check, so `<const await extends X>` stays with the rule.
test('a "<" followed by "await" or "yield" is a guess: whether the word is an identifier depends on the function around it', () => {
  const guess = { generic: false, ambiguity: 'generic' };
  for (const word of ['await', 'yield']) {
    for (const code of [
      `<${word} extends SomeType>text</${word}>`, `<${word} extends SomeType>(x: ${word}) => x`, `<${word},>(x) => x`, `<${word} = string>(x) => x`, `<${word}>text</${word}>`,
      `<${word}/* c */ extends X>(x) => x`,
    ]) assert.deepStrictEqual(opens(code), guess, code);
  }
  // A word written with a Unicode escape is the word to TypeScript, which cooks it before it asks.
  assert.deepStrictEqual(opens('<aw\\u0061it extends X>text</aw\\u0061it>'), guess);
  assert.deepStrictEqual(opens('<yi\\u0065ld,>(x) => x'), guess);
  for (const code of ['<const await extends X>(x) => x', '<const yield,>(x) => x', '<awaiting,>(x) => x', '<Await,>(x) => x', '<yielded extends X>(x) => x', '<await_,>(x) => x', '<$await,>(x) => x']) {
    assert.deepStrictEqual(opens(code), GENERIC, code);
  }
  assert.deepStrictEqual(opens('<awaiting>text</awaiting>'), ELEMENT);
  const regex = '/navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})/';
  for (const [what, code, word] of [
    ['an async function', `async function probe() { const element = <await extends SomeType>text</await>; const re = ${regex}; record(re.test(text)); return element; }`, 'await'],
    ['a generator', `function* probe() { const element = <yield extends SomeType>text</yield>; const re = ${regex}; record(re.test(text)); return element; }`, 'yield'],
    ['a plain function, where it is an arrow', `function probe() { const element = <await extends SomeType>(x: await) => x; const re = ${regex}; }`, 'await'],
  ]) {
    assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf(`<${word}`), 'generic'], what);
    assert.ok(!maskOf(code).includes('navigateTo'), `${what}: the regex is data`);
  }
});

// ─── The token before a `<` ──────────────────────────────────────────────────────────────────────────────────────────
//
// TypeScript asks the arrow question only where an ASSIGNMENT expression starts. The operand of a unary or binary operator is a unary expression, where a `<`
// followed by a name is an element whatever follows the name (parser.ts, `parseUpdateExpression`): `a === <T extends X>text</T>` is JSX. So what stands before
// the `<` decides whether the rule is asked at all, and a wrong answer reads an element's text, and the regex after it, as code. ANGLE_AFTER says, for each
// token that can stand there: `element` — a unary or binary operator, an element for certain; `rule` — an assignment expression starts, so the rule decides;
// `guess` — both readings compile, so the lexer reads the element and reports the guess. A token that is not in the table is a guess too.
const PREFIX_ONLY = new Set(['!', '~', 'typeof', 'delete', 'void', 'await']);
const ELEMENTS = ['<T extends X>MARK</T>', '<T extends X>(a): MARK</T>', '<T extends X Y>MARK</T>'];

test('after a unary or binary operator a "<" opens an element whatever follows its name: its text is text, the regex after it is data, and nothing is guessed', () => {
  for (const token of ANGLE_AFTER.element.filter((word) => word !== 'await')) {
    for (const separator of ['', ' ', '\n']) {
      // `<<` right before the `<` is `<<<`, a shift or type arguments (a guess, below), and a line break after `void` is a guess of its own.
      if ((token === '<<' && separator === '') || (token === 'void' && separator === '\n')) continue;
      for (const element of ELEMENTS) {
        const code = `const k = ${PREFIX_ONLY.has(token) ? '' : 'a '}${token}${separator}${element};${REGEX_STATEMENT}\n`;
        assert.ok(!maskOf(code).includes('MARK'), `an element, whose text is text: ${JSON.stringify(code)}`);
        assert.ok(!maskOf(code).includes('navigateTo'), `the regex after it is data: ${JSON.stringify(code)}`);
        assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
      }
    }
  }
  // `await` is the unary operator inside an async function and a name elsewhere: an element after it, and a guess (`keyword`) reported all the same.
  const awaited = `async function f() { const k = await <T extends X>MARK</T>;${REGEX_STATEMENT} }\n`;
  assert.deepStrictEqual(earliestAmbiguity(awaited), [awaited.indexOf('<T'), 'keyword']);
  assert.ok(!maskOf(awaited).includes('MARK') && !maskOf(awaited).includes('navigateTo'));
});

test('"<<" before a name is a shift or type arguments, a guess; after a space or a line break it is a shift, and the "<" opens an element', () => {
  // Right before the `<` TypeScript's scanner reads one token, a shift, and the parser splits it where type arguments begin with a function type: no element is
  // read there, so the rule reads what the type arguments are (a generic, which is code), and the pair is reported all the same.
  const shifted = `const k = a<<<T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
  assert.deepStrictEqual(earliestAmbiguity(shifted), [shifted.indexOf('<T'), 'operator']);
  const typeArguments = `const k = total as ReturnType<<T = unknown>(x: T) => number> / count;${REGEX_STATEMENT}\n`;
  // The head of that function type cannot be an element (`T =` is no attribute), so its `<` is type parameters for certain and the pair is no guess; the `/` after the type
  // arguments' `>` follows a cast the lexer can prove is one, so it divides, for certain.
  assert.deepStrictEqual(ambiguities(typeArguments), []);
  assert.ok(maskOf(typeArguments).includes('count'), 'the function type is code, and so is what follows it');
  // Where the text after the pair may be an element, it is a guess: `<T extends X>text</T>` is one after a shift and type arguments for a function type are another.
  assert.deepStrictEqual(ambiguities(`const k = a<<<T = X>(x: T) => MARK;${REGEX_STATEMENT}\n`), [], 'a head that is no tag');
  assert.deepStrictEqual(earliestAmbiguity(`const k = a<<<T extends X>text</T>;${REGEX_STATEMENT}\n`), [`const k = a<<<T extends X>text</T>;`.indexOf('<T'), 'operator']);
  for (const separator of [' ', '\n']) {
    const code = `const k = a <<${separator}<T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), JSON.stringify(code));
  }
});

// Where TypeScript reads the `<` as an element after one of these tokens in one program and as something else in another, the lexer cannot tell which program
// it is in. `a >= <T extends X>(y: T): T</T>` compares; `let x: A<number>= <T extends X>(y: T): T => y` closes type arguments and assigns. `a < <T extends X>(y: T): T</T>`
// compares. `"a" in <T extends X>(y: T): T</T>` tests; `for (k in <T extends X>(y: T): T => y)` is a head. And `void` is the unary operator, or a type that a line break ended:
// `let x: void` LF `<T extends X>(y: T): T => y`. The element is read, and the guess is reported — but only where the text after the `<` leaves both readings open: a head that is
// no element (`<T,>`, `<T = X>`, a parameter list and an arrow that the element reading cannot hold) is type parameters whatever stands before it, and a head with a constraint and
// no parameter list is an element in every program that parses.
test('a "<" that opens a generic after ">=", a "<" or "in", or after "void" and a line break, is a guess where the head leaves both readings open: the element is read and reported', () => {
  const rows = [
    ['const k = a >= ', 'operator'], ['const k = a >=', 'operator'], ['const k = a >=\n', 'operator'],
    ['const k = a < ', 'operator'], ['const k = a <\n', 'operator'],
    ["const k = 'a' in ", 'operator'], ["const k = 'a' in", 'operator'], ["const k = 'a' in\n", 'operator'],
    ['void\n', 'newline'], ['void\r\n', 'newline'], ['void /* c\n */ ', 'newline'], ['const k = void\n', 'newline'],
  ];
  // A head with a constraint and a parameter list that a colon follows is JSX text or an arrow's return type, and both compile: the guess, with the element read.
  for (const [before, kind] of rows) {
    const code = `${before}<T extends X>(x: T): MARK</T>;${REGEX_STATEMENT}\n`;
    assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), kind], JSON.stringify(code));
    assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), `the element is read: ${JSON.stringify(code)}`);
  }
  // A head with a constraint and no parameter list, `<T extends X>text</T>`, is an element after each of these tokens, the cut `>=` included, in every program that parses
  // (`const k = <T extends X>text</T>` is an error: an arrow is attempted, and wants its parameters; so is `v >>= <T extends X>text</T>`).
  for (const [before] of rows) {
    const code = `${before}<T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), `the element is read: ${JSON.stringify(code)}`);
  }
  assertCertain([
    'const k = a >= <div>MARK</div>;', 'const k = a < <div>MARK</div>;', "const k = 'a' in <div>MARK</div>;", 'void\n<div>MARK</div>;', 'const k = a >= <>MARK</>;',
    'const k = a < <T>MARK</T>;', 'const k = a >= <T extends>MARK</T>;', 'void <T extends X>MARK</T>;', 'void<T extends X>MARK</T>;',
    // A head that cannot be an element is type parameters, whatever stands before it.
    'const k = a < <T,>(x: T) => MARK;', 'const k = "a" in <T,>(x: T) => MARK;', 'let x: void\n<T,>(x: T) => MARK;', 'f< <T extends X>(x: T) => MARK>();',
  ]);
});

// The head after a `<` is read within LOOKAHEAD characters (elementReadingFails), as the parameter list after it is: the question is asked at every candidate `<`, and a
// read of the whole source from each one would be quadratic. A head whose proof lies beyond the limit is left undecided, so the guess before it stays: a valid page is
// refused there, and nothing is misread.
test('a head is read within the lookahead: one whose proof lies beyond it leaves the guess before it standing', () => {
  const near = `v >>= <T ,>(y: T) => MARK;${REGEX_STATEMENT}\n`;
  assert.deepStrictEqual(ambiguities(near), [], 'a head that cannot be an element is type parameters, after a guess token too');
  assert.ok(maskOf(near).includes('MARK'));
  const far = `v >>= <T${' '.repeat(2100)},>(y: T) => MARK;${REGEX_STATEMENT}\n`;
  assert.deepStrictEqual(earliestAmbiguity(far), [far.indexOf('<T'), 'operator']);
});

// A self-closing head is the whole element (elementReadingFails): what follows `<T/>` is no text of its own. TypeScript takes no call of an element, so a line break after it ends the statement, and an
// arrow function may start the next (`const e = <T a="x"/>` LF `({ a }: { a: number }) => 1;` parses). A parameter list and an arrow there prove nothing about the `<`: the element reading of the text
// between them fails at `{ a: number }`, so a head read for what follows it would be type parameters. Read so, the string in the head, `"\"` to a JSX string, is a JavaScript string that no line closes,
// and the page — which TypeScript parses — is refused for nothing.
test('a self-closing head is the whole element: a parameter list and an arrow on the next line are another statement', (t) => {
  const arrow = '({ a }: { a: number }) => 1;';
  for (const head of ['<T/>', '<T a="x"/>', '<T a="\\"/>', "<T a='\\'/>", '<T a="\\" b="v"/>']) {
    const code = `const e = ${head}\n${arrow}\n${READ_CALL};\n`;
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the call after the arrow is code: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], JSON.stringify(code));
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const head of ['<T/>', '<T a="x"/>', '<T a="\\"/>', "<T a='\\'/>", '<T a="\\" b="v"/>']) {
    const source = ts.createSourceFile('page.tsx', `const e = ${head}\n${arrow}\n${READ_CALL};\n`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    assert.deepStrictEqual(source.parseDiagnostics.map((d) => d.code), [], `TypeScript parses an element, then an arrow function statement: ${head}`);
  }
});

// ─── A call or construct signature with no return type ───────────────────────────────────────────────────────────────────────────────────────────
//
// `<T>(x)` is JSX text that starts with a parenthesis in an expression and, where a type holds members, a call signature with no return type — a construct signature after `new` — and TypeScript parses
// both with no diagnostic. A lexer that read the signature as an element read the rest of the type as JSX text, up to a closing tag that it found in a string or a comment that came after it, and
// read the text of a call in that string as a real one, whose token was then rewritten:
//   interface I { <T>(x) }          const s = '</T>;navigateTo({ … });//';
// callSignatureOrElement tells the two apart where the text can: a signature ends its member with `,`, `;`, `}` or a line break (parseTypeMemberSemicolon), and an element's text is read to its closing tag.
// The pages — every place a type with members stands, every head, ending and decoy — are in tests/helpers/angle-frames.js.

test('a call or construct signature with no return type is read as code, for certain: the type after it is no text, the token in the string is data, and the call after it is the real one', (t) => {
  const pages = signaturePages(SIGNATURE_ENDINGS);
  for (const { code, at, label } of pages) {
    assert.deepStrictEqual(ambiguities(code), [], label);
    // The text after the head is code, not the text of an element: its parenthesis is not blanked.
    assert.strictEqual(maskOf(code)[code.indexOf('(', at)], '(', `${label}: read as code`);
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.start), [code.indexOf('PAGEREF_detail')], `${label}: the token in the string is stray, and the call is not`);
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], label);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const { code, at, label } of pages) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(!isElement(readingAt(ts, source, at)), `${label}: TypeScript reads no element there`);
  }
});

test('a signature whose type holds the closing tag in a string, a template or a comment is a guess, with the element read: nothing after it is trusted', (t) => {
  const pages = signaturePages(HIDING_ENDINGS);
  for (const { code, at, label } of pages) {
    assert.deepStrictEqual(earliestAmbiguity(code), [at, 'generic'], label);
    // Every token is refused, the string's and the call's, naming the guess.
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.frontier.kind), ['generic', 'generic'], label);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const { code, at, label } of pages) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(!isElement(readingAt(ts, source, at)), `${label}: TypeScript reads a signature, which is why the guess is needed`);
  }
});

// The shapes as they were found, with nothing between the members: a quote right after `public`, `private` or `protected` was read as an apostrophe and a `/` right after `implements` as a division,
// so the closing tag inside reached the element reading, and the text of the call after it was taken for code and rewritten. Each opens a string or a regex in a type (quoteEndsAWord,
// slashFollowsAnOperand), so the signature is a guess and nothing is rewritten.
test('a quoted member name after an access modifier, and a regex after `implements`, can hold the closing tag of a signature', (t) => {
  const call = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
  const pages = [
    ...['public', 'private', 'protected'].map((modifier) => [modifier, `interface I{<T>();${modifier}'</T>;${call};//'}\n${call};\n`]),
    ['type literal', `type L = {<T>();public'</T>;${call};//'};\n${call};\n`],
    ['implements', `interface I{<T>();[class C implements /[</T>];${call};x/ {}]:1}\n${call};\n`],
  ];
  for (const [label, code] of pages) {
    assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T>'), 'generic'], label);
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.frontier.kind), ['generic', 'generic'], label);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const [label, code] of pages) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(!isElement(readingAt(ts, source, code.indexOf('<T>'))), `${label}: TypeScript reads a signature`);
  }
});

// After a signature's `)` TypeScript wants `,`, `;`, `}` or the end of the type, or the next token on a later line (parseTypeMemberSemicolon, canParseSemicolon); anything else on the line is TS1005. So where
// another token follows on the line, no signature stands there, and the text is an element, for certain, whatever else is in it. A closing tag directly after the `)` is one too: `</` is one token to the
// scanner in a .tsx file, and no member begins with it.
const SAME_LINE_FOLLOWERS = ['m: number', '<U>(y)', '(y)', '{ a }', '[k]', '.x', ' = 1', '?', '!', '+ 1', '/ 2', 'as T', '/* c */ m', '\u0085m', '\u00a0m', '\u200bm', '</T>', '</T> x', '< /T>'];
test('a parameter list that a token on its own line follows is an element, for certain: no signature has one there', (t) => {
  for (const follower of SAME_LINE_FOLLOWERS) {
    const sep = follower.startsWith(' ') || follower.startsWith('<') || follower.startsWith('/') || follower.startsWith('?') || follower.startsWith('!') || follower.startsWith('.') ? '' : ' ';
    assert.deepStrictEqual(opensTypeParameters(`<T>(x)${sep}${follower}`, 0), { generic: false, ambiguity: null }, JSON.stringify(follower));
  }
  // A closing tag after the `)` on a later line is the same, but a `</*` is a `<` and a comment, so the next line decides by what the text holds.
  for (const code of ['<T>(x)\n</T>', '<T>(x) /* c */ </T>', '<T>(x)\n\n  </T>', '<T>(x)\u2028</T>']) assert.deepStrictEqual(opensTypeParameters(code, 0), { generic: false, ambiguity: null }, JSON.stringify(code));
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  // TypeScript rejects each as a signature, and takes a line break of every kind, and a block comment that holds one, as the end of the member.
  for (const follower of SAME_LINE_FOLLOWERS) assert.ok(parseDiagnosticMessages(ts, `interface I { <T>(x) ${follower} }`).length > 0, `a signature followed by ${JSON.stringify(follower)} on its line`);
  for (const separator of ['\n', '\r', '\u2028', '\u2029', ' /* c\n */ ', ' // c\n', '; ', ', ']) assertTsParses(ts, `interface I { <T>(x)${separator}m: number }`, `a signature, then ${JSON.stringify(separator)}, then a member`);
  for (const separator of [' ', ' /* c */ ', '\u0085', '\u00a0']) assertTsRejects(ts, `interface I { <T>(x)${separator}m: number }`, /expected/i, `a signature, then ${JSON.stringify(separator)} and a member on the line`);
});

// The elements that stay certain: JSX text that starts with a parenthesis, in every place an element stands, wherever the lexer can tell. The token after the `)` or the closing tag the text reaches says so
// — and a container that holds a string (`{t("label")}`) is no obstacle.
test('JSX text that starts with a parenthesis is an element, for certain, wherever the token after the parenthesis or the closing tag the text reaches says so', (t) => {
  const pages = elementPages(CERTAIN_ELEMENTS);
  for (const { code, at, label } of pages) {
    assert.deepStrictEqual(ambiguities(code), [], label);
    // The text of the element is text, not code: its parenthesis is blanked.
    assert.notStrictEqual(maskOf(code)[code.indexOf('(', at)], '(', `${label}: read as an element`);
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.start), [code.indexOf('PAGEREF_detail')], `${label}: the token in the string is stray, and the call is not`);
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], label);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const { code, at, label } of pages) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(isElement(readingAt(ts, source, at)), `${label}: TypeScript reads an element there`);
  }
});

test('JSX text that starts with a parenthesis is a guess where the closing tag could be inside a template, a comment or a regex that its text opens: the element is read, nothing after it is trusted', (t) => {
  // Where a member of a type may stand at the head — the braces of a JSX container, of a template's substitution and of an arrow function, which the lexer does not know for a block — the text could be a type's members; a list that the scan cannot read is a guess wherever the head stands.
  const pages = [...elementPages(HIDDEN_TEXT_ELEMENTS, undefined, MEMBER_ELEMENT_FRAMES), ...elementPages(UNREAD_LIST_ELEMENTS)];
  for (const { code, at, label } of pages) {
    assert.deepStrictEqual(earliestAmbiguity(code), [at, 'generic'], label);
    assert.notStrictEqual(maskOf(code)[code.indexOf('(', at)], '(', `${label}: read as an element`);
  }
  // After an `=`, a `(`, a `[`, a `:` or an `=>` no member of a type begins, nor where none can stand at all — after a `return` or a `,` in parentheses, at the start of a statement in a function, a block or the top level — and a head with a parameter list that
  // neither `=>` nor `:` follows is an element, for certain, whatever its text holds.
  const certain = elementPages(HIDDEN_TEXT_ELEMENTS, undefined, NO_MEMBER_ELEMENT_FRAMES);
  for (const { code, at, label } of certain) {
    assert.deepStrictEqual(ambiguities(code), [], label);
    assert.notStrictEqual(maskOf(code)[code.indexOf('(', at)], '(', `${label}: read as an element`);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const { code, at, label } of [...pages, ...certain]) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(isElement(readingAt(ts, source, at)), `${label}: TypeScript reads an element, so the guess is a cost`);
  }
});

// What the lexer says of `<Name>` and a parameter list that neither `=>` nor `:` follows, as the rule's verdict: an element for certain, code for certain, or a guess.
test('opensTypeParameters: a parameter list with no arrow and no colon after it is an element or a signature, for certain, or a guess where both compile', () => {
  const ELEMENT = { generic: false, ambiguity: null };
  const CODE = { generic: true, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  const rows = [
    ['<T>(x) }', CODE], ['<T>(x); }', CODE], ['<T>(x), }', CODE], ['<T>(x)\n}', CODE], ['<T>(x);\n  m: string }', CODE], ['<T>(x);\n  m: { a: string } }', CODE], ['<T>(x);\n  m: (a: T) => void }', CODE],
    // The `=>` of a function type and the `[]` of an array type start no expression: a `<` after them is a type's, and the list is read exactly.
    ['<T>(cb: () => Array<T>) }', CODE], ['<T>(x: T[], y: Array<T>) }', CODE],
    ['<T>(x)\n  <U>(y) }', CODE], ['<T>(x); m: Array<string> }', CODE], ['<T>(x); m: Array<Array<string>> }', CODE], ['<T>(x);</U>', CODE], ['<T>(x);<b>y</c></T>', CODE], ['<T>(x),</>', CODE],
    // What follows a `/` is no closing tag unless it is a `<` that stands there: a name on the next line that a `/` follows is text, read to the `}` that ends the type.
    ['<T>(x)\n  m/n }', CODE], ['<T>(x)\n  1/2 }', CODE],
    // A `)` that a `<` or a closing tag follows, on its line or the next: no member of a type begins with `<` and a name, or with `</`, so it is an element whatever the text is.
    ['<T>(x)</U>', ELEMENT], ['<T>(x)<b>y</c></T>', ELEMENT], ['<T>(x)</>', ELEMENT], ['<T>(x)<U>(y)', ELEMENT], ['<T>(x)\n</U>', ELEMENT],
    ['<T>(optional)</T>', ELEMENT], ['<T>(x), y</T>', ELEMENT], ['<T>(x);\n</T>', ELEMENT], ["<T>(x), it's</T>", ELEMENT], ['<T>(x), "q" </T>', ELEMENT], ['<T>(x), {t("a")}</T>', ELEMENT],
    ['<T>(x), <b>y</b></T>', ELEMENT], ['<T>(x), <b>y</b> <c/></T>', ELEMENT], ['<T>(x),\n  <></>\n</T>', ELEMENT], ['<T>(x), <A.B>y</A.B></T>', ELEMENT], ['<T>(x),</ T>', ELEMENT], ['<T>(x), </T /* c */>', ELEMENT],
    // The text ends right after the `)`, or after white space and a line break: a page that was cut off, with nothing to read.
    ['<T>(x)', ELEMENT], ['<T>(x) ', ELEMENT], ['<T>(x)\n', ELEMENT],
    // The name of the closing tag is the head's, as the head spells it: a name that is a keyword with a type parameter after it. (A dotted name is no type parameter, so it is an element where it stands.)
    ['<A.B>(x), y</A.B>', ELEMENT], ['<const T>(x),\n</const>', ELEMENT], ['<const T>(x) }', CODE],
    ["<T>(x); m: '</T>'", GUESS], ['<T>(x); m: "a</T>b"', GUESS], ['<T>(x); m: `</T>`', GUESS], ['<T>(x); // </T>\n', GUESS], ['<T>(x); /* </T> */', GUESS],
    // The text is scanned as a type would scan it, as code: a `/` after a word or a number divides (and is an error in a type), a comment or a template that is closed before the closing tag
    // hides nothing, and a line comment that ends before it hides nothing; a comment that is open at the closing tag, or a `//` on its line, hides it.
    ['<T>(x), a/b</T>', ELEMENT], ['<T>(x), 1/2 done</T>', ELEMENT], ['<T>(x);\n  and/or more</T>', ELEMENT], ['<T>(x)\n  `x`</T>', ELEMENT], ['<T>(x); /* c */ </T>', ELEMENT], ['<T>(x); // c\n</T>', ELEMENT],
    ['<T>(x), see https://x.y</T>', ELEMENT], ['<T>(x); // c </T>', GUESS], ['<T>(x);\n  /* c </T>', GUESS], ['<T>(x); m: `a ${b} </T>', GUESS], ['<T>(x), = /re/ </T>', ELEMENT], ['<T>(x), return/exchange </T>', ELEMENT],
    // Where the text before the first thing that could hide the closing tag cannot be the members of a type — two names on a line, a name and a string or a `/`, a template or a regex where a member
    // would begin, a name and a sign, a `.` or a quote, a colon after a type — no type holds the closing tag in anything: an element. A name alone, a modifier, a name on the next line, a colon and a
    // type, or a computed name leaves both programs possible.
    ['<T>(x); `a ${b} </T>', ELEMENT], ['<T>(x);\n  /re </T>', ELEMENT], ['<T>(a = `x </T>`); m', GUESS],
    ["<T>(x), see 'a </T> b'", ELEMENT], ['<T>(x), a b // </T>', ELEMENT], ['<T>(x); 1 2 // </T>', ELEMENT], ['<T>(x), see a/b // </T>', ELEMENT], ['<T>(x);\n  see https://x.y more\n  </T>', ELEMENT], ['<T>(x), a, b c // </T>', ELEMENT],
    ['<T>(x), see: https://x.y</T>', ELEMENT], ['<T>(x), é b // </T>', ELEMENT], ['<T>(x), a.b c // </T>', ELEMENT], ['<T>(x), a? b // </T>', ELEMENT], ["<T>(x), it's // </T>", ELEMENT], ['<T>(x), a-b // </T>', ELEMENT],
    ['<T>(x), a // </T>', GUESS], ['<T>(x), a\n  b // </T>', GUESS], ['<T>(x), readonly b // </T>', GUESS], ['<T>(x), get b // </T>', GUESS], ['<T>(x), public b // </T>', GUESS], ['<T>(x), see: a // </T>', GUESS],
    ["<T>(x); 'a </T> b'", GUESS], ['<T>(x), a, // </T>', GUESS], ['<T>(x), a: b // </T>', GUESS], ['<T>(x), a? // </T>', GUESS], ['<T>(x), é // </T>', GUESS], ['<T>(x), default: // </T>', GUESS],
    ['<T>(x); m: { <U>(y: U): void }', GUESS], ['<T>(x); m: { a / b }</T>', GUESS], ['<T>(x), </T c></T>', GUESS], ['<T>(x), </* c */T>', CODE], ['<T>(x);', GUESS], ['<T>(x), <b>y', GUESS],
    // A `</*` after the `)` is a `<`, a comment and a name: the next signature's type parameters, `</* c */T extends X>(y)`, which no closing tag is. (`</* c */T>` is one to the element reading.)
    ['<T>(x)\n</* c */T extends X>(y) }', CODE], ['<T>(x)\n</* c */T>(y)', CODE], ['<T>(x); </* c */T>(y) }', CODE], ['<T>(x)\n</ T>', ELEMENT], ['<T>(x)\n</ /* c */ T>', ELEMENT],
    // Without an end to the text, or a name for the head, there is no closing tag to find.
    ['< T>(x), y</T>', GUESS],
  ];
  for (const [code, expected] of rows) assert.deepStrictEqual(opensTypeParameters(code, 0), expected, JSON.stringify(code));
  // A parameter list that a `:` follows is still both, and one too long to scan.
  assert.deepStrictEqual(opensTypeParameters('<T>(x): T }', 0), GUESS);
  assert.deepStrictEqual(opensTypeParameters(`<T>(${'x, '.repeat(900)}x) }`, 0), GUESS);
});

// ─── Type parameters that start like an element's head: a modifier before the name, an empty list, and a method named like an operator ───────────────────────
//
// TypeScript's rule for a `<` where an expression starts makes `<in U>(y)`, `<public U>(y)` and `<>(y)` elements: the first word is a reserved word, a name is followed by a second one, or there is no name. In the members of a
// type the same text is the type parameters of a call signature, a construct signature or a method — parseTypeParameter takes the modifiers of a parameter whatever the words are, the empty list parses, and only the checker
// objects to a modifier that is no variance modifier or `const`, and to an empty list (TS1098) — and `delete`, `typeof`, `void` and `instanceof` are names of members where a member may begin (`delete<U>(y): void`), as they are
// operators that take an element elsewhere (`delete <U>(y)</U>`). The text after the list tells the programs apart (signatureHeadFollows): the children of an element end at its closing tag and fail at the `}` that ends a type.
const HEAD_PAIRS = [...PARAMETER_MODIFIERS.map((word) => [`<${word} U>`, `</${word}>`]), ['<in out U>', '</in>'], ['<public in U>', '</public>'], ['<>', '</>']];
// The text after the head, to the `}` that ends the type: no element has it, so the head is the type parameters of a signature.
const typeRows = (open) => [`${open}(y): void }`, `${open}(y); m: string }`, `${open}(y) }`, `${open}(y), }`, `${open}()\n  m: string }`, `${open}(y: Array<U>): U; }`, `${open}(y);\n  m: { a: U } }`];
// The text of an element, to its closing tag, which nothing in a type holds the closing tag in.
const elementRows = (open, close) => [`${open}(y) text${close}`, `${open}(y); text${close}`, `${open}(y), see https://x.y${close}`, `${open}(y)${close}`, `${open}(y)\n  text\n${close}`];
// The closing tag in a comment, which a type has the same text for: both programs compile.
const guessRows = (open, close) => [`${open}(y); // ${close}`, `${open}(y); /* ${close} */`];
// Heads that no element has: a comma between two parameters, a default, a constraint that holds a brace.
const FAILING_HEAD_ROWS = ['<in U, out V>(y); text }', '<public U = string>(y); a: b }', '<in U extends { a: T }>(y), a: b }', '<in out U, V>(y) }', '<in U, out V>(y): void }'];
test('opensTypeParameters: a modifier before the name, and an empty list, are type parameters where no element has the text after them, an element where only one has it, and a guess where the closing tag could be hidden', () => {
  const TYPE = { generic: true, ambiguity: null };
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  for (const [open, close] of HEAD_PAIRS) {
    for (const code of typeRows(open)) {
      assert.deepStrictEqual(opensTypeParameters(code, 0), TYPE, JSON.stringify(code));
      // Where no member of a type begins (after an `=`, a `(`, a `[`, a `:`) a head is an element, and where an expression is known to start, as in a default value, too.
      assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), ELEMENT, `where no member begins: ${JSON.stringify(code)}`);
      assert.deepStrictEqual(opensTypeParameters(code, 0, null, true), ELEMENT, `in an expression: ${JSON.stringify(code)}`);
    }
    for (const code of elementRows(open, close)) for (const args of [[], [null, false, true], [null, true]]) assert.deepStrictEqual(opensTypeParameters(code, 0, ...args), ELEMENT, `${JSON.stringify(code)} ${JSON.stringify(args)}`);
    for (const code of guessRows(open, close)) {
      assert.deepStrictEqual(opensTypeParameters(code, 0), GUESS, JSON.stringify(code));
      assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), ELEMENT, `where no member begins: ${JSON.stringify(code)}`);
      assert.deepStrictEqual(opensTypeParameters(code, 0, null, true), ELEMENT, `in an expression: ${JSON.stringify(code)}`);
    }
  }
  // A head that no element has — a comma between two parameters, a default, a constraint that holds a brace — is the type parameters of a signature, whatever follows it, where a member of a type may begin, and the type parameters of a function
  // type where none begins (after an `=`, a `(`, a `[`, a `:`, an `=>`): the tag reading is the element's own, and an element it rejects is no element, so a page that parses has a type there. Where an expression is known to start the rule's answer stands.
  for (const code of FAILING_HEAD_ROWS) {
    assert.deepStrictEqual(opensTypeParameters(code, 0), TYPE, JSON.stringify(code));
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), TYPE, `where no member begins: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, true), ELEMENT, `in an expression: ${JSON.stringify(code)}`);
  }
  // Where no member begins, a fragment or a tag with a modifier whose text starts with a parenthesis is an element unless an arrow follows the list (a function type). A list that the reading cannot read to its end (`f(<> ([*/</>)`) shows no
  // arrow, but says nothing about one either: it is the guess, as it is for a head that is no modifier's. Where an expression is known to start the rule's answer stands.
  for (const code of ['<> ([*/</>)', '<in U>([*/</in>)', '<public U>(a = f(/)/)</public>', '<>(a,\n[/</>']) {
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), GUESS, JSON.stringify(code));
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, true), ELEMENT, `in an expression: ${JSON.stringify(code)}`);
  }
  // A word that TypeScript takes for no modifier of a type parameter, a modifier with no name after it, a name on the next line, and a self-closing tag are an element's head: the type has no such list.
  for (const code of ['<export U>(y) }', '<default U>(y) }', '<get U>(y) }', '<set U>(y) }', '<type U>(y) }', '<in>(y) }', '<in extends X>(y) }', '<in\nU>(y) }', '<public\nU>(y) }', '<in U/>', '<>/']) {
    assert.deepStrictEqual(opensTypeParameters(code, 0), ELEMENT, JSON.stringify(code));
  }
  // A head that the lexer cannot read — a comment in it, a letter beyond ASCII — may be either program's.
  for (const code of ['<in U /* c */>(y) }', '<in \u00e9>(y) }', '<in /* c */ U>(y); }']) assert.deepStrictEqual(opensTypeParameters(code, 0), GUESS, JSON.stringify(code));
});

// Each row of the test above is read by TypeScript as the test says: a type's rows are the type parameters of a signature in an interface (an empty list included), an element's rows are an element in an expression and no type's members,
// and the rows with the closing tag in a comment compile as both.
test('TypeScript: the rows of a modifier before the name and an empty list are type parameters in a type, an element in an expression, and both where the closing tag is in a comment', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const typeStart = 'interface I {\n  ';
  const expressionStart = 'const e = ';
  // Whether a signature's list of type parameters, which may be empty, starts at `at`: the position of the list is the one right after its `<`.
  const typeParametersAt = (source, at) => {
    let found = false;
    const visit = (node) => {
      if (node.typeParameters && source.text.lastIndexOf('<', node.typeParameters.pos) === at) found = true;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };
  let checked = 0;
  for (const [open, close] of HEAD_PAIRS) {
    for (const code of typeRows(open)) {
      const source = cleanSourceFile(ts, `${typeStart}${code}`);
      assert.ok(source, `a type that TypeScript parses: ${JSON.stringify(code)}`);
      assert.ok(typeParametersAt(source, typeStart.length), `type parameters of a signature: ${JSON.stringify(code)}`);
      assert.strictEqual(cleanSourceFile(ts, `${expressionStart}${code};`), null, `no element has the text: ${JSON.stringify(code)}`);
      checked += 1;
    }
    for (const code of elementRows(open, close)) {
      const source = cleanSourceFile(ts, `${expressionStart}${code};`);
      assert.ok(source, `an element that TypeScript parses: ${JSON.stringify(code)}`);
      assert.ok(isElement(readingAt(ts, source, expressionStart.length)), `an element: ${JSON.stringify(code)}`);
      assert.strictEqual(cleanSourceFile(ts, `${typeStart}${code}\n}`), null, `no type has the text: ${JSON.stringify(code)}`);
      checked += 1;
    }
    for (const code of guessRows(open, close)) {
      const source = cleanSourceFile(ts, `${typeStart}${code}\n}`);
      assert.ok(source, `a type that TypeScript parses: ${JSON.stringify(code)}`);
      assert.ok(typeParametersAt(source, typeStart.length), `type parameters of a signature: ${JSON.stringify(code)}`);
      // The text of an element has no comments: the closing tag inside a block comment ends the element and the rest of the comment is code, which is no program. The line comment ends at the line break.
      if (code.includes('/*')) continue;
      const element = cleanSourceFile(ts, `${expressionStart}${code};`);
      assert.ok(element, `an element that TypeScript parses: ${JSON.stringify(code)}`);
      assert.ok(isElement(readingAt(ts, element, expressionStart.length)), `an element: ${JSON.stringify(code)}`);
      checked += 1;
    }
  }
  // The heads that no element has are type parameters, and a word that is no modifier, or a modifier with no name, makes a head no type has.
  for (const code of FAILING_HEAD_ROWS) {
    const source = cleanSourceFile(ts, `${typeStart}${code}`);
    assert.ok(source && typeParametersAt(source, typeStart.length), JSON.stringify(code));
  }
  for (const code of ['<export U>(y) }', '<default U>(y) }', '<get U>(y) }', '<set U>(y) }', '<type U>(y) }', '<in>(y) }', '<in extends X>(y) }', '<in\nU>(y) }', '<public\nU>(y) }']) {
    assert.strictEqual(cleanSourceFile(ts, `${typeStart}${code}`), null, `no type has the head: ${JSON.stringify(code)}`);
  }
  assert.strictEqual(checked, HEAD_PAIRS.length * 13, 'every head has its type rows, its element rows and the row with a line comment');
});

// The words that TypeScript's parser takes before the name of a type parameter are the twelve of TYPE_PARAMETER_MODIFIERS and `const` (which the rule reads apart): measured for every keyword it has, in a call signature, a construct
// signature, a method of an interface, a function type, a method of a class and one of an object literal. The lexer reads a head with each of the twelve as type parameters (where the text after it is no element's) and every other
// keyword as an element's head, but `await` and `yield`, whose reading depends on the function around them.
test('TypeScript: the modifiers of a type parameter are the words of TYPE_PARAMETER_MODIFIERS and `const`, in every place a list stands, and the lexer reads those and no other keyword as type parameters', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const words = tokenVocabulary(ts).filter((token) => /^[a-z]+$/.test(token));
  assert.ok(words.length > 80 && words.includes('readonly') && words.includes('accessor') && words.includes('out'), 'the vocabulary has the keywords');
  const frames = [
    ['a call signature', (w) => `interface I { <${w} U>(y): void }`], ['a construct signature', (w) => `interface I { new <${w} U>(y): void }`], ['a method of an interface', (w) => `interface I { m<${w} U>(y): void }`],
    ['a function type', (w) => `type F = <${w} U>(y) => void;`], ['a method of a class', (w) => `class C { m<${w} U>(y): void {} }`], ['a method of an object literal', (w) => `const o = { m<${w} U>(y) { return y; } };`],
  ];
  const expected = [...TYPE_PARAMETER_MODIFIERS, 'const'].sort();
  assert.deepStrictEqual([...TYPE_PARAMETER_MODIFIERS].sort(), [...PARAMETER_MODIFIERS].sort(), 'the lexer\'s list is the one the sweeps are built from');
  for (const [name, frame] of frames) assert.deepStrictEqual(words.filter((word) => cleanSourceFile(ts, frame(word)) !== null).sort(), expected, name);
  for (const word of words) {
    const read = opensTypeParameters(`<${word} U>(y) }`, 0);
    if (word === 'await' || word === 'yield') assert.deepStrictEqual(read, { generic: false, ambiguity: 'generic' }, word);
    else assert.strictEqual(read.generic, expected.includes(word), `${word}: ${JSON.stringify(read)}`);
  }
});

// A method named `delete`, `typeof`, `void` or `instanceof` that has type parameters, in every place a member stands: the text after its list is code, and nothing in it is the text of an element. The same words before an element
// are operators, and the text of the element is text. (The text MARK says which: a name that the lexer keeps where it reads code and blanks where it reads text.)
test('a method named like an operator that has type parameters is a member where a member may begin, and its text is code; before an element the word is an operator and the text of the element is text', (t) => {
  const readsAsCode = (code) => maskOf(code).includes('MARK');
  for (const word of MEMBER_NAME_OPERATORS) {
    const members = [
      `interface I { ${word}<U>(y: U): MARK; }`, `interface I { ${word}<U>(y: U): MARK }`, `interface I { n: number; ${word}<U>(y: U): MARK; }`, `interface I {\n  n: number\n  ${word}<U>(y: U): MARK\n}`,
      `type L = { ${word}<U>(y: U): MARK };`, `declare class C { ${word}<U>(y: U): MARK; }`, `abstract class C { abstract ${word}<U>(y: U): MARK; }`, `class C { ${word}<U>(y: U): MARK { return y; } }`,
      `class C { static ${word}<U>(y: U): MARK { return y; } }`, `const o = { ${word}<U>(y: U) { return MARK; } };`, `const o = { a: 1, ${word}<U>(y: U) { return MARK; } };`, `interface I { ${word}<U extends X>(y: U): MARK; }`,
      `interface I { ${word}<in U>(y: U): MARK; }`, `interface I { ${word}<>(y): MARK; }`, `interface I { ${word}<U, V>(y: U): MARK; }`, `interface I { readonly ${word}<U>(y: U): MARK; }`,
    ];
    for (const code of members) {
      assert.deepStrictEqual(ambiguities(code), [], `no guess: ${JSON.stringify(code)}`);
      assert.ok(readsAsCode(code), `read as a member: ${JSON.stringify(code)}`);
    }
    const prefix = word === 'instanceof' ? 'a ' : '';
    const elements = [`const e = ${prefix}${word} <U>(y) MARK</U>;`, `f(${prefix}${word} <U>(y); MARK</U>);`, `const e = [${prefix}${word} <U>(y), see https://x.y MARK</U>];`, `const e = ${prefix}${word} <U>(y)\n  MARK\n</U>;`,
      // A line break before the word is a place where a member of a type may begin, and the text after the list is an element's: the closing tag ends it, and no type holds it.
      `x;\n${prefix}${word} <U>(y) MARK</U>;`];
    for (const code of elements) {
      assert.deepStrictEqual(ambiguities(code), [], `no guess: ${JSON.stringify(code)}`);
      assert.ok(!readsAsCode(code), `read as an element: ${JSON.stringify(code)}`);
    }
    // Where the closing tag could be in a comment, and a member of a type may begin at the word (after a `{`, or a line break for the three that start an expression), both programs compile: a guess. After an operator none begins, and the
    // element is certain, and so it is at the top level of the source, where no member stands (after the `;` of `x;` nothing is open).
    assert.deepStrictEqual(ambiguities(`interface I {\n  ${word} <U>(y); // </U>\n}`).map(([, kind]) => kind), ['generic'], word);
    if (word !== 'instanceof') assert.deepStrictEqual(ambiguities(`class C { x;\n${word} <U>(y); // </U>\n}`).map(([, kind]) => kind), ['generic'], `${word} after a line break`);
    if (word !== 'instanceof') assert.deepStrictEqual(ambiguities(`x;\n${word} <U>(y); // </U>\n;`), [], `${word} after a line break at the top level`);
    assert.deepStrictEqual(ambiguities(`const e = ${prefix}${word} <U>(y); // </U>\n;`), [], `${word}: after an operator`);
  }
  // `new` before type parameters: a construct signature in a type, with a modifier or no name in its list.
  for (const code of ['interface I { new <in U>(y: U): MARK; }', 'interface I { new <>(y): MARK; }', 'type L = { new <public U>(y: U): MARK };', 'declare class C { new <out U>(y: U): MARK; }']) {
    assert.deepStrictEqual(ambiguities(code), [], `no guess: ${JSON.stringify(code)}`);
    assert.ok(readsAsCode(code), `read as a signature: ${JSON.stringify(code)}`);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the programs');
  for (const word of MEMBER_NAME_OPERATORS) {
    for (const code of [`interface I { ${word}<U>(y: U): MARK; }`, `class C { ${word}<U>(y: U): MARK { return y; } }`, `const o = { ${word}<U>(y: U) { return MARK; } };`, `interface I { ${word}<in U>(y: U): MARK; ${word}<>(y): MARK }`, `interface I { new <in U>(y: U): MARK; new <>(y): MARK }`]) {
      assert.ok(cleanSourceFile(ts, code), `TypeScript parses ${JSON.stringify(code)}`);
    }
    const prefix = word === 'instanceof' ? 'a ' : '';
    const source = cleanSourceFile(ts, `const e = ${prefix}${word} <U>(y) MARK</U>;`);
    assert.ok(source, `TypeScript parses the element after ${word}`);
    assert.ok(isElement(readingAt(ts, source, `const e = ${prefix}${word} `.length)), `${word}: an element`);
  }
});

// A head that stands where no member of a type begins (NO_MEMBER_BEFORE) — after an `=` or an assignment operator, an `=>`, a `(`, a `[` and a `:`: a call signature, a construct signature and a method are members of a type, and a function type needs the
// `=>` that its list lacks here, so `<Name>(…)` that neither `=>` nor `:` follows is an element whatever its text holds. Anywhere else a member may begin, and a text that could hide the closing tag makes the head a guess.
test('opensTypeParameters, where no member of a type begins: a list that neither `=>` nor `:` follows is an element for certain, whatever its text holds; where one may begin the same text is a guess', () => {
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  const texts = ['<T>(x); // c </T>', "<T>(x); m: '</T>'", '<T>(x); m: `</T>`', '<T>(x);\n  /* c </T>', '<T>(x), a // </T>', '<T>(x); [ // c\n/b </T>\nx', '<T>(x), f(a = // c\n/b </T>\nx', "<T>(x); 'a </T> b'", '<T>(x), readonly b // </T>', '<T>(x); m: { <U>(y: U): void }'];
  for (const code of texts) {
    assert.deepStrictEqual(opensTypeParameters(code, 0), GUESS, `where a member may begin: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), ELEMENT, `where none does: ${JSON.stringify(code)}`);
  }
  // The same two lines with nothing after the closing tag, or a token that no regular expression is followed by: the regex that the later `/` would open ends at the tag's own `/` and no type has it, so where a member may begin the head is an element too.
  for (const code of ['<T>(x); [ // c\n/b </T>', '<T>(x), f(a = // c\n/b </T>', '<T>(x); [ // c\n/b </T>;', '<T>(x), f(a = // c\n/b </T>)']) {
    assert.deepStrictEqual(opensTypeParameters(code, 0), ELEMENT, `a regex that ends at the closing tag: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), ELEMENT, `where none begins: ${JSON.stringify(code)}`);
  }
  // A `:` after the list is a signature's return type and JSX text alike, and an `=>` a function type: the place decides neither.
  for (const code of ['<T>(x): T }', '<T>(x): text</T>', '<T>(x) => y }', '<T>(x) => y</T>']) assert.deepStrictEqual(opensTypeParameters(code, 0, null, false, true), opensTypeParameters(code, 0), JSON.stringify(code));
  // The tokens are the ones that are an operator or a bracket that opens what an expression or a type fills: a separator, a closing bracket, a `{`, a `?` and a keyword are not (`return <T>(x)` is a method named `return`, `m? <T>(x)` an optional one).
  assert.deepStrictEqual([...NO_MEMBER_BEFORE].sort(), ['(', ':', '=', '=>', '[', '+=', '-=', '*=', '**=', '/=', '%=', '<<=', '&=', '|=', '^=', '&&=', '||=', '??='].sort());
  for (const token of NO_MEMBER_BEFORE) assert.ok(ANGLE_AFTER.rule.includes(token), `${token} is read by the rule`);
});

// The tokens of NO_MEMBER_BEFORE are the tokens that no program has before type parameters with no arrow and no colon (TypeScript's parser says so), and every one of the other tokens that the rule is asked after has a program that does:
// the pages below are parsed, and a head that is the type parameters of a signature is found in the tree.
test('TypeScript: no program has type parameters with no arrow and no `:` after a token of NO_MEMBER_BEFORE; each token the rule reads that is left out has one, and the lexer does not read it as an element', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the tokens');
  const typeParameters = (code) => {
    const source = cleanSourceFile(ts, code);
    if (!source) return null;
    let found = false;
    const visit = (node) => {
      if (ts.isTypeParameterDeclaration(node) && node.name.text === 'T') found = true;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };
  // Every place the token can stand, as syntax: the token is the operator, the `=>`, the bracket or the colon that precedes the head, so a program parses where the head is an element (a closing tag after it) and where it is none.
  const assignment = (t) => [(tail) => `let a: any; a ${t} ${tail};`, (tail) => `let o: any; o.k ${t} ${tail};`, (tail) => `let a: any; (a) ${t} ${tail};`];
  const framesOf = (token) => {
    if (token === '=') return [...assignment(token), (tail) => `const a ${token} ${tail};`, (tail) => `class C { m ${token} ${tail} }`, (tail) => `function f(a ${token} ${tail}) {}`, (tail) => `const { a ${token} ${tail} } = o;`, (tail) => `type A<T ${token} ${tail}> = x;`];
    if (token === '=>') return [(tail) => `const f = () ${token} ${tail};`, (tail) => `const f = async (a) ${token} ${tail};`, (tail) => `type F = () ${token} ${tail};`, (tail) => `const f = (a) ${token} ({ k: ${tail} });`];
    if (token === '(') return [(tail) => `f ${token} ${tail});`, (tail) => `new f ${token} ${tail});`, (tail) => `if ${token} ${tail}) {}`, (tail) => `const a = f ${token} ${tail}, 1);`, (tail) => `interface I { m ${token} ${tail}): void }`, (tail) => `function f ${token} ${tail}) {}`];
    if (token === '[') return [(tail) => `const l = ${token} ${tail}];`, (tail) => `a ${token} ${tail}];`, (tail) => `const { ${token} ${tail}]: v } = o;`, (tail) => `type Tup = ${token} ${tail}];`, (tail) => `interface I { ${token} ${tail}]: string }`];
    if (token === ':') return [(tail) => `const o = { k ${token} ${tail} };`, (tail) => `const o = c ? a ${token} ${tail};`, (tail) => `let v ${token} ${tail};`, (tail) => `function f(a ${token} ${tail}) {}`, (tail) => `interface I { m ${token} ${tail} }`,
      (tail) => `type L = { k ${token} ${tail} };`, (tail) => `class C { m ${token} ${tail} }`, (tail) => `a ${token} ${tail};`, (tail) => `switch (a) { case 1 ${token} ${tail}; }`, (tail) => `const e = <div x={c ? a ${token} ${tail}} />;`];
    return assignment(token);
  };
  // What follows the token: an element that a closing tag ends, text that goes on, and what no arrow and no colon follows in a type, which no program parses after these tokens.
  const tails = ['<T>(x)</T>', '<T>(x); m: 1 </T>', '<T>(x), y</T>', '<T>(x)', '<T>(x);', '<T>(x),', '<T>(x)\n'];
  let programs = 0;
  let elements = 0;
  for (const token of NO_MEMBER_BEFORE) {
    for (const frame of framesOf(token)) {
      for (const tail of tails) {
        const code = frame(tail);
        const found = typeParameters(code);
        if (found === null) continue;
        programs += 1;
        if (tail.endsWith('</T>')) elements += 1;
        assert.strictEqual(found, false, `type parameters after ${token}: ${JSON.stringify(code)}`);
      }
    }
  }
  t.diagnostic(`${programs} programs that parse after the tokens of NO_MEMBER_BEFORE (${elements} with an element), none with type parameters`);
  assert.ok(elements >= 40 && programs >= elements, `only ${programs} programs parse, ${elements} with an element`);
  // The tokens that the rule reads and that are left out: each is a name or ends a member, so a program has type parameters there, and the lexer reads the head as a signature or a guess, never as the element it would be.
  const witnesses = {
    '?': 'interface I { m? <T>(x); a: "</T>" }', return: 'interface I { return <T>(x); a: "</T>" }', new: 'interface I { new <T>(x); a: "</T>" }', extends: 'interface I { extends <T>(x); a: "</T>" }', throw: 'interface I { throw <T>(x); a: "</T>" }',
    case: 'interface I { case <T>(x); a: "</T>" }', else: 'interface I { else <T>(x); a: "</T>" }', do: 'interface I { do <T>(x); a: "</T>" }', yield: 'interface I { yield <T>(x); a: "</T>" }', of: 'interface I { of <T>(x); a: "</T>" }',
    default: 'interface I { default <T>(x); a: "</T>" }', break: 'interface I { break <T>(x); a: "</T>" }', continue: 'interface I { continue <T>(x); a: "</T>" }', ',': 'interface I { a: A, <T>(x); b: "</T>" }',
    ';': 'interface I { a: A; <T>(x); b: "</T>" }', '{': 'let a: { <T>(x); b: "</T>" };', ')': 'interface I { m(x)\n<T>(y); b: "</T>" }', '}': 'interface I { a: { b: 1 }\n<T>(y); b: "</T>" }',
  };
  for (const token of ANGLE_AFTER.rule) {
    if (NO_MEMBER_BEFORE.has(token)) continue;
    const code = witnesses[token];
    assert.ok(code, `a program with type parameters after ${token}`);
    assert.strictEqual(typeParameters(code), true, `TypeScript reads type parameters after ${token}: ${JSON.stringify(code)}`);
    const head = code.indexOf('<T>');
    // The head is a guess, or is read as the type parameters it is (a `(` that the mask keeps); it is never the element it would be after an `=`.
    const guessed = ambiguities(code).some(([at]) => at === head);
    assert.ok(guessed || maskOf(code)[head + 3] === '(', `${token}: the lexer reads the head as an element for certain: ${JSON.stringify(code)}`);
  }
});

// A parameter list whose first token no parameter starts with — a number, a string, a template, a `#`, an operator, a parenthesis — is TS1003 in a call signature, a construct signature and a function type
// alike, so only the element compiles, with a `:` after the list or without one: `<li>(1): First</li>` is JSX text, and a call after it is read. A list that may hold parameters, or whose first character is
// not judged (beyond ASCII, a `.` that may start `...`), leaves both readings (parameterListMayStart).
const NO_PARAMETER_LISTS = ['1', "'a'", '"a"', '`a`', '-1', '!a', '(a)', '#a', '/* c */ 1', '+1', '%a', '*a', '=a', ',a', ';a', '?a'];
const PARAMETER_LISTS = ['', 'x', '_x', '$x', '\\u0078', '{ a }', '[a]', '...a', '@d x', 'this', 'public x', 'é', '/* c */ x', ' \u00a0x'];
test('a parameter list that can hold no parameters makes the head an element, for certain, whatever follows it', (t) => {
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  for (const list of NO_PARAMETER_LISTS) {
    assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): text</T>`, 0), ELEMENT, `${JSON.stringify(list)} and a colon`);
    assert.deepStrictEqual(opensTypeParameters(`<T>(${list}); // c </T>`, 0), ELEMENT, `${JSON.stringify(list)} with no return type`);
  }
  for (const list of [...PARAMETER_LISTS, '.5']) assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): text</T>`, 0), GUESS, JSON.stringify(list));
  // The element is read: a call after it is resolved, and the base reads the page the same way.
  const call = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
  assert.deepStrictEqual(strayPageRefs(`const e = <li>(1): First</li>;\n${call};\n`), []);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const list of NO_PARAMETER_LISTS) {
    for (const code of [`interface I { <T>(${list}): string }`, `interface C { new <T>(${list}): string }`, `type F = <T>(${list}) => string;`]) assert.ok(parseDiagnosticMessages(ts, code).length > 0, `TypeScript rejects ${code}`);
    assertTsParses(ts, `const e = <T>(${list}): text</T>;`, `the element with ${JSON.stringify(list)}`);
  }
  for (const list of PARAMETER_LISTS) assertTsParses(ts, `interface I { <T>(${list}): string }`, `a signature with ${JSON.stringify(list)}`);
});

// The parenthesis scan of a parameter list skips comments and strings, but reads a regex, JSX text and a statement as code and ends a template at its first back-tick, so where the list may
// hold an expression — after an `=`, a `[` other than `[]`, an `@` or `import` — the `)` it finds may be another: in `interface I { <T>(a = /[)]/); m: '</T>…' }` the `]` after the regex's
// `)` read as the text of an element, and the string's token was rewritten. A default whose first token is a regex or an element is read exactly now (initializerReading), a `/` after a
// name or a number divides, and a template with no `${` holds nothing but itself; every other head below is a guess in every frame a signature stands in, whatever follows it.
const RISKY_LIST_HEADS = [
  '<T>(a = () => { if (x) /[)]/.test(y) })', '<T>(@d(/[)]/) a)', '<T>(a: { [/[)]/.source]: 1 })',
  '<T>(a = `${`)`}`)', '<T>(a = `${"}" + `)`}`)', '<T>(a = `${/}/.source + `)`}`)',
  '<T>(a = function () { if (x) /[)]/.test(y) })', '<T>(a = class { static { if (x) ; else {} /[)]/.test(y) } })', '<T>(a = typeof /[)]/)', '<T>(a = class C implements /[)]/ {})',
  // A regex that a `/` follows, a block after a return type, `break` and a line break, a spread, a default after type arguments, an import type's attributes, JSX in a template: each holds what the
  // scan misreads, and only the `=`, the `[` or `import` before it says so. So does a regex or an element that is no default's first token, and a `/` after what is no name or number.
  '<T>(a = /x//1)', '<T>(a = function (): number[] { if (a) /[)]/.test(""); return [] })', '<T>(a = () => { for (;;) { break\n/[)]/.test("") } })', '<T>(a = [.../[)]/.source])',
  '<T>(a: A<B>= /[)]/)', '<T>(a: import("x", { with: { k: /[)]/ } }))', "<T>(a = `${<p>it's</p>}${'}' + `)`}`)", '<T>(a = f(/[)]/))', '<T>(a = x ? /[)]/ : y)', '<T>(a = b + /[)]/)', "<T>(a = f(<p>it's</p>))",
  '<T>(a = <p>)</p> / 2)', '<T>(a: A<B> = /[)]/)', '<T>(a = <p>(</p>, b = <q>)</q>)', '<T>(a = b / (c) / d)', '<T>(a = x, b = /[)]/)',
  // A template literal type nests with no `=` before it: the scan's skip ends at the inner back-tick, and only a template that is whole is skipped (templateSkipIsWhole) — not one with a
  // template in a substitution, behind a string type that holds a brace, or behind a comment that holds one.
  '<T>(a: `${`)`}`)', '<T>(a: `${"}" | `)`}`)', '<T>(a: `${/* } */ `)`}`)',
  // JSX enters a substitution of one through an accessor's body, a constraint or a default, and a quote in its text is no string: the skip that counts the braces of the substitution would
  // end in the wrong place, so a `<` after such a start leaves the template unsaid.
  "<T>(a: `${{ get x() { return <p>it's</p> } y: '}}}' | `)` }}`)", '<T>(a: `${{ get x() { return <p t="\\" u="}}}" /> } y: `)` }}`)', "<T>(a: `${{ set x(v) { <p>it's</p> } y: '}}}' | `)` }}`)",
  "<T>(a: `${<U extends class { m() { return <p>it's</p> } }>() => '}}}' | `)`}`)", "<T>(a: `${(b?: string = <p>it's</p>) => '}}}' | `)`}`)",
  // An accessor's body in a type literal and a type parameter's constraint are read as code by TypeScript with no `=`, `[`, `@` or `import` before them: `get`, `set` and `extends` start
  // an expression too, and a `/`, a `<` or a back-tick after one leaves the scan untrusted.
  '<T>(a: { get x() { return 1 / 2 } })', '<T>(a: { set x(v) { v / 2 } })', '<T>(a: { get x() { return <p>)</p> } })', '<T>(a: { get x() { return <p>(</p> } })',
  '<T>(f: <U extends /x/>() => void)', '<T>(a: { m<U extends /x/>(): void })',
  // A regex after a line comment: the last token is the operator, keyword or bracket before the comment, and the word that the comment ends in is no operand, so the `)` in the regex is no end of the list; a `/` after a
  // block comment, which ends in a `/`, and after a line break with no comment are the same guess, and so is a division after a line comment, which is as valid (slashFollowsAnOperand).
  '<T>(a = 1 + // c\n/[)]/)', '<T>(a = x || // c\n/\\)/)', '<T>(value: T, pattern = /\\s/ || // fallback\n  /\\)/)', '<T>(a: T, re = x && // c1\r\n/(x)/)', '<T>(a = f(// $\n/[)]/))', '<T>(a = 1 + // c\u2028/[)]/)', '<T>(a = x ?? // c\r/[)]/)',
  '<T>(a: <U extends // c\n/x)/>(b: U) => U)', '<T>(a = b // c\n/ (c))', '<T>(a = 1 // c\n/ 2)', '<T>(a = 1 + /* c */ /[)]/)', '<T>(a = 1 +\n/[)]/)',
];
// ... and the heads that hold a default whose first token is a regex or an element, a division of a name or a number, or a template with no substitution: the scan finds the `)` that ends the list
// exactly, so a signature that nothing after it can make an element is code for certain, and a closing tag in a string after it is data.
const EXACT_LIST_HEADS = [
  '<T>(a = /[)]/)', '<T>(a = /\\)/)', "<T>(a = /'/, b = '')", '<T>(a = // c\n  /[)]/)', '<T>(a = /[/*]/)', '<T>(a = /\\/*/)', '<T>(a = /(/)', '<T>(a = /[)(]/)', '<T>(a = /x/*1)', '<T>(a = /x/g)', '<T>(a = /=x/)',
  '<T>(a = <p>)</p>)', "<T>(a = <p>it's</p>)", '<T>(a = <p x="\\" y=")" />)', '<T>(a = <p/>)', '<T>(a = <A.B>)</A.B>)', '<T>(a = <p x={")"}>y</p>)', '<T>(a = <p>{")"}</p>)',
  '<T>(a = `)`)', '<T>(a = `(`, b = `)`)', '<T>(a = `\\``)', '<T>(a = b/(c))', '<T>(a = 1/2)', '<T>(a = b/c/d)',
];
// ... and the lists that hold none of those: a `/` there is in no type, so the text is the element's; text whose parameters fail before a type, a default or a pattern; a list in which
// something may start an expression but no `/`, `<` or back-tick follows, which the scan reads exactly; a template literal type.
const PLAIN_LIST_ELEMENTS = [
  '<span>({done}/{total})</span>', '<p>(see <a href={url}>docs</a>)</p>', '<p>(N/A)</p>', '<p>(see: /docs)</p>', '<p>(<b>x</b>/2)</p>', '<p>(`x ${y}`)</p>', "<p>(it's) b</p>",
  '<span>(press [/] to search)</span>', '<p>(see @/components)</p>', '<p>(? = help, / = search)</p>', '<code>(`${a/b}`)</code>', '<p>(see docs)</p>', '<p>(a.b)</p>',
  '<p>(x = 5)</p>', '<p>(a: [b])</p>', '<p>(a, @b c)</p>', '<p>(Ctrl = \u2318 on Mac)</p>', '<span>(@username)</span>', '<span>([optional])</span>', '<p>(tags: [a, b])</p>', '<button>(import)</button>',
  '<li>(optional, <a href="/docs">see docs</a>)</li>', '<p>(a, `${b/c}`)</p>', '<p>(get started)</p>', '<p>(target: /docs)</p>',
  // A keyword is read as TypeScript reads it at the start of a parameter: `get` and `set` are names there, so a word after one fails the list, and `extends` and `import` are no parameter's name.
  '<p>(get the <b>app</b>)</p>', '<p>(set in <b>Settings</b>)</p>', '<p>(set it to <em>on</em>)</p>', '<p>(extends <code>Base</code>)</p>', '<p>(get help: /docs)</p>', '<p>(import from <b>CSV</b>)</p>',
  '<p>(get it: /docs)</p>', '<p>(of <b>x</b>)</p>', '<p>(type <code>/help</code>)</p>', '<p>(new <b>beta</b>)</p>', '<p>(a, get the <b>app</b>)</p>', '<p>(get: /docs)</p>', '<p>(set: /x)</p>',
  // A word that only ends in `get` or `set` is a name, and starts no accessor.
  '<p>(tip: reset the <b>filter</b>)</p>', '<p>(note: offset in <b>px</b>)</p>', '<p>(hint: widget names/ids)</p>',
  // A label and an element with attributes, or a phrase: in a type the `<` opens type parameters and a name is a type reference, and a second name after either is no type.
  '<small>(Note: <a href="/help">see help</a>)</small>', '<p>(Status: <Badge color="green">OK</Badge>)</p>', '<p>(Owner: <Avatar src={url} />)</p>',
  '<p>(Note: see the <a href="/help">docs</a>)</p>', '<p>(Tip: get the <b>app</b>)</p>',
  // A word before a tag with attributes is a type reference with type arguments to a type, whose first is two names; an `===` is no initializer's `=`.
  '<small>(Note: see <a href="/docs">the docs</a>)</small>', '<p>(Tip: click <a href="/x">here</a>)</p>', '<p>(Note: requires <a href="/x">admin</a> access)</p>',
  '<p>(Status: {status === "ok" ? <b>OK</b> : <i>Down</i>})</p>', '<p>(Status: {status !== "ok" ? <b>Fix</b> : null})</p>', '<p>(Status: {status != "ok" ? <b>Fix</b> : null})</p>',
  // `this` before a word that is not `is`, `this` as a parameter's name, and a lone type and a `,` before what no parameter starts with.
  '<small>(Note: this field is required, <a href="/why">why?</a>)</small>', '<p>(Warning: this action cannot be undone, <a href="/help">learn more</a>)</p>',
  '<p>(Tip: this works best in <a href="/x">Chrome</a>)</p>', '<p>(Note: this is a preview, see <a href="/docs">docs</a>)</p>', '<p>(Type: string, <a href="/x">docs</a>)</p>',
  '<p>(this opens <a href="/x">settings</a>)</p>',
];
// ... and the text in which something may start an expression and a `/`, a `<` or a back-tick follows, which a signature's parameter list shares: the guess — except where the default's first token is a
// regex or an element, a `/` divides a name or a number, or the template has no `${`, which the scan reads exactly (EXACT_INITIALIZER_ELEMENTS).
const INITIALIZER_LIST_ELEMENTS = ['<p>(a = f(/x/))</p>', '<p>(a = (b)/c)</p>', '<p>(a = typeof /x/)</p>', '<p>(a = <b>c</b> / 2)</p>', '<p>(a = `${b}`)</p>', '<p>(a = x ? /y/ : z)</p>', '<p>(a = [/x/])</p>', '<p>(a = b + /x/)</p>'];
const EXACT_INITIALIZER_ELEMENTS = ['<p>(a = /x/)</p>', '<p>(a = b/(c))</p>', '<p>(a = /(x)/)</p>', '<p>(a = <b>c</b>)</p>', '<p>(a = `x`)</p>', '<p>(a = /[)]/)</p>', '<p>(score = 3/5)</p>', '<p>(Status = <Badge>OK</Badge>)</p>',
  '<p>(rate = 4/5 stars)</p>', '<p>(x = 1/2, y = 3/4)</p>', '<p>(a = <b/>)</p>', "<p>(a = <b>it's</b>)</p>", '<p>(a = <b>(c)</b>)</p>', '<p>(a = `)`)</p>'];
test('a parameter list in which an expression may start and a `/`, a `<` or a back-tick follows is a guess unless the scan reads it exactly; one without is read as before', (t) => {
  const pages = [];
  for (const [frameName, frame] of SIGNATURE_FRAMES) {
    for (const head of RISKY_LIST_HEADS) {
      for (const ending of ['', ';\n  m: string', '\n  <U>(y)']) {
        for (const [decoyName, decoy] of Object.entries(DECOYS)) pages.push({ ...signaturePage(frame, head, ending, decoy), label: `${frameName} / ${JSON.stringify(head)} / ${JSON.stringify(ending)} / ${decoyName}` });
      }
    }
  }
  for (const { code, at, label } of pages) assert.deepStrictEqual(earliestAmbiguity(code), [at, 'generic'], label);
  // The heads the scan reads exactly: no guess, the signature is code, the token in the string after it is data and the real call is read.
  const exact = [];
  for (const [frameName, frame] of SIGNATURE_FRAMES) {
    for (const head of EXACT_LIST_HEADS) {
      for (const ending of ['', ';\n  m: string', '\n  <U>(y)']) {
        for (const [decoyName, decoy] of Object.entries(DECOYS)) {
          if (decoyName !== 'double-quoted string') exact.push({ ...signaturePage(frame, head, ending, decoy), label: `${frameName} / ${JSON.stringify(head)} / ${JSON.stringify(ending)} / ${decoyName}` });
        }
      }
    }
  }
  for (const { code, label } of exact) {
    assert.deepStrictEqual(ambiguities(code), [], label);
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.start), [code.indexOf('PAGEREF_detail')], `${label}: the token in the decoy is stray, and the real call is not`);
    assert.deepStrictEqual(navReferencedKeys(code), ['detail'], label);
  }
  const call = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
  for (const element of [...PLAIN_LIST_ELEMENTS, ...EXACT_INITIALIZER_ELEMENTS]) assert.deepStrictEqual(strayPageRefs(`const e = ${element};\n${call};\n`), [], element);
  for (const element of INITIALIZER_LIST_ELEMENTS) assert.deepStrictEqual(earliestAmbiguity(`const e = ${element};\n${call};\n`), [10, 'generic'], element);
  assert.deepStrictEqual(opensTypeParameters('<T>(x: `a${string}`) => T', 0), { generic: true, ambiguity: null }, 'a template literal type is skipped whole');
  // ... and so is one in whose substitution something may start an expression with no `<` after it: no JSX is in it, and its strings are strings.
  for (const head of ["<T>(a: `${T extends string ? 'a' : 'b'}`) => T", '<T>(a: `${T[number]}`) => T', "<T>(a: `${T extends 'a' ? 1 : 2}`, b: T) => T", '<T>(a: `x${A extends B ? C : D}`) => T', '<T>(a: `${keyof T & string}`) => T',
    '<T>(key: `${T extends string ? Capitalize<T> : never}`) => void']) {
    assert.deepStrictEqual(opensTypeParameters(head, 0), { generic: true, ambiguity: null }, head);
  }
  // A `<` before anything that may start an expression is a type's (`Lowercase<T>`): the skip stays whole and the scan finds the arrow, so the head is read as the type it is — a guess
  // still, for the element reading of the same text holds a container that is not read.
  assert.deepStrictEqual(opensTypeParameters('<T>(a: `${Lowercase<T>}`) => T', 0), { generic: true, ambiguity: 'generic' });
  // The parameters are read up to their type, default, pattern or decorator; what else follows a name is no parameter's. A keyword may be a modifier, and a character beyond ASCII or a
  // backslash may go on with the name: those end the reading, and the colon after the list leaves both readings. A type that opens type parameters with two names fails the list too.
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  const FAILING_LISTS = ['see docs', 'a b', 'a.b', 'a?b', 'a!', 'a, b c', 'a, ...b c', 'a\u00a0b', 'a /* c */ b', 'a\nb', 'a, 1', 'a, "b"', 'a, <b>', 'Note: <a href="/x">y</a>', 'a: <b c>', 'a?: <b c d>', 'a, b: < c /* d */ e>'];
  for (const list of FAILING_LISTS) assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): x</T>`, 0), ELEMENT, JSON.stringify(list));
  // A `/` in the list before anything that may start an expression is in no type, so the element is certain even where a comment after the `)` would leave both readings.
  for (const text of ['<T>(x: a/b); // c </T>', '<T>(see: /docs); // c </T>', '<T>({a}/{b}); // c </T>']) assert.deepStrictEqual(opensTypeParameters(text, 0), ELEMENT, JSON.stringify(text));
  for (const list of ['a', 'a?', 'a, b', '...a', 'public x', 'readonly x', 'static x', 'this', 'a\u00e9', 'a\\u0062', 'a, {b}', 'a, @d b', 'a, \u00e9', 'a: <const b>() => b', 'a: <in b>() => b',
    'a: <out b>() => b', 'a: <private b>() => b', 'a: <b extends c>() => b', 'a: <b, c>() => b', 'a: <b = c>() => b', 'a: <b\u00e9 c>() => b']) assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): x</T>`, 0), GUESS, JSON.stringify(list));
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  // The double-quoted decoy holds the call's own double quotes, so it parses in no frame; the others parse everywhere.
  for (const { code, at, label } of [...pages, ...exact].filter((page, index) => index % 5 === 0 && !page.label.endsWith('/ double-quoted string'))) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses ${label}`);
    assert.ok(!isElement(readingAt(ts, source, at)), `${label}: TypeScript reads a signature`);
  }
  const declared = 'declare const done: number, total: number, url: string, a: any, b: any, c: any, y: any, x: any, rate: any, score: any, Status: any;\n';
  for (const element of [...PLAIN_LIST_ELEMENTS, ...EXACT_INITIALIZER_ELEMENTS, ...INITIALIZER_LIST_ELEMENTS]) assertTsParses(ts, `${declared}const e = ${element};`, element);
  for (const list of FAILING_LISTS) {
    for (const code of [`interface I { <T>(${list}) }`, `type F = <T>(${list}) => void;`]) assert.ok(parseDiagnosticMessages(ts, code).length > 0, `TypeScript rejects ${JSON.stringify(code)}`);
  }
});

// `get` and `set` start an accessor, whose body is code, only before its name: a `[`, a name or a keyword, a string, a number or a `#` name (canFollowGetOrSetKeyword in TypeScript's parser).
// Before anything else each is a name — a property's, a method's, a parameter's — and starts nothing, so a `/` after it in the list is in no type, and the element is certain.
const ACCESSOR_MEMBERS = [
  '{ get x(): T }', '{ get [k](): T }', "{ get 'x'(): T }", '{ get "x"(): T }', '{ get 1(): T }', '{ get $x(): T }', '{ get _x(): T }', '{ get \\u0078(): T }', '{ get \u00e9(): T }',
  '{ get\n  x(): T }', '{ get /* c */ x(): T }', '{ get .5(): T }', '{ get #x(): T }', '{ set x(v: T) }', '{ set\n  x(v: T) }',
];
const NAMED_MEMBERS = ['{ get: T }', '{ get?: T }', '{ get(): T }', '{ get<U>(): U }', '{ get, x: T }', '{ get; x: T }', '{ get }', '{ set: T }', '{ set(v: T): void }', '{ get /* c */ : T }'];
test('`get` and `set` start an accessor only before its name, as TypeScript reads them; before anything else they are a name and start nothing', (t) => {
  for (const member of ACCESSOR_MEMBERS) assert.deepStrictEqual(opensTypeParameters(`<T>(a: ${member}, y/z): x</T>`, 0), { generic: false, ambiguity: 'generic' }, member);
  for (const member of NAMED_MEMBERS) assert.deepStrictEqual(opensTypeParameters(`<T>(a: ${member}, y/z): x</T>`, 0), { generic: false, ambiguity: null }, member);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const memberKind = (member) => {
    const source = cleanSourceFile(ts, `declare const k: 'a'; type T = 1; type L = ${member};`);
    assert.ok(source, `TypeScript parses ${JSON.stringify(member)}`);
    let kind = null;
    const visit = (node) => {
      if (kind === null && ts.isTypeLiteralNode(node)) kind = ts.SyntaxKind[node.members[0].kind];
      ts.forEachChild(node, visit);
    };
    visit(source);
    return kind;
  };
  for (const member of ACCESSOR_MEMBERS) assert.ok(['GetAccessor', 'SetAccessor'].includes(memberKind(member)), `an accessor: ${JSON.stringify(member)}`);
  for (const member of NAMED_MEMBERS) assert.ok(['PropertySignature', 'MethodSignature'].includes(memberKind(member)), `a name: ${JSON.stringify(member)}`);
});

// parameterSyntaxFails reads a keyword at the start of a parameter as TypeScript's parser reads it there (parseParameterWorker): a modifier before the name ends the reading, as `this` does;
// a keyword that is no parameter's name fails the list, so only the element compiles; every other keyword is a name, and what follows it decides. Measured here over every keyword TypeScript
// has, in a call signature, a construct signature and a function type, so a keyword a later TypeScript adds is classed before it is trusted.
test('a keyword at the start of a parameter is a modifier, no name or a name, as TypeScript reads it there, and the lexer reads the list by that class', (t) => {
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  for (const [list, expected] of [
    ['get the app', ELEMENT], ['set in Settings', ELEMENT], ['extends Base', ELEMENT], ['import from CSV', ELEMENT], ['of x', ELEMENT], ['type x', ELEMENT], ['new x', ELEMENT], ['new', ELEMENT],
    ['import', ELEMENT], ['extends', ELEMENT], ['a, get the app', ELEMENT], ['a, extends', ELEMENT], ['public x', GUESS], ['async x', GUESS], ['this x', ELEMENT], ['get', GUESS], ['type', GUESS],
    ['a, set', GUESS], ['a, in x', GUESS],
    // A word that an escape or a letter beyond ASCII goes on with is another name (`new\u0078` is `newx`): it ends the reading before it is classed.
    ['new\\u0078', GUESS], ['new\u00e9', GUESS], ['a, extends\u00e9 x', GUESS],
    // `default` is a modifier before what it can head — `interface`, `class`, `function`, `abstract`, `async` or a decorator — and no parameter's name before anything else.
    ['default interface', GUESS], ['default @d x', GUESS], ['default\ninterface', GUESS], ['a, default interface', GUESS], ['default x', ELEMENT], ['default: x', ELEMENT], ['default', ELEMENT],
  ]) assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): x</T>`, 0), expected, list);
  // The classes as measured (the oracle half below measures them again, over every keyword): the lexer stops at a modifier, fails the list at a word that is no name, and reads on after a name.
  const MODIFIERS = ['abstract', 'accessor', 'async', 'declare', 'export', 'in', 'out', 'override', 'private', 'protected', 'public', 'readonly', 'static'];
  const NO_NAMES = ['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import',
    'instanceof', 'new', 'null', 'return', 'super', 'switch', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with'];
  for (const word of MODIFIERS) assert.deepStrictEqual(opensTypeParameters(`<T>(${word} x): x</T>`, 0), GUESS, `a modifier: ${word}`);
  for (const word of NO_NAMES) assert.deepStrictEqual(opensTypeParameters(`<T>(a, ${word}): x</T>`, 0), ELEMENT, `no name: ${word}`);
  for (const word of ['get', 'set', 'of', 'type', 'let', 'await', 'yield', 'as', 'from', 'is', 'keyof', 'infer', 'module', 'namespace', 'satisfies', 'implements', 'interface', 'package']) {
    assert.deepStrictEqual([opensTypeParameters(`<T>(${word}): x</T>`, 0), opensTypeParameters(`<T>(${word} x): x</T>`, 0)], [GUESS, ELEMENT], `a name: ${word}`);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the classes');
  const frames = [(list) => `interface I { <T>(${list}): string }`, (list) => `interface C { new <T>(${list}): string }`, (list) => `type F = <T>(${list}) => string;`];
  const parses = (list) => frames.map((frame) => parseDiagnosticMessages(ts, frame(list)).length === 0);
  const everywhere = (list) => parses(list).every(Boolean);
  const nowhere = (list) => !parses(list).some(Boolean);
  const keywords = [];
  for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind += 1) keywords.push(ts.tokenToString(kind));
  assert.ok(keywords.length >= 80, `only ${keywords.length} keywords`);
  const modifiers = [];
  const noNames = [];
  const unclassed = [];
  for (const word of keywords) {
    const alone = opensTypeParameters(`<T>(${word}): x</T>`, 0);
    const before = opensTypeParameters(`<T>(${word} x): x</T>`, 0);
    if (word === 'this') {
      // A name like any other: TypeScript checks only in its checker that it stands first, and a name after it fails.
      assert.ok(everywhere('this') && everywhere('this: T') && everywhere('a, this') && nowhere('this x'), '`this` is a parameter\'s name');
      assert.deepStrictEqual([alone, before], [GUESS, ELEMENT], 'this');
    } else if (everywhere(`${word} x`)) {
      modifiers.push(word);
      assert.deepStrictEqual(before, GUESS, `${word} is a modifier to TypeScript: the lexer stops at it`);
    } else if (['', ': T', '?', '?: T'].every((rest) => everywhere(`${word}${rest}`) && everywhere(`a, ${word}${rest}`)) && nowhere(`${word} x`)) {
      assert.deepStrictEqual([alone, before], [GUESS, ELEMENT], `${word} is a name to TypeScript: the lexer reads on after it`);
    } else if (nowhere(word) && nowhere(`${word}: T`) && nowhere(`${word} x`)) {
      noNames.push(word);
      assert.deepStrictEqual([alone, before], [ELEMENT, ELEMENT], `${word} is no parameter's name to TypeScript: the lexer fails the list`);
    } else {
      unclassed.push(word);
    }
  }
  assert.deepStrictEqual(unclassed, [], 'a keyword that is neither a modifier, a name nor no name in all three places');
  assert.deepStrictEqual([modifiers.sort(), noNames.sort()], [[...MODIFIERS].sort(), [...NO_NAMES].sort()], 'the lists above are the classes TypeScript has');
  // Before every keyword and a decorator too, so that a word that is a modifier only before some (`default interface`, `default @d x`) is never read as failing the list.
  const misread = [];
  for (const word of keywords) {
    for (const follower of [...keywords, '@d x', 'x']) {
      const list = `${word} ${follower}`;
      if (!parses(list).some(Boolean)) continue;
      const read = opensTypeParameters(`<T>(${list}): x</T>`, 0);
      if (!read.generic && read.ambiguity === null) misread.push(list);
    }
  }
  assert.deepStrictEqual(misread, [], 'a parameter list that TypeScript parses is read as no list');
});

// `extends` starts an expression only where a type parameter's constraint may be one: before a token that starts no type (parseTypeParameter reads a type where
// `isStartOfType() || !isStartOfExpression()`). A conditional type's `extends` is always followed by a type, so the `<` of a type after it is no JSX, and the template that holds it is whole.
const EXPRESSION_CONSTRAINTS = ['/x/', 'class {}', 'super.x', 'delete x', '~x', '-x', '@d class {}', '#x'];
const TYPE_CONSTRAINTS = ['string', 'Array<string>', '{ a: 1 }', "'a'", '1', '`x`', '<V>() => V', '| A', '& A', '!x', '?x', '*', 'typeof x', 'new () => X', 'function', 'this', 'true', 'null', '\u00e9', 'x.y', '.5'];
test('`extends` starts an expression only before what starts no type, as TypeScript reads a constraint; a conditional type holds none', (t) => {
  for (const c of EXPRESSION_CONSTRAINTS) assert.deepStrictEqual(opensTypeParameters(`<T>(a: <U extends ${c}>() => U, y/z): x</T>`, 0), { generic: false, ambiguity: 'generic' }, c);
  for (const c of TYPE_CONSTRAINTS) assert.deepStrictEqual(opensTypeParameters(`<T>(a: <U extends ${c}>() => U, y/z): x</T>`, 0), { generic: false, ambiguity: null }, c);
  const conditional = "declare const f: <T>(key: `${T extends string ? Capitalize<T> : never}`) => void;";
  assert.deepStrictEqual(opensTypeParameters(conditional, conditional.indexOf('<')), { generic: true, ambiguity: null }, 'a conditional template literal type');
  assert.deepStrictEqual(strayPageRefs(`${conditional}\nnavigateTo({pageType:"generative",pageId:"PAGEREF_detail"});\n`), [], 'and the call after it is read');
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const constraintOf = (c) => {
    const source = cleanSourceFile(ts, `type F = <U extends ${c}>() => U;`);
    assert.ok(source, `TypeScript parses <U extends ${c}>`);
    let found = null;
    const visit = (node) => {
      if (found === null && ts.isTypeParameterDeclaration(node) && node.name.text === 'U') found = node;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };
  for (const c of EXPRESSION_CONSTRAINTS) assert.ok(constraintOf(c).expression, `an expression: <U extends ${c}>`);
  for (const c of TYPE_CONSTRAINTS) assert.ok(!constraintOf(c).expression && constraintOf(c).constraint, `a type: <U extends ${c}>`);
  assert.ok(cleanSourceFile(ts, conditional), 'the conditional template literal type parses');
});

// typeStartFails reads a parameter's type to its second token. After a type reference a name is TS1005 unless the first word takes a type after it (`keyof T`) or the second is a
// conditional type's `extends`; after the first type parameter of a generic function type only `,`, `>`, `=` and `extends` may follow, unless the first word is a modifier, which
// TypeScript parses there whatever it is (`<private x>`). So JSX text that labels a phrase or an element, `(Note: see the <a href="/x">docs</a>)`, is no parameter list.
test('a parameter type that fails at its second token fails the list, wherever TypeScript rejects every signature that holds it', (t) => {
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  for (const [list, expected] of [
    ['Note: see the <a href="/x">docs</a>', ELEMENT], ['Tip: get the <b>app</b>', ELEMENT], ['a: string number', ELEMENT], ['a, b?: x y', ELEMENT], ['a: x /* c */\n  y', ELEMENT], ['a: <b c>', ELEMENT],
    ['a: keyof T', GUESS], ['a: typeof x', GUESS], ['a: readonly T[]', GUESS], ['a: unique symbol', GUESS], ['a: infer U', GUESS], ['a: asserts x', GUESS], ['a: new () => T', GUESS],
    ['a: A extends B ? C : D', GUESS], ['a: <private x>() => x', GUESS], ['a: <static x>() => x', GUESS], ['a: <in out x>() => x', GUESS], ['a: x\u00e9 y', GUESS], ['a: x\\u0079 z', GUESS],
    ['a: A.B c', GUESS], ['a: 1 2', GUESS],
    // `this is` is a type predicate in any type, with trivia or a comment between the words; anything else after `this` is no type either way, and is left to the scan.
    ['a: this is string', GUESS], ['a?: this is T', GUESS], ['...a: this is T', GUESS], ['x, a: this is T', GUESS], ['a: this /* c */ is T', GUESS], ['a: this\u00a0is T', GUESS], ['a: Foo<this is T>', GUESS],
    ['a: this is keyof T', GUESS], ['a: this field is required', ELEMENT], ['a: this is a preview', ELEMENT], ['a: this is how <a href="/x">it</a>', ELEMENT], ['a: this\nis T', ELEMENT], ['a: this /*\n*/ is T', ELEMENT],
    // 	his is a parameter's name too, and a type that is one name and a `,` leaves the next parameter to be read as the first was.
    ['this opens <a href="/x">settings</a>', ELEMENT], ['this', GUESS], ['this: T', GUESS], ['a, this', GUESS], ['this, a', GUESS],
    ['Type: string, <a href="/x">docs</a>', ELEMENT], ['a: T, b c', ELEMENT], ['a: string, 1', ELEMENT], ['a: T, b', GUESS], ['a: T,', GUESS], ['a: T, ...b', GUESS], ['a: T[], b c', GUESS], ['a: T, b: U, c d', ELEMENT],
    // A type reference's first type argument is a type, read the same way.
    ['Note: see <a href="/docs">the docs</a>', ELEMENT], ['Tip: click <a href="/x">here</a>', ELEMENT], ['a: Foo<b c>', ELEMENT], ['a: Foo<<b c>() => b>', ELEMENT], ['a: Foo < /* c */ b c>', ELEMENT],
    ['a: Array<keyof T>', GUESS], ['a: Foo<T extends U ? X : Y>', GUESS], ['a: Foo<<T>() => T>', GUESS], ['a: Foo<infer U>', GUESS], ['a: Foo<a, b c>', GUESS], ['a: Foo<<private x>() => x>', GUESS],
  ]) assert.deepStrictEqual(opensTypeParameters(`<T>(${list}): x</T>`, 0), expected, list);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  const frames = [(list) => `interface I { <T>(${list}): string }`, (list) => `interface C { new <T>(${list}): string }`, (list) => `type F = <T>(${list}) => string;`];
  const keywords = [];
  for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind += 1) keywords.push(ts.tokenToString(kind));
  const words = [...keywords, 'x', 'Note', 'see'];
  const unsound = [];
  let failed = 0;
  // The lexer reads two names; what follows them may complete a type that the pair alone does not (`this is` needs the type after it), so each list is tried with a few endings.
  const shapes = [(pair) => pair, (pair) => `<${pair}>() => void`, (pair) => `Foo<${pair}>`, (pair) => `T, ${pair}`];
  for (const first of words) {
    for (const second of words) {
      for (const shape of shapes) {
        for (const ending of ['', ' T', ' T ? T : T', '[]']) {
          const list = `x: ${shape(`${first} ${second}${ending}`)}`;
          const read = opensTypeParameters(`<T>(${list}): x</T>`, 0);
          if (read.generic || read.ambiguity !== null) continue;
          failed += 1;
          if (frames.some((frame) => parseDiagnosticMessages(ts, frame(list)).length === 0)) unsound.push(list);
        }
      }
    }
  }
  assert.deepStrictEqual(unsound, [], 'a list read as no list that TypeScript parses as one');
  assert.ok(failed >= 60000, `only ${failed} lists were read as no list`);
});

// ─── JSX text that starts with a parenthesis and a label, where the list that the text would be fails ───────────────────────────────────────────────────────────
//
// A hint after a label is JSX text: `<p>(Size: 10 MB max, <a href="/x">upgrade</a>)</p>`. In a type the same characters are a parameter list, `Size: 10` and then more, and a call after the element was refused while the
// text could be one. Each text below is a list that TypeScript rejects in a call signature, a construct signature and a function type alike — the label is a parameter's name, and what follows its colon is a type that
// fails at its second token — so only the element compiles, and the lexer says so (typeStartFails, genericFunctionTypeFollows):
//   a number and a name   `10 MB`           a number literal is a type, which ends there; a name after it is TS1005 unless it is a conditional type's `extends`
//   an object type        `{user.name}`     a member is a name and then `?`, `:`, `(`, `<`, `,`, `;`, the `}` or a line's end; a `.` or an operator after it is TS1131
//   `new`                 `new <a href=`    a constructor type is `new`, type parameters if a `<` follows, and a `(`: anything else after `new` is TS1005
//   `import`              `import <a href=` an import type is `import` and a `(`: anything else after it is TS1005
//   an `=`                `use <code>=</code>`   the `=` after the type `use<code>` is an initializer's, and no expression starts with `</` (TS1109)
const LIST_FRAMES = [(list) => `interface I { <T>(${list}): string }`, (list) => `interface C { new <T>(${list}): string }`, (list) => `type F = <T>(${list}) => string;`, (list) => `interface I { <T>(${list}) }`];
const readsAsNoList = (list) => {
  const read = opensTypeParameters(`<T>(${list}): x</T>`, 0);
  return !read.generic && read.ambiguity === null;
};
const FAILING_LIST_TEXTS = [
  ['a number and a name', 'Size: 10 MB max, <a href="/x">upgrade</a>', /',' expected/],
  ['an object type whose first member is no member', 'Name: {user.name}, <a href={profile}>edit</a>', /Property or signature expected/],
  ['`new` and type parameters that fail', 'Mode: new <a href="/x">beta</a>', /',' expected/],
  ['`import` and no parenthesis', 'Hint: import <a href="/x">docs</a>', /'\(' expected/],
  ['an `=` and a closing tag', 'Tip: use <code>=</code>', /Expression expected/],
];
// The page an author writes: the hint is in the component, and a button navigates to another page.
const hintPage = (text) => `import * as React from "react";\n\nexport default function UploadPage() {\n  const open = () => navigateTo({ pageType: "generative", pageId: "PAGEREF_detail" });\n  return (\n    <div>\n      <p>${text}</p>\n      <button onClick={open}>Open</button>\n    </div>\n  );\n}\n`;
test('JSX text that starts with a parenthesis and a label is an element, for certain, where the list it would be fails: a number and a name, an object type that is none, `new`, `import`, an `=` and a closing tag', (t) => {
  for (const [what, list] of FAILING_LIST_TEXTS) {
    assert.deepStrictEqual(opensTypeParameters(`<p>(${list})</p>`, 0), ELEMENT, what);
    assert.strictEqual(readsAsNoList(list), true, what);
    // The page resolves: no guess, the one real call is read, its token is the page id and nothing is left over.
    const page = hintPage(`(${list})`);
    assert.deepStrictEqual(ambiguities(page), [], `${what}: no guess`);
    assert.deepStrictEqual(strayPageRefs(page), [], `${what}: no token is left`);
    assert.deepStrictEqual(navReferencedKeys(page), ['detail'], `${what}: the call is read`);
    assert.deepStrictEqual(pageStructureProblems(page), [], `${what}: a complete page`);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const [what, list, message] of FAILING_LIST_TEXTS) {
    for (const frame of LIST_FRAMES) assert.match(parseDiagnosticMessages(ts, frame(list)).join('\n'), message, `${what}: TypeScript rejects ${frame(list)}`);
    const source = cleanSourceFile(ts, hintPage(`(${list})`));
    assert.ok(source, `${what}: TypeScript parses the page`);
    assert.ok(isElement(readingAt(ts, source, hintPage(`(${list})`).indexOf('<p>'))), `${what}: and reads an element`);
  }
});

// What each rule reads as no list, and what it leaves: every list is put in a call signature, a construct signature and a function type, and TypeScript says which parse. A list read as no list is rejected in all of
// them; a list that TypeScript parses is never read so. The rows in GUESSED are lists that parse, or that no rule here reads (a number with an exponent or a radix, a name beyond ASCII, a string).
const LIST_RULES = {
  number: {
    failing: ['Size: 10 MB', 'Size: 10 MB max, <a href="/x">upgrade</a>', 'Size: -5 px', 'Size: - 5 px', 'Size: -\n5 px', 'Size: 1.5 GB', 'Size: 0 items', 'Size: 007 MB', 'Size: 10\nMB', 'Size: 10\u00a0MB', 'Size: 10\u0085MB', 'Size: 10\u2028MB',
      'Size: 10/* c */MB', 'Size: 10 // c\nMB', 'a, b: 10 MB', 'a: this is 10 MB', 'a: Foo<10 MB>', 'a: Foo<10 MB, c>', 'Size: 10 in', 'Size: 10 is', 'Size: 10 as', 'Size: 10 keyof', 'Size: 10 new', 'Size: 10 of x'],
    guessed: ['Size: 10', 'Size: 10 extends X ? 1 : 2', 'Size: 10\nextends X ? 1 : 2', 'Size: 10 | 20', 'Size: 10[]', 'Size: 10 & X', 'Size: 10, b', 'Size: -10 | 5', 'Size: 10MB', 'Size: 0x1F MB', 'Size: 1e3 MB', 'Size: 1_000 MB',
      'Size: 10n MB', 'Size: .5 MB', 'Size: 10. MB', 'Size: 1.5.2 MB', 'Size: 10 MB\u00e9', 'Size: 10 \\u004dB', 'Size: 10 \u00e9', 'Size: "10" MB', 'Size: +10 MB', 'Size: --10 MB'],
  },
  'object type': {
    failing: ['Name: {user.name}', 'Name: {a.b.c}', 'Name: { a . b }', 'Name: {a\n.b}', 'Name: {a /* c */ . b}', 'Name: {a // c\n.b}', 'Name: {count + 1}', 'Name: {a - b}', 'Name: {a * b}', 'Name: {a % b}', 'Name: {a & b}', 'Name: {a | b}',
      'Name: {a ^ b}', 'Name: {a!}', 'Name: {a ~ b}', 'Name: {a / b}', 'Name: {this.x}', 'Name: {readonly.x}', 'Name: {get.x}', 'Name: {set + 1}', 'Name: {items.length}', 'Name: {new.x}', 'Name: {a.}', 'Name: {a...b}',
      'Name: {a.b}, <a href={profile}>edit</a>', 'a, b: {c.d}', 'a: this is {c.d}', 'a: Foo<{c.d}>'],
    guessed: ['Name: {count}', 'Name: {a: T}', 'Name: {a?: T}', 'Name: {a(): T}', 'Name: {a<T>(): T}', 'Name: {a, b}', 'Name: {a; b}', 'Name: {a\nb}', 'Name: {readonly a: T}', 'Name: {readonly .5: T}', 'Name: {get .5(): T}', 'Name: {a\n.5}',
      'Name: {a .5}', 'Name: {a = 1}', 'Name: {a?.b}', 'Name: {"a".b}', 'Name: {1.b}', 'Name: {\u00e9.x}', 'Name: {\\u0061.x}', 'Name: {...a}', 'Name: {[k]: T}', 'Name: {}', 'Name: { }', 'Name: {a b}', 'Name: {a = b.c}'],
  },
  new: {
    failing: ['Mode: new feature', 'Mode: new', 'Mode: new <a href="/x">beta</a>', 'Mode: new <a b>', 'Mode: new <a href=', 'Mode: new, b', 'Mode: new = 1', 'Mode: new.target', 'Mode: new\nfeature', 'Mode: new /* c */ feature', 'Mode: new 1',
      'Mode: new "x"', 'a, b: new c', 'a: this is new c', 'a: Foo<new c>', 'Mode: new <a b="c">', 'Mode: new [x]', 'Mode: new { a: T }'],
    guessed: ['Mode: new () => T', 'Mode: new (x: T) => T', 'Mode: new <T>() => T', 'Mode: new <T>(x: T) => T', 'Mode: new <T, U>() => T', 'Mode: new <const T>() => T', 'Mode: new <T extends X>() => T', 'Mode: new <T = X>() => T', 'Mode: new\n() => T',
      'Mode: new /* c */ () => T', 'Mode: new <in T>() => T', 'Mode: new <private x>() => x', 'Mode: new\\u0078', 'Mode: new\u00e9', 'Mode: newx', 'Mode: abstract new () => T', 'Mode: typeof new', 'Mode: new<T>() => T', 'Mode: new <a.b c>'],
  },
  import: {
    failing: ['Hint: import <a href="/x">docs</a>', 'Hint: import from CSV', 'Hint: import', 'Hint: import.meta', 'Hint: import, b', 'Hint: import\nx', 'Hint: import /* c */ x', 'Hint: import <a>', 'Hint: import = 1', 'Hint: import {a}', 'a, b: import c',
      'a: this is import c', 'a: Foo<import c>', 'Hint: import "x"', 'Hint: import 1'],
    guessed: ['Hint: import("x")', 'Hint: import ("x")', 'Hint: import\n("x")', 'Hint: import /* c */ ("x")', 'Hint: typeof import("x")', 'Hint: import("x").A<B>', 'Hint: import("x", { with: { k: "v" } })', 'Hint: imported',
      'Hint: import\u00e9', 'Hint: import\\u0078'],
  },
  'equals and a closing tag': {
    failing: ['Tip: use <code>=</code>', 'a = </x>', 'a: T = </x>', 'a?: T = </x>', 'a: A<B>=</x>', 'a: A<B> = </x>', 'a, b = </x>', 'a = /* c */ </x>', 'a =\n</x>', 'a = // c\n</x>', 'a: <U = </x>>() => U', 'a: { b: T } = </x>',
      'a = </ x>', 'a = </>', 'a = \u00a0</x>', 'a = \u0085</x>', 'Tip: <b>a</b> <code>=</code> <b>b</b>', 'a: x<=</c>'],
    guessed: ['a = </* c */ T,>(x) => x', 'a = </* c */ x>', 'a = <b>=</b>', 'a = <></>', 'a = < /x>', 'a = <b>x</b>', 'a = x</x>', 'a = 1 </x>', 'a: A<B> = x'],
  },
};
test('each rule that reads a list as no list reads the lists it is meant for, and no list that TypeScript parses', (t) => {
  for (const [rule, { failing, guessed }] of Object.entries(LIST_RULES)) {
    for (const list of failing) assert.strictEqual(readsAsNoList(list), true, `${rule}: ${JSON.stringify(list)} is no list`);
    for (const list of guessed) assert.strictEqual(readsAsNoList(list), false, `${rule}: ${JSON.stringify(list)} is not read as no list`);
  }
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  let parsing = 0;
  for (const [rule, { failing, guessed }] of Object.entries(LIST_RULES)) {
    for (const list of failing) for (const frame of LIST_FRAMES) assert.ok(parseDiagnosticMessages(ts, frame(list)).length > 0, `${rule}: TypeScript rejects ${JSON.stringify(frame(list))}`);
    // The lists the rule leaves are the ones it must: they include lists that parse (the property is not vacuous), each in some frame.
    for (const list of guessed) if (LIST_FRAMES.some((frame) => parseDiagnosticMessages(ts, frame(list)).length === 0)) parsing += 1;
  }
  assert.ok(parsing >= 40, `only ${parsing} of the lists that are left parse in TypeScript`);
});

// The same, as a sweep over generated variants: the words (every keyword TypeScript has, and names), white space of every kind TypeScript skips between two tokens, comments, line breaks, letters beyond ASCII and
// escapes, the endings that could complete a list. Wherever the lexer reads a list as no list, TypeScript rejects it in all of the frames: a list that parses and is read as no list would be read as JSX text, and the
// text of the type after it as an element's.
test('sweep (TypeScript parser): a list that a rule reads as no list is rejected by TypeScript in a call signature, a construct signature and a function type', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const keywords = [];
  for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind += 1) keywords.push(ts.tokenToString(kind));
  const words = [...keywords, 'MB', 'max', 'x', 'user', 'count', 'a1', '$a', '_a', '\u00e9', '\u03a9mega', '\\u0078'];
  const space = [' ', '\n', '\t', '\u00a0', '\u0085', '\u200b', '\u2028', '\ufeff', '/* c */', ' /* c\n */ ', ' // c\n ', '\r\n', ''];
  const lists = new Map();
  const add = (family, list) => { if (!lists.has(list)) lists.set(list, family); };
  // A number and a word: every word after a few numbers and every white space after each of them.
  const numbers = ['10', '1.5', '0', '-10', '- 10', '-1.5', '007', '1e3', '0x1F', '10n', '1_000', '.5', '10.', '1.5.2', '+10'];
  for (const number of numbers) for (const word of words) add('number', `Size: ${number} ${word} max, <a href="/x">upgrade</a>`);
  for (const number of ['10', '-5', '1.5']) for (const gap of space) for (const word of ['MB', 'extends', 'in', 'new']) for (const tail of ['', ' T ? 1 : 2', ', b', '[]']) add('number', `Size:${gap}${number}${gap}${word}${tail}`);
  // An object type: every name before each character that may follow it, with each ending.
  const junk = ['.', '+', '-', '*', '%', '&', '|', '^', '!', '~', '/', '?', ':', '(', '<', ',', ';', '=', '[', '>', '?.', '...', '.5', '..', '=>', '#', '"x"', '5', '{'];
  const endings = ['}', ' b }', ': T }', '5 }', '.5: T }', '(): T }', '"x" }', '[k: string]: T }'];
  for (const name of words) for (const j of junk) for (const end of ['}', ' b }']) add('object type', `Name: {${name}${j}${end}`);
  for (const gap of [' ', '\n', '/* c */', '\u00a0', '']) for (const name of ['a', 'readonly', 'get', 'set', 'new', 'static', 'break']) for (const j of junk) for (const end of endings) add('object type', `Name: {${gap}${name}${gap}${j}${end}`);
  // `new` and `import`, with everything that may follow them.
  const follows = [...words.filter((word) => !word.startsWith('\\')), '<a href="/x">beta</a>', '<T>', '<T,>', '<T extends X>', '<a b>', ')', ',', '=', '[', '{', '(', '()', '(x)', '(x: T) => T', '<T>(x: T) => T', '<T>() => T', '("x")', '(x, y)',
    '.meta', '*', '/', '|', '&', '?', ':', '...', '1', '"x"', '`x`'];
  for (const head of ['new', 'import', 'abstract new', 'typeof import', 'keyof new']) {
    for (const gap of [' ', '\n', '/* c */', '\u00a0', '']) for (const follow of follows) {
      if (gap === '' && /^[A-Za-z0-9_$\u00e9\u03a9]/.test(follow)) continue;
      for (const tail of ['', ' end']) add(head, `Mode: ${head}${gap}${follow}${tail}`);
    }
  }
  // An `=` and a closing tag, in every place a default stands.
  for (const gap of space) for (const before of ['a = ', 'a: T = ', 'a?: T = ', 'a: A<B>=', 'a, b =', 'Tip: use <code>=', 'a: <U = ', 'a: x<=', 'a: { b: T } = ', '{ a }: P = ']) {
    for (const tag of ['</code>', '</x>', '</ x>', '</>', '</* c */ T,>(x) => x', '</* c */ x>', '< /x>', '<b>=</b>', '<b>x</b>', '<></>', '</x', '</']) add('equals', `${before}${gap}${tag}`);
  }
  const claimed = new Map();
  const unsound = [];
  for (const [list, family] of lists) {
    if (!readsAsNoList(list)) continue;
    claimed.set(family, (claimed.get(family) || 0) + 1);
    if (LIST_FRAMES.some((frame) => parseDiagnosticMessages(ts, frame(list)).length === 0)) unsound.push(JSON.stringify(list));
  }
  t.diagnostic(`${lists.size} lists; read as no list: ${[...claimed].map(([family, n]) => `${family} ${n}`).join(', ')}`);
  assert.deepStrictEqual(unsound.slice(0, 8), [], `${unsound.length} lists that TypeScript parses are read as no list`);
  for (const [family, least] of [['number', 800], ['object type', 3000], ['new', 500], ['import', 500], ['equals', 400]]) assert.ok((claimed.get(family) || 0) >= least, `${family}: only ${claimed.get(family) || 0} lists were read as no list`);
});

// ─── A default value that the scan reads exactly ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// The parenthesis scan of a parameter list reads a regex, JSX and a statement as code, so once a default value may hold one the `)` it finds may be another, and the list is a guess (`interface I { <T>(a = /[)]/); … }`).
// Three things are read exactly, because TypeScript reads them one way: the first token of a default is a regex if it is a `/` (an expression starts after the `=` and nothing is there to divide), which ends at its
// own `/` on its line, and an element if it is a `<` that the arrow rule leaves one, which ends at its closing tag; a `/` after a name or a number divides in an expression; and a template with no `${` holds only its own
// text. The `=` must be an initializer's, so no `<` stands before it (it may be a type parameter's default, where a `<` opens a function type), and a `{` before the `/` may open a function body, where a statement
// starts. A regex that its line does not close is unterminated (TS1161), and an `=` before `</` is no default at all (TS1109). EXACT_DEFAULTS and UNREAD_DEFAULTS are in helpers/angle-frames.js.
test('a default value whose first token is a regex or an element, a division of a name or a number, and a template with no substitution are read exactly; every other default stays a guess', (t) => {
  const GUESS = { generic: false, ambiguity: 'generic' };
  const call = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
  for (const [kind, defaults] of Object.entries(EXACT_DEFAULTS)) {
    for (const value of defaults) {
      for (const label of ['a = ', 'a: T = ', 'a?: T = ', 'a, b = ', 'a=', '{ a }: P = ']) {
        // The element reading: the closing tag right after the `)`, where no type has one.
        assert.deepStrictEqual(opensTypeParameters(`<p>(${label}${value})</p>`, 0), ELEMENT, `${kind}: ${JSON.stringify(`<p>(${label}${value})</p>`)}`);
        // The type reading: the signature ends at the `)`, and the `}` after it ends the type — code, for certain.
        assert.deepStrictEqual(opensTypeParameters(`<p>(${label}${value}) }`, 0), GENERIC, `${kind}: ${JSON.stringify(`<p>(${label}${value}) }`)}`);
      }
      assert.deepStrictEqual(strayPageRefs(`const e = <p>(a = ${value})</p>;\n${call};\n`), [], `${kind}: ${JSON.stringify(value)}: the call after the element is read`);
    }
  }
  for (const value of UNREAD_DEFAULTS) {
    assert.deepStrictEqual(opensTypeParameters(`<p>(a = ${value})</p>`, 0), GUESS, JSON.stringify(value));
    assert.deepStrictEqual(opensTypeParameters(`<p>(a = ${value}) }`, 0), GUESS, JSON.stringify(value));
  }
  // The `=` is an initializer's only where no `<` stands before it: after one it may be a type parameter's default, where a `<` opens a function type, and the lexer reads nothing exactly.
  for (const text of ['<p>(a: A<B> = /x/)</p>', '<p>(a: A<B>= <b>c</b>)</p>', '<p>(cb: <U = /x/>() => U)</p>', '<p>(cb: <U = <b>c</b>>() => U)</p>']) assert.deepStrictEqual(opensTypeParameters(text, 0), GUESS, text);
  // A division that a `{` may precede is a guess (a function body may hold a statement, where a `/` after a `)` begins a regex), but one that no `{` precedes is exact.
  assert.deepStrictEqual(opensTypeParameters('<p>(a = () => b/c)</p>', 0), ELEMENT);
  assert.deepStrictEqual(opensTypeParameters('<p>(a = () => { b/c })</p>', 0), GUESS);
  // A regex that its line does not close is unterminated: no type has the text, and the list is the element's, whatever follows. (A `/` after the `)` on the same line closes it: `(a = /docs)</p>` is the regex
  // `/docs)</`, and then no `)` follows.)
  for (const text of ['<p>(a = /docs)\n</p>', '<p>(a = /docs)\r\n</p>', '<p>(a = /docs)\u2028</p>', '<p>(a = /x)\n  more</p>', '<p>(see = /docs and more)\n</p>', '<p>(a = /[)\n</p>', '<p>(a = />)\n</p>', '<p>(a = /\\)\n</p>',
    '<p>(a = /docs)']) assert.deepStrictEqual(opensTypeParameters(text, 0), ELEMENT, JSON.stringify(text));
  for (const value of UNTERMINATED_DEFAULTS) {
    for (const label of ['a = ', 'a: T = ', 'a, b = ']) {
      assert.deepStrictEqual(opensTypeParameters(`<p>(${label}${value})</p>`, 0), ELEMENT, `${JSON.stringify(`${label}${value}`)} as the text of an element`);
      assert.deepStrictEqual(opensTypeParameters(`<p>(${label}${value}) }`, 0), ELEMENT, `${JSON.stringify(`${label}${value}`)}: no type has the text either`);
    }
  }
  // The `/` of the closing tag that follows closes no regex, so the list is not read on into the code after the element — where a `)` and a `;` or a `}` could end it for a signature.
  for (const text of ['<p>(a = /docs)\n</p>;\nf(x);', '<p>(a = /docs)\n</p>;\ng(y) }', '{<p>(a = /docs)\n</p>}</p>;\nh(z);']) assert.deepStrictEqual(opensTypeParameters(text, text.indexOf('<p>')), ELEMENT, JSON.stringify(text));
  assert.deepStrictEqual(opensTypeParameters(`<p>(a = /${'x'.repeat(2500)})</p>`, 0), GUESS, 'a regex that runs past the window is not told');
  // An `=` and a closing tag, wherever the `=` stands: no expression and no type starts with `</`; and `</*` is a `<` and a comment, which starts what a `<` does.
  for (const text of ['<p>(a = </x>)</p>', '<p>(a: A<B>=</x>)</p>', '<p>(cb: <U = </x>>() => U)</p>', '<p>(Tip: use <code>=</code>)</p>', '<p>(a =\n</x>)</p>']) assert.deepStrictEqual(opensTypeParameters(text, 0), ELEMENT, text);
  for (const text of ['<p>(a = </* c */ T,>(x) => x)</p>', '<p>(a = </* c */ x>)</p>']) assert.deepStrictEqual(opensTypeParameters(text, 0), GUESS, text);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  // TypeScript: the element parses, and the same text as a signature does not (a closing tag after it is no member); the type reading parses with a `}` where the closing tag was.
  const declared = 'declare const a: any, b: any, c: any, x: any, y: any, of: any, yield: any, P: any, T: any, X: any;\n';
  for (const defaults of Object.values(EXACT_DEFAULTS)) {
    for (const value of defaults) {
      for (const label of ['a = ', 'a: T = ', 'a, b = ']) {
        assertTsParses(ts, `${declared}const e = <p>(${label}${value})</p>;`, `the element with ${JSON.stringify(`${label}${value}`)}`);
        assert.ok(parseDiagnosticMessages(ts, `interface I { <p>(${label}${value})</p> }`).length > 0, `TypeScript rejects the signature with ${JSON.stringify(`${label}${value}`)} and a closing tag`);
        assertTsParses(ts, `interface I { <p>(${label}${value}) }`, `the signature with ${JSON.stringify(`${label}${value}`)}`);
      }
    }
  }
  for (const text of ['<p>(a = /docs)\n</p>', '<p>(a = /x)\n  more</p>', '<p>(see = /docs and more)\n</p>', '<p>(a = />)\n</p>']) assert.match(parseDiagnosticMessages(ts, `interface I { ${text.replace('</p>', '')} }`).join('\n'), /Unterminated regular expression literal/, text);
});

// ─── A `/` after a comment ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// A `/` after a name or a number divides in an expression, and a type has no division, so in no program that parses does a regex start after one (slashFollowsAnOperand). A comment is trivia to TypeScript, though: a block
// comment ends in a `/`, which is no word, but a line comment ends in whatever its text does, and after it the last token is the one before the comment:
//   interface I { <T>(a = 1 + // x          the last token is the `+`, so the `/` on the next line begins a regex
//   /[)]/); m: '</T>;navigateTo(…);//' }    whose `)` is not the one that ends the list
// A `/` read as a division there ended the parameter list at the `)` in the regex and read the string after it as code, where the token of the call is data. The pages below are TypeScript's: each parses with no diagnostic and holds the
// text of a navigation call as data — in the string of a type, or in the regex itself — so its token is stray and nothing is rewritten, wherever the scan of a list (genericFunctionTypeFollows) or the reading of the text
// of a signature (readChildren) meets the regex.
const COMMENT_CALL = 'navigateTo({pageType:"generative",pageId:"PAGEREF_detail"})';
const COMMENT_PAGES = [
  ['a call signature with a default whose regex follows a line comment, and a string that holds a closing tag and a call', `interface I { <T>(a = 1 + // x\n/[)]/); m: '</T>;${COMMENT_CALL};//' }`, 'generic'],
  ['a matcher: a second default, a line comment that ends in a word, a `)` in the regex', `interface Matcher {\n  <T>(value: T, pattern = /\\s/ || // fallback\n  /\\)/): boolean;\n  hint: '</T>; ${COMMENT_CALL} //';\n}\nexport default function Page() { return null; }\n`, 'generic'],
  ['a function type in an annotation', `const f: <T>(a?: string, re = 1 && // p\n/[)]/) => T = g;\nconst s = '</T>;${COMMENT_CALL};//';\n`, 'generic'],
  ["a regex that is the constraint of a function type in a parameter's type", `interface I { <T>(a: <U extends // c\n/x)/>(b: U) => U); m: '</T>;${COMMENT_CALL};//' }`, 'generic'],
  ['a generic arrow after the end of type arguments and an initializer, with no space', `let v: Array<number>= <T extends X>(a = 1 + // c\n/[)]/) => '</T>;${COMMENT_CALL}//';\n`, 'operator'],
  ['a call signature with no return type, and a later member whose default holds the closing tag and a call in a regex', `interface I { <T>(x); m(a = 1 + // c\n/[</T>;${COMMENT_CALL}//]/): void }`, 'generic'],
  ['the same, after a comment that ends in a number, and a line separator', `interface I { <T>(x); m(a = x || // c1\u2028/[</T>;${COMMENT_CALL}//]/): void }`, 'generic'],
  ['the same, after a comment that ends in a `$`, and a carriage return', `interface I { <T>(a = x ?? // c$\r/[)]/); m: '</T>;${COMMENT_CALL};//' }`, 'generic'],
];
test('a `/` after a line comment may begin a regex, as after a block comment: a token in the text of a call after one is data, and the page is refused', (t) => {
  const ts = loadTypescriptOracle();
  for (const [what, code, kind] of COMMENT_PAGES) {
    const tokens = [...code.matchAll(/PAGEREF_detail/g)].map((match) => match.index);
    assert.strictEqual((earliestAmbiguity(code) || [null, null])[1], kind, `${what}: the guess`);
    // The build halts on every token, and nothing is rewritten: with no call of its own, and with a real one after the page, which the guess keeps from being trusted.
    assert.deepStrictEqual(strayPageRefs(code).map((found) => found.start), tokens, `${what}: every token is stray`);
    const resolved = resolvePageRefs(new Map([['x', { code }]]), new Map([['detail', 'gp-detail']]));
    assert.strictEqual(resolved.deployment.get('x'), code, `${what}: nothing is rewritten`);
    const after = `${code}${code.endsWith('\n') ? '' : '\n'}${COMMENT_CALL};\n`;
    assert.deepStrictEqual(strayPageRefs(after).map((found) => found.start), [...after.matchAll(/PAGEREF_detail/g)].map((match) => match.index), `${what}: the real call after it is refused too`);
    assert.strictEqual(resolvePageRefs(new Map([['x', { code: after }]]), new Map([['detail', 'gp-detail']])).deployment.get('x'), after, `${what}: and not rewritten`);
  }
  // The same text in a list of every kind: after a line comment of every kind a `/` may begin a regex, in the scan of a list and in the reading of the text after it — a block comment, which ends in a `/`, a line comment that
  // ends in a name, a number, a `$`, a letter beyond ASCII, or in nothing, and a line break of every kind TypeScript has.
  const GUESS = { generic: false, ambiguity: 'generic' };
  const gaps = ['/* c */ ', ' /* c */ ', '// c\n', '// x1\n', '// $\n', '// 1\n', '// \u00e9\n', '//\n', '// c\r\n', '// c\r', '// c\u2028', '// c\u2029', '// c\n\n  ', '/* c */ // c\n', '// c /* d\n', '// a/b\n'];
  for (const gap of gaps) {
    for (const value of [`1 + ${gap}/[)]/`, `x || ${gap}/\\)/`, `a ${gap}/ (c)`, `1 ${gap}/ 2`]) {
      assert.deepStrictEqual(opensTypeParameters(`<p>(a = ${value})</p>`, 0), GUESS, `the scan of a list: ${JSON.stringify(value)}`);
      assert.deepStrictEqual(opensTypeParameters(`<p>(a = ${value}) }`, 0), GUESS, `the scan of a list: ${JSON.stringify(`${value}) }`)}`);
    }
    // The text after a call signature with no return type is read to its closing tag, with the comments that it found itself: the token before them tells a regex from a division, as it does to a parser. After a name or a number
    // the `/` divides, whatever the comment of any kind ends in, and holds nothing; after an operator, a keyword or a bracket a regex may begin, and hold the closing tag.
    for (const word of ['a', '1', '$x']) assert.strictEqual(elementChildren(`<T>(x) ${word} ${gap}/b </T>`, 3, 'T').hideable, false, `the text of a signature, a division: ${JSON.stringify(`${word} ${gap}`)}`);
    // ... and after a `)` or a `]`, which end a parenthesised expression, a call, an array and an index.
    for (const operand of ['(a)', 'f(a, (b))', '[1]', 'a[0]', 'a[b[0]]']) assert.strictEqual(elementChildren(`<T>(x) ${operand} ${gap}/b </T>`, 3, 'T').hideable, false, `the text of a signature, a division after a bracket: ${JSON.stringify(`${operand} ${gap}`)}`);
    for (const operator of ['+', '=', '||', '(', ',', '?', 'return', 'typeof', 'in', "'a'", '[', '&&', '!', '{ a }']) assert.strictEqual(elementChildren(`<T>(x) ${operator} ${gap}/b </T>`, 3, 'T').hideable, true, `the text of a signature, a regex: ${JSON.stringify(`${operator} ${gap}`)}`);
  }
  // Where no comment stands between them a `/` after a name or a number on a later line divides, and so does one after a name that stands on a line of its own after a comment, with any line break between them, or on the
  // same line as a string that holds a `//` (a line comment ends at the line break): nothing is lost there.
  const ELEMENT = { generic: false, ambiguity: null };
  for (const text of ['<p>(a = b\n/c)</p>', '<p>(a = 1\r\n/ 2)</p>', '<p>(a = b // c\n d\n/c)</p>', '<p>(a = b + // c\nd\n/c)</p>', '<p>(a = b\n  /c)</p>', '<p>(a = b\u2028/c)</p>', '<p>(a = b // c\r d\r/c)</p>', '<p>(a = b // c\u2028 d\u2029/c)</p>',
    '<p>(a = b + // c\rd\r/c)</p>', '<p>(a = b + // c\u2028d\u2029/c)</p>', '<p>(a = "http://x" + y/c)</p>', '<p>(a = b/c\n/d)</p>']) assert.deepStrictEqual(opensTypeParameters(text, 0), ELEMENT, JSON.stringify(text));
  assert.strictEqual(elementChildren('<T>(x) a\n  /b </T>', 3, 'T').hideable, false);
  for (const text of ['<T>(x) a // c\n b\n/c </T>', '<T>(x) a + // c\nb\n/c </T>', '<T>(x) a // c\r b\r/c </T>', '<T>(x) a // c\u2028 b\u2029/c </T>', '<T>(x) a/b\n/c </T>']) assert.strictEqual(elementChildren(text, 3, 'T').hideable, false, JSON.stringify(text));
  // A `//` that is no comment — in a string, which a line may begin inside of — is not told from one: the `/` after the word that ends such a line is a guess too, which is the safe side.
  assert.deepStrictEqual(opensTypeParameters('<p>(a = "http://x" + y\n/c)</p>', 0), GUESS);
  // A line that begins before the window is not read, and the answer is the same.
  assert.deepStrictEqual(opensTypeParameters(`const t = '${'x'.repeat(2100)}'; const e = <p>(a = b\n/c)</p>;`, `const t = '${'x'.repeat(2100)}'; const e = `.length), GUESS);
  assert.deepStrictEqual(opensTypeParameters(`const t = '${'x'.repeat(1500)}'; const e = <p>(a = b\n/c)</p>;`, `const t = '${'x'.repeat(1500)}'; const e = `.length), ELEMENT);
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  // The pages are TypeScript's, and the call in each is data: no call is read, though the page has the text of one.
  const callsRead = (code) => {
    let found = 0;
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'navigateTo') found += 1;
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile('page.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return found;
  };
  for (const [what, code] of COMMENT_PAGES) {
    assertTsParses(ts, code, what);
    assert.strictEqual(callsRead(code), 0, `${what}: TypeScript reads the text of the call as data`);
  }
  // The text where a regex is read after a comment is a regex to TypeScript, and where a division is, a division.
  // A division after a name, on the next line or after a comment that stands behind an operator, is a division to TypeScript, in the text of an element and in the parameter list of a signature alike.
  for (const list of ['a = b\n/c', 'a = b + // c\nd\n/c', 'a = b/c\n/d', 'a = "http://x" + y/c', 'a = b // c\n/ d']) {
    assertTsParses(ts, `declare const a: any, b: any, c: any, d: any, y: any;\nconst e = <p>(${list})</p>;`, `the element with ${JSON.stringify(list)}`);
    assertTsParses(ts, `interface I { <T>(${list}) }`, `the signature with ${JSON.stringify(list)}`);
  }
  for (const [value, kindOfSlash] of [['1 + // x\n/[)]/', 'RegularExpressionLiteral'], ['b // x\n/ 2', 'SlashToken'], ['1 // x\n/ 2', 'SlashToken']]) {
    const source = ts.createSourceFile('page.tsx', `declare const b: any;\nconst o = { m(a = ${value}) {} };`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    assert.deepStrictEqual(source.parseDiagnostics.map((d) => d.code), [], JSON.stringify(value));
    let regexes = 0;
    const visit = (node) => {
      if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) regexes += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.strictEqual(regexes, kindOfSlash === 'RegularExpressionLiteral' ? 1 : 0, `TypeScript reads ${JSON.stringify(value)} with ${kindOfSlash === 'RegularExpressionLiteral' ? 'a regex' : 'a division'}`);
  }
});

// readChildren in closing mode, through elementChildren: the children of `<T>` read from its `>` to the closing tag of its own. `fails` is a text no element has, `closes` the closing tag found, `hidden` one that
// could be inside a string, a template, a comment or a regex that the text opens, and `unknown` a text this does not read.
test('elementChildren: the text of an element is read to its closing tag; a failure, a hidden closing tag and what is not read are told apart', (t) => {
  const kind = (read) => (read === null ? 'unknown' : read.fails !== undefined ? 'fails' : read.hideable ? 'hidden' : 'closes');
  const rows = [
    // A failure: a `}` or a `>` in the text, a container or a tag TypeScript rejects, a closing tag that is not the open element's.
    ['(x) }', 'fails'], ['(x); m: { a: string } }', 'fails'], ['(x) => y', 'fails'], ['(x) a > b</T>', 'fails'], ['(x)</U>', 'fails'], ['(x)<b>y</c></T>', 'fails'], ['(x)<b>y</T>', 'fails'], ['(x)</>', 'fails'],
    ['(x)<>y</T>', 'fails'], ['(x)<b x=1></b></T>', 'fails'], ['(x) <!-- c --></T>', 'fails'], ['(x)<b>y</b></b>', 'fails'], ['(x); m: Array<string> }', 'fails'], ['(x) { a: 1 }</T>', 'fails'],
    ['(x)<b x={a: 1}>y</b></T>', 'fails'], ['(x)<b {a}>y</b></T>', 'fails'], ['(x)<b x={"k"(y: 1)}/></T>', 'fails'],
    // A closing tag reached, with nothing that could hide it.
    ['(optional)</T>', 'closes'], ['(x), y</T>', 'closes'], ['(x)<b>y</b></T>', 'closes'], ['(x)<b/></T>', 'closes'], ['(x)<></></T>', 'closes'], ['(x)<A.B>y</A.B></T>', 'closes'], ['(x)</ T>', 'closes'],
    ['(x)</T /* c */>', 'closes'], ['(x) {y} </T>', 'closes'], ['(x) {t("a")} </T>', 'closes'], ['(x) {"}"} </T>', 'closes'], ["(x) {'}'}</T>", 'closes'], ["(x) {'it\\'s'}</T>", 'closes'], ['(x) {a ? "x" : "y"}</T>', 'closes'],
    ["(it's)</T>", 'closes'], ['(a) "q" </T>', 'closes'], ["(x) 'a' 'b' </T>", 'closes'], ["(x) 'a' </T> 'b'", 'closes'], ['(x)<b x="</T>">y</b></T>', 'closes'], ['(x)<b>y</b><c d="e"/>z</T>', 'closes'],
    ['(x)<b><c></c></b></T>', 'closes'], ['(x) < b>y</b></T>', 'closes'], ['(x)<b\n  x="1"\n>y</b></T>', 'closes'], ['(x)<T>y</T></T>', 'closes'], ["(x)<b>'y </b> z'</T>", 'closes'],
    // The `/` and the `>` of a self-closing tag are two tokens, with trivia between them: any other token after the `/` is TS1005, a self-closing tag opens no element, and a comment right after the
    // tag's last token is not read.
    ['(x)<b / ></T>', 'closes'], ['(x)<b /\n></T>', 'closes'], ['(x)<b / /* c */ ></T>', 'closes'], ['(x)<b x="1" / ></T>', 'closes'], ['(x)<b / // c\n></T>', 'closes'], ['(x)<b x / ></T>', 'closes'],
    ['(x)<b / /* > */ ></T>', 'closes'], ['(x)<b / x></T>', 'fails'], ['(x)<b / ></b></T>', 'fails'], ['(x)<b /* c */ ></T>', 'unknown'], ['(x)<b // c\n></T>', 'unknown'], ['(x)<b / /* c ></T>', 'unknown'],
    // An attribute whose value is an expression container, a spread, an object: skipped as a container in the text is, with the strings and the braces in it.
    ['(x)<b x={1}>y</b></T>', 'closes'], ['(x)<b {...p}/></T>', 'closes'], ['(x)<b x = {1}>y</b></T>', 'closes'], ['(x)<Icon name={icon} /></T>', 'closes'], ['(x)<b\n  x={1}\n  y="2"\n/></T>', 'closes'],
    ['(x)<b x={1} {...p} y="2"/></T>', 'closes'], ['(x)<b {...p}<T>>y</b></T>', 'fails'], ['(x)<b x={1}<T>>y</b></T>', 'fails'], ['(x)<b {.5: 1}>y</b></T>', 'fails'], ['(x)<b {...`t`}/></T>', 'unknown'],
    ['(x)<b style={{ color: "red" }}>y</b></T>', 'closes'], ['(x)<b x={a ? "}" : 1} /></T>', 'closes'], ['(x)<b x={{ a: "}" }}>y</b></T>', 'closes'], ['(x)<b x={t("</T>")}>y</b></T>', 'closes'],
    ['(x) {{ a: 1 }} </T>', 'closes'], ['(x) {{ a: "}" }} </T>', 'closes'], ['(x) {a ? { b: 1 } : c} </T>', 'closes'], ['(x) {() => { return "}"; }} </T>', 'closes'], ['(x) {() => 1} </T>', 'closes'], ['(x) {{ a }} </T>', 'closes'],
    // A comment right after the last name of a bracket or a call is part of its run: the colon after it fails the container, and without one the container is skipped.
    ['(x) { [a/* c */]: T } </T>', 'fails'], ['(x) { m(a/* c */): T } </T>', 'fails'], ['(x) { [K in keyof T/* c */]: T } </T>', 'fails'], ['(x) { m(a,b// c\n): T } </T>', 'fails'],
    ['(x) { [a/* c */] } </T>', 'closes'], ['(x) { m(a/* c */) } </T>', 'closes'],
    // The closing tag could be inside a string that the text opens and closes after it, a template, a comment or a regex.
    ["(x) 'a </T> b'</T>", 'hidden'], ['(x) "a </T> b"</T>', 'hidden'], ['(x) // c </T>', 'hidden'], ['(x) /* c </T> */', 'hidden'], ['(x) /* c </T>', 'hidden'], ['(x) `a </T> b`</T>', 'hidden'],
    ['(x) `a </T>', 'hidden'], ['(x) `a ${b} </T>', 'hidden'], ['(x) `a\\` </T> b`</T>', 'hidden'], ["(x) 'a /* </T> */ b'</T>", 'hidden'], ['(x) // it\'s "a </T>', 'hidden'],
    // A comment that no end is in sight for hides the closing tag even after a word, where a lone `/` would divide; so does a template with a `${` that is closed before it.
    ['(x) a // c </T>', 'hidden'], ['(x) a /* c </T>', 'hidden'], ['(x) 1 // c </T>', 'hidden'], ['(x) a /* c */ b </T>', 'closes'], ['(x) `a ${b} c` </T>', 'hidden'], ['(x) `a ${b} c` d </T>', 'hidden'],
    // A `/` right after a comment is judged by the token before the comment, which is trivia to a type (slashFollowsAnOperand, with the comments that the text opened): after a word, a number, a `)` or a `]` it divides, whatever the
    // comment ends in — a word, a number, a `$`, nothing, a line break of every kind — and after anything else a regex may begin. A block comment is one of those comments, and so is a run of them. Where the word stands on
    // a line of its own, with no `//` before it, a line break between it and the `/` is nothing.
    ['(x) a // c\n/b </T>', 'closes'], ['(x) 1 // c\n/b </T>', 'closes'], ['(x) a // c\r\n/b </T>', 'closes'], ['(x) a // c\u2028/b </T>', 'closes'], ['(x) a // $\n/b </T>', 'closes'], ['(x) a // c\n\n  /b </T>', 'closes'],
    ['(x) a /* c */ /b </T>', 'closes'], ['(x) a // c\n// d\n/b </T>', 'closes'], ['(x) a /* c */ // d\n/b </T>', 'closes'], ['(x) a // c\n/* d */\n/b </T>', 'closes'], ['(x) a /* c\n */ /b </T>', 'closes'],
    ['(x) ( /* c */b // d\n/e </T>', 'closes'], ['(x) ( /* c */b /d </T>', 'closes'],
    ['(x) 1 + // c\n/[</T>]/ </T>', 'hidden'], ['(x) 1 + /* c */ /[</T>]/ </T>', 'hidden'], ['(x) 1 + // c\n// d\n/[</T>]/ </T>', 'hidden'], ['(x) (a) // c\n/b </T>', 'closes'], ["(x) 'a' // c\n/b </T>", 'hidden'],
    ['(x) [a] // c\n/b </T>', 'closes'], ['(x) f(a, (b)) /* c */ /b </T>', 'closes'], ['(x) a[0] // c\r\n/b </T>', 'closes'], ['(x) (a) // c\n// d\n/b </T>', 'closes'], ['(x) 1 + (a) // c\n/b </T>', 'closes'], ['(x) (a) + // c\n/[</T>]/ </T>', 'hidden'],
    ['(x) return // c\n/b </T>', 'hidden'], ['(x) a // c\n b\n/c </T>', 'closes'], ['(x) a\n  /b </T>', 'closes'], ['(x) a\r\n/b </T>', 'closes'], ['(x) a\u2028/b </T>', 'closes'],
    // A comment that the text did not open is not told from a string's text: a `//` before the word on its line is a guess, and a word on a line of its own after a comment is a word.
    ['(x) "http://x" y\n/b </T>', 'hidden'], ['(x) a // c\n b // d\n/e </T>', 'closes'], ['(x) a /* c */ b\n/d </T>', 'closes'],
    // A `/` that no regex may start at, a comment or a template that is closed before the closing tag, and a line comment that ends before it, hide nothing: the closing tag is in code.
    ['(x) a/b</T>', 'closes'], ['(x) 1/2 </T>', 'closes'], ['(x) a / b </T>', 'closes'], ['(x) a\n/b </T>', 'closes'], ['(x) $/y </T>', 'closes'], ['(x) _/y </T>', 'closes'], ['(x) a//b\n</T>', 'closes'],
    ['(x) `t` </T>', 'closes'], ['(x) `a\\`b` </T>', 'closes'], ['(x) `a` `b` </T>', 'closes'], ['(x) /* c */ </T>', 'closes'], ['(x) /* a */ /* b */ </T>', 'closes'], ['(x) // c\n</T>', 'closes'], ['(x) // c\r\n</T>', 'closes'],
    ['(x) // c\u2028</T>', 'closes'], ["(x) /* ' */ </T> '", 'closes'], ['(x) // c\n// d\n</T>', 'closes'], ['(x) a/ /* c */ b </T>', 'closes'], ['(x) a/* c */b </T>', 'closes'],
    // A `/` after anything else may begin a regex, which a type holds in a default value or a computed name, and the closing tag may be in it: an operator, a keyword, a quote, a tag, a letter beyond ASCII. After a `)` or a `]` it
    // divides: no regex follows a parenthesised expression, a call, an index or an array, and no type has a `/` after a bracket.
    // `implements` is one of the keywords: its heritage clause takes an expression, as `extends` does (`[class C implements /re/ {}]`); a word that only starts like it divides.
    ['(x) = /re/ </T>', 'hidden'], ['(x) (a) /b </T>', 'closes'], ['(x) return/exchange </T>', 'hidden'], ['(x) [a] /b </T>', 'closes'], ['(x) , /b </T>', 'hidden'], ['(x) é/y </T>', 'hidden'], ['(x)<b>y</b> /z </T>', 'hidden'],
    ["(x) 'a' /b </T>", 'hidden'], ['(x) typeof /b </T>', 'hidden'], ['(x) /* c */ /b </T>', 'closes'], ['(x) /b </T>', 'closes'], ['(x) {y} /b </T>', 'hidden'],
    ['(x) implements /b </T>', 'hidden'], ['(x) extends /b </T>', 'hidden'], ['(x) implementsX /b </T>', 'closes'],
    ["(x)<b>'y </b> z </T> w'</T>", 'hidden'], ["(x) 'a' 'b </T>\n", 'closes'],
    // A nested tag is an element's, or something else to a type: the type arguments of a name (`Array<b>`), a comparison (`a<b>c`), the type parameters of a signature (`<b>(y): T`, `<U extends A>(y): T`). Where it is, the
    // text after its `>` is code, which a string, a template or a comment holds the closing tags in, and the closing tag of the head may be inside one that the text of the nested element opened. A region that the text of a
    // nested element opened and that is still open at its closing tag is read both ways, the closing tag of the head is hidden where either hides it, and two such regions are taken for hidden.
    ["(x); m: Array<b> = '</b>' + '</T>'", 'hidden'], ["(x); <b>(y): '</b>'; q: '</T>'", 'hidden'], ["(x); <U extends A>(y): '</U>'; k: '</T>'", 'hidden'], ["(x); m: A<b>; n: '</b>' + '</T>'", 'hidden'], ["(x); m = a<b>c; n: '</b>' + '</T>'", 'hidden'],
    ["(x); <const U extends A>(y): '</const>'; k: '</T>'", 'hidden'], ["(x); <in out U extends A>(y): '</in>'; k: '</T>'", 'hidden'], ["(x); <const U>(y): '</const>'; k: '</T>'", 'hidden'],
    ["(x)<b>'y</b> + '</T>'", 'hidden'], ["(x)<>'y</> + '</T>'", 'hidden'], ['(x)<b>`y</b> `</T>', 'hidden'], ['(x)<b>x // y</b> +\n/[</T>]/', 'hidden'], ["(x) <b>x '</b> 'y</T>' ", 'hidden'], ["(x)<b>'y</b> <i>'z</i> w'</T>", 'hidden'],
    ['(x)<b>see https://x.y</b></T>', 'hidden'], ['(x)<b>x // y</b> </T>', 'hidden'], ["(x)<U extends A>'y</U> + '</T>'", 'hidden'],
    // One region that crosses the closing tags of several elements is one place, and a string that closes inside the next element, or that no quote closes on its line, holds nothing. Where the region goes on past the closing tag
    // of the head (`'y</b></T>'`), the type holds the closing tag in it.
    ["(x)<b>'y</b><i>z</i> w'</T>", 'closes'], ["(x)<b>'y</b> <i>z' </i> w'</T>", 'closes'], ["(x)<b>'y</b> '</T>", 'closes'], ["(x)<b>'y</b><b d=\"1\">z' </b> w'</T>", 'closes'], ["(x)<U extends A>y '</U> z'</T>", 'closes'],
    ["(x)<b>'y</b></T>'", 'hidden'], ['(x)<b>`y</b></T>`', 'hidden'], ["(x); m: Array<b> = '</b></T>'", 'hidden'],
    // A tag that no type has — an attribute with a value, an attribute that `extends` does not introduce, a dotted name with an attribute, a fragment — is an element to every reading, and its text is JSX text: a URL, an apostrophe, a back-tick or a
    // comment opener in it opens nothing, and the elements in it are JSX too. What stands after its closing tag is code to the type that holds the element, and is read as such.
    ['(x)<a href="x">see https://x.y</a>\n</T>', 'closes'], ['(x)<a href="x">it\'s https://x.y</a> and <b>that\'s</b></T>', 'closes'], ['(x)<a href="x">see https://x.y</a> <i>b</i> </T>', 'closes'], ['(x)<a href="x">`t</a> `u` </T>', 'closes'],
    ['(x)<a href="x">/* c</a> </T>', 'closes'], ['(x)<a href="x">// c</a> </T>', 'closes'], ['(x), <>x // y</> </T>', 'closes'], ['(x)<b d>see https://x.y</b></T>', 'closes'], ['(x)<A.B x>see https://x.y</A.B></T>', 'closes'],
    ['(x)<b d="1">x <i>y // z</i> w</b></T>', 'closes'], ['(x)<a href="x">https://x.y</a> <a href="z">https://z</a></T>', 'closes'], ['(x)<a href="x"><b>https://x.y</b></a></T>', 'closes'],
    ['(x)<b d="1">x // y</b> +\n/[</T>]/', 'hidden'], ["(x)<b d=\"1\">'y</b> + '</T>'", 'hidden'], ['(x)<b d={1}>`y</b> `</T>', 'hidden'], ['(x)<b d="1">x <i>y // z</i> w</b> + // c\n/[</T>]/', 'hidden'],
    ["(x)<a href=\"x\"><b>'x</b></a> + '</T>'", 'hidden'], ["(x)<b><a href=\"x\">'x</a></b> + '</T>'", 'hidden'],
    // A region that a type's `<b>` text opens and that goes on past the closing tag of an element no type has is no reading: that closing tag is in code. The one that the element's own text opens ends at it. And a word that is
    // given a value is no part of a constraint.
    ['(x)<a href="x"><b>\'y</b></a></T> z\'', 'closes'], ['(x)<a href="x"><b>`y</b></a></T> z`', 'closes'], ['(x)<b><a href="x">\'y</a></b></T> z\'', 'closes'], ['(x)<U extends A="1" B>see https://x.y</U></T>', 'closes'],
    // A dotted name is no type parameter's, with a constraint or none. A tag that stands inside what the text of the type opens — a string that holds `<i d="1">` and `</i>` — is no element's, and the text after it is no JSX text.
    ['(x)<A.B extends X>see https://x.y</A.B></T>', 'closes'], ["(x)<b>'x <i d=\"1\">y' + '</i></b></T>'", 'hidden'], ["(x); m: Array<b> = 'x <i d=\"1\">y' + '</i></b></T>'", 'hidden'],
    // Where the nested `<b>` is code, a tag that stands inside a string is text — a fragment, a tag with an attribute — and its closing tag in the next string closes nothing: the quote that ends a string is not the one that opens
    // the next, as an element's tags would pair them. The element reading cuts the second string at the closing tag, and the quotes after it pair differently.
    ["(x); m: Array<b> = '<>' + '</>' + '</b></T>'", 'hidden'], ["(x); m: A<b>; n: A = '</b> <b d> </b>' || '</T>'", 'hidden'], ['(x); m: Array<b> = `</b><a href="x">y</a>` || `</T>`', 'hidden'], ["(x)<b>'a <>b' + '</>' + '</b></T>'", 'hidden'],
    ["(x); m: Array<b> = '<a href=\"x\">' + '</a>' + '</b></T>'", 'hidden'], ["(x)<b>'a <i d=\"1\">b' + 'c</i> d' </b></T>", 'closes'], ["(x); m: A<b>; n: A = 'x <>' + '</></b>' ?? '</T>'", 'hidden'],
    ['(x); m(a?: string, b = <i>"q"`a/b\'<i>\'*/y z</i> + <i>`t`/**/</i>\n\n`</i>` || `</T>`): void', 'hidden'],
    // One region that crosses the closing tags of the elements around the one that opened it is one place (crossedFrom): the closing tags are in a string, and the head's is not.
    ["(x)<i><b>'y</b></i> w'</T>", 'closes'], ["(x)<i><b>'y</b> z</i> w'</T>", 'closes'],
    // Two regions that end at one place are two places, told by where they start: two comments on one line, each opened in an element of its own, are two crossings, and the head's closing tag is for the type to place.
    ["(x); m(a = <b>//</b> - <i>//</i> ?? `\n</T>`)", 'hidden'], ["(x); m(a = <b>x // y</b> + <i>u // v</i> + `\n</T>`)", 'hidden'], ['(x); [<b>x // y</b> + <i>u // v</i> +\n/[</T>]/]: string', 'hidden'],
    ['(x); m(a = <b>//</b> - <i>//</i> ?? 1 +\n/[</T>]/): void', 'hidden'], ['(x); m(a = <b>/* x</b> + <i>/* y</i> + `\n</T>`)', 'hidden'],
    // A string, a template or a comment that the text opens where no element of the type's reading is open holds its tags as text, so the closing tag of the next one cuts nothing short, and what stands after it is code.
    ["(x); m: A = '<b>' + `x</b>` </T>", 'closes'], ['(x); m: A = `<b>` + `x</b>` </T>', 'closes'], ["(x); m: A = '<b>' + /* x</b> */ 1 </T>", 'closes'],
    // A tag with a word of TypeScript in it that no attribute gives a value — a modifier, an operator, a type's keyword: `<public U>(y): T`, `<in out U>`, `a <b in c> d`, `Array<keyof X>` — may be the type parameters of a signature, a
    // comparison or the type arguments of a name, which a tag with no such word cannot be, and what follows its `>` is code: a string there holds the closing tag. (`extends` is the one word that a constraint has.)
    ["(x); <public U>(y): '</public>'; q: '</T>'", 'hidden'], ["(x); <private U>(y): '</private>'; q: '</T>'", 'hidden'], ["(x); <readonly U>(y): '</readonly>'; q: '</T>'", 'hidden'], ["(x); m<static U>(y): '</static>'; q: '</T>'", 'hidden'],
    ["(x); new <abstract U>(y): '</abstract>'; q: '</T>'", 'hidden'], ["(x); m(p = x <a in b> '</a>' + '</T>')", 'hidden'], ["(x); m(p = x <a instanceof B> '</a>' + '</T>')", 'hidden'], ["(x); m(p = x <A.B as T> '</A.B>' + '</T>')", 'hidden'],
    ["(x); m(p = x <new b> '</new>' + '</T>')", 'hidden'], ["(x); m(p = x <typeof U> '</typeof>' + '</T>')", 'hidden'], ["(x); m(p = x <void a> '</void>' + '</T>')", 'hidden'], ["(x); m(p = x <delete x> '</delete>' + '</T>')", 'hidden'],
    ["(x); m(p = x <await a> '</await>' + '</T>')", 'hidden'], ["(x); m(p = x <a satisfies B> '</a>' + '</T>')", 'hidden'], ["(x); m: Array<keyof X> = '</keyof>' + '</T>'", 'hidden'], ["(x); m: Array<readonly X> = '</readonly>' + '</T>'", 'hidden'],
    ["(x); m: Array<unique symbol> = '</unique>' + '</T>'", 'hidden'], ["(x); m: Array<infer U extends A> = '</infer>' + '</T>'", 'hidden'], ["(x); m: x <asserts readonly> '</asserts>' + '</T>'", 'hidden'],
    // A word that has a value is an attribute's, and so is a word in the name of an attribute that a dash or a dot joins to a word that is none (`data-in`): the elements read for JSX text, as a tag with an attribute is.
    ['(x)<button type="button">https://x.y</button></T>', 'closes'], ['(x)<label for="x">it\'s https://x.y</label></T>', 'closes'], ['(x)<Link as="span" href="/x">`t</Link> `u` </T>', 'closes'], ['(x)<a href="x" default="y">see https://x.y</a></T>', 'closes'],
    ['(x)<button type={kind}>https://x.y</button></T>', 'closes'], ['(x)<a data-in="1">see https://x.y</a></T>', 'closes'], ['(x)<input readonly>see https://x.y</input></T>', 'hidden'], ['(x)<a data-in>see https://x.y</a></T>', 'hidden'],
    // The words of a tag are split at the dots and the dashes that join them (hasKeywordPart), so a keyword in a dotted name leaves the tag possible code. No type reads `<A.in x>`: the reading is the conservative one, and the row holds it.
    ['(x)<A.in x>see https://x.y</A.in></T>', 'hidden'],
    // A line break ends a member of a type (canParseSemicolon, parseTypeMemberSemicolon), so a tag with a line break between a word and its `=` is the members of a type — an initializer that ends at the break, then a member named by the
    // word, whose own `=` takes an initializer — and no list of attributes: the text after its `>` is code, and a string there holds the closing tag. Any line break stands for it (LF, CR, CRLF), whether the value is a string or a
    // container, and wherever a type reads a comparison (an initializer, a default value, a computed name). A `get` or a `set` that has a value after a line break is a member as well (isTypeMemberStart takes either for the start of a
    // member before it looks at what follows). A `=` on the line of its word is no member (TS1131) — so a tag of attributes, each on a line of its own, is an element's, as prettier writes one — and a line break after the `=` is none either.
    ["(x); m: A = x <a\nhref\n=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\r\nhref\r\n=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\rhref\r=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a href\n=\"/x\"> '</a>' + '</T>'", 'hidden'],
    ["(x); m: A = x <a\nhref\n='/x'> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\nhref\n={y}> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\nhref\n=\"/x\"\n> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\n  href\n  =\"/x\"\n> '</a>' + '</T>'", 'hidden'],
    ["(x); m: A = x <a\nb\nc\n=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\nb\n=\"1\"\nc\n=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <A.B\nc\n=\"/x\"> '</A.B>' + '</T>'", 'hidden'],
    ["(x); m(p = x <a\nhref\n=\"/x\"> '</a>' + '</T>'): void", 'hidden'], ["(x); [x <a\nhref\n=\"/x\"> '</a>' + '</T>']: string", 'hidden'], ["(x); m? = f() <a\nhref\n=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = 1 <a\nhref\n=\"/x\"> '</a>' + '</T>'", 'hidden'],
    ["(x); m: A = x <a\nget=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\nset=\"/x\"> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\r\nget='/x'> '</a>' + '</T>'", 'hidden'], ["(x); m: A = x <a\nhref=\"/y\"\nget=\"/x\"> '</a>' + '</T>'", 'hidden'],
    ['(x)<a\nhref\n="x">see https://x.y</a></T>', 'hidden'], ['(x)<a\nget="x">see https://x.y</a></T>', 'hidden'],
    ["(x); m: A = x <a get=\"/x\"> '</a>' + '</T>'", 'closes'], ["(x); m: A = x <a\nhref=\"/x\"> '</a>' + '</T>'", 'closes'], ["(x); m: A = x <a\n  href=\"/x\"\n  target=\"_blank\"\n> '</a>' + '</T>'", 'closes'],
    ["(x); m: A = x <a\nin-x=\"v\"> '</a>' + '</T>'", 'closes'], ["(x); m: A = x <a\ndata-get=\"v\"> '</a>' + '</T>'", 'closes'], ["(x); m: A = x <a\ngetx=\"v\"> '</a>' + '</T>'", 'closes'],
    ['(x)<a\n  href="x"\n  target="_blank"\n>see https://x.y</a></T>', 'closes'], ['(x)<a href="x"\n>see https://x.y</a></T>', 'closes'], ['(x)<a get="x">see https://x.y</a></T>', 'closes'],
    // U+2028 and U+2029, U+0085 and U+00A0 are no white space of a tag to this reading: a tag that holds one is not read, and the page is refused after a guess.
    ["(x); m: A = x <a\u2028href\u2028=\"/x\"> '</a>' + '</T>'", 'unknown'], ["(x); m: A = x <a\u0085href\u0085=\"/x\"> '</a>' + '</T>'", 'unknown'], ["(x); m: A = x <a\u00a0href=\"/x\"> '</a>' + '</T>'", 'unknown'],
    // A fragment is no element to a type where a name, a bracket, a quote or a back-tick stands before it, or a `(` or a back-tick after it: the empty type parameters of a signature (`<>(y): T`, `m<>(y): T`), the empty type
    // arguments of a name, a call or an expression (`A<>`, `f<>(1)`, `f(x)<>`, `a[0]<>`, `a!<>`, `'s'<>`, `{}<>`), and a tagged template (`x <>\`t\``) are code, and a string after them holds the closing tag. After a `,`, a `;`, an operator or
    // nothing it is a fragment, for certain, and its text is JSX text — unless a line break stands before it that a line comment may end (below).
    ["(x); <>(y): '</>'; q: '</T>'", 'hidden'], ["(x); m<>(y): '</>'; q: '</T>'", 'hidden'], ["(x); new <>(y): '</>'; q: '</T>'", 'hidden'], ["(x); m: A<> = '</>' + '</T>'", 'hidden'], ["(x); m(p = f<>(1) + '</>' + '</T>')", 'hidden'],
    ["(x); m(p = f(x)<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = a[0]<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = a!<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = 's'<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = {}<> || '</>' + '</T>')", 'hidden'],
    ["(x); m(p = x <>`t` + '</>' + '</T>')", 'hidden'], ['(x)<>x // y</> </T>', 'hidden'], ['(x); <>x // y</> </T>', 'closes'], ['(x), <>x // y</> </T>', 'closes'], ["(x); 'x//y', <>// y</> </T>", 'closes'],
    // The character before the fragment is the last one of a line comment, whatever it is, where a line break stands between them: `f // note:` and a line break, then `<> || …` is the instantiation expression `f<> || …`, which
    // opens no element, and a string after it holds the closing tag. A comment ends in any character; a number ends in a `.` (`1.<>`), and a name may end in a character beyond ASCII. After a line break that no line comment can end — no
    // `//` stands before the character on its line — the character is read as written: an operator there leaves a fragment, whose text is JSX text (the `//` in it opens nothing).
    ["(x); m(p = f // note:\n<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note.\n<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note,\n<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note -\n<> || '</>' + '</T>')", 'hidden'],
    ["(x); m(p = f // note =\n<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note (\n<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note:\r<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note:\u2028<> || '</>' + '</T>')", 'hidden'],
    ["(x); m(p = f // note:\u2029<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f // note:\n\n  <> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f(x) // e.g.\n<> || '</>' + '</T>')", 'hidden'], ["(x); m: A = f // note:\n<> || '</>' + '</T>'", 'hidden'],
    ["(x); [f // note:\n<> || '</>' + '</T>']: string", 'hidden'], ["(x); m(p = 1 + // note:\n<>x // y</>)</T>", 'hidden'], ["(x); m(p = 1 + // c\n// d:\n<>x // y</>)</T>", 'hidden'], ["(x); m(p = 1.<> || '</>' + '</T>')", 'hidden'],
    ["(x); m(p = \u00e9<> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f\u00e9<> + '</>' + '</T>')", 'hidden'], ["(x); m(p = f /* c */ <> || '</>' + '</T>')", 'hidden'], ["(x); m(p = f\n<> || '</>' + '</T>')", 'hidden'],
    ["(x); m(p = 1 +\n<>x // y</>)</T>", 'closes'], ["(x); m(p = a ||\n  <>x // y</> || b)</T>", 'closes'], ["(x); m(p = f(\n<>x // y</>))</T>", 'closes'], ["(x); m(p = 1 +\r\n<>x // y</>)</T>", 'closes'],
    ["(x); m(p = 1 +\u2028<>x // y</>)</T>", 'closes'], ["(x); m(p = 1 +\u0085<>x // y</>)</T>", 'closes'], ["(x); m(p = 1 + // note\n<>x // y</>)</T>", 'hidden'],
    // `</` and a comment is a `<` and a comment to a type, the type parameters of the next signature, and TS1003 to an element; with white space between, it is a closing tag to both.
    ['(x)</* c */T>', 'fails'], ['(x)\n</* c */T>', 'fails'], ['(x)</ /* c */ T>', 'closes'], ['(x)</ T>', 'closes'], ['(x)<b></ /* c */ b></T>', 'closes'], ['(x)<b></* c */b></T>', 'fails'],
    // Strings: one that ends right where the closing tag starts holds nothing of it; a quote inside a string is not the start of another; a quote right after a word that is no keyword is an apostrophe or an
    // inch mark, and after a keyword (`readonly'a'`, `keyof'a'`, `in'a'`, a modifier's `public'a'`) it opens a string, as it does after anything else.
    ["(x)'a'</T>", 'closes'], ['(x) "a \'b" </T> \'c\'', 'closes'], ["(x) it's </T> 'b'", 'closes'], ['(x) 5" wide </T> "b"', 'closes'], ["(x) readonly'a </T> b'", 'hidden'], ["(x) keyof'a </T> b'", 'hidden'],
    ["(x) in'a </T> b'", 'hidden'], ["(x) of'a </T> b'", 'hidden'], ["(x) café's </T> 'b'", 'hidden'], ["(x) it's (it's </T> 'b'", 'closes'], ["(x) it'a </T> b'c", 'closes'],
    ["(x) public'a </T> b'", 'hidden'], ["(x) private'a </T> b'", 'hidden'], ["(x) protected'a </T> b'", 'hidden'], ["(x) publicly'a </T> b'", 'closes'],
    // Not read: a container with a regex, a division or a template, an unread closing tag, a closing tag with a comment in the opening, text that ends first, a string that no line closes in a
    // container, braces that are not closed, an attribute container with a `<`, a template or a regex. (A container with a comment is skipped, with the comment: a `}` in it is no end.)
    ['(x) {a / b}</T>', 'unknown'], ['(x) {`t`}</T>', 'unknown'], ['(x) </T c></T>', 'unknown'], ['(x)', 'unknown'], ['(x) <b>y', 'unknown'],
    ['(x) {/* c */}</T>', 'closes'], ['(x) {/* } */}</T>', 'closes'], ['(x) {a /* } */ }</T>', 'closes'], ['(x) {// }\n}</T>', 'closes'], ['(x) {/* c }</T>', 'unknown'],
    ['(x) {"a}</T>', 'unknown'], ['(x) < /T>', 'unknown'], ['(x) <1></T>', 'unknown'], ['(x)<a-b></a-b></T>', 'unknown'], ['(x)<a:b></a:b></T>', 'unknown'],
    ['(x) {{ a: 1 } </T>', 'unknown'], ['(x) {{ a: `t` }} </T>', 'unknown'], ['(x)<b x={a < b}>y</b></T>', 'unknown'], ['(x)<b x={`t`} /></T>', 'unknown'], ['(x)<b x={/re/} /></T>', 'unknown'], ['(x)<b x={<c/>} /></T>', 'unknown'],
  ];
  for (const [text, expected] of rows) assert.strictEqual(kind(elementChildren(`<T>${text}`, 3, 'T')), expected, JSON.stringify(text));
  // An element whose name is not known cannot tell its closing tag from another, and the window is LOOKAHEAD characters.
  assert.strictEqual(elementChildren('<T>(x)</T>', 3, null), null);
  assert.strictEqual(kind(elementChildren('<T>(x)<b>y</b></T>', 3, null)), 'unknown');
  assert.strictEqual(kind(elementChildren(`<T>(x)${' '.repeat(2100)}</T>`, 3, 'T')), 'unknown');
  assert.strictEqual(kind(elementChildren(`<T>(x)${' '.repeat(1900)}</T>`, 3, 'T')), 'closes');
  // A closing tag that the window ends inside of is not read: the last position it can end at is the window's own.
  assert.strictEqual(kind(elementChildren(`<T>(x)${' '.repeat(1994)}</T>`, 3, 'T')), 'closes');
  assert.strictEqual(kind(elementChildren(`<T>(x)${' '.repeat(1995)}</T>`, 3, 'T')), 'unknown');
  // The trivia after the `/` of a tag that runs to the end of the window leaves the `>` out of sight, and what stands past it is not read.
  assert.strictEqual(kind(elementChildren(`<T>(x)<b /${' '.repeat(2100)}x`, 3, 'T')), 'unknown');
  assert.strictEqual(kind(elementChildren(`<T>(x)<b /${' '.repeat(2100)}></T>`, 3, 'T')), 'unknown');
  // A quote that no quote closes before the end of the window may open a string that holds the closing tag; where the source ends first, or a line break does, it is an apostrophe.
  assert.strictEqual(kind(elementChildren(`<T>(x) 'b </T>${' '.repeat(2100)}'`, 3, 'T')), 'hidden');
  assert.strictEqual(kind(elementChildren(`<T>(x) 'b </T>${' '.repeat(2100)}`, 3, 'T')), 'hidden');
  assert.strictEqual(kind(elementChildren(`<T>(x) 'b </T>\n${' '.repeat(2100)}'`, 3, 'T')), 'closes');
  assert.strictEqual(kind(elementChildren("<T>(x) 'b </T>", 3, 'T')), 'closes');
  // Where it closes, it is at the `>` of the closing tag.
  const text = '<T>(x)<b>y</b> z</T> after';
  assert.strictEqual(elementChildren(text, 3, 'T').closes, text.indexOf('</T>') + 3);
  // The reading is TypeScript's: where it says the text fails, TypeScript has a diagnostic for the element, and where it says the closing tag is reached with nothing hidden, the element compiles.
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const [body, expected] of rows) {
    const element = `<T>${body}`;
    if (expected === 'fails') assert.ok(parseDiagnosticMessages(ts, `const e = ${element};`).length > 0, `TypeScript rejects ${JSON.stringify(body)} as the text of an element`);
    // The text after the closing tag that the reading reaches is no part of the element.
    if (expected === 'closes') assertTsParses(ts, `declare const y: any, t: any;\nconst e = ${element.slice(0, elementChildren(element, 3, 'T').closes + 1)};`, `TypeScript parses ${JSON.stringify(body)} as an element`);
  }
});

// A nested tag and a fragment that a type reads as code — through line breaks and comments of every kind between the tokens that tell it — leave the closing tag of the head hidden, whatever the text after them holds: a line break ends a
// member of a type, so `href` and a line break, then `="/x"`, is a member with an initializer; and a line comment may end in any character, so the character before a fragment on the next line says nothing of the operand before the comment.
// TypeScript says which texts a type reads: for each text in the places where a comparison or an empty list of type arguments stands, a page that parses has the `<` read as code (the closing tags in it are in strings), and the reading
// must not say that nothing could hide the head's closing tag ('closes'). The tags that no type has — attributes each with its `=` on its own line, as prettier writes them — are read as the element they are.
test('TypeScript: a tag or a fragment that a type reads through line breaks and comments leaves the closing tag hidden; the attributes of an element, each on a line of its own, do not', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const kindOf = (text) => {
    const read = elementChildren(`<T>(x)${text}`, 3, 'T');
    return read === null ? 'unknown' : read.fails !== undefined ? 'fails' : read.hideable ? 'hidden' : 'closes';
  };
  const typeReads = (text) => firstDiagnostic(ts, `interface I {\n  <T>(x)${text}\n}\n`) === Infinity;
  const lineBreaks = ['\n', '\r', '\r\n', '\u2028', '\u2029'];
  // The tags: a line break between a word and its `=`, before a valued `get` or `set`, after a value, in a dotted name, around several words; and the tags whose `=` is on the line of its word.
  const tags = [];
  for (const b of lineBreaks) {
    tags.push(`<a${b}href${b}="/x">`, `<a href${b}="/x">`, `<a${b}href${b}={y}>`, `<a${b}b${b}c${b}="/x">`, `<a${b}b${b}="1"${b}c${b}="/x">`, `<A.B${b}c${b}="/x">`, `<a${b}get="/x">`, `<a${b}set='/x'>`, `<a${b}href="/y"${b}get="/x">`,
      `<a${b}href${b}="/x"${b}>`, `<a${b}href="/x"${b}target="_blank"${b}>`, `<a href=${b}"/x">`, `<a${b}href=${b}"/x">`, `<a${b}data-get="v">`, `<a${b}getx="v">`, `<a${b}in-x="v">`);
  }
  const places = [(tag) => `; m: A = x ${tag} '</a>' + '</T>'`, (tag) => `; m(p = x ${tag} '</a>' + '</T>'): void`, (tag) => `; [x ${tag} '</a>' + '</T>']: string`, (tag) => `; m? = f() ${tag} '</a>' + '</T>'`];
  let types = 0;
  for (const tag of tags) {
    for (const place of places) {
      const text = place(tag);
      if (typeReads(text)) {
        types += 1;
        assert.notStrictEqual(kindOf(text), 'closes', `a type reads ${JSON.stringify(text)}`);
      }
    }
  }
  assert.ok(types >= 40, `only ${types} of the tags were read by a type`);
  // The tags that no type reads, and that no word of TypeScript is in: an element's attributes, whatever line each stands on.
  for (const b of ['\n', '\r', '\r\n']) {
    for (const tag of [`<a${b}href="/x"${b}target="_blank"${b}>`, `<a${b}href="/x">`, `<a href="/x"${b}>`, `<a${b}data-get="v">`, `<a${b}getx="v">`, `<a${b}in-x="v">`, `<a${b}b="1"${b}c="/x">`]) {
      for (const place of places) assert.ok(!typeReads(place(tag)) && kindOf(place(tag)) === 'closes', `an element's attributes: ${JSON.stringify(place(tag))}`);
    }
  }
  // A fragment after an operand, where a line comment of any ending, a line terminator or nothing stands between: where the text parses, the `<>` is an empty list of type arguments and the closing tag may be in the string after it.
  const printable = [];
  for (let c = 33; c < 127; c += 1) printable.push(String.fromCharCode(c));
  const separators = ['', ' ', ...lineBreaks, ' /* c */ ', ' /*\n*/ ', ...printable.map((c) => ` // note${c}\n`), ...lineBreaks.slice(1).flatMap((b) => [' // note:', ' // note.', ' // note x'].map((note) => `${note}${b}`))];
  let lists = 0;
  for (const operand of ['f', 'f(x)', 'a[0]', "'s'", '1', '1.', 'x!', 'this', '\u00e9', 'null', '{}']) {
    for (const separator of separators) {
      for (const after of [" || '</>' + '</T>'", ", '</>' + '</T>'"]) {
        const text = `; m(p = ${operand}${separator}<>${after})`;
        if (!typeReads(text)) continue;
        lists += 1;
        assert.notStrictEqual(kindOf(text), 'closes', `a type reads ${JSON.stringify(text)}`);
      }
    }
  }
  assert.ok(lists >= 600, `only ${lists} of the fragments were read by a type`);
});

// A string in a container is skipped exactly where there is a closing tag to find (containerEndWithStrings), and still stops the container reading where there is an arrow (elementFailsAt): the
// verdicts of the arrow reading are the fuzz's, and none of them changes. The braces that a container holds are counted there too, outside the strings, so an object or a block in one is skipped whole.
test('a container that holds a string or braces is skipped, exactly, when the text is read to its closing tag, and is not read when it is read to an arrow', () => {
  for (const container of ['{t("label")}', '{"a}"}', "{'it\\'s'}", '{"a\\"}"}', '{a ? "x" : "y"}', '{"a" + \'b\'}', '{x["k"]}', '{"}" + "}"}', '{"a" + {}}', '{{ a: 1 }}', '{{ a: "}" }}', '{() => { return "}"; }}', '{{ a: { b: "{" } }}']) {
    assert.strictEqual(elementChildren(`<T>(x) ${container} </T>`, 3, 'T').closes, `<T>(x) ${container} </T>`.indexOf('</T>') + 3, container);
  }
  for (const container of ['{"a}', "{'a}\n'}", '{"a" / 2}', '{"a" + `b`}', '{"a" /* c */}', '{{ a: 1 }', '{{ "a": `b` }}', '{{ a: "}" }']) assert.strictEqual(elementChildren(`<T>(x) ${container} </T>`, 3, 'T'), null, container);
  // A quoted name and a colon, a call and a colon, still fail, as they did.
  for (const container of ['{"a": T}', "{'m'(x: T): T}", '{"m"(): T}']) assert.ok(elementChildren(`<T>(x) ${container} </T>`, 3, 'T').fails !== undefined, container);
  // In an arrow reading a quoted name that no colon follows, a brace, and an attribute's container are not read, as before.
  const quoted = '<T>(x: { "k" }) => T';
  assert.strictEqual(elementFailsAt(quoted, 3, quoted.indexOf('=>')), -1);
  const named = '<T>(x: { a: { "k" } }) => T';
  assert.strictEqual(elementFailsAt(named, 3, named.indexOf('=>')), named.indexOf(':', 8));
  for (const text of ['<T>(x: {{ a: 1 }}) => T', '<T>(x: <b x={1}>y</b>) => T', '<T>(<b {...p}/>) => T']) assert.strictEqual(elementFailsAt(text, 3, text.indexOf('=>')), -1, text);
});

// A signature in a type is read to the `}` that ends the type, and the next signature in it is read to the same `}`: k signatures cost k times the type, up to the window, so a pass has a budget of
// characters to read (elementChildren), and a reading that finds it spent says nothing, which is the guess.
test('a spent reading budget is a guess: the signature is read as the element it may be, and nothing after it is trusted', () => {
  const budget = { left: 10 };
  assert.deepStrictEqual(opensTypeParameters('<T>(x); m: string }', 0, budget), { generic: true, ambiguity: null });
  assert.ok(budget.left < 0, 'the reading spent the budget');
  assert.deepStrictEqual(opensTypeParameters('<T>(x); m: string }', 0, budget), { generic: false, ambiguity: 'generic' });
  // A reading that is not asked for a budget has none.
  assert.deepStrictEqual(opensTypeParameters('<T>(x); m: string }', 0), { generic: true, ambiguity: null });
  // A budget of nothing is spent, and one of a character is not.
  assert.strictEqual(elementChildren('<T>(x) }', 3, 'T', { left: 0 }), null);
  assert.deepStrictEqual(elementChildren('<T>(x) }', 3, 'T', { left: 1 }), { fails: 7 });
});

test('a reading spends the budget by the characters it reads, from the `>` of its head to where it fails, closes or ends', () => {
  const spent = (src, name = 'T') => {
    const budget = { left: 1000 };
    elementChildren(src, 3, name, budget);
    return 1000 - budget.left;
  };
  assert.strictEqual(spent('<T>(x); m: string }'), 16);            // fails at the `}`, index 18: 18 - 3 + 1
  assert.strictEqual(spent('<T>(x)\n  more text\n</T>'), 20);      // closes at the `>` of the closing tag, index 22
  assert.strictEqual(spent(`<T>(x); ${'a '.repeat(100)}`), 205);   // the text ends, and the last character is index 207
  // The budget reaches the rule, whatever asks it: the rule, and the reading of a head after a token that is guessed at.
  const budget = { left: 100 };
  opensTypeParameters('<T>(x); m: string }', 0, budget);
  assert.strictEqual(budget.left, 84);
});

// The budget of a pass is a share of its source and a base: fifty signatures in one type each read the rest of it, which is quadratic in the type and which the base covers; thousands of small types
// in a long source read a few characters each, which the share covers. A page of types of a hundred signatures each reads each type forty thousand characters over, and spends the budget after a few
// of them: the signatures after that are a guess (`generic`), and the pass does not go on reading them.
test('a pass has a budget in proportion to its source: a type of fifty signatures and a long page of small types are read with no guess, and a page of large ones spends it', () => {
  assert.deepStrictEqual(ambiguities(`interface I { ${'<T>(x); '.repeat(50)}}\n`), []);
  assert.deepStrictEqual(ambiguities('interface I { <T>(a); <T>(b); <T>(c); <T>(d); <T>(e); <T>(f) }\n'.repeat(6000)), []);
  const heavy = `interface I { ${'<T>(x); '.repeat(100)}}\n`;
  assert.deepStrictEqual(ambiguities(heavy.repeat(2)), []);
  assert.deepStrictEqual([...new Set(ambiguities(heavy.repeat(60)).map(([, kind]) => kind))], ['generic']);
});

// A head with a constraint and no parameter list is an element after a guess token (headWithoutParameterList) because the tag reading of the head and the type-parameter reading of it end at
// the same `>`. That fails where the head holds a string that the two read to different ends: an attribute's value is a JSX string, which has no escapes and ends at the next quote, and a type
// parameter's default is a JavaScript string, which has them.
//   let f:A<X>=<T extends X="\">">(x)=>x;           TypeScript: an arrow whose type parameter has the default `"\">"`; the lexer's tag ends at the `>` after `"\"`
//   const s='</T>;navigateTo({ … });//';             … so the `</T>` of this string closed an element that was never there, and the call after it was code
// A head that holds a backslash is not decided by the tag reading; every other way the two readings could end apart is no head the tag reading accepts (comments, a nested `<`, a `=>`, a character
// beyond ASCII outside a string) or ends the same (a string without a backslash).
const HEAD_GUESS_CONTEXTS = [
  ['let f:A<X>=', 'operator'], ['let f: A<X>= ', 'operator'], ['const k = a >= ', 'operator'], ['v >>= ', 'operator'], ['v >>>= ', 'operator'], ['const k = x as A<B>>= ', 'operator'],
  ['const k = x as A<B<C>>>= ', 'operator'], ['v >>>>= ', 'operator'], ['const k = a < ', 'operator'], ["const k = 'a' in ", 'operator'], ['void\n', 'newline'],
  ['function* g() { yield * ', 'operator'], ['let n = 0; n = ++ ', 'operator'],
];
test('a head that holds a backslash is not decided by the tag reading: a string in a type parameter\'s default ends elsewhere, so the guess stays', () => {
  for (const [before, kind] of HEAD_GUESS_CONTEXTS) {
    // The two strings end apart: the JSX string `"\"` ends at the escaped quote, the JavaScript string at the quote after `>`. The head the tag reading finds ends early, so whatever follows
    // it — a parameter list and an arrow, JSX text, an arrow with a return type — is not what follows the head.
    for (const string of ['"\\">"', "'\\'>'", '"a\\">b"']) {
      for (const tail of ['(x)=>MARK', 'MARK</T>', '(MARK)', '(x): MARK => 1']) {
        const code = `${before}<T extends X=${string}>${tail};\n${CALL_IN_A_STRING}\n`;
        assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), kind], JSON.stringify(code));
      }
    }
    // The two strings end together, but a backslash is a head that is not decided: where nothing follows that proves the head type parameters the guess stands. (A parameter list and an arrow
    // that the element reading cannot hold prove it, with or without a backslash: a head that cannot be an element is type parameters whatever stands before it.)
    for (const string of ['"\\\\"', '"a\\nb"', '"\\u003e"', '"\\\n"']) {
      for (const tail of ['MARK</T>', '(MARK)', '(x): MARK => 1']) {
        const code = `${before}<T extends X=${string}>${tail};\n${CALL_IN_A_STRING}\n`;
        assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), kind], JSON.stringify(code));
      }
      const arrow = `${before}<T extends X=${string}>(x)=>MARK;\n${CALL_IN_A_STRING}\n`;
      assert.deepStrictEqual(ambiguities(arrow), [], JSON.stringify(arrow));
    }
  }
  // The page that held the failure, whole: the lexer reads an element, its text runs to the `</T>` in the string, and the call after that is code — all after the guess.
  const held = `let f:A<X>=<T extends X="\\">">(x)=>x;\n${CALL_IN_A_STRING}\n`;
  assert.deepStrictEqual(earliestAmbiguity(held), [held.indexOf('<T'), 'operator']);
  assert.ok(maskOf(held).includes('navigateTo'), 'read as the tag reads it, the call is code, which is why the guess is needed');
  assert.deepStrictEqual(strayPageRefs(held).map((r) => [r.token, r.frontier.kind]), [['PAGEREF_detail', 'operator']], 'and its token is refused, naming the guess');
});

test('a head with a string that has no backslash, and every other head the tag reading accepts, is an element after a guess token; one it does not accept is a guess', () => {
  const certain = [
    // A string ends at the same quote in both readings, whatever it holds.
    '<T extends X=">">MARK</T>', "<T extends X='>'>MARK</T>", '<T extends X="a">MARK</T>', '<T extends X="=>">MARK</T>', '<T extends X="//">MARK</T>', '<T extends X="/*">MARK</T>',
    '<T extends X="é">MARK</T>', '<T extends X="">MARK</T>', '<T extends X=\'"\'>MARK</T>', '<T extends X="\'">MARK</T>', '<T extends X ="a">MARK</T>', '<T extends X="a"Y="b">MARK</T>',
    // A raw line break in a string is an unterminated string in a type, so only the element parses.
    '<T extends X="a\nb">MARK</T>',
    // White space and line breaks between the tokens of a head are the same in both readings.
    '<T extends X>MARK</T>', '<T\nextends\nX>MARK</T>', '<T\textends X >MARK</T>', '<T extends X/>', '<T extends X />',
  ];
  for (const [before] of HEAD_GUESS_CONTEXTS) {
    for (const head of certain) {
      const code = `${before}${head};${REGEX_STATEMENT}\n`;
      assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
      assert.ok(!maskOf(code).includes('MARK') && !maskOf(code).includes('navigateTo'), `the element is read, and the regex after it is data: ${JSON.stringify(code)}`);
    }
  }
  // A head the tag reading does not accept proves nothing, and the guess stands: a comment (so a `>` in one is no end), a character beyond ASCII between its tokens, a string after white space
  // (TypeScript reads it as a JavaScript string with escapes, and the tag reading leaves it undecided).
  for (const [before, kind] of HEAD_GUESS_CONTEXTS) {
    for (const head of ['<T extends X /* c */>MARK</T>', '<T extends X /* > */>MARK</T>', '<T extends\u00a0X>MARK</T>', '<T extends X // c\n>MARK</T>', '<T extends X= "a">MARK</T>']) {
      const code = `${before}${head};${REGEX_STATEMENT}\n`;
      assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), kind], JSON.stringify(code));
    }
  }
});

// A `<` after a postfix `!` or `++`, an optional chain, or a cast is no expression start: a comparison or type arguments, and the regex after it is data.
test('a "<" after a postfix "!" or "++", an optional chain, a cast or a property named like a keyword is a comparison or type arguments: the regex after it is data, and nothing is guessed', () => {
  for (const before of [
    'const k = f!<string>("a");', 'const k = a! < b;', 'let q = 0; const k = q++ < b;', 'const k = f?.<string>("a");', 'const k = (a as any) < b;',
    // A property is not the keyword: `map.delete<string>(key)` is a call with type arguments.
    'const k = map.delete<string>("a");', 'const k = a.typeof < b;', 'const k = a.void < b;', 'const k = a.in < b;', 'const k = a.instanceof < b;', 'const k = a?.delete<string>("a");',
  ]) {
    const code = `${before}${REGEX_STATEMENT}\n`;
    assert.ok(!maskOf(code).includes('navigateTo'), `the regex is data: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
  }
});

// Where an assignment expression starts, the rule decides: a generic arrow is code. Each token the table calls `rule`, with a program that has it.
const ARROW = '<T extends X>(x: T) => MARK';
const RULE_FRAMES = {
  '=>': `const k = () => ${ARROW};`, ',': `f(a, ${ARROW});`, ';': `a; ${ARROW};`, ':': `const k = a ? b : ${ARROW};`, '?': `const k = a ? ${ARROW} : b;`,
  '(': `f(${ARROW});`, ')': `if (a) ${ARROW};`, '[': `const k = [${ARROW}];`, '{': `{ ${ARROW}; }`, '}': `if (a) { b } ${ARROW};`,
  return: `function g() { return ${ARROW}; }`, throw: `function g() { throw ${ARROW}; }`, case: `switch (a) { case ${ARROW}: break; }`, default: `export default ${ARROW};`,
  else: `if (a) b; else ${ARROW};`, do: `do ${ARROW}; while (a);`, yield: `function* g() { yield ${ARROW}; }`, of: `for (const k of ${ARROW}) {}`,
  new: `type A = new ${ARROW};`, extends: `type A = B extends ${ARROW} ? 1 : 2;`, break: `for (;;) { break\n${ARROW}; }`, continue: `for (;;) { continue\n${ARROW}; }`,
};
// A `}` is the `brace` guess and the keywords `yield` and `of` the `keyword` guess, each reported before the table is asked — where the text after the `<` may be an element. A head that
// cannot be one (the arrow here) is type parameters whatever stands before it, so nothing is reported (elementReadingFails).
const REPORTED_BEFORE_THE_TABLE = { '}': 'brace', yield: 'keyword', of: 'keyword' };
const ASSIGNMENT_TOKENS = new Set(['=', '+=', '-=', '*=', '**=', '/=', '%=', '<<=', '&=', '|=', '^=', '&&=', '||=', '??=']);
test('where an assignment expression starts a "<" is decided by the TSX rule: a generic arrow is code, after each token that can start one', () => {
  for (const token of ANGLE_AFTER.rule) {
    const frame = RULE_FRAMES[token] || (ASSIGNMENT_TOKENS.has(token) ? `v ${token} ${ARROW};` : null);
    assert.ok(frame, `a program for ${token}`);
    const code = `${frame}\n`;
    assert.ok(maskOf(code).includes('MARK'), `a generic arrow, whose body is code: ${JSON.stringify(code)}`);
    assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
    // Where the text after the `<` may be an element, the guess about the token before it is reported, before the table is asked.
    if (REPORTED_BEFORE_THE_TABLE[token]) {
      const elementish = frame.replace(ARROW, '<T extends X>MARK</T>');
      assert.deepStrictEqual(earliestAmbiguity(`${elementish}\n`), [elementish.indexOf('<T'), REPORTED_BEFORE_THE_TABLE[token]], JSON.stringify(elementish));
    }
  }
  // The start of the source begins an expression: nothing stands before the `<`.
  const first = `${ARROW};\n`;
  assert.ok(maskOf(first).includes('MARK'), 'a generic arrow at the start of the source is code');
  assert.deepStrictEqual(ambiguities(first), []);
  // A `>` that does not end `=>` is the `angle` guess, reported once before the table is asked: the table adds nothing at the same offset.
  const compared = `const k = a > <T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
  assert.deepStrictEqual(ambiguities(compared), [[compared.indexOf('<T'), 'angle']]);
  // A `>` that follows an `=` is the one the position leaves unreported (an arrow's `=>` is certain), so the token's own class reports it: `<=` and `>`, `==` and `>` and `=>` and `>` are
  // programs TypeScript rejects and no page depends on them, but "every `>` before a `<` is reported" then holds for the text, whatever produced the `>`.
  for (const run of ['<=>', '==>', '!=>', '===>', '!==>', '=>>']) {
    const text = `const k = a ${run} <T extends X>MARK</T>;${REGEX_STATEMENT}\n`;
    assert.deepStrictEqual(ambiguities(text), [[text.indexOf('<T'), 'angle']], JSON.stringify(text));
  }
});

// The operator before the `<` is read as TypeScript's scanner reads one — a run of sign characters, the longest operator first, a `>` on its own — and the LAST
// token decides. [code, what the lexer reads at the `<T`, what TypeScript reads there]: `element` and `generic` (code) are certain, a kind is a guess, and the
// element is read.
const BEFORE_ANGLE_CASES = [
  ['const k = a === <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a===<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a !== <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a==!<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a===-<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a&&!<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a<=<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a << <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a ?? <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = typeof<T extends X>MARK</T>;', 'element', 'JsxElement'],
  // The `>` that closes type arguments or a tag is a token of its own, so what follows it is its own operator.
  ['const k = x as A<B>==<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = <p/>==<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = <p/>===<T extends X>MARK</T>;', 'element', 'JsxElement'],
  // A non-null assertion, then an assignment: the `=` is its own token (`!=` is the comparison, and no arrow follows it).
  ['x! = <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['v ??= <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['v&&=<T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['v=<T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['const k = () =><T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  // The end of type arguments and an initialiser, or a comparison with an element: both compile where the text after the `<` may be either, and where it cannot be an element — a comma, a
  // default, a parameter list and an arrow — it is type parameters whatever stands before it, so there is nothing to guess. So do a shift assignment and the end of nested type arguments, and
  // the end of a cast's type arguments and a comparison — the parser takes the first `>` for the closer where it can, and the lexer cannot tell that `>` from the first of a shift. A head with
  // a constraint and no parameter list is an element after any of them (as an initialiser it is an arrow with no parameters, an error); a parameter list and a colon after it keep the guess.
  ['let x: A<number>= <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['let x: A<A<number>>= <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['v >>= <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['v >>>= <T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['let x: A<number>= <T extends X>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['const k = x as A<B>>= <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = x as A<B>>=<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = x as A<B<C>>>= <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = x satisfies A<B>>= <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a >= <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = x as A<B>>= <T extends X>(y: T): MARK</T>;', 'operator', 'JsxElement'],
  ['const k = x as A<B<C>>>= <T extends X>(y: T): MARK</T>;', 'operator', 'JsxElement'],
  ['const k = a >= <T extends X>(y: T): MARK</T>;', 'operator', 'JsxElement'],
  ['let x: A<number>= <T extends X>(y: T): T => MARK;', 'operator', 'ArrowFunction'],
  // After `<`, `in` and `void` and a line break, a head with a constraint and no parameter list is an element in every program that parses: nothing is guessed.
  ['const k = a < <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['f< <T>(x: T) => MARK>();', 'generic', 'FunctionType'],
  ["const k = 'a' in <T extends X>MARK</T>;", 'element', 'JsxElement'],
  ['for (const k in <T,>(x: T) => MARK) {}', 'generic', 'ArrowFunction'],
  ['let x: void\n<T,>(y: T) => MARK;', 'generic', 'ArrowFunction'],
  ['void\n<T extends X>MARK</T>;', 'element', 'JsxElement'],
  // A parameter list and a colon after the head is JSX text or an arrow's return type, and both compile: the guess.
  ['const k = a < <T extends X>(x: T): MARK</T>;', 'operator', 'JsxElement'],
  ["const k = 'a' in <T extends X>(x: T): MARK</T>;", 'operator', 'JsxElement'],
  ['void\n<T extends X>(x: T): MARK</T>;', 'newline', 'JsxElement'],
  ['void <T extends X>MARK</T>;', 'element', 'JsxElement'],
  // A `/` the lexer read as the division operator: its operand is a unary expression, so an element whatever follows the name. (After the end of a regex or an element the lexer asks nothing: a
  // `<` there is a comparison.)
  ['const k = a / <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a /<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = f(x) / <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = a /\n<T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = /x/ / <T extends X>MARK</T>;', 'element', 'JsxElement'],
  ['const k = <p/> / <T extends X>MARK</T>;', 'element', 'JsxElement'],
];
test('the token before a "<", scanned as TypeScript scans operators, decides what the "<" opens', () => {
  for (const [code, lexer] of BEFORE_ANGLE_CASES) {
    const found = ambiguities(code);
    if (lexer === 'element' || lexer === 'generic') {
      assert.deepStrictEqual(found, [], code);
      assert.strictEqual(maskOf(code).includes('MARK'), lexer === 'generic', `${lexer}: ${code}`);
    } else {
      assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('<T'), lexer], code);
      assert.ok(!maskOf(code).includes('MARK'), `the element is read: ${code}`);
    }
  }
});

test('the table of tokens before a "<" is a partition: no token twice, every guess has a kind the lexer reports, and an unknown token is a guess', () => {
  const all = [...ANGLE_AFTER.element, ...Object.keys(ANGLE_AFTER.guess), ...ANGLE_AFTER.rule];
  assert.deepStrictEqual(all.filter((token, i) => all.indexOf(token) !== i), [], 'a token is in one class only');
  // The classes as the oracle test below verified them against TypeScript's parser. A token moved or dropped changes what the lexer reads after it, so a change
  // here is a change to be verified there (without the oracle, this is what stops it from slipping by).
  assert.deepStrictEqual([...ANGLE_AFTER.element].sort(), ['!', '!=', '!==', '%', '&', '&&', '*', '**', '+', '-', '/', '<<', '<=', '==', '===', '^', 'await', 'delete', 'instanceof', 'typeof', 'void', '|', '||', '~', '??'].sort());
  assert.deepStrictEqual(ANGLE_AFTER.guess, { '>=': 'operator', '>>=': 'operator', '>>>=': 'operator', '<': 'operator', in: 'operator' });
  assert.deepStrictEqual([...ANGLE_AFTER.rule].sort(), [
    '=', '+=', '-=', '*=', '**=', '/=', '%=', '<<=', '&=', '|=', '^=', '&&=', '||=', '??=', '=>', ',', ';', ':', '?', '(', ')', '[', '{', '}',
    'return', 'throw', 'case', 'default', 'else', 'do', 'yield', 'of', 'new', 'extends', 'break', 'continue',
  ].sort());
  assert.deepStrictEqual(ANGLE_AFTER_LINE_BREAK, { void: 'newline' });
  for (const kind of [...Object.values(ANGLE_AFTER.guess), ...Object.values(ANGLE_AFTER_LINE_BREAK)]) assert.ok(AMBIGUITY_KINDS.includes(kind), `a kind the lexer reports: ${kind}`);
  for (const token of Object.keys(ANGLE_AFTER_LINE_BREAK)) assert.ok(all.includes(token), `${token}: a token the table classifies`);
  assert.ok([ANGLE_AFTER, ANGLE_AFTER.element, ANGLE_AFTER.guess, ANGLE_AFTER.rule, ANGLE_AFTER_LINE_BREAK].every((table) => Object.isFrozen(table)), 'the table is not edited by a caller');
  // A sign run the table has no entry for — `++` before a `<` is not valid, so no program has it — is a guess, and where the rule would read a generic it is
  // reported; an element is an element either way.
  assertAmbiguous('operator', [[`let n = 0; n = ++ <T extends X>(x: T): MARK</T>;${REGEX_STATEMENT}`, '<T extends'], ['v >>>>= <T extends X>(x: T): MARK</T>;', '<T extends']]);
  assertCertain(['let n = 0; n = ++ <div>MARK</div>;', 'v >>>>= <T,>(y: T) => MARK;', 'let n = 0; n = ++ <T extends X>MARK</T>;', 'v >>>>= <T extends X>MARK</T>;']);
});

// ─── The tokens before a `<`, checked against TypeScript ─────────────────────────────────────────────────────────────

// RESERVED_WORDS is what TypeScript refuses as the first name after the `<`: its reserved words, with `const` read apart, as a modifier. Every other keyword is an
// identifier to it, `await` and `yield` outside the contexts that reserve them.
test('RESERVED_WORDS is the set of words TypeScript does not read as an identifier after a "<"', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const kinds = ts.SyntaxKind;
  const reserved = [];
  for (let kind = kinds.FirstReservedWord; kind <= kinds.LastReservedWord; kind += 1) reserved.push(ts.tokenToString(kind));
  assert.deepStrictEqual([...RESERVED_WORDS].sort(), reserved.filter((word) => word !== 'const').sort(), 'the reserved words, but `const`');
  for (let kind = kinds.FirstKeyword; kind <= kinds.LastKeyword; kind += 1) {
    const word = ts.tokenToString(kind);
    if (!word || word === 'const') continue;
    const code = `const f = <${word},>(x) => x;`;
    const at = code.indexOf('<');
    const reading = readingAt(ts, cleanSourceFile(ts, code) || ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX), at);
    if (RESERVED_WORDS.has(word)) {
      assert.ok(isElement(reading), `${word}: not an identifier, so an element`);
      assert.deepStrictEqual(opens(code), ELEMENT, word);
    } else if (word === 'await' || word === 'yield') {
      assert.strictEqual(reading, 'ArrowFunction', `${word}: an identifier outside the context that reserves it`);
      assert.deepStrictEqual(opens(code), { generic: false, ambiguity: 'generic' }, `${word}: a guess, since the context is not tracked`);
    } else {
      assert.strictEqual(reading, 'ArrowFunction', `${word}: an identifier`);
      assert.deepStrictEqual(opens(code), GENERIC, word);
    }
  }
  // The contexts that reserve the two words: an element there, where outside them the same text is an arrow.
  for (const [code, reading] of [
    ['async function p() { const e = <await extends SomeType>text</await>; return e; }', 'JsxElement'],
    ['function p() { const e = <await extends SomeType>(x: await) => x; return e; }', 'ArrowFunction'],
    ['function* g() { const e = <yield extends SomeType>text</yield>; return e; }', 'JsxElement'],
    ['const element = <Wrapper>(<Child x="\\" y=") =>" />)</Wrapper>;', 'JsxElement'],
  ]) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses it: ${code}`);
    assert.strictEqual(readingAt(ts, source, code.indexOf('<')), reading, code);
  }
});

// The same question for the first name after the `<`: the rule asks whether it is an identifier, which for `await` and `yield` depends on the function around them.
// Every keyword, in every kind of function that can reserve one: wherever TypeScript reads an element, the lexer reads one or reports that it is guessing.
test('the first name after a "<": wherever TypeScript reads an element, the lexer reads one or reports the guess, for every keyword in every function', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const kinds = ts.SyntaxKind;
  const words = ['T'];
  for (let kind = kinds.FirstKeyword; kind <= kinds.LastKeyword; kind += 1) if (ts.tokenToString(kind)) words.push(ts.tokenToString(kind));
  const contexts = {
    'a function': 'function p() { const e = @; return e; }',
    'an async function': 'async function p() { const e = @; return e; }',
    'a generator': 'function* p() { const e = @; return e; }',
    'an async generator': 'async function* p() { const e = @; return e; }',
    'an async arrow': 'const p = async () => { const e = @; return e; };',
    'a module': 'export {}; const e = @;',
    'a script': 'const e = @;',
  };
  const shapes = {
    'an element with a constraint': (word) => `<${word} extends X>MARK</${word}>`,
    'an element named so': (word) => `<${word}>MARK</${word}>`,
    'a generic arrow with a comma': (word) => `<${word},>(x) => MARK`,
    'a generic arrow with a default': (word) => `<${word} = string>(x) => MARK`,
    'a generic arrow with a constraint': (word) => `<${word} extends X>(x) => MARK`,
  };
  const problems = [];
  let valid = 0;
  const readings = new Map();
  for (const word of words) {
    for (const [context, frame] of Object.entries(contexts)) {
      for (const [shape, build] of Object.entries(shapes)) {
        const text = build(word);
        const code = `${frame.replace('@', text)}${REGEX_STATEMENT}`;
        const source = cleanSourceFile(ts, code);
        if (!source) continue;
        valid += 1;
        const at = code.indexOf(text);
        const reading = readingAt(ts, source, at);
        readings.set(`${word}/${context}`, new Set([...(readings.get(`${word}/${context}`) || []), isElement(reading) ? 'element' : 'generic']));
        const found = [];
        const mask = blankNonCodePreservingTemplateExpressions(code, { onAmbiguity: (offset, kind) => found.push([offset, kind]) });
        const guessed = found.some(([offset]) => offset <= at);
        if (isElement(reading) && (mask.includes('navigateTo') || mask.includes('MARK')) && !guessed) problems.push(`TypeScript reads an element, the lexer reads code with no guess: ${word} in ${context}, ${shape}: ${JSON.stringify(code)}`);
      }
    }
  }
  assert.ok(valid > 300, `only ${valid} programs were valid, so the check proves little`);
  // The premise: `await` is an element in an async function and an identifier elsewhere, and `yield` likewise in a generator — which is why it is a guess.
  assert.deepStrictEqual([...readings.get('await/an async function')], ['element'], 'await in an async function');
  assert.ok(readings.get('await/a function').has('generic'), 'await outside one');
  assert.deepStrictEqual([...readings.get('yield/a generator')], ['element'], 'yield in a generator');
  assert.ok(readings.get('yield/a function').has('generic'), 'yield outside one');
  assert.deepStrictEqual(problems, [], 'an element read as code hides the regex after it from every check');
});

// The rule's tokens, against TypeScript: whatever stands after the first name, valid or not, TypeScript decides by the tokens alone (a program it rejects still gets
// the node it decided on: an arrow, or an element), so every third token, and every fourth after `extends`, is compared — including the ones that merely look
// like the ones in the rule (`=>` and `==` are not `=`, `/=` is not `/`, and a `>` is one token however much follows it).
test('the TSX rule as read here agrees with TypeScript on every token after the first name, whatever it is', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const tokens = [',', '=', '==', '===', '=>', '/', '/=', '>', '>=', '>>', '>>=', ':', '?', '.', '...', '[', '(', '{', '}', ')', '+', '*', 'extends', 'in', 'x', '1', '"s"', '`t`', '<', ';', '!'];
  const snippets = [];
  for (const head of ['<T', '<const T']) {
    for (const third of tokens) {
      snippets.push(`${head} ${third} y`, `${head}${third} y`);
      if (third === 'extends') for (const fourth of tokens) snippets.push(`${head} extends ${fourth} y`, `${head} extends${fourth} y`);
    }
  }
  const mismatches = [];
  for (const snippet of snippets) {
    const code = `const f = ${snippet}>(x) => x;`;
    const at = code.indexOf('<');
    const reading = readingAt(ts, ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX), at);
    const ours = opensTypeParameters(code, at);
    if (ours.ambiguity) continue;
    if (ours.generic !== (reading === 'ArrowFunction')) mismatches.push(`${JSON.stringify(snippet)}: here ${ours.generic ? 'a generic arrow' : 'an element'}, TypeScript ${reading}`);
  }
  assert.deepStrictEqual(mismatches, []);
  assert.ok(snippets.length > 200, `${snippets.length} snippets`);
});

test('TypeScript reads each hand-picked "<" as the table says, and the lexer reads it by the same class', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  for (const [code, , reading] of BEFORE_ANGLE_CASES) {
    const source = cleanSourceFile(ts, code);
    assert.ok(source, `TypeScript parses it: ${JSON.stringify(code)}`);
    assert.strictEqual(readingAt(ts, source, code.indexOf('<T')), reading, JSON.stringify(code));
  }
});

// Every punctuator and keyword TypeScript has is either in the table, with the class TypeScript's own parse of it supports, or on the list of tokens that the
// table is never asked about — and a token that is on neither fails here, so a new token cannot arrive unclassified. Each token is put in front of a `<` in
// every frame (tests/helpers/angle-frames.js): as an operand of an operator, in a head, after a line break, in a type. TypeScript says which programs are
// valid and what it reads at the `<`:
//   element   an element in some program, and a generic never in an expression
//   guess     an element in one program and a generic or a type's `<` in another
//   rule      an element in no program, and a generic in some
// The lexer is checked on the same programs, whatever the table says: it must never read the text of an element as code — which hides the regex after it from
// every check and rewrites the token in it — without reporting a guess, nor read a generic arrow in an expression as an element.
const OUTSIDE_THE_TABLE = {
  // Read before the table is asked, and reported there: a `>` may close type arguments, a JSX tag or compare (`angle`). (A `/` is asked: after a division it begins an operand that is a unary
  // expression, so an element; after the end of a regex the lexer knows an operand ended, and asks nothing.)
  reported: ['>', '>>', '>>>'],
  // A member dot, a spread and an optional chain: read by the position table (a `...` is the `operator` guess).
  member: ['.', '...', '?.'],
  operand: [']'],
  // No program in which a `<` follows them is valid.
  none: ['</', '++', '--', '@', '`', '#', 'import', 'infer', 'keyof', 'readonly', 'unique'],
  // Words that end an operand or begin a declaration: a `<` after one is a comparison, type arguments or the start of a statement that ASI began, which is
  // the `newline` guess. (TypeScript reads a type name after a declaration word with no syntax error, as in `let x: catch`, which is no program.)
  words: [
    'catch', 'class', 'const', 'debugger', 'enum', 'export', 'false', 'finally', 'for', 'function', 'if', 'null', 'super', 'switch', 'this', 'true', 'try', 'var', 'while', 'with',
    'implements', 'interface', 'let', 'package', 'private', 'protected', 'public', 'static', 'abstract', 'accessor', 'as', 'asserts', 'assert', 'any', 'async', 'boolean',
    'constructor', 'declare', 'get', 'intrinsic', 'is', 'module', 'namespace', 'never', 'out', 'require', 'number', 'object', 'satisfies', 'set', 'string', 'symbol', 'type',
    'undefined', 'unknown', 'using', 'from', 'global', 'bigint', 'override',
  ],
};
test('every punctuator and keyword TypeScript has is classified, and each class is how TypeScript reads a "<" after it', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const classOf = new Map();
  for (const [cls, tokens] of [['element', ANGLE_AFTER.element], ['guess', Object.keys(ANGLE_AFTER.guess)], ['rule', ANGLE_AFTER.rule]]) {
    for (const token of tokens) classOf.set(token, cls);
  }
  const outside = new Map();
  for (const [group, tokens] of Object.entries(OUTSIDE_THE_TABLE)) for (const token of tokens) outside.set(token, group);
  const vocabulary = tokenVocabulary(ts);
  assert.deepStrictEqual(vocabulary.filter((token) => !classOf.has(token) && !outside.has(token)), [], 'a token with no class: add it to the table, or say why the table is never asked about it');
  assert.deepStrictEqual(vocabulary.filter((token) => classOf.has(token) && outside.has(token)), [], 'a token in the table and on the list outside it');
  assert.deepStrictEqual([...classOf.keys(), ...outside.keys()].filter((token) => !vocabulary.includes(token)), [], 'a token TypeScript does not have');
  let clean = 0;
  let programs = 0;
  const problems = [];
  for (const token of vocabulary) {
    const seen = { jsx: false, jsxAfterBreak: false, code: false, codeAfterBreak: false, codeInExpression: false, clean: 0 };
    for (const program of programsFor(token)) {
      programs += 1;
      const source = cleanSourceFile(ts, program.code);
      if (!source) continue;
      clean += 1;
      seen.clean += 1;
      const reading = readingAt(ts, source, program.at);
      const element = isElement(reading);
      if (program.continuation === 'element') {
        if (element) { seen.jsx = true; if (program.separator === 'newline') seen.jsxAfterBreak = true; }
      } else if (!element) {
        seen.code = true;
        if (program.separator === 'newline') seen.codeAfterBreak = true;
        if (program.frame.role === 'expression') seen.codeInExpression = true;
      }
      // The lexer on the same program.
      const found = [];
      const mask = blankNonCodePreservingTemplateExpressions(program.code, { onAmbiguity: (at, kind) => found.push([at, kind]) });
      const guessed = found.some(([at]) => at <= program.at);
      const readAsElement = !mask.includes('MARK');
      const where = `${JSON.stringify(token)} in ${program.frame.name}, ${program.separator}, ${program.continuation}: ${JSON.stringify(program.code)}`;
      if (program.continuation === 'element' && element && !readAsElement && !guessed) problems.push(`the text of an element is read as code: ${where}`);
      if ((program.continuation === 'arrowComma' || program.continuation === 'arrowExtends') && reading === 'ArrowFunction' && program.frame.role === 'expression' && readAsElement && !guessed) {
        problems.push(`a generic arrow is read as an element, with no guess: ${where}`);
      }
    }
    const cls = classOf.get(token);
    const group = outside.get(token);
    if (cls === 'element' || cls === 'guess') assert.ok(seen.jsx, `${token}: ${cls}, but TypeScript reads no element after it in any program`);
    if (cls === 'element') assert.strictEqual(seen.codeInExpression, false, `${token}: element, but TypeScript reads a generic after it in an expression`);
    if (cls === 'guess') assert.ok(seen.code, `${token}: guess, but TypeScript reads nothing but an element after it`);
    if (cls === 'rule') {
      assert.strictEqual(seen.jsx, false, `${token}: rule, but TypeScript reads an element after it`);
      assert.ok(seen.code, `${token}: rule, but TypeScript reads no generic or type after it in any program`);
    }
    if (token === 'void') {
      assert.ok(seen.jsxAfterBreak && seen.codeAfterBreak, 'void: an element, or a type that a line break ended and an arrow after it: both compile after a line break');
      assert.strictEqual(ANGLE_AFTER_LINE_BREAK.void, 'newline');
    }
    if (group === 'none') assert.strictEqual(seen.clean, 0, `${token}: listed as never valid before a "<", but a program is`);
    if (group === 'reported') assert.ok(seen.jsx, `${token}: listed as reported before the table is asked, but TypeScript reads no element after it`);
    if (group === 'words' || group === 'member' || group === 'operand') assert.strictEqual(seen.jsx, false, `${token}: an element after it, so the table must be asked`);
  }
  t.diagnostic(`${vocabulary.length} tokens, ${programs} programs, ${clean} valid to TypeScript`);
  assert.ok(clean > 1500, `only ${clean} programs were valid, so the check proves little`);
  assert.deepStrictEqual(problems, [], 'the lexer must read what TypeScript reads at a "<", or say that it is guessing');
});

// ─── A `/` and a `>` of a tag are two tokens ─────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// TypeScript scans the `/` of a self-closing tag and its `>` as tokens of their own, with trivia of every kind between them (parseJsxOpeningOrSelfClosingElementOrOpeningFragment). A lexer that knew only an adjacent `/>`
// read `<B / >` as an opening tag, took the text after it for the text of an element, and found its closing tag in a string after it: the call in the string was read as code.
const TAG_DECOY = `const s = '</B></A></C>></A>;${READ_CALL};//'; const re = /${READ_CALL}/; ${READ_CALL};`;
const TAG_GAPS_UNIT = [' ', '\n', '\r\n', '\t', '\v', '\f', '\r', '\u0085', '\u00a0', '\u1680', '\u2003', '\u200b', '\u2028', '\u2029', '\u202f', '\u3000', '\ufeff', ' /* c */', ' /* > */ ', ' /**/', ' // c\n', ' // </B> >\n', ' /* c\n */', ' \n /* c */ // d\n '];
const TAG_SHAPES_UNIT = [
  '<B /@>', '<B x="1" /@>', "<B x='1' y={2} /@>", '<B.C /@>', '<B {...p} /@>', '<B<T> /@>', '<B x /@>',
  '<A x=<B /@>/>', '<A x=<B /@> />', '<A x=<B /@>>t</A>', '<A x=<B x="1" /@>>t</A>', '<A x=<B /@> y=<C /@>/>', '<A x=<B y=<C /@>/> />',
  '<A><B /@></A>', '<A>t<B /@>u<C /@></A>', '<A>{<B /@>}</A>', '<A>(a)<B /@></A>',
];
test('a self-closing tag ends at its ">" whatever stands between its "/" and the ">": the closing tag in a string after it closes nothing, and the call in it is data', () => {
  for (const gap of TAG_GAPS_UNIT) {
    for (const shape of TAG_SHAPES_UNIT) {
      const element = shape.replaceAll('@', gap);
      for (const code of [`const e = ${element};\n${TAG_DECOY}\n`, `f(${element});\n${TAG_DECOY}\n`, `const p = <p>{${element}}</p>;\n${TAG_DECOY}\n`]) {
        assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
        const mask = maskOf(code);
        assert.strictEqual(mask.split('navigateTo(').length - 1, 1, `only the real call is code: ${JSON.stringify(code)}`);
        assert.ok(mask.trimEnd().endsWith(';') && mask.lastIndexOf('navigateTo(') > mask.indexOf('const re'), `the real call is the last statement and is code: ${JSON.stringify(code)}`);
      }
    }
  }
  // The slash is a token on its own: a `//` or a `/*` right after it is a comment, which is trivia too, and a `/` with another token between it and the `>` is an error that no page has.
  assertCertain([`const e = <B //c\n/>;\n${TAG_DECOY}\n`, `const e = <B /*c*/ />;\n${TAG_DECOY}\n`, `const e = <B /* / */>t</B>;\n${TAG_DECOY}\n`]);
  // The element is a whole operand of code: a `/` or a `<` after it is a division or a comparison, wherever the `/` and the `>` of its tag stand.
  assertCertain([`const n = <B / > / 2; const re = /${READ_CALL}/; ${READ_CALL};`, `const n = <B /\n> < 2; const re = /${READ_CALL}/; ${READ_CALL};`, `const n = <A x=<B / >/> / 2; const re = /${READ_CALL}/; ${READ_CALL};`]);
  for (const code of [`const n = <B / > / 2; const re = /${READ_CALL}/; ${READ_CALL};`, `const n = <A x=<B /\n>/> / 2; const re = /${READ_CALL}/; ${READ_CALL};`]) assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, code);
  // A `/` with another token after it before any `>` is no end of a tag: TypeScript reports the `>` missing (TS1005), so no page has one, and a head with one provably is no element (readTag).
  assert.deepStrictEqual(elementFailsAt('(<b /x>) => T', 0, '(<b /x>) => T'.lastIndexOf('=>')), '(<b /'.length);
  const ts = loadTypescriptOracle();
  if (!ts) return;
  for (const gap of TAG_GAPS_UNIT) for (const shape of TAG_SHAPES_UNIT) {
    const code = `declare const f: any, p: any;\nconst e = ${shape.replaceAll('@', gap)};\n${TAG_DECOY}\n`;
    assert.deepStrictEqual(parseDiagnosticMessages(ts, code), [], `TypeScript parses ${JSON.stringify(code)}`);
  }
});

// ─── The name of a closing tag ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// `a:b` is the identifier `a`, a colon and the identifier `b`, each a token with trivia and comments around it, and `A.B` the same with a dot (parseJsxElementName, parseJsxTagName): a name that has a colon is no
// property access, and one with dots has no colon. The lexer read an adjacent colon only, took `</a :b>` for a tag it could not read, and went on at the first `>` with a guess (`jsx-open`).
test('the name of a closing tag is read as TypeScript reads it: a colon or a dot with trivia and comments around it', () => {
  const gaps = ['', ' ', '\n', '\t', '\u0085', '\u00a0', '\u2028', '/* c */', ' /* c */ ', '/**/', '// c\n', ' // > </a:b>\n', ' /* > */ '];
  const names = [['a', ':', 'b'], ['a-b', ':', 'c-d'], ['A', ':', 'B'], ['A', '.', 'B'], ['A', '.', 'B', '.', 'C'], ['this', '.', 'x'], ['a'], ['a-b'], ['_a$', ':', 'b1']];
  for (const gap of gaps) {
    for (const parts of names) {
      for (const lead of ['', gap]) {
        const open = `<${parts.join('')}>`;
        const code = `const e = ${open}x</${lead}${parts.join(gap)}${gap}>;\nconst s = '</${parts.join('')}>;${READ_CALL};//'; ${READ_CALL};\n`;
        assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
        assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the string is data and the real call is code: ${JSON.stringify(code)}`);
      }
    }
  }
  // What a name cannot be: a colon after dots, dots after a namespace name, a second colon, nothing after a separator, a name beyond a keyword. An error to TypeScript, so no page has one; the lexer does not read the tag
  // (`jsx-open`) and takes its first `>` as it always did.
  for (const name of ['A.B:c', 'a:b.c', 'a:b:c', 'a:', 'a.', 'a. >', ':a', '.a', 'a b', 'a:1']) {
    const code = `const e = <A>x</${name}>;\nconst s = '</A>;${READ_CALL};//'; ${READ_CALL};\n`;
    assert.deepStrictEqual(earliestAmbiguity(code), [code.indexOf('</'), 'jsx-open'], JSON.stringify(code));
  }
  // A page cut off inside the name is cut off, not unread.
  for (const cut of ['const e = <a:b>x</a', 'const e = <a:b>x</a:', 'const e = <a:b>x</a :', 'const e = <a.b>x</a.', 'const e = <a:b>x</a /* c */']) assert.strictEqual(endsMidStatement(cut), true, JSON.stringify(cut));
  assert.strictEqual(endsMidStatement('const e = <a:b>x</a :b>;'), false);
});

// ─── The flags of a regex ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// TypeScript's scanner takes every identifier part after the closing slash as part of the literal, a valid flag or not (reScanSlashToken): `/x/in` is one literal, and an unknown flag is the checker's error. The lexer stopped
// at the slash, read `in` as a keyword, and the `/` after it as the start of a regex that held the real one — and a regex that holds the text of a call, as data, was read as code.
test('the flags of a regex are part of the literal, whatever they spell: a "/" or "<" after it is a division or a comparison, on its line and the next, with no guess', () => {
  const flags = ['', 'g', 'gimsuyd', 'v', 'is', 'in', 'instanceof', 'if', 'of', 'as', 'satisfies', 'typeof', 'return', 'yield', 'await', 'x1', '$', '_', '1', 'é', '\u200d', '\u200c', '\u{1d49c}', 'ab\u200cc'];
  for (const flag of flags) {
    for (const continuation of [' / 2', '/2', '\n/ 2', ' /* c */ / 2', ' < 2', '\n< 2', ' <b', ' / /y/ / 2', ' / <T extends X>text</T>', '\u0085/ 2']) {
      const code = `const n = /x/${flag}${continuation}; const re = /${READ_CALL}/; ${READ_CALL};`;
      assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
      assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the regex is data, the real call is code: ${JSON.stringify(code)}`);
    }
  }
  // An escape is no identifier part: it ends the literal, and the backslash is an identifier written with an escape (an error to TypeScript, so no page has one).
  assertAmbiguous('identifier', [['const n = /x/\\u0067 / 2; const re = /y/;', '\\u0067']]);
  // The literal ends where the flags do, so what follows is read from there: a name after a space is no flag, a `.` is no flag, and a quote is no flag.
  assertCertain(['const n = /x/g .source;', "const n = /x/.test('a');", 'const n = /x/g\n.source;', 'const n = [/x/g, /y/i];', 'const n = f(/x/g, /y/);']);
  for (const code of ['const n = /x/ in o; const re = /y/;', 'const n = /x/ instanceof F; const re = /y/;']) assert.deepStrictEqual(ambiguities(code), [], code);
  // An unterminated regex has no flags, and a regex that does not close on its line is a division.
  assert.strictEqual(endsMidStatement('const n = /x'), true);
  const ts = loadTypescriptOracle();
  if (!ts) return;
  for (const flag of flags) assert.deepStrictEqual(parseDiagnosticMessages(ts, `const n = /x/${flag} / 2;`), [], `TypeScript parses a regex with the flags ${JSON.stringify(flag)}`);
  assert.ok(parseDiagnosticMessages(ts, 'const n = /x/\\u0067 / 2;').length > 0, 'TypeScript rejects an escape after the closing slash');
});

// ─── The closer of a cast ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// After `as` or `satisfies` TypeScript parses a type, so `A<B>` there is a name and type arguments and the token after their `>` continues an expression: a `/` divides and a `<` compares (parseBinaryExpressionRest). The lexer
// reads that for certain where the keyword is one — after an operand that ends for certain, with no line break before it, no dot, no reserved word — and reports the `>` (`angle`) where it may be a name.
test('the closer of a cast is read for certain: a "/" after it divides and a "<" compares, on its line and the next, and the regex after it is data', () => {
  const casts = [
    'x as A<B>', 'x satisfies A<B>', 'x as A<B<C>>', 'x as A<B<C<D>>>', 'x as A.B<C>', 'x as A<B, C>', 'x as A<B[]>', 'x as A<B | C>', 'x as A<{ a: B }>', 'x as A<() => B>', 'x as A<B>[]', 'x as A<B>[][]', 'x as A<B>[number]',
    'x as A<B> | C', 'x as C | A<B>', 'x as A<B> & C', 'x as | A<B>', 'x as C | D | A<B>', 'x as "a" | A<B>', 'x as -1 | A<B>', 'x as A extends B ? C : D<E>', 'x as number', 'x as A', 'x as A[]', 'x as A | B', 'x as "a"',
    'f(x) as A<B>', 'x! as A<B>', '(x) as A<B>', 'a.b as A<B>', 'a?.b as A<B>', 'a[0] as A<B>', '1 as A<B>', '"s" as A<B>', '`t` as A<B>', 'this as A<B>', 'null as A<B>', 'true as A<B>', 'x++ as A<B>', 'new A() as A<B>',
    '/re/ as A<B>', '<b/> as A<B>', '[1] as A<B>', 'x as unknown as A<B>', 'x as A<B> as C<D>', 'x as A<B> satisfies C<D>', '(x as A<B>) as C<D>', 'x ?? y as A<B>', '-x as A<B>', 'x as\n  A<B>',
    'a.class as A<B>', 'a.as as A<B>', 'x as A<B> as C<D> as E<F> as G<H>',
  ];
  const continuations = [' / 2', '/2', '\n/ 2', ' /* c */ / 2', ' / /y/ / 2', ' < 2', '\n< 2', ' <c>d', ' > /y/.test(z)', ' >> 1', ' >>> /y/.test(z)', ' > <b>t</b>', ' && /y/.test(z)', ' ? /y/.test(z) : 1'];
  let met = 0;
  for (const cast of casts) {
    for (const continuation of continuations) {
      // A line break after a cast whose type ends in a name or a bracket is the `newline` guess, as after any operand: only a closer is known to end a cast's type.
      if (continuation.startsWith('\n') && !cast.endsWith('>')) continue;
      const code = `const k = ${cast}${continuation}; const re = /${READ_CALL}/; ${READ_CALL};`;
      assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
      assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the regex is data and the real call is code: ${JSON.stringify(code)}`);
      met += 1;
    }
  }
  assert.ok(met >= 600, `${met} programs`);
  // Where the keyword is no keyword, or the walk cannot reach it, the `>` is a guess, as it was: a line break before it (`as` starts a statement), a property, a name after an operator, a label, a type operator the walk does not
  // read, a type that is parenthesized, an `as` too far back, a closer that no cast holds.
  assertAmbiguous('angle', [
    ['const k = x\nas A<B> / 2; const re = /y/;', '/ 2; const re'], ['const k = x.as A<B> / 2; const re = /y/;', '/ 2; const re'], ['const k = x?.as A<B> / 2; const re = /y/;', '/ 2; const re'],
    ['const as = 1; const k = as | A<B> / 2; const re = /y/;', '/ 2; const re'], ['const as = 1; let k; k = as & A<B> / 2; const re = /y/;', '/ 2; const re'], ['const as = 1; const k = [as, A<B> / 2]; const re = /y/;', '/ 2]'],
    ['as: for (;;) { break as\nA<B> / 2; } const re = /y/;', '/ 2; }'], ['function f() { return as\nA<B> / 2; } const re = /y/;', '/ 2; }'], ['const k = x as keyof A<B> / 2; const re = /y/;', '/ 2; const re'],
    ['const k = x as typeof y<B> / 2; const re = /y/;', '/ 2; const re'], ['const k = x as (A<B>) > /y/.test(z);', '/y/.test'], ['const k = x as readonly A<B>[] > /y/.test(z);', '/y/.test'],
    ['const k = f<A> / 2; const re = /y/;', '/ 2; const re'], ['const k = a > /y/.test(z);', '/y/.test'], ['const k = x as Types . Alias<B> / 2; const re = /y/;', '/ 2; const re'],
    ['const k = x as A<B>> /y/.test(z);', '/y/.test'], ['const k = x as A<B>>> /y/.test(z);', '/y/.test'],
    // A word that ends in `as` is the keyword only where nothing cuts it short, and a type that ends before the `>` is no proof where the keyword is a name (`as` alone on its line is a statement of its own).
    ['const k = xéas A<B> / 2; const re = /y/;', '/ 2; const re'], ['const k = x\nas\nA > /y/.test(z);', '/y/.test'], ['const k = x\nsatisfies\nA<B> > /y/.test(z);', '/y/.test'],
  ]);
  // A closer followed by an operator of its own is that operator: the `>` of a cast's type and a `>` that stands after it, with a space between, are two tokens; with none, a run the first of which may end the type arguments.
  assertCertain(['const k = x as A<B> > /y/.test(z);', 'const k = x as A<B> >> /y/.test(z);', 'const k = x as A<B> >>> /y/.test(z);', 'const k = x as A<B>[] > /y/.test(z);', 'const k = x as A<B> | C > /y/.test(z);', 'const k = x as number > /y/.test(z);',
    'const k = x as A<B> > <b>t</b>;', 'const k = x as A<B>[] >> <b>t</b>;', 'const k = <b/> > /y/.test(z);', 'const k = /x/ > /y/.test(z);', 'const k = /x/g >> <b>t</b>;', 'const k = x satisfies A<B> | C & D > /y/.test(z);']);
  assertAmbiguous('angle', [['const k = a > > /y/.test(z);', '/y/.test'], ['const k = x as A<B>, c > /y/.test(z);', '/y/.test'], ['const k = x as keyof A > /y/.test(z) ? 1 : 2;', '/y/.test']]);
  // The chain of casts is walked back a bounded number of links: one that is longer is not certain.
  const chain = (n) => `const k = x${' as A<B>'.repeat(n)} / 2; const re = /y/;`;
  assert.deepStrictEqual(ambiguities(chain(4)), []);
  assert.deepStrictEqual(ambiguities(chain(7)), []);
  assert.strictEqual(ambiguities(chain(12)).length, 1, 'a chain of twelve casts is past the limit');
  // A long run of `>` operators is read to a bounded depth: a recursion as deep as the run would overflow the stack, and the source is untrusted.
  assert.doesNotThrow(() => ambiguities(`const k = x ${'> '.repeat(20000)}/ 2; const re = /y/;`));
  assert.doesNotThrow(() => ambiguities(`const k = x${' as A<B>'.repeat(5000)} / 2; const re = /y/;`));
  const ts = loadTypescriptOracle();
  if (!ts) return;
  // TypeScript reads each of the certain casts as the lexer does: it parses, and the one real call is the call that remains.
  for (const cast of casts) for (const continuation of [' / 2', ' < 2', ' > /y/.test(z)', '\n/ 2']) {
    const code = `declare const x: any, y: any, z: any, f: any, a: any, A: any, B: any, C: any, D: any, E: any, F: any, G: any, H: any;\nconst k = ${cast}${continuation}; const re = /${READ_CALL}/; ${READ_CALL};`;
    const diagnostics = parseDiagnosticMessages(ts, code);
    if (diagnostics.length === 0) assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, JSON.stringify(code));
  }
});

// ─── The text of an element that starts with a parenthesis: the type that could be read from the same text ────────────────────────────────────────────────
//
// The text up to the closing tag is scanned as the type would scan it, as code, and what could hide the closing tag is a string, a template or a comment that is open at it, or a regex that may start (slashFollowsAnOperand). Up to
// each of those, the text must be what a type could hold for its members — a name, a `,` or a `;`, a name and then its own type — or no type holds the closing tag in anything (typeMembersFail).
test('typeMembersFail: text that no type can hold as its members leaves no type for a closing tag to be hidden in', () => {
  const closes = (text, typeFrom) => {
    const read = elementChildren(`<T>${text}`, 3, 'T', null, typeFrom);
    return read === null ? 'unknown' : read.fails !== undefined ? 'fails' : read.hideable ? 'hidden' : 'closes';
  };
  // After the `)` of `(x)`, at 6 in `<T>(x)…`.
  const rows = [
    // Two names on a line, a name and a `/`, a name and a string or a template: no type has them. Nothing after them hides a closing tag.
    ['(x), see https://x.y</T>', 'closes'], ['(x), a b // c </T>', 'closes'], ['(x); 1 2 // c </T>', 'closes'], ['(x), see a/b // c </T>', 'closes'], ["(x), see 'a </T> b'", 'closes'], ['(x), see `a </T> b`', 'closes'],
    ['(x), see "a </T> b"', 'closes'], ['(x); and/or more // c </T>', 'closes'], ['(x), a/b // c </T>', 'closes'],
    ['(x), a, b c /* </T> */ d</T>', 'closes'], ['(x);\n  see https://x.y more\n  </T>', 'closes'], ['(x), a_1 $b // c </T>', 'closes'],
    // A template or a regex where a member would begin, after a separator or on the next line: no member starts with one (TS1131). After a colon a template is a type, and stays possible.
    ['(x); `a ${b} </T>', 'closes'], ['(x), `a </T> b`', 'closes'], ['(x)\n  `a ${b} </T>', 'closes'], ['(x);\n  /re </T>', 'closes'], ['(x), /a </T> b/', 'closes'], ['(x); m: `a ${b} </T>', 'hidden'],
    // A name alone, a modifier, a name on the next line, a colon and a type, or a computed name leaves both programs possible: a comment, a template or a string that is open at the closing tag hides it. A keyword that is
    // no modifier is a name, and a modifier is one before a `:` too. A bracket after a name, and a `=` where a member would begin, are no member (TS1005, TS1131).
    ['(x), a // c </T>', 'hidden'], ['(x), a\n  b // c </T>', 'hidden'], ['(x), readonly b // c </T>', 'hidden'], ['(x), get b // c </T>', 'hidden'], ['(x), public b // c </T>', 'hidden'],
    ['(x), declare b // c </T>', 'hidden'], ['(x), a: b // c </T>', 'hidden'], ['(x), [a] b // c </T>', 'closes'], ['(x), é // c </T>', 'hidden'], ['(x); // c </T>', 'hidden'], ['(x);\n  /* c </T>', 'hidden'],
    ["(x); 'a </T> b'", 'hidden'], ['(x), = /re/ </T>', 'closes'], ['(x), a, // c </T>', 'hidden'], ['(x), a? // c </T>', 'hidden'], ['(x), default: // c </T>', 'hidden'], ['(x), type: a // c </T>', 'hidden'],
    ['(x), a\n  see https://x.y </T>', 'closes'], ['(x),\n  a\n  b\n  // c </T>', 'hidden'], ['(x), 1\n  2 // c </T>', 'hidden'], ['(x), new b // c </T>', 'closes'], ['(x), type b // c </T>', 'closes'],
  ];
  for (const [text, expected] of rows) assert.strictEqual(closes(text, 6), expected, JSON.stringify(text));
  // Without the position of the type's members there is no type to ask about: the same texts are guesses wherever something could hide the closing tag.
  assert.strictEqual(closes('(x), see https://x.y</T>', -1), 'hidden');
  assert.strictEqual(closes('(x), a b // c </T>', -1), 'hidden');
  // ... and nothing is read from the start of the source: text before the head is no member of any type.
  const noType = elementChildren('a b<T>(x) // c </T>', 6, 'T');
  assert.strictEqual(noType.hideable, true);
  assert.strictEqual(noType.closes, 18);
  // Something that could hide the closing tag inside the parameter list itself is asked of nothing: the type is alive up to there.
  assert.strictEqual(closes('(x: "</T>"), a b</T>', 6), 'hidden');
  assert.strictEqual(closes('(x /* </T> */) a b</T>', 6), 'hidden');
});

// The claims of the reader of the prose that follows a call signature's `)` (typeMembersFail): for each text after the `)` of `<T>(x)`, and each thing that could hide the closing tag after it — a comment, a regex, a template, a
// string — the reader says that the closing tag is, or may be, hidden (no claim), or that nothing can hide it: no type has the text for its members up to the probe, which is the claim. TypeScript supports the claim when its
// parser's first diagnostic for `interface I { <T>(x)TEXT PROBE }` is at or before the closing tag in the probe. A text that ends in a comment, a string or a template that nothing closes is not asked: its diagnostic is at the
// end of its own literal, which is where the probe's text is.
const PROSE_HEAD = 'interface I {\n  <T>(x)';
const PROSE_PROBES = ['// c </T>', '/b </T> /', '`b </T>', "'b </T> c'", '"b </T> c"'];
function firstDiagnostic(ts, code) {
  try {
    const diagnostics = ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX).parseDiagnostics;
    return diagnostics.length === 0 ? Infinity : Math.min(...diagnostics.map((d) => d.start));
  } catch {
    return -1;
  }
}
// Where the regular expression that TypeScript's scanner reads from the `/` at `from` ends (its flags included), or -1 where none is read there.
function regexEndAt(ts, code, from) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, code);
  scanner.resetTokenState(from);
  const token = scanner.scan();
  if (token !== ts.SyntaxKind.SlashToken && token !== ts.SyntaxKind.SlashEqualsToken) return -1;
  return scanner.reScanSlashToken() === ts.SyntaxKind.RegularExpressionLiteral ? scanner.getTokenEnd() : -1;
}
function deadClaims(ts, texts) {
  const stats = { texts: 0, claims: 0, unterminated: 0 };
  const unsound = [];
  const seen = new Set();
  const endsUnterminated = (code) => {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, code);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) if (scanner.isUnterminated()) return true;
    return false;
  };
  for (const text of texts) {
    if (seen.has(text)) continue;
    seen.add(text);
    // A text that opens a comment and does not close it, or that closes one that its first character opened, is not the text this asks about.
    if (/\/\/[^\n]*$/.test(text) || /\/\*(?:(?!\*\/)[^])*$/.test(text) || /[/*]$/.test(text)) continue;
    if (endsUnterminated(`${PROSE_HEAD}${text}`)) {
      stats.unterminated += 1;
      continue;
    }
    stats.texts += 1;
    for (const probe of PROSE_PROBES) {
      const read = elementChildren(`<T>(x)${text}${probe}`, 3, 'T', null, 6);
      if (read === null || read.fails !== undefined || read.hideable) continue;
      stats.claims += 1;
      const code = `${PROSE_HEAD}${text}${probe}\n}\n`;
      // At the `<` of the closing tag at the latest: after a name a `/` divides, so the closing tag is code, and `</` is one token to TypeScript's scanner in TSX that nothing in a type or an expression after an operand can have.
      // Any diagnostic before it, or at it, means that the probe hides nothing. One exception, which is the regex rule (regexFailsInAType): a regex that ends at the `/` of the closing tag, with the tag's name for its flags, is a
      // comparison with the tag's `>` and wants an operand, so TypeScript reads the tag as the end of that regex and reports the token after it — the diagnostic is at the first token after the `>`, and the text before the tag has
      // a `/` that begins a regex.
      const tagAt = PROSE_HEAD.length + text.length + probe.indexOf('</T>');
      const afterTag = tagAt + '</T>'.length;
      // ... where TypeScript's scanner, started at a `/` before the tag, reads a regex that ends inside the tag, after its `</`.
      const inTheRegex = [...code.slice(PROSE_HEAD.length, tagAt).matchAll(/\//g)].some((m) => {
        const end = regexEndAt(ts, code, PROSE_HEAD.length + m.index);
        return end >= tagAt + 2 && end < afterTag;
      });
      const limit = inTheRegex ? afterTag + Math.max(0, code.slice(afterTag).search(/\S/)) : tagAt;
      if (firstDiagnostic(ts, code) > limit) unsound.push(JSON.stringify(code));
    }
  }
  return { stats, unsound };
}

// The prose after a call signature's `)` is read as the members of a type, through the comments in it and across line breaks, from where the last question left off, up to the first thing that no type has (typeMembersFail).
// Each row is the text after `(x)`, ending in what could hide the closing tag — a comment that holds it (`// c </T>`), a regex, a template, a string — and says whether it could be hidden there ('hidden') or not ('closes'):
// the claims are TypeScript's, which the sweep in the test after this one asks for every one of, and the table of keywords is TypeScript's own (isModifierKind).
test('typeMembersFail: prose is read as the members of a type through comments and line breaks, up to the first thing that no type has', (t) => {
  const closes = (text) => {
    const read = elementChildren(`<T>(x)${text}`, 3, 'T', null, 6);
    return read === null ? 'unknown' : read.fails !== undefined ? 'fails' : read.hideable ? 'hidden' : 'closes';
  };
  const rows = [
    // A name and a colon, then a type that a later line may give: a comment is trivia, and a type may begin on the next line. A `/` where the type must be is TS1110.
    [';\n  https: // c </T>', 'hidden'], [';\n  https://x.y\n  /b </T>', 'closes'], [',\n  https://x.y\n  /b </T>', 'closes'], ['\n  https://x.y\n  /b </T>', 'closes'], ['; https://x.y\n/b </T>', 'closes'],
    [';\n  Docs: https://x.y\n  /b </T>', 'closes'], [';\n  Docs: https://x.y </T>', 'closes'], [';\n  a: // c\n  /b </T>', 'closes'], [';\n  a:\n  /b </T>', 'closes'], [';\n  a: // c\n  b // d </T>', 'hidden'],
    [';\n  a: // c\n  b\n  /d </T>', 'closes'], [';\n  a: b: c // d </T>', 'closes'], [';\n  a:: b // c </T>', 'closes'], [';\n  a: b\n  c // d </T>', 'hidden'], [';\n  a: b\n  | c // d </T>', 'hidden'],
    // A name and a note: the line break after a name ends its member, and a `/` on the next line is where a member begins (TS1131).
    [';\n  b // c\n  /d </T>', 'closes'], [';\n  b /* c */ // d\n  /e </T>', 'closes'], [';\n  b // c\n  // d\n  /e </T>', 'closes'], [';\n  b /* c\n  */ /d </T>', 'closes'], [';\n  b\n  // c </T>', 'hidden'],
    // Comments of every kind are trivia, and a line break in a block comment is a line break.
    [' /* c */ ; a /* d */ b // e </T>', 'closes'], [';\n  a /* c\n  */ b // d </T>', 'hidden'], [';\n  a /* c */ b // d </T>', 'closes'], [';\n  a: /* c\n  */ b // d </T>', 'hidden'], [';\n  a // c\n  : b // d </T>', 'hidden'],
    // A line break does not end a member before a `:` or an operator that goes on a type: `m` and a line break, then `: T`; `m: A` and a line break, then `| B`. A line break before `extends` ends the type (no conditional
    // type goes on over one), so `extends` is the name of the next member. Where a `:` begins the next line the type must follow, and a `/` there is TS1110; after a type a `:` is TS1005, and `&` and `|` that begin a line
    // go on a type but not on a name.
    [';\n  m\n  : T // c </T>', 'hidden'], [';\n  m\n  : /b </T>', 'closes'], [';\n  m: A\n  | B // c </T>', 'hidden'], [';\n  m: A\n  & B // c </T>', 'hidden'], [';\n  m: A\n  extends B ? C : D // c </T>', 'closes'], [';\n  m: A\n  .B // c </T>', 'hidden'],
    [';\n  m: A\n  : B // c </T>', 'closes'], [';\n  m: A\n  || B // c </T>', 'closes'], [';\n  m: A\n  ? B // c </T>', 'closes'], [';\n  m\n  & B // c </T>', 'closes'], [';\n  m\n  | B // c </T>', 'closes'], [';\n  m(y)\n  & B // c </T>', 'closes'],
    [';\n  (y)\n  &"x" // c\n  /b </T>', 'closes'], [";\n  'm'\n  || // c\n  /b </T>", 'closes'], [';\n  m\n  !\n  /b </T>', 'closes'], [';\n  m\n  @ // c </T>', 'closes'], [';\n  m\n  ? : T // c </T>', 'hidden'], [';\n  a:\n  || // c </T>', 'closes'],
    [';\n  a: | B // c </T>', 'hidden'], [';\n  in @ // c </T>', 'closes'], [';\n  readonly . // c </T>', 'closes'], [';\n  readonly \\u0061b // c </T>', 'hidden'], [';\n  m @x // c </T>', 'closes'],
    // A word written with an escape (`\u0061`) is one name, so a name before it, with white space between, is followed by a second name, which TypeScript rejects. The reading takes the escape for no word and says nothing of
    // what follows it (an escape may go on the name before it, `a\u0061b`, and the word it spells may be a keyword).
    [';\n  m \\u0061 // c </T>', 'hidden'],
    // A keyword where a member begins is its name, unless it may be a modifier, which a `:` after it makes a name too; after a colon a keyword is the word of a type.
    [';\n  type // c\n  /d </T>', 'closes'], [';\n  new // c\n  /d </T>', 'closes'], [';\n  return: https://x.y\n  /d </T>', 'closes'], [';\n  default: https://x.y\n  /d </T>', 'closes'], [';\n  in: https://x.y\n  /d </T>', 'closes'],
    [';\n  default : https://x.y\n  /d </T>', 'closes'], [';\n  in\t: https://x.y\n  /d </T>', 'closes'], [';\n  in\n  : https://x.y\n  /d </T>', 'closes'], [';\n  in\n  : T // c </T>', 'hidden'], [';\n  typeof\r\n  :https://x.y\n  / x </T>', 'closes'],
    [';\n  readonly https://x.y\n  /d </T>', 'closes'], [';\n  in // c\n  /d </T>', 'closes'], [';\n  m: keyof T // c </T>', 'hidden'], [';\n  m: typeof x // c </T>', 'hidden'], [';\n  m: new T // c </T>', 'hidden'],
    [';\n  type b // c </T>', 'closes'], [';\n  new b // c </T>', 'closes'], [';\n  readonly b // c </T>', 'hidden'], [';\n  get b // c </T>', 'hidden'], [';\n  static b // c </T>', 'hidden'],
    [';\n  https://x.y\n  as: https://z\n  /b </T>', 'closes'], [';\n  a: void // c </T>', 'hidden'], [';\n  a: void b // c </T>', 'closes'], [';\n  a: type b // c </T>', 'closes'], [';\n  a: unique symbol // c </T>', 'hidden'],
    [';\n  a: readonly b // c </T>', 'hidden'], [';\n  a: import b // c </T>', 'hidden'],
    // A sign, an operator or a closing bracket where a member begins is TS1131, and after a name on its line TS1005; so is a `.` after a name, unless the name is a number, and a quote after a name (a name and a string).
    // `&` and `|` begin no member only after a name: a line break puts them at the start of a line that goes on a type.
    [';\n  - // c </T>', 'closes'], [';\n  * // c </T>', 'closes'], [';\n  ) // c </T>', 'closes'], [';\n  a-b // c </T>', 'closes'], [';\n  a. // c </T>', 'closes'], [';\n  e.g. // c </T>', 'closes'], [';\n  a & b // c </T>', 'closes'],
    [';\n  a | b // c </T>', 'closes'], [";\n  it's // c </T>", 'closes'], [';\n  5% // c </T>', 'closes'], [';\n  1.5 // c </T>', 'hidden'], [';\n  | // c </T>', 'closes'], [';\n  a? // c </T>', 'hidden'], [';\n  a?: https://x.y\n  /b </T>', 'closes'],
    [';\n  + // c </T>', 'closes'], [';\n  % // c </T>', 'closes'], [';\n  ^ // c </T>', 'closes'], [';\n  ~ // c </T>', 'closes'], [';\n  ] // c </T>', 'closes'], [';\n  a+b // c </T>', 'closes'], [';\n  a*b // c </T>', 'closes'], [';\n  a^b // c </T>', 'closes'],
    [';\n  a~b // c </T>', 'closes'], [';\n  a] // c </T>', 'closes'], [';\n  a)b // c </T>', 'closes'], [';\n  a"b // c </T>', 'closes'], [';\n  & // c </T>', 'closes'], [';\n  9.5 // c </T>', 'hidden'], [';\n  0.5 // c </T>', 'hidden'],
    [';\n  a? b // c </T>', 'closes'], [';\n  a!\n  // c </T>', 'closes'], [';\n  (a) // c </T>', 'hidden'], [";\n  'a' // c </T>", 'hidden'], [';\n  [a] // c </T>', 'hidden'], [';\n  a = 1 // c </T>', 'closes'],
    // A name, a number, a string or a signature with a `=` right after it on its line is no member (TS1131; TS1005 after a signature): the parser takes a name for a member's only where `?`, `:`, `(`, `<`, `,` or the end of its
    // line follows it. The initializer that a property signature may have (the checker rejects it, the parser does not) comes after a `?`, a type, a computed name, `get` or `set` (a name there), or a line break.
    [";\n  'a' = 1 // c </T>", 'closes'], [';\n  1.5 = 1 // c </T>', 'closes'], [';\n  m(y) = 1 // c </T>', 'closes'], [';\n  m(a = 1) = 1 // c </T>', 'closes'], [';\n  new = 1 // c </T>', 'closes'], [';\n  m? = 1 // c </T>', 'hidden'], [';\n  [m] = 1 // c </T>', 'hidden'],
    [';\n  get = 1 // c </T>', 'hidden'], [';\n  m\n  = 1 // c </T>', 'hidden'], [';\n  m: A = 1 // c </T>', 'hidden'], [';\n  x = // c\n  /b </T>', 'closes'], [';\n  x = b + // c\n  /b </T>', 'closes'], [';\n  x = [ // c\n  /b </T>', 'closes'],
    // A regex that stands after an `=` or a `[` (a computed name, an initializer, a default) and ends at the `/` of the closing tag, with the name of the tag for its flags, is followed by the tag's `>`, a comparison: where
    // nothing follows it (here the end of the text) or a token that no operand starts with, no type has the text (regexFailsInAType); where an operand may follow, both programs compile and the closing tag may be in the regex.
    [';\n  m? = // c\n  /b </T>', 'closes'], [';\n  m: A = // c\n  /b </T>', 'closes'], [';\n  [x] = // c\n  /b </T>', 'closes'], [';\n  m\n  = // c\n  /b </T>', 'closes'], [';\n  get = // c\n  /b </T>', 'closes'],
    [';\n  m? = // c\n  /b </T>\n  x', 'hidden'], [';\n  m: A = // c\n  /b </T>\n  1', 'hidden'], [';\n  [x] = // c\n  /b </T>\n  (y)', 'hidden'], [';\n  m\n  = // c\n  /b </T>\n  -y', 'hidden'], [';\n  get = // c\n  /b </T>\n  new Y', 'hidden'],
    [';\n  m? = // c\n  /b </T>;', 'closes'], [';\n  m? = // c\n  /b </T>)', 'closes'], [';\n  m? = // c\n  /b </T> }', 'closes'], [';\n  m? = // c\n  /b </T>,', 'closes'], [';\n  m? = // c\n  /b </T>\n  const z', 'closes'], [';\n  m? = // c\n  /b </T> in x', 'closes'],
    // An operator that goes between two operands after the tag's `>` starts no operand (TS1109): `*`, `%`, `&`, `|`, `^`, `?` and what they begin (`**`, `&&`, `||=`, `??`, `?.`), `=` and `>` after white space, `+=`, `-=`, `!=`, `<=` and
    // `<<`. Right after the `>` an `=` or a `>` makes `>=`, `>>` or `>>=`, an operator of its own with an operand after it. An operand may start with `+`, `-`, `!`, `~`, `/` (a regex), `<`, `.5`, `#x in y`, `@d class {}`, a name and a
    // word that is a name where no keyword starts one (`let`, `as`): both programs compile there, and the guess stays.
    [';\n  m? = // c\n  /b </T> * y', 'closes'], [';\n  m? = // c\n  /b </T>\n  * y', 'closes'], [';\n  m? = // c\n  /b </T>* y', 'closes'], [';\n  m? = // c\n  /b </T> ** y', 'closes'], [';\n  m? = // c\n  /b </T> % y', 'closes'],
    [';\n  m? = // c\n  /b </T> & y', 'closes'], [';\n  m? = // c\n  /b </T> && y', 'closes'], [';\n  m? = // c\n  /b </T> | y', 'closes'], [';\n  m? = // c\n  /b </T> || y', 'closes'], [';\n  m? = // c\n  /b </T> ^ y', 'closes'],
    [';\n  m? = // c\n  /b </T> ? y : z', 'closes'], [';\n  m? = // c\n  /b </T> ?? y', 'closes'], [';\n  m? = // c\n  /b </T> ?.y', 'closes'], [';\n  m? = // c\n  /b </T> = y', 'closes'], [';\n  m? = // c\n  /b </T> > y', 'closes'],
    [';\n  m? = // c\n  /b </T> >= y', 'closes'], [';\n  m? = // c\n  /b </T> >> y', 'closes'], [';\n  m? = // c\n  /b </T> += y', 'closes'], [';\n  m? = // c\n  /b </T> -= y', 'closes'], [';\n  m? = // c\n  /b </T> != y', 'closes'],
    [';\n  m? = // c\n  /b </T> !== y', 'closes'], [';\n  m? = // c\n  /b </T> <= y', 'closes'], [';\n  m? = // c\n  /b </T> << y', 'closes'], [';\n  m? = // c\n  /b </T> => y', 'closes'], [';\n  m? = // c\n  /b </T> == y', 'closes'],
    [';\n  m? = // c\n  /b </T> /* c */ * y', 'closes'], [';\n  m? = // c\n  /b </T> // d\n  * y', 'closes'], [';\n  m: A = // c\n  /b </T> * y', 'closes'], [';\n  [ // c\n  /b </T> * y', 'closes'], [';\n  m(a = // c\n  /b </T> * y', 'closes'],
    [';\n  m? = // c\n  /b </T>= y', 'hidden'], [';\n  m? = // c\n  /b </T>> y', 'hidden'], [';\n  m? = // c\n  /b </T>>= y', 'hidden'], [';\n  m? = // c\n  /b </T> + y', 'hidden'], [';\n  m? = // c\n  /b </T> - y', 'hidden'],
    [';\n  m? = // c\n  /b </T> ++y', 'hidden'], [';\n  m? = // c\n  /b </T> !y', 'hidden'], [';\n  m? = // c\n  /b </T> ~y', 'hidden'], [';\n  m? = // c\n  /b </T> / y /', 'hidden'], [';\n  m? = // c\n  /b </T> /= y /', 'hidden'],
    [';\n  m? = // c\n  /b </T> <b>x</b>', 'hidden'], [';\n  m? = // c\n  /b </T> .5', 'hidden'], [';\n  m? = // c\n  /b </T> #x in y', 'hidden'], [';\n  m? = // c\n  /b </T> @d class {}', 'hidden'], [';\n  m? = // c\n  /b </T> let', 'hidden'],
    [';\n  m? = // c\n  /b </T> as any', 'hidden'], [';\n  m? = // c\n  /b </T> y', 'hidden'], [';\n  m? = // c\n  /b </T> new Y', 'hidden'], [';\n  m? = // c\n  /b </T> (y)', 'hidden'], [';\n  m? = // c\n  /b </T> [y]', 'hidden'], [';\n  m? = // c\n  /b </T> `y`', 'hidden'],
    // A regex that its line does not close is unterminated (TS1161), and one that closes before the closing tag, which follows it, ends an operand that `</` cannot go on with.
    [';\n  m? = // c\n  /b\n  </T>', 'closes'], [';\n  m? = // c\n  /a/b</T>', 'closes'], [';\n  m? = // c\n  /a/b\n  </T>', 'closes'], [';\n  m? = // c\n  /a/b c</T>', 'hidden'], [';\n  m? = // c\n  /a/b/c more text</T>', 'hidden'],
    // A parameter list that is not closed on its line: a name or a keyword and a `(` start one, whose first parameter is read as a head's is (parameterListMayStart, parameterSyntaxFails), so a `/` after the comment that follows the
    // `(` is TS1138, and prose in it — two names, a number, a string, an operator — is no list at all. A default or a type that goes on after a comment may hold a regex, and the closing tag may be in it.
    [';\n  foo( // note\n  /docs </T>', 'closes'], [',\n  f(\n  /docs </T>', 'closes'], [';\n  a( // c\n  /b </T>', 'closes'], [';\n  if ( // c\n  /b </T>', 'closes'], [';\n  see foo( // c\n  /b </T>', 'closes'], [';\n  Total (x y // c\n  /b </T>', 'closes'],
    [';\n  m(1) // c\n  /b </T>', 'closes'], [";\n  m('a') // c\n  /b </T>", 'closes'], [';\n  m(see docs) // c </T>', 'closes'], [';\n  m(a b) // c </T>', 'closes'], [';\n  m(Note: <a href="/help">see</a>) // c </T>', 'closes'], [';\n  ( // c\n  /b </T>', 'closes'],
    [';\n  new ( // c\n  /b </T>', 'closes'], [';\n  readonly ( // c\n  /b </T>', 'closes'], [';\n  (a // c\n  /b </T>', 'closes'], [';\n  m(a = // c\n  /b </T>', 'closes'], [';\n  m(a: // c\n  /b </T>', 'closes'], [';\n  m(a) // c </T>', 'hidden'],
    [';\n  m(a, b?: c) // c </T>', 'hidden'], [';\n  m(... // c\n  /b </T>', 'hidden'], [';\n  [ // c\n  /b </T>', 'closes'], [';\n  [a] // c\n  /b </T>', 'closes'], [';\n  a: b = // c\n  /b </T>', 'closes'],
    [';\n  m(a = // c\n  /b </T>\n  x', 'hidden'], [';\n  [ // c\n  /b </T>\n  y', 'hidden'], [';\n  a: b = // c\n  /b </T>\n  y', 'hidden'],
    // A `[`, a name and a `,` or a `:` are an index signature for certain (isUnambiguouslyIndexSignature), and no parameter or type starts with a `/` (TS1138, TS1110). A keyword or a number there is a computed name with a comma
    // expression (`[this, /x/]`), which a regex may follow, and a name alone divides.
    [';\n  [ a, // c\n  /b </T>', 'closes'], [';\n  [ k: // c\n  /b </T>', 'closes'], [';\n  [a,\n  // c\n  /b </T>', 'closes'], [';\n  [a, /b </T>', 'closes'], [';\n  readonly [ a, // c\n  /b </T>', 'closes'], [';\n  m: A\n  [ a, // c\n  /b </T>', 'closes'],
    [';\n  [ this, // c\n  /b </T>', 'closes'], [';\n  [ 1, // c\n  /b </T>', 'closes'], [';\n  [ a // c\n  /b </T>', 'closes'], [';\n  [ this, // c\n  /b </T>\n  x', 'hidden'], [';\n  [ 1, // c\n  /b </T>\n  x', 'hidden'],
    // ... except after `get` or `set`: parseTypeMember tries parseContextualModifier(get) before isIndexSignature, and canFollowGetOrSetKeyword takes any `[`, on any line, so `get [a, /x/]()` is an accessor whose computed name is a comma
    // expression with a regex in it, which holds the closing tag. After any other word it is the index signature that no `/` follows.
    [';\n  get [a, /[</T>]/](): string', 'hidden'], [';\n  set [a, /[</T>]/](v)', 'hidden'], [';\n  get\n  [a, /[</T>]/](): string', 'hidden'], [';\n  get /* c */ [a, /[</T>]/](): string', 'hidden'], [';\n  get // c\n  [a, // note\n  /[</T>]/](): string', 'hidden'],
    [';\n  static get [a, /[</T>]/](): string', 'hidden'], [';\n  readonly get [a, /[</T>]/](): string', 'hidden'], [';\n  get\u2028[a, /[</T>]/](): string', 'hidden'], [';\n  get [a: // c\n  /[</T>]/](): string', 'hidden'],
    [';\n  readonly [a, /[</T>]/]: string', 'closes'], [';\n  static [a, /[</T>]/]: string', 'closes'], [';\n  [a, /[</T>]/]: string', 'closes'], [';\n  get: A\n  [a, /[</T>]/]: string', 'closes'], [';\n  get(): A\n  [a, /[</T>]/]: string', 'closes'],
    [';\n  get;\n  [a, /[</T>]/]: string', 'closes'],
    // The `(` after `typeof import`, or `import`, is the import type's, which has no line-break rule (isStartOfTypeOfImportType, parseImportType): on a line of its own it is no signature's parameter list, whose first token a string is not, so
    // the text is no type's only where a name and a `(` stand. The type goes on as any type does: a qualified name, a union, an array. A type query on a name (`typeof A.import`, `typeof a`) is a type that ends, and a `(` on the next line starts
    // a call signature.
    [';\n  m: typeof import\n(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof import /* c */\n(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof /* c */ import\n(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof\nimport\n(\'./m\') // c </T>', 'hidden'],
    [';\n  m: typeof\r\nimport // c\r\n(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof\rimport\r(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof\u2028import\u2029(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof\u0085import\u0085(\'./m\') // c </T>', 'hidden'],
    [';\n  m: keyof typeof import\n(\'./m\') // c </T>', 'hidden'], [';\n  m: readonly typeof import\n(\'./m\')[] // c </T>', 'hidden'], [';\n  m: A | typeof import\n(\'./m\') // c </T>', 'hidden'], [';\n  m(): typeof import\n(\'./m\').X // c </T>', 'hidden'],
    [';\n  m: typeof import\n(\'</T>\') ', 'hidden'], [';\n  m: typeof import\n(`./m`) // c </T>', 'hidden'], [';\n  m: import\n(\'./m\') // c </T>', 'hidden'], [';\n  m: typeof import(\'./m\') // c </T>', 'hidden'],
    [';\n  m: typeof A.import\n(\'x\') // c </T>', 'closes'], [';\n  m: typeof a\n(\'x\') // c </T>', 'closes'], [';\n  m: typeof importer\n(\'x\') // c </T>', 'closes'], [';\n  m: typeof import_\n(\'x\') // c </T>', 'closes'],
    [';\n  m: typeof import\u00e9\n(\'x\') // c </T>', 'closes'], [';\n  m: A\n(\'x\') // c </T>', 'closes'],
    // After a `:` or a type, a `[` opens a tuple or an indexed access, whose first token is a type, and a `/` that begins no comment is none (TS1110): `Total: [ // note` and a line break, then `/docs`. After a line break that follows a name or a
    // type, a `[` begins a member (a computed name or an index signature), and a regex may follow it.
    [';\n  Total: [ // c\n  /b </T>', 'closes'], [';\n  m: A[ // c\n  /b </T>', 'closes'], [';\n  m: [ /* c */ /b </T>', 'closes'], [';\n  m: A | [ // c\n  /b </T>', 'closes'], [';\n  m: keyof [ // c\n  /b </T>', 'closes'],
    [';\n  m\n  [ // c\n  /b </T>', 'closes'], [';\n  m: A\n  [ // c\n  /b </T>', 'closes'], [';\n  [ // c\n  /b </T>', 'closes'], [';\n  m: [ // c\n  a, /b </T>', 'closes'],
    [';\n  m: keyof [ // c\n  /b </T>\n  x', 'hidden'], [';\n  m\n  [ // c\n  /b </T>\n  x', 'hidden'], [';\n  m: A\n  [ // c\n  /b </T>\n  x', 'hidden'], [';\n  m: [ // c\n  a, /b </T>\n  x', 'hidden'],
    // Where a type must be, a `,` or a `;` is TS1110, and so are a sign, a `=` and a closing bracket; a member's type may begin on a line of its own: `a:` and a line break, then `-1`, is a member. A `-` is not told from the
    // sign of a number, and a `.` from the start of one.
    [';\n  a:\n  - // c </T>', 'hidden'], [';\n  a:, b c // d </T>', 'closes'], [';\n  a: ; b c // d </T>', 'closes'], [';\n  a: = 1 // c </T>', 'closes'], [';\n  a: + // c </T>', 'closes'], [';\n  a: ) // c </T>', 'closes'],
    [';\n  a: -1 // c </T>', 'hidden'], [';\n  a: .5 // c </T>', 'hidden'], [';\n  a: * // c </T>', 'hidden'], [';\n  a: ? // c </T>', 'hidden'], [';\n  a: | // c </T>', 'hidden'], [';\n  a: || // c </T>', 'closes'],
    // A type goes on with a `.`, a `|` or a `&`, on its line or the next, and what follows must be a type; a keyword after a type is TS1005 unless it is `extends` (a conditional type) or `is` (a type predicate); a keyword
    // that an operator type takes (`keyof`, `typeof`, `unique`) leaves a type to follow.
    [';\n  a: A.B // c </T>', 'hidden'], [';\n  a: A. // c\n  /b </T>', 'closes'], [';\n  a: A | B // c </T>', 'hidden'], [';\n  a: A | // c\n  /b </T>', 'closes'], [';\n  a: A & // c\n  /b </T>', 'closes'], [';\n  a: A\n  & // c\n  /b </T>', 'closes'],
    [';\n  a: A.B, // c\n  /b </T>', 'closes'], [';\n  a: A | B; // c\n  /b </T>', 'closes'], [';\n  a: A default // c </T>', 'closes'], [';\n  a: A in // c </T>', 'closes'], [';\n  a: A extends // c </T>', 'hidden'], [';\n  a: A is // c </T>', 'hidden'],
    [';\n  a: keyof A // c </T>', 'hidden'], [';\n  a: keyof // c\n  /b </T>', 'closes'], [';\n  a: typeof x.y | z, // c\n  /b </T>', 'closes'], [';\n  a: unique symbol, // c\n  /b </T>', 'closes'], [';\n  a: keyof typeof x, // c\n  /b </T>', 'closes'],
    // A word right after a block comment is no part of it.
    [';\n  ( /* c */b /d </T>', 'closes'], [';\n  ( /* c */b // d </T>', 'hidden'],
    // A character beyond ASCII is part of a name or no token at all (TS1127): a name, and then a second name. White space beyond ASCII ends a name.
    [';\n  caf\u00e9 // c </T>', 'hidden'], [';\n  caf\u00e9 au lait // c </T>', 'closes'], [';\n  \u65e5\u672c\u8a9e https://x.y\n  /b </T>', 'closes'], [';\n  \u2014 // c </T>', 'hidden'], [';\n  a \u2014 // c </T>', 'closes'],
    [';\n  a\u00a0b // c </T>', 'closes'], [';\n  a\u200bb // c </T>', 'closes'], [';\n  a\ufeffb // c </T>', 'closes'], [';\n  a\u2028b // c </T>', 'hidden'], [';\n  a\u0085b // c </T>', 'closes'],
    // The openers: a regex where no type has one, after a name, a colon or a type; a template where a member begins and after a name, and a type after a colon; a string after a name, and a name or a type elsewhere.
    [';\n  /b </T>', 'closes'], [';\n  a: /b </T>', 'closes'], [';\n  a: b ; /c </T>', 'closes'], [';\n  `a </T>`', 'closes'], [';\n  a `b </T>`', 'closes'], [';\n  a: `b </T>`', 'hidden'], [';\n  a: b `c </T>`', 'hidden'],
    [";\n  'a </T> b'", 'hidden'], [";\n  a 'b </T> c'", 'closes'], [";\n  a: 'b </T> c'", 'hidden'], [";\n  a: b 'c </T> d'", 'hidden'], [';\n  type `a </T>`', 'closes'], [';\n  readonly `a </T>`', 'closes'],
    // A number is a name, as the scanner reads one (scanNumber): digits, a fraction, and an exponent whose `e` takes a sign — ONE token, a valid name for a member, so `1e-5: …` is a member and a type may hold the closing tag in what
    // follows it. A sign that no digit follows is TS1124, and a hex literal has no exponent (`0x1e+5` is a name, a sign and a number). Two numbers, or a number and a word, are two names.
    [';\n  1e-5 // c </T>', 'hidden'], [';\n  1e+5: // c </T>', 'hidden'], [';\n  1E-5?: // c </T>', 'hidden'], [';\n  1_0e+1(): // c </T>', 'hidden'], [';\n  .5e-3 // c </T>', 'hidden'], [';\n  1_0E-1_0 // c </T>', 'hidden'],
    [';\n  1e-5: A | B // c </T>', 'hidden'], [', 1e+5(): `a </T>`', 'hidden'], [';\n  1e-5\n  2e-5 // c </T>', 'hidden'], [';\n  1e5x // c </T>', 'hidden'], [';\n  1e-5 b // c </T>', 'closes'], [';\n  1e+x // c </T>', 'closes'],
    [';\n  1e+ // c </T>', 'closes'], [';\n  1e- // c </T>', 'closes'], [';\n  0x1e+5 // c </T>', 'closes'], [';\n  1e+5.5 // c </T>', 'closes'], [';\n  1e+5 https://x.y\n  /b </T>', 'closes'], [';\n  1e-5 2 // c </T>', 'closes'],
    // An initializer's first operand — a name, a number or a string — and a second one on its line are TS1005, wherever the keyword before them is none (a keyword may be an operator); on the next line the second is a member's name.
    [';\n  a: A = 1 b // c </T>', 'closes'], [";\n  a: A = 1 'b' // c </T>", 'closes'], [';\n  a: A = b c // c </T>', 'closes'], [';\n  a: A = b.c d // c </T>', 'hidden'], [';\n  a: A = 1 in // c </T>', 'hidden'], [';\n  a: A = 1 as // c </T>', 'hidden'],
    [';\n  a: A = 1 // c </T>', 'hidden'], [';\n  a: A = 1\n  b // c </T>', 'hidden'], [';\n  a? = 1 b // c </T>', 'closes'], [';\n  [a] = 1 b // c </T>', 'closes'], [';\n  a: A = 1 https://x.y\n  /b </T>', 'closes'],
    // The text of a nested element is JSX text to a type that reads the element, which has no string, template or comment in it, and code to a reading that does not: what it opens ends with the element, and what stands after
    // the closing tag is read again — a quote, a back-tick or a regex there may hold the closing tag of the head. A `//` in the text does not decide a `/` on the next line by the word before it.
    ['; m(a = <b>x // y</b> +\n  /[ </T>', 'closes'], ['; [<b>x // y</b> +\n  /[ </T>', 'closes'], ['; m(a = <>x // y</> ||\n  // more\n  /[ </T>', 'closes'], ['; m(a = <b>x /* y</b> +\n  /[ </T>', 'hidden'],
    ['; m(a = <b>x // y</b> +\n  /b </T>\n  z', 'hidden'], ['; [<b>x // y</b> +\n  /b </T>\n  z', 'hidden'], ['; m(a = <>x // y</> ||\n  // more\n  /b </T>\n  z', 'hidden'], ['; m(a = <b>x // y</b> +\n  /b </T>', 'closes'],
    ["; m(a = <b>'x</b> + '</T>'", 'hidden'], ['; m(a = <b>`x</b> + `</T>`', 'hidden'], ['; m(a = <b>x // y</b> + `\n</T>`', 'hidden'], ['; m(a = <b>"x</b> + "</T>"', 'hidden'], ["; m(a = <b><i>'x</i></b> + '</T>'", 'hidden'],
    // A string, a template or a regex that holds the text of an element is one token: the closing tag inside it closes nothing, and the quote that ends it is no opener, so the string after it still hides the closing tag.
    ["; m(a = '<b>c</b>' + '</T>')", 'hidden'], ['; m(a = `<b>c</b>` + `</T>`)', 'hidden'], ["; [`<b>x</b>` + '</T>']: string", 'hidden'], ["; m(a = '<b>c</b> d <i>e</i>' + '</T>')", 'hidden'],
    // ... and the tags in two of them — `<b>` in one, `</b>` in the next — are no element's: they open and close in the element reading and in no other, so what stands between and after the literals is read as code.
    ["; m(a = 'a <b>' + /* c */ `</b>` && `</T>`)", 'hidden'], ["; m(a = /* <b> */ `</b>` = `\n</T>`)", 'hidden'], ["; m: A = f('<b>') == 'c</b>', '</T>'", 'hidden'], ["; m(a = 'a <b>' instanceof\n  // more\n  `</b>` - `</T>`)", 'hidden'],
    ["; m(a = '<>' + /* c */ `</>` && `</T>`)", 'hidden'], ["; m: A = <b>`</b> in\n  // more\n  <b>`</b> && `</T>`", 'hidden'], ["; m(a = <>//</> - <i><i/>https://x.y///* c */https://x.y</i> ?? `\n</T>`)", 'hidden'],
    // The members of a type after a line break or an unclosed string: an initializer goes on after a name or a type on the next line, `?` is an optional mark after a name, and a quote with no closing quote on its line is TS1002.
    [';\n  m\n  ? https://x.y // c </T>', 'closes'], [';\n  m: A\n  = 1 b // c </T>', 'closes'], [';\n  m\n  = 1 b // c </T>', 'closes'], [";\n  'a b // c </T>", 'closes'], ["; 'a // c </T>", 'closes'], [';\n  a: . // c </T>', 'closes'], [';\n  a: ...b // c </T>', 'closes'],
  ];
  for (const [text, expected] of rows) assert.strictEqual(closes(text), expected, JSON.stringify(text));
  // The reading goes on from where it stopped: a run of comments and of lines is read once, in the window, and a name read before a comment is the name read after it.
  const lines = `;\n${'  b // c\n'.repeat(150)}  /d </T>`;
  assert.strictEqual(closes(lines), 'closes');
  assert.strictEqual(closes(`;\n${'  a: // c\n  b\n'.repeat(100)}  c // d </T>`), 'hidden');
  assert.strictEqual(closes(`;\n${'  a: // c\n  b\n'.repeat(100)}  c d // d </T>`), 'closes');
  // The lexer's tables are what the family of elements, the lines it does not read and the hidden ones are: every element of the family is certain, the rest are a guess (helpers/angle-frames.js).
  const ELEMENT = { generic: false, ambiguity: null };
  const GUESS = { generic: false, ambiguity: 'generic' };
  const wrong = [];
  for (const element of proseElements()) if (opensTypeParameters(element, 0).ambiguity !== ELEMENT.ambiguity) wrong.push(JSON.stringify(element));
  for (const element of proseElements({ lines: PROSE_SHAPED_LINES })) if (opensTypeParameters(element, 0).ambiguity !== ELEMENT.ambiguity) wrong.push(JSON.stringify(element));
  for (const element of PROSE_HIDING_ELEMENTS) if (opensTypeParameters(element, 0).ambiguity !== GUESS.ambiguity) wrong.push(JSON.stringify(element));
  assert.deepStrictEqual(wrong.slice(0, 5), [], 'a text of the family that is guessed at, or one that is not guessed at where it must be');
  // The keywords, where a member begins: one that TypeScript's parser may take for a modifier (and `get` and `set`) may be followed by a name, and any other is a name that no name follows. (The oracle's own list is checked below.)
  const modifiers = new Set(['abstract', 'accessor', 'async', 'const', 'declare', 'default', 'export', 'in', 'out', 'override', 'private', 'protected', 'public', 'readonly', 'static', 'get', 'set']);
  const contextual = ['of', 'await', 'yield', 'let', 'as', 'satisfies', 'type', 'from', 'keyof', 'infer', 'is', 'asserts', 'using', 'module', 'namespace', 'global', 'unique', 'implements', 'interface', 'package'];
  for (const word of [...RESERVED_WORDS, ...contextual, ...modifiers]) assert.strictEqual(closes(`;\n  ${word} b // c </T>`), modifiers.has(word) ? 'hidden' : 'closes', `${word} and a name`);
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the claims');
  // The keywords are TypeScript's: where a member begins, one that its parser takes for a modifier — and `get` and `set` — may be followed by a name, and any other is a name that no name follows.
  if (typeof ts.isModifierKind !== 'function') return t.diagnostic('the oracle has no isModifierKind: the keywords are not checked against it');
  let keywords = 0;
  for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind += 1) {
    const word = ts.tokenToString(kind);
    const modifier = ts.isModifierKind(kind) || word === 'get' || word === 'set';
    keywords += 1;
    assert.strictEqual(closes(`;\n  ${word} b // c </T>`), modifier ? 'hidden' : 'closes', `${word} and a name`);
    assert.strictEqual(closes(`;\n  ${word}: https://x.y\n  /b </T>`), 'closes', `${word} and a colon`);
    if (!modifier) assert.ok(firstDiagnostic(ts, `${PROSE_HEAD};\n  ${word} b // c </T>\n}\n`) <= `${PROSE_HEAD};\n  ${word} `.length, `TypeScript rejects ${word} and a name`);
    // A word beside an initializer's operand on its line is TS1005 unless it may continue the expression, which a keyword may (`1 in b`, `1 as T`, `1 satisfies T`, `1 instanceof B`): every keyword is left alone, and only a
    // word that is none is an error. The table of keywords is TypeScript's, every one of them.
    assert.strictEqual(closes(`;\n  a: A = 1 ${word} // c </T>`), 'hidden', `a: A = 1 and ${word}`);
    assert.strictEqual(closes(`;\n  a: A = b ${word} // c </T>`), 'hidden', `a: A = b and ${word}`);
  }
  assert.ok(keywords > 80, `${keywords} keywords`);
  for (const word of ['b', 'x1', '$y', '_z', 'caf\u00e9', 'async1', 'Type', 'IN', 'Of', 'asy', 'ofs']) {
    assert.strictEqual(closes(`;\n  a = 1 ${word} // c </T>`), 'closes', `a = 1 and ${word}`);
    assert.strictEqual(closes(`;\n  a = 'b' ${word} // c </T>`), 'closes', `a = 'b' and ${word}`);
    assert.strictEqual(closes(`;\n  a = b ${word} // c </T>`), 'closes', `a = b and ${word}`);
  }
});

// A word after a `.` is a name, whatever it spells (`A.new`, `A.unique`: parseRightSideOfDot takes identifier names), and so is one after `typeof`, which takes an entity name, and `infer`, which takes an identifier (`infer
// keyof`); `keyof`, `readonly` and `unique` take a type, which `new` is the name of there (`keyof new`) and which they themselves may begin. A unicode escape is part of a name (`a\u0061b` is ONE identifier), and a hex,
// octal or binary literal ends at its last digit: `0x1Fin` is `0x1F` and `in`, which the scanner reads with no diagnostic (a word right after a decimal literal is TS1351). Each row is the text after the `)` of `<T>(x)`, up
// to and including what holds the closing tag: 'hidden' where a type may hold it, 'closes' where no type has the text. TypeScript says which: where a type is valid up to the closing tag its parser reports nothing before it.
test('typeMembersFail: a word after a `.` or an operator word, an escape in a name and a literal that ends before its word are read as TypeScript reads them', (t) => {
  const closes = (text) => {
    const read = elementChildren(`<T>(x)${text}`, 3, 'T', null, 6);
    return read === null ? 'unknown' : read.fails !== undefined ? 'fails' : read.hideable ? 'hidden' : 'closes';
  };
  const hidden = [
    // After a `.`, `typeof` and `infer`, every word is a name: the `,` or `;` after it ends a member, and the type goes on.
    ';\n  a: A.unique; // c </T>', ';\n  a: A.new, // c </T>', ';\n  a: A.keyof; // c </T>', ';\n  a: A.infer, // c </T>', ';\n  a: A.readonly; // c </T>', ';\n  a: A.typeof, // c </T>', ';\n  a: A.B.in; // c </T>',
    ';\n  a: A | A.unique; // c </T>', ';\n  a: typeof A.keyof; // c </T>', ';\n  a: typeof new; // c </T>', ';\n  a: typeof unique, // c </T>', ';\n  a: infer keyof, // c </T>', ';\n  a: infer infer; // c </T>', ';\n  a: infer unique, // c </T>',
    // After `keyof`, `readonly` and `unique` a type follows, which a keyword is the name of, or another of those words begins.
    ';\n  a: keyof new, // c </T>', ';\n  a: keyof typeof new; // c </T>', ';\n  a: readonly new; // c </T>', ';\n  a: keyof readonly A[], // c </T>', ';\n  a: keyof unique symbol, // c </T>', ';\n  a: unique keyof A; // c </T>',
    ';\n  a: readonly keyof A[]; // c </T>',
    // A name with an escape in it is one name: the escape goes on the name before it, and the name goes on with what follows.
    ';\n  a\\u0061b // c </T>', ';\n  a\\u0061b: A; // c </T>', ';\n  a: A\\u0061b; // c </T>', ';\n  a: A.b\\u0061; // c </T>', ';\n  a: \\u0061; // c </T>',
    // A hex, binary or octal literal ends at its last digit, and a word right after it is a second token — an operator, where it is one: a string or a regex after it begins one.
    ";\n  a: A = 0x1Fin 'b </T> c'", ";\n  a: A = 0b1in 'b </T> c'", ";\n  a: A = 0o7in 'b </T> c'", ";\n  a: A = 0x1Finstanceof 'b </T> c'", ";\n  a: A = 0x1Fin'b </T> c'", ';\n  a: A = 0x1Fin\n  /[</T>]/', ';\n  a: A = 0x1Fin /re </T>/',
    ";\n  a: A = 0x1Fnin 'b </T> c'", ";\n  a: A = 0x1Fin 0x1F in 'b </T> c'", ";\n  a: A = 0xFFin'x' // c </T>", ';\n  a: A = 0x1F in\n  /[</T>]/',
  ];
  const dead = [
    // A word that no operand has after it, and no type begins with: TS1110, TS1005.
    ';\n  a: keyof readonly, // c </T>', ';\n  a: keyof unique, // c </T>', ';\n  a: unique, // c </T>', ';\n  a: keyof, // c </T>', ';\n  a: new, // c </T>',
    // A word right after a decimal literal, and one that is no operator after a hex literal: two operands side by side, or an `as` and a regex where a type must be.
    ";\n  a: A = 1in 'b </T> c'", ";\n  a: A = 1.5in 'b </T> c'", ';\n  a: A = 1in\n  /[</T>]/', ';\n  a: A = 1\n  /[</T>]/', ";\n  a: A = 0x1Fb 'b </T> c'", ";\n  a: A = 0x1F 'b </T> c'", ";\n  a: A = 0x1Fn 'b </T> c'", ";\n  a: A = 0B1IN 'b </T> c'",
    ';\n  a: A = 0x1Fx // c </T>', ';\n  a: A = 0x1Fas\n  /[</T>]/', ';\n  a: A = 0x1F\n  /[</T>]/',
  ];
  for (const text of hidden) assert.strictEqual(closes(text), 'hidden', JSON.stringify(text));
  for (const text of dead) assert.strictEqual(closes(text), 'closes', JSON.stringify(text));
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const text of hidden) assert.ok(firstDiagnostic(ts, `${PROSE_HEAD}${text}\n}\n`) > PROSE_HEAD.length + text.indexOf('</T>'), `TypeScript parses ${JSON.stringify(text)} as a type up to the closing tag`);
  for (const text of dead) assert.ok(firstDiagnostic(ts, `${PROSE_HEAD}${text}\n}\n`) <= PROSE_HEAD.length + text.indexOf('</T>'), `TypeScript rejects ${JSON.stringify(text)} at or before the closing tag`);
});

// The claims are made over every text of up to three tokens of the pieces of a member and what TypeScript rejects there (numbers of every spelling, brackets, strings, tags, operators), over seeded draws of more, over runs of
// valid members that are mutated at one or two places — the texts that are nearest to a type, where a rule that says too much is wrong — and over every keyword of TypeScript where a word may stand, after a `.` or an
// operator word (`A.new`, `keyof new`, `infer keyof`), and right after a number (`0x1Fin`); over an import type with a line terminator, a space or a comment between its tokens, over `get`, `set` and every other modifier before a
// computed name that holds a comma and a regex, and over a `[` after a `:` or a type, whose first token is a `/`.
test('typeMembersFail, sweep (TypeScript parser): every text read as no type\'s members is rejected by TypeScript at or before what could hide the closing tag', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const keywords = [];
  for (let kind = ts.SyntaxKind.FirstKeyword; kind <= ts.SyntaxKind.LastKeyword; kind += 1) keywords.push(ts.tokenToString(kind));
  const sweeps = [
    ['every text of up to three of the first tokens', tokenTexts(BASE_TOKENS, 3), 20000],
    ['every text of up to two of all the tokens', tokenTexts(ALL_TOKENS, 2), 10000],
    ['seeded draws of four to seven of all the tokens', drawnTexts(ALL_TOKENS, 20261104, 40000), 30000],
    ['runs of valid members, mutated', memberTexts(20261105, 60000), 20000],
    ['every keyword in each place where a word may stand', keywordTexts(keywords), 30000],
    ['every keyword after each keyword that a type or a member may start with', keywordPairTexts(keywords), 8000],
    ['every keyword after a `.`, `typeof`, `infer`, `keyof`, `readonly` and `unique`, with what may follow', wordTexts(keywords), 8000],
    ['a number of every spelling and a word, a quote or a `/` right after it', numberWordTexts(keywords), 2000],
    ['an import type with trivia between its tokens, and a type query before a `(` on the next line', importTypeTexts(), 1500],
    ['seeded draws of an import type in each place a type stands', drawnImportTypeTexts(20261301, 20000), 14000],
    ['`get`, `set` and every other modifier before a computed name that holds a comma or a colon and a regex', accessorNameTexts(), 3000],
    ['seeded draws of a modifier, a computed name and a regex', drawnAccessorNameTexts(20261302, 20000), 8000],
    ['a `[` after a `:`, a type or an operator type, then trivia and a `/`', tupleTexts(), 2000],
    ['a `/` after an operand that ends in a bracket, or in none, behind a comment of every kind', bracketTexts(), 800],
  ];
  for (const [what, texts, least] of sweeps) {
    const { stats, unsound } = deadClaims(ts, texts);
    t.diagnostic(`${what}: ${stats.texts} texts (${stats.unterminated} end in a literal that nothing closes), ${stats.claims} claims that a type cannot have them, ${unsound.length} that TypeScript does not support`);
    assert.deepStrictEqual(unsound.slice(0, 5), [], `${what}: a text read as no type's members that TypeScript parses as them, or whose first diagnostic is after the thing that opens`);
    assert.ok(stats.claims >= least, `${what}: only ${stats.claims} claims were made, so the sweep proves little`);
  }
});

// A regex that a `/` on the line after a `//` note may begin and that ends at the closing tag's own `/` (`/b</T>`: the body `b<`, the flags `T`) is followed by the tag's `>`, a comparison, which wants an operand; where what follows the tag
// is none, no type that has the text for its members compiles, and the lexer says so (regexFailsInAType, cannotStartAnOperand). For every token that TypeScript's scanner has — every punctuator and every keyword — after the tag with no white space,
// after a space and after a line break, with and without an operand after it, and for each line that leaves a regex open (PROSE_OPEN_LINES) with what closes its bracket: where the lexer says that no type has the text, TypeScript
// rejects every type that has it. The tokens it does not say it for are the ones an operand may start with — both programs compile, and the guess stays — and a few that only the element compiles with, which are listed: they are refused too.
test('regexFailsInAType, sweep (TypeScript parser): wherever the lexer says that no type has a text whose regex ends at the closing tag, TypeScript rejects every type that has it', (t) => {
  const ts = loadTypescriptOracle();
  if (!ts) return t.skip('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to run it');
  const errors = (code) => ts.createSourceFile('snippet.tsx', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX).parseDiagnostics.length;
  const ELEMENT = JSON.stringify({ generic: false, ambiguity: null });
  // What closes the open bracket of a line, so that the members of a type with the same text can parse at all.
  const closers = (line) => (/^\[/.test(line) ? ['', ']: string', '];'] : /\(/.test(line) ? ['', '): void', ');'] : ['', ';']);
  const keys = new Map();
  let programs = 0;
  for (const line of PROSE_OPEN_LINES) {
    for (const token of tokenVocabulary(ts)) {
      for (const gap of [' ', '\n', '']) {
        for (const suffix of ['', ' y']) {
          const text = `<T>(x); ${line.replace('// note', '// c')}\n  /b</T>${gap}${token}${suffix}`;
          const claimed = JSON.stringify(opensTypeParameters(text, 0)) === ELEMENT;
          let typeCompiles = false;
          for (const closer of closers(line)) {
            programs += 1;
            if (errors(`interface I {\n  ${text}${closer}\n}`) === 0 || errors(`interface I {\n  ${text}${closer}`) === 0) typeCompiles = true;
          }
          const elementCompiles = errors(`const e = ${text};`) === 0 || errors(`const e = ${text}`) === 0;
          const key = `${JSON.stringify(gap)}${token}`;
          const entry = keys.get(key) || { claimed: 0, unclaimed: 0, typeCompiles: 0, onlyElement: 0, unsound: 0 };
          if (claimed) {
            entry.claimed += 1;
            if (typeCompiles) entry.unsound += 1;
          } else {
            entry.unclaimed += 1;
            if (typeCompiles) entry.typeCompiles += 1;
            else if (elementCompiles) entry.onlyElement += 1;
          }
          keys.set(key, entry);
        }
      }
    }
  }
  const all = [...keys];
  const claimedKeys = all.filter(([, entry]) => entry.claimed > 0);
  t.diagnostic(`${programs} type programs over ${all.length} tokens and spacings: ${claimedKeys.length} claimed that no type has the text, ${all.filter(([, entry]) => entry.typeCompiles > 0).length} that a type can have (guessed)`);
  assert.deepStrictEqual(all.filter(([, entry]) => entry.unsound > 0).map(([key]) => key), [], 'a token that the lexer says no type follows the regex with, which a type that compiles has');
  assert.deepStrictEqual(all.filter(([, entry]) => entry.claimed > 0 && entry.unclaimed > 0).map(([key]) => key), [], 'a token that is claimed after one line and not after another');
  assert.ok(claimedKeys.length >= 150, `only ${claimedKeys.length} tokens were claimed`);
  assert.ok(all.filter(([, entry]) => entry.typeCompiles > 0 && entry.claimed === 0).length >= 150, 'a type compiles with many tokens after the regex, and those stay guesses');
  // The tokens that the lexer does not claim and no type compiles with, but an element does: refused though TypeScript would say. `/` and `/=` begin a regex, which may close later on (`/b</T> / y /`); `==`, `===`, `>>>` and `>>>=` right
  // after the tag's `>` join it into `>=`, `>>` and the like — an error too, but not claimed.
  const onlyElement = all.filter(([, entry]) => entry.onlyElement > 0 && entry.typeCompiles === 0).map(([key]) => key).sort();
  assert.deepStrictEqual(onlyElement, ['" "/', '" "/=', '"\\n"/', '"\\n"/=', '""/', '""/=', '"">>>', '"">>>=', '""==', '""==='].sort(), 'the tokens that are refused though no type has them');
});

// What a closing tag that a string, a template or a comment in the parameter list holds is, in `interface I { <T>(x: "</T>") }`: a call signature, and `const e = <T>(x: "</T>;` is an element: both parse with no diagnostic. So a
// closing tag in the parameter list is a guess, and one that no string, template or comment holds is an element for certain, as it is after the parameter list.
test('a parameter list that holds its own closing tag in a string, a template or a comment is a guess; the same list with no closing tag in it, and after it, is an element for certain', (t) => {
  const GUESS = { generic: false, ambiguity: 'generic' };
  const ELEMENT = { generic: false, ambiguity: null };
  for (const text of [
    '<T>(x: "</T>") }', "<T>(x: '</T>') }", '<T>(x: `</T>`) }', '<T>(x /* </T> */) }', '<T>(x = "</T>") }', '<T>(x: "a</T>b", y) }', '<T>(x // </T>\n) }', '<T>(x: "\\"</T>") }', '<T>(x: "</T>"); m: 1', '<T>(x: "</T>"),', '<T>(x: "</T>")\n}',
    '<T>(x: "</T>");\n  m: number', '<T>(x: `a${y}</T>`) }', '<T>(x: "</T>")}',
  ]) assert.deepStrictEqual(opensTypeParameters(text, 0), GUESS, JSON.stringify(text));
  // The closing tag is right after the `)`, and the string closes before it: in code.
  for (const text of ['<T>(x: "a")</T>', '<T>(x: `a`)</T>', '<T>(x /* a */)</T>', '<T>(x: "a")\n</T>', '<T>(x: "</T>") a</T>', '<T>(x)</T>']) assert.deepStrictEqual(opensTypeParameters(text, 0), ELEMENT, JSON.stringify(text));
  const ts = loadTypescriptOracle();
  if (!ts) return t.diagnostic('no TypeScript parser oracle: set TYPESCRIPT_ORACLE_PATH to a typescript package to check the readings');
  for (const code of ['interface I { <T>(x: "</T>") }', 'interface I { <T>(x: `</T>`) }', 'type L = { <T>(x /* </T> */) };', 'interface I { <T>(x: "</T>"); m: 1 }', 'const e = <T>(x: "</T>;\nconst r = 1;']) assertTsParses(ts, code, code);
});

// ─── A comment in an expression container ────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// A comment is trivia to TypeScript's scanner wherever white space is, so a container in the text of an element is read past it, and a `}` in a comment is no end of the container: `<T>(x: { /* c */ readonly a: T }) => T` is a
// function type for certain — the element reading fails at `a`, as it does without the comment — and so is every shape of a container with a comment before, between and after its tokens.
test('a comment is trivia where a container in the text of an element is read: the shapes that fail without it fail with it', () => {
  const comments = ['/* c */', ' /* c */ ', '/**/', '/* } */', '/* </T> */', '/* c\n */', ' // c\n', ' // } </T>\n', '/* c */ /* d */', '\n// c\n/* d */\n', '/** @type {x} */'];
  const bodies = [
    '{ C readonly a: T }', '{ C a: T }', '{ a C : T }', '{ a? C : T }', '{ a C ?: T }', '{ [C k: string]: T }', '{ [k C : string]: T }', '{ [K C in keyof T]: T }', '{ m(C x: T): T }', '{ m(x C : T): T }', '{ m(x?C : T): T }',
    '{ 1 C : T }', '{ "a" C : T }', '{ new C (x: T): T }', '{ (C x: T): T }', '{ readonly C a: T }', '{ C get a(): T }', '{ a: T; C b: U }', '{ C }', '{ a, C b }', '{ ...a C }',
    // A comment after the last name of a run that a bracket or a call holds: the run goes on to the `]` or `)`, and the colon after it fails the container. With no space between, a comment that stands right after a name is passed over.
    '{ [a C]: T }', '{ [K in keyof T C]: T }', '{ m(a C): T }', '{ m(a, C b): T }', '{ m(C): T }', '{ m(a, b C): T }', '{ [aC]: T }', '{ m(aC): T }', '{ m(a,bC): T }', '{ [K in keyof TC]: T }',
  ];
  for (const comment of comments) {
    for (const body of bodies) {
      const type = body.replaceAll('C', comment);
      const code = `const f: <T>(x: ${type}) => T = g;\nconst s = '</T>;${READ_CALL};//'; ${READ_CALL};\n`;
      assert.deepStrictEqual(ambiguities(code), [], JSON.stringify(code));
      assert.strictEqual(maskOf(code).split('navigateTo(').length - 1, 1, `the type is code, the string is data and the real call is code: ${JSON.stringify(code)}`);
    }
  }
  // A comment whose end is not known leaves the container undecided: the text of the element is not read to its end.
  for (const text of ['({ a /* c }) => T', '({ a // c }) => T', '({ (x: T): T /* c }) => T']) assert.strictEqual(elementFailsAt(text, 0, text.lastIndexOf('=>')), -1, text);
  // A comment between the tokens of a tag is read as ever: undecided in the arrow reading, which does not read a comment in a tag.
  assert.strictEqual(elementFailsAt('(<b /* c */ x>y) => T', 0, '(<b /* c */ x>y) => T'.lastIndexOf('=>')), -1);
  // A comment that the window of the reading ends in has no known end, and what stands past the window is not read: a colon there, which fails a container, is not seen. Where the comment ends in the window it is.
  const cut = (comment, tail) => `<T>(x) {a ${comment}${'c'.repeat(2004 - `<T>(x) {a ${comment}`.length)}${tail} T}</T>`;
  assert.strictEqual(elementChildren(cut('/*', '*/:'), 3, 'T'), null);
  assert.strictEqual(elementChildren(cut('//', ':'), 3, 'T'), null);
  assert.ok(elementChildren('<T>(x) {a /* c */: T}</T>', 3, 'T').fails !== undefined);
  assert.ok(elementChildren('<T>(x) {a // c\n: T}</T>', 3, 'T').fails !== undefined);
});
