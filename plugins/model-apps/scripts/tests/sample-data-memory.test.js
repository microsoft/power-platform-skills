'use strict'; // @test area=cli layer=unit kind=behaviour
// Memory: the sample-data operations must not need more memory than the build's sample-data phase called directly, as the command line
// runs it today. Sample rows can be many, and the engine copies its request once; the Node host (scripts/host/sample-data-run.js) keeps
// the rows out of that copy and hands them by reference. Each run here is its own process under an 80 MB heap: a plan and an insert of
// 128,000 keyless rows, through the engine and directly. Each must finish (a heap that runs out aborts the process) and answer the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(__dirname, '..', '..');
const ROWS = 128000;

// The child: a spec of ROWS keyless rows, a stand-in SDK that answers one id per row and keeps nothing, and one of the four runs.
const CHILD = `
const [mode, count] = process.argv.slice(1);
const root = process.cwd();
const spec = {
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  relationships: [],
  sampleData: { contoso_project: Array.from({ length: Number(count) }, (_, i) => ({ contoso_note: 'P' + i })) },
};
const dataModel = { entities: { contoso_project: { logicalName: 'contoso_project', entitySetName: 'contoso_projects' } }, globalChoiceIds: {}, statusReasonValues: {}, columns: {}, relationships: [], lookupLabels: {} };
let sends = 0;
let n = 0;
const sdk = { async seedRecordGraph(groups) { sends += 1; return { createdIds: { [groups[0].entityLogical]: groups[0].records.map(() => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0')) } }; } };
const provision = {};
const records = {};
const quiet = { emit: () => {}, line: () => {} };
(async () => {
  let answer;
  if (mode === 'op-plan') answer = await require(root + '/scripts/host/sample-data-run.js').planSampleDataOnEngine(spec);
  if (mode === 'direct-plan') answer = { steps: require(root + '/engine/build/sample-rows.js').sampleSteps(spec, false).map(({ phase, label }) => ({ phase, label })) };
  if (mode === 'op-add') answer = await require(root + '/scripts/host/sample-data-run.js').addSampleDataOnEngine(spec, { origin: 'https://contoso.crm.dynamics.com', sdk, provision, dataModel, records, ...quiet });
  if (mode === 'direct-add') {
    const { makeRunner } = require(root + '/engine/features/tables/entity-provision.js');
    const { sampleDataPhase } = require(root + '/engine/build/writer/sample-data.js');
    const runner = makeRunner({ emit: quiet.emit, total: 1 });
    await sampleDataPhase({ spec, sdk, provision, has: (p) => p === 'sample-data', opts: { seededSamples: null, env: 'https://contoso.crm.dynamics.com' }, ports: { diagnostics: { line: quiet.line } } }, { runner, result: { created: { records } }, dataModel });
    answer = { tables: Object.keys(records).map((table) => ({ table, rows: records[table].length })) };
  }
  process.stdout.write(JSON.stringify({ answer, sends }));
})().catch((error) => { process.stderr.write(String(error && error.stack || error)); process.exit(3); });
`;

function run(mode) {
  const child = spawnSync(process.execPath, ['--max-old-space-size=80', '-e', CHILD, mode, String(ROWS)], {
    cwd: PLUGIN, encoding: 'utf8', timeout: 240000,
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  return { status: child.status, signal: child.signal, out: child.stdout ? JSON.parse(child.stdout || 'null') : null, err: String(child.stderr || '').slice(0, 2000) };
}

test(`sample data under an 80 MB heap: a plan of ${ROWS} rows through the engine finishes and answers as the phase's plan does`, () => {
  const direct = run('direct-plan');
  const viaOp = run('op-plan');
  assert.equal(direct.status, 0, direct.err);
  assert.equal(viaOp.status, 0, viaOp.err);
  assert.deepEqual(viaOp.out, direct.out);
  assert.deepEqual(viaOp.out.answer.steps, [{ phase: 'sample-data', label: `${ROWS} sample record(s) -> contoso_project` }]);
});

test(`sample data under an 80 MB heap: an insert of ${ROWS} rows through the engine finishes and sends as the phase does`, () => {
  const direct = run('direct-add');
  const viaOp = run('op-add');
  assert.equal(direct.status, 0, direct.err);
  assert.equal(viaOp.status, 0, viaOp.err);
  assert.deepEqual(viaOp.out, direct.out);
  assert.deepEqual(viaOp.out, { answer: { tables: [{ table: 'contoso_project', rows: ROWS }] }, sends: 1 });
});
