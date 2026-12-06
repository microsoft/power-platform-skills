'use strict'; // @test area=support layer=recorded kind=golden
// engine/support/url-facts.js and its conformance corpus, engine/support/url-facts.corpus.json. The engine has no URL parser and is not
// to have one: a host gives it a parse, and that parse must answer what Node's WHATWG URL answers today. These tests hold the corpus
// to Node (through the wrapper in helpers/node-url-facts.js), hold every Node answer to the contract's shape checker, and check that
// the checker refuses what no parse may answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int, bareSupport } = require('./helpers/support-corpus.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const CORPUS = require('../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
const { URL_FACT_KEYS, checkUrlFacts, readUrlFacts } = require('../../../../../plugins/model-apps/engine/support/url-facts.js');

const label = (c) => `${JSON.stringify(c.input)}${c.base === undefined ? '' : ` against ${JSON.stringify(c.base)}`}`;

test('every corpus case is what Node\'s URL answers, and every answer it gives passes the shape checker', () => {
  for (const c of CORPUS.cases) {
    assert.deepEqual(nodeUrlFacts(c.input, c.base), c.facts, label(c));
    if (c.facts !== null) assert.deepEqual(checkUrlFacts(c.facts), c.facts, label(c));
  }
  // Where Node versions disagree, the corpus lists every answer seen, and this Node's must be one of them.
  for (const c of CORPUS.unsettled) {
    assert.ok(c.answers.some((a) => (a === null ? nodeUrlFacts(c.input) === null : JSON.stringify(a) === JSON.stringify(nodeUrlFacts(c.input)))), label(c));
    for (const a of c.answers) if (a !== null) checkUrlFacts(a);
  }
});

test('the corpus covers each class a host parse is checked on, with refusals among them', () => {
  const counts = {};
  for (const c of CORPUS.cases) counts[c.tag] = (counts[c.tag] || 0) + 1;
  for (const tag of ['network-path', 'backslash', 'credentials', 'encoded-separator', 'port', 'idn', 'ip', 'relative', 'whitespace', 'non-special']) {
    assert.ok(counts[tag] >= 5, `${tag}: ${counts[tag] || 0} cases`);
  }
  assert.ok(CORPUS.cases.filter((c) => c.facts === null).length >= 20);
  assert.ok(CORPUS.cases.filter((c) => c.base !== undefined).length >= 20);
  const inputs = new Set(CORPUS.cases.map(label));
  assert.equal(inputs.size, CORPUS.cases.length, 'no case is listed twice');
});

test('Node\'s answer for seeded URL-like text always passes the shape checker', () => {
  const next = seeded(801);
  const schemes = ['https:', 'http:', 'HTTP:', 'ws:', 'file:', 'foo:', 'blob:https:', 'mailto:', 'data:', 'javascript:', ''];
  const parts = ['//', '/', '\\', 'example.com', 'b\u00fc', '[::1]', '127.1', 'u:p@', '@', ':8080', ':443', ':', '?q=1', '?', '#f', '#', '%2f', '%5C', '..', '.', ' ', '\t', '\u0000', 'x', 'é', '\ud800', '%zz'];
  const bases = [undefined, 'https://example.com/d/p?q#h', 'foo://h/p', 'file:///C:/x', 'foo:opaque'];
  let parsed = 0;
  for (let i = 0; i < 4000; i += 1) {
    let text = schemes[int(next, schemes.length)];
    for (let n = int(next, 7); n > 0; n -= 1) text += parts[int(next, parts.length)];
    const base = bases[int(next, bases.length)];
    const facts = nodeUrlFacts(text, base);
    if (facts === null) continue;
    parsed += 1;
    assert.deepEqual(checkUrlFacts(facts), facts, `${JSON.stringify(text)} against ${base}`);
  }
  assert.ok(parsed > 1500, `${parsed} parsed`);
});

test('the shape checker refuses what no parse may answer', () => {
  const good = nodeUrlFacts('https://u:p@example.com:8443/p?q#h');
  assert.deepEqual([...URL_FACT_KEYS], Object.keys(good));
  const copy = checkUrlFacts(good);
  assert.notEqual(copy, good);
  assert.ok(Object.isFrozen(copy));
  const bad = [
    null, undefined, 'https://example.com/', [], vm.runInNewContext('[]'),
    { ...good, extra: '' },
    Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'hash')),
    { ...good, port: 8443 },
    { ...good, href: null },
    { ...good, protocol: 'https' },
    { ...good, protocol: 'HTTPS:' },
    { ...good, protocol: '1http:' },
    { ...good, port: '08443', host: 'example.com:08443' },
    { ...good, port: '65536', host: 'example.com:65536' },
    { ...good, port: 'x', host: 'example.com:x' },
    { ...good, host: 'example.com' },
    { ...good, hostname: 'example.org' },
    { ...good, search: 'q' },
    { ...good, search: '?' },
    { ...good, hash: 'h' },
    { ...good, hash: '#' },
    { ...good, href: 'http://u:p@example.com:8443/p?q#h' },
    { ...good, href: 'https://u:p@example.com:8443/p?q' },
    { ...good, origin: 'https://example.com:8443/' },
    { ...good, origin: '' },
  ];
  for (const value of bad) assert.throws(() => checkUrlFacts(value), { code: 'SUPPORT_BAD_URL_FACTS' }, JSON.stringify(value));
  // A facts object made in another realm, or with no prototype, is read like any other.
  const foreign = vm.runInNewContext(`(${JSON.stringify(good)})`);
  assert.deepEqual(checkUrlFacts(foreign), good);
  assert.deepEqual(checkUrlFacts(Object.assign(Object.create(null), good)), good);
  // An accessor is refused rather than run.
  const withGetter = { ...good };
  Object.defineProperty(withGetter, 'hash', { get: () => '#h', enumerable: true });
  assert.throws(() => checkUrlFacts(withGetter), { code: 'SUPPORT_BAD_URL_FACTS' });
});

