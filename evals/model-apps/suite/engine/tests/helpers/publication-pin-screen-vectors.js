'use strict';
// The answers the create pin's screen gives over the writes a build meets while a pin is held: addresses read as the service reads
// them, a create of the pinned row, of another row, with no id or an unreadable body, a write of the row by id or by an alternate
// key, a body that names it, a change set carrying it, and a per-attempt pin passed once, asked again and told its answer. Plain data
// out, so the module's answers can be pinned as a golden and compared before and after it took its URL parser from its caller.

const PIN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OTHER_ID = '11111111-2222-4333-8444-555555555555';

const ADDRESSES = [
  'savedqueries',
  '/api/data/v9.2/savedqueries',
  'https://contoso.crm.dynamics.com/api/data/v9.2/SavedQueries',
  'https://contoso.crm.dynamics.com/api/data/v9.2/savedquer%69es(0A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D)',
  'https://contoso.crm.dynamics.com/api/data/v9.2/x/../savedqueries',
  'savedqueries%2525',
  'savedqueries%zz',
  'http://[bad',
  '',
  42,
  null,
  undefined,
  '$batch',
  '/api/data/v9.2/$batch/',
];

const URLS = ['https://contoso.crm.dynamics.com/api/data/v9.2/x?y=1#z', 'relative/path', '', null, undefined, 0, 'http://[bad', 'https://contoso.crm.dynamics.com'];

function pinOf({ perAttempt = false, answers = null } = {}) {
  return {
    collection: 'savedqueries',
    idField: 'savedqueryid',
    id: PIN_ID,
    compact: PIN_ID.replace(/-/g, ''),
    perAttempt,
    checked: false,
    matches: (body) => body.name === 'Draft',
    onAnswer: answers ? (answer) => { answers.push(answer); if (answer === 'throw') throw new Error('owner threw'); } : undefined,
  };
}

const json = (value) => JSON.stringify(value);
const PATH = '/api/data/v9.2/savedqueries';

const WRITES = [
  ['create of the pinned row', 'POST', PATH, json({ savedqueryid: PIN_ID, name: 'Draft' }), false],
  ['create of the pinned row, braces and case', 'POST', 'savedqueries', json({ savedqueryid: `{${PIN_ID.toUpperCase()}}`, name: 'Draft' }), false],
  ['create of the pinned row, other content', 'POST', PATH, json({ savedqueryid: PIN_ID, name: 'Other' }), false],
  ['create of the pinned row in a change set', 'POST', PATH, json({ savedqueryid: PIN_ID, name: 'Draft' }), true],
  ['create of another row', 'POST', PATH, json({ savedqueryid: OTHER_ID, name: 'Draft' }), false],
  ['create of another row naming the pinned one', 'POST', PATH, json({ savedqueryid: OTHER_ID, note: PIN_ID.replace(/-/g, '').toUpperCase() }), false],
  ['create naming no id', 'POST', PATH, json({ name: 'Draft' }), false],
  ['create with an unreadable body', 'POST', PATH, '{not json', false],
  ['create with an array body', 'POST', PATH, '[]', false],
  ['PATCH of the collection', 'PATCH', PATH, '{}', false],
  ['PATCH of the row', 'PATCH', `${PATH}(${PIN_ID})`, '{}', false],
  ['PATCH of the row by its id field', 'PATCH', `${PATH}(savedqueryid=${PIN_ID})`, '{}', false],
  ['PATCH of another row', 'PATCH', `${PATH}(${OTHER_ID})`, '{}', false],
  ['PATCH by an alternate key', 'PATCH', `${PATH}(name='x')`, '{}', false],
  ['DELETE below the row', 'DELETE', `${PATH}(${PIN_ID})/fetchxml`, '', false],
  ['write of another table naming the row', 'POST', `/api/data/v9.2/annotations/${PIN_ID}`, '', false],
  ['write whose JSON body names the row by an escape', 'POST', '/api/data/v9.2/annotations', '{"objectid":"\\u0030a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"}', false],
  ['write whose text body names the row', 'POST', '/api/data/v9.2/annotations', `id ${PIN_ID}`, false],
  ['write of another table', 'POST', '/api/data/v9.2/annotations', json({ subject: 'x' }), false],
  ['write with an empty body', 'POST', '/api/data/v9.2/annotations', '', false],
  ['address that could not be read', 'POST', undefined, '{}', false],
  ['body that could not be read', 'POST', PATH, null, false],
];

