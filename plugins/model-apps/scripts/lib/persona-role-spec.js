'use strict';
// A spec persona as the SDK's PersonaRoleSpec (pure).
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { canonicalPersonaName } = require('../../engine/contract/app-spec.js');

// Map one App Spec persona to the vendored SDK's PersonaRoleSpec (cds-maker-sdk createPersonaRole).
// Pure: spec shape -> SDK shape. Two normalizations:
//   1. `entity` is lower-cased to a Dataverse logical name (the SDK resolves prv* ids from metadata
//      by logical name).
//   2. App-open injection (WHY): the SDK "authors exactly the privileges you declare", so a persona
//      role that only grants table access still cannot OPEN the generated app for a non-admin. Unless
//      the persona opts out (`appAccess:false`), add a read privilege on the `appmodule` table so the
//      role can read the app definition. appmodule is an ORG-owned table, so a valid read depth is
//      Global (`organization`) — a user/BU-scoped read on an org-owned table is not a real depth. The
//      matching app<->role association (which scopes WHICH app appears) is done separately in the
//      security phase via ensureAppAvailableToRole. Both are needed for the app to actually appear.
// The SDK dedupes/unions privileges (max scope wins per entity+access), so an injected appmodule read
// that overlaps an author-declared one is harmless.
function personaRoleSpecFor(persona) {
  const normPriv = (pr) => ({
    entity: String(pr.entity).toLowerCase(),
    access: (pr.access || []).slice(),
    ...(pr.scope ? { scope: pr.scope } : {}),
  });
  const jobs = (persona.jobs || []).map((j) => ({
    name: j.name,
    ...(j.description ? { description: j.description } : {}),
    privileges: (j.privileges || []).map(normPriv),
  }));
  const additional = (persona.additionalPrivileges || []).map(normPriv);
  if (persona.appAccess !== false) {
    additional.push({ entity: 'appmodule', access: ['read'], scope: 'organization' });
  }
  return {
    // Canonical (trimmed) name — the SDK trims before its (name, BU) lookup, so teardown/verify (which
    // key on the same canonical name) and this create call must all agree on the trimmed identity.
    persona: canonicalPersonaName(persona),
    jobs,
    ...(additional.length ? { additionalPrivileges: additional } : {}),
    ...(persona.businessUnitId ? { businessUnitId: persona.businessUnitId } : {}),
    ...(persona.assignTo ? { assignTo: persona.assignTo } : {}),
  };
}

module.exports = { personaRoleSpecFor };
