'use strict';
// The teardown command line on its older apply route (teardown-model-app.js runOlder: the route with no engine host), started as a maker
// starts the command line — the same arguments, preloads and working folder — by the route oracle's recorder (the teardown recordings'
// `source.entry`) and the both-route comparison's child. It ends a run as the entry's own guard does: a throw is emitted as a failed
// result. Never a maker's entry: no production module requires it or runOlder (teardown-older-entry.test.js pins that).
const { runOlder } = require('../../teardown-model-app.js');
const { emitResult } = require('../../lib/dataverse-auth.js');

function enterOlder() {
  return runOlder().catch((err) => emitResult(false, err));
}

if (require.main === module) enterOlder();
module.exports = { enterOlder };