function batchOf(parts, boundary = 'batch_1') {
  const lines = [];
  for (const part of parts) {
    lines.push(`--${boundary}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '');
    lines.push(`${part.method} ${part.target} HTTP/1.1`, 'Content-Type: application/json', '', part.body || '');
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

const BATCHES = [
  ['reads only', batchOf([{ method: 'GET', target: `${PATH}(${PIN_ID})` }])],
  ['a create of another row', batchOf([{ method: 'POST', target: 'savedqueries', body: json({ savedqueryid: OTHER_ID, name: 'x' }) }])],
  ['a create of the pinned row', batchOf([{ method: 'POST', target: 'savedqueries', body: json({ savedqueryid: PIN_ID, name: 'Draft' }) }])],
  ['a nested batch', batchOf([{ method: 'POST', target: '/api/data/v9.2/$batch', body: '' }])],
  ['a PATCH of the row', batchOf([{ method: 'PATCH', target: `https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries(${PIN_ID})`, body: '{}' }])],
  ['an unreadable batch', 'no boundary here'],
];

function screenVectors(screen) {
  const out = {};
  out.pinPathOf = ADDRESSES.map((address) => [String(address), screen.pinPathOf(address) === undefined ? '<undefined>' : screen.pinPathOf(address)]);
  out.pathnameOf = URLS.map((url) => [String(url), screen.pathnameOf(url)]);
  out.headerValue = [
    screen.headerValue({ 'Content-Type': 'application/json' }, 'content-type'),
    screen.headerValue({ 'content-id': 7 }, 'content-id'),
    screen.headerValue({ 'x-a': null }, 'x-a'),
    screen.headerValue(null, 'x'),
    screen.headerValue('text', 'x'),
  ].map((v) => (v === undefined ? '<undefined>' : v));
  out.isReadMethod = ['GET', 'HEAD', 'get', 'POST', 'PATCH'].map((m) => screen.isReadMethod(m));
  out.isBatchPath = ['/api/data/v9.2/$batch', '$BATCH//', '/api/data/v9.2/$batchx', 'savedqueries'].map((p) => screen.isBatchPath(p));
  out.writes = WRITES.map(([name, method, path, text, inBatch]) => {
    const pin = pinOf();
    return [name, screen.screenPinnedWrite(pin, method, path, text, inBatch), pin.checked];
  });
  const batchPin = pinOf();
  out.batches = BATCHES.map(([name, text]) => [name, screen.screenPinnedBatch(batchPin, text, 'multipart/mixed; boundary=batch_1')]);
  out.batches.push(['a body that could not be read', screen.screenPinnedBatch(batchPin, null, 'multipart/mixed; boundary=batch_1')]);
  out.batchPinChecked = batchPin.checked;

  // A per-attempt pin: the first pass under a token, the same token again, another token, the pin with no token, and the teller
  // of the token's answer taken once (an owner that throws is not let change the reply).
  const answers = [];
  const pin = pinOf({ perAttempt: true, answers });
  const first = {};
  const second = {};
  const body = json({ savedqueryid: PIN_ID, name: 'Draft' });
  const perAttempt = [];
  perAttempt.push(['no teller before a pass', screen.answerTo(first)]);
  perAttempt.push(['first pass', screen.screenPinnedWrite(pin, 'POST', PATH, body, false, first)]);
  perAttempt.push(['same token again', screen.screenPinnedWrite(pin, 'POST', PATH, body, false, first)]);
  perAttempt.push(['same token, other address', screen.screenPinnedWrite(pin, 'POST', 'savedqueries', body, false, first)]);
  perAttempt.push(['another token', screen.screenPinnedWrite(pin, 'POST', PATH, body, false, second)]);
  perAttempt.push(['no token', screen.screenPinnedWrite(pin, 'POST', PATH, body, false)]);
  const teller = screen.answerTo(first);
  perAttempt.push(['teller is a function', typeof teller]);
  perAttempt.push(['teller taken once', screen.answerTo(first)]);
  perAttempt.push(['no teller for an unknown token', screen.answerTo(second)]);
  perAttempt.push(['no teller for a non-object', screen.answerTo('first')]);
  teller('ok');
  teller('throw');
  perAttempt.push(['answers told', answers.slice()]);
  // A pin with no onAnswer passes once under its token and has no teller.
  const quiet = pinOf({ perAttempt: true });
  const token = {};
  perAttempt.push(['quiet pin first pass', screen.screenPinnedWrite(quiet, 'POST', PATH, body, false, token)]);
  perAttempt.push(['quiet pin has no teller', screen.answerTo(token)]);
  // A pin not asked to be per-attempt ignores the token.
  const plainPin = pinOf();
  perAttempt.push(['plain pin with a token', screen.screenPinnedWrite(plainPin, 'POST', PATH, body, false, {})]);
  perAttempt.push(['plain pin again', screen.screenPinnedWrite(plainPin, 'POST', PATH, body, false, {})]);
  // A matches() that throws is a refusal.
  const throwing = { ...pinOf(), matches: () => { throw new Error('x'); } };
  perAttempt.push(['matches throws', screen.screenPinnedWrite(throwing, 'POST', PATH, body, false)]);
  out.perAttempt = perAttempt.map(([n, v]) => [n, v === undefined ? '<undefined>' : v]);
  out.more = moreVectors(screen);
  return out;
}

// What the screen answers past the shapes above, pinned before its URL parser and its byte reading were taken from its caller:
// addresses of other forms and hosts, values whose conversion to text throws, header tables of other shapes, writes and batches
// that name several targets, and a record held for a token across two pins.
const unreadable = { toString() { throw new Error('no text'); } };
const outcome = (fn) => {
  try {
    const value = fn();
    return value === undefined ? '<undefined>' : value;
  } catch (err) {
    return ['threw', err.message];
  }
};

const MORE_ADDRESSES = [
  ['upper-case scheme and host', 'HTTPS://Contoso.CRM.dynamics.com/API/data/v9.2/SavedQueries'],
  ['another host, absolute', `https://fabrikam.crm.dynamics.com/api/data/v9.2/savedqueries(${PIN_ID})`],
  ['another host, scheme-relative', '//fabrikam.example.org/api/data/v9.2/savedqueries'],
  ['a query and a fragment', 'savedqueries?$filter=name eq \'x\'#part'],
  ['backslashes', '\\api\\data\\v9.2\\savedqueries'],
  ['escaped dot segments', '%2e%2e/%2E%2e/savedqueries'],
  ['escaped braces around the id', `/api/data/v9.2/savedqueries(%7B${PIN_ID}%7D)`],
  ['an escaped NUL', 'savedqueries%00'],
  ['surrounding spaces and a tab', ' savedqueries\t '],
  ['another scheme', 'mailto:maker@contoso.com'],
  ['a data URL', 'data:,savedqueries'],
  ['an object that converts', { toString: () => '/api/data/v9.2/savedqueries' }],
  ['an object whose conversion throws', unreadable],
  ['false', false],
  ['NaN', NaN],
];

const MORE_URLS = [
  ['absolute path, no host', '/api/data/v9.2/savedqueries'],
  ['scheme-relative', '//fabrikam.example.org/api/data/v9.2/x'],
  ['upper-case scheme, dot segments', 'HTTPS://contoso.crm.dynamics.com/A/b/../c'],
  ['escapes are kept', 'https://contoso.crm.dynamics.com/savedquer%69es'],
  ['false', false],
  ['NaN', NaN],
  ['an object that converts', { toString: () => 'https://contoso.crm.dynamics.com/p' }],
  ['an object whose conversion throws', unreadable],
];

function moreVectors(screen) {
  const out = {};
  out.pinPathOf = MORE_ADDRESSES.map(([name, address]) => [name, outcome(() => screen.pinPathOf(address))]);
  out.pathnameOf = MORE_URLS.map(([name, url]) => [name, outcome(() => screen.pathnameOf(url))]);
  out.headerValue = [
    ['first of two spellings', outcome(() => screen.headerValue({ 'Content-Type': 'a', 'content-type': 'b' }, 'content-type'))],
    ['a name asked in upper case', outcome(() => screen.headerValue({ 'content-type': 'a' }, 'Content-Type'))],
    ['an array of pairs', outcome(() => screen.headerValue([['content-type', 'a']], 'content-type'))],
    ['a number value', outcome(() => screen.headerValue({ 'content-length': 0 }, 'content-length'))],
    ['an undefined value', outcome(() => screen.headerValue({ 'x-a': undefined }, 'x-a'))],
  ];
  out.writes = [
    ['lower-case POST of the collection', 'post', PATH, json({ savedqueryid: PIN_ID, name: 'Draft' }), false],
    ['create of the pinned row, id in upper case without braces', 'POST', PATH, json({ savedqueryid: PIN_ID.toUpperCase(), name: 'Draft' }), false],
    ['create whose id is a number', 'POST', PATH, json({ savedqueryid: 7 }), false],
    ['create of another row naming the pinned one in a nested key', 'POST', PATH, json({ savedqueryid: OTHER_ID, nested: { [PIN_ID]: 1 } }), false],
    ['create of another row naming two targets', 'POST', PATH, json({ savedqueryid: OTHER_ID, a: OTHER_ID, b: [OTHER_ID, 'x'] }), false],
    ['PATCH of the row by an upper-case id', 'PATCH', `${PATH}(${PIN_ID.toUpperCase()})`, '{}', false],
    ['PATCH of an unclosed key', 'PATCH', `${PATH}(${PIN_ID}`, '{}', false],
    ['POST to the row\'s collection with a trailing slash', 'POST', `${PATH}/`, json({ savedqueryid: OTHER_ID }), false],
    ['write whose body is a JSON string naming the row', 'PUT', '/api/data/v9.2/annotations(1)', json(PIN_ID), false],
  ].map(([name, method, path, text, inBatch]) => {
    const pin = pinOf();
    return [name, outcome(() => screen.screenPinnedWrite(pin, method, path, text, inBatch)), pin.checked];
  });
  const pin = pinOf();
  const several = batchOf([
    { method: 'GET', target: `${PATH}(${PIN_ID})` },
    { method: 'POST', target: 'savedqueries', body: json({ savedqueryid: OTHER_ID, name: 'x' }) },
    { method: 'PATCH', target: `/api/data/v9.2/savedqueries(${OTHER_ID})`, body: '{}' },
    { method: 'DELETE', target: `https://fabrikam.example.org/api/data/v9.2/savedqueries(${PIN_ID})` },
  ]);
  const otherOnly = batchOf([
    { method: 'POST', target: 'savedqueries', body: json({ savedqueryid: OTHER_ID, name: 'x' }) },
    { method: 'PATCH', target: `$1/name`, body: '{}' },
    { method: 'post', target: '/api/data/v9.2/annotations', body: json({ subject: 'x' }) },
  ]);
  out.batches = [
    ['several targets, the last of them the row on another host', outcome(() => screen.screenPinnedBatch(pin, several, 'multipart/mixed; boundary=batch_1'))],
    ['several targets, none the row', outcome(() => screen.screenPinnedBatch(pin, otherOnly, 'multipart/mixed; boundary=batch_1'))],
    ['no content type', outcome(() => screen.screenPinnedBatch(pin, otherOnly, undefined))],
    ['another boundary declared', outcome(() => screen.screenPinnedBatch(pin, otherOnly, 'multipart/mixed; boundary=batch_2'))],
    ['a part whose address could not be read', outcome(() => screen.screenPinnedBatch(pin, batchOf([{ method: 'PATCH', target: 'http://[bad', body: '{}' }]), 'multipart/mixed; boundary=batch_1'))],
  ];
  out.batchPinChecked = pin.checked;

  // One token passed by two per-attempt pins: the teller is the last pin's; each pin keeps its own first pass.
  const told = [];
  const one = { ...pinOf({ perAttempt: true }), onAnswer: (a) => told.push(['one', a]) };
  const two = { ...pinOf({ perAttempt: true }), onAnswer: (a) => told.push(['two', a]) };
  const token = {};
  const body = json({ savedqueryid: PIN_ID, name: 'Draft' });
  const record = [];
  record.push(['one passes', screen.screenPinnedWrite(one, 'POST', PATH, body, false, token)]);
  record.push(['two passes under the same token', screen.screenPinnedWrite(two, 'POST', PATH, body, false, token)]);
  const teller = screen.answerTo(token);
  record.push(['teller taken', typeof teller]);
  teller('answered');
  record.push(['told', told.slice()]);
  record.push(['one passes the token again after its teller was taken', screen.screenPinnedWrite(one, 'POST', PATH, body, false, token)]);
  record.push(['no teller again', screen.answerTo(token)]);
  record.push(['answerTo null', screen.answerTo(null)]);
  record.push(['answerTo undefined', screen.answerTo(undefined)]);
  record.push(['answerTo a function', screen.answerTo(() => {})]);
  out.record = record.map(([n, v]) => [n, v === undefined ? '<undefined>' : v]);
  return out;
}

// A request body read as text (bodyText) in each form a transport may hand it: text, the host's bytes (`bytesOf(numbers)`: a Buffer
// on Node, a Uint8Array where the host's bytes are those), a Uint8Array that is not the host's (`plainOf(numbers)`: on Node a plain
// Uint8Array; a host whose bytes ARE Uint8Arrays has none, and its row differs), other views, objects, nothing. Every text written
// as bytes here is spelled as its UTF-8 byte values, so a realm with no encoder makes the same bytes.
const ascii = (text) => Array.from(text, (c) => c.charCodeAt(0));
function bodyTextVectors(bodyText, bytesOf, plainOf) {
  return [
    ['string', bodyText('{"a":1}')],
    ['Buffer', bodyText(bytesOf([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xc3, 0xa9, 0x22, 0x7d]))],
    ['Buffer, invalid UTF-8', bodyText(bytesOf([0x7b, 0xff, 0x7d]))],
    ['Uint8Array', bodyText(plainOf([0x7b, 0x7d]))],
    ['null', bodyText(null)],
    ['undefined', bodyText(undefined)],
    ['number', bodyText(5)],
    ...[
      ['Buffer with a byte order mark', [0xef, 0xbb, 0xbf, 0x7b, 0x7d]],
      ['empty Buffer', []],
      ['Buffer, a lone continuation byte and a truncated sequence', [0x80, 0x61, 0xe2, 0x82]],
      ['Buffer, an overlong encoding', [0xc0, 0xaf, 0x61]],
      ['Buffer, an encoded surrogate', [0xed, 0xa0, 0x80, 0x61]],
      ['Buffer, past U+10FFFF', [0xf4, 0x90, 0x80, 0x80]],
      ['Buffer, a four-byte character', [0xf0, 0x9f, 0x98, 0x80]],
    ].map(([name, bytes]) => [name, bodyText(bytesOf(bytes))]),
    ['Buffer over part of a larger one', bodyText(bytesOf(ascii('xx{"a":1}yy')).subarray(2, 9))],
    ['ArrayBuffer', bodyText(new Uint8Array([0x7b, 0x7d]).buffer)],
    ['DataView', bodyText(new DataView(new Uint8Array([0x7b, 0x7d]).buffer))],
    ['Uint16Array', bodyText(new Uint16Array([0x7b]))],
    ['object', bodyText({ a: 1 })],
    ['array', bodyText(['{}'])],
    ['false', bodyText(false)],
    ['empty string', bodyText('')],
  ];
}

module.exports = { screenVectors, bodyTextVectors };
