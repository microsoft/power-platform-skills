'use strict';
// The readable message of an SDK error, an exception or a thrown string - what a teardown line or an error entry says about it. A URL it quotes is quoted without its
// query (engine/support/url-query.js requestErrorText): the SDK's `HTTP 404 from <url>: ...` is rebuilt from the error's own `url`, never read out of the sentence.
const { requestErrorText } = require('./url-query.js');

function errMsg(err) {
  return requestErrorText(err);
}

module.exports = { errMsg };