test('for a special scheme with a host, the facts must agree: origin, href, path, query, fragment and credentials', () => {
  // The counterexample: Node's facts for one URL with origin and pathname taken from another.
  const actual = nodeUrlFacts('https://outside.example.com/actual?q=1');
  assert.equal(actual.origin, 'https://outside.example.com');
  assert.throws(() => checkUrlFacts({ ...actual, origin: 'https://example.com', pathname: '/approved' }), { code: 'SUPPORT_BAD_URL_FACTS' });
  const good = nodeUrlFacts('https://u:p@example.com:8443/p?q#h');
  const contradictions = {
    'origin names another host': { origin: 'https://example.org:8443' },
    'origin drops the port': { origin: 'https://example.com' },
    'origin names another scheme': { origin: 'http://example.com:8443' },
    'pathname is not the one in href': { pathname: '/approved' },
    'search is not the one in href': { search: '?r', href: 'https://u:p@example.com:8443/p?q#h' },
    'username is not the one in href': { username: 'v' },
    'password is not the one in href': { password: '' },
    'credentials with none in href': { href: 'https://example.com:8443/p?q#h' },
    'href names another host than host': { href: 'https://u:p@example.org:8443/p?q#h' },
    'a path that does not start with /': { pathname: 'p', href: 'https://u:p@example.com:8443p?q#h' },
    'no host at all': { host: '', hostname: '', port: '', origin: 'https://', href: 'https://u:p@/p?q#h' },
  };
  for (const [what, change] of Object.entries(contradictions)) assert.throws(() => checkUrlFacts({ ...good, ...change }), { code: 'SUPPORT_BAD_URL_FACTS' }, what);
  for (const scheme of ['http', 'ws', 'wss', 'ftp']) {
    const facts = nodeUrlFacts(`${scheme}://a.example/x`);
    assert.deepEqual(checkUrlFacts(facts), facts, scheme);
    assert.throws(() => checkUrlFacts({ ...facts, origin: 'null' }), { code: 'SUPPORT_BAD_URL_FACTS' }, `${scheme} has a tuple origin`);
  }
  // An empty query or fragment is written as a lone '?' or '#' in href, and the facts still agree.
  for (const text of ['https://a.example/p?', 'https://a.example/p#', 'https://a.example/p?#', 'https://:pw@example.com/', 'https://u@example.com/']) {
    const facts = nodeUrlFacts(text);
    assert.deepEqual(checkUrlFacts(facts), facts, text);
  }
  // Whatever Node answers for a special URL agrees with itself.
  const PARTS = ['//', '/', '\\', 'u', ':', '@', 'p', 'a.example', 'XN--a', '[::1]', '127.0.0.1', ':80', ':443', ':0', ':21', '?', '#', 'q', '%2f', ' ', '..', '.', 'é', '\t', '%40'];
  const next = seeded(905);
  let special = 0;
  for (let i = 0; i < 12000; i += 1) {
    const text = `${['http:', 'https:', 'ws:', 'wss:', 'ftp:', 'HTTPS:'][int(next, 6)]}//${Array.from({ length: 1 + int(next, 7) }, () => PARTS[int(next, PARTS.length)]).join('')}`;
    const facts = nodeUrlFacts(text, next() < 0.3 ? 'https://b.example/x/y?z#w' : undefined);
    if (facts === null) continue;
    assert.deepEqual(checkUrlFacts(facts), facts, text);
    special += 1;
  }
  assert.ok(special > 2000, `${special} special URLs`);
});

