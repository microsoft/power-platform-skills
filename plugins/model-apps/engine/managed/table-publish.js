'use strict';
// The tables a spec names, the tables the build publishes before the app, the one PublishXml that publishes tables, and the read of which forms, views and
// charts of the spec's tables are saved but not published. The build (sdk-build.js) uses them twice:
//   * before it writes or publishes the app, it publishes the tables it changed and the ones whose forms or charts the app holds once the build has written it:
//     those its saved component list PROVES it holds (readAppFormChartTables) and those whose Main forms its own write adds to it (appWriteTables for a write of the
//     spec's navigation, appPushTables for a write of another: the navigation that write sends decides, not the spec's); publishTablesBeforeApp sends them, and preAppTables says which;
//   * a build that stops before its publish phase says what ALL the spec's tables still hold saved and not published (settleOwedPublishes; specTables
//     is the list it reads). That read changes nothing, so it can be as wide as the spec; the publish above cannot.
// A table's publish ships everything saved on that table, whoever saved it, so the two lists are deliberately not the same list: a table the spec only
// declares, a lookup column's target, a table only a page reads and one that only `app.tables` pins are read and reported but never published, because
// nothing says the app holds a form or a chart of them.
// Both go through the raw client the build already uses for table metadata (`provision.dataverse`): the SDK's artifact publish names a table only through
// a form, view or chart it holds in its workspace, and a table the build did not change has none.
const { collectionRows, readAppComponentInventory, TABLE_NAME } = require('./app-components.js');
const { sitemapEntityTables } = require('../contract/app-spec.js');
const { odataFilterLiteral } = require('../contract/odata.js');
const { postPublishXml, saysPublished } = require('../codec/publish-xml.js');
// The key a failed publish's answer rides under (transport/governed-answer.js PUBLISH_RESPONSE): registered, so this loads nothing for it.
const PUBLISH_RESPONSE = Symbol.for('power-platform-skills.model-apps.publish-response');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { diagnosticText, shapeReplacer } = require('../contract/token-shapes.js');

// Lower-case logical names, each once, in the order given; a name that cannot be a table's is left out. `add` and `list` of one collection.
function namesCollector() {
  const out = [];
  const seen = new Set();
  return {
    add: (name) => {
      const logical = typeof name === 'string' ? name.trim().toLowerCase() : '';
      if (!TABLE_NAME.test(logical) || seen.has(logical)) return;
      seen.add(logical);
      out.push(logical);
    },
    list: () => out,
  };
}
// The tables of a spec's sections, each section on its own: the spec may be any shape (a halted build reads it too, and a spec that never passed
// validation can hold anything), so each is guarded and none throws.
const objectsOf = (list) => (Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : []);
const declaredTables = (s) => objectsOf(s.entities).map((e) => e.schemaName);
// The tables of the forms, views and charts the spec authors, kind by kind in that order.
const authoredTables = (s) => [...objectsOf(s.forms), ...objectsOf(s.views), ...objectsOf(s.charts)].map((a) => a.entity);
const pinnedTables = (s) => (s.app && Array.isArray(s.app.tables) ? s.app.tables : []);
function navigationTables(s) {
  try {
    return sitemapEntityTables(s);
  } catch {
    return []; // the navigation of a spec that never passed validation can be any shape; this also runs where a build has halted, and must not throw
  }
}
// A page's data sources: tables the page reads, and whose default public view the pages phase pins into the app. Validation only LINTS one that is
// not declared in `entities` (a standard table is fine), so a valid spec can name a table here and nowhere else.
const pageDataSources = (s) => objectsOf(s.pages).flatMap((p) => (Array.isArray(p.dataSources) ? p.dataSources : []));
const specObject = (spec) => (spec && typeof spec === 'object' ? spec : {});

// Every table the spec names, as lower-case logical names, each once, in the order the spec gives them: the tables it declares (`existing` ones
// too: the build reuses them), then whatever its forms, views, charts, `app.tables`, navigation and pages' data sources name that it does not
// declare. A spec that passed validation names no other table than the ones it declares, except in `app.tables` and in a page's `dataSources`.
// This is what a halted build READS, and it is as wide as the spec on purpose: that read changes nothing. It is not what the build publishes
// (preAppTables): naming a table in the spec says nothing about what the app holds of it.
function specTables(spec) {
  const s = specObject(spec);
  const collected = namesCollector();
  for (const name of [...declaredTables(s), ...authoredTables(s), ...pinnedTables(s), ...navigationTables(s), ...pageDataSources(s)]) collected.add(name);
  return collected.list();
}

