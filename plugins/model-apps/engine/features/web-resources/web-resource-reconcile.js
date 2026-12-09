'use strict';
// Declared reconciliation of a web resource's content (`webResources[].reconcile: "declared"`).
//
// Without the opt-in nothing here runs: a web resource that exists by name is reused untouched and the build only SAYS when
// its deployed content differs (sdk-build's web-resources phase). With it, the spec's content is the resource's content:
//   - the row is named by its managed binding first, then by this build's unconfirmed-publication receipt, and only then by
//     its (platform-unique) name - a name or equal bytes never transfer ownership;
//   - a row this spec does not manage yet is DISCLOSED before it is first bound or written, even when its bytes already
//     match: the platform-reported direct dependents of the row (RetrieveDependentComponents) are read completely, and an
//     answer that cannot be read is an unknown outcome with nothing written or bound - an empty list would claim nothing
//     else uses the row, which nobody checked;
//   - an existing row holding a SAVED change nobody published (its saved and published version tokens differ) is not read
//     for its content or written, whatever approval or receipt it has; a pair that cannot be compared stops too;
//   - content is written with the SDK's updateWebResource, which PATCHes the row, publishes it inline and reads the
//     PUBLISHED bytes back; a new resource is created with createWebResource (unique name, no caller id - the SDK cannot
//     send one - and the id the service acknowledged is the row's id);
//   - when the SDK cannot confirm the publication it throws WEB_RESOURCE_UNVERIFIED with the row id AFTER writing:
//       { code: 'WEB_RESOURCE_UNVERIFIED', id: '<guid>', message: "... was written, but publishing it failed ..." }
//     The id is noted in the build's receipt store (web-resource-records.js) at once, and the next run writes the content
//     again BY THAT ID (never a fresh-name create, never a publish-only shortcut). A receipt wins over byte equality: one
//     published read that matches does not prove the write it stands for was published.
//     Before that receipt is noted, when the SDK's own publish COMPLETED and only its read-back could not confirm the bytes
//     (publicationCompleted: the error carries no failure), the build reads the row's published layer itself: when it holds
//     exactly the bytes the write just sent, the write is confirmed (publishedHolds). This is what ends an EMPTYING write:
//     the platform answers an emptied row with `content: null`, which the SDK's read-back does not accept and this module
//     reads as zero bytes. A refused or failed publish is never confirmed this way: it keeps the receipt.
// An `external` resource is shared and never the spec's to write, so declared mode refuses it outright.
//
// Inline publication is the one exception to "publish only after settlement": the SDK publishes inside the write, so a
// failure after it (the creation port's answer, the solution add, the binding) leaves content that may already be live.
// The result says so; nothing claims that publish was undone.
//
// Platform references:
//   unique web-resource names: https://learn.microsoft.com/power-apps/maker/model-driven-apps/create-edit-web-resources
//   RetrieveDependentComponents: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievedependentcomponents
//   web resource dependency limits (dynamic and relative references are not tracked):
//     https://learn.microsoft.com/power-apps/developer/model-driven-apps/web-resources
//
// Bytes without Buffer, so this runs in a bare V8 isolate: base64 is read by the engine's decodeBase64 (Buffer.from(text, 'base64')
// exactly, its lenient reading included), text is written by encodeUtf8 (Buffer.from(text, 'utf8'): a lone surrogate is U+FFFD) and
// two contents are compared by bytesEqual (Buffer#equals). The answers and the requests are the ones the Buffer version gave
// (scripts/tests/web-resource-golden.test.js pins every one).

const { sha256 } = require('../../support/hash.js');
const { decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8 } = require('../../support/utf8.js');
const { bytesView, bytesEqual } = require('../../support/bytes.js');
const { odataFilterLiteral, sameODataString } = require('../../contract/odata.js');
const { collectionRows } = require('../../managed/app-components.js');
const { runManagedCreate } = require('../../managed/create.js');
const {
  emptyResult,
  operation,
  refusal,
  isAuthorized,
  lookupBinding,
  bindingRecord,
  driftVerdict,
  normalizeGuid,
} = require('../../contract/declared-reconcile.js');

const KIND = 'web-resource';
// Solution component type of a web resource: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
const WEB_RESOURCE_COMPONENT_TYPE = 61;
// App Spec / SDK type token -> Dataverse webresourcetype code:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/webresource#webresourcetype-choicesoptions
const WEB_RESOURCE_TYPE_CODE = { html: 1, css: 2, js: 3, xml: 4, png: 5, jpg: 6, gif: 7, xap: 8, xsl: 9, ico: 10, svg: 11, resx: 12 };

