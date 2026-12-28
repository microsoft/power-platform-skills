'use strict';
// Whether the view at a kept id is the view an earlier run's create sent, decided from reads alone (ordinary-view-continuation.js).
//
// WHY. A rerun sent the kept create at its original id and the SDK settled it - answered 201, or met by the platform's 412 and adopted
// as the exact view sent - but the record that says so could not be saved. The workspace then holds a clean, synced copy at that id,
// which proves nothing by itself: a synced copy is what a fetch leaves too, and after an adoption it is the server's projection, whose
// hash is not the draft's. Pushing it again would send an update, and previewing it would judge that update. What is judged here is the
// CREATE the earlier run drafted, by the SDK's own create judge - the one its push runs on a 412 - and nothing is written to get there.
//
// HOW. One fresh SDK over bounded memory (nothing on disk, nothing kept), over the build's own client wrapped to send GETs only, with the
// build's origin and authoring language and no solution header (the provision SDK has none). It lays the original draft out again at the
// kept id - only to compare: its fingerprint must be the one the earlier run recorded - and asks previewPush('view', id), which, for a
// create under `createRecovery: 'adoptExact'`, reads the row at that id and runs the native judge of sent content, id, token and solution
// membership. Only "exists, eligible for adoption, and nothing unevaluated but the create's own answer" is proof. It proves the content
// at the id, not who wrote it - the record says who sent it. Disposed in `finally`, whatever happened.
//
// THE SDK is the host's (`makerSdk`, the writer's port of that name, engine/ports/writer.js: { load() } answering the maker SDK module,
// whose createMakerSdk is used). It is loaded only once a client is there to read with - the point the module required it at before it
// took it as a port - so a build that never reaches the proof never loads it. The port itself is taken at entry: a host that hands none
// is refused (PORT_MISSING) before anything is read.
const { canonicalJson, normalizeGuid } = require('../../contract/canonical.js');
const { sha256 } = require('../../support/hash.js');
const { readOnlyHttpClient } = require('../../support/readonly-operations.js');
const { createMemoryStorage } = require('../../support/memory-storage.js');
const { disposeSdk } = require('../../transport/sdk-lifetime.js');
const { takePorts } = require('../../support/required-ports.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// Far above one view's artifact and metadata, far below what a process would notice.
const LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxEntries: 4096 });
const ELIGIBLE = 'PREVIEW_CREATE_ADOPTION_ELIGIBLE';

// The preview proves a create's id taken by reading it by key from the collection:
//   GET .../savedqueries?$select=savedqueryid&$filter=savedqueryid%20eq%20<id>      200 { "value": [ ... ] }
// and a plain collection read does not list a view that was saved but never published - the very view a stopped rerun leaves. So that
// one exact read is sent to the saved layer instead, the same query against RetrieveUnpublishedMultiple, whose answer is the server's
// own; no answer is made up here. So is the read of the view by its id, for its version, which answers 404 before the first publish
// (live-verified), as named-artifacts.js readingSaved does:
//   GET .../savedqueries(<id>)?$select=savedqueryid
// Every other request passes as it came.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple
function savedLayerProbe(client, id) {
  const probe = `/savedqueries?$select=savedqueryid&$filter=savedqueryid%20eq%20${id}`;
  const saved = `/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid&$filter=savedqueryid%20eq%20${id}`;
  const row = `/savedqueries(${id})?$select=savedqueryid`;
  const savedRow = `/savedqueries(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid`;
  const asked = (url) => { for (const [plain, instead] of [[probe, saved], [row, savedRow]]) if (url.endsWith(plain)) return url.slice(0, -plain.length) + instead; return url; };
  return { get: (url, options) => client.get(typeof url === 'string' ? asked(url) : url, options) };
}

// What the preview found, in the maker's words, or null when it is the proof.
function judged(preview, id) {
  const p = preview && typeof preview === 'object' ? preview : {};
  const refusals = Array.isArray(p.refusals) ? p.refusals : [];
  const warnings = Array.isArray(p.warnings) ? p.warnings : [];
  if (refusals.length) return `the saved view differs from the view that run sent (${refusals.map((f) => f.message).join('; ')})`;
  const proved = p.type === 'view' && normalizeGuid(p.id) === id && p.action === 'create' && p.concurrency && p.concurrency.verdict === 'exists'
    && warnings.some((w) => w && w.code === ELIGIBLE) && canonicalJson(p.notEvaluated) === canonicalJson(['createAnswer']);
  if (proved) return null;
  const failed = ((p.concurrency && p.concurrency.observations) || []).filter((o) => o && o.status === 'readFailed').map((o) => `${o.guard} read: ${o.detail}`);
  const unread = Array.isArray(p.notEvaluated) ? p.notEvaluated.filter((n) => n !== 'createAnswer') : [];
  return `the reads of that ID did not prove it is the view that run sent (${[...failed, ...(unread.length ? [`not evaluated: ${unread.join(', ')}`] : []), `verdict ${(p.concurrency && p.concurrency.verdict) || 'none'}`].join('; ')})`;
}

/**
 * @param {{client: object, env: string, language?: number, def: object, id: string, draftSha256: string, makerSdk: {load(): object}}} args -
 *   `client` the build's provision HttpClient, `def` the view definition this build resolved, `id` the kept id, `draftSha256` the
 *   fingerprint of the draft the earlier run made, `makerSdk` the port that loads the maker SDK module.
 * @returns {Promise<string|null>} null when the row at `id` is proved the view that run's create sent, else why not.
 */
async function proveViewCreate(args) {
  // The port first, read once and before the job: no argument, a missing or null `makerSdk`, or one whose getter throws is refused by
  // name (PORT_MISSING) with nothing of the job read - not even a `client` getter - and the getter's own error never escapes.
  const ports = takePorts('proveViewCreate', args, { makerSdk: ['load'] });
  const { client, env, language, def, id, draftSha256 } = args;
  if (!client || typeof client.get !== 'function') return 'the build has no client to read that ID with';
  const { createMakerSdk } = ports.makerSdk.load();
  const ro = readOnlyHttpClient(savedLayerProbe(client, id));
  let sdk = null;
  try {
    sdk = createMakerSdk({ workspaceStorage: createMemoryStorage(LIMITS), instanceUrl: env, httpClient: ro.client, createRecovery: 'adoptExact', ...(language ? { languageCode: language } : {}) });
    await sdk.initWorkspace();
    const made = await sdk.createArtifact('view', { ...def, id });
    if (!made || normalizeGuid(made.id) !== id || sha256(canonicalJson(made)) !== draftSha256) return 'the view definition no longer drafts the view that run sent';
    const why = judged(await familiesOf(sdk).session.previewPush('view', id), id);
    if (!why && ro.stats.refusedWrites) return 'a check attempted a write';
    return why;
  } catch (error) {
    return `the read of that ID failed (${(error && error.message) || error})`;
  } finally {
    if (sdk) disposeSdk(sdk);
  }
}

module.exports = { proveViewCreate };
