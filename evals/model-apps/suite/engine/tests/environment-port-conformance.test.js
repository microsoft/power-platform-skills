'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The in-memory `environment` port (helpers/memory-environment.js) held to the conformance cases of the Web API request port
// (port-conformance/environment.js); scripts/tests/environment-port-conformance.test.js runs the same cases on the Node port.
const { registerEnvironmentConformance } = require('./port-conformance/environment.js');
const { createMemoryEnvironment } = require('./helpers/memory-environment.js');

registerEnvironmentConformance('memory', (options) => {
  const port = createMemoryEnvironment(options);
  return { port, wire: port.wire, waits: port.waits };
});