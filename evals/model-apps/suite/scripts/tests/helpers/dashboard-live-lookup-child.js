'use strict';
// Replaces, after the dashboard library modules have loaded, the three sibling exports the recovery workspace looked up on its sibling
// modules at each call before the move (cli-failure.js authorizeFlag, dashboard-create-reopen.js rateLimitedWords, managed-bindings.js
// dashboardCreateAcknowledged) with getters answering probes, then asks host/dashboard-recovery-workspace.js unknownWrite for the words of
// an unconfirmed create. Prints the words of each case as JSON. A process of its own because the replacements are process-wide.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const recovery = require(path.join(lib, '..', 'host', 'dashboard-recovery-workspace.js'));
const reopen = require(path.join(lib, '..', '..', 'engine', 'features', 'dashboards', 'dashboard-create-reopen.js'));
const flags = require(path.join(lib, '..', 'host', 'cli-failure.js'));
const facts = require(path.join(lib, '..', 'host', 'managed-bindings.js'));
let limited = null;
let acknowledged = false;
Object.defineProperty(reopen, 'rateLimitedWords', { configurable: true, enumerable: true, get: () => () => limited });
Object.defineProperty(facts, 'dashboardCreateAcknowledged', { configurable: true, enumerable: true, get: () => () => acknowledged });
Object.defineProperty(flags, 'authorizeFlag', { configurable: true, enumerable: true, get: () => (what) => `--probe-approval ${what}` });
const id = '11111111-2222-3333-4444-555555555555';
const pending = {
  family: 'dashboard', root: { id }, baseGeneration: null, expected: { baseObservation: null, baseProofSha256: null }, sendWindow: { epoch: 1, possible: 1 },
  dashboardCreate: { acknowledged: false, dispatchToken: 'token', rootId: id, draftSha256: 'a'.repeat(64), sendEpoch: 1 },
};
const ask = () => recovery.unknownWrite({ key: 'board', store: { readGroup: () => ({ pending, effects: null }) } }, { id, create: true }, { status: 429 });
const out = {};
limited = { refused: true, words: 'review probe' };
out.rateLimited = ask();
limited = null;
acknowledged = true;
out.acknowledged = ask();
acknowledged = false;
out.approval = ask();
process.stdout.write(JSON.stringify(out));
