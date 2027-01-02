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
// So it is compared with what the recorded create sends. As that create left it, it is finished; changed since, it is an app that exists, and the
// build's ordinary guard decides (build/apply-discovery.js, build/apply-preflight.js). Finishing it sends no write to the app's row or to its
// navigation's, only what is missing and the publish (one exception, with the approval: `plain`). It is compared again before that publish, and before the build's own first write of the
// navigation, which is bound to the version it read (`guarded`). Nothing taken over here is ever deleted.
// An app that is LIVE (its first publish took effect with its answer lost) was made whole, since the publish is the last thing a create sends. So it is one to finish only while everything
// the create sent is there as sent, saved and published, and of its navigation and components nothing more. The service itself gives a new app a role and a setting no create sends
// (live-verified), and this build takes neither away, so an added one counts only where the build would write over it, or publish it for somebody (`memberChanges`). Nothing of the app is
// then sent again, and nothing published. The components, roles and settings the create sent are what it noted as it sent them (./app-sent-record.js), before the publish went out: a live app
// with no such record, or none that reads, is not compared, and is asked about.
// Not closed: a change made between the last comparison and a PublishXml goes live with it, as with any publish of an app (Dataverse takes no version there).
// Once this run has written the navigation the app is as any this build made: a rename between two attempts of the run is then written over.
// The create's answers named no version to compare: the app's has none, and the SDK keeps the navigation's only once the create is confirmed.
//
// Loaded only when the workspace holds such an app, or when a create was refused for its name: a healthy build reads and loads nothing for it.
const { collectionRows } = require('../../managed/app-components.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { causeChain, RETRY, serviceFailure } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');
const { refusal } = require('../../support/refusal.js');
const { canonicalXml, parseXml } = require('./create-canonical.js');
const { readXmlElements } = require('../../codec/strict-xml.js');
const { otherAppsNaming } = require('./app-sitemap-dangling.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { RUN_AGAIN } = require('../../support/publication-withheld-text.js');
const { currentSitemapRows, liveNavEntries } = require('./sitemap-pages.js');
const { subAreaTargetKey } = require('./sitemap-merge.js');
const { AI_APP_SETTING, resolveAiFlags } = require('../../contract/ai-app-settings.js');
const { sentRecord, forgetSent, notRemoved: refused } = require('./app-sent-record.js');
const envelopeOf = (body) => require('../../transport/governed-answer.js').envelopeOf(body);

const ROW = 'name,description,aiappdescription,webresourceid,clienttype,formfactor,navigationtype';
const NAME_TAKEN = '0x80050135';
const DUPLICATE = '0x80040237';
const lower = (value) => String(value || '').toLowerCase();
const { odataFilterLiteral } = require('../../contract/odata.js');
const odataGuid = (id) => require('../../contract/odata-guid.js').odataGuid(id);
const pathOf = (url) => String(url).split('?')[0];
const saved = (set, select, filter) => `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?${select ? `$select=${select}&` : ''}$filter=${filter}`;
const savedApps = (provision, uniqueName) => collectionRows(requestClientOf(provision), saved('appmodules', `appmoduleid,appmoduleidunique,${ROW}`, `uniquename eq ${odataFilterLiteral(uniqueName, { preserveSpelling: true })}`), 'the apps of this unique name, unpublished ones included');
const created = (url, id) => ({ status: 204, headers: { 'odata-entityid': `${pathOf(url)}(${id})` }, body: '' });
const stopOf = (message, cause) => new BuildHalt(message, { phase: 'app-shell', code: 'app-name-taken', recoverable: true, retry: RETRY.NEVER, ...(cause ? { cause } : {}) });
const changedMeanwhile = (uniqueName, id) => stopOf(`the app '${uniqueName}' (app id ${id}) this build created was changed as the build was writing it. That was kept. Run the same command again: it is then an app that exists, which a run without prompts updates only with --allow-destructive.`);

// The settings of the app this spec has the build write after its create, by unique name (build/writer/app-settings.js, app-theme.js, ai-features.js).
const declaredSettings = ({ app = {}, ...spec }) => [...(app.newLook ? ['NewLookAlwaysOn'] : []), ...(app.theme === undefined ? [] : ['CustomThemeDefinition']), ...Object.keys(resolveAiFlags(spec) || {}).map((flag) => AI_APP_SETTING[flag])];
// The rows the recorded create of app `id` sends, the app's and its navigation's: the workspace holds both whole from before the create is sent, so they are read from there, for a draft a
// stopped run left with no other record too. The SDK makes the push over a transport that sends no write, and lets a read through only before the app's create (the pages of a navigation are
// read first).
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
// By meaning: white space between elements and the order of attributes are no change. The service answers the XML as it was sent (live-verified).
const sameXml = (a, b) => { try { return a === b || canonicalXml(a, 'saved') === canonicalXml(b, 'recorded'); } catch { return false; } };
// Whether the SDK can read it, which it must to update the app: it refuses a declaration, a comment and the like, whoever wrote them.
const plain = (xml) => { try { return Boolean(parseXml(xml, 'navigation')); } catch { return false; } };
const PUBLISHED = 'its published copy was changed';
const NAVIGATION = 'its navigation was changed';
const text = (value) => String(value === undefined || value === null ? '' : value).trim();
// What of a copy of the app, and of a copy of its navigation, is not as the create sent it, in words.
const TEXTS = [['name', 'name'], ['description', 'description'], ['aiappdescription', 'routing description']];
const appChanges = (app, sent) => [
  ...TEXTS.filter(([field]) => !sent || text(app[field]) !== text(sent[field])).map(([, what]) => `its ${what} was changed`),
  ...(sent && sent.webresourceid && lower(sent.webresourceid) !== lower(app.webresourceid) ? ['its icon was changed'] : []),
];
const mapChanges = (map, sent) => (!sent || !sameXml(map.sitemapxml, sent.sitemapxml) || (sent.sitemapname !== undefined && text(map.sitemapname) !== text(sent.sitemapname)) ? [NAVIGATION] : []);
const designChanges = (copies, sent) => (['clienttype', 'formfactor', 'navigationtype'].some((field) => copies.some((app) => text(app[field]) !== text(sent && sent[field]))) ? ['its navigation style or form factor was changed'] : []);
// Whether the saved navigation has a switch (`showhome`, `showrecents`, ...) its published copy has not. No create sends one, and the service publishes a navigation as it is created
// (live-verified), so that copy is what the create left, for an app that was never published too. Read from whole rows, so that no name of a column is relied on.
const switched = (map, shown) => Object.keys(map).some((column) => typeof map[column] === 'boolean' && typeof shown[column] === 'boolean' && map[column] !== shown[column]);
// What a live app holds that its create did not send, or no longer holds, in words. `OWN`: what this build does itself between taking the app over and its first write of the navigation
// (app.tables and commands pinned, a setting), none of which that write takes away again. The write does put back what was removed, and an exact list takes out forms.
const OWN = ['a component was added to it', 'its settings were changed'];
// The components are those of each layer: an edit that is not published gives the app's saved copy a new `appmoduleidunique`, with components of its own (live-verified).
// `live` null: the app has no published copy, so the saved one is all there is. Who may open it is not compared then: a role's link counts at once (live-verified), so the publish puts none live. Answers `{ changes, absent, apart }`; `absent` is what is saved as sent and has no published copy, `apart` whether anything
// saved is not what people have.
async function memberChanges(client, app, live, sent) {
  const id = lower(app.appmoduleid);
  const settings = async (from) => new Map((await collectionRows(client, `/appsettings${from}?$select=value,_settingdefinitionid_value,createdon,modifiedon&$filter=_parentappmoduleid_value eq ${odataGuid(id)}`, `the settings of app ${id}`)).map((row) => [lower(row._settingdefinitionid_value), { ...row, value: String(row.value) }]));
  const mine = await settings('/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'); // saved
  const theirs = live ? await settings('') : mine; // published
  const value = (rows, key) => (rows.has(key) ? rows.get(key).value : undefined);
  // A setting that is saved alone is somebody's where its own times say so (live-verified): those the service gives a new app, which no create sends, are made with the app and never written again,
  // so `modifiedon` is their `createdon`, and neither is later than the setting the create sent; no publish moves them. One added back to a live app is made after the app's `publishedon`.
  const sentAt = [...sent.settings.keys()].map((key) => (mine.get(key) || {}).createdon || '').sort().pop();
  const since = (key) => { const { createdon, modifiedon } = mine.get(key); return (live && createdon > live.publishedon) || (!sent.settings.has(key) && (modifiedon !== createdon || (Boolean(sentAt) && createdon > sentAt))); };
  const alone = [...mine.keys()].filter((key) => !live || !theirs.has(key));
  const declared = !sent.declared.length ? [] : (await collectionRows(client, `/settingdefinitions?$select=settingdefinitionid&$filter=${sent.declared.map((name) => `uniquename eq ${odataFilterLiteral(name, { preserveSpelling: true })}`).join(' or ')}`, 'the settings the App Spec declares')).map((row) => lower(row.settingdefinitionid));
  const held = [];
  for (const layer of new Set((live ? [app, live] : [app]).map((copy) => lower(copy.appmoduleidunique)))) held.push(new Map((await collectionRows(client, `/appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ${odataGuid(layer)}`, `the components of app ${id}`)).map((row) => [lower(row.objectid), row.componenttype])));
  const roles = live ? new Set((await collectionRows(client, `/appmodules(${id})/appmoduleroles_association?$select=roleid`, `the roles of app ${id}`)).map((row) => lower(row.roleid))) : sent.roles;
  const added = held.flatMap((layer) => [...layer].filter(([component]) => !sent.components.has(component)).map(([, type]) => type));
  // One the create did not send counts where the spec has the build write over it, and where what is saved is not what people have: that is somebody's unpublished work, which the next publish
  // would put live.
  const set = [...new Set([...mine.keys(), ...theirs.keys()])].some((key) => !sent.settings.has(key) && (declared.includes(key) || (theirs.has(key) && value(mine, key) !== value(theirs, key))));
  const changes = Object.entries({
    'a component of it was removed': [...sent.components.keys()].some((component) => !held[0].has(component)),
    'a form or dashboard was added to it': added.includes(60),
    [OWN[0]]: added.some((type) => type !== 60),
    'the access of a role to it was removed': [...sent.roles].some((role) => !roles.has(role)),
    [OWN[1]]: set || alone.some(since) || [...sent.settings].some(([key, text]) => value(mine, key) !== text || (theirs.has(key) && value(theirs, key) !== text)),
  }).filter(([, changed]) => changed).map(([what]) => what);
  const absent = Object.entries({
    components: held.length > 1 && [...sent.components.keys()].some((component) => held[0].has(component) && !held[1].has(component)),
    settings: live && alone.some((key) => !since(key)), // the service's own too, which the first publish ships as well
  }).filter(([, is]) => is).map(([what]) => what);
  const apart = [...new Set([...mine.keys(), ...theirs.keys()])].some((key) => value(mine, key) !== value(theirs, key)) || (held.length > 1 && (held[0].size !== held[1].size || [...held[0].keys()].some((component) => !held[1].has(component))));
  return { changes, absent, apart };
}
const linksOf = async (client, app) => (await collectionRows(client, `/appmodulecomponents?$select=objectid&$filter=componenttype eq 62 and _appmoduleidunique_value eq ${odataGuid(app.appmoduleidunique).toLowerCase()}`, `the navigation of app ${lower(app.appmoduleid)}`)).map((row) => lower(row.objectid));
// Whether one of those links is to a navigation that is there: an existing app is updated only when it has one (features/app/sitemap-pages.js fetchSitemap).
const usable = async (client, links) => links.length > 0 && (await collectionRows(client, saved('sitemaps', 'sitemapid', links.map((link) => `sitemapid eq ${odataGuid(link)}`).join(' or ')), 'the linked navigation')).length > 0;

/**
 * The app of `uniqueName` a create the workspace holds unconfirmed (`unsent`, ids) made, or null: `{ id, map, changes, foreign, links, shared, sent }`.
 * `map` is its navigation's saved row, null when it was never made; `changes` what is not as the create left it, in words (that it is live is none); `foreign` the id of
 * a navigation that stands where this app's belongs and is not the one the create recorded (an earlier version of the build recorded none);
 * `links` the navigations the app is linked to; `shared` the ids of other apps that use its navigation; `sent` what the create sends, for the next
 * comparison (`recorded`): the workspace no longer says it once the app is finished; `live` whether it is published. `draft`: it was not when this
 * run took it over, so only its rows are compared, and a published row that is not there yet is a read that is behind. `absent`: what of a live app is saved as sent and has no published copy (`incomplete`); `apart`:
 * whether anything of it is saved and not what people have. Reads only.
 */
async function unfinishedApp(provision, uniqueName, unsent, recorded, draft = false, spec = {}) {
  const app = (await savedApps(provision, uniqueName)).find((row) => unsent.has(lower(row.appmoduleid)));
  if (!app) return null;
  const id = odataGuid(app.appmoduleid).toLowerCase();
  const client = requestClientOf(provision);
  // The saved copy, the one a maker's edit is in before it is published: a plain read answers the published copy, on which such an edit does not show.
  const maps = await collectionRows(client, saved('sitemaps', null, `sitemapnameunique eq ${odataFilterLiteral(uniqueName, { preserveSpelling: true })}`), 'the navigation of this unique name');
  const links = await linksOf(client, app);
  const [live] = await collectionRows(client, `/appmodules?$select=appmoduleid,appmoduleidunique,publishedon,${ROW}&$filter=appmoduleid eq ${odataGuid(id)}`, `the published app ${id}`);
  const sent = recorded || { ...await recordedCreate(provision, id), ...await sentRecord(provision, id), declared: declaredSettings(spec) };
  const own = lower(sent.map && sent.map.sitemapid);
  const [map = null] = currentSitemapRows(maps);
  const foreign = [...maps.map((row) => lower(row.sitemapid)), ...links].find((value) => value !== own) || null;
  const changes = [...appChanges(app, sent.app), ...(map && !foreign ? mapChanges(map, sent.map) : [])];
  // The published copy, held to the same: an edit can be in it alone, once the saved copy was put back. A plain read answers that copy.
  const compared = !draft && Boolean(live || sent.components);
  const [shown] = own && (live || compared) ? await collectionRows(client, `/sitemaps?$filter=sitemapid eq ${odataGuid(own)}`, `the published navigation ${own}`) : [];
  if (live && !changes.length && (!own || appChanges(live, sent.app).length || (shown && mapChanges(shown, sent.map).length))) changes.push(PUBLISHED);
  if (compared && map && !foreign && shown && switched(map, shown) && !changes.includes(NAVIGATION)) changes.push(NAVIGATION);
  // Nobody can tell whether the first publish did not get to it or somebody took it out.
  const absent = live && !draft && own && !shown ? ['navigation'] : [];
  if (compared) changes.push(...designChanges(live ? [app, live] : [app], sent.app));
  let apart = Boolean(live) && (ROW.split(',').some((field) => text(app[field]) !== text(live[field])) || Boolean(map && shown && (mapChanges(map, shown).length || switched(map, shown))));
  // A create that stopped before its publish left no record, and is finished by sending it again; one that got there is compared, live or not.
  if (compared && sent.components) {
    const members = await memberChanges(client, app, live || null, sent);
    changes.push(...members.changes);
    absent.push(...members.absent);
    apart = apart || members.apart;
  } else if (compared) changes.push('it could not be compared with what its create sent');
  const shared = map && !foreign ? await otherAppsNaming(client, own, id, lower(app.appmoduleidunique)) : [];
  return { id, live: !!live, map, changes, absent, apart, foreign, links, shared, sent };
}

/** What a build says, which sends nothing, of its own app that is live in part: what to check, and how to go on. */
const incomplete = (uniqueName, { id, absent, changes = [] }) => `the app '${uniqueName}' (app id ${id}) this build created is live, but not all of it: its ${absent.join(' and ')} ${absent.length > 1 || absent[0] !== 'navigation' ? 'are' : 'is'} saved and not in the published app. Whether its first publish stopped half-way or somebody took that out cannot be told, so the build does not publish it again, and the app was kept.${changes.length ? ` It was also changed since: ${changes.join(', ')}.` : ''} Open the app in Power Apps, check it and publish it there. Then run the same command again: it goes on with that app.`;

/** The entries of a saved navigation as the overwrite guard compares them (features/app/op-diff.js sitemapTargets): its tables and its links. */
function navigationOf(map) {
  const read = map ? readXmlElements(map.sitemapxml, (name) => name === 'SubArea') : { ok: true, elements: [] };
  if (!read.ok) throw new Error(`the saved navigation could not be read: ${read.detail}`);
  return { areas: [{ groups: [{ subAreas: read.elements.filter(({ attrs }) => !attrs.DefaultDashboard && !attrs.GenPageId).map(({ attrs }) => ({ entity: attrs.Entity, url: attrs.Url })) }] }] };
}

// Whether the spec leaves out an entry of that navigation, of any kind: each entry must have one of the spec's own, a dashboard or a page by its name.
async function dropsEntry(provision, map, spec) {
  const entries = [...(liveNavEntries(map.sitemapxml) || [['unread', [{}]]])].flatMap(([key, list]) => list.map(() => key));
  const names = new Map();
  for (const [kind, set, column] of [['DashBoard:', 'systemforms', 'formid'], ['GenPage:', 'uxagentprojects', 'uxagentprojectid']]) {
    const ids = entries.filter((key) => key.startsWith(kind)).map((key) => key.slice(kind.length));
    const rows = ids.length ? await collectionRows(requestClientOf(provision), `/${set}?$select=${column},name&$filter=${ids.map((id) => `${column} eq ${odataGuid(id)}`).join(' or ')}`, 'the entries of the navigation') : [];
    for (const row of rows) names.set(kind + lower(row[column]), kind + row.name);
  }
  const pages = new Map((spec.pages || []).map((page) => [page.key || page.name, page.name]));
  const wanted = spec.appShell.areas.flatMap((area) => area.groups || []).flatMap((group) => group.subAreas || []).map((sub) => (sub.dashboard ? `DashBoard:${sub.dashboard}`
    : sub.page ? `GenPage:${pages.get(sub.page)}` : subAreaTargetKey(sub.url ? { type: 'URL', url: sub.url } : { type: 'Entity', entity: sub.entity })));
  return entries.some((key) => { const at = wanted.indexOf(names.get(key) || key); if (at !== -1) wanted.splice(at, 1); return at === -1; });
}

// Stops at what this build may not finish or write: a navigation that is not its own, one another app uses (whatever is approved: that app would change
// with it), an app that is live in part (an approval to write over an app is not one to publish what nobody can account for), and, unless `approved`, an app that is no longer as its create
// left it.
async function judge(provision, uniqueName, { id, changes, absent = [], foreign, links, shared }, approved) {
  const client = requestClientOf(provision);
  const another = 'give the spec another unused app.uniqueName and run the build again, which makes a new app and leaves';
  if (foreign) {
    // Each way out was run from here. Publishing helps only an app that is linked to a navigation: the build does not update one without.
    const publish = 'if the app and that navigation are yours, publish the app in Power Apps, which also makes its unpublished edits live, and run the build again: it is then an app that exists, and a run without prompts needs --allow-destructive to update it and that navigation';
    const remove = 'once you have checked whose that navigation is and that nothing uses it, delete that navigation, not the app, and run the same command again: it then finishes the app with a navigation of its own';
    const way = !links.length ? remove : await usable(client, links) ? publish : null;
    throw stopOf(`the app '${uniqueName}' (app id ${id}) this build created is not finished, and this build has no record of making the navigation ${foreign} in its place (an earlier version of the build did not record it). Nothing of either was changed. ${way ? `Either ${way}; or ${another}` : `The app is linked to a navigation that is not there, so publishing it does not help: ${another}`} both of these where they are.`);
  }
  if (shared.length) {
    const apps = await collectionRows(client, saved('appmodules', 'appmoduleid,name', shared.map((app) => `appmoduleid eq ${odataGuid(app)}`).join(' or ')), 'the apps that use the navigation');
    throw stopOf(`the navigation of the app '${uniqueName}' (app id ${id}) this build created is also used by ${apps.map((row) => `"${row.name}" (app id ${lower(row.appmoduleid)})`).join(' and ') || `app ${shared.join(', ')}`}, which would change with it, so the build does not finish this app, with --allow-destructive or without. The navigation was not changed: ${another} both apps where they are.`);
  }
  if (absent.length) throw stopOf(incomplete(uniqueName, { id, absent, changes }));
  if (changes.length && !approved) throw stopOf(`the app '${uniqueName}' (app id ${id}) this build created is no longer as it left it: ${changes.join(', ')}. That was kept. Run the same command again: it is then an app that exists, which a run without prompts updates only with --allow-destructive.`);
}

/**
 * Finishes that app and answers `{ id, guarded, whole }`; null when there is none. `whole`: it is live, all of it, and as its create sent it. The recorded create is pushed again under its own id, by the SDK and
 * in its order, so each part the first run did not reach is written as that run would have. Only the two rows that cannot be created twice are
 * answered here when they are there: the app, and its navigation. The rest may be sent again: adding a component an app holds changes nothing,
 * and the SDK reads a setting before it writes it. `approved`: the run's guard met this app as one that exists, and let it be updated.
 * `judged`: what the guard read of a live app (transport/write-outcome.js appJudged), one object for every attempt of the run.
 * `push(view, id)` makes the push over the view, and `publish(id)` publishes the app and nothing else; `tablesFirst()` publishes the tables either needs live before it. `guarded(send)` makes the build's first own write of that app: `send` pushes a copy fetched before, on the version of that
 * fetch, so what was changed until then is met by the comparison here, and what is changed after it by the service (HTTP 412).
 */
async function finishUnfinishedApp(provision, uniqueName, unsent, { approved, push, publish, tablesFirst, judged, spec }) {
  const found = await unfinishedApp(provision, uniqueName, unsent, judged && judged.sent, false, spec);
  if (!found) return null;
  const { id, live, map, sent } = found;
  const but = (own, changes) => changes.filter((change) => !own.includes(change));
  await judge(provision, uniqueName, { ...found, changes: but(judged && judged.taken ? OWN : [], found.changes) }, approved);
  const met = approved && found.changes.length > 0;
  let stop = null;
  const confirm = async (own = []) => {
    const now = await unfinishedApp(provision, uniqueName, new Set([id]), sent, !live) || { ...found, changes: ['it was deleted'] };
    try { await judge(provision, uniqueName, { ...now, changes: but(own, now.changes) }, met); } catch (error) { stop = error; throw error; }
  };
  const guarded = async (send) => {
    try {
      await confirm(live ? OWN : []);
      const pushed = await send();
      if (judged && pushed && !pushed.error) judged.sent = null; // written by this run: from here on it is an app the build made
      if (!pushed || !pushed.error || pushed.error.code !== 'VERSION_CONFLICT') return pushed;
    } catch (error) { if (!stop && error.code !== 'VERSION_CONFLICT') throw error; }
    // The copy holds what was not sent: put back, so that the next run reads the app as it is and asks.
    await familiesOf(provision).session.fetchArtifact('app', id, { overwrite: true });
    throw stop || changedMeanwhile(uniqueName, id);
  };
  // A live app holds all of it: the copy in the workspace becomes the app as it is, and the build goes on as with any app it made.
  if (live) {
    await familiesOf(provision).session.fetchArtifact('app', id, { overwrite: true });
    await forgetSent(provision, id);
    if (judged) judged.taken = true;
    return { id, guarded, whole: !found.changes.length };
  }
  // The one write to a row that is there, on the version just compared. No create writes such a navigation: it is an edit, and its update was approved.
  if (map && !plain(map.sitemapxml)) {
    const answer = await requestClientOf(provision).patch(`/sitemaps(${lower(map.sitemapid)})`, { sitemapxml: sent.map.sitemapxml }, { headers: { 'If-Match': map['@odata.etag'] } });
    if (answer.status === 412) throw changedMeanwhile(uniqueName, id);
    if (answer.status >= 400) throw serviceFailure(`the navigation of the app '${uniqueName}' (app id ${id}) could not be written (HTTP ${answer.status})`, { status: answer.status, answered: envelopeOf(answer.body) });
  }
  // Its create got as far as the publish, so every part of it was sent, and was just compared. What is left is the publish: nothing else is sent again, which would write over what somebody
  // changed since. It is compared once more right before that publish. (An app that has no published copy cannot be guarded by a version: Dataverse refuses `If-Match` on it.)
  if (sent.components) {
    await tablesFirst();
    const now = await unfinishedApp(provision, uniqueName, new Set([id]), sent, false) || { ...found, changes: ['it was deleted'] };
    await judge(provision, uniqueName, now, met);
    if (!now.live) {
      const { publish: said = {} } = await publish(id) || {};
      if (said.kind !== 'submitted' && said.kind !== 'verified') throw keptInDoubt(said.error || refusal(`the app's publish was not accepted (${said.kind || 'no answer'})`));
      // Accepted is not yet whole: the record goes only once every part is read in the published app. No part is seen later than the app
      // (live-verified), so a part that is missing is looked for once more and not waited for. What somebody saved after the comparison went live with it, and is no reason to stop.
      const look = () => unfinishedApp(provision, uniqueName, new Set([id]), sent, false);
      let then = await look();
      if (then && then.live && then.absent.length) then = await look();
      if (!then || !then.live) throw keptInDoubt(refusal('the app\u2019s publish was accepted, and the app cannot be seen as published'));
      if (then.absent.length) throw stopOf(incomplete(uniqueName, { id, absent: then.absent }));
      if (then.apart) throw changedMeanwhile(uniqueName, id); // saved after this publish ran: the build's next publish would put it live
    }
    await familiesOf(provision).session.fetchArtifact('app', id, { overwrite: true });
    await forgetSent(provision, id);
    if (now.live && judged) judged.taken = true;
    return { id, guarded, whole: !now.changes.length };
  }
  const post = async (transport, url, body, options) => {
    if (/\/appmodules$/.test(pathOf(url))) return created(url, id);
    if (map && /\/sitemaps$/.test(pathOf(url))) return { status: 201, headers: {}, body: { sitemapid: lower(map.sitemapid), '@odata.etag': map['@odata.etag'] } };
    if (/\/PublishXml$/.test(pathOf(url))) await confirm();
    const answer = await transport.post(url, body, options);
    if (/\/sitemaps$/.test(pathOf(url))) sent.map = { ...body, sitemapid: body.sitemapid || (answer.body || {}).sitemapid };
    // A role the app already has: a draft does not show its roles, so this is how it is known.
    const linkedBefore = /\/appmoduleroles_association\/\$ref$/.test(pathOf(url)) && answer.status >= 400 && (envelopeOf(answer.body) || {}).code === DUPLICATE;
    return linkedBefore ? { status: 204, headers: {}, body: '' } : answer;
  };
  // A create that fails removes the app it made (`delete`, or a change set: `postRaw`). This app was there before the push, and may have been
  // published or edited since it was compared: neither is sent, so whatever fails, the app and its navigation stay for the next run.
  const own = { delete: refused, postRaw: refused };
  try {
    await tablesFirst();
    await push(provision.withTransport((transport) => new Proxy({}, {
      get: (_, key) => { const member = Reflect.get(transport, key, transport); return typeof member !== 'function' ? member : key === 'post' ? (...args) => post(transport, ...args) : own[key] || member.bind(transport); },
      has: (_, key) => key in transport,
    })), id);
  } catch (error) {
    if (stop) throw stop;
    throw withoutRemovalAdvice(error);
  }
  if (stop) throw stop;
  return { id, guarded, whole: false };
}

// The other warnings of a push whose publish is in doubt, where the SDK KEPT the app (managed/push-outcome.js pushWithPublishProof), e.g. a role that could not be
// given access to the app: said here, since the stop that follows hides the result. The SDK's own words about the publish are not: they tell a caller to push again.
//   "App '<id>': saved, but the answer to its publish did not show whether it applied (...). It may have published; re-fetch to see, and re-push to retry."
//   "app <id> was saved, but its publish went unanswered (...): whether the published version changed is not known \u2014 read its published state ..."
// The workspace says that the app is not finished all along (transport/sensitive-configuration.js holdAppRecords), so the next run finishes it, or meets one that is live after all.
function sayOfKept(kept, name, warn) {
  if (typeof warn !== 'function') return;
  for (const warning of kept.warnings || []) if (!/the answer to its publish did not show|its publish went unanswered/.test(warning)) warn(`app ${name}: ${warning}`);
}

// The SDK's advice for a create it could not undo, or not surely, is to delete the app, which the next run finishes instead:
//   "... The partial app this create wrote was KEPT, because its delete was refused (...): appmodule '<id>' ... remove it in the maker portal, or ..."
//   "... Whether the partial app this create wrote was removed could not be confirmed, because ... Check for appmodule '<id>' ..."
function withoutRemovalAdvice(error) {
  if (error && typeof error.message === 'string') {
    error.message = error.message.replace(/\.? The partial app this create wrote was KEPT[\s\S]*$/, `. The app was kept as it is. ${RUN_AGAIN}: it finishes that app.`)
      .replace(/\.? Whether the partial app this create wrote was removed could not be confirmed[\s\S]*$/, `. Whether the app was removed again is not known. ${RUN_AGAIN}: it finishes that app, or makes it when it is not there.`);
  }
  return error;
}

/** The error of a first publish that lost a SQL deadlock, or was refused after one that did, saying what became of the app. The build runs again for a deadlock, and goes on with that app. */
function keptInDoubt(error) {
  const said = withoutRemovalAdvice(error);
  said.message = `${said.message.replace(/\.? The app was kept as it is\.[\s\S]*$/, '').replace(/\.$/, '')}. The app may already be live, whole or in part, so it was kept. ${RUN_AGAIN}: it goes on with that app.`;
  return said;
}

// The app the step found is not the one the guard judged: nobody was asked about it.
const anotherAppHalt = (uniqueName, id, before) => stopOf(`the app '${uniqueName}' found now (app id ${lower(id)}) is not what was checked before this build began writing (${before ? `app id ${before}` : 'there was none'}). Nothing of it was changed. Run the same command again: it checks this one.`);

/**
 * What a create that failed with `cause` stops with: `cause` itself, unless the service refused it because another app has its unique name (its own
 * code for that, on its HTTP 400). Then the stop says which app has it, that nothing of it was changed, and what the maker can do.
 */
async function nameTakenHalt(provision, uniqueName, cause) {
  if (!causeChain(cause).some((e) => e && e.statusCode === 400 && (envelopeOf(e.cause) || {}).code === NAME_TAKEN)) return cause;
  let rows = [];
  let updatable = false;
  try {
    rows = await savedApps(provision, uniqueName);
    const client = requestClientOf(provision);
    updatable = rows.length === 1 && await usable(client, await linksOf(client, rows[0]));
  } catch { /* it is then named by what was read, and publishing it is not advised */ }
  const which = rows.length ? rows.map((row) => `"${row.name}" (app id ${lower(row.appmoduleid)})`).join(' and ') : 'an app that could not be read';
  return stopOf(`the app was not created: its unique name '${uniqueName}' is taken by ${which}, which this build has no record of making, so it was not changed. An app that was never published is not found by a build. `
    + (updatable ? 'To update that app, publish it in Power Apps, which also makes its unpublished edits live, and run the build again; a run without prompts then still needs --allow-destructive to update it. '
      : 'No navigation was found in it that a build could update, so publishing it is not enough. ')
    + 'Delete it only once you have checked whose it is and what uses it. Another unused app.uniqueName in the spec avoids the clash, and leaves that app where it is.', cause);
}

module.exports = { unfinishedApp, navigationOf, dropsEntry, finishUnfinishedApp, anotherAppHalt, sayOfKept, nameTakenHalt, withoutRemovalAdvice, keptInDoubt, incomplete };
