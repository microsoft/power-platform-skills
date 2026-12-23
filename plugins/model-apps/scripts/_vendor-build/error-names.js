'use strict';
/* The SDK's error constructors keep the spelling the PREVIOUS vendored core gave them.
 *
 * Why this exists. The core is minified, so every class and function in it is renamed by esbuild, and an SDK error's name IS
 * that renamed spelling: the SDK's base error sets `this.name = new.target.name`, and xmldom's ParseError sets
 * `ParseError.prototype.name = ParseError.name`. A spelling is chosen by how often each name is used across the whole bundle,
 * so a build change anywhere (this build's hosting steps add a few bindings to sixteen modules) renames most of them: the
 * connection error the previous core called `D` would be `O`. `error.name` and `error.constructor.name` reach the plugins'
 * output, records and comparisons (the redactor keeps a cause's `name`, a record may copy one), so a rename is a behaviour
 * change even where nothing prints it. The build therefore gives each error constructor the spelling the previous core
 * gave it, and refuses one it cannot match.
 *
 * What it does. Every error constructor in the minified output is found from its syntax tree (a class whose `extends` chain
 * reaches a built-in error, a function that makes its instances errors, and classes extending those) and named by its source
 * identity - the module and the source name the source map gives its binding. One whose spelling differs from the recorded
 * one gets its `name` defined, at the point it is created, to the recorded spelling, with the descriptor a function's own name
 * has (not writable, not enumerable, configurable):
 *   var O=class extends C{...}          ->  var O=Object.defineProperty(class extends C{...},"name",{value:"D",configurable:!0})
 *   function Yc(t,e){...} (hoisted)     ->  Object.defineProperty(Yc,"name",{value:"zl",configurable:!0}); at the top of its scope
 * Nothing else in the file changes, so a check rebuild reproduces the same bytes. This is not an SDK source edit: the SDK's
 * classes and their source names are untouched; only the minifier's choice of spelling is held to the previous one.
 *
 * The check after it (`verifyErrorNames`) measures, in a fresh realm, the first instance each constructor makes: its own
 * `name`, the instance's `name` and the instance's `constructor.name`, and compares them with what the previous core
 * measured. A constructor that is new, missing, or not attributable to a source fails the build. */
const crypto = require('node:crypto');
const vm = require('node:vm');
const { sourceMapLookup, normalisedSource } = require('./source-map.js');

// The built-in error constructors a class or function may make its instances from.
const BUILTIN_ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError']);

const identityDigest = (identity) => crypto.createHash('sha256').update(identity).digest('hex');

// The function (or file) whose body a declaration belongs to: a `var` and a function declaration are hoisted to it.
function scopeOf(ts, node) {
  let p = node.parent;
  while (p && !ts.isFunctionLike(p) && !ts.isSourceFile(p)) p = p.parent;
  return p;
}

const statementsOf = (ts, scope) => (ts.isSourceFile(scope) ? scope.statements : scope.body && ts.isBlock(scope.body) ? scope.body.statements : null);

// `X.prototype = new Error`, `X.prototype = Error.prototype`, `X.prototype = Object.create(Error.prototype)`: X makes errors.
function prototypeFromError(ts, right) {
  if (ts.isNewExpression(right) && ts.isIdentifier(right.expression)) return BUILTIN_ERRORS.has(right.expression.text);
  if (ts.isPropertyAccessExpression(right) && right.name.text === 'prototype' && ts.isIdentifier(right.expression)) return BUILTIN_ERRORS.has(right.expression.text);
  if (ts.isCallExpression(right) && right.arguments.length > 0 && ts.isPropertyAccessExpression(right.expression)
    && right.expression.expression.getText() === 'Object' && right.expression.name.text === 'create') return prototypeFromError(ts, right.arguments[0]);
  return false;
}

/**
 * Every error constructor in `code` (a minified bundle), with its source identity.
 * @returns {{ constructors: object[], refusals: string[] }} each constructor: { kind: 'class'|'function', spelling, identity,
 *   form: 'var-class'|'class-declaration'|'function-declaration'|'other', start, end, scopeInsert }
 */
