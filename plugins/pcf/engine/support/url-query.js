'use strict';
// The query string of a URL in the text of a diagnostic: taken out of a URL the tool holds before it quotes it (urlWithoutQuery, requestErrorText), and - a
// backstop - out of a text the tool did not compose (withoutQueryStrings). Pure: no Node built-in. engine/contract/token-shapes.js re-exports it for the output
// rule and its sinks; engine/support/err-msg.js reads an error's text through it. And the value of a credential NAMED in such a text (namedValueSpans), which that rule reads.

/**
 * `url` without its query string - from `?` up to a fragment, which stays when it names a place (`#permissions`) and goes when it carries parameters (`#access_token=...`). For a URL the tool HOLDS and
 * is about to quote in a diagnostic: the query (a SAS signature, a token, a filter naming a record) says nothing more about why the request failed. The very string
 * when it has no query, and anything that is not a text as it is.
 *   https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name#x   -> https://contoso.crm.dynamics.com/api/data/v9.2/appmodules#x
 * @template T
 * @param {T} url
 * @returns {T}
 */
function urlWithoutQuery(url) {
  if (typeof url !== 'string') return url;
  const hash = url.indexOf('#');
  const query = url.indexOf('?');
  const pathEnd = query === -1 || (hash !== -1 && hash < query) ? hash : query;
  if (pathEnd === -1) return url;
  const fragment = hash === -1 ? '' : url.slice(hash);
  const kept = fragment.includes('=') ? '' : fragment;
  const result = url.slice(0, pathEnd) + kept;
  return result === url ? url : result;
}

