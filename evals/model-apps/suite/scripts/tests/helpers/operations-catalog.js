'use strict';
// The operation catalogue: one declaration file per request operation (engine/operations/catalog/<id>.json), and the files generated
// from them. Before it, every unit that registered an operation or changed a profile cell edited the same three lists (the registry's
// requires, the policy's REQUEST_OPERATIONS / POLICY_ONLY_OPERATIONS, the `operations` rows of engine/profiles/*.json), so units that
// worked in parallel always conflicted there. Now a unit edits only its own operation's file and regenerates.
//
// A declaration:
//   id          the request operation id ('app.plan');
//   order       its place in the catalogue (describe(), the registry, the policy and the profiles list operations in this order);
//   module      the file in engine/operations that runs it, or null: an operation with no module is policy only (the policy decides it
//               for a host's own writer and the engine refuses a call to it as not callable). `policyOnly` says the same, on purpose
//               twice: registering an operation is a deliberate change of both. A registered operation may be policy only in some
//               profiles: `policyOnly` then lists them, and under each the engine refuses a call to it as if it had no module;
//   hostedModule  optional: the file that runs the operation on a hosted engine, in place of `module`, where the two do different work under
//               one name (data.plan). It has a descriptor of its own under the same id; the command line never loads or describes it;
//   variants    the variants of the operation a profile decides on its own (contract/request-policy.js OPERATION_VARIANTS);
//   local, hosting   each profile's cell for the operation and each variant ('on' | 'off' | 'later' | …);
//   reasons     per profile, why a cell is what it is (engine/policy.js says which cells need one).
//
// Generated (never edit by hand; `--write` rewrites them, `--check` exits 1 when one is stale):
//   engine/operations/index.js             per registered operation, in catalogue order: the require of its file, made when the
//                                          operation is first asked for (registry.js findOperation), and the requires its file
//                                          makes inside a function, which load on its first run (implementationRequires, below).
//                                          The ids are the table's keys, so a lookup by id, the list of what is registered and a
//                                          refusal of an unknown name load no operation's file;
//   engine/hosted-operations.js            per operation with a `hostedModule`: the same two requires, for that file. The engine's public entry
//                                          alone names it, so the command line cannot reach a hosted file;
//   engine/contract/request-operations.js  REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS and POLICY_ONLY_IN_PROFILE (request-policy.js
//                                          re-exports them);
//   engine/profiles/<profile>.json         its `operations` rows and the operations' and variants' `reasons`; every other part of
//                                          the profile (features, rules, limits, the other reasons, the key order) is kept as is.
//
// `--check` also loads every registered operation's descriptor and runs the engine's checks of it (checkDescriptors, below): the
// engine itself checks a descriptor only when a run first asks for that operation, so a defect in one that no test runs would
// otherwise wait for a maker to find it.
//
// `--check` and `--write` first refuse symbolic links and aliases within the engine/ tree, naming both paths for a hard-link
// alias. A hard link outside engine/ does not add a name the check can see (plainSources, below).
// Registered descriptors and relative requests must name existing `.js` or `.json` files under engine/ exactly as listed on disk.
// JSON files are not followed.
//
// The catalogue check reads string-literal arguments of `require(...)` and `module.require(...)`, including parenthesized
// callees and templates with no substitutions, in plain `.js` files reached by such requests. It guards the engine's own
// conventions; it is not a proof against code written to evade it. A computed request, a loader reached through an alias,
// and a locally re-bound `require` or `module` are outside its scope. The last can be reported as an import that does not
// happen: the check fails closed in that case.
// File names outside the engine's convention — upper case, spaces, a leading dot — are refused, not interpreted.
//
// Lazy loading evaluates descriptor files in a different order than eager loading. For an import the check reads, the
// catalogue keeps that order from mattering by refusing sibling imports. For one it does not read, the order of evaluation
// can differ; if the two files also form an import cycle and one captures state while it is being evaluated, an output can
// differ. The engine's own sources do none of these, and the differential against both bases shows no difference
// attributable to this unit.
//
//   node scripts/tests/helpers/operations-catalog.js --write
//   node scripts/tests/helpers/operations-catalog.js --check
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { writeGenerated } = require('./write-generated.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const PROFILES = ['local', 'hosting'];
const rel = (root, ...parts) => path.join(root, 'engine', ...parts);
const HEADER = (what) => [
  "'use strict';",
  '// Generated by scripts/tests/helpers/operations-catalog.js from engine/operations/catalog/*.json:',
  `// ${what}`,
  '// Do not edit by hand: change the operation\'s catalogue file and run `node scripts/tests/helpers/operations-catalog.js --write`',
  '// from evals/model-apps/suite.',
];

// What a hosted runtime may run is decided in a reviewed edit of this list, not by a catalogue file: every hosting cell that is not
// 'off' must be named here with its value. A catalogue file of a parallel unit that turns an operation on for hosting (or a new
// operation that arrives on) fails to load until this list says so. engine/tests/hosted-scope.test.js pins every hosting cell, the
// 'off' ones included.
//
// The three authoring operations are on: they are pure, so a hosted call sends nothing. The sample-data plan is on: its hosted form
// (operations/data-plan-live.js) runs natively, reads only, and is proved in a bare runtime (scripts/tests/build/data-plan-live.test.js). The search for one app, the hosted
// form of app.list (operations/app-list-hosted.js, engine/tests/app-list-hosted.test.js), is proved the same way and stays 'later' until the contract with the hosts has it.
// Every write a hosted engine could reach (solution.provision, solution.addPage, the general Web API request, the policy-only build)
// is closed, and the app's plan, verify and the other reads are 'later' until each runs natively in a bare runtime with its own proof;
// engine/tests/hosted-scope.test.js pins one row per hosting cell, and engine/tests/hosted-boundary.test.js proves that nothing
// admitted hosted sends a write.
const HOSTING_NOT_OFF = Object.freeze({
  'spec.validate': 'on', 'spec.lint': 'on', 'spec.render': 'on', 'data.plan': 'on',
  'app.plan': 'later', 'app.plan.changedOnly': 'later', 'app.build': 'later', 'app.build.changedOnly': 'later', 'app.verify': 'later',
  // Reads, 'later' until each is proved through a host's own native ports.
  'app.read': 'later', 'app.list': 'later', 'solution.inspect': 'later', 'table.list': 'later', 'language.list': 'later',
  'ai.preflight': 'later', 'table.lookupMetadata': 'later', 'app.commandStates': 'later',
  // The read-only Web API request (GET only), 'later' with the reads.
  'dataverse.read': 'later',
});
// An id is written into generated JavaScript, and must be a dotted operation name.
const ID_SHAPE = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const FILE_NAME_RULE = "the engine's sources use lower-case file names without spaces";
const SOURCE_SEGMENT = /^[a-z0-9_][a-z0-9._-]*$/;
const isSourceName = (name) => typeof name === 'string' && SOURCE_SEGMENT.test(name) && (name.endsWith('.js') || name.endsWith('.json'));

// Keep the leading steps, so checking existence can verify each intermediate directory against the listing as well.
function requestParts(request) {
  const steps = typeof request === 'string' && /^(?:\.\.?\/)+/.exec(request);
  if (!steps) return null;
  const segments = request.slice(steps[0].length).split('/');
  if (!segments.every((part) => SOURCE_SEGMENT.test(part)) || !isSourceName(segments.at(-1))) return null;
  return request.split('/');
}

/** The declarations, in catalogue order. Throws on a malformed one: the generated files must never be written from it. */
function readCatalog(root = PLUGIN_ROOT) {
  const dir = rel(root, 'operations', 'catalog');
  const listed = new Set(fs.readdirSync(path.dirname(dir), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name));
  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const entry = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (`${entry.id}.json` !== f) throw new Error(`engine/operations/catalog/${f}: its id must be its file name (${entry.id})`);
    if (!Number.isFinite(entry.order)) throw new Error(`engine/operations/catalog/${f}: order must be a number`);
    // `policyOnly` is true exactly when there is no module; a registered operation may still be policy only in some profiles (a list of
    // their names): there the engine refuses a call to it as not callable, as if it had no module, and describe() lists it apart.
    const inProfiles = Array.isArray(entry.policyOnly);
    if (inProfiles ? entry.module === null || entry.policyOnly.length === 0 || !entry.policyOnly.every((p) => PROFILES.includes(p)) || new Set(entry.policyOnly).size !== entry.policyOnly.length
      : entry.policyOnly !== (entry.module === null)) {
      throw new Error(`engine/operations/catalog/${f}: policyOnly is true exactly when module is null, or, for an operation with a module, a list of the profiles (${PROFILES.join(', ')}) it is policy only in`);
    }
    for (const id of [entry.id, ...(entry.variants || [])]) if (typeof id !== 'string' || !ID_SHAPE.test(id)) throw new Error(`engine/operations/catalog/${f}: ${JSON.stringify(id)} is not an operation id (dotted words)`);
    if (entry.module !== null && (!isSourceName(entry.module) || !listed.has(entry.module))) {
      throw new Error(`engine/operations/catalog/${f}: descriptor ${JSON.stringify(entry.module)} must match a file listed directly in engine/operations — ${FILE_NAME_RULE}`);
    }
    if (entry.hostedModule !== undefined && (entry.module === null || entry.hostedModule === entry.module || !isSourceName(entry.hostedModule) || !listed.has(entry.hostedModule))) {
      throw new Error(`engine/operations/catalog/${f}: hostedModule ${JSON.stringify(entry.hostedModule)} must match a file listed directly in engine/operations, other than its module — ${FILE_NAME_RULE}`);
    }
    for (const profile of PROFILES) {
      for (const id of [entry.id, ...(entry.variants || [])]) {
        if (typeof (entry[profile] || {})[id] !== 'string') throw new Error(`engine/operations/catalog/${f}: ${profile}.${id} has no cell`);
        if (profile === 'hosting' && entry.hosting[id] !== 'off' && HOSTING_NOT_OFF[id] !== entry.hosting[id]) throw new Error(`engine/operations/catalog/${f}: hosting.${id} is '${entry.hosting[id]}'; only HOSTING_NOT_OFF in scripts/tests/helpers/operations-catalog.js turns an operation on for hosting`);
      }
    }
    return entry;
  });
  const orders = entries.map((e) => e.order);
  if (new Set(orders).size !== orders.length) throw new Error('engine/operations/catalog: two operations share an order');
  return entries.sort((a, b) => a.order - b.order);
}

