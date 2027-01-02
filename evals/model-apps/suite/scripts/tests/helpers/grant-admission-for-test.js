'use strict';
// TEST CODE — the REPLAY HARNESS: the read-only grant admission a test that drives the build directly runs first, as the apply command
// does (engine/build/apply-run.js), and the route that then runs the build body on the test's own clients. The admission is the
// product's own (engine/build/grant-admission.js admitSecurity, which alone mints a decision) over the test's own HTTP client (so it sends
// the GET requests a maker's apply sends), the maker's exact `--authorize grant:role:…` keys (`authorize`) and the environment the build
// writes to. A grant on a table this invocation has not created needs its key. The production entry pair has no such route (it runs
// only what its invocation's root sealed: engine/build/entry-pair.js), and the ambient entry refuses an apply that grants, so the body
// is called here as the ambient entry calls it — the writer's ports and default makers of the product's composition (host/sdk-build.js)
// — but as an invocation of this harness's own, whose `admitted` set holds the decision it admitted. The writer's backstops then check
// that decision as they check the apply command's (engine/build/grant-admission.js requireAdmission).
// Loaded only for a spec that declares a persona or a role grant: a test of a spec that grants nothing never reaches the admission, as
// the apply command's build does not.
const admission = () => require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
const { takeWriterPorts, takeWriterDefaults } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');

/**
 * The build body run as the ambient entry runs it (engine/build/entry-pair.js entriesOver), as one invocation of this harness: its
 * latches are its own, and its `admitted` set holds only `admitted` (none, for a test of the backstop). Answers the runner.
 * @param {object[]} [admitted] the decisions admission minted for this invocation
 * @returns {(spec: object, opts: object) => Promise<object>}
 */
function replayBody(admitted = []) {
  const { runSdkBuild } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
  const host = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const invocation = Object.freeze({ protectedHookups: new WeakMap(), spentAcks: new WeakSet(), admitted: new WeakSet(admitted) });
  let ports;
  let defaults;
  return (spec, opts = {}) => {
    if (ports === undefined) ports = takeWriterPorts('runSdkBuild', host.nodeWriterPorts());
    if (defaults === undefined) defaults = takeWriterDefaults('runSdkBuild', host.nodeWriterDefaults);
    return runSdkBuild(spec, { ...opts }, undefined, undefined, ports, invocation, defaults);
  };
}
const declaresGrants = (spec) => Boolean(spec && ((spec.personas || []).length || (spec.roleGrants || []).length));

// The admission's `read` answers `{ status, data }` for a Web API path without its leading slash, as engine/build/apply-run.js's
// dataverseRead does (under the version engine/transport/request-port.js sends, api/data/v9.0); the client answers `{ status, body }`
// for an absolute URL. A reader's request headers go out as apply-run.js sends them (its own extra headers).
const readOver = (client, origin) => async (apiPath, options) => {
  const answer = await (options && options.headers
    ? client.get(`${origin}/api/data/v9.0/${apiPath}`, { headers: { ...options.headers } })
    : client.get(`${origin}/api/data/v9.0/${apiPath}`));
  return { status: answer.status, data: answer.body };
};

/**
 * Admit `spec`'s grants as the apply command does, when the apply would run its security phase. Answers the options the build is handed
 * (with the pair's handle and the environment it was admitted for) and the runner to hand them to, or the refusal the command line prints.
 * @param {object} spec the App Spec
 * @param {object} opts the build's options (`apply`, `phases`), and `firstBuild`, the workspace's record of its first build as the entry pair hands it
 * @param {{ get(url: string): Promise<{ status: number, body: any }> }} client the test's HTTP client over its fake org
 * @param {string} origin the fake org's origin
 * @param {string[]} [authorize] the `grant:role:…` keys the maker passed
 * @returns {Promise<{ opts: object, runBuild?: (spec: object, opts: object) => Promise<object>, takes?: string[] } | { refusal: object }>} `takes`: what the command prints before it writes
 */
async function admitForTest(spec, opts, client, origin, authorize = []) {
  if (!opts.apply || !declaresGrants(spec)) return { opts };
  const { needsAdmission } = admission();
  if (!needsAdmission(spec, opts.phases)) return { opts };
  const read = readOver(client, origin);
  const answer = await admission().admitSecurity(spec, {
    read,
    callerId: async () => { const who = await read('WhoAmI'); return who && who.data ? who.data.UserId : undefined; },
    approved: new Set(authorize),
    brand: {},
    environment: origin,
    ...(opts.firstBuild ? { firstBuild: opts.firstBuild } : {}),
  });
  if (!answer || !answer.verdict) return { refusal: answer && answer.refusal };
  return {
    opts: { ...opts, firstBuild: undefined, env: origin, ...(authorize.length ? { authorizedRoleGrants: new Set(authorize) } : {}), grantAdmission: answer.verdict },
    runBuild: replayBody([answer.verdict]),
    takes: answer.takes,
  };
}

module.exports = { admitForTest, replayBody };
