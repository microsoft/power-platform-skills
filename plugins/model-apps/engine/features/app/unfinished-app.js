'use strict';
// An app an earlier run of this build created and never finished. Until its first publish an app is in the saved layer only, where the build's
// own lookup (the published one) does not see it, and its unique name is taken: a run stopped between the app's create and that publish would
// send a second create, which the service refuses (HTTP 400, 0x80050135), on every run again (live-verified).
//
// WHOSE it is, is told by its id alone. The SDK draws a new app's id and saves the app under it in the workspace (`.maker-workspace/apps/<id>.json`)
// BEFORE it sends the create, and marks it as not sent (`isDirty`) until the create is confirmed. So a row of that id in this environment is the
// app that create made. An app of the same unique name with another id was made by somebody else: it is never written, only named (nameTakenHalt).
//
// Loaded only when the workspace holds such an app, or when a create was refused for its name: a healthy build reads and loads nothing for it.
const { collectionRows } = require('../../managed/app-components.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { envelopeOf } = require('../../transport/governed-answer.js');
const { causeChain, RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');

const NAME_TAKEN = '0x80050135';
const DUPLICATE = '0x80040237';
const lower = (value) => String(value || '').toLowerCase();
const literal = (value) => String(value).replace(/'/g, "''");
const saved = (set, select, filter) => `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${select}&$filter=${filter}`;
const savedApps = (provision, uniqueName) => collectionRows(requestClientOf(provision), saved('appmodules', 'appmoduleid,appmoduleidunique,name', `uniquename eq '${literal(uniqueName)}'`), 'the apps of this unique name, unpublished ones included');

/**
 * Finishes the app of `uniqueName` an earlier run of this build created and did not publish, and answers its id; null when there is none. The
 * create the workspace holds is pushed again under its own id, by the SDK and in its order, so each part the first run did not reach is written
 * as that run would have. Only the two rows that cannot be created twice are answered here when they are there: the app, and its navigation.
 * The rest may be sent again: adding a component an app holds changes nothing, and the SDK reads a setting before it writes it.
 * `push(view, id)` makes the push over the view.
 */
async function finishUnfinishedApp(provision, uniqueName, unsent, push) {
  const rows = await savedApps(provision, uniqueName);
  const app = rows.find((row) => unsent.has(lower(row.appmoduleid)));
  if (!app) return null;
  const id = lower(app.appmoduleid);
  const client = requestClientOf(provision);
  const [map] = await collectionRows(client, saved('sitemaps', 'sitemapid,sitemapxml', `sitemapnameunique eq '${literal(uniqueName)}'`), 'the navigation of this unique name');
  const linked = map ? await collectionRows(client, `/appmodulecomponents?$select=objectid&$filter=_appmoduleidunique_value eq ${lower(app.appmoduleidunique)} and componenttype eq 62`, `the navigation of app ${id}`) : [];
  // The SDK draws the id of the navigation it creates (`drawn`). Once that create is answered with the row that is there, whatever the push sends
  // after it - the app's components, a rollback - names that row instead.
  let drawn = null;
  const named = (value) => (drawn === null || value === undefined ? value : JSON.parse(JSON.stringify(value).split(drawn).join(lower(map.sitemapid))));
  const post = async (transport, url, body, options) => {
    const path = String(url).split('?')[0];
    if (/\/appmodules$/.test(path) && lower(body && body.appmoduleid) === id) return { status: 204, headers: { 'odata-entityid': `${path}(${id})` }, body: '' };
    // The navigation is this app's when the app holds it, or when it is, to the byte, the one this create sends (the run stopped before it was
    // linked). Any other of its name is sent for, and the service's refusal is the create's.
    if (map && /\/sitemaps$/.test(path) && (linked.some((row) => lower(row.objectid) === lower(map.sitemapid)) || map.sitemapxml === body.sitemapxml)) {
      drawn = lower(body.sitemapid);
      return { status: 201, headers: {}, body: { sitemapid: drawn, '@odata.etag': map['@odata.etag'] } };
    }
    const answer = await transport.post(named(url), named(body), options);
    // A role the app already has: a draft does not show its roles, so this is how it is known.
    const linkedBefore = /\/appmoduleroles_association\/\$ref$/.test(path) && answer.status >= 400 && (envelopeOf(answer.body) || {}).code === DUPLICATE;
    return linkedBefore ? { status: 204, headers: {}, body: '' } : answer;
  };
  await push(provision.withTransport((transport) => new Proxy({}, {
    get: (_, key) => {
      const member = Reflect.get(transport, key, transport);
      if (key === 'post') return (...args) => post(transport, ...args);
      // A read's and a delete's second argument is its options, which are handed on as they are.
      return typeof member !== 'function' ? member : (url, ...rest) => Reflect.apply(member, transport, [named(url), ...(['get', 'delete'].includes(key) ? rest : [named(rest[0]), ...rest.slice(1)])]);
    },
    has: (_, key) => key in transport,
  })), id);
  return id;
}

/**
 * What a create that failed with `cause` stops with: `cause` itself, unless the service refused it because another app has its unique name (its own
 * code for that, on its HTTP 400). Then the stop says which app has it, that nothing of it was changed, and what the maker can do.
 */
async function nameTakenHalt(provision, uniqueName, cause) {
  if (!causeChain(cause).some((e) => e && e.statusCode === 400 && (envelopeOf(e.cause) || {}).code === NAME_TAKEN)) return cause;
  let rows = [];
  try { rows = await savedApps(provision, uniqueName); } catch { /* it is then named by its unique name alone */ }
  const which = rows.length ? rows.map((row) => `"${row.name}" (app id ${lower(row.appmoduleid)})`).join(' and ') : 'an app that could not be read';
  return new BuildHalt(`the app was not created: its unique name '${uniqueName}' is taken by ${which}, which this build has no record of making, so it was not changed. An app that was never published is not found by a build. `
    + 'If it is yours to update, publish it in Power Apps and run the build again; if it is a leftover, delete it there first; otherwise give this app another app.uniqueName in the spec.',
  { phase: 'app-shell', code: 'app-name-taken', recoverable: true, retry: RETRY.NEVER, cause });
}

module.exports = { finishUnfinishedApp, nameTakenHalt };
