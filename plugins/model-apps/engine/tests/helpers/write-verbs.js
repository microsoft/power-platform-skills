'use strict';
// Write verbs for the strict Web API fake (helpers/strict-web-api.js): each call declares ONE expectation whose answer is the
// one Dataverse gave in the recorded runs (evals/model-apps/engine/recordings/route-oracle/{build,data,teardown}), and keeps a
// LEDGER of what the server holds — so a proof can say "the create was applied and its answer was lost" and later read back
// what an honest server would show.
//
//   const verbs = createWriteVerbs(api);
//   const id = verbs.create('accounts');                        // POST → 204, OData-EntityId, ETag
//   verbs.update('accounts', id, { ifMatch: 'W/"5172"' });      // PATCH If-Match → 204, ETag
//   verbs.create('accounts', { answer: 'drop' });               // applied, then its answer lost (reset before the headers)
//   verbs.readBack('accounts', id);                             // GET → 200 with the ledger's row, or 404 if it never landed
//
// WHEN THE LEDGER CHANGES. The expectation is declared ahead, but what the server holds changes when the request is SENT (the
// fake's `answerAt`, called the moment it has the request), and every answer that depends on the ledger — a readBack's row, a
// duplicate create's 412, an update's 404 — is decided then too. So a read sent before a write does not see it, whatever
// order the test declared them in, and a proof that sends in another order than it declares is judged as a server would.
//
// WHAT THE SERVER DECIDES BY ITSELF (whatever `answer` asked for, unless it was refuse / throttle / notSent):
//   create of a row the ledger holds    412 0x80040237, not applied (a record with matching key values already exists);
//   update / delete with If-Match       404 0x80040217 on a missing row; 412 0x80060882 on a stale ETag ('*' matches any row);
//   update with no If-Match              an upsert: a missing row is created (Dataverse's PATCH);
//   delete of a missing row              404 0x80040217.
// A decided error is answered as recorded, and `answer` 'drop' / 'timeout' still lose it as asked: the request arrived, the
// server refused it, and the client never heard.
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
//   { notSent: cause } not applied, never sent: the transport refused it first (one of the http port's causes);
//   { refuse: { status, code, message? } }
//                      not applied, answered with a Dataverse OData error ({ error: { code, message } });
//   { throttle: seconds }
//                      not applied, answered 429 with Retry-After and the service-protection code the recordings show
//                      (transport/answer-evidence.js reads 0x80072322 as a throttle); declare the retry as its own verb.
//
// Answer shapes, from the recordings (header names as the service spells them; the fake matches them in any case):
//   create              204: OData-Version, OData-EntityId <origin>/api/data/<v>/<set>(<id>), ETag W/"<n>"; no body.
//                       With `representation: '<key column>'` (the request has ?$select=<key> and Prefer:
//                       return=representation): 201, Content-Type, OData-Version, OData-EntityId, ETag, and the body
//                       {"@odata.etag":"W/\"<n>\"","<key>":"<id>"} — byte for byte a recorded savedqueries answer.
//   update              204: OData-Version, OData-EntityId, ETag; with `representation`: 200, Content-Type, OData-Version, ETag
//                       and the same body.
//   delete              204: OData-Version.
//   CreateMultiple      200, application/json; odata.metadata=minimal, { "Ids": [<id>, …] }
//   AddSolutionComponent 200, { "id": <component row id> } (the recordings keep only its length: 45 bytes, which is this shape)
//   PublishXml          204
//   $batch              200, multipart/mixed; boundary=batchresponse_<id>: one change set, one part per change with its own
//                       status (204 unless given); a change set with a failed part answers that part alone, and applies none.
//   an error            Content-Type application/json; odata.metadata=minimal, OData-Version 4.0, { error: { code, message } };
//                       429 adds Retry-After.

