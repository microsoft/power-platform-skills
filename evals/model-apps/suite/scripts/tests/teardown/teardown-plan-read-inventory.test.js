'use strict'; // @test area=teardown layer=unit kind=guard
// The teardown preview's read targets are the CODE's, not a recording's. A recording holds the reads one environment happened to
// answer; the policy (engine/transport/teardown-read-shapes.js TEARDOWN_PLAN_TARGETS) must admit every read the preview's code can
// send in any environment, and nothing more. This test derives that list from the source and holds the policy's list to it, both
// ways: a target the code can request and the list lacks fails, and so does a listed target nothing requests.
//
// How the code is read: the vendored TypeScript parser walks the operation (engine/operations/app-teardown-plan.js) and, through
// `require`, every top-level function, constant and class it can reach — a name a reached declaration mentions reaches that
// declaration, in its own module or, through a destructured `require`, in the module that exports it. A name is followed wherever it
// is mentioned (shadowing is not modelled), so the walk can only reach MORE than runs, never less. In what it reaches it finds:
//   - every SEND: a call of a member named `.get(…)` or `.getAbsolute(…)` (or of a write, `.post`/`.patch`/`.put`/`.delete`/`…Raw`,
//     which the preview must never reach) — on ANY receiver, whatever it is called, and named either way (`x.get(…)`, `x['get'](…)`);
//     and every call of a FORWARD, a reader that sends a path it is handed (FORWARDS, below). Each send's argument must RESOLVE: a literal, a
//     template or a `+` of parts (a part the code computes is a substitution), a `const` it names, the element of a constant list a
//     `for … of` takes it from, or either arm of a `?:`. What it resolves to is a path below the API root (`/<set>…`, `/<set>(<key>)…`,
//     `/<set>/Microsoft.Dynamics.CRM.<Fn>()…`, e.g. `/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${SELECT}`),
//     and its target is listed. A substitution may stand for the key or the query, never for the set or the Function: a path whose
//     target is computed is a DYNAMIC site, listed by hand below. Any other send FAILS the test, as unresolved: an argument it cannot
//     trace (a variable, a call's answer, a member of an object), an absolute URL, a path it cannot read, a parameter outside a forward,
//     a write — and so does a call of a member whose name the code computes (`x[k](…)`), which could be any of these.
//     A sink's name is fail-closed, not guessed from the receiver: the only `get` the walk takes as no send without a list is one on a
//     name a `const` binds to `new Map(…)`/`new WeakMap(…)` where it is written, which is evident in the source. Every other call of a
//     sink's name that sends nothing (a Map handed in as a parameter, a Map a function answers) is listed by hand in NOT_SENDS, with why.
//   - a Web API path the code writes as a string or template anywhere (the same reading, for text that is not handed to a send directly).
//   - a call of a member of the SDK facade the preview's session exposes (teardown-read-shapes.js TEARDOWN_PLAN_SURFACE). Those requests
//     are made inside the vendored SDK, which is minified and not read here: each member's targets are listed by hand below. What each
//     member is CALLED WITH — its text (a table, a kind) and the names of its options — must resolve as a send's argument does, and is
//     held to the facade's measured list (TEARDOWN_PLAN_SURFACE.calledWith), both ways.
// Continuation links (`@odata.nextLink`) are not in the code: the session follows one only as the next link of a chain it issued
// (continuation-chain.js), so a link reads the target of the read it continues, and the policy judges it as one.
// What this reading does not see: a send made without calling a sink's name — a client's method taken off it first (`const g =
// dv.get; g(x)`, `dv.get.call(…)`, `Reflect.apply`), or a client reached through a value the walk does not follow (a callback it is
// handed, a module outside the engine). The runtime still refuses any target the policy does not list.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { TEARDOWN_PLAN_TARGETS } = require('../../../../../../plugins/model-apps/engine/transport/teardown-read-shapes.js');
const { OPERATION_SURFACES, TEARDOWN_PLAN_SURFACE } = require('../../../../../../plugins/model-apps/engine/transport/read-only-session.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const ENGINE = path.join(PLUGIN_ROOT, 'engine');
const ENTRY = path.join(ENGINE, 'operations', 'app-teardown-plan.js');
const UNPUBLISHED_MULTIPLE = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';

// The entity set of each table the code names to `queryRecords`. The SDK does not know it either: it reads the table's
// EntitySetName from its metadata first (`GET /EntityDefinitions(LogicalName='<table>')?$select=EntitySetName`), so a queryRecords
// call requests the metadata target as well. The names are the platform's (each table's EntitySetName), as the recordings show.
const TABLE_SETS = Object.freeze({
  appmodule: 'appmodules',
  appmodulecomponent: 'appmodulecomponents',
  sitemap: 'sitemaps',
  webresource: 'webresourceset',
});
// The targets each member of the preview's SDK facade requests inside the SDK (scripts/vendor/cds-maker-sdk.core.cjs). A member
// the facade exposes and this table does not name fails the test, so a widened facade is a decision about its reads.
const SDK_MEMBERS = Object.freeze({
  // queryRecords(table, …): the table's metadata, then its entity set (TABLE_SETS), with continuation links when it pages.
  queryRecords: (table) => (TABLE_SETS[table] ? ['EntityDefinitions', TABLE_SETS[table]] : null),
  // resolveArtifact('app', { uniqueName }): the SDK reads the app in its SAVED layer, so a draft app is found —
  //   GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,appmoduleidunique&$filter=uniquename eq '…'&$top=1
  // (the SDK's own path; checked below to be in the vendored bundle). No other kind is read by the preview.
  resolveArtifact: (kind) => (kind === 'app' ? [`appmodules/${UNPUBLISHED_MULTIPLE}`] : null),
  // The Dataverse client requests what it is handed: the paths the code writes, found in the code.
  dataverse: () => [],
});
// Sites whose target is computed, keyed `<file below engine/> <top-level declaration>`, with every target they can request.
// The two readers of parts.js take their set from a table of their own there (ON_A_TABLE, READ_BY), which is what is listed here.
const DYNAMIC = Object.freeze({
  'teardown/parts.js partsOf': [`savedqueries/${UNPUBLISHED_MULTIPLE}`, `systemforms/${UNPUBLISHED_MULTIPLE}`, `savedqueryvisualizations/${UNPUBLISHED_MULTIPLE}`, 'workflows'],
  'teardown/parts.js namesOf': [`savedqueries/${UNPUBLISHED_MULTIPLE}`, `systemforms/${UNPUBLISHED_MULTIPLE}`, `savedqueryvisualizations/${UNPUBLISHED_MULTIPLE}`, `appmodules/${UNPUBLISHED_MULTIPLE}`, `sitemaps/${UNPUBLISHED_MULTIPLE}`, 'workflows', 'appactions', 'controlconfigurations'],
});
// Readers that send a path they are handed, keyed as DYNAMIC is. A call of one sends its `argument` (or that argument's `option`):
// that is resolved as a send's argument is, where it is called. Inside one, a send of its own parameter is the forward itself (its
// `param`; any parameter of a `wrapper`, which only meters or budgets the reads of the client it wraps). A send of a parameter
// anywhere else is unresolved: nothing says what it is handed. A forward the walk no longer meets fails, as a stale DYNAMIC site does.
const FORWARDS = Object.freeze({
  'managed/app-components.js collectionRows': Object.freeze({ argument: 1, param: 'path' }),
  'managed/systemform-inventory.js readSystemFormLayer': Object.freeze({ argument: 1, option: 'path', param: 'path' }),
  'managed/systemform-inventory.js budgeted': Object.freeze({ wrapper: true }),
  'teardown/reads.js rowsOf': Object.freeze({ argument: 1, param: 'path' }),
  'teardown/reads.js answerTo': Object.freeze({ argument: 1, param: 'path' }),
  'teardown/reads.js watched': Object.freeze({ wrapper: true }),
});
const READ_METHODS = new Set(['get', 'getAbsolute']);
const WRITE_METHODS = new Set(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);
// Calls named like a sink that send nothing, keyed `<site> <callee as written>` (the site as DYNAMIC keys it), each with why. Every
// other call of a sink's name, on any receiver, must resolve as a send does. An entry the walk no longer meets fails, as a stale
// FORWARDS one does.
const NOT_SENDS = Object.freeze({
  'contract/app-spec.js validateSpecWith viewTables.get': 'the Map entitiesByName builds (a view name -> its tables)',
  'contract/app-spec.js validateSpecWith chartTables.get': 'the Map entitiesByName builds (a chart name -> its tables)',
  'contract/app-spec.js validateFormFieldOptions entityByLower.get': 'its parameter: the Map validateAppSpec builds (a lower-cased table name -> the table)',
  'contract/app-spec.js validateFormLayoutKeys seen.get': 'a parameter of checkUniqueName: one of the Maps this function builds (seenTabNames among them)',
  'contract/sample-row-values.js sampleRowValueFindings checks.get': 'the Map checksOf answers (a column name -> the check of its values); the preview only reads the spec, so it asks for no finding',
  'contract/view-reconcile.js compileConditions refs.get': 'its `refs` option: the Map its caller builds (an alias or name -> the joined table)',
  'features/app/sitemap-pages.js sitemapLinkedByName saved.idsByName.get': 'the Map savedSitemaps answers (a sitemap name -> its ids), read in memory',
  'features/app/sitemap-pages.js sitemapLinkedByName saved.byId.get': 'the Map savedSitemaps answers (a sitemap id -> its rows), read in memory',
  'teardown/plan.js planTeardown iconHolders.get': 'the icons Map tablesHolding answers',
  'teardown/plan.js planTeardown choiceHolders.get': 'the choices Map tablesHolding answers',
  'teardown/plan.js tablesHolding holders.get': 'a parameter of add: the icons or choices Map this function builds',
  'teardown/page-preview.js resolvePageCandidates byId.get': 'a `let` this function assigns a Map (a page id -> its current row)',
  'teardown/page-preview.js dryRunFormBlockers pageResolutions.get': 'its parameter: the Map preview.js builds (a plan step -> the page resolved for it)',
  'teardown/page-preview.js dryRunFormBlockers refs.references.get': 'the `references` Map pageDeletionReferences answers (a page id -> the forms that embed it)',
  'teardown/page-preview.js previewLines pageResolutions.get': 'its parameter: the Map preview.js builds (a plan step -> the page resolved for it)',
  'teardown/page-preview.js previewLines formBlockers.get': 'its parameter: the Map dryRunFormBlockers answers',
  'teardown/preflight.js mainFormsThatStay forms.get': 'its parameter: a Map of main forms by their id (mainFormsIn)',
  'teardown/preflight.js preflightTeardown kept.get': 'a Map it builds (a plan step -> why it stays)',
  'teardown/preflight.js managedApp apps.get': 'its parameter: the Map preflightTeardown builds (the id of an app -> when it was made, and who saved it last)',
  'teardown/preflight.js preflightTeardown told.goes.get': 'a Map ownership.js answers (a plan step -> what goes along with it)',
  'teardown/preflight.js preflightTeardown decision.ids.get': 'a Map ownership.js answers (a plan step -> the ids it may delete)',
  'teardown/ownership.js ownershipOf homes.get': 'the Map homesOf answers (an id -> its solutions)',
  'teardown/ownership.js ownershipOf stays.get': 'the Map closure answers (an id -> why it stays)',
  'teardown/ownership.js ownershipOf kept.get': 'a Map it builds (a plan step -> why it stays)',
  'teardown/ownership.js ownershipOf kept.delete': 'the same Map: a step that goes for some of its parts',
  'teardown/ownership.js ownershipOf strangers.get': 'the Map parts.js answers (an id -> what it is)',
  'teardown/ownership.js notInSpec tables.get': 'its parameter: the Map parts.js answers (a table -> what is on it)',
  'teardown/ownership.js offerLines homes.get': 'its parameter: the Map homesOf answers',
  'teardown/closure.js closure goes.delete': 'a Set it builds (the ids that go)',
  'teardown/page-preview.js withNotes notes.get': 'its parameter: a Map preflight.js answers (a plan step -> the tables that go with it)',
  'teardown/page-preview.js withNotes goes.get': 'its parameter: a Map preflight.js answers (a plan step -> what goes along)',
  'teardown/page-preview.js previewLines facts.kept.get': 'its parameter: a Map preflight.js answers (a plan step -> why it stays)',
});

// ---------------------------------------------------------------------------------------------------------------------------------
const ts = loadVendoredTypeScript();
let modules = new Map();
// A planted control replaces one file's text in memory (never on disk) for one walk.
let planted = new Map();

function moduleAt(file) {
  if (modules.has(file)) return modules.get(file);
  const source = ts.createSourceFile(file, planted.has(file) ? planted.get(file) : fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const mod = { file, source, decls: new Map(), imports: new Map(), exports: new Map(), loose: [] };
  modules.set(file, mod);
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name) mod.decls.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        const required = d.initializer && requiredFile(d.initializer, file);
        if (ts.isObjectBindingPattern(d.name) && required !== undefined) {
          for (const el of d.name.elements) mod.imports.set(el.name.text, { file: required, name: (el.propertyName || el.name).text });
        } else if (ts.isIdentifier(d.name)) {
          mod.decls.set(d.name.text, d);
          if (required !== undefined) mod.imports.set(d.name.text, { file: required, name: null });
        }
      }
    } else if (isModuleExports(statement)) {
      for (const p of statement.expression.right.properties) {
        if (ts.isShorthandPropertyAssignment(p)) mod.exports.set(p.name.text, p.name.text);
        else if (ts.isPropertyAssignment(p)) mod.exports.set(propName(p.name), p.initializer);
        else if (ts.isMethodDeclaration(p)) mod.exports.set(propName(p.name), p);
        else throw new Error(`${rel(file)}: an export this walk cannot read (${ts.SyntaxKind[p.kind]})`);
      }
    } else mod.loose.push(statement);
  }
  return mod;
}

