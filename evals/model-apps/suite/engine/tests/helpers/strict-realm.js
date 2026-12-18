'use strict';
// The two halves of the strict check on the engine bundle (scripts/host/bundle-engine.js): what the bundle could reach, read
// from its text, and what it does reach, caught while it runs. The rule both enforce is the hosting contract's: the engine
// assumes the ECMAScript language and its standard built-ins and nothing else — no `process`, no `console`, no timer, no
// `URL`, no clock and no randomness; everything else comes in through the ports the host passes to `createEngine`.
//
//   scanBundle(bundle)            → every finding, as { file, line, name, kind, detail, site }, mapped back to engine files
//   judgeBaseline(found, list)    → the findings a committed baseline does not waive, and its entries nothing uses
//   createStrictRealm({ mode })   → a fresh vm context with ONLY the allowed globals, whose global object traps the rest
//
// THE STATIC SCAN parses the bundle with the vendored TypeScript compiler (scripts/host/typescript-compiler.js) rather than a
// hand-written scanner: deciding whether a name is free needs real scopes (block scoping, hoisting, destructuring, default
// parameters, class and function expression names), which a tokenizer cannot give, and the compiler is already vendored for
// tests. The compiler only parses; scopes come from engine/build/js-scopes.js, which the bundler uses too (a parameter
// initializer does not see the body's `var`). It reports
//   - every free identifier (read or written, with no declaration in any enclosing scope) that is not an allowed global,
//     with the member chain read from it (`process.env.X`); `globalThis.X` is one, as `globalThis` is not allowed;
//   - `typeof X` of such a name, as kind 'guarded' — a guard is still a dependency on the host;
//   - a write to an allowed global (`Map = …`), as kind 'write';
//   - `Date` and `Math` in any form but the pure ones: `new Date(<one argument>)`, `Date.UTC(…)`, `Date.parse(<argument>)`,
//     `Math.<pure function>(…)`, `Math.<constant>`. The clock and randomness (`Date.now`, `new Date()`, `Date()`,
//     `Math.random`, a computed member, destructuring) are kind 'clock'; every other reference — an alias, an argument,
//     `Reflect.get(Date, …)`, `Date.bind`, `new Date(y, m, …)` (local time) — is kind 'ambient', used or not, because an alias
//     reaches the clock on a path no test drives; so is a string literal without a UTC offset SUPPLIED DIRECTLY as the
//     argument of `new Date` or `Date.parse` (redundant parentheses stripped; UTC_TEXT below), and `Date.parse()` with no
//     argument. Text reached any other way (a variable, a call, a concatenation) is the realm's to judge;
//   - by member NAME on any object (a scan cannot know types): `.constructor` (kind 'codegen': `x.constructor.constructor`
//     is a realm's `Function`), `getTimezoneOffset`, the local-time getters and setters of Date and `toDateString` /
//     `toTimeString`, and the locale methods (`toLocale…`, `localeCompare`), all kind 'ambient';
//   - `this` at the top level of a module (which is `module.exports`) or of the script;
//   - a module not in strict mode (a plain call's `this` is then the global object, and a stray assignment makes a global).
// The member rules are conservative NAMES, not data-flow. They over-flag: `.constructor` of anything (`new Error().constructor`
// is only `Error`, and is a finding), and `Math` in any non-pure form (`Reflect.ownKeys(Math)` only enumerates, and is a
// finding). A constant computed key — `x['constructor']`, a template literal without substitutions, `{ ['constructor']: c } = x`
// — is read as its name. They MISS what no name shows: a member reached by a name computed at run time (`x[k]`), and reflective
// lookups such as `Reflect.get(f, 'constructor')` or `Object.getOwnPropertyDescriptor(p, 'constructor').value`. For those
// the runtime realm is the check: code from text is off and every function constructor records, so a CALL made through
// them traps — on a path the test drives.
//
// THE RUNTIME REALM is a `vm` context made with code generation from strings off (`eval`, `new Function`), from which every
// global outside ALLOWED_GLOBALS is deleted, and whose global object then gets a Proxy as its prototype: a lookup of a name the
// global does not have reaches the Proxy, which records it, with the engine file and line of the frame that made it, and
// (mode 'throw') throws, or (mode 'record') answers "absent" as an empty host would. Every write to the global object — a
// set, a definition, a deletion, of a new name or an allowed one — is trapped as it happens through the contextified object
// (a Proxy too: Node forwards all three to it). With code generation off, every function's `constructor` (and those of async,
// generator and async generator functions) is a recording function too, so code from text is recorded even where a catch
// swallows the refusal; a frame running code made from text is attributed to owner 'generated'. The clock and the ambient entry points are replaced by recording functions:
// `Date.now`, `Date()`, `new Date()`, `Math.random`; Date's local-time getters and setters, `getTimezoneOffset` and its text
// forms (`toString`, which `String(date)` calls, `toDateString`, `toTimeString`); `new Date(y, m, …)`; and `new Date(x)` /
// `Date.parse(x)` unless — for `new Date` — x is a number, a Date, or text with a UTC designator or offset in the ECMA-262
// form, and — for `Date.parse` — x is such text only — any other x (an object, whose valueOf or toString could hand over local-time text after a check; undefined;
// a boolean) is refused before it is converted, and `Date.parse()` with no argument (NaN in the language) is refused rather
// than answered, as a call that can only be a mistake; and the locale methods of Date, Number,
// BigInt, Array, the typed arrays and String. So an alias the scan missed still fails when it runs. drain() then turns the
// event loop so work detached from a call is judged too, and compares the global object's prototype and every own
// descriptor with their state after setup: a change still present when the two are compared is found, one made and undone
// in between is not. Nothing of Node is reachable: no `require`, no `console`, no timers.
//
// LIMITS, stated so nobody reads more into a green run: a `vm` context is V8 with Node's embedding, not any particular host's
// engine; a trap fires only on a path the test drives (the scan is what covers the paths no test drives, and checks `Date`
// text only in a literal supplied directly as the argument); drain() waits DRAIN_TURNS (16) event-loop turns, each running every microtask queued so
// far — a promise chain that stays in the microtask queue finishes in one turn whatever its length, but a chain that hops
// through more host turns than that (each host callback scheduling the next), or that waits on a callback that never
// fires, is not judged. Check (b)'s judge (settleThenJudge in strict-sdk.test.js) drains, then checks that the test's
// manual scheduler holds no timer and the HTTP double has no answer in flight; it verifies nothing about other promise
// chains. And this is a check
// of this repository's own code, not a sandbox against hostile code (a host value a test passes in raw is reachable from the
// realm; check (b) passes everything through helpers/realm-bridge.js instead).

