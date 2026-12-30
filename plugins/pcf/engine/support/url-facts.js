'use strict';
// The contract of the URL capability a host gives the engine. A host's parse takes a text and an optional base and answers the facts of
// the WHATWG URL (https://url.spec.whatwg.org/) it names, or null where the URL Standard says parsing fails (where Node's
// `new URL(text, base)` throws); a host with no parser of its own hands the engine's (url-parse.js), which answers the same or refuses.
// What each fact must be, for each kind of input that matters - network-path references, backslashes, credentials, encoded
// separators, ports, IDN and IP hosts, relative input, whitespace and control characters, non-special schemes - is
// engine/support/url-facts.corpus.json, recorded from Node's URL; a host's parse is conformant when it answers every case there
// (and, for a case under `unsettled`, one of the answers listed).
//
// This module checks the shape of an answer, not its truth: the eleven facts are strings, and they agree with one another as every
// URL record serialised by the URL Standard does -
//   protocol   a scheme, lower-case, and ':' ('https:', 'a+b.c-d:');
//   port       '' or a decimal 0-65535 with no leading zero (a default port is '');
//   host       hostname, then ':' and the port when there is one;
//   search     '' or '?' and at least one more character (a lone '?' is ''), and hash the same with '#';
//   origin     'null' (an opaque origin) or scheme '://' host, no path ('https://a.example:8443');
//   href       the protocol, then the rest, ending with search then hash ('?' and '#' alone stand for an empty search and hash).
// For a special scheme with a tuple origin - http, https, ws, wss, ftp (URL Standard section 4.1 and section 6.2 'origin') - the facts must also be
// the one serialization they describe, so that a same-origin or same-URL decision made from one fact holds for the others:
//   hostname   not empty;
//   pathname   starts with '/';
//   origin     exactly protocol '//' host;
//   href       exactly protocol '//', then username, ':' password and '@' when there are credentials (':' password only when the
//              password is not empty), then host, pathname, search and hash ('?' and '#' alone again standing for empty ones).
// Without this, Node's facts for https://outside.example.com/actual with origin and pathname taken from another URL passed.
// Agreeing by concatenation is not enough, since a delimiter can move from one fact into its neighbour and the string still adds up
// ('https://contoso.example@fabrikam.example/a' read with an empty username and the host 'contoso.example@fabrikam.example'). So each fact of
// such a URL must also stop at its delimiters, and be in the canonical form a conformant parser leaves (URL Standard section 3.5 and section 4.4):
//   username, password   none of ':' '@' '/' '?' '#' '\\' (the parser percent-encodes them in userinfo);
//   hostname             lower case (ASCII), with no forbidden domain code point (a control or space, # % / : < > ? @ [ \\ ] ^ |),
//                        or an IPv6 address in brackets, '[' hex digits, ':' and '.' ']', which host and origin then carry too;
//   port                 never the scheme's default (80 for http and ws, 443 for https and wss, 21 for ftp), which the parser drops;
//   pathname             no '?', '#' or '\\' (each is a delimiter, or a separator turned into '/', in a special URL);
//   search               no '#'.
// This is a consistency check, not a parser: it refuses facts that cannot all be one conformant parse, and cannot tell a wrong parse
// whose facts are self-consistent from a right one. That is what the corpus is for, and why the host must bring a conformant parser.
// Other schemes are held only to the rules above; a consumer that needs more of an opaque or unknown scheme refuses it itself.
// An answer is refused (SUPPORT_BAD_URL_FACTS) when a fact is missing, is not a string, is an accessor (reading it would run code),
// breaks one of those rules, or when there is any other own property. The facts are read into a frozen object of the engine's own, so
// what the host keeps cannot change them afterwards.

const { SUPPORT_CODES, supportError } = require('./errors.js');

/**
 * @typedef {object} UrlFacts
 * @property {string} href
 * @property {string} origin
 * @property {string} protocol
 * @property {string} username
 * @property {string} password
 * @property {string} host
 * @property {string} hostname
 * @property {string} port
 * @property {string} pathname
 * @property {string} search
 * @property {string} hash
 */

/**
 * The host capability: the facts of the URL `text` names, resolved against `base` when one is given, or null.
 * @callback UrlParse
 * @param {string} text
 * @param {string} [base]
 * @returns {UrlFacts|null}
 */

const URL_FACT_KEYS = Object.freeze(['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']);

