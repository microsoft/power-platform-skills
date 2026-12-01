'use strict';
// Write verbs for the strict Web API fake (helpers/strict-web-api.js): each call declares ONE expectation whose answer is the
// one Dataverse gave in the recorded runs (evals/model-apps/engine/recordings/route-oracle/{build,data,teardown}), and keeps a
// LEDGER of what the server holds once that answer is due — so a proof can say "the create was applied and its answer was
// lost" and later read back what an honest server would show.
//
//   const verbs = createWriteVerbs(api);
//   const id = verbs.create('accounts');                        // POST → 204, OData-EntityId, ETag
//   verbs.update('accounts', id, { ifMatch: 'W/"5172"' });      // PATCH If-Match → 204
//   verbs.create('accounts', { answer: 'drop' });               // applied, then its answer lost (reset before the headers)
//   verbs.readBack('accounts', id);                             // GET → 200 with the ledger's row, or 404 if it never landed
//
// The fake stays declarative: an expectation is written down before the request is sent, and the ledger is updated at
// declaration, in the order the test declares. A proof that sends its writes in another order than it declares them reads
// the ledger as the test wrote it, not as a server would have applied them.
//
// ANSWERS (the `answer` option of every verb):
//   undefined          applied, and answered as recorded;
//   'drop'             applied, then the answer is LOST: the connection reset after the request left and before any of the
//                      answer was read (lost: reset, before-headers). This is the one silence the engine reads as "may have
//                      been applied" (transport/answer-evidence.js createAnswerLost: a row create's error carries
//                      CREATE_ANSWER_LOST), so it is the "unanswered write" a proof must judge as possibly applied;
//   'drop-unapplied'   not applied, and the same lost answer: the same silence, the other truth;
//   'timeout'          applied, and nothing came back before the host's deadline (noAnswer). The engine reads a timeout as
//                      ended by the caller, not as a lost answer, and remembers the send as ambiguous for its retries;
//   { refuse: { status, code, message? } }
//                      not applied, answered with a Dataverse OData error ({ error: { code, message } });
//   { throttle: seconds }
//                      not applied, answered 429 with Retry-After and the service-protection code the recordings show
//                      (transport/answer-evidence.js reads 0x80072322 as a throttle); declare the retry as its own verb.
//
// Answer shapes, from the recordings:
//   create              204, OData-Version 4.0, OData-EntityId <origin>/api/data/<v>/<set>(<id>), ETag W/"<n>", no body
//   update / delete     204, OData-Version 4.0, no body
//   CreateMultiple      200, application/json; odata.metadata=minimal, { "Ids": [<id>, …] }
//   AddSolutionComponent 200, { "id": <component row id> } (the recordings keep only its length: 45 bytes, which is this shape)
//   PublishXml          204
//   $batch              200, multipart/mixed; boundary=batchresponse_<id>, one "HTTP/1.1 204 No Content" part per change
//   429                 application/json; odata.metadata=minimal, Retry-After, { error: { code: '0x80072322', message } }

const THROTTLE_MESSAGE = 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.';
const NOT_FOUND = Object.freeze({ code: '0x80040217', message: 'The requested record was not found or you do not have sufficient permissions to view it.' });
const ANSWER_WORDS = Object.freeze(['drop', 'drop-unapplied', 'timeout']);
const LOST = Object.freeze({ lost: Object.freeze({ cause: 'reset', phase: 'before-headers' }) });

/**
 * @param {ReturnType<import('./strict-web-api.js').createStrictWebApi>} api
 * @param {{ origin?: string, version?: string, firstId?: number, firstEtag?: number }} [options]
 */
