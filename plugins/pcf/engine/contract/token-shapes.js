'use strict';
// A token known only by its SHAPE, and (re-exported from engine/support/url-query.js) the query string of a URL in the text of an error. Pure: no Buffer and no
// Node built-in, so it runs wherever the rest of engine/contract runs. Read by the output rule (output-redaction.js re-exports it) and by the sinks of host/output-redaction.js that print text the tool
// composes (its streams, its result, the error that ends a process) - never by a sink that writes a maker's artifact (a page's source, a downloaded file).
const { TOKEN_MARKER } = require('../support/token-scrub.js');
const { MIN_TOKEN_LENGTH } = require('./token-spellings.js');
// In support, the engine's leaf, so that engine/support/err-msg.js reads an error's text the same way without a require across one tier.
const { urlWithoutQuery, withoutQueryStrings, requestErrorText } = require('../support/url-query.js');

// The output rule (output-redaction.js) finds a token this process OBTAINED, in every spelling. A program the plugin starts signs in on its own - pac keeps its
// own token - and may print that token in a diagnostic the plugin passes on; it was never noted, so it can be known only by its SHAPE. A shape is read only where
// a credential's own grammar puts it, or right after a name that says what it is; `password = getSetting()` and `sig == expected` are code, never a shape.
// Each form below shows a raw text, and what it becomes:
//   - a JWT, recognised by its structure (https://www.rfc-editor.org/rfc/rfc7519#section-3, https://www.rfc-editor.org/rfc/rfc7516#section-3): base64url parts
//     joined by dots, the first the encoding of a JSON object, so it begins `eyJ` (case matters - base64url is case-sensitive). A signed one has three parts; an
//     encrypted one five, the second EMPTY when the key is agreed directly (`"alg":"dir"`). The whole JWT is the value:
//         refused eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2lnbmF0dXJl for this call      -> refused <token> for this call
//         eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..aXYxMjM0.Y2lwaGVy.dGFnMTIz           -> <token>
//   - an Authorization header (https://www.rfc-editor.org/rfc/rfc9110#section-11.6.2): the scheme and whatever credentials follow it, of any length - the
//     header says what they are. A JSON or quoted spelling of the header is read too; an expression that BUILDS one (`'Bearer ' + token`, `${token}`) is not:
//         Authorization: Bearer abc123                    -> Authorization: Bearer <token>
//         {"Authorization":"Basic dXNlcjpwYXNz"}          -> {"Authorization":"Basic <token>"}
//   - `Bearer` in prose, with no header around it: a b64token (https://www.rfc-editor.org/rfc/rfc6750#section-2.1) of MIN_TOKEN_LENGTH characters or more on the
//     same line, holding a digit and a letter - `the bearer authentication-header` and `Bearer token required` are prose. A sentence's final dots stay outside:
//         the service refused Bearer abcdefghij0123456789.     -> the service refused Bearer <token>.
//   - a connection string's secret field, read by the connection-string grammar
//     (https://learn.microsoft.com/dotnet/framework/data/adonet/connection-string-syntax): `Key=value` pairs separated by `;`, a value quoted in `"..."` (a `""`
//     inside), `'...'` (a `''` inside) or `{...}`, or unquoted up to the next `;` - commas and spaces belong to it. A field is read as one when a `;` comes before it,
//     or when it is the first field and another `Key=` follows it. AccountKey, SharedAccessKey and SharedAccessSignature (Azure Storage and Service Bus:
//     https://learn.microsoft.com/azure/storage/common/storage-configure-connection-string) name nothing but a credential, so one of them alone is read as well,
//     when its value is a base64 run of 8 characters or more that is not followed by a call or a member (`AccountKey=readKey()` is code):
//         Server=tcp:x;User ID=maker;Password="a;b""c";Encrypt=true     -> Server=tcp:x;User ID=maker;Password="<token>";Encrypt=true
//         AccountName=contoso;AccountKey=c2VjcmV0a2V5;EndpointSuffix=x  -> AccountName=contoso;AccountKey=<token>;EndpointSuffix=x
//   - a form body's or a URL's secret parameter, by its exact name (https://www.rfc-editor.org/rfc/rfc6749#section-4.4, a SAS `sig`:
//     https://learn.microsoft.com/rest/api/storageservices/create-service-sas): after `?`, `#` or one `&` (never `&&`), or first, with `&name=` after it:
//         https://x.blob.core.windows.net/p?sv=2024&sig=abc%2Bdef      -> https://x.blob.core.windows.net/p?sv=2024&sig=<token>
//         grant_type=client_credentials&client_secret=abc&scope=x       -> grant_type=client_credentials&client_secret=<token>&scope=x
//   - a JSON member that names a secret, by the same names: {"access_token": "abc"} -> {"access_token": "<token>"}
//   - a name and its value in a sentence, a listing, a command line or a member (a service's error, a description), when the VALUE looks like a credential. In doubt
//     it stays: see "A name and its value in a sentence" below.
//         AADSTS7000215: client_secret=8Q~aB3dE5fG7hJ9kL is not valid  -> AADSTS7000215: client_secret=<token> is not valid
//         {"accessToken": "a1b2c3d4e5"} --clientSecret a1b2c3d4e5      -> {"accessToken": "<token>"} --clientSecret <token>
//         access_token: OAuth2 bearer credential                       -> the same: a description
// Only the value becomes TOKEN_MARKER: the scheme, the key, the quotes and the white space stay, so a reader still sees what stood there. A value that begins with `<`
// (a marker, `<token>`, or a placeholder another scrubber put there) is not read, so a text read twice is changed once. A JWT, a Bearer and an Authorization value may
// follow a JSON escape's letter (`\nBearer ...`, as a serialised diagnostic spells a line break) as well as a character that is not part of a token. Every pattern is
// ASCII, so the offsets found in bytes read as latin1 are the offsets of those bytes. Nothing here crosses a line break.
// COST: one pass of the regular expression engine. Each shape begins at a fixed word (`eyJ`, a scheme, a key), and every quantified run is bounded by characters
// that cannot repeat the start, so the time grows with the text.

