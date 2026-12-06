'use strict';
// Hand-built makers of an attempt's defaults for the writer's tests, one per member of a defaults contract (engine/ports/writer.js
// WRITER_DEFAULTS), each in its member's shape: a member that is a function (null) answers `made[name]`; a member that is a group of
// functions (the list of its methods) is an object whose every method answers `made[name][method]`. Every test that hands the
// composition makers of its own builds them here, so a member added to the contract — in either shape — is handed by all of them.

const assert = require('node:assert/strict');

// What each function of the makers answers: an object of its own, so an answer can be told from any other.
function madeFor(shapes) {
  return Object.fromEntries(Object.entries(shapes).map(([name, shape]) => [
    name,
    shape === null ? Object.freeze({ made: name }) : Object.freeze(Object.fromEntries(shape.map((method) => [method, Object.freeze({ made: `${name}.${method}` })]))),
  ]));
}

// The makers, frozen as a composition hands them.
function defaultsFor(shapes, made = madeFor(shapes)) {
  return Object.freeze(Object.fromEntries(Object.entries(shapes).map(([name, shape]) => [
    name,
    shape === null ? () => made[name] : Object.freeze(Object.fromEntries(shape.map((method) => [method, () => made[name][method]]))),
  ])));
}

// Each function of a taken copy answers what the makers it was taken from answer — called as the parts call it.
function assertMakes(shapes, given, made, where) {
  for (const [name, shape] of Object.entries(shapes)) {
    if (shape === null) assert.equal(given[name](), made[name], `${where}: ${name}`);
    else for (const method of shape) assert.equal(given[name][method](), made[name][method], `${where}: ${name}.${method}`);
  }
}

module.exports = { madeFor, defaultsFor, assertMakes };
