'use strict';
// THE ROUTE ORACLE'S READ SLICE: every member the plugin READS through, called once against a fake organization that holds one
// solution, one table with two columns and one pushed view, with what each read sent and what its caller saw. The route oracle
// (sdk-routes.test.js) runs it along each home a caller reads from and holds every one to fixtures/sdk-read-trail.recorded.json,
// which record-sdk-read-trail.js wrote from the retired call shape (the facade's own members) before any reader left it.
//
// A read is recorded as `{ read: '<family>.<member>', sent: [...trail lines], outcome }`:
//   sent     the requests the read sent, in the trail's form (helpers/sdk-trail.js), and `AUX <METHOD> <url>` for a request to a
//            connectivity client (the Power Apps service, the Power Platform API, a connector's runtime), which never reach Dataverse;
//   outcome  `{ ok: <sha256 of the masked result's JSON> }`, or `{ error: { name, code, message } }` (masked) when the read failed.
// One masker numbers GUIDs and masks timestamps across the whole slice, so an id a read answers and one a later read sends read the same.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { makeTempDir } = require('./temp-dirs.js');
const { makeMask, trailOf } = require('./sdk-trail.js');

const PREFIX = 'mapoc';
const TABLE = `${PREFIX}_item`;
const SOLUTION = 'MapocReads';
const VIEW_ID = '33333333-0000-4000-8000-000000000002';
const MISSING_ID = '44444444-0000-4000-8000-000000000009';

