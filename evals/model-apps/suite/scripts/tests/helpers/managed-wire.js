'use strict';
// An in-memory Dataverse TRANSPORT for the managed-settlement tests: the `request(opts)` that the plugin's real HTTP
// client (host/sdk-http-client.js createAzHttpClient) sends through, so a test exercises the real client, the real
// publication barrier gate (gateRequest) and the real vendored SDK, and counts what reached the wire.
//
// It keeps two layers for each systemform row (a form or a dashboard), as the platform does:
//   GET  systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?...   the saved layer
//   GET  systemforms(<id>)?...                                                 the published layer; 404 0x80040217 when never published,
//        except a never-published type-0 dashboard's identity projection, and any held row's `$select=formid` alone (the newer SDK's id
//        read; see below), which find the draft. A type-0 dashboard the wire's
//        POST creates is never in that state: its create publishes it (live-verified), see below.
//   POST systemforms {"formid":…}   creates the saved layer under the caller's id; an id that exists answers 412 0x80040237. A type-0
//        dashboard's create also publishes its identity and token: both reads answer one version at once (live-verified). Its
//        captions may read blank on the published layer for a period, token unchanged (live-verified on 9.2.26115.1; never seen on
//        9.2.26102.148); by default this wire models that window at its worst (platform-labels.js CREATE_PUBLISHES_DASHBOARD_CAPTIONS):
//        blank until the dashboard's own publish or the first later saved-only PATCH, which makes it the created content in full,
//        leaving its token (modelled); no later saved edit changes it until a publish. A form of a table's create (any type but 0;
//        live-verified for a Main form on 9.2.26115.1, modelled alike for the rest) publishes it too, with publishedon, each tab's
//        and section's caption blank (platform-labels.js withBlankContainerCaptions) until a PublishXml that names its table, or
//        PublishAllXml; a saved edit leaves that published layer and its token as they are. Its plain read answers the published
//        token, as the platform does (live-verified), and a PATCH's If-Match is checked against that token (see PATCH below)
//   POST PublishXml {"ParameterXml":"<importexportxml><entities><entity>account</entity></entities></importexportxml>"}
//        copies the saved layer of every form of `account` to its published layer (a form's token moves only over a pending saved
//        edit, to one NEW value on both reads; the first publish after its create and a publish with nothing pending leave it —
//        live-verified for a Main form); a <dashboards><dashboard>id</dashboard>
//        envelope does the same for one dashboard and moves its version: both reads answer one NEW token (an id that names no
//        row, or a form of a table, answers 204 and changes nothing). Of the PublishXml forms compared live, only that one copies a dashboard: an
//        <appmodules><appmodule>id</appmodule> envelope changes nothing of a dashboard the app holds (AddAppComponents with a
//        systemform) when no saved edit of it is pending; with one pending it publishes the saved FormXML's non-label changes but
//        not its caption text (platform-labels.js withLabelTextOf) and moves its version, so that both reads answer one NEW token
//        while their captions differ (live-verified). A form of a table the app holds is not published by it either: over a pending
//        save its token moves (both reads answer it) and publishedon with it on both layers, and NONE of its content goes live
//        (live-verified for a Main form's caption edit); with none pending nothing changes
//   POST PublishAllXml                 copies every saved row to its published layer (modelled, not measured)
//   PATCH systemforms(<id>)            writes the saved layer. A published type-0 dashboard's `If-Match` is checked against its
//                                      PUBLISHED token: the saved one or a stale one answers 412 0x80060882, `If-None-Match: *`
//                                      400 0x80040216, and the row is unchanged (live-verified, 9.2.26115.1); no GET answers 304.
//                                      A form of a table's `If-Match` is checked against its plain read's (published) token: the
//                                      saved one once the layers have split, or a stale one, answers 412 0x80060882 and nothing
//                                      changes; with `Prefer: return=representation` it answers 200 with that published token as
//                                      its etag (live-verified). The older model (formCreateUnpublished) does not check it
//   DELETE systemforms(<id>)           of any systemform it holds removes both layers, its tokens and the apps' links to it (an
//                                      If-Match neither layer's token answers 412 and removes nothing); any
//                                      other DELETE answers 204 and changes nothing
//   GET systemforms?…, …/RetrieveUnpublishedMultiple()?…  by table, by id, by dashboard name, or every row (see each below);
//                                      any other filter throws UnsupportedByDouble rather than answer an empty collection
// The saved layer carries a row version that every write of the row moves, and the GET answers it as `@odata.etag` (body and
// ETag header), with `componentstate` (0 while it is the published token, 1 otherwise). The published GET answers the published
// layer's token, which a saved-layer edit does not move. The SDK refuses to push an artifact it holds no token for; a concurrent
// saved-layer edit of a Main form is caught by the SDK's re-read of the saved content just before its PATCH, never by If-Match
// (the published token it checks is not moved by a saved edit), so this wire answers 412 to a Main form's PATCH only for a token
// that is not its published one. A test through it proves that re-read and refusal path, not a service
// guard. The token is kept beside the row, not in it, so
// `saved.get(id)` stays the row itself. A type-0 dashboard's published GET answers its published token, as the service does
// (live-verified): the one its create, its last publish or the last publish of an app holding it left, unmoved by a saved-only PATCH.
// The same two layers for view (savedquery) and chart (savedqueryvisualization) rows, by id (`putQuery`); a table's PublishXml
// publishes the ones whose `returnedtypecode`/`primaryentitytypecode` is the table, as it publishes its forms.
// And workflow rows:
//   POST workflows(00000000-…)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson|UpdateProcessWithWfomJson  {"Entity":{"workflowid":…}}
//   POST workflows {"workflowid":…}     PATCH workflows(<id>) {…}     GET workflows(<id>)
// Anything else: a GET answers an empty collection, a write 204. `script(match, answer)` makes the next request that
// `match`es answer `answer` instead (`{ statusCode, body }`, or `{ error }` for a transport failure after the send) —
// the request is still recorded and still applied unless `answer.unapplied`.
// `platform` turns on what the live platform does to a systemform's captions on its own (helpers/platform-labels.js), each off by
// default so every other test sees the rows exactly as written:
//   emptyContainerCaptions  a POST of a systemform saves an empty caption on each tab and section it sent without one;
//   secondLanguage: <lcid>  an organization with that language provisioned: the saved-layer read carries a caption in it, with
//                           text of the platform's own, beside a cell's base-language one when the cell carries none in it, and
//                           the published-layer read never carries one;
//   iframeCaptionsInBaseLanguageOnly  with secondLanguage, as that organization was measured: a write stores an IFRAME tile's
//                           cell with its base-language caption only, as a reader of it is answered, and the saved
//                           read adds none to it; every other cell keeps what was sent;
//   captionsFor: (formid) => ({ base, saved, published })  the language each layer's read answers an IFRAME tile's, a tab's and a section's caption in (helpers/platform-labels.js
//                           asAnswered), for an account that reads another than the base one; null: the base one. Every caption sent is kept, and a save merges them;
//   rewritingReads: <n>     the first n published-layer reads of a row after a PublishXml that names it answer its cell captions
//                           as still being rewritten (empty); the read after them is the published row;
//   createPublishesDashboardCaptions  a type-0 dashboard's create publishes its captions too, with no window (as on
//                           9.2.26102.148), so right after it both reads answer the same content;
//   dashboardCaptionWindowReads: <n>  the window after a type-0 dashboard's create closes by itself once n plain reads of the
//                           row by id have answered it blank;
//   formCreateUnpublished   the older model of a form of a table: its create publishes nothing (its plain GET answers 404 until
//                           its table's publish), an app's publish leaves it alone, and its plain read answers its saved token.
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { makeTempDir } = require('./temp-dirs.js');
const { appSitemapLinkRows } = require('./app-sitemap-link-rows.js');
const { withEmptyContainerCaptions, withSecondLanguageCaptions, withIframeCaptionsInBaseLanguageOnly, asAnswered, withKeptCaptions, withoutLanguage, withRewritingCellCaptions, withBlankCaptions, withBlankContainerCaptions, withLabelTextOf, CREATE_PUBLISHES_DASHBOARD_CAPTIONS } = require('./platform-labels.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ENTITY_SETS = { systemform: 'systemforms', workflow: 'workflows', savedquery: 'savedqueries' };
const DASHBOARD_IDENTITY = new Set(['formid', 'name', 'type']);
const isStandardDashboard = (r) => r?.type === 0 || r?.type === '0';
// A request this wire does not model is refused with this error rather than answered: a plausible answer (an empty collection) would
// let the code under test pass on what the platform never said. `unsupported` on the wire lists each one, in case a caller swallows it.
class UnsupportedByDouble extends Error {
  constructor(what) { super(`unsupported by this double (managed-wire.js): ${what}`); this.name = 'UnsupportedByDouble'; this.code = 'UNSUPPORTED_BY_DOUBLE'; }
}

function createManagedWire({ platform = {} } = {}) {
  const saved = new Map();
  const published = new Map();
  const rewriting = new Map();
  const workflows = new Map();
  const apps = new Map();
  const appComponents = [];
  const sitemaps = new Map();
  // savedqueries / savedqueryvisualizations: collection -> { saved: Map, published: Map }
  const queries = { savedqueries: { saved: new Map(), published: new Map(), table: 'returnedtypecode' }, savedqueryvisualizations: { saved: new Map(), published: new Map(), table: 'primaryentitytypecode' } };
  const log = [];
  const unsupported = [];
  const unsupportedByDouble = (what) => { unsupported.push(what); return new UnsupportedByDouble(what); };
  const scripted = [];
  const versions = new Map();
  // A type-0 dashboard's published token (see the header): set by its create and by a publish, left by a saved-only PATCH.
  const publishedVersions = new Map();
  // A type-0 dashboard created inside the modelled caption window (see the header): the content its own publish, its first later
  // save, or the window's closing by itself publishes; and how many plain reads by id have answered it blank.
  const createdContent = new Map();
  const windowReads = new Map();
  const dashboardPreconditionFailure = (id, headers) => {
    const header = (name) => (Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name) || [])[1];
    if (header('if-none-match') === '*') return json(400, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } });
    const ifMatch = header('if-match');
    if (ifMatch && ifMatch !== '*' && ifMatch !== publishedVersionOf(id, saved.get(id))) return json(412, { error: { code: '0x80060882', message: "The version of the existing record doesn't match the RowVersion property provided." } });
    return null;
  };
  let version = 0;
  const bump = (id) => { version += 1; versions.set(id, `W/"${version}"`); };
  const json = (statusCode, body, headers = {}) => ({ statusCode, headers, body: body === undefined ? '' : JSON.stringify(body) });
  const notFound = () => json(404, { error: { code: '0x80040217', message: 'Does Not Exist' } });
  const lcid = platform.secondLanguage;
  const iframeBaseOnly = !!(lcid && platform.iframeCaptionsInBaseLanguageOnly);
  const { captionsFor } = platform;
  const savedRead = (r) => (captionsFor ? { ...r, formxml: asAnswered(r.formxml, captionsFor().saved, captionsFor().base) } : lcid ? { ...r, formxml: withSecondLanguageCaptions(r.formxml, lcid, { iframeBaseOnly }) } : r);
  const stored = (body) => (iframeBaseOnly && body && typeof body.formxml === 'string' ? { ...body, formxml: withIframeCaptionsInBaseLanguageOnly(body.formxml) } : body);
  const publishedRead = (id, r) => {
    let out = captionsFor ? { ...r, formxml: asAnswered(r.formxml, captionsFor(r.formid).published, captionsFor(r.formid).base, { published: true }) } : lcid ? { ...r, formxml: withoutLanguage(r.formxml, lcid) } : r;
    const left = rewriting.get(id) || 0;
    if (left > 0) { rewriting.set(id, left - 1); out = { ...out, formxml: withRewritingCellCaptions(out.formxml) }; }
    return out;
  };
  // A dashboard's `publishedon` (helpers/fake-lifecycle-org.js publishedStamp): set by its create, moved only by a publish that has a
  // saved edit to publish.
  // A form of a table keeps the same clock (its create sets it; a publish over a pending save moves it, an app's publish included).
  let publishedClock = 0;
  const legacyForms = !!platform.formCreateUnpublished;
  const publishedStamp = () => new Date(Date.UTC(2026, 9, 1, 1) + (publishedClock += 1) * 1000).toISOString().replace('.000Z', 'Z');
  const publishRow = (id, r) => {
    const pending = versions.get(id) !== publishedVersions.get(id);
    if ((isStandardDashboard(r) || !legacyForms) && pending) { r = { ...r, publishedon: publishedStamp() }; saved.set(id, r); }
    published.set(id, { ...r });
    if (isStandardDashboard(r)) { bump(id); createdContent.delete(id); }
    // A form of a table's token moves only when the publish takes a pending saved edit live, to one new value on both reads; the first
    // publish after its create and a publish with nothing pending leave it (live-verified for a Main form).
    else if (!legacyForms && pending && publishedVersions.has(id)) bump(id);
    publishedVersions.set(id, versions.get(id));
    if (platform.rewritingReads) rewriting.set(id, platform.rewritingReads);
  };
  // The token a plain read answers: the published one for a dashboard and for a form of a table, the saved one in the older model.
  const publishedVersionOf = (id, r) => ((isStandardDashboard(r) || !legacyForms) && publishedVersions.has(id) ? publishedVersions.get(id) : versions.get(id));
  // A saved row's `componentstate`: 0 while its saved token is its published one, 1 otherwise — so an app publish that made one token of
  // two answers 0 though no content was published, as measured (see the header).
  const componentStateOf = (id) => (published.has(id) && versions.get(id) === publishedVersions.get(id) ? 0 : 1);

  function apply(method, p, body, query = new URLSearchParams(), headers = {}) {
    let m = /^systemforms\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)$/i.exec(p);
    if (m && method === 'GET') {
      const id = m[1].toLowerCase();
      const r = saved.get(id);
      return r ? json(200, { ...savedRead(r), componentstate: componentStateOf(id), '@odata.etag': versions.get(id) }, { etag: versions.get(id) }) : notFound();
    }
    m = /^systemforms\(([^)]+)\)$/i.exec(p);
    // The published GET answers the published layer's own token, a type-0 dashboard's and a form of a table's alike (live-verified;
    // the older model answers a form's saved token). The never-published identity fallback answers no token.
    if (m && method === 'GET') {
      const id = m[1].toLowerCase();
      const r = published.get(id);
      if (r) {
        const answer = json(200, { ...publishedRead(id, r), '@odata.etag': publishedVersionOf(id, r) }, { etag: publishedVersionOf(id, r) });
        if (createdContent.has(id) && platform.dashboardCaptionWindowReads) {
          windowReads.set(id, (windowReads.get(id) || 0) + 1);
          if (windowReads.get(id) >= platform.dashboardCaptionWindowReads) { published.set(id, createdContent.get(id)); createdContent.delete(id); }
        }
        return answer;
      }
      const draft = saved.get(id);
      const select = query.get('$select')?.split(',');
      if (isStandardDashboard(draft) && select?.every((field) => DASHBOARD_IDENTITY.has(field))) {
        return json(200, Object.fromEntries(select.map((field) => [field, draft[field]])));
      }
      // The newer SDK reads a form's id alone before and after each fetch and save (`systemforms(<id>)?$select=formid`). The platform
      // answers it from a form's create on (live-verified; helpers/fake-lifecycle-org.js), so a row this wire holds only as saved (one
      // a test put, or the older model's never-published create) finds its id too; any other plain read of it stays a 404.
      if (draft && select && select.length === 1 && select[0] === 'formid') return json(200, { formid: id });
      return notFound();
    }
    if (m && method === 'PATCH') {
      const id = m[1].toLowerCase();
      if (isStandardDashboard(saved.get(id)) && published.has(id)) {
        const refused = dashboardPreconditionFailure(id, headers);
        if (refused) return refused;
        // The window after a create closes with the next save (modelled; see the header).
        if (createdContent.has(id)) { published.set(id, createdContent.get(id)); createdContent.delete(id); }
      }
      // A form of a table: its If-Match is its plain read's token (live-verified; see the header). Before the first saved edit, and for
      // a form never published, that is its saved token too.
      const tableForm = !legacyForms && saved.has(id) && !isStandardDashboard(saved.get(id));
      const plainToken = tableForm && publishedVersions.has(id) ? publishedVersions.get(id) : null;
      if (tableForm) {
        const ifMatch = (Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'if-match') || [])[1];
        if (ifMatch && ifMatch !== '*' && ifMatch !== (plainToken || versions.get(id))) return json(412, { error: { code: '0x80060882', message: "The version of the existing record doesn't match the RowVersion property provided." } });
      }
      saved.set(id, { ...saved.get(id), ...stored(body), ...(captionsFor && body && body.formxml ? { formxml: withKeptCaptions(body.formxml, saved.get(id).formxml) } : {}), formid: id });
      bump(id);
      const prefer = (Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'prefer') || [])[1];
      if (tableForm && /return=representation/i.test(String(prefer || ''))) {
        const row = saved.get(id);
        const select = query.get('$select')?.split(',');
        const tag = plainToken || versions.get(id);
        return json(200, { ...(select ? Object.fromEntries(select.map((field) => [field, row[field]])) : row), '@odata.etag': tag }, { etag: tag });
      }
      return json(204, undefined, { etag: versions.get(id) });
    }
    // A delete of any systemform the wire holds — a dashboard or a form of a table, published, pending an edit or not — takes both
    // layers, both tokens and the apps' links to it, as the fake org's delete does. Its If-Match is checked as the fake org checks
    // it: the token of either layer, `*`, or none deletes; a token neither layer holds is refused 412 and nothing is deleted.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api#apply-optimistic-concurrency
    if (m && method === 'DELETE' && saved.has(m[1].toLowerCase())) {
      const id = m[1].toLowerCase();
      const ifMatch = (Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'if-match') || [])[1];
      if (ifMatch && ifMatch !== '*' && ifMatch !== versions.get(id) && ifMatch !== publishedVersions.get(id)) return json(412, { error: { code: '0x80060882', message: "The version of the existing record doesn't match the RowVersion property provided." } });
      for (const map of [saved, published, versions, publishedVersions, rewriting, createdContent, windowReads]) map.delete(id);
      for (let i = appComponents.length - 1; i >= 0; i -= 1) if (appComponents[i].objectid === id) appComponents.splice(i, 1);
      return json(204);
    }
    if (/^PublishAllXml$/i.test(p) && method === 'POST') {
      for (const [id, r] of saved) publishRow(id, r);
      for (const q of Object.values(queries)) for (const [id, r] of q.saved) q.published.set(id, { ...r });
      return json(204);
    }
    if (/^systemforms$/i.test(p) && method === 'POST') {
      // A create names its own formid. A second create of an id that exists fails on the primary key and changes nothing.
      const id = String(body && body.formid).toLowerCase();
      if (saved.has(id) || published.has(id)) return json(412, { error: { code: '0x80040237', message: 'Cannot insert duplicate key.' } });
      // Dataverse fills a dashboard's objecttypecode ('none') when its create names none; the build's settlement read requires it.
      saved.set(id, { description: null, ...(String(body && body.type) === '0' && body.objecttypecode == null ? { objecttypecode: 'none' } : {}), ...stored(body), formid: id, ...(platform.emptyContainerCaptions ? { formxml: withEmptyContainerCaptions(stored(body) && stored(body).formxml) } : {}) });
      bump(id);
      // A type-0 dashboard's create publishes it at the create's version, its captions blank in the modelled window unless a test asks for none.
      if (isStandardDashboard(saved.get(id))) {
        const row = { ...saved.get(id), publishedon: publishedStamp() };
        saved.set(id, row);
        const captions = platform.createPublishesDashboardCaptions ?? CREATE_PUBLISHES_DASHBOARD_CAPTIONS;
        published.set(id, captions ? { ...row } : { ...row, formxml: withBlankCaptions(row.formxml) });
        if (!captions) createdContent.set(id, { ...row });
        publishedVersions.set(id, versions.get(id));
      } else if (!legacyForms) {
        // A form of a table's create publishes its identity, token and publishedon, each tab's and section's caption blank until
        // its table's publish (live-verified for a Main form, 9.2.26115.1; see the header).
        const row = { ...saved.get(id), publishedon: publishedStamp() };
        saved.set(id, row);
        published.set(id, { ...row, formxml: withBlankContainerCaptions(row.formxml) });
        publishedVersions.set(id, versions.get(id));
      }
      return json(204, undefined, { etag: versions.get(id), 'odata-entityid': `${ORIGIN}/api/data/v9.0/systemforms(${id})` });
    }
    m = /^(savedqueries|savedqueryvisualizations)\(([^)]+)\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?$/i.exec(p);
    if (m && method === 'GET') { const q = queries[m[1].toLowerCase()]; const r = (m[3] ? q.saved : q.published).get(m[2].toLowerCase()); return r ? json(200, { ...r }) : notFound(); }
    if (/^PublishXml$/i.test(p) && method === 'POST') {
      const xml = String(body && body.ParameterXml);
      for (const [, t] of xml.matchAll(/<entity>([^<]+)<\/entity>/g)) {
        for (const [id, r] of saved) if (r.objecttypecode === t && r.type !== 0) publishRow(id, r);
        for (const q of Object.values(queries)) for (const [id, r] of q.saved) if (r[q.table] === t) q.published.set(id, { ...r });
      }
      // A <dashboard> envelope publishes a type-0 dashboard only. One naming a form of a table leaves it alone (not measured): the
      // conservative direction for a test, so no production path can pass by relying on a dashboard envelope publishing a form.
      for (const [, id] of xml.matchAll(/<dashboard>([^<]+)<\/dashboard>/g)) {
        const r = saved.get(id.toLowerCase());
        if (isStandardDashboard(r)) publishRow(id.toLowerCase(), r);
      }
      // An app's publish copies no dashboard it holds: with no saved edit pending nothing of it changes; with one pending its
      // non-label FormXML changes are published, its caption text is not, and both reads answer one new token (live-verified).
      for (const [, app] of xml.matchAll(/<appmodule>([^<]+)<\/appmodule>/g)) {
        const appId = app.replace(/[{}]/g, '').toLowerCase();
        for (const c of appComponents) {
          if (c.componenttype !== 60 || c._appmoduleidunique_value !== appId) continue;
          const id = c.objectid;
          if (!saved.has(id) || !published.has(id) || versions.get(id) === publishedVersions.get(id)) continue;
          // A form of a table the app holds: over a pending save its token moves to one new value on both layers and publishedon
          // with it, and NONE of its content is published (live-verified for a Main form, a caption edit; see the header).
          if (!isStandardDashboard(saved.get(id))) {
            if (legacyForms) continue;
            const publishedon = publishedStamp();
            saved.set(id, { ...saved.get(id), publishedon });
            published.set(id, { ...published.get(id), publishedon });
            bump(id);
            publishedVersions.set(id, versions.get(id));
            continue;
          }
          const publishedon = publishedStamp();
          saved.set(id, { ...saved.get(id), publishedon });
          published.set(id, { ...published.get(id), formxml: withLabelTextOf(saved.get(id).formxml, published.get(id).formxml), publishedon });
          bump(id);
          publishedVersions.set(id, versions.get(id));
        }
      }
      return json(204);
    }
    if (/^EntityDefinitions/.test(p)) {
      const name = (/LogicalName='([^']+)'/.exec(p) || [])[1] || '';
      return json(200, { MetadataId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', LogicalName: name, EntitySetName: ENTITY_SETS[name] || `${name}s`, ObjectTypeCode: 1 });
    }
    m = /^workflows\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.(Create|Update)ProcessWithWfomJson$/i.exec(p);
    if (m && method === 'POST') {
      const id = String(body.Entity.workflowid).toLowerCase();
      workflows.set(id, { ...workflows.get(id), ...body.Entity, workflowid: id, statecode: (workflows.get(id) || { statecode: 0 }).statecode });
      return json(200, { workflowid: id });
    }
    if (/^workflows$/i.test(p) && method === 'POST') {
      const id = String(body.workflowid).toLowerCase();
      workflows.set(id, { statecode: 0, statuscode: 1, ...body, workflowid: id });
      return json(204, undefined, { 'odata-entityid': `${ORIGIN}/api/data/v9.0/workflows(${id})` });
    }
    m = /^workflows\(([^)]+)\)$/i.exec(p);
    if (m && method === 'PATCH') {
      const id = m[1].toLowerCase();
      if (!workflows.has(id)) return notFound();
      workflows.set(id, { ...workflows.get(id), ...body });
      return json(204);
    }
    if (m && method === 'GET') { const r = workflows.get(m[1].toLowerCase()); return r ? json(200, { ...r }) : notFound(); }
    // The app row a create stores, read back as the service answers it — the SDK reads the app it is about to publish through
    // the unpublished-aware projection, and a wire that forgot it would answer "app not found":
    //   POST appmodules  { "name": "Dash", "uniquename": "contoso_dash", …, "appmoduleid": "<id>" }
    //   GET  appmodules(<id>)?$select=appmoduleid
    //   GET  appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=…&$filter=appmoduleid eq <id>&$top=1
    if (/^appmodules$/i.test(p) && method === 'POST' && body && body.appmoduleid) {
      const id = String(body.appmoduleid).toLowerCase();
      apps.set(id, { ...body, appmoduleid: id, appmoduleidunique: id, componentstate: 1 });
      return json(204, undefined, { 'odata-entityid': `${ORIGIN}/api/data/v9.0/appmodules(${id})` });
    }
    m = /^appmodules\(([^)]+)\)$/i.exec(p);
    if (m && method === 'GET' && apps.has(m[1].toLowerCase())) return json(200, { ...apps.get(m[1].toLowerCase()) });
    // The app's site map, stored as created and patched and read back by its id (either layer: the wire does not split them).
    if (/^sitemaps$/i.test(p) && method === 'POST' && body && body.sitemapid) {
      const id = String(body.sitemapid).toLowerCase();
      sitemaps.set(id, { ...body, sitemapid: id });
      return json(204, undefined, { 'odata-entityid': `${ORIGIN}/api/data/v9.0/sitemaps(${id})` });
    }
    m = /^sitemaps\(([^)]+)\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?$/i.exec(p);
    if (m && sitemaps.has(m[1].toLowerCase())) {
      const id = m[1].toLowerCase();
      if (method === 'GET') return json(200, { ...sitemaps.get(id) });
      if (method === 'PATCH' && !m[2]) { sitemaps.set(id, { ...sitemaps.get(id), ...body, sitemapid: id }); return json(204); }
    }    //   GET sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=…&$filter=sitemapid eq <id>&$top=1
    //   GET sitemaps?$select=sitemapid&$filter=sitemapnameunique eq 'contoso_dash'&$top=1
    if (/^sitemaps(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?$/i.test(p) && method === 'GET' && sitemaps.size) {
      const filter = query.get('$filter') || '';
      const byId = (/\bsitemapid eq ([0-9a-f-]{36})/i.exec(filter) || [])[1];
      const byName = (/\bsitemapnameunique eq '((?:[^']|'')*)'/.exec(filter) || [])[1];
      const rows = [...sitemaps.values()].filter((r) => (byId ? r.sitemapid === byId.toLowerCase() : byName !== undefined && r.sitemapnameunique === byName.replace(/''/g, "'")));
      if (byId || byName !== undefined) return json(200, { value: rows.map((r) => ({ ...r })) });
    }    // AddAppComponents { "AppId": "<id>", "Components": [{ "@odata.type": "Microsoft.Dynamics.CRM.sitemap", "sitemapid": "<id>" }, …] }:
    // a site map it adds is the app's type-62 component, which the SDK's sitemap link proof reads (appSitemapLinkRows).
    if (/^AddAppComponents$/i.test(p) && method === 'POST' && body && apps.has(String(body.AppId).toLowerCase())) {
      for (const c of body.Components || []) {
        if (c && c.sitemapid) appComponents.push({ objectid: String(c.sitemapid).toLowerCase(), componenttype: 62, _appmoduleidunique_value: String(body.AppId).toLowerCase() });
        // A systemform it adds (a dashboard: { "@odata.type": "Microsoft.Dynamics.CRM.systemform", "formid": "<id>" }) is the app's
        // type-60 component, which the app's publish reaches (see the header).
        if (c && c.formid) appComponents.push({ objectid: String(c.formid).replace(/[{}]/g, '').toLowerCase(), componenttype: 60, _appmoduleidunique_value: String(body.AppId).toLowerCase() });
      }
    }
    const linkRows = method === 'GET' && apps.size ? appSitemapLinkRows(`${ORIGIN}/api/data/v9.0/${p}?${query}`, { apps: [...apps.values()], components: appComponents }) : undefined;
    if (linkRows) return json(200, { value: linkRows });
    if (/^appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)$/i.test(p) && method === 'GET') {
      const want = ((/\bappmoduleid eq ([0-9a-f-]{36})/i.exec(query.get('$filter') || '') || [])[1] || '').toLowerCase();
      return json(200, { value: want && apps.has(want) ? [{ ...apps.get(want) }] : [] });
    }
    // A table's forms, as the caption-sharing diagnostic lists them (engine/managed/form-caption-sharing.js), in either layer:
    //   GET systemforms?$select=formid,…&$filter=objecttypecode eq 'account'                                       published
    //   GET systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=…&$filter=objecttypecode eq 'account'   saved
    // paged by the request's `Prefer: odata.maxpagesize=<n>` with an absolute `@odata.nextLink` that carries `$skiptoken=<offset>`,
    // as the platform pages a collection. Rows are each layer as a single-row read answers it (the saved read with the platform's
    // second-language captions, the published read without them), with only the selected fields, each with its layer's token as the
    // read by id answers it, and a saved row with its `componentstate` when it is selected (table-publish.js reads it there). No
    // rewriting read is consumed.
    const tableFilter = method === 'GET' && /^systemforms(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?$/i.test(p)
      ? /^objecttypecode eq '((?:[^']|'')*)'$/.exec(query.get('$filter') || '') : null;
    if (tableFilter) {
      const table = tableFilter[1].replace(/''/g, "'");
      const savedLayer = /RetrieveUnpublishedMultiple/i.test(p);
      const select = (query.get('$select') || '').split(',').filter(Boolean);
      const rows = [...(savedLayer ? saved : published).entries()].filter(([, r]) => r.objecttypecode === table)
        .map(([id, r]) => {
          const row = savedLayer ? savedRead(r) : (lcid ? { ...r, formxml: withoutLanguage(r.formxml, lcid) } : r);
          const fields = select.length ? Object.fromEntries(select.filter((f) => f in row).map((f) => [f, row[f]])) : { ...row };
          if (savedLayer && select.includes('componentstate')) fields.componentstate = componentStateOf(id);
          return { ...fields, '@odata.etag': savedLayer ? versions.get(id) : publishedVersionOf(id, row) };
        });
      const prefer = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'prefer');
      const size = Number((/odata\.maxpagesize=(\d+)/.exec(prefer ? String(prefer[1]) : '') || [])[1]) || 5000;
      const from = Number(query.get('$skiptoken')) || 0;
      const page = rows.slice(from, from + size);
      const body = { value: page };
      if (from + size < rows.length) {
        const next = new URLSearchParams(query);
        next.set('$skiptoken', String(from + size));
        body['@odata.nextLink'] = `${ORIGIN}/api/data/v9.0/${p}?${next.toString()}`;
      }
      return json(200, body);
    }
    // Type-0 dashboard collection reads, each row as its layer's read by id answers it — the plain read its published layer with
    // the published token, RetrieveUnpublishedMultiple its saved layer with the saved token — with `$select` and `$top` applied and
    // the key and `@odata.etag` always returned (live-verified on 9.2.26115.1: the plain read by id and by name answers the published
    // token P and content, RetrieveUnpublishedMultiple the saved token S and content; a name filter matches the layer it returns). The
    // shapes the plugin sends:
    //   GET systemforms?$select=formid,formxml&$filter=formid eq <id>&$top=1                          verify's plain read
    //   GET systemforms?$select=formid,name&$filter=name eq 'Ops' and type eq 0                       the build's name lookup
    //   GET systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,objecttypecode&$filter=formid eq <a> or formid eq <b>
    //   GET systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,objecttypecode,name,type,formxml   every saved row
    // A lookup by id and a read of every row answer a form of a table too, its layer as its read by id answers it; a name lookup
    // (`type eq 0`) answers dashboards only. A never-published type-0 row is found by a plain read of its identity only (formid,
    // name, type; no token), as by id; a never-published form of a table (the older model) is not. Names ignore case and trailing
    // spaces; a quote in the name is doubled in the literal ('Bob''s'). Any other filter is REFUSED (UnsupportedByDouble): an
    // empty answer would read as "no such form" to the caller, a silent wrong answer.
    const dashboardRead = method === 'GET' ? /^systemforms(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?$/i.exec(p) : null;
    const filter = dashboardRead ? (query.get('$filter') || '') : '';
    const ids = /^formid eq \{?[0-9a-f-]{36}\}?( or formid eq \{?[0-9a-f-]{36}\}?)*$/i.test(filter)
      ? [...filter.matchAll(/formid eq \{?([0-9a-f-]{36})\}?/gi)].map((x) => x[1].toLowerCase()) : null;
    const nameFilter = /\btype eq 0\b/.test(filter) ? /\bname eq '((?:[^']|'')*)'/.exec(filter) : null;
    if (dashboardRead && (ids || nameFilter || !filter)) {
      const savedLayer = !!dashboardRead[1];
      const fold = (s) => String(s == null ? '' : s).replace(/\s+$/, '').toLowerCase();
      const want = nameFilter ? fold(nameFilter[1].replace(/''/g, "'")) : null;
      const select = (query.get('$select') || '').split(',').filter(Boolean);
      const rows = [];
      for (const [id, r] of saved) {
        if (ids ? !ids.includes(id) : nameFilter && !isStandardDashboard(r)) continue;
        const draft = !savedLayer && !published.has(id);
        if (draft && !(isStandardDashboard(r) && select.length && select.every((field) => DASHBOARD_IDENTITY.has(field)))) continue;
        const layer = savedLayer ? savedRead(r) : draft ? r : (lcid ? { ...published.get(id), formxml: withoutLanguage(published.get(id).formxml, lcid) } : published.get(id));
        // The name is matched in the layer that is returned: a rename saved and not published is found by its old name on the plain read.
        if (nameFilter && fold(layer.name) !== want) continue;
        const token = savedLayer ? versions.get(id) : draft ? undefined : publishedVersionOf(id, layer);
        const fields = select.length ? Object.fromEntries(select.filter((f) => f in layer).map((f) => [f, layer[f]])) : { ...layer };
        rows.push({ ...fields, formid: id, ...(token ? { '@odata.etag': token } : {}) });
      }
      const top = Number(query.get('$top'));
      return json(200, { value: top > 0 ? rows.slice(0, top) : rows });
    }
    if (dashboardRead) throw unsupportedByDouble(`a systemforms collection read filtered by ${JSON.stringify(filter)}`);
    return method === 'GET' ? json(200, { value: [] }) : json(204);
  }

  async function request(req) {
    const url = new URL(req.url);
    const p = decodeURIComponent(url.pathname.replace(/^\/api\/data\/v[\d.]+\//, ''));
    const raw = req.body == null ? null : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const entry = { method: String(req.method).toUpperCase(), url: req.url, path: p, body, headers: { ...(req.headers || {}) } };
    log.push(entry);
    const at = scripted.findIndex((s) => s.match(entry));
    if (at >= 0) {
      const [{ answer }] = scripted.splice(at, 1);
      if (!answer.unapplied) apply(entry.method, p, body, url.searchParams, entry.headers);
      if (answer.error) return { error: answer.error, code: answer.code || 'ECONNRESET' };
      return json(answer.statusCode, answer.body);
    }
    return apply(entry.method, p, body, url.searchParams, entry.headers);
  }

  return {
    request,
    log,
    unsupported,
    saved,
    published,
    workflows,
    // The organization's provisioned languages as readProvisionedLanguages (dataverse-auth.js) answers them: the base one, and the
    // second one when the wire has one. A build's `provisionedLanguages` over this wire answers these.
    languages: () => (lcid ? [1033, lcid] : [1033]),
    script(match, answer) { scripted.push({ match, answer }); },
    /** Put a systemform row; `publishedToo` makes the published layer equal to it. */
    putForm(row, { publishedToo = false } = {}) {
      const r = { description: null, ...row, formid: row.formid.toLowerCase() };
      saved.set(r.formid, r);
      bump(r.formid);
      if (publishedToo) { published.set(r.formid, { ...r }); publishedVersions.set(r.formid, versions.get(r.formid)); }
      return r;
    },
    /** Put a view (`savedqueries`) or chart (`savedqueryvisualizations`) row by its id field; `publishedToo` as putForm. */
    putQuery(collection, idField, row, { publishedToo = false } = {}) {
      const q = queries[collection];
      const r = { description: null, ...row, [idField]: row[idField].toLowerCase() };
      q.saved.set(r[idField], r);
      if (publishedToo) q.published.set(r[idField], { ...r });
      return r;
    },
    /** The PublishXml requests that reached the wire. `name`: only those whose envelope names this table or dashboard id. */
    publishes(name) {
      return log.filter((e) => e.method === 'POST' && /^PublishXml$/i.test(e.path)
        && (!name || new RegExp(`<(entity|dashboard)>${name}</(entity|dashboard)>`, 'i').test(String(e.body && e.body.ParameterXml))));
    },
    writes() { return log.filter((e) => e.method !== 'GET'); },
  };
}

/**
 * The plugin's real client over `wire`, gated as build-model-app.js gates it when a barrier is given. `observer`: a
 * managed attempt send observer (createAttemptSendObserver), installed inside the barrier as the build installs it.
 */
function clientOver(wire, { barrier = null, workflowEffectGate = null, observer = null } = {}) {
  const transport = observer ? observer.wrap(wire.request) : wire.request;
  return createAzHttpClient(ORIGIN, {
    getToken: () => 'x'.repeat(40),
    request: barrier ? barrier.gateRequest(transport) : transport,
    sleep: async () => {},
    ...(workflowEffectGate ? { workflowEffectGate } : {}),
  });
}

/**
 * A real SDK over the real client: a fresh build process, as far as the SDK knows. Its workspace is a new directory
 * unless `workspaceDir` names one: a test that passes the same directory to every build keeps the SDK's workspace (its
 * synced copies and baselines) across them, as a maker's workspace is kept between builds. Its language is the one a build
 * resolved (build-model-app.js makeSdk hands the SDK that language): the SDK writes no label in a language nobody named.
 */
// `solutionUniqueName`: a solution-bound SDK, which copies each write's options to add the solution header (the SDK a build
// settles with when it provisions into a solution, build-writer/call-inputs.js).
async function sdkOver(wire, { workspaceDir, languageCode = 1033, solutionUniqueName, ...opts } = {}) {
  const httpClient = clientOver(wire, opts);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir || makeTempDir('managed-wire-')), instanceUrl: ORIGIN, httpClient, languageCode, ...(solutionUniqueName ? { solutionUniqueName } : {}) });
  await sdk.initWorkspace();
  return { sdk, httpClient };
}

module.exports = { ORIGIN, createManagedWire, clientOver, sdkOver, UnsupportedByDouble };
