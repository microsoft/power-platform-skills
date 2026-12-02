'use strict';
// Moved to engine/managed/final-outcome-veto.js (the one choke point that reads a typed SDK's push answers and vetoes a final one).
// This path binds it for any library caller that still requires it here, with the same function, so a caller holding either path
// marks and reads the same SDK.
const { vetoFinalPushes } = require('../../engine/managed/final-outcome-veto.js');

module.exports = { vetoFinalPushes };