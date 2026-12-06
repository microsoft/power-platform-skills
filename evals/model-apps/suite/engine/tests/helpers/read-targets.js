'use strict';
// The read targets app.read's code can request, extracted from the SOURCE (engine/tests/read-policy-inventory.test.js holds the
// read policy to them). Two bodies of code are read, each by what reaches it:
//   the engine  every module engine/operations/app-read.js and the session root reach by `require`, each only in what the entries'
//               code NAMES of it, followed through the requires (read-reach.js): the read steps (engine/read), the feature helpers
//               they call (engine/features), the theme capture (gates/theme-read.js, features/app/app-theme.js's download half) —
//               not the write halves of the same modules (the theme membership work, the app-components writes);
//   the SDK     the vendored SDK core (scripts/vendor/cds-maker-sdk.v2.core.cjs, one minified line), from the members the read
//               facade exposes (read-only-session.js READ_MODEL_APP_SURFACE and THEMED_READ_SURFACE): queryRecords, getSolution,
//               getAppTheme, fetchEntityMetadata, and fetchArtifact/fetchArtifactList for the artifact types the engine names —
//               found by the SDK's own wiring of each member (FACADE_WIRING), then every top-level declaration those reach.
// A request's URL is a string or a template literal; what is extracted is each literal shaped like a Web API path (PATH_LIKE),
// as a PATTERN of text and holes, its holes resolved where the source says what they hold:
//   a hole naming a constant (`/${Is}` with `Is="uxagentprojectfiles"`) or a local const bound to a literal is replaced by it;
//   a hole calling a function whose body returns a literal (`${$r(e)}`, `${metadataEntityPath(logical)}`) is replaced by that
//   literal's pattern;
// and what stays a hole is classified by where it sits: a key (`(${id})`), a quoted name (`'${name}'`), a query glued after the
// path (`/solutions${R(…)}`), or a COMPUTED segment — which the source cannot say, and which the test must account for by name.
// It is a lexical reading (js-scan.js), so it over-approximates: a literal shaped like a path that is not a request (a JSON pointer,
// a write's action) is found too, and the test names each such one as NOT a read.

