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
  return out;
}

module.exports = { screenVectors };
