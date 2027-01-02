'use strict'; // @test area=genpage layer=root kind=behaviour
// The command-state writer's refusals that the build tests do not reach: a run with no usable transport, a row the platform says does not
// exist, and a retry of the build that finds a row holding its flags after an earlier attempt's write got no usable answer. Each drives
// host/command-state-run.js through its own steps against the fake org (helpers/command-state-org.js), reached through the real raw client
// and the feature's transport, the way command-state-outcomes.test.js does.
const test = require('node:test');
const assert = require('node:assert');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createCommandStateTransport, commandStateSendOnce } = require('../helpers/command-state-node-transport.js');
const { createCommandStateRun, createCommandStatePublicationObserver, CODES } = require('../../../../../../plugins/model-apps/scripts/host/command-state-run.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { createCommandStateOrg, commandRow, json, ORIGIN } = require('../helpers/command-state-org.js');

const T = 'new_ticket';
const MD = '44444444-4444-4444-8444-444444444444';
const ROW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MISSING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const specFor = (rowId = ROW) => ({ app: { name: 'Support', uniqueName: 'contoso_Support' }, commandStates: [{ entity: T, location: 'MainTab', scope: 'table', rowId, hidden: true }] });

function orgWith(rows, overrides) {
  const org = createCommandStateOrg({ writable: true, tables: { [T]: { metadataId: MD } }, rows, overrides });
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: org.request, sleep: async () => {}, sendOnce: commandStateSendOnce });
  return { org, transport: createCommandStateTransport({ client, apiUrl: (p) => `${ORIGIN}/api/data/v9.2${p}` }) };
}

// A refusal is a BuildHalt of the step's phase that is never run again, with the feature's code.
function assertHalt(error, code, phase) {
  assert.ok(error instanceof BuildHalt, `a BuildHalt, not ${error && error.constructor && error.constructor.name}`);
  assert.strictEqual(error.code, code);
  assert.strictEqual(error.phase, phase);
  assert.strictEqual(error.retry, RETRY.NEVER);
  return true;
}

test('a run with no transport, or one that cannot write, is refused before it reads or writes anything', async () => {
  const { org, transport } = orgWith([commandRow(ROW, T, MD)]);
  await assert.rejects(createCommandStateRun({ spec: specFor(), transport: null, origin: ORIGIN }).plan(), (e) => assertHalt(e, CODES.transport, 'plan')
    && /no row reader was given to this build — this build has no way to read and write command rows; run it through build-model-app\.js/.test(e.message));
  // A reader is enough for a dry run, not for an apply: preflight names the writer it lacks.
  const readOnly = { get: transport.get, getAbsolute: transport.getAbsolute, apiUrl: transport.apiUrl };
  await assert.rejects(createCommandStateRun({ spec: specFor(), transport: readOnly, origin: ORIGIN }).preflight(), (e) => assertHalt(e, CODES.transport, 'preflight')
    && /no row reader and writer was given to this build/.test(e.message));
  assert.deepStrictEqual(org.requests, [], 'nothing was read');
});

test('a row the platform says does not exist is refused at planning, named by its id, and recorded as an unreadable read', async () => {
  const { org, transport } = orgWith([commandRow(ROW, T, MD)]);
  const run = createCommandStateRun({ spec: specFor(MISSING), transport, origin: ORIGIN });
  await assert.rejects(run.plan(), (e) => assertHalt(e, CODES.rowNotFound, 'plan')
    && e.message.includes(`command state ${T}/MainTab/${MISSING}: the platform says the row does not exist`)
    && e.message.includes('a row is never created'));
  const [row] = run.result().rows;
  assert.strictEqual(row.outcome, 'planned', 'a dry run records no step');
  assert.deepStrictEqual(row.facts.map(({ kind, phase, result, code }) => ({ kind, phase, result, code })), [{ kind: 'read', phase: 'plan', result: 'unreadable', code: CODES.rowNotFound }]);
  assert.deepStrictEqual(org.writes(), []);
});

test('a retry that finds the row holding its flags after an earlier write got no usable answer and a later read did not find them sends nothing and halts not-confirmed', async () => {
  const rows = [commandRow(ROW, T, MD)];
  let lose = true;
  // The first PATCH is answered 503 and not stored, so the read after it finds the row as it was: the earlier attempt's outcome is unknown.
  const { org, transport } = orgWith(rows, (req) => (req.method === 'PATCH' && lose ? json(503, { error: { code: '0x80072321', message: 'unavailable' } }) : undefined));
  const plan = await createCommandStateRun({ spec: specFor(), transport, origin: ORIGIN }).plan();
  const approvals = { rows: new Set(plan.rows.map((r) => r.approval).filter(Boolean)), tables: new Set(plan.tables.map((t) => t.token)) };
  const observer = createCommandStatePublicationObserver();

  const first = createCommandStateRun({ spec: specFor(), transport, origin: ORIGIN, approvals, observer });
  await first.preflight();
  await first.recheckAll();
  await assert.rejects(first.applyRows(), (e) => assertHalt(e, CODES.writeUnknown, 'commands'));
  assert.strictEqual(org.writes().length, 1);

  // Between the attempts the row comes to hold the declared flags (the lost write landed late, or someone else set it).
  lose = false;
  rows[0].hidden = true;
  rows[0]['@odata.etag'] = 'W/"1002"';
  const second = createCommandStateRun({ spec: specFor(), transport, origin: ORIGIN, approvals, observer });
  await second.preflight();
  await second.recheckAll();
  await assert.rejects(second.applyRows(), (e) => assertHalt(e, CODES.notConfirmed, 'commands')
    && e.message.includes(`command state ${T}/MainTab/${ROW}: this build's write got no usable answer (HTTP 503), so its outcome is unknown (attempt 1)`)
    && e.message.includes('a read after its write found hidden false, disabled false, not the declared flags (attempt 1)')
    && e.message.includes('the declared flags are not confirmed on the row'));
  assert.strictEqual(org.writes().length, 1, 'the second attempt sends nothing: the row already holds the flags');
  const [row] = second.result().rows;
  assert.strictEqual(row.outcome, 'unknown');
  assert.strictEqual(row.code, CODES.notConfirmed);
  assert.deepStrictEqual(row.changed, ['hidden'], 'the earlier attempt\'s change is kept');
});
