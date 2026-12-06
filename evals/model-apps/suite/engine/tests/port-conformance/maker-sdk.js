'use strict';
// Conformance cases for the writer's `makerSdk` port (engine/ports/writer.js), for any host.
//
//   registerMakerSdkConformance(label, async () => ({ port }))
//
// load() answers the maker SDK module synchronously — the one object every call (a host loads it once), holding the factories the
// build makes SDKs and workspace stores with, and the SDK's error class its parts tell an SDK failure by.

const test = require('node:test');
const assert = require('node:assert/strict');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

function registerMakerSdkConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: makerSdk: ${name}`, async () => body(await makeFixture()));

  run('load() answers the SDK module at once, the same one every call', async ({ port }) => {
    assert.equal(typeof port.load, 'function');
    const sdk = port.load();
    assert.equal(isThenable(sdk), false);
    assert.equal(port.load(), sdk);
  });

  run('the module holds createMakerSdk, createNodeWorkspaceStorage and SdkError', async ({ port }) => {
    const sdk = port.load();
    for (const name of ['createMakerSdk', 'createNodeWorkspaceStorage', 'SdkError']) assert.equal(typeof sdk[name], 'function', name);
  });
}

module.exports = { registerMakerSdkConformance };
