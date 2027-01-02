'use strict';
// Records the portable cases a host runs in its own script engine: .github/hosting-package/portable-cases.json.
//
//   node scripts/tests/helpers/portable-cases-record.js --write        from evals/model-apps/suite
//
// Each case is asked of the engine here, over the stateful fake environment the suite builds apps in, and what was asked, what was answered
// and what was sent is kept. So a case holds only what a real run met. The file is an input afterwards, never made again by a test
// (hosts/hosting-package-cases.test.js runs it): a change that moves an answer is read in the difference this command leaves.

const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('./plugin-root.js');
const { makeTempDir } = require('./temp-dirs.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./lifecycle-harness.js');

const FOLDER = path.join(REPO_ROOT, '.github', 'hosting-package');
const FILE = path.join(FOLDER, 'portable-cases.json');
const engine = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));
require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
const core = require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'));
const ORIGIN = 'https://contoso.crm.dynamics.com';

function specOf(change = () => {}) {
  const table = (schemaName, displayName, columns) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns });
  const spec = {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' },
    app: { name: 'Tasks' },
    entities: [
      table('contoso_project', 'Project', [{ schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', options: ['Gold', 'Silver'] }]),
      table('contoso_task', 'Task', [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }]),
    ],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_task', title: 'Tasks' }] }] }] },
  };
  change(spec);
  return spec;
}
const ROWS = () => ({
  contoso_project: [{ contoso_name: 'Alpha', contoso_tier: 'Gold' }],
  contoso_task: [{ contoso_name: 'Zürich', contoso_note: "it's", $parent: { entity: 'contoso_project', match: { contoso_name: 'Alpha' } } }],
});
const withRows = (spec) => { spec.sampleData = ROWS(); };
const UNSUPPORTED = {
  'a dashboard': (s) => { s.dashboards = [{ name: 'Board', entity: 'contoso_task', components: [] }]; },
  'a script': (s) => { s.webResources = [{ name: 'contoso_a.js', type: 'js', content: 'var a;' }]; },
  'no solution': (s) => { delete s.solution; },
  'an assignment of people': (s) => { s.personas = [{ persona: 'Lead', assignTo: { users: ['lead@contoso.com'] } }]; },
  'rows without a key': (s) => { s.sampleData = { contoso_task: [{ contoso_note: 'no name' }] }; },
};

// An environment with the app of `built`, and the requests it is asked.
async function environment(built) {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('portable-cases-'));
  if (built) {
    const { result } = await harness.build(built, { verify: false });
    if (!result.ok) throw new Error(`the app of a case was not built: ${JSON.stringify(result.errors)}`);
  }
  return org;
}

const runner = () => (0, eval)(fs.readFileSync(path.join(FOLDER, 'portable-runner.js'), 'utf8'))(engine, core); // eslint-disable-line no-eval

// One case: its run is repeated with one more recorded reply until nothing is asked that has none.
async function record({ id, name, request, hooks, org, change = () => null }) {
  const given = { id, name, request, ...(hooks ? { hooks } : {}), ...(org ? { app: 'contoso_tasks', signing: ['engine', 'host'], replies: {} } : {}), answer: null, ...(org ? { sends: [] } : {}) };
  for (;;) {
    const { runs: [run] } = JSON.parse(await runner().run(JSON.stringify(given)));
    if (run.faults.length) throw new Error(`${name}: ${run.faults.join('; ')}`);
    if (run.unexpected.length === 0) {
      given.answer = run.answer;
      if (org) given.sends = [...run.sends].sort();
      return given;
    }
    for (const asked of new Set(run.unexpected)) {
      const [method, url] = [asked.slice(0, asked.indexOf(' ')), ORIGIN + asked.slice(asked.indexOf(' ') + 1)];
      const met = await org.request({ method, url, headers: {} });
      given.replies[asked] = [change(decodeURIComponent(asked)) || { status: met.statusCode, body: met.body ? JSON.parse(met.body) : {} }];
    }
  }
}

