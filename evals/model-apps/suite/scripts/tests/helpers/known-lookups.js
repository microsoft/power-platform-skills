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

// What a teardown asks before its first step (engine/teardown/preflight.js): whether its app and its solution are managed, and whether each
// table with a main form of the spec is one it deletes. The teardown-plan goldens are older than these reads.
// The solution step's own find asks for the same columns, and for one row ($top). Since a teardown settles whose its parts are (engine/teardown/ownership.js), it also asks what is on its tables, who
// uses them, what the creation record has of them and, of a part that is not in it, which solutions it is in.
const PREFLIGHT = new RegExp([
  '/(?:solutions|appmodules(?:/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\))?)\\?\\$select=(?:solutionid|appmoduleid),uniquename,ismanaged(?:,createdon(?:,modifiedon,_modifiedby_value)?)?&(?!.*\\$top=)',
  "/EntityDefinitions\\(LogicalName='\\w+'\\)\\?\\$select=LogicalName,MetadataId(?:,CreatedOn|$|[&\\s])", '/RetrieveDependenciesForDelete\\(ObjectId=(?:G|[0-9a-f-]+),ComponentType=(?:1|10|26|59|60)\\)',
  '/RelationshipDefinitions/Microsoft\\.Dynamics\\.CRM\\.(?:OneToMany|ManyToMany)RelationshipMetadata\\?\\$select=MetadataId,(?:ReferencingEntity,ReferencingAttribute|IntersectEntityName),IsManaged&', "/Attributes\\(LogicalName='\\w+'\\)\\?\\$select=MetadataId,CreatedOn",
  '\\$select=(?:savedqueryid,name,returnedtypecode,(?:createdon|canbedeleted)|formid,name,objecttypecode,type&|savedqueryvisualizationid,name,primaryentitytypecode&|workflowid,name,(?:category,)?primaryentity&|workflowid,uniquename,statecode,createdon&|sitemapid,sitemapname,(?:sitemapnameunique,)?componentstate,modifiedon,_modifiedby_value&|appactionid,name,buttonlabeltext|controlconfigurationid,uniquename|objectid,createdon&|webresourceid,content,ismanaged)',
  '/WhoAmI\\(\\)',
].join('|'));
// What a step asks right before it deletes or writes: whether a table or a relationship is still the one that was looked at (ownership.js lookedAt), and whether anything of a table is saved
// and not published, before its stock views are reset (stock-view-lookup.js).
const LOOKED_AGAIN = /RetrieveUnpublishedMultiple\(\)\?\$select=\w+,name,componentstate&.*componentstate ne 0|\/EntityDefinitions\(LogicalName='\w+'\)\?\$select=LogicalName,MetadataId,IsManaged|\/RelationshipDefinitions\?\$select=MetadataId&\$filter=SchemaName eq/;
const decoded = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
const isPreflightRead = (text) => typeof text === 'string' && PREFLIGHT.test(decoded(text));
const isLookedAgain = (text) => typeof text === 'string' && LOOKED_AGAIN.test(decoded(text));
/**
 * A run's requests without those reads, which must be there - the app and the solution at least - and come one after the other, after the look for the app's
 * pages and before the first delete. `textOf` is where a request says what it is.
 */
function withoutFirstLook(requests, textOf = (request) => request) {
  const isOne = (request) => isPreflightRead(textOf(request));
  const from = requests.findIndex(isOne);
  const asked = requests.filter(isOne).length;
  const text = () => requests.map((request) => textOf(request)).join('\n');
  if (asked < 2 || !requests.slice(from, from + asked).every(isOne)) throw new Error(`the preflight's reads are not there together:\n${text()}`);
  return [...requests.slice(0, from), ...requests.slice(from + asked)];
}
/** A text that names a find of the app or the solution by its step, as it was before the step asked whether the one it finds is managed. */
const findAsBefore = (line) => line.replace('$select=appmoduleid,name,appmoduleidunique,ismanaged&', '$select=appmoduleid,name,appmoduleidunique&')
  .replace(/(\/solutions\?\$select=solutionid,uniquename),ismanaged(&.*&\$top=1)/, '$1$2');
/**
 * A list of texts that name requests, in any order, as a teardown sent them before it had a first look: without that look's reads, which must be exactly `looks`
 * many, and with the finds of the app and of the solution as they were, before they asked whether theirs is managed. For each of `tables`, the read and the write
 * are added that made the table's other main form the default again before the app's own went, which a teardown no longer does. `again`: how many of its reads come
 * right before a step writes. So what was recorded then still holds everything else: each write, its place and its number.
 */
function asBeforeFirstLook(lines, looks, tables = [], again = 0) {
  const isTaken = (line) => isPreflightRead(line) && !/WhoAmI/.test(line); // the look's went with the creation record's requests (creation-record-requests.js); a role's delete asks it too
  const taken = lines.filter(isTaken);
  const second = lines.filter(isLookedAgain);
  // One of them for each table it then deletes: some of these runs stop before that.
  const deletes = lines.filter((line) => /^DELETE \/EntityDefinitions\(LogicalName=/.test(line)).length;
  if (second.length !== again + deletes) throw new Error(`${second.length} reads right before a step writes, not ${again} and ${deletes}:\n${second.join('\n')}`);
  if (taken.length !== looks) throw new Error(`${taken.length} reads of the first look, not ${looks}:\n${taken.join('\n')}`);
  const handed = tables.flatMap((table) => [`GET /systemforms?$select=formid,formactivationstate,isdefault&$filter=objecttypecode eq '${table}' and type eq 2&$top=50`, 'PATCH /systemforms(G)']);
  return [...handed, ...lines.filter((line) => !isTaken(line) && !isLookedAgain(line))].map(findAsBefore);
}
// What a preview that would delete a table says once, after its steps (engine/teardown/lines.js previewNotes).
const UNSEEN = '\n\u25b8 Personal views and charts of other people can not be seen from here: one that uses a deleted table stops working.\n';
/** A teardown-plan record of today without those reads and without that line, which must be there once. */
function recordWithoutPreflight(record) {
  if (record.requests.length) withoutFirstLook(record.requests);
  const [before, after, ...more] = record.stderr.split(UNSEEN);
  if (after === undefined || more.length) throw new Error(`not once what can not be seen:\n${record.stderr}`);
  return recordWithout({ ...record, stderr: before + after }, isPreflightRead);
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
/** The same for the preflight's reads and those right before a step writes (isPreflightRead, isLookedAgain). */
const callsWithoutPreflight = (calls) => callsWithout(calls, (url) => isPreflightRead(url) || isLookedAgain(url));
function callsWithout(calls, isTaken) {
  const numbers = new Map();
  let offered = 0;
  for (const call of calls) if (call.ev === 'offer') numbers.set(call.o, isTaken(call.url) ? null : (offered += 1));
  return calls.filter((call) => numbers.get(call.o) !== null).map((call) => (numbers.has(call.o) ? { ...call, o: numbers.get(call.o) } : call));
}

module.exports = { withoutFirstLook, asBeforeFirstLook, findAsBefore, callsWithoutPreflight, isPreflightRead, isLookedAgain, recordWithoutPreflight, firstReadOf, refusedAtFirstRead, isKnownLookup, withoutKnownLookups, recordWithoutKnownLookups, callsWithoutKnownLookups };