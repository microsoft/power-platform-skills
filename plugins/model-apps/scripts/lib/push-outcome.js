'use strict';
// The Node binding of push-outcome: its logic is engine/managed/push-outcome.js, which reads URLs through a `url` port; this file makes
// its readers of a lost create over Node's (scripts/host/node/ports.js `url`, Node's WHATWG URL: the parse `new URL` gave them before
// the split), so every caller keeps the API it had. What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const engine = require('../../engine/managed/push-outcome.js');

const { unansweredCreateHalt, lostViewAnswer, viewCreatesIn } = engine.createPushOutcomeReaders({ url: nodePorts().url });
const { pushFailed, requireSuccessfulPush, reportPartialPush, sdkErrorOf, sdkWordsOf, viewRerunHalt, viewUnrecordedHalt, viewContinuationRefused, viewProofUnsaved, viewUnconfirmed, RESET_WORKSPACE } = engine;

// One object literal of names, in the order the module had before it was split: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape.
module.exports = { pushFailed, requireSuccessfulPush, reportPartialPush, sdkErrorOf, sdkWordsOf, unansweredCreateHalt, lostViewAnswer, viewRerunHalt, viewUnrecordedHalt, viewContinuationRefused, viewProofUnsaved, viewUnconfirmed, viewCreatesIn, RESET_WORKSPACE };