test('no fact of a special URL absorbs its neighbour\'s delimiter, and the facts are in the canonical form a parser leaves', () => {
  const refused = (facts, label) => assert.throws(() => checkUrlFacts(facts), { code: 'SUPPORT_BAD_URL_FACTS' }, label);
  // Two examples: the credentials moved into the host, and the query moved into the path. Every fact still agrees
  // with href by concatenation; only the delimiter boundaries tell them from Node's answer.
  const userinfo = nodeUrlFacts('https://contoso.example@fabrikam.example/a');
  assert.equal(userinfo.hostname, 'fabrikam.example');
  refused({ ...userinfo, username: '', host: 'contoso.example@fabrikam.example', hostname: 'contoso.example@fabrikam.example', origin: 'https://contoso.example@fabrikam.example' }, 'an "@" in the host');
  const query = nodeUrlFacts('https://contoso.example/a?b');
  assert.equal(query.search, '?b');
  refused({ ...query, pathname: '/a?b', search: '' }, 'a "?" in the pathname');
  const fragment = nodeUrlFacts('https://contoso.example/a?b#c');
  refused({ ...fragment, search: '?b#c', hash: '' }, 'a "#" in the search');
  refused({ ...fragment, pathname: '/a?b#c', search: '', hash: '' }, 'a "#" in the pathname');
  const plain = nodeUrlFacts('https://contoso.example/a');
  for (const hostname of ['contoso.example/a', 'contoso.example?x', 'contoso.example#x', 'contoso.example\\x', 'good example']) {
    refused({ ...plain, hostname, host: hostname, origin: `https://${hostname}`, href: `https://${hostname}/a`, pathname: '/a' }, JSON.stringify(hostname));
  }
  const withUser = nodeUrlFacts('https://u:p@contoso.example/a');
  refused({ ...withUser, username: 'u:p', password: '', href: 'https://u:p@contoso.example/a' }, 'a ":" in the username');
  refused({ ...withUser, username: 'u@v', href: 'https://u@v:p@contoso.example/a' }, 'an "@" in the username');
  // Canonical form: a default port is never written, a host is lower case, an IPv6 host is bracketed in host and origin.
  for (const [text, port] of [['https://contoso.example/a', '443'], ['http://contoso.example/a', '80'], ['ws://contoso.example/a', '80'], ['wss://contoso.example/a', '443'], ['ftp://contoso.example/a', '21']]) {
    const facts = nodeUrlFacts(text);
    const host = `${facts.hostname}:${port}`;
    refused({ ...facts, port, host, origin: `${facts.protocol}//${host}`, href: `${facts.protocol}//${host}/a` }, `explicit default port ${text}`);
  }
  refused({ ...plain, hostname: 'Contoso.example', host: 'Contoso.example', origin: 'https://Contoso.example', href: 'https://Contoso.example/a' }, 'an upper-case host');
  const v6 = nodeUrlFacts('https://[::1]:8443/a');
  assert.deepEqual([v6.hostname, v6.host, v6.origin], ['[::1]', '[::1]:8443', 'https://[::1]:8443']);
  assert.deepEqual(checkUrlFacts(v6), v6);
  refused({ ...v6, hostname: '::1', host: '::1:8443', origin: 'https://::1:8443', href: 'https://::1:8443/a' }, 'an unbracketed IPv6 host');
  refused({ ...v6, hostname: '[::1', host: '[::1:8443', origin: 'https://[::1:8443', href: 'https://[::1:8443/a' }, 'a half-bracketed IPv6 host');
});

test('readUrlFacts calls a host parse and holds its answer to the contract', () => {
  for (const c of CORPUS.cases) assert.deepEqual(readUrlFacts(nodeUrlFacts, c.input, c.base), c.facts, label(c));
  const seen = [];
  readUrlFacts((...args) => { seen.push(args); return null; }, 'x');
  readUrlFacts((...args) => { seen.push(args); return null; }, 'x', 'https://example.com/');
  assert.deepEqual(seen, [['x'], ['x', 'https://example.com/']]);
  const good = nodeUrlFacts('https://example.com/');
  for (const answer of [undefined, false, '', { ...good, port: 1 }, Promise.resolve(good)]) {
    assert.throws(() => readUrlFacts(() => answer, 'https://example.com/'), { code: 'SUPPORT_BAD_URL_FACTS' });
  }
  assert.throws(() => readUrlFacts(undefined, 'x'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => readUrlFacts(nodeUrlFacts, 1), { code: 'SUPPORT_NOT_TEXT' });
  assert.throws(() => readUrlFacts(nodeUrlFacts, 'x', null), { code: 'SUPPORT_NOT_TEXT' });
  // The answer is the engine's own: changing what the parse handed back does not change it.
  const handed = { ...good };
  const read = readUrlFacts(() => handed, 'https://example.com/');
  handed.hash = '#changed';
  assert.equal(read.hash, '');
});

test('url-facts runs in a bare V8 context, which has no URL', () => {
  const { module, context } = bareSupport('url-facts');
  assert.equal(vm.runInContext('typeof URL', context), 'undefined');
  const sample = CORPUS.cases.find((c) => c.facts !== null && c.facts.port !== '');
  assert.deepEqual({ ...module.checkUrlFacts(sample.facts) }, sample.facts);
  assert.equal(module.readUrlFacts(() => null, 'x'), null);
});
