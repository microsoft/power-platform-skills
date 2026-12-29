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
// printed before, but for the address's query, which is left out as the message leaves it out. pcf-push.js passes `scrub: scrubSecrets` (below), the pattern scrubber it applies to
// everything it reports — a JWT-shaped string, a bearer value, a `key=value` secret, and a URL cut to its host — so its reasons read as
// they always have.
//
// errorText never throws: it runs in the error path of every command, and a diagnostic must never replace the failure it describes. An
// error whose diagnostic cannot be read or checked is printed as its message alone; one whose message cannot be read at all (an object
// with no prototype, a `message` getter that throws) as UNREADABLE.
const { redactOutput, TOKEN_MARKER } = require('../host/output-redaction.js');
const { redactShapes } = require('../../engine/contract/token-shapes.js');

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
  const { message, diagnostic } = textsOf(err);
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

// `err`'s message (UNREADABLE when it cannot be read) and the SDK's hidden transport reason ('' when it has none).
function textsOf(err) {
  let message;
  try {
    message = err && err.message ? String(err.message) : String(err);
  } catch {
    return { message: UNREADABLE, diagnostic: '' };
  }
  return { message, diagnostic: hiddenTransportText(err, message) };
}

/**
 * The text errorText prints for `err` BEFORE the output guard has read it: for a caller that cuts the text to a length, which must
 * know where each obtained token is in the uncut text (reasonWindow). Never printed as it is.
 * @param {unknown} err
 * @returns {string}
 */
function rawErrorText(err) {
  const { message, diagnostic } = textsOf(err);
  return diagnostic || message;
}

/**
 * The first `size` characters of `raw`, as the earlier pcf cut a reason (`String(message).slice(0, 200)`), with every token this process
 * obtained that the cut text reaches replaced by `<token>`: a token the cut falls inside is replaced whole and ends the text, so no
 * character of it shows — not even the few before the cut, which the guard on the output cannot recognise as a token once they are
 * cut off from the rest of it (the guard takes out a token's beginning only when 24 characters or more of it are left) — and no
 * character of `raw` past `size` is ever shown. Null when the guard cannot check `raw` (it refuses a text rather than guess).
 *
 * The guard (redactOutput) reads the WHOLE text, so it finds every token in any spelling it knows, and answers the text with each
 * token's span replaced by TOKEN_MARKER and everything else kept character for character:
 *   raw      "HTTP 403: pppp eyJhbGciOiJub25lIn0.eyJhdWQiOiJ… tail"   (the token from 15 to 140, say)
 *   guarded  "HTTP 403: pppp <token> tail"
 * What it does not answer is where each span ended in `raw`, which is where the 200 characters are counted. The kept pieces between
 * the markers are `raw`'s own characters, so each is found at its place in `raw`: the first starts at 0; a span ends where the next
 * kept piece starts — the end of `raw` for the last one, and otherwise the first place before the cut where the next piece follows a
 * text that is one token on its own; a span with no such end within the cut reaches past it. Whatever the alignment, the text shown is
 * the start of `guarded`, so it can hold no token the guard found. When the pieces cannot be placed (`raw` itself holds the text
 * `<token>`, say) the text stops at the first marker, which is never later than where the real cut would be.
 * @param {string} raw
 * @param {number} size
 * @returns {string|null}
 */
function reasonWindow(raw, size) {
  let guarded;
  try {
    guarded = redactOutput(raw);
  } catch {
    return null;
  }
  if (guarded === raw) return raw.slice(0, size);
  const first = guarded.indexOf(TOKEN_MARKER);
  const stopAtFirst = first >= size ? raw.slice(0, size) : `${guarded.slice(0, first)}${TOKEN_MARKER}`;
  const kept = guarded.split(TOKEN_MARKER);
  let shown = '';
  let at = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const piece = kept[i];
    if (!raw.startsWith(piece, at)) return stopAtFirst;
    if (i === kept.length - 1 || at + piece.length >= size) return shown + raw.slice(at, Math.min(at + piece.length, size));
    const start = at + piece.length;
    shown += `${piece}${TOKEN_MARKER}`;
    const end = spanEnd(raw, start, kept, i + 1, size);
    if (end === -1) return stopAtFirst;
    if (end >= size) return shown;
    at = end;
  }
  return stopAtFirst;
}

