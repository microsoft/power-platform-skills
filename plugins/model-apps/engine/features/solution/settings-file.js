'use strict';
// A deployment-settings file and what may be shown of it: its shape (settingsProblem, parseSettings), the names of what it fills
// (filledNames), what a package's own definitions say is a secret (secrecyOf, recordStagedTypes) and the sanitizer that takes every
// filled value out of another party's text (sanitizer). The `solution.settings` operation's (engine/operations/solution-settings.js);
// scripts/solution-settings.js exports the same functions for its callers. Pure: no Node built-in and no ambient read - the file's bytes
// come through the operation's `files` port, and a `%XX` run decodes through engine/support/utf8.js, as Buffer#toString('utf8') did.
const { decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');

// A guard against reading an unexpectedly large file into memory, not a limit of the service: the package is held, then held again as base64.
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 5 * 1024 * 1024;

const REDACTED = '<redacted>';
// The length from which a value is looked for as text. A value that is KNOWN not to be a secret and is shorter than this is not hidden from a message: it would be taken out of ordinary words
// ("1", "true"), and a message with every digit blanked explains nothing - by the package's own definition there is nothing in it to protect. A value whose type is NOT known is looked for as a
// secret from this length on (what a Secret-type variable holds is the location of a Key Vault secret - a subscription id, a resource group, a vault and a secret name - never a short string; and a text of
// plain words does not hold a string of six characters or more that it does not quote) and, below it, as a whole word. A SECRET is hidden whatever its length (secrecyOf), and so is every connection id
// (every id there is, is longer than this).
// See: https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets
const MIN_HIDDEN_LENGTH = 6;
// The most of one text the sanitizer reads - a message, a few lines of a log; pac's own stderr can be megabytes. A text longer than this is withheld whole, not cut: a value that
// straddled the cut would leave its first half in what is shown.
const MAX_SANITIZED_CHARS = 1024 * 1024;
// `environmentvariabledefinition.type` option 100000005, "Secret" - what pac and the SDK write as `TypeId` in a settings file for a variable that holds a secret.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/environmentvariabledefinition (the `type` choices)
const SECRET_TYPE_ID = 100000005;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}


// The problem with a settings object, naming the entry and the field and never the value: a file may hold a secret and this text is printed.
// Only the shape a deployment-settings file has is checked here (pac's: lists of entries with a name and a value); which keys it may carry, and
// whether each entry is one of the package's, is the SDK's check (and pac's), so a feature of the format that appears later is not refused by this copy.
function settingsProblem(settings) {
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return 'the file must hold one JSON object, { "EnvironmentVariables": [...], "ConnectionReferences": [...] }';
  if (settings.EnvironmentVariables === undefined && settings.ConnectionReferences === undefined) return 'the file has neither an "EnvironmentVariables" nor a "ConnectionReferences" list';
  const lists = [
    // [list, the key that names an entry, the key that fills it, whether what fills it is an identifier]
    ['EnvironmentVariables', 'SchemaName', 'Value', false],
    ['ConnectionReferences', 'LogicalName', 'ConnectionId', true],
  ];
  for (const [list, nameKey, valueKey, valueIsIdentifier] of lists) {
    const entries = settings[list];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) return `"${list}" must be a list`;
    for (let i = 0; i < entries.length; i += 1) {
      const at = `${list}[${i}]`;
      const entry = entries[i];
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return `${at} must be an object`;
      const name = entry[nameKey];
      if (typeof name !== 'string' || name === '') return `${at}.${nameKey} must be a non-empty string`;
      if (name.trim() !== name) return `${at}.${nameKey} must not begin or end with white space`;
      const value = entry[valueKey];
      if (typeof value !== 'string') return `${at}.${valueKey} must be a string \u2014 empty to leave the entry unset`;
      // A connection id is an identifier, and the SDK refuses white space around one. An environment variable's value is TEXT - a JSON document that ends in a
      // newline, a string with leading spaces, one made of white space alone - and the SDK sends it as it is (readOverrides in the vendored SDK bundle checks only that it is
      // a string), so it is passed through byte for byte: what the file holds is what the environment gets.
      if (valueIsIdentifier && value.trim() !== value) return `${at}.${valueKey} must not begin or end with white space`;
    }
  }
  return null;
}