function errorConstructors(ts, code, map, { sdkRoots = [], mapped = null } = {}) {
  const sf = ts.createSourceFile('core.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  // A patched bundle is attributed through the text the map was written for (`mapped`: that text and an offset translator).
  const lookup = sourceMapLookup(mapped ? mapped.code : code, map);
  const toOriginal = mapped ? mapped.toOriginal : (offset) => offset;
  const refusals = [];
  const classes = [];
  const functions = [];
  const errorPrototypes = new Set();
  const visit = (node) => {
    if (ts.isClassLike(node)) {
      const binding = node.name || (ts.isVariableDeclaration(node.parent) && node.parent.initializer === node && ts.isIdentifier(node.parent.name) ? node.parent.name : null)
        || (ts.isCallExpression(node.parent) && ts.isVariableDeclaration(node.parent.parent) && ts.isIdentifier(node.parent.parent.name) ? node.parent.parent.name : null);
      const heritage = node.heritageClauses && node.heritageClauses.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword);
      const base = heritage ? heritage.types[0].expression : null;
      classes.push({ node, binding, base, scope: scopeOf(ts, node) });
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      functions.push({ node, binding: node.name, scope: scopeOf(ts, node) });
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)
      && node.left.name.text === 'prototype' && ts.isIdentifier(node.left.expression) && prototypeFromError(ts, node.right)) {
      errorPrototypes.add(`${node.left.expression.text}@${scopeOf(ts, node).pos}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // Which declaration a name read in `scope` resolves to: the nearest enclosing scope that declares it.
  const declared = new Map();
  for (const entry of [...classes, ...functions]) {
    if (!entry.binding) continue;
    const key = `${entry.binding.text}@${entry.scope.pos}`;
    declared.set(key, [...(declared.get(key) || []), entry]);
  }
  const resolve = (name, scope) => {
    for (let s = scope; s; s = s.parent ? scopeOf(ts, s) : null) {
      const hit = declared.get(`${name}@${s.pos}`);
      if (hit) return hit.length === 1 ? hit[0] : 'ambiguous';
      if (ts.isSourceFile(s)) break;
    }
    return null;
  };
  const errors = new Set();
  for (const f of functions) {
    const body = f.node.body ? f.node.body.getText(sf) : '';
    if (errorPrototypes.has(`${f.binding.text}@${f.scope.pos}`) || /\bError\.call\(this\b|\bError\.captureStackTrace\(this\b/.test(body)) errors.add(f);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const c of classes) {
      if (errors.has(c) || !c.base) continue;
      if (!ts.isIdentifier(c.base)) {
        refusals.push(`a class at ${c.node.getStart(sf)} extends an expression this check cannot follow (${c.base.getText(sf).slice(0, 40)})`);
        errors.add(c);
        continue;
      }
      const target = BUILTIN_ERRORS.has(c.base.text) && !resolve(c.base.text, c.scope) ? 'builtin' : resolve(c.base.text, c.scope);
      if (target === 'ambiguous') {
        refusals.push(`a class at ${c.node.getStart(sf)} extends ${c.base.text}, which more than one declaration in its scope names`);
        continue;
      }
      if (target === 'builtin' || (target && errors.has(target))) {
        errors.add(c);
        grew = true;
      }
    }
  }
  const constructors = [];
  for (const entry of errors) {
    const isClass = ts.isClassLike(entry.node);
    if (!entry.binding) {
      refusals.push(`an error class at ${entry.node.getStart(sf)} has no name to hold`);
      continue;
    }
    const segment = lookup.at(toOriginal(entry.binding.getStart(sf)));
    if (!segment || !segment.name) {
      refusals.push(`the error ${isClass ? 'class' : 'function'} ${entry.binding.text} cannot be traced to a source name through the source map`);
      continue;
    }
    const identity = `${isClass ? 'class' : 'function'}:${normalisedSource(segment.source, { sdkRoots })}#${segment.name}`;
    let form = 'other';
    if (isClass && ts.isClassExpression(entry.node) && !entry.node.name && ts.isVariableDeclaration(entry.node.parent)) form = 'var-class';
    else if (isClass && ts.isClassExpression(entry.node) && ts.isCallExpression(entry.node.parent)) form = 'held-class';
    else if (isClass && ts.isClassDeclaration(entry.node)) form = 'class-declaration';
    else if (!isClass) form = 'function-declaration';
    let scopeInsert = null;
    if (form === 'function-declaration') {
      const statements = statementsOf(ts, entry.scope);
      const firstReal = statements && statements.find((s) => !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)));
      scopeInsert = firstReal ? firstReal.getStart(sf) : null;
    }
    constructors.push({ kind: isClass ? 'class' : 'function', spelling: entry.binding.text, identity, digest: identityDigest(identity), form, node: entry.node, start: entry.node.getStart(sf), end: entry.node.end, scopeInsert });
  }
  const seen = new Map();
  for (const c of constructors) {
    if (seen.has(c.identity)) refusals.push(`two error constructors have one source identity (${c.identity})`);
    seen.set(c.identity, c);
  }
  return { constructors: constructors.sort((a, b) => a.start - b.start), refusals, sourceFile: sf };
}

