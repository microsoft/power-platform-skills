'use strict';
// The build's field security steps: the profile labels, the check before sample data is written into secured columns,
// and the profile create and assignment steps. Moved from lib/sdk-build.js unchanged.

// From the engine contract directly: lib/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { sampleRecordsFor } = require('../../../engine/contract/app-spec.js');
// The build's retry policy (retry-policy.js): every halt below is raised with what a run again may do — RETRY.NEVER, or a policy decided from the failure it wraps — and every failure the engine
// raises itself is made by refusal() (deterministic) or serviceFailure() (the plugin's words around a failure of the service), because the build's retry reads a failure's STRUCTURE and the
// service's words, never a message that quotes what the maker named. tests/halt-retry-policy.test.js enumerates the halts in this file and holds each to a table.
const { securedBeforeSeed, planFieldSecurity, applyFieldSecurity, assignFieldSecurity } = require('../../../engine/features/tables/field-security.js');
const { refusal } = require('../../../engine/transport/retry-policy.js');

// What the plan, the dry run and the progress call the field security work, by the name the spec gives each profile. The design asks the
// preview to name who will actually gain access to the secured columns, or to say that no one is named: a profile with no `assignTo`
// is created and bound to no one (who already holds it is left as it is), so it says so rather than imply access. The ids are the spec's
// own (users are systemuser ids, teams are team ids); a System Administrator reads every secured column whatever this says.
function fieldSecurityPrincipals(p) {
  const assignTo = (p && p.assignTo) || {};
  return [...(assignTo.users || []).map((id) => `user ${String(id).toLowerCase()}`), ...(assignTo.teams || []).map((id) => `team ${String(id).toLowerCase()}`)];
}
function profilesWithAssignments(spec) {
  return ((spec && spec.fieldSecurityProfiles) || []).filter((p) => fieldSecurityPrincipals(p).length);
}
function fieldSecurityProfileLabel(p) {
  const n = (p.permissions || []).length;
  const who = fieldSecurityPrincipals(p);
  return `field security profile "${p.name}" (${n} permission${n === 1 ? '' : 's'}; ${who.length ? `to be given to ${who.join(', ')}` : 'no assignment requested'})`;
}
function fieldSecurityAssignmentsLabel(p) {
  return `give field security profile "${p.name}" to ${fieldSecurityPrincipals(p).join(', ')}`;
}
// A run without the security phase (`--stage data`, `--phases data-model`) creates the profile and gives it to no one: the step says the
// assignment is still to do, and the result lists it under `skipped.fieldSecurityAssignments`, so it never reads as finished security.
function deferredAssignmentsLabel(p) {
  return `${fieldSecurityAssignmentsLabel(p)} (deferred: this run does not include the security phase)`;
}

// A run with sample data and without the data-model phase (`--phases sample-data`) never secures a column: the data-model phase does that,
// before any row is written. So before such a run seeds a table with a column the spec declares `isSecured: true`, it reads, once per
// seeded table, whether that column is secured now, and stops before the first row when it is not, or when the read cannot say. Without
// that check a value would be written into a column every user can read. Nothing is read for a spec that secures no column.
const SEED_SECURITY_STEP = 'secured columns before sample data';
function seededSecuredTables(spec) {
  const tables = new Set();
  for (const e of spec.entities || []) {
    if (!(e.columns || []).some((c) => c && c.isSecured === true && c.type !== 'Customer')) continue;
    if (sampleRecordsFor(spec, e).length) tables.add(e.schemaName.toLowerCase());
  }
  return tables;
}
async function refuseSeedIntoUnsecuredColumns({ runner, spec, provision }) {
  const tables = seededSecuredTables(spec);
  if (!tables.size) return;
  await runner.run('sample-data', SEED_SECURITY_STEP, async () => {
    const check = await securedBeforeSeed(spec, provision, { tables });
    const listed = (xs) => xs.map((x) => x.target).join(', ');
    if (check.unsecured.length) {
      throw refusal(`${listed(check.unsecured)} ${check.unsecured.length === 1 ? 'is' : 'are'} declared isSecured: true but not secured in the environment, so no sample record was written. Run the data-model phase first, which secures ${check.unsecured.length === 1 ? 'it' : 'them'}.`, { code: 'COLUMN_NOT_SECURED' });
    }
    if (check.unknown.length) {
      throw refusal(`could not read whether ${listed(check.unknown)} ${check.unknown.length === 1 ? 'is' : 'are'} secured (${check.unknown[0].reason}), so no sample record was written.`, { code: 'COLUMN_SECURITY_UNREAD' });
    }
  });
}

