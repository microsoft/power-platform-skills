'use strict';
// A build that would take rights out of a role that is not its app's (role-owner.js) stops before its first write. A persona's role is found by its name, and building it replaces its whole set of rights: under a name that another
// app's role has, the people of that app would lose what they have. Another name for the persona is the way out; `--authorize replace:role:<role>@<business unit>/<role id>` is the other one, for the one role it names:
//   replace:role:clerk@root/00000000-0000-4000-8000-000000000001
// Approved, the role has what this app's persona gets, so the next build takes nothing away and asks nothing. Where another app uses the role too, taking more away asks again.
//
// It costs a build nothing where no right would go: what the role holds is read for its grants already. Nine privileges come with every new role, from the service, and four of them stay whatever a replacement names: nobody gave them, so nobody
// loses them. To tell them, their names are read, once a build, and handed to the last check before the write (writer/grant-boundary.js), which would have read them. Only what is left after that is asked about, and then
// first whose the role is.
//
// A build that goes on and takes rights out of a role that was there says so in one line before it writes anything: the role, the rights, and whether anybody holds it. Who the role belongs to cannot always be known (two apps in one
// solution, the first without app access), what goes can. So also for this app's own role, and for an approved one. It costs the two looks at who holds it, and only where something goes.
const { declaredGrants, describeAccesses, replaceKey, personaTarget } = require('../features/security/grant-approval.js');
const { bareGuid, compileRolePrivileges, privilegesBeyond, SERVICE_ROLE_PRIVILEGES, NEW_ROLE_PRIVILEGES } = require('../features/security/role-privileges.js');
const { APP_READ, query, rowsOf, readRolePrivileges } = require('./grant-standing.js');
const { roleOwner, roleHolders } = require('./role-owner.js');
const { bpfUniqueName, BPF_ROLE_ACCESS } = require('../contract/app-spec.js');
const { odataGuid } = require('../contract/odata-guid.js');

const lower = (v) => String(v).trim().toLowerCase();
const personasOf = (spec) => (Array.isArray(spec && spec.personas) ? spec.personas : []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim());

