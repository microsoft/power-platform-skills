'use strict'; // @test area=hosts layer=unit kind=behaviour
// The `receipts` port of the configuration create receipt, run against both implementations: Node's (scripts/host/node/ports/receipts.js,
// over the `files` of scripts/host/node/ports.js) and the in-memory one. The contract itself is helpers/receipts-port-contract.js.
// And the receipt's factory refuses a host that leaves out any port it takes, by name, before it touches one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { receiptsContract } = require('../helpers/receipts-port-contract.js');
const { createMemoryStatePorts } = require('../helpers/memory-state-ports.js');
const { createMemoryReceipts } = require('../helpers/memory-receipts.js');
const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
const { receiptsPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/receipts.js');
const { createConfigurationCreateState } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-state.js');

receiptsContract(test, 'node receipts', () => ({ files: nodePorts().files, receipts: receiptsPort(), root: makeTempDir('receipts-port-') }));
receiptsContract(test, 'memory receipts', () => {
  const { files, root } = createMemoryStatePorts();
  return { files, receipts: createMemoryReceipts(files), root };
});

test('the create receipt refuses a missing port, or one missing a method, before it calls anything', () => {
  const calls = [];
  // Every method of every port records its call: a refusal must leave this empty.
  const spy = (port) => Object.fromEntries(Object.entries(port).map(([key, value]) => [key, typeof value === 'function' ? (...args) => { calls.push(key); return value(...args); } : value]));
  const mem = createMemoryStatePorts();
  const full = { ...mem.ports, receipts: createMemoryReceipts(mem.files) };
  for (const name of ['files', 'locks', 'url', 'redact', 'entropy', 'receipts']) {
    const ports = Object.fromEntries(Object.entries(full).filter(([key]) => key !== name).map(([key, port]) => [key, spy(port)]));
    assert.throws(() => createConfigurationCreateState(ports), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.length > 0 && e.ports.every((p) => p === name || p.startsWith(`${name}.`)), name);
  }
  const { probe, ...noProbe } = full.receipts;
  assert.ok(probe);
  assert.throws(() => createConfigurationCreateState({ ...full, receipts: noProbe }), (e) => e.code === 'PORT_MISSING' && e.ports.join() === 'receipts.probe');
  assert.deepEqual(calls, []);
});
