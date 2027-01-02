'use strict'; // @test area=download layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A workspace written by the SHIPPED plugin (fixtures/shipped-declared-store: one committed group of each declared family and one
// chart unit with an attempt pending, written by helpers/shipped-declared-store-writer.js through the store API of the released
// plugin) reads, at the old path scripts/host/declared-form-io.js, exactly as the code before the move read it
// (fixtures/declared-store-read-shipped.json, recorded on that code by this file with DECLARED_STORE_READ_SHIPPED_RECORD=1).
// The same reads are made a second time with the store's codes handed as null: each store capability is taken only where it is
// used, so what never reads the codes (a non-store environment, an absent file, every family but the pending chart's, a form
// restore) answers the same, and the pending chart faults where it faulted before (a TypeError; the words differ: the engine names
// the missing port, PORT_MISSING, where Node read `null.pending`).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { copyFixture } = require('../helpers/digest-fixture-names.js');

const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const SOURCE = path.join(SORTED_TESTS_DIR, 'fixtures', 'shipped-declared-store');
// The store's real file name; the fixture keeps it under a shorter one (helpers/digest-fixture-names.js says why).
const STORE_FILE = 'managed-bindings.cd77119e0068d9c421c6992a2daeb0c67a7b9e57af16408bca264a8f67f81656.json';
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'declared-store-read-shipped.json');
const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FAMILIES = ['form', 'view', 'chart', 'dashboard', 'rule', 'bpf'];

const plain = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Map ? { map: [...x.entries()] } : x)));

async function answers(root, { nullCodes }) {
  const ws = path.join(root, 'ws');
  const empty = path.join(root, 'empty');
  copyFixture(SOURCE, ws, [STORE_FILE]);
  fs.mkdirSync(empty);
  const words = (s) => String(s).split(root).join('<root>').replace(/\\/g, '/');
  const outcome = async (fn) => {
    try {
      return { value: JSON.parse(words(JSON.stringify(plain(await fn())))) };
    } catch (e) {
      return { threw: JSON.parse(JSON.stringify({ name: e && e.name, code: e && e.code, message: words(e && e.message) })) };
    }
  };
  const bindingsPath = require.resolve(path.join(LIB, '..', 'host', 'managed-bindings.js'));
  const formIoPath = require.resolve(path.join(LIB, '..', 'host', 'declared-form-io.js'));
  const mb = require(bindingsPath);
  const codes = mb.CODES;
  delete require.cache[formIoPath];
  if (nullCodes) mb.CODES = null;
  let io;
  try {
    io = require(formIoPath);
  } finally {
    mb.CODES = codes;
    delete require.cache[formIoPath];
  }
  const file = fs.readdirSync(ws)[0];
  const args = { file: path.join(ws, file), environment: ENV, appUniqueName: APP, solutionUniqueName: SOL };
  const out = {
    verify: await outcome(() => io.readVerifyManifest({ workspaceDir: ws, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL })),
    verifyNotStore: await outcome(() => io.readVerifyManifest({ workspaceDir: ws, environment: 'not an environment', appUniqueName: APP, solutionUniqueName: SOL })),
    verifyAbsent: await outcome(() => io.readVerifyManifest({ workspaceDir: empty, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL })),
    fileAbsent: await outcome(() => io.readManagedFormFile({ ...args, file: path.join(empty, file) })),
    formRestore: await outcome(async () => {
      const spec = { forms: [] };
      const result = await io.restoreManagedForms({ sdk: {}, spec, ...args, validate: () => ({ ok: false, errors: ['refused'] }) });
      return { result, spec };
    }),
  };
  for (const family of FAMILIES) out[`file.${family}`] = await outcome(() => io.readManagedFormFile(args, family));
  return out;
}

test('a workspace the shipped plugin wrote reads as before the move; with the store codes handed as null only the pending unit faults, where it did', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'store-read-shipped-')));
  try {
    const got = {
      codes: await answers(path.join(root, 'codes'), { nullCodes: false }),
      nullCodes: await answers(path.join(root, 'null-codes'), { nullCodes: true }),
    };
    fs.rmSync(path.join(root, 'codes'), { recursive: true, force: true });
    if (process.env.DECLARED_STORE_READ_SHIPPED_RECORD === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 2)}\n`);
    const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    // Every family is committed, and the chart's pending unit is listed apart, as the shipped plugin wrote them.
    for (const family of FAMILIES) assert.equal(recorded.codes[`file.${family}`].value.groups.map.length, 1, family);
    assert.deepEqual(recorded.codes['file.chart'].value.pending.map((p) => p.key), ['contact/by city']);
    assert.equal(recorded.nullCodes['file.chart'].threw.name, 'TypeError');
    // The pending unit's fault keeps its kind and its place; its words are the engine's (the port it names), not V8's.
    const fault = got.nullCodes['file.chart'].threw;
    assert.equal(fault.name, 'TypeError');
    if (fault.code === 'PORT_MISSING') {
      assert.match(fault.message, /codes/);
      got.nullCodes['file.chart'] = recorded.nullCodes['file.chart'];
    }
    assert.deepEqual(got, recorded);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
