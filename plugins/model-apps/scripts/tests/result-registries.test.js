'use strict'; // @test area=engine-core layer=unit kind=guard
// The engine's result registries (engine/contract/result-registries.js) held to their producers' source. Under safe diagnostics an
// engine text field outside its registry is a broken contract (the run answers the fixed failure envelope), so a registry must be
// exactly what the producers emit: a value they emit that is not listed would fail real runs; a value listed that nothing emits is a
// registry that no longer says what the producers do. Each scan is a fixed set of source patterns, stated beside it; a producer that
// starts to name its values another way (a new variable call site) fails the pinned list of dynamic call sites rather than slip past.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = require('../../engine/contract/result-registries.js');

const LIB = path.join(__dirname, '..', 'lib');
const read = (file) => fs.readFileSync(path.join(LIB, file), 'utf8');
const literals = (text) => [...text.matchAll(/'([a-zA-Z][a-zA-Z-]*)'/g)].map((m) => m[1]);
const sorted = (values) => [...new Set(values)].sort();

// The files whose checks a verification reports: the verify pass (engine/verify/: the coordinator and the family modules it was cut
// into) and the checkers whose `checks` it adds as they are, by their path from the plugin folder.
const PLUGIN = path.join(__dirname, '..', '..');
const VERIFY_PASS = ['verify-spec', 'check-plan', 'table-checks', 'binding-identity', 'view-xml', 'view-checks', 'chart-checks', 'dashboard-checks', 'form-checks', 'form-topology', 'subgrid-checks', 'form-label-checks', 'command-checks', 'process-flow-checks', 'app-shell', 'app-checks', 'page-checks', 'security-checks', 'ai-checks', 'managed-checks'].map((m) => `engine/verify/${m}.js`);
const VERIFY_PRODUCERS = [...VERIFY_PASS, 'engine/features/charts/verify.js', 'engine/features/tables/schema-feature-contract.js', 'engine/features/tables/date-behavior.js', 'engine/features/tables/field-security.js', 'engine/features/tables/status-reasons-keys.js'];
// Literals the patterns below also see that are not check kinds: an apply operation's kind (`tableFlags` — the check is `tableFlag`)
// and the Main-form membership read's own state (`{ kind: 'inconclusive', reason }`, engine/verify/app-checks.js), neither ever a check's kind.
const NOT_CHECK_KINDS = ['inconclusive', 'tableFlags'];