const lc = (s) => String(s == null ? '' : s).toLowerCase();

function isDeclaredWebResource(wr) {
  return !!wr && wr.reconcile === 'declared';
}

/** The bytes the SDK sends for `options` (webResourceOpts output). */
function wantedBytes(options) {
  return options.contentBase64 !== undefined ? decodeBase64(String(options.contentBase64)) : encodeUtf8(String(options.content == null ? '' : options.content));
}
const contentOf = (options) => (options.contentBase64 !== undefined ? { contentBase64: options.contentBase64 } : { content: options.content });
const byteLength = (bytes) => bytesView(bytes, 'the content').length;

const BASE64_CODES = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', (c) => c.charCodeAt(0));
const PAD = 0x3d;

/**
 * The hash a content is known by: SHA-256 over the padded base64 TEXT of its bytes, as sha256(buffer.toString('base64')) answered
 * before this module left Node. Managed bindings already on disk hold hashes made that way (intentSha256, publishedSha256), so the
 * hash keeps its definition. The text is never built as a string: its ASCII codes are written straight into a byte array and that
 * is hashed, which is the same message. A 16 MiB resource has 22 MiB of base64; as a string that is a heap object (and the engine's
 * encodeBase64 builds it as a rope that the hash's character reads flatten into a second one), where Buffer#toString answered an
 * external string that cost the heap nothing. A byte array also lives outside the heap, so the hash needs the heap it needed.
 * @param {Uint8Array} bytes
 * @returns {string} lower-case hex
 */
function bytesSha(bytes) {
  const { view, length } = bytesView(bytes, 'the content');
  const text = new Uint8Array(Math.ceil(length / 3) * 4);
  let n = 0;
  let i = 0;
  for (; i + 2 < length; i += 3) {
    const v = (view[i] << 16) | (view[i + 1] << 8) | view[i + 2];
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = BASE64_CODES[(v >> 6) & 63];
    text[n++] = BASE64_CODES[v & 63];
  }
  if (length - i === 1) {
    const v = view[i] << 16;
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = PAD;
    text[n++] = PAD;
  } else if (length - i === 2) {
    const v = (view[i] << 16) | (view[i + 1] << 8);
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = BASE64_CODES[(v >> 6) & 63];
    text[n++] = PAD;
  }
  return sha256(text);
}

function readError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * The reads planning needs, over the SDK's Dataverse client (`provision.dataverse`: `get` answers a non-2xx as a response).
 *   saved(id)     - the row's SAVED layer by id, without content (RetrieveUnpublished: a created row that was never
 *                   published is there too): { state: 'present', id, name, type, etag } | { state: 'absent' } | { state: 'unreadable' }
 *   plain(id)     - the row's PUBLISHED layer by id, without content (a plain read): the same shape. A row with no published
 *                   layer answers the documented 404 here.
 *   published(id) - the row's PUBLISHED content by id (a plain read): { state: 'present', content } | absent | unreadable.
 *   byName(name)  - every row of that name, read completely (paged): { state: 'ok', rows: [{ id, name, type, etag }] } | unreadable.
 * Only the documented "Does Not Exist" 404 (0x80040217) proves a row absent; every other non-2xx proves nothing. `etag` is the
 * row's `@odata.etag` as returned: the version token of the layer that was read (the name lookup reads the published layer):
 *   GET /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype
 *   { "@odata.etag": "W/\"5198\"", "webresourceid": "...", "name": "contoso_/scripts/form.js", "webresourcetype": 3 }
 *   GET /webresourceset(<id>)?$select=webresourceid,name,webresourcetype
 *   { "@odata.etag": "W/\"5197\"", "webresourceid": "...", "name": "contoso_/scripts/form.js", "webresourcetype": 3 }
 */