// A parsed settings file, or a failure naming the problem. UTF-8, with the byte order mark Windows tools add taken off (JSON.parse refuses it).
function parseSettings(text, where) {
  let settings;
  try {
    settings = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    throw fail('SETTINGS_INVALID', `${where} is not valid JSON.`);
  }
  const problem = settingsProblem(settings);
  if (problem) throw fail('SETTINGS_INVALID', `${where} is not a deployment-settings file: ${problem}.`);
  return settings;
}

// The settings file as the run reads it, ONCE: the parsed object and the BYTES it was parsed from (`bytes`, what the `files` port read).
// Everything later - the SDK's import, the sanitizer, `applied`, and the copy pac is given - is bound to this one reading, never to the path,
// which a maker or a deployment may save again while the run waits for the platform. UTF-8 with each ill-formed run replaced, as
// Buffer#toString('utf8') read it (UTF8_MODES.REPLACE).
// The port answers the bytes, or `{ bytes, text }` where the host decoded them itself (a Node host: in one native call, a file of only
// ASCII outside the heap). The text is then the host's: this decoder builds it in JavaScript and needs about twice its size in heap while
// it does, so a settings file of a few MiB - JSON may be mostly white space - would otherwise abort a run in a heap the file fits.
function settingsOf(read, settingsPath) {
  const decoded = read !== null && typeof read === 'object' && Object.prototype.hasOwnProperty.call(read, 'text');
  const bytes = decoded ? read.bytes : read;
  const text = decoded ? read.text : decodeUtf8(bytes, UTF8_MODES.REPLACE);
  if (typeof text !== 'string') throw new TypeError('files.readSettingsBytes answered a decoded settings file whose text is not a string');
  return { settings: parseSettings(text, `--settings ${settingsPath}`), bytes };
}

