'use strict';
// The routes of the publish route trace (helpers/publish-route-trace.js) that the route oracle's own scenario modules do not hold:
// each a command line (or, for a publish an SDK caller makes on its own, a driver of the SDK) started as a maker starts it, answered by
// a fake service. The build, rebuild, throttled publish, plan and teardown routes are the route oracle's scenarios themselves
// (fixtures/route-oracle/<operation>/scenarios.js); only the teardown's dry run is restated here, over the teardown scenario's environment.
const org = require('../../helpers/route-oracle-org.js');
const teardown = require('../route-oracle/teardown/scenarios.js');
const build = require('../route-oracle/build/scenarios.js');
const { createFakeAppsOrg } = require('../../helpers/fake-apps-org.js');

const ENV = org.ENVIRONMENT;
const PAGE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
// A refusal of the service in its own envelope: { "error": { "code": "0x80040216", "message": "..." } }
const UNAVAILABLE = org.odataError(503, '0x80040216', 'An unexpected error occurred.');
const PUBLISH_ONE = JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>' });

// The fake app service of scripts/apps.js (helpers/fake-apps-org.js), made once per run in the recording child: a request it does not
// model is left unanswered (the recorder then marks it unexpected), never answered with the fake's own 404.
function appsService() {
  return (req, shared) => {
    const fake = shared.apps || (shared.apps = createFakeAppsOrg({ origin: ENV, pages: [{ id: PAGE, name: 'Overview' }], baseLanguage: 1033 }));
    const unexpected = fake.unexpected.length;
    return Promise.resolve(fake.request({ url: req.url, method: req.method, headers: req.headers, body: req.text === '' ? undefined : req.text })).then((res) => (
      fake.unexpected.length !== unexpected ? null : { status: res.statusCode, headers: { ...(res.headers || {}) }, body: Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body === undefined ? '' : res.body) }
    ));
  };
}

const directPublish = (answer, plural = false) => ({
  entry: 'scripts/tests/helpers/publish-artifact-entry.js',
  argv: ['--env', ENV, ...(plural ? ['--plural'] : [])],
  cwd: '<run>/app',
  setup: org.setupSpec(org.spec(), { prior: {} }),
  answer,
});
const rawPublish = (answer) => ({
  entry: 'scripts/dataverse-request.js',
  argv: [ENV, 'POST', 'PublishXml', '--body', PUBLISH_ONE],
  cwd: '<run>',
  setup: () => {},
  answer: () => answer,
});

const scenarios = {
  'teardown-plan': { ...teardown.scenarios['no-debt'], entry: teardown.entry, argv: ['--env', ENV, '--spec', '@app-spec.json'], cwd: '<run>/app', facts: [] },
  'app-create-publish': {
    entry: 'scripts/apps.js',
    argv: ['create', '--env', ENV, '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', PAGE, '--unique-name', 'contoso_accountmetrics', '--publish'],
    cwd: '<run>',
    setup: () => {},
    answer: appsService(),
  },
  'dataverse-request-publish': rawPublish({ status: 204, headers: {}, body: '' }),
  'dataverse-request-publish-unavailable': rawPublish(UNAVAILABLE),
  'provision-apply': {
    entry: 'scripts/provision-entities.js',
    argv: ['--env', ENV, '--input', '@provision.json', '--apply'],
    cwd: '<run>/app',
    // The command's own input: the spec's solution and tables, and no relationship ({ solution, entities, relationships }). Each table
    // declares duplicate detection, which a new table does not have: the flag is written, and the table published (publishChangedDefinitions).
    setup: org.setupSpec(org.spec(), { files: { 'provision.json': JSON.stringify({ solution: org.spec().solution, entities: org.spec().entities.map((e) => ({ ...e, duplicateDetectionEnabled: true })), relationships: [] }) } }),
    answer: org.answerWith({}),
  },
  'direct-publish': directPublish(org.answerWith({})),
  'direct-publish-unavailable': directPublish(org.answerWith({ inject: [{ op: /^POST \/PublishXml$/, answer: UNAVAILABLE }] })),
  'direct-publish-plural': directPublish(org.answerWith({}), true),
  'direct-publish-plural-unavailable': directPublish(org.answerWith({ inject: [{ op: /^POST \/PublishXml$/, answer: UNAVAILABLE }] }), true),
  // The throttled publish of the build route (route-oracle/build `publish-throttled`) as an older release meets it, for the three-way
  // trace (helpers/publish-route-three-way.js). The fault is the same — the build's final, combined publish of its tables and its app
  // answered 429 with Retry-After: 1 — but that release publishes one thing fewer before it (it has no dashboard publish), so its
  // final publish is the fourth PublishXml, not the fifth. Its answer is the build scenarios' own 429 (CONFIGURATION_ANSWERS).
  'publish-throttled-release': {
    ...build.scenarios['publish-throttled'],
    entry: build.entry,
    answerTurn: build.answerTurn,
    answer: org.answerWith({ inject: [{ op: /^POST \/PublishXml$/, call: 4, answer: org.odataError(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' }) }] }),
  },
};

module.exports = { operation: 'publish-route-trace', route: 'product', scenarios };
