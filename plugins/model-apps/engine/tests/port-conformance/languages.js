'use strict';
// Conformance cases for the `languages` port (engine/ports/languages.js), for any host.
//
//   registerLanguagesConformance(label, async ({ reachable }) => ({ port, envUrl }))
//
// `reachable: true`: an environment whose base language is 1033 and which has 1033 and 3082 provisioned. `reachable: false`: one
// whose reads cannot be made (the host's choice of failure: a refused socket, an HTTP 503).

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLanguages, checkOrgLanguageCode, checkProvisionedLanguages } = require('../../ports/languages.js');

function registerLanguagesConformance(label, makeFixture) {
  const run = (name, reachable, body) => test(`${label}: languages: ${name}`, async () => body(await makeFixture({ reachable })));

  run('the port has the contract\'s shape', true, async ({ port }) => {
    assert.deepEqual(checkLanguages(port), []);
  });

  run('a reachable environment answers its base language and its provisioned languages, and reports no failed read', true, async ({ port, envUrl }) => {
    const failures = [];
    const base = await port.orgLanguageCode(envUrl, (why) => failures.push(why));
    assert.deepEqual(checkOrgLanguageCode(base), []);
    assert.equal(base, 1033);
    assert.deepEqual(failures, []);
    const provisioned = await port.provisionedLanguages(envUrl);
    assert.deepEqual(checkProvisionedLanguages(provisioned), []);
    assert.deepEqual([...provisioned].sort((a, b) => a - b), [1033, 3082]);
  });

  run('a read that cannot be made settles on null, never rejects, and tells failed(why) once, before it settles', false, async ({ port, envUrl }) => {
    const failures = [];
    let settled = false;
    const base = port.orgLanguageCode(envUrl, (why) => failures.push({ why, settled }));
    base.then(() => { settled = true; });
    assert.equal(await base, null);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].settled, false);
    assert.equal(typeof failures[0].why, 'string');
    assert.notEqual(failures[0].why, '');
    assert.equal(await port.orgLanguageCode(envUrl), null, 'without failed(why) the read is null too');
    assert.equal(await port.provisionedLanguages(envUrl), null);
  });
}

module.exports = { registerLanguagesConformance };
