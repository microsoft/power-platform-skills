'use strict';
// The requests of the solution's creation record (engine/build/writer/creation-record.js), told from the rest of a build's: a build that creates something sends them
// when its work is done. They have tests of their own (creation-record.test.js, creation-record-real-bundle.test.js); a test that holds a build's requests to ones
// counted or recorded before there was such a record compares them without these, so that it still says that nothing else of the build changed.
// No other web resource of these environments has a version 8 UUID for its id (sample rows do, so an address or a publish of a web resource is asked for as well).
const RECORD_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}\b/;

/**
 * `request`: `{ url, body, headers }`, `url` whole or a path, `body` text, bytes or a value. A line of a recorded run holds a long body as its digest: there its create is
 * told by its header, as the one web resource made through the solution's client (`headers` a list, e.g. [['MSCRM.SolutionUniqueName', 'string', 'ContosoTasks']]).
 */
function ofCreationRecord({ url = '', body, headers }) {
  if (!/\/(?:webresourceset|PublishXml)\b/.test(url)) return false;
  const text = typeof body === 'string' || body instanceof Uint8Array ? Buffer.from(body).toString('utf8') : JSON.stringify(body) || '';
  return RECORD_ID.test(url) || RECORD_ID.test(text)
    || (/\/webresourceset$/.test(url) && Array.isArray(headers) && headers.some(([name]) => name === 'MSCRM.SolutionUniqueName'));
}

// What a run that was not told asks first: which organization and which solution this is, by id.
const ASKS_WHERE = /\/(?:WhoAmI(?:\(\))?|solutions\?\$select=solutionid&\$filter=[^&]*)$/;

/** `list` without them, nor those questions right before the first. `read` gives an entry's `{ url, body }`. */
function withoutCreationRecord(list, read = (entry) => entry) {
  const own = list.map((entry) => ofCreationRecord(read(entry)));
  for (let i = own.indexOf(true) - 1; i >= 0 && ASKS_WHERE.test(read(list[i]).url); i -= 1) own[i] = true;
  return list.filter((_, i) => !own[i]);
}
module.exports = { ofCreationRecord, withoutCreationRecord };