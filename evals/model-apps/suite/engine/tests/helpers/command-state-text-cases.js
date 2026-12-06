'use strict';
// The cases the checked words of a commandStates build are pinned on: what serviceAnswerText says of every problem under every kind of
// fact, well-formed or not, and what checkedDisplay says of an error before and after withCheckedDisplay marks it. Each case is made and
// run inside the realm that calls this — a Node realm, or the hosting worker's bare V8 (helpers/hosted-realm.js) — from the module it is
// handed, so the answers compare across realms as one JSON text. It requires nothing, so either realm can load it.

const PROBLEMS = [
  undefined, 'failed', 'write-refused', 'publish-refused', 'not-a-list', 'not-a-record', 'repeated-link', 'malformed-link', 'link-outside',
  'malformed-field', 'unplaceable', 'layer-ambiguous', 'unexpected', 'no-such-problem', 'toString',
];
const STATUSES = [undefined, 403, '403'];
const DATAVERSE_CODES = [undefined, '0X8004022A', 'bad'];
const SYSTEM_CODES = [undefined, 'ECONNRESET', 'econnreset'];
const FIELDS = [undefined, 'objectid', ['objectid', 'bogus', '@odata.etag'], 'secret'];

function said(run) {
  try { return { text: run() }; } catch (error) { return { threw: error && error.name }; }
}

function serviceAnswerCases(serviceAnswerText) {
  const out = [said(() => serviceAnswerText()), said(() => serviceAnswerText({})), said(() => serviceAnswerText(null))];
  for (const problem of PROBLEMS) {
    for (const status of STATUSES) {
      for (const dataverseCode of DATAVERSE_CODES) {
        for (const systemCode of SYSTEM_CODES) {
          for (const field of FIELDS) {
            const facts = { status, dataverseCode, systemCode, field };
            if (problem !== undefined) facts.problem = problem;
            out.push(said(() => serviceAnswerText(facts)));
          }
        }
      }
    }
  }
  return out;
}

function errorCases() {
  const coded = (message, code) => { const e = new Error(message); e.code = code; return e; };
  const frozen = Object.freeze(coded('frozen words', 'ECONNRESET'));
  return [
    ['plain', new Error('the service said this')],
    ['system code', coded('no answer', 'ECONNRESET')],
    ['lower-case code', coded('no answer', 'econnreset')],
    ['numeric code', coded('no answer', 42)],
    ['frozen', frozen],
    ['plain object', { message: 'object words', code: 'ARTIFACT_NOT_FOUND' }],
    ['no message', {}],
    ['text', 'a bare string'],
    ['null', null],
    ['undefined', undefined],
  ];
}

function displayCases({ withCheckedDisplay, checkedDisplay }) {
  const mark = Symbol.for('model-apps.command-state.checked-display');
  return errorCases().map(([name, error]) => {
    const before = said(() => JSON.stringify(checkedDisplay(error)));
    const returned = withCheckedDisplay(error, name === 'plain' ? 503 : 'HTTP 503');
    const after = said(() => JSON.stringify(checkedDisplay(error)));
    const own = error && typeof error === 'object';
    return {
      name,
      before,
      sameReturned: returned === error,
      after,
      keys: own ? Object.keys(error) : null,
      serialised: own ? JSON.stringify(error) : null,
      markBySharedKey: own && error[mark] ? JSON.stringify(error[mark]) : null,
    };
  });
}

/** @returns {string} the answers of `contract` (a module exporting serviceAnswerText, withCheckedDisplay, checkedDisplay), as one JSON text */
function runCommandStateTextCases(contract) {
  return JSON.stringify({ serviceAnswer: serviceAnswerCases(contract.serviceAnswerText), display: displayCases(contract) });
}

module.exports = { runCommandStateTextCases };
