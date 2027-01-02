'use strict';
// The answer to a read of a COLLECTION, held to being one - at the HTTP client the bundled SDK is given.
//
// Dataverse answers a read of a collection as
//   { "@odata.context": "...", "value": [ ... ], "@odata.nextLink": "..." }
// (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api). SDKs before the one bundled now took a 2xx answer with no `value` list for "no rows" - `findTables()`
// was `body.value ?? []` - and the plugin's HTTP client keeps a body that is not JSON as the text it is, so a sign-in page, a proxy's error page, `{}` or `null` read as an environment with
// no table at all. A script that turns "no rows" into a conclusion (`list-tables.js --exact`: every searched table is `missing`, which the planner reads as "create it") must not be handed
// that. The bundle is vendored and is not edited, so the shape is enforced here, on the one read, between the script and the SDK. (The bundled SDK now refuses such an answer itself, as a
// ConnectionError of the 200 it read - "paginated read returned a malformed page" - with no code of the plugin's and no remedy; this guard answers first, so a script still meets its own.) `{ "value": [] }` is a real, empty answer and passes.
//
//   const client = requireCollectionAnswers(httpClient, {
//     reads: (url) => /\/EntityDefinitions\?/.test(url),            // the reads whose answer must be a collection (the SDK passes the full URL)
//     unreadable: ({ status, shape }) => new Error(`...HTTP ${status} with ${shape}...`),   // the failure to report, with the script's own code and words
//   });
//
// Only a 2xx answer is judged: any other status is the SDK's to report, with the platform's own words (a 403's message, a 400's error), and stays so.
//
// The SDK reports a rejection of its HTTP client as its own `ConnectionError` ("Transport failure reaching <url>: ...", code CONNECTION_ERROR) and keeps ours as its `cause` - unless ours is an `SdkError`, which it
// rethrows as it is (the table-list guard below is made one by host/maker-sdk.js, so a caller reads `error.code`). `unreadableAnswer` finds ours again either way, so a caller can fail with its own code and message
// instead of the SDK's wrapper.
const UNREADABLE = Symbol.for('model-apps.unreadable-collection-answer');
// Set on a client this module has already guarded, so guarding one twice (a caller that hands the SDK factory a client it guarded itself) is not a second layer.
const TABLE_LISTS_GUARDED = Symbol.for('model-apps.table-list-guard');
// How many `cause`s deep the SDK's wrapping is looked through: its own reader does the same (a ConnectionError wraps what it is given, once; a caller's wrapper may add one).
const MAX_CAUSE_DEPTH = 8;

/** Whether `body` is what the platform answers a collection read with: an object whose `value` is a list. */
function isCollection(body) {
  return body !== null && typeof body === 'object' && Array.isArray(body.value);
}

// What a body that is no collection is, in words - never its text: a page can be large, and what a gateway repeats back is not for a message.
const HTML_PAGE = /^\s*<(?:!doctype|html|head|body)\b/i;
function describeAnswer(body) {
  if (body === undefined) return 'an empty body';
  if (body === null) return 'JSON null';
  if (typeof body === 'string') return HTML_PAGE.test(body) ? 'an HTML page' : 'text that is not JSON';
  if (Array.isArray(body)) return 'a JSON array';
  if (typeof body === 'object') return Object.hasOwn(body, 'value') ? 'a JSON object whose "value" is not a list' : 'a JSON object with no "value" list';
  return `a JSON ${typeof body}`;
}

/**
 * `client` with one addition: a 2xx answer to a `get` that `reads(url)` selects must be a collection, or `get` throws what `unreadable({ status, shape, url })` returns.
 * Everything else - every other method, every other read, every other status, the answers themselves - is the client's own, untouched. A client with no `get` is returned as it is.
 * @param {object} client - the SDK's HttpClient
 * @param {{ reads: (url: string) => boolean, unreadable: (answer: { status: number, shape: string, url: string }) => Error, mark?: symbol }} policy - `mark` reads true on the wrapper
 */
function requireCollectionAnswers(client, { reads, unreadable, mark }) {
  if (!client || typeof client.get !== 'function') return client;
  const get = async (url, options) => {
    const response = await client.get(url, options);
    if (reads(url) && response && response.status >= 200 && response.status < 300 && !isCollection(response.body)) {
      throw Object.defineProperty(unreadable({ status: response.status, shape: describeAnswer(response.body), url }), UNREADABLE, { value: true });
    }
    return response;
  };
  // A delegating Proxy over an empty target, as engine/transport/app-header-writes.js's guard is: every other member is read from the client AT THE MOMENT it is read (a method it gains or is given later is seen,
  // one it lacks stays absent) and runs with the CLIENT as its receiver. `Object.create(client)` would run an inherited method with the wrapper as `this`, which breaks a client whose methods keep
  // private state (a class with `#fields`: "Receiver must be an instance of class ..."); a copy would miss what the client gains later.
  return new Proxy({}, {
    get: (_, key) => {
      if (key === 'get') return get;
      if (mark !== undefined && key === mark) return true;
      const value = client[key];
      return typeof value === 'function' ? value.bind(client) : value;
    },
    has: (_, key) => key === 'get' || (mark !== undefined && key === mark) || key in client,
  });
}

