'use strict';
// A token known only by its SHAPE, and (re-exported from engine/support/url-query.js) the query string of a URL in the text of an error. Pure: no Buffer and no
// Node built-in, so it runs wherever the rest of engine/contract runs. Read by the output rule (output-redaction.js re-exports it) and by the sinks of host/output-redaction.js that print text the tool
// composes (its streams, its result, the error that ends a process) - never by a sink that writes a maker's artifact (a page's source, a downloaded file).
const { TOKEN_MARKER } = require('../support/token-scrub.js');
const { MIN_TOKEN_LENGTH, ci, AUTH_VALUE, headerPattern, drawnEnd, SCHEMES, SHARED_KEY_SIGNATURE, AUTH_HEADER, AUTH_MARK, AUTH_WORD, AUTH_DRAWN } = require('./token-spellings.js');
// In support, the engine's leaf, so that engine/support/err-msg.js reads an error's text the same way without a require across one tier.
const { OAUTH_NAMES, PLAIN_NAMES, AFTER_ESCAPE, NAME_START, namedValueSpans, valueInAngles, urlWithoutQuery, withoutQueryStrings, requestErrorText } = require('../support/url-query.js');

// The output rule (output-redaction.js) finds a token this process OBTAINED, in every spelling. A program the plugin starts signs in on its own - pac keeps its
// own token - and may print that token in a diagnostic the plugin passes on; it was never noted, so it can be known only by its SHAPE. A shape is read only where
// a credential's own grammar puts it, or where the credential has a format of its own (ISSUED, below); a key and a value with nothing around them
// (`password = getSetting()`, `sig == expected`) is code or prose, never a shape.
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
// Only the value becomes TOKEN_MARKER: the scheme, the key, the quotes and the white space stay, so a reader still sees what stood there. Leave markers like `<token>`
// and whole placeholders unchanged, but `<` alone does not identify a placeholder in a quoted connection string. A JWT, a Bearer and an Authorization value may
// follow a JSON escape's letter (`\nBearer ...`, as a serialised diagnostic spells a line break) as well as a character that is not part of a token. Every pattern is
// ASCII, so the offsets found in bytes read as latin1 are the offsets of those bytes. Nothing here crosses a line break.
// COST: one pass of the regular expression engine. Each shape begins at a fixed word (`eyJ`, a scheme, a key), and every quantified run is bounded by characters
// that cannot repeat the start, so the time grows with the text.

const B64U = '[A-Za-z0-9_-]';
// Where a JWT, a scheme or the Authorization header may begin: not inside a word, or right after an escape (AFTER_ESCAPE).
const START = `(?:(?<![A-Za-z0-9_-])|${AFTER_ESCAPE})`;
const CS_GENERIC_NAMES = ['Password', 'Pwd', 'ClientSecret'];
const CS_DISTINCT_NAMES = ['AccountKey', 'SharedAccessKey', 'SharedAccessSignature'];
const CS_GENERIC = CS_GENERIC_NAMES.map(ci).join('|');
const CS_DISTINCT = CS_DISTINCT_NAMES.map(ci).join('|');
const CS_KEYS = `${CS_DISTINCT}|${CS_GENERIC}`;
// A connection-string value, in each of its quotings; group `q` is the inner value of a quoted one. A quoted value does not begin with white space, which is how
// code that BUILDS a connection string reads (`"Server=x;Password=" + pwd + ";"`).
// A look for the end of an unquoted or a `{...}` value goes no further than 1024 characters: without that bound `Pwd=a Pwd=a ...` reads the rest of the text again at
// every name. A longer value is read by longValues, whatever follows it.
const BRACED = String.raw`[^}\x00-\x1f]`;
const PLAIN = String.raw`[^;"'\\<>\x00-\x1f]`;
const CS_VALUE = (n) => String.raw`(?!\$\{)(?:"(?<${n}dq>[^"\s\x00-\x1f](?:[^"\x00-\x1f]|"")*)"|'(?<${n}sq>[^'\s\x00-\x1f](?:[^'\x00-\x1f]|'')*)'|\{(?<${n}br>(?!\s)${BRACED}{1,1024})\}|(?<${n}un>(?!\s|\{<)${PLAIN}{1,1024}(?!${PLAIN}))|(?<${n}an><[A-Za-z0-9_.:-]{8,256}>)(?=[ \t]*(?:;|$)))`;
// The same, as a STREAM reads it (shapeSpans' `stream` form): no `"..."` value, and no `'...'` or `{...}` value that holds a `"` or a `\`. In serialised JSON a `"` that
// follows `=` is the quote that closes a string - `{"message":"Server=S;Password=","ok":true}` holds no quoted password - and a value with a `"` or a `\` in it
// would reach across a string's end or into an escape.
const CS_STREAM_VALUE = (n) => String.raw`(?!\$\{)(?:'(?<${n}sq>[^'"\\\s\x00-\x1f](?:[^'"\\\x00-\x1f]|'')*)'|\{(?<${n}br>(?!["\\\s])[^}"\\\x00-\x1f]{1,1024})\}|(?<${n}un>(?!\s|\{<)${PLAIN}{1,1024}(?!${PLAIN}))|(?<${n}an><[A-Za-z0-9_.:-]{8,256}>)(?=[ \t]*(?:;|$)))`;
// A value of more than 1024 characters, to the next `;` (or `}`) or the end of the line. Each quoting is read on its own, so that a shape inside one that reaches past its end is found too.
const LONG_KEY = String.raw`(?:;[ \t]*|(?<![^\s"'(\[{,]))(?:${CS_KEYS})=(?![=\s]|\$\{)`;
const longValues = (braced) => [String.raw`${LONG_KEY}\{(?<longBraced>(?![\s<])${braced}{1025,})`, `${LONG_KEY}(?<long>${PLAIN}{1025,})`];
const FORM_KEYS = 'sig|client_secret|client_assertion|access_token|refresh_token|id_token|password';
const FORM_VALUE = String.raw`(?!\$\{)[^&#\s"'<>\\\x00-\x1f]+`;