function webResourceReads(client) {
  const answerOf = async (path) => {
    if (!client || typeof client.get !== 'function') return { state: 'unreadable' };
    let res;
    try { res = await client.get(path); } catch { return { state: 'unreadable' }; }
    const code = res && res.body && res.body.error && res.body.error.code;
    if (res && res.status === 404 && code === '0x80040217') return { state: 'absent' };
    if (!res || res.status < 200 || res.status >= 300 || !res.body || typeof res.body !== 'object') return { state: 'unreadable' };
    return { state: 'ok', body: res.body };
  };
  // One row by id WITHOUT its content, from the layer `path` reads; `etag` is its `@odata.etag` as returned, not yet checked.
  const rowAt = async (id, path) => {
    const a = await answerOf(path);
    if (a.state !== 'ok') return a;
    const b = a.body;
    if (normalizeGuid(b.webresourceid) !== normalizeGuid(id) || typeof b.name !== 'string' || !Number.isInteger(Number(b.webresourcetype))) return { state: 'unreadable' };
    return { state: 'present', id: normalizeGuid(id), name: b.name, type: Number(b.webresourcetype), etag: b['@odata.etag'] };
  };
  return {
    saved: (id) => rowAt(id, `/webresourceset(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype`),
    async published(id) {
      const a = await answerOf(`/webresourceset(${id})?$select=webresourceid,content`);
      if (a.state !== 'ok') return a;
      if (normalizeGuid(a.body.webresourceid) !== normalizeGuid(id)) return { state: 'unreadable' };
      // Dataverse stores a web resource emptied by `PATCH { "content": "" }` and published as a null content column; the
      // plain read of that row answers the property WITH the value null (measured live, after the PATCH and PublishXml):
      //   GET /webresourceset(<id>)?$select=webresourceid,content
      //   { "@odata.etag": "W/\"...\"", "webresourceid": "<id>", "content": null, ... }
      // So `content: null` is the zero-byte value. A row whose answer has NO content property is still unreadable, never
      // "empty": nothing in it says what the published bytes are. Any other type is a malformed answer.
      const has = Object.prototype.hasOwnProperty.call(a.body, 'content');
      if (has && a.body.content === null) return { state: 'present', content: '' };
      if (typeof a.body.content !== 'string') return { state: 'unreadable' };
      return { state: 'present', content: a.body.content };
    },
        plain: (id) => rowAt(id, `/webresourceset(${id})?$select=webresourceid,name,webresourcetype`),
    async byName(name) {
      let rows;
      try {
        // The name goes into the $filter as one encoded literal (odataFilterLiteral): a reserved character in it cannot change the query.
        rows = await collectionRows(client, `/webresourceset?$select=webresourceid,name,webresourcetype&$filter=name eq ${odataFilterLiteral(name)}`, 'web resource lookup', { code: 'WEB_RESOURCE_LOOKUP_UNREADABLE' });
      } catch {
        return { state: 'unreadable' };
      }
      const out = [];
      for (const r of rows) {
        if (!r || typeof r.name !== 'string' || !normalizeGuid(r.webresourceid)) return { state: 'unreadable' };
        // `eq` on a string column is case-insensitive; the name is unique ignoring case. A row of another name answers a question
        // that was not asked: the lookup cannot be read, never "absent" - an answer read as absent would have the run create a
        // second resource of the name.
        if (!sameODataString(r.name, String(name))) return { state: 'unreadable' };
        out.push({ id: normalizeGuid(r.webresourceid), name: r.name, type: Number(r.webresourcetype), etag: r['@odata.etag'] });
      }
      return { state: 'ok', rows: out };
    },
  };
}

/**
 * The platform-reported DIRECT dependents of a web resource, read completely:
 *   GET /RetrieveDependentComponents(ObjectId=@p1,ComponentType=@p2)?@p1=<guid>&@p2=61
 *   { "value": [ { "dependentcomponenttype": 60, "dependentcomponentobjectid": "<guid>", ... } ], "@odata.nextLink"?: "<same-origin URL>" }
 * Every continuation is followed (collectionRows; an absolute link goes through the client's same-origin `getAbsolute`). A
 * refusal, a missing `value`, a malformed continuation or an entry without a numeric type and a GUID throws
 * WEB_RESOURCE_DEPENDENTS_UNREADABLE - never a shorter list. Entries are deduplicated by (type, id).
 * These are only the dependencies the platform tracks: a script that loads another by a computed or relative path is not one.
 */
function readWebResourceDependents(client) {
  return async (id) => {
    const guid = normalizeGuid(id);
    if (!guid) throw readError('WEB_RESOURCE_DEPENDENTS_UNREADABLE', 'the web resource id is not a GUID');
    const rows = await collectionRows(client, `/RetrieveDependentComponents(ObjectId=@p1,ComponentType=@p2)?@p1=${guid}&@p2=${WEB_RESOURCE_COMPONENT_TYPE}`, 'web resource dependents', { code: 'WEB_RESOURCE_DEPENDENTS_UNREADABLE', of: `web resource ${guid}` });
    const seen = new Map();
    for (const r of rows) {
      const type = r && r.dependentcomponenttype;
      const objectId = normalizeGuid(r && r.dependentcomponentobjectid);
      if (!Number.isInteger(type) || !objectId) throw readError('WEB_RESOURCE_DEPENDENTS_UNREADABLE', 'a dependent entry has no component type or id');
      seen.set(`${type}:${objectId}`, { componentType: type, objectId });
    }
    return [...seen.values()];
  };
}