const path = require('node:path');
const vm = require('node:vm');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { analyzeScopes, isFunctionLike } = require('../../../../../../plugins/model-apps/engine/build/js-scopes.js');

// The ECMAScript (ECMA-262) global properties the engine may read: the value properties, the function properties and the
// constructors and namespaces of the standard library.
const ALLOWED_GLOBALS = Object.freeze([
  'Infinity', 'NaN', 'undefined',
  'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent',
  'AggregateError', 'Array', 'ArrayBuffer', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView', 'Date',
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
  'Float32Array', 'Float64Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Uint8Array', 'Uint8ClampedArray', 'Uint16Array',
  'Uint32Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Number', 'Object', 'Promise', 'Proxy', 'Reflect', 'RegExp', 'String',
  'Symbol', 'JSON', 'Math',
]);

// ECMAScript globals deliberately NOT allowed, and why. Everything V8 or Node adds beyond ECMA-262 is not allowed either.
const EXCLUDED_GLOBALS = Object.freeze({
  globalThis: 'the dynamic door to every global, allowed or not',
  eval: 'code from text', Function: 'code from text',
  WeakRef: 'observes garbage collection', FinalizationRegistry: 'observes garbage collection',
  SharedArrayBuffer: 'shared memory', Atomics: 'shared memory',
  escape: 'Annex B legacy', unescape: 'Annex B legacy',
  Iterator: 'not in every engine the plugin supports (Node 20 lacks it)', Float16Array: 'not in every engine the plugin supports',
  Intl: 'ECMA-402, not ECMA-262: a host need not have it', console: 'not ECMAScript', WebAssembly: 'not ECMAScript',
  Temporal: 'not yet ECMAScript; reads the clock',
});

// Math members with no ambient state: the functions (pure: the same arguments give the same answer) and the constants.
// Never `random`; nor members newer than every engine the plugin supports (`sumPrecise`, `f16round`).
const MATH_PURE = new Set(['abs', 'acos', 'acosh', 'asin', 'asinh', 'atan', 'atan2', 'atanh', 'cbrt', 'ceil', 'clz32', 'cos', 'cosh', 'exp',
  'expm1', 'floor', 'fround', 'hypot', 'imul', 'log', 'log10', 'log1p', 'log2', 'max', 'min', 'pow', 'round', 'sign', 'sin', 'sinh', 'sqrt',
  'tan', 'tanh', 'trunc']);
const MATH_CONSTANTS = new Set(['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2']);

