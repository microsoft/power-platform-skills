'use strict';
// Scenarios for the managed download's membership check (solutionMembershipCheck): what a restore accepts a row on, given what
// the solution's components and the table's metadata answer. Each scenario is a scripted SDK that records every read it is asked
// for, so a golden pins both the answers (null | 'not-in-solution' | 'membership-unknown') and the reads in their order. Plain
// JavaScript with no host API, so the same scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js).

const SOLUTION_ID = '0c5b1e7a-2d4f-4a6b-9c1d-3e5f7a9b1c2d';
const ACCOUNT_ID = '70816501-edb9-4740-a16c-6a5efbc05d84';
const CONTACT_ID = '608861bc-50a4-4c5f-a02c-21fe1943e2cf';
const VIEW_ID = 'a1d1e2a3-0000-4000-8000-000000000001';
const CHART_ID = 'a1d1e2a3-0000-4000-8000-000000000002';
const FORM_ID = 'a1d1e2a3-0000-4000-8000-000000000003';
const OTHER_ID = 'a1d1e2a3-0000-4000-8000-000000000004';

const solutionRow = [{ solutionid: SOLUTION_ID }];
const row = (objectid, componenttype, rootcomponentbehavior) => ({ objectid, componenttype, rootcomponentbehavior });
const entity = (MetadataId, EntitySetName) => ({ status: 200, body: { MetadataId, EntitySetName } });

// `solutions` / `components`: rows, 'throw' (the read rejects) or 'not-array'; `entities`: by lower-case logical name, the
// EntityDefinitions answer ('throw' rejects). `checks`: [componentId, componentType, table] in order.
const SCENARIOS = [
  { name: 'a view held by its own row', components: [row(VIEW_ID, 26, 0)], checks: [[VIEW_ID, 26, 'account'], [VIEW_ID.toUpperCase(), '26', 'account']] },
  { name: 'a view held through its table held whole', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: entity(ACCOUNT_ID, 'accounts') }, checks: [[VIEW_ID, 26, 'account'], [CHART_ID, 59, 'Account'], [FORM_ID, 60, ' ACCOUNT ']] },
  { name: 'the whole table answered as a string behaviour and a braced id', components: [row(`{${ACCOUNT_ID.toUpperCase()}}`, '1', '0')], entities: { account: entity(`{${ACCOUNT_ID}}`, 'accounts') }, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the table held as a shell does not vouch', components: [row(ACCOUNT_ID, 1, 1)], entities: { account: entity(ACCOUNT_ID, 'accounts') }, checks: [[VIEW_ID, 26, 'account'], [ACCOUNT_ID, 1, undefined]] },
  { name: 'a null behaviour is not a whole table', components: [row(ACCOUNT_ID, 1, null), row(CONTACT_ID, 1, '')], entities: { account: entity(ACCOUNT_ID, 'accounts') }, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'another table held whole', components: [row(CONTACT_ID, 1, 0)], entities: { account: entity(ACCOUNT_ID, 'accounts') }, checks: [[VIEW_ID, 26, 'account'], [CHART_ID, 59, 'account']] },
  { name: 'the table cannot be resolved (404)', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: { status: 404, body: null } }, checks: [[VIEW_ID, 26, 'account'], [CHART_ID, 59, 'account']] },
  { name: 'the table answers no MetadataId', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: entity('not-a-guid', 'accounts') }, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the table answers no entity set', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: entity(ACCOUNT_ID, '') }, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the table read rejects', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: 'throw' }, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'no table given', components: [row(ACCOUNT_ID, 1, 0)], checks: [[VIEW_ID, 26, undefined], [VIEW_ID, 26, '']] },
  { name: 'a kind no table vouches for', components: [row(ACCOUNT_ID, 1, 0)], entities: { account: entity(ACCOUNT_ID, 'accounts') }, checks: [[OTHER_ID, 29, 'account'], [OTHER_ID, 'x', 'account']] },
  { name: 'nothing in the solution', components: [], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'rows without a type or id are skipped', components: [row(null, 26, 0), row(VIEW_ID, null, 0), row(VIEW_ID, '', 0), row(VIEW_ID, -26, 0), null], checks: [[VIEW_ID, 26, undefined]] },
  { name: 'the solution is not found', solutions: [], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the solution id is no GUID', solutions: [{ solutionid: "x' or 1 eq 1" }], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the solution read rejects', solutions: 'throw', checks: [[VIEW_ID, 26, 'account'], [CHART_ID, 59, 'account']] },
  { name: 'the components read rejects', components: 'throw', checks: [[VIEW_ID, 26, 'account']] },
  { name: 'the components answer no list', components: 'not-array', checks: [[VIEW_ID, 26, 'account']] },
  { name: 'a restricted solution is never read', solutionUniqueName: 'Default', components: [row(VIEW_ID, 26, 0)], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'no solution name', solutionUniqueName: '', components: [row(VIEW_ID, 26, 0)], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'a quoted solution name', solutionUniqueName: "contoso's", components: [row(VIEW_ID, 26, 0)], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'no component types', componentTypes: [], components: [row(VIEW_ID, 26, 0)], checks: [[VIEW_ID, 26, 'account']] },
  { name: 'component types as strings, repeated, one not a number', componentTypes: ['59', 59, 'x', 26], components: [row(CHART_ID, 59, 0)], checks: [[CHART_ID, 59, 'account']] },
  { name: 'types without a table subcomponent', componentTypes: [29], components: [row(OTHER_ID, 29, 0)], checks: [[OTHER_ID, 29, 'account']] },
  { name: 'an SDK with no reader', noReader: true, checks: [[VIEW_ID, 26, 'account']] },
  { name: 'no SDK', nullSdk: true, checks: [[VIEW_ID, 26, 'account']] },
];