// The rules, with a connection string's value read by `value`, and the JSON member that NAMES a secret read only with `member`.
const rules = (value, member, quotes = false, stream = false) => [
  // A JWE (five parts, the second may be empty), then a JWS (three).
  String.raw`${START}(?<jwt>eyJ${B64U}{8,}\.(?:${B64U}*\.${B64U}{2,}\.${B64U}{2,}\.${B64U}{2,}|${B64U}{2,}\.${B64U}*))`,
  // The Authorization header, in a header line, a JSON member or a quoted pair. An account with no contiguous signature still takes the usual value rule.
  ...headerPattern(START, quotes, stream),
  // `Bearer` in prose.
  String.raw`${START}(?:Bearer|bearer|BEARER)[ \t]+(?<bearer>(?=[A-Za-z0-9._~+/-]*[0-9])(?=[A-Za-z0-9._~+/-]*[A-Za-z])[A-Za-z0-9._~+/-]{${MIN_TOKEN_LENGTH},}=*)`,
  // A connection-string field after `;`.
  String.raw`;[ \t]*(?:${CS_KEYS})=(?!=)${value('a')}`,
  // The first field of a connection string: another `Key=` follows it.
  String.raw`(?<![^\s"'(\[{,])(?:${CS_KEYS})=(?!=)${value('b')}(?=;[ \t]*[A-Za-z][A-Za-z0-9 _]*=)`,
  // A key that names nothing but a credential, alone.
  String.raw`(?<![A-Za-z0-9_])(?:${CS_DISTINCT})=(?!=)(?<lone>[A-Za-z0-9+/%_-]{8,}={0,2})(?![A-Za-z0-9_(]|\.[A-Za-z_])`,
  // A form or query parameter after `?`, `#` or one `&`.
  String.raw`(?:[?#]|(?<!&)&)(?:${FORM_KEYS})=(?!=)(?<form>${FORM_VALUE})`,
  // A shared access signature by its own format, with nothing around it (`refused sig=<43 characters>= for this call`): an HMAC-SHA256 is 32 bytes, so 43 characters of
  // Base64 and one `=`, each sign as it is or percent-encoded. Any other text after `sig=` stays (https://learn.microsoft.com/rest/api/storageservices/create-service-sas).
  String.raw`(?<![A-Za-z0-9_$.&?#-])sig=(?<sas>(?:[A-Za-z0-9+/]|%2[BbFf]){43}(?:=|%3[Dd]))(?![A-Za-z0-9+/=%])`,
  // The first form parameter, with another after it.
  String.raw`(?<![^\s"'])(?:${FORM_KEYS})=(?!=)(?<lead>${FORM_VALUE})(?=&[A-Za-z_][A-Za-z0-9_.-]*=)`,
  // A JSON member that names a secret.
  ...(member ? [String.raw`"(?:${FORM_KEYS})"[ \t]*:[ \t]*"(?<json>(?:[^"\\\x00-\x1f]|\\[^\x00-\x1f])+)"`] : []),
].join('|');

