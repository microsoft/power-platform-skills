'use strict';
// Adapter constructors the fixture's makers wrap (makers.js), as a Node port key wraps its adapter (ports/files.js -> state-files.js).
const util = require('./util.js');

function createAdapter() { return Object.freeze({ read: () => util.adapterRead() }); }
function createChattyAdapter() { util.inAdapter(); return Object.freeze({}); }

module.exports = { createAdapter, createChattyAdapter };