const SCOPE_WORDS = Object.freeze({ Basic: 'user', Local: 'business unit', Deep: 'business unit and below', Global: 'organization' });
const ACCESS_WORDS = Object.freeze({ Read: 'read', Create: 'create', Write: 'write', Delete: 'delete', Append: 'append', AppendTo: 'append to', Assign: 'assign', Share: 'share' });
const IDS_TO_A_READ = 50, MAX_NAMED = 12;
const OF_EVERY_ROLE = new Set([...SERVICE_ROLE_PRIVILEGES, ...NEW_ROLE_PRIVILEGES]);
// The names of those of `ids` that `names` (id -> name) does not hold yet are read into it; one that did not read back stays out, and is not asked for again of the same role (`asked`).
//   GET privileges?$select=privilegeid,name&$filter=privilegeid eq <id> or ...  ->  { "value": [ { "privilegeid": "<id>", "name": "prvReadSharePointData" }, ... ] }
async function readNames(read, ids, names, asked) {
  const unnamed = ids.filter((id) => !names.has(id) && !asked.has(id));
  for (const id of unnamed) asked.add(id);
  for (let at = 0; at < unnamed.length; at += IDS_TO_A_READ) {
    let rows = null;
    try { rows = rowsOf(await read(`privileges${query([['$select', 'privilegeid,name'], ['$filter', unnamed.slice(at, at + IDS_TO_A_READ).map((id) => `privilegeid eq ${odataGuid(id)}`).join(' or ')]])}`)); } catch { /* not read */ }
    for (const row of rows || []) if (row && typeof row.name === 'string' && row.name) names.set(bareGuid(row.privilegeid), row.name);
  }
}
// Whether `gone` holds only what the service gives every role. More than that many, or one at another depth, needs no name.
async function onlyOfEveryRole(read, gone, names, asked) {
  if (gone.size > OF_EVERY_ROLE.size || [...gone.values()].some((depth) => depth !== 'Global')) return false;
  await readNames(read, [...gone.keys()], names, asked);
  return [...gone.keys()].every((id) => OF_EVERY_ROLE.has(names.get(id)));
}
// `all` without the access a process flow of this App Spec gives the persona: it is on the flow's own table, which no grant names, and the replacement carries it (writer/grant-boundary.js). A right is told by its name, such as
// prvCreatenew_tickethandling, and a flow's table is named after the flow (contract/app-spec.js bpfUniqueName). One that was made under another name keeps that one, so where something is left it is asked for:
//   GET workflows?$select=uniquename&$filter=category eq 4 and ... and name eq 'Ticket Handling' and primaryentity eq 'contoso_ticket'  ->  { "value": [ { "uniquename": "new_handling" } ] }
async function withoutFlows(read, all, names, asked, flows) {
  if (!all.size || !flows.length) return all;
  await readNames(read, [...all.keys()], names, asked);
  const left = (tables) => new Map([...all].filter(([id, depth]) => depth !== 'Global' || !tables.some((table) => BPF_ROLE_ACCESS.some((access) => lower(names.get(id) || '') === `prv${access}${table}`))));
  const gone = left(flows.map((f) => bpfUniqueName(f.name)));
  if (![...gone].some(([id, depth]) => depth === 'Global' && !OF_EVERY_ROLE.has(names.get(id)))) return gone;
  const found = [];
  for (const f of flows) {
    try { found.push(...(rowsOf(await read(`workflows${query([['$select', 'uniquename'], ['$filter', require('../features/process-flows/bpf-def.js').bpfFilter(f.name, f.entity)], ['$top', '2']])}`)) || [])); } catch { /* then it is taken for one of that name */ }
  }
  return left([...flows.map((f) => bpfUniqueName(f.name)), ...found.map((row) => lower(row.uniquename || ''))].filter(Boolean));
}
const flowsOf = (spec, p) => (spec.businessProcessFlows || []).filter((f) => ((f && f.securityRoles && f.securityRoles.personas) || []).some((name) => lower(name) === lower(p.persona)));
// Who loses them: 'At least one person and at least one team hold it.'
function heldWords({ people, teams }) {
  if (people === null && teams === null) return 'Who holds it could not be read.';
  if (!people && !teams) return people === false && teams === false ? 'Nobody your account can see holds it.' : `Whether ${people === null ? 'people' : 'teams'} hold it could not be read.`;
  return people && teams ? 'At least one person and at least one team hold it.' : `At least one ${people ? 'person' : 'team'} holds it.`;
}

// The rights in `gone` (id -> depth) in words, 'read, write on contoso_log (organization)', or 'read on contoso_log from organization to user' for one the persona keeps for fewer rows (`to`: id -> that depth). A privilege's name is prv<Access><table>, such as prvAppendTocontoso_log; any other one is said by its name.
async function rightsWords(read, { gone, to }, names, asked) {
  await readNames(read, [...gone.keys()], names, asked);
  const places = new Map();
  let unread = 0;
  for (const [id, depth] of gone) {
    const name = names.get(id);
    if (OF_EVERY_ROLE.has(name)) continue;
    if (!name) { unread += 1; continue; }
    const [, access, table] = /^prv(Read|Create|Write|Delete|AppendTo|Append|Assign|Share)(.+)$/.exec(name) || [];
    const from = SCOPE_WORDS[depth] || 'a depth that could not be read';
    const place = `${table ? `on ${table.toLowerCase()} ` : ''}${to.has(id) ? `from ${from} to ${SCOPE_WORDS[to.get(id)]}` : `(${from})`}`;
    places.set(place, [...(places.get(place) || []), table ? ACCESS_WORDS[access] : name]);
  }
  const said = [...places].map(([place, what]) => `${what.join(', ')} ${place}`);
  return [...said.slice(0, MAX_NAMED), ...(said.length > MAX_NAMED ? [`rights on ${said.length - MAX_NAMED} more tables`] : []), ...(unread ? [`${unread} whose names could not be read`] : [])].join('; ');
}