// Member names that read the host's time zone or locale (on whatever object: a scan cannot know the type), and the one that
// reaches `Function` — `x.constructor.constructor` is the Function of x's realm, which makes code from text.
const LOCAL_TIME = ['Hours', 'Date', 'Day', 'Month', 'FullYear', 'Minutes', 'Seconds', 'Milliseconds', 'Year'].flatMap((n) => [`get${n}`, `set${n}`]);
const AMBIENT_MEMBERS = new Map([
  ['getTimezoneOffset', ['ambient', 'the host time zone']],
  ...[...LOCAL_TIME, 'toDateString', 'toTimeString'].map((n) => [n, ['ambient', 'local time: the host time zone']]),
  ...['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toLocaleUpperCase', 'toLocaleLowerCase', 'localeCompare']
    .map((n) => [n, ['ambient', 'the host locale']]),
  ['constructor', ['codegen', 'reaches Function, which makes code from text, possibly another realm\'s']],
]);
// Text that names an instant on its own: ECMA-262's date-time string format (https://tc39.es/ecma262/#sec-date-time-string-format)
// with a time AND a UTC designator or offset. A date-only form is UTC by the standard's rule, but nothing in the text says so
// and the rule is easy to misread, so it is refused with the forms read as local time (a date-time without an offset) and
// the ones left to the implementation (everything else). The fraction is exactly three digits, as the format has it. The
// static scan applies it to a literal handed to new Date / Date.parse; the realm, to every text it is handed.
const UTC_TEXT = /^(?:[+-]\d{6}|\d{4})-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_OTHER = 'Date (a reference outside new Date(x), Date.UTC(…) and Date.parse(x): an alias reaches the clock and the time zone)';
const MATH_OTHER = '(a reference outside Math.<pure function>(…) and Math.<constant>)';

let tsCache;
const typescript = () => (tsCache = tsCache || loadVendoredTypeScript());

// A bundle line → the engine file and line it came from (`modules[].line` is where each module's first line sits).
function locator(modules, prefix = 'engine/') {
  const sorted = [...(modules || [])].sort((a, b) => a.line - b.line);
  return (line) => {
    let hit = null;
    for (const m of sorted) if (m.line <= line) hit = m;
    return hit ? { file: prefix + hit.path, line: line - hit.line + 1 } : { file: '(bundle loader)', line };
  };
}

// A module factory in the bundle: `[function (exports, require, module) { … }, {…}]`.
const isFactory = (ts, n) => ts.isFunctionExpression(n) && n.parent && ts.isArrayLiteralExpression(n.parent)
  && n.parameters.map((p) => p.name.getText()).join() === 'exports,require,module';

const isCalleeOf = (ts, call, callee) => Boolean(call) && ts.isCallExpression(call) && call.expression === callee;
// `x.m = …`, `x.m += …`, `x.m++`, `delete x.m`: the member is written, not read.
function isWritten(ts, node) {
  const p = node.parent;
  if (ts.isBinaryExpression(p) && p.left === node) return p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  return ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p) || ts.isDeleteExpression(p);
}
// An identifier a statement assigns: `X = …`, `X += …`, `X++`, `for (X of …)`, and a target of a destructuring assignment
// (`[X] = …`, `({ k: X } = …)`, `({ X } = …)`, `[...X] = …`).
function isAssignmentTarget(ts, node) {
  const isAssignment = (b, kinds) => ts.isBinaryExpression(b) && kinds(b.operatorToken.kind);
  const anyAssignment = (k) => k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  const plainAssignment = (k) => k === ts.SyntaxKind.EqualsToken;
  const p = node.parent;
  if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) return p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken;
  if (isAssignment(p, anyAssignment) && p.left === node) return true;
  // Climb out of a would-be destructuring pattern; it is one only if the outermost literal is assigned or iterated into.
  let n = node;
  for (;;) {
    const up = n.parent;
    const step = (ts.isShorthandPropertyAssignment(up) && up.name === n) || (ts.isPropertyAssignment(up) && up.initializer === n)
      || ts.isSpreadElement(up) || ts.isSpreadAssignment(up) || ts.isArrayLiteralExpression(up) || ts.isObjectLiteralExpression(up);
    if (!step) break;
    n = up;
  }
  const top = n.parent;
  if ((ts.isForOfStatement(top) || ts.isForInStatement(top)) && top.initializer === n) return true;
  return n !== node && isAssignment(top, plainAssignment) && top.left === n;
}

