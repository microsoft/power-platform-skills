'use strict';
// Architecture ratchets: the measurements behind scripts/tests/architecture-*.test.js, their committed
// baselines, and the one command that lowers a baseline. docs/architecture/guardrails.md explains each.
//
// WHY ONE FILE: the six ratchets read the same facts (a tokenized source, its requires, its references to
// `process`), so one reader feeds all of them and a later rule reuses it rather than writing a regex of its own.
//
// HOW A RATCHET WORKS: a baseline in scripts/tests/architecture-baselines/<name>.json holds the numbers of
// today. A measurement above its baseline fails (the code got worse). A measurement below it fails too, and
// asks the author to run
//     node scripts/tests/helpers/architecture.js --lower
// which writes the lower numbers into the baselines and NEVER raises one. Failing on an improvement is what
// keeps the ratchet tight: a baseline left above the measurement is slack the next change could spend
// unnoticed. Raising a baseline is a hand edit of the JSON, so it is visible in the diff and to the reviewer.
//
// The reader is a small JavaScript tokenizer, not a regular expression over the text: `require('fs')` in a
// comment, a string or a template is not a require, and a regular expression literal such as /['"]/ must not
// open a string. It understands comments, strings, templates with nested `${...}`, regular expression literals
// (decided by the token before the slash, the usual heuristic) and bracket depth. It does not parse JavaScript
// and does not need to: every rule here is about a token and its neighbours.

const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const fold = require('./fold-switch.js');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..', '..');
const BASELINE_DIR = path.join(PLUGIN_ROOT, 'scripts', 'tests', 'architecture-baselines');
const LOWER_COMMAND = 'node scripts/tests/helpers/architecture.js --lower';

// A module whose transitive requires reach one of these can touch the machine it runs on (files, processes,
// the network, a VM, compression, async context). `path`, `util`, `crypto` and `url` are left out on purpose:
// they compute, and a bare host can supply a pure stand-in for each.
const HARD_IO = ['fs', 'child_process', 'os', 'http', 'https', 'net', 'vm', 'zlib', 'async_hooks'];

// Folders that are not production code, or not authored here.
const SKIP_DIRS = new Set(['tests', 'vendor', '_vendor-build', 'node_modules']);
const ENGINE_SKIP_DIRS = new Set(['tests', 'node_modules']);
const SOURCE_EXT = /\.(?:js|cjs|mjs)$/;

// ---------------------------------------------------------------------------------------------------------
// Tokenizer

const KEYWORDS_BEFORE_EXPRESSION = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
]);

function regexAllowedAfter(prev) {
  if (!prev) return true;
  if (prev.type === 'name') return KEYWORDS_BEFORE_EXPRESSION.has(prev.value);
  if (prev.type === 'punct') return prev.value !== ')' && prev.value !== ']';
  // A template head (`...${`) opens an expression; a finished string, number, regex or template does not.
  return prev.type === 'template-head';
}

const ID_START = /[A-Za-z_$\u0080-\uffff]/;
const ID_PART = /[\w$\u0080-\uffff]/;

/**
 * Split JavaScript source into tokens: { type, value, line, depth }.
 * type is 'name', 'number', 'string', 'template' (a whole template, or the last chunk of one with
 * substitutions), 'template-head' (a chunk that ends in `${`), 'regex' or 'punct'. `depth` is the bracket
 * depth ((, [, {, and `${`) the token starts at, so depth 0 is module top level. `simple` is true on a
 * template token that had no substitution.
 * @param {string} src
 */
function tokenize(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let depth = 0;
  // Depth at which each open `${` started: a `}` at that depth closes the substitution, not a block.
  const templateStack = [];
  let prev = null;
  const push = (type, value, startLine, extra) => {
    const t = { type, value, line: startLine, depth, ...extra };
    tokens.push(t);
    prev = t;
  };

  if (src.startsWith('#!')) while (i < n && src[i] !== '\n') i++;

  // Reads template text from `i` (just after a backtick or a closing `}`) to the closing backtick or `${`.
  const readTemplateChunk = (startLine, isFirst) => {
    let text = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { text += src.slice(i, i + 2); if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '\n') line++;
      if (c === '`') { i++; push('template', text, startLine, { simple: isFirst }); return; }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        push('template-head', text, startLine);
        templateStack.push(depth);
        depth++;
        return;
      }
      text += c;
      i++;
    }
    push('template', text, startLine, { simple: isFirst, unterminated: true });
  };

  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '\uFEFF' || c === '\u00A0' || c === '\u2028' || c === '\u2029') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++;
      i = stop;
      continue;
    }
    const startLine = line;
    if (c === '"' || c === "'") {
      let text = '';
      const start = i;
      i++;
      while (i < n && src[i] !== c) {
        if (src[i] === '\\') { if (src[i + 1] === '\n') line++; text += src.slice(i, i + 2); i += 2; continue; }
        if (src[i] === '\n') break; // an unterminated string ends at the line, as the engine reports it
        text += src[i++];
      }
      i++;
      // start and end are the offsets of the quotes, so a tool that rewrites a path in place (move-module.js) can
      // splice the source without re-parsing it.
      push('string', text, startLine, { start, end: i, quote: c });
      continue;
    }
    if (c === '`') { i++; readTemplateChunk(startLine, true); continue; }
    if (c === '}' && templateStack.length && templateStack[templateStack.length - 1] === depth - 1) {
      templateStack.pop();
      depth--;
      i++;
      readTemplateChunk(startLine, false);
      continue;
    }
    if (ID_START.test(c) || c === '#') {
      let j = i + 1;
      while (j < n && ID_PART.test(src[j])) j++;
      push('name', src.slice(i, j), startLine);
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j])) j++;
      push('number', src.slice(i, j), startLine);
      i = j;
      continue;
    }
    if (c === '/' && regexAllowedAfter(prev)) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n') {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        j++;
      }
      j++;
      while (j < n && /[a-z]/i.test(src[j])) j++;
      push('regex', src.slice(i, j), startLine);
      i = j;
      continue;
    }
    // `...` (spread) and `?.` (optional chaining) are one token each, so `...require(x)` is not read as a
    // member `.require` and `process?.env` is read as a member access. `a?.5:b` is a ternary, not `?.`.
    if (c === '.' && src[i + 1] === '.' && src[i + 2] === '.') { push('punct', '...', startLine); i += 3; continue; }
    if (c === '?' && src[i + 1] === '.' && !/[0-9]/.test(src[i + 2] || '')) { push('punct', '?.', startLine); i += 2; continue; }
    if (c === '(' || c === '[' || c === '{') { push('punct', c, startLine); depth++; i++; continue; }
    if (c === ')' || c === ']' || c === '}') { depth = Math.max(0, depth - 1); push('punct', c, startLine); i++; continue; }
    push('punct', c, startLine);
    i++;
  }
  return tokens;
}

// ---------------------------------------------------------------------------------------------------------
// Facts about one source file

/** Normalizes a built-in specifier: 'node:fs/promises' -> 'fs'. Returns null for anything else. */
function builtinBase(spec) {
  if (!isBuiltin(spec)) return null;
  return spec.replace(/^node:/, '').split('/')[0];
}

// Globals Node has and a bare V8 host does not (ECMA-262 defines none of them): engine code that names one
// runs in the tests and fails on the service. `URL` is matched separately, as `new URL`, because the word is
// also an ordinary identifier.
const HOST_GLOBALS = new Set([
  'Buffer', 'globalThis', '__dirname', '__filename',
  'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'TextEncoder', 'TextDecoder', 'fetch',
]);
const EMPTY_COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'Array', 'Object']);
// The specifier of node:async_hooks as a string literal, however the module is then loaded: `require('…')`, `module.require`,
// `import … from '…'`, `import('…')`, `process.getBuiltinModule('…')`, `createRequire(…)('…')`. Reading the literal rather
// than one call shape is what lets a scan see every form; a specifier assembled at run time (`'async_' + 'hooks'`) is not seen.
const ASYNC_HOOKS_SPEC = /^(?:node:)?async_hooks(?:\/|$)/;

// Whether tokens[k], a `require` name token, is the member of a bare `module`: `module.require('…')` loads exactly as
// `require('…')` does, so every check that follows requires reads it too. `x.module.require` and `loader.require` are
// some other object's method, not a module load these checks can name.
function isModuleRequire(tokens, k) {
  const punct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
  return tokens[k].value === 'require' && punct(tokens[k - 1], '.') && !!tokens[k - 2] && tokens[k - 2].type === 'name'
    && tokens[k - 2].value === 'module' && !punct(tokens[k - 3], '.') && !punct(tokens[k - 3], '?.');
}

/**
 * Everything the rules read from one file.
 * @param {string} src
 */
function scanSource(src) {
  const tokens = tokenize(src);
  const facts = {
    lines: countLines(src),
    requires: [], // { spec, line }
    dynamicRequires: [], // line numbers of a require whose argument is not a literal
    processRefs: [], // { line, member } every reference to the global `process`
    asyncLocalStorage: [], // lines
    asyncHooks: [], // lines of a string literal naming node:async_hooks (ASYNC_HOOKS_SPEC), in any load form
    clockOrRandom: [], // { line, what }
    topLevelMutable: [], // { line, kind }
    hostApis: [], // { line, what } a global that a bare V8 host does not have
    dynamicCode: [], // { line, what } eval, new Function, import()
    emptyTopLevelCollections: [], // { line, name } `const cache = new Map()` at module top level
  };
  const isPunct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if ((t.type === 'string' || (t.type === 'template' && t.simple)) && ASYNC_HOOKS_SPEC.test(t.value)) facts.asyncHooks.push(t.line);
    if (t.type !== 'name') continue;
    const before = tokens[k - 1];
    const after = tokens[k + 1];
    const afterDot = before && before.type === 'punct' && (before.value === '.' || before.value === '?.');
    if (t.value === 'require' && (!afterDot || isModuleRequire(tokens, k)) && after && after.value === '(' && after.type === 'punct') {
      const arg = tokens[k + 2];
      const close = tokens[k + 3];
      const literal = arg && (arg.type === 'string' || (arg.type === 'template' && arg.simple));
      if (literal && close && close.type === 'punct' && close.value === ')') facts.requires.push({ spec: arg.value, line: t.line });
      else facts.dynamicRequires.push(t.line);
    } else if (t.value === 'process' && !afterDot && !(after && after.type === 'punct' && after.value === ':' && before && (before.value === '{' || before.value === ','))) {
      const member = !!after && after.type === 'punct' && (after.value === '.' || after.value === '?.' || after.value === '[');
      facts.processRefs.push({ line: t.line, member });
    } else if (t.value === 'AsyncLocalStorage') {
      facts.asyncLocalStorage.push(t.line);
    } else if ((t.value === 'Date' || t.value === 'performance') && !afterDot && after && after.value === '.' && tokens[k + 2] && tokens[k + 2].value === 'now') {
      facts.clockOrRandom.push({ line: t.line, what: `${t.value}.now()` });
    } else if (t.value === 'Math' && !afterDot && after && after.value === '.' && tokens[k + 2] && tokens[k + 2].value === 'random') {
      facts.clockOrRandom.push({ line: t.line, what: 'Math.random()' });
    } else if (t.value === 'Date' && before && before.value === 'new' && after && after.value === '(' && tokens[k + 2] && tokens[k + 2].value === ')') {
      facts.clockOrRandom.push({ line: t.line, what: 'new Date()' });
    } else if ((t.value === 'let' || t.value === 'var') && t.depth === 0 && !afterDot) {
      facts.topLevelMutable.push({ line: t.line, kind: t.value });
    } else if (t.value === 'const' && t.depth === 0 && !afterDot && after && after.type === 'name' && isPunct(tokens[k + 2], '=')) {
      // A collection that starts EMPTY at module top level is there to be filled later: a cache or a registry,
      // which one caller of a shared engine fills and the next one reads. A table written with its members
      // (`new Set(['a', 'b'])`) is a constant and is not reported.
      //   const cache = new Map();      const seen = new WeakSet();      const queue = [];      const byId = {};
      const v = tokens[k + 3];
      const emptyNew = v && v.value === 'new' && tokens[k + 4] && EMPTY_COLLECTIONS.has(tokens[k + 4].value)
        && (!isPunct(tokens[k + 5], '(') || isPunct(tokens[k + 6], ')'));
      const emptyLiteral = (isPunct(v, '[') && isPunct(tokens[k + 4], ']') && !isPunct(tokens[k + 5], '.'))
        || (isPunct(v, '{') && isPunct(tokens[k + 4], '}') && !isPunct(tokens[k + 5], '.'));
      if (emptyNew || emptyLiteral) facts.emptyTopLevelCollections.push({ line: t.line, name: after.value });
    } else if (HOST_GLOBALS.has(t.value) && !afterDot && !isPunct(after, ':')) {
      facts.hostApis.push({ line: t.line, what: t.value });
    } else if (t.value === 'URL' && before && before.value === 'new') {
      facts.hostApis.push({ line: t.line, what: 'new URL' });
    } else if (t.value === 'eval' && !afterDot && isPunct(after, '(')) {
      facts.dynamicCode.push({ line: t.line, what: 'eval' });
    } else if (t.value === 'Function' && !afterDot && ((before && before.value === 'new') || isPunct(after, '('))) {
      facts.dynamicCode.push({ line: t.line, what: 'new Function' });
    } else if (t.value === 'import' && !afterDot && isPunct(after, '(')) {
      facts.dynamicCode.push({ line: t.line, what: 'import()' });
    }
  }
  return facts;
}

// Lines as an editor numbers them: a final newline does not start another line.
function countLines(src) {
  if (src.length === 0) return 0;
  const parts = src.split('\n').length;
  return src.endsWith('\n') ? parts - 1 : parts;
}

// ---------------------------------------------------------------------------------------------------------
// Files

const toPosix = (p) => p.split(path.sep).join('/');

function listSources(dir, skipDirs = SKIP_DIRS) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(full);
      } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js')]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not this candidate
    }
  }
  return null;
}

// The vendored bundles are not authored here and are not tokenized: a bundle can hold constructs the small
// tokenizer above was not written for. Their built-in requires are read with a plain pattern instead, e.g.
//   var import_fs = require("fs");
// so a module that requires the SDK is charged with what the SDK requires.
function vendorBuiltins(src) {
  const out = new Set();
  for (const m of src.matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)) {
    const base = builtinBase(m[2]);
    if (base) out.add(base);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Require graph

/**
 * The require graph of the plugin's production code: scripts/** (without tests, vendor, _vendor-build) and
 * engine/** (without engine/tests). Every require is an edge, at top level or inside a function: a lazy
 * require still runs when the function does, so it is part of what the module can reach.
 * Keys are plugin-relative posix paths ('scripts/host/app-spec.js').
 */
// `hooks` adds the plugin's hooks/ (only the fold's set measure reads them: the import-graph ratchet's keys stay as recorded).
function buildGraph(pluginRoot = PLUGIN_ROOT, { hooks = false } = {}) {
  const files = [
    ...listSources(path.join(pluginRoot, 'scripts')),
    ...listSources(path.join(pluginRoot, 'engine'), ENGINE_SKIP_DIRS),
    ...(hooks ? listSources(path.join(pluginRoot, 'hooks')) : []),
  ];
  const rel = (abs) => toPosix(path.relative(pluginRoot, abs));
  const nodes = new Map();
  const addNode = (abs, kind) => {
    const key = rel(abs);
    if (nodes.has(key)) return nodes.get(key);
    const node = { key, kind, builtins: new Set(), edges: new Set(), external: new Set(), missing: [], dynamicRequires: [] };
    nodes.set(key, node);
    return node;
  };
  const pending = files.map((f) => ({ abs: f, kind: 'source' }));
  while (pending.length) {
    const { abs, kind } = pending.shift();
    const node = addNode(abs, kind);
    if (node.scanned) continue;
    node.scanned = true;
    if (kind === 'json') continue;
    const src = fs.readFileSync(abs, 'utf8');
    if (kind === 'vendor') {
      node.builtins = vendorBuiltins(src);
      continue;
    }
    const facts = scanSource(src);
    node.lines = facts.lines;
    node.facts = facts;
    node.dynamicRequires = facts.dynamicRequires;
    for (const { spec, line } of facts.requires) {
      const base = builtinBase(spec);
      if (base) { node.builtins.add(base); continue; }
      if (!spec.startsWith('.')) { node.external.add(spec); continue; }
      const target = resolveRelative(abs, spec);
      if (!target) { node.missing.push({ spec, line }); continue; }
      const targetKey = rel(target);
      node.edges.add(targetKey);
      if (!nodes.has(targetKey) || !nodes.get(targetKey).scanned) {
        const targetKind = target.endsWith('.json') ? 'json' : /[\\/](?:vendor|_vendor-build)[\\/]/.test(target) ? 'vendor' : 'source';
        if (!files.includes(target) || targetKind !== 'source') pending.push({ abs: target, kind: targetKind });
      }
    }
  }
  return nodes;
}

/**
 * Strongly connected components (Tarjan). Iterative, so a deep require chain cannot overflow the stack.
 * @param {Map<string, {edges: Set<string>}>} nodes
 * @returns {string[][]}
 */
function stronglyConnected(nodes) {
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const out = [];
  for (const start of [...nodes.keys()].sort()) {
    if (idx.has(start)) continue;
    const work = [{ v: start, it: [...nodes.get(start).edges].sort()[Symbol.iterator]() }];
    idx.set(start, index); low.set(start, index); index++;
    stack.push(start); onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const step = frame.it.next();
      if (!step.done) {
        const w = step.value;
        if (!nodes.has(w)) continue;
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++;
          stack.push(w); onStack.add(w);
          work.push({ v: w, it: [...nodes.get(w).edges].sort()[Symbol.iterator]() });
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v), idx.get(w)));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].v;
        low.set(parent, Math.min(low.get(parent), low.get(frame.v)));
      }
      if (low.get(frame.v) === idx.get(frame.v)) {
        const scc = [];
        let w;
        do { w = stack.pop(); onStack.delete(w); scc.push(w); } while (w !== frame.v);
        out.push(scc.sort());
      }
    }
  }
  return out;
}

/**
 * Require cycles, counted as Tarjan components: a component of two or more modules is one cycle group, and
 * so is a module that requires itself. A group of N modules can hold many elementary cycles; counting groups
 * is stable (it does not jump when one more edge closes another loop inside a group already counted), and
 * `modulesInCycles` and `edgesInCycles` say how tangled the groups are.
 */
function cycleStats(nodes) {
  const groups = stronglyConnected(nodes).filter((scc) => scc.length > 1 || nodes.get(scc[0]).edges.has(scc[0]));
  let edgesInCycles = 0;
  for (const scc of groups) {
    const members = new Set(scc);
    for (const m of scc) for (const e of nodes.get(m).edges) if (members.has(e)) edgesInCycles++;
  }
  groups.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
  return {
    groups,
    cycleGroups: groups.length,
    modulesInCycles: groups.reduce((sum, g) => sum + g.length, 0),
    largestGroup: groups.length ? groups[0].length : 0,
    edgesInCycles,
  };
}

/** Every module `start` reaches through requires, itself included. */
function closureOf(nodes, start) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const v = queue.shift();
    for (const w of (nodes.get(v) || { edges: [] }).edges) if (!seen.has(w)) { seen.add(w); queue.push(w); }
  }
  return seen;
}

