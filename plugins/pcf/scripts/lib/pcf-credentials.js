'use strict';
// What pcf-inventory.js, verify-pcf.js and pcf-push.js withhold from what they print and record: the VALUE of a credential a service,
// a proxy, `pac` or a build log repeats. Three rules, kept apart because each knows something the others do not:
//
//   A   by NAME, in structure   Where a value is held as structure — a member of a result, an attribute or a node of a form's XML,
//                               a parameter — its name decides, and the whole value goes as one unit, whatever it is (a string, a
//                               number, an array, an object): reportCopy, withheldValue. One vocabulary says which names are a
//                               credential's (CREDENTIAL_TERMS, namesCredential); lib/pcf-binding-verify.js asks it too.
//   B1  the shared grammar      The shape grammar every plugin output is read by (engine/contract/token-shapes.js, a copy), as it
//                               is: withoutShapes. pcf-inventory.js and verify-pcf.js read each text they print with it.
//   B2  three values by shape   The value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=`, known by what the VALUE is
//                               made of and never by where it ends: withoutKeyValues. The last thing done to what a command writes.
//
// WHICH WAY A DOUBT GOES. In structure a doubt is settled by withholding. In free text nothing is guessed, and nothing is read but
// B1 and B2: there is no reader here of labels, of quoted values, of a query's structure or of a connection string's members. A
// value those two do not know — `AccountKey: <key>` after a colon, `"accountKey": "<key>"` inside a text, a key under any other
// name — is printed as it is, and the plugin's guidance lists those cases. A reader for any of them needs a tokenizer, which belongs
// in the shared grammar's source, where both plugins get it. Pure: this file requires only the shape grammar.
const { shapeSpans } = require('../../engine/contract/token-shapes.js');

const REDACTED = '<redacted>';
const REDACTED_JWT = '<redacted-jwt>';
// The marker of a token this process obtained (host/output-redaction.js TOKEN_MARKER), written out so that this file needs no host module.
const OBTAINED = '<token>';
// A value that IS a marker was withheld by an earlier reading: it is left as it is (a text read twice is changed once). A value that
// only begins with one is a value.
const MARKERS = new Set([REDACTED, REDACTED_JWT, OBTAINED]);

// ---- Which names are a credential's ---------------------------------------------------------------------------------------------------

