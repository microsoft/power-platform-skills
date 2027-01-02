'use strict';
// The effectful calls of the teardown runner that the run guard does not mediate, derived from the source rather than listed from
// memory (the technique of engine/tests/helpers/hand-off-points.js). scripts/tests/teardown/teardown-run-guard.test.js requires this to find
// none, so an edit that adds a raw send, read, publish or workspace write outside `guard.effect(…)` fails it. The runner is three files
// (RUNNERS): the Node binding (host/sdk-teardown.js), which hands the pure halves their Node ports; the steps (engine/teardown/apply.js),
// which make their handlers and step loop in a factory; and the run around them (engine/teardown/run.js, runTeardown), made in a factory
// over the steps, the managed fence and the held default views as ports (FACTORY names both factories). Each is scanned on its own.
//
// Guarded regions — where an effectful call may stand:
//   - the argument list of `guard.effect(…)`, or of `guard.undo(…)`, which puts back what the run itself changed (the form it emptied);
//   - the argument list of a FACTORY call (`createTeardownRun({ fence: { open: … } })`): a port handed over is called where the factory
//     calls it, and that file is scanned for it (a PORT_SITES call below);
//   - the `KIND_HANDLERS = { … }` table and the `GUARDED_HANDLERS = { … }` table (the handlers a guarded SDK's run uses in their place,
//     made by engine/teardown/guarded.js, through `teardownHandlers` into the run guard): their resolvers and deleters are called only as `handler.resolve(…)`, `handler.del(…)` and
//     `handler.confirmAbsent(…)`, and each such call is itself a site below, so it must stand inside `guard.effect(…)`;
//   - the body of a CONTAINED top-level function: one this module does not export and that is named only inside guarded regions
//     (a greatest fixpoint — a helper only a handler or another contained helper calls is contained too). A function declared directly
//     in the factory's body counts as top-level, and the names the factory returns as exported; the factory itself is never contained.
// Effectful sites — each must stand in a guarded region:
//   - a member call on the SDK: `sdk.x(...)`, `sdk.dataverse.x(...)`, or one where the SDK places the member, `familiesOf(sdk).records.x(...)`
//     (engine/support/sdk-families.js; `familiesOf(sdk)` alone reads the families and calls nothing, as `sdk.x` alone does);
//   - a handler's own call: `.resolve(…)`, `.del(…)`, `.confirmAbsent(…)` (not `Promise.resolve`);
//   - a call of an effectful port the run's factory takes (PORT_SITES): `fence.open(…)`, `views.stopHeld(…)`;
//   - any mention — a call, or the function passed on as a value — of a name imported from an EFFECT module (one that reads or
//     writes the environment or the workspace), or destructured from what a function imported from one returns
//     (`const { a } = createX(ports)`), unless it is on the reasoned PURE allow-list;
//   - a call of a function defined elsewhere that is handed the SDK (`f(sdk, …)`), as it may send with it, unless it is on PURE.
// Read from tokens (scripts/tests/helpers/architecture.js tokenize), so a name in a comment or a string is not a site.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { tokenize } = require('./architecture.js');

// The modules the runner's files import whose functions read or write the environment or the workspace, by their path in the plugin.
const EFFECT_MODULES = [
  'engine/state/page-ownership-records.js', 'scripts/host/page-ownership-records.js', 'engine/features/forms/page-reference-guard.js', 'engine/features/app/app-sitemap-dangling.js', 'scripts/host/managed-standalone-fence.js',
  'engine/teardown/reset-publishes.js', 'engine/teardown/page-preview.js',
  'engine/managed/app-components.js', 'engine/features/app/sitemap-pages.js', 'engine/features/dashboards/dashboard-lookup.js',
  'engine/features/forms/form-lookup.js', 'engine/managed/systemform-published.js', 'engine/features/security/role-lookup.js',
  // The guarded handlers' bodies: named only inside the GUARDED_HANDLERS table, and called only as handlers are.
  'engine/teardown/guarded.js',
  // What a table's last main form shows, which it reads, and the form it may write, through the guard it is handed.
  'engine/teardown/last-forms.js',
  // A lookup on stock views, which it reads and writes, named only inside the handler table.
  'engine/teardown/stock-view-lookup.js',
  // The delete of a business rule's row, which reads the row before it sends it again: named only inside the handler table.
  'engine/teardown/rule-delete.js',
  // What becomes of a flow whose delete did not go through, which reads and writes its row, named only inside the handler table.
  'engine/teardown/flow-ends.js',
];

