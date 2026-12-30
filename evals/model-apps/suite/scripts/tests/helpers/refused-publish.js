'use strict';
// The error the SDK raises for a publish the service ANSWERED with a failure - a refusal, unless another status is asked for: its ConnectionError, the answer's status its
// own and the answer's body its `cause`. It is the one shape an answered publish has, by value (`publish: { kind: 'failed', error }`) or thrown: the SDK makes no other error of an answer to it, the
// plugin's HTTP client hands an answer back and gives an error it throws no status, and the plugin's own error for a raw publish carries the answer (governed-answer.js, what proves a refusal).
// A plain error with a number on it is raised by none of them, and proves nothing.
const { ConnectionError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const PUBLISH_URL = 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml';
const answeredPublish = (message, { statusCode = 400, code = '0x80040203' } = {}) => new ConnectionError(PUBLISH_URL, statusCode, message, { error: { code, message } });
/** The words that error is printed with, for a line that quotes it whole. */
const answeredWords = (message, statusCode = 400) => `HTTP ${statusCode} from ${PUBLISH_URL}: ${message}`;

module.exports = { answeredPublish, answeredWords };
