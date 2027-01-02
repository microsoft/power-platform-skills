'use strict';
// The access token, taken out of what a service says. Pure text and value functions, shared by the plugin's Dataverse
// HttpClient (host/sdk-http-client.js), the authenticated one-off request (`dataverseRequest` in host/dataverse-auth.js) and
// the Power Apps client (host/power-apps-service-client.js), and the one list of what is taken out of a token, which the
// guard of everything the process writes (host/output-redaction.js) takes from here too. It requires nothing, so the client,
// which requires authentication for its socket and its token, and authentication, which scrubs what it hands back, need not
// require each other.
//
// An answer that is not a success is what an SDK makes an error message of - `ConnectionError` QUOTES the body, and the
// scripts print that message - and an authorization layer, or a gateway, that rejects a token may repeat it: whole, or one
// part of it. So a caller takes the token out of such an answer, and out of a transport failure's text, before anything can
// see it. A SUCCESS is never touched: its bytes are the caller's data. There is one scrubber, and every caller takes it from
// here (host/sdk-http-client.js re-exports these names for the callers that already take them from there).

// What takes the place of a token, or of a part of one, in a text.
const TOKEN_MARKER = '<token>';
// Not the token alone: what an error or a gateway repeats of a bearer token is often one part of it. A token is `header.payload.signature` (three base64url parts joined by dots;
// https://www.rfc-editor.org/rfc/rfc7519#section-3), so each part long enough to be distinctive is taken out too.
const MIN_TOKEN_PART_LENGTH = 24;

// The texts of one token that are taken out of a message: the token itself and each of its parts that is long enough to be distinctive, the longest first, once each.
function needlesOf(token) {
  const needles = new Set([token]);
  for (const part of token.split('.')) if (part.length >= MIN_TOKEN_PART_LENGTH) needles.add(part);
  return [...needles].sort((a, b) => b.length - a.length);
}

function scrub(text, token) {
  const message = String(text);
  if (!token) return message;
  return needlesOf(token).reduce((out, needle) => out.split(needle).join(TOKEN_MARKER), message);
}

// The same for a whole ANSWER: every string of it is scrubbed, keys included, whatever the status: the rest of the answer is left as it is, so the status and the typed `error.code` the SDK reads survive.
// A structure nested deeper than a real answer is, is replaced rather than walked (recursion on a body nested thousands of levels deep must not be what fails the read).
const MAX_SCRUB_DEPTH = 100;
function scrubAnswer(value, token, depth = 0) {
  if (typeof value === 'string') return scrub(value, token);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_SCRUB_DEPTH) return '<too deeply nested to scrub>';
  if (Array.isArray(value)) return value.map((item) => scrubAnswer(item, token, depth + 1));
  const scrubbed = {};
  for (const [key, item] of Object.entries(value)) scrubbed[scrub(key, token)] = scrubAnswer(item, token, depth + 1);
  return scrubbed;
}