/** The error `requireCollectionAnswers` threw, found in `error` or among its `cause`s; null when `error` is none of that. */
function unreadableAnswer(error) {
  let at = error;
  for (let depth = 0; at && typeof at === 'object' && depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (at[UNREADABLE]) return at;
    at = at.cause;
  }
  return null;
}

// --- the table list ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The one collection the plugin's scripts turn into a conclusion about TABLES - one is missing, create it, nothing clashes, it is not a system table so delete it - is the one the SDK's findTables() reads:
//   GET <origin>/api/data/v9.x/EntityDefinitions?$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity
// (the full URL, as the SDK sends it). It is the collection, not one table's definition (`EntityDefinitions(LogicalName='account')`) or a table's `.../Attributes`; no other read of the bundle matches. host/maker-sdk.js
// guards it on every SDK a script makes, so a script that asks findTables() is answered with the table list or a failure - never with "no tables" from a page that is not one.
const TABLES_UNREADABLE = 'TABLES_UNREADABLE';
const TABLE_LIST_READ = /\/EntityDefinitions\?/;

// The words of the failure for a 2xx that is no list of tables: what the answer was (never its text), what that does and does not mean - it is not an empty environment - and the one cause a user can fix.
const tablesUnreadableMessage = ({ status, shape }) => `The environment's tables could not be read: the platform answered HTTP ${status} with ${shape}, which is not a list of tables. `
  + 'Nothing is known about which tables the environment holds \u2014 this is not an empty environment, so no table is missing, none should be created and none is safe to delete on the strength of it. '
  + 'If a sign-in or proxy page stands in front of the API, sign in again with the Azure CLI as the identity that owns the environment; then retry.';

/**
 * `client` with its table-list reads held to being a list (requireCollectionAnswers); a failure is `makeError(TABLES_UNREADABLE, message)`. The SDK factory makes it an SdkError, which the bundle rethrows as it is - any other
 * error a client throws, it wraps in a ConnectionError ("Transport failure reaching ...") - so a caller reads `error.code`. A client that is already guarded is returned as it is.
 */
function guardTableLists(client, makeError = (code, message) => Object.assign(new Error(message), { code })) {
  if (!client || client[TABLE_LISTS_GUARDED]) return client;
  return requireCollectionAnswers(client, {
    reads: (url) => TABLE_LIST_READ.test(url),
    unreadable: (answer) => makeError(TABLES_UNREADABLE, tablesUnreadableMessage(answer)),
    mark: TABLE_LISTS_GUARDED,
  });
}