/** Validate a reader's answer: an array of { componentType: integer, objectId: GUID }, deduplicated. null when it is anything else. */
function normalizedDependents(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Map();
  for (const d of list) {
    const type = d && d.componentType;
    const objectId = normalizeGuid(d && d.objectId);
    if (!Number.isInteger(type) || !objectId) return null;
    seen.set(`${type}:${objectId}`, { componentType: type, objectId });
  }
  return [...seen.values()];
}

// A row's version token as Dataverse returns it in `@odata.etag`: `W/"12345678"` (an RFC 9110 entity-tag, weak, over the row's
// version number). It must match the entity-tag grammar before it is compared, so two identical malformed tokens (a control
// byte, a space, an unquoted number) never pass as an equal pair; it is compared as the exact text returned, never parsed:
//   entity-tag = [ "W/" ] DQUOTE *etagc DQUOTE ; etagc = %x21 / %x23-7E / obs-text (%x80-FF)
// The grammar admits an empty opaque tag (`""`), so it is a token like any other. https://www.rfc-editor.org/rfc/rfc9110#section-8.8.3
const ETAG = /^(?:W\/)?"[\x21\x23-\x7E\x80-\xFF]*"$/;
const isEtag = (t) => typeof t === 'string' && ETAG.test(t);

/**
 * Compare the token already read (`sampled`: { side: 'saved' | 'plain', etag, type }) with the other layer's, read now by id.
 * null - equal; { pending: true } - they differ: a saved change is not published; { unchecked: why } - no answer that can be
 * compared (a missing or malformed token, a failed read, another row, or the row not found on the second read).
 */
async function savedChangeStop(reads, id, key, sampled) {
  if (!sampled || !isEtag(sampled.etag)) return { unchecked: 'the row was read without a valid version token' };
  const side = sampled.side === 'saved' ? 'plain' : 'saved';
  const other = typeof reads[side] === 'function' ? await reads[side](id) : { state: 'unreadable' };
  if (other.state === 'absent') return { unchecked: 'the row was not found on the second read: never published, or deleted since' };
  if (other.state !== 'present') return { unchecked: 'the second read did not answer' };
  if (lc(other.name) !== key || other.type !== sampled.type) return { unchecked: 'the second read answered another row' };
  if (!isEtag(other.etag)) return { unchecked: 'the second read carried no valid version token' };
  return other.etag === sampled.etag ? null : { pending: true };
}

function disclosure(list) {
  const byComponentType = {};
  for (const d of list) byComponentType[d.componentType] = (byComponentType[d.componentType] || 0) + 1;
  return {
    count: list.length,
    byComponentType,
    note: 'platform-reported direct dependents only; a script loaded by a computed or relative path is not listed',
  };
}

/**
 * Plan one declared web resource. Reads only (GET); never writes.
 * @param {{ webResource: object, options: object|null, reads: ReturnType<typeof webResourceReads>,
 *           readDependents?: (id: string) => Promise<Array<{componentType: number, objectId: string}>>,
 *           recordedId?: string }} input
 *   options    - webResourceOpts(wr, appDir), or null when the spec's source could not be read;
 *   recordedId - the id this build's receipt store holds for the name (unconfirmed publication), if any.
 */