// A free `Date` or `Math` is allowed only in these syntactic forms; anything else — an alias, an argument, `Reflect.get(Date,
// …)`, `Date.bind`, a computed member — can reach the clock, the randomness or the time zone on a path no test drives.
//   Date: new Date(<one argument>), Date.UTC(…), Date.parse(<argument>). Math: Math.<pure function>(…), Math.<constant>.
// (`new Date(y, m, …)` reads its fields as LOCAL time, so it is a finding too.) Answers [kind, detail], or null when allowed.
function intrinsicUse(ts, node) {
  const p = node.parent;
  // A literal supplied directly as the argument, redundant parentheses stripped (`new Date(('…'))` is the same argument).
  const unwrapped = (arg) => { let a = arg; while (a && ts.isParenthesizedExpression(a)) a = a.expression; return a; };
  const localText = (arg) => { const a = unwrapped(arg); return Boolean(a) && ts.isStringLiteralLike(a) && !UTC_TEXT.test(a.text); };
  const name = node.text;
  const destructured = ts.isVariableDeclaration(p) && p.initializer === node && ts.isObjectBindingPattern(p.name);
  if (ts.isElementAccessExpression(p) && p.expression === node) return ['clock', `${name}[…] (a computed member of ${name})`];
  if (destructured) return ['clock', `destructuring ${name}`];
  if (name === 'Date') {
    if (ts.isNewExpression(p) && p.expression === node) {
      const args = p.arguments || [];
      if (args.length === 0) return ['clock', 'new Date() (the current time)'];
      if (args.some((a) => ts.isSpreadElement(a))) return ['ambient', 'new Date(...) (a spread: any number of arguments)'];
      if (args.length > 1) return ['ambient', 'new Date(y, m, …) (fields read as local time)'];
      return localText(args[0]) ? ['ambient', 'new Date(text without a UTC offset)'] : null;
    }
    if (isCalleeOf(ts, p, node)) return ['clock', 'Date() (the current time, as text)'];
    if (ts.isPropertyAccessExpression(p) && p.expression === node) {
      const member = p.name.text;
      if (member === 'now') return ['clock', 'Date.now'];
      if (member === 'UTC' && isCalleeOf(ts, p.parent, p)) return null;
      if (member === 'parse' && isCalleeOf(ts, p.parent, p)) {
        const [first] = p.parent.arguments;
        if (!first || ts.isSpreadElement(first)) return ['ambient', 'Date.parse() (no argument)'];
        return localText(first) ? ['ambient', 'Date.parse(text without a UTC offset)'] : null;
      }
      return ['ambient', `Date.${member} (a member of Date outside UTC and parse)`];
    }
    return ['ambient', DATE_OTHER];
  }
  if (ts.isPropertyAccessExpression(p) && p.expression === node) {
    const member = p.name.text;
    if (member === 'random') return ['clock', 'Math.random'];
    const called = isCalleeOf(ts, p.parent, p);
    if (!isWritten(ts, p) && (called ? MATH_PURE.has(member) : MATH_CONSTANTS.has(member))) return null;
    return ['ambient', `Math.${member} ${MATH_OTHER}`];
  }
  return ['ambient', `Math ${MATH_OTHER}`];
}

// The name a member access, a destructuring or a destructuring assignment reads: `x.m`, `x['m']`, `{ m } = x`, `({ m: y } = x)`,
// and the same with a constant computed key (`{ ['m']: y } = x`, `` { [`m`]: y } = x ``).
function memberRead(ts, node) {
  const constant = (key) => {
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
    return ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression) ? key.expression.text : null;
  };
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) return constant(node.propertyName || node.name);
  if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isObjectLiteralExpression(node.parent)) {
    let target = node.parent; // a pattern only when the literal is (inside) the left side of `=`
    while (target.parent && (ts.isObjectLiteralExpression(target.parent) || ts.isArrayLiteralExpression(target.parent) || ts.isPropertyAssignment(target.parent))) target = target.parent;
    const assigned = ts.isBinaryExpression(target.parent) && target.parent.left === target && target.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    return assigned ? constant(node.name) : null;
  }
  return null;
}

/**
 * @param {{ code: string, modules: { path: string, line: number }[] }} bundle  what bundleEngine returns
 * @param {{ allowed?: readonly string[] }} [options]
 * @returns {{ file: string, line: number, name: string, kind: string, detail: string, site: string }[]} sorted by file, line,
 *   detail. `site` is the trimmed source line, which keys a baseline entry to one place (see judgeBaseline).
 */