// --- the table of a form, view or chart ------------------------------------------------------------------------------------------------------------------------------------------------------------
// Where the service does not say it, at the same client.
//
// Each of these rows names its table in one column. Read moments after the table was made, from a server that has not got the table in its metadata cache yet, the row comes back without it (seen live, a first build):
//   GET systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,name,type,objecttypecode,...   ->  { "formid": "<id>", "objecttypecode": "none", "name": "Project", "type": 2, ... }
// "none" is no error to the SDK: its copy of the form then names `none`, publishes by it
//   POST PublishXml { "ParameterXml": "<importexportxml><entities><entity>none</entity>..." }   ->  400 0x80041102 "The entity with a name = 'none' ... was not found in the MetadataCache"
// and a save of a view or a chart sends it back as the row's table. The bundle is vendored and is not edited, so the row is completed here, on the one answer, before the SDK takes it.
//
// What the table is, the run knows: from its own create of the row, from having found the row by its table and name, or from an answer that did name it. Nothing is asked for it. A row it knows nothing of stays as it was
// answered: a dashboard is a systemform of no table, and `none` is right for it. The default views of a table are listed by the table alone and have a rule of their own in the SDK, which stops and reads them again
// (build/writer/view-defs.js defaultViewStop), so such a list teaches nothing.
const ROWS = Object.freeze({
  systemforms: ['formid', 'objecttypecode'],
  savedqueries: ['savedqueryid', 'returnedtypecode'],
  savedqueryvisualizations: ['savedqueryvisualizationid', 'primaryentitytypecode'],
});
const ROW_PATH = /\/(systemforms|savedqueries|savedqueryvisualizations)(?=[(/?]|$)/;
const PUBLISH_PATH = /\/PublishXml(?:\?|$)/;
const ENTITY = /<entity>([^<]*)<\/entity>/gi;
const GUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

const isRow = (value) => value !== null && typeof value === 'object';
// No table is called `none`: the name of every table a maker makes starts with a publisher's prefix.
const namesNone = (value) => value === null || (typeof value === 'string' && ['', 'none'].includes(value.trim().toLowerCase()));
const idOf = (value) => (GUID.exec(String(value)) || [''])[0].toLowerCase();
const ok = (response) => Boolean(response) && response.status >= 200 && response.status < 300;
const rowsIn = (body) => (!isRow(body) ? [] : Array.isArray(body.value) ? body.value.filter(isRow) : [body]);
// The table a lookup by table and name asks for, or undefined where its filter does not say one table for every row it answers: only a filter that is wholly understood says it, a list of `<column> eq <value>` terms joined by
// `and`, one of them the name and no other the table. An apostrophe in a literal is written twice: `objecttypecode eq 'contoso_task' and name eq 'Maker''s view' and type eq 2`.
const TERM = String.raw`(\w+) eq (?:'((?:[^']|'')*)'|[\w-]+)`;
const WHOLE_FILTER = new RegExp(`^${TERM}(?: and ${TERM})*$`);
function askedTable(url, column) {
  const option = String(url).split(/[?&]/).find((part) => /^(?:\$|%24)filter=/i.test(part));
  let filter;
  try { filter = option && decodeURIComponent(option.slice(option.indexOf('=') + 1).replace(/\+/g, ' ')); } catch { return undefined; }
  if (!filter || !WHOLE_FILTER.test(filter)) return undefined;
  const terms = [...filter.matchAll(new RegExp(`(?:^| and )${TERM}(?= and |$)`, 'g'))];
  const table = terms.filter(([, name]) => name === column);
  return table.length === 1 && table[0][2] && terms.some(([, name]) => name === 'name') ? table[0][2].toLowerCase() : undefined;
}
// Answered in the service's place, as the service answers it, so whoever publishes treats it as the refusal it is: nothing was published, and nothing is unknown.
const NOT_SENT = () => ({ status: 400, headers: {}, body: { error: { code: '0x80041102', message: 'Dataverse did not say which table a form, view or chart is on, so its publish names no table and was not sent. Run the same command again: the table is known then' } } });

/**
 * The key under which the client answers which rows this run wrote: `has(row)`, and `mayHave(row, table)` where only a lost answer would say, a row being `<collection>(<id>)`. Every create and change of a form, view or
 * chart passes here, whoever sends it, so it is what this run saved and nothing else (build/writer/publication.js settleRefusedPublishes). A registered symbol, so it is read through every layer over the client.
 */
const WRITTEN_ROWS = Symbol.for('model-apps.written-rows');
// An answer that says the write was not done: a 4xx. Not 408, and not 409 or 412: the client sends a write again after a 502 (http-client.js TRANSIENT), and the second can be refused for what the first one did.
const refusedClearly = (response) => Boolean(response) && response.status >= 400 && response.status < 500 && ![408, 409, 412].includes(response.status);

/**
 * What this run wrote. A row counts from the moment its write is handed over, since an answer can be lost after Dataverse has done it, and a write that was clearly refused is taken back; the writes are counted, so a row that
 * another write of the run put there stays. A create whose body names no id says it in its answer only: with that lost, every row of its collection and table may be the one.
 */
function writtenRows() {
  const writes = new Map(), unnamed = new Set();
  const placeOf = (set, table) => `${set} ${String(table).trim().toLowerCase()}`;
  const count = (row, by) => { if (row) writes.set(row, (writes.get(row) || 0) + by); };
  return {
    has: (row) => writes.get(row) > 0,
    mayHave: (row, table) => unnamed.has(placeOf(String(row).split('(')[0], table)),
    handed: (row) => count(row, 1),
    // `made`: the row a create's answer names, '' for none. `place`: the collection and table of a create.
    answered(row, response, made = '', place = undefined) {
      if (made !== row) count(made, 1);
      if (refusedClearly(response)) count(row, -1);
      else if (!row && !made && place) unnamed.add(placeOf(...place));
    },
  };
}

/** What the SDKs of one run know of its forms, views and charts: `<collection>(<id>)` -> its table, and which of them the run wrote. */
const rowMemory = () => ({ tables: new Map(), written: writtenRows() });

/**
 * `client` with two additions: the table of a form, view or chart that an answer leaves out is filled in where the run knows it, and a PublishXml that would name no table is not sent. Every other request and answer is
 * the client's own: the promise it gave is handed on, so a request this has nothing to do with settles when it always did. Put over the client of an apply's two SDKs, and of no other (sdk-session.js `rowTables`), with one `memory` for both (scripts/host/build-root-bases.js).
 * @param {object} client - the SDK's HttpClient
 * @param {ReturnType<typeof rowMemory>} memory
 */
function nameRowTables(client, { tables, written } = rowMemory()) {
  // A row is its collection and its id: two rows of different kinds may have one id.
  const keyOf = (set, id) => (set && idOf(id) ? `${set}(${idOf(id)})` : '');
  const learn = (set, id, table) => { if (keyOf(set, id) && typeof table === 'string' && !namesNone(table)) tables.set(keyOf(set, id), table.trim().toLowerCase()); };
  const named = (row, set, [key, column]) => {
    if (!Object.hasOwn(row, column)) return row;
    if (!namesNone(row[column])) { learn(set, row[key], row[column]); return row; }
    const table = tables.get(keyOf(set, row[key]));
    return table ? { ...row, [column]: table } : row;
  };
  const completed = (response, url, set) => {
    if (!ok(response) || !isRow(response.body)) return response;
    const columns = ROWS[set];
    const asked = askedTable(url, columns[1]);
    const rows = rowsIn(response.body);
    if (asked) for (const row of rows) learn(set, row[columns[0]], asked);
    const filled = rows.map((row) => named(row, set, columns));
    if (filled.every((row, i) => row === rows[i])) return response;
    return { ...response, body: Array.isArray(response.body.value) ? { ...response.body, value: response.body.value.map((row) => { const i = rows.indexOf(row); return i < 0 ? row : filled[i]; }) } : filled[0] };
  };
  const get = (url, ...rest) => {
    const [, set] = ROW_PATH.exec(String(url).split('?')[0]) || [];
    const answer = client.get(url, ...rest);
    return set ? answer.then((response) => completed(response, url, set)) : answer;
  };
  // A write is only noted: its answer is the client's own, and the note, asked for first, is made before whoever sent the write goes on.
  const noted = (answer, note) => { answer.then(note, () => note(undefined)); return answer; };
  const post = (url, body, ...rest) => {
    const path = String(url).split('?')[0];
    if (PUBLISH_PATH.test(path) && isRow(body) && [...String(body.ParameterXml).matchAll(ENTITY)].some(([, name]) => namesNone(name))) return Promise.resolve(NOT_SENT());
    const [, set] = ROW_PATH.exec(path) || [];
    if (!set || path.includes('(') || !isRow(body)) return client.post(url, body, ...rest);
    const [key, column] = ROWS[set], row = keyOf(set, body[key]);
    learn(set, body[key], body[column]);
    written.handed(row);
    return noted(client.post(url, body, ...rest), (response) => {
      const id = ok(response) && isRow(response.body) ? response.body[key] : '';
      learn(set, id, body[column]);
      written.answered(row, response, keyOf(set, id), [set, body[column]]);
    });
  };
  // A change of a row: PATCH systemforms(<id>), whichever of the two methods sends it.
  const change = (method) => (url, ...rest) => {
    const [, set, id] = /\/(systemforms|savedqueries|savedqueryvisualizations)\(([^)]+)\)/.exec(String(url).split('?')[0]) || [];
    const row = keyOf(set, id);
    if (!row) return client[method](url, ...rest);
    written.handed(row);
    return noted(client[method](url, ...rest), (response) => written.answered(row, response));
  };
  const own = { get, post, patch: change('patch'), patchRaw: change('patchRaw') };
  // A delegating Proxy over an empty target, for the reasons requireCollectionAnswers gives: every other member is the client's own at the moment it is read, and runs with the client as its receiver.
  return new Proxy({}, {
    get: (_, member) => {
      if (member === WRITTEN_ROWS) return written;
      const value = client[member];
      if (typeof value !== 'function') return value;
      return Object.hasOwn(own, member) ? own[member] : value.bind(client);
    },
    has: (_, member) => member === WRITTEN_ROWS || member in client,
    getPrototypeOf: () => Object.getPrototypeOf(client),
  });
}

module.exports = { nameRowTables, rowMemory, WRITTEN_ROWS, requireCollectionAnswers, unreadableAnswer, isCollection, describeAnswer, guardTableLists, TABLES_UNREADABLE, TABLE_LIST_READ, tablesUnreadableMessage };
