'use strict';
// THE SDK'S FAMILIES AS A CALLER REACHES THEM THROUGH THE SESSION.
//
// The SDK splits its members into an authoring session and ten API families (`createSchemaApi`, `createRecordsApi`, ...). An SDK session
// (engine/transport/sdk-session.js openSdkSession) hands out each family's members bound as the session binds them - refused once the
// session is disposed, answered asynchronously, the label language and the promotion source filled in - under FAMILIES, on the
// session's view and on every transport view of it, and the facade over a view (engine/transport/sdk-facade.js) carries the same
// families. A caller reads a member where the SDK places it:
//
//   familiesOf(sdk).discovery.findTables('')       rather than the retired one-object call shape   sdk.findTables('')
//
// The families are the session's own functions, so a call through them sends what the same member sent through the facade.
//
// WHO OWNS THE FAMILIES. Only the holder's OWN DATA property under FAMILIES claims them (its descriptor is read once; a getter there is
// never asked, and nothing inherited is read), and only when its value is an object - an array included, which then holds no family.
// Every other holder is FLAT: it answers ITSELF as every family, so `familiesOf({ queryRecords }).records.queryRecords` is its own member,
// read as the retired call shape read it - a test double, an object a composition built with members by name (app.read's read-only
// facade), a holder whose marker is null, a primitive or a function, and a holder made from another by prototype, whose own by-name
// override must answer rather than the families it inherited. (The same fallback as dataverse-requests.js requestClientOf, which answers
// a holder's own `dataverse` when it has no request port.) A null or undefined holder answers itself too, so a call through it fails
// with the TypeError the retired call shape gave (`Cannot read properties of undefined (reading 'findTables')`).
// A CLAIMED map is the only route: it never falls back to the holder's members by name. A family counts only as an own data property
// of the map holding a plain object (not null, an array or a function); any other family is NONE, an object with no members, so a
// capability check reads `undefined` and a call fails as a missing member always did. A wrapper that answers a member differently (a
// lease's fence) therefore publishes its own map, as own data, with its own members in it.
//
// The symbol is a registered one (Symbol.for), as the request port's is: a host that loads the engine twice (the bundled engine and a
// Node module beside it) still finds the families one of them put on a session.
// It is a support helper, the leaf every engine folder may require, because a read is made from every tier: the support helpers'
// own (support/unsynced-edits.js) as much as an operation's. It requires nothing.
// Engine rules: no Node API, no `process`, no clock, no random source and no module state.

const FAMILIES = Symbol.for('power-platform-skills.model-apps.sdk-families');

// Where each retired-SDK method the plugin calls lives in the SDK, as the SDK's migration map places it (every one keeps its name). The
// authoring session's members are its own family (`session`); the other ten are the SDK's API families. Here, in the leaf every reader
// requires, so a read-only binding looks a member up in its DECLARED family (memberAt) without loading the session's module; the session
// binds its members from it (engine/transport/dataverse-shim.js names it to the session and the facade, as it always did).
const PLACEMENT = Object.freeze({
  session: Object.freeze([
    'addElement', 'cleanWorkspace', 'createArtifact', 'deleteAppCascade', 'deleteArtifact', 'deleteRemoteArtifact', 'diffArtifact',
    'enrichDefaultViews', 'fetchArtifact', 'fetchArtifactList', 'fetchEntityMetadata', 'fetchSolution', 'findElements',
    'generateGenPageRuntimeTypes', 'getArtifact', 'getDirtyArtifacts', 'getEntityMetadata', 'getFieldMetadata', 'getFormSecurityRoles',
    'getManifest', 'initWorkspace', 'listArtifacts', 'moveElement', 'preparePush', 'previewPush', 'previewPushAll', 'publishArtifact',
    'publishArtifacts', 'pushAll', 'pushArtifact', 'pushPrepared', 'queryTree', 'removeElement', 'setAppTheme', 'setFormSecurityRoles', 'updateElement',
  ]),
  schema: Object.freeze([
    'createAlternateKey', 'createColumn', 'createColumns', 'createCustomerColumn', 'createGlobalOptionSet', 'createRelationship',
    'createTable', 'deleteAlternateKey', 'deleteColumn', 'deleteGlobalOptionSet', 'deleteRelationship', 'deleteTable',
    'getColumnVisualization', 'insertStatusValue', 'setColumnVisualization', 'setEntityIcon', 'updateColumn', 'updateTable',
  ]),
  records: Object.freeze([
    'applyDataFix', 'associateRecords', 'createRecord', 'createRecordsBulk', 'deleteRecord', 'disassociateRecords', 'getRecord',
    'planDataFix', 'queryRecords', 'seedRecordGraph', 'updateRecord', 'upsertRecord',
  ]),
  security: Object.freeze(['addEntityPrivilegesToRole', 'createPersonaRole', 'createSecurityRole', 'deleteSecurityRole', 'getEntityPrivileges']),
  webResources: Object.freeze(['createWebResource', 'deleteWebResource', 'getWebResource', 'updateWebResource']),
  appSettings: Object.freeze([
    'configureRowSummary', 'getAiReadiness', 'getAppSettings', 'getAppTheme', 'removeRowSummary', 'retrieveSetting', 'saveSettingValue',
    'setAppAiFeatures', 'setAppSetting', 'setHeaderAndNavigationRefresh',
  ]),
  solutions: Object.freeze([
    'addSolutionComponent', 'createPublisher', 'createSolution', 'deleteSolution', 'exportSolution', 'getDeploymentSettingsTemplate',
    'getSolution', 'importSolution', 'removeSolutionComponent', 'setSolutionVersion',
  ]),
  discovery: Object.freeze(['findArtifact', 'findColumns', 'findTables', 'getEnvironmentLanguages', 'getSearchSettings', 'resolveArtifact']),
  connectivity: Object.freeze(['getConnectorOperationSchema', 'getConnectorTableSchema', 'listConnections', 'listConnectorOperations', 'listConnectorTables']),
  inspection: Object.freeze(['inspectArtifact']),
  promotion: Object.freeze(['planPromotion']),
});
const FAMILY_NAMES = Object.freeze(Object.keys(PLACEMENT));
// Each member's family, by name: a null-prototype table, so a name such as `toString` is no member.
const PLACED_IN = Object.freeze(Object.assign(Object.create(null), ...FAMILY_NAMES.map((family) => Object.fromEntries(PLACEMENT[family].map((member) => [member, family])))));
// The family a claimed map does not hold: no members, so a member read of it is `undefined`.
const NONE = Object.freeze(Object.create(null));