function sdkOf(scenario, reads) {
  if (scenario.nullSdk) return null;
  const answer = (value, what) => {
    if (value === 'throw') return Promise.reject(new Error(`${what} failed`));
    if (value === 'not-array') return Promise.resolve({ value: [] });
    return Promise.resolve(value);
  };
  const dataverse = {
    get(url) {
      reads.push(['get', url]);
      const m = /LogicalName='([^']*)'/.exec(url);
      const entry = scenario.entities && m ? scenario.entities[m[1]] : undefined;
      if (entry === 'throw') return Promise.reject(new Error('metadata read failed'));
      return Promise.resolve(entry === undefined ? { status: 404, body: null } : entry);
    },
  };
  if (scenario.noReader) return { dataverse };
  return {
    dataverse,
    queryRecords(entitySet, options) {
      reads.push(['query', entitySet, JSON.stringify(options)]);
      if (entitySet === 'solution') return answer(scenario.solutions === undefined ? solutionRow : scenario.solutions, 'solution');
      return answer(scenario.components === undefined ? [] : scenario.components, 'components');
    },
  };
}

// Every scenario through `solutionMembershipCheck`: { name, answers, reads } — an answer that throws is recorded as its error.
async function membershipAnswers(solutionMembershipCheck) {
  const out = [];
  for (const scenario of SCENARIOS) {
    const reads = [];
    const answers = [];
    let check;
    try {
      check = solutionMembershipCheck({
        sdk: sdkOf(scenario, reads),
        solutionUniqueName: scenario.solutionUniqueName === undefined ? 'contoso_app' : scenario.solutionUniqueName,
        componentTypes: scenario.componentTypes === undefined ? [26, 59, 60] : scenario.componentTypes,
      });
    } catch (e) {
      out.push({ name: scenario.name, construct: { name: e.name, message: e.message } });
      continue;
    }
    for (const [id, type, table] of scenario.checks) {
      try {
        answers.push({ value: await check(id, type, table) });
      } catch (e) {
        answers.push({ error: { name: e.name, code: e.code === undefined ? null : e.code, message: e.message } });
      }
    }
    out.push({ name: scenario.name, answers, reads });
  }
  return out;
}

module.exports = { SCENARIOS, membershipAnswers };
