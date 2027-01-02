// plugins/model-apps/engine/features/security/role-privileges.js
// PURE: what privileges a persona's security role MUST hold, and whether a deployed role holds them.
//
// WHY this exists. `verifySpec`'s role check proved only that a role ROW exists carrying the SDK
// ownership marker. It never looked at the role's privileges - so a role created with the wrong
// access, or one whose privilege write silently failed after the row was created, verified clean.
// That is a metadata read, which is why it is cheap enough to run on every verify.
//// SUBSET, not equality. We assert the role holds AT LEAST every declared privilege at AT LEAST the
// declared depth. Extra privileges are never a finding, and that is deliberate - three legitimate
// sources add privileges the spec does not literally list:
//   1. `appAccess` injects `appmodule` read (see personaRoleSpecFor).
//   2. Several jobs unioned together escalate a shared entity+access to the MAX declared scope.
//   3. Distinct entities can share ONE Dataverse privilege, and a role holds one depth per
//      privilege - so the SDK raises that privilege to the highest scope any of them asked for.
// An equality check would fail on all three while telling us nothing true.
//
// Dataverse reference - privilege depth (`Depth` on ReplacePrivilegesRole, `RolePrivilegeDepth`):
// Basic (user) < Local (business unit) < Deep (parent/child) < Global (organization).
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/security-model
'use strict';

// App Spec scope -> Dataverse depth name, and its ORDER. The order is what makes this a subset
// check: a role holding Global satisfies a declared Basic. Mirrors the vendored SDK's own mapping
// (verified against the retired v1 SDK bundle) so a comparison cannot disagree with the write.
const { SDK_ROLE_MARKER } = require('../../contract/app-spec.js');
const SCOPE_DEPTH = { user: 'Basic', businessUnit: 'Local', parentChild: 'Deep', organization: 'Global' };
const DEPTH_RANK = { basic: 1, local: 2, deep: 3, global: 4 };
// App Spec access token -> Dataverse PrivilegeType, again mirroring the SDK.
// KEYS ARE LOWERCASE because the lookup lowercases (`ACCESS_TYPE[d.access.toLowerCase()]`). The
// camelCase `appendTo` spelling the App Spec uses therefore has to appear here as `appendto`; keying
// it `appendTo` made the lookup return undefined and reported every declared appendTo privilege as
// "'<entity>' exposes no 'appendTo' privilege" - a false failure on a correctly granted role, which
// is the cry-wolf outcome this whole check exists to avoid.
const ACCESS_TYPE = { read: 'Read', create: 'Create', write: 'Write', delete: 'Delete', append: 'Append', appendto: 'AppendTo', assign: 'Assign', share: 'Share' };

// An id as Dataverse writes it, lower case and without ONE pair of braces around the whole of it. Braces anywhere else are left where they
// are, so a malformed id stays malformed and can never be read as the valid one it would become without them.
const bareGuid = (v) => (typeof v === 'string' ? v.toLowerCase().replace(/^\{([^{}]*)\}$/, '$1') : '');

const rankOf = (depth) => DEPTH_RANK[String(depth == null ? '' : depth).trim().toLowerCase()] || 0;

// `roleprivileges.privilegedepthmask` -> the depth NAME the comparison speaks in.
//
// The column is a BITMASK, not an enum: 1 Basic, 2 Local, 4 Deep, 8 Global. A single value can
// therefore carry SEVERAL bits - 3 (Basic|Local), 7 (Basic|Local|Deep), 15 (all four) are all legal
// - because privilege depth is CUMULATIVE: a role granted Global can also do everything Basic
// allows. The effective depth is therefore the HIGHEST bit set, never an exact match.
//
// An exact-match lookup (`{1:'Basic',2:'Local',4:'Deep',8:'Global'}[mask]`) mapped every combined
// value to '', which ranks 0, which made `compareRolePrivileges` report a CORRECTLY configured role
// as missing or too shallow - the cry-wolf failure this check exists to avoid.
//
// Fail closed on 0, a negative, a non-number, or a value carrying only bits we do not recognise:
// an undecodable mask is not evidence of a grant.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/roleprivileges
function depthFromMask(mask) {
  const m = Number(mask);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m & 8) return 'Global';
  if (m & 4) return 'Deep';
  if (m & 2) return 'Local';
  if (m & 1) return 'Basic';
  return '';
}