/** The hard I/O built-ins a module's closure reaches, sorted. */
function hardIoOf(nodes, start) {
  const reached = new Set();
  for (const m of closureOf(nodes, start)) for (const b of nodes.get(m).builtins) if (HARD_IO.includes(b)) reached.add(b);
  return [...reached].sort();
}

/** The shortest require path from `start` to a module that requires `builtin` directly, for messages. */
function pathToBuiltin(nodes, start, builtin) {
  const prev = new Map([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const v = queue.shift();
    if (nodes.get(v).builtins.has(builtin)) {
      const route = [];
      for (let x = v; x !== null; x = prev.get(x)) route.unshift(x);
      return route;
    }
    for (const w of nodes.get(v).edges) if (!prev.has(w)) { prev.set(w, v); queue.push(w); }
  }
  return null;
}

const sourceKeys = (nodes) => [...nodes.values()].filter((n) => n.kind === 'source').map((n) => n.key).sort();

// ---------------------------------------------------------------------------------------------------------
// Engine file rule

// The hosted core: the one SDK file engine code may require (the Node adapters beside it require `fs`).
const VENDORED_SDK = 'scripts/vendor/cds-maker-sdk.v2.core.cjs';
// Which engine folder may require which is not this rule's: it is ENGINE_GRAPH_RULES, checked by checkEngineGraph
// below, the one table of folder rules. Two tables would let a folder's rule be widened in one and still read narrower
// in the other. This rule holds each engine FILE to what it may take from outside the engine and from its host: no
// Node built-in, no package, nothing outside engine/ but the vendored SDK, and no ambient state.
// The pure folders (shapes, encoders, helpers, port checkers, data) may not require the vendored SDK either: only the
// layers that run an operation take the SDK.
const SDK_FREE_FOLDERS = new Set(['contract', 'codec', 'support', 'ports', 'profiles']);

// The one file that may build code from text, and why: a bare host has no module loader, so the TypeScript
// compiler reaches the engine as script text the HOST read and verified, and this module evaluates it. Any
// other `new Function`/`eval` in the engine would run text nobody verified.
const DYNAMIC_CODE_ALLOWED = new Set(['engine/pages/typescript-script.js']);

// The engine's internal factory builds an engine under a profile OBJECT; engine/index.js wraps it and takes only the name of a
// registered profile. Code that loaded the factory itself could run an engine under cells it made up, so nothing outside
// engine/ may load it. Engine code and engine/tests may: they build the engine, or check profiles no host can name.
//
// What this static check covers, exactly: every .js, .cjs and .mjs file of this plugin outside engine/ (tests included; vendor,
// _vendor-build and node_modules skipped), and — when the plugin sits in a plugins/ folder — every such file of each sibling plugin,
// since a first-party plugin is a consumer too. In each, a module specifier written as a string literal (or a template with no
// substitution) in any of
//   require('…')   module.require('…')   require.resolve('…')   import('…')   import x from '…'   import '…'   export { x } from '…'
// that is relative or absolute and resolves to this plugin's engine/create-with-profile.js (with or without its extension). On a
// file system that ignores case (probed: the factory is found under a name that differs only in case — Windows and macOS by
// default) the comparison ignores case too, so '../Engine/Create-With-Profile.js', which loads the same file there, is reported.
// Not covered: a computed specifier (require(name), import(`${dir}/x`)), a file: URL, a require made by module.createRequire, by
// any other object's .require or by a loader hook, a bare package name, a symlink or junction to the file, and sources in any
// other language. Those need a reviewer.
const INTERNAL_FACTORY = 'engine/create-with-profile.js';
const OUTSIDE_ENGINE_SKIP_DIRS = new Set(['vendor', '_vendor-build', 'node_modules']);

/** Every literal module specifier in a source, CommonJS and ES module forms alike, with the line it is on. */
function moduleSpecifiers(src) {
  const tokens = tokenize(src);
  const found = [];
  const literal = (tok) => !!tok && (tok.type === 'string' || (tok.type === 'template' && tok.simple));
  const punct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name') continue;
    const afterDot = punct(tokens[k - 1], '.') || punct(tokens[k - 1], '?.');
    if (afterDot && !isModuleRequire(tokens, k)) continue;
    let arg = null;
    if ((t.value === 'require' || t.value === 'import') && punct(tokens[k + 1], '(')) arg = tokens[k + 2];
    else if (t.value === 'require' && punct(tokens[k + 1], '.') && tokens[k + 2] && tokens[k + 2].value === 'resolve' && punct(tokens[k + 3], '(')) arg = tokens[k + 4];
    else if (t.value === 'import' && literal(tokens[k + 1])) arg = tokens[k + 1];
    // `from` followed by a string is only ever the source of an import or export declaration.
    else if (t.value === 'from' && literal(tokens[k + 1])) arg = tokens[k + 1];
    if (literal(arg)) found.push({ spec: arg.value, line: t.line });
  }
  return found;
}

function factoryLoadsIn(dir, factory, skipEngine, label, caseless) {
  const same = caseless ? (a, b) => !!a && a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;
  const found = [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && !(skipEngine && entry.name === 'engine') && !OUTSIDE_ENGINE_SKIP_DIRS.has(entry.name)) files.push(...listSources(full, OUTSIDE_ENGINE_SKIP_DIRS));
    else if (entry.isFile() && SOURCE_EXT.test(entry.name)) files.push(full);
  }
  for (const abs of files) {
    const src = fs.readFileSync(abs, 'utf8');
    // Only a file that names the factory can load it with a literal path, so the rest are not tokenized.
    if (!(caseless ? src.toLowerCase() : src).includes('create-with-profile')) continue;
    for (const { spec, line } of moduleSpecifiers(src)) {
      if ((spec.startsWith('.') || path.isAbsolute(spec)) && same(resolveRelative(abs, spec), factory)) {
        found.push({ file: label(abs), line, rule: 'internal-factory',
          message: `loads '${spec}', the engine's internal factory; require engine/index.js and pass the name of a registered profile` });
      }
    }
  }
  return found;
}

/** Every load of the internal factory from outside engine/, tests included, here and in the sibling plugins. */
function internalFactoryRequires(pluginRoot) {
  const factory = path.join(pluginRoot, ...INTERNAL_FACTORY.split('/'));
  if (!fs.existsSync(pluginRoot)) return [];
  const caseless = fs.existsSync(factory) && fs.existsSync(factory.replace('create-with-profile', 'CREATE-WITH-PROFILE'));
  const found = factoryLoadsIn(pluginRoot, factory, true, (abs) => toPosix(path.relative(pluginRoot, abs)), caseless);
  const pluginsDir = path.dirname(pluginRoot);
  if (path.basename(pluginsDir) === 'plugins') {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      const sibling = path.join(pluginsDir, entry.name);
      if (!entry.isDirectory() || sibling === pluginRoot) continue;
      found.push(...factoryLoadsIn(sibling, factory, false, (abs) => toPosix(path.relative(pluginRoot, abs)), caseless));
    }
  }
  return found;
}

/**
 * Checks each file of engine/** against the file rule (which folder may require which is checkEngineGraph's), and the rest of the
 * plugin for a require of the engine's internal factory. An absent or empty engine folder passes. engine/tests is not checked:
 * tests are hosts and may use Node.
 * @returns {{ file: string, line: number, rule: string, message: string }[]}
 */
function checkEngineLayers(pluginRoot = PLUGIN_ROOT) {
  const engineRoot = path.join(pluginRoot, 'engine');
  const sdk = path.join(pluginRoot, ...VENDORED_SDK.split('/'));
  const violations = [];
  for (const abs of listSources(engineRoot, ENGINE_SKIP_DIRS)) {
    const file = toPosix(path.relative(pluginRoot, abs));
    const parts = toPosix(path.relative(engineRoot, abs)).split('/');
    const layer = parts.length > 1 ? parts[0] : '(engine root)';
    const inEngine = (target) => !path.relative(engineRoot, target).startsWith('..') && !path.isAbsolute(path.relative(engineRoot, target));
    violations.push(...engineFileFindings(fs.readFileSync(abs, 'utf8'), {
      file,
      layer,
      // Resolve to the file Node would load, so `require('../contract')` lands in contract/index.js, not in a
      // folder that looks like the engine root.
      resolveTarget: (spec) => resolveRelative(abs, spec) || path.resolve(path.dirname(abs), spec),
      inEngine,
      sdk,
    }));
  }
  violations.push(...internalFactoryRequires(pluginRoot));
  return violations;
}

/**
 * The engine file rule for one file's source: what checkEngineLayers reports for it. `resolveTarget(spec)` is the absolute
 * file a relative require loads, `inEngine(target)` whether that file is (or, for a planned move, will be) inside engine/,
 * and `layer` the engine folder the file is (or will be) in. scripts/tests/helpers/move-module.js --check runs it on a module
 * still at its library path, with `inEngine` reading the planned moves, so a builder learns what is left to purify before
 * the move, by the same rule the move will then be held to.
 * @returns {{ file: string, line: number, rule: string, message: string }[]}
 */
function engineFileFindings(src, { file, layer, resolveTarget, inEngine, sdk }) {
  const violations = [];
  {
    const add = (line, rule, message) => violations.push({ file, line, rule, message });
    const facts = scanSource(src);
    for (const { spec, line } of facts.requires) {
      if (builtinBase(spec)) { add(line, 'node-builtin', `requires the Node built-in '${spec}'; engine code gets I/O through a port in its per-call context`); continue; }
      if (!spec.startsWith('.')) { add(line, 'package', `requires the package '${spec}'; the engine has no dependencies besides the vendored SDK`); continue; }
      const target = resolveTarget(spec);
      if (!inEngine(target)) {
        const isSdk = path.resolve(target) === sdk;
        if (!isSdk) add(line, 'outside-engine', `requires '${spec}', outside engine/; only ../scripts/vendor/cds-maker-sdk.v2.core.cjs may be required from outside`);
        else if (SDK_FREE_FOLDERS.has(layer)) add(line, 'vendored-sdk', `${layer} requires the vendored SDK; ${layer} is pure, and only the layers that run an operation take the SDK`);
      }
    }
    for (const line of facts.dynamicRequires) add(line, 'dynamic-require', 'a require whose argument is not a string literal cannot be checked; require a literal path');
    for (const { line } of facts.processRefs) add(line, 'process', 'reads the global `process`; pass what it needs through the per-call context');
    for (const line of facts.asyncLocalStorage) add(line, 'async-context', 'uses AsyncLocalStorage; pass the context explicitly');
    for (const { line, what } of facts.clockOrRandom) add(line, 'clock-or-random', `calls ${what}; take the clock or random source from the per-call context`);
    for (const { line, kind } of facts.topLevelMutable) add(line, 'module-state', `declares a top-level \`${kind}\`; module-level state leaks between callers of one engine — use a const, or keep the state in the per-call context`);
    for (const { line, name } of facts.emptyTopLevelCollections) add(line, 'module-state', `declares \`${name}\` as an empty collection at module top level; a cache or registry filled later leaks between callers of one engine — keep it in the per-call context, or write the table with its members`);
    for (const { line, what } of facts.hostApis) add(line, 'host-api', `uses ${what}, which a bare V8 host does not have; take it from a port in the per-call context, or use the engine's own helper`);
    if (!DYNAMIC_CODE_ALLOWED.has(file)) for (const { line, what } of facts.dynamicCode) add(line, 'dynamic-code', `uses ${what}; engine code is loaded as a fixed set of files and runs no text as code`);
  }
  return violations;
}

// ---------------------------------------------------------------------------------------------------------
// Engine folder graph
//
// The layout the engine is moving to, checked over the whole require graph rather than one require at a time:
//   operations -> families (build, verify, read, teardown, data) -> features -> managed -> state | gates -> transport
//   -> context -> contract | codec | support | ports
// Each artifact kind under features/ is its own unit, ordered by FEATURE_KINDS: a kind may require the kinds listed
// before it and never one after it, so two kinds cannot require each other (directly or round a cycle).
// A module may require a module of a LOWER tier, or one in its own folder. A require between two different folders
// of ONE tier (two operation families, state and gates, two of the lowest folders) is lateral: it fails unless that
// exact require is enumerated in ENGINE_SAME_TIER_ALLOWED with the reason. In the lowest tier `support` is the true
// leaf: `contract`, `codec` and `ports` may require it (`requiresInTier`), and it requires only its own modules;
// any other require between two lowest folders (contract and codec, contract and ports, codec and ports) is lateral.
// The context imports the port definitions, never the reverse.
// A folder or a file at the engine root that is not in ENGINE_GRAPH_RULES fails, so nothing new arrives unchecked.
// The bundler (scripts/host/bundle-engine.js) is not this check: it deliberately supports CommonJS cycles.

const ENGINE_FAMILIES = ['build', 'verify', 'read', 'teardown', 'data'];
const ENGINE_FAMILY_WHY = 'one operation family (its run state, phases and plans); it requires features and below, never another family';

// The artifact kinds under engine/features/, lowest first. A kind may require the kinds before it: a table is below the
// views over it, a form below the app that shows it, the dashboards and commands above the app they sit in. The order
// was read off the requires the writer modules make between kinds once they move here, so the moves add no lateral
// require. A new kind folder has no rule (unruled) until it is placed in this list.
// `web-resources` is first: the declared web-resource reconcile requires no other kind (only managed/ and contract/ below),
// while the forms, the app (its icon) and the commands carry web resources, so every kind may require it.
// `managed` is last only while it is a feature kind: the managed layer is shared by every kind, so it is moving to its
// own tier (engine/managed/, below features), and its place here goes with the move.
const FEATURE_KINDS = Object.freeze(['web-resources', 'charts', 'security', 'solution', 'tables', 'views', 'ai', 'pages', 'forms', 'app', 'dashboards', 'commands', 'process-flows', 'configuration', 'managed']);
const FEATURE_UNITS = Object.freeze(['features', ...FEATURE_KINDS.map((kind) => `features/${kind}`)]);

// `tier` for the tiered folders. Every other folder and each root file states what it `requires` (a folder or root
// file name, or '*' for all), and a side folder says which tiered folders may require it (`requiredBy`). Each rule
// was read off what the folder requires today; widening one is a reviewed edit with its reason.
const ENGINE_GRAPH_RULES = Object.freeze({
  operations: { tier: 7, why: 'the registered operations: the top tier, each running one operation family' },
  ...Object.fromEntries(ENGINE_FAMILIES.map((name) => [name, { tier: 6, why: ENGINE_FAMILY_WHY }])),
  features: { tier: 5, why: 'a module directly in features/: a helper every artifact kind may share, which requires no kind' },
  ...Object.fromEntries(FEATURE_KINDS.map((kind, i) => [`features/${kind}`, {
    tier: 5,
    requiresInTier: FEATURE_UNITS.slice(0, i + 1),
    why: 'one artifact kind: what that kind of App Spec artifact needs, for whichever family runs it; it may require the kinds before it in FEATURE_KINDS',
  }])),
  managed: { tier: 4, why: 'the managed layer every artifact kind builds on: the create lane, the managed bindings and the published-layer readers, below the kinds and over the record families and gates' },
  state: { tier: 3, why: 'record families over the records port: a pure codec plus port calls, beside the gates and not over them' },
  gates: { tier: 3, why: 'the gates: a pure decision plus per-run state, beside the record families and not over them' },
  transport: { tier: 2, why: 'client policy over the HTTP port: retries, throttling, send-once, scrubbing, and the gate interfaces' },
  context: { tier: 1, why: 'invocation types, views and scopes: it carries handles and constructs nothing above it' },
  contract: { tier: 0, requiresInTier: ['support'], why: 'the App Spec contract: pure shapes and rules that require one another and the support helpers' },
  codec: { tier: 0, requiresInTier: ['support'], why: 'pure encoders and decoders of wire formats, which require one another and the support helpers' },
  support: { tier: 0, why: 'pure helpers (hashes, encodings, logical paths, copies, ordering, time arithmetic): the leaf, which requires only its own modules' },
  // A port checker judges what a host hands the engine before anything trusts it, so it builds only on the pure helpers,
  // never on a folder that a port answer could then reach.
  ports: { tier: 0, requiresInTier: ['support'], why: 'the port definitions and their shape checkers, which require one another and the support helpers' },
  // Side folders. What each requires today is what it may require.
  pages: {
    requires: ['pages', 'support'],
    requiredBy: [...FEATURE_UNITS, 'managed', ...ENGINE_FAMILIES, 'operations'],
    why: 'generative page source analysis and the module that evaluates the compiler script: pure helpers over support, used where pages are a feature',
  },
  // No folder may require compat as a whole: the one require the transport needs is enumerated, and the folder holds only
  // the files listed and nothing below them, so compatEdgeFindings fails on a new file, a folder or file under it, a new
  // require into it, or an enumerated require gone.
  compat: {
    requires: ['compat', 'contract'],
    requiredBy: [],
    requiredByEdges: Object.freeze([
      { from: 'engine/transport/sdk-facade.js', to: 'engine/compat/push-result.js', why: 'the SDK facade reads each push result through the push outcome adapter, until typed outcomes replace it; the require goes with that change' },
    ]),
    files: Object.freeze(['push-result-reading.js', 'push-result.js']),
    why: 'the push outcome adapter (push-result.js) the SDK facade (transport/sdk-facade.js) reads each push result through, until typed outcomes replace it, and the typed-outcome mark it sets on each SDK the facade makes (contract/typed-outcomes.js, pure), whose home is the contract so the layers below the facade read it',
  },
  profiles: {
    requires: ['profiles'],
    requiredBy: [],
    why: 'the mode files and their loader: data only, read by the engine root, because feature code never asks which profile it runs under',
  },
  // Root files: the facade. No folder requires one (a require into the root is upward).
  'index.js': { root: true, requires: '*', why: 'the composition root (admission, the envelope, the safe projection): it may require every folder and root file' },
  'render-catalog.js': { root: true, requires: ['index.js'], why: 'renders the operation catalog from the facade and requires nothing else' },
  'create-with-profile.js': {
    root: true,
    requires: ['operations', 'contract', 'support', 'bindings.js', 'errors.js', 'input-shape.js', 'native-views.js', 'policy.js', 'redaction.js', 'safe-envelope.js', 'sdk-safe-codes.json', 'services.js', 'snapshot.js', 'tokens.js'],
    why: 'the internal factory index.js wraps: it takes the engine services once (services.js), admits a request (snapshot, shape, policy, services) and dispatches it to the operation registry with the bindings and context it declares (bindings.js), so it requires the operations and the facade files it composes',
  },
  'native-views.js': {
    root: true,
    requires: ['compat', 'contract', 'gates', 'ports', 'read', 'transport', 'support', 'errors.js', 'tokens.js'],
    why: 'the views a native operation is handed: the host\'s invocation ports composed once and judged against its admission needs, then the session root, run transport, staging publication and page compiler over them; and the settlement of a native answer against them (a session fault as an engine error, a success read once through the support copy), which create-with-profile.js, already over both, delivers',
  },
  'services.js': { root: true, requires: ['errors.js', 'contract', 'ports'], why: 'the engine services: read once through the URL port checker, the plugin version checked by the contract rule, and refused by name with the engine error types' },
  'bindings.js': { root: true, requires: ['policy.js', 'services.js'], why: 'what an admitted operation is handed: its pinned port bindings (the capabilities the policy says it needs) and the frozen context of the views it declares' },
  'policy.js': { root: true, requires: ['errors.js', 'contract', 'support'], why: 'the admission policy: the request policy the contract decides, the depth bound of the support copy, and the engine error types' },
  'safe-envelope.js': { root: true, requires: ['contract', 'errors.js', 'sdk-safe-codes.json', 'tokens.js'], why: 'builds the safe answer from engine-owned parts: the result schemas and registries of the contract, the pinned SDK codes, the error types and the token shapes' },
  'snapshot.js': { root: true, requires: ['support'], why: 'the one owned copy of a request input, made by the support copy and nothing else, and the facts a run is handed from the local host set of owned inputs (support/local-inputs.js)' },
  'sdk-safe-codes.json': { root: true, requires: [], why: 'the pinned SDK error codes the safe answer may name: data, a leaf of the facade' },
  'redaction.js': { root: true, requires: ['errors.js'], why: 'the redaction patterns over the engine error types, and nothing else' },
  'errors.js': { root: true, requires: [], why: 'the engine error types: a leaf of the facade' },
  'input-shape.js': { root: true, requires: [], why: 'the shape checks of an operation input: a leaf of the facade' },
  'tokens.js': { root: true, requires: [], why: 'the token shapes the redaction recognizes: a leaf of the facade' },
});