async function cases() {
  const out = [];
  const add = async (one) => out.push(await record(one));
  const validate = (spec, hooks) => ({ request: { op: 'spec.validate', input: { spec } }, hooks });
  const plan = (spec) => ({ request: { op: 'data.plan', input: { spec } } });

  await add({ id: 'C13', name: 'a spec a hosted build takes whole: nothing unsupported', ...validate(specOf(withRows)) });
  await add({ id: 'C13', name: 'a kind the host has not turned on is named', ...validate(specOf(withRows), { enabledKinds: ['entities', 'relationships'] }) });
  const empty = await environment(null);
  for (const [what, change] of Object.entries(UNSUPPORTED)) {
    await add({ id: 'C13', name: `${what}: named while the spec is checked`, ...validate(specOf((s) => { withRows(s); change(s); })) });
    await add({ id: 'C13', name: `${what}: the plan is refused and nothing is read`, ...plan(specOf((s) => { withRows(s); change(s); })), org: empty });
  }
  const broken = specOf((s) => { s.entities[1].columns = Array.from({ length: 25 }, (_, i) => ({ schemaName: `contoso_c${i}`, displayName: 'C', type: 'Hologram' })); });
  await add({ id: 'C14', name: 'errors have a code and a place, and a list that was cut says so', ...validate(broken) });
  await add({ id: 'C14', name: 'the lint report', request: { op: 'spec.lint', input: { spec: specOf((s) => { s.entities[1].columns[0].displayName = 'contoso_note'; }) } } });
  await add({ id: 'C15', name: 'a document that names its environment by a label', request: { op: 'spec.render', input: { spec: specOf(), view: 'doc', envLabel: 'Contoso' } } });
  await add({ id: 'C15', name: 'a label beside another view is refused', request: { op: 'spec.render', input: { spec: specOf(), view: 'app', envLabel: 'Contoso' } } });

  const built = await environment(specOf());
  const seeded = await environment(specOf(withRows));
  const partly = await environment(specOf((s) => { s.sampleData = { contoso_project: ROWS().contoso_project }; }));
  await add({ id: 'C47', name: 'every row is missing', ...plan(specOf(withRows)), org: built });
  await add({ id: 'C47', name: 'a parent is there and its row is missing', ...plan(specOf(withRows)), org: partly });
  await add({ id: 'C47', name: 'every row is there', ...plan(specOf(withRows)), org: seeded });
  // The environment has the reason at a value and in a state of its own; the plan goes by those, and says where the spec names another.
  const reasoned = (s, more = {}) => { withRows(s); s.entities[0].statusReasons = [{ label: 'In Review', state: 'Active', ...more }]; s.sampleData.contoso_project[0].statusReason = 'In Review'; };
  await add({ id: 'C47', name: 'a row with a status reason that exists', ...plan(specOf((s) => reasoned(s, { value: 7 }))), org: await environment(specOf((s) => { reasoned(s); delete s.sampleData; })) });
  await add({ id: 'C47', name: 'a row with a status reason nobody made', ...plan(specOf(reasoned)), org: built });
  await add({ id: 'C47', name: 'the tables are not there', ...plan(specOf(withRows)), org: await environment(null) });
  const error = (status) => ({ status, body: { error: { code: '0x80040220', message: 'refused' } } });
  const at = (part, reply) => (asked) => (asked.includes(part) ? reply : null);
  await add({ id: 'C18', name: 'the rows may not be read', ...plan(specOf(withRows)), org: built, change: at('/contoso_tasks?', error(403)) });
  await add({ id: 'C18', name: 'the read of a table fails', ...plan(specOf(withRows)), org: built, change: at("LogicalName='contoso_project')?", error(400)) });
  await add({ id: 'C18', name: 'the answer says there are more rows than it holds', ...plan(specOf(withRows)), org: seeded, change: at('/contoso_projects?', { status: 200, body: { '@odata.count': 5, value: [] } }) });
  return out;
}

async function main(argv) {
  if (argv.length !== 1 || argv[0] !== '--write') {
    process.stderr.write('usage: node scripts/tests/helpers/portable-cases-record.js --write\n');
    return 2;
  }
  fs.writeFileSync(FILE, `${JSON.stringify({ about: 'Recorded by evals/model-apps/suite/scripts/tests/helpers/portable-cases-record.js. Run each with portable-runner.js.', cases: await cases() }, null, 1)}\n`);
  return 0;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });

module.exports = { FILE, FOLDER };
