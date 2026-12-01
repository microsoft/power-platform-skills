'use strict';
// The Node binding of page-turn-store: its logic is state/page-turn-store.js (bound for engine/state/), which takes its files as a port;
// this file hands it Node's (scripts/host/node/ports.js), with the caller's own `fs` when it passes one (tests), so every caller keeps
// the API it had. What the store does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const store = require('./state/page-turn-store.js');

const makeTurnBindingStore = (folder, { fs } = {}) => store.makeTurnBindingStore(folder, nodePorts({ fs }));
const appTurnsDir = (appDir) => store.appTurnsDir(appDir, nodePorts());
const appTurnStore = (appDir, opts) => makeTurnBindingStore(appTurnsDir(appDir), opts);

module.exports = { makeTurnBindingStore, appTurnStore, appTurnsDir };