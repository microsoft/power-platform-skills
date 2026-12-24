'use strict';
// THE GUARD ON HOW THE PLUGIN REACHES THE SDK'S READS (sdk-routes.test.js runs it over the plugin's production JavaScript).
//
// Every read the plugin makes of the SDK goes through the family the SDK places it in (engine/support/sdk-families.js familiesOf), or
// is looked up there as own data (memberAt); every write still goes through the compatibility call shape by name
// (engine/transport/sdk-facade.js). The scan holds that BY NAME, not by guessing which receiver is an SDK:
//
//   1. Every statically named occurrence of one of the classified reads (engine/contract/create-kinds.json `reads`, and
//      generateGenPageRuntimeTypes, a local read of the workspace) is a finding - a property access, a call, an optional chain, a literal
//      bracket access, a destructuring key, a literal capability test (`'getRecord' in x`) and the member-name argument of memberAt -
//      UNLESS it is taken from a PROVEN family (2) that PLACEMENT puts it in, or selected by memberAt with that literal name, or it
//      matches one explicit exception (4). A declaration is not a lookup: an object literal's key or method, a class member, a string in
//      a table (PLACEMENT itself) and an assignment that defines a member (`port.getRecord = ...`) are not occurrences.
//   2. A family is PROVEN when it is `familiesOf(x).<family>` - familiesOf, memberAt and the module itself resolved by LEXICAL BINDING
//      to sdk-families.js (a `require`, a renamed destructuring, a namespace object, an alias, or the approved lazy adapter
//      support/lazy-functions.js lazyFunctions(() => require(...))), never by spelling - or a binding every write of which is one
//      (aliases and destructuring, `const { records } = familiesOf(sdk)`), or a parameter of a local helper that EVERY call in the file
//      supplies with the same proven family and whose name is never used but to call it (it does not escape). Through a proven family
//      or the families object, a write, a member no family holds, a read of another family, a family that does not exist, and a family
//      or member named at run time are findings. A proven family handed anywhere else - to a call that does not prove its parameter, into
//      an object, returned, spread - is an UNPROVEN HANDOFF and a finding: the code it reaches is not checked as a family.
//   3. A member named at run time on a known SDK (a binding the file hands to familiesOf or memberAt) is unresolved dispatch: a finding.
//   4. An exception names its file, the enclosing binding (the nearest named function, variable, property or method around the
//      occurrence, `(module)` at the top), the occurrence's exact source text and its EXACT multiplicity, with why. An occurrence beyond
//      that count is a finding; an exception that matches fewer is STALE and fails too. No file is exempted whole.
//
// `routed` lists every occurrence the scan accepted as a family route (file, line, member, how), so a test can pin the routed sites
// against an independent enumeration and mutate each one.
//
// Limits, so nobody reads more into a green run: this is a static guarantee over what is written. A member name computed at run time is
// seen only where it reaches a known SDK, a families object or a proven family (3, 2); one computed and applied to an object the file
// never ties to the SDK is not. Bindings are resolved lexically per file; a value that crosses a module boundary is proven only where
// it is a call of familiesOf in the file that reads it.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('../vendor/acorn.cjs');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const REGISTER = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'create-kinds.json'));
const { PLACEMENT } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'sdk-families.js'));

const READS = Object.freeze([...REGISTER.methods.doesNotCreate.reads.methods, 'generateGenPageRuntimeTypes']);
const READ_SET = new Set(READS);
const PLACED_IN = new Map(Object.entries(PLACEMENT).flatMap(([family, members]) => members.map((member) => [member, family])));
const FAMILY_SET = new Set(Object.keys(PLACEMENT));
const FAMILIES_MODULE = 'engine/support/sdk-families.js';
const LAZY_MODULE = 'engine/support/lazy-functions.js';

const EXCEPTIONS = Object.freeze(require('./sdk-read-guard-exceptions.js').map(Object.freeze));

function parse(text) {
  const options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true, locations: true };
  try {
    return acorn.parse(text, { ...options, sourceType: 'script' });
  } catch {
    return acorn.parse(text, { ...options, sourceType: 'module' });
  }
}

const SKIP = new Set(['loc', 'start', 'end', 'type', 'raw', 'regex', 'bigint']);
function children(node) {
  const out = [];
  for (const key of Object.keys(node)) {
    if (SKIP.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) { for (const child of value) if (child && typeof child.type === 'string') out.push([key, child]); }
    else if (value && typeof value.type === 'string') out.push([key, value]);
  }
  return out;
}
const isFunction = (n) => n && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression');
const unwrap = (node) => {
  let n = node;
  while (n && (n.type === 'ChainExpression' || n.type === 'ParenthesizedExpression')) n = n.expression;
  return n;
};
// A property's name when it is written as one (`.x`, `['x']`, `` [`x`] ``), else null.
function keyOf(node, computed) {
  if (!computed) return node.type === 'Identifier' ? node.name : node.type === 'Literal' ? String(node.value) : node.type === 'PrivateIdentifier' ? `#${node.name}` : null;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}