// A case-insensitive spelling of `word` without the `i` flag, which would also make `eyJ` match `eyj` (Node 20 has no inline `(?i:...)`).
const ci = (word) => word.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
const B64U = '[A-Za-z0-9_-]';
// Where a JWT, a scheme or the Authorization header may begin: not inside a word, right after a JSON escape's letter (`\n`, `\t`, ...), or right after a
// terminal's escape sequence (`\x1b[1m`), whose final letter is not part of a word.
const START = String.raw`(?:(?<![A-Za-z0-9_-])|(?<=\\[nrtbf])|(?<=\x1b\[[0-9;]{0,16}[A-Za-z]))`;
const SCHEMES = ['Bearer', 'Basic', 'Negotiate', 'NTLM', 'PoP', 'SharedAccessSignature', 'SharedKey'].map(ci).join('|');
const CS_GENERIC_NAMES = ['Password', 'Pwd', 'ClientSecret'];
const CS_DISTINCT_NAMES = ['AccountKey', 'SharedAccessKey', 'SharedAccessSignature'];
const CS_GENERIC = CS_GENERIC_NAMES.map(ci).join('|');
const CS_DISTINCT = CS_DISTINCT_NAMES.map(ci).join('|');
const CS_KEYS = `${CS_DISTINCT}|${CS_GENERIC}`;
// A connection-string value, in each of its quotings; group `q` is the inner value of a quoted one. A quoted value does not begin with white space, which is how
// code that BUILDS a connection string reads (`"Server=x;Password=" + pwd + ";"`).
// `most` bounds a value a rule looks past before it knows it is one: without it `Pwd=a Pwd=a Pwd=a ...` reads the rest of the text again at every name. A password
// of a connection string is far shorter (128 characters in SQL Server: https://learn.microsoft.com/sql/relational-databases/security/password-policy).
const CS_MOST = '{0,1023}';
const CS_VALUE = (n, most = '*') => String.raw`(?!\$\{)(?:"(?<${n}dq>[^"\s\x00-\x1f](?:[^"\x00-\x1f]|"")*)"|'(?<${n}sq>[^'\s\x00-\x1f](?:[^'\x00-\x1f]|'')*)'|\{(?<${n}br>[^}\s\x00-\x1f][^}\x00-\x1f]${CS_MOST})\}|(?<${n}un>[^;"'\\<>\s\x00-\x1f][^;"'\\<>\x00-\x1f]${most}))`;
// The same, as a STREAM reads it (shapeSpans' `stream` form): no `"..."` value, and no `'...'` or `{...}` value that holds a `"` or a `\`. In serialised JSON a `"` that
// follows `=` is the quote that closes a string - `{"message":"Server=S;Password=","ok":true}` holds no quoted password - and a value with a `"` or a `\` in it
// would reach across a string's end or into an escape.
const CS_STREAM_VALUE = (n, most = '*') => String.raw`(?!\$\{)(?:'(?<${n}sq>[^'"\\\s\x00-\x1f](?:[^'"\\\x00-\x1f]|'')*)'|\{(?<${n}br>[^}"\\\s\x00-\x1f][^}"\\\x00-\x1f]${CS_MOST})\}|(?<${n}un>[^;"'\\<>\s\x00-\x1f][^;"'\\<>\x00-\x1f]${most}))`;
const FORM_KEYS = 'sig|client_secret|client_assertion|access_token|refresh_token|id_token|password';
const FORM_VALUE = String.raw`(?!\$\{)[^&#\s"'<>\\\x00-\x1f]+`;

