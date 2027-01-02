'use strict';
// The verification of a deployed app, for a spec app.verify accepted (engine/operations/app-verify.js): the workspace check, the reads and
// the comparison, the optional component inspection, and the disposal of what the run opened - in that order, whatever fails. It prints
// nothing but its warnings (through `warn`) and answers { report, components }: `report` is the comparison pass's, `components` the
// --inspect-components answer (undefined without it).
//
// Every machine effect - the workspace folder, the HTTP client and its token, the throwaway SDK workspaces, the page backend, the workspace
// records, the comparison pass itself - is the host's, through the environment port (engine/contract/app-verify-ports.js). The run takes
// exactly those members first, before its first effect, so a host that leaves one out is refused by name (PORT_MISSING) with nothing sent.
// No Node built-in, no ambient read, no module state.

const { takePorts } = require('../support/required-ports.js');
const { VERIFY_RUN_PORTS, READER_HOST_MEMBERS } = require('../contract/app-verify-ports.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { leftOnDiskWarning } = require('../support/left-on-disk.js');
const { componentTargetsFor } = require('./component-targets.js');
const verifyReader = require('./verify-reader.js'); const { PAGE_READS_END_WAIT_MS } = verifyReader; // its createVerifyReader is taken when a run reads, not at --help
const { roleMembership } = require('../features/app/app-roles.js'); // already loaded by verify-reader.js above, so this loads nothing

// Each member as a function of the `environment` group (the run calls it with the port as its receiver, as a call through the port did).
const RUN_PORTS = Object.freeze(Object.fromEntries(VERIFY_RUN_PORTS.map((member) => [`environment.${member}`, null])));
const READER_PORTS = Object.freeze(Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, null])));

// Runs the inspection with the run's SDK (GETs of the tables' `appaction` rows only) and answers what verify prints: `ok`,
// the counts and one line per control that did not pass. It never throws: an inspection that cannot run is a failed
// requested check, reported by its code and HTTP status (findingOf - never the service's words). The helper is loaded only
// here, so a verify without the flag reads nothing it did not read before.
async function inspectComponents(sdk, spec) {
  const commands = componentTargetsFor(spec);
  if (!commands.length) return { ok: true, summary: { pass: 0, fail: 0, unverified: 0 }, problems: [], note: 'the spec declares no command controls, so there was nothing to inspect' };
  const { verifyFeatures, describeFeatureCheck } = require('./feature-verify.js');
  try {
    const fv = await verifyFeatures(sdk, { commands, dashboards: [] });
    return { ok: fv.ok, summary: fv.summary, problems: fv.checks.filter((c) => c.status !== 'pass').map(describeFeatureCheck) };
  } catch (err) {
    const { findingOf } = require('../support/readonly-operations.js');
    const f = findingOf(err, 'INSPECTION_FAILED');
    return { ok: false, summary: null, problems: [`UNVERIFIED component inspection could not run: ${f.code}${f.statusCode !== undefined ? ` (HTTP ${f.statusCode})` : ''}: ${f.message}`] };
  }
}

/**
 * @param {{ env: string, spec: object, specPath: string, workspaceDir: string, languageCode?: number, inspectComponents?: boolean }} args
 * @param {{ warn: (message: string) => void, auth?: object }} context `auth` goes to clientAuth as it is, and its answer to openClient
 * @param {object} environment the environment port (VERIFY_RUN_PORTS)
 */