const PROTOCOL = /^[a-z][a-z0-9+.-]*:$/;
const PORT = /^(?:0|[1-9][0-9]{0,4})$/;
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+$/;
const TUPLE_ORIGIN_SCHEMES = Object.freeze(['http:', 'https:', 'ws:', 'wss:', 'ftp:']);
const DEFAULT_PORTS = Object.freeze({ 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21' });
const USERINFO_DELIMITER = /[:@/?#\\]/;
const DOMAIN = /^[^\u0000-\u0020\u007f#%/:<>?@[\\\]^|A-Z]+$/;
const BRACKETED_IPV6 = /^\[[0-9a-f:.]+\]$/;

// What href must be for a special URL with these facts: the URL Standard's serializer (section 4.5) for a URL with a host.
function serializedTuple(facts, search, hash) {
  const { protocol, username, password, host, pathname } = facts;
  const credentials = username !== '' || password !== '' ? `${username}${password !== '' ? `:${password}` : ''}@` : '';
  return `${protocol}//${credentials}${host}${pathname}${search}${hash}`;
}

// The delimiter boundaries and canonical forms of the header, fact by fact.
function checkTupleBoundaries(facts) {
  const { protocol, username, password, hostname, port, pathname, search } = facts;
  if (USERINFO_DELIMITER.test(username)) throw refuse(`a ${protocol} URL's username holds no delimiter`, 'username');
  if (USERINFO_DELIMITER.test(password)) throw refuse(`a ${protocol} URL's password holds no delimiter`, 'password');
  if (!DOMAIN.test(hostname) && !BRACKETED_IPV6.test(hostname)) {
    throw refuse(`a ${protocol} URL's hostname is a lower-case domain or address, or a bracketed IPv6 address`, 'hostname');
  }
  if (port === DEFAULT_PORTS[protocol]) throw refuse(`a ${protocol} URL never writes its default port`, 'port');
  if (/[?#\\]/.test(pathname)) throw refuse(`a ${protocol} URL's pathname holds no "?", "#" or "\\"`, 'pathname');
  if (search.includes('#')) throw refuse(`a ${protocol} URL's search holds no "#"`, 'search');
}

function checkTupleConsistency(facts) {
  const { href, origin, protocol, host, hostname, pathname, search, hash } = facts;
  if (hostname === '') throw refuse(`a ${protocol} URL has a host`, 'hostname');
  if (pathname[0] !== '/') throw refuse(`a ${protocol} URL's pathname starts with "/"`, 'pathname');
  checkTupleBoundaries(facts);
  if (origin !== `${protocol}//${host}`) throw refuse(`a ${protocol} URL's origin is its protocol, "//" and its host`, 'origin');
  const searches = search === '' ? ['', '?'] : [search];
  const hashes = hash === '' ? ['', '#'] : [hash];
  if (!searches.some((q) => hashes.some((h) => href === serializedTuple(facts, q, h)))) {
    throw refuse(`a ${protocol} URL's href is its protocol, credentials, host, pathname, search and hash`, 'href');
  }
}

function refuse(message, fact) {
  return supportError(SUPPORT_CODES.BAD_URL_FACTS, message, fact === undefined ? undefined : { fact });
}

/**
 * The facts of `value`, checked, as a frozen object of their own; refused (SUPPORT_BAD_URL_FACTS) when they are not UrlFacts.
 * @param {unknown} value
 * @returns {Readonly<UrlFacts>}
 */
function checkUrlFacts(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw refuse('URL facts are an object of eleven strings');
  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    if (typeof key !== 'string' || !URL_FACT_KEYS.includes(key)) throw refuse('URL facts have no other property', typeof key === 'string' ? key : undefined);
  }
  const facts = {};
  for (const key of URL_FACT_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor)) throw refuse('each URL fact is an own data property', key);
    if (typeof descriptor.value !== 'string') throw refuse('each URL fact is a string', key);
    facts[key] = descriptor.value;
  }
  const { href, origin, protocol, host, hostname, port, search, hash } = facts;
  if (!PROTOCOL.test(protocol)) throw refuse('protocol is a lower-case scheme and ":"', 'protocol');
  if (port !== '' && !(PORT.test(port) && Number(port) <= 65535)) throw refuse('port is "" or a decimal 0-65535 with no leading zero', 'port');
  if (host !== (port === '' ? hostname : `${hostname}:${port}`)) throw refuse('host is hostname, then ":" and the port when there is one', 'host');
  if (search !== '' && (search[0] !== '?' || search.length < 2)) throw refuse('search is "" or "?" and more', 'search');
  if (hash !== '' && (hash[0] !== '#' || hash.length < 2)) throw refuse('hash is "" or "#" and more', 'hash');
  if (origin !== 'null' && !ORIGIN.test(origin)) throw refuse('origin is "null" or scheme://host', 'origin');
  // The serialiser writes '?' and '#' for an empty query and fragment too, which search and hash report as '' (URL Standard section 6.1).
  let rest = href;
  if (hash !== '' ? rest.endsWith(hash) : rest.endsWith('#')) rest = rest.slice(0, rest.length - Math.max(hash.length, 1));
  else if (hash !== '') rest = null;
  if (rest !== null && (search !== '' ? rest.endsWith(search) : rest.endsWith('?'))) rest = rest.slice(0, rest.length - Math.max(search.length, 1));
  else if (search !== '') rest = null;
  if (rest === null || !rest.startsWith(protocol)) throw refuse('href is protocol and the rest, ending with search and hash', 'href');
  if (TUPLE_ORIGIN_SCHEMES.includes(protocol)) checkTupleConsistency(facts);
  return Object.freeze(facts);
}

/**
 * Ask a host's parse for the facts of `text` (against `base` when given) and hold its answer to the contract.
 * @param {UrlParse} parse
 * @param {string} text
 * @param {string} [base]
 * @returns {Readonly<UrlFacts>|null}
 */
function readUrlFacts(parse, text, base) {
  if (typeof parse !== 'function') throw supportError(SUPPORT_CODES.BAD_OPTION, 'the URL parse is a function the host provides');
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the URL is a string');
  if (base !== undefined && typeof base !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the base URL is a string when given');
  const answer = base === undefined ? parse(text) : parse(text, base);
  return answer === null ? null : checkUrlFacts(answer);
}

module.exports = { URL_FACT_KEYS, checkUrlFacts, readUrlFacts };
