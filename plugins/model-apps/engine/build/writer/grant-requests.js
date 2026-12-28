'use strict';
// The requests the grant boundary (./grant-boundary.js) screens, as data: the exact shape of each write it lets through, the frozen
// copy of a body and of its options that is both checked and sent, the paths and ids read off a request or its answer, and the reads
// a view makes against the request's own Web API root. Nothing here decides whether a request may leave; that is the boundary's.
const { GRANT_ONCE } = require('../../transport/answer-evidence.js');
const { compileRolePrivileges } = require('../../features/security/role-privileges.js');
const { transferRequestScope } = require('../../context/request-scope.js');
const { forwardedHeaders, rowPrivileges } = require('../privilege-map.js');
const { bareGuid } = require('../../features/security/role-privileges.js');

const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const GUID_RE = new RegExp(`^${GUID}$`, 'i');
const lower = (v) => String(v).trim().toLowerCase();

// A deep, frozen copy of a request body: what is checked is this copy, and this same copy is what is sent, so nothing that still holds
// the SDK's object can change the bytes after the check.
const deepFreeze = (v) => { if (v && typeof v === 'object') { for (const k of Object.keys(v)) deepFreeze(v[k]); Object.freeze(v); } return v; };
const snapshotBody = (body) => (body === undefined ? undefined : deepFreeze(JSON.parse(JSON.stringify(body))));
// The options a checked request is sent with. The SDK hands its transport none for every write this boundary screens (a role create, a
// privilege replacement or addition, a membership add), so options that carry anything - a header, a timeout, a flag of the client - were
// added by something this build did not check and are refused (`undefined`). What is sent is a fresh object carrying only the scope the
// caller's options carried plus the grant-once mark (answer-evidence.js grantsOnce), so the client sends it once - no resend, token
// refresh or throttle wait. The mark is a symbol key, not a scope facet: the scope views below hand the client a spread copy of these
// options under their own scope, which keeps the mark and would drop a facet.
function snapshotOptions(options) {
  if (options !== undefined && (options === null || typeof options !== 'object' || Object.keys(options).length)) return undefined;
  const out = transferRequestScope(options || {}, {});
  Object.defineProperty(out, GRANT_ONCE, { value: true, enumerable: true, writable: false, configurable: false });
  return out;
}

// The verbs of the SDK's transport that can change something (its class: post, postBatch, patch, patchRaw, put, delete, and `send`,
// its generic request). A view answers each of them through its own rule; of every other member only `get` is offered (viewOver).
const WRITE_VERBS = ['post', 'postBatch', 'postRaw', 'patch', 'patchRaw', 'put', 'delete', 'send'];