// The files of the runner, by their path in the plugin: the binding first, then the pure halves it binds.
const RUNNERS = ['scripts/host/sdk-teardown.js', 'engine/teardown/apply.js', 'engine/teardown/run.js'];
// The pure halves' factories: the functions declared directly in a factory's body are the module's own, and what it returns is its surface.
const FACTORY = Object.freeze(['createTeardownApply', 'createTeardownRun']);
// The run's ports that read the workspace (engine/teardown/run.js): each call is an effect. Its `apply` port is the steps, whose own
// effects are scanned in engine/teardown/apply.js.
const PORT_SITES = new Map([
  ['fence', 'reads the managed debt of the app\'s workspace'],
  ['views', 'reads the default views a build holds, and may stop the run'],
]);

// An import is matched by the file its require specifier names, resolved from the scanned file, so a module moved to another folder
// is still seen from either runner file. Every entry must name a file that exists, or loading this helper throws: an entry left at a
// module's old path after a move would match nothing and silently take that module's functions out of the scan.
const PLUGIN_ROOT = path.join(MODEL_APPS_PLUGIN_ROOT);
function missingEffectModules(list = EFFECT_MODULES) {
  return list.filter((mod) => !fs.existsSync(path.join(PLUGIN_ROOT, mod)));
}
const missing = [...missingEffectModules(), ...missingEffectModules(RUNNERS)];
if (missing.length) throw new Error(`teardown-effects.js: EFFECT_MODULES or RUNNERS names ${missing.join(', ')}, which does not exist (moved or removed?): point each entry at the module's current path`);
const resolveFrom = (file, specifier) => (specifier.startsWith('.') ? path.posix.join(path.posix.dirname(file), specifier) : specifier);

// Names imported from an effect module, or handed the SDK, that are pure: each takes data and returns data, sending, reading and writing nothing.
const PURE = new Map([
  ['lastFormsOf', 'makes the object whose `refused` reads and writes, a call that stands in `guard.effect`; making it does no I/O'],
  ['resetHolds', 'makes the question asked before a table is written or published, a call that stands in `guard.effect`; making it does no I/O'],
  ['formText', 'renders a form\'s XML to text for the reference search; no I/O'],
  ['roleBuClause', 'builds an OData filter clause from a business-unit id; no I/O'],
  ['navigationProof', 'judges an already-read sitemap against a page id; no I/O'],
  ['danglingSitemapOf', 'reads an already-classified error for the sitemap it names; no I/O'],
  ['canBatchResetDefaultViewPublishes', 'reads whether the SDK object exposes the batch publish; calls nothing'],
  ['recordDeferredResetPublish', 'appends an entity name to the run\'s in-memory queue; no I/O'],
  ['warnStoppedResetPublishes', 'turns the in-memory queue into warning text after a stop; sends nothing'],
  ['dryRunFormBlockers', 'reads only through the form scan it is handed, which the runner wraps in guard.effect; sends nothing itself'],
  ['headingOf', 'picks the words a page step stands under, from the step and how many of its pages are kept; no I/O'],
  ['previewLines', 'turns the plan and the page resolutions already read into the preview\'s lines; no I/O'],
  ['guardedDeletesOf', 'reads a symbol the compat SDK set on itself (engine/transport/push-result.js); calls nothing on it, sends nothing'],
  ['guardedDeletes', 'the run\'s marks port: guardedDeletesOf handed in by the binding (engine/teardown/run.js); calls nothing on the SDK, sends nothing'],
  ['stillGone', 'judges what the find of a step already answered against the tables read as gone; no I/O'],
  ['goneTables', 'keeps what a read said of a table, and moves the step of a table read as gone behind the rest of the plan; no I/O'],
  ['foundAfterAll', 'makes the error a step stops with; no I/O'],
  ['flowEnds', 'makes what ends a flow\'s failed delete, over the two readings of an error it is handed; what it returns is a sink'],
  ['createPageOwnershipRecords', 'makes the record functions over the ports it is handed, reading and writing nothing itself; what it returns is a sink'],
]);
// Imports in PURE that make functions over ports: what they return reads or writes, so each name destructured from it is a sink.
const MAKERS = new Set(['createPageOwnershipRecords', 'flowEnds']);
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

