'use strict'; // @test area=build layer=unit kind=behaviour
// The create drivers' registry of configuration inputs is its instance's (engine/build/apply-create-drivers.js createApplyDrivers):
// the root's `selectedViewOf` knows an input only when the same instance's `createConfigurationInput` made it. The Node path
// (scripts/host/build-create-drivers.js) is ONE instance per process, as the module-level registry it replaced was, so every root of
// a Node process shares it; two instances a host composes do not, so one host's input is not another's. A host that leaves out a
// port an entrance takes is refused at that entrance, typed PORT_MISSING, with nothing made.

const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createApplyDrivers } = require('../../../../../../plugins/model-apps/engine/build/apply-create-drivers.js');
const NodeDrivers = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');

// The smallest parts createConfigurationInput admits, over a lease that is not ready: selecting through it is refused for the
// lease, so a refusal for the lease proves the registry knew the input, and one for the composition that it did not.
function inputParts() {
  const nothing = () => { throw new Error('not reached'); };
  return {
    run: { configurationWrite: nothing },
    view: { withScope: nothing },
    ready: () => false,
    solutionOf: nothing,
    terminal: { open: nothing },
    protectedContext: nothing,
    managed: false,
    plainCreates: nothing,
    select: nothing,
  };
}

const host = () => ({ checkedRunOf: () => null, protectedOperationSeam: () => null, protectedLeasePort: () => null });

test('the Node path is one registry: an input it made is known to its selectedViewOf', () => {
  const input = NodeDrivers.createConfigurationInput(inputParts());
  assert.throws(() => NodeDrivers.selectedViewOf(input), { code: TERMINAL_CODES.LEASE });
});

test('two instances keep their inputs apart', () => {
  const a = createApplyDrivers(host());
  const b = createApplyDrivers(host());
  const input = a.createConfigurationInput(inputParts());
  assert.throws(() => a.selectedViewOf(input), { code: TERMINAL_CODES.LEASE });
  assert.throws(() => b.selectedViewOf(input), (e) => e.code === TERMINAL_CODES.NOT_COMPOSED && /not a configuration input of this root/.test(e.message));
  assert.throws(() => b.managedSetOf(input), { code: TERMINAL_CODES.NOT_COMPOSED });
  assert.throws(() => NodeDrivers.selectedViewOf(input), { code: TERMINAL_CODES.NOT_COMPOSED });
});

test('a port left out is refused at the entrance that takes it, with nothing made', () => {
  const drivers = createApplyDrivers({ checkedRunOf: () => null, protectedLeasePort: () => null });
  let read = false;
  const parts = new Proxy(inputParts(), { get(target, key) { read = true; return target[key]; } });
  assert.throws(() => drivers.createConfigurationInput(parts), (e) => e.code === 'PORT_MISSING' && e.ports.includes('protectedOperationSeam'));
  assert.equal(read, false);
});