const nameDefinition = (target, spelling) => `Object.defineProperty(${target},"name",{value:${JSON.stringify(spelling)},configurable:!0})`;

/**
 * The bundle with each error constructor named as `recorded` names it ({ digest -> { spelling } }). Returns the new text and
 * `mapped`: the unpatched text and `toOriginal`, which maps an offset in the new text back to it (so the source map still attributes it).
 */
function holdErrorNames(ts, code, map, recorded, { sdkRoots = [] } = {}) {
  const { constructors, refusals } = errorConstructors(ts, code, map, { sdkRoots });
  const byDigest = new Map(Object.entries(recorded || {}));
  const edits = [];
  for (const c of constructors) {
    const want = byDigest.get(c.digest);
    if (!want) {
      refusals.push(`the error ${c.kind} ${c.identity} has no recorded spelling: the previous core did not have it`);
      continue;
    }
    if (want.spelling === c.spelling) continue;
    if (c.form === 'var-class' || c.form === 'held-class') {
      if (c.form === 'held-class') {
        refusals.push(`the error class ${c.identity} is already held to a spelling`);
        continue;
      }
      edits.push({ at: c.start, text: 'Object.defineProperty(' });
      edits.push({ at: c.end, text: `,"name",{value:${JSON.stringify(want.spelling)},configurable:!0})` });
    } else if (c.form === 'class-declaration') {
      edits.push({ at: c.end, text: `${nameDefinition(c.spelling, want.spelling)};` });
    } else if (c.form === 'function-declaration' && c.scopeInsert !== null) {
      edits.push({ at: c.scopeInsert, text: `${nameDefinition(c.spelling, want.spelling)};` });
    } else {
      refusals.push(`the error ${c.kind} ${c.identity} is declared in a form whose name this build cannot hold`);
    }
  }
  const present = new Set(constructors.map((c) => c.digest));
  for (const digest of byDigest.keys()) if (!present.has(digest)) refusals.push(`an error constructor the previous core had (${digest.slice(0, 16)}) is not in this one`);
  if (refusals.length) return { refusals };
  const { code: out, mapped } = insertText(code, edits);
  return { code: out, mapped, renamed: edits.filter((e) => e.text !== 'Object.defineProperty(').length, refusals: [] };
}

/**
 * `code` with each edit's text inserted at its offset (`{ at, text }`, offsets in `code`). Returns the new text and `mapped`: the original
 * text and `toOriginal`, which maps an offset in the new text back to it - an offset inside inserted text maps to where it was
 * inserted. The only post-emit change the vendor build makes to a bundle is this one (holdErrorNames), so the compile evidence
 * (compiler-evidence.js) can attribute every shipped byte to the module it was inserted into, and refuses any other change.
 */
function insertText(code, edits) {
  const sorted = [...edits].sort((a, b) => a.at - b.at);
  let out = '';
  let from = 0;
  const shifts = [];
  let added = 0;
  for (const e of sorted) {
    out += code.slice(from, e.at) + e.text;
    from = e.at;
    added += e.text.length;
    shifts.push({ at: e.at + added, added, length: e.text.length });
  }
  out += code.slice(from);
  // An offset in `out` -> the offset in `code` it came from (an offset inside inserted text maps to where it was inserted).
  const toOriginal = (offset) => {
    let lo = 0;
    let hi = shifts.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (shifts[mid].at <= offset) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (found < 0) {
      const first = shifts[0];
      if (first && offset >= first.at - first.length) return first.at - first.added;
      return offset;
    }
    const next = shifts[found + 1];
    if (next && offset >= next.at - next.length) return next.at - next.added;
    return offset - shifts[found].added;
  };
  return { code: out, mapped: { code, toOriginal } };
}

/**
 * Measures each error constructor of a core in a fresh realm: its own `name`, and the `name` and `constructor.name` of the
 * first instance it makes. The core is evaluated in a copy where each constructor is also handed to a recorder as it is
 * created (the measurement copy only; the shipped bytes are not changed by it). `realmGlobals` are what the core needs to
 * load (nothing, for a core that loads bare; the previous core's headless `window`, for that one).
 * @returns {{ [digest]: { identity, spelling, instanceName, instanceConstructorName } }}
 */
