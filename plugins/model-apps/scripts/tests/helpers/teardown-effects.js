'use strict';
// The effectful calls of the teardown runner that the run guard does not mediate, derived from the source rather than listed from
// memory (the technique of engine/tests/helpers/hand-off-points.js). scripts/tests/teardown-run-guard.test.js requires this to find
// none, so an edit that adds a raw send, read, publish or workspace write to lib/sdk-teardown.js outside `guard.effect(…)` fails it.
//
// Guarded regions — where an effectful call may stand:
//   - the argument list of `guard.effect(…)`;
//   - the `KIND_HANDLERS = { … }` table and the `GUARDED_HANDLERS = { … }` table (the handlers a guarded SDK's run uses in their place,
//     made by engine/teardown/guarded.js, through `teardownHandlers` into the run guard): their resolvers and deleters are called only as `handler.resolve(…)`, `handler.del(…)` and
//     `handler.confirmAbsent(…)`, and each such call is itself a site below, so it must stand inside `guard.effect(…)`;
//   - the body of a CONTAINED top-level function: one this module does not export and that is named only inside guarded regions
//     (a greatest fixpoint — a helper only a handler or another contained helper calls is contained too).
// Effectful sites — each must stand in a guarded region:
//   - a member call on the SDK: `sdk.x(…)`, `sdk.dataverse.x(…)`;
//   - a handler's own call: `.resolve(…)`, `.del(…)`, `.confirmAbsent(…)` (not `Promise.resolve`);
//   - any mention — a call, or the function passed on as a value — of a name imported from an EFFECT module (one that reads or
//     writes the environment or the workspace), unless it is on the reasoned PURE allow-list;
//   - a call of a function defined elsewhere that is handed the SDK (`f(sdk, …)`), as it may send with it, unless it is on PURE.
// Read from tokens (scripts/tests/helpers/architecture.js tokenize), so a name in a comment or a string is not a site.
const fs = require('node:fs');
const path = require('node:path');
const { tokenize } = require('./architecture.js');

// The modules lib/sdk-teardown.js imports whose functions read or write the environment or the workspace.
const EFFECT_MODULES = [
  './page-ownership-records.js', '../../engine/features/forms/page-reference-guard.js', '../../engine/features/app/app-sitemap-dangling.js', './managed-standalone-fence.js',
  '../../engine/teardown/reset-publishes.js', '../../engine/teardown/page-preview.js',
  '../../engine/features/app/app-components.js', '../../engine/features/app/sitemap-pages.js', '../../engine/features/dashboards/dashboard-lookup.js',
  '../../engine/features/forms/form-lookup.js', '../../engine/features/forms/systemform-published.js', '../../engine/features/security/role-lookup.js',
  // The guarded handlers' bodies: named only inside the GUARDED_HANDLERS table, and called only as handlers are; and the main
  // form's stock-default restore, which writes, named only inside the handler tables.
  '../../engine/teardown/guarded.js', '../../engine/teardown/stock-main-form.js',
];

// The entries are require specifiers as lib/sdk-teardown.js writes them, matched as text, so an entry left at a module's old
// path after a move matches nothing and silently takes that module's functions out of the scan (the move tool rewrites
// `require` lines, and only lists a string like these). Every entry must name a file that exists, or loading this helper throws.
const RUNNER_DIR = path.join(__dirname, '..', '..', 'lib');
function missingEffectModules(list = EFFECT_MODULES) {
  return list.filter((mod) => !fs.existsSync(path.resolve(RUNNER_DIR, mod)));
}
const missing = missingEffectModules();
if (missing.length) throw new Error(`teardown-effects.js: EFFECT_MODULES names ${missing.join(', ')}, which lib/sdk-teardown.js cannot import (moved or removed?): point each entry at the module's current path`);

// Names imported from an effect module, or handed the SDK, that are pure: each takes data and returns data, sending, reading and writing nothing.
const PURE = new Map([
  ['formText', 'renders a form\'s XML to text for the reference search; no I/O'],
  ['roleBuClause', 'builds an OData filter clause from a business-unit id; no I/O'],
  ['navigationProof', 'judges an already-read sitemap against a page id; no I/O'],
  ['danglingSitemapOf', 'reads an already-classified error for the sitemap it names; no I/O'],
  ['canBatchResetDefaultViewPublishes', 'reads whether the SDK object exposes the batch publish; calls nothing'],
  ['recordDeferredResetPublish', 'appends an entity name to the run\'s in-memory queue; no I/O'],
  ['warnStoppedResetPublishes', 'turns the in-memory queue into warning text after a stop; sends nothing'],
  ['dryRunFormBlockers', 'reads only through the form scan it is handed, which the runner wraps in guard.effect; sends nothing itself'],
  ['previewLines', 'turns the plan and the page resolutions already read into the preview\'s lines; no I/O'],
  ['guardedDeletesOf', 'reads a symbol the compat SDK set on itself (engine/compat/push-result.js); calls nothing on it, sends nothing'],
]);
const HANDLER_CALLS = new Set(['resolve', 'del', 'confirmAbsent']);
const NOT_CALLS = new Set(['async', 'function', 'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'void', 'in', 'of', 'instanceof']);

const punct = (t, v) => !!t && t.type === 'punct' && t.value === v;
const name = (t, v) => !!t && t.type === 'name' && (v === undefined || t.value === v);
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

// `const { a, b: c } = require('m')` → { names: { local name: module }, at: the token indices of the declarations }.
function importsOf(tokens) {
  const out = new Map();
  const at = [];
  for (let k = 0; k < tokens.length; k++) {
    if (!name(tokens[k], 'const') || !punct(tokens[k + 1], '{')) continue;
    const end = closer(tokens, k + 1);
    if (!punct(tokens[end + 1], '=') || !name(tokens[end + 2], 'require') || !punct(tokens[end + 3], '(') || !tokens[end + 4] || tokens[end + 4].type !== 'string') continue;
    at.push([k, end]);
    for (let j = k + 2; j < end; j++) {
      if (!name(tokens[j])) continue;
      if (punct(tokens[j + 1], ':')) continue; // `b: c` — the local name is c
      out.set(tokens[j].value, tokens[end + 4].value);
    }
  }
  return { names: out, at };
}

// Top-level `function f(…) { … }` (async or not): { name, head, start, end } — head is the name token, start..end the body.
function topFunctions(tokens) {
  const defs = [];
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].depth !== 0 || !name(tokens[k], 'function') || !name(tokens[k + 1]) || !punct(tokens[k + 2], '(')) continue;
    const body = closer(tokens, k + 2) + 1;
    defs.push({ name: tokens[k + 1].value, head: k + 1, start: body, end: closer(tokens, body) });
  }
  return defs;
}

