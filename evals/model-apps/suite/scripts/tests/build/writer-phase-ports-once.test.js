'use strict'; // @test area=build layer=unit kind=behaviour
// A writer phase takes the ports it needs once, at its top, before any request: the build hands it the ports it captured
// (callInputs.ports), and a port read again later — per table, or per answer — could meet a different host object halfway through
// the phase, after a row was created. Here each phase is handed ports whose getter answers only the FIRST read: the phase must
// either finish on what it took or refuse before it sent anything, never fail after the first create.
// The phases are wrapped before the build loads them (steps.js takes them out of their modules when it loads), so this file loads
// the build itself, after the wrap.
const test = require('node:test');
const assert = require('node:assert');

const businessRules = require('../../../../../../plugins/model-apps/engine/build/writer/business-rules.js');
const commands = require('../../../../../../plugins/model-apps/engine/build/writer/commands.js');

// The ports of the next phase call are replaced by what `swap` makes of the captured ones; null leaves them as captured.
const swap = { businessRules: null, commands: null };
const realBusinessRulesPhase = businessRules.businessRulesPhase;
const realCommandsPhase = commands.commandsPhase;
businessRules.businessRulesPhase = (callInputs, attemptState) => realBusinessRulesPhase(swap.businessRules ? { ...callInputs, ports: swap.businessRules(callInputs.ports) } : callInputs, attemptState);
commands.commandsPhase = (callInputs, attemptState) => realCommandsPhase(swap.commands ? { ...callInputs, ports: swap.commands(callInputs.ports) } : callInputs, attemptState);

const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { HTTP_SEND_HISTORY } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const runBuild = inOwnFolder(runSdkBuild);
const MEMBER_URL = 'https://contoso.crm.dynamics.com/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';

function spec(extra) {
  return {
    solution: { uniqueName: 'BR', displayName: 'BR', publisherPrefix: 'new' },
    app: { name: 'BR App', description: '' },
    entities: [
      { schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
        columns: [{ schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' }, { schemaName: 'new_owner', displayName: 'Owner', type: 'Text' }] },
      { schemaName: 'new_case', displayName: 'Case', pluralName: 'Cases', primaryAttribute: { schemaName: 'new_title', displayName: 'Title' } },
    ],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    ...extra,
  };
}

// A port group whose getter answers its captured value once, and nothing after.
function answersOnce(value) {
  const read = { n: 0 };
  return { read, get: () => (++read.n === 1 ? value : undefined) };
}

test('the commands phase takes the entropy port once: a second table\'s command bar is created from what it took', async (t) => {
  const once = { read: null };
  swap.commands = (ports) => {
    const entropy = answersOnce(ports.entropy);
    once.read = entropy.read;
    return Object.defineProperty({ ...ports }, 'entropy', { get: entropy.get, enumerable: true });
  };
  t.after(() => { swap.commands = null; });
  const created = [];
  const provision = {
    queryRecords: async (entity) => (entity === 'solution' ? [] : [{ publisherid: 'pub-1' }]),
    resolveArtifact: async () => [],
    createArtifact: async (kind, def) => { created.push(def.entityLogicalName); return { id: `art-${created.length}` }; },
    pushArtifact: async (kind, id) => ({ id: `cmd-${id}`, saved: true, publish: { kind: 'notRequested' } }),
  };
  const res = await runBuild(spec({ commands: [{ entity: 'new_ticket', label: 'A' }, { entity: 'new_case', label: 'B' }] }), {
    sdk: makeSimpleMockSdk().sdk, provisionSdk: provision, apply: true, phases: ['commands'], warn: () => {},
  });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors || res.halt || null));
  assert.deepStrictEqual(created, ['new_ticket', 'new_case']);
  assert.deepStrictEqual(Object.keys(res.created.commands).sort(), ['new_case', 'new_ticket']);
  assert.strictEqual(once.read.n, 1, 'the entropy port is read once, at the top of the phase');
});

test('the business-rules phase takes url.parse once: the switched-off answer is read the same at both of its checks', async (t) => {
  const once = { read: null };
  swap.businessRules = (ports) => {
    const parse = answersOnce(ports.url.parse);
    once.read = parse.read;
    return { ...ports, url: Object.defineProperty({}, 'parse', { get: parse.get, enumerable: true }) };
  };
  t.after(() => { swap.businessRules = null; });
  const body = { error: { code: '0x80040216', message: 'An unexpected error occurred.' } };
  Object.defineProperty(body, HTTP_SEND_HISTORY, { value: { sends: 1, earlierAmbiguous: false }, enumerable: false });
  const refusal = Object.assign(new Error(`HTTP 400 from ${MEMBER_URL}: An unexpected error occurred.`), { code: 'CONNECTION_ERROR', statusCode: 400, url: MEMBER_URL, cause: body });
  const pushes = [];
  const provision = {
    dataverse: { get: async () => ({ status: 200, body: { value: [{ LogicalName: 'new_owner', AttributeType: 'String' }] } }) }, // the type of the rule's column
    queryRecords: async (entity) => (entity === 'workflow' || entity === 'solution' ? [] : [{ publisherid: 'pub-1' }]),
    updateRecord: async () => undefined,
    deleteRecord: async () => undefined,
    createArtifact: () => ({ id: 'br-new' }),
    updateElement: async () => undefined,
    pushArtifact: async () => { pushes.push(1); throw refusal; },
    addSolutionComponent: async () => undefined,
  };
  const rule = (name) => ({ entity: 'new_ticket', name, conditions: [{ field: 'new_owner', operator: 'Equals', value: 'x', dataType: 'String' }], actions: [{ type: 'SetVisibility', field: 'new_notes', visible: false }] });
  const res = await runBuild(spec({ businessRules: [rule('Rule A'), rule('Rule B')] }), {
    sdk: makeSimpleMockSdk().sdk, provisionSdk: provision, apply: true, phases: ['business-rules'], warn: () => {},
  });
  assert.strictEqual(res.ok, true, 'the first create\'s switched-off answer skips the rules, as with the captured ports');
  assert.strictEqual(pushes.length, 1);
  assert.deepStrictEqual(res.skipped.businessRules, ['new_ticket|Rule A', 'new_ticket|Rule B']);
  assert.strictEqual(once.read.n, 1, 'url.parse is read once, at the top of the phase');
});

// Without the ports the phase needs, it refuses by name before its first request; there is no fallback to the host's own randomness.
test('the commands phase without an entropy port refuses with PORT_MISSING before any request', async () => {
  const requests = [];
  const callInputs = {
    spec: { commands: [{ entity: 'new_t', label: 'Go' }] },
    opts: { warn: () => {} },
    provision: new Proxy({}, { get: (_, name) => async () => { requests.push(name); return []; } }),
    ports: undefined,
  };
  const commandStateRun = { recheckAll: async () => { requests.push('recheckAll'); }, requiredTables: () => [], applyRows: async () => { requests.push('applyRows'); } };
  const result = { created: { webResources: {}, commands: {} } };
  await assert.rejects(realCommandsPhase(callInputs, { runner: { run: async (_p, _l, fn) => fn(), skip: () => {} }, result, featureCtx: {}, settleFeatureResult: () => ({ ok: true }), commandStateRun }),
    (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && err.ports.join() === 'entropy.uuid');
  assert.deepStrictEqual(requests, []);
});