function scanBundle(bundle, { allowed = ALLOWED_GLOBALS } = {}) {
  const ts = typescript();
  const sf = ts.createSourceFile('bundle.js', bundle.code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (sf.parseDiagnostics && sf.parseDiagnostics.length) throw new Error(`the bundle does not parse: ${sf.parseDiagnostics[0].messageText}`);
  const locate = locator(bundle.modules);
  const allow = new Set(allowed);
  const { isFree } = analyzeScopes(ts, sf);
  const lines = bundle.code.split(/\r\n|[\n\r\u2028\u2029]/);

  const findings = [];
  const add = (node, name, kind, detail) => {
    const bundleLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    findings.push({ ...locate(bundleLine), name, kind, detail, site: (lines[bundleLine - 1] || '').trim().slice(0, 200) });
  };
  const memberChain = (node) => {
    let text = node.text;
    for (let n = node; n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n; n = n.parent) text += `.${n.parent.name.text}`;
    return text;
  };

  (function visit(node) {
    if (ts.isIdentifier(node) && isFree(node)) {
      const name = node.text;
      if (!allow.has(name)) {
        const guarded = ts.isTypeOfExpression(node.parent);
        add(node, name, guarded ? 'guarded' : 'free', guarded ? `typeof ${name} (a guarded read of a host global)` : `${memberChain(node)} (a global outside the allow-list)`);
      } else if (isAssignmentTarget(ts, node)) {
        add(node, name, 'write', `${name} (a write of a global: every host shares the standard built-ins)`);
      } else if (name === 'Date' || name === 'Math') {
        const use = intrinsicUse(ts, node);
        if (use) add(node, name, use[0], use[1]);
      }
    }
    const member = memberRead(ts, node);
    if (member !== null && AMBIENT_MEMBERS.has(member)) {
      const [kind, why] = AMBIENT_MEMBERS.get(member);
      add(ts.isPropertyAccessExpression(node) ? node.name : node, member, kind, `.${member} (${why})`);
    }
    if (isFactory(ts, node)) {
      const first = node.body.statements[0];
      let strict = false; // the directive prologue: the leading string-literal statements
      for (const s of node.body.statements) {
        if (!(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression))) break;
        if (s.expression.getText(sf).slice(1, -1) === 'use strict') strict = true;
      }
      const where = locate(sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line + 2);
      if (!strict && !where.file.endsWith('.json')) add(first || node.body, 'use strict', 'sloppy', 'a module not in strict mode (a plain call\'s `this` is the global object, a stray assignment makes a global)');
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      let n = node.parent;
      while (n && !ts.isSourceFile(n) && !(isFunctionLike(ts, n) && !ts.isArrowFunction(n)) && !ts.isClassLike(n)) n = n.parent;
      if (ts.isSourceFile(n)) add(node, 'this', 'this', 'this at the top level of the script (the global object)');
      else if (isFactory(ts, n)) add(node, 'this', 'this', 'this at the top level of a module (module.exports)');
    }
    ts.forEachChild(node, visit);
  })(sf);

  return findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.detail < b.detail ? -1 : a.detail > b.detail ? 1 : 0)));
}

/**
 * Findings against a committed baseline, as MULTISETS of sites: an entry `{ file, kind, detail, site, reason }` waives ONE
 * finding with the same file, kind, detail and trimmed source line. A second occurrence — on another line, or the same line
 * written twice — needs its own entry, so one waiver cannot cover a new use. Line numbers are not part of the key, so an
 * edit above a waived site does not churn the baseline.
 * @returns {{ unwaived: object[], stale: object[] }}  findings no entry covers; entries no finding uses
 */
function judgeBaseline(found, baseline) {
  const key = (f) => JSON.stringify([f.file, f.kind, f.detail, f.site]);
  const left = new Map();
  for (const entry of baseline) left.set(key(entry), [...(left.get(key(entry)) || []), entry]);
  const unwaived = [];
  for (const f of found) {
    const waivers = left.get(key(f));
    if (waivers && waivers.length) waivers.pop(); else unwaived.push(f);
  }
  return { unwaived, stale: [...left.values()].flat() };
}

// One engine file, scanned as the bundle would hold it: the same factory around the same normalized text.
function scanModuleText(text, file) {
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  return scanBundle({ code: `([function (exports, require, module) {\n${body}\n}]);\n`, modules: [{ path: file, line: 2 }] });
}