const rel = (file) => path.relative(ENGINE, file).replace(/\\/g, '/');
const propName = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : name.getText());
const isModuleExports = (s) => ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression)
  && s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && s.expression.left.getText() === 'module.exports'
  && ts.isObjectLiteralExpression(s.expression.right);

// The engine file a `require('./x.js')` names (or `require('./x.js').member`), null for a module outside the engine (node:, the
// SDK), undefined when the expression is not a require.
function requiredFile(expr, from) {
  const call = lazyRequire(ts.isPropertyAccessExpression(expr) ? expr.expression : expr);
  if (!ts.isCallExpression(call) || call.expression.getText() !== 'require' || !ts.isStringLiteral(call.arguments[0])) return undefined;
  const spec = call.arguments[0].text;
  if (!spec.startsWith('.')) return null;
  const file = path.resolve(path.dirname(from), spec);
  if (!file.startsWith(ENGINE + path.sep)) throw new Error(`${rel(from)} requires ${spec}, outside the engine: this walk does not follow it`);
  return file;
}

// An operation binds the helpers only its run uses through `lazyFunctions(() => require('./x.js'))`, which loads the module on the
// first call instead of when the engine is built: that binds what a destructured `require('./x.js')` binds, so the walk reads it as
// that require. Any other call is left as it is.
function lazyRequire(expr) {
  if (!ts.isCallExpression(expr) || expr.expression.getText() !== 'lazyFunctions' || expr.arguments.length !== 1) return expr;
  const load = expr.arguments[0];
  return ts.isArrowFunction(load) && !ts.isBlock(load.body) ? load.body : expr;
}

