'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The in-memory environment of app.verify (helpers/verify-environment.js) held to the conformance cases of that port
// (port-conformance/verify-environment.js); scripts/tests/hosts/verify-environment-conformance.test.js runs the same cases on the Node port.
const { registerVerifyEnvironmentConformance } = require('./port-conformance/verify-environment.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');

const APP = '/memory/contoso-app';

registerVerifyEnvironmentConformance('memory', () => {
  const folders = { existing: `${APP}/.maker-workspace`, missing: `${APP}/none`, link: `${APP}/link` };
  const port = memoryVerifyEnvironment({}, { folders: [folders.existing], links: [folders.link] });
  return { port, folders, specPath: `${APP}/app-spec.json`, specFolder: APP, done() {} };
});