async function planWebResourceUpdate({ webResource, options, reads, readDependents, recordedId }, ctx = {}) {
  const key = lc(webResource && webResource.name);
  const plan = { key, name: webResource ? String(webResource.name) : '', id: null, action: null, operations: [], refused: [], unknown: [], dependents: undefined, receipt: null };
  const refuse = (code, message) => { plan.refused.push(refusal(key, code, message)); return plan; };
  const unknown = (code, message) => { plan.unknown.push(refusal(key, code, message)); return plan; };
  if (!webResource || !isDeclaredWebResource(webResource)) return refuse('web-resource-spec-invalid', 'the web resource is not declared for reconciliation');
  if (webResource.external === true) return refuse('web-resource-external', 'an external web resource is shared and is never written by a build');
  if (!options) return unknown('web-resource-source-unreadable', 'the spec\'s content could not be read, so it was not compared');
  if (!reads) return unknown('web-resource-lookup-unreadable', 'the web resource could not be read, so nothing was compared');
  const wantType = WEB_RESOURCE_TYPE_CODE[options.type];

  const binding = await lookupBinding(ctx, KIND, key);
  const receipt = recordedId ? normalizeGuid(recordedId) : '';
  if (recordedId && !receipt) return refuse('web-resource-identity-conflict', 'the build\'s record of an unconfirmed publication names no valid row; resolve the local recovery record before rebuilding');
  if (binding && receipt && normalizeGuid(binding.id) !== receipt) {
    return refuse('web-resource-binding-mismatch', 'the build\'s record of an unconfirmed publication names a different row than the one this key is bound to; repair the binding or the record explicitly');
  }
  // Identity before name: the binding, then the receipt. A missing anchored row is never followed by a fresh-name create.
  const anchor = binding ? normalizeGuid(binding.id) : receipt;
  let sampled;
  if (anchor) {
    const saved = await reads.saved(anchor);
    if (saved.state === 'unreadable') return unknown('web-resource-identity-unreadable', 'the web resource this key names could not be read, so nothing was compared or written');
    if (saved.state === 'absent') {
      return refuse('web-resource-bound-row-missing', 'the web resource this key is bound to (or this build last wrote) was not found; it is not created again under the same key \u2014 repair the binding or the record explicitly');
    }
    if (lc(saved.name) !== key) return refuse('web-resource-identity-conflict', 'the row this key names now has another name; it is not overwritten or adopted');
    if (wantType !== undefined && saved.type !== wantType) return refuse('web-resource-type-mismatch', 'the row this key names has another web-resource type; a declared resource manages content, not its type');
    plan.id = anchor;
    sampled = { side: 'saved', etag: saved.etag, type: saved.type };
  } else {
    const found = await reads.byName(webResource.name);
    if (found.state !== 'ok') return unknown('web-resource-lookup-unreadable', 'the web resource lookup by name could not be read completely, so nothing was created or written');
    if (found.rows.length > 1) return refuse('web-resource-name-ambiguous', 'more than one web resource answers this name; nothing is chosen');
    if (!found.rows.length) {
      plan.action = 'create';
      plan.options = options;
      plan.desiredSha = bytesSha(wantedBytes(options));
      plan.operations.push(operation({ key, kind: KIND, target: null, action: 'create' }));
      return plan;
    }
    const row = found.rows[0];
    if (wantType !== undefined && row.type !== wantType) return refuse('web-resource-type-mismatch', 'the web resource of this name has another type; a declared resource manages content, not its type');
    plan.id = row.id;
    sampled = { side: 'plain', etag: row.etag, type: row.type };
  }
  plan.receipt = receipt || null;
  plan.options = options;

  // Disclosure first: a row this spec does not manage yet - equal bytes, an approved adoption and a recovered receipt row
  // included - is never bound or written before its dependents are read completely.
  if (!binding) {
    let list = null;
    if (typeof readDependents === 'function') {
      try { list = normalizedDependents(await readDependents(plan.id)); } catch { list = null; }
    }
    if (!list) {
      plan.dependents = null;
      return unknown('web-resource-dependents-unreadable', 'what else uses this web resource could not be read completely, so it is not adopted, bound or written');
    }
    plan.dependents = disclosure(list);
  }

  // A saved change nobody has published yet - a maker's edit of the content or the label in Power Apps, or a save an earlier
  // build made and could not publish - must not be overwritten, and must not even be READ for its content first: a read that
  // selects `content` of such a row can replace the saved change with a stale copy (measured), which the next publish makes
  // live. So, before the first content read, the row's two version tokens are compared, both read WITHOUT content: the
  // published layer's (the plain row) and the saved layer's (RetrieveUnpublished). One is already in hand (the name lookup
  // read the published layer, the anchor read the saved one); one more GET reads the other. Any saved change moves the saved
  // token and leaves the published one (measured: `W/"5198"` against `W/"5197"`); the resource's own publish rejoins them.
  // Publishing the APP does not publish a web resource, so it never clears this. The pair is two reads, not one atomic
  // snapshot: an edit saved after the second read is not seen, and equal tokens remove only this stop.
  // A receipt does NOT bypass the check: it names a row this build wrote, not who made its latest save, and the content
  // read would displace the save just the same. An interrupted build that saved and did not publish therefore stops its
  // own rerun too, and the message says so.
  const stop = await savedChangeStop(reads, plan.id, key, sampled);
  if (stop && stop.pending) {
    return refuse('web-resource-saved-change-pending', `web resource '${plan.name}' (${plan.id}): its saved and published versions differ. This build did not read or write its content. Review the saved change in Power Apps; publish this web resource to keep it (an earlier interrupted build can also leave one), or discard the change, then rebuild.`);
  }
  if (stop) {
    return unknown('web-resource-saved-change-unchecked', `web resource '${plan.name}' (${plan.id}): whether it holds a saved change that is not published could not be checked (${stop.unchecked}). This build did not read or write its content. Run the build again; if this stop repeats, check the web resource in Power Apps (a web resource that was never published must be published first).`);
  }

  const wanted = wantedBytes(options);
  plan.desiredSha = bytesSha(wanted);
  const published = await reads.published(plan.id);
  // The row was found and its tokens compared equal, so a published read that answers no content - or no row: deleted since,
  // a 404 that is only meaningful with the saved read above - is never taken for anything: nothing is compared or written.
  if (published.state !== 'present') return unknown('web-resource-content-unreadable', 'the web resource\'s published content could not be read (or the row is gone since it was checked), so it was not compared or written');
  const live = decodeBase64(published.content);
  const liveSha = bytesSha(live);
  plan.approvalFacts = { id: plan.id, publishedSha256: liveSha, desiredSha256: plan.desiredSha, dependents: plan.dependents };
  plan.origin = binding ? binding.origin : 'adopted';
  const adoptionApproved = isAuthorized(ctx.authorizedAdoption, key);
  if (!binding && !adoptionApproved && !(bytesEqual(live, wanted) && !plan.receipt)) {
    return refuse('web-resource-adoption-not-authorized', 'the web resource exists and is not yet managed by this spec; approve adopting it (see its dependents) first');
  }
  if (byteLength(wanted) === 0 && byteLength(live) > 0 && !isAuthorized(ctx.authorizedDestructive, key)) {
    return refuse('web-resource-clear-not-authorized', 'the spec empties a web resource that has content; approve clearing it first');
  }
  // Drift before the receipt: a receipt proves only that this build wrote the row and could not confirm the publication,
  // not that it may replace what someone published since. The receipt stores no content hash, so a receipt write that DID
  // publish followed by a spec change is judged against the binding too, and asks for the overwrite approval: the safe side.
  if (binding && driftVerdict(binding, liveSha, plan.desiredSha) === 'drift' && !isAuthorized(ctx.authorizedOverwrite, key)) {
    return refuse('web-resource-drift', 'the web resource\'s content was changed outside the spec; refresh the spec or approve the overwrite');
  }
  if (plan.receipt) {
    // The receipt is this build's own unconfirmed write: it is written again by id whatever one published read shows.
    plan.action = 'rewrite';
    plan.operations.push(operation({ key, kind: KIND, target: plan.id, action: 'rewrite', destructive: true }));
    return plan;
  }
  if (bytesEqual(live, wanted)) {
    plan.action = 'noChange';
    // Equal bytes bind only an existing binding or an approved adoption - after the disclosure above.
    plan.bindUnchanged = !!binding || adoptionApproved;
    plan.operations.push(operation({ key, kind: KIND, target: plan.id, action: 'noChange' }));
    return plan;
  }
  plan.action = 'update';
  plan.operations.push(operation({ key, kind: KIND, target: plan.id, action: 'update', destructive: true }));
  return plan;
}