function measureErrorNames(ts, code, map, { sdkRoots = [], mapped = null, realmGlobals = {}, prelude = '' } = {}) {
  const { constructors, refusals } = errorConstructors(ts, code, map, { sdkRoots, mapped });
  if (refusals.length) return { refusals };
  const edits = [];
  // The probe is placed after the statement that creates the constructor, never around the class itself: wrapping
  // `var D=class{}` as `var D=probe(class{})` would take the class out of the position that names it, and measure ''.
  const statementAfter = (node) => {
    let p = node;
    while (p && !ts.isVariableStatement(p)) p = p.parent;
    return p && (ts.isSourceFile(p.parent) || ts.isBlock(p.parent) || ts.isModuleBlock(p.parent)) ? p.end : null;
  };
  constructors.forEach((c, i) => {
    if (c.form === 'var-class' || c.form === 'held-class') {
      const at = statementAfter(c.node);
      if (at === null) refusals.push(`the error class ${c.identity} is created where it cannot be measured`);
      else edits.push({ at, text: `;__errorNameProbe(${c.spelling},${i});` });
    } else if (c.form === 'class-declaration') {
      edits.push({ at: c.end, text: `__errorNameProbe(${c.spelling},${i});` });
    } else if (c.form === 'function-declaration' && c.scopeInsert !== null) {
      // After any name definition the build placed at the top of the scope, which sits before scopeInsert's statement.
      edits.push({ at: c.scopeInsert, text: `__errorNameProbe(${c.spelling},${i});`, after: true });
    }
  });
  if (refusals.length) return { refusals };
  edits.sort((a, b) => a.at - b.at || (a.after ? 1 : 0) - (b.after ? 1 : 0));
  let probed = '';
  let from = 0;
  for (const e of edits) {
    probed += code.slice(from, e.at) + e.text;
    from = e.at;
  }
  probed += code.slice(from);
  const seen = new Map();
  const realm = vm.createContext({ ...realmGlobals });
  realm.__errorNameProbe = (ctor, i) => {
    if (!seen.has(i)) seen.set(i, ctor);
    return ctor;
  };
  if (prelude) vm.runInContext(prelude, realm, { filename: 'prelude.js' });
  vm.runInContext(`var module={exports:{}},exports=module.exports;${probed}`, realm, { filename: 'core.js' });
  const out = {};
  constructors.forEach((c, i) => {
    const ctor = seen.get(i);
    let instance = null;
    if (ctor) {
      // The first argument list a constructor accepts: a message; none; (code, message); (table, columns); (issues).
      for (const args of [['measure'], [], ['measure', 'measure'], ['MEASURE', 'measure', {}], ['measure', []], [[]]]) {
        try {
          instance = Reflect.construct(ctor, args);
          break;
        } catch {
          // A constructor that needs other arguments is measured by its own name alone.
        }
      }
    }
    out[c.digest] = {
      identity: c.identity,
      spelling: ctor ? ctor.name : null,
      instanceName: instance ? String(instance.name) : null,
      instanceConstructorName: instance && instance.constructor ? String(instance.constructor.name) : null,
    };
  });
  return { names: out, refusals: [] };
}

/** One line per difference between two measurements (`measureErrorNames(...).names`); empty when they are the same. A name
 * either side could not measure (null) is a difference even when both are null: "not measured" is not a spelling, and passing
 * it would let a constructor the measurement never reached ship under any name. */
function errorNameDifferences(recorded, built) {
  const out = [];
  for (const digest of new Set([...Object.keys(recorded), ...Object.keys(built)])) {
    const a = recorded[digest];
    const b = built[digest];
    if (!a) { out.push(`${b.identity}: new in this core, with no recorded spelling`); continue; }
    if (!b) { out.push(`${a.identity || digest}: recorded, but not in this core`); continue; }
    for (const field of ['spelling', 'instanceName', 'instanceConstructorName']) {
      if (a[field] === null || a[field] === undefined || b[field] === null || b[field] === undefined) out.push(`${b.identity}: ${field} could not be measured (recorded ${JSON.stringify(a[field] ?? null)}, built ${JSON.stringify(b[field] ?? null)})`);
      else if (a[field] !== b[field]) out.push(`${b.identity}: ${field} was ${JSON.stringify(a[field])}, is ${JSON.stringify(b[field])}`);
    }
  }
  return out.sort();
}

// What the provenance records: digests and spellings, never a source path or a source name (this repository is public).
const recordOf = (names) => Object.fromEntries(Object.entries(names).sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([digest, n]) => [digest, { spelling: n.spelling, instanceName: n.instanceName, instanceConstructorName: n.instanceConstructorName }]));

module.exports = { insertText, errorConstructors, holdErrorNames, measureErrorNames, errorNameDifferences, recordOf, identityDigest, BUILTIN_ERRORS };
