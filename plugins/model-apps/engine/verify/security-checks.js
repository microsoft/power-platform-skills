'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Personas, role grants and business process flow role grants.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { odataLit } = require('../contract/odata.js');
const { SDK_ROLE_MARKER, canonicalPersonaName, bpfUniqueName, BPF_ROLE_ACCESS } = require('../contract/app-spec.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../features/security/role-lookup.js');
const { bpfFilter } = require('../features/process-flows/bpf-def.js');
const { declaredPrivileges, compareRolePrivileges } = require('../features/security/role-privileges.js');
const { boundWorkflowOf } = require('./binding-identity.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { roleMembership } = require('../features/app/app-roles.js'); // every supported route has loaded it before a pass: verify-model-app.js at its top (the build through it), the engine's verify reader

/**
 * Personas, role grants and business process flow role grants.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerSecurity(ctx) {
  const { spec, read, opts, plan, seen } = ctx;

  // Persona security roles. Existence + SDK-ownership is a sufficient content oracle here (unlike the
  // additive view/form checks): the SDK applies a role's privileges with ReplacePrivilegesRole, so an
  // existing role the SDK authored necessarily holds exactly its declared (converged) privilege set -
  // there is no additive-drift path where the role exists but a privilege silently failed to apply. We
  // therefore verify the role exists AND carries the SDK ownership marker (a same-name role someone
  // else built would pass a bare existence check but is NOT the role the security phase authored).
  const roleBuCache = {}; // memoize the root-BU lookup across personas in this verify pass
  let appRoleIdsP;
  // The app's role list, read once per pass at the first persona that asks, through the same promise and the same await, so the pass's
  // other reads interleave with it as they did with the list. Whether it is read for ONE role (app-roles.js roleMembership) is decided
  // there, before anything else: only through the reader the standalone verify admitted, while its appRoleIds is the read it was made
  // with; only for a spec of exactly one persona - counted on the spec itself, as plan.each hands every persona its own one-item list -
  // and only for a role row whose OWN id is a string - its descriptor is read, so a getter on a row is never run early, and a row whose
  // id is no plain string reads the whole list. Any other reader is asked read.appRoleIds() at once, its row untouched, as before.
  const appRoleIds = async (row) => {
    if (!appRoleIdsP) {
      const member = roleMembership.of(read);
      const own = member && Array.isArray(spec.personas) && spec.personas.length === 1 ? Object.getOwnPropertyDescriptor(row, 'roleid') : undefined;
      appRoleIdsP = own && typeof own.value === 'string' && own.value ? member(own.value) : read.appRoleIds();
    }
    return appRoleIdsP;
  };
  // The same table's privilege set, and the same role's privileges, are asked for by several personas,
  // grants and flows. Each is read once per pass (a failed read is remembered with it, which is how every
  // caller already treats a failure: a finding, never a pass).
  const readPerKey = (fn) => {
    const answers = new Map();
    return (key) => {
      const k = String(key).trim().toLowerCase();
      if (!answers.has(k)) answers.set(k, Promise.resolve().then(() => fn(key)));
      return answers.get(k);
    };
  };
  const entityPrivilegesOf = readPerKey((entity) => read.entityPrivileges(entity));
  const rolePrivilegesOf = readPerKey((roleId) => read.rolePrivileges(roleId));
  plan.each(spec.personas || [], async ({ add }, personas) => {
  for (const p of personas) {
    const roleName = canonicalPersonaName(p); // trimmed - matches the SDK's created name
    if (!roleName) continue;
    let row;
    try {
      // Roles table (logical `role`); exact-match name literal, scoped to the persona's business unit
      // (explicit, else the org root BU) so a same-named marker role in a DIFFERENT BU can't false-pass
      // the check. FAIL CLOSED if the BU can't be resolved: report the role missing rather than fall back
      // to a name-only match that could pass on the wrong BU's role. Best-effort on a reader without role
      // support (no queryRecords): `row` stays undefined and the check fails loudly as "missing".
      const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), p.businessUnitId, roleBuCache);
      if (bu) {
        const rows = await read.queryRecords('role', { select: ['roleid', 'description', 'ismanaged'], filter: `name eq '${odataLit(roleName)}'${roleBuClause(bu)}`, top: 5 });
        row = (rows || []).find((r) => r.ismanaged !== true && (r.description || '') === SDK_ROLE_MARKER);
      }
    } catch { row = undefined; }
    if (row && seen) seen.roles.set(roleName.toLowerCase(), row);
    add('role', roleName, row, row ? '' : 'persona security role not found (or its business unit could not be resolved)');

    if (row && p.appAccess !== false && typeof read.appRoleIds === 'function') {
      let res = null;
      try { res = await appRoleIds(row); } catch (e) { res = { ok: false, reason: (e && e.message) || String(e) }; }
      if (!res || res.ok !== true) {
        add('app-role', roleName, false, `could not read appmoduleroles_association rows: ${(res && res.reason) || 'unknown'}`);
      } else {
        const ids = new Set((res.roleIds || []).map((id) => String(id).toLowerCase()));
        // A role on a page that was read is associated; one that is not, while the list stopped short (`incomplete`), may be on a page
        // that could not be read - still a failure, but not reported as "not associated".
        const why = res.incomplete
          ? `the app's role list could not be read in full (${res.incomplete}), so this role could not be confirmed as associated to the app module`
          : 'persona role is not associated to the app module, so the app may not appear for users with this role';
        add('app-role', roleName, ids.has(String(row.roleid).toLowerCase()), ids.has(String(row.roleid).toLowerCase()) ? '' : why);
      }
    }

    // Privilege depth check - reader-gated (see `entityRelationships` / `commandBar` above for the
    // same pattern), so an existence-only reader behaves exactly as before. Proving the role ROW
    // exists says nothing about what it GRANTS: a role created with the wrong access, or one whose
    // privilege write failed after the row landed, verified clean until this check existed.
    // SUBSET semantics - see engine/features/security/role-privileges.js for why equality would be wrong.
    if (row && typeof read.rolePrivileges === 'function' && typeof read.entityPrivileges === 'function') {
      const declared = declaredPrivileges(p);
      let actual = null;
      try {
        actual = await rolePrivilegesOf(row.roleid);
      } catch { actual = null; }
      if (!Array.isArray(actual)) {
        // Fail CLOSED: an unreadable role is not a role we can call correct.
        add('role-privileges', roleName, false, 'could not read the role\'s privileges');
      } else {
        const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
        const entityPrivileges = new Map();
        for (const entity of new Set(declared.map((d) => d.entity))) {
          try {
            const privs = await entityPrivilegesOf(entity);
            if (Array.isArray(privs)) entityPrivileges.set(entity, privs);
          } catch { /* left absent -> reported as a finding by compareRolePrivileges */ }
        }
        const cmp = compareRolePrivileges(declared, entityPrivileges, actualByPrivilegeId);
        const detail = cmp.ok
          ? `${declared.length} declared privilege(s) held`
          : cmp.missing.map((m) => `${m.entity}.${m.access}: ${m.reason}`).join('; ');
        add('role-privileges', roleName, cmp.ok, detail);
      }
    }
  }
  });

  // Role grants (`roleGrants[]`) - privileges ADDED to a pre-existing role. AB#6686429.
  //
  // Verified with the SAME subset comparison as personas, and for a stronger reason: unlike a persona
  // role (converged by ReplacePrivilegesRole, so existence implies content), a grant is ADDITIVE onto a
  // role we do not own. Nothing else proves the grant landed - the role existed before and still exists
  // whether or not the privileges were added. A subset check is exactly right here: every privilege the
  // role holds beyond the declared set is somebody else's and must never be a finding.
  //
  // Deliberately NOT checked: the SDK ownership marker. The role belongs to someone else by definition.
  plan.each(spec.roleGrants || [], async ({ add }, grants) => {
  for (const g of grants) {
    const declaredName = typeof g.role === 'string' ? g.role.trim() : '';
    const label = declaredName || String(g.roleId || '?');
    let row;
    try {
      if (g.roleId) {
        const rows = await read.queryRecords('role', { select: ['roleid', 'name'], filter: `roleid eq ${odataGuid(g.roleId)}`, top: 1 });
        row = (rows || [])[0];
      } else {
        // Same fail-closed BU scoping as the apply path: a name-only fallback could verify against a
        // same-named role in another business unit and report a grant that never happened as held.
        const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), g.businessUnitId, roleBuCache);
        if (bu) {
          const rows = await read.queryRecords('role', { select: ['roleid', 'name'], filter: `name eq '${odataLit(declaredName)}'${roleBuClause(bu)}`, top: 5 });
          row = (rows || []).length === 1 ? rows[0] : undefined; // ambiguity is not proof
        }
      }
    } catch { row = undefined; }
    add('role-grant', label, row, row ? '' : 'the role named by this roleGrant was not found (or its business unit could not be resolved, or the name is ambiguous)');
    if (!row || typeof read.rolePrivileges !== 'function' || typeof read.entityPrivileges !== 'function') continue;
    // `declaredPrivileges` folds in an `appmodule` read for a persona; a roleGrant grants exactly what it
    // declares and must not imply app access, so the triples are flattened here instead of reusing it.
    const declared = [];
    for (const pr of g.privileges || []) {
      for (const a of pr.access || []) declared.push({ entity: String(pr.entity || '').toLowerCase(), access: String(a), scope: pr.scope || 'user' });
    }
    let actual = null;
    try {
      actual = await rolePrivilegesOf(row.roleid);
    } catch { actual = null; }
    if (!Array.isArray(actual)) {
      add('role-grant-privileges', label, false, 'could not read the role\'s privileges');
      continue;
    }
    const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
    const entityPrivileges = new Map();
    for (const entity of new Set(declared.map((d) => d.entity))) {
      try {
        const privs = await entityPrivilegesOf(entity);
        if (Array.isArray(privs)) entityPrivileges.set(entity, privs);
      } catch { /* left absent -> reported as a finding by compareRolePrivileges */ }
    }
    const cmp = compareRolePrivileges(declared, entityPrivileges, actualByPrivilegeId);
    add('role-grant-privileges', label, cmp.ok, cmp.ok
      ? `${declared.length} granted privilege(s) held`
      : cmp.missing.map((m) => `${m.entity}.${m.access}: ${m.reason}`).join('; '));
  }
  });

  // Business process flow role grants (`businessProcessFlows[].securityRoles`). #513.
  //
  // Verified on the flow's BACKING TABLE, not on the flow row: activation creates an org-owned table
  // named `bpfUniqueName(flow.name)` (live-measured), and holding privileges on it is what lets a
  // persona run the process. Subset semantics as everywhere else - a persona legitimately holds far
  // more than this one grant.
  plan.each(spec.businessProcessFlows || [], async ({ add, unverified }, flows) => {
  for (const f of flows) {
    if (!f || !f.securityRoles || !Array.isArray(f.securityRoles.personas)) continue;
    if (typeof read.rolePrivileges !== 'function' || typeof read.entityPrivileges !== 'function') continue;
    // READ the deployed unique name, do not derive it. A flow authored in Maker, or one renamed
    // after creation, keeps a `uniquename` unrelated to its display name - and that name IS the
    // backing table. Verifying against the derivation would report a real grant as missing, or (if
    // an unrelated table happens to hold the derived name) PASS while the actual flow is ungranted,
    // which is the worse of the two. Falls back to the derivation only when the row cannot be read,
    // where it remains correct for anything this tool created.
    // See https://learn.microsoft.com/en-us/power-automate/developer/business-process-flows-code
    //
    // Three outcomes, kept apart because two of them used to collapse into one. A successful query
    // returning NO ROWS means the flow does not exist - it was never created, or never activated -
    // and the derivation must NOT be used then: `bpfUniqueName(f.name)` could coincide with an
    // unrelated table, whose privileges would verify clean and report a PASS for a flow that is
    // absent. That is the one direction this check exists to prevent. A read that THREW is different:
    // we could not look, so the derivation stands and the privilege read below fails closed anyway.
    let backingTable = bpfUniqueName(f.name);
    let flowMissing = false;
    // A DECLARED flow is the row the presence check above holds it to (boundWorkflowOf), read here by its id, as the build grants its
    // roles on the backing table of its settled row (sdk-build.js): a same-named flow found by name has another table, whose grants
    // would prove nothing about this one. A binding the store cannot settle, a pending attempt that names no row, and a read that
    // fails, answers another row or does not carry the row's stored backing table are unverified, never checked on a table found by
    // name or derived from it.
    const boundFlow = boundWorkflowOf(opts.managedManifest, 'bpf', `${String(f.entity).toLowerCase()}/${f.name}`, f.reconcile === 'declared');
    if (boundFlow) {
      if (!boundFlow.id) {
        unverified.push(`bpf-roles:${f.name} (${boundFlow.open || 'an earlier build\'s change of it is still waiting to be proved, and the store does not name its row, so it is not looked up by name'})`);
        continue;
      }
      const want = String(boundFlow.id).toLowerCase().replace(/^\{|\}$/g, '');
      let list;
      try {
        list = Array.from((await read.queryRecords('workflow', { select: ['workflowid', 'uniquename'], filter: `workflowid eq ${odataGuid(boundFlow.id)}`, top: 1 })) || []);
      } catch (e) {
        unverified.push(`bpf-roles:${f.name} (its bound row ${boundFlow.id} could not be read: ${diagnosticText((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200)})`);
        continue;
      }
      const row = list.find((w) => w && String(w.workflowid || '').toLowerCase().replace(/^\{|\}$/g, '') === want);
      if (!row && list.length) { unverified.push(`bpf-roles:${f.name} (the read of its bound row ${boundFlow.id} answered another row)`); continue; }
      if (!row) {
        add('bpf-roles', f.name, false, `its bound row ${boundFlow.id} is not there, so its backing table cannot be identified and no role grant on it can be verified`);
        continue;
      }
      // The build grants a declared flow's roles only on the backing table its row STORES (a table's logical name), never on one
      // derived from the display name (an adopted or renamed flow keeps another), and stops when that name cannot be read
      // (sdk-build.js bpf-backing-unproved). A row read without a usable stored name proves nothing about where the grants are.
      const stored = typeof row.uniquename === 'string' ? row.uniquename.toLowerCase() : '';
      if (!/^[a-z][a-z0-9_]{0,127}$/.test(stored)) {
        unverified.push(`bpf-roles:${f.name} (its bound row ${boundFlow.id} was read without the name of its backing table, so no role grant on it can be verified)`);
        continue;
      }
      backingTable = stored;
    } else {
      try {
        const rows = await read.queryRecords('workflow', {
          select: ['workflowid', 'uniquename'],
          filter: bpfFilter(f.name, String(f.entity).toLowerCase()),
          orderBy: 'createdon asc',
          top: 5,
        });
        const row = rows && rows[0];
        if (!row) flowMissing = true;
        else if (row.uniquename) backingTable = String(row.uniquename).toLowerCase();
        // A row WITHOUT a uniquename keeps the derivation: the flow demonstrably exists, so the
        // derived name is the best available answer for anything this tool created.
      } catch { /* could not look - keep the derivation; the privilege read below fails closed */ }
    }
    if (flowMissing) {
      add('bpf-roles', f.name, false,
        `no business process flow named '${f.name}' exists on '${String(f.entity).toLowerCase()}', so its backing table cannot be identified and no role grant on it can be verified`);
      continue;
    }
    let privs = null;
    try {
      privs = await entityPrivilegesOf(backingTable);
    } catch { privs = null; }
    if (!Array.isArray(privs)) {
      // Fail CLOSED: an unreadable backing table is not proof the grant landed. It also catches the
      // realistic case that the flow never activated, so the table does not exist at all.
      add('bpf-roles', f.name, false, `could not read privileges for the flow's backing table '${backingTable}' \u2014 it is created by ACTIVATION, so this also means the flow may not be active`);
      continue;
    }
    for (const personaName of f.securityRoles.personas) {
      // Resolve the reference to the persona's CANONICAL name, case-insensitively - the validator
      // accepts a case-mismatched reference, and the deployed role carries the persona's own casing.
      // Querying `name eq '<as written>'` would miss it and report a real grant as missing.
      const declaredPersona = (spec.personas || []).find((p) => String(canonicalPersonaName(p) || '').toLowerCase() === String(personaName).trim().toLowerCase());
      const roleName = String((declaredPersona && canonicalPersonaName(declaredPersona)) || personaName).trim();
      let row;
      try {
        const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), declaredPersona && declaredPersona.businessUnitId, roleBuCache);
        if (bu) {
          const rows = await read.queryRecords('role', { select: ['roleid', 'description', 'ismanaged'], filter: `name eq '${odataLit(roleName)}'${roleBuClause(bu)}`, top: 5 });
          row = (rows || []).find((r) => r.ismanaged !== true && (r.description || '') === SDK_ROLE_MARKER);
        }
      } catch { row = undefined; }
      if (!row) { add('bpf-roles', `${f.name} / ${roleName}`, false, 'persona role not found'); continue; }
      let actual = null;
      try { actual = await rolePrivilegesOf(row.roleid); } catch { actual = null; }
      if (!Array.isArray(actual)) { add('bpf-roles', `${f.name} / ${roleName}`, false, "could not read the role's privileges"); continue; }
      const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
      const declared = BPF_ROLE_ACCESS.map((access) => ({ entity: backingTable, access, scope: 'organization' }));
      const cmp = compareRolePrivileges(declared, new Map([[backingTable, privs]]), actualByPrivilegeId);
      add('bpf-roles', `${f.name} / ${roleName}`, cmp.ok, cmp.ok
        ? `${declared.length} privilege(s) held on ${backingTable}`
        : cmp.missing.map((m) => `${m.access}: ${m.reason}`).join('; '));
    }
  }
  });
}

module.exports = { registerSecurity };