const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { scanJs, closing } = require('./js-scan.js');
const { reachedRanges } = require('./read-reach.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const ENGINE = path.join(PLUGIN_ROOT, 'engine');
const SDK_CORE = path.join(PLUGIN, 'scripts', 'vendor', 'cds-maker-sdk.v2.core.cjs');
const ENGINE_ENTRIES = Object.freeze(['operations/app-read.js', 'gates/session-root.js', 'gates/theme-read.js']);
// A literal is a candidate request path when its leading text is a resource path: an optional '/', a name, then '(' '/' '?' or
// the end — and it is not a file path (an extension) or prose (a space before the query).
const PATH_LIKE = /^\/?[A-Za-z$][A-Za-z0-9_.$]*(?:[(/?]|$)/;
const FILE_LIKE = /\.(?:js|cjs|json|md|ts|tsx|html|aspx|xml|png|svg)\b/;
const GUID = '00000000-0000-0000-0000-000000000001';

function unitOf(name, file, ranges, plant = null) {
  const read = fs.readFileSync(file, 'utf8');
  const src = plant ? plant(name, read) : read;
  const { code, literals } = scanJs(src);
  return { name, src, code, literals, ranges: ranges || [[0, src.length]] };
}
const inUnit = (unit, at) => unit.ranges.some(([s, e]) => at >= s && at < e);

// Every engine module the entries reach by a relative `require` (an engine module requires nothing outside engine/), each with the
// ranges of it the entries' code reaches (read-reach.js reachedRanges): an entry whole, any other module only in what is named of it.
// `plant(name, source)` may change a module's source before it is read (the test's planted controls).
function engineUnits(entries = ENGINE_ENTRIES, { plant = null } = {}) {
  const units = new Map();
  const requireOf = (file, request) => {
    if (!request.startsWith('.')) return null;
    let next = path.resolve(path.dirname(file), request);
    if (!next.endsWith('.js')) next += '.js';
    return next.startsWith(ENGINE) && fs.existsSync(next) ? next : null;
  };
  const visit = (file) => {
    if (units.has(file)) return;
    const unit = { ...unitOf(path.relative(PLUGIN, file).split(path.sep).join('/'), file, null, plant), file };
    units.set(file, unit);
    for (const l of unit.literals) {
      if (l.kind !== 'string' || !l.value.startsWith('.')) continue;
      if (!/\brequire\(\s*$/.test(unit.code.slice(Math.max(0, l.start - 12), l.start))) continue;
      const next = requireOf(file, l.value);
      if (next) visit(next);
    }
  };
  for (const entry of entries) visit(path.join(ENGINE, entry));
  const all = [...units.values()];
  const reached = reachedRanges(all, entries.map((e) => `engine/${e}`), (unit, request) => units.get(requireOf(unit.file, request)) || null);
  return all.filter((unit) => reached.get(unit).length).map((unit) => ({ ...unit, ranges: reached.get(unit) }));
}

// The SDK's top-level declarations, by name: `function f(…){…}`, `class C{…}`, each binding of a `var|let|const` list.
function topLevel(code) {
  const declared = new Map();
  const n = code.length;
  let i = 0;
  const end = (from) => {
    let depth = 0;
    for (let k = from; k < n; k += 1) {
      const c = code[k];
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') depth -= 1;
      else if (depth === 0 && (c === ',' || c === ';')) return k;
    }
    return n;
  };
  while (i < n) {
    while (i < n && /[\s;]/.test(code[i])) i += 1;
    if (i >= n) break;
    const head = code.slice(i, i + 60);
    let m = /^(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/.exec(head);
    if (m) {
      const body = code.indexOf('{', closing(code, code.indexOf('(', i)));
      const stop = closing(code, body) + 1;
      declared.set(m[1], [i, stop]);
      i = stop;
      continue;
    }
    m = /^class\s+([\w$]+)/.exec(head);
    if (m) {
      const stop = closing(code, code.indexOf('{', i)) + 1;
      declared.set(m[1], [i, stop]);
      i = stop;
      continue;
    }
    m = /^(?:var|let|const)\s+/.exec(head);
    if (m) {
      i += m[0].length;
      for (;;) {
        while (i < n && /\s/.test(code[i])) i += 1;
        const binding = /^([\w$]+)/.exec(code.slice(i, i + 60));
        const stop = end(i);
        if (binding) declared.set(binding[1], [i, stop]);
        i = stop;
        if (code[i] !== ',') break;
        i += 1;
      }
      continue;
    }
    i = Math.max(end(i), i + 1);
  }
  return declared;
}

// The range of method `name` of the object literal bound to `object`, or null.
function methodOf(code, declared, object, name) {
  const [s, e] = declared.get(object) || [];
  if (s === undefined) return null;
  const open = code.indexOf('{', s);
  let depth = 0;
  for (let k = open; k < e; k += 1) {
    const c = code[k];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (depth === 1 && /[{,\s]/.test(code[k - 1]) && new RegExp(`^(?:async\\s+)?${name}\\s*\\(`).test(code.slice(k, k + 24))) {
      const body = code.indexOf('{', closing(code, code.indexOf('(', k)));
      return [k, closing(code, body) + 1];
    }
  }
  return null;
}

// How the SDK wires each facade member to the function that does it, as its source reads (one line of minified code each):
//   queryRecords(e,n){return ti(t,e,n)}   getSolution(e){return Om(t,e)}   getAppTheme(e){return e0(t,e)}
//   fetchEntityMetadataVia(e,n){return this.cache.fetch(e,()=>lI(n,e))}
//   genPage:()=>({adapter:new Pb,api:fR})   (the artifact registry: an artifact's reads are its api's `get`, its list's `list`)
const FACADE_WIRING = Object.freeze({
  queryRecords: /[{,;]queryRecords\([\w$]+,[\w$]+\)\{return ([\w$]+)\(/,
  getSolution: /[{,;]getSolution\([\w$]+\)\{return ([\w$]+)\(/,
  getAppTheme: /[{,;]getAppTheme\([\w$]+\)\{return ([\w$]+)\(/,
  fetchEntityMetadata: /fetchEntityMetadataVia\([\w$]+,[\w$]+\)\{return this\.cache\.fetch\([\w$]+,\(\)=>([\w$]+)\(/,
});
const artifactWiring = (type) => new RegExp(`[{,]${type}:(?:\\(\\)|[\\w$]+|\\([\\w$]+\\))=>\\(\\{adapter:new ([\\w$]+)(?:\\([\\w$]*\\))?,api:([\\w$]+)\\}\\)`);

/**
 * The SDK core's code the read facade reaches, as one unit whose `ranges` are the reached declarations.
 * @param {{ artifacts: string[], lists: string[] }} wanted the artifact types fetched, and those listed
 */
function sdkUnit({ artifacts, lists }) {
  const unit = unitOf('sdk', SDK_CORE);
  const declared = topLevel(unit.code);
  const roots = [];
  const problems = [];
  for (const [member, wiring] of Object.entries(FACADE_WIRING)) {
    const m = wiring.exec(unit.code);
    if (!m || !declared.has(m[1])) problems.push(`the SDK's ${member} is not wired as this inventory reads it`);
    else roots.push(declared.get(m[1]));
  }
  for (const type of new Set([...artifacts, ...lists])) {
    const m = artifactWiring(type).exec(unit.code);
    if (!m) { problems.push(`the SDK registers no artifact type '${type}' as this inventory reads it`); continue; }
    // The adapter is made over the client too (`new _g(t)`), so its class is reached as well.
    if (declared.has(m[1])) roots.push(declared.get(m[1]));
    for (const method of [...(artifacts.includes(type) ? ['get'] : []), ...(lists.includes(type) ? ['list'] : [])]) {
      const range = methodOf(unit.code, declared, m[2], method);
      if (!range) problems.push(`the SDK's '${type}' api has no ${method}`);
      else roots.push(range);
    }
  }
  const reached = new Set();
  const ranges = [];
  const queue = [...roots];
  while (queue.length) {
    const [s, e] = queue.pop();
    ranges.push([s, e]);
    const body = unit.code.slice(s, e);
    // An object literal's key (`{…,ude:"us",…}`, `{nge:"\u2271"}`) names no declaration: the minifier reuses short names freely, so
    // reading a key as a reference reaches whatever a rebuild happens to name alike (a write, a parser nothing on this path calls).
    for (const m of body.matchAll(/(?<![\w$.])(?<=([{,]\s*)?)([A-Za-z_$][\w$]*)(?=(\s*:(?!:))?)/g)) {
      if (m[1] !== undefined && m[3] !== undefined) continue;
      const name = m[2];
      if (declared.has(name) && !reached.has(name)) {
        reached.add(name);
        queue.push(declared.get(name));
      }
    }
  }
  return { ...unit, ranges, declared, problems };
}

// The offset of the first non-space at or after `at` (the scanned code blanks literals to spaces, so this reads the source).
function skipSpace(src, at) {
  let k = at;
  while (k < src.length && /\s/.test(src[k])) k += 1;
  return k;
}

// The source text of a hole, trimmed.
const holeText = (unit, hole) => unit.src.slice(hole.start, hole.end).trim();

// A literal's pattern: text and { hole } parts, holes as their source text.
function patternOf(unit, literal) {
  if (literal.kind === 'string') return [literal.value];
  return literal.parts
    .map((part) => (typeof part === 'string' ? part : { hole: holeText(unit, part) }))
    // A template's parts open and close with text, empty when it opens with a hole (`${e}/X` is ['', {e}, '/X']); drop the empty
    // text so such a literal is seen to open with its hole.
    .filter((part) => part !== '');
}

// The literal a name is bound to where the source binds it once to a literal: an SDK top-level `var X="…"`, or a module-level or
// local `const X = '…'` / `` `…` `` in an engine module. Null when not found or bound otherwise.
function boundLiteral(unit, name) {
  const at = [];
  if (unit.declared && unit.declared.has(name)) {
    const [s] = unit.declared.get(name);
    const m = new RegExp(`^${name.replace(/\$/g, '\\$')}\\s*=(?!=)`).exec(unit.src.slice(s, s + 40));
    if (m) at.push(skipSpace(unit.src, s + m[0].length));
  } else {
    const re = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*=(?!=)`, 'g');
    for (const m of unit.code.matchAll(re)) at.push(skipSpace(unit.src, m.index + m[0].length));
  }
  if (at.length !== 1) return null;
  const literal = unit.literals.find((l) => l.start === at[0]);
  if (!literal) return null;
  const after = unit.code.slice(literal.end, literal.end + 2).trimStart();
  return after === '' || /^[;,\n)]/.test(after) ? literal : null;
}

// The literal a function returns, when its body is `return <literal>` alone (a path builder).
function returnedLiteral(unit, name) {
  let start = -1;
  if (unit.declared && unit.declared.has(name)) start = unit.declared.get(name)[0];
  else {
    const m = new RegExp(`\\bfunction\\s+${name.replace(/\$/g, '\\$')}\\s*\\(`).exec(unit.code);
    if (m) start = m.index;
  }
  if (start < 0) return null;
  const body = unit.code.indexOf('{', closing(unit.code, unit.code.indexOf('(', start)));
  const m = /^\{\s*return\b/.exec(unit.code.slice(body, body + 40));
  if (!m) return null;
  const literal = unit.literals.find((l) => l.start === skipSpace(unit.src, body + m[0].length));
  if (!literal) return null;
  return /^\s*;?\s*\}/.test(unit.code.slice(literal.end, closing(unit.code, body) + 1)) ? literal : null;
}

// The SDK's OData query builder (`/solutions${R(…)}`). The minifier renames it with every SDK update (`R` became `S`), so it is
// found by its one fixed caller, queryRecords' options builder: `function x(t){return t?.fetchXml?<builder>([["fetchXml",…` .
// null when that body changes, so a caller fails rather than walking with a stale name.
const queryBuilders = new WeakMap();
function sdkQueryBuilder(sdk) {
  if (!queryBuilders.has(sdk)) {
    const m = /function [\w$]+\(t\)\{return t\?\.fetchXml\?([\w$]+)\(/.exec(sdk.src);
    queryBuilders.set(sdk, m ? m[1] : null);
  }
  return queryBuilders.get(sdk);
}

// Replace each hole the source resolves (a bound constant, a path builder's return), to a depth of three.
function resolve(units, unit, pattern, depth = 0) {
  if (depth > 3) return pattern;
  // The SDK's OData query builder returns a computed query, never a path literal, so it is never looked through.
  const builder = unit.name === 'sdk' ? sdkQueryBuilder(unit) : null;
  const out = [];
  for (const part of pattern) {
    if (typeof part === 'string') { out.push(part); continue; }
    const name = /^[A-Za-z_$][\w$]*$/.test(part.hole) ? part.hole : null;
    const call = /^(?:await\s+)?([A-Za-z_$][\w$]*)\(/.exec(part.hole);
    let literal = null;
    let owner = unit;
    // A NAME is looked up in its own module only (a local such as `cast` in one module says nothing of another's); a CALL may be of a
    // path builder another engine module exports (`metadataEntityPath`), so it is looked up across them.
    const look = (find, across) => {
      literal = find(unit);
      if (!literal && across && unit.name !== 'sdk') {
        for (const other of units) {
          if (other === unit || other.name === 'sdk') continue;
          literal = find(other);
          if (literal) { owner = other; break; }
        }
      }
    };
    if (name) look((u) => boundLiteral(u, name), false);
    else if (call && call[1] !== builder) look((u) => returnedLiteral(u, call[1]), true);
    if (literal) out.push(...resolve(units, owner, patternOf(owner, literal), depth + 1));
    else out.push(part);
  }
  // Join adjacent text.
  return out.reduce((acc, part) => {
    if (typeof part === 'string' && typeof acc[acc.length - 1] === 'string') acc[acc.length - 1] += part;
    else acc.push(part);
    return acc;
  }, []);
}

/**
 * Every literal of `units` shaped like a request path, its holes resolved.
 * @returns {Array<{ where: string, at: number, text: string, pattern: Array<string|{hole: string}> }>}
 */
function pathCandidates(units) {
  const found = [];
  for (const unit of units) {
    for (const literal of unit.literals) {
      if (!inUnit(unit, literal.start)) continue;
      const raw = patternOf(unit, literal);
      const pattern = resolve(units, unit, raw);
      const lead = typeof pattern[0] === 'string' ? pattern[0] : '';
      const text = show(pattern);
      // A literal that opens with a hole is a candidate only when the text after its leading holes continues a resource path: a
      // named segment (`${x}/Attributes`), a key (`${set}(…)`) or a query (`${path}?$select=…`) — not a key joiner (`${a}/${b}`),
      // a scheme (`${protocol}//…`) or prose. A '/' followed only by holes (`/${set}${query}`) is one too.
      const opensWithHole = typeof pattern[0] !== 'string' || (lead === '/' && pattern.length > 1);
      const firstText = pattern.slice(1).find((p) => typeof p === 'string');
      const pathy = opensWithHole
        ? (firstText !== undefined && /^(?:\/[A-Za-z][\w.]*(?:[(/?]|$)|\(|\?\$)/.test(firstText))
          || (lead === '/' && pattern.slice(1).every((p) => typeof p !== 'string'))
        : PATH_LIKE.test(lead) && (lead.startsWith('/') || /[(?]/.test(lead));
      if (!pathy || FILE_LIKE.test(text) || proseBeforeQuery(pattern)) continue;
      found.push({ where: unit.name, at: literal.start, text, pattern });
    }
  }
  return found;
}

const show = (pattern) => pattern.map((p) => (typeof p === 'string' ? p : `\${${p.hole}}`)).join('');

// Whether the pattern's TEXT before its query holds whitespace (prose, not a path). A hole's source may hold spaces (`${f(a, b)}`).
function proseBeforeQuery(pattern) {
  for (const part of pattern) {
    if (typeof part !== 'string') continue;
    const q = part.indexOf('?');
    if (/\s/.test(q < 0 ? part : part.slice(0, q))) return true;
    if (q >= 0) return false;
  }
  return false;
}

/**
 * The URL path (after the API root, no query) a pattern stands for, its key and name holes filled — or the reason it cannot say.
 * A hole glued after a path (`/solutions${R(…)}`, `/webresourceset${query}`) is its query; a hole that is a whole path segment or
 * part of one is COMPUTED, and is answered from `computed` (the test's accounting: hole text -> what it stands for). The holes read
 * as a query are returned in `queries`, so the test can hold each one to a query builder it names: a hole after a path is a query
 * only by its place, and a name holding `/Keys?…` there would otherwise extend the path unseen.
 * @returns {{ paths: string[], queries: string[] } | { computed: string }}
 */
function pathsOf(pattern, computed = () => null) {
  let variants = [''];
  const queries = [];
  for (let k = 0; k < pattern.length; k += 1) {
    const part = pattern[k];
    if (typeof part === 'string') {
      const q = part.indexOf('?');
      if (q >= 0) { variants = variants.map((v) => v + part.slice(0, q)); break; }
      variants = variants.map((v) => v + part);
      continue;
    }
    const before = variants[0];
    const after = typeof pattern[k + 1] === 'string' ? pattern[k + 1] : '';
    if (/'$/.test(before) && after.startsWith("'")) { variants = variants.map((v) => `${v}x`); continue; }
    if (/\($/.test(before) && after.startsWith(')') && !/=$/.test(before)) {
      const stands = computed(part.hole, before);
      variants = stands ? variants.flatMap((v) => stands.map((s) => v + s)) : variants.map((v) => v + GUID);
      continue;
    }
    if (/[A-Za-z0-9)]$/.test(before) && (after === '' || after.startsWith('?')) && /(?:^|[^/])$/.test(before) && before !== '/' && before !== '') {
      const stands = computed(part.hole, before);
      if (stands) { variants = variants.flatMap((v) => stands.map((s) => v + s)); continue; }
      queries.push(part.hole);
      break; // the query
    }
    const stands = computed(part.hole, before);
    if (!stands) return { computed: part.hole };
    variants = variants.flatMap((v) => stands.map((s) => v + s));
  }
  return { paths: [...new Set(variants.map((v) => v.replace(/^\//, '')))], queries };
}

/** The literal (or the source text) of argument `index` of every call `name(` in `units`, with where it is. */
function callArguments(units, name, index, { member = false } = {}) {
  const out = [];
  const re = new RegExp(`${member ? '\\.' : '(?<![\\w$.])'}${name.replace(/\$/g, '\\$')}\\s*\\(`, 'g');
  for (const unit of units) {
    for (const m of unit.code.matchAll(re)) {
      if (!inUnit(unit, m.index)) continue;
      // The declaration `function name(…)` is not a call.
      if (/\bfunction\s*\*?\s*$/.test(unit.code.slice(Math.max(0, m.index - 12), m.index))) continue;
      const open = m.index + m[0].length - 1;
      const close = closing(unit.code, open);
      // Split the argument list at its top-level commas.
      const args = [];
      let depth = 0;
      let from = open + 1;
      for (let k = open + 1; k <= close; k += 1) {
        const c = unit.code[k];
        if (k === close || (depth === 0 && c === ',')) { args.push([from, k]); from = k + 1; continue; }
        if (c === '(' || c === '[' || c === '{') depth += 1;
        else if (c === ')' || c === ']' || c === '}') depth -= 1;
      }
      const span = args[index];
      if (!span) continue;
      const text = unit.src.slice(span[0], span[1]).trim();
      const literal = unit.literals.find((l) => l.start >= span[0] && l.end <= span[1] && unit.src.slice(span[0], l.start).trim() === '' && unit.src.slice(l.end, span[1]).trim() === '');
      out.push({ where: unit.name, at: m.index, text, value: literal && literal.kind === 'string' ? literal.value : null });
    }
  }
  return out;
}

/** The query option names (`$select`, …) the units write, from their literals. */
function queryOptionNames(units) {
  const names = new Set();
  for (const unit of units) {
    for (const literal of unit.literals) {
      if (!inUnit(unit, literal.start)) continue;
      for (const part of literal.kind === 'string' ? [literal.value] : literal.parts.filter((p) => typeof p === 'string')) {
        for (const m of part.matchAll(/(?:^|[?&])(\$[a-z]+)=/g)) names.add(m[1]);
        if (/^\$[a-z]+$/.test(part)) names.add(part);
      }
    }
  }
  return names;
}

/** The string a name is bound to (see boundLiteral), or null. */
function boundString(unit, name) {
  const literal = boundLiteral(unit, name);
  return literal && literal.kind === 'string' ? literal.value : null;
}

/** The SDK's top-level declaration that holds offset `at`: { name, start, end }, or null. */
function declarationAt(unit, at) {
  for (const [name, [start, end]] of unit.declared || []) if (at >= start && at < end) return { name, start, end };
  return null;
}

/** The parameter names of a declared function (`async function sI(t,e,n,r){…}` -> ['t','e','n','r']), or []. */
function parametersOf(unit, declaration) {
  const m = /^(?:async\s+)?function\s*\*?\s*[\w$]+\s*\(([^)]*)\)/.exec(unit.src.slice(declaration.start, declaration.start + 200));
  return m ? m[1].split(',').map((p) => p.trim()).filter(Boolean) : [];
}

/** An expression's source text as a pattern, its names and path builders resolved as a literal's holes are. */
const resolvedText = (units, unit, text) => resolve(units, unit, [{ hole: text }]);

module.exports = {
  engineUnits, sdkUnit, pathCandidates, pathsOf, callArguments, queryOptionNames, boundString, declarationAt, parametersOf, resolvedText,
  returnedLiteral, sdkQueryBuilder, show, ENGINE_ENTRIES, GUID,
};
