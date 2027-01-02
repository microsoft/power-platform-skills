'use strict';
// The hand-off points of the create facets, derived from their source rather than listed from memory: every place where
// one of engine/gates/managed-create-set.js, create-run.js and create-facets.js hands control to code that is not the
// gate's own. scripts/tests/gates/gate-managed-create.test.js maps each point to a row of its hand-off table (or a reasoned
// exemption), so an edit that adds an `await` or an outside call without a re-validation row fails that test.
//
// A point is, in the body of a named function of these modules (its key is `<function> > <callee>`):
//   - an `await` (control returns only when outside code settled its promise): `await <expression's head>`;
//   - a call of a function that is not defined in engine/gates/: a member call on anything but a gates module alias
//     (store.refresh(), kit.answerOf(), set.classify(), view.withScope(), a handle's method), a call of a parameter
//     (seal(), ours(), prepare()), a call of a function another engine module exports (normalizeGuid(), L.lineageLive()),
//     and `.then` on a value (it runs the value's own `then`);
//   - a call of a function of these modules that itself has a point (transitively): `dispatching > claimable` is a point
//     because `claimable` reaches the store's refresh, so a re-validation is owed after that call, at that caller.
// Not points: ECMAScript built-ins (Object.*, Array.isArray, JSON.*, Promise.resolve, new Error) and the methods of the
// gate's own Maps, Sets and arrays (push, has, map, …), read by name.
// Read from tokens (scripts/tests/helpers/architecture.js tokenize), so a name in a comment or a string is not a point.
const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { tokenize } = require('../../../scripts/tests/helpers/architecture.js');

const GATES = path.join(PLUGIN_ROOT, 'engine', 'gates');
const MODULES = ['managed-create-set.js', 'create-run.js', 'create-facets.js'];
// The dispatch facets (the receipt, the permit, the windows; scripts/tests/gates/gate-dispatch.test.js maps them): a group of its
// own, scanned and placed on the stack apart from the create facets', so neither table's reading changes with the other.
const DISPATCH_MODULES = ['dispatch-facets.js'];
// The theme read facet and the rules it judges with (engine/tests/gate-theme-read.test.js maps them): a group of its own
// for the same reason.
const THEME_MODULES = ['theme-facets.js', 'theme-read.js'];
const groupOf = (file) => (DISPATCH_MODULES.includes(file) ? DISPATCH_MODULES : THEME_MODULES.includes(file) ? THEME_MODULES : MODULES);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'await', 'throw', 'in', 'of', 'do', 'else', 'yield', 'void', 'delete', 'instanceof', 'case', 'with', 'async', 'super']);
const BUILTIN_ROOTS = new Set(['Object', 'Array', 'JSON', 'Promise', 'Number', 'String', 'Boolean', 'Math', 'Symbol', 'Error', 'TypeError', 'Map', 'Set', 'WeakMap', 'require', 'Reflect']);
// Methods of the values the gate makes itself (arrays, Maps, Sets, strings, regexps): read by name, so a store answer
// these are called on is the store's data, already read by the point that fetched it.
const OWN_METHODS = new Set(['push', 'map', 'filter', 'find', 'some', 'every', 'has', 'get', 'set', 'add', 'delete', 'clear', 'includes', 'slice',
  'reduce', 'split', 'join', 'sort', 'test', 'keys', 'entries', 'values', 'flatMap', 'fromEntries', 'trim', 'replace', 'indexOf', 'pop', 'forEach', 'repeat', 'toLowerCase', 'toUpperCase']);

