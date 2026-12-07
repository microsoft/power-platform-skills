'use strict';
// A test's stand-in for the write scope a build root's lease hands the configuration runtime (`ctx.write`, or a configuration
// port's `run`): `fn` is handed the configuration-write child a lease's scope hands, `{ dataverse: <a raw client> }`, with that
// client viewed through the send-once scope (host/configuration-transport.js withConfigurationWriteView), so every write sent
// through it is sent once, and the view ends when `fn` settles. There is no ambient send-once scope to open around `fn` instead.
const { withConfigurationWriteView } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');

function writeThroughChild(child, fn) {
  return withConfigurationWriteView((view) => fn(Object.freeze({ ...child, dataverse: view(child.dataverse) })));
}

module.exports = { writeThroughChild };