// The realm's own setup, run inside it. `report` is the one host function it holds, in a closure no realm code can reach.
const SETUP_FILE = 'strict-realm-setup.js';
const BOOT_FILE = 'strict-realm-bootstrap.js';
const SETUP = `(function (report, allowed, throwing, writable, kept, trapCodegen, utcTextSource) {
  'use strict';
  const g = globalThis;
  const keep = new Set(allowed);
  const keptValues = kept.map((name) => [name, g[name]]);
  const stuck = [];
  for (const name of Reflect.ownKeys(g)) {
    if (typeof name === 'string' && !keep.has(name) && !Reflect.deleteProperty(g, name)) stuck.push(name);
  }
  if (stuck.length) return { stuck };
  const RealDate = g.Date;
  const RealTypeError = g.TypeError;
  const RealReferenceError = g.ReferenceError;
  const refuse = (kind, what) => { const message = report(kind, what); if (throwing) throw new RealTypeError(message); };
  const trapped = (kind, what, real) => function () {
    refuse(kind, what);
    return Reflect.apply(real, this, arguments);
  };
  const wrap = (owner, label, names, kind) => {
    for (const name of names) {
      const d = Reflect.getOwnPropertyDescriptor(owner, name);
      if (d && typeof d.value === 'function') Reflect.defineProperty(owner, name, { value: trapped(kind, label + '.' + name, d.value), writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
    }
  };
  // Code from text. With code generation off V8 refuses it anyway, but with an EvalError a catch can swallow unrecorded;
  // every function's \`constructor\` (\`[].constructor.constructor\` is this realm's Function, whatever was deleted from the
  // global) is a recording function instead, as are those of async, generator and async generator functions.
  if (trapCodegen) {
    const kinds = [['Function', function () {}], ['AsyncFunction', async function () {}], ['GeneratorFunction', function* () {}], ['AsyncGeneratorFunction', async function* () {}]];
    for (const [label, sample] of kinds) {
      const proto = Reflect.getPrototypeOf(sample);
      const d = Reflect.getOwnPropertyDescriptor(proto, 'constructor');
      Reflect.defineProperty(proto, 'constructor', { value: trapped('codegen', label, d.value), writable: d.writable, enumerable: d.enumerable, configurable: d.configurable });
    }
  }
  // The clock and the randomness.
  RealDate.now = trapped('clock', 'Date.now', RealDate.now);
  g.Math.random = trapped('clock', 'Math.random', g.Math.random);
  // The host's time zone: Date's local-time fields, its offset, and its text forms (Date.prototype.toString is local time, and
  // it is what String(date) and a template substitution call). The UTC forms and toISOString / toJSON stay.
  const local = ['Hours', 'Date', 'Day', 'Month', 'FullYear', 'Minutes', 'Seconds', 'Milliseconds', 'Year'].flatMap((n) => ['get' + n, 'set' + n]);
  wrap(RealDate.prototype, 'Date.prototype', [...local, 'getTimezoneOffset', 'toString', 'toDateString', 'toTimeString'], 'ambient');
  // The host's locale (ECMA-262 lets these follow it even with no Intl).
  const locale = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'];
  wrap(RealDate.prototype, 'Date.prototype', locale, 'ambient');
  wrap(g.Number.prototype, 'Number.prototype', ['toLocaleString'], 'ambient');
  wrap(g.BigInt.prototype, 'BigInt.prototype', ['toLocaleString'], 'ambient');
  wrap(g.Array.prototype, 'Array.prototype', ['toLocaleString'], 'ambient');
  wrap(Reflect.getPrototypeOf(g.Int8Array.prototype), 'TypedArray.prototype', ['toLocaleString'], 'ambient');
  wrap(g.String.prototype, 'String.prototype', ['localeCompare', 'toLocaleUpperCase', 'toLocaleLowerCase'], 'ambient');
  // What a Date is made from, or Date.parse reads: a number, a Date (any realm's: getTime checks the internal slot and runs
  // no code of the value's), or text with a UTC designator or offset (UTC_TEXT, outside). Nothing else — not an object whose
  // valueOf or toString would produce the text after the check, nor undefined, null, a boolean or a BigInt — and the check
  // converts nothing: it reads \`typeof\` and the slot only, so no code of the value's runs before the refusal.
  const utcText = new RegExp(utcTextSource);
  const regexpTest = RegExp.prototype.test;
  const isUtcText = (v) => Reflect.apply(regexpTest, utcText, [v]);
  const realGetTime = RealDate.prototype.getTime;
  const isDate = (v) => { try { Reflect.apply(realGetTime, v, []); return true; } catch { return false; } };
  const realParse = RealDate.parse;
  RealDate.parse = function parse(text) {
    if (arguments.length === 0) refuse('ambient', 'Date.parse() (no argument)');
    else if (typeof text !== 'string') refuse('ambient', 'Date.parse(a value other than text with a UTC offset)');
    else if (!isUtcText(text)) refuse('ambient', 'Date.parse(text without a UTC offset)');
    return Reflect.apply(realParse, this, arguments);
  };
  const DateTrap = new Proxy(RealDate, {
    apply(target, self, args) { refuse('clock', 'Date()'); return Reflect.apply(target, self, args); },
    construct(target, args, newTarget) {
      if (args.length === 0) refuse('clock', 'new Date()');
      else if (args.length > 1) refuse('ambient', 'new Date(y, m, …)');
      else if (typeof args[0] === 'string') { if (!isUtcText(args[0])) refuse('ambient', 'new Date(text without a UTC offset)'); }
      else if (typeof args[0] !== 'number' && !isDate(args[0])) refuse('ambient', 'new Date(a value other than a number, a Date or text with a UTC offset)');
      return Reflect.construct(target, args, newTarget);
    },
  });
  RealDate.prototype.constructor = DateTrap;
  g.Date = DateTrap;
  const allowWrite = new Set(writable);
  Object.setPrototypeOf(g, new Proxy(Object.create(null), {
    has(target, key) { if (typeof key !== 'string') return false; const m = report('read', key); if (throwing) throw new RealReferenceError(m); return false; },
    get(target, key) { if (typeof key !== 'string') return undefined; const m = report('read', key); if (throwing) throw new RealReferenceError(m); return undefined; },
    set(target, key, value, receiver) {
      const m = report('write', String(key));
      if (throwing || !allowWrite.has(key)) throw new RealTypeError(m);
      return Reflect.defineProperty(receiver, key, { value, writable: true, enumerable: false, configurable: true });
    },
    defineProperty(target, key) { throw new RealTypeError(report('write', String(key))); },
    getOwnPropertyDescriptor() { return undefined; },
    ownKeys() { return []; },
  }));
  // Installed globals (the realm's own, kept; or the host's), each behind a getter that reports who read it. A closure,
  // because \`globalThis\` is gone by now.
  const install = (name, value) => Object.defineProperty(g, name, {
    get() { report('installed', name); return value; },
    set(v) { report('write', name); value = v; },
    enumerable: false,
    configurable: true,
  });
  for (const [name, value] of keptValues) install(name, value);
  const names = () => Reflect.ownKeys(g).filter((k) => typeof k === 'string');
  // The global object as it stands: its prototype (the trap) and every own property's descriptor, compared by identity.
  const describe = () => [Reflect.getPrototypeOf(g), Reflect.ownKeys(g).map((k) => [k, Reflect.getOwnPropertyDescriptor(g, k)])];
  return { stuck, install, names, describe, TypeError: RealTypeError };
})`;