function inventory(plant = new Map()) {
  modules = new Map();
  planted = plant;
  const found = new Map(); // target -> Set of sites
  const dynamic = new Map(); // site -> description
  const seen = new Set();
  const queue = [];
  const reach = (file, node, site) => { const key = `${file}\0${node.pos}`; if (!seen.has(key)) { seen.add(key); queue.push({ file, node, site }); } };
  const reachExport = (file, name, from) => {
    if (file === null) return;
    const mod = moduleAt(file);
    if (name === null) { for (const [n] of mod.exports) reachExport(file, n, from); return; }
    if (!mod.exports.has(name)) throw new Error(`${from} takes ${name} from ${rel(file)}, which does not export it`);
    const value = mod.exports.get(name);
    if (typeof value === 'string') reachName(mod, value, from);
    else reach(file, value, `${rel(file)} ${name}`);
  };
  const reachName = (mod, name, from) => {
    if (mod.imports.has(name)) { const i = mod.imports.get(name); reachExport(i.file, i.name, from); }
    if (mod.decls.has(name)) reach(mod.file, mod.decls.get(name), `${rel(mod.file)} ${name}`);
  };
  const add = (target, site) => { if (!found.has(target)) found.set(target, new Set()); found.get(target).add(site); };
  const unresolved = new Map(); // site -> descriptions
  const unresolve = (site, what) => { if (!unresolved.has(site)) unresolved.set(site, []); unresolved.get(site).push(what); };
  const forwarded = new Set(); // FORWARDS keys met
  const exempted = new Set(); // NOT_SENDS keys met
  const calledWith = { queryRecords: { text: new Set(), options: new Set() }, resolveArtifact: { text: new Set(), options: new Set() } };
  // A send's argument, resolved, classified: each text's target is found, or the site is dynamic or unresolved.
  const classify = (site, how, resolved) => {
    if (resolved.param !== undefined) {
      const forward = FORWARDS[site];
      if (forward && (forward.wrapper || forward.param === resolved.param)) forwarded.add(site);
      else unresolve(site, `${how}: its parameter ${resolved.param}, and nothing says what it is handed`);
      return;
    }
    if (resolved.unresolved !== undefined) { unresolve(site, `${how}: ${resolved.unresolved}`); return; }
    for (const text of resolved.texts) {
      const target = targetOfSend(text);
      if (target.target !== undefined) add(target.target, site);
      else if (target.computed) dynamic.set(site, how);
      else unresolve(site, `${how}: ${target.why}`);
    }
  };

  const entry = moduleAt(ENTRY);
  for (const s of entry.loose) reach(ENTRY, s, `${rel(ENTRY)} (module)`);
  for (const [name] of entry.exports) reachExport(ENTRY, name, rel(ENTRY));
  for (const [name, decl] of entry.decls) reach(ENTRY, decl, `${rel(ENTRY)} ${name}`);

  while (queue.length) {
    const { file, node, site } = queue.shift();
    const mod = moduleAt(file);
    const visit = (n) => {
      if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
        && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) reachName(mod, n.text, site);
      if (ts.isCallExpression(n)) {
        const required = requiredFile(n, file);
        if (required !== undefined && required !== null) {
          // A lazy require: what it binds or the member it reads, else the whole module.
          const p = n.parent;
          if (ts.isVariableDeclaration(p) && ts.isObjectBindingPattern(p.name)) for (const el of p.name.elements) reachExport(required, (el.propertyName || el.name).text, site);
          else if (ts.isPropertyAccessExpression(p) && p.expression === n) reachExport(required, p.name.text, site);
          else reachExport(required, null, site);
        }
        const callee = calleeOf(n.expression);
        if (callee && callee.computed) {
          // `x[k](…)` with a key the code computes may name a sink: it is a failure unless NOT_SENDS names it as no send.
          const exempt = `${site} ${n.expression.getText()}`;
          if (Object.prototype.hasOwnProperty.call(NOT_SENDS, exempt)) exempted.add(exempt);
          else unresolve(site, `${n.expression.getText()}(…): a member whose name the code computes`);
        } else if (callee) {
          const { member } = callee;
          const how = `${n.expression.getText()}(${n.arguments.map((a) => a.getText()).join(', ')})`;
          if (member === 'queryRecords' || member === 'resolveArtifact') {
            const first = n.arguments[0] ? resolvePath(n.arguments[0]) : { unresolved: 'no text' };
            if (!first.texts) unresolve(site, `${how}: its text is not one this walk can trace`);
            else {
              for (const text of first.texts) {
                calledWith[member].text.add(text);
                const targets = SDK_MEMBERS[member](text);
                if (targets) for (const t of targets) add(t, site);
                else unresolve(site, `${how}: '${text}', whose reads are not listed in SDK_MEMBERS`);
              }
            }
            const keys = optionNames(n.arguments[1]);
            if (keys === null || n.arguments.length > 2) unresolve(site, `${how}: options this walk cannot read`);
            else for (const key of keys) calledWith[member].options.add(key);
          } else if (READ_METHODS.has(member) || WRITE_METHODS.has(member)) {
            // Whatever the receiver is called: a sink's name is a send until the walk resolves it, or NOT_SENDS names it as no send.
            const exempt = `${site} ${n.expression.getText()}`;
            if (Object.prototype.hasOwnProperty.call(NOT_SENDS, exempt)) exempted.add(exempt);
            else if (member === 'get' && isKeyedCollection(n.expression)) { /* a Map's own `get`: no request */ } else {
              const arg = n.arguments[0];
              const resolved = arg ? resolvePath(ts.isSpreadElement(arg) ? arg.expression : arg) : { unresolved: 'no argument' };
              if (WRITE_METHODS.has(member)) unresolve(site, `${how}: a write, which the preview never sends`);
              else classify(site, how, resolved);
            }
          }
        } else if (ts.isIdentifier(n.expression)) {
          const key = declKey(mod, n.expression.text);
          const forward = key && FORWARDS[key];
          if (forward && forward.argument !== undefined) {
            forwarded.add(key);
            const how = `${n.expression.text}(${n.arguments.map((a) => a.getText()).join(', ')})`;
            let arg = n.arguments[forward.argument];
            if (arg && forward.option) arg = ts.isObjectLiteralExpression(arg) ? optionValue(arg, forward.option) : undefined;
            classify(site, how, arg ? resolvePath(arg) : { unresolved: `no ${forward.option || 'path'} this walk can read` });
          }
        }
      }
      if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) {
        const text = ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => `\0${s.literal.text}`).join('') : n.text;
        const target = targetOfPath(text);
        if (target === undefined) { /* not a Web API path */ } else if (target === null) dynamic.set(site, n.getText());
        else add(target, site);
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
  }
  return { found, dynamic, unresolved, forwarded, exempted, calledWith, reachedModules: [...modules.keys()].map(rel).sort() };
}