// `const { a, b: c } = require('m')` → { names: { local name: module specifier }, at: the token indices of the declarations }. Also
// `const { a } = f(…)` for an `f` in MAKERS imported so: its names are taken from the same module, as the functions its maker makes.
function importsOf(tokens) {
  const out = new Map();
  const at = [];
  const destructured = (k, end, mod, last = end) => {
    at.push([k, last]);
    for (let j = k + 2; j < end; j++) {
      if (!name(tokens[j])) continue;
      if (punct(tokens[j + 1], ':')) continue; // `b: c` — the local name is c
      out.set(tokens[j].value, mod);
    }
  };
  for (let k = 0; k < tokens.length; k++) {
    if (!name(tokens[k], 'const') || !punct(tokens[k + 1], '{')) continue;
    const end = closer(tokens, k + 1);
    if (!punct(tokens[end + 1], '=') || !name(tokens[end + 2], 'require') || !punct(tokens[end + 3], '(') || !tokens[end + 4] || tokens[end + 4].type !== 'string') continue;
    destructured(k, end, tokens[end + 4].value);
  }
  for (let k = 0; k < tokens.length; k++) {
    if (!name(tokens[k], 'const') || !punct(tokens[k + 1], '{')) continue;
    const end = closer(tokens, k + 1);
    if (!punct(tokens[end + 1], '=') || !name(tokens[end + 2]) || !punct(tokens[end + 3], '(') || !MAKERS.has(tokens[end + 2].value) || !out.has(tokens[end + 2].value)) continue;
    destructured(k, end, out.get(tokens[end + 2].value), closer(tokens, end + 3));
  }
  return { names: out, at };
}

// The body of the top-level `function <FACTORY>(…) { … }`: [first, last] token indices, or null when the file has none.
function factoryBody(tokens) {
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].depth !== 0 || !name(tokens[k], 'function') || !name(tokens[k + 1]) || !FACTORY.includes(tokens[k + 1].value) || !punct(tokens[k + 2], '(')) continue;
    const open = closer(tokens, k + 2) + 1;
    return [open, closer(tokens, open)];
  }
  return null;
}

// Top-level `function f(…) { … }` (async or not), and each declared directly in the factory's body: { name, head, start, end } — head
// is the name token, start..end the body.
function topFunctions(tokens) {
  const defs = [];
  const body = factoryBody(tokens);
  const inner = body ? tokens[body[0] + 1].depth : -1;
  for (let k = 0; k < tokens.length; k++) {
    const top = tokens[k].depth === 0 || (body !== null && k > body[0] && k < body[1] && tokens[k].depth === inner);
    if (!top || !name(tokens[k], 'function') || !name(tokens[k + 1]) || !punct(tokens[k + 2], '(')) continue;
    const start = closer(tokens, k + 2) + 1;
    defs.push({ name: tokens[k + 1].value, head: k + 1, start, end: closer(tokens, start) });
  }
  return defs;
}

// The names of `module.exports = { … }`, and of the factory's own `return { … }`.
function exportedNames(tokens) {
  const out = new Set();
  const body = factoryBody(tokens);
  const inner = body ? tokens[body[0] + 1].depth : -1;
  for (let k = 0; k < tokens.length; k++) {
    let open = -1;
    if (name(tokens[k], 'module') && punct(tokens[k + 1], '.') && name(tokens[k + 2], 'exports') && punct(tokens[k + 3], '=') && punct(tokens[k + 4], '{')) open = k + 4;
    if (body !== null && k > body[0] && k < body[1] && tokens[k].depth === inner && name(tokens[k], 'return') && punct(tokens[k + 1], '{')) open = k + 1;
    if (open < 0) continue;
    const end = closer(tokens, open);
    for (let j = open + 1; j < end; j++) if (name(tokens[j])) out.add(tokens[j].value);
  }
  return out;
}