// A name is read as its WORDS, in lower case, so that every spelling of it gives one answer: `apiKey`, `api_key`, `API-Key` and
// `Api Key` are all `api` `key`. The name is a credential's when its last words are one of these terms — `refresh` `token` is;
// `token` `count` and `primary` `key` `column` end in something else and name a number and a column — and, for a term with a
// condition, when the word before it meets the condition. A word is compared whole: `ghostKey` is `ghost` `key`, and `ghost` is not
// `host`.
const CREDENTIAL_TERMS = [
  // [the term, why a value under it is a credential, its condition]
  //   after     the term counts only as the whole name or right after one of the listed words
  //   encoded   … and still counts when a word that says how the value is written follows it (KEY_ENCODINGS)
  //   notAfter  the term does not count right after one of the listed words
  //   never     the term does not count with one of the listed words anywhere before it
  //   notOfKey  the term does not count right after a `key` that one of the listed words comes before
  ['key', 'an API, account, access or signing key. The word alone names anything that identifies something (a cache key, a sort key, the key of a string in a resource file), so it counts only after a word that says which key', { after: 'KEY_QUALIFIERS', never: 'NEVER_WITH', encoded: true }],
  ['secret', 'a client secret or any shared secret'],
  ['password', 'a password'],
  ['passwd', 'a password, as tools abbreviate it'],
  ['pwd', 'a password, as connection strings abbreviate it'],
  ['passphrase', 'the passphrase of a key or a certificate'],
  ['passcode', 'a one-time or device passcode'],
  ['token', 'an access, refresh, id or SAS token — not the token of a paged read, a cancellation, a count or a design system', { notAfter: 'TOKEN_NOT_AFTER', notOfKey: 'NEVER_WITH' }],
  ['jwt', 'a JSON Web Token'],
  ['bearer', 'the credentials of the Bearer scheme'],
  ['signature', 'a request or shared access signature'],
  ['sig', 'the signature parameter of a shared access signature: three letters that end other words, so it counts as the whole name or after a word that says whose', { after: 'SAS_QUALIFIERS' }],
  ['sas', 'a shared access signature: three letters that end other words (`canvas`), so as for `sig`', { after: 'SAS_QUALIFIERS' }],
  ['credential', 'a credential, by its own name'],
  ['authorization', 'the value of an Authorization header'],
  ['authheader', 'the value of an Authorization header'],
  ['connectionstring', 'a connection string, which carries its account key or password'],
  ['connstring', 'a connection string, abbreviated'],
  ['connstr', 'a connection string, abbreviated'],
  ['authorizationcode', 'an OAuth authorization code, exchanged for tokens'],
  ['devicecode', 'an OAuth device code, exchanged for tokens'],
  ['clientassertion', 'a signed client assertion, used in place of a client secret'],
];
// The words that say a key is a credential, each with the key it makes. The attributes of a PCF manifest that hold the KEY OF A
// STRING in the control's resource file end in `key` too (`display-name-key`, `description-key`; a recipe's `resource-key`), and a
// build quotes them whenever it reports a manifest line — so `name`, `description` and `resource` must never be listed here.
// See: https://learn.microsoft.com/power-apps/developer/component-framework/manifest-schema-reference/control
const KEY_QUALIFIERS = [
  ['api', 'the key of an API (`apiKey`, `x-api-key`)'],
  ['access', 'an access key (`accessKey`, `SharedAccessKey`, `aws_secret_access_key`)'],
  ['account', 'an Azure Storage account key (`AccountKey`)'],
  ['storage', 'a storage key (`storageKey`)'],
  ['shared', 'a shared key (`sharedKey`: Azure Storage Shared Key authorization)'],
  ['subscription', 'a subscription key (Azure Maps, API Management)'],
  ['maps', 'a maps service key'],
  ['license', 'a license key'],
  ['primary', 'the first of a rotated pair, as Service Bus and Cosmos DB name it (`primaryKey`). A table\'s primary key is named so too: in structure a doubt is settled by withholding'],
  ['secondary', 'the second of a rotated pair (`secondaryKey`)'],
  ['private', 'the private half of a key pair'],
  ['secret', 'a secret key'],
  ['signing', 'a key that signs requests or tokens'],
  ['encryption', 'a key that encrypts'],
  ['decryption', 'a key that decrypts'],
  ['master', 'a master key (Azure Functions, Cosmos DB)'],
  ['function', 'an Azure Functions key'],
  ['functions', 'an Azure Functions key, as its header spells it (`x-functions-key`)'],
  ['host', 'an Azure Functions host key'],
  ['admin', 'an admin key (Azure AI Search)'],
  ['client', 'a client key'],
  ['app', 'an application key'],
  ['service', 'a service key'],
  ['auth', 'an authentication key'],
  ['consumer', 'an OAuth 1 consumer key'],
  ['sas', 'the key a shared access signature is made with'],
  ['hmac', 'the key of an HMAC'],
  ['ssh', 'an SSH key'],
];
// A key is never a credential with one of these words before it, whatever qualifies it (`publicSigningKey`, `sshPublicKey`), and
// neither is the token OF such a key (the `PublicKeyToken` every .NET assembly reference in a build log carries). The word says
// nothing about any other token: a public client's refresh token (`publicClientRefreshToken`) is a credential.
const NEVER_WITH = [
  ['public', 'the public half of a key pair, and the short hash that names it: published, they verify or encrypt and open nothing'],
];
// The words that say how a key is written. After a qualified key such a word is not part of what the name names:
// `privateKeyPem`, `private_key_base64` and `signingKeyJwk` are the key.
const KEY_ENCODINGS = [
  ['pem', 'PEM text'],
  ['der', 'DER bytes'],
  ['base64', 'base64 text'],
  ['b64', 'base64 text, abbreviated'],
  ['hex', 'hexadecimal text'],
  ['pkcs1', 'the PKCS #1 form'],
  ['pkcs8', 'the PKCS #8 form'],
  ['pkcs12', 'a PKCS #12 archive'],
  ['pfx', 'a PKCS #12 archive, as Windows names it'],
  ['jwk', 'a JSON Web Key'],
];
// What a `token` is not a credential after.
const TOKEN_NOT_AFTER = [
  ['continuation', 'where a paged read goes on'],
  ['paging', 'where a paged read goes on'],
  ['page', 'where a paged read goes on'],
  ['next', 'where a paged read goes on'],
  ['skip', 'where a paged read goes on (`$skiptoken`)'],
  ['delta', 'where a change-tracked read goes on (`$deltatoken`)'],
  ['sync', 'where a synchronisation goes on'],
  ['resume', 'where an interrupted read goes on'],
  ['concurrency', 'which version of a row a write is based on'],
  ['cancellation', 'a signal to stop work'],
  ['design', 'a named value of a design system'],
  ['theme', 'a named value of a design system'],
  ['max', 'a count of language-model tokens: a number'],
  ['input', 'a count of language-model tokens'],
  ['output', 'a count of language-model tokens'],
  ['prompt', 'a count of language-model tokens'],
  ['completion', 'a count of language-model tokens'],
  ['total', 'a count of language-model tokens'],
];
// The words `sig` and `sas` are a credential after.
const SAS_QUALIFIERS = [
  ['storage', 'a storage SAS'],
  ['account', 'an account SAS'],
  ['blob', 'a blob SAS'],
  ['container', 'a container SAS'],
  ['service', 'a service SAS'],
  ['queue', 'a queue SAS'],
  ['shared', 'a shared signature'],
  ['request', 'a request signature'],
];
const wordsOf = (table) => new Set(table.map(([word]) => word));
const LISTS = { KEY_QUALIFIERS: wordsOf(KEY_QUALIFIERS), NEVER_WITH: wordsOf(NEVER_WITH), TOKEN_NOT_AFTER: wordsOf(TOKEN_NOT_AFTER), SAS_QUALIFIERS: wordsOf(SAS_QUALIFIERS) };
const ENCODINGS = wordsOf(KEY_ENCODINGS);
const RULES = new Map(CREDENTIAL_TERMS.map(([term, , rule]) => [term, rule || {}]));
// The terms with no condition, the longest first.
const PLAIN_TERMS = CREDENTIAL_TERMS.filter(([, , rule]) => !(rule && rule.after)).map(([term]) => term).sort((a, b) => b.length - a.length);
// Every listed word, the longest first: what a name written with no word boundary can be made of.
const LISTED = [...new Set([...RULES.keys(), ...Object.values(LISTS).flatMap((list) => [...list]), ...ENCODINGS])].sort((a, b) => b.length - a.length);
const IS_LISTED = new Set(LISTED);

