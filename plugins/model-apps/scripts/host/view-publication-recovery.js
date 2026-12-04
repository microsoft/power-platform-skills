'use strict';
// The Node binding of the recovery of a view publish an earlier run lost (engine/managed/view-publication-recovery.js holds it). It
// hands in this process's one managed feature contract (lib/managed-feature-contract.js, the binding of its single instance), read
// once as this module loads, as the recovery read it before it took the contract as a port.

const { viewPublicationRecovery } = require('../../engine/managed/view-publication-recovery.js');

const { visit } = viewPublicationRecovery({ contract: require('../lib/managed-feature-contract.js') });

module.exports = { visit };
