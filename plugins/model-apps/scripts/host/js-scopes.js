'use strict';
// Lexical scopes of a JavaScript file parsed by the vendored TypeScript compiler (scripts/lib/typescript-compiler.js), for the
// two tools that must know whether a name is FREE — declared nowhere around its use, so it reaches the global object or, in a
// CommonJS module, the wrapper's parameters: the engine bundler (scripts/host/bundle-engine.js, which finds the loader by its
// binding, not its spelling) and the strict scan of the bundle (engine/tests/helpers/strict-realm.js).
//
// The compiler only parses; the resolution is this file's, in two passes so that a use before a hoisted declaration resolves:
//   - a function has TWO scopes, as ECMA-262 FunctionDeclarationInstantiation gives it when a parameter has an initializer
//     (https://tc39.es/ecma262/#sec-functiondeclarationinstantiation): the parameters (with `arguments` and a function
//     expression's own name), and the body, which holds the body's `var`, `let`, `const`, function and class declarations.
//     A parameter initializer sees only the first: in `function f(x = typeof process) { var process; }` the `process` of the
//     initializer is the global one. (With simple parameters the split changes nothing a scan can observe.)
//   - `var` goes to the nearest function body (or the file, or a class static block); `let`, `const`, class and — the engine
//     is strict code — function declarations go to the nearest block, `for` head, `switch` case block or catch clause.
//   - a class has a scope holding its own name.
//   - a computed key of a method, getter or setter (`{ [k](p) {} }`, `class { get [k]() {} }`) is evaluated in the scope
//     around the method — the object literal's, or the class's — not in the method's parameter scope; a class field's key and
//     a static block are outside any function already.
// Not modelled, because neither tool accepts the code that needs it: `with`, sloppy-mode block functions (Annex B), and
// direct `eval` (both tools refuse `eval`).

/** Every name a binding pattern declares: `a`, `{ a, b: [c] }`, `[d, ...e]`. */
function bindingNames(ts, name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(ts, element.name, out);
  }
  return out;
}

const isFunctionLike = (ts, n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)
  || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);

/**
 * Whether an identifier READS or WRITES a binding, rather than naming something: a member name (`x.require`), a non-computed
 * key or method name (`{ require() {} }`), a declaration's own name, a label, `new.target` / `import.meta`. A shorthand
 * property (`{ require }`) is a read.
 */
function isReference(ts, node) {
  const p = node.parent;
  if (!p) return false;
  if ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && p.name === node) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p)
    || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p)) && p.name === node) return false;
  if (ts.isBindingElement(p) && (p.propertyName === node || p.name === node)) return false;
  if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)
    || ts.isClassDeclaration(p) || ts.isClassExpression(p)) && p.name === node) return false;
  if ((ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) && p.label === node) return false;
  if (ts.isMetaProperty(p)) return false;
  return true;
}

/**
 * @param {object} ts  the TypeScript namespace
 * @param {object} sf  a SourceFile parsed with parent pointers (`createSourceFile(…, true, …)`)
 * @returns {{
 *   root: { names: Set<string> },
 *   scopes: Map<object, { parent: object|null, names: Set<string>, node: object }>,
 *   scopeOf: (node: object) => object,
 *   declares: (node: object, name: string) => boolean,
 *   isFree: (identifier: object) => boolean,
 * }}
 *   `scopeOf(n)`: the innermost scope around n. `declares(n, name)`: some scope around n declares name. `isFree(id)`: the
 *   identifier is a reference no enclosing scope declares.
 */
function analyzeScopes(ts, sf) {
  const scopes = new Map();
  const make = (node, parent, vars) => { const s = { parent, names: new Set(), vars, node }; scopes.set(node, s); return s; };
  const varScope = (s) => { let x = s; while (!x.vars) x = x.parent; return x; };
  const root = make(sf, null, true);
  // A method's or accessor's computed key (`[k]() {}`) belongs to the scope around it, not to the method's own scopes.
  const keyScope = (node, child) => isFunctionLike(ts, node) && child === node.name && ts.isComputedPropertyName(child);

  (function declare(node, scope) {
    let inner = scope;
    if (isFunctionLike(ts, node)) {
      if (ts.isFunctionDeclaration(node) && node.name) scope.names.add(node.name.text);
      inner = make(node, scope, false); // the parameter scope
      if (!ts.isArrowFunction(node)) inner.names.add('arguments');
      if (ts.isFunctionExpression(node) && node.name) inner.names.add(node.name.text);
      for (const p of node.parameters) for (const n of bindingNames(ts, p.name)) inner.names.add(n);
      if (node.body && ts.isBlock(node.body)) make(node.body, inner, true); // the body scope, filled as the walk reaches it
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      if (ts.isClassDeclaration(node) && node.name) scope.names.add(node.name.text);
      inner = make(node, scope, false);
      if (node.name) inner.names.add(node.name.text);
    } else if (ts.isClassStaticBlockDeclaration(node)) {
      inner = make(node, scope, true);
    } else if (ts.isBlock(node) && scopes.has(node)) {
      inner = scopes.get(node);
    } else if ((ts.isBlock(node) && !ts.isClassStaticBlockDeclaration(node.parent))
      || ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) || ts.isCaseBlock(node) || ts.isCatchClause(node)) {
      inner = make(node, scope, false);
      if (ts.isCatchClause(node) && node.variableDeclaration) for (const n of bindingNames(ts, node.variableDeclaration.name)) inner.names.add(n);
    }
    if (ts.isVariableDeclarationList(node)) {
      const blockScoped = (node.flags & ts.NodeFlags.BlockScoped) !== 0;
      const target = blockScoped ? scope : varScope(scope);
      for (const d of node.declarations) for (const n of bindingNames(ts, d.name)) target.names.add(n);
    }
    ts.forEachChild(node, (child) => declare(child, keyScope(node, child) ? scope : inner));
  })(sf, root);

  // The scope a node's own text is evaluated in: the nearest scope-making ancestor. (A parameter's initializer: the function's
  // parameter scope; a body statement: the body scope; a computed key of a method or accessor: the scope AROUND the method —
  // ECMA-262 evaluates a PropertyName before it creates the method's function, https://tc39.es/ecma262/#sec-runtime-semantics-definemethod
  // — so in `{ [arguments[0]](process) {} }` neither the method's `arguments` nor its `process` covers the key.)
  const scopeOf = (node) => {
    for (let n = node.parent, from = node; n; from = n, n = n.parent) {
      if (keyScope(n, from)) continue;
      const s = scopes.get(n);
      if (s) return s;
    }
    return root;
  };
  const declares = (node, name) => { for (let s = scopeOf(node); s; s = s.parent) if (s.names.has(name)) return true; return false; };
  const isFree = (id) => ts.isIdentifier(id) && isReference(ts, id) && !declares(id, id.text);
  return { root, scopes, scopeOf, declares, isFree };
}

module.exports = { analyzeScopes, bindingNames, isFunctionLike, isReference };
