'use strict'; // @test area=cli layer=unit kind=behaviour
// Memory: the sample-data operations must not need more memory than the build's sample-data phase called directly, as the command line
// runs it today. Sample rows can be many, and the engine copies its request once; the Node host (scripts/host/sample-data-run.js) keeps
// the rows out of that copy and hands them by reference. A plan and an insert of 128,000 rows (each keyed by a unique name), through the engine and directly.
//
// Relative, never a fixed limit (helpers/heap-ladder.js): the direct phase's smallest passing heap is found on THIS Node, and the run
// through the engine must finish under that limit plus MARGIN_MB, in a fresh process each, and answer the same. The margin is one rung:
// V8's noise near a limit, and the engine's own code, which every command-line route through the engine loads. A copy of the 128,000
// rows costs more than that. The plan and the insert checks run at once: each is a ladder of whole processes.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { smallestPassing } = require('../helpers/heap-ladder.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const ROWS = 128000;
const MARGIN_MB = 8;

// The child: a spec of ROWS rows, each with a unique primary name (a re-run finds a row by it), a stand-in SDK that answers one id per row and keeps nothing, and one of the four runs.
const CHILD = `
const [mode, count] = process.argv.slice(1);
const root = process.cwd();
const spec = {
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  relationships: [],
  sampleData: { contoso_project: Array.from({ length: Number(count) }, (_, i) => ({ contoso_name: 'P' + i })) },
};
const dataModel = { entities: { contoso_project: { logicalName: 'contoso_project', entitySetName: 'contoso_projects' } }, globalChoiceIds: {}, statusReasonValues: {}, columns: {}, relationships: [], lookupLabels: {} };
let sends = 0;
let n = 0;
const sdk = { withTransport() { return this; }, async seedRecordGraph(groups) { sends += 1; return { createdIds: { [groups[0].entityLogical]: groups[0].records.map(() => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0')) } }; } };
const provision = {};
const records = {};
const quiet = { emit: () => {}, line: () => {} };
(async () => {
  let answer;
  if (mode === 'op-plan') answer = await require(root + '/scripts/host/sample-data-run.js').planSampleDataOnEngine(spec);
  if (mode === 'direct-plan') answer = { steps: require(root + '/engine/build/sample-rows.js').sampleSteps(spec, false).map(({ phase, label }) => ({ phase, label })) };
  if (mode === 'op-add') {
    // The build hands the phase its own runner (it has planned already); so does this, the same runner the direct mode makes.
    const runner = require(root + '/engine/features/tables/entity-provision.js').makeRunner({ emit: quiet.emit, total: 1 });
    answer = await require(root + '/scripts/host/sample-data-run.js').addSampleDataOnEngine(spec, { origin: 'https://contoso.crm.dynamics.com', sdk, provision, dataModel, records, runner, ...quiet });
  }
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

// One run in a fresh child under `limitMb`: { status, out, err } (a heap that runs out aborts the child, so status is not 0).
function run(mode, limitMb) {
  const child = spawn(process.execPath, [`--max-old-space-size=${limitMb}`, '-e', CHILD, mode, String(ROWS)], {
    cwd: PLUGIN,
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  const out = [];
  const err = [];
  child.stdout.on('data', (c) => out.push(c));
  child.stderr.on('data', (c) => err.push(c));
  return new Promise((resolve) => child.on('close', (status) => resolve({
    status,
    out: status === 0 ? JSON.parse(Buffer.concat(out).toString('utf8') || 'null') : null,
    err: Buffer.concat(err).toString('utf8').slice(0, 2000),
  })));
}

// The direct mode's smallest passing rung, then the engine's mode under it plus the margin; the direct answer is the one at that rung.
async function compare(t, direct, viaEngine) {
  let answer = null;
  const limit = await smallestPassing(async (limitMb) => {
    const r = await run(direct, limitMb);
    if (r.status === 0) answer = r.out;
    return r.status === 0;
  });
  const directRun = await run(direct, limit);
  const engineRun = await run(viaEngine, limit + MARGIN_MB);
  t.diagnostic(`${direct}: finishes under ${limit} MB`);
  t.diagnostic(`${viaEngine}: under ${limit + MARGIN_MB} MB exits ${engineRun.status}`);
  assert.equal(engineRun.status, 0, engineRun.err);
  assert.deepEqual(engineRun.out, directRun.status === 0 ? directRun.out : answer);
  return engineRun.out;
}

describe(`sample data through the engine, ${ROWS} rows, needs no more heap than the phase called directly (margin ${MARGIN_MB} MB)`, { concurrency: true }, () => {
  test('a plan', async (t) => {
    const out = await compare(t, 'direct-plan', 'op-plan');
    assert.deepEqual(out.answer.steps, [{ phase: 'sample-data', label: `${ROWS} sample record(s) -> contoso_project` }]);
  });

  test('an insert', async (t) => {
    const out = await compare(t, 'direct-add', 'op-add');
    assert.deepEqual(out, { answer: { tables: [{ table: 'contoso_project', rows: ROWS }] }, sends: 1 });
  });
});

// The host hands the engine the spec without its rows through the one shared helper (engine/support/spec-without-sample-rows.js), the
// one the teardown and preview commands use. A spec's members reach the operation as they are, in the same order; an own "__proto__"
// member (JSON.parse makes one) stays a member, so the run plans as for the spec without it instead of refusing the request.
test('the sample-data host strips the rows with the shared helper, and plans alike', async () => {
  const host = require('../../../../../../plugins/model-apps/scripts/host/sample-data-run.js');
  const { withoutSampleRows } = require('../../../../../../plugins/model-apps/engine/support/spec-without-sample-rows.js');
  assert.equal(host.withoutSampleRows, withoutSampleRows);
  const text = JSON.stringify({
    solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
    app: { name: 'Contoso' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    relationships: [],
    sampleData: { contoso_project: [{ contoso_name: 'P0' }, { contoso_name: 'P1' }] },
  });
  const expected = { steps: [{ phase: 'sample-data', label: '2 sample record(s) -> contoso_project' }] };
  assert.deepEqual(await host.planSampleDataOnEngine(JSON.parse(text)), expected);
  assert.deepEqual(await host.planSampleDataOnEngine(JSON.parse(text), { dataModelInRun: true }), expected);
  const withProto = JSON.parse(text.replace('"app":', '"__proto__":{"entities":[]},"app":'));
  assert.deepEqual(await host.planSampleDataOnEngine(withProto), expected);
});