const punct = (t, v) => !!t && t.type === 'punct' && t.value === v;
function closer(tokens, k) {
  const open = tokens[k].value;
  const close = { '(': ')', '[': ']', '{': '}' }[open];
  let d = 0;
  for (let j = k; j < tokens.length; j++) {
    if (punct(tokens[j], open)) d++;
    else if (punct(tokens[j], close) && --d === 0) return j;
  }
  return tokens.length - 1;
}
// Where an arrow's body (after `=>` at `k`) ends: its block's `}`, or the first `,` / `;` at its depth, or the bracket
// that closes the expression it stands in. A bracket the body opens is passed whole (a bracket's tokens are at the depth
// outside it), so an arrow that answers an arrow (`(fn) => (...args) => …`) ends where the inner one does.
function arrowEnd(tokens, k) {
  if (punct(tokens[k + 1], '{')) return closer(tokens, k + 1);
  const d = tokens[k].depth;
  for (let j = k + 1; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.depth === d && t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) { j = closer(tokens, j); continue; }
    if (t.depth < d || (t.depth === d && t.type === 'punct' && (t.value === ',' || t.value === ';' || t.value === ')' || t.value === ']' || t.value === '}'))) return j - 1;
  }
  return tokens.length - 1;
}

// The named functions of one module: { name, start, end } token ranges — `function f(`, `f(…) {` (a method), and
// `f = (…) =>`, `f: (…) =>`, `f = async x =>` (an arrow bound to a name or a property).
function definitions(tokens) {
  const defs = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name' || KEYWORDS.has(t.value)) continue;
    if (tokens[k - 1] && tokens[k - 1].type === 'name' && tokens[k - 1].value === 'function' && punct(tokens[k + 1], '(')) {
      const body = closer(tokens, k + 1) + 1;
      defs.push({ name: t.value, head: k, start: body, end: closer(tokens, body) });
      continue;
    }
    if (punct(tokens[k + 1], '(') && !punct(tokens[k - 1], '.') && !punct(tokens[k - 1], '?.')) {
      const close = closer(tokens, k + 1);
      if (punct(tokens[close + 1], '{')) { defs.push({ name: t.value, head: k, start: close + 1, end: closer(tokens, close + 1) }); continue; }
    }
    if (punct(tokens[k + 1], '=') || punct(tokens[k + 1], ':')) {
      let j = k + 2;
      if (tokens[j] && tokens[j].type === 'name' && tokens[j].value === 'async') j++;
      if (punct(tokens[j], '(')) j = closer(tokens, j) + 1;
      else if (tokens[j] && tokens[j].type === 'name') j++;
      else continue;
      if (punct(tokens[j], '=') && punct(tokens[j + 1], '>')) defs.push({ name: t.value, head: k, start: j + 1, end: arrowEnd(tokens, j + 1) });
    }
  }
  return defs;
}

// Names a module binds to engine/gates modules (`const MC = require('./x.js')`) and to other modules' exports
// (`const { a, b } = require('../x/y.js')`, `const L = require('../x/y.js')`).
function imports(tokens) {
  const gates = new Set();
  const other = new Set();
  for (let k = 0; k < tokens.length; k++) {
    if (!(tokens[k].value === 'require' && punct(tokens[k + 1], '(') && tokens[k + 2].type === 'string')) continue;
    const local = tokens[k + 2].value.startsWith('./');
    if (!punct(tokens[k - 1], '=')) continue;
    if (tokens[k - 2].type === 'name') (local ? gates : other).add(tokens[k - 2].value);
    else if (punct(tokens[k - 2], '}')) for (let j = k - 3; !punct(tokens[j], '{'); j--) if (tokens[j].type === 'name') other.add(tokens[j].value);
  }
  return { gates, other };
}

// The parameter names of the function whose body starts at token `start` (`(a, { b, c } = {}, d = () => null) {`):
// every name at the parameter list's own depth or inside a destructuring pattern, defaults skipped.
function paramsOf(tokens, def) {
  let close = def.start - 1;
  if (punct(tokens[close], '>')) close -= 2; // `) =>`
  if (!punct(tokens[close], ')')) return tokens[close] && tokens[close].type === 'name' ? [tokens[close].value] : [];
  let open = close;
  for (let d = 0; open >= 0; open--) {
    if (punct(tokens[open], ')')) d++;
    else if (punct(tokens[open], '(') && --d === 0) break;
  }
  const names = [];
  let skipping = false;
  for (let j = open + 1; j < close; j++) {
    const t = tokens[j];
    if (punct(t, '=')) { skipping = true; continue; }
    if (skipping && t.depth === tokens[open].depth + 1 && punct(t, ',')) { skipping = false; continue; }
    if (skipping) {
      if (t.depth === tokens[open].depth + 2 && punct(t, ',')) skipping = false;
      continue;
    }
    if (t.type === 'name' && !punct(tokens[j + 1], ':')) names.push(t.value);
  }
  return names;
}

