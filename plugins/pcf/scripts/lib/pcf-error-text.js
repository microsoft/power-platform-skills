'use strict';
// The text pcf prints for a failed Dataverse read: an error's message, plus the reason the SDK keeps out of it.
//
// The bundled SDK words a failure to reach Dataverse at all (no token, no network) as a ConnectionError with status 0, and keeps the
// transport's own words out of `message` — they can quote request details — leaving them in the error's `cause` (and in the
// non-enumerable `diagnosticMessage`, which repeats them after the same lead):
//   message  Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName.
//   cause    Error: Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.
// The bundle pcf shipped before put the cause after a colon in the message itself, and pcf prints `message`, so a maker who must sign
// in, or whose network failed, would now see a bare URL and nothing to do about it. errorText puts the reason back, after the same
// colon, and only for that shape: every other error — one with no cause, an HTTP failure that already names the service's message,
// an error pcf made itself around a reason it already quotes — is its message, unchanged, so a reason is never printed twice.
//
// The reason is text the transport made from what it was told (the Azure CLI, the socket, a proxy), so before it is printed it goes
// through the output guard's `redactOutput` (host/output-redaction.js), which takes out every access token this process obtained in any
// spelling the guard reads — the one secret a reason can carry that pcf itself put there. That is all the cleaning a command gets by
// default, so pcf-inventory.js and verify-pcf.js print the text the earlier bundle printed, character for character (the request URL in
// full, `… for https://contoso.crm.dynamics.com. Run 'az login' first.`). pcf-push.js passes `scrub: scrubSecrets` (below), the
// pattern scrubber it applies to everything it reports — a JWT-shaped string, a bearer value, a `key=value` secret, and a URL cut to its
// host — so its reasons read as they always have. The reason is then put on one line and cut to REASON_MAX characters: a proxy's error
// page must not swamp the result.
const { redactOutput } = require('../host/output-redaction.js');

const REASON_MAX = 300;

/**
 * What pcf prints for `err`: its message, and — when the SDK kept the reason for a failure to reach Dataverse out of the message — that
 * reason after a colon, cleaned and bounded. `messageMax` cuts the message part only (pcf-dataverse.js keeps a read's reason short);
 * `scrub` is a further cleaner for the reason, run after the output guard (pcf-push.js passes scrubSecrets).
 * @param {unknown} err
 * @param {{ messageMax?: number, scrub?: (text: string) => string }} [options]
 * @returns {string}
 */
function errorText(err, { messageMax, scrub } = {}) {
  const message = messageOf(err);
  const head = (text) => (messageMax ? text.slice(0, messageMax) : text);
  const raw = hiddenTransportReason(err, message);
  // Compared before cleaning: a scrubber rewrites URLs, so a reason the message already quotes would no longer match it after.
  if (!raw || normalized(message).includes(normalized(raw))) return head(message);
  const reason = clean(raw, scrub);
  if (!reason) return head(message);
  return `${head(message.slice(0, -1))}: ${reason}`;
}

function messageOf(err) {
  return err && err.message ? String(err.message) : String(err);
}

// The cause's raw text, when `err` is the SDK's transport failure with the reason taken out of its message (exactly
// `Transport failure reaching <url>.` at status 0); '' otherwise. Each property is read once and a throwing getter counts as no reason:
// a diagnostic must never replace the failure it describes.
function hiddenTransportReason(err, message) {
  if (!err || typeof err !== 'object') return '';
  let code; let url; let status; let cause;
  try {
    ({ code, url, statusCode: status, cause } = err);
  } catch {
    return '';
  }
  if (code !== 'CONNECTION_ERROR' || typeof url !== 'string' || status > 0 || message !== `Transport failure reaching ${url}.`) return '';
  let text = '';
  try {
    text = cause && typeof cause === 'object' ? String(cause.message || '') : String(cause || '');
  } catch {
    return '';
  }
  return text.trim();
}

function clean(text, scrub) {
  let cleaned;
  try {
    // The guard reads the raw text first: a scrubber such as scrubSecrets rewrites URLs and `key=value` pairs, which could break up a
    // spelling of an obtained token the guard would otherwise recognise.
    cleaned = redactOutput(text);
    if (scrub) cleaned = scrub(cleaned);
  } catch {
    // redactOutput refuses a text it cannot check rather than guess (and a scrubber that throws is treated the same); the reason is
    // then left out, never printed unchecked.
    return '';
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return cleaned.length > REASON_MAX ? `${cleaned.slice(0, REASON_MAX - 1).trimEnd()}…` : cleaned;
}

// A reason counts as already present when the message holds it, whatever its trailing full stop or spacing.
function normalized(text) {
  return String(text).replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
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

module.exports = { REASON_MAX, errorText, scrubSecrets };
