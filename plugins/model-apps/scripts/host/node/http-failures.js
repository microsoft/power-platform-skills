'use strict';
// How the Node http adapter (node/http.js) words a failure: the port's closed cause for a Node error code, and the words Node's
// own request client gave it, kept beside the outcome for the command line to print. A module of its own so the adapter holds
// only the attempt.

// Node's error codes, mapped to the port's closed cause list. Only `error.code` decides, never the message: a message can quote
// a host name, and a host name can spell anything. The transient group (reset, timeout, dns-temporary) is the one the plugin's
// retry policy already treats as transient: ECONNRESET, ETIMEDOUT, ESOCKETTIMEDOUT, ECONNABORTED, EPIPE, EAI_AGAIN.
//   EAI_AGAIN                                       dns-temporary  (the resolver could not answer now)
//   ENOTFOUND, EAI_FAIL, EAI_NONAME                 dns-permanent  (the name does not resolve)
//   ECONNRESET, EPIPE, ECONNABORTED                 reset
//   ETIMEDOUT, ESOCKETTIMEDOUT                      timeout
//   ERR_TLS_*, ERR_SSL_*, OpenSSL's X.509 codes     tls
//   ECONNREFUSED, EHOSTUNREACH, ENETUNREACH,
//   no code, anything else                          other
// See https://nodejs.org/api/errors.html#common-system-errors, https://nodejs.org/api/dns.html#error-codes and
// https://nodejs.org/api/tls.html#x509-certificate-error-codes
const CODE_CAUSES = Object.freeze({
  EAI_AGAIN: 'dns-temporary',
  ENOTFOUND: 'dns-permanent',
  EAI_FAIL: 'dns-permanent',
  EAI_NONAME: 'dns-permanent',
  ECONNRESET: 'reset',
  EPIPE: 'reset',
  ECONNABORTED: 'reset',
  ETIMEDOUT: 'timeout',
  ESOCKETTIMEDOUT: 'timeout',
});
// OpenSSL's certificate verification codes, as Node reports them (the x509 list linked above).
const X509_CODE = /^(CERT_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|HOSTNAME_MISMATCH$|INVALID_CA$|PATH_LENGTH_EXCEEDED$|INVALID_PURPOSE$)/;

function causeOfNodeError(error) {
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : '';
  if (Object.prototype.hasOwnProperty.call(CODE_CAUSES, code)) return CODE_CAUSES[code];
  if (code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_') || X509_CODE.test(code)) return 'tls';
  return 'other';
}

const notSent = (cause) => ({ kind: 'not-sent', cause });

// The words Node's own request client gives a failure, kept OUTSIDE the outcome: an outcome never carries free text (a message
// can quote a host name or a certificate's names, and the engine must not read meaning into it), but the command line has
// always printed these words, and its retry policy reads the code beside them (host/sdk-http-client.js). Keyed by the outcome
// object the adapter answered, weakly, so nothing is kept once the caller drops the outcome; only the Node composition
// (scripts/host/node-transport.js) reads it, through failureWords. The words are those host/dataverse-auth.js makeRequest
// reports for the same event, so the command line prints the same text whichever client sent the request:
//   req 'error'                 Node's error message, and its code
//   socket inactivity           'Request timed out' / 'Request timed out before the response completed' (status seen)
//   res 'aborted'               'Response aborted before it completed'
//   res 'error'                 'Response failed before it completed: <Node's message>' (no code)
//   res 'close' before the end  'Connection closed before the response completed'
// A failure the adapter decides itself (the deadline, cancellation, a limit, a refused target) has no words here.
const FAILURE_WORDS = new WeakMap();
function failureWords(outcome) {
  return (outcome && typeof outcome === 'object' && FAILURE_WORDS.get(outcome)) || null;
}

// The adapter's one writer of FAILURE_WORDS: words are { message, code? } as Node gave them.
function keepFailureWords(outcome, words) {
  const { message, code } = words;
  FAILURE_WORDS.set(outcome, Object.freeze({ message: String(message), ...(typeof code === 'string' && code ? { code } : {}) }));
}

// The settled outcomes of sends Node's request client would have left unsettled (a protocol switch, an end reported by 'close'
// alone; see "As Node's request client" in http.js). The port settles every send and gives back what it held; the command line's
// composition (host/node-transport.js) reads this mark and keeps its caller waiting, as the older socket's caller waited. Kept
// outside the outcome, like the words above, so nothing a hosting host is handed carries it.
const LEFT_BY_NODE = new WeakSet();
function leftUnsettledByNode(outcome) {
  return Boolean(outcome && typeof outcome === 'object' && LEFT_BY_NODE.has(outcome));
}
function keepLeftUnsettledByNode(outcome) {
  LEFT_BY_NODE.add(outcome);
}

module.exports = { causeOfNodeError, notSent, failureWords, keepFailureWords, leftUnsettledByNode, keepLeftUnsettledByNode };
