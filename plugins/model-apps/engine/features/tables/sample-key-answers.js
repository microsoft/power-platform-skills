'use strict';
// The sample-data step's transport view over the SDK's lookup of existing sample rows: which returned row each sample row IS, decided
// by the rule that decides their key (sampleRowKey, contract/sample-row-key.js) and never by the order rows come back in. And the
// view itself, which the seeding path cannot do without. And the order a table's own rows are handed to that SDK in, where they refer to
// one another (selfReferenceWaves). Used by provisionSampleData (entity-provision.js) only.

const { dashboardNameKey } = require('../../contract/app-spec.js');
const { FOLD_WORDS } = require('../../contract/sample-row-key.js');
const { refusal } = require('../../support/refusal.js');

// `foldedKeyAnswers(keyFold)` is a transport view, composed over countingWrites (below, whose verbs and other properties
// it reads through). The SDK looks a group's rows up with ONE paged query, `<matchOn> eq '<v>' or ...`, reads every page, and then
// matches what came back to each row by `String(v).toLowerCase()` only, the last returned row winning
// (vendor/cds-maker-sdk.core.cjs, seedRecordGraph):
//   I.set(String(returned[matchOn]).toLowerCase(), id)   ...   I.has(String(body[matchOn]).toLowerCase())
// Dataverse compares under the environment's collation - the default one ignores case, accents and trailing spaces - so for a row
// authored 'Cafe' it can return 'Cafe', 'CAFE' and 'Caf\u00e9' at once. Left to the SDK, the row would be matched by whichever of the
// lower-case equals came LAST (so a child could bind to a different parent when the service answers in another order), and a row
// stored as 'Caf\u00e9' would never be matched at all, so it was inserted again on every build.
//
// So the view reads the lookup's pages itself. A returned row whose value is one under the fold (dashboardNameKey) with a sample
// row's is held back from the SDK; on the last page, each sample row is handed back the ONE row it is, spelt as the sample row spells
// it, chosen by the first of these that finds any row:
//   1. the rows spelt exactly as the sample row - as the base matched them;
//   2. the rows the SDK itself would match (equal lower-cased) - so a row the base matched is still the row matched;
//   3. the rows equal under the fold.
// A tier that finds one distinct row (by id - the same row answered on two pages is one) decides; one that finds two or more is
// AMBIGUOUS: the step is refused, naming the candidates, with nothing created - never decided by order, never a create. (The base
// took the last of two exact matches; two rows a key is meant to keep unique cannot be told apart by anything but order.)
//
// The lookup is the 2xx answer of a GET whose query filters on the key column (`$filter=<column> eq '...`), and the pages its
// @odata.nextLink leads to, which the SDK reads next and in order. Any other answer, and a lookup that holds none of these rows, is
// returned as it came. `keyFold()` answers the step's key (keyFoldOf below) or null outside a step with a key. It sends nothing, so
// the requests of a build are exactly the SDK's own.
const SAMPLE_DATA_MATCH_AMBIGUOUS = 'SAMPLE_DATA_MATCH_AMBIGUOUS';
const foldedKeyAnswers = (keyFold) => (transport) => {
  let lookup = null; // the lookup being read: { k, held: Map authored value -> [{ text, id, row }], more }
  const read = (url, res) => {
    const k = keyFold();
    const body = res && typeof res === 'object' ? res.body : null;
    if (!k || !body || typeof body !== 'object' || !Array.isArray(body.value) || !(res.status >= 200 && res.status < 300)) return res;
    if (!(lookup && lookup.k === k && lookup.more)) {
      if (!filtersOn(url, k.column)) return res;
      lookup = { k, held: new Map(), more: false };
    }
    const passed = [];
    for (const row of body.value) {
      const got = row && typeof row === 'object' ? row[k.column] : undefined;
      const authored = got === null || got === undefined ? undefined : k.byFold.get(dashboardNameKey(String(got)));
      if (authored === undefined) { passed.push(row); continue; }
      if (!lookup.held.has(authored.value)) lookup.held.set(authored.value, []);
      lookup.held.get(authored.value).push({ text: String(got), id: idOf(row, k.column), row });
    }
    lookup.more = typeof body['@odata.nextLink'] === 'string' && body['@odata.nextLink'] !== '';
    if (lookup.more || !lookup.held.size) return passed.length === body.value.length ? res : { ...res, body: { ...body, value: passed } };
    const { held } = lookup;
    lookup = null;
    const chosen = [];
    for (const [value, rows] of held) {
      const tiers = [(c) => c.text === value, (c) => c.text.toLowerCase() === value.toLowerCase(), () => true];
      for (const tier of tiers) {
        const ids = [...new Map(rows.filter(tier).map((c) => [c.id.key, c])).values()];
        if (ids.length > 1) throw (k.refused = ambiguous(k, value, ids));
        if (ids.length === 1) {
          chosen.push({ ...ids[0].row, [k.column]: value });
          k.found.set(value.toLowerCase(), ids[0].id.stated);
          break;
        }
      }
    }
    return { ...res, body: { ...body, value: [...passed, ...chosen] } };
  };
  const view = Object.create(transport);
  for (const v of ['get', 'getAbsolute']) {
    Object.defineProperty(view, v, {
      enumerable: true,
      configurable: true,
      get: () => (typeof transport[v] === 'function' ? async (...args) => read(args[0], await transport[v](...args)) : transport[v]),
    });
  }
  return view;
};
// Whether a request's URL filters on `column`, as the SDK writes the lookup: `...?$select=...&$filter=contoso_name eq 'Cafe' or ...`,
// percent-encoded or not.
function filtersOn(url, column) {
  let text = String(url || '');
  try { text = decodeURIComponent(text); } catch { /* a malformed escape: read it as written */ }
  return text.includes('$filter=') && text.includes(`${column} eq '`);
}
// A returned row's identity: every property but the key column and the OData annotations. The SDK selects the key column and the
// table's primary id, so this is the id; `shown` is how the refusal names it, `stated` every value
// the row states, whatever else came with the two selected columns and whichever of them is the id: the SDK's id must be one of them.
function idOf(row, column) {
  const rest = Object.keys(row).filter((p) => p !== column && !p.startsWith('@')).sort().map((p) => [p, row[p]]);
  return { key: JSON.stringify(rest), shown: rest.map(([, v]) => String(v)).join(', '), stated: Object.keys(row).filter((p) => !p.startsWith('@')).map((p) => row[p]) };
}
function ambiguous(k, value, candidates) {
  const { row } = k.byValue.get(value);
  return refusal(`sampleData['${k.table}'][${row}]: a re-run looks this row up by ${k.column} '${value}', and the environment holds ${candidates.length} rows `
    + `it could be: ${candidates.map((c) => `'${c.text}' (${c.id.shown})`).join(', ')}. Which one is this row cannot be decided (${FOLD_WORDS}, and none is `
    + `spelt exactly as the row, or more than one is), so the build stopped without creating or reusing it. Delete or rename the extra rows in the `
    + `environment, or give this row the exact ${k.column} of the row it is.`, { code: SAMPLE_DATA_MATCH_AMBIGUOUS });
}
// The key of a seed group for foldedKeyAnswers: the values the SDK will look the rows up by, as it reads them, each with the index of
// its sample row (a group's records are the table's sampleData rows, in order). `table` is the sampleData key as the author wrote it.
// The gate refuses two rows that are one under the fold, so each fold names one row. `refused` is set when the lookup was refused. `keys` is each
// row's key value as the SDK compares it (above; null for a row with none), and `found` what the lookup of the insert being made found: such a value
// -> what the row chosen for it states, its id among it (insert-outcome.js joinIds). The step's caller empties it before each insert.
function keyFoldOf(group, table) {
  if (!group || !group.matchOn) return null;
  const column = group.matchOn.toLowerCase();
  const byFold = new Map();
  const byValue = new Map();
  const valueOfRow = [];
  const keys = group.records.map((r, row) => {
    const v = r && r.body ? r.body[column] : undefined;
    if (v === null || v === undefined || v === '') return null;
    const entry = { value: String(v), row };
    valueOfRow[row] = entry.value;
    byFold.set(dashboardNameKey(entry.value), entry);
    byValue.set(entry.value, entry);
    return entry.value.toLowerCase();
  });
  return { column, table, byFold, byValue, valueOfRow, keys, found: new Map(), refused: null };
}

