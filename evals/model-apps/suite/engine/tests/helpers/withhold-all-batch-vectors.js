'use strict';
// What a withhold-all barrier's screen (screenWithheldAll) answers over the publishes a teardown and a build may send while every
// publication is withheld: a lone PublishXml in each body form (text, bytes, an object, nothing) and of each reading (names
// tables or a dashboard, names nothing, unreadable, past a bound), and a `$batch` of one or several parts (writes only, reads,
// a PublishXml or two naming several targets, PublishAllXml written out or by reference, a batch inside, an address that cannot
// be read, another host, past the text, part and element bounds). Each answer is written down with every call the screen made of
// the barrier's `all` and `kinds` — the arguments and whether it was called bare or on `kinds` — so the order and the receivers
// are pinned as well as the answer. Plain data out: the module's answers are a golden compared before and after its URL parser
// was taken from its caller, on Node and in a bare-V8 realm.
//   bytesOf(numbers)  the host's bytes of those byte values (a Buffer on Node, a Uint8Array in the realm).

const TABLES = '<importexportxml><entities><entity>contoso_task</entity><entity>account</entity></entities></importexportxml>';
const DASHBOARD = '<importexportxml><dashboards><dashboard>{33333333-3333-4333-8333-333333333333}</dashboard></dashboards></importexportxml>';
const NOTHING = '<importexportxml><nodes/></importexportxml>';
const API = '/api/data/v9.2';
const BOUNDARY = 'batch_w';
const HEADERS = { 'Content-Type': `multipart/mixed; boundary=${BOUNDARY}` };

const publish = (xml) => JSON.stringify({ ParameterXml: xml });
// ASCII text as its byte values (every text given to bytesOf here is ASCII).
const ascii = (text) => Array.from(text, (c) => c.charCodeAt(0));

