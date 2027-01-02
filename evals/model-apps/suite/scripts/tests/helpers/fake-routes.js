'use strict';
// Participating Dataverse Web API fakes check first-resource declarations with `admits(path)` before their route patterns.
// This keeps a prefix such as `/^\/roles/` from accepting `/roles_not_a_served_set`. Names other than those declared go to the fake's
// existing unknown-route fallback (404, 501, or throw).
//
// The first resource is the path's first segment up to a key, a parameter list, the next segment or the query:
//   /roles(<id>)/Microsoft.Dynamics.CRM.AddPrivilegesRole   -> roles
//   EntityDefinitions?$select=LogicalName,Privileges         -> EntityDefinitions   (a leading '/' is optional)
//   /WhoAmI()                                                -> WhoAmI
//   /$batch                                                  -> $batch
// compared exactly (case and all), as the product sends it.
//
// Recorded routes and participating fake declarations are checked against the fixture, documented bindings, and successful fixture
// creates. Explicit exceptions are reported separately, not proved. `served` names are checked against the fixture; `unserved`
// names are declared to return 404. `held` (optional, per call) comes from the fake's current state, such as a created set.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors

function firstResource(where) {
  return /^[^/(?]*/.exec(String(where).replace(/^\//, ''))[0];
}

function declareRoutes({ served, unserved = [] }) {
  const servedSet = new Set(served);
  const unservedSet = new Set(unserved);
  for (const name of unservedSet) if (servedSet.has(name)) throw new Error(`fake-routes: '${name}' is declared both served and unserved`);
  return Object.freeze({
    served: Object.freeze([...servedSet].sort()),
    unserved: Object.freeze([...unservedSet].sort()),
    admits(where, held) {
      const name = firstResource(where);
      return servedSet.has(name) || unservedSet.has(name) || Boolean(held && held.has(name));
    },
  });
}

// The declarations of the fakes written inline in a test file, kept here so the route oracle can hold them to the fixture; each test's
// own fake gates on its entry exactly as a shared fake does.
const INLINE_ROUTES = Object.freeze({
  // scripts/tests/features/grant-plan-live-labels.test.js `environment()`: the dry run's reads.
  'grant-plan-live-labels': declareRoutes({ served: ['WhoAmI', 'businessunits', 'roles', 'roleprivilegescollection', 'privileges', 'appmodules', 'EntityDefinitions'], unserved: ['privilegeobjecttypecodeses'] }),
  // scripts/tests/features/privilege-map-admission.test.js `environment()`: grant admission's reads.
  'privilege-map-admission': declareRoutes({ served: ['businessunits', 'roles', 'EntityDefinitions'], unserved: ['privilegeobjecttypecodeses'] }),
  // engine/tests/app-build-grant-admission.test.js `answer()`: the apply's admission reads.
  'app-build-grant-admission': declareRoutes({ served: ['WhoAmI', 'businessunits', 'roles', 'appmodules', 'EntityDefinitions'], unserved: ['privilegeobjecttypecodeses'] }),
});

// The neighbour of each served name (`roles` -> `roles_not_a_served_set`) and each unserved name, sent through one fake's dispatch by
// `send(method, where)` (a path under the API root, with its leading '/'), which answers the status or throws. A neighbour must not get
// a successful answer; an unserved name must get exactly 404. Returns what failed, as text.
const NEIGHBOUR = '_not_a_served_set';
async function declarationProblems(routes, send) {
  const problems = [];
  const statusOf = async (method, where) => {
    try { return await send(method, where); } catch (error) { return `threw: ${String(error && error.message).slice(0, 80)}`; }
  };
  for (const name of routes.served) {
    for (const method of ['GET', 'POST']) {
      const where = `/${name}${NEIGHBOUR}`;
      const status = await statusOf(method, where);
      if (typeof status === 'number' && status >= 200 && status < 300) problems.push(`${method} ${where} answered ${status}`);
    }
  }
  for (const name of routes.unserved) {
    const where = `/${name}?$select=privilegeid,objecttypecode`;
    const status = await statusOf('GET', where);
    if (status !== 404) problems.push(`GET ${where} answered ${status}, not 404`);
  }
  return problems;
}

module.exports = { firstResource, declareRoutes, declarationProblems, INLINE_ROUTES, NEIGHBOUR };