const stringOf = (node) => {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0].value.cooked;
  return null;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// LEXICAL SCOPES. Pass 1 declares every binding in its scope (var and a parameter in the function, let/const/class/a function
// declaration in its block); pass 2 resolves each identifier read or written to the binding the scope chain finds, or to none (a global).
class Scope {
  constructor(node, parent, fn) { this.node = node; this.parent = parent; this.fn = fn ? this : parent.fn; this.names = new Map(); }
  lookup(name) { for (let s = this; s; s = s.parent) if (s.names.has(name)) return s.names.get(name); return undefined; }
}

function analyze(ast) {
  const scopeAt = new Map(); // a scope-making node -> its scope
  const bindingOf = new Map(); // an Identifier node -> its binding
  const bindings = [];
  const patternSource = new Map(); // an ObjectPattern -> { root, path } (root: an expression, or { param: binding })
  const declare = (scope, id, binding) => {
    let b = scope.names.get(id.name);
    if (!b) { b = { name: id.name, writes: [], refs: [], decl: id, ...binding }; scope.names.set(id.name, b); bindings.push(b); }
    bindingOf.set(id, b);
    return b;
  };
  // Each identifier a pattern binds, with the path of keys from the pattern's value to it (a null key: an index, a rest, a computed key).
  const patternIds = (pattern, pathSoFar, visit, root) => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') return visit(pattern, pathSoFar, false);
    if (pattern.type === 'AssignmentPattern') return patternIds(pattern.left, pathSoFar, (id, p) => visit(id, p, true), root);
    if (pattern.type === 'ObjectPattern') {
      patternSource.set(pattern, { root, path: pathSoFar });
      for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') patternIds(prop.argument, [...pathSoFar, null], visit, root);
        else patternIds(prop.value, [...pathSoFar, keyOf(prop.key, prop.computed)], visit, root);
      }
      return;
    }
    if (pattern.type === 'ArrayPattern') { for (const el of pattern.elements) patternIds(el, [...pathSoFar, null], visit, root); return; }
    if (pattern.type === 'RestElement') return patternIds(pattern.argument, [...pathSoFar, null], visit, root);
    // A member expression as an assignment target binds nothing.
  };
  const declarePattern = (scope, pattern, write, root) => patternIds(pattern, [], (id, p, withDefault) => {
    const b = declare(scope, id, { kind: write.kind });
    b.writes.push(withDefault ? { unknown: true } : { ...write, path: p });
  }, root);

  const declareFunction = (node, scope) => {
    const fnScope = new Scope(node, scope, true);
    scopeAt.set(node, fnScope);
    if (node.type === 'FunctionExpression' && node.id) declare(fnScope, node.id, { kind: 'self' }).writes.push({ unknown: true });
    node.params.forEach((param, index) => {
      if (param.type === 'Identifier') declare(fnScope, param, { kind: 'param' }).writes.push({ param: node, index });
      else declarePattern(fnScope, param, { kind: 'param', unknown: true }, { param: node, index });
    });
    const body = node.body;
    if (body.type === 'BlockStatement') { scopeAt.set(body, fnScope); for (const s of body.body) pass1(s, fnScope); } else pass1(body, fnScope);
    for (const param of node.params) pass1Pattern(param, fnScope);
  };
  // The expressions inside a pattern (defaults, computed keys), declared in `scope`.
  const pass1Pattern = (pattern, scope) => {
    if (!pattern) return;
    if (pattern.type === 'AssignmentPattern') { pass1Pattern(pattern.left, scope); pass1(pattern.right, scope); return; }
    if (pattern.type === 'ObjectPattern') { for (const p of pattern.properties) { if (p.type === 'RestElement') pass1Pattern(p.argument, scope); else { if (p.computed) pass1(p.key, scope); pass1Pattern(p.value, scope); } } return; }
    if (pattern.type === 'ArrayPattern') { for (const el of pattern.elements) pass1Pattern(el, scope); return; }
    if (pattern.type === 'RestElement') { pass1Pattern(pattern.argument, scope); return; }
    if (pattern.type !== 'Identifier') pass1(pattern, scope);
  };
  function pass1(node, scope) {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'Program': { const s = new Scope(node, null, true); scopeAt.set(node, s); for (const st of node.body) pass1(st, s); return; }
      case 'FunctionDeclaration': {
        const b = declare(scope, node.id, { kind: 'function' });
        b.writes.push({ fn: node });
        declareFunction(node, scope);
        return;
      }
      case 'FunctionExpression': case 'ArrowFunctionExpression': declareFunction(node, scope); return;
      case 'ImportDeclaration': {
        // `import * as F` and a default import bind the module; `import { familiesOf as fo }` binds its named export.
        for (const spec of node.specifiers) {
          const imported = spec.type === 'ImportNamespaceSpecifier' ? '*' : spec.type === 'ImportDefaultSpecifier' ? 'default' : keyOf(spec.imported, false);
          declare(scope, spec.local, { kind: 'import' }).writes.push({ import: { source: node.source.value, imported } });
        }
        return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        if (node.type === 'ClassDeclaration' && node.id) declare(scope, node.id, { kind: 'class' }).writes.push({ unknown: true });
        let inner = scope;
        if (node.type === 'ClassExpression' && node.id) { inner = new Scope(node, scope, false); scopeAt.set(node, inner); declare(inner, node.id, { kind: 'class' }).writes.push({ unknown: true }); }
        if (node.superClass) pass1(node.superClass, inner);
        pass1(node.body, inner);
        return;
      }
      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? scope.fn : scope;
        for (const d of node.declarations) {
          if (d.init) declarePattern(target, d.id, { kind: node.kind, value: d.init }, d.init);
          else declarePattern(target, d.id, { kind: node.kind, none: true }, null);
          pass1Pattern(d.id, scope);
          if (d.init) pass1(d.init, scope);
        }
        return;
      }
      case 'BlockStatement': case 'StaticBlock': {
        const s = new Scope(node, scope, node.type === 'StaticBlock');
        scopeAt.set(node, s);
        for (const st of node.body) pass1(st, s);
        return;
      }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'SwitchStatement': {
        const s = new Scope(node, scope, false);
        scopeAt.set(node, s);
        for (const [, child] of children(node)) pass1(child, s);
        return;
      }
      case 'CatchClause': {
        const s = new Scope(node, scope, false);
        scopeAt.set(node, s);
        if (node.param) { declarePattern(s, node.param, { kind: 'catch', unknown: true }, null); pass1Pattern(node.param, s); }
        scopeAt.set(node.body, s);
        for (const st of node.body.body) pass1(st, s);
        return;
      }
      default:
        for (const [, child] of children(node)) pass1(child, scope);
    }
  }
  pass1(ast, null);

  // Pass 2: references. `parents` records every node's parent and the key it sits under.
  const parents = new Map();
  const assignTargets = (pattern, scope, write, root) => patternIds(pattern, [], (id, p, withDefault) => {
    const b = scope.lookup(id.name);
    if (b) { bindingOf.set(id, b); b.writes.push(withDefault || write.unknown ? { unknown: true } : { ...write, path: p }); }
  }, root);
  function pass2(node, scope, parent, key) {
    if (!node || typeof node.type !== 'string') return;
    parents.set(node, [parent, key]);
    const own = scopeAt.get(node);
    const inner = own || scope;
    if (node.type === 'Identifier') {
      if (bindingOf.has(node)) return; // a declaration
      if (parent) {
        if ((parent.type === 'MemberExpression' && key === 'property' && !parent.computed)
          || ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && key === 'key' && !parent.computed)
          || ((parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') && key === 'label')
          || (parent.type === 'ImportSpecifier' && key === 'imported') || ((parent.type === 'ExportSpecifier' || parent.type === 'ExportAllDeclaration') && key === 'exported')
          || parent.type === 'MetaProperty') return;
      }
      const b = inner.lookup(node.name);
      if (b) { bindingOf.set(node, b); b.refs.push(node); }
      return;
    }
    if (node.type === 'AssignmentExpression') {
      if (node.left.type === 'Identifier' || node.left.type === 'ObjectPattern' || node.left.type === 'ArrayPattern') {
        assignTargets(node.left, inner, node.operator === '=' ? { value: node.right } : { unknown: true }, node.operator === '=' ? node.right : null);
      }
    } else if (node.type === 'UpdateExpression' && node.argument.type === 'Identifier') {
      const b = inner.lookup(node.argument.name);
      if (b) b.writes.push({ unknown: true });
    } else if ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left.type !== 'VariableDeclaration') {
      assignTargets(node.left, inner, { unknown: true }, null);
    }
    for (const [childKey, child] of children(node)) pass2(child, inner, node, childKey);
  }
  pass2(ast, null, null, null);
  return { bindingOf, bindings, patternSource, parents };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// WHAT A VALUE IS, as far as the grammar proves: the sdk-families module (or the lazy adapter's view of it), one of its selectors