// scrubAnswer with each key DEFINED as the copy's own data property, not assigned: an answer's own `__proto__` key (JSON.parse makes
// one of `{"__proto__": ...}`) stays a key and sets no prototype, and every copy's prototype is Object.prototype, the plain data a
// read-only session hands out. Only a hosted run's sessions copy with it (transport/http-client.js `ownKeyCopies`); every other
// caller keeps scrubAnswer, whose copy is unchanged.
function scrubOwnKeys(value, token, depth = 0) {
  if (typeof value === 'string') return scrub(value, token);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_SCRUB_DEPTH) return '<too deeply nested to scrub>';
  if (Array.isArray(value)) return value.map((item) => scrubOwnKeys(item, token, depth + 1));
  const scrubbed = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(scrubbed, scrub(key, token), { value: scrubOwnKeys(item, token, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return scrubbed;
}

// A value shorter than this is no access token (the Azure CLI's are JWTs of hundreds of characters), and taking it out of a message would blank every place the message has the same few letters.
// The Power Apps client has no such floor: it is given a token by one function, and a short one there is a test's.
const MIN_SCRUBBED_TOKEN_LENGTH = 16;

/** `text` with the access token that `headers` carry (`Authorization: Bearer <token>`) taken out of it, for a caller that has the words of a transport failure and the request it was sending. */
function scrubBearer(text, headers) {
  const entry = headers && typeof headers === 'object' ? Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization') : undefined;
  const bearer = entry && /^Bearer\s+(\S+)$/i.exec(String(entry[1]));
  return bearer && bearer[1].length >= MIN_SCRUBBED_TOKEN_LENGTH ? scrub(text, bearer[1]) : String(text);
}

// A drawn value: one a generator makes, which changes between small letters, capitals and digits all the time - 8 characters or more, all three, two runs of digits or more, short pieces (`q` `7` `Rt` `2`) - or
// 32 hexadecimal digits or more. A name, a label and a word with a number in it (`contoso_item2`, `Phase2Review`, `Level3Tier2Admin`) are none: their pieces are words. Random Base64 has pieces of 1.9 characters
// on average, and of 99 values in 100 no more than 3.2 at 16 characters and 2.7 at 32, so a longer value may have longer pieces, unless it has a sign no such value has, as the `.` of a file's name. (`+`, `/` and `=` are in no piece, and are not counted.)
function drawn(value) {
  if (/^[0-9A-Fa-f]{32,}$/.test(value)) return true;
  const pieces = value.match(/[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g) || [];
  const [average, longest] = value.length < 16 || /[^A-Za-z0-9+/_~=-]/.test(value) ? [2, 5] : value.length < 24 ? [2.5, 8] : [2.7, 16];
  return value.length >= 8 && /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9][^0-9]+[0-9]/.test(value)
    && pieces.length * average >= value.replace(/[+/=]/g, '').length && pieces.every((piece) => piece.length <= longest || /[0-9]/.test(piece));
}

// A value with no white space whose inside, less the signs at both ends, is no expression or list (none of their signs, but those of Base64) and is one a generator or a person makes a key or a password of:
//   - a run of 8 letters and digits or more with an upper-case letter, a lower-case one and a digit (`+Abc123def==`, and the name `+userPwd2x+`);
//   - or Base64 of 16 characters or more, whole and padded: `+totVLgQs...==`;
//   - or what no operand is: a `/`, a doubled quote after a letter or a digit, a run that begins with a digit and goes on with letters, a sign between two letters or digits (`+ab/cd=`, `+3kdbWq=`, `,S3cret!x=`); or, after `+`, a single `=` at the end.
function keyShaped(value) {
  if (value.length % 4 === 0 && value.length >= 16 && /^[+/][A-Za-z0-9+/]*={1,2}$/.test(value)) return true;
  // (Counted from the end, not by a pattern: one would look at a long run of signs again from each of them.)
  let end = value.length;
  while (end > 1 && '+.,([{:=?&|<>;\\'.includes(value[end - 1])) end -= 1;
  const inside = value.slice(1, end);
  if (/[\s.,;:?&|<>()[\]{}]/.test(inside) || /\s/.test(value) || !/[A-Za-z0-9]/.test(inside)) return false;
  if (/\/|[A-Za-z0-9][!@#~$%^*][A-Za-z0-9]|[A-Za-z0-9](\\+(?:["']|u002[27]))\1/.test(inside) || (value[0] === '+' && /[^=!<>]=$/.test(value))) return true;
  return inside.split(/[^A-Za-z0-9]+/).some((run) => /^[0-9]+[A-Za-z]/.test(run) || (run.length >= 8 && /[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run)));
}

module.exports = { drawn, keyShaped, scrub, scrubAnswer, scrubOwnKeys, scrubBearer, MIN_SCRUBBED_TOKEN_LENGTH, needlesOf, TOKEN_MARKER, MIN_TOKEN_PART_LENGTH };