// Every literal check kind in the producers, by these patterns:
//   add('kind', …) addCheck('kind', …) push('kind', …) report('kind', …)   a check added by its kind
//   kind: 'kind'                                                          a check (or an operation) built as an object
//   KIND = 'kind'                                                         a checker's own kind constant
//   const kind = a ? 'x' : b ? 'y' : 'z';                                 a kind chosen among literals
function scannedCheckKinds() {
  const found = [];
  for (const file of VERIFY_PRODUCERS) {
    const src = fs.readFileSync(path.join(PLUGIN, file), 'utf8');
    for (const re of [/\b(?:add|addCheck|push|report)\(\s*'([a-zA-Z][a-zA-Z-]*)'/g, /\bkind:\s*'([a-zA-Z][a-zA-Z-]*)'/g, /\bKIND\s*=\s*'([a-zA-Z][a-zA-Z-]*)'/g]) {
      for (const m of src.matchAll(re)) found.push(m[1]);
    }
    for (const m of src.matchAll(/\bconst kind\s*=\s*([^;\n]+);/g)) found.push(...literals(m[1]));
  }
  return sorted(found).filter((k) => !NOT_CHECK_KINDS.includes(k));
}

test('every check kind the verify producers emit is registered, and every registered kind is one they emit', () => {
  const scanned = scannedCheckKinds();
  const registered = new Set(R.VERIFY_CHECK_KINDS);
  assert.deepEqual(scanned.filter((k) => !registered.has(k)), [], 'a kind the producers emit is missing from VERIFY_CHECK_KINDS');
  // The registered kinds no literal names are the managed families: verify-spec.js adds a bound group as `managed-${g.family}`.
  const managed = R.MANAGED_FAMILIES.map((family) => `managed-${family}`);
  assert.deepEqual(R.VERIFY_CHECK_KINDS.filter((k) => !scanned.includes(k) && !managed.includes(k)), [], 'a registered kind nothing emits');
  assert.equal(new Set(R.VERIFY_CHECK_KINDS).size, R.VERIFY_CHECK_KINDS.length, 'no kind is listed twice');
});

test('the managed families are the managed bindings\' own, and the environment-named kinds are registered', () => {
  assert.deepEqual([...R.MANAGED_FAMILIES], [...require('../lib/managed-bindings.js').FAMILIES]);
  for (const kind of R.ENVIRONMENT_NAMED_CHECK_KINDS) assert.ok(R.VERIFY_CHECK_KINDS.includes(kind), kind);
});

// The calls in the verify pass that add a check by a variable kind, pinned with what each variable can hold. A new one fails here:
// read where its kind comes from, register it, and add it to this list. (viewContentChecks: view-columns / view-content / view-filters /
// view-sort; chart-verify.js: chart-*; schema-feature-contract.js, date-behavior.js, field-security.js: tableFlag, dateTimeBehavior,
// isSecured, fieldSecurityProfile, fieldSecurityAssignment; `kind` in the forms checks: form-topology / form-field-state /
// form-identities, and the view, chart, form, dashboard and rule checks' own kind; `managed-${g.family}`: MANAGED_FAMILIES.)
const DYNAMIC_ADDS = ['add(c.kind', 'add(c.kind', 'add(c.kind', 'add(c.kind', 'add(kind', 'add(kind', 'add(kind', 'add(kind', 'add(kind', 'add(kind', 'add(kind', 'add(kind', 'add(`managed-${g.family}`', 'addCheck(kind'];
test('the calls that add a check by a variable kind are the known ones', () => {
  const pass = VERIFY_PASS.map((file) => fs.readFileSync(path.join(PLUGIN, file), 'utf8')).join('\n');
  const calls = (pass.match(/\b(?:add|addCheck)\(\s*(?!')[^,)]+(?=,)/g) || []).map((c) => c.replace(/\(\s*/, '('));
  assert.deepEqual(calls.sort(), [...DYNAMIC_ADDS].sort());
});

test('the plan registries are the build\'s own phases, item states, listed operations and command-state statuses', () => {
  assert.deepEqual([...R.PLAN_PHASES], [...require('../../engine/support/stages.js').PHASES]);
  // The writer is lib/sdk-build.js and the parts it was cut into (lib/build-writer/): read all of it.
  const build = require('./helpers/fresh-writer.js').writerSource().text;
  // item.state = 'unknown';   item.state = t.found === null ? 'unknown' : (t.found ? 'reuse' : 'create');   — an assignment, never `===`
  const states = [...build.matchAll(/\bitem\.state\s*=(?!=)\s*([^;\n]+)/g)].flatMap((m) => literals(m[1]));
  assert.deepEqual(sorted(states), sorted(R.PLAN_ITEM_STATES));
  // The removals are the engine's (engine/features/app/op-diff.js); a checkout may give it CRLF line ends (core.autocrlf), and the slice below ends at an LF `}`.
  const opDiff = fs.readFileSync(path.join(__dirname, '..', '..', 'engine', 'features', 'app', 'op-diff.js'), 'utf8').replace(/\r\n/g, '\n');
  const removals = opDiff.slice(opDiff.indexOf('function exactMainFormsRemovals'));
  assert.deepEqual(sorted([...removals.slice(0, removals.indexOf('\n}\n')).matchAll(/\bkind:\s*'([a-z-]+)'/g)].map((m) => m[1])), sorted(R.PLAN_ITEM_OPS));
  const start = build.indexOf('async function planCommandStatesForDryRun');
  const body = build.slice(start, build.indexOf('\n}\n', start));
  assert.deepEqual(sorted([...body.matchAll(/\bstatus:\s*'([a-z-]+)'/g)].map((m) => m[1])), sorted(R.COMMAND_STATE_PLAN_STATUSES));
});

test('the teardown phases are every phase the teardown planner names, and only those', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'engine', 'teardown', 'plan.js'), 'utf8');
  const named = [...new Set([...src.matchAll(/\bphase: '([a-z-]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(named, [...R.TEARDOWN_PHASES].sort());
});

test('the configuration-create codes are every code the configuration create guard can halt with', () => {
  const codes = [];
  for (const file of fs.readdirSync(LIB).filter((f) => f.endsWith('.js'))) {
    for (const m of read(file).matchAll(/'(configuration-create-[a-z-]+)'/g)) codes.push(m[1]);
  }
  // The create state and recovery moved their engine halves here, and their halt codes with them.
  const moved = path.join(__dirname, '..', '..', 'engine', 'features', 'configuration');
  for (const file of fs.readdirSync(moved).filter((f) => f.endsWith('.js'))) {
    for (const m of fs.readFileSync(path.join(moved, file), 'utf8').matchAll(/'(configuration-create-[a-z-]+)'/g)) codes.push(m[1]);
  }
  assert.deepEqual(sorted(codes), sorted(R.CONFIGURATION_CREATE_CODES));
});

test('the app-access states are the ones the roles read answers', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'engine', 'features', 'app', 'app-roles.js'), 'utf8');
  assert.deepEqual(sorted([...src.matchAll(/\bstate:\s*'([a-z-]+)'/g)].map((m) => m[1])), sorted(R.APP_ACCESS_STATES));
});