// Where in `raw` the token span that starts at `start` ends: before kept[next], the kept piece that follows it. The last piece ends
// `raw`, so it fixes the end exactly (-1 if it does not fit). Otherwise the first end within the cut where kept[next] follows a text
// the guard reads as one token on its own; with none, the span reaches past the cut (`size`).
function spanEnd(raw, start, kept, next, size) {
  const after = kept[next];
  if (next === kept.length - 1) {
    const end = raw.length - after.length;
    return end > start && raw.endsWith(after) ? end : -1;
  }
  for (let end = start + 1; end <= Math.min(raw.length, size); end += 1) {
    if (raw.startsWith(after, end) && isOneToken(raw.slice(start, end))) return end;
  }
  return size;
}

function isOneToken(text) {
  try {
    return redactOutput(text) === TOKEN_MARKER;
  } catch {
    return false;
  }
}

// The SDK's `diagnosticMessage` when `err` is its transport failure with the reason taken out of the message (exactly
// `Transport failure reaching <url>.` at status 0, and a diagnostic that is that lead with `: <reason>`); '' otherwise. The property is
// read from its descriptor, so a getter is never run, and a throwing property read counts as no diagnostic.
// From SDK commit 49ea472bb2626ceda10de0094d0ad38d578b72b0 on, the message writes the url without its query (everything from the first
// `?` up to a `#`), while `url` and the diagnostic keep it whole:
//   message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol').
//   diagnosticMessage  Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName: Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.
// So the message may be the sentence in that spelling too, rebuilt from `url` with the SDK's own expression - never read out of the
// message - and the diagnostic must still begin with the whole url's lead: a reason the SDK wrote for another request is not printed.
// The expression is repeated here rather than shared, so printing an error loads no module it did not load before.
function hiddenTransportText(err, message) {
  if (!err || typeof err !== 'object') return '';
  try {
    const { code, url, statusCode } = err;
    if (code !== 'CONNECTION_ERROR' || typeof url !== 'string' || statusCode > 0) return '';
    const lead = `Transport failure reaching ${url}`;
    const shown = `Transport failure reaching ${url.replace(/^([^?#]*)\?[^#]*/, '$1')}`;
    if (message !== `${lead}.` && message !== `${shown}.`) return '';
    const descriptor = Object.getOwnPropertyDescriptor(err, 'diagnosticMessage');
    const text = descriptor && descriptor.value;
    // The address is printed as the message has it, without its query (a `$filter` carries names a maker looked for); the reason is kept as it is.
    return typeof text === 'string' && text.startsWith(`${lead}: `) ? shown + text.slice(lead.length) : '';
  } catch {
    return '';
  }
}

// Pattern scrubbing for text a service or a tool wrote, used for every reason and log line pcf-push.js reports: a JWT-shaped string,
// a bearer value, a `key=value` / `key: value` / JSON secret, a non-Bearer `authorization` value, and a URL cut to its host (a query
// string can carry a signature). Then the shared grammar in its form `words` (engine/contract/token-shapes.js), which knows the other names and spellings: `client_assertion=`, `"accessToken":"..."`,
// `--client-secret <value>`. A token this process obtained is the output guard's job (redactOutput); this catches the shapes of one it did not.
function scrubSecrets(line) {
  const key = '(?:access_token|refresh_token|id_token|client_secret|clientSecret|password|pwd|sig|authorization|authorization_code|device_code)';
  const keyValue = new RegExp(`(\\b${key}\\b\\s*=\\s*)[^\\s&;,]+`, 'gi');
  const keyColon = new RegExp('(\\b(?:access_token|refresh_token|id_token|client_secret|clientSecret|password|pwd|sig|authorization_code|device_code)\\b\\s*:\\s*)[^\\s,;]+', 'gi');
  const quotedJson = new RegExp(`(["'])(${key})(\\1\\s*:\\s*)(["'])[^"']*\\4`, 'gi');
  const authValue = /\bauthorization\b(\s*[:=]\s*)(?!Bearer\b)[^\s&;,]+/gi;
  const scrubbed = String(line || '')
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<redacted-jwt>')
    .replace(/\bhttps?:\/\/[^\s"'<>),;]+/gi, redactUrl)
    .replace(/\b(Authorization\s*:\s*Bearer\s+)[^\s,;]+/gi, '$1<redacted>')
    .replace(/\b(Bearer\s+)[^\s,;]+/gi, '$1<redacted>')
    .replace(quotedJson, '$1$2$3$4<redacted>$4')
    .replace(keyValue, '$1<redacted>')
    .replace(keyColon, '$1<redacted>')
    .replace(authValue, 'authorization$1<redacted>');
  return redactShapes(scrubbed, 'words');
}

function redactUrl(raw) {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}/…`;
  } catch {
    return 'https://<redacted>/…';
  }
}

module.exports = { errorText, rawErrorText, reasonWindow, scrubSecrets };