// ---- A name and its value in a sentence ----
//
// THE VALUE DECIDES, NOT THE NAME; IN DOUBT, IT STAYS. A result is read back and used to write specs, so a label, a description, a formula or a page's code that is
// changed does more harm than a rare credential that is missed. The name only says where to look: a value is masked when it LOOKS like something a machine
// generated (looksGenerated), and one that could be a word, an identifier, a path, an address or an id is left as it is, whatever its name says.
//
// The names (OAuth 2.0: https://www.rfc-editor.org/rfc/rfc6749), each as its words are joined in a form, on a command line and in code, in any ASCII case.
const OAUTH_NAMES = ['client secret', 'client assertion', 'access token', 'refresh token', 'id token'].flatMap((name) => ['_', '-', ''].map((joint) => name.replace(' ', joint)));
const NAMED = OAUTH_NAMES.map(ci).join('|');
// Where a name may begin: not in the middle of a word (`AZURE_CLIENT_SECRET` ends in one, `myaccesstoken` does not), or right after an escape of a serialised
// text (`\n`, and `\u0027`, how .NET writes a quote in JSON) or a terminal's escape sequence.
const NAME_START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrtbf])|(?<=\\u00[0-9A-Fa-f]{2})|(?<=\x1b\[[0-9;]{0,16}[A-Za-z]))`;
// A quote around a name or before a value: as it is, as JSON inside a string escapes it (once, twice), or as .NET does.
const QUOTE = String.raw`(?:\\{0,7}["'\x60]|\\{1,2}u002[27])`;
// The Base64 of 32 bytes, plain, URL-safe or percent-encoded: 43 characters, the low two bits of the last one zero, and its padding or none.
// https://learn.microsoft.com/rest/api/storageservices/create-service-sas (the signature of a service SAS)
const SAS_SIGNATURE = String.raw`(?:[A-Za-z0-9+/_-]|%2[BbFf]){42}[AEIMQUYcgkosw048](?:=|%3[Dd])?(?![A-Za-z0-9+/_=%(-]|\.[A-Za-z_])`;

// What is no generated value however mixed its characters are: an address, a number, a date, a variable or a colour (`$env:X1`, `%X1%`, `@{x1}`, `#0F6CBD`), hex, a file, code or markup (a brace, a
// square bracket, `()`, `="`).
const NOT_GENERATED = /^(?:[a-z][a-z0-9+.-]*:(?:[a-z]+:)?\/\/|\$|%[a-z_]|@|#|--|0x|xn--|-?[\d.]+(?:e[+-]?\d+)?$|\d{4}-\d\d-\d\d|\S*(?:[[{`]|\(\)|=\\?["'])|\S*\.(?:json|jsx?|tsx?|cs|md|xml|html?|css|svg|png|txt|log|csv|ya?ml|resx|zip|dll|exe|pfx|pem|cer)$)/i;
// Read as a space before the characters are looked at: an id, a date, an escape, the prefix Dataverse makes for a publisher (`cr4f1_name`), and the names
// of algorithms, versions and standards (`w3c`, `i18n`), which mix letters and digits as words do.
const NEUTRAL = /\d{4}-\d\d-\d\d(?:T[\d:.]+Z?)?|\d{8}T\d{6}Z?|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|%[0-9a-f]{2}|\\+u[0-9a-f]{4}|(?:(?<![a-z0-9])|(?<=%[0-9a-f]{2}))(?:cr[0-9a-z]{3}(?=_)|[a-z]\d{1,2}[a-z]|oauth2?|v\d+|sha\d+|md5|[ehpr]s\d{3}k?|a\d{3}(?:gcm|cbc|kw)|x509(?:v3)?|tls\d|base64(?:url)?|utf\d+)(?![a-z0-9])/gi;
const HEX_RUN = /(?<![A-Za-z0-9])(?=[a-f]*[0-9])(?=[0-9]*[a-f])[0-9a-f]{16,}(?![A-Za-z0-9])/i;
// The parts a name is made of: `txtPwd` is `txt` and `Pwd`, `UIText` is `UI` and `Text`.
const PARTS = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;
// Two letters that are a word, a language or a usual abbreviation; two others side by side (`Qx`, `Jh`) are rare in names and common in noise.
const PAIRS = new Set(('on is by to in of id ok no up do go at as an or if it us we my me be he hi so ui ux am pm db js ts vs io os ip tx rx px en de fr es eu uk ai ml pr re un co ex qa hr dv '
  + 'bg fg pt nl zh ja ko ru da sv nb fi tr cs hu el').split(' '));
const oddPart = (part) => part.length === 1 || (part.length === 2 && !PAIRS.has(part.toLowerCase())) || (part.length >= 4 && !/[aeiouy]/i.test(part) && /[a-z]/.test(part))
  || /[bcdfghjklmnpqrstvwxz]{5}|q(?!u)/i.test(part) || (part.length >= 6 && part === part.toUpperCase() && !/[AEIOUY]/.test(part));

/**
 * Whether `value`, one run with no white space, looks like something a machine generated: how often it breaks where a word would not. Each part of a name that is no
 * part of a word counts one (oddPart), a run of digits inside a word one and at its end a half, a `~` (only Entra's secrets have it) one.
 *   8Q~aB3dE5fG7hJ9kL   a1b2c3d4e5   3f9a0c7be1d2...                                            generated
 *   OAuth2   varToken   txtPwd1.Text   min8chars   sha256_hashed   app-level   contoso_field12     a word, an identifier, a path
 * Of random values it misses about 1 in 2000 at 32 characters and 1 in 200 at 20; shorter ones more often. Only the first 256 characters are looked at.
 */
function looksGenerated(value) {
  if (NOT_GENERATED.test(value)) return false;
  // A call is code whatever it is given (`getV2Token(x1)`), unless what stands before the bracket is no name.
  const call = /^\.?([A-Za-z_$][\w$.?]{0,127})\(/.exec(value);
  if (call !== null) return looksGenerated(call[1]);
  const text = value.slice(0, 256).replace(NEUTRAL, ' ').trim();
  if (text.length < 6 || !/[A-Za-z]/.test(text) || (!/[0-9]/.test(text) && (text.length < 16 || !/[a-z]/.test(text) || !/[A-Z]/.test(text)))) return false;
  // `abc123`, `abc123DEF`: too short to break anywhere, and nothing's name.
  if (HEX_RUN.test(text) || /^(?!row|col|txt|lbl|btn|var|tab|min|max|new|opt|key|val|app|int|num|str|img|frm|tbl|ctx)[a-z]{3}\d{3,}[A-Za-z]{0,3}$/.test(text)) return true;
  let breaks = 0;
  for (const run of text.split(/[^A-Za-z0-9]+/)) {
    for (const [part] of run.matchAll(PARTS)) if (oddPart(part)) breaks += 1;
    for (const { 0: digits, index } of run.matchAll(/\d+/g)) breaks += (index > 0 ? 0.5 : 0) + (index + digits.length < run.length ? 0.5 : 0);
  }
  for (const c of text) if (c === '~') breaks += 1;
  return (breaks >= 2.5 && breaks / text.length >= 0.14) || (breaks >= 4 && text.length >= 24 && breaks / text.length >= 0.1);
}

// A password people choose is no noise; it has a sign no identifier, path or address has: 8 characters or more, a digit, a letter and one of `! @ ^ ~ # $ %` after the
// first. `maker@contoso.com` is an address and `TextInput1!Text` a formula's property. A word and a number (`Contoso2026`) could be a name: it stays.
const looksLikePassword = (value) => looksGenerated(value) || (!NOT_GENERATED.test(value) && value.length >= 8 && value.length <= 128 && /[0-9]/.test(value) && /[A-Za-z]/.test(value)
  && /.[!@^~#$%]/.test(value) && !/[=(){}[\]\\/]|^[^@]+@[\w-]+(?:\.[\w-]+)+$|^\w+![A-Za-z_]\w*$|%[0-9A-Fa-f]{2}/.test(value));
// npm's `//registry.npmjs.org/:_authToken=` stands before nothing but a token, and an older one is a GUID: https://docs.npmjs.com/cli/configuring-npm/npmrc
const looksLikeNpmToken = (value) => looksGenerated(value) || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const JUDGES = { oauth: looksGenerated, password: looksLikePassword, npm: looksLikeNpmToken };

// The content of quotes with white space in it is a sentence before it is a credential: one only when it is a few words and one of them is long and generated, so a
// description that names a commit or a version stays.
const quotedLooks = (content, looks) => { const words = content.trim().split(/\s+/); return words.length === 1 ? looks(words[0]) : words.length <= 4 && words.some((word) => word.length >= 16 && looks(word)); };

const SCHEME_BEFORE = new RegExp(`(?:${SCHEMES})[ \\t]+`, 'y');
const NEXT_NAME = /[A-Za-z_][A-Za-z0-9_.-]{0,63}[ \t]{0,8}[=:]/y;
const DOTNET_QUOTE = /\\{1,2}u002[27]/y;
// `name=` where a value would begin: the value is that name's (`access_token=refresh_token=a1b2c3d4e5`), and is read there.
const ANOTHER_NAME = /[A-Za-z_-]{1,64}=(?=[A-Za-z0-9+/_~.-])/y;
const SPELLED_CHARACTER = /\\{1,2}u00(?:2[BbFf]|3[Dd])/y;
const matchAt = (pattern, text, at) => { pattern.lastIndex = at; const match = pattern.exec(text); return match === null ? 0 : match[0].length; };
// What stands right after the quote that CLOSES a string of JSON, and begins no value: {"message":"send client_secret=","ok":true}. A `"` with one of these after it
// is never read as an opening one, and in a `stream` never as one inside a value, so what is masked in JSON always lies inside one string of it.
const closesJson = (text, at) => at >= text.length || /[\s,:}\]]/.test(text[at]);

// Where a value quoted by `quote` with `escapes` backslashes before it ends, from `from`: at the same quote with as many (JSON inside JSON escapes an inner one more
// deeply: `\"a\\\"b\"`), or -1 - the line ends, or the string of JSON around it does. Reads each character once.
function closingQuote(text, from, quote, escapes, stream) {
  let run = 0;
  for (let i = from; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') { run += 1; continue; }
    if (text.charCodeAt(i) < 0x20 && c !== '\t') return -1;
    if (c === quote && run % (2 * (escapes + 1)) === escapes) return i - escapes;
    if (c === '"' && run % 2 === 0 && (escapes > 0 || (stream && closesJson(text, i + 1)))) return -1;
    run = 0;
  }
  return -1;
}

// Where a value with no quotes ends, from `from`: at white space, a quote, a backslash, an angle bracket or a `|`, and at a `,`, `;` or `&` unless more of the value
// follows it and not the next name (`client_secret=abc,client_id=x`).
function endOfRun(text, from) {
  let i = from;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\') { const spelledAs = matchAt(SPELLED_CHARACTER, text, i); if (spelledAs === 0) break; i += spelledAs - 1; continue; }
    if (/[\s"'`<>|\x00-\x1f]/.test(c)) break;
    if ((c === ',' || c === ';' || c === '&') && (!/[A-Za-z0-9+/_~%.-]/.test(text[i + 1] || ' ') || matchAt(NEXT_NAME, text, i + 1) > 0)) break;
  }
  return i;
}

// A run's end without what ends the sentence, the list or the bracket around it. A closing bracket that was opened inside the value is the value's.
function withoutClosing(text, from, end) {
  const depth = { ')': 0, ']': 0, '}': 0 };
  for (let i = from; i < end; i += 1) { const at = '([{'.indexOf(text[i]); if (at >= 0) depth[')]}'[at]] += 1; else if (text[i] in depth) depth[text[i]] -= 1; }
  let to = end;
  for (; to > from; to -= 1) {
    const c = text[to - 1];
    if (c in depth) { if (depth[c] >= 0) break; depth[c] += 1; } else if (!'.,:;?'.includes(c)) break;
  }
  return to;
}

/**
 * The value that begins at `at`, right after a name, as `[from, to)` when it looks like a credential of `kind` (JUDGES), and null when it does not. A quoted value is
 * taken to its closing quote and masked WHOLE or not at all (quotedLooks). `runs` keeps where the last run ended for the names inside it, so
 * `name=name=name=...` is read once and not once for every name.
 */
function namedValue(text, at, kind, stream, runs) {
  const looks = JUDGES[kind];
  let from = at + matchAt(SCHEME_BEFORE, text, at);
  let escapes = 0;
  while (escapes < 8 && text[from + escapes] === '\\') escapes += 1;
  const quote = text[from + escapes];
  const spelledQuote = matchAt(DOTNET_QUOTE, text, from);
  if (spelledQuote > 0 || ((quote === '"' || quote === "'" || quote === '`') && [0, 1, 3, 7].includes(escapes))) {
    from += spelledQuote || escapes + 1;
    if (closesJson(text, from)) return null;
    let close = -1;
    if (spelledQuote > 0) {
      const next = text.indexOf(text.slice(from - spelledQuote, from), from);
      const line = /["\r\n]/.exec(text.slice(from, next < 0 ? from : next));
      close = line === null ? next : -1;
    } else close = closingQuote(text, from, quote, escapes, stream);
    if (close >= 0) {
      from += matchAt(SCHEME_BEFORE, text, from);
      return text[from] !== '<' && quotedLooks(text.slice(from, Math.min(close, from + 2048)), looks) ? [from, close] : null;
    }
  }
  if (/[\s"'`\\<>,;:&|=?(){}[\]*]/.test(text[from] || ' ') || matchAt(ANOTHER_NAME, text, from) > 0) return null;
  if (from >= runs.end) runs.end = endOfRun(text, from);
  if (!looks(text.slice(from, Math.min(runs.end, from + 256)))) return null;
  return [from, withoutClosing(text, from, runs.end)];
}

const AUTH_GAP = String.raw`[ \t]+["']?(?!\$\{)`;
const AUTH_VALUE = '[A-Za-z0-9._~/%-][A-Za-z0-9._~+/%&=-]*';
// Azure Storage puts `SharedKey account:<signature ending in =>` in the header. Its HMAC-SHA256 is 32 bytes, not a short word or the `/` in `account:/* note */`.
// https://learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key
// Canonical Base64 uses 43 characters plus one `=` here, with the low two bits of the final character zero (https://www.rfc-editor.org/rfc/rfc4648#section-3.5).
// Do not take just the first part of a longer or otherwise differently spelled run.
const SHARED_KEY_SIGNATURE = String.raw`[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=(?![A-Za-z0-9+/=_~%-]|\.+[A-Za-z0-9])`;

// The rules, with a connection string's value read by `value`, and the JSON member that NAMES a secret read only with `member`.
const rules = (value, member) => [
  // A JWE (five parts, the second may be empty), then a JWS (three).
  String.raw`${START}(?<jwt>eyJ${B64U}{8,}\.(?:${B64U}*\.${B64U}{2,}\.${B64U}{2,}\.${B64U}{2,}|${B64U}{2,}\.${B64U}*))`,
  // The Authorization header, in a header line, a JSON member or a quoted pair. An account with no contiguous signature still takes the usual value rule.
  String.raw`${START}${ci('Authorization')}["']?[ \t]*[:=][ \t]*["']?(?:${ci('SharedKey')}${AUTH_GAP}(?<sharedKey>${AUTH_VALUE}:${SHARED_KEY_SIGNATURE})|(?:${SCHEMES})${AUTH_GAP}(?<auth>${AUTH_VALUE}))`,
  // `Bearer` in prose.
  String.raw`${START}(?:Bearer|bearer|BEARER)[ \t]+(?<bearer>(?=[A-Za-z0-9._~+/-]*[0-9])(?=[A-Za-z0-9._~+/-]*[A-Za-z])[A-Za-z0-9._~+/-]{${MIN_TOKEN_LENGTH},}=*)`,
  // A connection-string field after `;`.
  String.raw`;[ \t]*(?:${CS_KEYS})=(?!=)${value('a')}`,
  // The first field of a connection string: another `Key=` follows it.
  String.raw`(?<![^\s"'(\[{,])(?:${CS_KEYS})=(?!=)${value('b', CS_MOST)}(?=;[ \t]*[A-Za-z][A-Za-z0-9 _]*=)`,
  // A key that names nothing but a credential, alone.
  String.raw`(?<![A-Za-z0-9_])(?:${CS_DISTINCT})=(?!=)(?<lone>[A-Za-z0-9+/%_-]{8,}={0,2})(?![A-Za-z0-9_(]|\.[A-Za-z_])`,
  // A form or query parameter after `?`, `#` or one `&`.
  String.raw`(?:[?#]|(?<!&)&)(?:${FORM_KEYS})=(?!=)(?<form>${FORM_VALUE})`,
  // The first form parameter, with another after it.
  String.raw`(?<![^\s"'])(?:${FORM_KEYS})=(?![=]|[a-z]+:\/\/)(?<lead>${FORM_VALUE})(?=&[A-Za-z_][A-Za-z0-9_.-]*=)`,
  // A name and what stands between it and its value; the value itself is read by namedValue, from the empty group on: an OAuth name with `=` or `:`, one on a command
  // line with white space, npm's, a password with `=` right after it.
  String.raw`${NAME_START}(?:${NAMED})(?:${QUOTE})?[ \t]*(?::?=(?![=>])|:(?![:=]))[ \t]*(?<oauth>)`,
  String.raw`--(?:${NAMED})[ \t]+(?<option>)`,
  String.raw`:${ci('_authToken')}[ \t]*=[ \t]*(?<npm>)`,
  String.raw`${NAME_START}${ci('password')}=(?![=>])(?<password>)`,
  // A shared access signature right after its name and `=`.
  String.raw`${NAME_START}sig=(?:${QUOTE})?(?<sas>${SAS_SIGNATURE})`,
  // A JSON member that names a secret.
  ...(member ? [String.raw`"(?:${FORM_KEYS})"[ \t]*:[ \t]*"(?<json>(?:[^"\\\x00-\x1f]|\\[^\x00-\x1f])+)"`] : []),
].join('|');

// The three FORMS of the grammar (shapeSpans):
//   text    a text the tool composes, read whole: every rule above;
//   data    a string VALUE in the data a caller asked for (a row, a record, a download's listing): every rule but the JSON member that NAMES a secret - a column a
//           query aliased `sig` is the caller's (`{"sig":"approved"}` inside a value is data too), and a name is read only in the tool's own structures (shapeReplacer);
//   stream  a write to stdout or stderr, read on its own, which may be serialised JSON: no member name either, and no rule whose value can hold a `"` or a `\`
//           (CS_STREAM_VALUE). Every value the remaining rules mask is a run of characters with no `"`, no `\` and no control character, which begins after a
//           character the rule names (`=`, a space, a scheme, a quote, an escape's letter) - so in JSON it lies inside ONE string and never splits an escape, and
//           `<token>` (or as many `*`) in its place leaves the JSON valid, with the same members (tests/output-shape-sinks.test.js generates the objects).
//           A value namedValue reads may hold either, and in JSON it still lies inside one string (closesJson, closingQuote).
const FORMS = {
  text: new RegExp(rules(CS_VALUE, true), 'gd'),
  data: new RegExp(rules(CS_VALUE, false), 'gd'),
  stream: new RegExp(rules(CS_STREAM_VALUE, false), 'gd'),
};

// The words a `data` or `stream` rule cannot match without, one per rule, spelled from the same lists and in the same case as the rules above (no `i` flag:
// `eyj`, `SIG=` and `bEaReR` match no rule, so they are no word here either): a JWT's `eyJ`; the header's name, in any ASCII case; `Bearer` in prose, in its three
// spellings; a connection-string key and its `=` (a key that names nothing but a credential is one of them); an OAuth name in
// any spelling, whatever stands between it and its value; `_authToken`; `sig` and `password`, exactly, and their `=`. A string with
// none of them holds no shape of those forms. The JSON member that NAMES a secret is read in the `text` form only, which this list is never asked for.
// EXACT_WORDS are looked for as they are spelled; FOLDED_WORDS, the case-insensitive ones, in lower case in the string lowered. Lowering maps each ASCII letter
// to one ASCII letter, so a word spelled in any ASCII case is still found; a character outside ASCII may lower to an ASCII one (`\u212A`, the Kelvin sign, to
// `k`), which can only find a word the grammar then reads in full - never miss one.
const EXACT_WORDS = ['eyJ', 'Bearer', 'bearer', 'BEARER', 'sig=', 'password='];
const FOLDED_WORDS = ['authorization', '_authtoken', ...OAUTH_NAMES, ...[...CS_DISTINCT_NAMES, ...CS_GENERIC_NAMES].map((name) => `${name.toLowerCase()}=`)];

// A credential's name as a JSON member in serialised text, up to its last letter: `"sig":` for a member of the text itself, `\"sig\":` for one quoted in a string.
const MEMBER_WORDS = FORM_KEYS.split('|').map((key) => `"${key}`);

const VALUE_GROUPS = ['jwt', 'sharedKey', 'auth', 'bearer', 'adq', 'asq', 'abr', 'aun', 'bdq', 'bsq', 'bbr', 'bun', 'lone', 'form', 'lead', 'sas', 'json'];
// A group that says where a value begins, and the kind it is judged as (JUDGES).
const NAME_GROUPS = [['oauth', 'oauth'], ['option', 'oauth'], ['npm', 'npm'], ['password', 'password']];
const isSpace = (unit) => unit === 0x20 || unit === 0x09;

/**
 * Where `text` holds a token shape: for each, the span of its VALUE, `[from, to)` - the scheme, key or quotes around a value are not in it - in the order they
 * occur, none overlapping. An empty array for a text that holds none, and for anything that is not a text. `form` is the grammar's form (FORMS): `text`, `data`
 * or `stream`.
 * @param {string} text
 * @param {'text' | 'data' | 'stream'} [form]
 * @returns {Array<[number, number]>}
 */
function shapeSpans(text, form = 'text') {
  const spans = [];
  if (typeof text !== 'string' || text === '') return spans;
  const shapes = Object.hasOwn(FORMS, form) ? FORMS[form] : FORMS.text;
  shapes.lastIndex = 0;
  const runs = { end: 0 };
  for (let match = shapes.exec(text); match !== null; match = shapes.exec(text)) {
    const groups = match.indices.groups;
    const named = NAME_GROUPS.find(([key]) => groups[key] !== undefined);
    if (named !== undefined) {
      // The pattern ends where the value begins: a value that is masked is passed over, one that stays is read on for a shape of its own.
      const span = namedValue(text, shapes.lastIndex, named[1], form === 'stream', runs);
      if (span !== null) { spans.push(span); shapes.lastIndex = span[1]; }
      continue;
    }
    const name = VALUE_GROUPS.find((key) => groups[key] !== undefined);
    if (name === undefined) continue;
    let [from, to] = groups[name];
    // A sentence that ends right after a Bearer value ends with a dot the value's characters include: the dot is the sentence's. White space at the end of an
    // unquoted connection-string value is the text's, not the value's.
    if (name === 'bearer') while (to > from && text.charCodeAt(to - 1) === 0x2e) to -= 1;
    if (name === 'aun' || name === 'bun') while (to > from && isSpace(text.charCodeAt(to - 1))) to -= 1;
    if (to > from && text.charCodeAt(from) !== 0x3c) spans.push([from, to]);
  }
  return spans;
}

/**
 * `text` with the value of every token shape in it (shapeSpans, in the grammar's `form`) replaced by TOKEN_MARKER, and the rest of it as it was; the very string
 * when it holds none, and anything that is not a text as it is.
 * @template T
 * @param {T} text
 * @param {'text' | 'data' | 'stream'} [form]
 * @returns {T}
 */
function redactShapes(text, form = 'text') {
  const spans = shapeSpans(text, form);
  if (spans.length === 0) return text;
  let out = '';
  let kept = 0;
  for (const [from, to] of spans) {
    out += text.slice(kept, from) + TOKEN_MARKER;
    kept = to;
  }
  return out + text.slice(kept);
}

/**
 * Whether shapeSpans could find a shape in `text` read in the grammar's `form`: false only for a string read in the `data` or the `stream` form that holds
 * none of the words every rule of those forms needs (EXACT_WORDS, FOLDED_WORDS), looked for in the whole string; true for anything else - the `text` form, no
 * form, an unknown one, anything that is not a string - so that a caller asking it before shapeSpans never skips what the grammar would read. It reads; it
 * masks nothing. No regular expression runs here: one that runs moves RegExp.lastMatch and its kin, which the grammar leaves as they were on a string it finds
 * nothing in - a skipped string must leave them as they were too.
 * @param {unknown} text
 * @param {unknown} form
 * @returns {boolean}
 */
function mayHoldShape(text, form) {
  if (typeof text !== 'string' || (form !== 'data' && form !== 'stream')) return true;
  for (const word of EXACT_WORDS) if (text.includes(word)) return true;
  const lower = text.toLowerCase();
  for (const word of FOLDED_WORDS) if (lower.includes(word)) return true;
  return false;
}

/**
 * Whether resultReplacer could change anything in the value JSON.stringify made `json` of, with no replacer: false only for a text that holds none of the words
 * mayHoldShape looks for and no member a credential's name begins (MEMBER_WORDS). Every string the replacer reads, in any of the three forms, stands in `json` in
 * full, and JSON escapes none of the characters a word is made of (letters, digits, `_` and `=`; RFC 8259 section 7: only `"`, `\`, a control character and,
 * by JSON.stringify, a lone surrogate): what holds a word there holds it here. The one word with a quote of its own begins after that quote, escaped or not. A
 * word found here may be data the replacer leaves alone, so `true` says only that the value has to be read. It reads; it masks nothing.
 * See https://www.rfc-editor.org/rfc/rfc8259#section-7
 * @param {unknown} json
 * @returns {boolean}
 */
function mayHoldInResult(json) {
  return mayHoldShape(json, 'data') || MEMBER_WORDS.some((word) => json.includes(word));
}

// The names of a member whose value is a credential, whatever it looks like: the exact names (case and all) the JSON-member grammar above reads, so a value the
// tool serialises itself is masked by its name as the same value inside a text would be by its shape.
const SECRET_MEMBER = new Set(FORM_KEYS.split('|'));
const OAUTH_MEMBER = new Set(OAUTH_NAMES);

/**
 * Whether a member `key` that holds `value` holds a credential by the rule of a name and its value: an OAuth name in any of its spellings (`accessToken`), and a text that
 * looks generated (quotedLooks). So `{"accessToken": "a1b2c3d4e5"}` is masked in the data a caller asked for as it is in a text that holds it, and a column of that
 * name with a word in it stays.
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
function namesCredential(key, value) {
  return typeof value === 'string' && value.length >= 6 && OAUTH_MEMBER.has(key.toLowerCase()) && quotedLooks(value.slice(0, 2048), looksGenerated);
}

// A value a credential-named member can carry a credential in: a non-empty string, a number, an object or array with something in it. `null`, a boolean, `''`,
// `[]` and `{}` carry nothing (and say that nothing was there); a function, `undefined` and a symbol are left out by JSON, and a BigInt makes it throw, as before.
const carries = (value) => (typeof value === 'string' && value !== '') || typeof value === 'number'
  || (value !== null && typeof value === 'object' && Object.keys(value).length > 0);

/**
 * A JSON.stringify replacer for a structure the TOOL composes about its own work, all of it (a journal line, a receipt, a diagnostic): a member whose NAME is a
 * credential's (SECRET_MEMBER: `access_token`, `password`, ... exactly) becomes TOKEN_MARKER, whole, whatever its value is and looks like - a number, an object, an
 * array as much as a string (carries) - an opaque value has no shape to be known by, but its name says what it is. A member that only DESCRIBES one
 * (`format: "password"`) is not named as one. Every other string value is serialised with its token shapes taken out (redactShapes): scrubbed value by value
 * BEFORE it is serialised, never as the serialised text - there a line break before `Bearer` is the two characters `\n`, and a quote inside a value is `\"`.
 * Never for the data a caller asked for: resultReplacer.
 * @param {string} key
 * @param {unknown} value
 * @returns {unknown}
 */
function shapeReplacer(key, value) {
  if ((SECRET_MEMBER.has(key) && carries(value)) || namesCredential(key, value)) return TOKEN_MARKER;
  return typeof value === 'string' ? redactShapes(value) : value;
}

/**
 * A JSON.stringify replacer for a RESULT the tool prints (host/output-redaction.js composedJson), which is two things: the tool's own account of its work, and the
 * data a caller asked for. A fresh one per result: it tells them apart as JSON.stringify walks the result from the top, by the holder each member is in (`this`).
 *   the tool's own   the result's own members (`ok`, `code`, a count) and everything inside a member named in `diagnostics` (`error`, `errors`, `warnings`, ...):
 *                    read as shapeReplacer reads them - a credential-named member masked whatever its value;
 *   data             everything else inside the result - the rows of a read, the answer of a request, a spec, a listing (a result that is itself an array is
 *                    all data): no member is read by its NAME alone (namesCredential asks the value) - a query may alias a column `sig`, and `columns: { password: {...} }` describes a column - and a
 *                    string value only by the grammar's `data` form (a JWT, a header, a connection string's secret field, a URL's `sig=`).
 *   { "ok": false, "access_token": 7, "error": { "message": "...", "password": 4242 }, "data": { "value": [{ "sig": "approved" }] } }
 *   -> { "ok": false, "access_token": "<token>", "error": { "message": "...", "password": "<token>" }, "data": { "value": [{ "sig": "approved" }] } }
 * @param {Iterable<string>} diagnostics
 * @returns {(this: object, key: string, value: unknown) => unknown}
 */
function resultReplacer(diagnostics) {
  return resultReading(diagnostics).replacer;
}

/**
 * resultReplacer, and how it has read the result so far: `readsAsData(holder)` is whether a member of `holder` is read as DATA - by the grammar's `data` form -
 * which is so only for an object or array the replacer has itself met as data in this result. It classifies; it reads no member and calls no code of the
 * result's (a getter or a Proxy's trap would see a second visit). A caller that reads a data string as the replacer would, only asking mayHoldShape first, can
 * use it to read such a string itself (host/output-redaction.js composedJson in the build command); whatever it does, the replacer reads as it always has.
 * @param {Iterable<string>} diagnostics
 * @returns {{ replacer: (this: object, key: string, value: unknown) => unknown, readsAsData: (holder: unknown) => boolean }}
 */
function resultReading(diagnostics) {
  const named = new Set(diagnostics);
  let envelope = null;
  let started = false;
  const own = new WeakSet();
  const data = new WeakSet();
  const isObject = (value) => value !== null && typeof value === 'object';
  const replacer = function readMember(key, value) {
    if (!started) {
      // The first call is the result itself, in a holder of its own (`{ "": result }`).
      started = true;
      if (isObject(value)) {
        if (Array.isArray(value)) data.add(value);
        else envelope = value;
      }
      return typeof value === 'string' ? redactShapes(value) : value;
    }
    if (this === envelope || own.has(this)) {
      const read = shapeReplacer(key, value);
      if (read === value && isObject(value)) (this === envelope && !named.has(key) ? data : own).add(value);
      return read;
    }
    if (namesCredential(key, value)) return TOKEN_MARKER;
    if (isObject(value)) data.add(value);
    return typeof value === 'string' ? redactShapes(value, 'data') : value;
  };
  // Exactly the replacer's last branch: an object met both as the tool's own and as data (one object in two places) is read as its own where its holder is.
  return { replacer, readsAsData: (holder) => started && holder !== envelope && !own.has(holder) && data.has(holder) };
}

/**
 * Another program's or a service's words (an error's message) as a diagnostic of the tool quotes them: no query on a URL in it (withoutQueryStrings), then no
 * token shape (redactShapes). For the WHOLE text, BEFORE it is cut to a length or squashed onto one line: a JWT cut before its second dot, or a Bearer value
 * cut below MIN_TOKEN_LENGTH characters, is no longer a shape, and a query cut inside a quoted filter is no longer a query the backstop can find the end of.
 * Pure, for the engine; a host also takes out the tokens this process obtained (host/output-redaction.js composedText). Anything is read as its text.
 * @param {unknown} text
 * @returns {string}
 */
function diagnosticText(text) {
  return redactShapes(withoutQueryStrings(String(text)));
}

module.exports = { namesCredential, shapeSpans, redactShapes, mayHoldShape, mayHoldInResult, shapeReplacer, resultReplacer, resultReading, diagnosticText, urlWithoutQuery, withoutQueryStrings, requestErrorText };