// The member a call's callee names: `x.get(…)`, or `x['get'](…)` / `x[`get`](…)` with a literal key; `{ computed }` for `x[k](…)`,
// whose member the code computes. Null for any other callee — a plain name, which FORWARDS reads.
function calleeOf(expr) {
  const e = strip(expr);
  if (ts.isPropertyAccessExpression(e)) return { member: e.name.text };
  if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) ? { member: e.argumentExpression.text } : { computed: true };
  return null;
}

// True when the callee's receiver is a name a `const` binds to `new Map(…)` or `new WeakMap(…)` where it is written — evident in the
// source, so no list has to name it. Anything else (a parameter, a member, a `let`) is not evident, and must be listed or resolve.
function isKeyedCollection(callee) {
  const e = strip(callee);
  const receiver = strip(e.expression);
  if (!ts.isIdentifier(receiver)) return false;
  const bound = bindingOf(receiver);
  if (!bound.values || bound.values.length !== 1) return false;
  const value = strip(bound.values[0]);
  return ts.isNewExpression(value) && ts.isIdentifier(value.expression) && (value.expression.text === 'Map' || value.expression.text === 'WeakMap');
}

// The DYNAMIC/FORWARDS key of the top-level declaration `name` names in `mod`: its own, or the one a destructured require binds.
function declKey(mod, name) {
  if (mod.decls.has(name)) return `${rel(mod.file)} ${name}`;
  const imported = mod.imports.get(name);
  if (!imported || !imported.file || imported.name === null) return null;
  const from = moduleAt(imported.file);
  const value = from.exports.get(imported.name);
  return typeof value === 'string' && from.decls.has(value) ? `${rel(imported.file)} ${value}` : null;
}