// What a replacement would take from a role that holds `live`: `all`, id -> depth, of each right the persona does not get, or gets for fewer rows, and `to`, id -> the depth of those it keeps.
function takenBy(p, spec, facts, live) {
  const present = (table) => (facts.tables.get(table) || {}).presence === 'present';
  const grants = declaredGrants(spec).filter((g) => g.source === 'persona' && lower(g.target.name) === lower(p.persona) && present(g.table)); // nobody holds a right on a table that is not there
  const requests = grants.flatMap((g) => [...g.accesses].map(([access, scope]) => ({ entity: g.table, access: [access], scope })));
  if (p.appAccess !== false && present(APP_READ.entity)) requests.push({ ...APP_READ, access: APP_READ.access.slice() });
  let wanted;
  try { wanted = compileRolePrivileges(requests, new Map([...facts.tables].filter(([, f]) => f.privileges).map(([table, f]) => [table, f.privileges]))); } catch { return { all: new Map(), to: new Map() }; } // the decision refuses such grants
  const kept = new Map([...wanted].map(([id, v]) => [id, v.depth])), gone = privilegesBeyond(live, kept);
  return { all: new Map([...live].filter(([id]) => gone.has(id))), to: new Map([...kept].filter(([id]) => gone.has(id))) };
}

// Whether `unit` is the root business unit: admission read which one is for a persona that names no unit, and otherwise it is read here.
async function isRoot(read, unit, rootBu) {
  if (rootBu !== undefined) return unit === rootBu;
  try {
    const rows = rowsOf(await read(`businessunits${query([['$select', 'businessunitid'], ['$filter', '_parentbusinessunitid_value eq null'], ['$top', '1']])}`));
    return Boolean(rows && rows[0]) && lower(rows[0].businessunitid) === unit;
  } catch { return false; }
}

/**
 * Each persona's role this build would take rights out of though it is not this app's alone: `{ key, text, only }`, the approval, what is said, and what the approval means. `facts.serviceKept` is then what was read of the
 * privileges the service keeps, `facts.takes` the lines that say what goes on with this build, and a persona's fact has `mayGo`: what the role was found to lose, which is what the last check before the write lets go (lossProblem); undefined where what it holds could not be read.
 * @param {object} facts grant-admission.js readGrantFacts' answer
 * @param {Set<string>} approved the keys the maker gave
 */