/** The names of the entries a settings object FILLS in - a value or a connection id that is not empty - never what they are filled with. */
function filledNames(settings) {
  const names = (list, nameKey, valueKey) => (settings[list] || []).filter((entry) => entry[valueKey] !== '').map((entry) => entry[nameKey]);
  return {
    environmentVariables: names('EnvironmentVariables', 'SchemaName', 'Value'),
    connectionReferences: names('ConnectionReferences', 'LogicalName', 'ConnectionId'),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What may be printed
// ---------------------------------------------------------------------------------------------------------------------

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A variable's type as a number: the number itself, or its decimal text - the two forms the settings file's `TypeId` and a staged definition's `type` come in
// (readTypeId in the vendored SDK bundle) - else undefined.
function typeIdOf(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return undefined;
}

/**
 * What is KNOWN of whether a filled variable holds a secret - `'secret'`, `'plain'` or `'unknown'` - and so how a text that quotes its value is treated (sanitizer). The PACKAGE's own definition is the
 * evidence: the `type` it has in the StageSolution reply the SDK reads (`packageType`, recorded by recordStagedTypes). The file's `TypeId` is only informational: the SDK accepts it and ignores it
 * (VARIABLE_KEYS in the vendored SDK bundle), a file may leave it out, and nothing checks it, so a value that is a secret must not depend on it. The file can therefore only ADD secrecy - a `TypeId` of Secret
 * where the package says another type, or says nothing - and never take it away; evidence only ever raises it.
 *   'secret'   the package's definition says Secret, or the file's `TypeId` does.
 *   'plain'    the package's definition says another type, and the file does not say Secret.
 *   'unknown'  no definition was read for it: the pac fallback (pac reads the package itself and tells the plugin nothing of its types), a staging reply the plugin could not read, a name the package does
 *              not define (the SDK refuses such an entry before it sends anything), or a name the reply lists twice with types that differ and none Secret (recordStagedTypes). It is not known to be
 *              anything else, so it is not treated as a value to ignore: see sanitizer for what that costs and what it leaves.
 */
function secrecyOf(entry, packageType) {
  if (packageType === SECRET_TYPE_ID || typeIdOf(entry.TypeId) === SECRET_TYPE_ID) return 'secret';
  return packageType === undefined ? 'unknown' : 'plain';
}

// What the StageSolution reply says each environment variable of the package is, by lower-cased schema name - the reply the SDK stages the package with before an import that fills
// anything in (readStagedPackage in the vendored SDK bundle), recorded as it passes through solutionHttpClient. Its shape, as the SDK reads it (measured):
//   { "StageSolutionResults": { "StageSolutionStatus": "Passed", "SolutionComponentsDetails": [
//       { "ComponentTypeName": "EnvironmentVariableDefinition",
//         "Attributes": { "Count": 3, "Keys": ["schemaname", "type", "defaultvalue"], "Values": ["new_Secret", "100000005", ""] } }, ... ] } }
// Read leniently and never thrown from - what cannot be read is simply not recorded, and a variable with no recorded type is one the package's definition is not known for (secrecyOf) - and whatever the
// status: the types a failed staging still lists are as true as a passed one's. The SDK matches a settings entry to a definition by the lower-cased schema name too, so a name is recorded that way.
// A name the reply lists more than once is the one case where a reply contradicts itself. The SDK refuses such a reply (SOLUTION_STAGING_UNREADABLE, "listed twice") and pac imports instead, so this
// reader is the one whose record decides how pac's echo of a value is treated. Evidence only ever RAISES secrecy: Secret wins whatever else is said of the name, and when the types differ and none is
// Secret nothing is known of it - it is kept in the map with no type, which reads as 'unknown', and stays so if a later reply lists it again.
function recordStagedTypes(definitions, body) {
  let parsed;
  try {
    parsed = typeof body === 'string' ? JSON.parse(body) : body;
  } catch {
    return;
  }
  const details = parsed && parsed.StageSolutionResults && parsed.StageSolutionResults.SolutionComponentsDetails;
  if (!Array.isArray(details)) return;
  const listed = new Map(); // lower-cased name -> the type each listing of it gives, `undefined` for one that cannot be read
  for (const element of details) {
    if (!element || typeof element.ComponentTypeName !== 'string' || element.ComponentTypeName.toLowerCase() !== 'environmentvariabledefinition') continue;
    const attributes = element.Attributes;
    if (!attributes || !Array.isArray(attributes.Keys) || !Array.isArray(attributes.Values) || attributes.Keys.length !== attributes.Values.length) continue;
    const valueOf = (key) => {
      const at = attributes.Keys.findIndex((candidate) => typeof candidate === 'string' && candidate.toLowerCase() === key);
      return at === -1 ? undefined : attributes.Values[at];
    };
    const name = valueOf('schemaname');
    if (typeof name !== 'string' || name === '') continue;
    const key = name.toLowerCase();
    listed.set(key, [...(listed.get(key) || []), typeIdOf(valueOf('type'))]);
  }
  for (const [name, types] of listed) {
    const votes = definitions.has(name) ? [definitions.get(name), ...types] : types;
    const type = mergedType(votes);
    // One listing whose type cannot be read records nothing; a name listed more than once is always recorded, if only as "not known".
    if (votes.length > 1 || type !== undefined) definitions.set(name, type);
  }
}

// The one type the listings of a name add up to: Secret when any of them says so, the type they all give when they agree, else nothing (undefined).
function mergedType(types) {
  if (types.includes(SECRET_TYPE_ID)) return SECRET_TYPE_ID;
  return types.every((type) => type === types[0]) ? types[0] : undefined;
}

// ---- Decoded views of a text -----------------------------------------------------------------------------------------
// A message that quotes a value rarely quotes it as it is: an error that includes JSON.stringify(value) writes a quote as `\"` - or, as any JSON encoder may, `\u0022` -, an XML log
// writes it `&quot;`, a URL `%22`, and any of these can sit inside another. A finite list of the spellings a value can take is a list whose missing entry someone finds (`\u0022`, the standard
// JSON escape of a double quote, is easy to leave out), so the TEXT is decoded instead and looked at in each decoded form - JSON string escapes, XML character references,
// percent-encoding - and in every combination of them a few levels deep; a value found in any of those views is found.

// A JSON string's escapes (https://www.rfc-editor.org/rfc/rfc8259#section-7): `\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t` and `\uXXXX` in either hex case (Newtonsoft writes `\u003c`,
// System.Text.Json `\u003C`; a surrogate pair is two escapes, which joined are the character). `\'` and `\xHH` are not JSON but are how other serializers write a quote and a byte.
const JSON_ESCAPE = /\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(["'\\/bfnrt]))/g;
const JSON_SIMPLE_ESCAPES = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
function jsonUnescape(text) {
  return text.replace(JSON_ESCAPE, (whole, unicode, hex, simple) => (simple !== undefined ? JSON_SIMPLE_ESCAPES[simple] : String.fromCharCode(parseInt(unicode !== undefined ? unicode : hex, 16))));
}

const XML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// `&lt;`, `&amp;`, `&#39;` and `&#x27;`: what an XML attribute value holds in place of the characters it may not contain.
const decodeXml = (text) => text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));/gi, (whole, decimal, hex, name) => {
  if (name) return XML_ENTITIES[name.toLowerCase()];
  try {
    return String.fromCodePoint(decimal !== undefined ? Number(decimal) : parseInt(hex, 16));
  } catch {
    return whole; // not a character
  }
});

// `%XX` runs read as UTF-8 bytes. Leniently: a run that is not valid UTF-8 has its valid parts decoded all the same (the invalid bytes become U+FFFD), where decodeURIComponent throws for
// the whole run and would leave a `%22` standing beside a stray `%FF`. `plus` also reads `+` as a space, as a form encoding (application/x-www-form-urlencoded) writes one.
// The bytes of a run of hex pairs (each pair matched as two hex digits above), as Buffer.from(hex, 'hex') read them.
function hexBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function percentDecode(text, plus) {
  const source = plus ? text.replace(/\+/g, ' ') : text;
  return source.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => decodeUtf8(hexBytes(run.replace(/%/g, '')), UTF8_MODES.REPLACE));
}

