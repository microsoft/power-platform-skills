'use strict';
// The access a run gave or left in a role, against the tables its last read of ids named (engine/build/writer/grant-recreated.js). A place
// that adds privileges to a role without handing on its table's id leaves that table out of the read, and a table replaced meanwhile goes
// unseen. helpers/direct-writer-route.js asks this of every run that ends well, so a new such place is caught by whatever test reaches it.
const { SERVICE_ROLE_PRIVILEGES } = require('./fake-lifecycle-org.js');

const SERVICE = new Set(SERVICE_ROLE_PRIVILEGES.map((p) => p.id));
const lower = (v) => String(v).toLowerCase();
// GET EntityDefinitions?$select=LogicalName,MetadataId&$filter=LogicalName eq 'a' or LogicalName eq 'b'
const IDS_READ = /\/EntityDefinitions\?\$select=LogicalName,MetadataId&\$filter=(.*)$/;

/**
 * Each privilege the run sent to a role, or a persona's role holds after a run that settled personas, that no table of the last read
 * carries: `<privilege name> of <tables>`. The app's own table is the platform's, and what the platform keeps in every role is no grant.
 * @param {object} org helpers/fake-lifecycle-org.js createLifecycleOrg
 * @param {object[]} asked every request of the run
 */
function untrackedGrants(org, spec, asked) {
  const urls = asked.map((r) => decodeURIComponent(r.url));
  const tracked = new Set(urls.flatMap((url) => [...((IDS_READ.exec(url) || [])[1] || '').matchAll(/LogicalName eq '([^']+)'/g)].map((m) => m[1])).concat('appmodule'));
  const given = new Set();
  for (const r of asked) if (r.method === 'POST' && /PrivilegesRole$/.test(r.url)) for (const p of JSON.parse(r.body).Privileges) given.add(lower(p.PrivilegeId));
  // A persona's role is settled whole by the security phase, whether it was sent anything or not; the read of its own rows shows it ran.
  const names = new Set((spec.personas || []).map((p) => p.persona.trim()));
  for (const role of org.find('roles', (r) => names.has(r.name))) {
    const compared = urls.filter((url) => /roleprivilegescollection\?/.test(url) && url.includes(`roleid eq ${role.roleid}`)).length > 1;
    if (compared) for (const row of org.find('roleprivilegescollection', (r) => r.roleid === role.roleid)) given.add(lower(row.privilegeid));
  }
  const out = [];
  for (const id of given) {
    if (SERVICE.has(id)) continue;
    const owners = [...org.metadata.tables.values()].filter((t) => (t.Privileges || []).some((p) => lower(p.PrivilegeId) === id));
    if (owners.length && !owners.some((t) => tracked.has(t.LogicalName))) out.push(`${owners[0].Privileges.find((p) => lower(p.PrivilegeId) === id).Name} of ${owners.map((t) => t.LogicalName).join(', ')}`);
  }
  return out;
}

module.exports = { untrackedGrants };
