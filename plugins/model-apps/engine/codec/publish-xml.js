'use strict';
// The plugin's OWN publishes - the `PublishXml` requests it sends itself, beside the ones the SDK sends - go out through here, and only here.
//
// The HTTP client (engine/transport/http-client.js) is the ONE layer that re-sends a publish, and only one SQL chose as a deadlock victim - its
// transaction was rolled back, so it did nothing - 1 s, 2 s and 4 s apart. Every other failed publish is sent once (`publishOnce`): one the
// customization lock refused is not shown to have changed nothing, and an accepted re-send of one was measured publishing old content. The
// SDK's connection is made with `deadlockResend: false` (engine/transport/sdk-session.js), so neither the SDK nor this function sends it
// again on top: a publish costs the client's sends and no more, whoever made it.
//
// The request (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml):
//   POST /PublishXml  { "ParameterXml": "<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>" }
// `dataverse` is the SDK's Dataverse client (an SDK's `dataverse`), whose `post` answers `{ status, headers, body }` with the body parsed and
// throws only for a failure of the transport.

/** Send `{ ParameterXml: parameterXml }` to PublishXml once. Answers the answer, as it came. */
function postPublishXml(dataverse, parameterXml) {
  return dataverse.post('/PublishXml', { ParameterXml: parameterXml });
}

/**
 * Whether `response` says the publish was done: a 2xx that carries no OData error. A 2xx whose body is an error,
 *   HTTP 200  { "error": { "code": "0x80040216", "message": "..." } }          (some surfaces spell the envelope `Error`)
 * says both, so it proves neither: it is no publish done, and governed-answer.js classes it as unknown, which leaves the publish owed.
 * A gateway's HTML page or damaged UTF-8/JSON under a 2xx likewise proves nothing.
 */
function saysPublished(response) {
  if (!response || !(response.status >= 200 && response.status < 300)) return false;
  let { body } = response;
  if (body && typeof body === 'object' && require('../support/bytes.js').isBytes(body)) {
    body = require('../support/utf8.js').decodeUtf8Fatal(body);
    if (body === null) return false;
  }
  if (typeof body === 'string') {
    if (/^\s*</.test(body)) return false;
    if (/^\s*\{/.test(body)) {
      try { body = JSON.parse(body.replace(/^\uFEFF/, '')); } catch { return false; }
    }
  }
  return !(body && typeof body === 'object' && (body.error || body.Error));
}

module.exports = { postPublishXml, saysPublished };