// (familiesOf, memberAt) or producers (FAMILIES, mapFamilies), a families object (familiesOf's answer), one family of it. Anything
// else is null.
const K = {
  module: { t: 'module' }, lazyAdapterModule: { t: 'lazyAdapterModule' }, lazy: { t: 'lazy' }, lazyModule: { t: 'lazyModule' },
  selector: (name) => ({ t: 'selector', name }), producer: (name) => ({ t: 'producer', name }),
  families: { t: 'families' }, family: (name) => ({ t: 'family', name }), prepareKey: { t: 'prepareKey' },
};
const SELECTORS = new Set(['familiesOf', 'memberAt']);
const PRODUCERS = new Set(['FAMILIES', 'mapFamilies']);
const same = (a, b) => (a === null || b === null ? a === b : a.t === b.t && a.name === b.name);
const isFamilyish = (k) => !!k && (k.t === 'families' || k.t === 'family');
const isModule = (k) => !!k && (k.t === 'module' || k.t === 'lazyModule' || k.t === 'lazyAdapterModule');
const fromModule = (kind, key) => {
  if (!kind || key === null || key === undefined) return null;
  if (kind.t === 'module' || kind.t === 'lazyModule') return SELECTORS.has(key) ? K.selector(key) : PRODUCERS.has(key) ? K.producer(key) : null;
  // The adapter's PREPARE is the one key a lazy group may be destructured by as a computed key (it loads the group ahead, below).
  if (kind.t === 'lazyAdapterModule') return key === 'lazyFunctions' ? K.lazy : key === 'PREPARE' ? K.prepareKey : null;
  return null;
};