function exportedNames(tokens) {
  const out = new Set();
  for (let k = 0; k < tokens.length; k++) {
    if (name(tokens[k], 'module') && punct(tokens[k + 1], '.') && name(tokens[k + 2], 'exports') && punct(tokens[k + 3], '=') && punct(tokens[k + 4], '{')) {
      const end = closer(tokens, k + 4);
      for (let j = k + 5; j < end; j++) if (name(tokens[j])) out.add(tokens[j].value);
    }
  }
  return out;
}

/**
 * The effectful sites of `src` outside every guarded region: [{ line, site, in }], empty when the run guard mediates them all.
 * @param {string} src lib/sdk-teardown.js (or a planted copy of it)
 */
function unguardedEffects(src) {
  const tokens = tokenize(src);
  const { names: imports, at: declarations } = importsOf(tokens);
  const sinks = new Set([...imports].filter(([local, mod]) => EFFECT_MODULES.includes(mod) && !PURE.has(local)).map(([local]) => local));
  const fns = topFunctions(tokens);
  const local = new Set(fns.map((f) => f.name));
  const exported = exportedNames(tokens);

  const spans = [];
  for (let k = 0; k < tokens.length; k++) {
    if (name(tokens[k], 'guard') && punct(tokens[k + 1], '.') && name(tokens[k + 2], 'effect') && punct(tokens[k + 3], '(')) spans.push([k + 3, closer(tokens, k + 3)]);
    if (name(tokens[k], 'KIND_HANDLERS') && punct(tokens[k + 1], '=') && punct(tokens[k + 2], '{')) spans.push([k + 2, closer(tokens, k + 2)]);
    if (name(tokens[k], 'GUARDED_HANDLERS') && punct(tokens[k + 1], '=') && punct(tokens[k + 2], '{')) spans.push([k + 2, closer(tokens, k + 2)]);
  }
  const inSpans = (k, list) => list.some(([a, b]) => k >= a && k <= b);
  // A greatest fixpoint: start from every unexported function, drop one named anywhere outside the guarded regions, repeat.
  let contained = new Set(fns.filter((f) => !exported.has(f.name)).map((f) => f.name));
  for (let changed = true; changed;) {
    changed = false;
    const regions = [...spans, ...fns.filter((f) => contained.has(f.name)).map((f) => [f.head, f.end])];
    for (const f of fns) {
      if (!contained.has(f.name)) continue;
      const outside = tokens.some((t, k) => name(t, f.name) && k !== f.head && !punct(tokens[k - 1], '.') && !inSpans(k, regions));
      if (outside) { contained.delete(f.name); changed = true; }
    }
  }
  contained = new Set(contained);
  const guarded = [...spans, ...fns.filter((f) => contained.has(f.name)).map((f) => [f.start, f.end])];
  const enclosing = (k) => (fns.find((f) => k >= f.head && k <= f.end) || { name: '(module)' }).name;

  const found = [];
  const report = (k, site) => { if (!inSpans(k, guarded) && !inSpans(k, declarations)) found.push({ line: tokens[k].line, site, in: enclosing(k) }); };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name') continue;
    const member = punct(tokens[k - 1], '.') || punct(tokens[k - 1], '?.');
    if (t.value === 'sdk' && !member && punct(tokens[k + 1], '.')) {
      let j = k + 1;
      while (punct(tokens[j], '.') && name(tokens[j + 1])) j += 2;
      if (punct(tokens[j], '(')) report(k, `sdk.${tokens.slice(k + 2, j).filter((x) => x.type === 'name').map((x) => x.value).join('.')}(…)`);
      continue;
    }
    if (member && HANDLER_CALLS.has(t.value) && punct(tokens[k + 1], '(') && !name(tokens[k - 2], 'Promise')) { report(k, `.${t.value}(…)`); continue; }
    if (!member && sinks.has(t.value) && !punct(tokens[k + 1], ':')) { report(k, `${t.value}`); continue; }
    // A function defined elsewhere handed the SDK: `f(sdk, …)` or `x.f(sdk, …)`.
    if (punct(tokens[k + 1], '(') && !local.has(t.value) && !HANDLER_CALLS.has(t.value) && !sinks.has(t.value) && !NOT_CALLS.has(t.value) && !PURE.has(t.value)) {
      const end = closer(tokens, k + 1);
      const d = tokens[k + 1].depth + 1;
      if (tokens.slice(k + 2, end).some((x) => name(x, 'sdk') && x.depth === d && !punct(tokens[tokens.indexOf(x) - 1], '.'))) report(k, `${t.value}(sdk, …)`);
    }
  }
  return found;
}

module.exports = { unguardedEffects, missingEffectModules, EFFECT_MODULES, PURE };