// `countingWrites(onWrite)` is a transport wrapper for `sdk.withTransport`: each verb is handed on as it is (called on the
// transport, at call time), and a write first calls `onWrite(verb, path)`. Every other property, symbol-keyed ones included (a gate run's
// call entry, engine/context/scope-lineage.js), is read through from the transport by the prototype. A listener `onWrite` answers hears that
// write's answer before whoever sent it does (it is told first), and changes nothing of it. A verb is looked up when
// it is read, so one the transport does not have reads as undefined. `post(args, send)`, when given, sends each POST in the transport's place and answers for it. The view is a plain object, never the transport or a Proxy
// over it: the SDK puts its own guard Proxy around what `wrap` returns, and that may not answer for a frozen property.
const WRITE_VERBS = ['post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const countingWrites = (onWrite, post = null) => (transport) => {
  const view = Object.create(transport);
  for (const v of ['get', ...WRITE_VERBS]) {
    Object.defineProperty(view, v, {
      enumerable: true,
      configurable: true,
      get: () => (typeof transport[v] === 'function' ? (...args) => {
        const listener = v !== 'get' && onWrite(v, args[0]), sent = post && v === 'post' ? post(args, () => transport.post(...args)) : transport[v](...args);
        if (listener) Promise.resolve(sent).then(listener, () => {});
        return sent;
      } : transport[v]),
    });
  }
  return view;
};

