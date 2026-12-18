'use strict';
// Two adapter constructors for impure.js wrappingPort, which the test lists as wrapping both and which calls only the first.
const createA = () => Object.freeze({ read: () => null });
const createB = () => Object.freeze({ read: () => null });

module.exports = { createA, createB };
