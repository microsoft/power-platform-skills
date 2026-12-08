'use strict';
// What a Web API request answers, as dataverse.request and dataverse.read both declare it: the status is the environment's number;
// the data and headers are what it answered — what the caller asked for, handed back. One schema, held here, in a file that is not
// an operation, because two operations declare it: an operation's file never requires another operation's.

const { R } = require('../../contract/result-schema.js');

const WEB_API_ANSWER = R.object({
  status: R.count,
  data: R.requested,
  headers: R.requested,
});

module.exports = { WEB_API_ANSWER };