// The LISTED private helpers: a function that takes one family at one argument position and reads through it. Each is a family
// parameter only while it stays private and called directly, and every call hands it that family as `familiesOf(x).<family>`.
const LISTED_HELPERS = Object.freeze([
  {
    file: 'engine/features/app/ai-app-settings.js', helper: 'recordQuery', index: 0, family: 'records',
    why: 'the app-scope AI reads send through it, so a reader with no record read fails as `read.queryRecords is not a function`, as they always did',
  },
  {
    file: 'engine/features/app/sitemap-pages.js', helper: 'listApps', index: 0, family: 'records',
    why: 'the cross-app scan sends through it, so a holder with no record read fails as `sdk.queryRecords is not a function`, as it always did',
  },
].map(Object.freeze));
// The SDKs a file reaches at a production boundary without handing each use to a selector: every binding of that name in the file is a
// known SDK (no alias, no member named at run time).
// The global reflective lookups that take (object, name): on a known SDK with a name given at run time each is a dynamic member lookup.
const REFLECTIVE_LOOKUPS = Object.freeze({
  Reflect: Object.freeze(['get', 'has', 'getOwnPropertyDescriptor']),
  Object: Object.freeze(['getOwnPropertyDescriptor', 'hasOwn']),
});
const BOUNDARIES = Object.freeze([
  {
    file: 'engine/build/dashboard-facet.js', name: 'ws',
    why: 'the declared dashboard\'s forked child (forkOf): its permit\'s fetchArtifact is read from the child\'s session family',
  },
].map(Object.freeze));

/**
 * The findings, routed read sites and stale exceptions of one file. `helpers` replaces the file's listed helpers (for a planted case).
 * @param {string} text
 * @param {string} file the file's name from the plugin's root
 * @param {{ helpers?: {helper: string, index: number, family: string}[] }} [options]
 */