// The argument token ranges of the call whose `(` is at `k`.
function argumentsOf(tokens, k) {
  const close = closer(tokens, k);
  const args = [];
  let from = k + 1;
  for (let j = k + 1; j <= close; j++) {
    if (j === close || (punct(tokens[j], ',') && tokens[j].depth === tokens[k].depth + 1)) {
      if (j > from) args.push([from, j - 1]);
      from = j + 1;
    }
  }
  return args;
}
const isFunctionLiteral = (tokens, [a]) => (tokens[a].type === 'name' && (tokens[a].value === 'function' || tokens[a].value === 'async'))
  || (punct(tokens[a], '(') && punct(tokens[closer(tokens, a) + 1], '=')) || (tokens[a].type === 'name' && punct(tokens[a + 1], '=') && punct(tokens[a + 2], '>'));

// A send handle of managed-create-set.js (sendHandle's object) is what create-facets.js keeps as `m` (the set's screen of
// the request): a member call on it is a call of that object's method, read by name.
const HANDLE_RECEIVERS = new Set(['m']);

/** The call sites and awaits of one module: { fn, callee, internal, k }. */
function sites(file, tokens) {
  const defs = definitions(tokens);
  const { gates, other } = imports(tokens);
  const local = new Set(defs.map((d) => d.name));
  // A parameter that every call of its function passes a function literal or a function of this module for (guard's
  // `fn`, setLatched's `fn`) is not outside code: the literal's body is read where it is written, as part of its caller.
  const literalParams = new Map();
  for (const d of defs) {
    const params = paramsOf(tokens, d);
    for (const [i, p] of params.entries()) {
      let calls = 0;
      let literal = true;
      for (let k = 0; k < tokens.length; k++) {
        if (tokens[k].type !== 'name' || tokens[k].value !== d.name || !punct(tokens[k + 1], '(') || punct(tokens[k - 1], '.')) continue;
        if (d.start === closer(tokens, k + 1) + 1 || (tokens[k - 1] && tokens[k - 1].value === 'function')) continue;
        calls++;
        const arg = argumentsOf(tokens, k + 1)[i];
        if (!arg || !(isFunctionLiteral(tokens, arg) || (arg[0] === arg[1] && local.has(tokens[arg[0]].value)))) literal = false;
      }
      if (calls > 0 && literal) literalParams.set(`${d.start}\u0000${p}`, true);
    }
  }
  const innermost = (k) => {
    let best = null;
    for (const d of defs) if (d.start <= k && k <= d.end && (!best || d.start >= best.start)) best = d;
    return best;
  };
  const enclosing = (k) => (innermost(k) ? innermost(k).name : '(module)');
  // The functions that call a function literal they are given (guard, setLatched): on the stack they stand between a
  // caller and its literal's calls, which the scanner reads as the caller's.
  const transparent = new Set();
  const isDefinitionHead = (k) => defs.some((d) => (tokens[k - 1] && tokens[k - 1].value === 'function' && d.name === tokens[k].value) || (punct(tokens[k + 1], '(') && d.start === closer(tokens, k + 1) + 1 && d.name === tokens[k].value));
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === 'name' && t.value === 'await') {
      const head = tokens[k + 1].value + (punct(tokens[k + 2], '.') ? `.${tokens[k + 3].value}` : '');
      out.push({ file, fn: enclosing(k), callee: `await ${head}`, internal: null, k });
      continue;
    }
    if (t.type !== 'name' || KEYWORDS.has(t.value) || !punct(tokens[k + 1], '(') || isDefinitionHead(k)) continue;
    if (tokens[k - 1] && tokens[k - 1].type === 'name' && tokens[k - 1].value === 'new') continue;
    const chain = [t.value];
    let m = k;
    while ((punct(tokens[m - 1], '.') || punct(tokens[m - 1], '?.')) && tokens[m - 2] && tokens[m - 2].type === 'name') { chain.unshift(tokens[m - 2].value); m -= 2; }
    const onValue = (punct(tokens[m - 1], '.') || punct(tokens[m - 1], '?.')) && (punct(tokens[m - 2], ')') || punct(tokens[m - 2], ']'));
    if (onValue) chain.unshift('(…)');
    if (BUILTIN_ROOTS.has(chain[0])) continue;
    const name = chain[chain.length - 1];
    if (chain.length > 1 && name !== 'then' && OWN_METHODS.has(name)) continue;
    let internal = null;
    const here = innermost(k);
    if (chain.length === 1 && here && literalParams.has(`${here.start}\u0000${name}`)) { transparent.add(here.name); continue; }
    if (chain.length === 1 && local.has(name) && !other.has(name)) internal = name;
    if (chain.length === 2 && gates.has(chain[0])) internal = name;
    if (chain.length > 1 && HANDLE_RECEIVERS.has(chain[chain.length - 2])) internal = name;
    out.push({ file, fn: enclosing(k), callee: chain.join('.'), internal, k });
  }
  return { defs, transparent, out };
}