function strip(expr) {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  return e;
}
const bindsName = (binding, name) => (ts.isIdentifier(binding) ? binding.text === name
  : (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) && binding.elements.some((el) => !ts.isOmittedExpression(el) && bindsName(el.name, name)));

// What the name `id` stands for where it is written, looking outward through its scopes (the nearest declaration wins):
//   { values: [expressions] }  a `const` with an initializer, or the elements' member a `for (const { m } of LIST)` takes, LIST a
//                              constant list of object literals (`Object.freeze([...])` too)
//   { param }                  a parameter of an enclosing function
//   { unresolved }             anything else: a `let`, a destructured value, a loop over something else, an undeclared name
function bindingOf(id) {
  const name = id.text;
  for (let n = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters) {
      if (n.parameters.some((p) => bindsName(p.name, name))) return { param: name };
    }
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && ts.isVariableDeclarationList(n.initializer)) {
      for (const d of n.initializer.declarations) {
        if (!bindsName(d.name, name)) continue;
        if (!ts.isForOfStatement(n) || !ts.isObjectBindingPattern(d.name)) return { unresolved: `${name}, a loop variable this walk cannot trace` };
        const el = d.name.elements.find((e) => ts.isIdentifier(e.name) && e.name.text === name);
        const member = el && (el.propertyName ? propName(el.propertyName) : name);
        const items = el ? listItems(n.expression) : null;
        if (!items) return { unresolved: `${name}, taken from a list this walk cannot read` };
        const values = items.map((item) => (ts.isObjectLiteralExpression(item) ? optionValue(item, member) : undefined));
        if (values.some((v) => v === undefined)) return { unresolved: `${name}, taken from a list this walk cannot read` };
        return { values };
      }
    }
    const statements = ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n) ? n.statements : null;
    if (!statements) continue;
    for (const s of statements) {
      if (!ts.isVariableStatement(s)) continue;
      for (const d of s.declarationList.declarations) {
        if (!bindsName(d.name, name)) continue;
        const isConst = (s.declarationList.flags & ts.NodeFlags.Const) !== 0;
        if (isConst && ts.isIdentifier(d.name) && d.initializer) return { values: [d.initializer] };
        return { unresolved: `${name}, a value this walk cannot trace to a path` };
      }
    }
  }
  return { unresolved: `${name}, a name this walk cannot find` };
}

// The items of a constant list: an array literal, through `Object.freeze(...)` and a `const` that names one; null otherwise.
function listItems(expr, depth = 0) {
  const e = strip(expr);
  if (depth > 8) return null;
  if (ts.isArrayLiteralExpression(e)) return e.elements.some((x) => ts.isSpreadElement(x)) ? null : [...e.elements];
  if (ts.isCallExpression(e) && e.expression.getText() === 'Object.freeze' && e.arguments.length === 1) return listItems(e.arguments[0], depth + 1);
  if (ts.isIdentifier(e)) { const b = bindingOf(e); return b.values && b.values.length === 1 ? listItems(b.values[0], depth + 1) : null; }
  return null;
}

// The value an object literal gives `key` (a shorthand property is its own name, resolved where it is written), undefined when it
// gives none this walk can read.
function optionValue(object, key) {
  for (const p of object.properties) {
    if (ts.isPropertyAssignment(p) && propName(p.name) === key) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return p.name;
    if (ts.isSpreadAssignment(p)) return undefined;
  }
  return undefined;
}

// The names of the options an SDK member is handed: none for no argument, an object literal's own names (with the names of what it
// spreads, when that is an object literal or either arm of a `?:` of them), null when the walk cannot read them.
function optionNames(expr) {
  if (expr === undefined) return [];
  const e = strip(expr);
  if (ts.isConditionalExpression(e)) {
    const a = optionNames(e.whenTrue);
    const b = optionNames(e.whenFalse);
    return a && b ? [...a, ...b] : null;
  }
  if (!ts.isObjectLiteralExpression(e)) return null;
  const names = [];
  for (const p of e.properties) {
    if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
      if (ts.isComputedPropertyName(p.name)) return null;
      names.push(propName(p.name));
    } else if (ts.isSpreadAssignment(p)) {
      const spread = optionNames(p.expression);
      if (!spread) return null;
      names.push(...spread);
    } else return null;
  }
  return names;
}

