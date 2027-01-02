'use strict';
// Who holds a role a build gives more rights to, and the words for it. Giving a role to people does not change its "modified by", so a build that widens a role
// it may change widens the access of everybody who holds it by now. Nothing here stops a build or decides what is written: a count that cannot be read is said as that.
const { odataGuid } = require('../../contract/odata-guid.js');

const query = (pairs) => `?${pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
const SETS = Object.freeze({ people: ['systemusers', 'systemuserid', 'systemuserroles_association'], teams: ['teams', 'teamid', 'teamroles_association'] });
// The platform keeps a copy of a role in every business unit below the role's own, and people there hold the copy. Each copy, and the role itself, names the role it comes from
// (parentrootroleid), and a change of the role's rights reaches them all. So the holders of all of them are counted:
//   GET systemusers?$select=systemuserid&$filter=systemuserroles_association/any(r:r/_parentrootroleid_value eq <role id>)&$count=true     Prefer: odata.maxpagesize=1
//   -> { "@odata.count": 3, "value": [ { "systemuserid": "<guid>" } ], "@odata.nextLink": "..." }
// The count stops at 5000. https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows
const holdersPath = (kind, roleId) => { const [set, id, link] = SETS[kind]; return `${set}${query([['$select', id], ['$filter', `${link}/any(r:r/_parentrootroleid_value eq ${odataGuid(roleId)})`], ['$count', 'true']])}`; };
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Whether `path` is one of these two counts, whole: the page size below goes out with nothing else. */
const isHoldersPath = (path) => { const [id] = GUID.exec(String(path)) || []; return Boolean(id) && Object.keys(SETS).some((kind) => holdersPath(kind, id) === path); };
const COUNT_LIMIT = 5000;
const ONE_ROW = Object.freeze({ Prefer: 'odata.maxpagesize=1' });

// A role in a business unit below may be such a copy itself (one named by its id, or by a name there), and then its holders name the role it comes from, not it. Its own row says which:
//   GET roles(<id>)?$select=roleid,_parentrootroleid_value  ->  { "roleid": "<id>", "_parentrootroleid_value": "<the role it comes from, or its own id>" }
async function rootOf(read, roleId) {
  try {
    const answer = await read(`roles(${odataGuid(roleId)})${query([['$select', 'roleid,_parentrootroleid_value']])}`);
    const root = answer && answer.status === 200 && answer.data && answer.data._parentrootroleid_value;
    return typeof root === 'string' && GUID.test(root) ? root.toLowerCase() : null;
  } catch { return null; }
}

/**
 * `{ people, teams }`: how many hold the role now, each a number or null when it could not be read. Two reads over `read` (a GET of a Web API path), and one before them unless the role is
 * `inRoot`, in the root business unit, where no role is a copy. Of a copy, `{ people: null, teams: null, copyOf }`: the service refuses a change of it ("Inherited roles cannot be modified",
 * HTTP 400, measured live), so nobody gets anything and nobody is counted; what helps is to name `copyOf`, the role it comes from.
 */
async function readHolders(read, roleId, inRoot = false) {
  const root = inRoot ? roleId : await rootOf(read, roleId);
  if (!root) return { people: null, teams: null };
  if (root !== roleId.toLowerCase()) return { people: null, teams: null, copyOf: root };
  const count = async (kind) => {
    try {
      const answer = await read(holdersPath(kind, root), { headers: { ...ONE_ROW } });
      const { '@odata.count': n, value } = (answer && answer.status === 200 && answer.data) || {};
      return Number.isSafeInteger(n) && Array.isArray(value) && n >= value.length ? n : null;
    } catch { return null; }
  };
  return { people: await count('people'), teams: await count('teams') };
}

const some = (n, one, many) => `${n >= COUNT_LIMIT ? `${COUNT_LIMIT} or more` : n} ${n === 1 ? one : many}`;
/** '3 people and 1 team', 'nobody', or null when either could not be read. */
function holdersWords({ people, teams }) {
  if (people === null || teams === null) return null;
  return [people && some(people, 'person', 'people'), teams && some(teams, 'team', 'teams')].filter(Boolean).join(' and ') || 'nobody';
}

const listed = (words, most = 10) => (words.length > most ? `${words.slice(0, most).join(', ')} and ${words.length - most} more` : words.join(', '));

// 'read on contoso_task (user)' and 'write on contoso_task (user)' are said as 'read, write on contoso_task (user)'.
function byTable(given) {
  const tables = new Map();
  for (const one of given) {
    const at = one.indexOf(' on ');
    const where = at < 0 ? one : one.slice(at);
    tables.set(where, [...(tables.get(where) || []), ...(at < 0 ? [] : [one.slice(0, at)])]);
  }
  return [...tables].map(([where, accesses]) => `${accesses.join(', ')}${where}`).join('; ');
}

// Of a role that is a copy of another: no approval helps.
const copyLine = (label, copyOf) => `${label[0].toUpperCase()}${label.slice(1)} is a copy of a role in a business unit above. Dataverse does not let a copy be changed, so this grant fails, approved or not. Name the role it comes from in the App Spec instead: roleId ${copyOf}.`;
// Said once beside the counts: the service answers an account that may not read every role or person with the rest, and no sign that there are more.
const AS_SEEN = 'The numbers are of the people and teams your account can see.';

/** The approval's line for one role that is there already. */
function approvalLine(label, holders) {
  if (holders.copyOf) return copyLine(label, holders.copyOf);
  const who = holdersWords(holders);
  if (who === 'nobody') return `${label} is there already. Nobody holds it now.`;
  return who ? `${label} is there already, and ${who} hold${/^1 \S+$/.test(who) ? 's' : ''} it: this gives them the access too${holders.teams ? ', and everyone in such a team' : ''}.`
    : `${label} is there already. How many people and teams hold it could not be read. Whoever does gets the access too.`;
}

/** The build's line right before it gives a role that was there more rights, or null when nobody holds it. `given`: what, in words; null when what it held before could not be read. */
function givenLine(label, given, holders) {
  if (holders.copyOf) return copyLine(label, holders.copyOf);
  const who = holdersWords(holders);
  if (who === 'nobody') return null;
  const what = given ? `This build gives ${label} more rights: ${byTable(given)}.` : `This build sets the rights of ${label}. What it held before could not be read, so these may be more.`;
  return `${what} ${who ? `Held by ${who}, who get${/^1 \S+$/.test(who) ? 's' : ''} them too.` : 'How many people and teams hold it could not be read. Whoever does gets them too.'}`;
}

/** What a replacement took out of a role. `names`: those read; `unnamed`: how many more there are at least; `unclear`: some could not be read, and may be what the service keeps in every role. */
function takenLine(label, { names, unnamed }) {
  if (!names.length && !unnamed) return `Which rights this build took out of ${label}, if any, could not be read.`;
  const what = names.length ? `${listed(names)}${unnamed ? `, and at least ${unnamed} more whose names were not read` : ''}` : `at least ${unnamed} whose names could not be read`;
  return `This build took rights out of ${label} that the App Spec does not give it: ${what}. An earlier App Spec had them, or somebody added them by hand.`;
}

/** Of a role that was there and is not in the app's solution. `before`: asked for approval, nothing was done yet. */
function takenOverLine(label, solution, before) {
  const facts = `${label[0].toUpperCase()}${label.slice(1)} was there before this run. It has the description this plugin gives its roles, and your account made it, but it ${before ? 'is' : 'was'} not in the solution '${solution}', where a build of this app puts it. Either an earlier build stopped right after making it, or it was made another way, by copying such a role for example.`;
  return before ? `${facts} If you approve, the build takes it over: it gets the rights of the App Spec and loses all others.` : `${facts} This build took it over: it has the rights of the App Spec now, and is in that solution.`;
}

module.exports = { readHolders, isHoldersPath, holdersPath, ONE_ROW, AS_SEEN, approvalLine, givenLine, takenLine, takenOverLine };
