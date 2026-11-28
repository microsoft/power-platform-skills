'use strict';
// The teardown command line with its plan on its OWN code (teardown-model-app.js `main({ olderPlan: true })`): today's plan, spawned as
// a maker runs the command line — the same arguments, preloads, token, socket and temporary folder — so a test can hold the engine's
// plan behind the same command line against it, case by case. Never a maker's entry: the command line's plan is the engine's.
const { main } = require('../../teardown-model-app.js');
const { emitResult } = require('../../lib/dataverse-auth.js');

main({ olderPlan: true }).catch((err) => emitResult(false, err));