// The tables whose active Main forms a PUSH of the app adds to it, from the navigation that push sends. The SDK's write of an app (the create, and every push of an existing one)
// enumerates, for the tables of the sitemap's Entity subareas and for those alone, their active Main forms (`type eq 2 and formactivationstate eq 1`), and adds each to the app as a
// component; the Main-form list the pushed app carries (`components.mainFormsByTable`) restricts a table to the forms it names and nothing else of it is added. A table only `app.tables`
// pins is not one of them: the plugin pins it as a table component (app-components.js pinAppTables) and the SDK expands no form of it. publish-scope-real-bundle.test.js runs the real SDK
// to pin both facts.
// These are the tables whose forms the app's saved component list CANNOT prove before the write, because the forms are not in it yet; and a form that is live with a label saved and not
// published, pinned by this very write, would be published with the app before its table was: the strand publishReconciledTables measured. So they are published first, on how the SDK
// writes the app rather than on a read, which could only find what the write is about to add.
// WHICH navigation is the writer's to say, because it is the one that writer SENDS and the spec's is not always it: the writers that write the spec's app (the create, the app step's push and
// the pages finalizer's) send the spec's navigation (appWriteTables); the placement of a default view pushes the app it fetched, whose navigation is the server's, a maker's changes in the
// designer included; the push that only carries the routing description re-sends the workspace copy's, which is the server's too. Naming a table the pushed navigation does not hold would
// release a maker's unfinished work on a table the app no longer has, and leaving out one it holds would strand the form its push adds. `entityTables` is the tables of the Entity entries of
// that navigation, and `mainFormsByTable` the Main-form list that push carries ({ <lower-case table>: [form id, ...] }), or undefined when it carries none.
// A table counts only if at least one of its forms will be in the app: a table whose Main-form list is empty adds none, and is left out. In the order the navigation gives them.
function appPushTables(entityTables, mainFormsByTable) {
  const restricted = mainFormsByTable && typeof mainFormsByTable === 'object' ? mainFormsByTable : {};
  const names = namesCollector();
  for (const table of Array.isArray(entityTables) ? entityTables : []) {
    const allowed = restricted[String(table).toLowerCase()];
    if (Array.isArray(allowed) && !allowed.length) continue;
    names.add(table);
  }
  return names.list();
}

// appPushTables for a writer that sends the SPEC's navigation: the tables of its Entity entries, from the spec alone. `mainFormsByTable` is the resolved list of the spec's `app.mainForms`
// (resolveMainForms), or undefined when the spec has none.
function appWriteTables(spec, mainFormsByTable) {
  return appPushTables(navigationTables(specObject(spec)), mainFormsByTable);
}

// The tables the build publishes before the app:
//   reconciled  the tables whose existing views and forms the build reconciled (the tables the SDK's own publish of them covered before)
//   charted     the tables of the charts the build wrote: a created chart, or a description it PATCHed
//   added       the tables whose Main forms the build's own write of the app adds to it (appWriteTables, appPushTables)
//   held        the tables whose forms or charts the app holds on the server (readAppFormChartTables), when that read was complete; omit it otherwise
// Without `held` this is what the build changed and what its write of the app adds, which is also what it publishes when the app is new (it holds nothing on the
// server yet) or when what it holds could not be proven. The spec decides only what the build itself writes: what the app already holds is what its component
// list says, whether or not the spec names the table, and a table the spec only names (declared, a lookup column's target, a page's data source, an `app.tables`
// pin) is not the app's to publish.
// In name order: the reconciles finish in no fixed order, and the same request every run is easier to compare and to assert.
function preAppTables({ reconciled = [], charted = [], added = [], held } = {}) {
  const names = namesCollector();
  for (const name of [...reconciled, ...charted, ...added, ...(held instanceof Set ? held : [])]) names.add(name);
  return names.list().sort();
}