const sourceOf = (file) => fs.readFileSync(path.join(GATES, file), 'utf8');

/**
 * Every hand-off point of the three modules, as `{ key, count }` sorted by key (`<file>: <function> > <callee>`).
 * `exempt(site)` ({ file, fn, callee }) names a call that is no point — the caller gives the reason for each; an exempt
 * call makes no function outward. `read(file)` is the module's source (a test reads an edited copy).
 */
function handOffPoints({ exempt = () => false, read = sourceOf, modules = MODULES } = {}) {
  const all = [];
  for (const file of modules) all.push(...sites(file, tokenize(read(file))).out.filter((s) => !exempt(s)));
  // A function of these modules is outward when its body has a point: an outside call or await, or (to a fixed point) a
  // call of an outward function. Names are read across the modules (MC.closeSet, CR.createMaterialisedHook).
  const outward = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const s of all) {
      if ((s.internal === null || outward.has(s.internal)) && !outward.has(s.fn)) { outward.add(s.fn); changed = true; }
    }
  }
  const counts = new Map();
  for (const s of all) {
    if (s.internal !== null && !outward.has(s.internal)) continue;
    const key = `${s.file}: ${s.fn} > ${s.callee}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => (a.key < b.key ? -1 : 1));
}

// ---- where a hand-off point is on the stack: the rows of the table test prove they fire AT the point they name ----

// Each module's named functions by line (an anonymous function's frame is read as the named one it is written in, as
// the scanner reads its calls) and the functions that only run a function literal they are given (guard, setLatched),
// which stand between a caller and the literal's calls on the stack.
const LAYOUT = new Map([...MODULES, ...DISPATCH_MODULES, ...THEME_MODULES].map((file) => {
  const tokens = tokenize(sourceOf(file));
  const { defs, transparent, out } = sites(file, tokens);
  // The points whose callee is a function of these modules (its frame is in one of them) — a callee outside them of the
  // same name (the workflow gate's `recheck` beside the set's) is a different point.
  const internal = new Set(out.filter((x) => x.internal !== null).map((x) => `${x.fn} > ${x.callee}`));
  return [file, { defs: defs.map((d) => ({ name: d.name, from: tokens[d.head].line, to: tokens[d.end].line })), transparent, internal }];
}));

// One V8 stack line (`    at async Object.answered (D:\…\managed-create-set.js:330:12)`, `    at D:\…\x.js:10:5` for an
// anonymous function, `    at Array.map (<anonymous>)` for a built-in) as { name, file, line }: `name` the function's
// own name without its receiver (`Object.`, `Array.`) or `async `, null when anonymous; `file` one of MODULES or null.
function frameOf(text, modules = MODULES) {
  const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?)(?::(\d+):\d+)?\)?$/.exec(text);
  if (!m) return null;
  const name = m[1] ? m[1].replace(/ \[as .+\]$/, '').split('.').pop() : null;
  const native = !m[3];
  const file = !native && path.dirname(m[2]) === GATES && modules.includes(path.basename(m[2])) ? path.basename(m[2]) : null;
  return { name: name && name !== '<anonymous>' ? name : null, file, line: m[3] ? Number(m[3]) : null, native };
}
/** The stack here, outermost last, as frameOf reads it (`modules` the group whose frames it places). */
function stackNow(modules = MODULES) {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Infinity;
  const text = new Error().stack;
  Error.stackTraceLimit = limit;
  return text.split('\n').slice(1).map((line) => frameOf(line, modules)).filter(Boolean);
}
// The names a frame answers to: its own, or (an anonymous frame of one of the modules) every named function its line is in.
function namesOf(f) {
  if (f.name) return [f.name];
  if (!f.file) return [];
  const { defs } = LAYOUT.get(f.file);
  const around = defs.filter((d) => d.from <= f.line && f.line <= d.to);
  const inner = Math.max(...around.map((d) => d.from));
  return around.filter((d) => d.from === inner).map((d) => d.name);
}
/**
 * Whether the hand-off point `key` (`<file>: <fn> > <callee>`) is running now: a frame of `fn` in `file`, and the next
 * frame toward the top — passing built-ins, anonymous functions of other files, `fn`'s own anonymous functions and the
 * transparent ones — is a function named as the callee's last segment (`store.refresh` -> a function `refresh`), in one
 * of the modules when the callee is one of theirs (an outside callee may be one too: create-run.js's `pinCreate` is
 * create-facets.js's, handed in).
 */
function onStack(key, frames = null) {
  const [, file, fn, callee] = /^(.+?): (.+?) > (.+)$/.exec(key);
  if (!frames) frames = stackNow(groupOf(file));
  const name = callee.split('.').pop();
  const { transparent, internal } = LAYOUT.get(file);
  const inModules = internal.has(`${fn} > ${callee}`);
  for (let i = frames.length - 1; i >= 0; i--) {
    if (frames[i].file !== file || !namesOf(frames[i]).includes(fn)) continue;
    for (let j = i - 1; j >= 0; j--) {
      const f = frames[j];
      const names = namesOf(f);
      if (names.includes(name) && (f.file || !inModules)) return true;
      if (f.native || (!f.file && !f.name) || (f.file && names.every((n) => transparent.has(n))) || (f.file === file && !f.name && names.includes(fn))) continue;
      break;
    }
  }
  return false;
}
// A point reached only once a promise settled (`await x`, `.then`): no stack holds it, so a row declares it.
const isAsyncKey = (key) => /> await |\.then$/.test(key);

/**
 * The points of ONE function of any engine module, in source order: every call and await the scanner reads in its body (an
 * anonymous function written in it read as its own), as `<callee>` strings — `await port.send`, `legacy.prepare`, `send`.
 * `file` is relative to engine/gates (`'../transport/run-transport.js'`); `read(file)` its source (a test reads an edited copy).
 */
function pointsIn(file, fn, read = sourceOf) {
  return sites(file, tokenize(read(file))).out.filter((s) => s.fn === fn).sort((a, b) => a.k - b.k).map((s) => s.callee);
}
/** The names of the named functions of one engine module (`file` and `read` as for pointsIn). */
const functionsOf = (file, read = sourceOf) => new Set(definitions(tokenize(read(file))).map((d) => d.name));

module.exports = { handOffPoints, pointsIn, functionsOf, sourceOf, onStack, stackNow, isAsyncKey, MODULES, DISPATCH_MODULES, THEME_MODULES };

const GROUPS = { dispatch: DISPATCH_MODULES, theme: THEME_MODULES };
if (require.main === module) for (const p of handOffPoints({ modules: GROUPS[process.argv[2]] || MODULES })) console.log(`${p.key}${p.count > 1 ? ` x${p.count}` : ''}`);