/** Note an unconfirmed write in the receipt store; true only when the store says it is on disk. */
function noteReceipt(ctx, name, id) {
  if (!ctx.unconfirmed || typeof ctx.unconfirmed.note !== 'function' || !normalizeGuid(id)) return false;
  try { return ctx.unconfirmed.note(name, normalizeGuid(id)) === true; } catch { return false; }
}

function unconfirmedOutcome(result, ctx, plan, id) {
  const entry = { ...refusal(plan.key, 'web-resource-publication-unconfirmed', 'the content was written but its publication was not confirmed; a run again writes it by id'), id: normalizeGuid(id) || null, possiblyPublished: true };
  result.unknown.push(entry);
  if (!noteReceipt(ctx, plan.name, id)) {
    result.unknown.push(refusal(plan.key, 'web-resource-recovery-record-failed', 'the build could not record the unconfirmed write, so the next run cannot write it again by id; write it again by id once the cause is resolved'));
  }
}

/**
 * Whether the SDK's WEB_RESOURCE_UNVERIFIED says its publish COMPLETED. The SDK throws that code for four causes, and only
 * two carry the failure they met as a (non-enumerable) `cause` (the bundled SDK's attachCause):
 *   - the publish failed (a lock refusal 429 `0x80071151`, a 500, ...): cause = that failure;
 *   - the read-back of the published content failed: cause = that failure;
 *   - the read-back answered 200 but "carried no content" (`{ content: null }`): no cause;
 *   - the read-back answered 200 with other bytes: no cause.
 * The last two are reached only after the SDK's own publish answered success, so no cause is the positive evidence that the
 * publication completed (host/retry-policy.js reads the same distinction). A refused publish proves nothing about the saved
 * layer - the SDK documents a 204 content PATCH whose write was lost when the publish after it was refused under the lock -
 * so it is never confirmed here, however the published layer reads: an unchanged published copy that happens to equal the
 * spec would hide an older saved layer a later publish exposes. Anything that carries a cause, or is not that code, is false.
 */