// Flatten a persona to the (entity, access, scope) triples its role must satisfy, taking the MAX
// scope per (entity, access) exactly as the builder's union does. `appAccess` is folded in here so
// the expectation matches what the build actually writes rather than what the author typed.
function declaredPrivileges(persona) {
  const byKey = new Map(); // "<entity>|<access>" -> { entity, access, scope }
  const addAll = (list) => {
    for (const pr of list || []) {
      if (!pr || !pr.entity) continue;
      const entity = String(pr.entity).trim().toLowerCase();
      const scope = pr.scope || 'user';
      for (const a of pr.access || []) {
        const access = String(a).trim();
        if (!access) continue;
        const key = `${entity}|${access.toLowerCase()}`;
        const prev = byKey.get(key);
        // Max scope wins - the same rule the builder applies when unioning jobs into one role.
        if (!prev || rankOf(SCOPE_DEPTH[scope]) > rankOf(SCOPE_DEPTH[prev.scope])) byKey.set(key, { entity, access, scope });
      }
    }
  };
  for (const j of (persona && persona.jobs) || []) addAll(j && j.privileges);
  addAll(persona && persona.additionalPrivileges);
  // Mirrors personaRoleSpecFor: unless the persona opts out, the build grants appmodule read so the
  // app actually opens for them. Verifying it matters - without it the role exists but the app does not.
  if (!persona || persona.appAccess !== false) addAll([{ entity: 'appmodule', access: ['read'], scope: 'organization' }]);
  return [...byKey.values()];
}

// Compare declared privileges against what the role actually holds.
//   `entityPrivileges`: Map<entityLogical, [{ Name, PrivilegeId, PrivilegeType }]> - from
//                       EntityDefinitions(LogicalName='x')?$select=Privileges, the SAME source the
//                       SDK resolves against when it writes.
//   `actualByPrivilegeId`: Map<privilegeId(lowercased), depthName>
// Returns { ok, missing:[{ entity, access, scope, reason, privilegeName? }] }.
// An entity whose metadata could not be read is reported as a finding, never skipped - a read
// failure must not read as "nothing missing" (fail closed).
function compareRolePrivileges(declared, entityPrivileges, actualByPrivilegeId) {
  const missing = [];
  for (const d of declared) {
    const privs = entityPrivileges.get(d.entity);
    if (!privs) {
      missing.push({ ...d, reason: `could not read privilege metadata for '${d.entity}'` });
      continue;
    }
    const type = ACCESS_TYPE[d.access.toLowerCase()];
    const p = type && privs.find((x) => x && x.PrivilegeType === type);
    if (!p) {
      missing.push({ ...d, reason: `'${d.entity}' exposes no '${d.access}' privilege` });
      continue;
    }
    const held = actualByPrivilegeId.get(String(p.PrivilegeId || '').trim().toLowerCase());
    if (!held) {
      missing.push({ ...d, privilegeName: p.Name, reason: `role does not hold ${p.Name}` });
      continue;
    }
    const want = SCOPE_DEPTH[d.scope] || 'Basic';
    if (rankOf(held) < rankOf(want)) {
      missing.push({ ...d, privilegeName: p.Name, reason: `role holds ${p.Name} at ${held}, below the declared ${want}` });
    }
  }
  return { ok: missing.length === 0, missing };
}