// Reject aliases even when nothing requires them, so a sibling cannot have a second name in the engine tree. Ignore the
// global link count: a backup outside engine/ might link to the same file. Use the exact names from the directory listing
// for relative requests, and use the file identity to match absolute paths (for example c:\\Engine\\… on Windows).
function plainSources(root) {
  const operationsDir = rel(root, 'operations');
  const identities = new Map();
  const files = new Set();
  const dirs = new Set();
  const refused = [];
  const show = (name) => path.relative(root, name).split(path.sep).join('/');
  (function walk(file) {
    const entry = fs.lstatSync(file, { bigint: true });
    const shown = show(file);
    const engineName = shown.slice('engine/'.length) || '.';
    if (entry.isSymbolicLink()) refused.push(`${shown} (a symbolic link)`);
    else if (entry.isDirectory()) {
      dirs.add(engineName);
      for (const name of fs.readdirSync(file).sort()) walk(path.join(file, name));
    } else if (entry.isFile()) {
      const name = path.posix.relative('operations', engineName);
      const id = `${entry.dev}:${entry.ino}`;
      if (identities.has(id)) refused.push(`${shown} (a hard link to ${show(path.join(operationsDir, identities.get(id)))} inside engine/)`);
      else identities.set(id, name);
      files.add(name);
    }
  })(rel(root));
  if (refused.length) throw new Error(`the engine's sources must be plain files, and these are not: ${refused.join(', ')} — remove the link, or make the file a copy`);
  return { identities, files, dirs };
}