// What an argument written as a path can be: { texts } (each with `\0` for a part the code computes), { param } (a parameter of an
// enclosing function, handed in), or { unresolved }. A part of a template or of a `+` that is not a known text is a substitution; the
// argument as a whole must be one this walk can read.
function resolvePath(expr, depth = 0) {
  const e = strip(expr);
  if (depth > 16) return { unresolved: 'a value this walk cannot follow' };
  if (ts.isStringLiteralLike(e)) return { texts: [e.text] };
  if (ts.isTemplateExpression(e)) {
    let texts = [e.head.text];
    for (const span of e.templateSpans) {
      const part = partTexts(span.expression, depth + 1);
      texts = texts.flatMap((t) => part.map((p) => t + p + span.literal.text));
    }
    return { texts };
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = partTexts(e.left, depth + 1);
    const right = partTexts(e.right, depth + 1);
    return { texts: left.flatMap((l) => right.map((r) => l + r)) };
  }
  if (ts.isConditionalExpression(e)) {
    const a = resolvePath(e.whenTrue, depth + 1);
    const b = resolvePath(e.whenFalse, depth + 1);
    if (a.texts && b.texts) return { texts: [...a.texts, ...b.texts] };
    return a.texts ? b : a;
  }
  if (ts.isIdentifier(e)) {
    const bound = bindingOf(e);
    if (!bound.values) return bound;
    const texts = [];
    for (const value of bound.values) {
      const r = resolvePath(value, depth + 1);
      if (!r.texts) return r.param !== undefined ? { unresolved: `${e.text}, a value this walk cannot trace to a path` } : r;
      texts.push(...r.texts);
    }
    return { texts };
  }
  return { unresolved: `${e.getText()}, a value this walk cannot trace to a path` };
}
const partTexts = (expr, depth) => { const r = resolvePath(expr, depth); return r.texts ? r.texts : ['\0']; };

// The target of a text a send is handed: { target }, { computed } when a substitution decides the set or the Function, or { why }
// it is no path this walk can read — an absolute URL (the code writes paths below the API root; only a continuation is absolute,
// and it is followed through a forward), a text that is no path, a set's name with characters a set's name does not have.
function targetOfSend(text) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return { why: 'an absolute URL' };
  if (!text.startsWith('/')) return { why: `'${text.replace(/\0/g, '${…}')}', no path below the API root` };
  const target = targetOfPath(text, { strict: true });
  if (target === null) return { computed: true };
  if (target === undefined || /\0/.test(target)) return { why: `'${text.replace(/\0/g, '${…}')}', a path this walk cannot read` };
  return { target };
}

// The target a path written in the code requests (`\0` marks a substitution), null when a substitution decides it, undefined when the
// text is not a Web API path. A path starts with `/` and a letter or a substitution, and its first segment is a set, `set(key)`, or
// EntityDefinitions(key); a bound Function may follow. A set's name is a logical name: letters, digits and `_` (a publisher's prefix,
// `/contoso_widgets`). Text found anywhere is a path only when it looks like one (a query, a key, a Function, or a set's plural);
// text handed to a send (`strict`) is read as a path whatever its set is called.
function targetOfPath(text, { strict = false } = {}) {
  if (!/^\/[A-Za-z_\0]/.test(text)) return undefined;
  const pathPart = text.split('?')[0];
  if (/^\/\0/.test(pathPart)) return null;
  const m = /^\/([A-Za-z_][A-Za-z0-9_]*)(\([^/]*\))?(?:\/(.*))?$/.exec(pathPart);
  if (!m) return undefined;
  if (!strict && m[2] === undefined && m[3] === undefined && !text.includes('?') && !/s$|set$/i.test(m[1])) return undefined;
  if (m[3] === undefined) return m[1] === 'EntityDefinitions' ? 'EntityDefinitions' : m[1];
  // One column of a table, and a relationship cast to its kind, are targets of the metadata set they are in.
  if (m[1] === 'EntityDefinitions' && m[3] === "Attributes(LogicalName='\0')") return m[1];
  if (m[3].includes('\0')) return null;
  if (m[1] === 'RelationshipDefinitions' && /^Microsoft\.Dynamics\.CRM\.(OneToMany|ManyToMany)RelationshipMetadata$/.test(m[3])) return m[1];
  return `${m[1]}/${m[3]}`;
}

const listed = () => [...TEARDOWN_PLAN_TARGETS.rowFunctions, ...TEARDOWN_PLAN_TARGETS.unbound, ...TEARDOWN_PLAN_TARGETS.entitySets, ...TEARDOWN_PLAN_TARGETS.functions, ...TEARDOWN_PLAN_TARGETS.metadata];