// The privilege set a role holds after the SDK writes `requests` into it - EXACTLY, not as a subset: what the explicit managed
// download proves before it writes a persona read from a role (engine/features/app/persona-restore.js), because a build REPLACES a persona
// role's privileges with this set (ReplacePrivilegesRole), so a persona that compiles to anything else changes the role.
//   `requests`: [{ entity, access: [...], scope? }] - a PersonaRoleSpec's job privileges and additionalPrivileges, flattened
//               as the SDK flattens them (createPersonaRole).
//   `entityPrivileges`: Map<entityLogical, [{ name, privilegeId, privilegeType, scopes }]> - the SDK's own
//               `getEntityPrivileges` answer, whose `scopes` lists the App Spec scopes the privilege's CanBe* flags allow.
// Returns Map<privilegeId(lowercased, unbraced), { name, depth }> with `depth` the Dataverse depth name.
//
// Mirrors the vendored SDK's resolver (verified against the retired v1 SDK bundle, the function createSecurityRole compiles with)
// rule for rule, and THROWS where it throws, so a set it would refuse is never called exact:
//   * a missing scope is `user`; an unknown scope, an empty access list, an unknown access or one the table does not
//     expose is refused;
//   * a scope the privilege's CanBe* flag forbids is refused;
//   * one entry per PrivilegeId. The same scope again joins the entity to it. A different scope is allowed only when
//     the entry so far came from this one entity, and then the higher scope wins; distinct entities sharing a
//     privilege at different scopes are refused (a role holds one depth per privilege).
// Access tokens are matched through ACCESS_TYPE (lower-cased keys), so `appendto` is read as `appendTo` here where the
// SDK would refuse it; the App Spec validator and the download only ever produce the SDK's own spelling.
function compileRolePrivileges(requests, entityPrivileges) {
  const byId = new Map();
  for (const r of requests || []) {
    const entity = String((r && r.entity) || '');
    if (!r || !Array.isArray(r.access) || !r.access.length) throw new Error(`'${entity}' asks for no access`);
    const scope = r.scope === undefined || r.scope === null ? 'user' : r.scope;
    if (!Object.prototype.hasOwnProperty.call(SCOPE_DEPTH, scope)) throw new Error(`unknown scope '${scope}' for '${entity}'`);
    const privs = entityPrivileges.get(entity);
    if (!Array.isArray(privs) || !privs.length) throw new Error(`the privileges of '${entity}' are not known`);
    for (const a of r.access) {
      const type = Object.prototype.hasOwnProperty.call(ACCESS_TYPE, String(a).toLowerCase()) ? ACCESS_TYPE[String(a).toLowerCase()] : undefined;
      if (!type) throw new Error(`unknown access '${a}' for '${entity}'`);
      const p = privs.find((x) => x && x.privilegeType === type);
      if (!p) throw new Error(`'${entity}' does not support '${a}' access`);
      if (!Array.isArray(p.scopes) || !p.scopes.includes(scope)) throw new Error(`privilege '${p.name}' on '${entity}' does not support the '${scope}' scope`);
      const id = bareGuid(String(p.privilegeId || '').trim());
      const prev = byId.get(id);
      if (!prev) { byId.set(id, { name: p.name, scope, entities: new Set([entity]) }); continue; }
      if (prev.scope === scope) { prev.entities.add(entity); continue; }
      if (!(prev.entities.size === 1 && prev.entities.has(entity))) {
        throw new Error(`'${[...prev.entities].sort().join(', ')}' and '${entity}' share the privilege '${p.name}' at different scopes`);
      }
      if (rankOf(SCOPE_DEPTH[scope]) > rankOf(SCOPE_DEPTH[prev.scope])) prev.scope = scope;
    }
  }
  return new Map([...byId].map(([id, v]) => [id, { name: v.name, depth: SCOPE_DEPTH[v.scope] }]));
}

const depthNameOf = (v) => (v !== null && typeof v === 'object' ? v.depth : v);
// The comparison a build makes before it asks for an approval or sends a grant: what of `wanted` a role does not already hold.
//   `wanted`: Map<privilegeId(lowercased), { depth } | depthName>, as compileRolePrivileges answers it or as a request carries it.
//   `held`:   Map<privilegeId(lowercased), depthName> of the whole role, or null/undefined when it could not be read completely, which is
//             no evidence of anything held: every privilege is then beyond it.
// Answers the Set of the ids the role lacks or holds at a shallower depth. A depth that did not decode ('' from depthFromMask) ranks 0,
// so it never counts as held.
function privilegesBeyond(wanted, held) {
  return new Set([...wanted].filter(([id, v]) => !held || rankOf(held.get(id)) < (rankOf(depthNameOf(v)) || Infinity)).map(([id]) => id));
}
// Whether the role holds exactly `wanted`: the same privileges, each at the same depth, and nothing else. This one is equality, unlike
// compareRolePrivileges above, because it decides whether replacing the whole set would change anything. `added` is what a later step of
// the same build adds to the role by itself (a process flow's access to its own table), at the depth it adds: the role may hold any of
// it, at exactly that depth, and still hold what replacing and adding again would leave. `service` is what the service itself keeps in every
// role (grant-standing.js holdsExactly): it is passed over unless it is wanted or added, which is then compared as anything else.
function samePrivileges(wanted, held, added = new Map(), service = new Set()) {
  const at = (set, id) => set.has(id) && rankOf(held.get(id)) > 0 && rankOf(held.get(id)) === rankOf(depthNameOf(set.get(id)));
  return !!held && [...wanted.keys(), ...held.keys()].every((id) => at(wanted, id) || at(added, id) || (service.has(id) && !wanted.has(id) && !added.has(id)));
}

