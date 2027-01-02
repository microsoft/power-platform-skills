'use strict'; // @test area=cli layer=entry kind=golden
// What create-connection-reference.js does when the platform answers it badly (helpers/write-faults-cases.js): each refusal, a dropped
// connection, an answer lost after the write was applied and a body cut off, on its lookup, on the create and on the create's read-back;
// a rerun after a lost create; a run killed with its create applied, then run again. Every case pins the output, the files and every
// request sent, and that no access token is printed.
const test = require('node:test');
const { ENV, fake, faultCase, eachAnswer, rerun, pinFaults } = require('../helpers/write-faults-cases.js');

const script = 'create-connection-reference.js';
const WEATHER = '/providers/Microsoft.PowerApps/apis/shared_msnweather';
const argv = [ENV, 'contoso_weather', WEATHER];
const withSolution = [...argv, '--connection-id', '0'.repeat(31) + '3', '--display-name', 'Weather', '--solution', 'ContosoSol'];
const org = fake('fake-connection-reference-preload.js');
// The fake mints a fresh id for each row it creates (randomUUID, as Dataverse would): only that id is replaced.
const normalize = [[/("connectionReferenceId":"|connectionreferences\()[0-9a-f-]{36}/g, '$1<new id>']];
const extra = { normalize };
const SHORT = ['500', 'drop', 'lost'];

const cases = [
  faultCase(script, 'create', argv, org, [], extra),
  faultCase(script, 'create-in-solution', withSolution, org, [], extra),
  ...eachAnswer(script, 'lookup', argv, org, { method: 'GET', path: '^/connectionreferences\\?' }, ['401', 'drop', 'broken'], extra),
  ...eachAnswer(script, 'create', argv, org, { method: 'POST', path: '^/connectionreferences' }, undefined, extra),
  ...eachAnswer(script, 'read-back', withSolution, org, { method: 'GET', path: '^/connectionreferences\\(' }, SHORT, extra),
  rerun(script, 'rerun-after-lost-create', argv, org, [{ method: 'POST', path: '^/connectionreferences', answer: 'lost' }], extra),
  rerun(script, 'rerun-after-killed-create', withSolution, org, [{ method: 'POST', path: '^/connectionreferences', answer: 'kill-after' }], extra),
];

test('create-connection-reference.js meets each answer the platform can give as its pin recorded', { timeout: 10 * 60 * 1000 }, () => pinFaults(script, cases, normalize));