// A QUOTE IN A TEXT THAT WAS SERIALISED carries backslashes, at any depth of JSON inside JSON (`\"`, `\\\"`, ...; `\\"` as util.inspect prints one), or is spelled `\u0022`:
//   {"error":"{\"Authorization\":\"Basic dXNl...\"}"}      Server=x;Password=\"...\";Encrypt=true
// ESCAPED_QUOTE is one before or after a name; escapedValue(n, quotes) is a value between two of the SAME spelling, with the quote that opens it: groups `ne` (the backslashes), `nc` (the character) and `nesc` (the
// value). In a string whose quote carries k backslashes, an escape inside it begins with k + 1 of them (`inner`; k + 2 where
// k is even, which only a printer that leaves the quote itself alone makes: util.inspect), so a quote that belongs to the value (`\\\"` between `\"`) is told from the one that ends it and
// from one that ends the string around it: a value is read whole or not at all, never across a string's end, and masking it leaves every string around it whole. Each inner quote carries more than twice the
// backslashes of its value's own, so a character is read again only once a depth: the time grows with the text. In a connection string (`begins` given) a quote inside a value is doubled and a backslash is a
// character like any other, so `\\\"` can also end a value whose last character is one.
const ESCAPED_QUOTE = String.raw`(?:\\{1,1023}(?:["']|u002[27]))`;
const ODD_RUN = String.raw`(?:\\\\)*\\(?!\\)`;
// A connection string's value (`begins`: how it does) is read to its end - doubled quotes and all, and never cut short, because a look-ahead is not entered again - before its closing quote is looked for, so that one is never the
// first of a doubled quote. It is read twice: with `\\\"` as a quote of its own (`escaped`, as code spells one), and, for one that then has no end, with `\\\"` as a backslash and the closing quote (`doubled`, the grammar's own reading).
// Only where neither has an end - a text that ends in the middle - is a shorter value taken.
const escapedValue = (n, quotes, begins = '', signed = null) => {
  const [quote, inner] = [`\\k<${n}e>\\k<${n}c>`, `\\k<${n}e>\\k<${n}two>\\\\`];
  const chars = String.raw`[^"'\\\x00-\x1f]|(?!\k<${n}c>)'|\\+(?![\\"${signed ? 'nrt' : ''}]|\k<${n}c>)${signed ? `|(?:${inner})+[nrt]` : ''}`;
  const own = `(?:${inner}(?:${inner}${inner})*${quote})`;
  const doubled = `(?:${chars}|(?:${inner})*${quote}${quote})*(?:${inner})*`;
  const escaped = `(?:${chars}|(?:${inner})*${quote}${quote}|${own})*(?:${inner})*`;
  const whole = (group, value) => String.raw`(?=(?<${n}${group}>${value}))\k<${n}${group}>`;
  const toEnd = `(?:${whole('end', doubled)}(?=${quote})|(?!${whole('past', doubled)}${quote})${doubled})`;
  const value = begins === '' ? `(?:${chars}|${own})*(?:${inner}${inner})*` : signed === 'doubled' ? toEnd : `(?:${whole('one', escaped)}(?=${quote})${signed ? '' : `|${toEnd}`})`;
  return String.raw`(?<!\\)(?:(?=(?<${n}two>\\)${ODD_RUN})|(?!\\${ODD_RUN}))(?<${n}e>\\{1,1023})(?<${n}c>${quotes})(?<${n}esc>(?!${quote})${begins}${value})${quote}`;
};
// Between a string that ends after `Password=` and the next one stands code or JSON, which begins like a value too: `\"Server=x;Password=\" + pwd`, `\"Password=\",\"ok\":true`. A value that begins with a letter, a digit or one of
// `_@#^*~-` is one. One that begins with any other sign is one (`!Secret123=`, `+Abc...+/==`) unless betweenStrings reads it as code.
const ESCAPED_CS = (n, signed) => escapedValue(signed ? `${n}s` : n, String.raw`["']|u002[27]`, signed ? String.raw`(?![A-Za-z0-9_@#^*~\x80-\uffff\s-])` : String.raw`(?=[A-Za-z0-9_@#^*~\x80-\uffff-])`, signed);
const NAME = '[A-Za-z_][A-Za-z0-9_]*';
// A placeholder, whole: `$pwd`, `${pwd}`, `%PWD%`, `!PWD!`, `:pwd`, `{0}`, `[pwd]`, `(pwd)`, `%s`. `$` and a name is a variable of a shell or of PHP, and nothing tells the password `$Secret123` from one.
const PLACEHOLDER = new RegExp(String.raw`^(?:\$${NAME}(?:[.:]${NAME})*|\$[0-9]|:${NAME}|%${NAME}%|!${NAME}!|%[A-Za-z0-9]|\$?\{+[^{}"\\]*\}+|\[[^\]"\\]*\]|\$?\([^)"\\]*\)|%\([^)"\\]*\)[a-z])$`);
// Angle brackets protect a whole placeholder or tag, not a prefix of the password. The one-character marker
// is also used by shapeSpans when it fills a one-character span.
const ANGLE_PLACEHOLDER = /^<(?:[A-Za-z0-9_.:-]+(?:[ \t]+[A-Za-z0-9_.:-]+)*>)?$/;
const ANGLE_MARKUP = /^<(?:\/[A-Za-z][\w:.-]*[ \t]*>|[A-Za-z][\w:.-]*[ \t]*\/>|!--[^<>]*-->)$/;
// What code or JSON puts after a string (no operator is `!` alone, `/` before a name, `$`, or a bracket that never closes), and what it puts before one.
const AFTER_STRING = String.raw`(?:[+.,;:)\]}?&|<>=]|!=|\/[\/>*\s]|%[A-Za-z_([]|[!\/$%{[(]\s|\[[^\]]*\]|\([^)]*\)|\{[^}]*\})`;
const BEGINS_AS_CODE = new RegExp(`^${AFTER_STRING}`);
const ENDS_AS_CODE = /[+,([{:=?&|<>;\s]\\*$/;
const OTHER_STRING = new RegExp(String.raw`^(['\x60])\s*${AFTER_STRING}(?:[^]*[+.,([{:=?&|<>;])?\s*\1$`);
const FIELD_ENDS = /[ \t]*(?:[;,.)\]}\\"'\s]|$)/y;
/**
 * Whether `value`, which begins with a sign between two escaped quotes, reads as what stands between two strings, `end` being where `text` goes on after the second quote:
 *   - it is a placeholder; or something other than the end of a field or of a quotation follows (`.trim()!==\"abc\"`);
 *   - it begins as code does after a string AND ends as code does before one (`+pwd+`, `,`, `/><b t=`, `.$pwd.`), or does so inside quotes of its own (`'+pwd+'`). A value that does both and holds no white space - `+Abc123def+/==` - is told
 *     by its shape (keyShaped): in doubt a key is masked, and a variable with such a name with it.
 */
function betweenStrings(value, text, end) {
  FIELD_ENDS.lastIndex = end;
  if (!FIELD_ENDS.test(text) || PLACEHOLDER.test(value) || (value[0] === '<' && ((ANGLE_PLACEHOLDER.test(value) && !valueInAngles(value)) || ANGLE_MARKUP.test(value)))) return true;
  if (OTHER_STRING.test(value)) return !keyShaped(value.slice(1, -1));
  if (!BEGINS_AS_CODE.test(value) || !(ENDS_AS_CODE.test(value) || (value[0] === '.' && value.endsWith('.')))) return false;
  return !keyShaped(value);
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
const A_QUOTE = `(?:["']|${ESCAPED_QUOTE})`;
const ANY_QUOTE = `${A_QUOTE}?`;
const AUTH_END = String.raw`(?:[\s\\"'\x60,;)}\]]|$)`;
// Inside a string, a value in `'...'` or `{...}` may hold an escaped backslash or quote - no quote that punctuation of JSON or code follows, as it would follow the end of a string inside the string.
const IN_STRING = String.raw`\\\\|\\"(?![ \t]*[,:}\]);+])`;
// The rules, each read on its own beside the grammar (what one of them reads never hides what another reads), and only in a text that holds a backslash and its word (escapedIn).
const escapedRules = (stream, member, quotes = false) => {
  const field = (value) => [
    String.raw`;[ \t]*(?:${CS_KEYS})=(?!=)${value('a')}`,
    String.raw`(?:(?<![^\s"'(\[{,])|(?<=\\u002[27]))(?:${CS_KEYS})=(?!=)${value('b')}(?=;[ \t]*[A-Za-z][A-Za-z0-9 _]*=)`,
  ].join('|');
  const inString = (n) => String.raw`(?!\$\{)(?:'(?<${n}sq>(?!["\s']|\\(?!\\))(?:[^'"\\\x00-\x1f]|''|${IN_STRING})*)'|\{(?<${n}br>(?!["\s]|\\(?!\\))(?:[^}"\\\x00-\x1f]|${IN_STRING}){1,1024})\})`;
  const of = (source) => new RegExp(source, 'gd');
  return {
    // The Authorization header. No word stands after the credential in its string - `\"Basic auth is required\"` is a sentence - and it is no plain word itself (`\"Bearer token\"`).
    header: of(String.raw`${START}${ci('Authorization')}${ANY_QUOTE}[ \t]*[:=][ \t]*${ANY_QUOTE}(?:${ci('SharedKey')}[ \t]+${ANY_QUOTE}(?<sharedKeyEsc>${AUTH_VALUE}:${SHARED_KEY_SIGNATURE})|(?:${SCHEMES})[ \t]+${ANY_QUOTE}(?!\$\{|(?:[A-Z]?[a-z]+|[A-Z]+)(?:[_-](?:[A-Z]?[a-z]+|[A-Z]+))*(?:${AUTH_END}|[^\sA-Za-z0-9._~+/%&=\\"'\x60-]+${AUTH_END}))(?<authEsc>${AUTH_VALUE})(?![A-Za-z0-9._~+/%&=-]|[ \t]+[^\s\\"'\x60,;)}\]]))|${START}${AUTH_HEADER}(?:[ \t]*[:=][ \t]*${ANY_QUOTE}|${A_QUOTE}[ \t]*[:=][ \t]*${A_QUOTE})(?:${AUTH_WORD})?${ANY_QUOTE}(?<drawnEsc>${quotes ? AUTH_MARK + '?' : ''}${AUTH_DRAWN})`),
    fields: [ESCAPED_CS, (n) => ESCAPED_CS(n, 'escaped'), (n) => ESCAPED_CS(n, 'doubled'), ...(stream ? [inString] : [])].map((value) => of(field(value))),
    // A JSON member that names a secret: the name's quotes are the value's.
    member: member ? of(String.raw`(?<!\\)(?=(?<name>\\{1,1023}(?:"|u0022)))\k<name>(?:${FORM_KEYS})\k<name>[ \t]*:[ \t]*(?=\k<name>)${escapedValue('j', '"|u0022')}`) : null,
  };
};

// ---- ISSUED: credentials known by the format their issuer gives them ----
//
// NOTHING IS GUESSED HERE. A result is read back and used to write specs, so a name, a label or a formula that is changed does more harm than a credential that is
// missed: a value is masked by a format somebody states, or it stays. Each is masked wherever it stands - a sentence, a member, a path, a file's name - and with no name:
//   Entra client secret     three characters, a digit, `Q~` and 31 to 34 more
//   Azure key, Azure DevOps token   84 characters with `JQQJ9` after the 52nd: https://learn.microsoft.com/azure/devops/release-notes/2024/sprint-241-update
//   npm token               `npm_` and 36: https://github.blog/changelog/2021-09-23-npm-has-a-new-access-token-format/
//     the patterns of these three as Microsoft publishes them for its own scanners (SEC101/156, 200, 050):
//     https://github.com/microsoft/security-utilities/blob/main/GeneratedRegexPatterns/HighConfidenceSecurityModels.json
//   GitHub token            `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` and 36, `github_pat_` and 82 (as https://github.com/gitleaks/gitleaks measures it), `ghs_<app id>_<JWT>`:
//     https://docs.github.com/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats
//   a URL's password        https://user:<password>@host: https://www.rfc-editor.org/rfc/rfc3986#section-3.2.1 - not a port and what follows it in a list
//                           (`https://localhost:3000,maker@contoso.com`)
// After the name of an OAuth credential - as a form, a command line or code spells it, in any quoting - also a long opaque run, which is what a token with no format of
// its own is: 24 characters or more of `A-Z a-z 0-9 + / _ ~ . -` with both cases and three groups of digits apart from each other, or 32 hexadecimal digits or more. In
// quotes it is all that stands between them. With no quotes, a run with a `.` or a `/` whose every part begins with a letter or `_` is code or a path, and stays
// (`accessToken: currentUser.v1Token2Step3`, `access_token: WebResources/new_v1/Icon2_32x32.png`).
//   {"accessToken": "<run>"}   --clientSecret <run>   CLIENT_SECRET=<run>   //registry.npmjs.org/:_authToken=<run>
const NAMED = OAUTH_NAMES.map(ci).join('|');
const QUOTE = String.raw`(?:\\{0,1023}["'\x60]|\\{1,1023}u002[27])`;
const OPAQUE = String.raw`(?:(?=[a-z0-9+/_~.-]*[A-Z])(?=[A-Z0-9+/_~.-]*[a-z])(?=[A-Za-z+/_~.-]*[0-9]+[A-Za-z+/_~.-]+[0-9]+[A-Za-z+/_~.-]+[0-9])[A-Za-z0-9+/_~.-]{24,}|[0-9A-Fa-f]{32,})={0,2}`;
const CHAIN = String.raw`[A-Za-z_][A-Za-z0-9+_~-]*(?:[./][A-Za-z_][A-Za-z0-9+_~-]*)+\.*(?![A-Za-z0-9+/_~.=-])`;
// A run of letters and digits is taken to its end, so that what follows a masked value never begins in the middle of a word.
const ENTRA = String.raw`[A-Za-z0-9_.~-]{3}[0-9]Q~[A-Za-z0-9_.~-]{31,34}[A-Za-z0-9]*`;
const AZURE = '[A-Za-z0-9]{52}JQQJ9[9DH][A-Za-z0-9][A-L][A-Za-z0-9]{16}[A-Za-z][A-Za-z0-9]{7,}={0,2}';
const PREFIXED = String.raw`(?:npm_|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{82,}|ghs_[0-9]{1,20}_eyJ${B64U}{8,}\.${B64U}{2,}\.${B64U}+`;
const FORMATS = [ENTRA, AZURE, PREFIXED].join('|');
const URL_PASSWORD = String.raw`:\/\/[^\s:@/?#"'<>\\\x00-\x1f]{0,255}:(?<url>(?!\$?\{|[0-9]{1,5}[,;)])[^\s@/?#"'<>\\\x00-\x1f]{1,255})@`;
const OAUTH_VALUE = String.raw`${NAME_START}(?:${NAMED})(?:(?:${QUOTE})?[ \t]*(?::?=(?![=>])|:(?![:=]))[ \t]*|[ \t]+(?<=--[A-Za-z_-]{7,16}[ \t]+))(?:${QUOTE}(?!${FORMATS})(?<quoted>${OPAQUE})(?=${QUOTE}|$)|(?!${FORMATS}|${CHAIN})(?<opaque>${OPAQUE})(?![A-Za-z0-9+/_~=%($!@#^*-]|\.[A-Za-z0-9]))`;
const OPAQUE_ONLY = new RegExp(`^(?:${OPAQUE})$`);

// The FORMS of the grammar (shapeSpans):
//   text    a text the tool composes, read whole: every rule above;
//   data    a string VALUE in the data a caller asked for (a row, a record, a download's listing): every rule but the JSON member that NAMES a secret - a column a
//           query aliased `sig` is the caller's (`{"sig":"approved"}` inside a value is data too), and a name is read only in the tool's own structures (shapeReplacer);
//   stream  a write to stdout or stderr, read on its own, which may be serialised JSON: no member name either, and no rule whose value can hold a `"` or a `\`
//           (CS_STREAM_VALUE). Every value the remaining rules mask is a run of characters with no `"`, no `\` and no control character, which begins after a
//           character the rule names (`=`, a space, a scheme, a quote, an escape's letter) - so in JSON it lies inside ONE string and never splits an escape, and
//           `<token>` (or as many `*`) in its place leaves the JSON valid, with the same members (tests/output-shape-sinks.test.js generates the objects).
//   words   another program's or a service's words, as a diagnostic, a log line or the journal quotes them: `text`, and the value of a credential NAMED in them, whatever it looks like
//           (support/url-query.js namedValueSpans: `client_secret=hunter2`);
//   log     a write to stderr, where nothing is printed but such words and the tool's own: `stream`, and the same named values (one ends at a quote or a backslash, so JSON stays JSON).
const IN_STREAM = String.raw`[^}"\\\x00-\x1f]`;
const FORMS = {
  text: [rules(CS_VALUE, true, true), ...longValues(BRACED)],
  data: [rules(CS_VALUE, false), ...longValues(BRACED)],
  stream: [rules(CS_STREAM_VALUE, false), ...longValues(IN_STREAM)],
  // `data` and `stream` for a service's words: the whole header rule.
  told: [rules(CS_VALUE, false, true), ...longValues(BRACED)],
  stderr: [rules(CS_STREAM_VALUE, false, true, true), ...longValues(IN_STREAM)],
};
const ESCAPED = { text: escapedRules(false, true, true), data: escapedRules(false, false), stream: escapedRules(true, false), told: escapedRules(false, false, true), stderr: escapedRules(true, false, true) };
for (const form of Object.keys(FORMS)) FORMS[form] = FORMS[form].map((source) => new RegExp(source, 'gd'));
// The form each of these reads first, before the names: what that one masks stays as it always was. `named` is pcf's (lib/pcf-report.js), whose own rule says which other members it reads.
const NAMED_FORMS = { words: 'text', named: 'told', log: 'stderr' };

// The words a `data` or `stream` rule cannot match without, one per rule, spelled from the same lists and in the same case as the rules above (no `i` flag:
// `eyj`, `SIG=` and `bEaReR` match no rule, so they are no word here either): a JWT's `eyJ`; the header's name, in any ASCII case; `Bearer` in prose, in its three
// spellings; a connection-string key and its `=` (a key that names nothing but a credential is one of them); `sig=`, exactly (every other form key is an OAuth name or
// `password=`); what each format of ISSUED holds; and an OAuth name in any ASCII case. A URL's password has no word of its own: holdsUserinfo looks for it. A string with
// none of them holds no shape of those forms. The JSON member that NAMES a secret is read in the `text` form only, which this list is never asked for.
// EXACT_WORDS are looked for as they are spelled; FOLDED_WORDS, the case-insensitive ones, in lower case in the string lowered. Lowering maps each ASCII letter
// to one ASCII letter, so a word spelled in any ASCII case is still found; a character outside ASCII may lower to an ASCII one (`\u212A`, the Kelvin sign, to
// `k`), which can only find a word the grammar then reads in full - never miss one.
const PREFIXES = ['npm_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_'];
const CS_WORDS = [...CS_DISTINCT_NAMES, ...CS_GENERIC_NAMES].map((name) => `${name.toLowerCase()}=`);
const GRAMMAR_WORDS = ['eyJ', 'Bearer', 'bearer', 'BEARER', 'sig='];
const EXACT_WORDS = [...GRAMMAR_WORDS, 'Q~', 'JQQJ9', ...PREFIXES];
const FOLDED_WORDS = ['authorization', ...OAUTH_NAMES, ...CS_WORDS];

// Whether a text holds one of `words`, each of which holds one of `parts`: one pass for each part, and where it stands a look at the whole word. The parts are short and
// begin with a rare letter, which is what makes a pass fast; a pass for each word would cost more than reading the grammar does.
function lookFor(words, parts) {
  const looks = parts.map((part) => ({ part, whole: words.filter((word) => word.includes(part)).map((word) => ({ word, before: word.indexOf(part) })) }));
  return (text) => {
    for (const { part, whole } of looks) {
      for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
        for (const { word, before } of whole) if (at >= before && text.startsWith(word, at - before)) return true;
      }
    }
    return false;
  };
}
const holdsPrefix = lookFor(PREFIXES, ['pm_', 'gh', 'b_p']);
const holdsOauthName = lookFor(OAUTH_NAMES, ['client', 'ken']);
const holdsName = lookFor([...OAUTH_NAMES, ...PLAIN_NAMES], ['client', 'ken', 'pass', 'pwd', 'key']);
const holdsConnectionKey = lookFor(CS_WORDS, ['=']);

// Whether a `://` is followed by a `:` and then an `@` with nothing between them that ends a URL's authority. `@odata.etag` or an e-mail address next to a URL is not.
// The bound is URL_PASSWORD's: 255 characters, `:`, 255 characters, `@`.
function holdsUserinfo(text) {
  for (let at = text.indexOf('//'); at !== -1; at = text.indexOf('//', at + 1)) {
    let colon = false;
    for (let i = at + 2; text[at - 1] === ':' && i < text.length && i < at + 514; i += 1) {
      const c = text[i];
      if (c === '@' && colon) return true;
      if (c === ':') colon = true;
      else if (c <= ' ' || c === '@' || c === '/' || c === '?' || c === '#' || c === '"' || c === "'" || c === '<' || c === '>' || c === '\\') break;
    }
  }
  return false;
}

const ISSUED = {
  entra: `(?<format>${ENTRA})`, azure: `(?<format>${AZURE})`, prefixed: `(?<format>${PREFIXED})`, url: URL_PASSWORD, oauth: OAUTH_VALUE,
};
for (const name of Object.keys(ISSUED)) ISSUED[name] = new RegExp(ISSUED[name], 'dg');
// The rules of ISSUED a text can hold, by its length (the shortest a rule can match) and by each rule's word: a text with none costs these looks alone.
// `lower` is the text in lower case.
function issuedIn(text, lower) {
  const rulesOf = [];
  if (holdsUserinfo(text)) rulesOf.push(ISSUED.url);
  if (text.length < 32) return rulesOf;
  if (holdsOauthName(lower)) rulesOf.push(ISSUED.oauth);
  if (text.includes('Q~')) rulesOf.push(ISSUED.entra);
  if (text.length >= 84 && text.includes('JQQJ9')) rulesOf.push(ISSUED.azure);
  if (holdsPrefix(text)) rulesOf.push(ISSUED.prefixed);
  return rulesOf;
}

// A credential's name as a JSON member in serialised text, up to its last letter: `"sig":` for a member of the text itself, `\"sig\":` for one quoted in a string.
const MEMBER_WORDS = FORM_KEYS.split('|').flatMap((key) => [`"${key}`, `u0022${key}`]);
const holdsOtherMember = lookFor(MEMBER_WORDS.filter((word) => /(?:sig|password)$/.test(word)), ['sig', 'pass']);

const VALUE_GROUPS = ['aesc', 'asesc', 'besc', 'bsesc', 'jesc', 'sharedKeyEsc', 'authEsc', 'drawnEsc', 'jwt', 'sharedKey', 'lite', 'auth', 'params', 'drawn', 'bearer', 'adq', 'asq', 'abr', 'aun', 'bdq', 'bsq', 'bbr', 'bun', 'longBraced', 'long', 'lone', 'form', 'lead', 'json', 'sas', 'aan', 'ban'];
const isSpace = (unit) => unit === 0x20 || unit === 0x09;

/**
 * Where `text` holds a token shape: for each, the span of its VALUE, `[from, to)` - the scheme, key or quotes around a value are not in it - in the order they
 * occur, none overlapping. An empty array for a text that holds none, and for anything that is not a text. `form` is the grammar's form (FORMS): `text`, `data`
 * `stream`, `words` or `log`. `from`: where an escape the last write ended inside is finished (readOver): what follows is read as a text of its own too (`\` and `nBearer ...`).
 * @param {string} text
 * @param {'text' | 'data' | 'stream' | 'words' | 'log'} [form]
 * @param {number} [from]
 * @returns {Array<[number, number]>}
 */
function shapeSpans(text, form = 'text', from = 0) {
  let spans = [];
  if (typeof text !== 'string' || text === '') return spans;
  if (from > 0) return merged([...shapeSpans(text, form), ...shapeSpans(text.slice(from), form).map(([begin, end]) => [begin + from, end + from])]);
  // A value taken out can complete a shape around it (`Pwd={x Password="a}";S=1};T=2`), so the text is read again with `<...>` of the same length where each value stood,
  // until nothing more is found: a text read twice is changed once. (A text made to need more than MOST_READINGS is left as it then is.)
  const byName = Object.hasOwn(NAMED_FORMS, form);
  const read = byName ? NAMED_FORMS[form] : Object.hasOwn(FORMS, form) ? form : 'text';
  const shapesOf = FORMS[read];
  let left = text;
  for (let i = 0; i < MOST_READINGS; i += 1) {
    let found = grammarSpans(left, shapesOf[0]);
    const escapes = left.includes('\\');
    const lower = left.length < 32 && !escapes ? '' : left.toLowerCase();
    if (left.length > 1024 && holdsConnectionKey(lower)) found = found.concat(...shapesOf.slice(1).map((shapes) => grammarSpans(left, shapes)));
    if (escapes) for (const shapes of escapedIn(left, lower, ESCAPED[read])) found = found.concat(grammarSpans(left, shapes));
    for (const shapes of issuedIn(left, lower)) found = found.concat(issuedSpans(left, shapes));
    if (found.length === 0 && byName && holdsName(left.toLowerCase())) found = namedValueSpans(left);
    if (found.length === 0) break;
    spans = merged([...spans, ...found]);
    let kept = 0;
    left = spans.map(([from, to]) => { const piece = text.slice(kept, from) + '<'.padEnd(to - from - 1, 't') + (to - from > 1 ? '>' : ''); kept = to; return piece; }).join('') + text.slice(kept);
  }
  return spans;
}
const MOST_READINGS = 8;

// The escaped rules a text can hold, by each rule's word: `lower` is the text in lower case.
function escapedIn(text, lower, { header, fields, member }) {
  return [...(lower.includes('authorization') ? [header] : []), ...(holdsConnectionKey(lower) ? fields : []), ...(member !== null && (holdsOauthName(lower) || holdsOtherMember(text)) ? [member] : [])];
}

// Spans in order, those that overlap or touch as one.
function merged(spans) {
  const out = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

function issuedSpans(text, shapes) {
  const spans = [];
  for (const { indices: { groups } } of text.matchAll(shapes)) {
    let [from, to] = Object.values(groups).find((span) => span !== undefined);
    // The dot that ends the sentence is not the value's.
    if (groups.opaque !== undefined) while (text.charCodeAt(to - 1) === 0x2e) to -= 1;
    spans.push([from, to]);
  }
  return spans;
}

// The spans of one form's grammar.
function grammarSpans(text, shapes) {
  const spans = [];
  shapes.lastIndex = 0;
  for (let match = shapes.exec(text); match !== null; match = shapes.exec(text)) {
    const groups = match.indices.groups;
    const name = VALUE_GROUPS.find((key) => groups[key] !== undefined);
    if (name === undefined) continue;
    let [from, to] = groups[name];
    // What is no value may hold one: it is read on from its first character.
    const angle = text.charCodeAt(from) === 0x3c;
    const signed = name === 'asesc' || name === 'bsesc';
    const quotedConnection = signed || ['adq', 'asq', 'bdq', 'bsq'].includes(name);
    if ((signed || (angle && quotedConnection)) && betweenStrings(text.slice(from, to), text, match.index + match[0].length)) {
      shapes.lastIndex = from;
      continue;
    }
    // A sentence that ends right after a Bearer value ends with a dot the value's characters include: the dot is the sentence's. White space at the end of an
    // unquoted connection-string value is the text's, not the value's.
    if (name === 'bearer') while (to > from && text.charCodeAt(to - 1) === 0x2e) to -= 1;
    if (['aun', 'bun', 'long'].includes(name)) while (to > from && isSpace(text.charCodeAt(to - 1))) to -= 1;
    if (name === 'drawn' || name === 'drawnEsc') {
      to = drawnEnd(text, from, to);
      if (to > 0) spans.push([from, to]);
      shapes.lastIndex = to > 0 ? to : from;
      continue;
    }
    if (name === 'aan' || name === 'ban') {
      if (valueInAngles(text.slice(from, to))) spans.push([from, to]);
      else shapes.lastIndex = from;
      continue;
    }
    if (to > from && (!angle || quotedConnection || name === 'auth')) spans.push([from, to]);
  }
  return spans;
}

/**
 * `text` with the value of every token shape in it (shapeSpans, in the grammar's `form`) replaced by TOKEN_MARKER, and the rest of it as it was; the very string
 * when it holds none, and anything that is not a text as it is.
 * @template T
 * @param {T} text
 * @param {'text' | 'data' | 'stream' | 'words' | 'log'} [form]
 * @param {number} [from]
 * @returns {T}
 */
function redactShapes(text, form = 'text', from = 0) {
  const spans = shapeSpans(text, form, from);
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
 * none of the words every rule of those forms needs (EXACT_WORDS, FOLDED_WORDS) and no name of a password or an API key (PLAIN_NAMES: a host asks this of a write to
 * stderr and of a result whose members say what failed, and those are then read by the form `log` or `words`), looked for in the whole string; true for anything
 * else - the `text` form, no form, an unknown one, anything that is not a string - so that a caller asking it before shapeSpans never skips what the grammar would read. It reads; it
 * masks nothing. No regular expression runs here: one that runs moves RegExp.lastMatch and its kin, which the grammar leaves as they were on a string it finds
 * nothing in - a skipped string must leave them as they were too.
 * @param {unknown} text
 * @param {unknown} form
 * @returns {boolean}
 */
function mayHoldShape(text, form) {
  if (typeof text !== 'string' || (form !== 'data' && form !== 'stream')) return true;
  if (GRAMMAR_WORDS.some((word) => text.includes(word))) return true;
  const lower = text.toLowerCase();
  return lower.includes('authorization') || holdsConnectionKey(lower) || holdsName(lower) || issuedIn(text, lower).length > 0;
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
// Whether a member of the data a caller asked for holds a credential: an OAuth name, in any spelling, and an opaque run as in a text ({"accessToken": "<run>"}).
const namesCredential = (key, value) => typeof value === 'string' && value.length >= 24 && OAUTH_MEMBER.has(key.toLowerCase()) && OPAQUE_ONLY.test(value);

// The same in the tool's own words, in any spelling and whatever the value looks like, less what is no value (`clientSecret: "missing"`): read as the text it would be.
const namedInWords = (key, value) => typeof value === 'string' && OAUTH_MEMBER.has(key.toLowerCase()) && namedValueSpans(`${key}="${value}"`).length > 0;

// A value a credential-named member can carry a credential in: a non-empty string, a number, an object or array with something in it. `null`, a boolean, `''`,
// `[]` and `{}` carry nothing (and say that nothing was there); a function, `undefined` and a symbol are left out by JSON, and a BigInt makes it throw, as before.
const carries = (value) => (typeof value === 'string' && value !== '') || typeof value === 'number'
  || (value !== null && typeof value === 'object' && Object.keys(value).length > 0);

/**
 * A JSON.stringify replacer for a structure the TOOL composes about its own work, all of it (a journal line, a receipt, a diagnostic): a member whose NAME is a
 * credential's (SECRET_MEMBER: `access_token`, `password`, ... exactly) becomes TOKEN_MARKER, whole, whatever its value is and looks like - a number, an object, an
 * array as much as a string (carries) - an opaque value has no shape to be known by, but its name says what it is. A member that only DESCRIBES one
 * (`format: "password"`) is not named as one. Every other string value is serialised with its token shapes, and a value a text assigns to a credential's name, taken out (redactShapes, `words`): scrubbed value by value
 * BEFORE it is serialised, never as the serialised text - there a line break before `Bearer` is the two characters `\n`, and a quote inside a value is `\"`.
 * Never for the data a caller asked for: resultReplacer.
 * @param {string} key
 * @param {unknown} value
 * @returns {unknown}
 */
function shapeReplacer(key, value) {
  if ((SECRET_MEMBER.has(key) && carries(value)) || namesCredential(key, value) || namedInWords(key, value)) return TOKEN_MARKER;
  return typeof value === 'string' ? redactShapes(value, 'words') : value;
}

/**
 * A JSON.stringify replacer for a RESULT the tool prints (host/output-redaction.js composedJson), which is two things: the tool's own account of its work, and the
 * data a caller asked for. A fresh one per result: it tells them apart as JSON.stringify walks the result from the top, by the holder each member is in (`this`).
 *   the tool's own   the result's own members (`ok`, `code`, a count) and everything inside a member named in `diagnostics` (`error`, `errors`, `warnings`, ...):
 *                    read as shapeReplacer reads them - a credential-named member masked whatever its value;
 *   data             everything else inside the result - the rows of a read, the answer of a request, a spec, a listing (a result that is itself an array is
 *                    all data): no member is read by its NAME alone (namesCredential) - a query may alias a column `sig`, and `columns: { password: {...} }` describes a column - and a
 *                    string value only by the grammar's `data` form (a JWT, a header, a connection string's secret field, a URL's `sig=`). A member that says what failed or was skipped
 *                    (formWithin: `reason`, `unverified`, ...) quotes a service's words, and is read by the form `words` - but never inside the rows, the spec or the files asked for (ASKED).
 *   { "ok": false, "access_token": 7, "error": { "message": "...", "password": 4242 }, "data": { "value": [{ "sig": "approved" }] } }
 *   -> { "ok": false, "access_token": "<token>", "error": { "message": "...", "password": "<token>" }, "data": { "value": [{ "sig": "approved" }] } }
 * @param {Iterable<string>} diagnostics
 * @returns {(this: object, key: string, value: unknown) => unknown}
 */
function resultReplacer(diagnostics) {
  return resultReading(diagnostics).replacer;
}

// The members of a result the TOOL fills with a service's or another program's words. A name a maker can give a text of their own (`notes`, `detail`, `message`, `prompt`: `pages: [{ notes }]`) is none of them.
//   SAID     why something failed or was skipped, and what a program printed: every text in it;
//   TOLD     a list or a record of what failed, is missing or was checked: a text right in it (`missing: ["verify-unrunnable: ..."]`), and the `message` and the `detail` of what it holds
//            (`checks: [{ kind, name, detail }]`, `whoAmI: { status, message }`) - not its other members, which name what a maker made.
const SAID = new Set('error errors warning warnings reason reasons why stdout stderr logTail'.split(' '));
const SAID_ENDINGS = ['Error', 'Errors', 'Why', 'Reason', 'Reasons', 'Failure', 'Failures', 'Warning', 'Warnings'];
const saysWhy = (key) => SAID.has(key) || SAID_ENDINGS.some((ending) => key.endsWith(ending));
const TOLD = new Set('missing unverified unreadable unread failed failure failures problem problems refusal refusals refused unconfirmed unresolved unsettled incomplete findings checks skipped halts unknown publish whoAmI'.split(' '));
const TELLS = new Set(['message', 'detail']);
const ASKED = new Set('data value rows row records record spec draft appSpec definition definitions source content files manifest snapshot body'.split(' '));
/**
 * How a member called `key` is read inside a value read by `form`. Beside the forms of a text: `asked` (inside one of ASKED: data, whatever its members are called) and `told` (one of TOLD, or an element of one: a text
 * is `words`). textForm says which form a text is read by.
 * @param {string} form
 * @param {string} key
 * @returns {string}
 */
function formWithin(form, key) {
  if (form !== 'data' && form !== 'told') return form;
  if (ASKED.has(key)) return 'asked';
  if (saysWhy(key)) return 'words';
  if (TOLD.has(key)) return 'told';
  // An element of a list is what the list is. (Not a regular expression: mayHoldShape.)
  if (form === 'data' || (key[0] >= '0' && key[0] <= '9')) return form;
  return TELLS.has(key) ? 'words' : 'data';
}
const textForm = (form) => (form === 'told' ? 'words' : form === 'asked' ? 'data' : form);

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
  // How each object met as data is read (formWithin).
  const data = new WeakMap();
  const isObject = (value) => value !== null && typeof value === 'object';
  const replacer = function readMember(key, value) {
    if (!started) {
      // The first call is the result itself, in a holder of its own (`{ "": result }`).
      started = true;
      if (isObject(value)) {
        if (Array.isArray(value)) data.set(value, 'asked');
        else envelope = value;
      }
      return typeof value === 'string' ? redactShapes(value) : value;
    }
    if (this === envelope || own.has(this)) {
      // A string of the result's own that says nothing about a failure (a text the caller asked for) is read for shapes alone.
      if (this === envelope && !named.has(key) && typeof value === 'string' && textForm(formWithin('told', key)) !== 'words') return (SECRET_MEMBER.has(key) && value !== '') || namesCredential(key, value) ? TOKEN_MARKER : redactShapes(value);
      const read = shapeReplacer(key, value);
      if (read === value && isObject(value)) {
        if (this === envelope && !named.has(key)) data.set(value, formWithin('data', key));
        else own.add(value);
      }
      return read;
    }
    const form = formWithin(data.get(this) || 'data', key);
    if (namesCredential(key, value) || (form === 'words' && namedInWords(key, value))) return TOKEN_MARKER;
    if (isObject(value)) data.set(value, form);
    return typeof value === 'string' ? redactShapes(value, textForm(form)) : value;
  };
  // Exactly the replacer's last branch: an object met both as the tool's own and as data (one object in two places) is read as its own where its holder is.
  return { replacer, readsAsData: (holder) => started && holder !== envelope && !own.has(holder) && data.has(holder) && data.get(holder) !== 'words' };
}

/**
 * Another program's or a service's words (an error's message) as a diagnostic of the tool quotes them: no query on a URL in it (withoutQueryStrings), then no
 * token shape and no value assigned to a credential's name (redactShapes, `words`). For the WHOLE text, BEFORE it is cut to a length or squashed onto one line: a JWT cut before its second dot, or a Bearer value
 * cut below MIN_TOKEN_LENGTH characters, is no longer a shape, and a query cut inside a quoted filter is no longer a query the backstop can find the end of.
 * Pure, for the engine; a host also takes out the tokens this process obtained (host/output-redaction.js composedText). Anything is read as its text.
 * @param {unknown} text
 * @returns {string}
 */
function diagnosticText(text) {
  return redactShapes(withoutQueryStrings(String(text)), 'words');
}

module.exports = { namesCredential, formWithin, textForm, shapeSpans, redactShapes, mayHoldShape, mayHoldInResult, shapeReplacer, resultReplacer, resultReading, diagnosticText, urlWithoutQuery, withoutQueryStrings, requestErrorText };