// Every read the plugin makes through the SDK, by the family the SDK places it in, with arguments that reach the organization where the
// fake models the read (and its refusal where it does not: a refusal is an outcome too, and must be the same on every home).
// `on: 'provision'` reads through the SDK opened with no solution, as the plugin's provisioning reads do.
function readsOf({ solutionId }) {
  return [
    ['session', 'getManifest', []],
    ['session', 'listArtifacts', []],
    ['session', 'listArtifacts', ['view']],
    ['session', 'getArtifact', ['view', VIEW_ID]],
    ['session', 'queryTree', ['view', VIEW_ID, '/columns']],
    ['session', 'findElements', ['view', VIEW_ID, (node) => Boolean(node && node.name === `${PREFIX}_code`)]],
    ['session', 'getDirtyArtifacts', []],
    ['session', 'diffArtifact', ['view', VIEW_ID]],
    ['session', 'fetchArtifact', ['view', VIEW_ID]],
    ['session', 'fetchArtifactList', ['view', { entityLogicalName: TABLE }]],
    ['session', 'fetchEntityMetadata', [TABLE]],
    ['session', 'getEntityMetadata', [TABLE]],
    ['session', 'getFieldMetadata', [TABLE, `${PREFIX}_code`]],
    ['session', 'fetchSolution', [solutionId]],
    ['session', 'getFormSecurityRoles', [MISSING_ID]],
    ['session', 'previewPush', ['view', VIEW_ID]],
    ['session', 'previewPushAll', []],
    ['session', 'generateGenPageRuntimeTypes', [[TABLE]]],
    ['schema', 'getColumnVisualization', [TABLE, `${PREFIX}_code`]],
    ['records', 'queryRecords', ['savedquery', { select: ['savedqueryid', 'name'], filter: `returnedtypecode eq '${TABLE}'` }]],
    ['records', 'queryRecords', [TABLE, { select: [`${PREFIX}_name`], top: 5 }]],
    ['records', 'getRecord', ['savedquery', VIEW_ID, ['name']]],
    ['records', 'getRecord', ['savedquery', MISSING_ID, ['name']]],
    ['records', 'planDataFix', [{ table: TABLE, filter: `${PREFIX}_code eq null`, set: { [`${PREFIX}_code`]: 'X' } }]],
    ['security', 'getEntityPrivileges', [TABLE]],
    ['webResources', 'getWebResource', [MISSING_ID]],
    ['appSettings', 'getAppSettings', [MISSING_ID]],
    ['appSettings', 'getAppTheme', [MISSING_ID]],
    ['appSettings', 'retrieveSetting', ['msdyn_AppCopilotEnabled', {}]],
    ['appSettings', 'getAiReadiness', [{}]],
    ['solutions', 'getSolution', [SOLUTION]],
    ['solutions', 'getSolution', ['MapocMissing']],
    ['solutions', 'exportSolution', [{ solutionName: SOLUTION, managed: false }]],
    ['solutions', 'getDeploymentSettingsTemplate', [{ base64: '' }]],
    ['discovery', 'findTables', [PREFIX]],
    ['discovery', 'findColumns', [TABLE]],
    ['discovery', 'getEnvironmentLanguages', []],
    ['discovery', 'getSearchSettings', []],
    ['discovery', 'resolveArtifact', ['table', { logicalName: TABLE }]],
    ['discovery', 'findArtifact', ['view', { entity: TABLE, name: 'Mapoc items' }]],
    ['connectivity', 'listConnections', []],
    ['connectivity', 'listConnectorOperations', ['shared_office365']],
    ['connectivity', 'getConnectorOperationSchema', ['shared_office365', 'SendEmailV2']],
    ['connectivity', 'listConnectorTables', ['shared_sql', MISSING_ID, null]],
    ['connectivity', 'getConnectorTableSchema', ['shared_sql', MISSING_ID, null, 'Orders']],
    ['inspection', 'inspectArtifact', ['dashboard', MISSING_ID]],
    ['inspection', 'inspectArtifact', ['command', TABLE]],
    ['promotion', 'planPromotion', ['<provision>', { packageBase64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', appUniqueName: `${PREFIX}_app`, values: [], connections: [] }]],
    ['records', 'queryRecords', ['solution', { select: ['uniquename'], filter: `uniquename eq '${SOLUTION}'` }], 'provision'],
    ['discovery', 'findTables', [PREFIX], 'provision'],
  ];
}

// A connectivity client: every request is answered as the service answers one that finds nothing, and recorded in `aux`.
function auxClient(aux) {
  const answer = async (method, url) => { aux.push(`AUX ${method} ${url}`); return { status: 200, headers: {}, body: { value: [] } }; };
  return { get: (url) => answer('GET', url), post: (url) => answer('POST', url) };
}

// What a read answered, as a stable fingerprint: the JSON of the result with GUIDs numbered and timestamps masked. A result JSON cannot
// carry (a cycle, a BigInt) is fingerprinted by its kind, which a route could not change without failing its own caller first.
function fingerprint(result, mask, dir) {
  let json;
  try { json = JSON.stringify(result === undefined ? null : result); } catch (e) { json = `<unserializable ${Object.prototype.toString.call(result)}>`; }
  const text = mask(String(json).split(dir).join('<dir>').split(dir.replace(/\\/g, '\\\\')).join('<dir>'));
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// A fake organization whose own new ids are numbered rather than random. The SDK reads a solution's components in the order of their ids,
// so with random ids two runs of one route would read the table's default views in different orders. The fake takes `randomUUID` from
// node:crypto when it loads, so a private copy of it is loaded while that function is a counter; the shared copy is left as it was.
function numberedLifecycleOrg() {
  const nodeCrypto = require('node:crypto');
  const resolved = require.resolve('./fake-lifecycle-org.js');
  const shared = require.cache[resolved];
  const random = nodeCrypto.randomUUID;
  let n = 0;
  nodeCrypto.randomUUID = () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, '0')}`;
  try {
    delete require.cache[resolved];
    return require(resolved).createLifecycleOrg();
  } finally {
    nodeCrypto.randomUUID = random;
    if (shared) require.cache[resolved] = shared; else delete require.cache[resolved];
  }
}

// The recording was taken when the fake left a view no publish had named out of a plain list; the service lists it at once
// (fake-lifecycle-org.js). What is compared here is one reader with another, so the slice keeps that list as it was recorded.
const listedAsRecorded = (request) => async (req) => {
  const res = await request(req);
  if (req.method !== 'GET' || !/\/savedqueries\?/.test(req.url)) return res;
  const body = JSON.parse(res.body);
  return { ...res, body: JSON.stringify({ ...body, value: body.value.filter((row) => row.savedqueryid !== VIEW_ID) }) };
};

// `route`: `{ open() -> create(options), write(sdk, member, args), read(sdk, family, member, args) }`. The setup writes go the way the route
// writes; each read the way a reader on the route reads.
async function runReadSlice(route) {
  const org = numberedLifecycleOrg();
  const dir = makeTempDir('sdk-read-slice-');
  const aux = [];
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { compileViewIntent, viewCreateArtifact } = require('../../../../../../plugins/model-apps/engine/managed/view-reconcile.js');
  const httpClient = createAzHttpClient(org.origin, { getToken: async () => 'token', request: listedAsRecorded(org.request), sleep: async () => {} });
  const create = route.open();
  const made = [];
  const clients = { powerAppsServiceClient: auxClient(aux), powerPlatformApiClient: auxClient(aux), connectorRuntimeClient: auxClient(aux) };
  const make = (extra = {}) => {
    const { createNodeWorkspaceStorage } = require(path.join(__dirname, '..', '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
    const sdk = create({ workspaceStorage: createNodeWorkspaceStorage(path.join(dir, extra.solutionUniqueName || 'none')), instanceUrl: org.origin, httpClient, ...clients, ...extra });
    made.push(sdk);
    return sdk;
  };
  const mask = makeMask();
  const reads = [];
  try {
    const provision = make();
    const publisher = await route.write(provision, 'createPublisher', [{ uniqueName: `${PREFIX}publisher`, friendlyName: `${PREFIX} publisher`, prefix: PREFIX }]);
    const solution = await route.write(provision, 'createSolution', [{ uniqueName: SOLUTION, friendlyName: 'Mapoc reads', publisherId: publisher.id }]);
    const sdk = make({ solutionUniqueName: SOLUTION, languageCode: 1033 });
    await route.write(sdk, 'initWorkspace', []);
    await route.write(sdk, 'createTable', [{ schemaName: `${PREFIX}_Item`, displayName: 'Item', pluralName: 'Items', primaryColumnSchemaName: `${PREFIX}_Name`, primaryColumnDisplayName: 'Name', hasNotes: false, languageCode: 1033, primaryColumnMaxLength: 100 }]);
    await route.write(sdk, 'createColumns', [TABLE, [{ schemaName: `${PREFIX}_Code`, displayName: 'Code', type: 'string', maxLength: 50, required: 'None', languageCode: 1033 }]]);
    await route.write(sdk, 'createRecord', [TABLE, { [`${PREFIX}_name`]: 'First', [`${PREFIX}_code`]: 'A' }]);
    const { intent, errors } = compileViewIntent({ entity: TABLE, name: 'Mapoc items', columns: [`${PREFIX}_name`, `${PREFIX}_code`] });
    assert.deepEqual(errors, []);
    await route.write(sdk, 'createArtifact', ['view', { ...viewCreateArtifact(intent), id: VIEW_ID }]);
    await route.write(sdk, 'pushArtifact', ['view', VIEW_ID]);
    let exported;
    for (const [family, member, args, on] of readsOf({ solutionId: solution.id })) {
      const holder = on === 'provision' ? provision : sdk;
      // The deployment settings are read from the package the export answered; a promotion is planned from the provisioning SDK.
      const realArgs = member === 'getDeploymentSettingsTemplate' ? [{ base64: exported || '' }] : args.map((arg) => (arg === '<provision>' ? provision : arg));
      const from = org.requests.length;
      const auxFrom = aux.length;
      let outcome;
      try {
        const result = await route.read(holder, family, member, realArgs);
        if (member === 'exportSolution' && result && typeof result.base64 === 'string') exported = result.base64;
        outcome = { ok: fingerprint(result, mask, dir) };
      } catch (e) {
        outcome = { error: { name: e && e.name, code: e && e.code !== undefined ? mask(String(e.code)) : null, message: mask(String(e && e.message).split(dir).join('<dir>')) } };
      }
      reads.push({ read: `${family}.${member}${on ? ` (${on})` : ''}`, sent: [...trailOf(org.requests.slice(from), mask), ...aux.slice(auxFrom).map(mask)], outcome });
    }
    return { reads, unexpected: org.unexpected };
  } finally {
    for (const sdk of made) if (typeof sdk.dispose === 'function') sdk.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { runReadSlice, readsOf };
