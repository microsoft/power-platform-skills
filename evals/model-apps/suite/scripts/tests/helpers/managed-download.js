'use strict';
// The explicit managed download (download-model-app.js main, --include-managed --managed-manifest <store>) over a test's own wire,
// with the app's read a test's choice. Everything else is the command line's: the engine's app.read over the run's read session
// (made for a managed restore: engine/transport/read-policy.js MANAGED_READ_ADDITIONS), the restore of every declared family
// through that session's reads (scripts/host/app-read-download.js managedRestore), the publication with its last checks of the
// store (host/node/staging.js), and what the command line prints and answers.
//
// Only the read of the app itself (engine/read/model-app.js readModelApp) is replaced: the wires these tests build into model one
// family each (forms, dashboards, rules, flows, views and charts, configuration) and not a whole app, and what a test asserts is what
// the restore makes of a plain download's spec, so the spec the read hands the restore is the test's to choose. The real read of a
// whole app, managed restore included, is held by download-managed-lifecycle.test.js and the managed download goldens
// (download-oracle-managed.test.js).
//
//   const { managedDownload } = require('./helpers/managed-download.js');   // before anything that loads the engine's operations
//   const r = await managedDownload({ request: wire.request, origin, app, out, argv, read: (options) => ({ spec, inventory }) });
//   r.emitted     [{ ok, payload }], what the command line answered
//   r.said        everything it wrote to stderr
//   r.exited      the exit code it asked for, or null
//   r.read        the options the app's read was called with, or null when the run did not reach it
//   r.printed     the not-round-tripped report the app's read printed itself (part of r.said), '' when it printed none
//
// A fake that answers an SDK-style client (`httpClient.get(url, options)` -> `{ status, headers, body }`, helpers/fake-app-build-org.js)
// rather than a transport is handed as `httpClient`, and reached through clientTransport. `validateAppSpec(spec, options)`, when given,
// stands in for host/app-spec.js validateAppSpec for the run: the validation a restored item has to pass in the downloaded spec, so a
// test can make a proved item fail it.
//
// `signIn` answers the sign-in check (host/dataverse-auth.js preflightAuth): by default the account helpers/role-wire.js serves.
//
// `request` is the wire's transport, `request(opts)`, at `origin`. The run's own reads of the app and of the language its titles are
// read in are answered here, as the one app `app` names (id `appId`) in an environment whose base language is `languageCode`;
// every other request reaches the wire, as the run's session made it. `read(options, { pageSink })` answers the app's read, its
// options as the run asked (`pageSink`: the run's staged page tree, as engine/read/page-tree.js stagingPageSink, for a test that
// stages a page as the read would); its `inventory` is what the app holds that a download does not round-trip
// (engine/read/omissions-report.js), reported as the read does.
const modelApp = require('../../../../../../plugins/model-apps/engine/read/model-app.js');
const appSpec = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');

// engine/operations/app-read.js takes readModelApp off this module when it is loaded, so the seam has to be in place before then.
const APP_READ = require.resolve('../../../../../../plugins/model-apps/engine/operations/app-read.js');
if (require.cache[APP_READ]) throw new Error('helpers/managed-download.js must be required before anything that loads the engine\'s operations (download-model-app.js, build-model-app.js)');
const realRead = modelApp.readModelApp;
let current = null;
modelApp.readModelApp = (...args) => (current ? current(...args) : realRead(...args));
// scripts/host/app-read-download.js takes validateAppSpec off host/app-spec.js when it is loaded too.
const realValidate = appSpec.validateAppSpec;
let validating = null;
// A test's stand-in that calls validateAppSpec itself (imported after this module, so this very function) reaches the real one.
appSpec.validateAppSpec = (...args) => {
  const standIn = validating;
  if (!standIn) return realValidate(...args);
  validating = null;
  try { return standIn(...args); } finally { validating = standIn; }
};

const { CALLER } = require('./role-wire.js');
const { main } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { notRoundTrippedReport, notRoundTrippedWarning } = require('../../../../../../plugins/model-apps/engine/read/omissions-report.js');

const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(body) });

