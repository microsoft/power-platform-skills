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
 * be read completely: a refusal, a row of another role or without a privilege id, one privilege listed twice, a page that does not
 * follow, or a page whose own counts disagree with the rows all the pages gave. Null is "unknown", never "holds nothing". One page, e.g.:
 *   { "@odata.count": 5120, "value": [ { "roleid": "<guid>", "privilegeid": "<guid>", "privilegedepthmask": 8, "roleprivilegeid": "<guid>" }, ... ],
 *     "@odata.nextLink": "https://contoso.crm.dynamics.com/api/data/v9.0/roleprivilegescollection?$select=...&$filter=...&$skiptoken=..." }
 * A system role holds more rows than one page. A link is taken only when it asks this same question of the same collection, and only its
 * `$skiptoken` is used: the next request is this function's own query with that token, so no link can move the read to another role.
 * The column is a bitmask of 1, 2, 4 and 8, so a whole number from 1 to 15; anything else is kept as '', which is held by no comparison
 * and equals nothing, so it affects only the privilege it is on.
 * https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/roleprivileges
 */
async function readRolePrivileges(read, roleId) {
  const held = new Map();
  const asked = [['$select', 'roleid,privilegeid,privilegedepthmask'], ['$filter', `roleid eq ${lower(roleId)}`]];
  const first = `roleprivilegescollection${query(asked)}`;
  const tokens = new Set(['']);
  const pages = [];
  let rows = 0;
  for (let token = ''; token !== undefined;) {
    if (pages.length >= MAX_ROLE_PRIVILEGE_PAGES) return null;
    let answer;
    try { answer = await read(token ? `${first}&$skiptoken=${token}` : first); } catch { return null; } // no answer is no evidence: the grants on this role then need their keys
    const data = answer && answer.status === 200 ? answer.data : null;
    if (!data || typeof data !== 'object' || !Array.isArray(data.value)) return null;
    for (const row of data.value) {
      const id = row ? bareId(row.privilegeid) : '';
      if (!GUID_RE.test(id) || bareId(row.roleid) !== lower(roleId) || held.has(id)) return null;
      const mask = row.privilegedepthmask;
      held.set(id, Number.isInteger(mask) && mask >= 1 && mask <= 15 ? depthFromMask(mask) : '');
    }
    rows += data.value.length;
    const { '@odata.nextLink': next, ...page } = data;
    token = next === undefined ? undefined : skipTokenOf(next, asked);
    if (token === null || tokens.has(token)) return null;
    tokens.add(token);
    // A page that leads to another says so: `morerecords: true` belongs to it, and anything else, under any spelling of the term,
    // contradicts its link. Checked before the flag is settled for listIsWhole below, so no spelling hides what another one says.
    if (token !== undefined) {
      for (const key of Object.keys(page).filter((k) => MORE_RECORDS.test(k))) {
        if (page[key] !== true) return null;
        page[key] = false;
      }
    }
    pages.push(page);
  }
  // Every page's counts are of the whole answer, so each is held to the rows of all of them.
  return pages.every((page) => listIsWhole(page, 'value', rows)) ? held : null;
}
const bareId = (v) => (typeof v === 'string' ? lower(v).replace(/[{}]/g, '') : '');
// The spellings listIsWhole reads as this term: `@term`, `value@term` and the bare term, in any case.
const MORE_RECORDS = /^(?:(?:value)?@)?microsoft\.dynamics\.crm\.morerecords$/i;
// The `$skiptoken` of a link, as it is written there, or null when the link is not a further page of the query `asked`: another
// collection, an option left out, changed, repeated or added.
function skipTokenOf(link, asked) {
  const m = /\/api\/data\/v\d+(?:\.\d+)?\/roleprivilegescollection\?([^#]+)$/i.exec(String(link));
  const options = m ? m[1].split('&').map((o) => [o.slice(0, o.indexOf('=')), o.slice(o.indexOf('=') + 1)]) : [];
  try {
    const plain = new Map(options.map((o) => o.map((s) => decodeURIComponent(s.replace(/\+/g, ' ')))));
    if (options.length !== asked.length + 1 || plain.size !== options.length || !asked.every(([k, v]) => plain.get(k) === v)) return null;
    return (options.find(([k]) => decodeURIComponent(k) === '$skiptoken') || [])[1] || null;
  } catch { return null; }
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