const THROTTLE_MESSAGE = 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.';
// The codes and messages Dataverse answered in the recordings (each one's body matches a recorded answer's sha256).
const NOT_FOUND = Object.freeze({ code: '0x80040217', message: 'The requested record was not found or you do not have sufficient permissions to view it.' });
const DUPLICATE = Object.freeze({ code: '0x80040237', message: 'A record with matching key values already exists.' });
const STALE = Object.freeze({ code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' });
const ANSWER_WORDS = Object.freeze(['drop', 'drop-unapplied', 'timeout']);
const LOST = Object.freeze({ lost: Object.freeze({ cause: 'reset', phase: 'before-headers' }) });
const JSON_TYPE = 'application/json; odata.metadata=minimal';
const ODATA = Object.freeze({ 'OData-Version': '4.0' });
// Reason phrases a change set's parts use (the status line of each part).
const REASONS = Object.freeze({ 200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 404: 'Not Found', 412: 'Precondition Failed', 429: 'Too Many Requests', 500: 'Internal Server Error' });

const errorReply = (status, { code, message }, extra = {}) => ({ status, headers: { 'Content-Type': JSON_TYPE, ...ODATA, ...extra }, body: { error: { code, message } } });

// The `answer` option, read once when the verb is declared.
function answerOf(answer) {
  if (answer === undefined) return { kind: 'reply' };
  if (ANSWER_WORDS.includes(answer)) return { kind: answer };
  if (answer && typeof answer === 'object' && answer.refuse) {
    const { status, code, message = `refused (${code})` } = answer.refuse;
    if (!Number.isInteger(status) || status < 400 || typeof code !== 'string') throw new TypeError('write verbs: refuse is { status (4xx/5xx), code, message? }');
    return { kind: 'refuse', reply: errorReply(status, { code, message }) };
  }
  if (answer && typeof answer === 'object' && answer.throttle !== undefined) {
    if (!(Number.isInteger(answer.throttle) && answer.throttle >= 0)) throw new TypeError('write verbs: throttle is the Retry-After in whole seconds');
    return { kind: 'throttle', reply: errorReply(429, { code: '0x80072322', message: THROTTLE_MESSAGE }, { 'Retry-After': String(answer.throttle) }) };
  }
  if (answer && typeof answer === 'object' && typeof answer.notSent === 'string') return { kind: 'not-sent', cause: answer.notSent };
  throw new TypeError(`write verbs: answer is one of ${ANSWER_WORDS.join(', ')}, { notSent }, { refuse }, { throttle } or omitted`);
}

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
  const key = (set, id) => `${set}(${id})`;
  const entityId = (set, id) => `${origin}${base}/${set}(${id})`;
  const bodyRow = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {});

  // Declare one expectation whose answer is decided at send: `decide()` answers what the server does with the request now —
  // `{ reply, apply? }` — and `answer` says how much of that the client hears.
  function declare(verb, expectation, answer, decide) {
    const how = answerOf(answer);
    const entry = { verb, method: expectation.method, path: expectation.path, answer: answer === undefined ? 'reply' : typeof answer === 'string' ? answer : Object.keys(answer)[0], sent: false, applied: false, status: null };
    declared.push(entry);
    api.expect({
      ...expectation,
      answerAt() {
        entry.sent = true;
        if (how.kind === 'not-sent') return { notSent: { cause: how.cause } };
        if (how.kind === 'refuse' || how.kind === 'throttle') { entry.status = how.reply.status; return { reply: how.reply }; }
        const { reply, apply } = decide();
        const applies = apply !== undefined && how.kind !== 'drop-unapplied';
        if (applies) { apply(); entry.applied = true; }
        if (how.kind === 'reply') { entry.status = reply.status; return { reply }; }
        return how.kind === 'timeout' ? { noAnswer: true } : LOST;
      },
    });
  }
  // The request half of a verb that may ask for its representation: `?$select=<key>` and Prefer: return=representation.
  function requestOf(method, path, { body, headers, query, representation }) {
    const asked = representation === undefined ? {} : { Prefer: 'return=representation' };
    const q = query !== undefined ? query : representation !== undefined ? `$select=${representation}` : undefined;
    const all = { ...asked, ...(headers || {}) };
    return {
      method, path, ...(body === undefined ? { anyBody: true } : { body }),
      ...(Object.keys(all).length ? { headers: all } : {}), ...(q !== undefined ? { query: q } : {}),
    };
  }
  const representationOf = (etag, column, id) => ({ '@odata.etag': etag, [column]: id });
  // If-Match against what the ledger holds now: null when it holds, else the error the server answers.
  function precondition(held, ifMatch) {
    if (ifMatch === undefined) return null;
    if (held === undefined) return errorReply(404, NOT_FOUND);
    return ifMatch === '*' || ifMatch === held.etag ? null : errorReply(412, STALE);
  }

  return Object.freeze({
    /** POST <set>: answers the new row's id (the one the test gives, or a minted one). */
    create(set, { id = mintId(), body, answer, headers, query, representation } = {}) {
      const etag = mintEtag();
      declare('create', requestOf('POST', `${base}/${set}`, { body, headers, query, representation }), answer, () => {
        if (ledger.has(key(set, id))) return { reply: errorReply(412, DUPLICATE) };
        const apply = () => ledger.set(key(set, id), { row: bodyRow(body), etag });
        const head = { ...ODATA, 'OData-EntityId': entityId(set, id), ETag: etag };
        if (representation === undefined) return { reply: { status: 204, headers: head }, apply };
        return { reply: { status: 201, headers: { 'Content-Type': JSON_TYPE, ...head }, body: representationOf(etag, representation, id) }, apply };
      });
      return id;
    },
    /** PATCH <set>(<id>), with If-Match when given: answers the ETag the row has once the update lands. */
    update(set, id, { ifMatch, body, answer, headers, query, representation } = {}) {
      const etag = mintEtag();
      const asked = { ...(headers || {}), ...(ifMatch ? { 'If-Match': ifMatch } : {}) };
      declare('update', requestOf('PATCH', `${base}/${set}(${id})`, { body, headers: asked, query, representation }), answer, () => {
        const held = ledger.get(key(set, id));
        const refused = precondition(held, ifMatch);
        if (refused) return { reply: refused };
        const apply = () => ledger.set(key(set, id), { row: { ...(held ? held.row : {}), ...bodyRow(body) }, etag });
        if (representation === undefined) return { reply: { status: 204, headers: { ...ODATA, 'OData-EntityId': entityId(set, id), ETag: etag } }, apply };
        return { reply: { status: 200, headers: { 'Content-Type': JSON_TYPE, ...ODATA, ETag: etag }, body: representationOf(etag, representation, id) }, apply };
      });
      return etag;
    },
    /** DELETE <set>(<id>). */
    remove(set, id, { ifMatch, answer } = {}) {
      declare('delete', { method: 'DELETE', path: `${base}/${set}(${id})`, ...(ifMatch ? { headers: { 'If-Match': ifMatch } } : {}) }, answer, () => {
        const held = ledger.get(key(set, id));
        const refused = held === undefined ? errorReply(404, NOT_FOUND) : precondition(held, ifMatch);
        if (refused) return { reply: refused };
        return { reply: { status: 204, headers: { ...ODATA } }, apply: () => ledger.delete(key(set, id)) };
      });
    },
    /** POST <set>/Microsoft.Dynamics.CRM.CreateMultiple: answers the ids, in the order of the targets. */
    createMultiple(set, { count, ids = Array.from({ length: count }, mintId), answer } = {}) {
      const etags = ids.map(() => mintEtag());
      declare('CreateMultiple', { method: 'POST', path: `${base}/${set}/Microsoft.Dynamics.CRM.CreateMultiple`, anyBody: true }, answer, () => {
        if (ids.some((id) => ledger.has(key(set, id)))) return { reply: errorReply(412, DUPLICATE) };
        return {
          reply: { status: 200, headers: { 'Content-Type': JSON_TYPE, ...ODATA }, body: { Ids: ids } },
          apply: () => { ids.forEach((id, i) => ledger.set(key(set, id), { row: {}, etag: etags[i] })); },
        };
      });
      return ids;
    },
    /** POST PublishXml. */
    publishXml({ answer } = {}) {
      declare('PublishXml', { method: 'POST', path: `${base}/PublishXml`, anyBody: true }, answer, () => ({ reply: { status: 204, headers: { ...ODATA } }, apply: () => {} }));
    },
    /** POST AddSolutionComponent: answers the solution component row's id. */
    addSolutionComponent({ id = mintId(), answer } = {}) {
      const etag = mintEtag();
      declare('AddSolutionComponent', { method: 'POST', path: `${base}/AddSolutionComponent`, anyBody: true }, answer, () => ({
        reply: { status: 200, headers: { 'Content-Type': JSON_TYPE, ...ODATA }, body: { id } },
        apply: () => ledger.set(key('solutioncomponents', id), { row: {}, etag }),
      }));
      return id;
    },
    /**
     * POST $batch with ONE change set. `parts` gives each change's answer ({ status, headers?, body? }, 204 by default); or
     * `changes` that many 204s. The request is any body (its boundaries are the client's own ids). `apply` records what the
     * change set did in the ledger — called at send, and only when every part succeeded (a change set is atomic).
     */
    batch({ changes, parts, boundary = mintId(), answer, apply = () => {} } = {}) {
      const given = parts !== undefined ? parts : Number.isInteger(changes) && changes > 0 ? Array.from({ length: changes }, () => ({ status: 204 })) : null;
      if (!Array.isArray(given) || given.length === 0 || !given.every((p) => p && Number.isInteger(p.status))) throw new TypeError('write verbs: batch needs parts ({ status, headers?, body? }) or a whole number of changes');
      const outer = `batchresponse_${boundary}`;
      const inner = `changesetresponse_${boundary}`;
      const failed = given.findIndex((p) => p.status >= 400);
      // A failed change set answers only the part that failed, under its own Content-ID; a good one answers every part.
      const shown = failed === -1 ? given.map((p, i) => [p, i + 1]) : [[given[failed], failed + 1]];
      // The multipart framing the service writes (helpers/fake-lifecycle-org.js batchAnswer): each part's head, a blank line
      // that ends its HTTP headers, then its body or an empty line, then the next delimiter on its own line.
      const lines = [`--${outer}`, `Content-Type: multipart/mixed; boundary=${inner}`, ''];
      for (const [part, contentId] of shown) {
        const headers = { ...(part.headers || {}) };
        const body = part.body === undefined ? null : typeof part.body === 'string' ? part.body : JSON.stringify(part.body);
        lines.push(
          [
            `--${inner}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${contentId}`, '',
            `HTTP/1.1 ${part.status} ${REASONS[part.status] || 'Unknown'}`,
            ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
            'OData-Version: 4.0',
            ...(body === null ? [''] : [`Content-Type: ${JSON_TYPE}`, '', body]),
            '',
          ].join('\r\n'),
        );
      }
      lines.push(`--${inner}--`, `--${outer}--`, '');
      const text = lines.join('\r\n');
      declare('$batch', { method: 'POST', path: `${base}/$batch`, anyBody: true }, answer, () => ({
        reply: { status: 200, headers: { 'Content-Type': `multipart/mixed; boundary=${outer}`, ...ODATA }, body: text },
        ...(failed === -1 ? { apply } : {}),
      }));
    },
    /** GET <set>(<id>) (any query): 200 with the ledger's row and its ETag as it is when the read is SENT, or 404. */
    readBack(set, id, { select } = {}) {
      api.expect({
        method: 'GET', path: `${base}/${set}(${id})`, anyQuery: true,
        answerAt() {
          const held = ledger.get(key(set, id));
          return held
            ? { reply: { status: 200, headers: { 'Content-Type': JSON_TYPE, ...ODATA, ETag: held.etag }, body: { '@odata.etag': held.etag, ...held.row, ...(select ? { [select]: id } : {}) } } }
            : { reply: errorReply(404, NOT_FOUND) };
        },
      });
    },
    /** What the server holds now, by `<set>(<id>)`. */
    held: () => Object.fromEntries([...ledger].map(([name, { row, etag }]) => [name, { row: { ...row }, etag }])),
    /** Each declared verb and what became of it: sent, applied, and the status the server answered (null when none). */
    declared: () => declared.map((entry) => Object.freeze({ ...entry })),
  });
}

module.exports = { createWriteVerbs, THROTTLE_MESSAGE, NOT_FOUND, DUPLICATE, STALE };