const VIEW_DECODERS = [jsonUnescape, decodeXml, (text) => percentDecode(text, false), (text) => percentDecode(text, true)];
// Four decoders three levels deep are at most 1 + 4 + 16 + 64 views, so the closure always fits and none is dropped; a text that is only plain has one.
const MAX_VIEW_DEPTH = 3;
const MAX_VIEWS = 100;

/** `text` itself, then each distinct text the decoders make of it, and of what they made, up to MAX_VIEW_DEPTH levels. */
function decodedViews(text) {
  const views = [text];
  const seen = new Set(views);
  let frontier = [text];
  for (let level = 0; level < MAX_VIEW_DEPTH && frontier.length > 0 && views.length < MAX_VIEWS; level += 1) {
    const next = [];
    for (const view of frontier) {
      for (const decode of VIEW_DECODERS) {
        const decoded = decode(view);
        if (seen.has(decoded)) continue;
        seen.add(decoded);
        views.push(decoded);
        next.push(decoded);
      }
    }
    frontier = next;
  }
  return views;
}

const collapseWhite = (text) => text.replace(/\s+/g, ' ');

// The characters of a WORD: letters, digits, combining marks and connector punctuation (so `_` is part of one) - the Unicode general categories L, N, M and Pc, which is what `\w` and `\b` are for a
// pattern that knows more than ASCII. A mark counts so that `e` is not found in `\u00e9` written as `e` and a combining accent.
// See: https://www.unicode.org/reports/tr44/#General_Category_Values and https://tc39.es/ecma262/#sec-runtime-semantics-unicodematchproperty-p (the `\p{...}` escapes)
const WORD_CLASS = '\\p{L}\\p{N}\\p{M}\\p{Pc}';
const WORD_CHARACTER = new RegExp(`^[${WORD_CLASS}]$`, 'u');