// The enumerated same-tier requires: { from, to, why } between two engine files (plugin-relative paths). An entry is a
// reviewed edit that says why the two folders cannot be layered, and when it goes.
// Empty: the two published-layer reader requires it held were retired when their targets moved to engine/managed/.
const ENGINE_SAME_TIER_ALLOWED = Object.freeze([]);

// engine/foo/bar.js -> 'foo'; engine/index.js -> 'index.js'; engine/features/forms/x.js -> 'features/forms' (each
// artifact kind is a unit of its own). engine/tests is its own unit, which nothing may require.
function engineUnitOf(key) {
  const parts = key.replace(/^engine\//, '').split('/');
  if (parts[0] === 'features' && parts.length > 2) return `features/${parts[1]}`;
  return parts[0];
}

function validateSameTier(sameTier) {
  for (const entry of sameTier) {
    if (!entry || typeof entry.from !== 'string' || typeof entry.to !== 'string' || typeof entry.why !== 'string' || !entry.why.trim()) {
      throw new Error(`an enumerated same-tier require needs { from, to, why }, with the reason in why: ${JSON.stringify(entry)}`);
    }
  }
}

// Whether a module of `fromUnit` may require one of `toUnit`. `edge` is the exact require ({ from, to } keys) for the
// enumerated same-tier list; without it, any enumerated require between the two units counts (for reach).
function engineUnitAllows(fromUnit, toUnit, sameTier, edge) {
  if (fromUnit === toUnit) return true;
  const from = ENGINE_GRAPH_RULES[fromUnit];
  const to = ENGINE_GRAPH_RULES[toUnit];
  if (!from || !to) return false;
  if (from.requires === '*') return true;
  if (from.requires) return from.requires.includes(toUnit);
  if (to.requiredBy) {
    if (to.requiredBy.includes(fromUnit)) return true;
    // An enumerated require is one exact edge; without an edge (for reach) any enumerated require between the units counts.
    return (to.requiredByEdges || []).some((e) => (edge ? e.from === edge.from && e.to === edge.to : engineUnitOf(e.from) === fromUnit));
  }
  if (to.tier === undefined) return false;
  if (to.tier < from.tier) return true;
  if (to.tier > from.tier) return false;
  if (from.requiresInTier && from.requiresInTier.includes(toUnit)) return true;
  return sameTier.some((e) => (edge ? e.from === edge.from && e.to === edge.to : engineUnitOf(e.from) === fromUnit && engineUnitOf(e.to) === toUnit));
}

// The units a module of `unit` may reach through any chain of allowed requires.
function engineReachable(unit, sameTier) {
  const units = Object.keys(ENGINE_GRAPH_RULES);
  const seen = new Set([unit]);
  const queue = [unit];
  while (queue.length) {
    const u = queue.shift();
    for (const w of units) if (!seen.has(w) && engineUnitAllows(u, w, sameTier)) { seen.add(w); queue.push(w); }
  }
  return seen;
}

/**
 * Checks engine/** against the folder graph. engine/tests is not checked (tests are hosts), but a production module
 * that requires into it fails.
 * @param {string} [pluginRoot]
 * @param {{ sameTier?: { from: string, to: string, why: string }[] }} [options]
 * @returns {{ group: string, key: string, file: string, line: number, message: string }[]} sorted by group and key;
 *   group is upward, lateral, forbidden, reaches, cycles or unruled
 */
function checkEngineGraph(pluginRoot = PLUGIN_ROOT, { sameTier = ENGINE_SAME_TIER_ALLOWED } = {}) {
  validateSameTier(sameTier);
  const engineRoot = path.join(pluginRoot, 'engine');
  const rel = (abs) => toPosix(path.relative(pluginRoot, abs));
  const nodes = new Map();
  const unruled = new Map();
  for (const abs of listSources(engineRoot, ENGINE_SKIP_DIRS)) {
    const key = rel(abs);
    const unit = engineUnitOf(key);
    const edges = [];
    for (const { spec, line } of scanSource(fs.readFileSync(abs, 'utf8')).requires) {
      if (!spec.startsWith('.')) continue; // a built-in or a package: the file rule above reports it
      const target = resolveRelative(abs, spec);
      if (!target) continue;
      const to = rel(target);
      if (to.startsWith('engine/')) edges.push({ to, line });
    }
    nodes.set(key, { key, unit, edges: new Set(edges.map((e) => e.to)), requires: edges });
    if (!ENGINE_GRAPH_RULES[unit] && !unruled.has(unit)) unruled.set(unit, key);
  }
  const violations = [];
  const add = (group, key, file, line, message) => violations.push({ group, key, file, line, message });
  for (const [unit, file] of unruled) {
    const isFile = !file.slice('engine/'.length).includes('/');
    add('unruled', isFile ? file : `engine/${unit}/`, file, 1, `engine/${unit}${isFile ? '' : '/'} has no rule in ENGINE_GRAPH_RULES (scripts/tests/helpers/architecture.js); give it one, saying what it may require and why, in the same change`);
  }
  const ruled = (unit) => unit !== 'tests' && Boolean(ENGINE_GRAPH_RULES[unit]);
  for (const node of nodes.values()) {
    if (!ruled(node.unit)) continue;
    const from = ENGINE_GRAPH_RULES[node.unit];
    for (const { to, line } of node.requires) {
      const toUnit = engineUnitOf(to);
      // The inventory above lists JavaScript files only, so a folder or root file that holds only data (a .json file)
      // has no `unruled` entry of its own; the require that reaches it is the one place it shows. Reported here for
      // every unruled target, so a require into one never waits on the target having been inventoried.
      if (toUnit !== 'tests' && !ENGINE_GRAPH_RULES[toUnit]) {
        const isFile = !to.slice('engine/'.length).includes('/');
        add('forbidden', `${node.key} -> ${to}`, node.key, line, `${node.key} requires ${to}; engine/${toUnit}${isFile ? '' : '/'} has no rule in ENGINE_GRAPH_RULES (scripts/tests/helpers/architecture.js), so no folder may require it until it has one saying what may require it and why`);
        continue;
      }
      if (toUnit !== 'tests' && engineUnitAllows(node.unit, toUnit, sameTier, { from: node.key, to })) continue;
      const target = ENGINE_GRAPH_RULES[toUnit];
      const key = `${node.key} -> ${to}`;
      if (toUnit === 'tests') { add('forbidden', key, node.key, line, `${node.key} requires ${to}; production engine code never requires engine/tests`); continue; }
      if (target.root && !from.root) { add('upward', key, node.key, line, `${node.key} requires the engine root file ${to}; the root files are the facade above every folder`); continue; }
      if (from.tier !== undefined && target.tier !== undefined && target.tier > from.tier) {
        add('upward', key, node.key, line, `${node.key} (${node.unit}, tier ${from.tier}) requires ${to} (${toUnit}, tier ${target.tier}); requires go down only: operations -> families -> features -> managed -> state | gates -> transport -> context -> contract | codec | support | ports`);
        continue;
      }
      if (from.tier !== undefined && target.tier === from.tier) {
        const kinds = node.unit.startsWith('features') && toUnit.startsWith('features') ? '; a kind may require only the kinds before it in FEATURE_KINDS' : '';
        add('lateral', key, node.key, line, `${node.key} requires ${to}: ${node.unit} and ${toUnit} are one tier${kinds}; move what both need down a tier, or enumerate this require in ENGINE_SAME_TIER_ALLOWED with the reason`);
        continue;
      }
      const edgesNote = (target.requiredByEdges || []).length ? ` and by the enumerated requires ${target.requiredByEdges.map((e) => `${e.from} -> ${e.to}`).join(', ')}` : '';
      add('forbidden', key, node.key, line, `${node.key} requires ${to}; the rule for ${node.unit} does not allow ${toUnit} (${(from.requires || []).length ? `it may require ${from.requires.join(', ')}` : target.requiredBy ? `${toUnit} may be required by ${target.requiredBy.join(', ') || 'the engine root only'}${edgesNote}` : 'see ENGINE_GRAPH_RULES'})`);
    }
  }
  // Reach: a module that gets, through a chain of requires, to a module its folder could not get to through allowed
  // requires. The chain holds a forbidden require somewhere else, which is reported there; the reach is reported for
  // every module it spreads to, so a recorded edge cannot quietly gain importers.
  for (const node of nodes.values()) {
    if (!ruled(node.unit) || ENGINE_GRAPH_RULES[node.unit].requires === '*') continue;
    // What the walk may reach is the folder's own reach, by its rules alone: an enumerated same-tier require is one exact edge,
    // not a widening of its folder, so it never lets a module reach a folder it could not (the unit-wide widening made
    // features/views -> forms -> app -> views one cycle, and every forms module could then reach app unreported). Passing that one
    // edge, the walk may go on into what its target's folder may reach: the edge brings its target's own requires with it.
    const reachable = engineReachable(node.unit, []);
    const allowed = new Map([[node.key, reachable]]);
    const prev = new Map([[node.key, null]]);
    const queue = [node.key];
    while (queue.length) {
      const v = queue.shift();
      const vNode = nodes.get(v);
      if (!vNode) continue;
      const may = allowed.get(v) || reachable;
      for (const w of [...vNode.edges].sort()) {
        if (prev.has(w)) continue;
        const wUnit = engineUnitOf(w);
        if (wUnit !== 'tests' && !ENGINE_GRAPH_RULES[wUnit]) continue;
        if (v === node.key) {
          if (wUnit === 'tests' || !engineUnitAllows(node.unit, wUnit, sameTier, { from: v, to: w })) continue; // a direct violation, reported above
          prev.set(w, v);
          allowed.set(w, reachable.has(wUnit) ? reachable : new Set([...reachable, ...engineReachable(wUnit, [])]));
          queue.push(w);
          continue;
        }
        prev.set(w, v);
        if (wUnit !== 'tests' && may.has(wUnit)) { allowed.set(w, may); queue.push(w); continue; }
        if (wUnit !== 'tests' && sameTier.some((e) => e.from === v && e.to === w)) {
          allowed.set(w, new Set([...may, ...engineReachable(wUnit, [])]));
          queue.push(w);
          continue;
        }
        const chain = [];
        for (let x = w; x !== null; x = prev.get(x)) chain.unshift(x);
        add('reaches', `${node.key} -> ${w}`, node.key, 1, `${node.key} reaches ${w} through ${chain.join(' -> ')}; ${node.unit} may not require ${wUnit}, directly or through a chain — cut the require in that chain that breaks the rule`);
      }
    }
  }
  // One entry per require inside a cycle (importer -> imported), not per module or per cycle: a new require between
  // modules already in the cycle is then a new key, which a list of members would hide, and a require cut from it is a
  // gain --lower records, where a key naming the whole cycle would change and read as a new cycle.
  const graph = new Map([...nodes].map(([k, n]) => [k, { edges: n.edges }]));
  for (const scc of stronglyConnected(graph)) {
    if (scc.length < 2 && !graph.get(scc[0]).edges.has(scc[0])) continue;
    const members = new Set(scc);
    for (const member of scc) {
      const seen = new Set();
      for (const { to, line } of nodes.get(member).requires) {
        if (!members.has(to) || seen.has(to)) continue;
        seen.add(to);
        add('cycles', `${member} -> ${to}`, member, line, `${member} requires ${to}, inside a require cycle between engine modules: ${scc.join(', ')}; move what they share into a lower module that neither requires back`);
      }
    }
  }
  return violations.sort((a, b) => `${a.group} ${a.key}`.localeCompare(`${b.group} ${b.key}`));
}

/**
 * engine/compat against its own rule, both ways: a file in the folder the rule does not list (or a listed one gone), a
 * require into it from a folder module the rule does not enumerate, and an enumerated require that no longer exists.
 * The folder graph alone lets an enumerated allowance outlive its require; this makes it go with it. Root files are
 * left to their own rules (each names what it requires), and engine/tests is not checked.
 * @param {string} [pluginRoot]
 * @param {{ requiredByEdges: { from: string, to: string }[], files: string[] }} [rule]
 * @returns {{ key: string, message: string }[]} sorted by key
 */
function compatEdgeFindings(pluginRoot = PLUGIN_ROOT, rule = ENGINE_GRAPH_RULES.compat) {
  const rel = (abs) => toPosix(path.relative(pluginRoot, abs));
  const findings = [];
  const compatDir = path.join(pluginRoot, 'engine', 'compat');
  const entries = fs.existsSync(compatDir) ? fs.readdirSync(compatDir, { withFileTypes: true }) : [];
  const present = entries.filter((e) => !e.isDirectory() && (SOURCE_EXT.test(e.name) || e.name.endsWith('.json'))).map((e) => e.name).sort();
  // The unit is the listed files and nothing below them. A sub-folder is red, and so is every file in it whatever its
  // kind: push-result.js may require its own unit freely (the folder graph allows same-unit requires), so a module
  // nested here would be reached through the one enumerated transport edge without ever being listed.
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        findings.push({ key: `${rel(abs)}/`, message: `${rel(abs)}/ is a folder under engine/compat; the compat rule allows no folder there, only the files it lists (scripts/tests/helpers/architecture.js)` });
        walk(abs);
      } else if (dir !== compatDir) {
        findings.push({ key: rel(abs), message: `${rel(abs)} is below engine/compat; the compat rule allows nothing below its listed files (scripts/tests/helpers/architecture.js)` });
      }
    }
  };
  if (fs.existsSync(compatDir)) walk(compatDir);
  for (const name of present) {
    if (!rule.files.includes(name)) findings.push({ key: `engine/compat/${name}`, message: `engine/compat/${name} is not listed in the compat rule's files (scripts/tests/helpers/architecture.js); the folder holds only what is left of the older call shape, so a new module goes elsewhere` });
  }
  for (const name of rule.files) {
    if (!present.includes(name)) findings.push({ key: `engine/compat/${name}`, message: `engine/compat/${name} is listed in the compat rule's files but no longer exists; drop it from the list` });
  }
  const edges = new Set();
  for (const abs of listSources(path.join(pluginRoot, 'engine'), ENGINE_SKIP_DIRS)) {
    const from = rel(abs);
    const unit = engineUnitOf(from);
    if (unit === 'compat' || unit === 'tests' || !from.slice('engine/'.length).includes('/')) continue;
    for (const { spec } of scanSource(fs.readFileSync(abs, 'utf8')).requires) {
      if (!spec.startsWith('.')) continue;
      const target = resolveRelative(abs, spec);
      if (!target) continue;
      const to = rel(target);
      if (to.startsWith('engine/compat/')) edges.add(`${from} -> ${to}`);
    }
  }
  const enumerated = new Set(rule.requiredByEdges.map((e) => `${e.from} -> ${e.to}`));
  for (const key of edges) {
    if (!enumerated.has(key)) findings.push({ key, message: `${key} is not an enumerated require of the compat rule (scripts/tests/helpers/architecture.js); only those may reach engine/compat` });
  }
  for (const key of enumerated) {
    if (!edges.has(key)) findings.push({ key, message: `${key} is enumerated in the compat rule but no longer exists; drop the allowance with it` });
  }
  return findings.sort((a, b) => a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------------------------------------
// Leaf aliases
//
// A module that moved into the engine can leave a leaf alias at its old path: a scripts/lib module whose whole body is
//   'use strict';
//   // Moved to engine/contract/odata.js, the pure App Spec contract layer. This path keeps working for existing callers.
//   module.exports = require('../../engine/contract/odata.js');
// The ratchet records, per alias, which first-party module that is not a test uses which exported member of it, so an
// old path cannot gain callers while the moves go on, and an alias is deleted once nothing uses it. A host wrapper left
// at the old path of a moved module (it adds what only Node has, e.g. a URL parser or zlib) is not an alias; the
// baseline names each one in `wrappers`, with the reason, and its importers are recorded the same way. An alias that
// nothing imports any more is kept only when the baseline's `keep` names it with the reason (a PCF byte-copy pair, or a
// script path a skill tells the maker to run).
// A module that moved from scripts/lib to scripts/host/ (a composition module of the Node host, not an adapter under
// scripts/host/node/) can leave the same kind of alias, recorded and ratcheted the same way. It is the one scripts/lib file
// the host-node rule lets into the Node host's ring (isHostAlias), so a caller outside the ring that requires it is still
// reported there.

const ALIAS_SKIP_DIRS = new Set(['tests', 'vendor', '_vendor-build', 'node_modules', 'fixtures']);
// The files kept at paths a released version told makers and agents to run or read (released-paths.js) are re-exports too, but no
// move's alias: they stay because a released skill, README or command names them, not because an importer still does, so they have
// none, and the old export object must stay the module's own. That one list classifies and guards them (released-paths.test.js), so
// this measure leaves them out rather than ratchet them as aliases a move left with no importer.
const { KEPT_PATHS: KEPT_FOR_RELEASED_PATHS } = require('./released-paths.js');

// The importers read: the plugin itself, and, in a repository laid out as plugins/<name>, PCF (which copies and requires
// model-apps modules) and the evaluation code of both. Keys: plugin-relative inside the plugin, repository-relative
// outside it (they then start with plugins/ or evals/, which no plugin-relative key does).
function aliasImporterRoots(pluginRoot) {
  const roots = [{ dir: pluginRoot, base: pluginRoot }];
  const plugins = path.dirname(pluginRoot);
  if (path.basename(plugins) !== 'plugins') return roots;
  const top = path.dirname(plugins);
  for (const rel of [['plugins', 'pcf'], ['evals', path.basename(pluginRoot)], ['evals', 'pcf']]) {
    const dir = path.join(top, ...rel);
    if (dir !== pluginRoot && fs.existsSync(dir)) roots.push({ dir, base: top });
  }
  return roots;
}

// The engine module a pure alias re-exports, or null. Tokens, so a comment or a string cannot pass for the re-export:
//   'use strict'  ;?  module . exports = require ( '<path>' ) ;?
function aliasTarget(src, file, pluginRoot) {
  const t = tokenize(src);
  let k = 0;
  const is = (type, value) => t[k] && t[k].type === type && (value === undefined || t[k].value === value);
  if (is('string', 'use strict')) { k++; if (is('punct', ';')) k++; }
  for (const [type, value] of [['name', 'module'], ['punct', '.'], ['name', 'exports'], ['punct', '='], ['name', 'require'], ['punct', '(']]) {
    if (!is(type, value)) return null;
    k++;
  }
  if (!(is('string') || (is('template') && t[k].simple))) return null;
  const spec = t[k].value;
  k++;
  if (!is('punct', ')')) return null;
  k++;
  if (is('punct', ';')) k++;
  if (k !== t.length || !spec.startsWith('.')) return null;
  const target = resolveRelative(file, spec);
  if (!target) return null;
  const rel = toPosix(path.relative(pluginRoot, target));
  if (rel.startsWith('engine/') && !rel.startsWith('engine/tests/')) return rel;
  return rel.startsWith('scripts/host/') && !rel.startsWith(`${HOST_NODE_DIR}/`) ? rel : null;
}

// Whether a scripts/lib file is a pure alias, with its comment, of a composition module under scripts/host/.
function isHostAlias(abs, pluginRoot) {
  const rel = toPosix(path.relative(pluginRoot, abs));
  if (!/^scripts\/lib\/[^/]+\.js$/.test(rel) || !fs.existsSync(abs)) return false;
  const src = fs.readFileSync(abs, 'utf8');
  const target = aliasTarget(src, abs, pluginRoot);
  return !!target && target.startsWith('scripts/host/') && aliasHasComment(src);
}

// Whether the alias says why it remains. The only literals in a pure alias are 'use strict' and the path, and neither
// holds `//` or `/*`, so with them removed any such pair is a comment.
function aliasHasComment(src) {
  return /\/\/|\/\*/.test(src.replace(/'use strict'|"use strict"|require\(\s*(['"`])[^'"`]*\1\s*\)/g, ''));
}

// The members used of the expression that ends at token j and starts at token i (a `require(...)` call, or a variable
// holding one): `.name`, `?.name` and `['name']` after it; the keys of an object pattern it is destructured into (a
// rest element is '*'); or, when assigned to a variable, what is used of that variable. Anything else (passed on,
// spread, re-exported) is '*', every member.
function membersUsedAt(t, i, j, { followBinding = true } = {}) {
  const next = t[j + 1];
  if (next && next.type === 'punct' && (next.value === '.' || next.value === '?.') && t[j + 2] && t[j + 2].type === 'name') return [t[j + 2].value];
  if (next && next.type === 'punct' && next.value === '[' && t[j + 2] && t[j + 2].type === 'string' && t[j + 3] && t[j + 3].value === ']') return [t[j + 2].value];
  const eq = t[i - 1];
  if (!eq || eq.type !== 'punct' || eq.value !== '=' || !t[i - 2]) return ['*'];
  const lhs = t[i - 2];
  if (lhs.type === 'name' && t[i - 3] && t[i - 3].type === 'name' && ['const', 'let', 'var'].includes(t[i - 3].value)) {
    if (!followBinding) return ['*'];
    const members = new Set();
    for (let k = 0; k < t.length; k++) {
      if (k === i - 2 || t[k].type !== 'name' || t[k].value !== lhs.value) continue;
      const before = t[k - 1];
      if (before && before.type === 'punct' && (before.value === '.' || before.value === '?.')) continue;
      for (const m of membersUsedAt(t, k, k, { followBinding: false })) members.add(m);
    }
    return [...members];
  }
  if (lhs.type === 'punct' && lhs.value === '}') {
    let open = i - 3;
    while (open >= 0 && !(t[open].type === 'punct' && t[open].value === '{' && t[open].depth === lhs.depth)) open--;
    if (open < 0) return ['*'];
    const members = [];
    for (let k = open + 1; k < i - 2; k++) {
      if (t[k].depth !== lhs.depth + 1) continue;
      const before = t[k - 1];
      const keyPlace = k === open + 1 || (before.type === 'punct' && before.value === ',' && before.depth === lhs.depth + 1);
      if (keyPlace && (t[k].type === 'name' || t[k].type === 'string')) members.push(t[k].value);
      if (keyPlace && t[k].type === 'punct' && t[k].value === '...') members.push('*');
    }
    return members.length ? members : ['*'];
  }
  return ['*'];
}

// Every require in `src` that resolves to one of `targets` (absolute paths), with the members used of it.
function aliasUsesIn(src, file, targets) {
  const t = tokenize(src);
  const out = [];
  for (let k = 0; k < t.length; k++) {
    const tok = t[k];
    if (tok.type !== 'name' || tok.value !== 'require') continue;
    const before = t[k - 1];
    const moduleRequire = isModuleRequire(t, k);
    if (before && before.type === 'punct' && (before.value === '.' || before.value === '?.') && !moduleRequire) continue;
    const arg = t[k + 2];
    if (!(t[k + 1] && t[k + 1].value === '(' && arg && (arg.type === 'string' || (arg.type === 'template' && arg.simple)) && t[k + 3] && t[k + 3].value === ')')) continue;
    if (!arg.value.startsWith('.')) continue;
    const target = resolveRelative(file, arg.value);
    if (!target || !targets.has(target)) continue;
    // The expression starts at `module` for `module.require(…)`, so `const a = module.require(…)` reads as a binding.
    out.push({ target, members: membersUsedAt(t, moduleRequire ? k - 2 : k, k + 3) });
  }
  return out;
}

/**
 * The leaf aliases and named wrappers of a plugin, with every use of them.
 * @param {string} pluginRoot
 * @param {{ keep?: object, wrappers?: object, groups?: object }} [baseline] what the baseline declares: `wrappers` and
 *   `keep` (file -> reason), and its recorded `aliases`, so an alias that stopped being pure is reported
 */
function measureLeafAliases(pluginRoot, baseline = {}) {
  const groups = { aliases: {}, wrappers: {}, impure: {}, uses: {} };
  const messages = {};
  const relOf = (abs) => toPosix(path.relative(pluginRoot, abs));
  const recordedAliases = new Set(Object.keys((baseline.groups || {}).aliases || {}).map((k) => k.split(' -> ')[0]));
  const declaredWrappers = baseline.wrappers || {};
  const keep = baseline.keep || {};
  const tracked = new Map(); // absolute path -> plugin-relative key
  for (const abs of listSources(path.join(pluginRoot, 'scripts', 'lib'), ALIAS_SKIP_DIRS)) {
    const rel = relOf(abs);
    if (KEPT_FOR_RELEASED_PATHS.has(rel)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    const target = aliasTarget(src, abs, pluginRoot);
    if (rel in declaredWrappers) {
      const engine = scanSource(src).requires.map(({ spec }) => spec.startsWith('.') && resolveRelative(abs, spec)).filter(Boolean)
        .map(relOf).filter((r) => r.startsWith('engine/'));
      if (engine.length) { groups.wrappers[`${rel} -> ${[...new Set(engine)].sort().join(', ')}`] = 1; tracked.set(abs, rel); }
      continue;
    }
    if (target && aliasHasComment(src)) { groups.aliases[`${rel} -> ${target}`] = 1; tracked.set(abs, rel); continue; }
    if (target) {
      groups.impure[rel] = 1;
      messages[`impure ${rel}`] = `${rel} re-exports ${target} and has no comment saying why it remains; the move that left it writes one`;
      tracked.set(abs, rel);
    } else if (recordedAliases.has(rel)) {
      groups.impure[rel] = 1;
      messages[`impure ${rel}`] = `${rel} was a leaf alias and now holds more than the re-export; put new code in the engine module it re-exports, or in a module of its own`;
    }
  }
  const used = new Set();
  for (const { dir, base } of aliasImporterRoots(pluginRoot)) {
    for (const abs of listSources(dir, ALIAS_SKIP_DIRS)) {
      if (tracked.has(abs) && dir === pluginRoot) continue;
      const src = fs.readFileSync(abs, 'utf8');
      const importer = toPosix(path.relative(base, abs));
      for (const { target, members } of aliasUsesIn(src, abs, tracked)) {
        used.add(tracked.get(target));
        for (const m of members) groups.uses[`${tracked.get(target)} <- ${importer} :: ${m}`] = 1;
      }
    }
  }
  const orphans = [...tracked.values()].filter((rel) => !used.has(rel) && !(rel in keep)).sort();
  const staleKeep = Object.keys(keep).filter((rel) => used.has(rel) || ![...tracked.values()].includes(rel)).sort();
  const staleWrappers = Object.keys(declaredWrappers).filter((rel) => ![...tracked.values()].includes(rel)).sort();
  return { groups, messages, orphans, staleKeep, staleWrappers, keep, wrappers: declaredWrappers };
}

// ---------------------------------------------------------------------------------------------------------
// Who may require the Node host adapters

// scripts/host/node/ holds the simple Node implementations of the engine's ports (http, clock, entropy, cancel, url). They are
// the outermost ring: the code that composes a host picks them and hands them to the engine. Everything the engine or the
// libraries run takes its ports from its caller instead, so a hosted runtime without Node can hand it others. engine/ cannot
// reach outside engine/ anyway (see checkEngineLayers), but engine/tests is not checked there, and the engine's tests must hold
// to the ports, not to one host's implementation of them.
// The rule follows relative requires (literal `require('…')` or `module.require('…')`, the only kinds the plugin writes) transitively: a file outside the
// allowed ring that requires an adapter directly, or requires a module of the ring (a composition module under scripts/host/,
// an entry script, a test) from which an adapter is reachable, is reported at that require — the edge where the route leaves
// the ring. A chain of outside files is reported once, at the file whose own require crosses. Skill scripts are outside it.
// Not seen: a require whose argument is computed, and a module handed in at run time.
const HOST_NODE_DIR = 'scripts/host/node';
const HOST_NODE_SCANNED = ['engine', 'scripts', 'hooks', 'skills'];
const HOST_NODE_SKIP_DIRS = new Set(['vendor', '_vendor-build', 'node_modules']);

const mayRequireHostNode = (file) => file.startsWith('scripts/host/') || file.startsWith('scripts/tests/') || /^scripts\/[^/]+$/.test(file);

// While the fold is in progress, a library module that is split into port-taking logic may stay at its library path as a thin
// binding of that logic to Node, so its callers keep their API. That binding takes its ports from the one factory the units share,
// scripts/host/node/ports.js, or from one key's module of it (below), and only scripts/lib/ may do so: a hook or an engine file
// requiring it is still reported, and so is a library module requiring any other adapter. Only while relaxed: the strict run
// (MODEL_APPS_FOLD_STRICT=1) reports every binding, as does the build once the last unit turns the fold off. The allowance is
// for the binding's OWN require: a route that reaches the factory THROUGH a binding (an engine test or a hook requiring a test
// helper that requires the binding) is still reported (adapterRoute follows the edge). And only a module a unit RECORDED as a
// split (its source or one of its products, { "splits": … } in its fold-moves record): any other library file requiring the
// factory is a new route to Node I/O and is reported, relaxed or not.
const HOST_NODE_PORTS = `${HOST_NODE_DIR}/ports.js`;
// Or one key's module of it, scripts/host/node/ports/<key>.js (a file directly in that folder, nothing deeper): a binding that needs one
// port takes that module, so it reaches that adapter's I/O and no other key's.
const HOST_NODE_PORT_KEY = new RegExp(`^${HOST_NODE_DIR}/ports/[A-Za-z0-9_-]+\\.js$`);
const isNodePortsFactory = (target) => target === HOST_NODE_PORTS || HOST_NODE_PORT_KEY.test(target);
// A split's library binding that a recorded move took, unchanged, from scripts/lib/ to scripts/host/ is the same binding at its new
// path: its require of the factory is measured as it was before the move, or the move alone would read as new reach. `moves` is the
// recorded moves (fold.readMoves); without it only the scripts/lib/ path qualifies.
const movedLibBinding = (file, splits, moves) => file.startsWith('scripts/host/') && (splits.get(file) || '').startsWith('scripts/lib/') && moves.get(splits.get(file)) === file;
const mayBindNodePorts = (file, target, folding, splits, moves = new Map()) => folding && isNodePortsFactory(target) && splits.has(file) && (file.startsWith('scripts/lib/') || movedLibBinding(file, splits, moves));

// The factory only composes its key modules (docs/architecture/guardrails.md, "Adding a Node port key"): it may require nothing but
// ./ports/<key>.js, and each line of its KEYS and GIVEN tables is `<key>: … require('./ports/<key>.js').<key>Port(…) …` with that
// module present. A key written in the old shape — an adapter required or a port built in ports.js itself — is a finding, so a merge
// that brings one fails here rather than charging the factory's every importer with that adapter. The tables are read from the text:
//   const KEYS = Object.freeze({
//     clock: () => require('./ports/clock.js').clockPort(),
//   });
// One line per key, at two spaces; a comment line or a blank line inside a table is skipped. Answers the keys the tables compose, so a
// caller can hold what nodePorts hands out at run time to them (a key built some other way is not in a table).
function nodePortsFactoryShape(pluginRoot) {
  const text = fs.readFileSync(path.join(pluginRoot, HOST_NODE_PORTS), 'utf8');
  const findings = [];
  const keys = [];
  for (const m of text.matchAll(/\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g)) {
    if (!/^\.\/ports\/[A-Za-z0-9_-]+\.js$/.test(m[2])) findings.push(`${HOST_NODE_PORTS} requires ${m[2]}: the factory may require only its key modules, ./ports/<key>.js`);
  }
  const tables = [...text.matchAll(/^const (KEYS|GIVEN) = Object\.freeze\(\{\r?\n([\s\S]*?)^\}\);/gm)];
  if (!tables.some(([, name]) => name === 'KEYS')) findings.push(`${HOST_NODE_PORTS} has no KEYS table`);
  for (const [, table, body] of tables) {
    for (const line of body.split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith('//')) continue;
      const entry = /^ {2}([A-Za-z0-9_]+): (.*)$/.exec(line);
      if (!entry) { findings.push(`${table}: "${line.trim()}" is not one line of <key>: …`); continue; }
      const [, key, made] = entry;
      keys.push(key);
      if (!made.includes(`require('./ports/${key}.js').${key}Port(`)) findings.push(`${table}.${key} does not make its port with require('./ports/${key}.js').${key}Port(…)`);
      if (!fs.existsSync(path.join(pluginRoot, HOST_NODE_DIR, 'ports', `${key}.js`))) findings.push(`${table}.${key} has no module ${HOST_NODE_DIR}/ports/${key}.js`);
    }
  }
  return { keys, findings };
}

// The engine tests allowed by name, while the fold is relaxed, to reach the Node ports through a shared test helper and a
// split binding (a helper recording page ownership through scripts/host/page-ownership-records.js, which takes its ports from
// scripts/host/node/ports.js). It is EMPTY: no engine test reaches the Node ports through a test helper any more, and the cases
// that drive the managed binding store moved beside it under scripts/tests, as did the tests that compose the publication barrier,
// the page ownership records or the withhold-all ports through their scripts/host composition. Shrink-only: a file or helper not listed is reported, an entry whose
// route is gone is reported as stale, and the strict run (MODEL_APPS_FOLD_STRICT=1) ignores the list. An entry is never
// added back: an engine test that needs the store's ports is written under scripts/tests.
const HOST_NODE_FOLD_ALLOWED = Object.freeze([
  // [file, [helpers]]
].map(([file, helpers]) => Object.freeze({
  file,
  helpers: Object.freeze(helpers.map((h) => `scripts/tests/helpers/${h}`)),
  binding: 'scripts/host/page-ownership-records.js',
})));
// The splits recorded beside a plugin tree (its own scripts/tests/fold-moves/), so a fixture tree is read with its own records.
const splitsOf = (root) => fold.readSplits(path.join(root, 'scripts', 'tests', 'fold-moves'));
const movesOf = (root) => fold.readMoves(path.join(root, 'scripts', 'tests', 'fold-moves'));

/**
 * Every route to scripts/host/node/ from a file that may not take one: anything outside scripts/host/, scripts/tests/ and
 * the entry scripts directly under scripts/ — a direct require of an adapter, or a require of a module of the allowed ring
 * from which an adapter is reachable through relative requires. Sorted by file, then line.
 * @returns {{ file: string, line: number, rule: string, message: string }[]}
 */
function checkHostNodeImports(pluginRoot = PLUGIN_ROOT, {
  folding = fold.relaxed(),
  splits = folding ? splitsOf(pluginRoot) : new Map(),
  // The named list belongs to this plugin's tree; a fixture tree passes its own.
  allowed = folding && path.resolve(pluginRoot) === path.resolve(PLUGIN_ROOT) ? HOST_NODE_FOLD_ALLOWED : [],
} = {}) {
  const used = new Set();
  const allowedRoute = (file, route) => {
    const entry = allowed.find((e) => e.file === file);
    if (!entry || !entry.helpers.includes(route[0]) || !route.includes(entry.binding)) return false;
    used.add(`${file} ${route[0]}`);
    return true;
  };
  const isAdapter = (file) => file === HOST_NODE_DIR || file.startsWith(`${HOST_NODE_DIR}/`);
  // An old path left by a module that moved into scripts/host/ is part of the ring, and only while it is nothing but the
  // re-export: the moment it holds code of its own, its require of the host module is reported like any other.
  const inRing = (file) => mayRequireHostNode(file) || isHostAlias(path.join(pluginRoot, file), pluginRoot);
  const parsed = new Map();
  const relativeTargets = (abs) => {
    if (!parsed.has(abs)) {
      parsed.set(abs, scanSource(fs.readFileSync(abs, 'utf8')).requires
        .filter(({ spec }) => spec.startsWith('.'))
        .map(({ spec, line }) => {
          const resolved = resolveRelative(abs, spec);
          return { spec, line, resolved, file: toPosix(path.relative(pluginRoot, resolved || path.resolve(path.dirname(abs), spec))) };
        }));
    }
    return parsed.get(abs);
  };
  // The shortest route from a module to an adapter, or null. Each search is a breadth-first walk with its own visited set:
  // nothing is remembered between searches, because a module met while a cycle was still open would otherwise be cached as
  // reaching nothing and hide every later caller that enters the ring through it.
  const adapterRoute = (start, startAbs) => {
    const from = new Map([[start, null]]);
    const queue = [[start, startAbs]];
    while (queue.length) {
      const [file, abs] = queue.shift();
      if (isAdapter(file)) {
        const route = [];
        for (let at = file; at !== null; at = from.get(at)) route.unshift(at);
        return route;
      }
      if (!abs) continue;
      for (const target of relativeTargets(abs)) {
        if (from.has(target.file)) continue;
        from.set(target.file, file);
        queue.push([target.file, target.resolved]);
      }
    }
    return null;
  };
  const violations = [];
  for (const top of HOST_NODE_SCANNED) {
    for (const abs of listSources(path.join(pluginRoot, top), HOST_NODE_SKIP_DIRS)) {
      const file = toPosix(path.relative(pluginRoot, abs));
      if (inRing(file)) continue;
      for (const { spec, line, resolved, file: target } of relativeTargets(abs)) {
        if (isAdapter(target)) {
          if (mayBindNodePorts(file, target, folding, splits)) continue;
          violations.push({ file, line, rule: 'host-node', message: `requires '${spec}', a Node host adapter; take the port from the host that composes it (only scripts/host/, the entry scripts and tests choose an implementation)` });
          continue;
        }
        // An outside target is checked as a file of its own; only a step into the ring is followed from here.
        if (!inRing(target)) continue;
        const route = adapterRoute(target, resolved);
        if (!route) continue;
        if (allowedRoute(file, route)) continue;
        violations.push({ file, line, rule: 'host-node', message: `requires '${spec}', which reaches a Node host adapter (${route.join(' -> ')}); take the port from the host that composes it (only scripts/host/, the entry scripts and tests choose an implementation)` });
      }
    }
  }
  for (const { file, helpers, binding } of allowed) {
    for (const helper of helpers) {
      if (used.has(`${file} ${helper}`)) continue;
      violations.push({ file, line: 0, rule: 'host-node-stale', message: `the fold's host-node list names ${helper} (through ${binding}) but ${file} no longer reaches the Node ports that way; delete the entry (the list only shrinks)` });
    }
  }
  return violations.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

// ---------------------------------------------------------------------------------------------------------
// The built-in socket

// The constructors that fall back to host/dataverse-auth.js makeRequest — the socket the command line used before the
// Node http adapter (scripts/host/node-transport.js) — when their caller hands them no request function.
const SOCKET_DEFAULTING = new Set(['createAzHttpClient', 'dataverseRequest']);
// The readers that send through dataverseRequest unless their caller hands them a request function as the second argument.
const REQUEST_DEFAULTING = new Set(['readProvisionedLanguages', 'readOrgLanguageCode']);
// An argument token that hands a socket on: the caller's own request function, the Node one, or the deps or options a
// caller passed in whole (whoever made those chose the socket). A member read of one (`deps.timeoutMs`) hands on nothing.
const SOCKET_CARRIERS = new Set(['request', 'nodeTransport', 'transport', 'socket', 'clientDeps', 'deps', 'opts', 'options', 'http']);

/**
 * Where one production source still sends on the built-in socket, as { '<callee>': count }:
 *   - a use of `makeRequest` as a value (a call, a default, `|| makeRequest`), not its definition, an import or an export
 *     (`function makeRequest(`, `{ makeRequest } = require(…)`, `module.exports = { makeRequest }`);
 *   - a call of createAzHttpClient or dataverseRequest — `f(…)`, `x.f(…)`, or `(a || f)(…)` — none of whose argument tokens
 *     carries a socket (SOCKET_CARRIERS), so the constructor takes its default; or one of them assigned as a default
 *     (`request = dataverseRequest`);
 *   - a call of readProvisionedLanguages or readOrgLanguageCode with one argument, so the reader sends through dataverseRequest.
 * Read from tokens, so a name in a comment or a string is not a site.
 * @param {string} src
 */
function builtinSocketSites(src) {
  const tokens = tokenize(src);
  const isPunct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
  const sites = {};
  const add = (callee) => { sites[callee] = (sites[callee] || 0) + 1; };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name') continue;
    const before = tokens[k - 1];
    const after = tokens[k + 1];
    if (before && before.type === 'name' && before.value === 'function') continue;
    if (t.value === 'makeRequest') {
      const shorthand = (isPunct(before, '{') || isPunct(before, ',')) && (isPunct(after, ',') || isPunct(after, '}') || isPunct(after, ':'));
      if (!shorthand) add('makeRequest');
      continue;
    }
    const socketDefaulting = SOCKET_DEFAULTING.has(t.value);
    if (!socketDefaulting && !REQUEST_DEFAULTING.has(t.value)) continue;
    if (socketDefaulting && isPunct(before, '=') && !isPunct(after, '(')) { add(t.value); continue; }
    let open = -1;
    if (isPunct(after, '(')) open = k + 1;
    else if (isPunct(after, ')') && isPunct(tokens[k + 2], '(')) open = k + 2;
    if (open < 0) continue;
    let carries = false;
    let topLevelCommas = 0;
    for (let j = open + 1; j < tokens.length; j++) {
      const a = tokens[j];
      if (isPunct(a, ')') && a.depth === tokens[open].depth) break;
      if (isPunct(a, ',') && a.depth === tokens[open].depth + 1) topLevelCommas++;
      // `deps`, `{ request }`, `deps.request` and `...transport` carry one; `deps.timeoutMs` does not.
      if (a.type === 'name' && SOCKET_CARRIERS.has(a.value) && !isPunct(tokens[j + 1], '.') && !isPunct(tokens[j + 1], '?.')) carries = true;
    }
    if (socketDefaulting ? !carries : topLevelCommas === 0) add(t.value);
  }
  return sites;
}

// ---------------------------------------------------------------------------------------------------------
// Measurements, one per ratchet. Each returns { groups: { <group>: { <key>: number } }, ... }.

// The two modules every host loads to validate and lint an App Spec: the smaller their closure, the less a
// hosted runtime has to carry to run them.
const CLOSURE_WATCH = ['scripts/host/app-spec.js', 'engine/contract/spec-lint.js'];

const SIZE_BUDGET_LINES = 600;
// A file over the budget may grow by this many lines past its baseline before the ratchet fails. A focused
// fix in a large file often carries a guard and the comment that explains it; 25 lines covers that without a
// baseline edit, and cannot accumulate: the baseline only moves down (--lower), never up by itself.
const SIZE_TOLERANCE = 25;
// A new scripts/*.js entry parses its flags and calls a library function. 100 lines holds usage text, flag
// validation and exit codes; more means logic that belongs in scripts/lib (or engine/).
const NEW_ENTRY_LIMIT = 100;

const measures = {
  'import-graph': (root = PLUGIN_ROOT, { folding = fold.relaxed() } = {}) => {
    const nodes = buildGraph(root);
    // While relaxed, a library binding's require of the shared Node factory (mayBindNodePorts) is not followed here: the
    // factory builds every unit's ports, so following it would charge each binding with the I/O of all of them and with
    // cycles through adapters it never calls. The factory's own reach is still measured at the factory, and the binding's own
    // built-ins are compared as a set (measureFoldSets). The strict run follows the edge.
    if (folding) { const splits = splitsOf(root); const moves = movesOf(root); for (const node of nodes.values()) if (mayBindNodePorts(node.key, HOST_NODE_PORTS, true, splits, moves)) node.edges.delete(HOST_NODE_PORTS); }
    const cycles = cycleStats(nodes);
    const hardIo = {};
    for (const key of sourceKeys(nodes)) hardIo[key] = hardIoOf(nodes, key).length;
    const closureSize = {};
    for (const key of CLOSURE_WATCH) if (nodes.has(key)) closureSize[key] = closureOf(nodes, key).size;
    return {
      groups: {
        // The number of groups is deliberately not held: cutting one large tangle into several small ones is
        // progress and raises it. What must not grow is how many modules are tangled, how many requires tie
        // them, and how large the largest tangle is.
        cycles: { modulesInCycles: cycles.modulesInCycles, edgesInCycles: cycles.edgesInCycles, largestCycle: cycles.largestGroup },
        closureSize,
        hardIoKinds: hardIo,
      },
      nodes,
      cycles,
    };
  },
  'ambient-use': (root = PLUGIN_ROOT) => {
    const groups = { async_hooks: {}, process: {}, fs: {} };
    for (const abs of listSources(path.join(root, 'scripts', 'lib'))) {
      const key = toPosix(path.relative(root, abs));
      const facts = scanSource(fs.readFileSync(abs, 'utf8'));
      const bases = new Set(facts.requires.map((r) => builtinBase(r.spec)).filter(Boolean));
      if (facts.processRefs.some((r) => r.member)) groups.process[key] = 1;
      if (bases.has('fs')) groups.fs[key] = 1;
    }
    // An ambient carrier anywhere in the product is one, not only in scripts/lib: every source file (.js, .cjs, .mjs) under
    // scripts/, engine/ and hooks/ outside tests and vendored code that names node:async_hooks in any load form or the
    // AsyncLocalStorage class. process and fs stay scoped to scripts/lib, where their lists were taken.
    for (const abs of ['scripts', 'engine', 'hooks'].flatMap((dir) => listSources(path.join(root, dir)))) {
      const facts = scanSource(fs.readFileSync(abs, 'utf8'));
      if (facts.asyncHooks.length || facts.asyncLocalStorage.length) groups.async_hooks[toPosix(path.relative(root, abs))] = 1;
    }
    return { groups };
  },
  'size-budget': (root = PLUGIN_ROOT) => {
    const files = [
      ...listSources(path.join(root, 'scripts')),
      ...listSources(path.join(root, 'engine'), ENGINE_SKIP_DIRS),
      ...listSources(path.join(root, 'hooks')),
    ];
    const over = {};
    for (const abs of files) {
      const lines = countLines(fs.readFileSync(abs, 'utf8'));
      if (lines > SIZE_BUDGET_LINES) over[toPosix(path.relative(root, abs))] = lines;
    }
    return { groups: { linesOverBudget: over } };
  },
  'entry-scripts': (root = PLUGIN_ROOT) => {
    const lines = {};
    const dir = path.join(root, 'scripts');
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
      lines[`scripts/${name}`] = countLines(fs.readFileSync(path.join(dir, name), 'utf8'));
    }
    return { groups: { entryLines: lines } };
  },
  'skill-coupling': (root = PLUGIN_ROOT) => {
    const entries = fs.readdirSync(path.join(root, 'scripts')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
    const docs = [];
    const walk = (d) => {
      if (!fs.existsSync(d)) return;
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.md')) docs.push(full);
      }
    };
    for (const d of ['skills', 'references', 'agents']) walk(path.join(root, d));
    const coupling = {};
    for (const abs of docs.sort()) {
      const text = fs.readFileSync(abs, 'utf8');
      coupling[toPosix(path.relative(root, abs))] = scriptsNamedIn(text, entries).length;
    }
    return { groups: { scriptsNamed: coupling } };
  },
  'engine-graph': (root = PLUGIN_ROOT) => {
    const groups = { upward: {}, lateral: {}, forbidden: {}, reaches: {}, cycles: {}, unruled: {} };
    const messages = {};
    for (const v of checkEngineGraph(root)) {
      groups[v.group][v.key] = 1;
      messages[`${v.group} ${v.key}`] = v.message;
    }
    return { groups, messages };
  },
  'leaf-aliases': (root = PLUGIN_ROOT, { baseline } = {}) => measureLeafAliases(root, baseline),
  'builtin-socket': (root = PLUGIN_ROOT) => {
    const sites = {};
    for (const abs of [...listSources(path.join(root, 'scripts')), ...listSources(path.join(root, 'hooks'))]) {
      const file = toPosix(path.relative(root, abs));
      for (const [callee, count] of Object.entries(builtinSocketSites(fs.readFileSync(abs, 'utf8')))) sites[`${file} -> ${callee}`] = count;
    }
    return { groups: { sites } };
  },
  'engine-crossings': (root = PLUGIN_ROOT) => measureEngineCrossings(root),
};

/**
 * What still crosses out of the engine from its registered operations: every call an operation makes on a port, counted per
 * call site, and every `legacy` member it declares. The rule is an allow-list, so a new spelling cannot slip past it: in a file
 * of engine/operations the run context and its ports may appear in exactly three forms (scanOperationModule), and every other
 * reference to them is a form failure that no baseline can record:
 *   1. the operation is the object literal `module.exports = { … }`, every property a plain name, and its one `run` is the
 *      method `async run(…) {` or `run(…) {` in it;
 *   2. run's parameter list is ONE object pattern of plain view names (CONTEXT_VIEWS, engine/bindings.js), each at most once,
 *      with no rename, nesting, computed or quoted key, rest element or default other than a literal (and none for `ports`);
 *   3. `ports` is otherwise written only as a direct call `ports.<capability>.<method>(…)`, which counts as one crossing
 *      `<capability>.<method>` per call site, wherever it stands (an arrow or inner function that makes that call included).
 * Everything else fails: `ports` renamed, handed on, returned, assigned, spread, read as `ports.x`, `ports[x]`,
 * `ports.x.y.bind`, called optionally or with `new`; a run written any other way; and the names that reach a context with no
 * name — `arguments`, `this`, `eval`, `with`, `Reflect`, `Function`, `.caller`, `.callee`, `.arguments` — and `module` or
 * `exports` past the one export. A declared legacy member counts once even when it is also called (the call is how the
 * declaration is used). Comments and strings are not code (tokenize), so a header that names a port is not a crossing.
 * A NATIVE operation — one that declares its `views: ['<group>.<member>', …]` (engine/contract/native-views.js) — is handed only those
 * members at run time, so its crossings ARE its declaration: each declared view is one `declared` entry, and a port call that
 * names no declared view, or a declared view no call names, is a form failure; its calls are not counted again as crossings.
 * @returns {{ groups: { crossings: Record<string, number>, declared: Record<string, number> }, forms: string[] }} crossings and
 *   declared views keyed `engine/operations/<file> <capability>.<method>`; forms: one `<file>:<line> <what>` per reference outside
 *   the allow-list
 */
function measureEngineCrossings(root) {
  const crossings = {};
  const declared = {};
  const forms = [];
  const dir = path.join(root, 'engine', 'operations');
  if (!fs.existsSync(dir)) return { groups: { crossings, declared }, forms };
  const files = fs.readdirSync(dir).filter((f) => SOURCE_EXT.test(f)).sort();
  const registered = registeredOperations(dir);
  for (const name of files) {
    const rel = `engine/operations/${name}`;
    const scan = scanOperationModule(fs.readFileSync(path.join(dir, name), 'utf8'), { operation: registered ? registered.has(name) : undefined });
    if (scan.views) {
      for (const view of scan.views) declared[`${rel} ${view}`] = 1;
      for (const key of Object.keys(scan.calls)) {
        if (!scan.views.includes(key)) forms.push(`${rel}:${scan.callLines[key]} calls ports.${key}, a view its \`views\` do not declare`);
      }
      for (const view of scan.views) if (!(view in scan.calls)) forms.push(`${rel}:${scan.viewsLine} declares the view ${view}, which no call names`);
    } else {
      for (const [key, count] of Object.entries(scan.calls)) crossings[`${rel} ${key}`] = count;
    }
    for (const member of scan.legacy) crossings[`${rel} legacy.${member}`] = Math.max(crossings[`${rel} legacy.${member}`] || 0, 1);
    for (const { line, what } of scan.violations) forms.push(`${rel}:${line} ${what}`);
  }
  return { groups: { crossings, declared }, forms };
}

// The files engine/operations/registry.js loads as operations — `require('./spec-lint.js')` — or null when there is no registry
// (a planted tree in the checker's own tests), in which case a file that names `run` at all is taken for an operation. The registry
// takes its list from the generated index.js (helpers/operations-catalog.js) when there is one.
function registeredOperations(dir) {
  const file = path.join(dir, fs.existsSync(path.join(dir, 'index.js')) ? 'index.js' : 'registry.js');
  if (!fs.existsSync(file)) return null;
  return new Set(scanSource(fs.readFileSync(file, 'utf8')).requires.map((r) => r.spec).filter((s) => s.startsWith('./')).map((s) => s.slice(2)));
}

// Names that reach the run context without naming it: `arguments` (and a direct `eval('arguments')`) is the context itself, `this`
// at module level is the export and in a method the operation, `with` turns names into reads of an object, `Reflect` and
// `Function` read or build by computed name. `.caller`, `.callee` and `.arguments` reach a frame's arguments through a function.
const CONTEXT_NAMES = new Set(['arguments', 'this', 'eval', 'with', 'Reflect', 'Function']);
const CONTEXT_MEMBERS = new Set(['arguments', 'caller', 'callee']);
// A default in run's pattern is one literal token: anything longer is an expression that runs inside the parameter list.
const LITERAL_DEFAULTS = new Set(['true', 'false', 'null', 'undefined']);

/**
 * The allow-list of measureEngineCrossings for one file of engine/operations.
 * @param {string} src
 * @param {{ operation?: boolean }} [options] operation: whether the file must define an operation's run; undefined: when it names `run`
 * @returns {{ calls: Record<string, number>, callLines: Record<string, number>, legacy: string[], views: string[] | null,
 *   viewsLine: number | null, params: string[] | null, violations: { line: number, what: string }[] }} views: a native
 *   operation's declared `views`, else null
 */
function scanOperationModule(src, { operation } = {}) {
  const { CONTEXT_VIEWS } = require(path.join(PLUGIN_ROOT, 'engine', 'bindings.js'));
  const tokens = tokenize(src);
  const is = (k, value) => !!tokens[k] && tokens[k].type === 'punct' && tokens[k].value === value;
  const isName = (k, value) => !!tokens[k] && tokens[k].type === 'name' && (value === undefined || tokens[k].value === value);
  const member = (k) => is(k - 1, '.') || is(k - 1, '?.');
  const calls = {};
  const callLines = {};
  const legacy = [];
  let views = null;
  let viewsLine = null;
  const violations = [];
  const fail = (k, what) => violations.push({ line: (tokens[k] || tokens[tokens.length - 1] || { line: 1 }).line, what });
  const allowed = new Set(); // token indexes of `run` and `ports` that one of the forms accounts for

  // Form 1: the export, and the run in it.
  const exportAt = tokens.findIndex((t, k) => isName(k, 'module') && !member(k) && is(k + 1, '.') && isName(k + 2, 'exports') && is(k + 3, '=') && is(k + 4, '{'));
  let runs = [];
  if (exportAt !== -1) {
    allowed.add(exportAt).add(exportAt + 2);
    const open = exportAt + 4;
    const level = tokens[open].depth + 1;
    let close = open + 1;
    while (close < tokens.length && !(is(close, '}') && tokens[close].depth === tokens[open].depth)) close++;
    for (let k = open + 1; k < close; k++) {
      if (tokens[k].depth !== level || !(k === open + 1 || is(k - 1, ','))) continue;
      if (is(k, '}')) continue; // a trailing comma
      // A property starts with its plain name: `id:`, `VALIDATION_PROFILES,`, `run(`, `async run(`. A quoted, computed or spread
      // key, a generator or an accessor could define `run` (or replace it) under a spelling this scan cannot read.
      const key = isName(k, 'async') && isName(k + 1) && is(k + 2, '(') ? k + 1 : k;
      const plain = isName(key) && (is(key + 1, ':') || is(key + 1, ',') || is(key + 1, '}') || is(key + 1, '(')) && !(key === k && ['get', 'set'].includes(tokens[k].value) && isName(k + 1));
      if (!plain) { fail(k, 'a property of the operation not written as a plain name (a quoted, computed or spread key, an accessor or a generator)'); continue; }
      if (tokens[key].value === 'run') {
        if (is(key + 1, '(')) runs.push(key);
        else fail(key, '`run` is not written as the method `async run({ … }) {`');
      }
    }
  }
  if (operation === undefined) operation = tokens.some((t, k) => isName(k, 'run'));
  if (operation && exportAt === -1) fail(0, 'the operation is not the object literal `module.exports = { … }`');
  if (operation && exportAt !== -1 && runs.length !== 1) fail(exportAt, `the operation defines run ${runs.length} times; it must define the method \`async run({ … }) {\` once`);
  if (!operation) runs = [];

  // Form 2: run's parameter list.
  let params = null;
  for (const run of runs.slice(0, 1)) {
    allowed.add(run);
    const p = run + 1;
    const seen = [];
    let k = p + 1;
    let ok = is(k, '{');
    for (k += 1; ok && !is(k, '}'); ) {
      const view = tokens[k];
      if (!isName(k) || !CONTEXT_VIEWS.includes(view.value) || seen.includes(view.value)) { ok = false; break; }
      seen.push(view.value);
      if (view.value === 'ports') allowed.add(k);
      k++;
      if (is(k, '=')) {
        const literal = tokens[k + 1];
        if (view.value === 'ports' || !literal || !(literal.type === 'number' || literal.type === 'string' || (literal.type === 'name' && LITERAL_DEFAULTS.has(literal.value)))) { ok = false; break; }
        k += 2;
      }
      if (is(k, ',')) k++;
      else if (!is(k, '}')) ok = false;
    }
    if (ok && is(k + 1, ')') && is(k + 2, '{')) params = seen;
    else fail(run, 'run does not take its context as `({ input, ports, … })`: one pattern of plain view names, no rename, nesting, rest or computed default');
  }

  // Form 3: every other `ports`, and the names that reach the context unnamed.
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name' || allowed.has(k)) continue;
    if (member(k)) {
      if (CONTEXT_MEMBERS.has(t.value)) fail(k, `reads \`.${t.value}\`, which reaches a call's arguments`);
      else if (t.value === 'ports' || t.value === 'run') fail(k, `reads a member named \`${t.value}\``);
      continue;
    }
    if (CONTEXT_NAMES.has(t.value)) { fail(k, `names \`${t.value}\`, which reaches the run context without naming it`); continue; }
    if (t.value === 'module' || t.value === 'exports') { fail(k, `names \`${t.value}\` past the one \`module.exports = { … }\``); continue; }
    if (t.value === 'run') { fail(k, '`run` used other than as the operation\'s method'); continue; }
    // `legacy: ['planBuild', ...]` — the members an operation declares it may read from the legacy port.
    if (t.value === 'legacy' && is(k + 1, ':') && is(k + 2, '[')) {
      for (let j = k + 3; j < tokens.length && !is(j, ']'); j++) if (tokens[j].type === 'string') legacy.push(tokens[j].value);
      continue;
    }
    // `views: ['session.read', ...]` — the views a native operation declares (engine/contract/native-views.js).
    if (t.value === 'views' && is(k + 1, ':') && is(k + 2, '[')) {
      views = views || [];
      viewsLine = t.line;
      for (let j = k + 3; j < tokens.length && !is(j, ']'); j++) if (tokens[j].type === 'string') views.push(tokens[j].value);
      continue;
    }
    if (t.value !== 'ports') continue;
    const direct = !isName(k - 1, 'new') && is(k + 1, '.') && isName(k + 2) && is(k + 3, '.') && isName(k + 4) && is(k + 5, '(');
    if (!params || !params.includes('ports')) fail(k, '`ports` is not the one run destructures');
    else if (!direct) fail(k, '`ports` used other than as the direct call `ports.<capability>.<method>(…)`');
    else {
      const key = `${tokens[k + 2].value}.${tokens[k + 4].value}`;
      calls[key] = (calls[key] || 0) + 1;
      if (!(key in callLines)) callLines[key] = t.line;
    }
  }
  return { calls, callLines, legacy, views, viewsLine, params, violations };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The entry scripts a document names: `scripts/build-model-app.js`, or `build-model-app.js` on its own.
 * `host/genpage-base.js` is a library module, not the entry of the same name, so a name glued to a preceding
 * path segment counts only when that segment is `scripts/`.
 */
function scriptsNamedIn(text, entryNames) {
  const found = [];
  for (const name of entryNames) {
    const re = new RegExp(String.raw`(?:scripts/|(?<![\w/.-]))${escapeRe(name)}\.js(?![\w-])`);
    if (re.test(text)) found.push(name);
  }
  return found;
}

// How each ratchet treats a key with no baseline (a new module, file or document), and its tolerance.
const RATCHETS = {
  'import-graph': {
    tolerance: 0,
    // A new module is not held to anything until --lower records it; a module that existed is.
    newKey: () => null,
    what: {
      cycles: 'require cycles (Tarjan components of two or more modules, or a module that requires itself)',
      closureSize: 'modules in the transitive require closure',
      hardIoKinds: 'hard I/O built-ins (fs, child_process, os, http, https, net, vm, zlib, async_hooks) reached through requires',
    },
    // Name the route, so the author sees which require to cut rather than only a number.
    explain: (group, key, measured) => {
      if (group !== 'hardIoKinds' || !measured.nodes) return '';
      const routes = hardIoOf(measured.nodes, key).map((b) => `${b} via ${pathToBuiltin(measured.nodes, key, b).join(' -> ')}`);
      return routes.length ? ` Reached: ${routes.join('; ')}.` : '';
    },
    fix: {
      cycles: 'break the cycle: move what both modules need into a third module that neither requires back, or pass it as a parameter',
      closureSize: 'require a narrower module, or move the pure part of the dependency into a module of its own',
      hardIoKinds: 'keep the I/O out of this module: take the result (or a function that does the I/O) as a parameter from the caller',
    },
  },
  'ambient-use': {
    tolerance: 0,
    // Every value is 1 (the file has the fact), so a fact a file cut into parts (fold-switch.js FOLD_SPLITS) had is carried into
    // each part that still has it: see splitCarried.
    presence: true,
    newKey: (group) => (group === 'async_hooks' ? 'a product module that loads node:async_hooks or names AsyncLocalStorage'
      : `a library module that uses ${group === 'process' ? '`process.*`' : `node:${group}`} directly`),
    what: { async_hooks: 'loads node:async_hooks (require, import, import(), process.getBuiltinModule) or names AsyncLocalStorage', process: 'reads `process.*`', fs: 'requires node:fs directly' },
    fix: {
      async_hooks: 'pass the context explicitly instead of through AsyncLocalStorage',
      process: 'read process.* in the entry script and pass the value in',
      fs: 'take the file read or write as a parameter (a port) from the caller, or put the I/O in the entry script',
    },
  },
  'size-budget': {
    tolerance: SIZE_TOLERANCE,
    newKey: () => `a file over the ${SIZE_BUDGET_LINES}-line budget that was not over it before`,
    what: { linesOverBudget: `lines (budget ${SIZE_BUDGET_LINES}, an existing file may grow ${SIZE_TOLERANCE} past its baseline)` },
    fix: { linesOverBudget: 'move a cohesive part into a module of its own (one responsibility per module)' },
  },
  'entry-scripts': {
    tolerance: 0,
    newKey: (group, value) => (value > NEW_ENTRY_LIMIT ? `a new entry script over ${NEW_ENTRY_LIMIT} lines` : null),
    what: { entryLines: 'lines in a scripts/*.js entry script' },
    fix: { entryLines: 'move the logic into scripts/lib (or engine/) and keep the entry to parsing flags, calling one function and printing its result' },
  },
  'skill-coupling': {
    tolerance: 0,
    newKey: (group, value) => (value > 0 ? 'a new skill, reference or agent document that names scripts/*.js entry scripts' : null),
    what: { scriptsNamed: 'distinct scripts/*.js entry scripts named' },
    fix: { scriptsNamed: 'point the document at the operation it needs through an existing step, or name fewer entry scripts; every name is a coupling a hosted runtime must reproduce' },
  },
  'engine-graph': {
    tolerance: 0,
    // Every entry is a violation of the folder graph. The baseline holds the ones that existed when the check
    // arrived, so they can only go; a new one is never recorded by --lower.
    newKey: (group) => `a new ${group === 'cycles' ? 'require inside a require cycle between engine modules' : group === 'unruled' ? 'engine folder or root file with no rule' : group === 'reaches' ? 'reach past what the folder may require' : `${group} require`} in the engine folder graph`,
    what: {
      upward: 'requires to a higher tier', lateral: 'requires between two folders of one tier', forbidden: 'requires a folder rule does not allow',
      reaches: 'modules that reach, through a chain, what their folder may not require', cycles: 'requires inside require cycles between engine modules', unruled: 'folders or root files with no rule',
    },
    explain: (group, key, measured) => (measured.messages && measured.messages[`${group} ${key}`] ? ` ${measured.messages[`${group} ${key}`]}` : ''),
    fix: {
      upward: 'require down only, or move the module to the tier its requires put it in',
      lateral: 'move what both folders need down a tier, or enumerate the one require in ENGINE_SAME_TIER_ALLOWED with the reason',
      forbidden: 'keep to the folder\'s written rule in ENGINE_GRAPH_RULES, or change the rule in a reviewed edit that says why',
      reaches: 'cut the require in the chain that breaks the rule; a recorded edge must not gain importers',
      cycles: 'move what the modules share into a lower module that neither requires back',
      unruled: 'add the folder or root file to ENGINE_GRAPH_RULES with what it may require and why',
    },
  },
  'leaf-aliases': {
    tolerance: 0,
    // Every value is 1 (present), so a use the file cut into parts had is carried into each part that still makes it: see splitCarried.
    presence: true,
    // Every new entry is worse: an alias or wrapper is recorded by the move that leaves it, and a new use of an old
    // path is a caller that should require the engine module instead.
    newKey: (group) => ({
      aliases: 'a new leaf alias: an alias is left only by a move, which records it with the module that moved',
      wrappers: 'a wrapper named in the baseline that its groups do not record yet',
      impure: 'a leaf alias that is more than the re-export',
      uses: 'a new use of the old path of a moved module',
    }[group] || `a new ${group} entry`),
    what: { aliases: 'leaf aliases', wrappers: 'named wrappers', impure: 'aliases that are more than the re-export', uses: 'uses of an old path' },
    explain: (group, key, measured) => (measured.messages && measured.messages[`${group} ${key}`] ? ` ${measured.messages[`${group} ${key}`]}` : ''),
    fix: {
      aliases: 'require the engine module where the alias would have been used; if the move needs the old path (a PCF copy pair, a script path a skill names, a computed require), add the alias with the move',
      wrappers: 'add the wrapper to groups.wrappers in the same hand edit that names it',
      impure: 'keep an alias to the re-export and a comment saying why it remains; new code goes in the engine module',
      uses: 'require the engine module the alias re-exports, by its engine path, instead of the old path',
    },
    // What the groups cannot hold: an alias with no importer left, and the declarations (file -> reason) the baseline
    // makes about wrappers and kept aliases.
    judge: (measured) => {
      const worse = [];
      const stale = [];
      for (const rel of measured.orphans) worse.push(`${rel} has no importer left: delete it with its baseline entries, or name it in "keep" with the reason something still needs the path (a PCF byte-copy pair, a script path a skill tells the maker to run).`);
      for (const [field, entries] of [['keep', measured.keep], ['wrappers', measured.wrappers]]) {
        for (const [rel, reason] of Object.entries(entries)) if (typeof reason !== 'string' || !reason.trim()) worse.push(`${field} › ${rel}: no reason; say why the path remains.`);
      }
      for (const rel of measured.staleKeep) stale.push(`keep › ${rel}: no longer needed (it is gone, or has importers again)`);
      for (const rel of measured.staleWrappers) stale.push(`wrappers › ${rel}: gone, or no longer requires the engine`);
      return { worse, stale };
    },
    prune: (baseline, measured) => {
      const out = { ...baseline };
      if (baseline.keep) out.keep = Object.fromEntries(Object.entries(baseline.keep).filter(([rel]) => !measured.staleKeep.includes(rel)));
      if (baseline.wrappers) out.wrappers = Object.fromEntries(Object.entries(baseline.wrappers).filter(([rel]) => !measured.staleWrappers.includes(rel)));
      return out;
    },
  },
  'builtin-socket': {
    tolerance: 0,
    // Every entry is a place that still sends on the built-in socket (host/dataverse-auth.js makeRequest) instead of the
    // Node http adapter. The baseline holds the ones left when the command line moved, so they can only go.
    newKey: () => 'a new place that constructs a client on the built-in socket',
    what: { sites: 'uses of the built-in socket (makeRequest, or a client constructor called without a request function)' },
    fix: { sites: 'hand the constructor the Node socket from the entry script (`nodeTransport(env)` from scripts/host/node-transport.js), or take a client or request function from the caller' },
    // Each recorded site says why it remains (`why`: key -> reason), and a reason whose site is gone goes with it.
    judge: (measured, baseline) => {
      const why = baseline.why || {};
      const worse = [];
      const stale = [];
      for (const key of Object.keys(measured.groups.sites)) {
        if (key in ((baseline.groups || {}).sites || {}) && !(typeof why[key] === 'string' && why[key].trim())) worse.push(`why › ${key}: no reason; say why this site still uses the built-in socket.`);
      }
      for (const key of Object.keys(why)) if (!(key in measured.groups.sites)) stale.push(`why › ${key}: the site is gone`);
      return { worse, stale };
    },
    prune: (baseline, measured) => ({ ...baseline, why: Object.fromEntries(Object.entries(baseline.why || {}).filter(([key]) => key in measured.groups.sites)) }),
  },
  'engine-crossings': {
    tolerance: 0,
    // Shrink-only, per operation: a crossing or a declared view is recorded by hand with the reason it stays, and only goes.
    // --lower never adds one. A native operation's views are its crossings (measureEngineCrossings), so its list is held here too.
    newKey: (group) => (group === 'declared'
      ? 'a new view a native operation declares: what it can reach across the engine\'s ports grew'
      : 'a new call out of the engine from an operation: a port method it calls, a port it hands on, or a legacy member it declares'),
    what: { crossings: 'calls out of the engine from an operation', declared: 'views a native operation declares' },
    fix: {
      crossings: 'do the work in the engine (engine/features or engine/contract) and give the operation what it needs as an engine service or an input; if it must cross, add it to groups.crossings and say why in "why", in a reviewed hand edit',
      declared: 'do the work with the views the operation already declares; if it must reach more, add the view to its `views` (engine/contract/native-views.js names what there is), record it in groups.declared and say why in "why", in a reviewed hand edit',
    },
    // Every crossing and declared view the baseline holds says why it still crosses; a reason for one that is gone is removed.
    judge: (measured, baseline) => {
      const why = (baseline && baseline.why) || {};
      const worse = [];
      const stale = [];
      const measuredKeys = (group) => Object.keys(measured.groups[group] || {});
      for (const group of ['crossings', 'declared']) {
        for (const key of measuredKeys(group)) {
          if (key in ((baseline.groups || {})[group] || {}) && (typeof why[key] !== 'string' || !why[key].trim())) worse.push(`why › ${key}: no reason; say why this call still leaves the engine.`);
        }
      }
      const live = new Set([...measuredKeys('crossings'), ...measuredKeys('declared')]);
      for (const key of Object.keys(why)) if (!live.has(key)) stale.push(`why › ${key}: the crossing is gone`);
      // A reference outside the allow-list is not a crossing a reason can keep: the baseline has no place for it.
      for (const form of measured.forms || []) worse.push(`form › ${form}. Write it as one of the allowed forms (measureEngineCrossings); no baseline entry can record it.`);
      return { worse, stale };
    },
    prune: (baseline, measured) => ({ ...baseline, why: Object.fromEntries(Object.entries(baseline.why || {}).filter(([key]) => key in measured.groups.crossings || key in measured.groups.declared)) }),
  },
};

// --- the fold's set ratchets (helpers/fold-switch.js) ---------------------------------------------------------------------
// While the fold is relaxed, an improvement may pass unrecorded, so a count could hide a swap: one built-in, cycle or ambient
// read removed and a different one added keeps the number. These sets are compared instead: after the recorded moves are applied,
// each set of today must be a subset of the one recorded at the last integration (fold-moves/baseline/sets.json, written by
// --lower, i.e. by move-module.js --integrate). A file not in the record (a new library file) may bring none; a recorded split's
// products share their source's budget, and nobody else does.
const FOLD_SETS = path.join(__dirname, '..', 'fold-moves', 'baseline', 'sets.json');
// Every product file: the entry scripts (scripts/*.js), the host (scripts/host/**), the library, the engine (not its tests) and the
// hooks. A new file anywhere in them with a Node built-in, or a swap of one hard-I/O kind for another, is worse while relaxed.
// (The vendored bundles are not product code anyone edits: buildGraph skips them.)
const inFoldScope = (key) => /^scripts\/[^/]+\.(?:c?js|mjs)$/.test(key) || key.startsWith('scripts/host/') || key.startsWith('scripts/lib/') || key.startsWith('hooks/') || (key.startsWith('engine/') && !key.startsWith('engine/tests/'));

/** The sets the fold compares: direct and reached Node built-ins per product module, edges inside cycles, ambient uses. */
function measureFoldSets(root = PLUGIN_ROOT, { folding = fold.relaxed() } = {}) {
  const nodes = buildGraph(root, { hooks: true });
  if (folding) { const splits = splitsOf(root); const moves = movesOf(root); for (const node of nodes.values()) if (mayBindNodePorts(node.key, HOST_NODE_PORTS, true, splits, moves)) node.edges.delete(HOST_NODE_PORTS); }
  const builtins = {};
  const hardIo = {};
  for (const key of sourceKeys(nodes).filter(inFoldScope)) {
    const own = [...nodes.get(key).builtins].sort();
    const reached = hardIoOf(nodes, key);
    if (own.length) builtins[key] = own;
    if (reached.length) hardIo[key] = reached;
  }
  const cycleEdges = [];
  for (const scc of cycleStats(nodes).groups) {
    const members = new Set(scc);
    for (const m of scc) for (const e of nodes.get(m).edges) if (members.has(e)) cycleEdges.push(`${m} -> ${e}`);
  }
  const ambient = {};
  for (const abs of listSources(path.join(root, 'scripts', 'lib'))) {
    const key = toPosix(path.relative(root, abs));
    const facts = scanSource(fs.readFileSync(abs, 'utf8'));
    const uses = new Set(facts.processRefs.filter((r) => r.member).map((r) => `process.${r.member}`));
    for (const r of facts.requires) if (['async_hooks', 'fs'].includes(builtinBase(r.spec))) uses.add(`node:${builtinBase(r.spec)}`);
    if (uses.size) ambient[key] = [...uses].sort();
  }
  return { builtins, hardIo, cycleEdges: cycleEdges.sort(), ambient };
}

/** What today's sets hold that the record does not, after the recorded moves and splits are applied. */
function foldSetFindings(measured, recorded, { splits = fold.readSplits() } = {}) {
  const base = fold.renameDeep(recorded);
  const owner = (file) => splits.get(file) || file;
  const findings = [];
  for (const [group, what] of [['builtins', 'requires Node built-in'], ['hardIo', 'reaches Node built-in'], ['ambient', 'uses']]) {
    // A split's source and products pool one budget: the union of what any of them had.
    const budget = new Map();
    for (const [file, list] of Object.entries(base[group] || {})) {
      const set = budget.get(owner(file)) || new Set();
      for (const item of list) set.add(item);
      budget.set(owner(file), set);
    }
    for (const [file, list] of Object.entries(measured[group])) {
      const allowed = budget.get(owner(file)) || new Set();
      for (const item of list) if (!allowed.has(item)) findings.push(`${group} › ${file} ${what} ${item}, which the last integration did not record for it${owner(file) !== file ? ` (or for the split of ${owner(file)})` : ''}`);
    }
  }
  const edge = (e) => e.split(' -> ').map(owner).join(' -> ');
  const known = new Set((base.cycleEdges || []).map(edge));
  for (const e of measured.cycleEdges) if (!known.has(edge(e))) findings.push(`cycles › ${e}: a require inside a cycle the last integration did not record`);
  return findings;
}

function readFoldSets(file = FOLD_SETS) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function writeFoldSets(root = PLUGIN_ROOT, file = FOLD_SETS) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(measureFoldSets(root, { folding: true }), null, 2)}\n`);
  return file;
}
function baselinePath(name, baselineDir = BASELINE_DIR) {
  return path.join(baselineDir, `${name}.json`);
}

// While the fold is relaxed, the committed baselines are read through the moves recorded during the fold (helpers/fold-switch.js),
// so a moved module keeps its numbers under its new path. The strict run reads them exactly as committed: --integrate has
// written the moves into them, and a baseline it did not write fails there. A fixture baseline folder is read as it is.
function readBaseline(name, baselineDir = BASELINE_DIR, { env = process.env } = {}) {
  // (A caller that is not relaxed passes the strict variable in `env`, so the baseline is read as committed: ratchetFailure.)
  const baseline = JSON.parse(fs.readFileSync(baselinePath(name, baselineDir), 'utf8'));
  return baselineDir === BASELINE_DIR ? fold.baselineOf(baseline, env) : baseline;
}

/**
 * Compares a measurement with its baseline.
 * @returns {{ worse: string[], stale: string[] }} worse: the code got worse; stale: the code got better and
 * the baseline must be lowered.
 */
// While the fold is relaxed (fold-switch.js), a module cut into parts in a folder of its own (FOLD_SPLITS: host/sdk-build.js into
// lib/build-writer/) is no move: its old file stays as the facade, so no recorded move renames its keys, and each fact it had now
// shows under the part that holds the code, e.g.
//   leaf-aliases  uses › scripts/host/app-components.js <- engine/build/writer/app-header.js :: appComponentsFor
//   was           uses › scripts/host/app-components.js <- scripts/host/sdk-build.js :: appComponentsFor
// Only for a presence ratchet (every value 1, `presence`): such a new key is carried when the same key naming the file the part was
// cut from is in the baseline. A count ratchet (size-budget, …) gets no such pass, because a count can grow when it is spread over
// parts. The integrator's strict run (MODEL_APPS_FOLD_STRICT=1) compares exactly and records the parts' keys.
const PLUGIN_PATH = /scripts\/[\w./-]+\.js/g;
function splitCarried(spec, base, key, value, relaxed) {
  if (!relaxed || !spec.presence) return false;
  let cut = false;
  const was = key.replace(PLUGIN_PATH, (rel) => { const origin = fold.foldSplitOrigin(rel); if (origin) cut = true; return origin || rel; });
  return cut && was in base && value <= base[was];
}

function compare(name, measured, baseline, { relaxed = false } = {}) {
  const spec = RATCHETS[name];
  const worse = [];
  const stale = [];
  for (const [group, values] of Object.entries(measured.groups)) {
    const base = (baseline.groups || {})[group] || {};
    const what = spec.what[group] || group;
    const fix = spec.fix[group] || '';
    for (const [key, value] of Object.entries(values)) {
      if (!(key in base) && splitCarried(spec, base, key, value, relaxed)) {
        stale.push(`${group} › ${key}: ${value} (carried by a split)`);
        continue;
      }
      if (!(key in base)) {
        const reason = spec.newKey(group, value);
        const detail = reason && spec.explain ? spec.explain(group, key, measured) : '';
        if (reason) worse.push(`${group} › ${key}: ${value} — ${reason}.${detail} ${fix}. If this is intended, add "${key}": ${value} to scripts/tests/architecture-baselines/${name}.json by hand, so the reviewer sees it.`);
        else stale.push(`${group} › ${key}: ${value} (not in the baseline yet)`);
        continue;
      }
      if (value > base[key] + spec.tolerance) {
        const detail = spec.explain ? spec.explain(group, key, measured) : '';
        worse.push(`${group} › ${key}: ${base[key]} -> ${value} (+${value - base[key]}) ${what}.${detail} ${fix}.`);
      } else if (value < base[key] - spec.tolerance) {
        stale.push(`${group} › ${key}: ${base[key]} -> ${value}`);
      }
    }
    for (const key of Object.keys(base)) if (!(key in values)) stale.push(`${group} › ${key}: gone (was ${base[key]})`);
  }
  if (spec.judge) {
    const judged = spec.judge(measured, baseline);
    worse.push(...judged.worse);
    stale.push(...judged.stale);
  }
  return { worse, stale };
}

/** One message for a test failure, or null when the measurement matches the baseline. */
// The ratchets whose counts the fold's sets back (measureFoldSets): while relaxed, a swap inside an equal count is worse.
const SET_BACKED = { 'import-graph': ['builtins', 'hardIo', 'cycles'], 'ambient-use': ['ambient'] };

function ratchetFailure(name, { root = PLUGIN_ROOT, baselineDir = BASELINE_DIR, relaxed = false, foldSets = FOLD_SETS } = {}) {
  // Not relaxed means the committed baseline, whatever the environment says: no recorded move is applied to it.
  const baseline = readBaseline(name, baselineDir, { env: relaxed ? process.env : { ...process.env, [fold.STRICT_ENV]: '1' } });
  const { worse, stale: better } = compare(name, measures[name](root, { baseline, folding: relaxed }), baseline, { relaxed });
  if (relaxed && SET_BACKED[name]) {
    const recorded = readFoldSets(foldSets);
    if (!recorded) worse.push(`no fold set record at ${path.relative(PLUGIN_ROOT, foldSets)}: run \`node scripts/tests/helpers/move-module.js --integrate\` (or \`${LOWER_COMMAND}\`) to write it`);
    else worse.push(...foldSetFindings(measureFoldSets(root, { folding: relaxed }), recorded).filter((f) => SET_BACKED[name].includes(f.slice(0, f.indexOf(' ')))));
  }
  // `relaxed` (the fold switch, helpers/fold-switch.js): an improvement passes unrecorded, the integrator lowers once per merge.
  // Worse always fails.
  const stale = relaxed ? [] : better;
  if (!worse.length && !stale.length) return null;
  const lines = [];
  if (worse.length) {
    lines.push(`The ${name} ratchet got worse (scripts/tests/architecture-baselines/${name}.json):`, ...worse.map((w) => `  - ${w}`));
    lines.push('Do not raise the baseline to make this pass unless the reviewer agrees the growth is needed; say why in the PR.');
  }
  if (stale.length) {
    lines.push(`The ${name} ratchet improved, and its baseline must follow so the gain is kept:`, ...stale.map((s) => `  - ${s}`));
    lines.push(`Run \`${LOWER_COMMAND}\` from plugins/model-apps and commit the baseline it writes.`);
  }
  return lines.join('\n');
}

/**
 * Writes every lower number into the baselines. Never raises a number and never adds a key a ratchet
 * refuses (a new key that `newKey` names as worse); those stay a hand edit.
 * @returns {string[]} what changed, and what it refused
 */
function lowerBaselines({ root = PLUGIN_ROOT, baselineDir = BASELINE_DIR } = {}) {
  const report = [];
  for (const name of Object.keys(RATCHETS)) {
    const spec = RATCHETS[name];
    const baseline = readBaseline(name, baselineDir);
    const measured = measures[name](root, { baseline });
    const groups = {};
    for (const [group, values] of Object.entries(measured.groups)) {
      const base = (baseline.groups || {})[group] || {};
      const next = {};
      for (const key of Object.keys({ ...base, ...values }).sort()) {
        const value = values[key];
        if (value === undefined) { report.push(`${name}: ${group} › ${key} removed (gone)`); continue; }
        if (!(key in base)) {
          if (spec.newKey(group, value)) { report.push(`${name}: ${group} › ${key} NOT added (${value}): a new entry that is over the rule is a hand edit`); continue; }
          next[key] = value;
          report.push(`${name}: ${group} › ${key} recorded at ${value}`);
          continue;
        }
        if (value < base[key] - spec.tolerance || (spec.tolerance === 0 && value < base[key])) {
          next[key] = value;
          report.push(`${name}: ${group} › ${key} lowered ${base[key]} -> ${value}`);
        } else {
          next[key] = base[key];
          if (value > base[key] + spec.tolerance) report.push(`${name}: ${group} › ${key} NOT raised (${base[key]} -> ${value}): raising is a hand edit`);
        }
      }
      groups[group] = next;
    }
    const kept = spec.prune ? spec.prune(baseline, measured) : baseline;
    for (const field of Object.keys(baseline)) {
      if (field === 'groups' || !baseline[field] || typeof baseline[field] !== 'object') continue;
      for (const key of Object.keys(baseline[field])) if (!(key in (kept[field] || {}))) report.push(`${name}: ${field} › ${key} removed (no longer needed)`);
    }
    fs.writeFileSync(baselinePath(name, baselineDir), `${JSON.stringify({ ...kept, groups }, null, 2)}\n`);
  }
  return report;
}

// ---------------------------------------------------------------------------------------------------------
// The build route's lazy entry edges
//
// The engine build host (scripts/host/engine-build-host.js) and the two modules its `make` composes (the build root and its
// production parts) are loaded from exactly three places: the build command's host selection names the engine host only in the
// `engine` callback it hands buildHostOf, and the host requires the parts and the root only inside `make`, once it has checked
// its arity and read the environment. Loading the command or the host identity therefore loads none of the root's modules, and a
// lock that walks the command without its apply cuts the one selection edge (BUILD_ROUTE_SELECTION) and nothing else. Every production source
// (scripts, engine and hooks, .js/.cjs/.mjs, only tests and node_modules left out) is read with the tokenizer, before edges are
// merged: an extra occurrence (even on the same line), another importer, a `module.require`, an equivalent spelling of the
// specifier or a require hoisted out of its callback or method is reported.
//
// A load these sites cannot name is refused too, so these edges stay the only ones: a production string naming a target's file
// outside its site, `require` kept as a value (an alias), `require.resolve` / `require.cache` / any other member but `main`,
// `createRequire` and the loader's internals (also as a computed member, or from getBuiltinModule('module')), a `.require` of any
// module but the file's own, `eval` and the Function constructor over text that could load, and an `import()` of anything but a plain
// literal. The host is chosen from the invocation alone: no production source names a build-route variable, buildHostOf reads
// nothing but its input and its two hosts, and isEngineApply is exactly its two-field test. Nor does the build command choose for it:
// runBuildCommand only destructures its input before the selection, the input main builds carries no host, and no production source
// names the old route's host (test code once the old route was removed, and since deleted with its test seam). No production source loads test code (only the suite runner, scripts/run-tests.js, loads
// its guard into the test processes it starts). A reading cannot follow every computed path; helpers/engine-edges.js is the run-time
// counterpart that witnesses each load of a target, however it was made.
const BUILD_ROUTE_SCANNED = ['scripts', 'engine', 'hooks'];
const BUILD_ROUTE_SKIP_DIRS = new Set(['tests', 'node_modules']);
const ENGINE_HOST = 'scripts/host/engine-build-host.js';
const BUILD_ROUTE_SELECTION = Object.freeze({ importer: 'scripts/build-model-app.js', target: ENGINE_HOST });
const BUILD_ROUTE_SITES = Object.freeze([
  Object.freeze({ site: 'selection', ...BUILD_ROUTE_SELECTION, spec: './host/engine-build-host.js' }),
  Object.freeze({ site: 'parts', importer: ENGINE_HOST, target: 'scripts/host/engine-build-parts.js', spec: './engine-build-parts.js' }),
  Object.freeze({ site: 'root', importer: ENGINE_HOST, target: 'scripts/host/build-root.js', spec: './build-root.js' }),
  // The Node engine host's apply (scripts/host/build-apply-node.js): app.build is an apply without a push preview, the one input
  // buildHostOf answers with the engine host, so its make is the engine host's, loaded at the first make. Today's route never loads
  // this file: only the Node engine host's forwarders do, when an app.build operation calls a member.
  Object.freeze({ site: 'node-apply', importer: 'scripts/host/build-apply-node.js', target: ENGINE_HOST, spec: './engine-build-host.js' }),
]);

const isTok = (tok, type, value) => !!tok && tok.type === type && tok.value === value;
// The index of the bracket that closes the one opened at tokens[open]: the first closer at the opener's depth.
function closerOf(tokens, open) {
  for (let k = open + 1; k < tokens.length; k++) if (tokens[k].type === 'punct' && tokens[k].depth === tokens[open].depth && ')]}'.includes(tokens[k].value)) return k;
  return tokens.length;
}
// The index of the nearest bracket before tokens[k] that encloses it.
function openerOf(tokens, k) {
  for (let j = k - 1; j >= 0; j--) if (tokens[j].type === 'punct' && '([{'.includes(tokens[j].value) && tokens[j].depth === tokens[k].depth - 1) return j;
  return -1;
}
// Whether the tokens from `at` spell `words` exactly (each a name, a number or a punctuator, the string literal given as {string}).
function spells(tokens, at, words) {
  return at >= 0 && words.every((w, i) => {
    const tok = tokens[at + i];
    if (w && typeof w === 'object') return isTok(tok, 'string', w.string);
    return !!tok && (tok.type === 'name' || tok.type === 'number' || tok.type === 'punct') && tok.value === w;
  });
}

// The selection site, as build-model-app.js writes it inside runBuildCommand:
//   const host = buildHostOf(input, { engine: () => require('./host/engine-build-host.js').engineBuildHost, plan: () => … });
function atSelection(tokens, k, spec) {
  const callback = ['engine', ':', '(', ')', '=', '>', 'require', '(', { string: spec }, ')', '.', 'engineBuildHost'];
  const name = k - 6;
  if (!spells(tokens, name, callback)) return false;
  const after = tokens[name + callback.length];
  const object = openerOf(tokens, name);
  if (!(isTok(after, 'punct', ',') && after.depth === tokens[name].depth) && !(isTok(after, 'punct', '}') && after.depth === tokens[name].depth - 1)) return false;
  if (!isTok(tokens[object], 'punct', '{') || !(isTok(tokens[name - 1], 'punct', '{') || isTok(tokens[name - 1], 'punct', ','))) return false;
  if (!spells(tokens, object - 4, ['buildHostOf', '(', 'input', ',', '{']) || isTok(tokens[object - 5], 'punct', '.')) return false;
  if (!isTok(tokens[closerOf(tokens, object) + 1], 'punct', ')')) return false;
  return within(tokens, k, ['async', 'function', 'runBuildCommand', '(', 'input', ')', '{']);
}

// The Node engine host's apply site, as build-apply-node.js writes it, a top-level arrow that loads the host only when it is called:
//   const engineMake = (made) => require('./engine-build-host.js').engineBuildHost.make(made);
function atNodeApply(tokens, k, spec) {
  const site = ['const', 'engineMake', '=', '(', 'made', ')', '=', '>', 'require', '(', { string: spec }, ')', '.', 'engineBuildHost', '.', 'make', '(', 'made', ')', ';'];
  const start = k - 8;
  return spells(tokens, start, site) && tokens[start].depth === 0;
}

// The parts and the root, as engine-build-host.js writes them: statements of the frozen host's `async make(...args)` body, after
// its arity check and its read of the environment:
//   const engineBuildHost = Object.freeze({
//     async make(...args) {
//       if (args.length !== 1) throw refused('…');
//       const [input] = args;
//       const env = environmentOf(input);
//       const { engineBuildParts } = require('./engine-build-parts.js');
function inMake(tokens, k, spec) {
  if (!spells(tokens, k, ['require', '(', { string: spec }, ')', ';']) || !isTok(tokens[k - 1], 'punct', '=')) return false;
  const body = openerOf(tokens, k);
  if (!spells(tokens, body - 6, ['async', 'make', '(', '...', 'args', ')', '{'])) return false;
  const object = openerOf(tokens, body - 6);
  if (!spells(tokens, object - 7, ['const', 'engineBuildHost', '=', 'Object', '.', 'freeze', '(', '{']) || tokens[object - 7].depth !== 0) return false;
  const before = tokens.slice(body + 1, k);
  const at = (words) => before.findIndex((_, i) => spells(before, i, words));
  const arity = at(['if', '(', 'args', '.', 'length', '!', '=', '=', '1', ')', 'throw']);
  const env = at(['const', 'env', '=', 'environmentOf', '(', 'input', ')', ';']);
  return arity >= 0 && env > arity && before[env].depth === tokens[k].depth && tokens[k].depth === tokens[body].depth + 1;
}

// Whether tokens[k] sits in the body of the top-level function whose header is `header` (ending in its body's `{`).
function within(tokens, k, header) {
  for (let open = openerOf(tokens, k); open >= 0; open = openerOf(tokens, open)) {
    if (tokens[open].depth === 0) return spells(tokens, open - header.length + 1, header) && closerOf(tokens, open) > k;
  }
  return false;
}

const ROUTE_TARGET_NAME = /(^|[\/\\])(engine-build-host|engine-build-parts|build-root)(\.[cm]?js)?$/;
const ROUTE_VARIABLE_NAME = /BUILD_ROUTE/;
// The loader's own members, read as members (`Module._load`, `process.mainModule`): a plain name such as an injected `_cache` option is
// some other value.
const LOADER_INTERNALS = new Set(['_load', '_resolveFilename', '_compile', '_extensions', '_cache', 'mainModule']);
const ROUTE_SELECTOR = 'engine/build/host-select.js';
const SUITE_RUNNER = 'scripts/run-tests.js';
// buildHostOf's whole vocabulary: its input, its two hosts (engine, plan), the eligibility test, whether the run is an apply at all,
// and the refusal. Anything else it names (process, a global, a module, a clock) would be a second input to the route.
const SELECTOR_NAMES = new Set(['function', 'buildHostOf', 'input', 'engine', 'plan', 'Object', 'prototype', 'hasOwnProperty', 'call', 'host',
  'return', 'isEngineApply', 'opts', 'apply', 'true', 'const', 'if', 'throw', 'refused']);
const ELIGIBILITY = ['function', 'isEngineApply', '(', 'opts', ')', '{', 'return', 'opts', '.', 'apply', '=', '=', '=', 'true', '&', '&', 'opts', '.', 'previewPush', '!', '=', '=', 'true', ';', '}'];
const isText = (tok) => !!tok && (tok.type === 'string' || tok.type === 'template' || tok.type === 'template-head');
// The old route's host, removed from the product and then from the tests: no production source names it.
const OLD_HOST_NAMES = Object.freeze(['ambientBuildHost', 'makeAmbientBuild']);
// The module loader under the names it goes by (`module`, its constructor `Module`, `require`) and the members that lead from one to
// another (`module.constructor.prototype`, `module.parent`): a computed member of any of them (`Module['_lo' + 'ad']`) is a loader
// internal spelled so that no name check sees it.
const LOADER_NAMES = ['module', 'Module', 'require'];
const LOADER_MEMBERS = new Set(['constructor', 'prototype', 'parent', 'Module']);
const LOADER_MODULES = new Set(['module', 'node:module']);
// The one Function constructor production makes from computed text: the page-script evaluator wraps the vendored TypeScript compiler's
// source in a function and evaluates it, as engine/pages/typescript-script.js writes it:
//   return Function(`return ${wrapped}`)();
const FUNCTION_SITE = Object.freeze({ importer: 'engine/pages/typescript-script.js', words: ['return', 'Function', '('] });
// A Function body read from a literal may name none of these: `Function('return this')()` (a global lookup the vendored bundle makes)
// is fine, a body that loads or reaches the loader is not.
const FUNCTION_BODY_LOADS = /require|import|module|process|eval|Function/;
const RUN_BUILD_COMMAND = ['async', 'function', 'runBuildCommand', '(', 'input', ')', '{'];
const SELECTION_CALL = ['const', 'host', '=', 'buildHostOf', '(', 'input', ','];
const testsPath = (rel) => /(^|\/)tests\//.test(rel);

// Whether the `require` at tokens[k] is a name some enclosing function declares (a parameter, e.g.
//   function writtenSemanticsProblems(plan, { require = false } = {}) { … if (require) … }
// ), not the module loader.
function declaredRequire(tokens, k) {
  const declares = (open, close) => tokens.slice(open + 1, close).some((tok) => isTok(tok, 'name', 'require'));
  for (let open = openerOf(tokens, k); open >= 0; open = openerOf(tokens, open)) {
    const close = closerOf(tokens, open);
    if (isTok(tokens[open], 'punct', '(') && (isTok(tokens[close + 1], 'punct', '{') || spells(tokens, close + 1, ['=', '>'])) && declares(open, close)) return true;
    if (isTok(tokens[open], 'punct', '{') && isTok(tokens[open - 1], 'punct', ')')) {
      let params = open - 2;
      while (params >= 0 && !(isTok(tokens[params], 'punct', '(') && tokens[params].depth === tokens[open - 1].depth)) params--;
      if (params >= 0 && declares(params, open - 1)) return true;
    }
  }
  return false;
}

// What the build command could do to choose the route itself: anything in runBuildCommand before the selection but the destructure of
// its input (an `input = { ...input, host }`, an `opts.previewPush = true`), and a host in the input main builds for it:
//   const command = { env, spec, languageCode, changedOnly, workspaceDir, ...(acknowledgeQuarantined !== undefined ? { acknowledgeQuarantined } : {}) };
//   … runBuildCommand({ ...command, opts: { ...opts, buildLease }, stepTally: completionRun.tally }) … planThroughEngine(command, opts)
function buildCommandInputFailures(tokens, importer) {
  const failures = [];
  const at = (tok, what) => failures.push(`${importer}:${tok ? tok.line : 0} ${what}`);
  const header = tokens.findIndex((tok, k) => tok.depth === 0 && spells(tokens, k, RUN_BUILD_COMMAND));
  if (header < 0) return [`${importer} has no top-level runBuildCommand(input)`];
  // The chosen host is used only as chosen: `host.make(…)`. A hook on the host (a flag the entry branches on, as the removed test
  // seam's `host.testSeam` was), or the host handed on whole (to a function, an array, a destructure, a computed member), would be a
  // way to a second construction, so it fails here.
  const bodyOpen = header + RUN_BUILD_COMMAND.length - 1;
  for (let k = bodyOpen + 1; k < closerOf(tokens, bodyOpen); k++) {
    if (!isTok(tokens[k], 'name', 'host') || isTok(tokens[k - 1], 'punct', '.') || isTok(tokens[k - 1], 'punct', '?.')) continue;
    if (spells(tokens, k - 1, ['const', 'host', '=', 'buildHostOf', '(']) || spells(tokens, k, ['host', '.', 'make', '('])) continue;
    at(tokens[k], 'runBuildCommand uses its host other than host.make(…)');
  }
  let j = header + RUN_BUILD_COMMAND.length;
  const prefix = () => {
    if (!spells(tokens, j, ['const', '{'])) return false;
    for (j += 2; tokens[j] && (tokens[j].type === 'name' || isTok(tokens[j], 'punct', ',')); j++);
    if (!spells(tokens, j, ['}', '=', 'input', ';'])) return false;
    j += 4;
    return spells(tokens, j, SELECTION_CALL);
  };
  if (!prefix()) at(tokens[j], 'runBuildCommand does more than read its input before the host is chosen: only `const { … } = input;` may come before the selection');
  // A spread of a choice between shorthand properties and nothing, as the command's `...(acknowledgeQuarantined !== undefined ? { acknowledgeQuarantined } : {})`.
  const optional = (k) => {
    if (!isTok(tokens[k + 1], 'punct', '(')) return false;
    const close = closerOf(tokens, k + 1);
    let q = k + 2;
    while (q < close && !(isTok(tokens[q], 'punct', '?') && tokens[q].depth === tokens[k + 1].depth + 1)) q++;
    if (!isTok(tokens[++q], 'punct', '{')) return false;
    for (q++; tokens[q] && (tokens[q].type === 'name' || isTok(tokens[q], 'punct', ',')); q++);
    return spells(tokens, q, ['}', ':', '{', '}']) && q + 4 === close;
  };
  const carries = (open, spreads) => {
    for (let k = open + 1; k < closerOf(tokens, open); k++) {
      const tok = tokens[k];
      if ((tok.type === 'name' && tok.value === 'host') || (isText(tok) && tok.value.trim() === 'host')) at(tok, "the build command's input carries a host");
      if (isTok(tok, 'punct', '...') && !(spreads === 'optional' ? optional(k) : tokens[k + 1].type === 'name' && ['command', 'opts'].includes(tokens[k + 1].value) && tokens[k + 1].depth === tok.depth)) {
        at(tok, `the build command's input carries a host or a spread the lock cannot read (${spreads === 'optional' ? 'only an optional shorthand property' : 'only ...command and ...opts'})`);
      }
    }
  };
  tokens.forEach((tok, k) => {
    if (!isTok(tok, 'name', 'runBuildCommand') || !isTok(tokens[k + 1], 'punct', '(') || isTok(tokens[k - 1], 'name', 'function')) return;
    if (!isTok(tokens[k + 2], 'punct', '{')) return at(tok, "the build command's input is not an object literal the lock can read for a host");
    carries(k + 2, 'names');
    const fn = (() => { let open = openerOf(tokens, k); while (open >= 0 && tokens[open].depth !== 0) open = openerOf(tokens, open); return open; })();
    const end = closerOf(tokens, fn);
    let built = 0;
    for (let c = fn + 1; c < end; c++) {
      if (!isTok(tokens[c], 'name', 'command') || isTok(tokens[c - 1], 'punct', '.') || isTok(tokens[c - 1], 'punct', '?.')) continue;
      if (spells(tokens, c - 1, ['const', 'command', '=', '{'])) { built++; carries(c + 2, 'optional'); continue; }
      if (isTok(tokens[c - 1], 'punct', '...') || spells(tokens, c - 2, ['planThroughEngine', '(', 'command', ',', 'opts', ')'])) continue;
      at(tokens[c], "the build command's input is changed or passed on other than as built");
    }
    if (built !== 1) at(tok, "the build command's input is not built once as a `const command = { … }` literal");
  });
  return failures;
}

// Whether the `.require` at tokens[k] is the guarded load of a built-in or a package through a free module's loader, as the vendored
// SDK bundle's lodash writes it (`hm&&hm.require&&hm.require("util").types`): `N.require && N.require('<bare name>')`, either half.
// A bare name resolves to a built-in or a package, never to a file of this plugin.
function guardedBareRequire(tokens, k) {
  const bare = (tok) => !!tok && tok.type === 'string' && /^[a-z@][\w@\/:.-]*$/i.test(tok.value) && !tok.value.startsWith('.') && !ROUTE_TARGET_NAME.test(tok.value);
  const free = tokens[k - 2] && tokens[k - 2].type === 'name' ? tokens[k - 2].value : null;
  if (!free) return false;
  const called = (at) => spells(tokens, at, ['(']) && bare(tokens[at + 1]) && isTok(tokens[at + 2], 'punct', ')');
  return (spells(tokens, k + 1, ['&', '&', free, '.', 'require']) && called(k + 6)) || (spells(tokens, k - 7, [free, '.', 'require', '&', '&', free, '.']) && called(k + 1));
}

// Whether the `[` at tokens[k] reads a computed member of the module loader: of a LOADER_NAMES name (or a name bound to
// require('node:module')) reached through LOADER_MEMBERS only, or of a require('node:module') call itself.
function loaderComputedMember(tokens, k, loaders) {
  let j = k - 1;
  const close = tokens[j];
  if (isTok(close, 'punct', ')')) {
    const open = openerOf(tokens, j);
    return isTok(tokens[open - 1], 'name', 'require') && !!tokens[open + 1] && tokens[open + 1].type === 'string' && LOADER_MODULES.has(tokens[open + 1].value);
  }
  while (tokens[j] && tokens[j].type === 'name' && LOADER_MEMBERS.has(tokens[j].value) && isTok(tokens[j - 1], 'punct', '.')) j -= 2;
  return !!tokens[j] && tokens[j].type === 'name' && loaders.has(tokens[j].value) && !isTok(tokens[j - 1], 'punct', '.') && !isTok(tokens[j - 1], 'punct', '?.');
}

// What in one production file could load a target without a require the sites can name, or choose the route from outside the
// invocation. `counted` holds the indexes of the literal specifiers the site check already judged.
function indirectRouteFailures(tokens, importer, abs, pluginRoot, counted) {
  const failures = [];
  const at = (tok, what) => failures.push(`${importer}:${tok.line} ${what}`);
  const loaders = new Set(LOADER_NAMES);
  tokens.forEach((t, k) => {
    if (t.type === 'name' && isTok(tokens[k + 1], 'punct', '=') && !isTok(tokens[k + 2], 'punct', '=') && spells(tokens, k + 2, ['require', '('])
      && tokens[k + 4] && tokens[k + 4].type === 'string' && LOADER_MODULES.has(tokens[k + 4].value)) loaders.add(t.value);
  });
  tokens.forEach((t, k) => {
    if (isText(t) && /^_?ROUTE_?$/.test(t.value.trim())) at(t, `names a build-route variable by a part of its name (${t.value})`);
    if (isTok(t, 'punct', '[') && loaderComputedMember(tokens, k, loaders)) at(t, 'reads a computed member of the module loader');
    if (t.type !== 'punct' && t.type !== 'number' && ROUTE_VARIABLE_NAME.test(t.value)) at(t, `names a build-route variable (${t.value}): the route is chosen from the invocation alone`);
    if (isText(t) && !counted.has(k)) {
      const named = ROUTE_TARGET_NAME.exec(t.value.trim());
      if (named) at(t, `names scripts/host/${named[2]}.js outside its one sanctioned site`);
    }
    if (isText(t) && importer !== SUITE_RUNNER && /(^|[\/\\])tests[\/\\]helpers([\/\\]|$)/.test(t.value)) at(t, `names test code (${t.value})`);
    const oldHost = (t.type === 'name' || isText(t)) && OLD_HOST_NAMES.find((name) => t.value.includes(name));
    if (oldHost) at(t, `names ${oldHost}: the old route's host is test code, never production`);
    if (t.type !== 'name') return;
    const afterDot = isTok(tokens[k - 1], 'punct', '.') || isTok(tokens[k - 1], 'punct', '?.');
    if (t.value === 'createRequire' || (afterDot && LOADER_INTERNALS.has(t.value))) at(t, `uses the module loader's ${t.value}`);
    const next = tokens[k + 1];
    if (t.value === 'eval' && (afterDot ? isTok(next, 'punct', '(') : !isTok(next, 'punct', ':'))) at(t, 'uses eval (text run as code can load anything)');
    if (t.value === 'Function' && (isTok(next, 'punct', '(') || isTok(tokens[k - 1], 'name', 'new'))) {
      const open = isTok(next, 'punct', '(') ? k + 1 : -1;
      const args = open < 0 ? [] : tokens.slice(open + 1, closerOf(tokens, open));
      const literal = open >= 0 && args.every((a) => isTok(a, 'punct', ',') || (a.type === 'string' && !FUNCTION_BODY_LOADS.test(a.value)));
      const site = importer === FUNCTION_SITE.importer && spells(tokens, k - 1, FUNCTION_SITE.words) && spells(args.map((a) => ({ ...a, type: a.type === 'template-head' || a.type === 'template' ? 'name' : a.type })), 0, ['return ', 'wrapped', '']);
      if (!literal && !site) at(t, 'uses the Function constructor (text run as code can load anything)');
    }
    if (t.value === 'getBuiltinModule' && !(isTok(next, 'punct', '(') && tokens[k + 2] && tokens[k + 2].type === 'string' && !LOADER_MODULES.has(tokens[k + 2].value) && isTok(tokens[k + 3], 'punct', ')'))) {
      at(t, 'uses getBuiltinModule for the module loader or a computed name');
    }
    if (t.value === 'import' && isTok(tokens[k + 1], 'punct', '(') && !afterDot) {
      const arg = tokens[k + 2];
      const literal = arg && (arg.type === 'string' || (arg.type === 'template' && arg.simple)) && isTok(tokens[k + 3], 'punct', ')');
      if (!literal) at(t, 'makes an import() of a computed specifier');
    }
    if (t.value !== 'require') return;
    if (afterDot && !isModuleRequire(tokens, k)) {
      if (!guardedBareRequire(tokens, k)) at(t, "uses a .require member other than the module's own module.require (another module's loader)");
      return;
    }
    if (isTok(next, 'punct', '(')) {
      const arg = tokens[k + 2];
      const literal = arg && (arg.type === 'string' || (arg.type === 'template' && arg.simple)) && arg.value.startsWith('.');
      const resolved = literal && resolveRelative(abs, arg.value);
      const target = resolved && toPosix(path.relative(pluginRoot, resolved));
      if (target && importer !== SUITE_RUNNER && testsPath(target)) at(t, `requires test code (${arg.value})`);
      if (target === SUITE_RUNNER) at(t, `requires the suite runner (${arg.value})`);
      return;
    }
    if ((isTok(next, 'punct', '.') || isTok(next, 'punct', '?.')) && !afterDot) {
      if (!isTok(tokens[k + 2], 'name', 'main')) at(t, `uses require.${tokens[k + 2] ? tokens[k + 2].value : ''}`);
      return;
    }
    if (!declaredRequire(tokens, k)) at(t, 'keeps require as a value (an alias of the loader), not called');
  });
  if (importer === BUILD_ROUTE_SELECTION.importer) failures.push(...buildCommandInputFailures(tokens, importer));
  if (importer === ROUTE_SELECTOR) {
    const header = tokens.findIndex((_, k) => spells(tokens, k, ['function', 'buildHostOf', '(']) && tokens[k].depth === 0);
    const end = header < 0 ? -1 : closerOf(tokens, tokens.findIndex((tok, k) => k > header && isTok(tok, 'punct', '{') && tok.depth === 0));
    if (header < 0) failures.push(`${importer} has no top-level buildHostOf`);
    for (const tok of header < 0 ? [] : tokens.slice(header, end + 1)) {
      if (tok.type === 'name' && !SELECTOR_NAMES.has(tok.value)) at(tok, `buildHostOf reads ${tok.value}: it chooses from its input and its two hosts alone`);
    }
    const eligibility = tokens.filter((tok, k) => spells(tokens, k, ['function', 'isEngineApply'])).length;
    const exact = tokens.some((tok, k) => tok.depth === 0 && spells(tokens, k, ELIGIBILITY));
    if (eligibility !== 1 || !exact) failures.push(`${importer}: isEngineApply is not exactly \`return opts.apply === true && opts.previewPush !== true;\``);
  }
  return failures;
}

/**
 * Every production occurrence of a require that resolves to the engine host, its parts or the build root, and what is wrong
 * with them. `occurrences` lists each as { site, importer, target, spec, line } (`site` is null for an unsanctioned one);
 * `failures` is empty when exactly the three sanctioned sites exist, each once, and nothing loads a target or chooses the route
 * any other way (indirectRouteFailures).
 */
function checkBuildRouteEdges(pluginRoot = PLUGIN_ROOT) {
  const targets = new Set(BUILD_ROUTE_SITES.map((s) => s.target));
  const rel = (abs) => toPosix(path.relative(pluginRoot, abs));
  const occurrences = [];
  const indirect = [];
  for (const dir of BUILD_ROUTE_SCANNED) {
    for (const abs of listSources(path.join(pluginRoot, dir), BUILD_ROUTE_SKIP_DIRS)) {
      const tokens = tokenize(fs.readFileSync(abs, 'utf8'));
      const importer = rel(abs);
      const counted = new Set();
      tokens.forEach((t, k) => {
        if (t.type !== 'name' || t.value !== 'require' || !isTok(tokens[k + 1], 'punct', '(')) return;
        const afterDot = isTok(tokens[k - 1], 'punct', '.') || isTok(tokens[k - 1], 'punct', '?.');
        if (afterDot && !isModuleRequire(tokens, k)) return;
        const arg = tokens[k + 2];
        if (!arg || !(arg.type === 'string' || (arg.type === 'template' && arg.simple)) || !arg.value.startsWith('.')) return;
        const resolved = resolveRelative(abs, arg.value);
        const target = resolved && rel(resolved);
        if (!targets.has(target)) return;
        counted.add(k + 2);
        const sanctioned = BUILD_ROUTE_SITES.find((s) => s.importer === importer && s.target === target && s.spec === arg.value && arg.type === 'string'
          && !afterDot && (s.site === 'selection' ? atSelection(tokens, k, s.spec) : s.site === 'node-apply' ? atNodeApply(tokens, k, s.spec) : inMake(tokens, k, s.spec)));
        occurrences.push({ site: sanctioned ? sanctioned.site : null, importer, target, spec: arg.value, line: t.line });
      });
      indirect.push(...indirectRouteFailures(tokens, importer, abs, pluginRoot, counted));
    }
  }
  const failures = occurrences.filter((o) => !o.site).map((o) => `${o.importer}:${o.line} requires ${o.target} as '${o.spec}' outside its one sanctioned site`);
  for (const s of BUILD_ROUTE_SITES) {
    const n = occurrences.filter((o) => o.site === s.site).length;
    if (n !== 1) failures.push(`the ${s.site} site (${s.importer} → ${s.target}) occurs ${n} times, not once`);
  }
  failures.push(...indirect);
  return { occurrences, failures };
}

module.exports = {
  PLUGIN_ROOT,
  HARD_IO,
  LOWER_COMMAND,
  SIZE_BUDGET_LINES,
  SIZE_TOLERANCE,
  NEW_ENTRY_LIMIT,
  tokenize,
  scanSource,
  moduleSpecifiers,
  scanOperationModule,
  countLines,
  listSources,
  ENGINE_SKIP_DIRS,
  buildGraph,
  stronglyConnected,
  cycleStats,
  closureOf,
  hardIoOf,
  pathToBuiltin,
  sourceKeys,
  checkEngineLayers,
  checkEngineGraph,
  compatEdgeFindings,
  ENGINE_GRAPH_RULES,
  ENGINE_SAME_TIER_ALLOWED,
  FEATURE_KINDS,
  VENDORED_SDK,
  resolveRelative,
  engineFileFindings,
  engineUnitOf,
  engineUnitAllows,
  checkHostNodeImports,
  nodePortsFactoryShape,
  HOST_NODE_FOLD_ALLOWED,
  builtinSocketSites,
  scriptsNamedIn,
  measures,
  compare,
  ratchetFailure,
  readBaseline,
  lowerBaselines,
  measureFoldSets,
  foldSetFindings,
  readFoldSets,
  writeFoldSets,
  FOLD_SETS,
  BUILD_ROUTE_SELECTION,
  BUILD_ROUTE_SITES,
  checkBuildRouteEdges,
};

if (require.main === module) {
  if (process.argv[2] !== '--lower') {
    process.stderr.write(`Usage: ${LOWER_COMMAND}\n`);
    process.exit(2);
  }
  for (const line of lowerBaselines()) process.stdout.write(`${line}\n`);
  // The fold's sets are recorded at the same step, so the next units compare against the state the integrator just lowered.
  if (fold.FOLD_IN_PROGRESS) process.stdout.write(`fold sets written: ${path.relative(PLUGIN_ROOT, writeFoldSets())}\n`);
}