// The run's lookups of the app: `uniquename eq '<app>'` (the app named on the command line) and `appmoduleid eq <id>` (its unique name
// once resolved), as engine/read/app-identity.js and engine/operations/app-read.js make them, with the entity set they are read from
// (`EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName` -> { "EntitySetName": "appmodules" }); and the environment's
// base language, `organizations?$select=languagecode&$top=1` (engine/read/navigation-language.js).
function appLookups(request, { app, appId, languageCode }) {
  return async (req) => {
    const url = new URL(req.url);
    const get = String(req.method).toUpperCase() === 'GET';
    if (get && /\/appmodules$/i.test(decodeURIComponent(url.pathname))) {
      return json(200, { value: [{ appmoduleid: appId, uniquename: app }] });
    }
    // Only the set-name lookup: the persona proof reads the same definition with its privileges, which the wire answers.
    if (get && /\/EntityDefinitions\(LogicalName='appmodule'\)$/i.test(decodeURIComponent(url.pathname)) && url.searchParams.get('$select') === 'EntitySetName' && !url.searchParams.has('$expand')) return json(200, { LogicalName: 'appmodule', EntitySetName: 'appmodules' });
    if (get && /\/organizations$/i.test(url.pathname)) return json(200, { value: [{ languagecode: languageCode }] });
    return request(req);
  };
}

// A transport (`request({ method, url, headers, body })` -> `{ statusCode, headers, body }`, the body text) over an SDK-style client.
function clientTransport(client) {
  return async (req) => {
    const method = String(req.method).toLowerCase();
    const raw = req.body == null ? '' : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    const options = { headers: { ...(req.headers || {}) } };
    const r = method === 'get' ? await client.get(req.url, options) : await client[method](req.url, raw ? JSON.parse(raw) : undefined, options);
    return { statusCode: r.status, headers: { 'content-type': 'application/json; odata.metadata=minimal', ...(r.headers || {}) }, body: r.body == null ? '' : JSON.stringify(r.body) };
  };
}

async function managedDownload({ request, httpClient, validateAppSpec, origin, app, appId = '00000000-0000-4000-8000-0000000000a1', languageCode = 1033, out, argv = [], read, connections, stderr: tee, signIn = async () => ({ ok: true, userId: CALLER }) } = {}) {
  const emitted = [];
  const said = [];
  let exited = null;
  let asked = null;
  let printed = '';
  if (!request === !httpClient) throw new Error('managedDownload: pass one of request and httpClient');
  const wire = request || clientTransport(httpClient);
  validating = validateAppSpec || null;
  current = async (_facade, options, extras) => {
    const { warn } = extras;
    asked = options;
    const { inventory = {}, ...rest } = await read(options, { pageSink: extras.pageSink });
    // What readModelApp answers of an app with nothing on it but what the test chose: the not-round-tripped report printed, or, on a
    // managed run (`deferReport`), handed back as its parts for the run to print less what the restore put back.
    const report = options.deferReport ? null : notRoundTrippedReport(inventory, rest.spec, []);
    if (report) {
      printed += notRoundTrippedWarning(report);
      warn(notRoundTrippedWarning(report));
    }
    return {
      ok: true, pages: [], entities: [], webResources: [], droppedSubareas: 0, droppedSubareaDetails: [], notRoundTripped: report, relationships: [], relationshipsSkipped: [],
      publisher: { prefix: 'contoso', resolved: true },
      ...rest,
      ...(options.deferReport ? { deferredReport: { inventory, membershipNotes: [] } } : {}),
    };
  };
  try {
    await main({
      argv: ['--env', origin, '--app', app, '--out', out, ...argv],
      stderr: { write: (text) => { said.push(String(text)); if (tee) tee(String(text)); return true; } },
      exit: (code) => { exited = code; },
      emitResult: (ok, payload) => emitted.push({ ok, payload }),
      preflightAuth: signIn,
      transport: { request: appLookups(wire, { app, appId, languageCode }), getToken: () => 'test-token-0123456789abcdef', sleep: async () => {} },
      ...(connections ? { connections } : {}),
    });
  } finally {
    current = null;
    validating = null;
  }
  return { emitted, said: said.join(''), exited, read: asked, printed };
}

module.exports = { managedDownload };