// The pattern that finds `needle` - in the case the views are in - only where it is a whole word, in the sense a word boundary has: a side needs a non-word neighbour (or the end of the text) only
// where the needle's OWN edge character is a word character. So `x` is not in `new_Text` or `box` but is in `'x'` and in `a x b`, and `-x-` IS in `a-x-b`: its edges are not word characters, so the
// text around it cannot glue it to a word. `u` makes the pattern read code points, so a letter outside the Basic Multilingual Plane is one character and not two halves.
function wholeWordPattern(needle) {
  const edges = Array.from(needle);
  const before = WORD_CHARACTER.test(edges[0]) ? `(?<![${WORD_CLASS}])` : '';
  const after = WORD_CHARACTER.test(edges[edges.length - 1]) ? `(?![${WORD_CLASS}])` : '';
  return new RegExp(`${before}${escapeRegExp(needle)}${after}`, 'u');
}

// Whether a value is in any of `views`, as a substring (`substring`) or only as a whole word (`token`: see wholeWordPattern). Case does not matter - a service may normalise it (a GUID is quoted
// in lower case, an identifier in the case it is stored in), and a value is not less a secret for being written in another case: both look in the same lower-cased views - and, for a value that
// holds white space, runs of white space are made one on both sides (a service may join the lines of a value or collapse its spaces).
function quoter(views) {
  const lower = views.map((view) => view.toLowerCase());
  let collapsed = null;
  // `finder(needle)` makes the function that says whether a view holds `needle`.
  const search = (value, finder) => {
    const needle = value.toLowerCase();
    if (lower.some(finder(needle))) return true;
    if (!/\s/.test(value)) return false;
    if (collapsed === null) collapsed = lower.map(collapseWhite);
    return collapsed.some(finder(collapseWhite(needle)));
  };
  return {
    substring: (value) => search(value, (needle) => (view) => view.includes(needle)),
    token: (value) => search(value, (needle) => {
      const pattern = wholeWordPattern(needle);
      return (view) => view.includes(needle) && pattern.test(view);
    }),
  };
}

// The strings to look for, in three sets, by what is known of the variable (secrecyOf) and how long the value is:
//   secrets  looked for as a SUBSTRING of a text, in every decoded view; a text that holds one is withheld whole. A secret, at any length; a value whose type is not known, from MIN_HIDDEN_LENGTH on.
//   tokens   looked for as a WHOLE WORD, in the same views; a text that holds one is withheld whole. A value whose type is not known and is shorter than MIN_HIDDEN_LENGTH: a substring test would find "x"
//            in every message that has an x in it, and withhold the SDK's own account of which entry is wrong; the whole-word test finds it where it stands alone. (A secret that is not known to be one and
//            is that short is rare - a Key Vault reference, which a secret holds, is long - and this is what protects it.)
//   others   REPLACED by `<redacted>` where a text spells them: a connection id and a value that is known not to be a secret, from MIN_HIDDEN_LENGTH on; a shorter value of that kind is left to ordinary words.
// A value is looked for as it is and trimmed (a service may trim it); one of white space alone has nothing in it to repeat.
function filledValues(settings, definitions) {
  const secrets = new Set();
  const tokens = new Set();
  const others = new Set();
  const take = (value, secrecy) => {
    if (typeof value !== 'string' || value.trim() === '') return;
    const trimmed = value.trim();
    const long = trimmed.length >= MIN_HIDDEN_LENGTH;
    if (secrecy === 'unknown' && !long) {
      tokens.add(trimmed);
      return;
    }
    if (secrecy === 'plain' && !long) return;
    for (const form of new Set([value, trimmed])) (secrecy === 'plain' ? others : secrets).add(form);
  };
  for (const entry of (settings && settings.EnvironmentVariables) || []) {
    if (entry === null || typeof entry !== 'object') continue;
    const packageType = typeof entry.SchemaName === 'string' ? definitions.get(entry.SchemaName.toLowerCase()) : undefined;
    take(entry.Value, secrecyOf(entry, packageType));
  }
  for (const entry of (settings && settings.ConnectionReferences) || []) {
    if (entry !== null && typeof entry === 'object') take(entry.ConnectionId, 'plain');
  }
  return { secrets, tokens, others };
}