function batchOf(parts, boundary = BOUNDARY) {
  const lines = [];
  for (const part of parts) {
    lines.push(`--${boundary}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '');
    lines.push(`${part.method} ${part.target} HTTP/1.1`, 'Content-Type: application/json', '', part.body || '');
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

const post = (target, body) => ({ method: 'POST', target, body });
const wide = (n) => `<importexportxml>${'<nodes/>'.repeat(n - 1)}</importexportxml>`;

function cases(bytesOf, limits) {
  const lone = [
    ['tables, text', { body: publish(TABLES) }],
    ['a dashboard, text', { body: publish(DASHBOARD) }],
    ['nothing, text', { body: publish(NOTHING) }],
    ['tables, bytes', { body: bytesOf(ascii(publish(TABLES))) }],
    ['tables, bytes with a byte order mark', { body: bytesOf([0xef, 0xbb, 0xbf, ...ascii(publish(TABLES))]) }],
    ['bytes that are not UTF-8', { body: bytesOf([0x7b, 0xff, 0x7d]) }],
    ['an object body', { body: { ParameterXml: TABLES } }],
    ['no body', {}],
    ['a number body', { body: 5 }],
    ['no request', null],
    ['not JSON', { body: 'not json' }],
    ['a ParameterXml that is not text', { body: JSON.stringify({ ParameterXml: 5 }) }],
    ['a spaced tag', { body: publish('<importexportxml><entities><entity >contoso_task</entity></entities></importexportxml>') }],
    ['a CDATA name', { body: publish('<importexportxml><entities><entity><![CDATA[contoso_task]]></entity></entities></importexportxml>') }],
    ['past the depth', { body: publish('<importexportxml><entities><entity><name/></entity></entities></importexportxml>') }],
    ['at the element bound', { body: publish(wide(limits.MAX_XML_ELEMENTS)) }],
    ['past the element bound', { body: publish(wide(limits.MAX_XML_ELEMENTS + 1)) }],
  ].map(([name, req]) => [name, req, false]);
  const half = limits.MAX_XML_ELEMENTS / 2;
  const patch = (n) => ({ method: 'PATCH', target: `${API}/savedqueries(11111111-1111-4111-8111-11111111111${n % 10})`, body: '{"layoutxml":"<grid/>"}' });
  const batches = [
    ['writes only', batchOf([patch(1), patch(2)])],
    ['reads and a write', batchOf([{ method: 'GET', target: `${API}/PublishXml` }, patch(1)])],
    ['two publishes naming several targets, one twice', batchOf([post(`${API}/PublishXml`, publish(TABLES)), post('PublishXml', publish('<importexportxml><entities><entity>account</entity><entity>contoso_note</entity></entities></importexportxml>'))])],
    ['a publish naming nothing beside writes', batchOf([patch(1), post(`${API}/PublishXml`, publish(NOTHING))])],
    ['a publish on another host', batchOf([post(`https://fabrikam.example.org${API}/PublishXml`, publish(TABLES))])],
    ['a lower-case post', batchOf([{ method: 'post', target: `${API}/PublishXml`, body: publish(TABLES) }])],
    ['PublishAllXml', batchOf([post(`${API}/PublishAllXml`, '{}')])],
    ['PublishAllXml by reference', batchOf([post(`${API}/accounts`, '{}'), post('$1/PublishAllXml', '{}')])],
    ['a batch inside', batchOf([post(`${API}/$batch`, '')])],
    ['an address that cannot be read', batchOf([post('http://[bad', '{}')])],
    ['an escape that cannot be read', batchOf([post('PublishXml%zz', publish(TABLES))])],
    ['an unreadable publish after a readable one', batchOf([post(`${API}/PublishXml`, publish(TABLES)), post(`${API}/PublishXml`, 'not json')])],
    ['elements at the bound over two parts', batchOf([post(`${API}/PublishXml`, publish(wide(half))), post(`${API}/PublishXml`, publish(wide(half)))])],
    ['elements past the bound over two parts', batchOf([post(`${API}/PublishXml`, publish(wide(half))), post(`${API}/PublishXml`, publish(wide(half + 1)))])],
    ['past the part bound', batchOf(Array.from({ length: limits.MAX_BATCH_PARTS + 1 }, (_, i) => patch(i)))],
    ['past the text bound', batchOf([{ ...patch(1), body: `{"layoutxml":"${'x'.repeat(limits.MAX_BATCH_TEXT)}"}` }])],
    ['not a batch', 'no boundary here'],
  ].map(([name, text]) => [name, { body: text, headers: HEADERS }, true]);
  const forms = [
    ['a batch as bytes', { body: bytesOf(ascii(batchOf([post(`${API}/PublishXml`, publish(TABLES))]))), headers: HEADERS }, true],
    ['a batch with no headers', { body: batchOf([patch(1)]) }, true],
    ['a batch whose header is spelled in lower case', { body: batchOf([patch(1)]), headers: { 'content-type': HEADERS['Content-Type'] } }, true],
    ['a batch as an object', { body: { a: 1 }, headers: HEADERS }, true],
    ['no request, as a batch', null, true],
  ];
  return [...lone, ...batches, ...forms];
}

function withholdVectors(mod, bytesOf) {
  const limits = { MAX_BATCH_TEXT: mod.MAX_BATCH_TEXT, MAX_BATCH_PARTS: mod.MAX_BATCH_PARTS, MAX_XML_ELEMENTS: mod.MAX_XML_ELEMENTS };
  const out = { limits, screens: [] };
  for (const [name, req, batch] of cases(bytesOf, limits)) {
    const calls = [];
    const kinds = {
      isPublishAll(path) { calls.push(['isPublishAll', path, this === kinds ? 'on kinds' : this === undefined ? 'bare' : 'other']); return /\/publishallxml$/.test(path); },
      isPublishXml(path) { calls.push(['isPublishXml', path, this === kinds ? 'on kinds' : this === undefined ? 'bare' : 'other']); return /\/publishxml$/.test(path); },
      // Withholds every table but `account`, which it reports twice, so the answer's own de-duplication shows.
      withhold(targets) { calls.push(['withhold', targets.slice(), this === kinds ? 'on kinds' : this === undefined ? 'bare' : 'other']); return targets.filter((t) => t !== 'account').concat(targets.includes('account') ? ['account', 'account'] : []); },
    };
    const all = function all() { calls.push(['all', this === undefined ? 'bare' : 'other']); return ['contoso_task', 'account']; };
    let answer;
    try {
      const result = mod.screenWithheldAll(req, batch, all, kinds);
      answer = Object.keys(result).sort().map((k) => [k, k === 'req' ? (result.req === req ? 'the request as it came' : 'another request') : result[k]]);
    } catch (err) {
      answer = ['threw', err.message];
    }
    out.screens.push([name, answer, calls]);
  }
  return out;
}

module.exports = { withholdVectors };