// The words of a name, in lower case: split where its case changes and at anything that is not a letter or a digit.
//   apiKey → api key     API-Key → api key     APIKey2 → api key2     private_key_base64 → private key base64
function wordsOfName(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// A word written with no boundary inside it (`apikey`, `sharedaccesskey`, `storageconnectionstring`), as the listed words it is made
// of — when it is made of listed words and of nothing else; null otherwise. `ghostkey` is not `g` `host` `key`: `g` is no word.
function listedParts(word, tried = new Map()) {
  if (word === '') return [];
  if (tried.has(word)) return tried.get(word);
  let parts = null;
  for (const listed of LISTED) {
    if (!word.endsWith(listed)) continue;
    const before = listedParts(word.slice(0, word.length - listed.length), tried);
    if (before) {
      parts = [...before, listed];
      break;
    }
  }
  tried.set(word, parts);
  return parts;
}

// One word of a name as the parts it is read by: itself when it is listed; the listed words it is made of; or, when it only ENDS
// in a term that has no condition, what stands before the term and the term (`dbpassword` → `db` `password`: no ordinary word ends
// in one). A term with a condition — `key`, `sig`, `sas`, three letters that end many words — is never read off the end of a word.
function partsOfWord(word) {
  if (IS_LISTED.has(word) || word.length > 64) return [word];
  const listed = listedParts(word);
  if (listed) return listed;
  const term = PLAIN_TERMS.find((plain) => word.length > plain.length && word.endsWith(plain));
  return term ? [word.slice(0, word.length - term.length), term] : [word];
}

function holds(rule, before, encoded) {
  if (rule.never && before.some((word) => LISTS[rule.never].has(word))) return false;
  const last = before[before.length - 1];
  if (rule.after) {
    const qualified = before.length > 0 && LISTS[rule.after].has(last);
    // A bare `keyPem` or `keyHex` names how some key is written, not which: only a qualified one is read with its encoding.
    return encoded ? qualified && rule.encoded === true : qualified || before.length === 0;
  }
  if (encoded) return false;
  if (rule.notOfKey && last === 'key' && before.slice(0, -1).some((word) => LISTS[rule.notOfKey].has(word))) return false;
  return !(rule.notAfter && before.length > 0 && LISTS[rule.notAfter].has(last));
}

// What `words` say: true or false when they end in a term (by its condition), null when they end in none.
function reading(words) {
  const parts = words.flatMap(partsOfWord);
  let end = parts.length;
  const encoded = end > 1 && ENCODINGS.has(parts[end - 1]);
  if (encoded) end -= 1;
  let read = null;
  // A term is one listed word or two written apart (`connection` `string`, `device` `code`).
  for (let from = end - 1; from >= 0 && from >= end - 2; from -= 1) {
    const rule = RULES.get(parts.slice(from, end).join(''));
    if (!rule) continue;
    if (holds(rule, parts.slice(0, from), encoded)) return true;
    read = false;
  }
  return read;
}

// The same, a number and a plural at the end aside.
function readingOfName(words) {
  const asWritten = reading(words);
  if (asWritten) return true;
  const rest = words.slice(0, -1);
  const last = words[words.length - 1];
  // `key1` and `authToken2` are the first and second of a pair that is rotated.
  const bare = last.replace(/[0-9]+$/, '');
  if (bare === '') return asWritten;
  const numbered = bare === last ? asWritten : reading([...rest, bare]);
  if (numbered) return true;
  // A plural names a list of them: `apiKeys`, `passwords`, `credentials`. (`sas` is no plural: it was read above.)
  const plural = bare.length > 1 && bare.endsWith('s') ? reading([...rest, bare.slice(0, -1)]) : null;
  if (plural) return true;
  return asWritten === null && numbered === null && plural === null ? null : false;
}

function readName(name) {
  const words = wordsOfName(name);
  while (words.length > 1 && /^[0-9]+$/.test(words[words.length - 1])) words.pop();
  if (words.length === 0) return false;
  const read = readingOfName(words);
  if (read !== null || words.length === 1) return read === true;
  // No term at the end of the words as the name divides them: a capital can stand where no word begins (`APIkey` divides as
  // `ap` `ikey`), so the name is read once more as one word with no boundary in it — by the listed words it is made of.
  return readingOfName([words.join('')]) === true;
}

const NAMES_READ = new Map();

/**
 * Whether `name` says that what it names is a credential (CREDENTIAL_TERMS): the name of a member, an attribute, an element, a
 * parameter, or the label before a value in a text.
 * @param {unknown} name
 * @returns {boolean}
 */
function namesCredential(name) {
  const key = String(name);
  // A listing repeats a few names thousands of times, and a text a few labels: each is read once. The memory is bounded, and a
  // "name" too long to be one (a run of text that happens to stand before a separator) is read each time.
  if (key.length > 64) return readName(key);
  const known = NAMES_READ.get(key);
  if (known !== undefined) return known;
  const answer = readName(key);
  if (NAMES_READ.size >= 4096) NAMES_READ.clear();
  NAMES_READ.set(key, answer);
  return answer;
}

// ---- Structure: the name decides ------------------------------------------------------------------------------------------------------

// Whether `value` carries anything: `null`, a boolean, `''`, `[]` and `{}` carry nothing, and say that nothing was there.
const carries = (value) => (typeof value === 'string' && value !== '') || typeof value === 'number' || typeof value === 'bigint'
  || (value !== null && typeof value === 'object' && Object.keys(value).length > 0);

/**
 * What a structure reports for a value held under a credential's name: the marker, whole, whatever the value is — or the value itself
 * when it carries nothing (an empty string stays empty: nothing was there) or is a marker already.
 * @param {unknown} value
 * @returns {unknown}
 */
function withheldValue(value) {
  return carries(value) && !MARKERS.has(value) ? REDACTED : value;
}

// Subtrees a module has already made fit to report by rules of its own: their names were read (lib/pcf-binding-verify.js: a parameter
// entry keeps its `static` and `type` and loses only its value), so reportCopy reads their strings as text and leaves their names alone.
const reported = new WeakSet();
function markReported(value) {
  if (value !== null && typeof value === 'object') reported.add(value);
  return value;
}

/**
 * A copy of `value` fit to print: every member whose NAME is a credential's replaced whole (withheldValue), and every other string
 * read as text by `text`. The original is not changed. With `names: false` no name is read: every string is read as text, and
 * nothing else is changed (a caller whose names were read already).
 * @param {unknown} value
 * @param {(text: string, path?: string) => string} text given each string, and where it is held: the names of the members from the top, joined by `.` (a list adds none)
 * @param {{ names?: boolean }} [options]
 * @returns {unknown}
 */
function reportCopy(value, text, { names = true } = {}) {
  const seen = new Set();
  const copy = (node, byName, path) => {
    if (typeof node === 'string') return text(node, path);
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node)) return REDACTED;
    seen.add(node);
    const named = byName && !reported.has(node);
    let out;
    if (Array.isArray(node)) {
      out = node.map((item) => copy(item, named, path));
    } else if (node instanceof Error) {
      out = text(node.message || String(node));
    } else if (typeof node.toJSON === 'function') {
      out = copy(node.toJSON(), named, path);
    } else {
      out = {};
      for (const [key, member] of Object.entries(node)) {
        const put = named && namesCredential(key) ? withheldValue(member) : copy(member, named, path === undefined ? key : `${path}.${key}`);
        // defineProperty: a member named `__proto__` is a member, not the copy's prototype.
        Object.defineProperty(out, key, { value: put, enumerable: true, writable: true, configurable: true });
      }
    }
    seen.delete(node);
    return out;
  };
  return copy(value, names);
}

