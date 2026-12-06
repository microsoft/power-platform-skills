'use strict';
// What the managed create chain's library paths answer, read from them as they stand: every export's shape (for a function its name,
// arity, constructibility and whether it is natively async; for a value, its JSON), and the exact answers of the functions that decide
// a create without I/O — the projection hash a seal records, the identity an answer carries, the batch option, the approval token, the
// expected rows of an attempt. The golden (fixtures/managed-create-chain-pin.json) was written by `node <this file> --write` against
// the chain before it moved into engine/managed; it is never re-recorded to make a change pass.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const LIB = path.resolve(PLUGIN_ROOT, 'scripts', 'lib');
const HOST = path.resolve(PLUGIN_ROOT, 'scripts', 'host');
// A library module that moved, unchanged, to scripts/host/ is read there: the same module at its new path.
const libOrHost = (name) => (fs.existsSync(path.join(LIB, `${name}.js`)) ? path.join(LIB, `${name}.js`) : path.join(HOST, `${name}.js`));
const GOLDEN = path.resolve(__dirname, '..', 'fixtures', 'managed-create-chain-pin.json');
const MODULES = ['managed-create-set-scope', 'managed-create-batch', 'managed-create-transport', 'managed-create-context', 'creates-port',
  'stable-view-refusal', 'creates-stable-build', 'managed-standalone-fence', 'managed-checked-run', 'connection-inventory-refusals',
  'create-request-body'];

const AsyncFunction = (async () => {}).constructor;
function constructible(fn) {
  try {
    Reflect.construct(String, [], fn);
    return true;
  } catch {
    return false;
  }
}
function shapeOf(value) {
  if (typeof value === 'function') {
    return { type: 'function', name: value.name, length: value.length, constructible: constructible(value), async: value instanceof AsyncFunction };
  }
  if (value && typeof value === 'object') return { type: 'object', frozen: Object.isFrozen(value), json: JSON.stringify(value) };
  return { type: typeof value, json: JSON.stringify(value) };
}

// A thrown error as the golden keeps it: its class, code and message.
function settle(fn) {
  try {
    return { value: fn() };
  } catch (e) {
    return { threw: { name: e && e.name, code: e && e.code, message: e && e.message } };
  }
}
const json = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

const GUID = '5e4a0b1c-0000-4000-8000-000000000001';
const OTHER = '5e4a0b1c-0000-4000-8000-000000000002';
function answers() {
  const lib = (name) => require(libOrHost(name));
  const { sentProjection, answerOf } = lib('managed-create-transport');
  const { batchConfig } = lib('managed-create-batch');
  const { defaultApprovalToken, expectedOf, buildRowPlan, classifyRecovery, acceptSaved } = lib('managed-create-context');
  const expect = { table: 'customapis', key: 'customapiid', id: GUID, children: [] };
  const entity = `https://contoso.crm.dynamics.com/api/data/v9.2/customapis(${GUID})`;
  return json({
    sentProjection: [{}, { b: 1, a: 'x' }, { name: 'é\u2028', n: null, nested: { z: [1, { y: 2 }] } }, null].map((f) => settle(() => sentProjection(f))),
    answerOf: [
      { statusCode: 204, headers: { 'OData-EntityId': entity } },
      { statusCode: 204, headers: { 'odata-entityid': entity, Location: `https://contoso.crm.dynamics.com/api/data/v9.2/customapis(${OTHER})` } },
      { statusCode: 204, headers: { 'OData-EntityId': `${entity}, ${entity}` } },
      { statusCode: 201, headers: {}, body: Buffer.from(JSON.stringify({ customapiid: GUID })) },
      { statusCode: 201, headers: {}, body: JSON.stringify({ customapiid: GUID }) },
      { statusCode: 201, headers: {}, body: { customapiid: GUID } },
      { statusCode: 201, headers: {}, body: new Uint8Array(Buffer.from(JSON.stringify({ customapiid: GUID }))) },
      { statusCode: 201, headers: {}, body: `{"customapi\\u0069d":"${OTHER}","customapiid":"${GUID}"}` },
      { statusCode: 412, headers: {}, body: '{"error":{"code":"0x80040237","message":"x"}}' },
      { statusCode: 201, headers: { 'OData-EntityId': "https://contoso.crm.dynamics.com/api/data/v9.2/customapis(uniquename='a')" } },
      { error: new Error('socket hang up') },
    ].map((res) => settle(() => answerOf(res, expect))),
    batchConfig: [
      { apiBase: 'https://contoso.crm.dynamics.com/api/data/v9.0', solution: 'contoso' },
      { apiBase: 'https://contoso.crm.dynamics.com/api/data/v9.0', solution: null },
      { apiBase: 'https://CONTOSO.crm.dynamics.com/api/data/v9.0', solution: null },
      { apiBase: 'https://contoso.crm.dynamics.com:443/api/data/v9.0', solution: null },
      { apiBase: 'http://contoso.crm.dynamics.com/api/data/v9.0', solution: null },
      { apiBase: 'not a url', solution: null },
      { apiBase: 'https://contoso.crm.dynamics.com/api/data/v9.0?x=1', solution: null },
      { apiBase: 'https://contoso.crm.dynamics.com/api/data/v9.0' },
      null,
    ].map((cfg) => settle(() => batchConfig(cfg))),
    defaultApprovalToken: [['configuration', 'contoso_api', { kind: 'customApi', key: ['contoso_api', 'p1'], id: GUID }],
      ['configuration', 'contoso_api', { kind: 'customApi', key: 'contoso_api', id: GUID }], ['x', 'y', {}]].map((a) => settle(() => defaultApprovalToken(...a))),
    expectedOf: settle(() => expectedOf({ kind: 'customApi', key: 'contoso_api', id: GUID }, { rows: [] })),
    buildRowPlan: settle(() => buildRowPlan({ rows: [{ kind: 'customApi', key: 'contoso_api', id: GUID, fields: { name: 'a' } }] })),
    classifyRecovery: settle(() => classifyRecovery({ rows: [] }, { rows: [] }, {})),
    acceptSaved: [{ type: 'customApi', id: GUID }, {}].map((a) => settle(() => acceptSaved(a))),
  });
}

function shapes() {
  const out = {};
  for (const name of MODULES) {
    // A module whose library path was removed when it moved (nothing outside the tests required it there) is read where it moved.
    const at = libOrHost(name);
    const m = require(fs.existsSync(at) ? at : path.resolve(LIB, '..', '..', 'engine', 'managed', `${name}.js`));
    out[name] = Object.fromEntries(Object.keys(m).sort().map((k) => [k, shapeOf(m[k])]));
  }
  return out;
}

const read = () => ({ shapes: shapes(), answers: answers() });

if (require.main === module && process.argv.includes('--write')) {
  fs.writeFileSync(GOLDEN, `${JSON.stringify(read(), null, 2)}\n`);
}

module.exports = { GOLDEN, read };
