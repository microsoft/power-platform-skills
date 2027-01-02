'use strict';
// What a role holds now, and how each grant a spec declares stands against it: the part of grant admission (grant-admission.js) that
// decides which grants are new. Access a role already holds, at the same depth or deeper, is not a new grant, so it needs no approval
// and is not sent. The live plan (grant-plan.js) marks such grants from the same answer, and the write boundary
// (writer/grant-boundary.js) reads the role again with the same reader immediately before it sends.
//
// Only a role read whole counts as holding anything, and only the role this build resolved, by its id: a role of the same name in
// another business unit is another role.
const { declaredGrants } = require('../features/security/grant-approval.js');
const { bareGuid, compileRolePrivileges, depthFromMask, privilegesBeyond, samePrivileges, SERVICE_ROLE_PRIVILEGES } = require('../features/security/role-privileges.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { listIsWhole } = lazyFunctions(() => require('./privilege-map.js')); // loaded only when a role is read

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();
const odataLit = (value) => require('../contract/odata.js').odataLit(value);
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
const query = (pairs) => `?${pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
// The privilege the build adds to every persona role on its own (engine/features/app/persona-role-spec.js), unless it opts out.
const APP_READ = Object.freeze({ entity: 'appmodule', access: ['read'], scope: 'organization' });

// The id of the existing role a declared grant is on, as it was resolved: a persona's reusable role, or a `roleGrants` target. Undefined
// for a role the build would create, and for one that was not resolved (which the decision refuses).
function roleIdOfGrant(g, facts) {
  const f = g.source === 'persona' ? facts.personas.find((x) => lower(x.name) === lower(g.target.name)) : facts.roleGrants.find((x) => x.index === g.index);
  return f && (f.state === 'reuse' || f.state === 'resolved') ? f.roleId : undefined;
}

/** Where a role is, in words. A name alone does not tell two roles apart: each business unit can have one of that name. */
const buPhrase = (bu, root) => (bu === undefined || bu === root ? 'in the root business unit' : `in business unit ${bu}`);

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
  const asked = [['$select', 'roleid,privilegeid,privilegedepthmask'], ['$filter', `roleid eq ${odataGuid(lower(roleId))}`]];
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
      const id = row ? bareGuid(row.privilegeid) : '';
      if (!GUID_RE.test(id) || bareGuid(row.roleid) !== lower(roleId) || held.has(id)) return null;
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

// A collection read is complete only when it answered a rows collection and nothing in the answer says there are more rows
// (privilege-map.js listIsWhole): `@odata.nextLink`, but also `@Microsoft.Dynamics.CRM.morerecords: true` with no link at all.
const rowsOf = (answer) => (answer && answer.status === 200 && answer.data && Array.isArray(answer.data.value) && listIsWhole(answer.data, 'value', answer.data.value.length) ? answer.data.value : null);

// What role-privileges.js classifyPersonaRow judges of a role.
const PERSONA_ROW = 'roleid,description,ismanaged,_createdby_value,_modifiedby_value';
// The roles of one persona's name in its business unit, or null when they could not be read completely; and what such rows say, as text.
const readPersonaRoles = async (read, name, bu) => rowsOf(await read(`roles${query([['$select', PERSONA_ROW], ['$filter', `name eq '${odataLit(name)}' and _businessunitid_value eq ${odataGuid(bu)}`]])}`));
const personaRowsSay = (rows) => JSON.stringify(rows && rows.map((r) => r && PERSONA_ROW.split(',').map((f) => r[f])));
// The same-name roles of several personas in one read, by persona name; a persona it holds nothing for is asked for alone.
// The service compares names by its own rules (case, accents and trailing spaces do not count), so a row belongs to a persona only when its
// name and business unit are exactly the ones asked for: any other row leaves its group to the single reads. A name outside printable
// ASCII is never asked for together: a row could then be one persona's exactly and another's by those rules, unseen here.
// A row without one of the fields it is judged by (PERSONA_ROW) shows less than the service holds, so it too leaves its group to the
// single reads: judged as it stands, it would refuse a role the persona may well own. `description` is null on a role that has none.
// A list that leaves a role out looks like one for a role that is not there, and is taken so only while nothing but tables this run makes
// is granted to it (grant-admission.js). The SDK reads each persona's roles again, right before it creates or changes one.
async function readSameNameRoles(read, wanted) {
  const shared = new Map();
  if (new Set(wanted.map((w) => lower(w.name))).size !== wanted.length || !wanted.every((w) => /^[\x20-\x7e]+$/.test(w.name))) return shared;
  for (let at = 0; at + 1 < wanted.length; at += 20) {
    const group = wanted.slice(at, at + 20);
    let rows;
    try { rows = rowsOf(await read(`roles${query([['$select', `name,_businessunitid_value,${PERSONA_ROW}`], ['$filter', group.map((w) => `(name eq '${odataLit(w.name)}' and _businessunitid_value eq ${odataGuid(w.bu)})`).join(' or ')]])}`)); } catch { continue; } // no answer settles nothing: each is asked for alone
    const ownerOf = (r) => group.find((w) => r && r.name === w.name && typeof r._businessunitid_value === 'string' && lower(r._businessunitid_value) === w.bu);
    const isId = (v) => typeof v === 'string' && GUID_RE.test(v);
    const isWhole = (r) => isId(r.roleid) && (r.description === null || typeof r.description === 'string') && typeof r.ismanaged === 'boolean' && isId(r._createdby_value) && isId(r._modifiedby_value);
    if (rows && rows.every((r) => ownerOf(r) && isWhole(r)) && new Set(rows.map((r) => lower(r.roleid))).size === rows.length) for (const w of group) shared.set(w.name, rows.filter((r) => ownerOf(r) === w));
  }
  return shared;
}

// A business unit named by id: 'confirmed' (a 200 with that same id), 'missing' (a 404), or 'unknown' (any other answer), e.g.:
//   GET businessunits(<id>)?$select=businessunitid  ->  { "businessunitid": "<id>" }
async function businessUnitState(read, id) {
  const answer = await read(`businessunits(${id})${query([['$select', 'businessunitid']])}`);
  if (answer && answer.status === 404) return 'missing';
  const row = answer && answer.status === 200 ? answer.data : null;
  return row && typeof row.businessunitid === 'string' && lower(row.businessunitid) === id ? 'confirmed' : 'unknown';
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

// What the service puts into every role by itself, at organization depth, and leaves there when a replacement does not name it. Measured on
// a live environment: right after a role's create it held these four and five plug-in privileges; after every ReplacePrivilegesRole the
// five were gone, as was any other privilege that was not named, and these four were still there. A role that holds them beside what its
// persona declares is therefore what replacing it would leave. They say nothing about an approval: that is decided without them.
/**
 * Whether a role that holds `live` holds exactly `wanted`, any of `added` (role-privileges.js samePrivileges), and nothing else but what
 * the service keeps there. A role's rows carry ids only, and an id is told by its name, so the names are read: only when nothing but
 * those extras differs, they are no more than there can be, and each is at organization depth. An answer that does not name every one
 * asked for settles nothing. `known` keeps what was answered of each id (true: the service keeps it), so one build asks once of each. No
 * answer is not kept there but in `missed`, which is one role's (`named` takes the names, for what is said of a role): that role is not asked about again, and the next one may ask once more:
 *   GET privileges?$select=privilegeid,name&$filter=privilegeid eq <id> or ...  ->  { "value": [ { "privilegeid": "<id>", "name": "prvReadSharePointData" }, ... ] }
 */
async function holdsExactly(read, wanted, live, added = new Map(), known = new Map(), missed = new Set(), named = new Map()) {
  if (samePrivileges(wanted, live, added)) return true;
  const extras = live ? [...live].filter(([id]) => !wanted.has(id) && !added.has(id)) : [];
  const ids = new Set(extras.map(([id]) => id));
  if (!extras.length || extras.length > SERVICE_ROLE_PRIVILEGES.length || extras.some(([, depth]) => depth !== 'Global') || !samePrivileges(wanted, live, added, ids)) return false;
  const unnamed = [...ids].filter((id) => !known.has(id));
  if (!unnamed.length || [...ids].some((id) => known.get(id) === false)) return [...ids].every((id) => known.get(id));
  if (unnamed.some((id) => missed.has(id))) return false;
  for (const id of unnamed) missed.add(id);
  let rows;
  try { rows = rowsOf(await read(`privileges${query([['$select', 'privilegeid,name'], ['$filter', unnamed.map((id) => `privilegeid eq ${odataGuid(id)}`).join(' or ')]])}`)); } catch { return false; }
  const names = new Map((rows || []).map((r) => [bareGuid(r && r.privilegeid), r && r.name]));
  if (!rows || rows.length !== unnamed.length || new Set(names.values()).size !== unnamed.length || !unnamed.every((id) => typeof names.get(id) === 'string' && names.get(id))) return false;
  for (const id of unnamed) { known.set(id, SERVICE_ROLE_PRIVILEGES.includes(names.get(id))); named.set(id, names.get(id)); }
  return [...ids].every((id) => known.get(id));
}

/**
 * How each declared grant stands against what the roles hold now (pure): `held`, the keys of the grants whose every privilege the live
 * role holds at the same depth or deeper. A role that was not read completely holds none.
 */
function grantStanding(spec, facts, grants = declaredGrants(spec)) {
  const held = new Set();
  for (const g of grants) {
    const live = facts.rolePrivileges.get(roleIdOfGrant(g, facts));
    const wanted = live ? compiledPrivileges([g], facts) : null;
    if (wanted && !privilegesBeyond(wanted, live).size) held.add(g.key);
  }
  return { held };
}

/** The names (lower case) of the personas whose role holds exactly the persona's complete set, so replacing it would change nothing. */
async function wholePersonas(spec, facts, read, grants = declaredGrants(spec)) {
  const whole = new Set();
  const known = new Map();
  for (const p of namedPersonas(spec)) {
    const name = lower(p.persona);
    const mine = grants.filter((g) => g.source === 'persona' && lower(g.target.name) === name);
    const live = mine.length ? facts.rolePrivileges.get(roleIdOfGrant(mine[0], facts)) : null;
    const wanted = live ? compiledPrivileges([...mine, ...(givesAppRead(p) ? [APP_READ_GRANT] : [])], facts) : null;
    if (wanted && await holdsExactly(read, wanted, live, undefined, known)) whole.add(name);
  }
  return whole;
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

module.exports = { buPhrase, APP_READ, query, rowsOf, readPersonaRoles, readSameNameRoles, personaRowsSay, businessUnitState, roleIdOfGrant, readRolePrivileges, holdsExactly, grantStanding, wholePersonas, grantsNothingNew };