const FRAME = /^\s*at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/;
const GENERATED = /\(eval at |^\s*at eval \(/;
const DRAIN_TURNS = 16;

/**
 * @param {{ mode?: 'throw' | 'record', writable?: string[], install?: Record<string, unknown>, keep?: string[], codeFromStrings?: boolean }} [options]
 *   mode 'throw' (check a): any trap throws in the code that hit it. Mode 'record' (check b): a missing global reads as absent,
 *   so a host-probing library behaves as on a bare host, and the test judges the record afterwards. `writable`: globals the
 *   realm lets code create (record mode only). `install`: host-supplied globals defined after the strip; `keep`: the realm's
 *   own globals outside the allow-list to keep. Both sit behind a getter that records who read them, so a global a library
 *   needs is still caught when the engine reads it. `codeFromStrings`: allow `eval` / `Function` text (off by default).
 *   `bootstrap`: script text evaluated in the realm BEFORE the strip, answering `{ globals, ...rest }`: each of `globals` is
 *   installed as `install`'s are, and the whole answer is `realm.boot`. It is how a host's globals are made of the realm's own
 *   objects — an `install` value is made in this (Node) realm, and its prototype chain leads back here (`.constructor
 *   .constructor` is Node's Function), so a host that must keep Node out of reach makes them here instead.
 */
function createStrictRealm({ mode = 'throw', writable = [], install = {}, keep = [], codeFromStrings = false, bootstrap = null } = {}) {
  // The contextified object is a Proxy: Node forwards every set, definition and deletion on the realm's global object to it,
  // including the ones that never reach the global's prototype (a definition, or a sloppy `this.x = …` deleted again before
  // anyone looks), so once armed it sees each write as it happens. Reads are not trapped here; the prototype trap sees them.
  let armed = false;
  let forwarding = false; // the prototype trap's own definition of an allowed write: already reported
  let RealmTypeError = TypeError;
  const guarded = (key, apply) => {
    if (!armed || forwarding) return apply();
    const message = report('write', String(key));
    if (mode === 'throw' || !writable.includes(key)) throw new RealmTypeError(message);
    return apply();
  };
  const sandbox = new Proxy(Object.create(null), {
    set: (target, key, value) => guarded(key, () => Reflect.set(target, key, value)),
    defineProperty: (target, key, descriptor) => guarded(key, () => Reflect.defineProperty(target, key, descriptor)),
    deleteProperty: (target, key) => guarded(key, () => Reflect.deleteProperty(target, key)),
  });
  const context = vm.createContext(sandbox, { name: 'strict realm', codeGeneration: { strings: codeFromStrings, wasm: false } });
  const sources = new Map(); // filename → { owner, locate }
  const passing = new Set(); // host files whose frames are skipped: the bridge, which acts for the realm code that called it
  const events = [];
  const changed = [];

  function where() {
    const saved = Error.stackTraceLimit;
    Error.stackTraceLimit = 64;
    const stack = new Error().stack;
    Error.stackTraceLimit = saved;
    for (const frame of stack.split('\n').slice(1)) {
      // Code made from text (`Function(…)`, an indirect eval) runs in frames like
      //   at eval (eval at <anonymous> (C:\…\core.cjs:1:1), <anonymous>:3:8)
      // whose own position names no file. It is nobody's that this test can vouch for: owner 'generated', which fails a check.
      if (GENERATED.test(frame)) return { owner: 'generated', file: '(code made from text)', line: 0 };
      const m = FRAME.exec(frame);
      if (!m || m[1] === __filename || m[1] === SETUP_FILE || passing.has(m[1])) continue;
      const source = sources.get(m[1]);
      if (!source) return { owner: 'host', file: m[1], line: Number(m[2]) };
      return { owner: source.owner, ...source.locate(Number(m[2])) };
    }
    return { owner: 'unknown', file: '(no frame)', line: 0 };
  }
  function report(kind, name) {
    const at = where();
    events.push({ kind, name, ...at });
    const what = { write: 'a write of the global', clock: 'a call of', ambient: 'a call of', codegen: 'a reach for code from text through', installed: 'a read of the installed global' }[kind] || 'a read of the global';
    return `strict realm: ${what} '${name}' at ${at.file}:${at.line}`;
  }

  // Before the strip, so the bootstrap is written in plain ECMAScript; it runs before any code under test exists.
  const boot = bootstrap === null ? null : vm.runInContext(bootstrap, context, { filename: BOOT_FILE });
  const setup = vm.runInContext(SETUP, context, { filename: SETUP_FILE })(report, [...ALLOWED_GLOBALS], mode === 'throw', [...writable], [...keep], !codeFromStrings, UTC_TEXT.source);
  if (setup.stuck.length) throw new Error(`strict realm: cannot delete the global(s) ${[...setup.stuck].join(', ')}`);
  for (const [name, value] of Object.entries(install)) setup.install(name, value);
  if (boot !== null) for (const name of Object.keys(boot.globals)) setup.install(name, boot.globals[name]);
  RealmTypeError = setup.TypeError;
  const baseline = new Set([...setup.names(), ...Object.keys(sandbox)]);
  const [baseProto, baseOwn] = setup.describe();
  const baseDescriptors = new Map(baseOwn);
  armed = true;

  // What changed on the global object since setup, by identity: its prototype, and each own property's descriptor.
  function compareGlobal() {
    const [proto, own] = setup.describe();
    const out = [];
    if (proto !== baseProto) out.push('changed the prototype of the global object');
    const now = new Map(own);
    const fields = ['value', 'get', 'set', 'writable', 'enumerable', 'configurable'];
    for (const [key, d] of now) {
      const was = baseDescriptors.get(key);
      if (was && fields.some((f) => !Object.is(was[f], d[f]))) out.push(`changed the global ${String(key)}`);
      if (!was && typeof key === 'symbol') out.push(`new global ${String(key)}`);
    }
    for (const key of baseDescriptors.keys()) if (!now.has(key)) out.push(`removed the global ${String(key)}`);
    return out;
  }
  const line = (e) => `${e.kind} ${e.name} at ${e.file}:${e.line} (${e.owner})`;

  return {
    context,
    events,
    boot,
    /** Evaluate a classic script; `owner` labels the frames it runs ('engine', 'sdk', 'driver'), `modules` maps its lines. */
    evaluate(code, { filename, owner, modules = null }) {
      sources.set(filename, { owner, locate: modules ? locator(modules) : (n) => ({ file: filename, line: n }) });
      return vm.runInContext(code, context, { filename });
    },
    /** Skip a host file's frames when attributing, so an event is blamed on the realm code that called into it. */
    passThrough(filename) { passing.add(filename); },
    /** Record an event of `kind` as the realm's own traps do, and (mode 'throw') throw it, in the realm, as a TypeError. */
    refuse(kind, name) {
      const message = report(kind, name);
      if (mode === 'throw') throw new RealmTypeError(message);
      return message;
    },
    /** Register a file the realm runs by other means (helpers/bare-context.js), so its frames are attributed. */
    register(filename, owner) { sources.set(filename, { owner, locate: (n) => ({ file: path.basename(filename), line: n }) }); },
    /** Globals that appeared since setup (a write the trap could not stop) plus the sandbox object's keys. */
    newGlobals() {
      return [...new Set([...setup.names(), ...Object.keys(sandbox)])].filter((k) => !baseline.has(k)).sort();
    },
    /**
     * Let work still running when a call returned finish: turn the event loop DRAIN_TURNS times (each turn runs every
     * microtask queued so far, so a promise chain the engine detached from the call — `await 0` in a loop — runs to its end
     * unless it waits on a host timer the realm never had), then compare the global object with its state after setup.
     * Answers what arrived during the drain, and what changed, as leaks() lines; leaks() then includes them too.
     */
    async drain(turns = DRAIN_TURNS) {
      const before = events.length;
      for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
      const late = events.slice(before).map(line);
      const differences = compareGlobal().filter((d) => !changed.includes(d));
      changed.push(...differences);
      return [...new Set([...late, ...differences])];
    },
    /** Every event plus every new or changed global, as text (one line per distinct event): a check passes when this is empty. */
    leaks() {
      return [...new Set([...events.map(line), ...this.newGlobals().map((k) => `new global ${k}`), ...changed])];
    },
  };
}

module.exports = { ALLOWED_GLOBALS, EXCLUDED_GLOBALS, scanBundle, scanModuleText, judgeBaseline, createStrictRealm, locator };
