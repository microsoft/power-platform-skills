'use strict'; // @test area=cli layer=entry kind=golden
// What provision-entities.js --apply does when the platform answers it badly (helpers/write-faults-cases.js), over the fake lifecycle
// environment, which models tables, columns, relationships and records being made: each refusal, a dropped connection, an answer lost
// after the write was applied and a body cut off, on its first read, on the solution's create, on the first table's create (every
// answer) and on the columns, relationships and records after it; a rerun after a lost table create; a run killed with a table create
// applied, then run again. Every case pins the output, the files and every request sent, and that no access token is printed.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const path = require('node:path');
const { ENV, fake, faultCase, eachAnswer, rerun, pinFaults } = require('./helpers/write-faults-cases.js');
const { copy } = require('./helpers/cli-case-kit.js');

const script = 'provision-entities.js';
const SPEC = path.resolve(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json');
const argv = ['--env', ENV, '--input', '@app/app-spec.json', '--apply'];
const sample = [...argv, '--sample-data'];
const org = fake('write-pin-lifecycle-org-preload.js');
// The fake mints the ids of what it makes (randomUUID, as Dataverse would): they are replaced wherever the output names one.
const normalize = [[/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>']];
const extra = { normalize, setup: (ctx) => copy(ctx, SPEC, 'app/app-spec.json') };

const cases = [
  faultCase(script, 'apply', argv, org, [], extra),
  faultCase(script, 'apply-sample-data', sample, org, [], extra),
  ...eachAnswer(script, 'first-read', argv, org, { path: "^/EntityDefinitions\\(LogicalName='solution'\\)" }, ['401', 'drop', 'broken'], extra),
  ...eachAnswer(script, 'solution-create', argv, org, { method: 'POST', path: '^/solutions$' }, ['500', 'drop', 'lost'], extra),
  ...eachAnswer(script, 'table-create', argv, org, { method: 'POST', path: '^/EntityDefinitions$', nth: 1 }, undefined, extra),
  ...eachAnswer(script, 'columns', argv, org, { method: 'POST', path: '^/\\$batch', nth: 1 }, ['lost'], extra),
  ...eachAnswer(script, 'relationship', argv, org, { method: 'POST', path: '^/RelationshipDefinitions', nth: 1 }, ['lost'], extra),
  ...eachAnswer(script, 'records', sample, org, { method: 'POST', path: 'CreateMultiple', nth: 1 }, ['500', 'lost'], extra),
  rerun(script, 'rerun-after-lost-table-create', argv, org, [{ method: 'POST', path: '^/EntityDefinitions$', nth: 1, answer: 'lost' }], extra),
  rerun(script, 'rerun-after-killed-table-create', argv, org, [{ method: 'POST', path: '^/EntityDefinitions$', nth: 2, answer: 'kill-after' }], extra),
  // A table create carried out and answered 204, the connection cut after the status: its answer is uncertain, so the table is read
  // back by its name and used because it matches the declaration.
  faultCase(script, 'table-create-cut', argv, org, [{ method: 'POST', path: '^/EntityDefinitions$', nth: 1, answer: 'cut' }], extra),
];

test('provision-entities.js --apply meets each answer the platform can give as its pin recorded', { timeout: 10 * 60 * 1000 }, () => pinFaults(script, cases, normalize));