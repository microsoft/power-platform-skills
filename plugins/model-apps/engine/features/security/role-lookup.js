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

module.exports = { resolveRoleBusinessUnit, roleBuClause };