function scanSource(text, file, { helpers } = {}) {
  const ast = parse(text);
  const { bindingOf, bindings, patternSource, parents } = analyze(ast);
  const source = (node) => text.slice(node.start, node.end).replace(/\s+/g, ' ');
  // A relative specifier as the module Node loads: an extensionless `require('./support/sdk-families')` is sdk-families.js itself, so it
  // binds the same selectors (a bundler resolves the extensionless ESM spelling the same way).
  const resolve = (spec) => {
    if (typeof spec !== 'string' || !spec.startsWith('.')) return null;
    const joined = path.posix.join(path.posix.dirname(file), spec);
    return path.posix.extname(joined) ? joined : `${joined}.js`;
  };
  const moduleKind = (mod) => (mod === FAMILIES_MODULE ? K.module : mod === LAZY_MODULE ? K.lazyAdapterModule : null);
  const requiredModule = (call) => {
    const n = unwrap(call);
    if (!n || n.type !== 'CallExpression' || n.callee.type !== 'Identifier' || n.callee.name !== 'require' || bindingOf.has(n.callee)) return null;
    return n.arguments.length === 1 ? resolve(stringOf(n.arguments[0])) : null;
  };
  // A node's parent and its key there, past a chain or parentheses: [the outermost wrapper, parent, key].
  const up = (node) => {
    let n = node;
    let p = parents.get(n);
    while (p && p[0] && (p[0].type === 'ChainExpression' || p[0].type === 'ParenthesizedExpression')) { n = p[0]; p = parents.get(n); }
    return [n, ...(p || [null, null])];
  };
  const functionOf = (b) => {
    if (b.kind === 'function' && b.writes.length === 1 && b.writes[0].fn) return b.writes[0].fn;
    const w = b.writes[0];
    if (b.kind === 'const' && b.writes.length === 1 && w.value && (w.path || []).length === 0 && isFunction(unwrap(w.value))) return unwrap(w.value);
    return null;
  };
  const exported = (b) => {
    let n = b.decl;
    for (let p = parents.get(n); p && p[0]; n = p[0], p = parents.get(n)) {
      if (p[0].type.startsWith('Export')) return true;
      if (p[0].type === 'Program' || p[0].type === 'BlockStatement') return false;
    }
    return false;
  };

  // The listed helpers of this file, each found by its binding; its parameter is proven below, once kinds can be computed.
  const listed = (helpers || LISTED_HELPERS.filter((h) => h.file === file)).map((h) => ({ ...h, file }));
  const staleHelpers = [];
  const helperOf = new Map(); // a helper's binding -> { entry, fn, calls, sound }
  for (const entry of listed) {
    const b = bindings.find((x) => x.name === entry.helper && functionOf(x));
    if (!b) { staleHelpers.push({ ...entry, matched: 0 }); continue; }
    const calls = [];
    let direct = true;
    for (const ref of b.refs) {
      const [parent, key] = parents.get(ref) || [];
      if (parent && parent.type === 'CallExpression' && key === 'callee' && !parent.arguments.some((a) => a.type === 'SpreadElement')) calls.push(parent);
      else direct = false;
    }
    helperOf.set(b, { entry, fn: functionOf(b), calls, sound: direct && !exported(b), binding: b });
  }
  const paramOf = new Map(); // a proven helper parameter's binding -> { family, calls, index }

  const memo = new Map();
  function bindingKind(b) {
    if (memo.has(b)) return memo.get(b);
    memo.set(b, null); // a cycle proves nothing
    let kind = null;
    if (b.writes.length === 1) {
      const w = b.writes[0];
      if (w.import) {
        const mk = moduleKind(resolve(w.import.source));
        kind = !mk ? null : w.import.imported === '*' || w.import.imported === 'default' ? mk : fromModule(mk, w.import.imported);
      } else if (w.param !== undefined) {
        kind = paramOf.has(b) ? K.family(paramOf.get(b).family) : null;
      } else if (w.value && !w.unknown && b.kind === 'const') {
        const value = unwrap(w.value);
        const p = w.path || [];
        const vk = kindOf(value);
        // `const f = <a family expression>` and `const F = require(...)` / lazyFunctions(...) bind what they are; an alias of a binding
        // (`const fo = familiesOf`, `const again = records`) binds nothing the grammar follows. A selector or producer is bound only by
        // destructuring the module (`const { familiesOf: fo } = require(...)`).
        if (p.length === 0 && value.type !== 'Identifier' && (isModule(vk) || (vk && vk.t === 'family'))) kind = vk;
        else if (p.length === 1 && isModule(vk)) kind = fromModule(vk, p[0]);
      }
    }
    memo.set(b, kind);
    return kind;
  }
  function kindOf(node) {
    const n = unwrap(node);
    if (!n) return null;
    if (n.type === 'Identifier') { const b = bindingOf.get(n); return b ? bindingKind(b) : null; }
    if (n.type === 'CallExpression') {
      const mk = moduleKind(requiredModule(n));
      if (mk) return mk;
      const callee = kindOf(n.callee);
      if (callee && callee.t === 'selector' && callee.name === 'familiesOf') return K.families;
      // The approved lazy adapter: lazyFunctions(() => require('.../sdk-families.js')) is the module, loaded on first use.
      if (callee && callee.t === 'lazy' && n.arguments.length === 1 && isFunction(n.arguments[0]) && n.arguments[0].params.length === 0) {
        const body = n.arguments[0].body;
        const ret = body.type === 'BlockStatement' ? (body.body.length === 1 && body.body[0].type === 'ReturnStatement' ? body.body[0].argument : null) : body;
        if (ret && requiredModule(ret) === FAMILIES_MODULE) return K.lazyModule;
      }
      return null;
    }
    if (n.type === 'MemberExpression') {
      const o = kindOf(n.object);
      const key = keyOf(n.property, n.computed);
      if (o && o.t === 'families') return K.family(key); // a family PLACEMENT lacks is still one, reported where it is named
      return fromModule(o, key);
    }
    return null;
  }
  // A family expression handed as itself: `familiesOf(x).<family>` (not a binding of one).
  const familyExpression = (node, family) => {
    const n = unwrap(node);
    return !!n && n.type === 'MemberExpression' && same(kindOf(n), K.family(family));
  };
  for (const h of helperOf.values()) {
    const param = h.fn.params[h.entry.index];
    const pb = param && param.type === 'Identifier' ? bindingOf.get(param) : undefined;
    if (h.sound && pb && pb.writes.length === 1 && h.calls.length && h.calls.every((c) => familyExpression(c.arguments[h.entry.index], h.entry.family))) {
      paramOf.set(pb, { family: h.entry.family, calls: h.calls, index: h.entry.index });
      h.proven = true;
    }
  }
  memo.clear();
  // A family handed to a listed helper at its listed place: 'proven' only once EVERY call of that helper hands it the declared family (the
  // parameter proof above); a private helper some other call feeds anything else is 'unproven', and a write inside it would go unseen.
  const listedCall = (call, index, family) => {
    const callee = unwrap(call.callee);
    const h = callee && callee.type === 'Identifier' ? helperOf.get(bindingOf.get(callee)) : undefined;
    if (!h || !h.sound || h.entry.index !== index || h.entry.family !== family || parents.get(callee)[1] !== 'callee') return null;
    return h.proven ? 'proven' : 'unproven';
  };

  // KNOWN SDKs: the bindings this file hands to a selector as the holder, and its explicit boundaries.
  const knownSdk = new Set();
  const walkAll = (node, visit) => { if (!node || typeof node.type !== 'string') return; visit(node); for (const [, c] of children(node)) walkAll(c, visit); };
  walkAll(ast, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = kindOf(node.callee);
    if (!callee || callee.t !== 'selector') return;
    const holder = unwrap(node.arguments[0]);
    if (holder && holder.type === 'Identifier' && bindingOf.get(holder)) knownSdk.add(bindingOf.get(holder));
  });
  for (const boundary of BOUNDARIES) if (boundary.file === file) for (const b of bindings) if (b.name === boundary.name) knownSdk.add(b);

  // The enclosing binding of a node: the nearest named function, variable, property or method around it.
  const enclosing = (node) => {
    for (let n = node, up2 = parents.get(n); up2 && up2[0]; n = up2[0], up2 = parents.get(n)) {
      const [parent] = up2;
      if (parent.type === 'FunctionDeclaration' && parent.id) return parent.id.name;
      if (isFunction(parent) || parent.type === 'ClassExpression' || parent.type === 'ClassDeclaration') {
        const [outer, outerKey] = parents.get(parent) || [];
        if (parent.id) return parent.id.name;
        if (outer && outer.type === 'VariableDeclarator' && outerKey === 'init' && outer.id.type === 'Identifier') return outer.id.name;
        if (outer && (outer.type === 'Property' || outer.type === 'MethodDefinition' || outer.type === 'PropertyDefinition') && outerKey === 'value') { const k = keyOf(outer.key, outer.computed); if (k !== null) return k; }
        if (outer && outer.type === 'AssignmentExpression' && outerKey === 'right') return source(outer.left);
      }
    }
    return '(module)';
  };

  const refSet = new Set(bindings.flatMap((b) => b.refs));
  const findings = [];
  const routed = [];
  const occurrences = [];
  const flag = (node, what) => occurrences.push({ node, what, binding: enclosing(node), text: source(node) });
  const range = (node) => [node.start, node.end];
  // `supplies`: each source range the family is supplied at (the expression a member is read from; a binding's use and its init; a
  // listed helper's parameter use and each call's argument), for a test to mutate one at a time.
  const route = (node, member, family, how, supplies) => routed.push({ file, line: node.loc.start.line, column: node.loc.start.column, member, family, how, supplies });
  const familyMember = (node, family, key, how, supplies) => {
    if (!FAMILY_SET.has(family)) return undefined; // reported where the family was named
    if (key === null) return flag(node, `a member of ${family} named at run time`);
    if (!PLACED_IN.has(key)) return flag(node, `no member '${key}' in any family`);
    if (!READ_SET.has(key)) return flag(node, `the write ${key} reached through the ${family} family`);
    if (PLACED_IN.get(key) !== family) return flag(node, `the read ${key} reached through ${family}, not ${PLACED_IN.get(key)}`);
    return route(node, key, family, how, supplies);
  };
  const familiesMember = (node, key) => {
    if (key === null) return flag(node, 'a family named at run time');
    if (!FAMILY_SET.has(key)) return flag(node, `no family '${key}'`);
    return undefined;
  };
  const flatRead = (node, name) => flag(node, `the read ${name} not through its family`);

  // USES: where each selector, families object, family and module may appear. Anything else is a finding at its source.
  const checkUse = (node, k) => {
    const [, parent, key] = up(node);
    const asObject = parent && parent.type === 'MemberExpression' && key === 'object';
    switch (k.t) {
      case 'selector':
        if (!(parent && parent.type === 'CallExpression' && key === 'callee')) flag(node, `an unlisted use of ${k.name}`);
        return;
      case 'producer':
        flag(node, `an unlisted use of ${k.name}`);
        return;
      case 'families':
        if (!asObject) flag(node, 'an unlisted use of an SDK\'s families');
        return;
      case 'family': {
        if (asObject || !FAMILY_SET.has(k.name)) return;
        if (node.type !== 'Identifier') {
          const [decl] = parent && parent.type === 'VariableDeclarator' ? parents.get(parent) || [] : [];
          // A family binding is local: `export const records = familiesOf(sdk).records` hands the family out of the file.
          const [declParent] = decl ? parents.get(decl) || [] : [];
          const exportedDecl = !!declParent && declParent.type.startsWith('Export');
          if (parent && parent.type === 'VariableDeclarator' && key === 'init' && parent.id.type === 'Identifier' && decl && decl.kind === 'const' && !exportedDecl) return;
          if (parent && parent.type === 'CallExpression' && key === 'arguments') {
            const handoff = listedCall(parent, parent.arguments.indexOf(up(node)[0]), k.name);
            if (handoff === 'proven') return;
            if (handoff === 'unproven') { flag(node, `an unproven handoff of the ${k.name} family to ${source(parent.callee)}`); return; }
          }
        }
        flag(node, `an unlisted use of the ${k.name} family`);
        return;
      }
      case 'module': case 'lazyModule': case 'lazyAdapterModule': {
        if (asObject) return;
        if (parent && parent.type === 'VariableDeclarator' && key === 'init') {
          const id = parent.id;
          // `const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(...)`: the adapter's own PREPARE (by binding), bound to a name, is
          // the group's prepare and no member of sdk-families.js; any other computed key is a member named at run time.
          const prepared = (p) => p.computed && same(kindOf(p.key), K.prepareKey) && p.value.type === 'Identifier';
          if (id.type === 'Identifier' || (id.type === 'ObjectPattern' && id.properties.every((p) => p.type === 'Property' && (!p.computed || prepared(p))))) return;
        }
        if (parent && ((parent.type === 'ArrowFunctionExpression' && key === 'body') || parent.type === 'ReturnStatement')) return; // the lazy adapter's loader
        if (parent && parent.type === 'ExpressionStatement') return; // loaded ahead and dropped (a preload)
        flag(node, `an unlisted use of ${k.t === 'lazyAdapterModule' ? 'the lazy adapter' : 'sdk-families.js'}`);
        return;
      }
      default:
    }
  };
  // An SDK the file knows, aliased: bound to another name whole (through a choice, a fallback or a sequence), or rest-destructured. The
  // left of `&&` is not the SDK where it flows on (only a falsy value does: `sdk && requestClientOf(sdk)`).
  const checkSdkRef = (ref) => {
    let n = ref;
    let [parent, key] = parents.get(n) || [];
    while (parent && (parent.type === 'ChainExpression' || parent.type === 'ParenthesizedExpression' || (parent.type === 'LogicalExpression' && !(parent.operator === '&&' && key === 'left'))
      || (parent.type === 'ConditionalExpression' && key !== 'test') || (parent.type === 'SequenceExpression' && parent.expressions[parent.expressions.length - 1] === n))) {
      n = parent;
      [parent, key] = parents.get(n) || [];
    }
    if (!parent) return;
    const whole = (id) => id.type === 'ObjectPattern' && id.properties.every((p) => p.type === 'Property' && !p.computed);
    if ((parent.type === 'VariableDeclarator' && key === 'init' && !whole(parent.id))
      || (parent.type === 'AssignmentExpression' && key === 'right' && parent.operator === '=' && ['Identifier', 'ObjectPattern', 'ArrayPattern'].includes(parent.left.type))) {
      flag(ref, `an alias of the SDK ${ref.name}`);
    }
  };
  const knownRef = (node) => { const n = unwrap(node); return !!n && n.type === 'Identifier' && knownSdk.has(bindingOf.get(n)); };

  // Each listed helper that is not private and called directly is a finding at its declaration.
  for (const h of helperOf.values()) if (!h.sound) flag(h.binding.decl, `the listed helper ${h.entry.helper} is not a private helper called directly`);

  walkAll(ast, (node) => {
    const [parent, parentKey] = parents.get(node) || [];
    const isRef = node.type === 'Identifier' && refSet.has(node);
    if (isRef || node.type === 'CallExpression' || node.type === 'MemberExpression') {
      const k = kindOf(node);
      if (k) checkUse(node, k);
    }
    if (isRef && knownSdk.has(bindingOf.get(node))) checkSdkRef(node);
    if (node.type === 'MemberExpression') {
      const key = keyOf(node.property, node.computed);
      const objNode = unwrap(node.object);
      const obj = kindOf(objNode);
      if (obj && obj.t === 'family') {
        if (objNode.type !== 'Identifier') return familyMember(node, obj.name, key, 'member', [range(objNode)]);
        const b = bindingOf.get(objNode);
        const param = paramOf.get(b);
        if (param) return familyMember(node, obj.name, key, 'listed helper', [range(objNode), ...param.calls.map((c) => range(c.arguments[param.index]))]);
        return familyMember(node, obj.name, key, 'binding', [range(objNode), range(unwrap(b.writes[0].value))]);
      }
      if (obj && obj.t === 'families') return familiesMember(node, key);
      if (key !== null && READ_SET.has(key)) {
        // Defining a member (`port.getRecord = ...`) is a declaration, not a lookup.
        if (parent && parent.type === 'AssignmentExpression' && parentKey === 'left' && parent.operator === '=') return undefined;
        return flatRead(node, key);
      }
      if (key === null && node.computed && knownRef(objNode)) return flag(node, 'a member of the SDK named at run time');
      return undefined;
    }
    if (node.type === 'ObjectPattern') {
      const src = patternSource.get(node);
      let kind = src && src.root && !src.root.param ? kindOf(src.root) : null;
      for (const k of (src && src.path) || []) kind = kind && kind.t === 'families' ? K.family(k) : fromModule(kind, k);
      if (isFamilyish(kind) || isModule(kind)) return undefined; // the families or family handed here is a finding at its source
      for (const prop of node.properties) {
        if (prop.type !== 'Property') continue;
        const key = keyOf(prop.key, prop.computed);
        if (key !== null && READ_SET.has(key)) flatRead(prop, key);
      }
      return undefined;
    }
    if (node.type === 'BinaryExpression' && node.operator === 'in') {
      const name = stringOf(node.left);
      if (name === null) return knownRef(node.right) ? flag(node, 'a member of the SDK tested by a name given at run time') : undefined;
      if (isFamilyish(kindOf(node.right))) return undefined; // the family tested here is a finding at its source
      if (READ_SET.has(name)) return flatRead(node, name);
      return undefined;
    }
    if (node.type === 'CallExpression') {
      // Reflection on a KNOWN SDK by a name given at run time is dynamic member lookup; the literal-name backstop below cannot see a
      // variable key. Only the global Reflect / Object, and only an operand the file already hands to a selector or names as a boundary.
      const reflect = unwrap(node.callee);
      if (reflect && reflect.type === 'MemberExpression' && !reflect.computed && reflect.object.type === 'Identifier' && !bindingOf.has(reflect.object)
        && Object.hasOwn(REFLECTIVE_LOOKUPS, reflect.object.name) && REFLECTIVE_LOOKUPS[reflect.object.name].includes(reflect.property.name)
        && knownRef(node.arguments[0]) && node.arguments.length >= 2 && stringOf(node.arguments[1]) === null) {
        flag(node, 'a member of the SDK looked up by reflection with a name given at run time');
      }
      const callee = kindOf(node.callee);
      const isMemberAt = !!callee && callee.t === 'selector' && callee.name === 'memberAt';
      node.arguments.forEach((arg, index) => {
        if (isMemberAt && index === 1) return;
        const name = stringOf(arg);
        if (name !== null && READ_SET.has(name)) flag(arg, `the read ${name} named to a call`);
      });
      if (!isMemberAt) return undefined;
      const name = node.arguments[1] ? stringOf(node.arguments[1]) : null;
      if (name === null) return flag(node, 'a member looked up by memberAt named at run time');
      if (!READ_SET.has(name)) return flag(node, `memberAt of ${name}, which is no classified read`);
      return route(node, name, PLACED_IN.get(name), 'memberAt', []);
    }
    return undefined;
  });

  // Exceptions: by file, enclosing binding and text, each to its exact count.
  const mine = EXCEPTIONS.filter((e) => e.file === file);
  const used = new Map(mine.map((e) => [e, 0]));
  for (const o of occurrences) {
    const e = mine.find((x) => x.binding === o.binding && x.text === o.text);
    if (e && used.get(e) < e.count) { used.set(e, used.get(e) + 1); continue; }
    findings.push({ file, line: o.node.loc.start.line, what: e ? `${o.what} (beyond its exception's ${e.count})` : o.what, binding: o.binding, text: o.text });
  }
  const stale = [...mine.filter((e) => used.get(e) !== e.count).map((e) => ({ ...e, matched: used.get(e) })), ...staleHelpers];
  return { findings, routed, stale, used };
}

