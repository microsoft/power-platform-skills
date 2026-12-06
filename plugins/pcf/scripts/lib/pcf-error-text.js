'use strict';
// The text pcf prints for a failed Dataverse read: what the bundle pcf shipped before printed for the same failure.
//
// The bundled SDK words a failure to reach Dataverse at all (no token, no network) as a ConnectionError with status 0. The bundle pcf
// shipped before put the transport's reason in the message itself; the current one keeps it out of `message` — it can quote request
// details — and leaves the earlier text, unchanged, in the error's non-enumerable `diagnosticMessage`:
//   message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName.
//   diagnosticMessage  Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName: Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.
// pcf prints `message`, so a maker who must sign in, or whose network failed, would now see a bare URL and nothing to do about it.
// errorText prints `diagnosticMessage` instead, for that shape only. The SDK chose its reason exactly as the earlier bundle did — an
// Error's own message, one level deep, and anything else as String() renders it (a thrown plain object is `[object Object]`) — so
// reading that one string, never the cause itself, prints what pcf printed before and nothing more. Every other error is its message.
// The SDK sets diagnosticMessage only when the message left the reason out, so a reason is never printed twice.
//
// The text is not reshaped: it goes through the output guard's `redactOutput` (host/output-redaction.js), which takes out every access
// token this process obtained in any spelling the guard reads, and nothing else, so pcf-inventory.js and verify-pcf.js print what they
// printed before, character for character. pcf-push.js passes `scrub: scrubSecrets` (below), the pattern scrubber it applies to
// everything it reports — a JWT-shaped string, a bearer value, a `key=value` secret, and a URL cut to its host — so its reasons read as
// they always have.
//
// errorText never throws: it runs in the error path of every command, and a diagnostic must never replace the failure it describes. An
// error whose diagnostic cannot be read or checked is printed as its message alone; one whose message cannot be read at all (an object
// with no prototype, a `message` getter that throws) as UNREADABLE.
const { redactOutput } = require('../host/output-redaction.js');

const UNREADABLE = 'error (its text could not be read)';

/**
 * What pcf prints for `err`: its message, or — when the SDK kept the reason for a failure to reach Dataverse out of the message — the
 * message with that reason, as the earlier bundle printed it, cleaned by the output guard. `scrub` is a further cleaner for that text,
 * run after the guard (pcf-push.js passes scrubSecrets).
 * @param {unknown} err
 * @param {{ scrub?: (text: string) => string }} [options]
 * @returns {string}
 */
function errorText(err, { scrub } = {}) {
  let message;
  try {
    message = err && err.message ? String(err.message) : String(err);
  } catch {
    return UNREADABLE;
  }
  const diagnostic = hiddenTransportText(err, message);
  if (!diagnostic) return message;
  try {
    // The guard reads the raw text first: a scrubber such as scrubSecrets rewrites URLs and `key=value` pairs, which could break up a
    // spelling of an obtained token the guard would otherwise recognise.
    const guarded = redactOutput(diagnostic);
    return scrub ? scrub(guarded) : guarded;
  } catch {
    // redactOutput refuses a text it cannot check rather than guess (a scrubber that throws is treated the same): the reason is then
    // left out, never printed unchecked.
    return message;
  }
}

// The SDK's `diagnosticMessage` when `err` is its transport failure with the reason taken out of the message (exactly
// `Transport failure reaching <url>.` at status 0, and a diagnostic that is that lead with `: <reason>`); '' otherwise. The property is
// read from its descriptor, so a getter is never run, and a throwing property read counts as no diagnostic.
function hiddenTransportText(err, message) {
  if (!err || typeof err !== 'object') return '';
  try {
    const { code, url, statusCode } = err;
    if (code !== 'CONNECTION_ERROR' || typeof url !== 'string' || statusCode > 0) return '';
    const lead = `Transport failure reaching ${url}`;
    if (message !== `${lead}.`) return '';
    const descriptor = Object.getOwnPropertyDescriptor(err, 'diagnosticMessage');
    const text = descriptor && descriptor.value;
    return typeof text === 'string' && text.startsWith(`${lead}: `) ? text : '';
  } catch {
    return '';
  }
}

// Pattern scrubbing for text a service or a tool wrote, used for every reason and log line pcf-push.js reports: a JWT-shaped string,
// a bearer value, a `key=value` / `key: value` / JSON secret, a non-Bearer `authorization` value, and a URL cut to its host (a query
// string can carry a signature). A token this process obtained is the output guard's job (redactOutput); this catches the shapes of one
// it did not.
function scrubSecrets(line) {
  const key = '(?:access_token|refresh_token|id_token|client_secret|clientSecret|password|pwd|sig|authorization|authorization_code|device_code)';
  const keyValue = new RegExp(`(\\b${key}\\b\\s*=\\s*)[^\\s&;,]+`, 'gi');
  const keyColon = new RegExp('(\\b(?:access_token|refresh_token|id_token|client_secret|clientSecret|password|pwd|sig|authorization_code|device_code)\\b\\s*:\\s*)[^\\s,;]+', 'gi');
  const quotedJson = new RegExp(`(["'])(${key})(\\1\\s*:\\s*)(["'])[^"']*\\4`, 'gi');
  const authValue = /\bauthorization\b(\s*[:=]\s*)(?!Bearer\b)[^\s&;,]+/gi;
  return String(line || '')
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<redacted-jwt>')
    .replace(/\bhttps?:\/\/[^\s"'<>),;]+/gi, redactUrl)
    .replace(/\b(Authorization\s*:\s*Bearer\s+)[^\s,;]+/gi, '$1<redacted>')
    .replace(/\b(Bearer\s+)[^\s,;]+/gi, '$1<redacted>')
    .replace(quotedJson, '$1$2$3$4<redacted>$4')
    .replace(keyValue, '$1<redacted>')
    .replace(keyColon, '$1<redacted>')
    .replace(authValue, 'authorization$1<redacted>');
}

function redactUrl(raw) {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}/…`;
  } catch {
    return 'https://<redacted>/…';
  }
}

module.exports = { errorText, scrubSecrets };
