'use strict';
// The JSON body the vendored SDK's push sends to create one artifact, worked out without sending it. Shared by the stable
// view/chart creates (creates-stable-build.js) and the declared dashboard create receipt (dashboard-reconcile.js): each pins
// its one create POST to the body this answers, so the request the push actually dispatches must carry the draft this build
// made, field for field.
//
// Host-free: URLs are read through a `url` port (engine/ports/url.js: the WHATWG parse, null where parsing fails), and today's route
// reaches the throwaway opener through `throwawaySdk`, a function answering host/throwaway-sdk.js's exports, asked only when that
// route first needs it (as the module was required then before), so loading this never loads the SDK bundle.
// scripts/host/create-request-body.js composes both over Node and keeps the API callers had.

const { normalizeGuid, canonicalJson } = require('../contract/declared-reconcile.js');
const { requirePorts } = require('../support/required-ports.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

/**
 * The create body readers over `ports`, checked before anything is made: { url: { parse }, throwawaySdk: () => ({ withThrowawaySdk }) }.
 * The functions are made here, not wrapped, so a send under them carries the frames it carried before the split.
 * Each port, and the url port's `parse`, is read exactly once, here, into locals that are then checked: a getter-backed or
 * changing port object cannot pass the check and hand a run something else after a throwaway SDK was opened or a draft pushed.
 * A port that is absent, null, or whose read throws is refused by name (PORT_MISSING) before anything else.
 */
function createRequestBodies(ports) {
  const urlPort = readOnce(ports, 'url');
  const throwawaySdk = readOnce(ports, 'throwawaySdk');
  const parse = readOnce(urlPort, 'parse');
  requirePorts('createRequestBodies', { url: { parse }, throwawaySdk }, { url: ['parse'], throwawaySdk: null });

  /**
   * The JSON body the SDK's push sends to create `artifact` at `id`: the same SDK, made over a throwaway workspace
   * (host/throwaway-sdk.js) with the same connection, language and solution, is given the draft and pushed, and its first write
   * is captured and never sent (nor any write after it). Its reads go to the real connection (a view's push reads its table's
   * metadata for the layout, one GET; a chart's and a dashboard's read nothing), so the body is serialised exactly as the real
   * push serialises it - from the draft held in memory, not from any file a second process could change. Throws when that
   * cannot be shown: no SDK connection, or a first write that is not one POST to `family.collection` naming `id`.
   *   POST https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid
   *   { "name": "Declared Items", "fetchxml": "<fetch ...>", "layoutxml": "<grid ...>", ..., "savedqueryid": "a1d1e2a3-..." }
   *
   * How the draft is loaded into the throwaway workspace (`family.load`):
   *   'create'  `createArtifact(kind, artifact)` - a view or chart draft as createArtifact answered it. The SDK fills a fresh
   *             default and lays the draft over it, which for these kinds is the draft itself.
   *   'write'   a dashboard, through the SDK's public authoring calls only (loadWholeDraft): its `createArtifact` fills a fresh
   *             default layout, so the new artifact is made at `id` and then each top-level member the draft holds differently
   *             (its reseeded bag, its tiles, every caption edit already made) is set with `updateElement`. The result is read
   *             back and must be the draft, whole; anything else is refused and nothing is pushed. The push then reads it as a
   *             new artifact and serialises its create normally.
   *
   * A fifth argument, whatever it holds, selects the handed route instead (dryCreateBody), never today's.
   *
   * @param {object} sdk  the build's SDK (its `dataverse` connection and `languageCode` are reused)
   * @param {{ kind: string, collection: string, idField: string, load?: 'create'|'write' }} family
   * @param {string} id
   * @param {object} artifact
   * @param {{ dry: (kind: string, id: string, artifact: object) => Promise<object> }} [options]
   */
  async function expectedCreateBody(sdk, family, id, artifact, options) {
    if (options !== undefined) return dryCreateBody(family, id, artifact, options);
    const { kind, collection, idField, load = 'create' } = family || {};
    const conn = sdk && requestClientOf(sdk);
    if (!conn || typeof conn.instanceUrl !== 'string' || !conn.httpClient || typeof conn.httpClient.get !== 'function') {
      throw new Error('the SDK exposes no connection to serialise the create with');
    }
    const { withThrowawaySdk } = throwawaySdk();
    // Today's capture (not the strict one an opener's entrance asks for): its origin is read from the connection only when the
    // write is checked, as it always was.
    const capture = createBodyCapture(() => conn.instanceUrl, (url, o) => conn.httpClient.get(url, o), false);
    // A plain arrow, not an async one, handing pushDraft a maker rather than an SDK: pushDraft's own promise is the run's and
    // the SDK is made inside it, after that promise, so today's turns and the order of its reads are kept.
    await withThrowawaySdk({ env: conn.instanceUrl, prefix: 'create-body-', httpClient: capture.client }, (make) => pushDraft(() => make({
      ...(typeof sdk.languageCode === 'number' || typeof sdk.languageCode === 'string' ? { languageCode: sdk.languageCode } : {}),
      ...(typeof conn.solutionUniqueName === 'string' && conn.solutionUniqueName ? { solutionUniqueName: conn.solutionUniqueName } : {}),
    }), kind, id, artifact, load, capture));
    return capture.take(collection, idField, id);
  }

  /**
   * The create body of `artifact` at `id`, worked out over an opener's own throwaway workspace: the recipe today's route runs,
   * for an opener that owns the workspace and its lifetime (making it, ending the SDK, removing the folder, cancelling).
   *   make(client)  a fresh SDK over that workspace, made with `client` as its HttpClient and the language and solution of
   *                 the SDK whose push is predicted; it may answer a promise. It must never be given another client.
   *   instanceUrl   the pinned origin the push's create must go to.
   *   get(url, o)   the only path to the service: genuine Web API GETs. Every write the push tries is kept here instead.
   * Each call has its own capture, so simultaneous calls never share or exchange a body.
   */
  async function captureCreateBody(opener, kind, id, artifact) {
    const family = Object.prototype.hasOwnProperty.call(CREATE_FAMILIES, kind) ? CREATE_FAMILIES[kind] : null;
    if (!family) throw new Error(`no create of a ${kind} is worked out here`);
    const { make, instanceUrl, get } = opener || {};
    if (typeof make !== 'function' || typeof instanceUrl !== 'string' || typeof get !== 'function') throw new Error('the opener supplies no workspace to work the create out in');
    const capture = createBodyCapture(() => instanceUrl, get, true);
    const made = await make(capture.client);
    await pushDraft(() => made, kind, id, artifact, family.load, capture);
    return capture.take(family.collection, family.idField, id);
  }

  /**
   * The HttpClient a throwaway push runs over: reads go to `get`; every write is refused to the push and never sent, and the
   * first is kept. Only the four write verbs the SDK's client has are present: no HEAD, no raw request. `origin()` answers the
   * pinned origin when the write is checked. `take` answers the body only for a POST to the family's collection naming `id`.
   *
   * `strict` is how strictly that write is held, and the two settings are the two callers this recipe has:
   *   false  today's route (expectedCreateBody with no fifth argument), kept exactly as it was: the write's body is kept as the
   *          push handed it, a later write is refused to the push but not counted, and the URL is parsed against the origin
   *          and only its path is checked to end in the collection. Nothing is asked of the throwaway SDK.
   *   true   an opener's entrance (captureCreateBody): the body is serialised at the moment of the write, so the push changing
   *          its object afterwards cannot change the evidence; a second write spoils the capture even when the push swallows
   *          its refusal; and the URL must be exactly the SDK's own versioned Web API root on the pinned origin (`pin`), the
   *          collection and nothing after it but a query (a `$batch`, a path under the collection, another API version or
   *          origin spelling is not a create of it):
   *   POST https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid
   */
  function createBodyCapture(origin, get, strict) {
    const DRY = Symbol('dry');
    let first = null;
    let again = false;
    const client = { get: (url, options) => get(url, options) };
    for (const m of ['post', 'patch', 'put', 'delete']) {
      client[m] = async (url, body) => {
        if (!first) {
          let kept = body;
          if (strict) { try { kept = typeof body === 'string' ? body : JSON.stringify(body); } catch { kept = undefined; } }
          first = { method: m, url: String(url), body: kept };
        } else if (strict) {
          again = true;
        }
        throw Object.assign(new Error('not sent: the create body is only being worked out'), { [DRY]: true });
      };
    }
    const take = (collection, idField, id) => {
      if (!first) throw new Error('the push sent no create');
      if (again) throw new Error(`the push wrote more than once while the create of ${id} was worked out`);
      let at = false;
      if (strict) {
        // Compared as the text the push handed its client, never as a parsed URL: parsing would forgive what the service may
        // read differently (userinfo, an explicit port, the host's case or a trailing dot, `%2F`, dot segments).
        const base = String(origin()).replace(/\/+$/, '');
        const target = `${apiRoot}/${collection}`;
        const rooted = typeof apiRoot === 'string' && plainOrigin(base) && apiRoot.startsWith(`${base}/`) && /^\/api\/data\/v\d+\.\d+$/.test(apiRoot.slice(base.length));
        at = rooted && (first.url === target || (first.url.startsWith(`${target}?`) && !first.url.includes('#')));
      } else {
        let path = '';
        try { const parsed = parse.call(urlPort, first.url, origin()); if (parsed) path = parsed.pathname; } catch { /* checked below */ }
        at = path.toLowerCase().endsWith(`/${String(collection).toLowerCase()}`);
      }
      let body = first.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
      if (first.method !== 'post' || !at || !body || typeof body !== 'object' || Array.isArray(body)
        || (strict && !normalizeGuid(id)) || normalizeGuid(body[idField]) !== normalizeGuid(id)) {
        throw new Error(`the push's first write was not one create of ${id}`);
      }
      return body;
    };
    // The SDK's own API root, asked of the SDK that pushes before its push starts: its `dataverse.apiUrl(path)` builds every
    // URL it sends, so `apiUrl('')` is that root with a trailing slash (`https://contoso.crm.dynamics.com/api/data/v9.0/`).
    let apiRoot = null;
    const pin = (sdk) => {
      let root = null;
      try { const dv = sdk && requestClientOf(sdk); root = dv && typeof dv.apiUrl === 'function' ? dv.apiUrl('') : null; } catch { root = null; }
      apiRoot = typeof root === 'string' ? root.replace(/\/$/, '') : null;
    };
    return { client, wrote: () => first !== null, take, pin: strict ? pin : null };
  }

  // An origin with nothing but scheme and host: `https://contoso.crm.dynamics.com` as the URL parser itself writes it, so no
  // userinfo, port, path, upper-case host or trailing dot can ride along.
  function plainOrigin(text) {
    try { const u = parse.call(urlPort, text); return u !== null && u.protocol === 'https:' && u.origin === text; } catch { return false; }
  }

  return { expectedCreateBody, captureCreateBody };
}

/**
 * The handed route (`{ dry }`): `dry(kind, id, artifact)` is asked exactly once and answers the create body an opener worked
 * out over its own throwaway workspace (`captureCreateBody`). Nothing of today's route is reached - not the SDK's connection,
 * not the throwaway opener - so a handed dry create that is not a function, rejects, or answers no create of `id` fails
 * rather than falling back to a route the caller did not hand. Only an absent fifth argument selects today's route.
 */
async function dryCreateBody(family, id, artifact, options) {
  const { kind, idField } = family || {};
  const dry = options ? options.dry : undefined;
  if (typeof dry !== 'function') throw new Error('the dry create handed is not a function');
  const answer = await dry(kind, id, artifact);
  // Copied first, then the copy is checked and returned: a getter, a `toJSON` or a Proxy in the answer is read exactly once,
  // by the copy, so what is checked is what the caller gets. An answer that cannot be copied is no create body.
  let body = null;
  try { body = JSON.parse(JSON.stringify(answer)); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !normalizeGuid(id) || normalizeGuid(body[idField]) !== normalizeGuid(id)) {
    throw new Error(`the dry create answered no create body of ${id}`);
  }
  return body;
}

// The families a create body is worked out for, and how each draft is loaded (see expectedCreateBody). A fixed table: an
// opener names only the kind, so the collection, the row id's field and the load cannot be supplied by its caller.
const CREATE_FAMILIES = Object.freeze({
  view: Object.freeze({ kind: 'view', collection: 'savedqueries', idField: 'savedqueryid', load: 'create' }),
  chart: Object.freeze({ kind: 'chart', collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid', load: 'create' }),
  dashboard: Object.freeze({ kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' }),
});

// Load the draft into the throwaway workspace and push it, so its first write is captured (and none is sent). A push that
// fails after that write is expected - the write was refused to it - and only one that fails before it is an error.
// Made by a factory so its frame is anonymous, as the inline callback it replaced was: the route recordings pin the call
// stack under each push (frame names included), and a named frame here would change them.
const pushDraft = draftPusher();
function draftPusher() {
  return async (open, kind, id, artifact, load, capture) => {
    const dry = open();
    await dry.initWorkspace();
    if (load === 'write') {
      await loadWholeDraft(dry, kind, id, artifact);
    } else {
      await dry.createArtifact(kind, artifact);
    }
    if (capture.pin) capture.pin(dry);
    try {
      await dry.pushArtifact(kind, id);
    } catch (err) {
      if (!capture.wrote()) throw err;
    }
  };
}

/**
 * Load `artifact` - a complete draft - into `dry`'s workspace at `id` as a new artifact, using only the SDK's public
 * authoring calls: create it (a fresh default), set each top-level member the default holds differently, then read it back.
 * Throws, nothing pushed, unless what the workspace holds is the draft exactly: a member the SDK cannot set, or one it
 * rewrites on the way in, would otherwise give a body made from another draft than the one the receipt pins.
 */
async function loadWholeDraft(dry, kind, id, artifact) {
  const draft = JSON.parse(JSON.stringify(artifact));
  const made = await dry.createArtifact(kind, { id, ...(typeof draft.name === 'string' ? { name: draft.name } : {}) });
  if (!made || normalizeGuid(made.id) !== normalizeGuid(id)) throw new Error(`the SDK did not keep the id ${id} of the draft`);
  for (const [key, value] of Object.entries(draft)) {
    if (key === 'id' || canonicalJson(made[key]) === canonicalJson(value)) continue;
    await dry.updateElement(kind, id, `/${key}`, value);
  }
  const loaded = await familiesOf(dry).session.getArtifact(kind, id);
  if (canonicalJson(loaded) !== canonicalJson(draft)) throw new Error(`the workspace copy of ${id} is not the draft it was given`);
}

// One read of key from a port object: an absent object, or a read that throws (a getter, a revoked Proxy), is undefined and
// is refused by requirePorts as missing; the value read is the one the readers then use, never read again.
function readOnce(from, key) {
  if (from === null || from === undefined) return undefined;
  try {
    return from[key];
  } catch {
    return undefined;
  }
}

module.exports = { createRequestBodies };
