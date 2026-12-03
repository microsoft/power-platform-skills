'use strict'; // @test area=cli layer=entry kind=golden
// What apps.js create does when the platform answers it badly (helpers/write-faults-cases.js): each refusal, a dropped connection, an
// answer lost after the write was applied and a body cut off, on its first read, on the app's create and on the writes after it; a rerun
// after a lost create, with and without a unique name of the maker's; a run killed with its create applied, then run again; and a
// create with no Azure CLI. Every case pins the output, the files and every request sent, and that no access token is printed.
const test = require('node:test');
const { ENV, fake, faultCase, eachAnswer, rerun, pinFaults } = require('./helpers/write-faults-cases.js');

const script = 'apps.js';
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const argv = ['create', '--env', ENV, '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', PAGE_A, '--page-id', PAGE_B, '--publish'];
const named = [...argv, '--unique-name', 'account_metrics'];
const org = fake('fake-apps-org-preload.js', { FAKE_APPS_ORG: JSON.stringify({ pages: [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }], baseLanguage: 1033 }) });
// The ids of what the run makes (the app's, made here, and the rows the fake mints) and the unique name's random suffix are fresh each
// run: those are replaced, the pages' ids the case passes are kept. (The requests' ids are renamed by the recorder.)
const normalize = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (id === PAGE_A || id === PAGE_B ? id : '<new id>')],
  [/(account_metrics)_[0-9a-f]{8}\b/g, '$1_<suffix>'],
];
const extra = { normalize };
const SHORT = ['500', 'drop', 'lost'];

const cases = [
  faultCase(script, 'create', argv, org, [], extra),
  ...eachAnswer(script, 'first-read', argv, org, { path: "^/EntityDefinitions\\(LogicalName='solution'\\)" }, ['401', 'drop', 'broken'], extra),
  ...eachAnswer(script, 'app-create', argv, org, { method: 'POST', path: '^/appmodules$' }, undefined, extra),
  ...eachAnswer(script, 'sitemap-create', argv, org, { method: 'POST', path: '^/sitemaps' }, SHORT, extra),
  ...eachAnswer(script, 'solution-component', argv, org, { method: 'POST', path: '^/AddSolutionComponent', nth: 1 }, SHORT, extra),
  ...eachAnswer(script, 'publish', argv, org, { method: 'POST', path: '^/PublishXml' }, SHORT, extra),
  rerun(script, 'rerun-after-lost-create', argv, org, [{ method: 'POST', path: '^/appmodules$', answer: 'lost' }], extra),
  rerun(script, 'rerun-after-lost-create-named', named, org, [{ method: 'POST', path: '^/appmodules$', answer: 'lost' }], extra),
  rerun(script, 'rerun-after-killed-create', named, org, [{ method: 'POST', path: '^/appmodules$', answer: 'kill-after' }], extra),
  { script, id: 'create-no-az', argv },
];

test('apps.js create meets each answer the platform can give as its pin recorded', { timeout: 10 * 60 * 1000 }, () => pinFaults(script, cases, normalize));