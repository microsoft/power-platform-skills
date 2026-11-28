'use strict';
// The plugin's OWN publishes — the `PublishXml` requests it sends itself, beside the ones the SDK sends — go out through here, and only here.
//
// The HTTP client (engine/transport/http-client.js) is the ONE layer that re-sends a publish, and only one SQL chose as a deadlock victim — its
// transaction was rolled back, so it did nothing — 1 s, 2 s and 4 s apart. Every other failed publish is sent once (`publishOnce`): one the
// customization lock refused is not shown to have changed nothing, and an accepted re-send of one was measured publishing old content. The
// SDK's connection is made with `deadlockResend: false` (engine/compat/sdk-v1-over-v2.js), so neither the SDK nor this function sends it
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

module.exports = { postPublishXml };