async function verifyDeployment(args, context, environment) {
  // The ports first - the environment's members, then the reader host it answers, each read once - before the arguments are read or
  // anything is done; the reader is handed what was taken here.
  const host = takePorts('verify', { environment }, RUN_PORTS).environment;
  const readerHost = takePorts('verify: the reader host', host.readerHost(), READER_PORTS);
  const { env, spec, specPath, workspaceDir, languageCode, inspectComponents: inspect } = args;
  const { warn, auth } = context;
  // The auth the run's HTTP client takes, made by the host now - once the host is ready and before the workspace is looked at - where a
  // host that turns the run's tokens into its client's token getter has always made that getter.
  const clientAuth = host.clientAuth(auth || {});
  // Only the build's baseline is READ from the workspace, so nothing is created: a folder that does not exist (or cannot be
  // inspected) is simply one with no baseline. A LINK at the folder is still refused, as everywhere else the plugin
  // takes a workspace - the baseline would be read from wherever the link points.
  try {
    host.checkWorkspace(workspaceDir);
  } catch (err) {
    if (!(err && err.reason === 'uninspectable')) throw host.workspaceRefusal(err);
  }
  // The one request this run sends once whatever answers it is the translation export: a long action, which a re-send would run a second
  // time (the host's client knows it).
  const httpClient = host.openClient(env, clientAuth);
  // The SDK works in a throwaway workspace, never the app folder's `.maker-workspace`: verify must run against any environment the app
  // is deployed to, whichever one that folder was built against.
  const session = await host.openSession(env, httpClient, 'verify-');
  let r;
  let components;
  let genpage;
  try {
    // The page backend works in a throwaway workspace of its own, made when the first page is read (an app with no pages makes none) - not
    // in this run's. A page read the pass gave up on can still be running when the pass ends, and only a workspace the backend made itself is
    // one it can close: through its dispose() that read can neither write into the folder once it is removed nor put it back.
    // The run's HTTP client is shared, so the Azure CLI token is too.
    genpage = host.openPageBackend(env, { httpClient });
    // The spec's baseline for this environment and app, when the workspace has one: an icon the build
    // kept because it was changed in the designer since then is not a failure (AB#6726727). It is keyed by
    // environment, so a folder built against another one yields none.
    const baselineSpec = host.readBaseline(workspaceDir, { environment: host.environmentOrigin(env), appUniqueName: appUniqueName(spec) }) || undefined;
    // The managed bindings recorded in the same workspace for this environment, app and solution, read only: a bound view or chart is held
    // to its bound id by a fresh read, a bound declared form to its declaration and last proof (with the group's consumer state), a bound
    // declared dashboard, business rule or business process flow likewise, and a pending or unusable group is listed as unverified.
    const managedManifest = spec.solution && spec.solution.uniqueName
      ? host.readVerifyManifest({ workspaceDir, environment: host.environmentOrigin(env), appUniqueName: appUniqueName(spec), solutionUniqueName: spec.solution.uniqueName })
      : undefined;
    // `appDir`: a web resource's `contentPath` is read relative to the spec's folder, as the build reads it, to compare its content.
    // The reader is admitted as this run's own (engine/features/app/app-roles.js roleMembership): a spec with one persona then asks
    // whether that persona's role is on the app's role list, which keeps one id where the whole list kept every one.
    r = await host.verifySpec(spec, roleMembership.admit(verifyReader.createVerifyReader(session.sdk, appUniqueName(spec), { genpage, workspaceDir, commandStateClient: httpClient, isolatedReader: host.isolatedReader(env, { httpClient }) }, readerHost)), { baselineSpec, languageCode, appDir: host.specFolder(specPath), managedManifest });
    // What is there and to be known about, but no failure of this command: said with its other warnings, on stderr and in the result.
    const warned = ((r && r.checks) || []).filter((c) => c.warning);
    for (const c of warned) warn(`${c.kind}: ${c.name} \u2014 ${c.warning}`);
    if (warned.length) r = { ...r, checks: r.checks.map(({ warning, ...c }) => c) };
    // Only when asked, and before the SDK's workspace is disposed below.
    if (inspect === true) components = await inspectComponents(session.sdk, spec);
  } finally {
    // Before the result is printed: the command's result ends the process, so a cleanup placed after it never ran.
    // The backend first, and awaited: a page read the pass gave up on can still be running, and its workspace is closed and removed once the storage
    // calls it had under way have settled - so nothing it does later can put the page's source back in the temp directory. dispose() joins the cleanup
    // the reader's end of the page reads started and gave up waiting for, so this answers only once every workspace is gone - or, at the bound, says
    // which is not (a backend that cannot answer must not hold the process for ever, and must not be reported as done while a page's source is on disk).
    try {
      if (genpage && typeof genpage.dispose === 'function') {
        const leftOnDisk = leftOnDiskWarning(await genpage.dispose({ waitMs: PAGE_READS_END_WAIT_MS }));
        if (leftOnDisk) warn(leftOnDisk);
      }
    } catch { /* best-effort */ }
    session.dispose();
  }
  return { report: r, components };
}

module.exports = { verifyDeployment, inspectComponents };
