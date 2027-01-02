'use strict';
// The business unit a persona's role lives in, and the clause that scopes a role query to it.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { FORM_GUID_RE } = require('../../contract/app-spec.js');

// Resolve the business unit a persona's role lives in, so role QUERIES (teardown, verify) scope to the
// SAME (name, BU) identity the SDK uses on create (createPersonaRole keys a role by name WITHIN a BU).
// Returns the explicit `businessUnitId`, else the org ROOT business unit (the SDK's own default - a BU
// with no parent), else NULL when it cannot be resolved. Every current caller treats null as FAIL
// CLOSED and reports the role as missing rather than matching on name alone (teardown
// sdk-teardown.js, verify verify-spec.js, and the roleGrant apply path) - a name-only match could
// touch a same-named role in a DIFFERENT business unit, which for a grant is privilege escalation.
// `q` is a queryRecords fn (the teardown `sdk` or the verify `read`); `cache` memoizes the root-BU
// lookup for the run - as the lookup IN FLIGHT, not its answer: verify resolves several personas' and
// grants' roles at once, and a cache that only held the answer (or a placeholder set before the read
// settled) handed every concurrent caller but the first an unresolved BU, which they all reported as
// "role not found".
async function resolveRoleBusinessUnit(q, businessUnitId, cache = {}) {
  if (businessUnitId && FORM_GUID_RE.test(businessUnitId)) return businessUnitId;
  if (!cache.rootBuLookup) {
    cache.rootBuLookup = (async () => {
      try {
        if (typeof q === 'function') {
          // Root BU has no parent. Mirrors the vendored SDK's own resolveRootBusinessUnit query.
          const rows = await q('businessunit', { select: ['businessunitid'], filter: '_parentbusinessunitid_value eq null', top: 1 });
          const id = rows && rows[0] && rows[0].businessunitid;
          if (id && FORM_GUID_RE.test(String(id))) return String(id);
        }
      } catch { /* best-effort: fall back to a name-only match */ }
      return null;
    })();
  }
  return cache.rootBuLookup;
}

// The `_businessunitid_value eq <guid>` OData clause (Edm.Guid is UNQUOTED) that scopes a role query to a
// business unit. Empty string when the BU is unknown - but no caller reaches that today: every one
// treats an unresolved BU as fail-closed before calling this. `bu` is GUID-validated by
// resolveRoleBusinessUnit, so interpolation is injection-safe.
function roleBuClause(bu) {
  const { odataGuid } = require('../../contract/odata-guid.js');
  return bu ? ` and _businessunitid_value eq ${odataGuid(bu)}` : '';
}

// Whether a business unit is below another one, so not the root: only a role of the root unit can be in a solution. AddSolutionComponent of any other answers (live-verified, for a role made in such a unit)
//   400 { "error": { "code": "0x80048536", "message": "Subcomponent <role id> cannot be added to the solution because the root component Role is missing." } }
// True only when the unit reads back by its own id with a parent; no answer proves nothing, and the role is then treated as one of the root unit, as it always was.
async function isUnitBelow(q, businessUnitId) {
  const { odataGuid } = require('../../contract/odata-guid.js');
  try {
    const [row] = await q('businessunit', { select: ['businessunitid', '_parentbusinessunitid_value'], filter: `businessunitid eq ${odataGuid(businessUnitId)}`, top: 1 });
    return String(row.businessunitid).toLowerCase() === String(businessUnitId).toLowerCase() && FORM_GUID_RE.test(String(row._parentbusinessunitid_value));
  } catch { return false; }
}
// Whether a role read with `_parentrootroleid_value` is a copy: Dataverse gives every unit below a role's own a copy of it, which names the original there (an original names itself) and which nobody can change:
//   400 "Inherited roles cannot be modified ..."
function isCopy(row) {
  const original = String((row && row._parentrootroleid_value) || '');
  return FORM_GUID_RE.test(original) && original.toLowerCase() !== String(row.roleid).toLowerCase();
}
// `original`: the business unit of the role it is a copy of, given only where a build of this app may change that role (build/role-owner.js ownOriginalUnit). Of a role made by hand or by another app's build, building the original
// would stop too, or take the other app's rights away, so only another name is offered.
const copyRefusal = (name, original) => `The role '${name}' in that business unit is Dataverse's copy of the role of that name in a business unit above, and nobody can change a copy. Its people get what the original gives. `
  + `For a role of its own there, give this persona another name.${original ? ` To change the original, which a build of this app made, give this persona the 'businessUnitId' ${original} instead.` : ''}`;
/** What a build says of such a role it made or changed: it is not in the app's solution, so an export does not carry it. */
const notInSolutionLine = (name, businessUnitId, solution) => `persona role '${name}' is in business unit ${businessUnitId}, so it is not in the solution '${solution}': Dataverse takes only roles of the root business unit into a solution. It works here. In another environment, build the app there to get it.`;

module.exports = { resolveRoleBusinessUnit, roleBuClause, isUnitBelow, isCopy, copyRefusal, notInSolutionLine };
