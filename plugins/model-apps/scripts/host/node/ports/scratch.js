'use strict';
// The `scratch` key of the Node ports: a throwaway folder for a run that keeps nothing (scratch.js says how it is made and removed).
// scripts/host/node/ports.js does NOT compose this key, on purpose: the folder comes from host/temp-workspace.js, which makes it private
// with icacls on Windows (child_process), and every module that requires ports.js would then reach child_process, which none of them
// did. A library binding that needs a scratch folder requires this module, and reaches that I/O through it alone.
const { createNodeScratch } = require('../scratch.js');

function scratchPort() {
  return createNodeScratch();
}

module.exports = { scratchPort };
