'use strict';
// A synthetic access token and the ways a service's diagnostic can spell it, for the tests that prove a token never reaches what a script writes.
//
// A token the way Azure issues one — three base64url parts joined by dots — and synthetic: each part is at least 24 characters, so each is taken out on its own.
const PARTS = ['syntheticHeaderPartNotARealCredential', 'syntheticPayloadPartNotARealCredential', 'syntheticSignaturePartNotARealCredential'];
const TOKEN = PARTS.join('.');
// What must not be readable anywhere: the token and each of its parts.
const SECRETS = [TOKEN, ...PARTS];
const NL = '\r\n';
const CODE = '0x80040220';
// A gateway that wraps a long header value folds it (RFC 9112 section 5.2, the obsolete line folding: a line break and a space) — here every eight characters.
const FOLDED = TOKEN.match(/.{1,8}/g).join(`${NL} `);
// The first character of each part spelled as a JSON escape (`\u0073` is `s`): written into a JSON body the SDK decodes it, written as text it stays what it is.
const ESCAPED_INITIALS = PARTS.map((part) => `\\u${part.charCodeAt(0).toString(16).padStart(4, '0')}${part.slice(1)}`).join('.');

// A token whose signature starts with `n` — the second character of the JSON escape `\n` — for a diagnostic that has a literal backslash right before the signature: a reader that takes `\n` for a line break
// reads the backslash and the `n` away together and finds the rest of the signature, which is not a part of the token. Header and payload are the base64url of small synthetic JSON documents.
const LEADING_N_PARTS = [
  Buffer.from('{"alg":"RS256","typ":"JWT","test":"synthetic"}').toString('base64url'),
  Buffer.from('{"aud":"synthetic","test":"not-a-real-credential"}').toString('base64url'),
  'nSyntheticSignaturePartNotARealCredential',
];
const LEADING_N_TOKEN = LEADING_N_PARTS.join('.');
const LEADING_N_SECRETS = [LEADING_N_TOKEN, ...LEADING_N_PARTS];

// What the refused part of a change set can say. The SDK quotes the body of the part as it parses it — a JSON body is decoded, so a character written `\uXXXX` is the character itself in the message, and a body that is
// itself escaped JSON keeps its escapes — and takes any text between the part's own delimiters as that body, whatever lines it holds. `typed` is the platform's own code, which the SDK keeps in the body it parsed.
const REFUSALS = [
  { name: 'plain JSON', body: JSON.stringify({ error: { code: CODE, message: `Principal user rejected bearer ${TOKEN} for this write` } }), typed: CODE },
  { name: 'multi-byte JSON', body: JSON.stringify({ error: { code: CODE, message: `Accès refusé 日本語 🧪 ${TOKEN} — fin` } }), typed: CODE },
  { name: 'JSON that names one part of the token', body: JSON.stringify({ error: { code: CODE, message: `The payload ${PARTS[1]} is not valid` } }), typed: CODE },
  { name: 'JSON with the first character of each part spelled as a \\u escape', body: `{"error":{"code":"${CODE}","message":"Rejected bearer ${ESCAPED_INITIALS} for this write"}}`, typed: CODE },
  { name: 'JSON that spells the escape itself (the escape is escaped, so the decoded message still holds it)', body: JSON.stringify({ error: { code: CODE, message: `The supplied literal spelling was ${ESCAPED_INITIALS}` } }), typed: CODE },
  { name: 'JSON with the token folded onto several lines', body: JSON.stringify({ error: { code: CODE, message: `Rejected bearer ${FOLDED}` } }), typed: CODE },
  { name: 'JSON with the token as a key of the body', body: JSON.stringify({ error: { code: CODE, message: 'no detail' }, [TOKEN]: 'the header the gateway echoed' }), typed: CODE },
  { name: 'plain text with a line that looks like an HTTP/2 status line', body: `Gateway diagnostic${NL}HTTP/2 200 OK${NL}Rejected bearer ${TOKEN}` },
  { name: 'plain text that looks like a delimiter: two dashes and the token', body: `--${TOKEN}` },
  { name: 'plain text with the token folded onto several lines', body: `Rejected bearer ${FOLDED}` },
];

// Values ANOTHER program printed — pac signs in on its own, so the plugin never obtains them and can know them only by their shape: a JWT (three base64url parts, the first the encoding of a JSON
// object, so it begins `eyJ`: https://www.rfc-editor.org/rfc/rfc7519#section-3), an opaque value after `Bearer` (a b64token: https://www.rfc-editor.org/rfc/rfc6750#section-2.1) and the key of a storage
// connection string. Synthetic: nothing here is, or ever was, a credential.
const SHAPED_JWT_PARTS = [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from('{"note":"synthetic, not a credential"}').toString('base64url'),
  'syntheticShapedSignatureNotACredential',
];
const SHAPED_JWT = SHAPED_JWT_PARTS.join('.');
const SHAPED_OPAQUE = 'syntheticOpaqueBearerValueNotACredential0123';
const SHAPED_KEY = Buffer.from('synthetic account key, not a credential').toString('base64');
// Not an HMAC: the last two bytes give the padded Base64 tail `+/8=`.
const STORAGE_SIGNATURE = Buffer.concat([Buffer.alloc(30), Buffer.from([0xfb, 0xff])]).toString('base64');
// What must not be readable anywhere once a shaped value was printed: each value, and each part of the JWT but its header (`{"alg":"none","typ":"JWT"}` is no secret).
const SHAPED_SECRETS = [SHAPED_JWT, ...SHAPED_JWT_PARTS.slice(1), SHAPED_OPAQUE, SHAPED_KEY];

module.exports = {
  PARTS, TOKEN, SECRETS, NL, CODE, FOLDED, ESCAPED_INITIALS, REFUSALS, LEADING_N_PARTS, LEADING_N_TOKEN, LEADING_N_SECRETS,
  SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, SHAPED_SECRETS, STORAGE_SIGNATURE,
};