// A transport view whose reads and creates go through `rows()` (keyed-sample-rows.js keyedRows) while a step has one: it puts the rows' ids on an insert, and answers for one that was refused because rows are there.
// It is the innermost view, so the others hear one insert and one answer. Every verb is called on the transport itself, as countingWrites does.
const keyedInserts = (rows) => (transport) => {
  const view = Object.create(transport);
  for (const v of ['get', ...WRITE_VERBS]) {
    Object.defineProperty(view, v, {
      enumerable: true,
      configurable: true,
      get: () => (typeof transport[v] === 'function' ? (...args) => { const own = rows(); return own && own[v] ? own[v](args, transport) : transport[v](...args); } : transport[v]),
    });
  }
  return view;
};

// The SDK a sample-data phase seeds through: a view of `sdk` whose transport is `wrap(transport)` (sdk.withTransport), so the step can
// count its writes and read its lookup (above). The view is part of the seeding path - without it a re-run cannot match a row stored
// under another spelling, and could take one row for another - so an SDK that cannot make one (no withTransport, or one that throws
// or answers no SDK) is refused before any sample row is written. Every SDK a shipped route seeds through makes one: the Node host's
// and the engine's own factory (engine/transport/sdk-facade.js createMakerSdkFactory, which the memory and hosted routes use) both
// export withTransport. `live` is false only for an SDK that answers ITSELF without reading through `wrap` - a test double, which has
// no transport to wrap; its steps report as they always have.
const SAMPLE_DATA_VIEW_UNAVAILABLE = 'SAMPLE_DATA_VIEW_UNAVAILABLE';
function sampleSeedingView(sdk, wrap) {
  let live = false;
  let seeder = null;
  try {
    if (sdk && typeof sdk.withTransport === 'function') seeder = sdk.withTransport((t) => { live = true; return wrap(t); });
  } catch { seeder = null; }
  if (!seeder || typeof seeder.seedRecordGraph !== 'function' || (!live && seeder !== sdk)) {
    throw refusal('the SDK this build seeds sample rows through cannot be read through a view (withTransport), so a re-run could not match the rows the '
      + 'environment returns to the sample rows. No sample row was written. Use the SDK bundle this plugin ships.', { code: SAMPLE_DATA_VIEW_UNAVAILABLE });
  }
  return { seeder, live };
}

// Order one entity's sample rows into WAVES by their SELF-references. #544.
//
// `seedRecordGraph` resolves EVERY bind in a group before creating ANY of that group's rows, and
// publishes the group's ids only once it completes. Topological ordering BETWEEN entities (which
// provisionSampleData already does) therefore cannot help WITHIN one: a `$parent` pointing at the
// row's own entity always resolves against an id that does not exist yet, and the whole sample-data
// phase halts - several phases into a build that has already written data. The App Spec cannot work
// around it either, because the plugin, not the author, decides the grouping.
//
// So the plugin splits the group: wave N holds the rows whose self-parents all landed in an earlier
// wave. Returns an array of waves, each an array of ORIGINAL record indices - original, because a
// bind's `parentIndex` is an index into the entity's full sample list and that is what the SDK looks
// up as `createdIds[entity][parentIndex]`.
//
// Returns a single wave when nothing self-references, which is the overwhelmingly common case and
// must stay byte-identical to the previous one-call-per-entity behaviour.
function selfReferenceWaves(entityLogical, records, labelFor) {
  const selfParents = records.map((r) =>
    (r.binds || []).filter((b) => b.parentEntity === entityLogical).map((b) => b.parentIndex));
  if (!selfParents.some((p) => p.length)) return [records.map((_, i) => i)];

  const waveOf = new Array(records.length).fill(-1);
  const waves = [];
  let remaining = records.map((_, i) => i);
  while (remaining.length) {
    const ready = remaining.filter((i) => selfParents[i].every((p) => waveOf[p] >= 0));
    if (!ready.length) {
      // Every remaining row is waiting on another remaining row: a cycle (including a row that is
      // its own parent). Name the rows - "a cycle exists" is not actionable, and the author needs
      // to know WHICH records to break. Failing here also beats looping forever.
      const involved = remaining.map((i) => labelFor(i)).join(', ');
      throw refusal(`sample data for '${entityLogical}' has a $parent cycle among its own rows (${involved}) \u2014 a row cannot be created before its parent. Break the cycle, or set the lookup after the build.`);
    }
    const readySet = new Set(ready);
    for (const i of ready) waveOf[i] = waves.length;
    waves.push(ready);
    remaining = remaining.filter((i) => !readySet.has(i));
  }
  return waves;
}

module.exports = { keyedInserts, countingWrites, foldedKeyAnswers, keyFoldOf, sampleSeedingView, selfReferenceWaves, SAMPLE_DATA_MATCH_AMBIGUOUS, SAMPLE_DATA_VIEW_UNAVAILABLE };