function publicationCompleted(err) {
  if (!err || typeof err !== 'object' || err.code !== 'WEB_RESOURCE_UNVERIFIED') return false;
  return !Object.prototype.hasOwnProperty.call(err, 'cause') && err.cause == null;
}

/**
 * After the SDK's WEB_RESOURCE_UNVERIFIED with a completed publication (publicationCompleted), whether this build's OWN
 * published read shows exactly the bytes the write sent. The "carried no content" cause is how every successful EMPTYING
 * ends: the platform answers the emptied row with `content: null`, and the SDK accepts only a string.
 * webResourceReads().published reads null as zero bytes, so one more read settles that case. A publish that completed after
 * this write published whatever the saved layer held, so a published layer that holds exactly the sent bytes leaves nothing
 * pending: the write is confirmed. Anything else - absent, unreadable, other bytes, no reader - is false, and the caller
 * keeps the unconfirmed outcome and its receipt exactly as before. A reader that throws is false too: confirmation never
 * turns a write into a failure.
 */
async function publishedHolds(reads, id, wanted) {
  const guid = normalizeGuid(id);
  if (!reads || typeof reads.published !== 'function' || !guid) return false;
  let answer;
  try { answer = await reads.published(guid); } catch { return false; }
  return !!answer && answer.state === 'present' && typeof answer.content === 'string' && bytesEqual(decodeBase64(answer.content), wanted);
}

/**
 * Apply a web-resource plan. A plan with a refusal or an unknown writes nothing. The binding in `managedBindings` is a
 * proposal: the build records it only after the row's solution membership is settled (and clears a recovered receipt
 * only after that, through settleWebResourceReceipt).
 * `reads` (webResourceReads over the same client) lets a write the SDK could not confirm be confirmed by the build's own
 * published read (publishedHolds); without it an unconfirmed write stays unconfirmed.
 */
async function applyWebResourceUpdate(plan, { sdk, reads }, ctx = {}) {
  const result = emptyResult();
  result.refused.push(...plan.refused);
  result.unknown.push(...plan.unknown);
  if (plan.refused.length || plan.unknown.length || !plan.action) return result;
  const record = (id, origin) => bindingRecord(ctx, { kind: KIND, key: plan.key, id, intentSha256: plan.desiredSha, origin });
  if (plan.action === 'noChange') {
    result.unchanged.push({ key: plan.key, kind: KIND, id: plan.id, managed: plan.bindUnchanged === true });
    if (plan.bindUnchanged) result.managedBindings.push(record(plan.id, plan.origin));
    return result;
  }
  if (plan.action === 'create') return applyCreate(plan, sdk, reads, ctx, result, record);
  try {
    await sdk.updateWebResource(plan.id, contentOf(plan.options));
  } catch (err) {
    // updateWebResource PATCHes, publishes and reads the published bytes back inside one call, and the SDK's error codes do
    // not say how far it got (an INVALID_ARGUMENT can come from its id check before the PATCH or from an answer after it),
    // so no thrown code proves nothing was sent: everything but the SDK's own "written, publication unconfirmed" is unknown.
    const code = err && typeof err.code === 'string' ? err.code : '';
    // The confirming read is of the row this plan wrote: an error naming another id is never confirmed by this row's bytes.
    const errId = err && err.id;
    const sameRow = !errId || normalizeGuid(errId) === normalizeGuid(plan.id);
    const confirmed = publicationCompleted(err) && sameRow && await publishedHolds(reads, plan.id, wantedBytes(plan.options));
    if (!confirmed) {
      if (code === 'WEB_RESOURCE_UNVERIFIED') unconfirmedOutcome(result, ctx, plan, errId || plan.id);
      else result.unknown.push({ ...refusal(plan.key, 'web-resource-write-unknown', 'the web resource write did not report its outcome; check it'), id: plan.id, possiblyPublished: true, ...(code ? { sdkCode: code } : {}) });
      return result;
    }
  }
  result.saved.push({ key: plan.key, kind: KIND, id: plan.id, published: true, ...(plan.receipt ? { clearsReceipt: true } : {}) });
  result.managedBindings.push(record(plan.id, plan.origin));
  return result;
}