// `a, b and 3 more`: at most `max` names, then how many were left out. For a message, where a spec of fifty tables must not print fifty names.
function tableList(names, max) {
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

const xmlText = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The ParameterXml that publishes `names` (see publishTablesXml below).
const tablesPublishXml = (names) => `<importexportxml><entities>${names.map((t) => `<entity>${xmlText(t)}</entity>`).join('')}</entities></importexportxml>`;

// Publish `tables` in ONE request. Dataverse's PublishXml takes the tables as entity elements:
//   POST /PublishXml  { ParameterXml: "<importexportxml><entities><entity>contoso_task</entity><entity>contoso_note</entity></entities></importexportxml>" }
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml
// A table's publish ships every pending customization on it (the SDK warns of this as ENTITY_ENVELOPE_ALSO_SHIPS_UNRELATED_UNPUBLISHED_CHANGES), so
// naming a table publishes what anyone saved on it, not only what the build did.
//
// Reported by value, never thrown: the callers publish what a maker saved or what a label repair changed, none of which may stop a build. The
// client answers `{ status, body }` and does not throw on an HTTP error (host/sdk-http-client.js); a transport failure does throw. The client
// sends a publish once, so a refusal - the customization lock's 429 included - is reported as it came; a deadlock victim is sent again by
// the client alone (host/sdk-http-client.js; see engine/codec/publish-xml.js). A 2xx that carries an error is a failure of unknown outcome
// (saysPublished). A refusal's platform text, when it gives one, is kept: `{ "error": { "code": "0x80040217", "message": "..." } }`.
// `facts: true` adds `facts` to a failure: the answer's status, its `error.code` and a thrown failure's `code`, as they came and UNCHECKED. A caller
// that must not print the platform's text (a build with commandStates) words the failure from them alone, through a formatter that checks each
// (host/command-state-contract.js serviceAnswerText). Without it the answer is exactly what it always was.
async function publishTablesXml(client, tables, { facts = false } = {}) {
  const names = Array.isArray(tables) ? tables : [];
  if (!names.length) return { ok: true };
  // What the answer said (`answer`: its status and Dataverse code), and the error when the request threw, ride along on every failure, not enumerable (never printed or
  // compared), with or without `facts`, and the answer itself under PUBLISH_RESPONSE: only they show whether the request may have been applied (transport/governed-answer.js classOf).
  const failed = (reason, answer, thrown, response) => Object.defineProperties(facts ? { ok: false, reason, facts: answer } : { ok: false, reason }, {
    answered: { value: answer }, ...(thrown !== undefined ? { thrown: { value: thrown } } : {}), ...(response ? { [PUBLISH_RESPONSE]: { value: response } } : {}),
  });
  if (!client || typeof client.post !== 'function') return Object.defineProperty(failed('no client to publish with', {}), 'unsent', { value: true });
  try {
    const response = await postPublishXml(client, tablesPublishXml(names));
    if (saysPublished(response)) return { ok: true };
    const error = response && response.body && typeof response.body === 'object' ? response.body.error || response.body.Error : undefined;
    const said = error && error.message;
    return failed(`PublishXml answered HTTP ${response && response.status}${typeof said === 'string' && said ? `: ${said}` : ''}`, { status: response && response.status, dataverseCode: error && error.code }, undefined, response);
  } catch (e) {
    return failed((e && e.message) || String(e), { systemCode: e && e.code }, e);
  }
}

// The three kinds of record a table's publish ships that this plugin builds, with the collection that holds each, its id and name columns and
// the column that names its table (the same ones app-components.js reads for an app's components).
const LAYERED = [
  { kind: 'view', label: 'the saved views', collection: 'savedqueries', idField: 'savedqueryid', tableField: 'returnedtypecode' },
  { kind: 'form', label: 'the saved forms', collection: 'systemforms', idField: 'formid', tableField: 'objecttypecode' },
  { kind: 'chart', label: 'the saved charts', collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid', tableField: 'primaryentitytypecode' },
];
// `$filter` terms per request. A spec of dozens of tables must not become one URL a gateway refuses; the apps' reads chunk their filters the same way.
const TABLES_PER_READ = 20;
// A record's `componentstate`: 0 Published, 1 Unpublished, 2 Deleted, 3 Deleted Unpublished. A saved edit or a record never published is 1, a
// deletion nobody published is 3, and 2 is a deletion that is live.
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/savedquery (the same choice on systemform and savedqueryvisualization)
const UNPUBLISHED = 1;
const DELETED_UNPUBLISHED = 3;
// A reason is shown in a warning; the platform's own text can run to a page.
const MAX_REASON = 300;

// The message `collectionRows` makes of a refused read carries the request's whole URL, and with twenty tables in `$filter` that is a
// kilometre of text before the platform's own words, which are what a reader needs and what a cut would drop:
//   the saved views: HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name,returnedtypecode,componentstate&$filter=returnedtypecode eq 'contoso_task' or returnedtypecode eq 'contoso_note': <the platform's message>
// The label says which read it was, so the URL goes; what is left is `the saved views: HTTP 400: <the platform's message>`. The query has no colon
// in it (the names in `$filter` are logical names), so it ends at the first `: ` after it, which is where the platform's message starts.
const reasonWithoutUrl = (message) => message.replace(/ from (?:https?:\/\/[^?\s]*|\/[^?\s]*)(?:\?[^:]*)?(?=: |$)/, '');
// What a warning shows of a failure: without the request's URL, and cut where the platform's own text runs to a page.
const clipReason = (message) => {
  const reason = reasonWithoutUrl(diagnosticText(message));
  return reason.length > MAX_REASON ? `${reason.slice(0, MAX_REASON)}\u2026` : reason;
};

// A record's `componentstate` as a number, or null when it is not one of the four states. A number or a numeric string is read, and nothing else:
// `true` and `''` would otherwise be 1 and 0 to `Number()`, and a record read as published because its state is unreadable is the one error this
// read must not make.
function stateOf(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= 3 ? value : null;
  if (typeof value === 'string' && /^\s*[0-3]\s*$/.test(value)) return Number(value);
  return null;
}
// A malformed field is read for shapes WHOLE, then cut to 40 characters: a credential-named member cut before its closing quote is no longer a shape.
const shown = (value) => (typeof value === 'string' ? `'${diagnosticText(value).slice(0, 40)}'` : diagnosticText(String(JSON.stringify(value, shapeReplacer))).slice(0, 40));

// Publishes the tables whose definition the data model changed (`publish(tables)`), less those `barrier` withholds. `look(tables)` is asked first, and may refuse: the tables it did not
// put on the barrier are published all the same - their definition is saved, and no later run would find it changed - and then its refusal is thrown.
async function publishDefinitionTables({ tables, label, barrier, look, publish }) {
  const changed = [...tables];
  let refused = null;
  const looking = changed.length && look ? look(changed) : undefined;
  if (looking) await looking.catch((error) => { refused = error; });
  const list = barrier ? barrier.allowTables(changed, label) : changed;
  if (list.length) await publish(list);
  if (refused) throw refused;
}

// Which forms, views and charts on `tables` are saved but not published: the SAVED layer of each collection, which the platform answers with a
// `componentstate` for every record:
//   GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name,returnedtypecode,componentstate&$filter=returnedtypecode eq 'contoso_task' or returnedtypecode eq 'contoso_note'
//   { "value": [ { "savedqueryid": "11111111-...", "name": "Open Tasks", "returnedtypecode": "contoso_task", "componentstate": 1 } ] }
// The function is bound to these three collections and composable with `$select` and `$filter`:
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple
// A record with a saved edit may be answered once (state 1) or in both layers (a state 0 row and a state 1 row, as `currentLayerRows` documents
// for apps), so a record is listed when ANY of its rows is not published, once.
//
// `{ ok: true, byTable }`: the tables of `tables` that hold something, in the order given, each with its records (`{ kind, name, deleted? }`,
// views then forms then charts, by name). `{ ok: false, reason }` when any read failed or answered something that cannot be relied on, and then
// NO list: a partial one would read as the whole. A row the read cannot place is such an answer, not a record that is published: one that carries
// no state, or a state that is none of the four, or no id (two records of one name would collapse into one), or no table (it may be the very one a
// reader is asking about). The three collections are read one after the other, so a bad row in the last one makes the first one's list unreadable too.
//
// `facts: true` adds `facts` to a failure, as publishTablesXml does, UNCHECKED: `read`, the label of the read that failed (`the saved views`),
// and what failed about it - the answer's status and its `error.code` (`problem: 'failed'`), a thrown failure's `code`, an answer that is not a
// list (`not-a-list`) or whose next-page link is not one (`malformed-link`), the field a row got wrong (`malformed-field`, `componentstate`), a
// row that cannot be placed (`unplaceable`), else `unexpected`. A caller that must not print the platform's text (a build with commandStates)
// says the failure from them alone (describeSavedNotPublished, `checked`). Without it the answer is exactly what it always was.
//
// `kinds` reads only those of the three; `modifier: true` also answers each record's `id` and its `modifiedBy`, the account that last changed it (`_modifiedby_value`), when the answer names one.
// `perRead`: how many tables one request names.
async function readSavedNotPublished(client, tables, { facts = false, kinds = null, modifier = false, perRead = TABLES_PER_READ } = {}) {
  const wanted = [...new Set((Array.isArray(tables) ? tables : []).map((t) => String(t).toLowerCase()))];
  if (!wanted.length) return { ok: true, byTable: new Map() };
  if (!client || typeof client.get !== 'function') return { ok: false, reason: 'no client to read with', ...(facts ? { facts: { problem: 'unexpected' } } : {}) };
  const found = new Map(wanted.map((table) => [table, new Map()]));
  // With `facts`, every answer the read gets is looked at as it comes (collectionRows makes its failures of the answer's text): the last one
  // that is not a usable page is what failed, and a thrown read is its own code.
  let reading = null;
  let failure = null;
  let reader = client;
  if (facts) {
    const look = (response) => {
      const body = response && response.body;
      if (!response || response.status < 200 || response.status >= 300) {
        const error = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : {};
        failure = { problem: 'failed', status: response && response.status, dataverseCode: error.code };
      } else if (!body || !Array.isArray(body.value)) failure = { problem: 'not-a-list' };
      else if (body['@odata.nextLink'] !== undefined && (typeof body['@odata.nextLink'] !== 'string' || !body['@odata.nextLink'])) failure = { problem: 'malformed-link' };
      return response;
    };
    const asked = (fn) => async (...args) => {
      try {
        return look(await fn(...args));
      } catch (e) {
        failure = { problem: 'failed', systemCode: e && e.code };
        throw e;
      }
    };
    reader = { get: asked(client.get.bind(client)) };
    if (typeof client.getAbsolute === 'function') reader.getAbsolute = asked(client.getAbsolute.bind(client));
    if (typeof client.apiUrl === 'function') reader.apiUrl = client.apiUrl.bind(client);
  }
  try {
    for (const layer of kinds ? LAYERED.filter(({ kind }) => kinds.includes(kind)) : LAYERED) {
      reading = layer.label;
      for (let start = 0; start < wanted.length; start += perRead) {
        const filter = wanted.slice(start, start + perRead).map((table) => `${layer.tableField} eq ${odataFilterLiteral(table, { preserveSpelling: true })}`).join(' or ');
        failure = null;
        const rows = await collectionRows(reader,
          `/${layer.collection}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${layer.idField},name,${layer.tableField},componentstate${modifier ? ',_modifiedby_value' : ''}&$filter=${filter}`,
          layer.label);
        for (const row of rows) {
          const state = row && row.componentstate;
          failure = { problem: 'malformed-field', field: 'componentstate' };
          if (state === undefined || state === null) throw new Error(`${layer.label}: the answer names no saved or published state (componentstate), so what is published cannot be told`);
          const code = stateOf(state);
          if (code === null) throw new Error(`${layer.label}: a record carries componentstate ${shown(state)}, which is not a saved or published state`);
          failure = { problem: 'unplaceable' };
          const tableValue = row[layer.tableField];
          if (typeof tableValue !== 'string' || !tableValue.trim()) throw new Error(`${layer.label}: a record has no ${layer.tableField}, so the table it belongs to cannot be told`);
          const idValue = row[layer.idField];
          if (typeof idValue !== 'string' || !idValue.trim()) throw new Error(`${layer.label}: a record has no ${layer.idField}, so it cannot be told from another`);
          failure = null;
          const table = tableValue.trim().toLowerCase();
          if (!found.has(table) || (code !== UNPUBLISHED && code !== DELETED_UNPUBLISHED)) continue;
          const id = idValue.trim().toLowerCase();
          const name = typeof row.name === 'string' && row.name ? row.name : id;
          found.get(table).set(`${layer.kind}:${id}`, { kind: layer.kind, name, ...(modifier ? { id } : {}), ...(code === DELETED_UNPUBLISHED ? { deleted: true } : {}), ...(modifier && typeof row._modifiedby_value === 'string' ? { modifiedBy: row._modifiedby_value } : {}) });
        }
      }
    }
  } catch (e) {
    const reason = clipReason((e && e.message) || e);
    if (!facts) return { ok: false, reason };
    return { ok: false, reason, facts: { read: reading, ...(failure || { problem: 'unexpected' }) } };
  }
  const kindOrder = LAYERED.map((layer) => layer.kind);
  const byTable = new Map();
  for (const [table, records] of found) {
    if (!records.size) continue;
    byTable.set(table, [...records.values()].sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
  }
  return { ok: true, byTable };
}

// The component types whose tables prove the app holds a FORM or a CHART of a table: 60 and 59 (app-components.js APP_COMPONENT_ENTITY_SOURCES). A table
// component (1) says the app lists the table, and a view (26) says it holds a view of it; neither says a form or a chart of the table is in the app. A
// page's pinned default view is a view, a navigation entry a table component, and the app's publish is only known to leave a saved form label out
// (measured), with a chart's description the open question; so only these two count. It also keeps the read cheap: a table component costs one
// metadata read each, which an app of fifty tables would pay serially on every build.
const FORM_COMPONENT = 60;
const CHART_COMPONENT = 59;

// The tables whose forms or charts an EXISTING app holds, read from its current (saved) layer on the server: its component list, and the table of each
// form and chart in it (app-components.js readAppComponentInventory, the read the download makes, narrowed to these two types, required to identify every
// component and made in the saved layer):
//   { ok: true, tables: Set<lower-case logical name>, forms: Set<...>, formIds: Set<id> }   `forms` are the tables the app holds a FORM of; `tables` adds the charts'; `formIds` the
//                                                                           forms and dashboards themselves
//   { ok: false, reason }                                                  something could not be read or identified, and then NO tables
// Complete or nothing: a list that left out a table the app holds a form of would let the build publish less than it should without saying so, and a
// partial list handed back would invite a caller to treat it as the whole. The component list names ids; one that no lookup answers for (a stale
// component, a record the caller may not read), or that an answer cannot place (no usable table, two different tables), is such a hole.
// Use the SAVED layer to match the current component list: plain lookups may omit draft forms and charts, leaving their tables unprotected.
// Type-0 dashboard identity is a visibility exception; it does not make plain reads a complete source for all components.
// Never throws: a build that cannot tell what the app holds publishes only what it changed, and says so (describeUnreadAppComponents).
async function readAppFormChartTables(sdk, appId) {
  const none = (reason) => ({ ok: false, reason });
  if (!appId) return none('the app has no id to read its components by');
  if (!sdk || !requestClientOf(sdk) || typeof requestClientOf(sdk).get !== 'function') return none('no client to read the app with');
  try {
    const inventory = await readAppComponentInventory(sdk, appId, { componentTypes: [FORM_COMPONENT, CHART_COMPONENT], requireIdentified: true, savedLayer: true });
    // The layer's own reason when the app could not be found at all; otherwise the first of the notes about what could not be read or identified.
    const reason = !inventory.layer.ok ? inventory.layer.reason : (inventory.notes[0] && inventory.notes[0].reason);
    if (reason) return none(clipReason(reason));
    const lowerCased = (names) => new Set([...(names || [])].map((name) => String(name).toLowerCase()));
    const forms = lowerCased(inventory.assetTablesByType.get(FORM_COMPONENT));
    const formIds = new Set((inventory.components.get(FORM_COMPONENT) || []).map((row) => String(row.objectid).replace(/[{}]/g, '').toLowerCase()));
    return { ok: true, tables: new Set([...forms, ...lowerCased(inventory.assetTablesByType.get(CHART_COMPONENT))]), forms, formIds };
  } catch (e) {
    return none(clipReason((e && e.message) || e));
  }
}

// readAppFormChartTables for one run, made once for each app, whoever asks first: the look for unpublished changes before anything of the run is published (build/writer/others-work.js), or the publish
// before the app (build/writer/run-publish-app.js). No step in between writes the app. An answer that failed is asked again.
function appHoldingsOnce(sdk) {
  const read = new Map();
  return (appId) => {
    const id = String(appId).toLowerCase();
    if (!read.has(id)) read.set(id, readAppFormChartTables(sdk, appId).then((answer) => { if (!answer.ok) read.delete(id); return answer; }));
    return read.get(id);
  };
}

// How much of a list a message carries: six records to a table, ten tables, twenty table names.
const MAX_RECORDS = 6;
const MAX_TABLES = 10;
const MAX_NAMES = 20;

// The sentence a halted build adds when it stopped before its publish phase: what `read` found saved and not published on the spec's tables, or
// - when it could not read - that it could not, with the tables to publish. `null` when there is nothing to say: nothing is saved and
// unpublished. It names forms, views and charts only, and says so: a column or a command saved and not published is not read here.
// `checked` (a build with commandStates): a read that failed is said by its checked facts (readSavedNotPublished `facts`, worded by
// command-state-contract.js serviceAnswerText): which read it was, by one of the three fixed labels, and what failed, never the platform's
// text. What a read that succeeded found is said the same either way: the names of the maker's own forms, views and charts.
function describeSavedNotPublished(read, tables, { checked = false } = {}) {
  if (!read) return null;
  const names = [...new Set((Array.isArray(tables) ? tables : []).map((t) => String(t)))];
  if (!read.ok) {
    if (!names.length) return null;
    let reason = read.reason;
    if (checked) {
      const { serviceAnswerText } = require('../contract/command-state-contract.js');
      const { read: label, ...failure } = read.facts || { problem: 'unexpected' };
      const which = LAYERED.find((layer) => layer.label === label);
      reason = `${which ? `${which.label}: ` : ''}${serviceAnswerText(failure)}`;
    }
    return `which forms, views and charts on the spec's tables are saved but not published could not be read (${reason}). Run the build again with --publish, or publish these tables in Power Apps: ${tableList(names, MAX_NAMES)}.`;
  }
  if (!read.byTable || !read.byTable.size) return null;
  const records = (list) => {
    const shown = list.map((r) => `${r.kind} ${r.name}${r.deleted ? ' (deleted)' : ''}`);
    return tableList(shown, MAX_RECORDS);
  };
  const entries = [...read.byTable];
  const listed = entries.slice(0, MAX_TABLES).map(([table, list]) => `${table}: ${records(list)}`).join('; ');
  const left = entries.length - MAX_TABLES;
  return `forms, views and charts saved but not published on the spec's tables \u2014 ${listed}${left > 0 ? `; and ${left} more table${left === 1 ? '' : 's'}` : ''}. `
    + "Run the build again with --publish, or publish those tables in Power Apps: a table's publish ships everything saved on it, whoever saved it. Columns and other kinds of change were not read.";
}

// What the form-label risk is, as the build has measured it (sdk-build.js, publishReconciledTables): a PublishXml that names only the app, sent after a form's
// label change was saved and before its table's own publish, leaves the label unpublished, and a later publish of the table does not release it. The
// measurement is of FORM labels; nothing is claimed here for anything else, and the recovery says "may" because a re-save has not been measured.
const LABEL_RISK = 'a label someone saved on a form there and did not publish may stay unpublished once the app is published (Dataverse leaves it out of the '
  + 'published form, and a later publish of the table does not release it, as measured for forms), so it may have to be saved again and then published with its table before the app.';

// The warning for the one PublishXml before the app being refused, for the tables the SDK's own publish of the reconciled ones does not cover (a
// refusal of THAT halts the build, so it never gets here). The build goes on, so the warning says what that leaves open, plainly:
//   reason   why the request failed, as publishTablesXml reports it
//   tables   the tables the request named that nothing else published
//   saved    Map<table, names[]> of what THIS build saved on a table (`view Open Tickets`, `chart By Area`): what it created, or a chart whose description it wrote
//   described  Map<table, Set<chart name>> of the charts whose DESCRIPTION this build wrote, which a name in `saved` reads the same as a created chart
//   forms    Set<table> of the tables the app is PROVEN to hold a form of (readAppFormChartTables), when that was read
//   added    the tables whose Main forms the build's own write of the app adds (appWriteTables, appPushTables): the app may not hold them yet, so they are worded "or adds"
// The concerns are independent and a table can carry both: what this build saved goes out with the build's final publish, after the app's own (nothing is
// claimed for a chart's description: whether the app's publish holds it back has not been measured), and a form the app holds on the table, or this build adds
// to it, may have a label somebody else saved and never published, which carries the measured risk. A table is not "this build's" or "somebody else's": the
// chart this build wrote and the form a maker saved can be on the same one, and each is said.
function describePreAppRefusal({ reason, tables, saved, described, forms, added } = {}) {
  const names = [...new Set((Array.isArray(tables) ? tables : []).map((t) => String(t)))];
  if (!names.length) return null;
  const savedOn = saved instanceof Map ? saved : new Map();
  const describedOn = described instanceof Map ? described : new Map();
  const formsOn = forms instanceof Set ? forms : new Set();
  const addedOn = new Set(added instanceof Set || Array.isArray(added) ? [...added] : []);
  const itemsOf = (table) => [...(savedOn.get(table) || [])].map((item) => (/^chart /.test(item) && describedOn.has(table) && describedOn.get(table).has(item.slice(6)) ? `the description of ${item}` : item));
  const own = names.filter((table) => itemsOf(table).length);
  const labelled = names.filter((table) => formsOn.has(table) || addedOn.has(table));
  const many = names.length > 1;
  const parts = [`could not publish ${many ? 'tables' : 'table'} ${tableList(names, MAX_NAMES)} before the app (${reason}), so the app's publish will come first and the protection the build gives what is saved on ${many ? 'them' : 'it'} did not apply.`];
  if (own.length) {
    const listed = own.map((table) => `${tableList(itemsOf(table), MAX_RECORDS)} on ${table}`).join('; ');
    const several = own.flatMap(itemsOf).length > 1;
    const chart = own.some((table) => itemsOf(table).some((item) => /chart /.test(item)));
    parts.push(`This build saved ${listed}; ${several ? 'they go' : 'it goes'} out with the build's final publish, after the app's.`
      + `${chart ? " Whether the app's publish holds back a chart's description saved before it has not been measured." : ''}`);
  }
  if (labelled.length) {
    const adding = labelled.some((table) => !formsOn.has(table));
    parts.push(`The app holds${adding ? ", or this build's write of it adds," : ''} forms of ${tableList(labelled, MAX_NAMES)}: ${LABEL_RISK}`);
  }
  parts.push(`Publish ${many ? 'those tables' : 'that table'} in Power Apps before the app is next published, or run the build again once the cause is cleared: it sends this request first again.`);
  return parts.join(' ');
}

// The warning for what the app holds not being readable, or not identifiable (readAppFormChartTables answered `ok: false`): only what the build changed
// and what its own write of the app adds (`added`: the Main forms of the navigation's tables, which no read is needed to know) was published before the app's
// own publish, which is the safe side - a table's publish ships what anyone saved on it, so a table not PROVEN to be the app's is not published on a guess.
// It says which proof failed and that a build that can read it covers those tables, and what the risk is for a table whose forms the app does hold. It names
// no table and tells nobody to publish one: it cannot say which tables the app holds, which is the point.
function describeUnreadAppComponents({ reason, added } = {}) {
  const adds = (added instanceof Set || Array.isArray(added)) && [...added].length > 0;
  const published = adds ? "only the tables this build changed and the navigation's tables, whose Main forms its own write of the app adds" : 'only the tables this build changed';
  return `could not tell which tables the forms and charts the app already holds belong to (${reason}), so before the app's own publish it published ${published}. `
    + 'Any other table the app holds a form or chart of (one a maker added to it in the designer, say) was not published first: a label someone saved on a form there and did not publish may stay unpublished once the app is published '
    + '(Dataverse leaves it out of the published form, and a later publish of the table does not release it, as measured for forms), so one that does not show may have to be saved again. '
    + "Run the build again once the cause is cleared: it then publishes the tables whose forms or charts the app holds before the app's own publish.";
}

module.exports = { publishDefinitionTables, clipReason,
  specTables, appWriteTables, appPushTables, preAppTables, tableList, publishTablesXml, tablesPublishXml, readSavedNotPublished, describeSavedNotPublished,
  readAppFormChartTables, appHoldingsOnce, describePreAppRefusal, describeUnreadAppComponents,
};