test('every target the walk recognises in the preview\'s code is on its list, and every listed target is one it recognises there', () => {
  const { found, dynamic, unresolved, forwarded, exempted, reachedModules } = inventory();
  assert.ok(reachedModules.includes('managed/systemform-inventory.js') && reachedModules.includes('features/app/sitemap-pages.js'),
    `the walk reaches the planner's helpers: ${reachedModules.join(', ')}`);
  assert.deepEqual([...unresolved].map(([s, why]) => `${s}: ${why.join('; ')}`), [], 'every send the walk recognises in what the preview can reach resolves to a path it can read');
  assert.deepEqual(Object.keys(FORWARDS).filter((key) => !forwarded.has(key)), [], 'a FORWARDS reader the code no longer has (or no longer forwards through) is removed');
  assert.deepEqual(Object.keys(NOT_SENDS).filter((key) => !exempted.has(key)), [], 'a NOT_SENDS call the code no longer makes is removed');
  const unlisted = [...dynamic.keys()].filter((site) => !Object.prototype.hasOwnProperty.call(DYNAMIC, site));
  assert.deepEqual(unlisted.map((s) => `${s}: ${dynamic.get(s)}`), [], 'a computed target is listed by hand in DYNAMIC with what it can request');
  const stale = Object.keys(DYNAMIC).filter((site) => !dynamic.has(site));
  assert.deepEqual(stale, [], 'a DYNAMIC site the code no longer has is removed');
  for (const [site, targets] of Object.entries(DYNAMIC)) for (const t of targets) { if (!found.has(t)) found.set(t, new Set()); found.get(t).add(site); }
  const requested = [...found.keys()].sort();
  const missing = requested.filter((t) => !listed().includes(t));
  assert.deepEqual(missing.map((t) => `${t} (${[...found.get(t)].join('; ')})`), [], 'the walk recognises a target in the code that the policy does not list');
  assert.deepEqual(listed().filter((t) => !found.has(t)), [], 'the policy lists a target the walk recognises nowhere in the code');
  for (const t of TEARDOWN_PLAN_TARGETS.entitySets) assert.equal(t, t.toLowerCase(), `${t}: a set is listed in lower case (it is matched ignoring case)`);
});