async function applyCreate(plan, sdk, reads, ctx, result, record) {
  let serverId = '';
  let unverifiedId = '';
  const out = await runManagedCreate(ctx, { kind: KIND, key: plan.key, identity: { name: plan.key, uniqueName: true }, childKeys: [] }, async () => {
    // No caller id: the SDK cannot send one for a web resource, and an id the port allocated is never used for it.
    // createWebResource POSTs, then reads the new id from the answer, publishes and reads the published bytes back; it
    // throws INVALID_ARGUMENT AFTER the POST when the answer names no id. No code it throws proves nothing was sent, so a
    // throw is unknown (the next run finds the row by its unique name and asks before adopting it), never refused.
    try {
      const created = await sdk.createWebResource({ ...plan.options });
      serverId = normalizeGuid(created && created.id);
      return serverId ? { outcome: 'saved', code: '', sdkResult: created } : { outcome: 'unknown', code: 'WEB_RESOURCE_ID_MISSING' };
    } catch (err) {
      const code = err && typeof err.code === 'string' ? err.code : '';
      if (code === 'WEB_RESOURCE_UNVERIFIED') {
        // The row exists under err.id. When the build's own published read holds the bytes the create sent (a new EMPTY
        // resource reads back as `content: null`, which the SDK cannot accept), it is a confirmed create of that id - only
        // after a publish that completed (publicationCompleted); a refused publish keeps the create unconfirmed.
        const id = normalizeGuid(err.id);
        if (id && publicationCompleted(err) && await publishedHolds(reads, id, wantedBytes(plan.options))) {
          serverId = id;
          return { outcome: 'saved', code: '', sdkResult: { id, name: plan.options.name } };
        }
        unverifiedId = id;
        return { outcome: 'unknown', code };
      }
      return { outcome: 'unknown', code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : 'WRITE_OUTCOME_UNKNOWN' };
    }
  });
  if (unverifiedId) {
    unconfirmedOutcome(result, ctx, plan, unverifiedId);
    return result;
  }
  if (out.status === 'created' && serverId) {
    result.saved.push({ key: plan.key, kind: KIND, id: serverId, created: true, published: true });
    result.managedBindings.push(record(serverId, 'created'));
    return result;
  }
  if (out.status === 'refused' && !out.executed) {
    // The port refused without running the create (no port, a request it rejects): the SDK was never called.
    result.refused.push(refusal(plan.key, 'web-resource-rejected', `the web resource was not created: the creation port refused it (${out.code || 'refused'})`));
    return result;
  }
  // The SDK may have created and published the row while the port's answer failed or disagreed: possibly written and live.
  result.unknown.push({ ...refusal(plan.key, serverId ? 'creation-settlement-disagreed' : 'web-resource-write-unknown', 'the web resource create did not settle; it may exist and be published \u2014 the next run finds it by name and asks before adopting it'), id: serverId || null, possiblyPublished: true });
  return result;
}

/**
 * After the build settled a web resource (solution membership added, binding recorded), clear the receipt the write
 * recovered. The store clears only the entry revision this run read, so a newer receipt another build noted survives.
 */
function settleWebResourceReceipt(ctx, plan, result) {
  const recovered = (result.saved || []).some((s) => s.clearsReceipt === true);
  if (!recovered || (result.refused || []).length || (result.unknown || []).length) return false;
  if (!ctx.unconfirmed || typeof ctx.unconfirmed.clear !== 'function') return false;
  ctx.unconfirmed.clear(plan.name);
  return true;
}

module.exports = {
  KIND,
  WEB_RESOURCE_COMPONENT_TYPE,
  isDeclaredWebResource,
  webResourceReads,
  readWebResourceDependents,
  planWebResourceUpdate,
  applyWebResourceUpdate,
  settleWebResourceReceipt,
};