// The vendored SDK's same-name role check, rule for rule: a role without the SDK's marker, or managed, is foreign; one created or last
// modified by another identity is refused; one whose managed state, creator or modifier is unreadable is unknown; only the rest is the
// caller's own, and reusable. A build decides by it whether it may reuse a persona's role (build/grant-admission.js), and a managed
// download whether the next build would (features/app/persona-restore.js). `callerId` is the calling account's id, lower case.
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function classifyPersonaRow(row, callerId) {
  if (row.description !== SDK_ROLE_MARKER || row.ismanaged === true) return 'foreign';
  const by = (v) => (typeof v === 'string' && USER_ID.test(v) ? v.toLowerCase() : undefined);
  const creator = by(row._createdby_value);
  const modifier = by(row._modifiedby_value);
  if (creator !== undefined && creator !== callerId) return 'otherCreator';
  if (modifier !== undefined && modifier !== callerId) return 'otherModifier';
  if (row.ismanaged !== false || creator === undefined || modifier === undefined) return 'unreadable';
  return 'owned';
}

// The privileges a user holds through their roles and their teams' roles, of the names asked for, one entry for each role that gives one:
//   GET systemusers(<id>)/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=["prvReadcontoso_Project"]
//   -> { "RolePrivileges": [ { "Depth": "Global", "PrivilegeId": "<guid>", "BusinessUnitId": "<guid>", "RecordFilterId": "<empty guid>", ... } ] }
// The answer's shape is live-verified for a new custom table: the depth by name, an empty GUID for no record filter.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveusersetofprivilegesbynames
const userPrivilegesPath = (user, names) => `systemusers(${user})/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=${encodeURIComponent(JSON.stringify(names))}`;
/** The ids of those held over every row - at Global depth, with no record filter - or null when the answer has no list of them. */
const fullReadPrivileges = (data) => (data && Array.isArray(data.RolePrivileges)
  ? new Set(data.RolePrivileges.filter((r) => r && r.Depth === 'Global' && [undefined, null, '00000000-0000-0000-0000-000000000000'].includes(r.RecordFilterId)).map((r) => bareGuid(String(r.PrivilegeId)))) : null);

// Dataverse retains these at Global depth even when ReplacePrivilegesRole does not name them.
const SERVICE_ROLE_PRIVILEGES = Object.freeze(['prvCreateSharePointData', 'prvReadSharePointData', 'prvReadSharePointDocument', 'prvWriteSharePointData']);
// Dataverse gives these at Global depth too to every new role (measured live), and takes them out at the first ReplacePrivilegesRole that does not name them. A role that holds them was made, and its rights were never set.
const NEW_ROLE_PRIVILEGES = Object.freeze(['prvReadPluginAssembly', 'prvReadPluginType', 'prvReadSdkMessage', 'prvReadSdkMessageProcessingStep', 'prvReadSdkMessageProcessingStepImage']);

module.exports = { bareGuid, userPrivilegesPath, fullReadPrivileges, classifyPersonaRow, privilegesBeyond, samePrivileges, declaredPrivileges, compareRolePrivileges, compileRolePrivileges, depthFromMask, SCOPE_DEPTH, ACCESS_TYPE, DEPTH_RANK, SERVICE_ROLE_PRIVILEGES, NEW_ROLE_PRIVILEGES };