// A request path as the SDK hands it to its transport (`/roles(...)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`), or an absolute Web
// API URL, reduced to the part after `/api/data/v9.x/`, without its leading slash.
function apiPathOf(path) {
  let p = String(path || '');
  const at = p.search(/\/api\/data\/v\d+(\.\d+)?\//i);
  if (at >= 0) p = p.slice(p.indexOf('/', at + 10) + 1);
  return p.replace(/^\/+/, '');
}

// The id a successful role create was acknowledged with, as the SDK reads it: the body's `roleid`, else the
// `OData-EntityId` header (any case), e.g. `https://contoso.crm.dynamics.com/api/data/v9.2/roles(00000000-0000-0000-0000-000000000000)`.
// The header counts only when it names the role collection on the create's own Web API root (`createUrl`); another origin or another
// collection is no acknowledgment. Both present and different, or neither valid, is no acknowledgment.
function acknowledgedRoleId(res, createUrl) {
  const fromBody = res && res.body && typeof res.body.roleid === 'string' && GUID_RE.test(res.body.roleid) ? lower(res.body.roleid) : undefined;
  const headers = res && res.headers && typeof res.headers === 'object' ? res.headers : {};
  const name = Object.keys(headers).find((k) => k.toLowerCase() === 'odata-entityid');
  let fromHeader;
  if (name !== undefined) {
    const root = apiRootOf(createUrl);
    const m = typeof headers[name] === 'string' ? new RegExp(`^(.*)/roles\\((${GUID})\\)\\s*$`, 'i').exec(headers[name]) : null;
    if (!root || !m || lower(m[1]) !== lower(root)) return undefined;
    fromHeader = lower(m[2]);
  }
  if (fromBody && fromHeader && fromBody !== fromHeader) return undefined;
  return fromBody || fromHeader;
}

// The Web API root of an absolute request URL, e.g. `https://contoso.crm.dynamics.com/api/data/v9.2` of
// `https://contoso.crm.dynamics.com/api/data/v9.2/roles(...)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`. The transport the SDK hands a
// view is its HTTP client, which sends only absolute URLs (the SDK's client makes them: instance URL + `/api/data/v9.2` + path), so a read
// the view makes, and the `@odata.id` a membership names, are made against the root of the request being checked. Undefined for any
// other shape, which no read is made against.
function apiRootOf(url) {
  const m = /^(https:\/\/[^/?#]+\/api\/data\/v\d+(?:\.\d+)?)\//i.exec(String(url || ''));
  return m ? m[1] : undefined;
}

// A GET of a Web API path over the SDK transport, answering `{ status, data }` like the admission reader. The only
// caller-supplied extra header this reader forwards is `Consistency: Strong`, on the map request and a read of several tables' definitions.
const readOver = (transport, root) => async (apiPath, options) => {
  if (!root) return { status: 0, data: null };
  try {
    const headers = forwardedHeaders(apiPath, options);
    const res = await (headers ? transport.get(`${root}/${apiPath}`, { headers }) : transport.get(`${root}/${apiPath}`));
    return { status: res && res.status, data: res && res.body };
  } catch (e) {
    const status = e && (e.status || e.statusCode);
    return { status: typeof status === 'number' ? status : 0, data: null };
  }
};

// THE SDK'S OWN PREPARATION READS. Before it writes a role, the SDK reads the root business unit, each table's privileges and who it is
// signed in as, to work out what to send. Each call runs over a view of its own, whose SDK caches start empty, so without this every
// persona asked again for what the one before it had just read. What is answered here only shapes the request the SDK proposes. It never
// lets one leave: the boundary reads each table and the privilege map from the service again, past this function, right before every
// privilege write, and refuses a request that is not what those fresh reads allow. So an answer gone stale ends in a refusal, not a grant.
//   businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1  ->  { "value": [{ "businessunitid": "<id>" }] }
//   EntityDefinitions(LogicalName='contoso_task')?$select=LogicalName%2CPrivileges               ->  { "LogicalName": "contoso_task", "Privileges": [...] }
//   WhoAmI()                                                                                     ->  { "UserId": "<id>", ... }
const ROOT_BUSINESS_UNIT_READ = 'businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1';
const CALLER_READ = 'WhoAmI()';
const TABLE_PRIVILEGES_READ = /^EntityDefinitions\(LogicalName='([a-z][a-z0-9_]*)'\)\?\$select=LogicalName%2CPrivileges$/i;
/**
 * The `get` of one boundary's views. A table's privileges are kept from the last complete answer to the SDK, for this boundary (one
 * security phase) alone. `known` is what a call may be answered without asking, by path; its caller says why each is already known.
 * `seed(table)` is a table's definition this build already read by its name (admission, or a flow's table read back), kept as if the SDK had.
 * `fits(table, privileges)` says whether kept privileges are enough for the call: when they are not, the service is asked again.
 * @param {(url: unknown) => boolean} isAdmittedEnvironment whether a URL is of the environment admission decided for; any other is passed on
 * @returns {(transport: object, args: unknown[], call: { known?: object, fits: (table: string, privileges: object[]) => boolean }) => Promise<object>}
 */
function preparationReads(isAdmittedEnvironment) {
  const privileges = new Map(); // request URL -> the frozen body it was answered with
  return (transport, args, { known = {}, seed = () => undefined, fits }) => {
    const url = args[0];
    if (!apiRootOf(url) || !isAdmittedEnvironment(url)) return transport.get(...args);
    const path = apiPathOf(url);
    if (Object.hasOwn(known, path)) return Promise.resolve({ status: 200, headers: {}, body: known[path] });
    const asked = TABLE_PRIVILEGES_READ.exec(path);
    if (!asked) return transport.get(...args);
    const seeded = privileges.has(url) ? undefined : seed(lower(asked[1]));
    const kept = privileges.get(url) || (seeded && rowPrivileges(seeded) ? snapshotBody(seeded) : undefined);
    if (kept && fits(lower(asked[1]), kept.Privileges)) return Promise.resolve({ status: 200, headers: {}, body: kept });
    const sent = transport.get(...args);
    // Looked at beside the SDK, which is handed the very promise it would have had. An answer that failed, names another table, is partial
    // or malformed, or holds no privilege is not kept, so the next call asks again.
    Promise.resolve(sent).then((res) => {
      const b = res && res.status === 200 ? res.body : null;
      const listed = b && typeof b === 'object' && lower(b.LogicalName) === lower(asked[1]) ? rowPrivileges(b) : null;
      if (listed && listed.size) privileges.set(url, snapshotBody(b));
    }).catch(() => {});
    return sent;
  };
}

// Exactly these own fields, in any order, on a plain object: a field the SDK never sends (an owner, a parent role, a record filter) is
// not one this build checked, so a request carrying it is refused rather than sent with it.
const hasExactly = (v, fields) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every((f) => Object.prototype.hasOwnProperty.call(v, f));
// The shapes the SDK sends for each screened write, and what is forwarded: a fresh object rebuilt from the checked fields alone, in the
// SDK's own field order, so the bytes that leave are exactly the validated shape.
//   role create: { "name", "description", "businessunitid@odata.bind": "/businessunits(<id>)" }
//   privilege replacement or addition: { "Privileges": [{ "Depth", "PrivilegeId" }, ...] }
//   role membership request: { "@odata.id": "<instance>/api/data/v9.2/roles(<id>)" }
const ROLE_CREATE_FIELDS = ['name', 'description', 'businessunitid@odata.bind'];
const exactRoleCreate = (b) => (hasExactly(b, ROLE_CREATE_FIELDS) ? deepFreeze({ name: b.name, description: b.description, 'businessunitid@odata.bind': b['businessunitid@odata.bind'] }) : undefined);
const exactMembership = (b) => (hasExactly(b, ['@odata.id']) ? deepFreeze({ '@odata.id': b['@odata.id'] }) : undefined);
const exactPrivileges = (b) => (vectorOf(b) ? deepFreeze({ Privileges: b.Privileges.map((e) => ({ Depth: e.Depth, PrivilegeId: e.PrivilegeId })) }) : undefined);

const privilegeIdOf = (entry) => bareGuid(String(entry.PrivilegeId).trim());
// The privilege vector a privilege request carries: `{ Privileges: [{ Depth, PrivilegeId }] }` (a privilege replacement or addition), as a map
// of privilege id -> depth; null when it is not exactly that shape or names one privilege twice.
function vectorOf(body) {
  if (!hasExactly(body, ['Privileges']) || !Array.isArray(body.Privileges)) return null;
  const out = new Map();
  for (const p of body.Privileges) {
    if (!hasExactly(p, ['Depth', 'PrivilegeId']) || typeof p.PrivilegeId !== 'string' || typeof p.Depth !== 'string') return null;
    const id = privilegeIdOf(p);
    if (out.has(id)) return null;
    out.set(id, p.Depth);
  }
  return out;
}
const sameVector = (a, b) => !!a && !!b && a.size === b.size && [...a].every(([id, depth]) => b.get(id) === depth);

// What a call's members compile to, by the SDK's own rules, over each table's privileges.
const compileOne = (table, accesses, privileges) => compileRolePrivileges(accesses.map(([access, scope]) => ({ entity: table, access: [access], scope })), new Map([[table, privileges]]));
const sameContribution = (compiled, contribution) => compiled.size === contribution.length && contribution.every(([id, depth]) => compiled.has(id) && compiled.get(id).depth === depth);
// The vector the SDK compiles a call's members to over `privilegesOf` each table, or null when it does not compile.
const compiledOver = (members, privilegesOf) => {
  const requests = members.flatMap((m) => m.accesses.map(([access, scope]) => ({ entity: m.table, access: [access], scope })));
  try { return new Map([...compileRolePrivileges(requests, new Map(members.map((m) => [m.table, privilegesOf(m.table)])))].map(([id, v]) => [id, v.depth])); } catch { return null; }
};

module.exports = { GUID, GUID_RE, lower, snapshotBody, snapshotOptions, WRITE_VERBS, apiPathOf, acknowledgedRoleId, apiRootOf, readOver, ROOT_BUSINESS_UNIT_READ, CALLER_READ, preparationReads, exactRoleCreate, exactMembership, exactPrivileges, privilegeIdOf, vectorOf, sameVector, compileOne, sameContribution, compiledOver };
