'use strict';
// What a role holds now, and how each grant a spec declares stands against it: the part of grant admission (grant-admission.js) that
// decides which grants are new. Access a role already holds, at the same depth or deeper, is not a new grant, so it needs no approval
// and is not sent. The live plan (grant-plan.js) marks such grants from the same answer, and the write boundary
// (writer/grant-boundary.js) reads the role again with the same reader immediately before it sends.
//
// Only a role read whole counts as holding anything, and only the role this build resolved, by its id: a role of the same name in
// another business unit is another role.
const { declaredGrants } = require('../features/security/grant-approval.js');
const { compileRolePrivileges, depthFromMask, privilegesBeyond, samePrivileges } = require('../features/security/role-privileges.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { listIsWhole } = lazyFunctions(() => require('./privilege-map.js')); // loaded only when a role is read

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();
const query = (pairs) => `?${pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
// The privilege the build adds to every persona role on its own (engine/features/app/persona-role-spec.js), unless it opts out.
const APP_READ = Object.freeze({ entity: 'appmodule', access: ['read'], scope: 'organization' });

// The id of the existing role a declared grant is on, as it was resolved: a persona's reusable role, or a `roleGrants` target. Undefined
// for a role the build would create, and for one that was not resolved (which the decision refuses).
function roleIdOfGrant(g, facts) {
  const f = g.source === 'persona' ? facts.personas.find((x) => lower(x.name) === lower(g.target.name)) : facts.roleGrants.find((x) => x.index === g.index);
  return f && (f.state === 'reuse' || f.state === 'resolved') ? f.roleId : undefined;
}

// More pages of one role's privileges than any role has (the platform defines some thousands of privileges; a page holds 5000 rows).
const MAX_ROLE_PRIVILEGE_PAGES = 20;
/**
 * What a role holds now, over `read` (a GET of a Web API path): Map<privilege id (lower case), depth name>, or null when that could not
 * be read completely - a refusal, an answer that is no whole list, a row without a privilege id, one privilege at two depths, a page that
 * does not follow. Null is "unknown", never "holds nothing". The rows and a page's link, e.g.:
 *   { "value": [ { "privilegeid": "<guid>", "privilegedepthmask": 8, "roleprivilegeid": "<guid>" }, ... ],
 *     "@odata.nextLink": "https://contoso.crm.dynamics.com/api/data/v9.0/roleprivilegescollection?$select=...&$skiptoken=..." }
 * A system role holds more rows than one page, so the link is followed, by its path under this environment's own Web API root. A depth
 * mask that does not decode is kept as '' (depthFromMask), which is held by no comparison and equals nothing, so it affects only the
 * privilege it is on.
 * https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/roleprivileges
 */
async function readRolePrivileges(read, roleId) {
  const held = new Map();
  const seen = new Set();
  let apiPath = `roleprivilegescollection${query([['$select', 'privilegeid,privilegedepthmask'], ['$filter', `roleid eq ${roleId}`]])}`;
  while (apiPath !== undefined) {
    if (seen.has(apiPath) || seen.size >= MAX_ROLE_PRIVILEGE_PAGES) return null;
    seen.add(apiPath);
    let answer;
    try { answer = await read(apiPath); } catch { return null; } // no answer is no evidence: the grants on this role then need their keys
    const data = answer && answer.status === 200 ? answer.data : null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.value)) return null;
    for (const row of data.value) {
      const id = row && typeof row.privilegeid === 'string' ? lower(row.privilegeid).replace(/[{}]/g, '') : '';
      if (!GUID_RE.test(id)) return null;
      const depth = depthFromMask(row.privilegedepthmask);
      if (held.has(id) && held.get(id) !== depth) return null;
      held.set(id, depth);
    }
    const next = data['@odata.nextLink'];
    if (next === undefined) {
      if (!listIsWhole(data, 'value', data.value.length)) return null;
      apiPath = undefined;
    } else {
      const m = /\/api\/data\/v\d+(?:\.\d+)?\/(roleprivilegescollection\?.+)$/i.exec(String(next));
      if (!m) return null;
      apiPath = m[1];
    }
  }
  return held;
}

// The privileges a list of (table, accesses) compiles to on the definitions read, or null when it does not compile (a table that was not
// read, an access it does not have): what the SDK would refuse is not something a role can be said to hold.
function compiledPrivileges(list, facts) {
  const requests = list.flatMap(({ table, accesses }) => [...accesses].map(([access, scope]) => ({ entity: table, access: [access], scope })));
  const metadata = new Map(list.map(({ table }) => [table, (facts.tables.get(table) || {}).privileges]));
  try { return compileRolePrivileges(requests, metadata); } catch { return null; }
}
const APP_READ_GRANT = Object.freeze({ table: APP_READ.entity, accesses: new Map([[APP_READ.access[0], APP_READ.scope]]) });
const givesAppRead = (p) => p.appAccess !== false;
const namedPersonas = (spec) => (spec.personas || []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim());

/**
 * How each declared grant stands against what the roles hold now (pure): `held`, the keys of the grants whose every privilege the live
 * role holds at the same depth or deeper; `whole`, the names (lower case) of the personas whose role holds exactly the persona's
 * complete set, so replacing it would change nothing. A role that was not read completely is in neither.
 */
function grantStanding(spec, facts, grants = declaredGrants(spec)) {
  const held = new Set();
  const whole = new Set();
  for (const g of grants) {
    const live = facts.rolePrivileges.get(roleIdOfGrant(g, facts));
    const wanted = live ? compiledPrivileges([g], facts) : null;
    if (wanted && !privilegesBeyond(wanted, live).size) held.add(g.key);
  }
  for (const p of namedPersonas(spec)) {
    const name = lower(p.persona);
    const mine = grants.filter((g) => g.source === 'persona' && lower(g.target.name) === name);
    const live = mine.length ? facts.rolePrivileges.get(roleIdOfGrant(mine[0], facts)) : null;
    const wanted = live ? compiledPrivileges([...mine, ...(givesAppRead(p) ? [APP_READ_GRANT] : [])], facts) : null;
    if (wanted && samePrivileges(wanted, live)) whole.add(name);
  }
  return { held, whole };
}

// Whether no grant on a table that is there would give a role anything it does not hold, the app read the build adds included.
function grantsNothingNew(spec, facts, grants) {
  const { held } = grantStanding(spec, facts, grants);
  const isPresent = (table) => (facts.tables.get(table) || {}).presence === 'present';
  if (grants.some((g) => isPresent(g.table) && !held.has(g.key))) return false;
  return namedPersonas(spec).filter(givesAppRead).every((p) => {
    const f = facts.personas.find((x) => lower(x.name) === lower(p.persona));
    const wanted = f && f.roleId ? compiledPrivileges([APP_READ_GRANT], facts) : null;
    return !!wanted && !privilegesBeyond(wanted, facts.rolePrivileges.get(f.roleId)).size;
  });
}

module.exports = { APP_READ, query, roleIdOfGrant, readRolePrivileges, grantStanding, grantsNothingNew };