test('the facade\'s members are the ones whose SDK reads are listed, and the SDK still reads an app where the list says', () => {
  const surface = OPERATION_SURFACES['app.teardown.plan'];
  assert.ok(surface, 'the preview has a facade');
  const members = [...surface.members, ...(surface.dataverse ? ['dataverse'] : [])];
  for (const member of members) assert.ok(SDK_MEMBERS[member], `${member}: the facade exposes it, and its SDK reads are not listed here`);
  const sdk = fs.readFileSync(path.join(PLUGIN, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'), 'utf8');
  assert.ok(sdk.includes(`"/appmodules/${UNPUBLISHED_MULTIPLE}"`), 'the SDK reads an app\'s saved layer through RetrieveUnpublishedMultiple');
  assert.ok(sdk.includes('EntitySetName'), 'the SDK reads a table\'s entity set from its metadata');
});

test('what the facade admits each SDK member WITH is what the preview\'s code calls it with: its texts and option names, both ways', () => {
  const { calledWith } = inventory();
  const measured = TEARDOWN_PLAN_SURFACE.calledWith;
  assert.deepEqual(Object.keys(measured).sort(), [...TEARDOWN_PLAN_SURFACE.members].sort(), 'every member the facade offers is measured');
  for (const member of Object.keys(measured)) {
    assert.deepEqual([...calledWith[member].text].sort(), [...measured[member].text].sort(), `${member}: the texts it is called with`);
    assert.deepEqual([...calledWith[member].options].sort(), [...measured[member].options].sort(), `${member}: the options it is called with`);
  }
});

test('the walk sees a computed target and a member it cannot place (planted controls)', () => {
  assert.equal(targetOfPath('/\0/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=\0'), null);
  assert.equal(targetOfPath('/sitemaps/\0'), null);
  assert.equal(targetOfPath('/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=\0'), `systemforms/${UNPUBLISHED_MULTIPLE}`);
  assert.equal(targetOfPath('/appmodules(\0)?$select=appmoduleidunique'), 'appmodules');
  assert.equal(targetOfPath("/EntityDefinitions(LogicalName='\0')?$select=\0"), 'EntityDefinitions');
  assert.equal(targetOfPath("/EntityDefinitions(LogicalName='\0')/Attributes(LogicalName='\0')?$select=\0"), 'EntityDefinitions');
  assert.equal(targetOfPath("/EntityDefinitions(LogicalName='\0')/Keys(\0)"), null);
  assert.equal(targetOfPath('/RelationshipDefinitions/\0'), null);
  assert.equal(targetOfPath('/solutions?$select=uniquename'), 'solutions');
  assert.equal(targetOfPath('not a path'), undefined);
  assert.equal(SDK_MEMBERS.queryRecords('solution'), null, 'a table without a known set is a site to list by hand');
  assert.equal(SDK_MEMBERS.resolveArtifact('environmentVariable'), null);
  // A read planted in a helper the preview reaches is found, and one in a function it does not reach is not.
  const file = path.join(ENGINE, 'managed', 'systemform-inventory.js');
  const text = fs.readFileSync(file, 'utf8');
  const anchor = /\nasync function readSystemFormLayer\([^)]*\) \{\r?\n/.exec(text);
  assert.ok(anchor, 'the helper the controls plant into');
  const plantIn = (body) => new Map([[file, text.slice(0, anchor.index + anchor[0].length) + body + text.slice(anchor.index + anchor[0].length)]]);
  const solutions = inventory(plantIn("  void client.get('/publishers?$select=uniquename');\n"));
  assert.deepEqual([...solutions.found.get('publishers')], ['managed/systemform-inventory.js readSystemFormLayer']);
  const site = 'managed/systemform-inventory.js readSystemFormLayer';
  assert.ok(inventory(plantIn('  void client.get(`/${client.set}?$select=name`);\n')).dynamic.has(site), 'a computed set is a site to list by hand');
  assert.deepEqual([...inventory(plantIn("  void client.queryRecords('solution', { select: ['uniquename'] });\n")).unresolved.keys()], [site], 'a table with no known set fails');
  const unreached = inventory(new Map([[file, `${text}\nfunction unreachedRead(client) { return client.get('/publishers'); }\n`]]));
  assert.equal(unreached.found.has('publishers'), false);
  inventory();
});

test('no send is dropped: each one the walk meets is a listed target, a computed one to list by hand, or a failure (planted controls)', () => {
  const file = path.join(ENGINE, 'managed', 'systemform-inventory.js');
  const text = fs.readFileSync(file, 'utf8');
  const anchor = /\nasync function readSystemFormLayer\([^)]*\) \{\r?\n/.exec(text);
  assert.ok(anchor, 'the helper the controls plant into');
  const site = 'managed/systemform-inventory.js readSystemFormLayer';
  const planted = (body) => inventory(new Map([[file, text.slice(0, anchor.index + anchor[0].length) + body + text.slice(anchor.index + anchor[0].length)]]));
  const sitesOf = (map, target) => [...(map.get(target) || [])];
  const unresolvedAt = (body) => (planted(body).unresolved.get(site) || []).join('; ');
  // A publisher's set, with and without a query, and through a forward: a target, and not a listed one.
  for (const body of ["  void client.get('/contoso_widgets?$select=name');\n", "  void client.get('/contoso_widgets');\n", "  void collectionRows(client, '/contoso_widgets?$select=name', 'widgets');\n"]) {
    const ran = planted(body);
    assert.deepEqual(sitesOf(ran.found, 'contoso_widgets'), [site], body);
    assert.equal(listed().includes('contoso_widgets'), false);
  }
  // A path made with `+` from a constant is the constant's target; from a value the code computes, a site to list by hand.
  assert.deepEqual(sitesOf(planted("  const set = 'publishers';\n  void sdk.dataverse.get('/' + set + '?$select=uniquename');\n").found, 'publishers'), [site]);
  assert.ok(planted("  void sdk.dataverse.get('/' + client.set + '?$select=uniquename');\n").dynamic.has(site));
  // What it cannot trace fails, by name.
  assert.match(unresolvedAt("  void client.get('https://contoso.crm.dynamics.com/api/data/v9.0/solutions');\n"), /an absolute URL/);
  assert.match(unresolvedAt('  const p = client.path();\n  void client.get(p);\n'), /client\.path\(\), a value this walk cannot trace to a path/);
  assert.match(unresolvedAt('  let p = \'/solutions\';\n  void sdk.dataverse.get(p);\n'), /p, a value this walk cannot trace/);
  assert.match(unresolvedAt('  void client.get(client.path);\n'), /client\.path, a value this walk cannot trace/);
  assert.match(unresolvedAt('  void client.get(label);\n'), /its parameter label, and nothing says what it is handed/);
  assert.match(unresolvedAt("  void client.get('solutions');\n"), /no path below the API root/);
  assert.match(unresolvedAt("  void client.get('/contoso-widgets');\n"), /a path this walk cannot read/);
  assert.match(unresolvedAt("  void client.post('/solutions', {});\n"), /a write, which the preview never sends/);
  assert.match(unresolvedAt('  void collectionRows(client, client.path, \'x\');\n'), /client\.path, a value this walk cannot trace/);
  assert.match(unresolvedAt('  void client.queryRecords(client.table, {});\n'), /its text is not one this walk can trace/);
  assert.match(unresolvedAt("  void client.queryRecords('appmodule', client.options);\n"), /options this walk cannot read/);
  // A member called with a table or an option the facade does not admit is seen, so the measured list no longer matches.
  const table = planted("  void client.queryRecords('solution', { select: ['uniquename'] });\n").calledWith.queryRecords;
  assert.ok(table.text.has('solution') && !TEARDOWN_PLAN_SURFACE.calledWith.queryRecords.text.includes('solution'));
  const option = planted("  void client.queryRecords('appmodule', { select: ['name'], expand: 'x' });\n").calledWith.queryRecords;
  assert.ok(option.options.has('expand') && !TEARDOWN_PLAN_SURFACE.calledWith.queryRecords.options.includes('expand'));
  // A map's `get` is no send.
  assert.equal(planted('  const seen = new Map();\n  void seen.get(label);\n').unresolved.has(site), false);
  inventory();
});

test('a client under any name, or a sink named by a key, is a send the walk must resolve (planted controls)', () => {
  const file = path.join(ENGINE, 'teardown', 'page-preview.js');
  const text = fs.readFileSync(file, 'utf8');
  const anchor = /\nasync function resolvePageCandidates\([^)]*\) \{\r?\n/.exec(text);
  assert.ok(anchor, 'the function the controls plant into');
  const site = 'teardown/page-preview.js resolvePageCandidates';
  const unresolvedAt = (body) => (inventory(new Map([[file, text.slice(0, anchor.index + anchor[0].length) + body + text.slice(anchor.index + anchor[0].length)]])).unresolved.get(site) || []).join('; ');
  // The client held under a name no list knows, called with an argument that is no written path.
  assert.match(unresolvedAt('  const dv = sdk.dataverse;\n  const candidate = dv.path();\n  void dv.get(candidate);\n'), /dv\.get\(candidate\): dv\.path\(\), a value this walk cannot trace/);
  // The sink named by a literal key, and by a key the code computes.
  assert.match(unresolvedAt("  void sdk.dataverse['get'](sdk.dataverse.path());\n"), /sdk\.dataverse\['get'\]\(sdk\.dataverse\.path\(\)\): sdk\.dataverse\.path\(\), a value/);
  assert.match(unresolvedAt("  const verb = 'get';\n  void sdk.dataverse[verb]('/solutions');\n"), /sdk\.dataverse\[verb\]\(…\): a member whose name the code computes/);
  // A `get` on a name that is not evidently a Map (a `let`) must resolve too; a `const` Map's is no send.
  assert.match(unresolvedAt('  let rows = new Map();\n  void rows.get(target);\n'), /rows\.get\(target\)/);
  assert.equal(unresolvedAt('  const rows = new Map();\n  void rows.get(target);\n'), '');
  inventory();
});