// Field security profiles (lib/field-security.js), one step per declared profile, in the data-model phase after its columns are secured
// and before any sample row is written. Each step finds the profile by name and reads what the environment holds (planFieldSecurity),
// then creates it through the create port (`creates`, lib/creates-passthrough.js: it mints the profile's id and its permissions' ids before
// anything is sent) or finds it already as declared. A profile that exists and differs, one whose create did not confirm, or one whose
// content is not proven after the create stops the build with its code: nothing is changed on a profile the build did not create as
// declared, and no row is seeded while a declared profile is not as declared. Only a profile reported saved or unchanged gets an id in
// `ids`, so an assignment never targets a profile whose permissions are not proven. Profiles need no publish.
// The binding is recorded in `result.created.fieldSecurityProfiles[key] = { id, origin }` ('created' or 'adopted' — an exact match is
// managed, never owned), and only a profile this run created is added to the app's solution (component type 70, Field Security Profile:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent).
const FIELD_SECURITY_PROFILE_COMPONENT = 70;
async function provisionFieldSecurityProfiles({ runner, spec, provision, creates, result, ids, deferAssignments }) {
  const profiles = spec.fieldSecurityProfiles || [];
  if (!profiles.length) return;
  result.created.fieldSecurityProfiles = result.created.fieldSecurityProfiles || {};
  const ctx = { sdk: provision, provision, creates };
  for (const p of profiles) {
    await runner.run('data-model', fieldSecurityProfileLabel(p), async () => {
      const plan = await planFieldSecurity({ fieldSecurityProfiles: [p] }, ctx);
      if (plan.operations.length && !(creates && typeof creates.run === 'function')) {
        throw refusal(`field security profile "${p.name}" was not created: this build has no create port to create it through`, { code: 'FIELD_SECURITY_PROFILE_UNKNOWN' });
      }
      const applied = await applyFieldSecurity(plan, ctx);
      const key = `fieldSecurityProfile:${p.key}`;
      const binding = applied.managedBindings.find((b) => b.key === p.key);
      if (binding) result.created.fieldSecurityProfiles[p.key] = { id: binding.id, origin: binding.origin };
      if (binding && binding.origin === 'created') {
        await provision.addSolutionComponent({ componentId: binding.id, componentType: FIELD_SECURITY_PROFILE_COMPONENT, solutionUniqueName: spec.solution.uniqueName });
      }
      const bad = applied.refused[0] || applied.unknown[0];
      if (bad) throw refusal(`field security profile "${p.name}": ${bad.reason}`, { code: bad.code });
      if (binding && (applied.saved.includes(key) || applied.unchanged.includes(key))) ids.set(p.key, binding.id);
      return applied.saved.length ? 'created' : 'already as declared';
    });
  }
  for (const p of deferAssignments ? profilesWithAssignments(spec) : []) {
    runner.skip('data-model', deferredAssignmentsLabel(p));
    (result.skipped.fieldSecurityAssignments = result.skipped.fieldSecurityAssignments || []).push({ profile: p.key, principals: fieldSecurityPrincipals(p), deferredTo: 'security' });
  }
}

// Give each profile to the users and teams the spec names (assignFieldSecurity: additive only, a holder the spec does not name is left as
// it is), one step per profile that names any, at the end of the security phase. The profile's id comes from this run's data-model step
// when it ran; a run without that phase (`--phases security`) finds the profile read-only by the same plan, and gives it only when the
// environment already holds it as declared — a profile missing, different or unreadable is refused, never created or changed here.
async function assignFieldSecurityProfiles({ runner, spec, provision, ids }) {
  const ctx = { sdk: provision, provision };
  for (const p of profilesWithAssignments(spec)) {
    await runner.run('security', fieldSecurityAssignmentsLabel(p), async () => {
      let id = ids.get(p.key);
      if (!id) {
        const plan = await planFieldSecurity({ fieldSecurityProfiles: [p] }, ctx);
        const found = plan.unchanged[0];
        if (!found) {
          const why = plan.refused[0] || plan.unknown[0];
          throw refusal(`field security profile "${p.name}" was not given to anyone: ${why ? why.reason : 'it does not exist yet — run the data-model phase first, which creates it'}`, { code: why ? why.code : 'FIELD_SECURITY_PROFILE_UNRESOLVED' });
        }
        id = found.id;
      }
      const r = await assignFieldSecurity({ fieldSecurityProfiles: [p] }, ctx, { profileIds: new Map([[p.key, id]]) });
      const bad = r.refused[0] || r.unknown[0];
      if (bad) throw refusal(`field security profile "${p.name}": ${bad.reason}`, { code: bad.code });
      return `${r.saved.length} given, ${r.unchanged.length} already held`;
    });
  }
}

module.exports = { SEED_SECURITY_STEP, assignFieldSecurityProfiles, deferredAssignmentsLabel, fieldSecurityAssignmentsLabel, fieldSecurityProfileLabel, profilesWithAssignments, provisionFieldSecurityProfiles, refuseSeedIntoUnsecuredColumns, seededSecuredTables };
