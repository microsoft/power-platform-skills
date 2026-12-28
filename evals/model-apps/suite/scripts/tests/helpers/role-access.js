'use strict';
// What a role holds in the fake environment, changed between two builds as an administrator changes it: through the Web API's own bound
// action, so the rows a build then reads are the ones the platform would answer. A build that finds its access withdrawn is granting it
// anew, which needs the maker's approval; one that finds it held needs none (engine/build/grant-standing.js grantStanding).
const PRIVILEGES = Object.freeze({ read: 'Read', create: 'Create', write: 'Write', delete: 'Delete', append: 'Append', appendTo: 'AppendTo', assign: 'Assign', share: 'Share' });

/**
 * Make the role named `roleName` hold exactly `access`: `[[table, access, depth], ...]`, depth a Dataverse depth name (Basic, Local,
 * Deep, Global). Omitted, the role holds nothing.
 * @param {object} org helpers/fake-lifecycle-org.js createLifecycleOrg
 */
async function setRoleAccess(org, roleName, access = []) {
  const [role, ...others] = org.find('roles', (r) => r.name === roleName);
  if (!role || others.length) throw new Error(`role-access: ${role ? 'several roles are' : 'no role is'} named '${roleName}'`);
  const body = { Privileges: access.map(([table, name, Depth]) => ({ PrivilegeId: privilegeIdOf(org, table, name), Depth })) };
  const res = await org.request({ url: `${org.origin}/api/data/v9.2/roles(${role.roleid})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.statusCode !== 204) throw new Error(`role-access: the environment answered ${res.statusCode}: ${res.body}`);
}

const privilegeIdOf = (org, table, name) => org.metadata.tables.get(table).Privileges.find((p) => p.PrivilegeType === PRIVILEGES[name]).PrivilegeId;

/** What the role holds now: { '<table>/<access>': mask }, for the tables named. */
function roleAccess(org, roleName, tables) {
  const [role] = org.find('roles', (r) => r.name === roleName);
  const rows = new Map(org.find('roleprivilegescollection', (r) => r.roleid === role.roleid).map((r) => [String(r.privilegeid).toLowerCase(), r.privilegedepthmask]));
  return Object.fromEntries(tables.flatMap((t) => Object.keys(PRIVILEGES).flatMap((a) => {
    const p = org.metadata.tables.get(t).Privileges.find((x) => x.PrivilegeType === PRIVILEGES[a]);
    const mask = p && rows.get(String(p.PrivilegeId).toLowerCase());
    return mask === undefined ? [] : [[`${t}/${a}`, mask]];
  })));
}

module.exports = { setRoleAccess, roleAccess, privilegeIdOf };
