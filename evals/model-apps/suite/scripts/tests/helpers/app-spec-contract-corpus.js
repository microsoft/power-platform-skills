'use strict';
// The App Spec contract corpus: a frozen set of specs and the exact result `validateAppSpec`, `lintAppSpec` and
// `migrateAppSpec` gave for each, under every validation profile and every downgrade the callers use.
//
// It is the oracle for moving the contract into a pure layer (engine/contract): the move may change where code lives, never
// a finding. The inputs are frozen in the corpus file rather than read from the fixtures at test time, so an eval fixture
// can change without silently changing what the oracle checks.
//
// Inputs come from three places:
//   * every App Spec in the repository (the samples and the eval fixtures);
//   * deterministic mutations of a few of them — each top-level key, and each key one level down, deleted, renamed and
//     given a value of the wrong type — so the error paths are covered, not only the clean ones;
//   * the specs the test suite itself hands the three functions, recorded with helpers/record-app-spec-calls.js.
//
// Refresh (only when a behaviour change is intended and reviewed):
//   node scripts/tests/helpers/app-spec-contract-corpus.js --write [<recorded-jsonl-dir>]
// Without a recorded folder the recorded specs already in the corpus are kept.

const { PLUGIN_ROOT, REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const PLUGIN = path.join(PLUGIN_ROOT);
const REPO = path.join(REPO_ROOT, '.');
const CORPUS = path.join(__dirname, '..', 'golden', 'app-spec-contract.json.gz');

// Read-only verification's downgrades (verify-model-app.js) and download's reconstructed plan (download-model-app.js): the
// option sets that change which findings are errors and which are warnings.
const VERIFY_OPTS = { profile: 'deploy', relationshipCollisions: 'warn', columnValues: 'warn', fieldOptionKeys: 'warn', primaryAttributeKeys: 'warn', viewKeys: 'warn', declaredKeyCollisions: 'warn' };
const OPTION_SETS = [
  { profile: 'design' },
  { profile: 'plan' },
  { profile: 'deploy' },
  { profile: 'structural' },
  { profile: 'plan', reconstructed: true },
  VERIFY_OPTS,
];

const MUTATION_SOURCES = [
  'plugins/model-apps/samples/app-spec.support-desk.json',
  'evals/model-apps/app-builder/fixtures/5-process-logic/app-spec.json',
  'evals/model-apps/app-builder/fixtures/17-declared-web-resource/app-spec.json',
  'evals/model-apps/app-builder/fixtures/18-configuration-items/app-spec.json',
  'evals/model-apps/app-builder/fixtures/22-declared-dashboard/app-spec.json',
  'evals/model-apps/app-builder/fixtures/24-declared-bpf/app-spec.json',
];

function repositorySpecFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!entry.name.endsWith('.json')) continue;
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.solution && (parsed.app || parsed.entities)) {
        out.push(path.relative(REPO, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(path.join(PLUGIN, 'samples'));
  walk(path.join(REPO, 'evals', 'model-apps'));
  return out;
}

function wrongType(value) {
  if (value === null) return 0;
  if (Array.isArray(value)) return {};
  switch (typeof value) {
    case 'string': return 42;
    case 'number': return 'x';
    case 'boolean': return 'yes';
    case 'object': return [];
    default: return null;
  }
}

// Each mutation applied to a fresh copy; `at` is a path of keys (an array index only for "the first element").
function mutations(spec) {
  const out = [];
  const apply = (at, how) => {
    const copy = JSON.parse(JSON.stringify(spec));
    let parent = copy;
    for (const k of at.slice(0, -1)) parent = parent[k];
    const key = at[at.length - 1];
    if (how === 'delete') delete parent[key];
    else if (how === 'rename') { parent[`${key}_renamed`] = parent[key]; delete parent[key]; }
    else parent[key] = wrongType(parent[key]);
    out.push(copy);
  };
  for (const top of Object.keys(spec)) {
    for (const how of ['delete', 'rename', 'type']) apply([top], how);
    const value = spec[top];
    const holder = Array.isArray(value) ? (value[0] && typeof value[0] === 'object' && !Array.isArray(value[0]) ? [top, 0] : null)
      : (value && typeof value === 'object' ? [top] : null);
    if (!holder) continue;
    const node = holder.length === 2 ? value[0] : value;
    for (const second of Object.keys(node)) for (const how of ['delete', 'rename', 'type']) apply([...holder, second], how);
  }
  return out;
}

function readRecorded(dir) {
  const calls = [];
  for (const file of fs.readdirSync(dir).sort()) {
    for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
      if (!line) continue;
      try { calls.push(JSON.parse(line)); } catch { /* a record cut short by a killed process */ }
    }
  }
  return calls;
}

// One case per (function, spec, options). Specs are stored once, as JSON text, and each case re-parses its own copy, so
// a function that mutates its input cannot leak into the next case.
function buildInputs(recordedDir, previous) {
  const specs = [];
  const index = new Map();
  const cases = [];
  const caseKeys = new Set();
  const specId = (spec) => {
    const text = JSON.stringify(spec);
    if (!index.has(text)) { index.set(text, specs.length); specs.push(text); }
    return index.get(text);
  };
  const add = (fn, spec, opts) => {
    if (spec === undefined) return;
    const s = specId(spec);
    const key = JSON.stringify([fn, s, opts === undefined ? null : opts]);
    if (caseKeys.has(key)) return;
    caseKeys.add(key);
    cases.push(opts === undefined ? { fn, spec: s } : { fn, spec: s, opts });
  };
  const everything = (spec) => {
    for (const opts of OPTION_SETS) add('validate', spec, opts);
    add('lint', spec);
    add('migrate', spec);
  };
  for (const rel of repositorySpecFiles()) everything(JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8')));
  for (const rel of MUTATION_SOURCES) for (const m of mutations(JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8')))) everything(m);
  const recorded = recordedDir ? readRecorded(recordedDir)
    : (previous ? previous.cases.filter((c) => c.recorded).map((c) => ({ fn: c.fn, args: [JSON.parse(previous.specs[c.spec]), c.opts] })) : []);
  for (const call of recorded) {
    const [spec, opts] = call.args || [];
    if (!spec || typeof spec !== 'object') continue;
    const before = cases.length;
    add(call.fn, spec, call.fn === 'validate' ? (opts || {}) : undefined);
    if (cases.length > before) cases[cases.length - 1].recorded = true;
  }
  // A recorded spec is also run through every profile and the linter, not only the call the suite made.
  for (const c of cases.filter((x) => x.recorded)) everything(JSON.parse(specs[c.spec]));
  return { specs, cases };
}

// The exact, comparable text of one call. A throw is a result too (the message, not the stack: the stack names files).
// `api` is { validateAppSpec, lintAppSpec, migrateAppSpec }, from any realm; JSON is passed in so a result built in another
// realm is serialized by that realm's own JSON and compared as text.
function runCase(api, specText, c, json = JSON) {
  const spec = json.parse(specText);
  try {
    if (c.fn === 'validate') return json.stringify(api.validateAppSpec(spec, c.opts === undefined ? undefined : json.parse(JSON.stringify(c.opts))));
    if (c.fn === 'lint') return json.stringify(api.lintAppSpec(spec));
    const out = api.migrateAppSpec(spec);
    return json.stringify({ out, input: spec });
  } catch (e) {
    return JSON.stringify({ threw: String(e && e.message) });
  }
}

function readCorpus() {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(CORPUS)).toString('utf8'));
}

function writeCorpus(corpus) {
  // mtime 0 and a fixed level keep the bytes a function of the content alone.
  fs.writeFileSync(CORPUS, zlib.gzipSync(Buffer.from(JSON.stringify(corpus), 'utf8'), { level: 9 }));
}

module.exports = { CORPUS, OPTION_SETS, VERIFY_OPTS, buildInputs, runCase, readCorpus, mutations };

if (require.main === module) {
  if (process.argv[2] !== '--write') {
    console.error('usage: node app-spec-contract-corpus.js --write [<recorded-jsonl-dir>]');
    process.exit(2);
  }
  const previous = fs.existsSync(CORPUS) ? readCorpus() : null;
  const { specs, cases } = buildInputs(process.argv[3], previous);
  const api = { ...require('../../../../../../plugins/model-apps/scripts/host/app-spec.js'), ...require('../../../../../../plugins/model-apps/engine/contract/spec-lint.js') };
  const pluginVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.plugin', 'plugin.json'), 'utf8')).version;
  for (const c of cases) c.out = runCase(api, specs[c.spec], c);
  writeCorpus({ pluginVersion, specs, cases });
  const counts = cases.reduce((acc, c) => { acc[c.fn] = (acc[c.fn] || 0) + 1; return acc; }, {});
  console.log(`wrote ${path.relative(process.cwd(), CORPUS)}: ${specs.length} specs, ${cases.length} cases ${JSON.stringify(counts)}, plugin ${pluginVersion}`);
}
