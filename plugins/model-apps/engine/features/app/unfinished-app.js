'use strict';
// An app an earlier run of this build created and never finished. Until its first publish an app is in the saved layer only, where the build's
// own lookup (the published one) does not see it, and its unique name is taken: a run stopped between the app's create and that publish would
// send a second create, which the service refuses (HTTP 400, 0x80050135), on every run again (live-verified).
//
// WHICH app it is, is told by its id alone. The SDK draws a new app's id and saves the app under it in the workspace (`.maker-workspace/apps/<id>.json`),
// with the id of its navigation (build/writer/run-publish-app.js create), BEFORE it sends the create, and marks it as not sent (`isDirty`)
// until the create is confirmed. An app of the same unique name with another id was made by somebody else: it is never written, only named.
//
// WHETHER it may be finished without asking is another question, which the id does not answer: a maker can have edited or published that app since.
// So it is compared with what the recorded create sends. As that create left it, it is finished; edited or published, it is an app that exists,
// and the build's ordinary guard decides (build/apply-discovery.js, build/apply-preflight.js). Nothing taken over here is ever deleted.
// The create's answers named no version to compare: the app's has none, and the SDK keeps the navigation's only once the create is confirmed.
//
// Loaded only when the workspace holds such an app, or when a create was refused for its name: a healthy build reads and loads nothing for it.
const { collectionRows } = require('../../managed/app-components.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { envelopeOf } = require('../../transport/governed-answer.js');
const { causeChain, RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');
const { canonicalXml, parseXml } = require('./create-canonical.js');
const { currentSitemapRows } = require('./sitemap-pages.js');

const NAME_TAKEN = '0x80050135';
const DUPLICATE = '0x80040237';
const lower = (value) => String(value || '').toLowerCase();
const literal = (value) => String(value).replace(/'/g, "''");
const pathOf = (url) => String(url).split('?')[0];
const saved = (set, select, filter) => `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${select}&$filter=${filter}`;
const savedApps = (provision, uniqueName) => collectionRows(requestClientOf(provision), saved('appmodules', 'appmoduleid,appmoduleidunique,name,description,aiappdescription,webresourceid', `uniquename eq '${literal(uniqueName)}'`), 'the apps of this unique name, unpublished ones included');
const created = (url, id) => ({ status: 204, headers: { 'odata-entityid': `${pathOf(url)}(${id})` }, body: '' });
const refused = async () => ({ status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'not sent: an app this build took over is not removed' } } });
const stopOf = (message, cause) => new BuildHalt(message, { phase: 'app-shell', code: 'app-name-taken', recoverable: true, retry: RETRY.NEVER, ...(cause ? { cause } : {}) });

// What the recorded create of app `id` sends for the app and for its navigation: the SDK makes the push over a transport that sends no write, and
// lets a read through only before the app's create (the pages of a navigation are read first).
async function recordedCreate(provision, id) {
  const sent = {};
  const post = async (url, body) => {
    if (/\/appmodules$/.test(pathOf(url))) { sent.app = body; return created(url, id); }
    if (/\/sitemaps$/.test(pathOf(url))) sent.map = body;
    return refused();
  };
  try { await provision.withTransport((transport) => ({ get: (...args) => (sent.app ? refused() : transport.get(...args)), post, patch: refused, delete: refused, postRaw: refused })).pushArtifact('app', id); } catch { /* it cannot succeed */ }
  return sent;
}
const sameXml = (a, b) => { try { return a === b || canonicalXml(a, 'saved') === canonicalXml(b, 'recorded'); } catch { return false; } };

/**
 * The app of `uniqueName` a create the workspace holds unconfirmed (`unsent`, ids) made, or null: `{ id, map, changes, foreign, linked }`.
 * `map` is its navigation's saved row, null when it was never made; `changes` what is not as the create left it, in words; `foreign` the id of
 * a navigation that stands where this app's belongs and is not the one the create recorded (an earlier version of the build recorded none);
 * `linked` whether the app is linked to a navigation. Four reads, and no write.
 */
async function unfinishedApp(provision, uniqueName, unsent) {
  const app = (await savedApps(provision, uniqueName)).find((row) => unsent.has(lower(row.appmoduleid)));
  if (!app) return null;
  const id = lower(app.appmoduleid);
  const client = requestClientOf(provision);
  const sent = await recordedCreate(provision, id);
  const own = lower(sent.map && sent.map.sitemapid);
  // The saved copy, the one a maker's edit is in before it is published: a plain read answers the published copy, on which such an edit does not show.
  const maps = await collectionRows(client, saved('sitemaps', 'sitemapid,sitemapname,sitemapxml,componentstate', `sitemapnameunique eq '${literal(uniqueName)}'`), 'the navigation of this unique name');
  const links = await collectionRows(client, `/appmodulecomponents?$select=objectid,_appmoduleidunique_value&$filter=componenttype eq 62 and (_appmoduleidunique_value eq ${lower(app.appmoduleidunique)} or objectid eq ${own || id})`, `the navigation of app ${id}`);
  const [live] = await collectionRows(client, `/appmodules?$select=appmoduleid&$filter=appmoduleid eq ${id}`, `the published app ${id}`);
  const [map = null] = currentSitemapRows(maps);
  const foreign = [...maps.map((row) => row.sitemapid), ...links.map((row) => row.objectid)].map(lower).find((value) => value !== own) || null;
  const text = (value) => String(value === undefined || value === null ? '' : value);
  const differs = (field) => !sent.app || text(app[field]) !== text(sent.app[field]);
  const changes = [
    ...(live ? ['it was published'] : []),
    ...[['name', 'name'], ['description', 'description'], ['aiappdescription', 'routing description']].filter(([field]) => differs(field)).map(([, what]) => `its ${what} was changed`),
    ...(sent.app && sent.app.webresourceid && lower(sent.app.webresourceid) !== lower(app.webresourceid) ? ['its icon was changed'] : []),
    ...(map && !foreign && (!sameXml(map.sitemapxml, sent.map.sitemapxml) || (sent.map.sitemapname !== undefined && text(map.sitemapname) !== sent.map.sitemapname)) ? ['its navigation was changed'] : []),
    ...(links.some((row) => lower(row._appmoduleidunique_value) !== lower(app.appmoduleidunique)) ? ['another app uses its navigation'] : []),
  ];
  return { id, map, changes, foreign, linked: links.some((row) => lower(row._appmoduleidunique_value) === lower(app.appmoduleidunique)) };
}

/** The entries of a saved navigation as the overwrite guard compares them (features/app/op-diff.js sitemapTargets): its tables and its links. */
function navigationOf(map) {
  const subAreas = [];
  const walk = (el) => {
    if (el.name === 'SubArea' && !el.attrs.DefaultDashboard && !el.attrs.GenPageId) subAreas.push({ entity: el.attrs.Entity, url: el.attrs.Url });
    for (const child of el.children || []) walk(child);
  };
  if (map) walk(parseXml(map.sitemapxml, 'the saved navigation'));
  return { areas: [{ groups: [{ subAreas }] }] };
}

/**
 * Finishes that app and answers its id; null when there is none. The recorded create is pushed again under its own id, by the SDK and
 * in its order, so each part the first run did not reach is written as that run would have. Only the two rows that cannot be created twice are
 * answered here when they are there: the app, and its navigation. The rest may be sent again: adding a component an app holds changes nothing,
 * and the SDK reads a setting before it writes it. `approved`: the run's guard met this app as one that exists, and let it be updated.
 * `push(view, id)` makes the push over the view.
 */
async function finishUnfinishedApp(provision, uniqueName, unsent, { approved, push }) {
  const found = await unfinishedApp(provision, uniqueName, unsent);
  if (!found) return null;
  const { id, map, changes, foreign, linked } = found;
  if (foreign) {
    // Each way out was run from here. Publishing helps only an app that is linked to a navigation: the build does not update one without.
    const way = linked
      ? 'if the app and that navigation are yours, publish the app in Power Apps, which also makes its unpublished edits live, and run the build again: it is then an app that exists, and a run without prompts needs --allow-destructive to update it and that navigation'
      : 'once you have checked whose that navigation is and that nothing uses it, delete that navigation, not the app, and run the build again: it then finishes the app with a navigation of its own';
    throw stopOf(`the app '${uniqueName}' (app id ${id}) this build created is not finished, and this build has no record of making the navigation ${foreign} in its place (an earlier version of the build did not record it). Nothing of either was changed. Either ${way}; or give the spec another unused app.uniqueName and run the build again, which makes a new app and leaves both of these where they are.`);
  }
  if (changes.length && !approved) throw stopOf(`the app '${uniqueName}' (app id ${id}) this build created is no longer as it left it: ${changes.join(', ')}. Nothing of it was changed. Run the build again: it is then an app that exists, which a run without prompts updates only with --allow-destructive.`);
  const post = async (transport, url, body, options) => {
    if (/\/appmodules$/.test(pathOf(url))) return created(url, id);
    if (map && /\/sitemaps$/.test(pathOf(url))) return { status: 201, headers: {}, body: { sitemapid: lower(map.sitemapid), '@odata.etag': map['@odata.etag'] } };
    const answer = await transport.post(url, body, options);
    // A role the app already has: a draft does not show its roles, so this is how it is known.
    const linkedBefore = /\/appmoduleroles_association\/\$ref$/.test(pathOf(url)) && answer.status >= 400 && (envelopeOf(answer.body) || {}).code === DUPLICATE;
    return linkedBefore ? { status: 204, headers: {}, body: '' } : answer;
  };
  // A create that fails removes the app it made (`delete`, or a change set: `postRaw`). This app was there before the push, and may have been
  // published or edited since it was compared: neither is sent, so whatever fails, the app and its navigation stay for the next run.
  const own = { delete: refused, postRaw: refused };
  try {
    await push(provision.withTransport((transport) => new Proxy({}, {
      get: (_, key) => { const member = Reflect.get(transport, key, transport); return typeof member !== 'function' ? member : key === 'post' ? (...args) => post(transport, ...args) : own[key] || member.bind(transport); },
      has: (_, key) => key in transport,
    })), id);
  } catch (error) {
    // The SDK's advice for a create it could not undo is to delete the app.
    if (error && typeof error.message === 'string') error.message = error.message.replace(/ The partial app this create wrote was KEPT[\s\S]*$/, ' The app was kept as it is: run the build again to finish it.');
    throw error;
  }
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
  return stopOf(`the app was not created: its unique name '${uniqueName}' is taken by ${which}, which this build has no record of making, so it was not changed. An app that was never published is not found by a build. `
    + 'To update that app, publish it in Power Apps, which also makes its unpublished edits live, and run the build again; a run without prompts then still needs --allow-destructive to update it. '
    + 'Delete it only once you have checked whose it is and what uses it. Another unused app.uniqueName in the spec avoids the clash, and leaves that app where it is.', cause);
}

module.exports = { unfinishedApp, navigationOf, finishUnfinishedApp, nameTakenHalt };
