'use strict';
// What app.read's code REACHES, and what it hands its read sinks — the two halves the read inventory (read-targets.js,
// read-policy-inventory.test.js) needs besides the path literals it finds.
//
// Reach. An engine module is required for a few of its functions, and the rest of it can read tables the download never reads
// (the theme module's membership work, which only the theme WRITES run, reads the solution component definitions). So a module the
// entries require is not read whole: what is read of it is what the entries' code names, followed through the requires —
//   a name the module declares at its top level (`function f`, `const X = …`)    -> that declaration;
//   a name it binds from another module (`const { f } = require('./m')`)         -> what that module exports as `f`;
//   a namespace binding (`const m = require('./m')`) used as `m.f`               -> `f` of that module; used any other way -> all of it;
//   and, once a module is required at all, its top-level statements that are not declarations, requires or exports (they run when
//   it is loaded).
// An export that is not a plain name (`f: (x) => …`), a module whose exports this cannot read, and any name it cannot place reach
// the WHOLE module: the reading errs toward reading more, so a read is never missed because the reach could not follow it.
//
// Sinks. Every call of a client's `get` or `getAbsolute` in the reached code, with its first argument (the URL), resolved to the
// path literals that make it (sinkArguments): a literal; a call of a path builder (a function whose body returns one literal); a
// name bound in the call's function to such an expression; a parameter of that function, from what each of its callers passes.
// What resolves to nothing of these — a concatenation, an absolute URL, a name with no binding — is UNRESOLVED, and the test fails
// on it unless it names the expression and says what it reads.

const { closing } = require('./js-scan.js');

const IDENT = /(?<![\w$.])([A-Za-z_$][\w$]*)/g;
const KEYWORDS = new Set(['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do', 'else', 'export',
  'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'super',
  'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield', 'require', 'module', 'exports']);

// The top-level statements of a CommonJS module, from its scanned code: each `[start, end)` at bracket depth 0, ended by ';' or by
// the '}' that closes a function or class declaration.
function statements(code) {
  const out = [];
  let i = 0;
  const n = code.length;
  while (i < n) {
    while (i < n && /[\s;]/.test(code[i])) i += 1;
    if (i >= n) break;
    const start = i;
    const head = code.slice(i, i + 40);
    if (/^(?:async\s+)?function\b|^class\b/.test(head)) {
      const stop = closing(code, code.indexOf('{', /^class/.test(head) ? i : closing(code, code.indexOf('(', i)))) + 1;
      out.push([start, stop]);
      i = stop;
      continue;
    }
    let depth = 0;
    for (; i < n; i += 1) {
      const c = code[i];
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') depth -= 1;
      else if (depth === 0 && c === ';') break;
    }
    out.push([start, i]);
    i += 1;
  }
  return out;
}

