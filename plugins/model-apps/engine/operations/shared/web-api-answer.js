'use strict';
// What a Web API request answers, as dataverse.request and dataverse.read both declare it: the status is the environment's number;
// the data and headers are what it answered - what the caller asked for, handed back. One schema, held here, in a file that is not
// an operation, because two operations declare it: an operation's file never requires another operation's.
// A hosted engine answers HOSTED_WEB_API_ANSWER instead: never the header map, only what the engine read from it when the caller
// asked (transport/hosted-response-metadata.js) - the row version as its ETag, and the seconds a Retry-After asks for. So a hosted
// engine describes `includeHeaders` as that (HOSTED_INPUT_DESCRIPTIONS, operations/registry.js hostedInputDescriptions); the
// command line describes it as it always did.

const { R } = require('../../contract/result-schema.js');

const WEB_API_ANSWER = R.object({
  status: R.count,
  data: R.requested,
  headers: R.requested,
});

const HOSTED_WEB_API_ANSWER = R.object({
  status: R.count,
  data: R.requested,
  responseMetadata: R.object({
    etag: R.requested,
    retryAfterSeconds: R.count,
  }),
});

const HOSTED_INPUT_DESCRIPTIONS = Object.freeze({
  includeHeaders: 'answer responseMetadata too: the row version (etag) and the seconds a Retry-After asks for (retryAfterSeconds), read from the response headers - never the headers themselves',
});

module.exports = { WEB_API_ANSWER, HOSTED_WEB_API_ANSWER, HOSTED_INPUT_DESCRIPTIONS };
