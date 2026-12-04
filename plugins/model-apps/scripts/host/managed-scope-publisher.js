'use strict';
// The Node binding of the build's managed table publisher (engine/managed/managed-scope-publisher.js holds it). It hands in this
// process's one managed feature contract (lib/managed-feature-contract.js, the binding of its single instance), read once as this
// module loads, as the publisher read it before it took the contract as a port: every publisher a Node build makes runs on that
// one instance, so its halt-once memory and the pins of a second attempt are the ones the rest of the build shares.

const { managedScopePublisher } = require('../../engine/managed/managed-scope-publisher.js');

const { createManagedTablePublisher } = managedScopePublisher({ contract: require('../lib/managed-feature-contract.js') });

module.exports = { createManagedTablePublisher };