/**
 * A function that takes what the settings file holds out of a text before anything shows it. The file may hold a secret (an environment variable of a secret type carries its secret as
 * its value), and every text a run prints that another party wrote comes from the SDK, the platform, pac or a job's log, which can quote what they were given - in the shape they were given it or in
 * another (see "Decoded views"). So nothing they say is shown without this, and the WHOLE text is read: no part of it is taken to be trusted because of how it looks. A text that begins like
 * the SDK's own "HTTP 400 from <url>:" has said nothing about where it came from, so the one piece of text kept in front of a withheld one - the SDK's status line - is the caller's
 * `lead`, built from the SDK error's own fields (see sdkLead), and is used only when the text really begins with it. What is done depends on what is KNOWN of each variable (secrecyOf):
 *   - a text that quotes a SECRET value, in any decoded view and in any case, is not shown at all - what takes its place says it was withheld. Complete scrubbing of another party's text cannot be
 *     guaranteed, and what such a text is evidence of is that the service quotes its input, so the rest of it is not trusted either. The status and the code of a failure are separate
 *     fields and stay. The same for a variable whose type is NOT known (the pac fallback, a reply that could not be read, a name the package does not define) from MIN_HIDDEN_LENGTH characters on;
 *   - a value of that kind SHORTER than that is looked for as a whole word only (filledValues): "x" is withheld from `'x'` and from `a x b` and not from `new_Text`, so a one-letter value does
 *     not withhold every message with that letter in it, and a message that says which entry is wrong stays readable;
 *   - a connection id and a variable that is known not to be a secret are replaced by `<redacted>` where the text spells them as it is (in any case); one found only in a decoded view cannot be taken
 *     out of the text it was decoded from, so that text is withheld as well. (A value of that kind shorter than MIN_HIDDEN_LENGTH is left alone - see there.)
 * What this leaves, stated: a value shorter than MIN_HIDDEN_LENGTH whose type is not known is printed when a text quotes it glued to word characters (`ValuePIN42was`, `key_PIN42`) or inside an escape the decoders
 * do not read (`\042PIN42\042`, `%u0022PIN42%u0022`, `&#x22PIN42&#x22` with no `;`) - a Secret-type value is long, so this is a gap for a value that is not known to be a secret, not for one that is - and
 * a value that is known not to be a secret and is shorter than MIN_HIDDEN_LENGTH is printed wherever a text quotes it. What the whole-word rule costs: a value shorter than MIN_HIDDEN_LENGTH whose type is not
 * known that is itself a whole word of the SDK's own sentence about an entry (`none`, `is`, `the`) still withholds that sentence - it is a word as much as a value - while the status and the code stay.
 * Which variables are secrets is decided by `definitions`: a Map of lower-cased schema name to the type of the package's own definition, which the import fills in as the SDK reads it
 * (recordStagedTypes) - looked at on every call, so a text sanitized after the package was read is judged by it. `what` names the text in the sentence that takes its place.
 * A sanitizer is for text ANOTHER PARTY wrote. A sentence the plugin builds itself from parts that were already looked at (pac's label and exit status around its redacted text; the "got no answer"
 * sentence around the transport's cleaned words) or from the file's keys (the feature sentence that sends a file to pac) holds no value and is not given to it: looking at a plugin's own words
 * again would withhold "(exit 1)" for a value of `1`.
 */
