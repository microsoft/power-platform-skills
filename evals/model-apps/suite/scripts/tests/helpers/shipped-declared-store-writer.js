'use strict';
// Writes, through the binding store API of the plugin at argv[2], a workspace at argv[3] holding one committed group of each declared
// family (form, view, chart, dashboard, business rule, process flow) and one unit with an attempt pending. Run it against the shipped
// plugin to make fixtures/shipped-declared-store (declared-store-read-shipped.test.js reads it):
//   node scripts/tests/helpers/shipped-declared-store-writer.js <shipped>/plugins/model-apps <out-dir>
// then rename the file it writes to the shorter name the fixture keeps it under (storedName in helpers/digest-fixture-names.js),
// and update STORE_FILE in the test if the real name changed.
// The clock and the random UUIDs are made deterministic, so a re-run writes the same bytes.
const path = require('node:path');
const crypto = require('node:crypto');

const [plugin, workspace] = process.argv.slice(2);
let clock = Date.UTC(2025, 0, 2, 3, 4, 5);
Date.now = () => (clock += 1000);
let ids = 0;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
let seed = 1;
Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// A module since moved from scripts/lib to scripts/host is found there.
const lib = (name) => require(require('./lib-or-host.js').libOrHost(name, path.join(plugin, 'scripts')));
const mb = lib('managed-bindings.js');
const { environmentFingerprint } = lib('page-ownership-records.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ENV);
const H = (c) => c.repeat(64);
const ACCOUNT = { type: 'table', table: 'account' };
const rec = (kind, key, id) => ({ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind, key, id, intentSha256: H('a'), origin: 'created' });
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const expected = (rootId, proofSchema) => ({ proofVersion: 1, proofSchema, rootId, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });

// family, key, root kind, id, the consumer state the family keeps, and its publication (null: the family publishes nothing).
const UNITS = [
  ['form', 'account/main', 'form', '11111111-1111-4111-8111-111111111111', { declaration: { name: 'Main', tabs: [] }, children: {}, proofSchema: 'form-v1' }, { scope: ACCOUNT, state: 'owed', desiredSha256: H('5'), dispatchToken: null }],
  ['view', 'account/active', 'view', '31313131-3131-4313-8313-313131313131', { baseline: { name: 'Active' } }, { scope: ACCOUNT, state: 'not-needed', desiredSha256: null, dispatchToken: null }],
  ['chart', 'account/by owner', 'chart', '32323232-3232-4323-8323-323232323232', { baseline: { name: 'By owner' } }, { scope: ACCOUNT, state: 'not-needed', desiredSha256: null, dispatchToken: null }],
  ['dashboard', 'sales', 'dashboard', '22222222-2222-4222-8222-222222222222', { declaration: { name: 'Sales' }, tiles: {}, seedIds: [] }, { scope: { type: 'dashboard', id: '22222222-2222-4222-8222-222222222222' }, state: 'owed', desiredSha256: H('6'), dispatchToken: null }],
  ['rule', 'account/hide', 'business-rule', '44444444-4444-4444-8444-444444444444', { declaration: { name: 'Hide' }, slots: {} }, null],
  ['bpf', 'new_ticket/flow', 'bpf', '55555555-5555-4555-8555-555555555555', { declaration: { name: 'Flow' }, stages: {} }, null],
];

const store = mb.openManagedBindings({ workspaceDir: workspace, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL });
for (const [family, key, kind, id, consumerState, publication] of UNITS) {
  const knownScopes = publication ? [publication.scope] : [];
  const token = store.prepareAttempt({ family, key, baseGeneration: null, root: { kind, key, id }, knownScopes, declarationSha256: H('e'), ...(publication ? { publication: { scope: publication.scope, state: 'owed' } } : {}) });
  store.markSending(token, expected(id, `${family}-v1`));
  store.noteSaved(token, { proof: null, acknowledgedRoot: true });
  store.commitGroup({ token, baseGeneration: null, records: [rec(kind, key, id)], proof: PROOF, consumerState, publication, proofSchema: `${family}-v1` });
}
// One unit with an attempt pending (prepared, never sent): a chart, so the form and dashboard reads verify makes meet none.
store.prepareAttempt({ family: 'chart', key: 'contact/by city', baseGeneration: null, root: { kind: 'chart', key: 'contact/by city', id: '66666666-6666-4666-8666-666666666666' }, knownScopes: [{ type: 'table', table: 'contact' }], declarationSha256: H('f') });
process.stdout.write(`${mb.storeFileName(FP, APP, SOL)}\n`);
