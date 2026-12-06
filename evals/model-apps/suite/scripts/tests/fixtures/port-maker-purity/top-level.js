'use strict';
// Loaded by impure.js topLevelPort during its call, and does work when it loads: the probe must report it as the load's, by module.
const { readFileSync } = require('node:fs');

readFileSync(__filename);
const loadedAt = Date.now();
const home = process.env.HOME;

module.exports = { loadedAt, home };
