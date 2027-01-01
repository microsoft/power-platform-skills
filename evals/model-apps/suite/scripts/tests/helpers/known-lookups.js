'use strict';
// A recording made before the session knew the platform tables' collection names, read as a run that knows them answers it: the same
// recording without those lookups, and with nothing else changed. The recordings that are never made again (the download and teardown-plan
// goldens, the read trail of the retired SDK home) are compared through it, so they stay the bytes they were and any other difference
// still fails. One such lookup, as a request line, a URL or a path:
//   GET https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='solution')?$select=EntitySetName
const assert = require('node:assert/strict');
const { KNOWN_SET_NAMES } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');

const QUOTE = "(?:'|%27)";
// The select ends the request: `EntitySetName,PrimaryIdAttribute` is another read, which is still sent.
const KNOWN_LOOKUP = new RegExp(`EntityDefinitions\\(LogicalName=${QUOTE}(?:${Object.keys(KNOWN_SET_NAMES).join('|')})${QUOTE}\\)\\?(?:\\$|%24)select=EntitySetName(?![,%\\w])`);
const isKnownLookup = (text) => typeof text === 'string' && KNOWN_LOOKUP.test(text);
// The fields a recorded request names its target in.
const TARGET_FIELDS = ['line', 'url', 'path', 'op', 'route', 'target', 'request'];
const isLookupEntry = (entry) => isKnownLookup(entry) || (entry !== null && typeof entry === 'object' && !Array.isArray(entry) && TARGET_FIELDS.some((field) => isKnownLookup(entry[field])));

/** `value` (plain JSON data) with every list entry that is such a request taken out, at any depth. */
function withoutKnownLookups(value) {
  if (Array.isArray(value)) return value.filter((entry) => !isLookupEntry(entry)).map(withoutKnownLookups);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, withoutKnownLookups(v)]));
  return value;
}

/**
 * A download or teardown-plan record (download-oracle.js requestRecord, socketRecord) without those requests: its header lists are named
 * again by first use (`h1`, `h2`, ...) and its socket runs (`<count> x <socket> <method> <host>`, one dispatch per request) counted again,
 * as the record of a run that did not send them is.
 */
const recordWithoutKnownLookups = (record) => recordWithout(record, isKnownLookup);
function recordWithout(record, isTaken) {
  if (!Array.isArray(record.requests)) return record;
  const keep = record.requests.map((line) => !isTaken(line));
  if (keep.every(Boolean)) return record;
  const names = new Map();
  const requests = record.requests.filter((_, i) => keep[i]).map((line) => line.replace(/ \[(h\d+)\]/, (_, name) => {
    if (!names.has(name)) names.set(name, `h${names.size + 1}`);
    return ` [${names.get(name)}]`;
  }));
  const dispatches = record.sockets.flatMap((run) => { const [, n, line] = /^(\d+) \u00d7 (.*)$/.exec(run); return Array(Number(n)).fill(line); });
  const runs = [];
  for (const line of dispatches.filter((_, i) => keep[i])) {
    if (runs.length && runs[runs.length - 1].line === line) runs[runs.length - 1].n += 1;
    else runs.push({ line, n: 1 });
  }
  return { ...record, headerSets: Object.fromEntries([...names].map(([was, now]) => [now, record.headerSets[was]])), requests, sockets: runs.map(({ line, n }) => `${n} \u00d7 ${line}`) };
}