const isObject = (value) => value !== null && typeof value === 'object';
// The holder's own map, from ONE read of its own descriptor under FAMILIES; undefined when it is flat. Array.isArray, not instanceof, so
// a map made in another realm (a hosted SDK) is told as one made here.
function markerOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const own = Object.getOwnPropertyDescriptor(holder, FAMILIES);
  return own !== undefined && 'value' in own && isObject(own.value) ? own.value : undefined;
}
// The family `name` of a claimed map, from ONE read of the map's own descriptor: a plain object held as own data, else NONE.
function familyIn(map, name) {
  if (Array.isArray(map)) return NONE;
  const own = Object.getOwnPropertyDescriptor(map, name);
  return own !== undefined && 'value' in own && isObject(own.value) && !Array.isArray(own.value) ? own.value : NONE;
}

/**
 * The families `holder` carries (a session's view or the facade over one), else `holder` itself as every family.
 * @param {*} holder
 * @returns {Record<string, object>} by family name, the object whose members a caller calls
 */
function familiesOf(holder) {
  const map = markerOf(holder);
  const out = map === undefined ? {} : Object.create(null);
  for (const name of FAMILY_NAMES) out[name] = map === undefined ? holder : familyIn(map, name);
  return map === undefined ? out : Object.freeze(out);
}

/**
 * `holder`'s families, each answered by `map(members, name)`: a wrapper over an SDK (a lease's fence)
 * answers the members where the SDK places them as it answers them by name. A flat holder has none to answer: undefined.
 * @param {object} holder
 * @param {(members: object, name: string) => object} map
 */
function mapFamilies(holder, map) {
  const marker = markerOf(holder);
  if (marker === undefined) return undefined;
  const out = Object.create(null);
  for (const name of FAMILY_NAMES) out[name] = map(familyIn(marker, name), name);
  return Object.freeze(out);
}

/**
 * The member `name` where its DECLARED family (PLACEMENT) holds it: `[function, owner]`, the function from the one read of the owner's
 * own descriptor, to be called with `owner` as `this` (Reflect.apply). The marker, the family and the member are each read once, and only
 * as own data: no getter is asked, nothing inherited is read, no other family is searched and no member is read by name from a claimed
 * holder. A flat holder is its own owner. Undefined when the member is not there as a callable - or `name` is placed in no family and
 * the holder is claimed.
 * @param {*} holder
 * @param {string} name
 * @returns {[Function, object] | undefined}
 */
function memberAt(holder, name) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const marker = markerOf(holder);
  let owner = holder;
  if (marker !== undefined) {
    const family = PLACED_IN[name];
    if (family === undefined) return undefined;
    owner = familyIn(marker, family);
  }
  const own = Object.getOwnPropertyDescriptor(owner, name);
  return own !== undefined && 'value' in own && typeof own.value === 'function' ? [own.value, owner] : undefined;
}

module.exports = { FAMILIES, FAMILY_NAMES, PLACEMENT, familiesOf, mapFamilies, memberAt };