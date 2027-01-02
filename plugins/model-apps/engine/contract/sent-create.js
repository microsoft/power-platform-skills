'use strict';
// What a create request held, column by column, and whether a saved row still holds it: the one place a row is compared with what was sent for it.
//
// A create of a declared view, chart or form is written down in the binding store before it leaves (managed-bindings.js noteAttemptDispatch), with a hash of every
// column it sends. Where its answer was lost, or said no although Dataverse saved the row, a later build reads the row and compares (build/writer/sent-creates.js).
//   POST /savedqueries?$select=savedqueryid
//   { "savedqueryid": "4de629f9-...", "name": "Open items", "description": "", "fetchxml": "<fetch ...>", "layoutxml": "<grid ...>", "returnedtypecode": "contoso_item", "querytype": 0, "isdefault": false }
//
// Measured with five rows of each kind, read at once, after 30 s and after the publish: everything reads back as it was sent, byte for byte, but for two things:
//   - a view's `fetchxml` is stored with ` savedqueryid="<the row's id>"` on `<fetch>` and a space before each `/>`;
//   - an empty `description` reads back as null.
// Only these two are no difference. Anything else is one, also what a designer adds when somebody saves and changes nothing (the id column of a view, `headerdensity` of a form): the
// build cannot tell that from a change, so it asks.
const { sha256 } = require('../support/hash.js');
const { normalizeGuid } = require('./canonical.js');

// Per family: the collection of its rows, their id column, and the column that says whether the row is switched on, with the value of one that is. A chart has none.
const FAMILIES = Object.freeze({
  view: Object.freeze({ set: 'savedqueries', id: 'savedqueryid', active: Object.freeze(['statecode', 0]) }),
  chart: Object.freeze({ set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', active: null }),
  form: Object.freeze({ set: 'systemforms', id: 'formid', active: Object.freeze(['formactivationstate', 1]) }),
});
// A plain column of a request. A key such as `solutionid@odata.bind` is none: it does not read back under its name, so its row never counts as the one that was sent.
const COLUMN = /^[a-z][a-z0-9_]*$/;
const MAX_COLUMNS = 24;
const HEX64 = /^[0-9a-f]{64}$/;

// A tag of the XML an SDK or Dataverse writes, or the text between two: `<attribute name="contoso_name" />`. A `<` stands in no attribute value.
const PIECE = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/y;
const ATTRIBUTE = /([A-Za-z_][\w.:-]*)\s*=\s*("[^"<]*"|'[^'<]*')/g;
// `text` with one spelling for the white space inside its tags, and without the row's own id on `<fetch>`. Order, values and text between tags are kept. Text that is not read whole is answered as it is.
function fetchOf(text, id) {
  const out = [];
  PIECE.lastIndex = 0;
  while (PIECE.lastIndex < text.length) {
    const m = PIECE.exec(text);
    if (!m) return text;
    if (m[2] === undefined) { out.push(m[0]); continue; }
    const attributes = [...m[3].matchAll(ATTRIBUTE)].filter(([, name, value]) => !(m[2] === 'fetch' && name === 'savedqueryid' && normalizeGuid(value.slice(1, -1)) === id));
    out.push(`<${m[1]}${[m[2], ...attributes.map(([, name, value]) => `${name}=${value}`)].join(' ')}${m[4]}>`);
  }
  return out.join('');
}

function valueOf(column, value, id) {
  if (column === 'description' && (value === '' || value === undefined)) return null;
  if (column === 'fetchxml' && typeof value === 'string') return fetchOf(value, id);
  return value === undefined ? null : value;
}
const hashOf = (column, value, id) => sha256(JSON.stringify(valueOf(column, value, id)));

/** The columns of a create's request `body` (an object) at `id`, each as a hash; null where it is no plain create of that row. */
function columnsOf(family, body, id) {
  const kind = FAMILIES[family];
  const root = normalizeGuid(id);
  if (!kind || !root || body === null || typeof body !== 'object' || Array.isArray(body) || normalizeGuid(body[kind.id]) !== root) return null;
  // A description that was not sent is an empty one: one that is there now was written by somebody.
  const names = [...new Set([...Object.keys(body), 'description'])].filter((name) => name !== kind.id);
  if (names.length < 2 || names.length > MAX_COLUMNS || !names.every((name) => COLUMN.test(name))) return null;
  return Object.fromEntries(names.sort().map((name) => [name, hashOf(name, body[name], root)]));
}

/**
 * What a request on its way to the service creates, for the record made before it leaves: { family, id, columns }, or null for any other request. `body` is its text.
 * @param {{ method?: string, url?: unknown, body?: unknown }} request
 */
function sentCreateOf({ method, url, body } = {}) {
  if (String(method).toUpperCase() !== 'POST' || typeof url !== 'string' || typeof body !== 'string') return null;
  const set = /\/api\/data\/v\d+\.\d+\/([a-z]+)(?:\?|$)/i.exec(url);
  const family = set && Object.keys(FAMILIES).find((name) => FAMILIES[name].set === set[1].toLowerCase());
  if (!family) return null;
  let read;
  try { read = JSON.parse(body); } catch { return null; }
  const id = read && normalizeGuid(read[FAMILIES[family].id]);
  const columns = id ? columnsOf(family, read, id) : null;
  return columns ? { family, id, columns } : null;
}

/** Whether `columns` is a record as columnsOf makes it, for the store's check of its file. */
function isColumns(columns) {
  if (columns === null || typeof columns !== 'object' || Array.isArray(columns)) return false;
  const names = Object.keys(columns);
  return names.length > 0 && names.length <= MAX_COLUMNS && names.every((name) => COLUMN.test(name) && typeof columns[name] === 'string' && HEX64.test(columns[name]));
}

/** What to read of a row to compare it with `columns`. */
const selectOf = (family, columns) => [...new Set([FAMILIES[family].id, ...Object.keys(columns), ...(FAMILIES[family].active ? [FAMILIES[family].active[0]] : [])])];

/** The columns in which the saved `row` is not what was sent, the state among them where the row is switched off. None: it is exactly the row the create makes. */
function differencesOf(family, columns, row) {
  const { id, active } = FAMILIES[family];
  const root = normalizeGuid(row[id]);
  const changed = Object.keys(columns).filter((name) => hashOf(name, row[name], root) !== columns[name]);
  return active && row[active[0]] !== active[1] ? [...changed, active[0]] : changed;
}

/** The row as somebody was shown it: a hash of its columns `names`. */
const shownOf = (names, row) => sha256(JSON.stringify(names.map((name) => [name, row[name] === undefined ? null : row[name]])));

/** The id of another row the spec's `entry` names (`viewId`, `formId`; a chart has none), or null. */
function namedInstead(family, entry, id) {
  const named = entry && normalizeGuid({ view: entry.viewId, form: entry.formId }[family]);
  return named && named !== normalizeGuid(id) ? named : null;
}

module.exports = { FAMILIES, columnsOf, sentCreateOf, isColumns, selectOf, differencesOf, shownOf, namedInstead };