// ---- Text: the shared grammar (B1) --------------------------------------------------------------------------------------------------

// A span that is a JWT and nothing else (the grammar also reads the five-part form).
const JWT_ALONE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_.-]+$/;

/**
 * `text` with the value of every shape the shared grammar reads in it replaced by its marker — `<redacted-jwt>` for a JWT standing
 * on its own, `<redacted>` for anything else — and every other character as it was: the very text when the grammar reads none. The
 * grammar is used as it is (shapeSpans, in its `form`): a JWT; an Authorization header of a scheme it lists, and `Bearer` in prose; a
 * connection string's secret field; a URL's or a form's secret parameter. It never reads a value that begins with `<`, so a marker
 * already in the text stays, and reading a text twice changes it once.
 *
 * The caller gives it a text that has ALREADY been read for the tokens this process obtained (host/output-redaction.js redactOutput):
 * a token that is spelled `PrefixDemo9/eyJ….….…` is one token to that reading, and only its end to the grammar.
 * @param {string} text
 * @param {'data' | 'text' | 'named'} [form]
 * @returns {string}
 */
function withoutShapes(text, form = 'data') {
  const spans = shapeSpans(text, form);
  if (spans.length === 0) return text;
  let out = '';
  let kept = 0;
  for (const [from, to] of spans) {
    const value = text.slice(from, to);
    out += text.slice(kept, from) + (MARKERS.has(value) ? value : JWT_ALONE.test(value) ? REDACTED_JWT : REDACTED);
    kept = to;
  }
  return out + text.slice(kept);
}