function createWriteVerbs(api, { origin = 'https://contoso.crm.dynamics.com', version = 'v9.0', firstId = 0x8d0, firstEtag = 5172 } = {}) {
  let nextId = firstId;
  let nextEtag = firstEtag;
  const ledger = new Map(); // `<set>(<id>)` → { row, etag }
  const declared = [];
  const base = `/api/data/${version}`;
  // The recordings' id style: a fixed prefix and a counter, so a proof's ids are readable and stable.
  const mintId = () => { const n = nextId; nextId += 1; return `f0e00000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`; };
  const mintEtag = () => { const n = nextEtag; nextEtag += 1; return `W/"${n}"`; };

  function answerOf(answer, reply) {
    if (answer === undefined) return { applied: true, spec: { reply } };
    if (answer === 'drop') return { applied: true, spec: LOST };
    if (answer === 'drop-unapplied') return { applied: false, spec: LOST };
    if (answer === 'timeout') return { applied: true, spec: { noAnswer: true } };
    if (answer && typeof answer === 'object' && answer.refuse) {
      const { status, code, message = `refused (${code})` } = answer.refuse;
      if (!Number.isInteger(status) || status < 400 || typeof code !== 'string') throw new TypeError('write verbs: refuse is { status (4xx/5xx), code, message? }');
      return { applied: false, spec: { reply: { status, headers: { 'Content-Type': 'application/json; odata.metadata=minimal' }, body: { error: { code, message } } } } };
    }
    if (answer && typeof answer === 'object' && answer.throttle !== undefined) {
      if (!(Number.isInteger(answer.throttle) && answer.throttle >= 0)) throw new TypeError('write verbs: throttle is the Retry-After in whole seconds');
      return { applied: false, spec: { reply: { status: 429, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', 'Retry-After': String(answer.throttle) }, body: { error: { code: '0x80072322', message: THROTTLE_MESSAGE } } } } };
    }
    throw new TypeError(`write verbs: answer is one of ${ANSWER_WORDS.join(', ')}, { refuse }, { throttle } or omitted`);
  }

  function declare(verb, expectation, answer, reply, apply) {
    const { applied, spec } = answerOf(answer, reply);
    api.expect({ ...expectation, ...spec });
    if (applied) apply();
    declared.push(Object.freeze({ verb, method: expectation.method, path: expectation.path, applied, answer: answer === undefined ? 'reply' : typeof answer === 'string' ? answer : Object.keys(answer)[0] }));
  }

  const ODATA = Object.freeze({ 'OData-Version': '4.0' });
  const key = (set, id) => `${set}(${id})`;

  return Object.freeze({
    /** POST <set>: answers the new row's id (the one the test gives, or a minted one). */
    create(set, { id = mintId(), body, answer, headers } = {}) {
      const etag = mintEtag();
      declare('create', { method: 'POST', path: `${base}/${set}`, ...(body === undefined ? { anyBody: true } : { body }), ...(headers ? { headers } : {}) }, answer,
        { status: 204, headers: { ...ODATA, 'OData-EntityId': `${origin}${base}/${set}(${id})`, ETag: etag } },
        () => ledger.set(key(set, id), { row: body && typeof body === 'object' ? { ...body } : {}, etag }));
      return id;
    },
    /** PATCH <set>(<id>), with If-Match when given. */
    update(set, id, { ifMatch, body, answer } = {}) {
      const etag = mintEtag();
      declare('update', { method: 'PATCH', path: `${base}/${set}(${id})`, ...(body === undefined ? { anyBody: true } : { body }), ...(ifMatch ? { headers: { 'If-Match': ifMatch } } : {}) }, answer,
        { status: 204, headers: { ...ODATA } },
        () => { const was = ledger.get(key(set, id)) || { row: {} }; ledger.set(key(set, id), { row: { ...was.row, ...(body && typeof body === 'object' ? body : {}) }, etag }); });
      return etag;
    },
    /** DELETE <set>(<id>). */
    remove(set, id, { ifMatch, answer } = {}) {
      declare('delete', { method: 'DELETE', path: `${base}/${set}(${id})`, ...(ifMatch ? { headers: { 'If-Match': ifMatch } } : {}) }, answer,
        { status: 204, headers: { ...ODATA } },
        () => ledger.delete(key(set, id)));
    },
    /** POST <set>/Microsoft.Dynamics.CRM.CreateMultiple: answers the ids, in the order of the targets. */
    createMultiple(set, { count, ids = Array.from({ length: count }, mintId), answer } = {}) {
      declare('CreateMultiple', { method: 'POST', path: `${base}/${set}/Microsoft.Dynamics.CRM.CreateMultiple`, anyBody: true }, answer,
        { status: 200, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', ...ODATA }, body: { Ids: ids } },
        () => { for (const id of ids) ledger.set(key(set, id), { row: {}, etag: mintEtag() }); });
      return ids;
    },
    /** POST PublishXml. */
    publishXml({ answer } = {}) {
      declare('PublishXml', { method: 'POST', path: `${base}/PublishXml`, anyBody: true }, answer, { status: 204, headers: { ...ODATA } }, () => {});
    },
    /** POST AddSolutionComponent: answers the solution component row's id. */
    addSolutionComponent({ id = mintId(), answer } = {}) {
      declare('AddSolutionComponent', { method: 'POST', path: `${base}/AddSolutionComponent`, anyBody: true }, answer,
        { status: 200, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', ...ODATA }, body: { id } },
        () => ledger.set(key('solutioncomponents', id), { row: {}, etag: mintEtag() }));
      return id;
    },
    /**
     * POST $batch with ONE change set of `changes` entries, each answered 204 (the recordings' only change-set answer). The
     * request is any body (its boundaries are the client's own ids); `apply` records what the change set did in the ledger.
     */
    batch({ changes, boundary = mintId(), answer, apply = () => {} } = {}) {
      if (!(Number.isInteger(changes) && changes > 0)) throw new TypeError('write verbs: batch needs a whole number of changes');
      const outer = `batchresponse_${boundary}`;
      const inner = `changesetresponse_${boundary}`;
      const parts = Array.from({ length: changes }, (_, i) => [
        `--${inner}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '',
        'HTTP/1.1 204 No Content', 'OData-Version: 4.0', '', '',
      ].join('\r\n')).join('');
      const text = [`--${outer}`, `Content-Type: multipart/mixed; boundary=${inner}`, '', '', parts + `--${inner}--`, `--${outer}--`, ''].join('\r\n');
      declare('$batch', { method: 'POST', path: `${base}/$batch`, anyBody: true }, answer,
        { status: 200, headers: { 'Content-Type': `multipart/mixed; boundary=${outer}`, ...ODATA }, body: text }, apply);
    },
    /** GET <set>(<id>) (any query): 200 with the ledger's row and its ETag, or 404 when the server holds none. */
    readBack(set, id, { select } = {}) {
      const held = ledger.get(key(set, id));
      api.expect({
        method: 'GET', path: `${base}/${set}(${id})`, anyQuery: true,
        reply: held
          ? { status: 200, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', ...ODATA, ETag: held.etag }, body: { '@odata.etag': held.etag, ...held.row, ...(select ? { [select]: id } : {}) } }
          : { status: 404, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', ...ODATA }, body: { error: NOT_FOUND } },
      });
      return held ? held.etag : null;
    },
    /** What the server holds now, by `<set>(<id>)`. */
    held: () => Object.fromEntries([...ledger].map(([name, { row, etag }]) => [name, { row: { ...row }, etag }])),
    declared: () => declared.slice(),
  });
}

module.exports = { createWriteVerbs, THROTTLE_MESSAGE };