// What a teardown asks before its first step (engine/teardown/preflight.js): whether its app, in both layers, and its solution are managed, and whether each
// table with a main form of the spec is one it deletes. The teardown-plan goldens are older than these reads.
const PREFLIGHT = /\/(?:solutions|appmodules(?:\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?)\?(?:\$|%24)select=(?:solutionid|appmoduleid),uniquename,ismanaged(?:&|%26)|EntityDefinitions\(LogicalName=(?:'|%27)\w+(?:'|%27)\)\?(?:\$|%24)select=LogicalName(?:,|%2C)IsCustomEntity(?:,|%2C)IsManaged/;
const isPreflightRead = (text) => typeof text === 'string' && PREFLIGHT.test(text);
/** A teardown-plan record of today without those reads, which must be there and come first. */
function recordWithoutPreflight(record) {
  const asked = record.requests.filter(isPreflightRead).length;
  if (record.requests.length && (asked < 3 || !record.requests.slice(0, asked).every(isPreflightRead))) throw new Error(`the record does not begin with the preflight's reads:\n${record.requests.join('\n')}`);
  return recordWithout(record, isPreflightRead);
}

/** That a record of today is a preview refused at the preflight's first question, where the older `was` failed at its first read. */
function assertRefusedInPreflight(record, was) {
  const said = JSON.parse(record.stdout);
  assert.deepEqual([record.exit, said.ok, said.dryRun, said.errors.length], [1, false, true, 1]);
  assert.match(said.errors[0].message, /^Whether app '\w+' is an installed product could not be read \(HTTP 401 from \S+\/appmodules: .*\)\. Nothing was deleted\. Run the teardown again\.$/);
  assert.ok(said.plan.length === JSON.parse(was.stdout).plan.length && said.plan.every((label) => / \((?:kept|not attempted) \u2014 the teardown was refused\)$/.test(label)), said.plan.join('\n'));
  assert.equal(record.requests.length, was.requests.length, 'one read, sent again as often');
  assert.ok(record.requests.every((line) => line === record.requests[0] && isPreflightRead(line)), record.requests.join('\n'));
}

/** The first request of a record that is not such a lookup: `{ request, headers }`. */
function firstReadOf(record) {
  const [, request, set] = /^(.*) \[(h\d+)\]$/.exec(record.requests.find((line) => !isKnownLookup(line)));
  return { request, headers: record.headerSets[set] };
}

/**
 * A record of a run whose very first request, one of those lookups, was refused on every attempt, as the run that no longer sends it is
 * refused: at `read` (firstReadOf the same command's record where nothing is refused), which the run sends as often, and which its text
 * then names. Any other record is answered as it is.
 */
function refusedAtFirstRead(record, read) {
  if (!Array.isArray(record.requests) || !record.requests.length || !record.requests.every(isKnownLookup)) return record;
  const was = /^GET (\S+) /.exec(record.requests[0])[1];
  const now = read.request.replace(/^GET /, '');
  const bare = (url) => url.split('?')[0];
  const named = (text) => text.split(was).join(now).split(bare(was)).join(bare(now));
  return { ...record, stdout: named(record.stdout), stderr: named(record.stderr), headerSets: { h1: read.headers }, requests: record.requests.map(() => `${read.request} [h1]`) };
}

/**
 * A list of calls (`{ ev: 'offer', o, url }`, then `{ ev: 'settle', o }`) without those requests: an offer's settle goes with it, and the
 * calls that stay are numbered again in the order they were offered.
 */
const callsWithoutKnownLookups = (calls) => callsWithout(calls, isKnownLookup);
/** The same for the preflight's reads (isPreflightRead). */
const callsWithoutPreflight = (calls) => callsWithout(calls, isPreflightRead);
function callsWithout(calls, isTaken) {
  const numbers = new Map();
  let offered = 0;
  for (const call of calls) if (call.ev === 'offer') numbers.set(call.o, isTaken(call.url) ? null : (offered += 1));
  return calls.filter((call) => numbers.get(call.o) !== null).map((call) => (numbers.has(call.o) ? { ...call, o: numbers.get(call.o) } : call));
}

module.exports = { callsWithoutPreflight, isPreflightRead, recordWithoutPreflight, assertRefusedInPreflight, firstReadOf, refusedAtFirstRead, isKnownLookup, withoutKnownLookups, recordWithoutKnownLookups, callsWithoutKnownLookups };