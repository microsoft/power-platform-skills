'use strict';
// Valid create-one journal values (schema 2, engine/journal/entry-state.js) for the run-record tests, so a test that is
// about the record is not refused for an entry the engine does not understand. `dispatches` defaults to the list the
// phase implies when every request was answered; a test that is about an outstanding request passes its own.

const shaOf = (c) => String(c).repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, 'a');

function defaultDispatches(phase, at) {
  const create = (status = 'answered') => ({ n: 1, op: 'create', at, status });
  const publish = (status = 'answered') => ({ n: 2, op: 'publish', at, status });
  return {
    begun: [],
    sending: [create('outstanding')],
    created: [create()],
    'publish-dispatched': [create(), publish('outstanding')],
    published: [create(), publish()],
  }[phase];
}

function entryValue(phase, { kind = 'view', id = 'id-a', entity = 'contoso_a', sha = 'a', at = 1, dispatches } = {}) {
  return { schemaVersion: 2, kind, id, expectedSha256: shaOf(sha), entity, phase, dispatches: dispatches || defaultDispatches(phase, at) };
}

// A plan entry for admission, and a plan of several.
const planned = (key, extra = {}) => ({ key, kind: 'view', entity: 'contoso_a', ...extra });
const planOf = (...keys) => ({ creates: keys.map((k) => planned(k)) });

module.exports = { entryValue, shaOf, planned, planOf };
