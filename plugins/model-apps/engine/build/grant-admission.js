'use strict';
// The read-only admission of an apply's security grants: every privilege a build would grant on a table it cannot show it created in
// THIS invocation needs the maker's exact approval (`--authorize grant:role:...`, engine/features/security/grant-approval.js), unless the
// role already holds that access at that depth or deeper, and a missing approval must leave the environment AND the workspace a later run trusts exactly as they were. So the decision is made here,
// before the apply opens or upgrades its workspace, touches a snapshot, opens its journal or makes a client that can write
// (engine/build/apply-run.js calls this before `environment.make`):
//
//   1. readGrantFacts reads what the decision needs over a GET-only port: no write capability is handed to discovery. The caller, the
//      business units, every `roleGrants` target, every persona's same-name roles (classified as the vendored SDK classifies them, so a
//      role the SDK would refuse to adopt is refused here, in its words), the presence of every table a grant names, the privilege
//      metadata of the present ones, what each existing role holds now, and - in one read of every table's privileges
//      (privilege-map.js), made only when some privilege would be new or wider - the tables each of their privilege ids applies to.
//   2. decideGrantAdmission (pure) refuses on an unknown fact whatever keys were given, then on a privilege that would reach a table
//      no approval covers, then lists EVERY missing key at once.
//   3. An admitted apply carries a frozen verdict this module minted (`isAdmitted` checks it by identity, never by shape), which the
//      writer's backstops and the write boundary (engine/build/writer/grant-boundary.js) require.
//
// Ownership is strict and per invocation: a grant on a table needs no key only when the table is declared without `existing: true`
// AND is confirmed absent now, so this invocation is the one that will create it (a conditional grant: the write boundary later
// requires this invocation's own acknowledged create of that same table). A table created by an earlier run, a resumed run included,
// is not this invocation's, and no workspace file says otherwise.
//
// Access a role already holds is not new: a grant whose every privilege the live role holds at the same depth or deeper needs no key,
// so an unchanged rebuild asks for none (grant-standing.js). The comparison is with the role this build resolved, by id, in its business
// unit; a role whose privileges could not be read completely matches nothing, and its grants need their keys. The write boundary reads
// the role again immediately before it sends, so a role changed since is not granted access on the strength of an old comparison.
const { declaredGrants, ACCESS_ORDER, SCOPE_ORDER, describeAccesses } = require('../features/security/grant-approval.js');
const { bareGuid, compileRolePrivileges, privilegesBeyond } = require('../features/security/role-privileges.js');
const { roleRefusalWords, NOT_REMADE } = require('../features/security/role-refusal-words.js');
const { canonicalPersonaName } = require('../contract/app-spec.js');
const { grantsInBuild } = require('../support/stages.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
// What each existing role holds now, and how each declared grant stands against it.
const { APP_READ, query, roleIdOfGrant, readRolePrivileges, grantStanding, grantsNothingNew } = require('./grant-standing.js');
// This module resolves its map helpers lazily. A grant-free run sends no privilege-map request.
const { privilegeMapReadNeeded, readPrivilegeMap, privilegeTablesOf } = lazyFunctions(() => require('./privilege-map.js'));
// The code of a missing approval, or of a privilege that would reach a table no approval covers (the guards keep their own codes).
const ROLE_GRANT_UNAUTHORIZED = 'ROLE_GRANT_UNAUTHORIZED';

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();
const odataString = (v) => String(v).replace(/'/g, "''");
// The SDK role marker: the role description the vendored SDK writes on every role it authors, and the first thing its same-name role
// check reads. Pinned by a drift test against the bundle.
const SDK_ROLE_MARKER = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';
// The SDK's scope -> CanBe* flag of a privilege, and the access -> PrivilegeType it resolves.
const CAN_BE = Object.freeze({ user: 'CanBeBasic', businessUnit: 'CanBeLocal', parentChild: 'CanBeDeep', organization: 'CanBeGlobal' });
const DEPTH_OF_SCOPE = Object.freeze({ user: 'Basic', businessUnit: 'Local', parentChild: 'Deep', organization: 'Global' });
const SCOPE_OF_DEPTH = Object.freeze(Object.fromEntries(Object.entries(DEPTH_OF_SCOPE).map(([s, d]) => [d, s])));
const ACCESS_OF_TYPE = Object.freeze({ Read: 'read', Create: 'create', Write: 'write', Delete: 'delete', Append: 'append', AppendTo: 'appendTo', Assign: 'assign', Share: 'share' });

// The vendored SDK's same-name role check, rule for rule: a role without the SDK's marker, or managed, is
// foreign; one created or last modified by another identity is refused; one whose managed state, creator or modifier is unreadable is
// unknown; only the rest is the caller's own, and reusable.
function classifyPersonaRow(row, callerId) {
  if (row.description !== SDK_ROLE_MARKER || row.ismanaged === true) return 'foreign';
  const by = (v) => (typeof v === 'string' && GUID_RE.test(v) ? lower(v) : undefined);
  const creator = by(row._createdby_value);
  const modifier = by(row._modifiedby_value);
  if (creator !== undefined && creator !== callerId) return 'otherCreator';
  if (modifier !== undefined && modifier !== callerId) return 'otherModifier';
  if (row.ismanaged !== false || creator === undefined || modifier === undefined) return 'unreadable';
  return 'owned';
}
// The SDK's own words for each refusal of the same-name role check, so a refusal made here reads as the one the build would have halted with.
const PERSONA_REFUSAL = Object.freeze({
  foreign: (n) => `A role named '${n}' already exists in this business unit and was not created by the SDK; refusing to modify or assign it. Choose a different persona/role name.`,
  otherCreator: (n) => `A role named '${n}' in this business unit carries the SDK marker but was created by another identity; refusing to modify or assign it. Delete or rename that role, or run as the identity that created it.`,
  otherModifier: (n) => `A role named '${n}' in this business unit carries the SDK marker but was last modified by another identity; refusing to modify or assign it. Check the role and its members, then delete or rename it.`,
  unreadable: (n) => `a role named '${n}' carries the SDK marker but no readable managed state, creator or modifier, so whether the SDK may modify it is unknown`,
  several: (n, count) => `Multiple (${count}) SDK-owned roles named '${n}' exist in this business unit; refusing to reuse one arbitrarily. Remove the duplicate role(s) and retry.`,
});

// A collection read is complete only when it answered a rows collection and no next page (an `@odata.nextLink` says more rows exist).
const rowsOf = (answer) => (answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) && !answer.data['@odata.nextLink'] ? answer.data.value : null);

// The privilege metadata of a present table, in the shape compileRolePrivileges reads (the SDK's getEntityPrivileges answer):
// [{ name, privilegeId, privilegeType, scopes }], `scopes` the App Spec scopes its CanBe* flags allow (a flag that is absent allows).
const entityPrivilegesOf = (privileges) => privileges.map((p) => ({ name: p.Name, privilegeId: p.PrivilegeId, privilegeType: p.PrivilegeType, scopes: Object.keys(CAN_BE).filter((s) => p[CAN_BE[s]] !== false) }));

/**
 * The facts the decision reads over `read` (a GET of a Web API path, answering `{ status, data }`). The privilege-map request
 * supplies an optional extra header. The returned object holds the facts for this decision.
 * @param {object} spec the validated App Spec
 * @param {{ read: (apiPath: string, options?: { headers: object }) => Promise<{ status: number, data: any }>, callerId: () => Promise<string|undefined> }} ports
 */
async function readGrantFacts(spec, { read, callerId }) {
  const facts = { caller: undefined, rootBu: undefined, roleGrants: [], personas: [], tables: new Map(), rolePrivileges: new Map(), privilegeTables: new Map(), disagreeing: new Set() };
  const grants = declaredGrants(spec);
  const personas = (spec.personas || []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim());
  const roleGrants = spec.roleGrants || [];
  const needsRoot = personas.some((p) => !p.businessUnitId) || roleGrants.some((g) => g && !g.roleId && !g.businessUnitId);
  if (needsRoot) {
    const rows = rowsOf(await read(`businessunits${query([['$select', 'businessunitid'], ['$filter', '_parentbusinessunitid_value eq null'], ['$top', '1']])}`));
    const id = rows && rows[0] && rows[0].businessunitid;
    facts.rootBu = typeof id === 'string' && GUID_RE.test(id) ? lower(id) : undefined;
  }
  if (personas.length) {
    const id = await callerId();
    facts.caller = typeof id === 'string' && GUID_RE.test(id) ? lower(id) : undefined;
  }
  for (const [index, g] of roleGrants.entries()) {
    if (!g) continue;
    if (g.roleId) {
      const answer = await read(`roles(${lower(g.roleId)})${query([['$select', 'roleid,name,ismanaged,_businessunitid_value']])}`);
      if (answer && answer.status === 404) { facts.roleGrants.push({ index, state: 'missing' }); continue; }
      const row = answer && answer.status === 200 ? answer.data : null;
      // The role's business unit is part of what the maker approves (the plan and refusal name it), so a row without one as an id is
      // not a role this build can describe: unknown, refused whatever keys are given.
      if (!row || typeof row.roleid !== 'string' || lower(row.roleid) !== lower(g.roleId) || typeof row._businessunitid_value !== 'string' || !GUID_RE.test(row._businessunitid_value)) { facts.roleGrants.push({ index, state: 'unknown' }); continue; }
      facts.roleGrants.push({ index, state: 'resolved', roleId: lower(row.roleid), managed: row.ismanaged === true, businessUnitId: lower(row._businessunitid_value) });
      continue;
    }
    const bu = g.businessUnitId ? lower(g.businessUnitId) : facts.rootBu;
    if (!bu) { facts.roleGrants.push({ index, state: 'unknown' }); continue; }
    const rows = rowsOf(await read(`roles${query([['$select', 'roleid,name,ismanaged,_businessunitid_value'], ['$filter', `name eq '${odataString(String(g.role).trim())}' and _businessunitid_value eq ${bu}`]])}`));
    // The filter asks for that business unit; a row that reads back in another one is an answer this build cannot trust, not a match.
    if (!rows || !rows.every((r) => r && typeof r.roleid === 'string' && GUID_RE.test(r.roleid) && typeof r._businessunitid_value === 'string' && lower(r._businessunitid_value) === bu)) { facts.roleGrants.push({ index, state: 'unknown' }); continue; }
    const ids = [...new Set(rows.map((r) => lower(r.roleid)))];
    if (ids.length !== 1) { facts.roleGrants.push({ index, state: ids.length ? 'ambiguous' : 'missing', count: ids.length, businessUnitId: bu }); continue; }
    const row = rows.find((r) => lower(r.roleid) === ids[0]);
    facts.roleGrants.push({ index, state: 'resolved', roleId: ids[0], managed: row.ismanaged === true, businessUnitId: bu });
  }
  for (const p of personas) {
    const name = canonicalPersonaName(p);
    const bu = p.businessUnitId ? lower(p.businessUnitId) : facts.rootBu;
    if (!bu || !facts.caller) { facts.personas.push({ name, state: 'unknown' }); continue; }
    const rows = rowsOf(await read(`roles${query([['$select', 'roleid,description,ismanaged,_createdby_value,_modifiedby_value'], ['$filter', `name eq '${odataString(name)}' and _businessunitid_value eq ${bu}`]])}`));
    if (!rows || !rows.every((r) => r && typeof r.roleid === 'string' && GUID_RE.test(r.roleid))) { facts.personas.push({ name, state: 'unknown', businessUnitId: bu }); continue; }
    if (!rows.length) {
      // A role the build would make in a business unit the spec names: that unit must read back by its own id first. A unit the build
      // takes as the root was read as the root above; a reused role's row already shows its unit exists.
      const unit = p.businessUnitId ? await businessUnitState(read, bu) : 'confirmed';
      facts.personas.push(unit === 'confirmed' ? { name, state: 'new', businessUnitId: bu } : { name, state: 'refused', businessUnitId: bu, unit });
      continue;
    }
    const kinds = rows.map((r) => classifyPersonaRow(r, facts.caller));
    const refused = ['foreign', 'otherCreator', 'otherModifier', 'unreadable'].find((k) => kinds.includes(k));
    if (refused) { facts.personas.push({ name, state: 'refused', reason: PERSONA_REFUSAL[refused](name), businessUnitId: bu }); continue; }
    if (rows.length > 1) { facts.personas.push({ name, state: 'refused', reason: PERSONA_REFUSAL.several(name, rows.length), businessUnitId: bu }); continue; }
    facts.personas.push({ name, state: 'reuse', roleId: lower(rows[0].roleid), businessUnitId: bu });
  }
  // Every table a grant names, and the app-module table the build adds to a persona role: present (with its MetadataId, privilege
  // metadata and the tables each of its privileges applies to), absent (a 404), or unknown (any other answer).
  const tables = new Set(grants.map((g) => g.table));
  if (personas.some((p) => p.appAccess !== false)) tables.add(APP_READ.entity);
  for (const table of tables) facts.tables.set(table, await readTableFacts(read, table));
  // What each existing role holds now, for a role granted something on a table that is there. A table that is not there yet has no
  // privilege a role could hold, so a role granted only on such tables is not read.
  for (const g of grants) {
    const roleId = roleIdOfGrant(g, facts);
    const fact = facts.tables.get(g.table);
    if (roleId && fact && fact.presence === 'present' && !facts.rolePrivileges.has(roleId)) facts.rolePrivileges.set(roleId, await readRolePrivileges(read, roleId));
  }
  // Admission makes one combined map read if it has privilege IDs to check, then compares it with the table definitions read above. The
  // map says which other tables a privilege would reach; when every role already holds everything it is granted on the tables that are
  // there, nothing would reach further than it does, and there is nothing to check.
  const present = new Map([...facts.tables].filter(([, f]) => f.presence === 'present'));
  const ids = grantsNothingNew(spec, facts, grants) ? [] : [...new Set([...present.values()].flatMap((f) => f.privileges.map((p) => lower(p.privilegeId))))];
  if (privilegeMapReadNeeded(ids)) ({ tables: facts.privilegeTables, disagreeing: facts.disagreeing } = privilegeTablesOf(await readPrivilegeMap(read), ids, present));
  for (const fact of present.values()) fact.privilegeTables = new Map([...new Set(fact.privileges.map((p) => lower(p.privilegeId)))].filter((id) => GUID_RE.test(id)).map((id) => [id, facts.privilegeTables.get(id) || null]));
  return facts;
}

// A business unit named by id: 'confirmed' (a 200 with that same id), 'missing' (a 404), or 'unknown' (any other answer), e.g.:
//   GET businessunits(<id>)?$select=businessunitid  ->  { "businessunitid": "<id>" }
async function businessUnitState(read, id) {
  const answer = await read(`businessunits(${id})${query([['$select', 'businessunitid']])}`);
  if (answer && answer.status === 404) return 'missing';
  const row = answer && answer.status === 200 ? answer.data : null;
  return row && typeof row.businessunitid === 'string' && lower(row.businessunitid) === id ? 'confirmed' : 'unknown';
}

/**
 * One table's facts over `read` (a GET of a Web API path): `{ presence: 'absent' }` on a 404, `{ presence: 'invalid' }` on a success
 * that does not carry this table's definition with its id, `{ presence: 'unknown' }` on any other
 * answer that is not a complete definition, else `{ presence: 'present', metadataId, privileges }`. Which tables each of those
 * privileges applies to is read separately (privilege-map.js). Admission makes one combined map read if it has privilege IDs to
 * check. The boundary reads the map afresh for each nonempty privilege action; an empty action makes no map read.
 * `{ bpf: true }` also reads `IsBPFEntity` in the same answer (`bpfEntity`), so a flow's backing table is identified as a
 * process-flow table by the same definition from which its privileges are compiled.
 */
async function readTableFacts(read, table, { bpf = false } = {}) {
  const answer = await read(`EntityDefinitions(LogicalName='${odataString(table)}')${query([['$select', `LogicalName,MetadataId,Privileges${bpf ? ',IsBPFEntity' : ''}`]])}`);
  if (answer && answer.status === 404) return { presence: 'absent' };
  const body = answer && answer.status === 200 ? answer.data : null;
  // A definition that answers for another table, or without its id, does not show what this table is: 'invalid', refused whatever keys
  // are given (an approval names a table; it cannot stand for an answer about a different one). A success that carries no definition
  // at all (no body, or one that is not an object) is the same: the table answered, but not with what it is, so it is not left to be
  // decided later as a table that merely could not be read.
  if (answer && answer.status === 200 && (body === null || typeof body !== 'object' || Array.isArray(body))) return { presence: 'invalid' };
  if (body && (typeof body.LogicalName !== 'string' || lower(body.LogicalName) !== lower(table) || typeof body.MetadataId !== 'string' || !GUID_RE.test(body.MetadataId))) return { presence: 'invalid' };
  if (!body || !Array.isArray(body.Privileges) || !body.Privileges.length) return { presence: 'unknown' };
  const metadataId = lower(body.MetadataId);
  const privileges = entityPrivilegesOf(body.Privileges);
  return { presence: 'present', metadataId, privileges, ...(bpf ? { bpfEntity: body.IsBPFEntity === true } : {}) };
}

// A verdict is authentic only when this module's class made it: its private field cannot be added to any other object, so a caller cannot
// hand the writer a look-alike (or a copy of a real one), and the brand needs no registry kept at module level. Its collections are
// read-only views, so nothing holding a verdict can add an approval to it after admission.
class AdmissionVerdict {
  #minted = true;
  constructor(fields) {
    Object.assign(this, fields);
    Object.freeze(this);
  }
  static is(value) {
    return value !== null && typeof value === 'object' && #minted in value && value.#minted === true;
  }
}
const isAdmitted = (verdict) => AdmissionVerdict.is(verdict);
const readOnlySet = (s) => Object.freeze({ has: (k) => s.has(k), get size() { return s.size; }, values: () => s.values(), [Symbol.iterator]: () => s.values() });
const readOnlyMap = (m) => Object.freeze({ has: (k) => m.has(k), get: (k) => m.get(k), get size() { return m.size; }, keys: () => m.keys(), values: () => m.values(), entries: () => m.entries(), [Symbol.iterator]: () => m.entries() });

// A refusal of admission: `code` ROLE_GRANT_UNAUTHORIZED for a missing approval, or the guard's own code; `lines` the text the maker
// reads. `brand` is the caller's invocation-private object: only the caller that minted it can tell this refusal from any other value.
function refusalOf(code, lines, brand) {
  return Object.freeze({ refused: true, code, message: lines.join('\n'), lines: Object.freeze(lines.slice()), brand });
}

const HEADLINE = 'This build would grant access to tables it cannot confirm it created in this run. Each grant changes who can reach data that already exists, so it needs your approval. No Dataverse changes were sent; trusted workspace state was not changed.';
const GUARD_HEADLINE = 'This build stopped before it changed anything: No Dataverse changes were sent; trusted workspace state was not changed.';

const buPhrase = (bu, root) => (bu === undefined || bu === root ? 'in the root business unit' : `in business unit ${bu}`);

/**
 * The decision (pure): a refusal, or a verdict. Order: an unknown or refused identity (whatever keys were given), the overlap and
 * duplicate guards, a privilege that would reach a table no approval covers, then every missing key at once.
 * @param {object} spec
 * @param {object} facts readGrantFacts' answer
 * @param {{ approved: Set<string>, brand: object }} given the exact keys the maker passed (`--authorize grant:...`, already checked
 *   against the spec), and the caller's brand for a refusal
 */
function decideGrantAdmission(spec, facts, { approved = new Set(), brand, environment } = {}) {
  const guard = (code, line) => ({ refusal: refusalOf(code, [GUARD_HEADLINE, line], brand) });
  const grants = declaredGrants(spec);
  const declaredTables = new Map((spec.entities || []).filter((e) => e && typeof e.schemaName === 'string').map((e) => [lower(e.schemaName), e]));
  // Roles: each roleGrants target exactly resolved; each persona's role new or reusable.
  const roleGrantTarget = new Map();
  for (const f of facts.roleGrants) {
    const g = spec.roleGrants[f.index];
    const label = g.roleId ? `roleGrant role id ${lower(g.roleId)}` : `roleGrant "${String(g.role).trim()}"`;
    if (f.state === 'missing') return guard('role-grant-unresolved', g.roleId ? `${label}: that role does not exist on this environment \u2014 correct the id, or target the role by name. ${NOT_REMADE}` : `${label}: no security role with that name exists in business unit ${f.businessUnitId || facts.rootBu} \u2014 check the spelling (the name must match EXACTLY), or pin the role with 'roleId'. ${NOT_REMADE}`);
    if (f.state === 'ambiguous') return guard('role-grant-unresolved', `${label}: ${f.count} roles share that name in business unit ${f.businessUnitId} \u2014 pin the one you mean with 'roleId'.`);
    if (f.state !== 'resolved') return guard('role-grant-unresolved', `The role '${g.roleId ? lower(g.roleId) : String(g.role).trim()}' could not be read completely, so no approval can be applied to it.`);
    roleGrantTarget.set(f.index, f);
  }
  const personaRole = new Map();
  for (const f of facts.personas) {
    if (f.state === 'refused' && f.unit) return guard('security-role-failed', f.unit === 'missing' ? `Persona role "${f.name}": business unit ${f.businessUnitId} does not exist on this environment \u2014 correct its 'businessUnitId'.` : `Persona role "${f.name}": business unit ${f.businessUnitId} could not be read back, so this build cannot confirm where the role would be made.`);
    if (f.state === 'refused') return guard('security-role-failed', `security role "${f.name}" could not be authored: ${roleRefusalWords(f.name, Object.assign(new Error(f.reason), { code: 'INVALID_ARGUMENT' })) || f.reason}`); // in the plain words the writer's halt gives the SDK's refusal
    if (f.state !== 'new' && f.state !== 'reuse') return guard('security-role-failed', `The role '${f.name}' could not be read completely, so no approval can be applied to it.`);
    personaRole.set(lower(f.name), f);
  }
  // The overlap and duplicate guards the writer keeps (engine/build/writer/security.js), on the ids read here, across EVERY persona.
  const personaIds = new Map([...personaRole.values()].filter((f) => f.roleId).map((f) => [f.roleId, f.name]));
  const claimed = new Map();
  for (const [index, f] of roleGrantTarget) {
    const g = spec.roleGrants[index];
    const label = g.roleId ? lower(g.roleId) : `"${String(g.role).trim()}"`;
    if (personaIds.has(f.roleId)) return guard('role-grant-persona-overlap', `roleGrant ${label} resolves to role ${f.roleId}, which is also persona "${personaIds.get(f.roleId)}" in this spec. The build CONVERGES a persona's role (privileges not declared on the persona are removed), so this grant would be undone on the next build \u2014 declare these privileges on that persona's job instead.`);
    if (claimed.has(f.roleId)) return guard('role-grant-duplicate-target', `roleGrant ${label} resolves to role ${f.roleId}, which roleGrant ${claimed.get(f.roleId)} already targets. Merge them into one entry.`);
    claimed.set(f.roleId, label);
  }
  for (const [table, fact] of facts.tables) {
    if (fact.presence === 'invalid') return guard(ROLE_GRANT_UNAUTHORIZED, `The table '${table}' read back as a different table or without its id, so no approval can be applied to it.`);
  }
  // Each declared grant: exempt when its table is declared without `existing: true` AND confirmed absent now (conditional on this
  // invocation's own create), or when the role already holds it (which the write boundary reads again); every other grant needs its key.
  const { held } = grantStanding(spec, facts, grants);
  const conditional = new Set();
  const missing = [];
  for (const g of grants) {
    const declared = declaredTables.get(g.table);
    const fact = facts.tables.get(g.table) || { presence: 'unknown' };
    if (declared && declared.existing !== true && fact.presence === 'absent') { conditional.add(g.key); continue; }
    if (!approved.has(g.key) && !held.has(g.key)) missing.push(g);
  }
  // Privilege scope, for every role whose tables are present: compile what the SDK would send (its supported-access, depth and
  // shared-privilege rules), then every privilege id the role does not already hold must reach only tables this role is granted, for
  // that access at that depth or deeper, each of them approved, held, conditional or injected. A grant on a conditional table is checked
  // at the write boundary, once the table exists.
  const roles = new Map();
  for (const g of grants) {
    const k = g.source === 'persona' ? `p:${lower(g.target.name)}` : `g:${g.index}`;
    if (!roles.has(k)) roles.set(k, { source: g.source, index: g.index, grants: [] });
    roles.get(k).grants.push(g);
  }
  for (const p of spec.personas || []) {
    if (!p || p.appAccess === false || typeof p.persona !== 'string' || !p.persona.trim()) continue;
    const k = `p:${lower(p.persona)}`;
    if (!roles.has(k)) roles.set(k, { source: 'persona', index: (spec.personas || []).indexOf(p), grants: [] });
    roles.get(k).injected = true;
  }
  const scopeRefusals = [];
  for (const [k, role] of roles) {
    const target = role.source === 'persona' ? personaRole.get(k.slice(2)) : roleGrantTarget.get(role.index);
    const scope = privilegeScopeProblem(role, facts, { approved, conditional, held, live: target && facts.rolePrivileges.get(target.roleId) });
    if (scope) scopeRefusals.push(scope);
  }
  if (scopeRefusals.length) return { refusal: refusalOf(ROLE_GRANT_UNAUTHORIZED, [GUARD_HEADLINE, ...scopeRefusals], brand) };
  if (missing.length) {
    const lines = [HEADLINE];
    for (const g of missing) {
      lines.push(`${describeRole(g, spec, facts, roleGrantTarget, personaRole)}: ${describeAccesses(g)}`);
      lines.push(`  --authorize ${g.key}`);
    }
    // A role that could not be compared is said, so the maker can tell a grant that is new from one that may only be unread.
    const unread = [...new Set(missing.filter((g) => facts.rolePrivileges.get(roleIdOfGrant(g, facts)) === null).map((g) => g.label))];
    lines.push(...lackingLines(missing.filter((g) => !unread.includes(g.label)), facts));
    if (unread.length) lines.push(`What this holds now could not be read completely, so this build cannot tell whether the access is new: ${unread.join(', ')}.`);
    lines.push(`Once you approve every grant above, run the same command again with these flags added: ${missing.map((g) => `--authorize ${g.key}`).join(' ')}`);
    return { refusal: refusalOf(ROLE_GRANT_UNAUTHORIZED, lines, brand) };
  }
  const calls = callRecordOf(spec, facts, grants, { approved, conditional, held, personaRole, roleGrantTarget });
  if (calls.refusal) return guard(ROLE_GRANT_UNAUTHORIZED, calls.refusal);
  const verdict = new AdmissionVerdict({
    // What the decision was made for, compared at the writer's entry (requireAdmission): the environment, and the spec's declared grants,
    // personas and flow grants. A spec changed after admission, or another environment, is not what was admitted.
    environment: environment === undefined ? undefined : canonicalEnvironment(environment),
    declarations: declarationsOf(spec),
    personas: deepFreeze(declaredPersonas(spec)),
    approved: readOnlySet(new Set(approved)),
    conditional: readOnlySet(new Set(conditional)),
    // What each write must be bound to: the admitted reusable persona role, or a creation (whose id only this invocation's own
    // acknowledged create can supply), and each roleGrants target's resolved id.
    personaRoles: readOnlyMap(new Map([...personaRole].map(([k, f]) => [k, Object.freeze({ kind: f.state, roleId: f.roleId, businessUnitId: f.businessUnitId })]))),
    roleGrantTargets: readOnlyMap(new Map([...roleGrantTarget].map(([i, f]) => [i, f.roleId]))),
    // A table's facts as admission read them, with the privilege -> tables mapping as frozen arrays (`[[id, [table, ...] | null], ...]`), so
    // nothing in the decision is a collection that can be added to.
    tables: readOnlyMap(new Map([...facts.tables].map(([t, f]) => [t, deepFreeze({ ...f, ...(f.privilegeTables ? { privilegeTables: [...f.privilegeTables].map(([id, set]) => [id, set ? [...set].sort() : null]) } : {}) })]))),
    grants: Object.freeze(grants.map((g) => Object.freeze({ ...g, target: deepFreeze({ ...g.target }), accesses: readOnlyMap(new Map(g.accesses)) }))),
    calls,
  });
  return { verdict };
}

// One member of a recorded call: a declared grant on one table (`key` its exact approval key), or the app-module read the build adds to a
// persona role (`key` null, `injected`). `accesses` is `[[access, scope], ...]` in the canonical access order. A member whose table was
// present at admission carries that incarnation's `metadataId` and its `contribution`, the privilege ids and depths it compiles to
// (`[[privilegeId, depth], ...]`, sorted); a member whose table was not (this run is to create it, or an approved grant on a table not
// there yet) carries neither, and is compiled when it is sent. `held` is a grant the role was read to hold already: without a key, the
// boundary lets it go on only while the role still holds it.
function memberOf(table, accesses, { key, conditional, approvedUpfront, injected, held = false }, facts) {
  const ordered = [...accesses].sort(([a], [b]) => ACCESS_ORDER.indexOf(a) - ACCESS_ORDER.indexOf(b));
  const fact = facts.tables.get(table);
  const known = !conditional && fact && fact.presence === 'present';
  let contribution = null;
  if (known) {
    const compiled = compileRolePrivileges(ordered.map(([access, scope]) => ({ entity: table, access: [access], scope })), new Map([[table, fact.privileges]]));
    contribution = [...compiled].map(([id, v]) => [id, v.depth]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return { key, table, accesses: ordered, conditional, approvedUpfront, injected, held, metadataId: known ? fact.metadataId : null, contribution };
}

// The declarations of one persona that its call is bound to: its role's name and business unit selector, who it is assigned to, whether it
// is given the app, and the exact keys of its grants. The security phase compares the persona it is about to send with this, so a persona
// changed after admission is not sent as if it were the one admitted.
const personaDeclaration = (persona) => JSON.stringify({ persona: declaredPersonas({ personas: [persona] }), keys: declaredGrants({ personas: [persona] }).map((g) => g.key) });
// The same for one `roleGrants` entry: the exact keys of its grants (each names its role selector, table, accesses and depths).
const roleGrantDeclaration = (grant) => JSON.stringify(declaredGrants({ roleGrants: [grant] }).map((g) => g.key));

/**
 * Every grant call the security phase may send, recorded at admission and frozen: each persona's role call (its role's name, resolved
 * business unit, admitted kind and reusable id, assignments, app access, and its members), each `roleGrants` entry's additive call (its
 * resolved role and members), and each flow grant (the flow, its table and the personas it is given to). The write boundary matches each
 * outgoing call, whole, against this record. `{ refusal }` when a present table's member cannot be compiled.
 */
function callRecordOf(spec, facts, grants, { approved, conditional, held, personaRole, roleGrantTarget }) {
  const membersFor = (list) => list.map((g) => memberOf(g.table, g.accesses, { key: g.key, conditional: conditional.has(g.key), approvedUpfront: approved.has(g.key), injected: false, held: held.has(g.key) }, facts));
  try {
    const personas = (Array.isArray(spec.personas) ? spec.personas : []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim()).map((p) => {
      const name = p.persona.trim();
      const f = personaRole.get(lower(name));
      const [declared] = declaredPersonas({ personas: [p] });
      const members = membersFor(grants.filter((g) => g.source === 'persona' && lower(g.target.name) === lower(name)));
      if (p.appAccess !== false) members.push(memberOf(APP_READ.entity, [[APP_READ.access[0], APP_READ.scope]], { key: null, conditional: false, approvedUpfront: false, injected: true }, facts));
      return { name, businessUnitId: f.businessUnitId, kind: f.state, roleId: f.roleId || null, assignTo: declared.assignTo, appAccess: declared.appAccess, declaration: personaDeclaration(p), members };
    });
    const roleGrants = [...roleGrantTarget].map(([index, f]) => ({
      index, roleId: f.roleId, managed: f.managed === true, businessUnitId: f.businessUnitId || null,
      declaration: roleGrantDeclaration(spec.roleGrants[index]),
      members: membersFor(grants.filter((g) => g.source === 'roleGrant' && g.index === index)),
    }));
    return deepFreeze({ personas, roleGrants, flows: declaredFlowGrants(spec) });
  } catch (e) {
    return { refusal: `The privileges of this grant could not be compiled: ${e && e.message ? e.message : e}.` };
  }
}

// Why access an earlier build may have given is asked for again: what the role is found to hold now, said as that and no more. A role that
// is not there (deleted, never reached by a build that stopped, or never made) and one that lacks the access are told apart; which of
// those happened is not something this build can read. Access on a table that did not answer, or held at a depth that did not decode,
// was not compared, so nothing is said of whether the role holds it.
function lackingLines(missing, facts) {
  const said = (list) => [...new Set(list.map((g) => g.label))].map((l) => `${l} (${list.filter((g) => g.label === l).map((g) => g.table).join(', ')})`).join(', ');
  const unchecked = (g) => {
    const { presence = 'unknown', privileges = [] } = facts.tables.get(g.table) || {};
    const live = facts.rolePrivileges.get(roleIdOfGrant(g, facts)) || new Map();
    return presence === 'unknown' || privileges.map((p) => bareGuid(String(p.privilegeId).trim())).some((id) => !GUID_RE.test(id) || live.get(id) === '');
  };
  const gone = missing.filter((g) => !roleIdOfGrant(g, facts));
  const there = missing.filter((g) => roleIdOfGrant(g, facts));
  const lacking = there.filter((g) => !unchecked(g));
  const unknown = there.filter(unchecked);
  return [
    ...(gone.length ? [`Not in this environment now, so it holds none of this access: ${said(gone)}. If an earlier build made it, it was deleted since; if that build stopped early, it was never made. This build makes it.`] : []),
    ...(lacking.length ? [`Does not hold this access now, whatever an earlier build gave it: ${said(lacking)}.`] : []),
    ...(unknown.length ? [`Could not be checked, so this build cannot tell whether the access is new: ${said(unknown)}. The table, or the depth the role holds on it, did not read back; running the same command again may be enough.`] : []),
  ];
}

function describeRole(g, spec, facts, roleGrantTarget, personaRole) {
  if (g.source === 'roleGrant') {
    const f = roleGrantTarget.get(g.index);
    const where = g.target.roleId ? '' : ` ${buPhrase(f && f.businessUnitId, facts.rootBu)}`;
    return `${g.label}${where} (existing role${f && f.managed ? ', managed' : ''})`;
  }
  const f = personaRole.get(lower(g.target.name));
  const p = (spec.personas || [])[g.index] || {};
  const assignments = ((p.assignTo && p.assignTo.teams) || []).length + ((p.assignTo && p.assignTo.users) || []).length;
  const what = f && f.state === 'reuse' ? 'its complete privilege set is replaced' : 'a new role';
  return `${g.label} ${buPhrase(f && f.businessUnitId, facts.rootBu)} (${what}${assignments ? `; ${assignments} assignment${assignments === 1 ? '' : 's'} requested` : ''})`;
}

// The privilege-scope check of one role's grants on present tables (null when every compiled privilege stays inside what is covered).
function privilegeScopeProblem(role, facts, { approved, conditional, held, live }) {
  const requests = [];
  const covered = new Map(); // table -> Map(access -> deepest covered scope)
  const cover = (table, access, scope) => {
    if (!covered.has(table)) covered.set(table, new Map());
    const had = covered.get(table).get(access);
    if (!had || SCOPE_ORDER.indexOf(scope) > SCOPE_ORDER.indexOf(had)) covered.get(table).set(access, scope);
  };
  for (const g of role.grants) {
    const fact = facts.tables.get(g.table);
    if (conditional.has(g.key) || !fact || fact.presence !== 'present') continue;
    if (!approved.has(g.key) && !held.has(g.key)) continue; // a missing key is refused by the caller, with every other missing key
    for (const [access, scope] of g.accesses) { requests.push({ entity: g.table, access: [access], scope }); cover(g.table, access, scope); }
  }
  if (role.injected) {
    // The build adds this read to every persona with app access; when its table cannot be read, the privilege it compiles to cannot be
    // checked, so the grant is refused rather than sent unchecked.
    const app = facts.tables.get(APP_READ.entity);
    if (!app || app.presence !== 'present') return `The '${APP_READ.entity}' table could not be read completely, so the app access this build adds to a persona role cannot be checked.`;
    requests.push({ ...APP_READ, access: APP_READ.access.slice() });
    cover(APP_READ.entity, 'read', APP_READ.scope);
  }
  if (!requests.length) return null;
  return checkPrivilegeScope(requests, covered, (t) => {
    const f = facts.tables.get(t);
    return f && f.presence === 'present' ? f.privileges : undefined;
  }, (id) => facts.privilegeTables.get(id), facts.disagreeing, live);
}

/**
 * The privilege-scope rule, shared by admission and the write boundary: compile `requests` as the SDK does, then every compiled
 * privilege must apply only to tables `covered` grants that access at that depth or deeper. `disagreeing` names tables whose map row
 * is missing or differs from their own definition (privilege-map.js `privilegeTablesOf`). Refuse a grant compiled from such a table
 * or whose privilege lists such a table; do not narrow the map. A privilege the role already holds at that depth or deeper (`live`, what
 * readRolePrivileges answered, when it was read) reaches nothing it did not, so it is not judged. Returns the refusal line, or null.
 * @returns {string|null}
 */
function checkPrivilegeScope(requests, covered, privilegesOf, tablesOfPrivilege, disagreeing = new Set(), live = null) {
  const metadata = new Map();
  for (const r of requests) {
    const p = privilegesOf(r.entity);
    if (p) metadata.set(r.entity, p);
  }
  let compiled;
  try {
    compiled = compileRolePrivileges(requests, metadata);
  } catch (e) {
    return `The privileges of this grant could not be compiled: ${e && e.message ? e.message : e}.`;
  }
  const beyond = privilegesBeyond(compiled, live);
  for (const [id, { name, depth }] of compiled) {
    if (!beyond.has(id)) continue;
    const tables = tablesOfPrivilege(id);
    if (!tables) return `The tables the privilege '${name}' applies to could not be read completely, so this build will not grant it.`;
    // The reverse lookup must name every table the privilege was compiled from: an answer that maps it elsewhere does not describe the
    // privilege being granted, even when a table it does name is covered.
    const sources = requests.map((r) => r.entity).filter((t, i, all) => all.indexOf(t) === i && (privilegesOf(t) || []).some((p) => lower(p.privilegeId) === id));
    const unmapped = sources.find((t) => !tables.has(lower(t)) || disagreeing.has(lower(t)));
    if (unmapped !== undefined) return `The privilege '${name}' of '${unmapped}' does not read back as applying to '${unmapped}', so this build will not grant it.`;
    if ([...tables].some((t) => disagreeing.has(t))) return `The tables the privilege '${name}' applies to could not be read completely, so this build will not grant it.`;
    const access = accessOfPrivilege(id, requests, privilegesOf);
    const scope = SCOPE_OF_DEPTH[depth];
    for (const t of tables) {
      const had = covered.get(t) && covered.get(t).get(access);
      if (!had || SCOPE_ORDER.indexOf(had) < SCOPE_ORDER.indexOf(scope)) {
        const from = [...tables].find((x) => x !== t && covered.has(x)) || [...tables][0];
        return `Granting ${access} on '${from}' would also grant it on '${t}' (they share one Dataverse privilege), which this build will not do.`;
      }
    }
  }
  return null;
}

function accessOfPrivilege(id, requests, privilegesOf) {
  for (const r of requests) {
    const p = (privilegesOf(r.entity) || []).find((x) => lower(x.privilegeId) === id);
    if (p) return ACCESS_OF_TYPE[p.privilegeType] || String(p.privilegeType);
  }
  return undefined;
}

/**
 * Admission, end to end: read the facts over the GET-only `read`, then decide. Never throws for a refusal; a read that throws is
 * answered as the refusal of an unknown fact (nothing was sent but reads, and nothing trusted was written).
 * @returns {Promise<{ verdict: object } | { refusal: object }>}
 */
async function admitSecurity(spec, { read, callerId, approved, brand, environment }) {
  let facts;
  try {
    facts = await readGrantFacts(spec, { read: (apiPath, options) => read(apiPath, options), callerId });
  } catch (e) {
    return { refusal: refusalOf(ROLE_GRANT_UNAUTHORIZED, [GUARD_HEADLINE, `The roles and tables this build grants on could not be read: ${e && e.message ? e.message : e}`], brand) };
  }
  return decideGrantAdmission(spec, facts, { approved, brand, environment });
}

// Whether an execution must be admitted: an apply whose spec declares a persona or a role grant, and whose writer runs the security phase
// (engine/support/stages.js grantsInBuild - the classification is of the phases actually passed to the writer).
const needsAdmission = grantsInBuild;

// The writer's backstops (engine/build/writer/entry.js at its entry, before the lease and any attempt; engine/build/writer/run.js before
// the first build step): an APPLY whose writer is handed the security phase, for a spec that declares a persona or a role grant, runs only
// on a verdict this module minted, that the invocation running it admitted (its `admitted` set, which only that invocation's entry pair
// adds to: engine/build/entry-pair.js admit), made for the environment the apply writes to. A missing verdict, one this module did not
// mint, one another invocation admitted, or one made for no environment or another one stops it before anything is sent, and is never
// retried: the caller entered the writer by a path that skipped admission (only the apply command and the native build admit).
function requireAdmission(spec, opts, where, invocation) {
  if (!opts || !opts.apply || !needsAdmission(spec, opts.phases)) return;
  const verdict = opts.grantAdmission;
  const held = (v) => { try { return !!(invocation && invocation.admitted && typeof invocation.admitted.has === 'function' && invocation.admitted.has(v) === true); } catch { return false; } };
  const why = !isAdmitted(verdict) ? 'its grants were not admitted (engine/build/grant-admission.js)'
    : !held(verdict) ? 'its grants were not admitted by this invocation'
      : verdict.declarations !== declarationsOf(spec) ? 'its grants, personas or flow grants are not the ones that were admitted'
        : typeof verdict.environment !== 'string' || !verdict.environment || verdict.environment !== canonicalEnvironment(opts.env) ? 'it is not for the environment its grants were admitted on'
          : undefined;
  if (!why) return;
  const { BuildHalt } = require('./writer/common.js');
  const { RETRY } = require('../transport/retry-policy.js');
  throw new BuildHalt(`${where}: this apply grants security privileges, and ${why}, so nothing was sent.`, {
    phase: 'preflight', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER,
  });
}

// An environment as the decision names it: scheme and host (with any port) in lower case, without a path or a trailing slash, so
// `https://Contoso.crm.dynamics.com/` and `https://contoso.crm.dynamics.com` are one environment. Parsed by hand, not with `URL`: the
// engine also runs where no URL global exists. Anything that is not an absolute http(s) address is kept as its trimmed lower-case text,
// which equals no origin.
function canonicalEnvironment(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  const m = /^(https?):\/\/([^/?#]+)/.exec(text);
  return m ? `${m[1]}://${m[2]}` : text;
}

const deepFreeze = (value) => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
};
const bareIds = (list) => (Array.isArray(list) ? list : []).map((id) => lower(id).replace(/^\{(.*)\}$/, '$1')).sort();
// Each persona as the build will write it, beyond its grants: its role's name and business unit, who it is assigned to, and whether it
// is given the app. Assignment order does not matter to the build, so it is sorted here.
function declaredPersonas(spec) {
  return (Array.isArray(spec && spec.personas) ? spec.personas : []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim()).map((p) => ({
    name: p.persona.trim(),
    businessUnitId: p.businessUnitId ? lower(p.businessUnitId) : null,
    assignTo: { teams: bareIds(p.assignTo && p.assignTo.teams), users: bareIds(p.assignTo && p.assignTo.users) },
    appAccess: p.appAccess !== false,
  }));
}
// A flow's grant to the personas its `securityRoles` name: the flow, its table, and those personas.
const declaredFlowGrants = (spec) => (Array.isArray(spec && spec.businessProcessFlows) ? spec.businessProcessFlows : [])
  .filter((f) => f && f.securityRoles)
  .map((f) => ({ name: String(f.name), entity: lower(f.entity), personas: (f.securityRoles.personas || []).map((p) => lower(p)).sort() }));
// The declarations a decision is made for, as one string compared whole: every grant's source, index and exact key, every persona and
// every flow grant. Any difference - a grant added or removed, an access or a depth changed, an assignment or app access changed -
// makes it another spec.
const declarationsOf = (spec) => JSON.stringify({
  grants: declaredGrants(spec).map((g) => [g.source, g.index, g.key]),
  personas: declaredPersonas(spec),
  flows: declaredFlowGrants(spec),
});

module.exports = {
  admitSecurity, requireAdmission, readGrantFacts, readTableFacts, decideGrantAdmission, checkPrivilegeScope, isAdmitted, needsAdmission, classifyPersonaRow,
  personaDeclaration, roleGrantDeclaration, canonicalEnvironment,
  SDK_ROLE_MARKER, APP_READ, GUARD_HEADLINE, DEPTH_OF_SCOPE, SCOPE_OF_DEPTH, ACCESS_ORDER, ROLE_GRANT_UNAUTHORIZED,
};