// THE ONE READING OF A REQUIRE CALL, for the check of requires between operations (requireReader) and for the lists the generator
// writes (implementationRequires): a call of `require`, or of `module.require` — the name itself, however many parentheses are
// around it or around its argument — with one literal argument (single or double quotes, a template with nothing substituted),
// and never one in a comment or a string. Answers each as it is written, in source order, saying whether it is inside a function.
// A require reached any other way (an alias of `require`, `module['require']`, a comma expression) is not read, nor is one whose
// argument is not a literal (the engine's file rule refuses those: helpers/architecture.js 'dynamic-require').
//   requireCalls(ts, source)  →  [{ written: '../contract/r.js', inFunction: false }, { written: '../features/lint.js', inFunction: true }, …]
const loadTypeScript = () => require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'typescript-compiler.js')).loadVendoredTypeScript();
const parsed = (ts, file) => ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
function requireCalls(ts, source) {
  const unwrapped = (node) => { let inner = node; while (ts.isParenthesizedExpression(inner)) inner = inner.expression; return inner; };
  const isRequire = (callee) => (ts.isIdentifier(callee) && callee.text === 'require')
    || (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require' && ts.isIdentifier(unwrapped(callee.expression)) && unwrapped(callee.expression).text === 'module');
  const calls = [];
  (function visit(node, inFunction) {
    const argument = ts.isCallExpression(node) && isRequire(unwrapped(node.expression)) && node.arguments.length === 1 ? unwrapped(node.arguments[0]) : null;
    if (argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) calls.push({ written: argument.text, inFunction });
    ts.forEachChild(node, (child) => visit(child, inFunction || ts.isFunctionLike(node)));
  })(source, false);
  return calls;
}

// Every require a file under engine/ makes of another file (requireCalls, above: at the top of the file or inside a function):
//   const requiresOf = requireReader(root);
//   requiresOf('spec-lint.js')            →  ['../contract/r.js', 'shared/plan-options.js', …]
//   requiresOf.listed('SPEC-LINT.JS')     →  'spec-lint.js'   (the path the folder lists that file under; the name as given when there is no such file)
// Relative requests explicitly name a .js or .json file even on a case-insensitive filesystem; e.g. './x.js'
// and '../operations/x.js' both give 'x.js', but './X.js' does not. Keep matching absolute paths by identity for the sibling
// check (including drive-letter case on Windows). Packages and built-ins do not give edges. Each file is parsed once.
function requireReader(root) {
  const { identities, files, dirs } = plainSources(root);
  const ts = loadTypeScript();
  const operationsDir = rel(root, 'operations');
  const at = (name) => path.join(operationsDir, ...name.split('/'));
  const written = (file) => path.relative(operationsDir, file).split(path.sep).join('/');
  // The path the folder lists a file under, or null when there is no such file under engine/.
  const listedAs = (file) => { try { const s = fs.statSync(file, { bigint: true }); return (s.isFile() && identities.get(`${s.dev}:${s.ino}`)) || null; } catch { return null; } };
  const writtenFromEngine = (name) => path.posix.join('operations', name);
  function relativeTarget(name, request) {
    const fail = () => { throw new Error(`engine/${writtenFromEngine(name)}: require ${JSON.stringify(request)} must match a .js or .json file listed under engine/ — ${FILE_NAME_RULE}`); };
    const parts = requestParts(request);
    if (!parts) fail();
    const leaf = parts.pop();
    let dir = path.posix.dirname(writtenFromEngine(name));
    for (const part of parts) {
      dir = path.posix.join(dir, part);
      if (!dirs.has(dir)) fail();
    }
    const target = path.posix.relative('operations', path.posix.join(dir, leaf));
    if (!files.has(target)) fail();
    return target;
  }
  const calls = new Map();
  const callsOf = (name) => {
    if (!calls.has(name)) calls.set(name, requireCalls(ts, parsed(ts, at(name))));
    return calls.get(name);
  };
  const known = new Map();
  function requiresOf(name) {
    if (known.has(name)) return known.get(name);
    const found = [];
    known.set(name, found);
    if (!name.endsWith('.js') || !files.has(name)) return found;
    for (const call of callsOf(name)) {
      let target;
      if (call.written.startsWith('.')) target = relativeTarget(name, call.written);
      else if (path.isAbsolute(call.written)) {
        const asked = path.resolve(path.dirname(at(name)), call.written);
        target = listedAs(asked) || listedAs(`${asked}.js`) || listedAs(path.join(asked, 'index.js')) || written(asked);
      } else continue;
      if (!found.includes(target)) found.push(target);
    }
    return found;
  }
  requiresOf.listed = (name) => listedAs(at(name)) || name;
  requiresOf.calls = callsOf;
  requiresOf.relativeTarget = relativeTarget;
  return requiresOf;
}

// The operations whose implementation takes in another's (see implementationRequires): what an INTACT installation loads before
// each of these runs is what it loaded while the one file required the other. That is all this list keeps. It does not keep what
// an installation with a file missing did: there, the engine once failed as it was made, whatever was asked; now the operation
// that needs the missing file fails when it is asked for, and one that does not need it runs (AGENTS.md, "The lazy operation index").
const ALSO_LOADS = Object.freeze({ 'spec.lint': ['spec.validate'], 'app.plan': ['spec.validate'], 'app.build': ['app.plan'], 'dataverse.read': ['dataverse.request'], 'spec.writeDoc': ['spec.render'] });

// What each registered operation needs only to RUN: the relative requires its file makes inside a function (a lazy binding such as
// `const lintReport = (...args) => require('../features/app/lint-report.js').lintReport(...args);`, or a require in `run`), in
// source order, each once. A require at the top level of the file is what its descriptor needs, and the registry loads it with the
// descriptor. Read with the plugin's vendored TypeScript parser, so a require in a string, a comment or a template is not one.
//   { 'spec.lint': ['../features/app/lint-report.js'], 'spec.validate': [], … }
function implementationRequires(root = PLUGIN_ROOT, catalog) {
  // Which file requires which is the same reading (requireReader), so a require counts however it is written. Made first: a tree
  // that holds a link is refused before any of it is read.
  const requiresOf = requireReader(root);
  return implementationLists(root, catalog === undefined ? readCatalog(root) : catalog, requiresOf);
}

// An operation's hosted file is listed under '<id> (hosted)', a name no operation can have, and read as every other file is.
const hostedKey = (id) => `${id} (hosted)`;
const withHosted = (catalog) => catalog.filter((c) => c.module).flatMap((c) => [c, ...(c.hostedModule ? [{ id: hostedKey(c.id), module: c.hostedModule }] : [])]);

function implementationLists(root, catalog, requiresOf) {
  // The relative requires a file makes inside a function (requireCalls: the one reading of a call), in source order, each once,
  // as specifiers from engine/operations/.
  const lazyRequiresOf = (name) => {
    const specs = [];
    if (!name.endsWith('.js')) return specs;
    requiresOf(name); // Validate top-level requests in these files too, including for the standalone reader.
    for (const { written, inFunction } of requiresOf.calls(name)) {
      if (!inFunction) continue;
      if (!written.startsWith('.')) throw new Error(`engine/operations/${name}: a lazy require of '${written}' is not a relative .js file or .json file`);
      // Rebase the listed target from the importing file's folder to the index's folder.
      const target = requiresOf.relativeTarget(name, written);
      const spec = target.startsWith('../') ? target : `./${target}`;
      if (!specs.includes(spec)) specs.push(spec);
    }
    return specs;
  };
  const operations = withHosted(catalog);
  const own = Object.fromEntries(operations.map((e) => [e.id, lazyRequiresOf(e.module)]));
  const requiresFile = (file, other) => requiresOf(file).includes(requiresOf.listed(other));
  // What two operations share is in engine/operations/shared/, never in an operation's file (operationRequires, below, is the
  // check). A shared file's own lazy requires are part of what each operation that requires it loads before it runs.
  const sharedDir = rel(root, 'operations', 'shared');
  const shared = fs.existsSync(sharedDir) ? fs.readdirSync(sharedDir).filter((f) => f.endsWith('.js')).sort() : [];
  const out = {};
  for (const e of operations) {
    const specs = [...own[e.id]];
    const add = (list) => { for (const spec of list) if (!specs.includes(spec)) specs.push(spec); };
    // A file that does require another operation's (the check below refuses one in the product; a test may plant one) may reach
    // that file's lazy requires in its run, so they are listed with its own.
    for (const other of operations) if (other !== e && requiresFile(e.module, other.module)) add(own[other.id]);
    // What an operation loads of ANOTHER operation's implementation before it runs, kept as it was while its file required the
    // other's (the list then took in the other's lazy requires): an installation that cannot load one of these stops the operation
    // before it starts, as before — dropping one would let a run begin that used to be refused.
    for (const id of ALSO_LOADS[e.id] || []) {
      if (!own[id]) throw new Error(`ALSO_LOADS names an operation that is not registered: ${id}`);
      add(own[id]);
      for (const part of shared) if (requiresFile(operations.find((o) => o.id === id).module, `shared/${part}`)) add(lazyRequiresOf(`shared/${part}`));
    }
    for (const part of shared) if (requiresFile(e.module, `shared/${part}`)) add(lazyRequiresOf(`shared/${part}`));
    out[e.id] = specs;
  }
  return out;
}

// The names a refusal may quote in a finding's path, by profile: for every operation the profile can call (registered, and not
// policy only under it), its input's property names - less, for the command line, those only a hosted engine takes (`hostedInputs`): there
// such a name is any unknown one, and is not quoted - and the names its own admission quotes. Read off the loaded descriptors, so the
// generated list cannot name what no descriptor declares; `--check` regenerates it, so a descriptor that gains an input name makes
// the index stale. An operation file that exports no input (a planted one in the generator's own tests) contributes none.
//   { local: ['acknowledgeQuarantined', …], hosting: […] }
function pathTokens(root = PLUGIN_ROOT, catalog = readCatalog(root)) {
  const out = {};
  for (const profile of PROFILES) {
    const names = new Set();
    for (const e of catalog.filter((c) => c.module && !(Array.isArray(c.policyOnly) && c.policyOnly.includes(profile)))) {
      const op = require(rel(root, 'operations', (profile !== 'local' && e.hostedModule) || e.module)) || {};
      for (const name of Object.keys((op.input && op.input.properties) || {})) if (profile !== 'local' || !(op.hostedInputs || []).includes(name)) names.add(name);
      for (const name of op.admitTokens || []) names.add(name);
    }
    for (const name of names) if (!/^[\w.$-]+$/.test(name)) throw new Error(`engine/operations: an input name ${JSON.stringify(name)} cannot be written into the generated index`);
    out[profile] = [...names].sort();
  }
  return out;
}

// What a descriptor may declare of the engine itself, by name: the engine's services (engine/services.js SERVICES) and the views a
// run may ask for in `uses` (engine/bindings.js USES). The registry checks a descriptor against them but requires nothing above its
// folder, so it reads this generated copy; `--check` regenerates it, so a name added to either list makes the index stale. A root
// without those two files (a planted one in the generator's own tests) declares none.
//   { services: ['url', 'facts'], uses: ['warn', 'failure', 'safe'] }
// Read from the two files' text, not by loading them: loading an engine file here would also load, and keep, the generated lists
// this very run is about to write. The line read is the one list of names each file declares:
//   const SERVICES = Object.freeze(['url', 'facts']);
function declarable(root = PLUGIN_ROOT) {
  const names = (file, member) => {
    if (!fs.existsSync(rel(root, file))) return [];
    const found = new RegExp(`^const ${member} = Object\\.freeze\\(\\[([^\\]]*)\\]\\);`, 'm').exec(fs.readFileSync(rel(root, file), 'utf8'));
    if (!found) throw new Error(`engine/${file}: no \`const ${member} = Object.freeze([...]);\` to read the names from`);
    const list = found[1].split(',').map((item) => item.trim()).filter(Boolean).map((item) => item.replace(/^'|'$/g, ''));
    for (const name of list) if (!/^[\w.$-]+$/.test(name)) throw new Error(`engine/${file}: a name ${JSON.stringify(name)} cannot be written into the generated index`);
    return list;
  };
  return { services: names('services.js', 'SERVICES'), uses: names('bindings.js', 'USES') };
}

const requestIn = (file) => (spec, id) => {
  if (!requestParts(spec)) throw new Error(`engine/${file}: cannot emit require ${JSON.stringify(spec)} for ${id} — ${FILE_NAME_RULE}`);
  return `require('${spec}')`;
};

// The hosted files, in a file of their own that only the engine's public entry names (engine/index.js EMBEDDING): in the index, which every
// command loads, they would be within the command line's reach.
function renderHosted(catalog, implementations = {}) {
  const request = requestIn('hosted-operations.js');
  const fromRoot = (spec) => (spec.startsWith('../') ? spec.slice(1) : `./operations/${spec.slice(2)}`); // it is beside operations/, not in it
  return [
    ...HEADER('the operations a hosted engine runs from a file of their own, under the same id.'),
    '// Each: that file\'s descriptor, and what its run needs (operations/registry.js findChecked, loadImplementation).',
    'module.exports = Object.freeze({',
    ...catalog.filter((e) => e.hostedModule).map((e) => [
      `  '${e.id}': Object.freeze({`,
      `    descriptor: () => ${request(fromRoot(`./${e.hostedModule}`), e.id)},`,
      '    implementation: () => {', ...(implementations[hostedKey(e.id)] || []).map((s) => `      ${request(fromRoot(s), e.id)};`), '    },', '  }),',
    ].join('\n')),
    '});',
    '',
  ].join('\n');
}

function renderIndex(catalog, implementations = {}, tokens = {}, declared = { services: [], uses: [] }) {
  const request = requestIn('operations/index.js');
  return [
    ...HEADER('the operations the engine runs, in catalogue order.'),
    // One `module.exports = { … }`: the only export form the engine-crossings scan allows a file in engine/operations.
    // Each require is inside an arrow, so loading this file loads no operation: a command line that runs one operation loads that
    // one's descriptor (and what its top level requires), not all of them. The require stays a literal, so the architecture graph
    // and the hosted bundle still follow it.
    '// Each operation\'s descriptor (its id, schemas and run), by id: loaded by registry.js findOperation when the operation is first',
    '// asked for.',
    'const DESCRIPTORS = Object.freeze({',
    ...catalog.filter((e) => e.module).map((e) => `  '${e.id}': () => ${request(`./${e.module}`, e.id)},`),
    '});',
    // What each operation needs only to run loads on its first run (registry.js loadImplementation), so a process that runs one
    // operation does not load (and hold) every operation's code.
    "// What each operation needs only to run (the requires its file makes inside a function), loaded by registry.js loadImplementation",
    '// before the operation\'s first run.',
    'const IMPLEMENTATIONS = Object.freeze({',
    ...catalog.filter((e) => e.module).map((e) => {
      const specs = implementations[e.id] || [];
      return specs.length === 0 ? `  '${e.id}': () => {},` : [`  '${e.id}': () => {`, ...specs.map((s) => `    ${request(s, e.id)};`), '  },'].join('\n');
    }),
    '});',
    // Inert data: with it a refusal's path is rebuilt without loading any descriptor (engine/safe-envelope.js), so one operation's
    // refusal neither loads nor depends on another operation's file.
    '// The names a refusal may quote in a finding\'s path, by profile: every callable operation\'s input names and the names its',
    '// admission quotes (registry.js pathTokensOf).',
    'const PATH_TOKENS = Object.freeze({',
    ...PROFILES.map((p) => `  ${p}: Object.freeze([${(tokens[p] || []).map((n) => `'${n}'`).join(', ')}]),`),
    '});',
    '// What a descriptor may declare of the engine itself: its services and the views of a run (engine/services.js SERVICES,',
    '// engine/bindings.js USES), for registry.js checkDescriptor.',
    `const DECLARABLE = Object.freeze({ services: Object.freeze([${declared.services.map((n) => `'${n}'`).join(', ')}]), uses: Object.freeze([${declared.uses.map((n) => `'${n}'`).join(', ')}]) });`,
    'module.exports = { DESCRIPTORS, IMPLEMENTATIONS, PATH_TOKENS, DECLARABLE };',
    '',
  ].join('\n');
}

function renderRequestOperations(catalog) {
  const list = (ids) => `Object.freeze([${ids.map((id) => `'${id}'`).join(', ')}])`;
  return [
    ...HEADER('every request operation, and the ones the engine does not run.'),
    '// What they mean: contract/request-policy.js, which re-exports them.',
    `const REQUEST_OPERATIONS = ${list(catalog.map((e) => e.id))};`,
    `const POLICY_ONLY_OPERATIONS = ${list(catalog.filter((e) => e.policyOnly === true).map((e) => e.id))};`,
    '// The registered operations a profile still decides as policy only, by profile: under it a call is refused as not callable.',
    `const POLICY_ONLY_IN_PROFILE = Object.freeze({ ${PROFILES.map((p) => `${p}: ${list(catalog.filter((e) => Array.isArray(e.policyOnly) && e.policyOnly.includes(p)).map((e) => e.id))}`).join(', ')} });`,
    'module.exports = { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE };',
    '',
  ].join('\n');
}

// The profile with its operation rows and their reasons from the catalogue. A reason that is already there keeps its place, so
// regenerating an unchanged catalogue gives the same bytes; a new one goes after the last operation reason.
function renderProfile(catalog, profile, text) {
  const current = JSON.parse(text);
  const ids = catalog.flatMap((e) => [e.id, ...(e.variants || [])]);
  const operations = {};
  const reasons = {};
  for (const e of catalog) {
    for (const id of [e.id, ...(e.variants || [])]) operations[id] = e[profile][id];
    Object.assign(reasons, (e.reasons || {})[profile] || {});
  }
  const next = {};
  let lastOp = -1;
  const keys = Object.keys(current.reasons || {});
  keys.forEach((k, i) => { if (ids.includes(k)) lastOp = i; });
  const pending = Object.keys(reasons).filter((k) => !keys.includes(k));
  keys.forEach((k, i) => {
    if (!ids.includes(k)) next[k] = current.reasons[k];
    else if (k in reasons) next[k] = reasons[k];
    if (i === lastOp) for (const p of pending) next[p] = reasons[p];
  });
  if (lastOp === -1) for (const p of pending) next[p] = reasons[p];
  const out = {};
  for (const [k, v] of Object.entries(current)) out[k] = k === 'operations' ? operations : k === 'reasons' ? next : v;
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** Every generated file: { file (absolute), text }. */
function generated(root = PLUGIN_ROOT) {
  return generate(root).files;
}

function generate(root) {
  const requiresOf = requireReader(root);
  const catalog = readCatalog(root);
  // Validate requests in all reachable sources before executing any descriptor for pathTokens.
  const between = siblingRequires(catalog, requiresOf);
  const implementations = implementationLists(root, catalog, requiresOf);
  const hosted = rel(root, 'hosted-operations.js');
  const files = [
    { file: rel(root, 'operations', 'index.js'), text: renderIndex(catalog, implementations, pathTokens(root, catalog), declarable(root)) },
    // Kept, and emptied, when the last hosted file goes: the public entry names it.
    ...(catalog.some((e) => e.hostedModule) || fs.existsSync(hosted) ? [{ file: hosted, text: renderHosted(catalog, implementations) }] : []),
    { file: rel(root, 'contract', 'request-operations.js'), text: renderRequestOperations(catalog) },
    ...PROFILES.map((p) => {
      const file = rel(root, 'profiles', `${p}.json`);
      return { file, text: renderProfile(catalog, p, fs.readFileSync(file, 'utf8')) };
    }),
  ];
  return { files, between };
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null);

/** The generated files that differ from what the catalogue gives, plugin-relative. */
function stale(root = PLUGIN_ROOT) {
  return staleFiles(root, generated(root));
}

function staleFiles(root, files) {
  return files.filter((g) => read(g.file) !== g.text).map((g) => path.relative(root, g.file).split(path.sep).join('/'));
}

/** Writes every generated file that changed; returns their plugin-relative paths. */
function write(root = PLUGIN_ROOT) {
  const changed = [];
  for (const g of generated(root)) {
    if (read(g.file) === g.text) continue;
    writeGenerated(g.file, g.text);
    changed.push(path.relative(root, g.file).split(path.sep).join('/'));
  }
  return changed;
}

/**
 * The operation files that require another operation's file, as `<file> requires <file>`, or `<file> requires <file> (through
 * <file>, then <file>)` when it does so through files it requires: none, in a tree `--check` passes. Such a require would load the
 * other operation whenever the one is asked for, so admitting or refusing one request would depend on another operation's file.
 * What two operations share goes in engine/operations/shared/.
 *
 * Read with the parser (requireReader, above), and followed through every file of the engine an operation's file requires, at the
 * top of a file or inside a function — a shared file, or any other. Two things are not followed: the generated index
 * (engine/operations/index.js), which names every operation's file on purpose, each behind a function the registry calls for the
 * one asked for; and a file outside engine/, which the engine's file rule lets no engine file require.
 */
function operationRequires(root = PLUGIN_ROOT, catalog) {
  const requiresOf = requireReader(root);
  return siblingRequires(catalog === undefined ? readCatalog(root) : catalog, requiresOf);
}

function siblingRequires(catalog, requiresOf) {
  const operations = withHosted(catalog);
  // The registered operations' files, each under the path its folder lists it by (the catalogue's name for it, in a current tree).
  const registered = new Map(operations.map((e) => [requiresOf.listed(e.module), e.module]));
  const followed = (name) => name !== 'index.js' && !name.startsWith('../../') && name.endsWith('.js');
  const found = [];
  for (const e of operations) {
    // Breadth first, so the way reported to another operation's file is a shortest one; that file itself is not gone through.
    const seen = new Set([requiresOf.listed(e.module)]);
    const queue = [{ file: e.module, through: [] }];
    for (let next = 0; next < queue.length; next += 1) {
      const { file, through } = queue[next];
      for (const target of requiresOf(file)) {
        if (seen.has(target)) continue;
        seen.add(target);
        if (registered.has(target)) found.push(`${e.module} requires ${registered.get(target)}${through.length ? ` (through ${through.join(', then ')})` : ''}`);
        else if (followed(target)) queue.push({ file: target, through: [...through, target] });
      }
    }
  }
  return found;
}

/**
 * Loads every registered operation's descriptor and runs the engine's own checks of each: the registry's (its result schema, its
 * ports and views, what it declares against the policy's lists) and the engine's (the services it names, what its run is handed).
 * Throws the first defect.
 * An operation with a hosted file has that one's descriptor checked too.
 * @returns {number} how many operations were checked
 */
function checkDescriptors(root = PLUGIN_ROOT) {
  const { OPERATION_IDS } = require(rel(root, 'operations', 'registry.js'));
  const { checkedOperation } = require(rel(root, 'create-with-profile.js'));
  const file = rel(root, 'hosted-operations.js');
  const hosted = fs.existsSync(file) ? require(file) : {};
  for (const id of Object.keys(hosted)) if (!checkedOperation(id, hosted)) throw new Error(`engine/hosted-operations.js: '${id}' is not a registered operation`);
  return OPERATION_IDS.map((id) => checkedOperation(id)).length;
}

/**
 * The whole of `--check`: the generated files are current, every descriptor passes the engine's checks, and no operation's file
 * requires another's. Answers `{ stale }`, the generated files that are out of date (nothing else is looked at then: a stale index
 * is regenerated first, though its sources have already been checked for links and unsupported requests); throws a descriptor's
 * defect, or the requires between operations.
 * @returns {{ stale: string[] }}
 */
function check(root = PLUGIN_ROOT) {
  const { files, between } = generate(root);
  const off = staleFiles(root, files);
  if (off.length) return { stale: off };
  checkDescriptors(root);
  if (between.length) throw new Error(`engine/operations: ${between.join('; ')} — an operation's file may not require another operation's: move what they share to engine/operations/shared/`);
  return { stale: [] };
}

module.exports = { readCatalog, implementationRequires, operationRequires, pathTokens, declarable, renderIndex, renderRequestOperations, renderProfile, generated, stale, write, checkDescriptors, check, plainSources };

if (require.main === module) {
  if (process.argv[2] === '--write') {
    const changed = write();
    process.stdout.write(changed.length ? `wrote ${changed.join(', ')}\n` : 'operation files up to date\n');
  } else {
    // A defect of a descriptor, or a require between operations, throws: the process exits 1 with its text. The line is the one a
    // current tree has always printed.
    const { stale: off } = check();
    if (off.length) {
      process.stderr.write(`stale: ${off.join(', ')}: run \`node scripts/tests/helpers/operations-catalog.js --write\` from evals/model-apps/suite\n`);
      process.exitCode = 1;
    } else process.stdout.write('operation files up to date\n');
  }
}
