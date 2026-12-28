'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const PROJECT = '<entities><entity>contoso_project</entity></entities>';
const TASK = '<entities><entity>contoso_task</entity></entities>';

// The rejected envelope falls back to publishTargets' worker pool. Its app waits for every table worker.
// Keep the exact sequence outside the declared slice, and the multiplicity and body of every send inside it.
function orderTablePair(published, start) {
  return [...published.slice(0, start), ...published.slice(start, start + 2).sort(), ...published.slice(start + 2)];
}

function assertTablePairControl(want, start) {
  const before = want.slice(0, start);
  const after = want.slice(start + 2);
  assert.deepEqual(orderTablePair([...before, TASK, PROJECT, ...after], start), want, 'either table may go first');
  for (const wrong of [
    [...before, PROJECT, PROJECT, ...after],
    [...before, PROJECT, ...after],
    [...before.slice(0, -1), PROJECT, before.at(-1), TASK, ...after],
    [...before, ...after, PROJECT, TASK],
  ]) assert.notDeepEqual(orderTablePair(wrong, start), want, 'a duplicate, missing, early or late send must still fail');
}

const FORM_LOOKUP = 'GET /systemforms(G)?$select=formid';
const FORM_SAVED = 'GET /systemforms(G)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,name,type,objecttypecode,formpresentation,formactivationstate,uniquename,description,versionnumber';
const requestDigest = (requests) => ({ count: requests.length, sha256: crypto.createHash('sha256').update(JSON.stringify(requests)).digest('hex') });
const FORM_RECHECK = [FORM_LOOKUP, FORM_LOOKUP, FORM_SAVED];
function withoutRecheck(requests, reads) {
  const left = [...requests];
  for (const read of reads) {
    const at = left.indexOf(read);
    if (at < 0) return null;
    left.splice(at, 1);
  }
  return left;
}
const matchesRecheck = (requests, baseline, reads) => {
  const left = withoutRecheck(requests, reads);
  return left !== null && isDeepStrictEqual(requestDigest(left), baseline);
};
const withRecheck = (want, actual, requests, reads) => matchesRecheck(requests, want.requests, reads)
  ? { ...want, requests: actual.requests } : want;
function assertRecheckControl(requests, baseline, reads) {
  const original = isDeepStrictEqual(requestDigest(requests), baseline) ? requests : withoutRecheck(requests, reads);
  assert.ok(original && matchesRecheck([...original, ...reads].sort(), baseline, reads), 'the alternative adds exactly those reads');
  for (const wrong of [reads.slice(1), [...reads, reads[0]], [...reads, 'POST /PublishXml']]) {
    assert.ok(!matchesRecheck([...original, ...wrong].sort(), baseline, reads), 'missing or duplicate reads and extra publishes still fail');
  }
}

module.exports = { PROJECT, TASK, orderTablePair, assertTablePairControl, FORM_RECHECK, requestDigest, withoutRecheck, matchesRecheck, withRecheck, assertRecheckControl };