// One module's map: what it declares, what it binds from other modules, what it exports, and its load-time statements.
function moduleMap(unit, resolveRequire) {
  const { code, src } = unit;
  const declared = new Map();
  const imports = new Map();
  const loads = [];
  const exportsOf = new Map();
  const topRequires = [];
  let exportsReadable = true;
  for (const [s, e] of statements(code)) {
    const text = code.slice(s, e);
    const fn = /^(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(text) || /^class\s+([\w$]+)/.exec(text);
    if (fn) { declared.set(fn[1], [s, e]); continue; }
    const required = /^(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*\)(?:\.([\w$]+))?\s*$/.exec(text);
    if (required) {
      topRequires.push([s, e]);
      const literal = unit.literals.find((l) => l.start > s && l.end < e && l.kind === 'string');
      const target = literal ? resolveRequire(literal.value) : null;
      if (!target) continue;
      loads.push(target);
      if (required[1].startsWith('{')) {
        for (const part of required[1].slice(1, -1).split(',').map((p) => p.trim()).filter(Boolean)) {
          const [from, as] = part.split(':').map((p) => p.trim());
          imports.set(as || from, { target, name: required[2] ? null : from, whole: Boolean(required[2]) });
        }
      } else {
        imports.set(required[1], { target, name: required[2] || null });
      }
      continue;
    }
    if (/^require\(\s*\)\s*$/.test(text)) {
      topRequires.push([s, e]);
      const literal = unit.literals.find((l) => l.start > s && l.end < e && l.kind === 'string');
      const target = literal ? resolveRequire(literal.value) : null;
      if (target) loads.push(target);
      continue;
    }
    const exported = /^module\.exports\s*=\s*\{/.exec(text);
    if (exported) {
      const open = s + exported[0].length - 1;
      const close = closing(code, open);
      let from = open + 1;
      let depth = 0;
      for (let k = open + 1; k <= close; k += 1) {
        const c = code[k];
        if (k === close || (depth === 0 && c === ',')) {
          const entry = src.slice(from, k).trim();
          const m = /^([\w$]+)\s*(?::\s*([\s\S]+))?$/.exec(entry);
          if (m && (!m[2] || /^[\w$]+$/.test(m[2].trim()))) exportsOf.set(m[1], { local: (m[2] || m[1]).trim() });
          else if (m) exportsOf.set(m[1], { range: [from, k] });
          else if (entry) exportsReadable = false;
          from = k + 1;
          continue;
        }
        if (c === '(' || c === '[' || c === '{') depth += 1;
        else if (c === ')' || c === ']' || c === '}') depth -= 1;
      }
      continue;
    }
    if (/^module\.exports\b|^exports\./.test(text)) { exportsReadable = false; continue; }
    const binding = /^(?:const|let|var)\s+([\w$]+)\s*=/.exec(text);
    if (binding && !/,\s*[\w$]+\s*=/.test(code.slice(s + binding[0].length, e).replace(/\([^]*?\)|\[[^]*?\]|\{[^]*?\}/g, ''))) {
      declared.set(binding[1], [s, e]);
      continue;
    }
    // Anything else runs when the module is loaded: a list of bindings, a call, a statement.
    loads.push({ range: [s, e] });
  }
  return { declared, imports, loads, exportsOf, exportsReadable, topRequires };
}

/**
 * The reached ranges of each unit (the units are engine modules, by `name` relative to the plugin, each with `file`).
 * @param {object[]} units           every engine module that may be reached, each `{ name, file, src, code, literals }`
 * @param {string[]} entries         the names of the units read whole
 * @param {(from: object, request: string) => object | null} requireOf  the unit a relative `require` names, or null
 * @returns {Map<object, Array<[number, number]>>}
 */
function reachedRanges(units, entries, requireOf) {
  const maps = new Map(units.map((unit) => [unit, moduleMap(unit, (request) => requireOf(unit, request))]));
  const ranges = new Map(units.map((unit) => [unit, []]));
  const seen = new Set();
  const loaded = new Set();
  const queue = [];
  const scan = (unit, range) => {
    const key = `${unit.name}|${range[0]}|${range[1]}`;
    if (seen.has(key)) return;
    seen.add(key);
    ranges.get(unit).push(range);
    queue.push([unit, range]);
  };
  const whole = (unit) => scan(unit, [0, unit.src.length]);
  const load = (unit) => {
    if (loaded.has(unit)) return;
    loaded.add(unit);
    for (const item of maps.get(unit).loads) {
      if (item.range) scan(unit, item.range);
      else load(item);
    }
  };
  const exportOf = (unit, name) => {
    load(unit);
    const map = maps.get(unit);
    const exported = map.exportsReadable ? map.exportsOf.get(name) : null;
    if (!exported) { whole(unit); return; }
    if (exported.range) { scan(unit, exported.range); return; }
    if (!named(unit, exported.local)) whole(unit);
  };
  // A name used in `unit`: its declaration, or what its import binds. False when it is neither.
  const named = (unit, name, member) => {
    const map = maps.get(unit);
    if (map.declared.has(name)) { scan(unit, map.declared.get(name)); return true; }
    const bound = map.imports.get(name);
    if (!bound) return false;
    if (bound.whole) whole(bound.target);
    else if (bound.name) exportOf(bound.target, bound.name);
    else if (member) exportOf(bound.target, member);
    else { load(bound.target); whole(bound.target); }
    return true;
  };
  // A `require` inside reached code (a lazy load in a function body): `const { f } = require('./m')` reaches `f` of that module, any
  // other shape all of it — that binding is local, so the identifier pass below cannot follow it. The top-level requires are the
  // module map's imports, followed by name instead. `const { f } = lazyFunctions(() => require('./m'))` (support/lazy-functions.js)
  // binds the same named members, loaded at their first call, so it reaches `f` too.
  const nested = (unit, s, body) => {
    for (const m of body.matchAll(/\brequire\(\s*\)/g)) {
      const at = s + m.index;
      if (maps.get(unit).topRequires.some(([a, b]) => at >= a && at < b)) continue;
      const literal = unit.literals.find((l) => l.kind === 'string' && l.start > at && l.end < at + m[0].length);
      const target = literal ? requireOf(unit, literal.value) : null;
      if (!target) continue;
      const bound = /\{([^{}]*)\}\s*=\s*(?:lazyFunctions\(\s*\(\)\s*=>\s*)?$/.exec(unit.code.slice(Math.max(0, at - 400), at));
      if (bound && !/^\s*\./.test(unit.code.slice(at + m[0].length, at + m[0].length + 4))) {
        for (const part of bound[1].split(',').map((p) => p.split(':')[0].trim()).filter(Boolean)) exportOf(target, part);
      } else { load(target); whole(target); }
    }
  };
  for (const unit of units) if (entries.includes(unit.name)) { load(unit); whole(unit); }
  while (queue.length) {
    const [unit, [s, e]] = queue.shift();
    const body = unit.code.slice(s, e);
    nested(unit, s, body);
    for (const m of body.matchAll(IDENT)) {
      if (KEYWORDS.has(m[1])) continue;
      const after = /^\s*\.\s*([\w$]+)/.exec(body.slice(m.index + m[1].length, m.index + m[1].length + 80));
      named(unit, m[1], after ? after[1] : null);
    }
  }
  // Overlapping ranges (a declaration inside a module also read whole) merged, so each offset is in at most one.
  for (const [unit, list] of ranges) {
    const merged = [];
    for (const [s, e] of [...list].sort((a, b) => a[0] - b[0])) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    ranges.set(unit, merged);
  }
  return ranges;
}

// The innermost function around offset `at` of a unit's code: its name (when it has one), its parameters and its body's range.
function enclosingFunction(unit, at) {
  const { code } = unit;
  let best = null;
  const consider = (name, paramsOpen, bodyStart) => {
    const paramsClose = closing(code, paramsOpen);
    if (paramsClose < 0) return;
    let bodyEnd;
    if (code[bodyStart] === '{') bodyEnd = closing(code, bodyStart) + 1;
    else {
      let depth = 0;
      bodyEnd = code.length;
      for (let k = bodyStart; k < code.length; k += 1) {
        const c = code[k];
        if (c === '(' || c === '[' || c === '{') depth += 1;
        else if (c === ')' || c === ']' || c === '}') { if (depth === 0) { bodyEnd = k; break; } depth -= 1; } else if (depth === 0 && (c === ',' || c === ';')) { bodyEnd = k; break; }
      }
    }
    if (at < bodyStart || at >= bodyEnd) return;
    if (best && bodyStart < best.body[0]) return;
    const params = code.slice(paramsOpen + 1, paramsClose).split(',').map((p) => p.replace(/=[^]*$/, '').trim()).filter(Boolean);
    best = { name, params, body: [bodyStart, bodyEnd] };
  };
  for (const m of code.matchAll(/\bfunction\s*\*?\s*([\w$]*)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    consider(m[1] || null, open, code.indexOf('{', closing(code, open)));
  }
  for (const m of code.matchAll(/(?<=[{,]\s*)(?:async\s+)?([\w$]+)\s*\((?=[^()]*\)\s*\{)/g)) {
    if (KEYWORDS.has(m[1])) continue;
    const open = m.index + m[0].length - 1;
    consider(m[1], open, code.indexOf('{', closing(code, open)));
  }
  for (const m of code.matchAll(/(?:\b(?:const|let|var)\s+([\w$]+)\s*=\s*)?(?:async\s*)?\(([^()]*)\)\s*=>\s*/g)) {
    const open = m.index + m[0].indexOf('(', m[0].indexOf('=') + 1 > 0 && m[1] ? m[0].indexOf('=') : 0);
    const body = m.index + m[0].length;
    consider(m[1] || null, code.indexOf('(', open), body);
  }
  return best;
}

/**
 * The first argument of every `.get(` and `.getAbsolute(` call in the reached code that `isSink` says is a client's, resolved to
 * the literals that make it.
 * @param {object[]} units                  units with `ranges`
 * @param {(unit: object, at: number) => boolean} isPathLiteral  whether a literal starting at `at` is one of the inventory's paths
 * @param {(unit: object, name: string) => object | null} pathBuilder  the literal a function named `name` returns, or null
 * @param {(call: { unit: object, receiver: string, method: string, text: string }) => boolean} isSink  whether the call is a read
 *        (a `.get(` is also every Map's, so the caller decides which receivers are clients)
 * @returns {Array<{ where: string, at: number, receiver: string, text: string, unresolved: string[] }>}
 */
function sinkArguments(units, isPathLiteral, pathBuilder, isSink = () => true) {
  const inUnit = (unit, at) => unit.ranges.some(([s, e]) => at >= s && at < e);
  const out = [];
  // What a function named `name` is passed as parameter `index`, at every call of it in the reached code.
  const callsOf = (name, index) => {
    const found = [];
    const re = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*\\(`, 'g');
    for (const unit of units) {
      for (const m of unit.code.matchAll(re)) {
        if (!inUnit(unit, m.index) || /\bfunction\s*\*?\s*$/.test(unit.code.slice(Math.max(0, m.index - 12), m.index))) continue;
        const span = argumentSpans(unit, m.index + m[0].length - 1)[index];
        if (span) found.push({ unit, span });
      }
    }
    return found;
  };
  const resolveExpr = (unit, [s, e], seen) => {
    const text = unit.src.slice(s, e).trim();
    const start = s + unit.src.slice(s, e).indexOf(text);
    const literal = unit.literals.find((l) => l.start === start && l.end === start + text.length);
    if (literal) return isPathLiteral(unit, literal.start) ? [] : [`${unit.name}: ${text}`];
    // `<path literal>` + '?$select=…': a query appended to a path the first part names. A later part that is not a literal opening a
    // query ('?' or '&') could extend the path, so it leaves the whole expression unresolved.
    const pluses = topLevelPluses(unit.code, start, start + text.length);
    if (pluses.length) {
      const first = [start, pluses[0]];
      const rest = pluses.map((p, i) => [p + 1, i + 1 < pluses.length ? pluses[i + 1] : start + text.length]);
      const queryOnly = rest.every(([a, b]) => {
        const part = unit.src.slice(a, b).trim();
        const at = a + unit.src.slice(a, b).indexOf(part);
        const l = unit.literals.find((x) => x.kind === 'string' && x.start === at && x.end === at + part.length);
        return Boolean(l) && /^[?&]/.test(l.value);
      });
      if (!queryOnly) return [`${unit.name}: ${text.replace(/\s+/g, ' ')}`];
      return resolveExpr(unit, first, seen);
    }
    const call = /^(?:await\s+)?([\w$]+)\(/.exec(text);
    if (call && closing(unit.code, start + text.indexOf('(')) === start + text.length - 1 && pathBuilder(unit, call[1])) return [];
    if (!/^[\w$]+$/.test(text)) return [`${unit.name}: ${text}`];
    const key = `${unit.name}|${start}|${text}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const fn = enclosingFunction(unit, start);
    const scope = fn ? fn.body : [0, unit.src.length];
    const bindings = [];
    const bind = new RegExp(`(?:\\b(?:const|let|var)\\s+|(?<![\\w$.=!<>])\\s*)${text.replace(/\$/g, '\\$')}\\s*=(?![=>])`, 'g');
    for (const m of unit.code.slice(scope[0], scope[1]).matchAll(bind)) {
      const from = scope[0] + m.index + m[0].length;
      bindings.push([from, expressionEnd(unit.code, from)]);
    }
    const unresolved = [];
    for (const b of bindings) unresolved.push(...resolveExpr(unit, b, seen));
    const index = fn ? fn.params.indexOf(text) : -1;
    if (index >= 0) {
      const calls = fn.name ? callsOf(fn.name, index) : [];
      // A `get(url)` that forwards its own argument to another client's `get` (a decorator): its callers are sinks themselves.
      if (fn.name === 'get' || fn.name === 'getAbsolute') return unresolved;
      if (!calls.length) return [...unresolved, `${unit.name}: ${text} (a parameter of ${fn.name || 'an unnamed function'} that no reached call passes)`];
      for (const c of calls) unresolved.push(...resolveExpr(c.unit, c.span, seen));
      return unresolved;
    }
    if (!bindings.length) return [`${unit.name}: ${text} (bound to nothing this reading follows)`];
    return unresolved;
  };
  for (const unit of units) {
    for (const m of unit.code.matchAll(/\.(get|getAbsolute)\s*\(/g)) {
      if (!inUnit(unit, m.index)) continue;
      const span = argumentSpans(unit, m.index + m[0].length - 1)[0];
      if (!span) continue;
      const text = unit.src.slice(span[0], span[1]).trim();
      const receiver = receiverOf(unit.code, m.index);
      if (!isSink({ unit, receiver, method: m[1], text })) continue;
      out.push({ where: unit.name, at: m.index, receiver, text, unresolved: resolveExpr(unit, span, new Set()) });
    }
  }
  return out;
}

// The receiver's last name before `.get(` (`client` of `this.client.get(`), or ''.
function receiverOf(code, at) {
  const m = /([\w$]+)\s*$/.exec(code.slice(Math.max(0, at - 60), at));
  return m ? m[1] : '';
}

// The spans of a call's arguments, from its '(' (top-level commas). Emptiness is judged on the SOURCE: in the scanned code a
// literal is blanked, so an argument that is one literal alone would read as no argument.
function argumentSpans(unit, open) {
  const { code, src } = unit;
  const close = closing(code, open);
  const args = [];
  let depth = 0;
  let from = open + 1;
  for (let k = open + 1; k <= close; k += 1) {
    const c = code[k];
    if (k === close || (depth === 0 && c === ',')) { if (src.slice(from, k).trim()) args.push([from, k]); from = k + 1; continue; }
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
  }
  return args;
}

// The offsets of the '+' signs at bracket depth 0 in `[from, to)` of scanned code (literals are blanked there, so a '+' inside a
// string is not one).
function topLevelPluses(code, from, to) {
  const out = [];
  let depth = 0;
  for (let k = from; k < to; k += 1) {
    const c = code[k];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (depth === 0 && c === '+' && code[k + 1] !== '+' && code[k - 1] !== '+' && code[k + 1] !== '=') out.push(k);
  }
  return out;
}

// Where an expression that starts at `from` ends: the first ';' ',' or unmatched closer at depth 0.
function expressionEnd(code, from) {
  let depth = 0;
  for (let k = from; k < code.length; k += 1) {
    const c = code[k];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return k; depth -= 1; } else if (depth === 0 && (c === ';' || c === ',' || c === '\n')) return k;
  }
  return code.length;
}

module.exports = { reachedRanges, sinkArguments, enclosingFunction, statements };
