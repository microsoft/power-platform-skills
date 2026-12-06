'use strict';
// Run inside a worker_threads Worker with a small old-generation budget (promotion-package-memory.test.js): plans a promotion
// through the real entry (scripts/plan-app-promotion.js planFromFlags) and the vendored SDK, or encodes a package with the pure
// encoder, and posts what it saw. Environments are fakes that answer every GET 200 `{}`, an incomplete identity, so the SDK reads
// WhoAmI and RetrieveCurrentOrganization and refuses to verify (PROMOTION_VERIFICATION_UNAVAILABLE); nothing leaves the process.
const { workerData, parentPort } = require('node:worker_threads');
const crypto = require('node:crypto');

async function run({ kind, file, size }) {
  if (kind === 'encode') {
    const { encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) bytes[i] = (i * 2654435761) >>> 24;
    const text = encodeBase64(bytes);
    return { length: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex') };
  }
  const { planFromFlags } = require('../../../../../../plugins/model-apps/scripts/plan-app-promotion.js');
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const requests = [];
  const request = async ({ url, method }) => { requests.push(`${method} ${url}`); return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' }; };
  const token = 'x'.repeat(48);
  const client = (env) => createAzHttpClient(env, { getToken: () => token, request, sleep: async () => {} });
  const SOURCE = 'https://contoso-dev.crm.dynamics.com';
  const TARGET = 'https://contoso-test.crm.dynamics.com';
  const result = await planFromFlags({ 'source-env': SOURCE, 'target-env': TARGET, package: file, app: 'contoso_Tickets' }, { source: client(SOURCE), target: client(TARGET) });
  return { requests, ok: result.ok, code: result.error && result.error.code, applied: result.applied };
}

run(workerData).then((seen) => parentPort.postMessage({ seen }), (error) => parentPort.postMessage({ threw: String((error && error.code) || error) }));
