'use strict'; // @test area=support layer=unit kind=behaviour
// helpers/known-lookups.js takes out of an older recording the lookups of the platform tables' collection names, and nothing else: a
// comparison made through it still fails for any other request that is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { firstReadOf, refusedAtFirstRead, withoutKnownLookups, recordWithoutKnownLookups, callsWithoutKnownLookups } = require('../helpers/known-lookups.js');

const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const lookup = (table) => `GET ${API}/EntityDefinitions(LogicalName='${table}')?$select=EntitySetName`;
const ROWS = `GET ${API}/solutions?$select=solutionid`;
const KEPT = [
  lookup('contoso_project'), // a table the engine does not know
  `${lookup('solution')},PrimaryIdAttribute`, // another read of a table it knows
  `GET ${API}/EntityDefinitions(LogicalName='solution')?$select=MetadataId`,
  ROWS,
];
const RECORD = {
  requests: [`${lookup('solution')} [h1]`, `${KEPT[0]} [h2]`, `${ROWS} [h2]`, `${lookup('sitemap')} [h1]`, `POST ${API}/solutions [h3]`],
  headerSets: { h1: ['lookup'], h2: ['read'], h3: ['write'] },
  sockets: ['4 \u00d7 s1 GET contoso.crm.dynamics.com', '1 \u00d7 s1 POST contoso.crm.dynamics.com'],
};

test('only a known table\'s name lookup is taken out, at any depth and in either URL spelling', () => {
  const encoded = lookup('solution').replace(/'/g, '%27').replace('$', '%24');
  assert.deepEqual(withoutKnownLookups({ runs: [{ sent: [lookup('solution'), encoded, { url: lookup('role').slice(4), status: 200 }, ...KEPT] }] }), { runs: [{ sent: KEPT }] });
});

test('a record is what a run without those lookups records, and a run missing any other request does not equal it', () => {
  const now = {
    requests: [`${KEPT[0]} [h1]`, `${ROWS} [h1]`, `POST ${API}/solutions [h2]`],
    headerSets: { h1: ['read'], h2: ['write'] },
    sockets: ['2 \u00d7 s1 GET contoso.crm.dynamics.com', '1 \u00d7 s1 POST contoso.crm.dynamics.com'],
  };
  assert.deepEqual(recordWithoutKnownLookups(RECORD), now);
  for (const missing of now.requests) assert.notDeepEqual(recordWithoutKnownLookups(RECORD), { ...now, requests: now.requests.filter((r) => r !== missing) });
});

test('a run refused at such a lookup is refused at the read it was for, and any other record stays as it is', () => {
  const url = lookup('solution').slice(4);
  const refused = { stdout: `HTTP 401 from ${url}`, stderr: `HTTP 401 from ${url.split('?')[0]}: no`, headerSets: { h1: ['lookup'] }, requests: Array(2).fill(`${lookup('solution')} [h1]`), sockets: ['2'] };
  const read = firstReadOf({ ...RECORD, requests: [RECORD.requests[0], RECORD.requests[2]] });
  assert.deepEqual(refusedAtFirstRead(refused, read), {
    stdout: `HTTP 401 from ${API}/solutions?$select=solutionid`, stderr: `HTTP 401 from ${API}/solutions: no`, headerSets: { h1: ['read'] }, requests: Array(2).fill(`${ROWS} [h1]`), sockets: ['2'],
  });
  assert.equal(refusedAtFirstRead(RECORD, read), RECORD);
});

test('a list of calls loses each such offer with its settle, and is numbered again', () => {
  const calls = [{ ev: 'offer', o: 1, url: lookup('solution') }, { ev: 'offer', o: 2, url: ROWS }, { ev: 'settle', o: 1, value: 'name' }, { ev: 'wait', ms: 5 }, { ev: 'settle', o: 2, value: 'rows' }];
  assert.deepEqual(callsWithoutKnownLookups(calls), [{ ev: 'offer', o: 1, url: ROWS }, { ev: 'wait', ms: 5 }, { ev: 'settle', o: 1, value: 'rows' }]);
});
