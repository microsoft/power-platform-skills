'use strict'; // @test area=support layer=unit kind=behaviour
// The engine's own URL parser (engine/support/url-parse.js) against Node's WHATWG URL: over the conformance corpus
// (engine/support/url-facts.corpus.json) and a generated set, every answer it gives is the answer `new URL` gives on the running
// Node, in the shape url-facts.js checks, and every input it refuses carries a reason that is really in the input. Run on each
// supported Node (20, 22, and the one the corpus was recorded with): a class the Node versions answer differently is refused.

const assert = require('node:assert/strict');
const test = require('node:test');

const { parseUrl, createEngineUrl, measureParse } = require('../../../../../plugins/model-apps/engine/support/url-parse.js');
const { checkUrlFacts } = require('../../../../../plugins/model-apps/engine/support/url-facts.js');
const { takeUrl, contractParse } = require('../../../../../plugins/model-apps/engine/ports/url.js');
const corpus = require('../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

// What may make the parser refuse a text, judged from the text and base alone: a scheme other than http or https, a bracket (an
// IPv6 host), a non-ASCII code point or a percent-encoded byte above 0x7F, an `xn--` label, a `^` (in a path), or a base whose
// query is empty. A refusal whose reason is not in the input is a parser that refuses what it should answer.
const cleaned = (s) => s.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/[\t\n\r]/g, '');
const REASON_IN = Object.freeze({
  scheme: () => true,
  ipv6: (text, base) => /[[\]]/.test(`${text} ${base}`),
  'non-ascii-host': (text, base) => /[^\u0000-\u007f]|%[89a-f][0-9a-f]/i.test(`${text} ${base}`),
  'idn-host': (text, base) => /xn--/i.test(`${text} ${base}`),
  'path-caret': (text, base) => `${text} ${base}`.includes('^'),
  'empty-base-query': (text, base) => base !== undefined && /\?(#|$)/.test(cleaned(base)),
});

// Run one case: the engine's answer, or its refusal, held to Node's.
function judge(text, base) {
  let got;
  try {
    got = parseUrl(text, base);
  } catch (error) {
    assert.equal(error.code, 'SUPPORT_URL_OUTSIDE_GRAMMAR', `${JSON.stringify(text)} against ${JSON.stringify(base)}: ${error.message}`);
    const reason = error.details && error.details.reason;
    assert.ok(Object.hasOwn(REASON_IN, reason) && REASON_IN[reason](text, base),
      `${JSON.stringify(text)} against ${JSON.stringify(base)} is refused for ${reason}, which is not in it`);
    return { refused: reason };
  }
  const expected = nodeUrlFacts(text, base);
  assert.deepEqual(got, expected, `${JSON.stringify(text)} against ${JSON.stringify(base)}`);
  if (got !== null) assert.deepEqual(checkUrlFacts(got), got);
  return { answered: got === null ? 'null' : 'facts' };
}

test('every corpus case is answered as Node answers it, or refused for a reason in its input; nothing else is refused', () => {
  const refused = [];
  for (const c of corpus.cases) {
    const verdict = judge(c.input, c.base === undefined ? undefined : c.base);
    // The corpus itself is recorded from Node: the engine's answer is that record too.
    if (verdict.answered) assert.deepEqual(parseUrl(c.input, c.base), c.facts, c.input);
    else refused.push(`${c.tag} ${verdict.refused}`);
  }
  // Every refusal is a scheme other than http(s), an IPv6 host, or an internationalised host: the classes outside the grammar.
  const counts = {};
  for (const r of refused) counts[r] = (counts[r] || 0) + 1;
  assert.deepEqual(counts, {
    'network-path scheme': 2, 'backslash scheme': 2, 'credentials scheme': 1, 'encoded-separator scheme': 1, 'port scheme': 5,
    'idn non-ascii-host': 8, 'idn idn-host': 2, 'idn scheme': 1, 'ip ipv6': 7, 'ip scheme': 1, 'relative scheme': 2,
    'whitespace scheme': 1, 'non-special scheme': 16,
  });
  assert.equal(corpus.cases.length - refused.length, 100);
  // The unsettled cases are the hosts conformant parsers answer differently: each is outside the grammar.
  for (const u of corpus.unsettled) assert.equal(judge(u.input).refused, 'idn-host', u.input);
});

// A deterministic generator (mulberry32), so a failure names a case that can be run again.
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The parts of an absolute URL, each list the classes the parser's grammar names: its first entry is the plain one.
const PARTS = Object.freeze({
  lead: ['', ' ', '\t', '\u0000', '\u001f \n', '\r\n'],
  scheme: ['https', 'http', 'HTTPS', 'hTtP', 'ws', 'file', 'h1', 'https+x'],
  slashes: ['://', ':/', ':', ':\\\\', ':///', ':/\\', ':\\/', ':\t//', ':////'],
  userinfo: ['', 'u@', 'u:p@', ':p@', 'u:@', '@', ':@', 'a@b@', 'u%40:p@', 'a b:c^d@', 'u:p:q@', 'ü:p@', 'a/b@', 'a\\b@', 'u[x]:p|q;r=s@', 'u\uD800@',
    'u\uD83C\t\uDF3F@', 'u:\uDF3F\n\uD83C@', '\uD83C\r\n\uDF3F:p@'],
  host: [
    'example.com', 'EXAMPLE.Com', 'a', 'a.', 'a..b', '.', '..', '.a', 'a_b', 'a*b', 'a$b', 'a~b', 'a!b', 'a,b', 'a;b', 'a=b', "a'b", 'a"b',
    'a`b', 'a{b', 'a}b', 'a+b', 'a&b', 'a(b)', 'a^b', 'a|b', 'a<b', 'a>b', 'a b', 'a%b', 'a\u007fb', 'a\u0001b',
    '1.2.3.4', '0x7f.1', '0X7F.0.0.1', '0177.0.0.1', '4294967295', '4294967296', '1.2.3.4.', '1.2.3.4..', '1.2.3.4.5', '256.1.1.1', '1.256',
    '1.65536', '1.2.16777216', '09.1', '08', '0x', '0x.0x', 'a.0x', 'a.1', 'a.0x1g', '1.a', '0', '0.0.0.0', '1e2', '0xffffffff', '0x100000000',
    '00000000000000000000000000000000001', '99999999999999999999999', '1.2.3.0x', '.1.2.3', '1..2',
    'ex%41mple.com', 'ex%2ample', 'a%25b', 'a%2eb', '%2e', '%2e%2e', '%31.%32.3.4', 'a%20b', 'a%2fb', 'a%3ab', 'a%00b', 'a%7fb', '%zz', 'a%',
    'a%c3%bc', 'a%80', 'xn--abc', 'XN--abc.example', 'a.xn--', 'xn-a', 'café.com', '[::1]', 'a[b]', 'a]b', '', 'a:b',
  ],
  port: ['', ':', ':0', ':80', ':443', ':8080', ':065535', ':65535', ':65536', ':99999999999999999999', ':-1', ':1a', ':0080', ':00443', ': 1', ':1 '],
  path: [
    '', '/', '/a/b', '/a/./b', '/a/../b', '/..', '/../..', '/a/%2e/b', '/a/%2E%2e/b', '/a/.%2e/', '/a/%2e./', '\\a\\b', '/a b', '/a^b', '/a`b{c}d',
    '/%zz', '/ü', '/\uD800', '/\uD83D\uDE00', '/a/..', '/a/.', '/a"b<c>', "/a'b", '/a|b', '/a\\..\\b', '/a;b=c', '/a\u0000b', '/a\u007fb', '/%2F',
    '/.%2E', '/..a', '/a..', '//', '/./', '/a\tb', '/a\nb', '/~a', '/[a]', '/a@b', '/a:b', '/\uD83C\t\uDF3F', '/\uDF3F\r\uD83C\uDF3F',
  ],
  query: ['', '?', '?a=b', "?a'b", '?a b"c<d>e', '?ü', '?%', '?a`b{}^|', '??', '?a\\b', '?a/b?', '?\uD800', '?a\u0000b', '?\uD83C\n\uDF3F'],
  fragment: ['', '#', '#a', '#a b`c', '#ü', '#a#b', '#"<>', '#a?b', '#\uD800', '#a\u0000b', "#a'b{}", '#\uD83C\t\n\uDF3F'],
  trail: ['', ' ', '\t', '\u0000', '\u0020\u001f'],
});
const ORDER = Object.freeze(['lead', 'scheme', 'slashes', 'userinfo', 'host', 'port', 'path', 'query', 'fragment', 'trail']);
const compose = (pick) => ORDER.map((k) => pick[k]).join('');

// Relative references, resolved against generated bases.
const RELATIVE = Object.freeze([
  '', ' ', '?x', '#y', 'a', 'a/b', './a', '../b', '../../../../c', '/c', '\\c', '//h/p', '\\\\h\\p', '/\\h', '\\/h', 'https:x', 'http:x', 'https:',
  'http:', 'https:/x', 'https:\\\\h', 'https://h', '.', '..', '%2e%2e/x', ' a ', 'a?b#c', '?', '#', ';x', '@x', ':x', 'a:b', '1:b', '-:b', '//', '///x',
  '//u:p@h:81/x', '//[::1]', '//bücher/', 'mailto:x', 'ü', '\t/x\n', '\u0000x', '..\\x', 'x/%2e%2E/y', '?\uD800', '//xn--a/', '//1.2.3', 'x:',
]);

test('a generated set over every part of an absolute URL is answered as Node answers it, or refused for a reason in its input', () => {
  const plain = Object.fromEntries(ORDER.map((k) => [k, PARTS[k][0]]));
  const tally = { facts: 0, null: 0, refused: 0 };
  const count = (verdict) => { tally[verdict.answered || 'refused'] += 1; };
  // Each value of each part, the others plain: every class is reached alone.
  for (const k of ORDER) for (const v of PARTS[k]) count(judge(compose({ ...plain, [k]: v })));
  // Then random mixes: the classes together, where one state's leftovers meet the next.
  const random = generator(0x5eed);
  for (let n = 0; n < 20000; n += 1) {
    const pick = {};
    for (const k of ORDER) pick[k] = PARTS[k][Math.floor(random() * PARTS[k].length)];
    count(judge(compose(pick)));
  }
  // Enough of each verdict that the differential compares answers, not refusals.
  assert.ok(tally.facts > 3000 && tally.null > 3000 && tally.refused > 1000, JSON.stringify(tally));
});

// A surrogate pair split by a character the parser removes (TAB, LF, CR) is two lone surrogates, each U+FFFD: a host hands the
// parser a USVString, its lone surrogates already replaced (WebIDL USVString conversion), and only then are tabs and newlines
// removed (URL Standard basic URL parser, step 3). Removing them first would join the halves into one code point.
const HI = '\uD83C';
const LO = '\uDF3F';
const REMOVABLE = Object.freeze(['\t', '\n', '\r', '\t\n', '\r\n', '\n\t\r']);
const HALVES = Object.freeze([
  (s) => `${HI}${s}${LO}`, (s) => `${LO}${s}${HI}`, (s) => `${HI}${s}${HI}${LO}`, (s) => `${HI}${LO}${s}${LO}`,
  (s) => `a${HI}${s}${LO}b`, (s) => `${HI}${s}${LO}${s}${HI}${s}${LO}`, (s) => `${s}${HI}${s}${LO}${s}`, (s) => `${HI}${s}`,
]);
// Every component a split pair may stand in, absolute or inherited from a base; the host is outside the grammar (non-ASCII), and
// is held to that refusal.
const SPLIT_IN = Object.freeze({
  username: (x) => [`https://${x}@example.test/`],
  password: (x) => [`https://u:${x}@example.test/`],
  path: (x) => [`https://example.test/${x}`, `https://example.test/a/${x}/b`],
  query: (x) => [`https://example.test/?${x}`, `http://example.test/p?a=${x}#f`],
  fragment: (x) => [`https://example.test/#${x}`, `https://example.test/p?q#${x}`],
  host: (x) => [`https://${x}.example/`],
  lead: (x) => [`${x}https://example.test/`],
  trail: (x) => [`https://example.test/${x}`],
});
const INHERITING = Object.freeze(['', '#f', '?q', 'y', './y', '../y', '//other.test/', '/abs']);

test('a surrogate pair split by a removed TAB, LF or CR is two U+FFFD in every component, as Node answers it', () => {
  // The case as first seen: a path, a pair split by one TAB.
  assert.equal(parseUrl(`https://example.test/${HI}\t${LO}`).pathname, '/%EF%BF%BD%EF%BF%BD');
  for (const sep of ['\t', '\n', '\r']) {
    const x = `${HI}${sep}${LO}`;
    const answers = {
      username: parseUrl(`https://${x}@example.test/`).username,
      password: parseUrl(`https://u:${x}@example.test/`).password,
      path: parseUrl(`https://example.test/${x}`).pathname,
      query: parseUrl(`https://example.test/?${x}`).search,
      fragment: parseUrl(`https://example.test/#${x}`).hash,
    };
    assert.deepEqual(answers, { username: '%EF%BF%BD%EF%BF%BD', password: '%EF%BF%BD%EF%BF%BD', path: '/%EF%BF%BD%EF%BF%BD', query: '?%EF%BF%BD%EF%BF%BD', fragment: '#%EF%BF%BD%EF%BF%BD' }, JSON.stringify(sep));
    // The same pair in the base: each component a relative reference inherits from it is the base's, two U+FFFD too.
    const base = `https://${x}:${x}@example.test/${x}/d?${x}#${x}`;
    const inherited = parseUrl('#f', base);
    assert.deepEqual([inherited.username, inherited.password, inherited.pathname, inherited.search],
      ['%EF%BF%BD%EF%BF%BD', '%EF%BF%BD%EF%BF%BD', '/%EF%BF%BD%EF%BF%BD/d', '?%EF%BF%BD%EF%BF%BD'], JSON.stringify(sep));
    assert.equal(parseUrl('y', base).pathname, '/%EF%BF%BD%EF%BF%BD/y');
    for (const text of INHERITING) judge(text, base);
  }
});

test('the generated class: surrogate halves split by every removable run, in every component, absolute and inherited', () => {
  const tally = { facts: 0, null: 0, refused: 0 };
  const count = (verdict) => { tally[verdict.answered || 'refused'] += 1; };
  for (const [where, place] of Object.entries(SPLIT_IN)) {
    for (const sep of REMOVABLE) {
      for (const half of HALVES) {
        for (const text of place(half(sep))) {
          const verdict = judge(text);
          count(verdict);
          if (where === 'host') assert.equal(verdict.refused, 'non-ascii-host', JSON.stringify(text));
          // Before the scheme, the halves are no scheme: no URL, as Node says too (judge held it to Node's answer).
          else if (where === 'lead') assert.equal(verdict.answered, 'null', JSON.stringify(text));
          else assert.equal(verdict.answered, 'facts', JSON.stringify(text));
          // As a base: what every relative reference keeps of it, the split pair included.
          if (where !== 'host' && where !== 'lead') for (const rel of INHERITING) count(judge(rel, text));
        }
      }
    }
  }
  assert.ok(tally.facts > 2000, JSON.stringify(tally));
});

test('relative references resolve against a generated base as Node resolves them, and a base that fails fails the parse', () => {
  const plain = Object.fromEntries(ORDER.map((k) => [k, PARTS[k][0]]));
  const random = generator(0xba5e);
  const bases = ['https://example.com/dir/page?q=1#frag', 'http://u:p@h:8080/a/b/c?x', 'https://h', 'https://h/a/', 'http://1.2.3.4/a/b/..'];
  for (let n = 0; n < 300; n += 1) {
    const pick = { ...plain };
    for (const k of ['scheme', 'userinfo', 'host', 'port', 'path', 'query', 'fragment']) pick[k] = PARTS[k][Math.floor(random() * PARTS[k].length)];
    bases.push(compose(pick));
  }
  let resolved = 0;
  for (const base of bases) {
    for (const text of RELATIVE) {
      const verdict = judge(text, base);
      if (verdict.answered === 'facts' && !/^\s*https?:/i.test(text)) resolved += 1;
    }
  }
  assert.ok(resolved > 2000, String(resolved));
  assert.equal(parseUrl('https://a/', 'https://'), null, 'a base that does not parse fails the parse, as new URL(text, base) does');
  assert.equal(parseUrl('a', undefined), null, 'a relative reference with no base is no URL');
});

// The work a parse does grows with the input's length, and no faster: measured by measureParse as counts rather than times, so
// the bound holds on any machine. `visits` are counted as the parser's input-sized scanner loops turn, so such a loop that walks a
// buffer again is counted at what it does; that half is a measurement. `charged` is the length handed to selected built-in string
// passes (a regular expression, split, toLowerCase), whose work cannot be counted from outside them; that half is a model. Neither
// counts all of a parse's work (url-parse.js lists what is left out): together they are a regression signal for a scan made
// quadratic again. Each family is a shape a quadratic scan would meet: a run of spaces inside the text (an end-anchored trim tried
// at each of its positions), a host whose buffer is searched again at each colon, many `@`, dot segments, long encoded queries, a
// long base.
const GROWTH = Object.freeze({
  'an interior run of spaces': (n) => [`https://h/a${' '.repeat(n)}b`],
  'interior runs of tabs and spaces': (n) => [`https://h/${' \t'.repeat(n)}x`],
  'leading and trailing runs': (n) => [`${' '.repeat(n)}https://h/${'\u0000 '.repeat(n)}`],
  'a host with a late bracket and colons': (n) => [`https://${'a'.repeat(n)}[${':'.repeat(n)}/`],
  'a host with an early bracket and colons': (n) => [`https://[${'a:'.repeat(n)}/`],
  'a long host': (n) => [`https://${'a.'.repeat(n)}b/`],
  'many at-signs': (n) => [`https://${'u@'.repeat(n)}h/`],
  'dot segments': (n) => [`https://h${'/..'.repeat(n)}`],
  'many segments': (n) => [`https://h${'/a'.repeat(n)}`],
  'an encoded query and fragment': (n) => [`https://h/?${'ü "'.repeat(n)}#${'\`'.repeat(n)}`],
  'split surrogates': (n) => [`https://h/${'\uD83C\t'.repeat(n)}`],
  'a long port': (n) => [`https://h:${'0'.repeat(n)}/`],
  'a long IPv4 number': (n) => [`https://${'0'.repeat(n)}/`],
  'a relative reference against a long base': (n) => ['../'.repeat(n), `https://h/${'a/'.repeat(n)}`],
});
const VISITS_PER_UNIT = 8;
const STEPS_PER_UNIT = 24;

test('a parse\'s input-sized scanner loops (counted) and selected built-in passes (charged, a model) grow linearly with the input', () => {
  for (const [family, make] of Object.entries(GROWTH)) {
    const visits = [];
    const steps = [];
    for (const n of [1000, 4000, 16000]) {
      const [text, base] = make(n);
      const length = text.length + (base === undefined ? 0 : base.length);
      const measured = measureParse(text, base);
      assert.ok(measured.visits <= VISITS_PER_UNIT * length + 64, `${family} at ${length}: ${measured.visits} visits`);
      assert.ok(measured.steps <= STEPS_PER_UNIT * length + 64, `${family} at ${length}: ${measured.steps} steps`);
      visits.push(measured.visits);
      steps.push(measured.steps);
    }
    // Sixteen times the input is at most about sixteen times the work: no term grows faster than the length.
    assert.ok(visits[2] <= 20 * visits[0], `${family}: visits ${visits.join(' → ')}`);
    assert.ok(steps[2] <= 20 * steps[0], `${family}: steps ${steps.join(' → ')}`);
  }
  // The measure is the parse: the same answer, or the same refusal.
  assert.deepEqual(measureParse('https://h/a b').answer, parseUrl('https://h/a b'));
  assert.equal(measureParse('https://[::1]/').refused, 'ipv6');
});

test('the parser is a url port: taken by takeUrl, read by the contract parser, and refusing what is not text', () => {
  const port = createEngineUrl();
  assert.ok(Object.isFrozen(port));
  const taken = takeUrl(port);
  assert.deepEqual(taken.problems, []);
  assert.equal(contractParse(taken.port)('HTTPS://Contoso.Example:443/a/../b?c#d').href, 'https://contoso.example/b?c#d');
  assert.throws(() => contractParse(taken.port)('https://'), TypeError);
  // Outside the grammar is a typed refusal, which the contract parser lets through for its caller to refuse the text.
  assert.throws(() => contractParse(taken.port)('https://[::1]/'), (error) => error.code === 'SUPPORT_URL_OUTSIDE_GRAMMAR' && error.details.reason === 'ipv6');
  assert.throws(() => port.parse('mailto:x'), (error) => error.code === 'SUPPORT_URL_OUTSIDE_GRAMMAR' && error.details.reason === 'scheme');
  assert.throws(() => port.parse('x', 'file:///c:/'), (error) => error.code === 'SUPPORT_URL_OUTSIDE_GRAMMAR', 'a base outside the grammar is refused too');
  for (const [text, base] of [[1], [null], ['https://a/', 1], ['https://a/', null]]) {
    assert.throws(() => port.parse(text, base), (error) => error.code === 'SUPPORT_NOT_TEXT', `${text} ${base}`);
  }
});
