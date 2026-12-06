'use strict';
// Static purity check of the App Spec contract (engine/contract/): the transitive require closure of an entry module, and every
// way a module in it could reach outside itself or keep state between calls that a reading of its source can see.
//
// What it checks, per module, on the parsed source (the vendored TypeScript parser, so comments and strings are not code):
//   - every `require` is a call with ONE string literal `./<name>.js` naming a module in the same folder — no Node built-in, no
//     path out of the contract, no computed name, and `require` is never read any other way (`require.cache`, `require.resolve`);
//   - no free reference to a host or Node global (HOST_GLOBALS): `process`, `Buffer`, timers, `console`, `URL`, `globalThis`, …;
//   - no clock or randomness: `Date.now()`, `new Date()` / `Date()` with no argument, `Math.random()`;
//   - no `eval` or `Function` constructor, and `module` is only ever `module.exports = …`;
//   - no top-level `let` or `var`, and no top-level binding that the module's code mutates (an assignment to it or to a member of it,
//     `delete`, `++`/`--`, or a mutating method call — `.push`, `.set`, `.add`, …) — the forms module-level caches take.
// Limits (what a static read cannot see; the bare-context run in app-spec-contract-purity.test.js covers behaviour instead):
//   - aliasing: `const cache = TOP; cache.push(x)` mutates TOP through another name, and a function given TOP as an argument can
//     mutate it; only mutations spelled on the top-level name itself are seen;
//   - shadowing: a local that has the same name as a top-level binding is treated as that binding (so this errs towards flagging);
//   - dynamic access: `globalThis` is refused, but `(0, eval)`-style indirections and `this` at the top level are not modelled;
//   - a mutation inside a function that never runs is flagged like one that does (it is still state the module could keep).
const fs = require('node:fs');
const path = require('node:path');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');

const HOST_GLOBALS = new Set([
  'process', 'Buffer', 'global', 'globalThis', 'window', 'self', '__dirname', '__filename',
  'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask',
  'console', 'URL', 'URLSearchParams', 'fetch', 'TextEncoder', 'TextDecoder', 'performance', 'crypto', 'navigator',
  'eval', 'Function', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'WeakRef', 'FinalizationRegistry', 'Intl',
  'structuredClone', 'atob', 'btoa', 'AbortController', 'Blob', 'Worker', 'importScripts',
]);
const MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'add', 'delete', 'clear']);
const REQUIRE_RE = /^\.\/[A-Za-z0-9_.-]+\.js$/;

function analyze(entry) {
  const ts = loadVendoredTypeScript();
  const dir = path.dirname(entry);
  const findings = [];
  const modules = new Map();
  const queue = [path.basename(entry)];
  while (queue.length) {
    const name = queue.shift();
    if (modules.has(name)) continue;
    const file = path.join(dir, name);
    const text = fs.readFileSync(file, 'utf8');
    modules.set(name, { lines: text.split('\n').length, requires: [] });
    const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const at = (node) => `${name}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const flag = (node, what) => findings.push(`${at(node)} ${what}`);

    const topLevel = new Set();
    for (const s of sf.statements) {
      if (ts.isVariableStatement(s)) {
        const flags = s.declarationList.flags;
        if (!(flags & ts.NodeFlags.Const)) flag(s, `top-level ${flags & ts.NodeFlags.Let ? 'let' : 'var'}: module state`);
        for (const d of s.declarationList.declarations) bindingNames(ts, d.name, topLevel);
      } else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) topLevel.add(s.name.text);
    }

    const isPropertyName = (n) => {
      const p = n.parent;
      return (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n)
        || (ts.isMethodDeclaration(p) && p.name === n) || (ts.isBindingElement(p) && p.propertyName === n)
        || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p) || (ts.isPropertyDeclaration(p) && p.name === n)
        || (ts.isGetAccessor(p) && p.name === n) || (ts.isSetAccessor(p) && p.name === n);
    };
    const isDeclarationName = (n) => {
      const p = n.parent;
      return ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)
        || ts.isClassDeclaration(p) || ts.isBindingElement(p)) && p.name === n);
    };
    // The top-level name a member chain is rooted in: `X.a.b` / `X[k]` -> X.
    const rootName = (expr) => {
      let e = expr;
      while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
      return ts.isIdentifier(e) ? e.text : null;
    };
    const mutated = (target, node, how) => {
      const root = rootName(target);
      if (root && topLevel.has(root)) flag(node, `mutates top-level '${root}' (${how}): module state`);
    };

    (function walk(n) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require') {
        const arg = n.arguments[0];
        if (n.arguments.length !== 1 || !ts.isStringLiteral(arg)) flag(n, 'require with a computed name');
        else if (!REQUIRE_RE.test(arg.text) || !fs.existsSync(path.join(dir, arg.text))) flag(n, `require('${arg.text}') is not a module of the contract`);
        else { modules.get(name).requires.push(arg.text.slice(2)); queue.push(arg.text.slice(2)); }
      } else if (ts.isIdentifier(n) && !isPropertyName(n) && !isDeclarationName(n)) {
        const id = n.text;
        if (id === 'require' && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) flag(n, 'require read as a value');
        if (HOST_GLOBALS.has(id)) flag(n, `host global '${id}'`);
        if (id === 'module' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name.text === 'exports'
          && ts.isBinaryExpression(n.parent.parent) && n.parent.parent.left === n.parent && n.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)) flag(n, "'module' used other than 'module.exports = …'");
        if (id === 'exports' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) flag(n, "'exports' used: assign module.exports instead");
      }
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
        if (n.expression.text === 'Date' && n.name.text === 'now') flag(n, 'clock: Date.now');
        if (n.expression.text === 'Math' && n.name.text === 'random') flag(n, 'randomness: Math.random');
      }
      if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === 'Date' && !(n.arguments && n.arguments.length)) flag(n, 'clock: Date with no argument');
      if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        if (ts.isIdentifier(n.left) && topLevel.has(n.left.text)) flag(n, `assigns top-level '${n.left.text}': module state`);
        else if (!ts.isIdentifier(n.left)) mutated(n.left, n, 'member assignment');
      }
      if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
        if (ts.isIdentifier(n.operand) && topLevel.has(n.operand.text)) flag(n, `updates top-level '${n.operand.text}': module state`);
        else mutated(n.operand, n, 'update');
      }
      if (ts.isDeleteExpression(n)) mutated(n.expression, n, 'delete');
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && MUTATORS.has(n.expression.name.text)) mutated(n.expression.expression, n, `.${n.expression.name.text}()`);
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)
        && n.expression.expression.text === 'Object' && ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'].includes(n.expression.name.text) && n.arguments[0]) mutated(n.arguments[0], n, `Object.${n.expression.name.text}`);
      ts.forEachChild(n, (c) => { walk(c); });
    })(sf);
  }
  return { modules, findings };
}

function bindingNames(ts, n, out) {
  if (ts.isIdentifier(n)) out.add(n.text);
  else if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) for (const e of n.elements) if (!ts.isOmittedExpression(e)) bindingNames(ts, e.name, out);
}

module.exports = { analyze, HOST_GLOBALS };

if (require.main === module) {
  const { modules, findings } = analyze(path.resolve(process.argv[2]));
  console.log(`${modules.size} modules, ${[...modules.values()].reduce((a, m) => a + m.lines, 0)} lines`);
  for (const f of findings) console.log(f);
}