/**
 * The effectful sites of `src` outside every guarded region: [{ line, site, in }], empty when the run guard mediates them all.
 * @param {string} src one of the runner's files (or a planted copy of it)
 * @param {string} file its path in the plugin (one of RUNNERS), which its require specifiers are resolved from
 */
function unguardedEffects(src, file) {
  if (!RUNNERS.includes(file)) throw new Error(`teardown-effects.js: unguardedEffects needs the scanned file's path, one of ${RUNNERS.join(', ')}`);
  const tokens = tokenize(src);
  const { names: imports, at: declarations } = importsOf(tokens);
  const sinks = new Set([...imports].filter(([local, mod]) => EFFECT_MODULES.includes(resolveFrom(file, mod)) && !PURE.has(local)).map(([local]) => local));
  const fns = topFunctions(tokens);
  const local = new Set(fns.map((f) => f.name));
  const exported = exportedNames(tokens);

  const spans = [];
  for (let k = 0; k < tokens.length; k++) {
    if (name(tokens[k], 'guard') && punct(tokens[k + 1], '.') && (name(tokens[k + 2], 'effect') || name(tokens[k + 2], 'undo')) && punct(tokens[k + 3], '(')) spans.push([k + 3, closer(tokens, k + 3)]);
    if (name(tokens[k], 'KIND_HANDLERS') && punct(tokens[k + 1], '=') && punct(tokens[k + 2], '{')) spans.push([k + 2, closer(tokens, k + 2)]);
    if (name(tokens[k], 'GUARDED_HANDLERS') && punct(tokens[k + 1], '=') && punct(tokens[k + 2], '{')) spans.push([k + 2, closer(tokens, k + 2)]);
    if (name(tokens[k]) && FACTORY.includes(tokens[k].value) && !name(tokens[k - 1], 'function') && punct(tokens[k + 1], '(')) spans.push([k + 1, closer(tokens, k + 1)]);
  }
  const inSpans = (k, list) => list.some(([a, b]) => k >= a && k <= b);
  // A greatest fixpoint: start from every unexported function but the factory, drop one named anywhere outside the guarded regions, repeat.
  let contained = new Set(fns.filter((f) => !exported.has(f.name) && !FACTORY.includes(f.name)).map((f) => f.name));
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
  // The innermost function a site stands in (a factory's own function before the factory).
  const enclosing = (k) => (fns.filter((f) => k >= f.head && k <= f.end).pop() || { name: '(module)' }).name;

  const found = [];
  const report = (k, site) => { if (!inSpans(k, guarded) && !inSpans(k, declarations)) found.push({ line: tokens[k].line, site, in: enclosing(k) }); };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'name') continue;
    const member = punct(tokens[k - 1], '.') || punct(tokens[k - 1], '?.');
    if (PORT_SITES.has(t.value) && !member && punct(tokens[k + 1], '.') && name(tokens[k + 2]) && punct(tokens[k + 3], '(')) { report(k, `${t.value}.${tokens[k + 2].value}(…)`); continue; }
    if (t.value === 'familiesOf' && !member && punct(tokens[k + 1], '(') && name(tokens[k + 2], 'sdk') && punct(tokens[k + 3], ')')) {
      let j = k + 4;
      while (punct(tokens[j], '.') && name(tokens[j + 1])) j += 2;
      if (punct(tokens[j], '(')) report(k, `familiesOf(sdk).${tokens.slice(k + 5, j).filter((x) => x.type === 'name').map((x) => x.value).join('.')}(\u2026)`);
      continue;
    }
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

module.exports = { unguardedEffects, missingEffectModules, EFFECT_MODULES, PURE, RUNNERS, FACTORY, PORT_SITES };
