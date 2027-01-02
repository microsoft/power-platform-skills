'use strict';
// The App Specs that spec-check.js judges, each once, named by a digest of its text:
//   - every App Spec of the repository, changed copies of some of them, and the specs the suite was seen to use: what the contract's golden test is
//     made from (helpers/app-spec-contract-corpus.js);
//   - a table's sample rows over every kind of key and every way values and names repeat or are missing (helpers/sample-data-shapes.js), and here the
//     column types that has not, on a table that is there and on a new one.
const crypto = require('node:crypto');
const path = require('node:path');
const { TOOL } = require('./lists.js');

const helper = (name) => require(path.join(TOOL, '..', '..', 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', name));

const TYPES = { undeclared: [1, 2], Memo: ['a', 'b'], Decimal: [1.5, 2.5], Money: [10, 20], Boolean: [true, false] };
const PAIRS = { distinct: (a, b) => [a, b], repeated: (a) => [a, a], missing: (a) => [a, undefined] };

function moreSampleRows() {
  const out = [];
  for (const [type, two] of Object.entries(TYPES)) for (const values of Object.values(PAIRS)) for (const names of Object.values(PAIRS)) for (const existing of [true, false]) {
    const [codes, called] = [values(...two), names('One', 'Two')];
    out.push({
      solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' }, app: { name: 'Orders' },
      entities: [{
        schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', existing, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
        columns: type === 'undeclared' ? [] : [{ schemaName: 'contoso_code', displayName: 'Code', type }],
        alternateKeys: [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }],
      }],
      appShell: { areas: [{ label: 'Work', groups: [{ label: 'Orders', subAreas: [{ title: 'Orders', entity: 'contoso_order' }] }] }] },
      sampleData: { contoso_order: [0, 1].map((i) => ({ contoso_name: called[i], contoso_code: codes[i] })) },
    });
  }
  return out;
}

/** Map of id to text, in one order whatever the order the specs were found in. */
function specs() {
  const corpus = helper('app-spec-contract-corpus.js');
  const made = [...helper('sample-data-shapes.js').shapesWithVerdicts().map((s) => s.spec), ...moreSampleRows()].map((s) => JSON.stringify(s));
  const idOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
  return new Map([...new Set([...corpus.buildInputs(null, corpus.readCorpus()).specs, ...made])].map((text) => [idOf(text), text]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

module.exports = { specs };