// ---- The query of a URL in a text the tool did not compose ---------------------------------------------------------------------------------------------------
// A BACKSTOP: where the tool composes a diagnostic from a URL it holds, it takes the query out first (urlWithoutQuery). A text it did not compose - the vendored
// SDK's `HTTP 404 from <url>: <what the service said>`, `Transport failure reaching <url>: <why>` - quotes the URL as it was SENT, an OData query's white space
// and quotes with it, and is read here, once, left to right:
//   HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=name&$filter=appmoduleid eq 2222: not a member
//                                                                          +-------- the query ------------------+
// The path runs to white space, a double quote, an angle bracket, a backtick, a backslash, `?` or `#` (a single quote is the path's: an OData key is quoted in
// it, `EntityDefinitions(LogicalName='account')`). The query runs from `?` to the first of: white space, a double quote, an angle bracket, a backtick, a
// backslash, a `#` (the fragment stays), or a single quote that does not open a literal. Inside the value of `$filter` an OData literal is read whole
// (`'a: b'`, with `''` for a quote - https://docs.oasis-open.org/odata/odata/v4.01/odata-v4.01-part2-url-conventions.html#sec_URLComponents), and white space is
// read as the filter's when an operator is next to it (`name eq 'x' and statecode eq 0`). The punctuation a sentence puts after a URL - `.,;:!?`, and a `)` or
// `]` the query did not open - is the sentence's and stays. Every character is visited a bounded number of times, so the time grows with the text.
const FILTER_OPS = new Set(['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'has', 'in']);
const FILTER_JOINS = new Set(['and', 'or', 'not']);
const SCHEME = /\bhttps?:\/\//gi;
// A request can also be repeated WITHOUT its host - a gateway's page, a service's own words - in any spelling of its path:
//   The requested URL /api/data/v9.2/savedqueries?$select=savedqueryid&$filter=name%20eq%20%27Open%20Projects%27 was blocked
//   Bad request: "savedqueries?$filter=returnedtypecode eq 'contoso_project' and name eq 'Open Projects'&$top=2"
// Nothing marks where such an address begins, so only its `?` is looked for, and it opens a query in two cases only: an OData system query option or a FetchXML query follows it
// (https://docs.oasis-open.org/odata/odata/v4.01/odata-v4.01-part2-url-conventions.html#sec_SystemQueryOptions), which no prose holds, or the path of the
// Web API stands before it (`/api/data/v9.2/contoso_projects?fetchXml=...`). Any other `?` is a sentence's.
const OPTION = String.raw`(?:\$|%24)(?:select|filter|expand|orderby|top|skip|count|search|format|compute|index|schemaversion|skiptoken|deltatoken|apply)=`;
// `fetchXml=` and the first bracket of its XML, as it is or encoded: no prose holds this either.
const FETCH = '(?:fetchxml=(?:<|%3C))';
const HOSTLESS = new RegExp(String.raw`\?(?:${OPTION}|${FETCH}|[^\s"'<>\x60\\?#=&]{1,64}=)`, 'gi');
const OPTION_FIRST = new RegExp(`^\\?(?:${OPTION}|${FETCH})`, 'i');
const API_PATH = /\/api\/data\/v[0-9.]+\/[^\s"<>\x60\\?#]*$/i;
// The look back from a `?` for the Web API's path goes no further than this, so the time grows with the text.
const PATH_REACH = 512;
// A stop of the tool's own can name the read a maker repeats by hand (`GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes?$select=LogicalName,RequiredLevel`):
// a query made of nothing but options that name columns or count rows holds no value of a maker's, so it stays there. In a service's own words it goes as any other.
const NAMES_ONLY = /^\?(?:(?:\$|%24)(?:select|orderby|top|count)=[A-Za-z0-9_,. -]*(?:&|$))+$/i;
// White space is Unicode's (what `\s` matches in a regular expression, and the next-line control U+0085): a no-break space after `?v=1` ends the URL as a space does, so the next word stays.
// https://tc39.es/ecma262/#sec-white-space and #sec-line-terminators
const isWhite = (unit) => (unit === 0x20 || (unit >= 0x09 && unit <= 0x0d) || unit === 0x85 || unit === 0xa0 || unit === 0x1680 || (unit >= 0x2000 && unit <= 0x200a)
  || unit === 0x2028 || unit === 0x2029 || unit === 0x202f || unit === 0x205f || unit === 0x3000 || unit === 0xfeff);
// What ends a URL's path: white space, `"`, `<`, `>`, `` ` ``, `\`, and the start of its query or fragment.
const endsPath = (unit) => isWhite(unit) || unit === 0x22 || unit === 0x3c || unit === 0x3e || unit === 0x60 || unit === 0x5c || unit === 0x3f || unit === 0x23 || unit < 0x20;
// What ends a query wherever it is: white space, `"`, `<`, `>`, `` ` ``, `\`, `#`, a control character.
const endsQuery = (unit) => isWhite(unit) || unit === 0x22 || unit === 0x3c || unit === 0x3e || unit === 0x60 || unit === 0x5c || unit === 0x23 || unit < 0x20;
const isSentencePunctuation = (unit) => unit === 0x2e || unit === 0x2c || unit === 0x3b || unit === 0x3a || unit === 0x21 || unit === 0x3f;
const isLetter = (unit) => (unit >= 0x61 && unit <= 0x7a) || (unit >= 0x41 && unit <= 0x5a);
const isNameUnit = (unit) => isLetter(unit) || (unit >= 0x30 && unit <= 0x39) || unit === 0x5f || unit === 0x2e || unit === 0x2f;

// The lowercase letters of the word that begins at `at`, or '' (at most `cap` letters are read: an operator is short).
function wordAt(text, at, cap = 4) {
  let end = at;
  while (end < text.length && end - at <= cap && isLetter(text.charCodeAt(end))) end += 1;
  return end - at > cap ? '' : text.slice(at, end).toLowerCase();
}

// The lowercase letters of the word that ends at `end` (exclusive), or '' (at most four letters back).
function wordBefore(text, end) {
  let at = end;
  while (at > 0 && end - at <= 4 && isLetter(text.charCodeAt(at - 1))) at -= 1;
  if (end - at > 4 || (at > 0 && isNameUnit(text.charCodeAt(at - 1)))) return '';
  return text.slice(at, end).toLowerCase();
}

// Whether the white space at `at` inside a `$filter` value belongs to the filter: the word before it is an operator or a join (`eq`, `and`), or the word after
// it is an operator, or a join followed by a name and an operator (`and statecode eq 0`) or by a function's call (`and contains(name,'x')`, `or not ...`).
// Returns where the filter goes on, or -1.
function filterGoesOn(text, at) {
  let next = at;
  while (next < text.length && (text.charCodeAt(next) === 0x20 || text.charCodeAt(next) === 0x09)) next += 1;
  if (next >= text.length || isWhite(text.charCodeAt(next))) return -1;
  const before = wordBefore(text, at);
  if (FILTER_OPS.has(before) || FILTER_JOINS.has(before)) return next;
  const after = wordAt(text, next);
  const afterEnd = next + after.length;
  const spaced = (pos) => pos < text.length && (text.charCodeAt(pos) === 0x20 || text.charCodeAt(pos) === 0x09);
  if (FILTER_OPS.has(after) && spaced(afterEnd)) return next;
  if ((after === 'and' || after === 'or') && spaced(afterEnd)) {
    let name = afterEnd;
    while (spaced(name)) name += 1;
    if (text.charCodeAt(name) === 0x28 || wordAt(text, name) === 'not') return next;
    let nameEnd = name;
    while (nameEnd < text.length && nameEnd - name < 256 && isNameUnit(text.charCodeAt(nameEnd))) nameEnd += 1;
    if (nameEnd > name && text.charCodeAt(nameEnd) === 0x28) return next;
    if (nameEnd === name || !spaced(nameEnd)) return -1;
    let op = nameEnd;
    while (spaced(op)) op += 1;
    const word = wordAt(text, op);
    if (FILTER_OPS.has(word) && spaced(op + word.length)) return next;
  }
  return -1;
}

// Whether the `'` at `at` opens an OData literal: it follows white space, `(`, `=`, `,` or their percent-encodings.
function opensLiteral(text, at) {
  const before = at > 0 ? text.charCodeAt(at - 1) : -1;
  if (before === 0x20 || before === 0x09 || before === 0x28 || before === 0x3d || before === 0x2c) return true;
  const encoded = at >= 3 ? text.slice(at - 3, at).toUpperCase() : '';
  return encoded === '%20' || encoded === '%28' || encoded === '%2C' || encoded === '%3D';
}

// The end of the span [from, end) without the punctuation a sentence puts after a URL - `.,;:!?` - and without a `)` or `]` the span did not open:
//   (see https://x/p?a=1)   the `)` is the sentence's        https://x/p?f=fn(a)   the `)` is the query's
function trimTail(text, from, end) {
  let opened = 0;
  let closed = 0;
  let squareOpened = 0;
  let squareClosed = 0;
  for (let i = from; i < end; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit === 0x28) opened += 1;
    else if (unit === 0x29) closed += 1;
    else if (unit === 0x5b) squareOpened += 1;
    else if (unit === 0x5d) squareClosed += 1;
  }
  while (end > from) {
    const unit = text.charCodeAt(end - 1);
    if (isSentencePunctuation(unit)) end -= 1;
    else if (unit === 0x29 && closed > opened) { end -= 1; closed -= 1; } else if (unit === 0x5d && squareClosed > squareOpened) { end -= 1; squareClosed -= 1; } else break;
  }
  return end;
}

// The end of the fragment that begins with the `#` at `at`: up to what ends a query (white space, a quote, a bracket of markup, another `#`), without a
// sentence's punctuation after it.
function fragmentEndAt(text, at) {
  let end = at + 1;
  while (end < text.length && !endsQuery(text.charCodeAt(end))) end += 1;
  return trimTail(text, at + 1, end);
}

// Whether the fragment [at, end) carries parameters, `#access_token=...&state=...` (https://www.rfc-editor.org/rfc/rfc6749#section-4.2.2): a `=` in it. A fragment
// that names a place on a page (`#permissions`, `#sec_URLComponents`) has none.
function isParameterFragment(text, at, end) {
  return text.slice(at + 1, end).includes('=');
}

// White space stands inside other options too: `$orderby=name desc&$filter=name eq 'x'`, `$select=name, city&$top=2`, `$expand=owner($filter=name eq 'x')`. There it is the
// query's when another system query option follows on the line, `&$filter=` - no prose holds one - with no `?`, quote or bracket of markup before it.
const NEXT_OPTION = new RegExp(String.raw`[\n\r"<>\x60\\?]|&(?:amp;)?${OPTION}`, 'gi');
// An option of a `$expand`, which its brackets hold: `($filter=...;$orderby=...)`.
const NESTED = /[(;](?:\$|%24)([a-z]{1,16})$/i;

const FETCH_REACH = 65536;

// The reader of one text: answers where the query that begins with the `?` at `query` ends (see above), a sentence's punctuation after it included.
function queryEndOf(text) {
  const n = text.length;
  // Where a literal's search last failed, and the end of that line: a later `'` before it fails too, without a second search (the scan stays linear).
  let failedFrom = -1;
  let failedLineEnd = -1;
  const closeOf = (open) => {
    if (open > failedFrom && open < failedLineEnd) return -1;
    for (let at = open + 1; at < n; at += 1) {
      const unit = text.charCodeAt(at);
      if (unit === 0x0a || unit === 0x0d) {
        failedFrom = open;
        failedLineEnd = at;
        return -1;
      }
      if (unit === 0x27) {
        if (text.charCodeAt(at + 1) === 0x27) at += 1;
        else return at;
      }
    }
    failedFrom = open;
    failedLineEnd = n;
    return -1;
  };
  // The `&` of the next option after `at`, or -1. What one search found answers every place it passed (the scan stays linear).
  let searched = [-1, -1, -1];
  const optionAfter = (at) => {
    if (at < searched[0] || at >= searched[1]) {
      NEXT_OPTION.lastIndex = at;
      const found = NEXT_OPTION.exec(text);
      searched = [at, found === null ? n : found.index, found !== null && found[0][0] === '&' ? found.index : -1];
    }
    return searched[2];
  };
  return (query) => {
    let end = query + 1;
    let param = end;
    let inFilter = false;
    let inOrder = false;
    let named = false;
    let depth = 0;
    let inXml = false;
    while (end < n) {
      const unit = text.charCodeAt(end);
      if (unit === 0x26) {
        param = end + 1;
        inFilter = false;
        inOrder = false;
        named = false;
        depth = 0;
        inXml = false;
        end += 1;
        continue;
      }
      if (unit === 0x3d && !named) {
        named = true;
        const name = text.slice(param, end).toLowerCase().replace(/^amp;/, ''); // `&amp;$filter=`: the address as a page of HTML spells it
        inFilter = name === '$filter' || name === '%24filter' || name === 'filter';
        inOrder = name === '$orderby' || name === '%24orderby';
        inXml = name === 'fetchxml';
        end += 1;
        continue;
      }
      if (unit === 0x3d) {
        const nested = NESTED.exec(text.slice(Math.max(param, end - 24), end));
        if (nested !== null) { inFilter = nested[1].toLowerCase() === 'filter'; inOrder = nested[1].toLowerCase() === 'orderby'; }
      }
      if (unit === 0x28) depth += 1;
      if (unit === 0x29) depth -= 1;
      if (unit === 0x27) {
        if (!inFilter || !opensLiteral(text, end)) break;
        const close = closeOf(end);
        if (close === -1) break;
        end = close + 1;
        continue;
      }
      if (unit === 0x20 || unit === 0x09) {
        // `contains(name, 'x')`: the blank after a comma inside a call is the call's.
        let next = inFilter ? (depth > 0 && text.charCodeAt(end - 1) === 0x2c ? end + 1 : filterGoesOn(text, end)) : -1;
        if (inOrder && /^(?:asc|desc)$/.test(wordAt(text, end + 1))) next = end + 1;
        if (next === -1) next = optionAfter(end);
        if (next === -1) break;
        end = next;
        continue;
      }
      // `fetchXml=<fetch>...</fetch>`, decoded: the value of a condition stands in an attribute of it, so it goes to its last tag, or to the end of the line.
      if (unit === 0x3c && inXml) {
        const [xml] = /^[^\n\r]*?(?:<\\?\/fetch>|(?=[\n\r])|$)/i.exec(text.slice(end, end + FETCH_REACH)) || ['<'];
        end += Math.max(xml.length, 1);
        inXml = false;
        continue;
      }
      if (endsQuery(unit)) break;
      end += 1;
    }
    return end;
  };
}

// The queries of the requests `text` repeats without a host (HOSTLESS). The URLs in it have lost theirs already.
function withoutHostlessQueries(text, serviceWords) {
  if (!text.includes('?')) return text;
  const queryEnd = queryEndOf(text);
  let out = '';
  let kept = 0;
  HOSTLESS.lastIndex = 0;
  for (let match = HOSTLESS.exec(text); match !== null; match = HOSTLESS.exec(text)) {
    const query = match.index;
    HOSTLESS.lastIndex = query + 1;
    if (!OPTION_FIRST.test(match[0]) && !API_PATH.test(text.slice(Math.max(kept, query - PATH_REACH), query))) continue;
    const end = trimTail(text, query + 1, queryEnd(query));
    if (!serviceWords && NAMES_ONLY.test(text.slice(query, end))) { HOSTLESS.lastIndex = Math.max(end, query + 1); continue; }
    out += text.slice(kept, query);
    kept = end;
    HOSTLESS.lastIndex = Math.max(end, query + 1);
  }
  return kept === 0 ? text : out + text.slice(kept);
}

/**
 * `text` with the query string of every http(s) URL in it taken out, and of a Dataverse request repeated without its host - the fragment and everything after the URL kept:
 * the backstop for the text of an ERROR the tool did not compose (see above). The very string when nothing in it has a query, and anything that is not a text as it is.
 *   HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name: not found   -> HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules: not found
 * @template T
 * @param {T} text
 * @param {boolean} [serviceWords] whether `text` is what a service answered and nothing the tool composed (NAMES_ONLY)
 * @returns {T}
 */
function withoutQueryStrings(text, serviceWords = false) {
  if (typeof text !== 'string') return text;
  return withoutHostlessQueries(text.includes('://') ? withoutUrlQueries(text) : text, serviceWords);
}

// The queries of the http(s) URLs in `text`.
function withoutUrlQueries(text) {
  const n = text.length;
  const queryEnd = queryEndOf(text);
  let out = '';
  let kept = 0;
  SCHEME.lastIndex = 0;
  for (let match = SCHEME.exec(text); match !== null; match = SCHEME.exec(text)) {
    let at = match.index + match[0].length;
    while (at < n && !endsPath(text.charCodeAt(at))) at += 1;
    if (at < n && text.charCodeAt(at) === 0x23) {
      // No query, but a fragment: one that carries parameters (`#access_token=...`, an implicit-grant redirect) goes; a plain one (`#permissions`) stays.
      const fragmentEnd = fragmentEndAt(text, at);
      SCHEME.lastIndex = Math.max(fragmentEnd, at + 1);
      if (!isParameterFragment(text, at, fragmentEnd)) continue;
      out += text.slice(kept, at);
      kept = fragmentEnd;
      continue;
    }
    if (at >= n || text.charCodeAt(at) !== 0x3f) {
      SCHEME.lastIndex = Math.max(at, match.index + match[0].length);
      continue;
    }
    const query = at;
    let end = queryEnd(query);
    if (end < n && text.charCodeAt(end) === 0x23) {
      // A fragment follows the query: the query goes whole, and the fragment with it when it carries parameters.
      const fragmentEnd = fragmentEndAt(text, end);
      const dropped = isParameterFragment(text, end, fragmentEnd) ? fragmentEnd : end;
      SCHEME.lastIndex = Math.max(fragmentEnd, query + 1);
      out += text.slice(kept, query);
      kept = dropped;
      continue;
    }
    end = trimTail(text, query + 1, end);
    SCHEME.lastIndex = Math.max(end, query + 1);
    if (end <= query + 1) continue;
    out += text.slice(kept, query);
    kept = end;
  }
  return kept === 0 ? text : out + text.slice(kept);
}

/**
 * The message of an error as a diagnostic quotes it, with the query of a request URL taken out. The SDK's ConnectionError composes its message from the request it
 * sent - its own `statusCode` and `url`, then the service's words:
 *   HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$filter=name eq 'a: b': Not found
 *   Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/$batch?x=1: read ECONNRESET
 * so its lead is REBUILT from those fields with the URL's query removed (urlWithoutQuery) when the message really begins with it - never found by reading the
 * sentence, where `: ` inside a filter is not the end of the URL - and the service's words after it are read apart, by the backstop (withoutQueryStrings). Any other
 * message is read whole by the backstop. A thrown string is read the same way; anything else is `String(error)`.
 * @param {unknown} error
 * @returns {string}
 */
function requestErrorText(error) {
  if (typeof error === 'string') return withoutQueryStrings(error);
  if (!error || !error.message) return String(error);
  const message = String(error.message);
  if (typeof error.url === 'string' && Number.isInteger(error.statusCode)) {
    const lead = (url) => (error.statusCode > 0 ? `HTTP ${error.statusCode} from ${url}` : `Transport failure reaching ${url}`);
    const sent = lead(error.url);
    if (message.startsWith(sent)) {
      const rest = message.slice(sent.length);
      const after = withoutQueryStrings(rest, true);
      const shown = lead(urlWithoutQuery(error.url));
      return shown === sent && after === rest ? message : shown + after;
    }
  }
  return withoutQueryStrings(message);
}

// ---- A value assigned to a credential's name in a service's words --------------------------------------------------------------------------------------------
// An error of a service, of pac or of a proxy can repeat what it was sent: `The service refused client_secret=hunter2 for this app`. There the NAME says that the value is a
// credential, whatever it looks like. Only for text that quotes another program (token-shapes.js, the forms `words` and `log`), never for the data a maker asked for.
//   client_secret=hunter2    client_assertion: abc123    refresh_token = Sample9    {'client_secret':'abc123'}    \"accessToken\":\"abc123\"    --client-secret abc123
// What stands after the name is left when it is no value (isNoValue): nothing was there, prose, code or a placeholder. After `=` with no space, and between quotes, a word is a
// value too (`client_secret=hunter`); after `:`, a spaced `=` or a flag it is prose as often (`client_secret: malformed`, `access_token = userToken`), so there a value holds a digit or a sign.
// COST: each name is found once, a value is read once, and what follows one of its signs for at most a name's length; a quoted one is looked for no further than QUOTED_REACH, the end of a bracket no further than BRACKET_REACH.
const OAUTH_NAMES = ['client secret', 'client assertion', 'access token', 'refresh token', 'id token'].flatMap((name) => ['_', '-', ''].map((joint) => name.replace(' ', joint))).concat('_authtoken');
const anyCase = (word) => word.replace(/[a-z]/g, (c) => `[${c.toUpperCase()}${c}]`);
// A terminal's escape sequence (`\x1b[1m`), its ESC as it is or serialised. A name - or a token, token-shapes.js - may begin right after one, after a JSON escape's letter (`\n`) or after an escape in digits
// (`\u0022`), though the last character of each is a letter or a digit.
const TERMINAL_CODE = String.raw`(?:\x1b|\\u001[bB]|\\x1[bB])\[[0-9;]{0,16}[A-Za-z]`;
const AFTER_ESCAPE = String.raw`(?<=\\[nrtbf])|(?<=\\u00[0-9A-Fa-f]{2})|(?<=${TERMINAL_CODE})`;
const NAME_START = `(?:(?<![A-Za-z0-9])|${AFTER_ESCAPE})`;
// A password's or an API key's name is also the name of a column, a field or a setting a maker talks about (`password: required`), so after one of these only a drawn value is masked (drawn).
const PLAIN_NAMES = ['password', 'passwd', 'pwd', 'api-key', 'api_key', 'apikey', 'subscription-key'];
const NAME = new RegExp(`${NAME_START}(?:${OAUTH_NAMES.map(anyCase).join('|')}|(?<plain>${PLAIN_NAMES.map(anyCase).join('|')}))`, 'g');
const CODES = new RegExp(String.raw`(?:\\{0,1023}${TERMINAL_CODE})+`, 'y');
const QUOTED_REACH = 16384;
const isBlank = (c) => c === ' ' || c === '\t' || c === '\u00a0';

// Where the terminal's escape sequences that begin at `at` end: a name, its sign and its value can each have a colour of their own.
function pastCodes(text, at) {
  if (text[at] !== '\x1b' && text[at] !== '\\') return at;
  CODES.lastIndex = at;
  return CODES.test(text) ? CODES.lastIndex : at;
}

// The quote at `at` - `"`, `'` or a backtick, after any backslashes (`\"`: serialised text), or `\u0022` - as [where it ends, its backslashes, its character], or null.
function quoteAt(text, at) {
  let i = at;
  while (text[i] === '\\') i += 1;
  if (text[i] === '"' || text[i] === "'" || text[i] === '`') return [i + 1, i - at, text[i]];
  const spelled = i > at ? text.slice(i, i + 5).toLowerCase() : '';
  return spelled === 'u0022' || spelled === 'u0027' ? [i + 5, i - at, spelled] : null;
}

// Whether what stands at `at`, after a `"`, is what JSON puts after the end of a string: a value between single quotes never reaches across one (`{"a":"'id_token':'","b":"it's"}`).
function endsString(text, at) {
  while (isBlank(text[at])) at += 1;
  return at >= text.length || ',:}]\n\r'.includes(text[at]);
}

// Where the value between `quote` (quoteAt) and the next quote of the same spelling ends, or -1. One with fewer backslashes ends the string around it; an even number of escapes
// before one of the same spelling is backslashes of the value (`\\"` between plain quotes), an odd number makes it the value's own (`\"`).
function quotedEnd(text, [from, slashes, character], reach) {
  const limit = Math.min(text.length, from + reach);
  for (let i = from; i < limit;) {
    const c = text[i];
    if (c === '\n' || c === '\r') return -1;
    if (c !== '\\' && c !== '"' && c !== "'" && c !== '`') { i += 1; continue; }
    const found = quoteAt(text, i);
    if (found === null) { while (text[i] === '\\') i += 1; continue; }
    const [end, run, other] = found;
    if (other === character) {
      if (run < slashes) return -1;
      if ((run - slashes) % (2 * (slashes + 1)) === 0) return end - character.length - slashes;
    } else if (other === '"' && (run < slashes || endsString(text, end))) return -1;
    i = end;
  }
  return -1;
}

const ENDS_VALUE = new Set([' ', '\t', '\n', '\r', '\v', '\f', '"', "'", '`', '<', '>', '\\', '\x1b', '\u00a0', '\u2026']);
const SEPARATES = new Set([',', ';', '&', ')', '}', ']', '|']);
// Where an unquoted value that begins at `from` ends: at white space, a quote, an angle bracket or a backslash; or at a sign that separates (`,` `;` `&` `)`...) when what follows it ends
// the value or is the next pair (`client_secret=abc,client_id=7; retry`) - `ab;c1` is one value. The punctuation of the sentence after it is not its own.
function plainEnd(text, from, reach = Infinity) {
  let end = from;
  while (end < text.length && end < from + reach && !ENDS_VALUE.has(text[end])) {
    if (SEPARATES.has(text[end])) {
      let i = end + 1;
      while (i < text.length && i < from + reach && SEPARATES.has(text[i])) i += 1;
      const word = i;
      while (i < word + 64 && /[\w.$-]/.test(text[i] || '')) i += 1;
      if (word >= text.length || ENDS_VALUE.has(text[word]) || (i > word && /[=:]/.test(text[i] || ''))) break;
      end = word;
      continue;
    }
    end += 1;
  }
  while (end > from && '.,;:)]}'.includes(text[end - 1])) end -= 1;
  return end;
}

// Words that say what is wrong with a credential, or what it is, and are none.
const SAYS_NOTHING = new Set(('undefined null none nil nan true false empty blank missing required optional unset absent present invalid expired revoked rejected denied unknown unavailable unauthorized '
  + 'forbidden omitted redacted masked hidden withheld removed provided supplied specified set valid expected malformed string str text object boolean number type value secret token password credential '
  + 'key parameter param field name is was are be been must should may can cannot could would has had have not no and or nor for the a an in on of to from with without at by as if when where that this it '
  + 'use using see failed error').split(' '));
// A placeholder is one only WHOLE: signs alone (`***`), a variable, a name in capitals (`YOUR_SECRET`: words joined by `_`, or the words of one) - `XKJHGQWERTYUIOP` is a value - or what stands
// between two brackets (pastBrackets): `<your secret1>` is one, `<MySecret99`, `*MySecret99` and `[MySecret99` are values.
const PLACEHOLDER = /^(?:[^A-Za-z0-9]*|[xX]+|\$[A-Za-z_][\w:.]*|%[A-Za-z_]\w*%|%[a-z]|![A-Za-z_]\w*!|:[A-Za-z_]\w*|[A-Z]+(?:_+[A-Z]+)+|(?:(?:YOUR|MY|THE|APP|CLIENT|ACCESS|REFRESH|ID|SECRET|TOKEN|KEY|PASSWORD|VALUE|HERE|INSERT|ENTER|CHANGE|REPLACE|ME|WITH|EXAMPLE|SAMPLE|PLACEHOLDER)[_-]?)+|your(?:[-_ ][A-Za-z]+)+)$/;
const CODE = /^[A-Za-z_$][A-Za-z_$]*(?:\??\.[A-Za-z_$]+)+$/;
// A call or an index: code when its bracket is closed, or is the last sign of the line or of the text. `MySecret(99` is a value.
const CALL = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*[([]/;
const CLOSES = { '<': '>', '[': ']', '(': ')', '{': '}' };
const BRACKET_REACH = 512;

// Where the bracket at `at` is closed again before `limit` and on its line, or -1.
function bracketEnd(text, at, limit) {
  const [open, close] = [text[at], CLOSES[text[at]]];
  let depth = 0;
  for (let i = at; i < limit && i < at + BRACKET_REACH; i += 1) {
    const c = text[i];
    if (c === '\n' || c === '\r' || (c === '<' && open === '<' && i > at)) return -1;
    if (c === open) depth += 1;
    else if (c === close) { depth -= 1; if (depth === 0) return i + 1; }
  }
  return -1;
}

// Where the value at `from` begins once a placeholder in brackets is left out, or -1 when that is all of it: `<secret>`, `[redacted]`, `${VAR}`, `%(name)s`. With no quotes a word right after one is
// a value (`<b>hunter2</b>`); between quotes (`to` is where they end) the brackets are all that stands there, or part of the value.
function pastBrackets(text, from, to) {
  const lead = text[from] === '$' || text[from] === '%' || text[from] === '#' ? 1 : 0;
  if (CLOSES[text[from + lead]] === undefined) return from;
  const end = bracketEnd(text, from + lead, to < 0 ? text.length : to);
  if (end < 0) return from;
  if (to >= 0 && lead === 0 && valueInAngles(text.slice(from, end))) return from;
  if (to >= 0) return lead || end === to ? -1 : from;
  return lead || !/\w/.test(text[end] || '') ? -1 : end;
}

// ONE WORD IN ANGLE BRACKETS after a credential's name is a placeholder (`<your-secret>`, `<clientSecret2>`, `<YOUR_PASSWORD>`) or a real value somebody put in them
// (`<S3cret9xQ>`). It is a value only when it can be no name. A name is made of words, also one with digits and capitals in it (`<Office365Admin>`, `<OAuth2AppId>`,
// `<Level3Tier2Admin>`); a generated value changes between small letters, capitals and digits all the time. So a value has 8 characters or more, both cases, two runs of digits or
// more, one of them before a small letter, pieces (`S` `3` `cret` `9` `x` `Q`) shorter than two characters on average and none of more than five letters, and no word a
// placeholder is made of. Any other bracketed value cannot be told from a placeholder and stays.
const NAMES_A_PLACE = /pass|pwd|secret|client|token|key|value|your|name|user|account|server|host|data|tenant|guid|uuid|string|text|place|example|sample|change|insert|enter|here|redact|hidden|mask|base64|sha|utf/i;
function valueInAngles(text) {
  const word = /^<([A-Za-z0-9_.:-]{8,256})>$/.exec(text);
  // A word and a number at its end is what a person makes a password of (`<Hunter2024>`). (`365` ends the name of a product.)
  if (word !== null && /^[A-Za-z]{3,}[0-9]{2,}$/.test(word[1]) && !word[1].endsWith('365') && !NAMES_A_PLACE.test(word[1])) return true;
  if (word === null || !/[A-Z]/.test(word[1]) || !/[0-9][a-z]/.test(word[1]) || !/[0-9][^0-9]+[0-9]/.test(word[1]) || NAMES_A_PLACE.test(word[1])) return false;
  const pieces = word[1].match(/[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g);
  return pieces.length * 2 > word[1].length && pieces.every((piece) => piece.length <= 5 || /[0-9]/.test(piece));
}

// How much of a value after a plain name is judged. Each such name is followed by a value that is mostly none, so a look to its end for every one of them would read a text of names again and again.
const DRAWN_REACH = 160;

const NOT_CONFIGURED = /^(?:not|no|non|un)[-_/][A-Za-z_-]+$/i;
const LOCATION = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|[A-Za-z]:\\|\.{1,2}\/|[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$|[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*\/[A-Za-z_][\w-]*(?:\.[\w-]+)*\.[A-Za-z]{2,5}$)/;
// A count, a size, a date, a code or the name of a technique, in prose: `access_token: 401 Unauthorized`, `id_token: RS256 is not supported`, `client_secret: AADSTS7000215: ...`.
const FACT = /^(?:[0-9]{1,4}|[0-9]+(?:st|nd|rd|th|ms|s|m|h|d|kb|mb|bytes?|characters?)|[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T.*)?|0x[0-9a-f]+|AADSTS[0-9]+|(?:oauth|openid|rs|hs|es|ps|sha|md|aes|utf|base|http|tls|v|jwt|jws)-?[0-9]+(?:\.[0-9]+)*)$/i;

// (Nothing longer than 512 characters is a word, a name or a place.)
function isNoValue(text, from, to, limit, plainly) {
  if (to - from > 512) return false;
  const value = text.slice(from, to).replace(/[!?]$/, '');
  // (`***REDACTED***`, `(optional`)
  const word = value.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toLowerCase();
  if (SAYS_NOTHING.has(word) || PLACEHOLDER.test(value) || NOT_CONFIGURED.test(value) || CODE.test(value) || LOCATION.test(value)) return true;
  const call = CALL.exec(value);
  if (call !== null) {
    const bracket = from + call[0].length - 1;
    if (bracket + 1 >= limit || /\s/.test(text[bracket + 1]) || bracketEnd(text, bracket, limit) !== -1) return true;
  }
  return !plainly && (FACT.test(value) || !/[0-9!#$%^*+=~|@]/.test(value));
}

/**
 * Where `text`, a service's words, holds the value of a credential named in it: the span of each value, `[from, to)`, in order.
 * @param {string} text
 * @param {(value: string) => boolean} drawn token-scrub.js drawn: handed in, as reading an error's text alone loads this module and no other
 * @returns {Array<[number, number]>}
 */
function namedValueSpans(text, drawn) {
  const spans = [];
  NAME.lastIndex = 0;
  for (let match = NAME.exec(text); match !== null; match = NAME.exec(text)) {
    let at = NAME.lastIndex;
    const around = quoteAt(text, at);
    if (around !== null) at = around[0];
    at = pastCodes(text, at);
    const named = at;
    while (isBlank(text[at])) at += 1;
    const spaced = at > named;
    at = pastCodes(text, at);
    let plainly = false;
    if (text[at] === '=' || text[at] === ':') {
      const equals = text[at] === '=' || text[at + 1] === '=';
      at += text[at] === ':' && text[at + 1] === '=' ? 2 : 1;
      // `==`, `=>`, `::` and `:=>` compare, map and qualify.
      if (text[at] === '=' || text[at] === '>' || text[at] === ':') continue;
      at = pastCodes(text, at);
      const value = at;
      while (isBlank(text[at])) at += 1;
      plainly = equals && !spaced && at === value;
      at = pastCodes(text, at);
    } else if (!spaced || around !== null || !/--[A-Za-z_-]{0,40}$/.test(text.slice(Math.max(0, match.index - 42), match.index)) || text[at] === '-') continue;
    const plain = match.groups.plain !== undefined;
    const quote = quoteAt(text, at);
    if (plain && around !== null && quote === null) continue; // a number of JSON, or code
    let from = at;
    let to = -1;
    if (quote !== null) {
      from = quote[0];
      to = quotedEnd(text, quote, plain ? DRAWN_REACH : QUOTED_REACH);
      const inside = to < 0 ? '' : text.slice(from, to);
      // White space makes it a sentence (`"client_secret": "The secret has expired"`); a sign at both ends, what stands between two strings of code or JSON (`"client_secret=","ok"`, `'client_secret='+value+'&x'`).
      if (/\s/.test(inside) || /^[+,:;)}\]](?:.*[+,:(=[{&])?$/s.test(inside)) continue;
      if (to < 0 && (/^[+,:;)}\]\s]/.test(text[from] || ' '))) continue;
      plainly = true;
    } else if (around !== null && /^-?[0-9.]+(?:[eE][+-]?[0-9]+)?(?=\s*[,}\]])/.test(text.slice(at, at + 40))) continue; // a number of JSON: a marker in its place would be none
    else if (around !== null && (text[at] === '{' || text[at] === '[')) continue; // nor would one in the place of an object or a list
    // A value in angle brackets goes with them, and with what follows them: `<<token>>` would be no placeholder to who reads it.
    const closed = to < 0 && text[from] === '<' ? bracketEnd(text, from, text.length) : -1;
    if (closed > 0 && valueInAngles(text.slice(from, closed))) {
      to = plainEnd(text, closed);
      spans.push([from, to]);
      NAME.lastIndex = to;
      continue;
    }
    const limit = to < 0 ? text.length : to;
    from = pastBrackets(text, from, to);
    if (from < 0) continue;
    const begins = text[from] === '<' ? from + 1 : from;
    if (to < 0) to = plainEnd(text, begins, plain ? DRAWN_REACH : Infinity);
    if (to <= from || (plain ? !drawn(text.slice(from, to)) : isNoValue(text, from, to, limit, plainly))) continue;
    // A longer value is read to its end once its beginning is known for one: it goes whole.
    if (plain && to - begins >= DRAWN_REACH - 64) to = Math.max(to, plainEnd(text, begins));
    spans.push([from, to]);
    NAME.lastIndex = to;
  }
  return spans;
}

module.exports = { OAUTH_NAMES, PLAIN_NAMES, AFTER_ESCAPE, NAME_START, namedValueSpans, valueInAngles, quoteAt, quotedEnd, urlWithoutQuery, withoutQueryStrings, requestErrorText };
