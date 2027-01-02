'use strict'; // @test area=engine-core layer=unit kind=behaviour
// A change set's refusal whose body came in chunks (engine/transport/grouped-answer.js), through the HTTP client the SDK is given: a refusal that is whole is
// handed on with the chunk framing off, exactly as the same refusal sent without it; every other answer is handed on byte for byte, and so stays unknown.
const { test } = require('node:test');
const assert = require('node:assert');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const JSON_BODY = '{"error":{"code":"0x80040220","message":"Le privil\u00e8ge manque."}}';
const L = (...lines) => lines.join('\r\n');
const REQUEST = L('--batch_b', 'Content-Type: multipart/mixed;boundary=changeset_c', '',
  ...[1, 2].flatMap((id) => ['--changeset_c', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '', `PATCH ${ORG}/api/data/v9.0/workflows(${id}) HTTP/1.1`, 'Content-Type: application/json', '', '{}']),
  '--changeset_c--', '--batch_b--', '');
const part = (rest, { id = 2, status = '403 Forbidden', headers = ['Content-Type: application/json', 'Transfer-Encoding: chunked'] } = {}) => L('--changesetresponse_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '', `HTTP/1.1 ${status}`, ...headers, '', rest);
const answer = (parts, { statusCode = 200, boundary = 'batchresponse_1', headers = {} } = {}) => ({ statusCode, headers: { 'content-type': `multipart/mixed; boundary=${boundary}`, ...headers },
  body: L('--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', ...parts, '--changesetresponse_1--', '--batchresponse_1--', '') });
const hex = (text) => Buffer.byteLength(text).toString(16);
const WHOLE = L(hex(JSON_BODY), JSON_BODY, '0', '', '');
const PLAIN = (statusCode) => answer([part(JSON_BODY, { headers: ['Content-Type: application/json'] })], { statusCode }).body;

async function through(scripted, request = REQUEST) {
  let sends = 0;
  const http = createAzHttpClient(ORG, { getToken: () => 'TOK', sleep: async () => {}, request: async () => { sends += 1; return scripted; } });
  const res = await http.postRaw(`${ORG}/api/data/v9.0/$batch`, request, { headers: { 'Content-Type': 'multipart/mixed;boundary=batch_b' } });
  assert.strictEqual(sends, 1, 'sent once');
  return res;
}

test('a whole refusal in chunks reads as the same refusal without them', async () => {
  for (const [what, scripted] of Object.entries({
    'one chunk': answer([part(WHOLE)]),
    'two chunks': answer([part(L('2', JSON_BODY.slice(0, 2), hex(JSON_BODY.slice(2)).toUpperCase(), JSON_BODY.slice(2), '0', '', ''))]),
    'one chunk, the last line break shared with the delimiter': answer([part(WHOLE.slice(0, -2))]),
    'a chunk extension and a terminal extension': answer([part(L(`${hex(JSON_BODY)} ; a = "b;c\\\""`, JSON_BODY, '00;end', '', ''))]),
    'two trailer fields': answer([part(L(hex(JSON_BODY), JSON_BODY, '0', 'X-Trace: 1', 'X-Other:', '', ''))]),
    'under the refusal\u2019s own outer status': answer([part(WHOLE)], { statusCode: 403 }),
    'a coding spelled in another case': answer([part(WHOLE, { headers: ['Content-Type: application/json', 'transfer-encoding:CHUNKED'] })]),
  })) {
    assert.strictEqual((await through(scripted)).body, PLAIN(scripted.statusCode), what);
  }
  const padded = (text) => text.replace(/^--(?:batch|changeset)response_1(?:--)?(?=\r\n)/gm, '$& \t');
  const loose = answer([part(WHOLE)]);
  assert.strictEqual((await through({ ...loose, body: padded(loose.body) })).body, padded(PLAIN(200)), 'delimiters padded with a space and a tab');
  const counted = answer([part(WHOLE)]);
  const read = await through({ ...counted, headers: { ...counted.headers, 'Content-Length': String(Buffer.byteLength(counted.body)) } });
  assert.strictEqual(read.headers['Content-Length'], String(Buffer.byteLength(read.body)), 'and the length it states is the new body\u2019s');
});

test('any other answer is handed on byte for byte', async () => {
  const chunkedIn = (stream, options) => answer([part(stream, options)]);
  for (const [what, scripted] of Object.entries({
    'a stream that is whole and carries a cut-off error': chunkedIn(L('9', '{"error":', '0', '', '')),
    'an error with no message': chunkedIn(L('c', '{"error":{}}', '0', '', '')),
    'a body that is no error': chunkedIn(L('2', '{}', '0', '', '')),
    'a stream with no last chunk': chunkedIn(L(hex(JSON_BODY), JSON_BODY)),
    'a stream cut after its last chunk\u2019s size': chunkedIn(L(hex(JSON_BODY), JSON_BODY, '0')),
    'a chunk longer than what follows': chunkedIn(L('200', JSON_BODY, '0', '', '')),
    'a chunk shorter than what follows': chunkedIn(L('2', JSON_BODY, '0', '', '')),
    'a size that is no number': chunkedIn(L('zz', JSON_BODY, '0', '', '')),
    'no stream at all': chunkedIn(''),
    'a trailer cut before its terminating blank line': chunkedIn(L(hex(JSON_BODY), JSON_BODY, '0', 'X-Trace: 1')),
    'a trailer without a field name': chunkedIn(L(hex(JSON_BODY), JSON_BODY, '0', ': 1', '', '')),
    'an unterminated quoted extension': chunkedIn(L(`${hex(JSON_BODY)};a="b`, JSON_BODY, '0', '', '')),
    'text after the stream': chunkedIn(`${WHOLE}more\r\n`),
    'a second coding': chunkedIn(WHOLE, { headers: ['Transfer-Encoding: gzip, chunked'] }),
    'the coding stated twice': chunkedIn(WHOLE, { headers: ['Transfer-Encoding: chunked', 'Transfer-Encoding: chunked'] }),
    'a length beside the coding': chunkedIn(WHOLE, { headers: ['Transfer-Encoding: chunked', `Content-Length: ${Buffer.byteLength(JSON_BODY)}`] }),
    'a success': chunkedIn(WHOLE, { status: '200 OK' }),
    'a throttled operation': chunkedIn(WHOLE, { status: '429 Too Many Requests' }),
    'a request timeout': chunkedIn(WHOLE, { status: '408 Request Timeout' }),
    'a failure of the service': chunkedIn(WHOLE, { status: '500 Internal Server Error' }),
    'an operation that was not sent': chunkedIn(WHOLE, { id: 3 }),
    'a second operation beside it': answer([part(WHOLE), part(JSON_BODY, { id: 1, headers: [] })]),
    'another boundary than the declared one': answer([part(WHOLE)], { boundary: 'batchresponse_2' }),
    'an outer status that is neither success nor the refusal\u2019s': answer([part(WHOLE)], { statusCode: 400 }),
    'an outer length that is not the body\u2019s': answer([part(WHOLE)], { headers: { 'content-length': '10' } }),
    'an answer cut before its closing delimiter': { ...answer([part(WHOLE)]), body: answer([part(WHOLE)]).body.replace('--batchresponse_1--\r\n', '') },
    'a delimiter with something after it': { ...answer([part(WHOLE)]), body: answer([part(WHOLE)]).body.replace('--changesetresponse_1\r\n', '--changesetresponse_1\u000b\r\n') },
  })) {
    const res = await through(scripted);
    assert.deepStrictEqual([res.status, res.body, res.headers], [scripted.statusCode, scripted.body, scripted.headers], what);
  }
});

// A refused operation takes only its own change set with it: beside a second one, or an operation of no change set, the refusal says nothing of what else was sent.
test('a refusal in chunks is not read for a request that is more than one change set', async () => {
  const second = L('--batch_b', 'Content-Type: multipart/mixed;boundary=changeset_d', '', '--changeset_d', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 3', '', `PATCH ${ORG}/api/data/v9.0/workflows(3) HTTP/1.1`, 'Content-Type: application/json', '', '{}', '--changeset_d--', '');
  const alone = L('--batch_b', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${ORG}/api/data/v9.0/WhoAmI HTTP/1.1`, '', '');
  const scripted = answer([part(WHOLE)]);
  for (const [what, request] of Object.entries({
    'a second change set after it': REQUEST.replace('--batch_b--', `${second}--batch_b--`),
    'a second change set before it': second + REQUEST,
    'an operation beside it': REQUEST.replace('--batch_b--', `${alone}--batch_b--`),
  })) {
    const res = await through(scripted, request);
    assert.deepStrictEqual([res.status, res.body], [200, scripted.body], what);
  }
});
