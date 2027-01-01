'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The body of a `$batch` answer whose operations' text is not UTF-8 is handed on as the bytes that came (engine/transport/grouped-answer.js groupedBody), by both
// sockets the SDK's client can be given: decoded, an FF reads as the U+FFFD a server may have sent, and a damaged answer as a refusal of rows that were saved.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { makeRequest } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TYPE = 'multipart/mixed; boundary=batchresponse_1';
const answer = (message, header = Buffer.from('1')) => Buffer.concat([Buffer.from(['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', '--changesetresponse_1',
  'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', 'HTTP/1.1 403 Forbidden', 'X-Reason: '].join('\r\n')), header,
Buffer.from('\r\nContent-Type: application/json\r\n\r\n{"error":{"code":"0x80040220","message":"'), message, Buffer.from('"}}\r\n--changesetresponse_1--\r\n--batchresponse_1--\r\n')]);
const FF = Buffer.from([0xff]);

// One request of the client over `socket`, whose peer answers `bytes` with no Content-Length, as the service does.
async function sent(socket, bytes, { status = 200, path = '$batch', headers = { 'Content-Type': TYPE } } = {}) {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(status, headers); res.write(bytes); res.end(); }); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const local = `http://127.0.0.1:${server.address().port}`;
  try {
    const send = socket === 'node' ? nodeTransport(local).request : makeRequest;
    const client = createAzHttpClient(ORG, { getToken: () => 'opaque-token-0123456789abcdef', sleep: async () => {}, request: (options) => send({ ...options, url: options.url.replace(ORG, local) }) });
    return await (path === '$batch' ? client.postRaw(`${ORG}/api/data/v9.0/$batch`, '--batch_b\r\n', { headers: { 'Content-Type': 'multipart/mixed;boundary=batch_b' } }) : client.get(`${ORG}/api/data/v9.0/${path}`));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

for (const socket of ['node', 'makeRequest']) {
  test(`${socket}: a grouped answer whose error message is not UTF-8 is handed on as its bytes, under a success and under a refusal`, async () => {
    for (const status of [200, 403]) {
      const bytes = answer(FF);
      const { body } = await sent(socket, bytes, { status });
      assert.ok(body instanceof Uint8Array, `HTTP ${status}`);
      assert.deepStrictEqual(Buffer.from(body), bytes, `HTTP ${status}: every byte that came`);
    }
  });
  test(`${socket}: a token the damaged answer repeats is taken out of the bytes of a refusal`, async () => {
    const { body } = await sent(socket, answer(Buffer.concat([FF, Buffer.from(' opaque-token-0123456789abcdef')])), { status: 403 });
    assert.ok(!Buffer.from(body).includes('opaque-token'), Buffer.from(body).toString('utf8'));
  });
  test(`${socket}: any other answer stays the text it was`, async () => {
    for (const [what, bytes, options] of [
      ['plain text', answer(Buffer.from('No.'))],
      ['a U+FFFD the server sent', answer(Buffer.from('\ufffd'))],
      ['an octet of a header value, which may be any (RFC 9110 section 5.5)', answer(Buffer.from('No.'), Buffer.from([0xe9]))],
    ]) {
      assert.strictEqual((await sent(socket, bytes, options)).body, bytes.toString('utf8'), what);
    }
    const row = Buffer.concat([Buffer.from('{"name":"caf'), FF, Buffer.from('"}')]);
    assert.deepStrictEqual((await sent(socket, row, { path: 'accounts(1)', headers: { 'Content-Type': 'application/json' } })).body, { name: 'caf\ufffd' }, 'a row read is no grouped answer');
  });
}