function sanitizer(settings, definitions = new Map()) {
  return function sanitize(text, what = 'text', lead = '') {
    const whole = String(text == null ? '' : text);
    const { secrets, tokens, others } = filledValues(settings, definitions);
    if (secrets.size === 0 && tokens.size === 0 && others.size === 0) return whole;
    const kept = lead && whole.startsWith(lead) ? lead : '';
    const withheld = (why) => `${kept}<${what} withheld: ${why}>`;
    if (whole.length > MAX_SANITIZED_CHARS) return withheld('it is too long to check against the settings file');
    const quoted = quoter(decodedViews(whole));
    if ([...secrets].some(quoted.substring) || [...tokens].some(quoted.token)) return withheld('it repeated a value from the settings file');
    if (others.size === 0) return whole;
    // Longest first inside one alternation, so a value that contains another is taken out whole; and one pass, so what replaces a value is never searched again; in either case, as the
    // search above is. `split` leaves the text between the values: joined by the marker it is what is shown; joined by a NUL, which stands in for a removed value without being able to
    // complete another one, it is what is checked again in its decoded views - so the marker (a value may be a piece of the word "redacted") is never taken for a value that was left behind.
    const alternation = [...others].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
    const between = whole.split(new RegExp(alternation, 'i'));
    if ([...others].some(quoter(decodedViews(between.join('\u0000'))).substring)) return withheld('it repeated a value from the settings file');
    return between.join(REDACTED);
  };
}

// ConnectionError's own words for an answer that is not a success, and for a request that got none (as the vendored SDK bundle words them):
//   HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/ImportSolution: <what the service said>
//   Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/ImportSolution: <what the transport said>
// What comes before the colon is made of the request the SDK sent - the status and the URL, which are fields of the error - so it holds nothing from the file; what follows is another
// party's text. The lead is REBUILT from the error's own `statusCode` and `url` and kept only when the message really begins with it; it is never read out of the message's text,
// so no text - a job log's, pac's, a warning, or the rest of the message itself - can declare a piece of itself to be the SDK's.
// From SDK commit 49ea472bb2626ceda10de0094d0ad38d578b72b0 on, the SDK writes the url without its query (everything from the first `?` up to a `#`), while `url` stays whole:
//   url      https://contoso.crm.dynamics.com/api/data/v9.0/ImportSolution?tag=1
//   message  HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/ImportSolution: <what the service said>
// So that spelling is rebuilt from `url` too, with the SDK's own expression, and is the lead only when the url has a query to leave out and the message begins with it, `: ` included. The
// whole url is tried first. The lead returned is the one the message holds, since the sanitizer keeps it only when the text begins with it. A message that is the SDK's bare sentence for a
// hidden transport reason (`Transport failure reaching <url>.`) has no lead: nothing follows it. Computed here rather than taken from engine/support/url-query.js, so reading a lead loads no
// module the import did not already load.
function sdkLead(error) {
  if (!(error instanceof Error) || typeof error.url !== 'string' || !Number.isInteger(error.statusCode) || typeof error.message !== 'string') return '';
  const leadOf = (url) => (error.statusCode > 0 ? `HTTP ${error.statusCode} from ${url}: ` : `Transport failure reaching ${url}: `);
  const lead = leadOf(error.url);
  if (error.message.startsWith(lead)) return lead;
  const shown = error.url.replace(/^([^?#]*)\?[^#]*/, '$1');
  return shown !== error.url && error.message.startsWith(leadOf(shown)) ? leadOf(shown) : '';
}

const outExists = (outPath, leftoverNote) => fail('OUT_EXISTS', `--out: ${outPath} already exists. Choose another file, or pass --force to replace it (a replaced file loses every value already filled in).${leftoverNote ? ` ${leftoverNote}` : ''}`);

module.exports = {
  MAX_PACKAGE_BYTES,
  MAX_SETTINGS_BYTES,
  MAX_SANITIZED_CHARS,
  MIN_HIDDEN_LENGTH,
  SECRET_TYPE_ID,
  REDACTED,
  fail,
  settingsProblem,
  parseSettings,
  settingsOf,
  filledNames,
  secrecyOf,
  recordStagedTypes,
  decodedViews,
  decodeXml,
  sanitizer,
  sdkLead,
  outExists,
};