async function takeovers(spec, facts, read, approved = new Set()) {
  const found = [], takes = [], names = new Map();
  for (const p of personasOf(spec)) {
    const fact = facts.personas.find((f) => lower(f.name) === lower(p.persona));
    if (!fact || fact.state !== 'reuse') continue;
    if (!facts.rolePrivileges.has(fact.roleId)) facts.rolePrivileges.set(fact.roleId, await readRolePrivileges(read, fact.roleId)); // all its grants are on tables that are not there yet
    const live = facts.rolePrivileges.get(fact.roleId);
    const asked = new Set();
    const { all, to } = live ? takenBy(p, spec, facts, live) : {};
    if (all) fact.mayGo = [...all];
    const gone = all && await withoutFlows(read, all, names, asked, flowsOf(spec, p));
    if (gone && (!gone.size || await onlyOfEveryRole(read, gone, names, asked))) continue;
    const key = replaceKey(personaTarget(p), fact.roleId);
    const owner = approved.has(key) ? { ours: true } : await roleOwner(read, fact.roleId, spec, () => isRoot(read, fact.businessUnitId, facts.rootBu));
    const where = fact.businessUnitId === facts.rootBu ? 'in the root business unit' : `in business unit ${fact.businessUnitId}`;
    if (owner.ours) {
      const rights = gone && await rightsWords(read, { gone, to }, names, asked);
      if (gone && !rights) continue; // what every role has, at another depth
      takes.push(`Persona role '${p.persona.trim()}' ${where} was there before this run, and ${gone ? `this build ${[...gone.keys()].some((id) => names.has(id) && !OF_EVERY_ROLE.has(names.get(id))) ? 'takes' : 'may take'} rights from it: ${rights}` : 'what it holds now could not be read, so which rights this build takes from it is not known'}. ${heldWords(owner.holders || await roleHolders(read, fact.roleId))}`);
      continue;
    }
    const users = `the app${owner.apps.length > 1 ? 's' : ''} ${owner.apps.join(', ')}`;
    const held = [...(owner.apps.length ? [`it is used by ${users}`] : []), ...(owner.solutions.length ? [`${owner.apps.length ? '' : 'it '}is in the solution${owner.solutions.length > 1 ? 's' : ''} ${owner.solutions.join(', ')}`] : [])].join(' and ');
    const whose = owner.shared ? `and it is not this app's alone: ${users} use${owner.apps.length > 1 ? '' : 's'} it too`
      : owner.ours === null ? 'and whether it is this app\'s could not be read' : held ? `and it is not this app's: ${held}` : `and nothing here shows that it is this app's: no app uses it, ${owner.holders ? `it is in no solution, and ${owner.holders.people ? 'at least one person' : 'at least one team'} holds it` : 'and it is in no solution'}`;
    const lost = gone ? `whoever holds it would lose: ${await rightsWords(read, { gone, to }, names, asked)}` : 'what it holds now could not be read, so what would be lost is not known';
    found.push({ key, only: owner.shared ? 'Only if those rights may go' : 'Only if this role is to become this app\'s',
      text: `Persona role '${p.persona.trim()}' ${where} is there already, ${whose}. This build would replace its rights, and ${lost}. ${owner.ours === null ? 'Run the same command again once it can be read. Or give' : 'Give'} this persona another name in the App Spec: it then gets a role of its own.` });
  }
  facts.takes = takes;
  facts.serviceKept = new Map([...names].map(([id, name]) => [id, SERVICE_ROLE_PRIVILEGES.includes(name)]));
  return found;
}

/**
 * The decision over `facts` (grant-admission.js decideGrantAdmission, `decide`), with these stops ahead of the approvals it would ask for, and every key the same command needs beside them: `missing`, the grants it found none
 * for. A refusal no approval helps, which starts with `headline`, comes before them. What is read here is in `facts` before it decides, for the verdict to carry.
 */
async function decideWithRoles(spec, facts, read, given, { decide, refuse, headline }) {
  const found = await takeovers(spec, facts, read, given.approved);
  const decided = decide(spec, facts, given);
  if (!found.length || (decided.refusal && decided.refusal.lines[0] === headline)) return decided;
  const missing = decided.missing || [];
  const keys = [...found, ...missing].map(({ key }) => `--authorize ${key}`);
  const lines = found.map(({ key, text, only }) => `${text} ${only}, ${keys.length > 1 ? 'approve it' : 'run the same command again'} with: --authorize ${key}`);
  if (keys.length > 1) lines.push(`${missing.length ? `The same command needs an approval for these grants too: ${missing.map((g) => `${g.label}: ${describeAccesses(g)}`).join('; ')}. ` : ''}With another name for a persona, its keys are others: the next run prints them. If every name stays, run it again with all of these: ${keys.join(' ')}`);
  return { refusal: refuse(lines) };
}

/**
 * Why the replacement `send` is not sent to a role that holds `live` now, or undefined: it would take more out of it than `mayGo`, what the role was found to lose when that was decided. `kept`: id -> true of what the service
 * keeps anyway. The next run decides over what the role holds then.
 */
function lossProblem(mayGo, live, send, kept) {
  if (!live) return 'what this role holds now could not be read completely, so what it would lose is not known. Run the same command again';
  const allowed = new Map(mayGo), gone = privilegesBeyond(live, new Map(((send && send.Privileges) || []).map((e) => [bareGuid(String(e.PrivilegeId)), e.Depth])));
  const more = new Map([...live].filter(([id, depth]) => gone.has(id) && kept.get(id) !== true && allowed.get(id) !== depth));
  return privilegesBeyond(more, allowed).size ? 'this role holds more now than when this build checked it, and the build would take that away. Run the same command again' : undefined;
}

module.exports = { decideWithRoles, lossProblem };