// ---- Text: three values known by their shape (B2) -------------------------------------------------------------------------------------

// Each pattern is a name, written exactly, and the VALUE right after it — a run of the characters such a value is made of, taken
// whole. Nothing says where a value ends: the run ends where its alphabet does. So there is no terminator to get wrong, and none of
// the patterns reads a label, a quote, a query or a connection string.
//
// The run is taken ATOMICALLY: `(?=(run))\1` reads the longest run in a look-ahead and then matches exactly that, so the pattern
// never tries a shorter one (a look-ahead is not re-entered once it has matched, and a backreference matches what its group
// captured: https://tc39.es/ecma262/#sec-backreference-matcher).
// When what follows the whole run is a call or a member access, nothing is replaced — not the run less its last character.
//
// 1. A storage account key and a shared access key, as a connection string spells them:
//      DefaultEndpointsProtocol=https;AccountName=contosostore;AccountKey=c2VjcmV0…==;EndpointSuffix=core.windows.net
//      Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=c2VjcmV0…=
//    The name `AccountKey=` or `SharedAccessKey=`, in any letter case, at the start of the text or right after a character that
//    cannot be part of a name (anything outside `A–Z a–z 0–9 _ . -`: `CustomerAccountKey=` and `defaultAccountKey=` are other
//    names); then 20 or more of the base64 alphabet `A–Z a–z 0–9 + /` and up to two `=` of padding. Not when `(` follows (a call:
//    `AccountKey=getPrimaryStorageKeyForTenant()`) or a dot and the start of a name (`AccountKey=configurationSettings.storageKey`).
//    Both keys are generated as base64 text. See: https://learn.microsoft.com/azure/storage/common/storage-configure-connection-string
//    (a storage connection string and its `AccountKey`) and https://learn.microsoft.com/azure/service-bus-messaging/service-bus-sas
//    (a shared access policy's name and key).
//
//    Each expression matches the NAME alone, where a qualifying run follows it: the run is read ahead, whole (the inner look-ahead
//    takes the longest run and is not re-entered, so nothing is tried twice), and not consumed — a name that stands inside another
//    name's run is then found as well (withoutKeyValues).
const KEY_NAME = /(?<![A-Za-z0-9_.-])(?:Account|SharedAccess)Key=(?=(?=([A-Za-z0-9+/]{20,}={0,2}))\1(?!\(|\.[A-Za-z_]))/gi;
// 2. The signature of a shared access signature, as a query spells it:
//      https://contosostore.blob.core.windows.net/drop/control.zip?sv=2024-11-04&sr=b&sp=r&sig=c2ln%2BYXR1cmU%3D
//    The characters `sig=`, in any letter case, right after `?` or after ONE `&` (`ready&&sig=verify` is code); then 16 or more
//    units, each one of `A–Z a–z 0–9 + / _ -` or one whole percent-escape `%HH`, and up to two `=`. Not when `(` or a dot and the
//    start of a name follows. A signature is the Base64 of an HMAC-SHA256, percent-encoded where it stands in a URL.
//    See: https://learn.microsoft.com/rest/api/storageservices/create-service-sas (the signature of a service SAS).
const SIGNATURE_NAME = /(?<=\?|(?<!&)&)sig=(?=(?=((?:[A-Za-z0-9+/_-]|%[0-9A-Fa-f]{2}){16,}={0,2}))\1(?!\(|\.[A-Za-z_]))/gi;

/**
 * `text` with the value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` replaced by `<redacted>` (the two patterns
 * above), and every other character as it was: the very text when it holds none. The name stays.
 *
 * Every place of the text AS IT WAS GIVEN where one of the names stands, under its rule, before a qualifying run is read — a
 * place inside another name's run as well — and runs that overlap or touch are replaced by ONE marker:
 *   AccountKey=aaaaaaaaaaaaaaaaaaaa+SharedAccessKey=bbbbbbbbbbbbbbbbbbbb   → AccountKey=<redacted>
 * The first run ends with the `=` of the second name (a base64 text ends in up to two) and the second begins right after it.
 * Read one after the other, the first replacement would take the second name with it and leave the second value standing.
 *
 * Reading its own output again changes nothing: a marker begins with `<`, which is in neither alphabet, and a name that follows a
 * marker was read where it stood before.
 *
 * WITHHELD THOUGH IT MAY BE NO CREDENTIAL (the guidance lists these): 20 or more base64 characters after `AccountKey=` that are a
 * word (`AccountKey=ContosoStorageAccountKeyValue`), and a fragment that looks like a query (`#chapter?SIG=InstallQuickStart`) —
 * nothing here reads a URL, so a `?` in a fragment is a `?`.
 * @param {string} text
 * @returns {string}
 */
function withoutKeyValues(text) {
  // (A text with no `=` holds neither name: most of what a command prints is passed on without being read.)
  if (typeof text !== 'string' || !text.includes('=')) return text;
  const runs = [];
  for (const name of [KEY_NAME, SIGNATURE_NAME]) {
    for (const found of text.matchAll(name)) {
      const from = found.index + found[0].length;
      runs.push([from, from + found[1].length]);
    }
  }
  if (runs.length === 0) return text;
  runs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let read = '';
  let kept = 0;
  let [from, to] = runs[0];
  for (const [nextFrom, nextTo] of runs.slice(1)) {
    if (nextFrom <= to) {
      to = Math.max(to, nextTo);
      continue;
    }
    read += text.slice(kept, from) + REDACTED;
    kept = to;
    [from, to] = [nextFrom, nextTo];
  }
  return read + text.slice(kept, from) + REDACTED + text.slice(to);
}

module.exports = {
  REDACTED,
  REDACTED_JWT,
  CREDENTIAL_TERMS,
  KEY_QUALIFIERS,
  KEY_ENCODINGS,
  NEVER_WITH,
  TOKEN_NOT_AFTER,
  SAS_QUALIFIERS,
  namesCredential,
  withheldValue,
  markReported,
  reportCopy,
  withoutShapes,
  withoutKeyValues,
};
