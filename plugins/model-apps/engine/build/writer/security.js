'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
const odataLit = (value) => require('../../contract/odata.js').odataLit(value);
// The security phase: roles, their privileges, the app's availability to them, and field security assignments.
// Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const {
  formIdentityKey,
  canonicalPersonaName,
  bpfUniqueName,
  BPF_ROLE_ACCESS,
} = require('../../contract/app-spec.js');
const { exactOne, distinctRows } = require('../../support/query-completeness.js');
const { RETRY, retryPolicyFor, refusal } = require('../../transport/retry-policy.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { personaRoleSpecFor } = require('../../features/app/persona-role-spec.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../../features/security/role-lookup.js');
const { BuildHalt, roleGrantLabel } = require('./common.js');
const { assignFieldSecurityProfiles } = require('./field-security-steps.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
// A grant step the boundary withheld ends as `withheld` (shown "\u2298 ... (withheld)", journalled so), not as done.
const WITHHELD_STEP = Object.freeze({ withheldIf: (out) => out === 'withheld' });

// Whether a refusal of an app<->role `$ref` request may mean that the desired end state already holds: of a link (associate), that it may
// be there - which the build then looks up, below; of an unlink (dissociate), that it is gone. Matches the vendored SDK's REAL error
// shapes (verified against the retired v1 SDK bundle), NOT a guessed one: a ConnectionError carries `.statusCode` (not `.status`) and the
// raw Dataverse body on `.cause` (its `error.code` is the concrete Dataverse code, e.g. 0x80060891 "duplicate"/0x80040217 "not found"); a
// 412 becomes an `SdkError` with code/message `VERSION_CONFLICT`. A bare 400/404 is NOT one of them unless the body/message specifically
// says duplicate/exists (associate) or not-found (dissociate) - so a genuine failure still surfaces. `mode` is 'associate' or 'dissociate'.
function mayAlreadyHold(err, mode) {
  if (!err) return false;
  const status = err.statusCode != null ? err.statusCode : err.status;
  const code = String(err.code || ''); // SdkError code, e.g. 'VERSION_CONFLICT'
  const body = err.cause; // raw Dataverse body on a ConnectionError
  const dvCode = String((body && body.error && body.error.code) || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  if (mode === 'associate') {
    if (status === 412 || status === 409 || /version_conflict/i.test(code) || /version conflict/.test(msg)) return true;
    return /duplicate|already exists?/.test(msg) || /0x80060891|0x80040237/.test(dvCode) || /duplicate/.test(dvCode);
  }
  // dissociate: a link that is already gone is a 404 / "does not exist" - the desired end state.
  if (status === 404) return true;
  // Only a 400 or a status-less SDK error may be read by its words (Dataverse answers some missing-link
  // dissociates with a 400 carrying 0x80040217): a refusal (401/403), a conflict or throttle (409/412/429)
  // or a server failure (5xx) is never "already gone", whatever it says.
  if (status != null && status !== 400) return false;
  return /does not exist|not found|cannot be found/.test(msg) || /0x80040217/.test(dvCode);
}

// Make the generated app available to a persona role by associating the role to the app module
// (the model-designer "Manage roles" relation). WHY this is required IN ADDITION to the appmodule
// read privilege: prvReadAppModule lets the role read app definitions, but a model-driven app only
// APPEARS for a non-admin when a security role is associated to it (appmoduleroles). Without this the
// persona gets data access but the app never shows in their app list. Idempotent: a re-run POSTs the
// same $ref again, which Dataverse answers with HTTP 204 as it did the first time (live-verified: on a published
// app and on a draft, and for the same link sent several times at once). So a refusal is no proof that the
// link is there. One that reads as if it could be (a conflict, a duplicate key) is taken as success only when
// the link is found (../../features/app/app-roles.js appHasRole); not found or
// not readable, the step fails, or the build would say it is done for people who cannot see the app. Any
// other error is thrown on as it is. See appmodule N:N `appmoduleroles`:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule
async function ensureAppAvailableToRole(sdk, appId, roleId, roleName) {
  try {
    await sdk.associateRecords('appmodule', appId, { relationshipName: 'appmoduleroles_association', targetEntity: 'role', targetId: roleId });
  } catch (err) {
    if (!mayAlreadyHold(err, 'associate')) throw err;
    const said = (why) => `whether the role '${roleName}' has the app could not be confirmed: ${why}. People with this role may not see the app. Run the build again; it links the role again.`;
    const refused = `the service refused the link (${err && err.message ? err.message : err})`;
    let linked;
    try {
      linked = await require('../../features/app/app-roles.js').appHasRole(sdk, appId, roleId);
    } catch (unread) {
      throw new BuildHalt(said(`${refused}, and the link could not be looked for (${unread && unread.message ? unread.message : unread})`), { phase: 'security', code: 'app-role-link-unproved', recoverable: true, cause: unread, retry: retryPolicyFor(unread) });
    }
    // The list can be short without a word (appHasRole), so an app that is not in it is not one that has no link.
    if (!linked) throw new BuildHalt(said(`${refused}, and the link was not found`), { phase: 'security', code: 'app-role-link-unproved', recoverable: true, cause: err, retry: RETRY.NEVER });
  }
}

// Reverse of ensureAppAvailableToRole: remove the app<->role association so the app STOPS appearing for
// a persona whose `appAccess` flipped to false. The injected appmodule-read privilege is already removed
// by the role's ReplacePrivileges convergence, but the association is grant-only and would otherwise
// persist - so a role flipped to data-only would still surface the app for a user who has appmodule read
// from any other role. Best-effort + idempotent: a link that's already gone (404) is the desired state.
async function ensureAppNotAvailableToRole(sdk, appId, roleId) {
  if (typeof sdk.disassociateRecords !== 'function') return; // older bundle without dissociate -> no-op
  try {
    await sdk.disassociateRecords('appmodule', appId, 'appmoduleroles_association', roleId);
  } catch (err) {
    if (!mayAlreadyHold(err, 'dissociate')) throw err;
  }
}

// Resolve the EXISTING role a `roleGrants[]` entry extends. AB#6686429.
//
// Fail-closed on every ambiguity, because the write is a privilege grant: granting on the wrong role is
// a silent access-control defect that no later phase would catch.
//   - `roleId` pinned -> confirm the row EXISTS (an absent id is a stale pin, not a create trigger - this
//     surface never creates a role) and report its name so the build log names what was actually changed.
//   - `role` name -> exact-match within the resolved business unit (explicit `businessUnitId`, else the org
//     ROOT BU - the same identity `createPersonaRole`, teardown and verify use). 0 matches and >1 match
//     are BOTH errors; ">1" happens when the same role name exists in several BUs and the author must
//     disambiguate.
//
// Unlike the persona path this deliberately does NOT require the SDK ownership marker: the whole point is
// to extend a role somebody else built. `ismanaged` is not a blocker either - Dataverse permits
// AddPrivilegesRole on a managed role, and refusing would block the bug's actual scenario (a solution's
// shipped roles). It IS surfaced in the returned detail so the log says what was touched.
async function resolveRoleGrantTarget(provision, grant, buCache) {
  if (grant.roleId) {
    const rows = await familiesOf(provision).records.queryRecords('role', { select: ['roleid', 'name', 'ismanaged'], filter: `roleid eq ${odataGuid(grant.roleId)}`, top: 1 });
    const row = rows && rows[0];
    if (!row) throw refusal(`roleGrant: pinned roleId ${grant.roleId} does not exist on this environment \u2014 correct the id, or target the role by name. ${require('../../features/security/role-refusal-words.js').NOT_REMADE}`);
    return { roleId: String(row.roleid), name: row.name || '', managed: row.ismanaged === true };
  }
  const name = String(grant.role).trim();
  const bu = await resolveRoleBusinessUnit((e, o) => familiesOf(provision).records.queryRecords(e, o), grant.businessUnitId, buCache);
  // FAIL CLOSED when the BU cannot be resolved. Teardown/verify fall back to a name-only match because a
  // false negative there is merely noisy; here a name-only match could grant privileges on a same-named
  // role in a DIFFERENT business unit, which is a real privilege escalation.
  if (!bu) throw refusal(`roleGrant "${name}": could not resolve the business unit to scope the role lookup \u2014 pin the role with 'roleId' instead`);
  const rows = await familiesOf(provision).records.queryRecords('role', {
    select: ['roleid', 'name', 'ismanaged'],
    filter: `name eq '${odataLit(name)}'${roleBuClause(bu)}`,
    top: 5,
  });
  // Count DISTINCT role ids (a paginating server can repeat a row, which is still one role), and refuse a
  // lookup the server said is incomplete - "exactly one" is not proven by a page that says more exist.
  // `rows` is read before any copy: the SDK's `hasMore` is non-enumerable (engine/support/query-completeness.js).
  const judged = exactOne(rows || [], 'roleid');
  if (judged.outcome === 'incomplete') throw refusal(`roleGrant "${name}": the role lookup was incomplete \u2014 pin the role with 'roleId'`);
  const matches = judged.outcome === 'none' ? [] : distinctRows(rows, 'roleid').rows;
  if (!matches.length) throw refusal(`roleGrant "${name}": no security role with that name exists in business unit ${bu} \u2014 check the spelling (the name must match EXACTLY), or pin the role with 'roleId'. ${require('../../features/security/role-refusal-words.js').NOT_REMADE}`);
  if (matches.length > 1) throw refusal(`roleGrant "${name}": ${matches.length} roles share that name in business unit ${bu} \u2014 pin the one you mean with 'roleId'`);
  return { roleId: String(matches[0].roleid), name: matches[0].name || name, managed: matches[0].ismanaged === true };
}

// The ids of a table's sample rows this attempt made or found, `{ "contoso_Project": ["<guid>", ...] }` by the spec's schema name.
const sampleIdsOf = (records, table) => Object.entries(records || {}).filter(([name]) => name.toLowerCase() === table).flatMap(([, ids]) => ids || []).filter((id) => typeof id === 'string').map((id) => id.toLowerCase());

// What the grants of a later attempt still hold to: the tables this invocation made, and the table each of its flows was read back with.
const ofInvocation = (createdTables) => {
  if (!(createdTables instanceof Set)) return {};
  const { createdTableIdentities, flowBackingTables } = require('../../features/tables/created-table-identities.js');
  return { createdTableIds: createdTableIdentities(createdTables), frozenFlows: flowBackingTables(createdTables) };
};

// The security phase.
//
// An apply's grants keep to what admission decided (engine/build/grant-admission.js): each persona call, additive call and flow grant
// is sent over a view that lets through only the privilege requests admission allowed (./grant-boundary.js). A withheld call is
// recorded and the rest go on; once the grants are done, any withheld call ends the run incomplete, never retried. That outcome is
// latched for the whole invocation: a failure raised after a call was withheld - a role lookup the service did not answer, another
// step's own error - ends the run with the withheld calls said first and is not run again either, since another run would send the
// withheld grant's request again.
async function securityPhase(callInputs, attemptState) {
  const { spec, provision } = callInputs;
  const boundary = callInputs.apply && ((spec.personas || []).length || (spec.roleGrants || []).length)
    ? require('./grant-boundary.js').createGrantBoundary({ spec, verdict: callInputs.opts.grantAdmission, ...ofInvocation(attemptState.createdTables), provision, flowIdOf: (f) => attemptState.result.created.businessProcessFlows[`${f.entity}|${f.name}`], flowTableOf: (f) => attemptState.result.created.bpfBackingTables[`${f.entity}|${f.name}`], flowPhaseRan: callInputs.has('business-process-flows'), sampleIdsOf: (table) => sampleIdsOf(attemptState.result.created.records, table) })
    : null;
  try {
    if (boundary) await boundary.findUngrantable();
    await securitySteps(callInputs, attemptState, boundary);
    // Once security finishes (even with no grants declared), a later grant is new access to an existing app.
    // End any first-build record without adding a promise turn. A withheld grant leaves the record open.
    const { apply, ports, opts } = callInputs;
    if (apply && ports?.firstBuildTables) {
      const { appUniqueName } = require('../../contract/app-unique-name.js');
      const record = ports.firstBuildTables.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: spec.solution && spec.solution.uniqueName, app: appUniqueName(spec), solutionId: attemptState.solutionId, end: true });
      if (record) record.end();
    }
  } catch (err) {
    if (boundary) boundary.haltIfWithheld(err);
    throw err;
  }
}

async function securitySteps(callInputs, attemptState, boundary) {
  const { spec, provision } = callInputs;
  const { sol, runner, result, ensureInSolution, fieldSecurityIds } = attemptState;

  // 7c. Security (persona roles). Author ONE security role per persona (role name = persona), sized to
  //     the UNION of every job's declared entity access; the SDK converges the privilege set via
  //     ReplacePrivilegesRole, so this is idempotent and a re-run REMOVES a privilege dropped from the
  //     spec. Runs AFTER app-shell so the app module exists to be (a) read via the injected appmodule
  //     privilege and (b) associated to the role so the app opens for the persona. All writes go through
  //     the header-less `provision` client and role solution membership is added explicitly (same
  //     pattern as app/forms/views), because - like appmodule/savedquery creates - a create carrying the
  //     MSCRM.SolutionUniqueName header is rejected; the role lands in the default solution and is then
  //     moved into the app's solution.
  {
    const appId = result.created.app; // null when app-shell is excluded from this run (partial phases)
    for (const persona of spec.personas || []) {
      const roleSpec = personaRoleSpecFor(persona);
      const roleName = canonicalPersonaName(persona); // trimmed identity - matches the SDK + teardown/verify
      await runner.run('security', `security role "${roleName}"`, async () => {
        let rr;
        const call = boundary ? boundary.personaCall(persona, roleSpec, roleName) : null;
        if (call && call.withheld) return 'withheld';
        if (call && !call.sdk) throw new BuildHalt(`security role "${roleName}" was not authored: the build's client cannot send it through a checked view, so nothing was sent.`, { phase: 'security', code: 'grant-view-unavailable', recoverable: false, retry: RETRY.NEVER });
        let failure;
        try {
          const sdk = call ? call.sdk : provision;
          rr = await sdk.createPersonaRole(roleSpec);
        } catch (err) {
          failure = err;
        }
        if (call) {
          // The view's own record decides, not the SDK's answer: a refused or unconfirmed call is withheld whatever the SDK returned.
          const settled = call.settle(rr, failure);
          if (settled === undefined) return 'withheld';
          if (settled.error) failure = settled.error;
          else rr = { ...rr, roleId: settled.roleId };
        }
        if (failure) {
          const err = failure;
          // Fail-closed on any SDK security error: a SEC-1 conflict (a hand-built or managed same-name
          // role the SDK refuses to adopt) or an apply-time metadata guard (an entity that does not
          // support a requested access, or the shared-privilege same-scope rule). Halt with the SDK's message (a refusal of a role that is
          // not this tooling's own, in plain words: role-refusal-words.js) rather than leave a half-authored access model behind.
          // The halt follows the SDK's failure (cause): a typed refusal is final, a failure of the service is run again. The persona's name in the message is the maker's, and decides nothing.
          throw new BuildHalt(`security role "${roleName}" could not be authored: ${require('../../features/security/role-refusal-words.js').roleRefusalWords(roleName, err) || (err && err.message ? err.message : err)}`, { phase: 'security', code: 'security-role-failed', recoverable: false, cause: err, retry: retryPolicyFor(err) });
        }
        result.created.roles[roleName] = rr;
        // Ensure the role is in the app's solution on EVERY run so an export/import carries it.
        // AddSolutionComponent is idempotent server-side (re-adding an existing component returns 200 -
        // live-verified), so this ALSO repairs a role that missed membership on a prior run
        // (created, then the add failed, then reused - a `!reused` gate would skip the repair forever).
        // NOT swallowed: a real failure means the exported solution would omit the role and silently break
        // access in the target env, so it fails the phase fail-closed - same as the app/sitemap adds.
        // A role the SDK just created cannot be a member yet, so only a REUSED one consults the membership read.
        if (sol && sol.uniqueName) {
          if (rr.reused) await ensureInSolution(rr.roleId, COMPONENT_TYPE.role);
          else await provision.addSolutionComponent({ componentId: rr.roleId, componentType: COMPONENT_TYPE.role, solutionUniqueName: sol.uniqueName });
        }
        // Reconcile app availability to match `appAccess`: associate so the app appears for the persona
        // (default), or DISSOCIATE when the persona opted out - otherwise a role flipped true->false would
        // keep surfacing the app (the read privilege is converged away, but the association is grant-only).
        // Over the boundary, the app access reconciled is the admitted persona's (grant-boundary.js personaCall), not the spec object's.
        const appAccess = call ? call.appAccess : persona.appAccess !== false;
        if (appId) {
          if (appAccess) await ensureAppAvailableToRole(provision, appId, rr.roleId, roleName);
          else await ensureAppNotAvailableToRole(provision, appId, rr.roleId);
        }
        const priv = (rr.appliedPrivileges || []).length;
        const assigned = (rr.assignedTeams || []).length + (rr.assignedUsers || []).length;
        return `${rr.reused ? 'reused' : 'created'} \u2014 ${priv} privilege${priv === 1 ? '' : 's'}${appId && appAccess ? ', app access' : ''}${assigned ? `, ${assigned} assignment(s)` : ''}`;
      }, WITHHELD_STEP);
    }

    // 7a-bis. Role grants (`roleGrants[]`) - ADD privileges for a table to a PRE-EXISTING role. AB#6686429.
    //
    // The scenario this exists for: a table is added to an app whose solution already ships four data
    // roles. Before this, the table, its forms and its nav deployed while every non-admin persona still
    // had no access to it, and nothing said so.
    //
    // ADDITIVE, never converging. `addEntityPrivilegesToRole` compiles to `AddPrivilegesRole`, so a
    // privilege the role already holds is re-asserted and every privilege the spec does NOT mention is
    // left alone. That is what makes it safe to point at a role somebody else owns - and it is also why
    // this surface cannot REVOKE (documented in references/app-spec-schema-advanced.md).
    //
    // A privilege the role already holds at the declared depth or deeper is not sent: over the boundary, the
    // role is read immediately before the request, and only what it lacks goes out (grant-boundary.js
    // additiveCall). The write stays additive, so a role that changes between the two loses nothing.
    //
    // Runs AFTER the persona loop so that, if a future change ever allowed both to touch one role, the
    // additive grant lands last rather than being converged away. Today validation rejects that overlap
    // outright (see validateRoleGrants).
    const roleGrantBuCache = {}; // memoize the root-BU lookup across grants in this build
    // Resolved-id guards. The static validator can only compare NAMES, so a `roleId` pinned at a role
    // a persona also authors, or a name-and-id pair aliasing one role, both slip past it. Both are
    // caught here on the identity that actually matters - the resolved Dataverse role id:
    //   * persona overlap would let ReplacePrivilegesRole converge the grant away on the next build,
    //     and a failure BETWEEN the two passes leaves the access removed;
    //   * two grants on one role split a depth conflict across two SDK calls, where the SDK's
    //     "entities sharing one privilege must request one depth" check cannot see it and the later
    //     write silently wins.
    const personaRoleIds = new Map(); // lowercased roleId -> persona name, from the loop above
    for (const [name, rr] of Object.entries(result.created.roles || {})) {
      if (rr && rr.roleId) personaRoleIds.set(String(rr.roleId).toLowerCase(), name);
    }
    const grantedRoleIds = new Map(); // lowercased roleId -> the label of the grant that claimed it
    // TWO PASSES, deliberately. Resolving and guarding EVERY grant before applying ANY is what makes
    // the identity guards below worth having: with resolve-guard-apply interleaved per grant, a spec
    // whose second entry aliases the first applied grant #1 and only then halted, leaving one role
    // changed and one not, with nothing in the output saying which. Every guard here rejects a spec
    // that is wrong independently of the environment, so it costs nothing to learn that first.
    const resolvedGrants = [];
    for (const grant of spec.roleGrants || []) {
      const label = roleGrantLabel(grant);
      let target;
      try {
        target = await resolveRoleGrantTarget(provision, grant, roleGrantBuCache);
      } catch (err) {
        // Fail-closed: an unresolvable or ambiguous role means we do not know what we would be granting
        // on. Halting is better than skipping, because a skipped grant reads as a successful build whose
        // users still cannot open the table - the exact failure this feature was filed for.
        // The resolver's own refusals (no such role, several, no business unit) are marked; a failure of the service while it asked (a 503 on the read) is run again.
        throw new BuildHalt(`roleGrant ${label} could not be resolved: ${err && err.message ? err.message : err}`, { phase: 'security', code: 'role-grant-unresolved', recoverable: false, cause: err, retry: retryPolicyFor(err) });
      }
      const idKey = String(target.roleId).toLowerCase();
      if (personaRoleIds.has(idKey)) {
        throw new BuildHalt(
          `roleGrant ${label} resolves to role ${target.roleId}, which is also persona "${personaRoleIds.get(idKey)}" in this spec. `
          + 'The build CONVERGES a persona\'s role (privileges not declared on the persona are removed), so this grant would be '
          + 'undone on the next build \u2014 declare these privileges on that persona\'s job instead.',
          { phase: 'security', code: 'role-grant-persona-overlap', recoverable: false, retry: RETRY.NEVER },
        );
      }
      if (grantedRoleIds.has(idKey)) {
        throw new BuildHalt(
          `roleGrant ${label} resolves to role ${target.roleId}, which roleGrant ${grantedRoleIds.get(idKey)} already targets. `
          + 'Merge them into one entry: two entries can request conflicting depths for one shared Dataverse privilege, and the '
          + 'SDK only detects that within a single call, so the later write would silently win.',
          { phase: 'security', code: 'role-grant-duplicate-target', recoverable: false, retry: RETRY.NEVER },
        );
      }
      grantedRoleIds.set(idKey, label);
      resolvedGrants.push({ grant, label, target });
    }
    for (const { grant, label, target } of resolvedGrants) {
      await runner.run('security', `grant privileges to existing role ${label}`, async () => {
        let applied;
        // Over the boundary, the call is bound to the role admission resolved: a role resolved differently now is refused by the view.
        const index = (spec.roleGrants || []).indexOf(grant);
        const call = boundary ? boundary.roleGrantCall(index, grant, target.name || target.roleId) : null;
        if (call && call.withheld) return 'withheld';
        if (call && !call.sdk) throw new BuildHalt(`roleGrant ${label} was not applied: the build's client cannot send it through a checked view, so nothing was sent.`, { phase: 'security', code: 'grant-view-unavailable', recoverable: false, retry: RETRY.NEVER });
        try {
          const sdk = call ? call.sdk : provision;
          applied = await sdk.addEntityPrivilegesToRole(target.roleId, grant.privileges);
          if (call && call.settle() === false) return 'withheld';
        } catch (caught) {
          const settled = call ? call.settle(caught) : { error: caught };
          if (settled === false) return 'withheld';
          const err = settled.error;
          // Apply-time metadata guards live here: a table that exposes no such access, and the SDK's
          // shared-privilege rule (two tables aliasing to one prv* must request one depth). Both are
          // author errors that only live metadata can detect, so they surface with the SDK's own message.
          throw new BuildHalt(`roleGrant ${label} could not be applied: ${err && err.message ? err.message : err}`, { phase: 'security', code: 'role-grant-failed', recoverable: false, cause: err, retry: retryPolicyFor(err) });
        }
        const n = Array.isArray(applied) ? applied.length : 0;
        // Keyed on the resolved ROLE ID, with the display name carried in the value. Keying on
        // `target.name` collapsed two DIFFERENT roles that share a display name - which the spec
        // gate deliberately allows, because a role is identified by (name, business unit) and the
        // same name in two BUs is two roles. The second grant then overwrote the first in this map,
        // so `--json` consumers saw one grant where two were applied. The id is the identity the
        // apply itself guards on, so it cannot collide.
        result.created.roleGrants[target.roleId] = { roleId: target.roleId, name: target.name, managed: target.managed, privileges: applied || [] };
        // The role is NOT added to the app's solution. A persona role is ours to place; a pre-existing role
        // already lives wherever its owner put it, and adding a foreign (possibly managed) role to this
        // solution would take an ownership decision the author did not ask for. If the role is already a
        // component of this solution, its updated privileges export with it either way.
        return `${n} privilege${n === 1 ? '' : 's'} granted on ${target.name || target.roleId}${target.managed ? ' (managed role)' : ''}`;
      }, WITHHELD_STEP);
    }

    // 7b-bis. Business process flow role grants (`businessProcessFlows[].securityRoles`). #513.
    //
    // Runs in SECURITY, not in the flow phase, for the same reason `forms[].securityRoles` does: a
    // persona's role does not exist until the loop above has run.
    //
    // The target is the flow's BACKING TABLE, not the flow row. Activating a flow makes the platform
    // create an org-owned table, and holding privileges on THAT is what lets a persona run the
    // process. Two things were measured live before this was written (see validateBpfSecurityRoles):
    // the table is organization-owned and every privilege is Global-only, so there is no scope to
    // author; and the public `addEntityPrivilegesToRole` grants on it (the SDK's internal BPF role
    // helper is not on its public surface).
    //
    // The table NAME is taken from `created.bpfBackingTables`, which the flow phase read back from
    // the deployed `workflow.uniquename`. It is only DERIVED from the display name as a last resort:
    // a flow authored elsewhere, or renamed after creation, keeps its original unique name, and
    // granting on the derivation would target a table that does not exist - or one that belongs to
    // something else. The fallback still covers the doubles and older projections that do not carry
    // the field, where the derivation is the correct answer anyway.
    const flowsWithRoles = (spec.businessProcessFlows || []).filter((f) => f && f.securityRoles);
    for (const f of flowsWithRoles) {
      const flowKey = `${String(f.entity).toLowerCase()}|${f.name}`;
      const backingTable = result.created.bpfBackingTables[flowKey] || bpfUniqueName(f.name);
      const label = `flow "${f.name}" (backing table ${backingTable})`;
      // The flow must have been built in THIS invocation, or its backing table may not exist -
      // ACTIVATION is what creates it. Checked BEFORE runner.run and reported through runner.skip,
      // because a value returned from runner.run is not emitted: a silent skip would report a clean
      // build in which nobody can run the process, which is the failure #513 exists to fix.
      // The key mirrors the flow phase's own `${entityLogical}|${flow.name}`.
      const built = result.created.businessProcessFlows[flowKey];
      if (!built) {
        runner.skip('security', `flow roles for ${f.name} (the business-process-flows phase did not run in this invocation, so the backing table may not exist yet)`);
        continue;
      }
      await runner.run('security', `flow roles for ${f.name}`, async () => {
        // Over the boundary, the backing table is the one read back by the workflow id the flow phase built, never a name or a guess.
        const grantedTable = boundary ? await boundary.flowBackingTable(built, f.entity, f.name) : backingTable;
        if (!grantedTable) { boundary.flowWithheld(f.name, f.securityRoles.personas || []); return 'withheld'; }
        // A withheld role's flow grants are withheld with it: each is said, with the keys that persona's call carried, and the flow's step
        // is withheld, never reported as granted.
        const declared = f.securityRoles.personas || [];
        const withheldHere = declared.filter((p) => boundary && boundary.isWithheldPersona(canonicalPersonaName({ persona: p }) || ''));
        for (const p of withheldHere) boundary.flowPersonaWithheld(f.name, p);
        const personas = declared.filter((p) => !withheldHere.includes(p));
        // Case-INSENSITIVE, exactly like the form path immediately below - and for the same reason.
        // `validateBpfSecurityRoles` resolves the persona reference against a LOWERCASED set, so a
        // spec naming "dispatcher" for a persona declared as "Dispatcher" validates clean. A
        // case-sensitive lookup here would then halt at the near-last phase, with a message claiming
        // the persona "has no role in this build" - which is false; it was declared and its role was
        // created. Late halt, wrong diagnosis, half-built app.
        const roleByLower = new Map(Object.entries(result.created.roles || {})
          .map(([name, rr]) => [String(name).trim().toLowerCase(), rr]));
        const roleIds = personas.map((p) => {
          const rr = roleByLower.get(String(canonicalPersonaName({ persona: p }) || '').toLowerCase());
          if (!rr || !rr.roleId) throw new BuildHalt(`${label}: persona '${p}' has no role in this build`, { phase: 'security', code: 'bpf-role-unresolved', recoverable: false, retry: RETRY.NEVER });
          return { persona: p, roleId: rr.roleId };
        });
        let grantedAll = withheldHere.length === 0;
        for (const { persona, roleId } of roleIds) {
          const requests = [{ entity: grantedTable, access: BPF_ROLE_ACCESS, scope: 'organization' }];
          const call = boundary ? boundary.flowCall({ flow: f.name, entity: f.entity, workflowId: built, persona, roleId, requests }) : null;
          if (call && call.withheld) { grantedAll = false; continue; }
          if (call && !call.sdk) throw new BuildHalt(`${label}: could not grant to persona '${persona}': the build's client cannot send it through a checked view, so nothing was sent.`, { phase: 'security', code: 'grant-view-unavailable', recoverable: false, retry: RETRY.NEVER });
          try {
            // Organization scope is not a choice: the backing table is org-owned and its privileges
            // report CanBeGlobal only, so any other depth is rejected by the platform.
            const sdk = call ? call.sdk : provision;
            await sdk.addEntityPrivilegesToRole(roleId, requests);
            if (call && call.settle() === false) grantedAll = false;
          } catch (caught) {
            const settled = call ? call.settle(caught) : { error: caught };
            if (settled === false) { grantedAll = false; continue; }
            const err = settled.error;
            throw new BuildHalt(`${label}: could not grant to persona '${persona}': ${err && err.message ? err.message : err}`, { phase: 'security', code: 'bpf-role-grant-failed', recoverable: false, cause: err, retry: retryPolicyFor(err) });
          }
        }
        if (!grantedAll) return 'withheld';
        result.created.bpfRoleGrants[f.name] = { backingTable: grantedTable, personas };
        return `${roleIds.length} persona(s) granted ${BPF_ROLE_ACCESS.join('/')} on ${grantedTable}`;
      }, WITHHELD_STEP);
    }
    // Every role's access must be on the tables that are there now (grant-recreated.js).
    if (boundary) await boundary.checkTables();
    // Every withheld grant call, said together: the run is incomplete, and nothing after the grants runs.
    if (boundary) boundary.haltIfWithheld();

    // 7b. Offer forms to specific security roles (`forms[].securityRoles`). AB#6648526.
    //
    // This runs in the SECURITY phase, not the forms phase, because a persona's role does not exist
    // until the loop above has run - `forms[]` is built at phase 6, `personas[]` at phase 13.
    //
    // The roles do NOT live in a relationship. MEASURED against a live environment: `systemform`
    // declares no many-to-many relationships and reports
    // `CanBeInManyToMany: { Value: false, CanBeChanged: false }`, there is no `systemformrole`
    // entity, and `role`'s six N:N partners are systemuser / privilege / appmodule / team /
    // application / applicationuser - none of them forms. They live INSIDE `formxml`, as a
    // `<DisplayConditions>` child of `<form>`, which is why only the SDK's dedicated call can write
    // them and why no `associateRecords` shape ever worked.
    //
    // A form with NO DisplayConditions is offered to every role, so this is a RESTRICTION: declaring
    // `securityRoles` narrows a form that was previously universal.
    const formsWithRoles = (spec.forms || []).filter((f) => f && f.securityRoles);
    for (const f of formsWithRoles) {
      const label = `${f.name || f.formType || 'Main'} on ${f.entity}`;
      const formId = result.created.formIds[formIdentityKey(f)];
      if (!formId) {
        // The forms phase did not run in this invocation (`--phases security`, or a --changed-only
        // apply). Skipping is right - silently doing nothing is not, because the author asked for a
        // restriction and its absence is a security-relevant difference.
        runner.skip('security', `form roles for ${label} (form not built in this run \u2014 re-run with the forms phase)`);
        continue;
      }
      await runner.run('security', `form roles for ${label}`, async () => {
        const sr = f.securityRoles;
        const opts2 = {};
        if (sr.everyone === true) opts2.everyone = true;
        else {
          // Personas, not GUIDs: the spec names roles the way an author does, and the build resolves
          // them against the roles it just created. An unresolved name is a HALT, not a warning - a
          // typo would otherwise silently produce a form offered to nobody.
          //
          // Matched CASE-INSENSITIVELY, because the spec gate that pre-checks these names is
          // case-insensitive. A case-sensitive lookup here made `personas: ["dispatcher"]` against a
          // declared `"Dispatcher"` pass validation and then halt in phase 7b - the LAST thing the
          // build does, after every table, form, view, chart, dashboard, page and role already
          // exists. That is precisely the half-built outcome the business-rule skip exists to avoid,
          // and it also falsified this function's own promise that a bad name is caught at the gate.
          //
          // This index is only UNAMBIGUOUS because `personas[]` already rejects two names differing
          // solely by case - a rule that lives elsewhere in app-spec.js and was written for an
          // unrelated reason. Nothing links the two, so form-security-roles.test.js pins it: relax
          // that rule and one of the two roles would silently win here, offering a form to the wrong
          // one with every other test still green.
          const roleByLower = new Map(Object.entries(result.created.roles || {})
            .map(([name, rr]) => [String(name).trim().toLowerCase(), rr]));
          opts2.roleIds = (sr.personas || []).map((p) => {
            const rr = roleByLower.get(String(canonicalPersonaName({ persona: p }) || '').toLowerCase());
            if (!rr || !rr.roleId) {
              throw refusal(`securityRoles names persona "${p}", which this build did not create a role for. Declare it in personas[], or use "everyone": true.`);
            }
            return rr.roleId;
          });
        }
        // Both are PRESERVED by the SDK when omitted, so only send what the author actually set -
        // sending `undefined` would be indistinguishable from "reset it" if that ever changes.
        if (sr.fallbackForm !== undefined) opts2.fallbackForm = sr.fallbackForm;
        if (sr.order !== undefined) opts2.order = sr.order;
        await provision.setFormSecurityRoles(formId, opts2);
        return sr.everyone === true ? 'every role' : `${opts2.roleIds.length} role(s)`;
      });
    }
    await assignFieldSecurityProfiles({ runner, spec, provision, ids: fieldSecurityIds });
  }
}

module.exports = { resolveRoleGrantTarget, roleGrantLabel, securityPhase };