// The production JavaScript of the plugin: engine/ and scripts/, without the vendored SDK and parser, tests or generated files.
function productionSources(root = PLUGIN_ROOT) {
  const out = [];
  const under = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['tests', 'vendor', 'node_modules', 'generated', '_vendor-build'].includes(entry.name)) under(full);
      } else if (/\.(c|m)?js$/.test(entry.name) && !/\.generated\./.test(entry.name)) out.push(full);
    }
  };
  for (const top of ['engine', 'scripts']) under(path.join(root, top));
  return out.sort();
}
const nameOf = (file) => path.relative(PLUGIN_ROOT, file).split(path.sep).join('/');

/**
 * The findings over `files` (default: the plugin's production sources), each named from the plugin's root. `replace` swaps a file's
 * text by name (a mutation in memory); `extra` adds sources by name. An exception whose file was never scanned, or that matched other
 * than its exact count, is STALE, as is a listed helper its file does not hold.
 * @param {{ files?: string[], extra?: Record<string, string>, replace?: Record<string, string> }} [options]
 */
function scanPlugin({ files = productionSources(), extra = {}, replace = {} } = {}) {
  const findings = [];
  const routed = [];
  const stale = [];
  const scanned = new Set();
  const add = (name, text) => {
    scanned.add(name);
    const result = scanSource(text, name);
    findings.push(...result.findings);
    routed.push(...result.routed);
    stale.push(...result.stale);
  };
  for (const file of files) { const name = nameOf(file); add(name, Object.prototype.hasOwnProperty.call(replace, name) ? replace[name] : fs.readFileSync(file, 'utf8')); }
  for (const [name, text] of Object.entries(extra)) add(name, text);
  for (const e of EXCEPTIONS) if (!scanned.has(e.file)) stale.push({ ...e, matched: 0 });
  for (const h of LISTED_HELPERS) if (!scanned.has(h.file)) stale.push({ ...h, matched: 0 });
  return { findings, routed, stale, files: scanned.size };
}

module.exports = { scanSource, scanPlugin, productionSources, READS, EXCEPTIONS, PLACED_IN, LISTED_HELPERS, BOUNDARIES };
