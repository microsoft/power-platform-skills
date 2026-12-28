'use strict';
// A page upload that creates its page AND places it in an app (--add-to-sitemap with --app-id, no --page-id, no --turn-id), made safe to run
// again. Such a create is refused when the app's navigation already holds its title (engine/features/pages/page-name-taken.js), but a run that
// sent its page and then lost the answer, or was stopped, before the page reached the navigation left a page that check cannot see: the same
// command, run again, made a SECOND page under the same title. Only the machine that ran the first run knows the id it was sent under, so
// the create keeps a record of it here (host/create-intent-store.js says where, and what a store that cannot be read or written means):
//
//   1. The record of the create is keyed by the environment, the app and the page's title as the navigation check compares titles - never by
//      the page's content or options, so a rerun with the code file edited, or another option, still finds it. Its path is READ first.
//   2. No record: the create runs as it always did. Its id is minted by the page backend before anything is sent, and the backend's own
//      `beforeSend(id, sent)` hook, which it awaits before the first send, makes the record, exclusively:
//        { "version": 1, "env": "https://contoso.crm.dynamics.com", "appId": "...", "title": "overview", "name": "Overview", "pageId": "...",
//          "sourceSha256": "<64 hex>", "options": { "publish": true, "dataSources": null, "model": null, "bindingsSha256": null } }
//      Every field is checked when the record is read back: a record missing one, or holding one of another type, is not acted on.
//      The id is never handed to the create as `pageId`: a create given an id is a RESUMED one, which changes how it is sent. The record is
//      removed once the page is placed (the navigation check then speaks for it), or when the create proved it wrote nothing.
//   3. A record: the rerun reads the page under the recorded id, drafts included, and sends nothing. Still under this title, it is refused
//      (`page-create-pending`) and named, with the add-to-app command that places it (and publishes it, if it was saved and never published);
//      gone, renamed or unreadable, it stops (`page-create-unresolved`) and names the record. A rerun never adopts, updates or sends that page again.
// The navigation check runs before all of this, as it always did, so a page already placed is refused for its title first.
const { createHash } = require('node:crypto');
const { recordPath, readRecord, createRecord, removeOwned, checkBeforeClearing } = require('./create-intent-store.js');
const { recoveryRefusal } = require('../../engine/features/pages/page-upload.js');
const { titleKey } = require('../../engine/features/pages/page-name-taken.js');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DEFAULT_NAME = 'Generative page';
const optionalText = (value) => value === null || typeof value === 'string';
// A pattern tested on a string only: `test` turns an array or a number into text first, so ['<64 hex>'] would pass as a hash.
const typed = (pattern, value) => typeof value === 'string' && pattern.test(value);
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// The environment as one origin however it was typed ("https://Contoso.crm.dynamics.com/" and "https://contoso.crm.dynamics.com" are one).
function canonicalEnv(env) {
  try {
    return new URL(String(env)).origin.toLowerCase();
  } catch {
    return String(env).trim().toLowerCase();
  }
}

// The name the page backend gives a create (engine/features/app/genpage-backend.js create): a blank one is the default.
const effectiveName = (name) => (name === undefined || name === null || !String(name).trim() ? DEFAULT_NAME : String(name));

// The created pages each backend has, by backend: the record this run made - { file, pageId, owned (create-intent-store.js removeOwned), warn } -
// until its placement is known. warn is the upload's own warning callback, handed in with the create; it says a record that could not be removed.
const made = new WeakMap();

const ESCAPE = 'To create a different page, give it another name.';

// `known`: whether this run saw the record (host/create-intent-store.js checkBeforeClearing).
function unresolved(file, why, known) {
  return recoveryRefusal(`nothing was written: ${why} ${checkBeforeClearing(file, known)} ${ESCAPE}`, 'page-create-unresolved', { record: file });
}

// The options a create was sent with, as the record keeps them: the draft choice, and the rest as text or a hash (the bindings are the
// connectors.json and actions.json the upload read, which can be large and are not needed again - only whether they were the same).
const optionsOf = (args) => ({
  publish: args.publish !== false,
  dataSources: args.dataSources || null,
  model: args.model || null,
  bindingsSha256: args.connectorBindings === undefined && args.actionBindings === undefined ? null
    : createHash('sha256').update(JSON.stringify({ connectorBindings: args.connectorBindings === undefined ? null : args.connectorBindings, actionBindings: args.actionBindings === undefined ? null : args.actionBindings })).digest('hex'),
});

// Whether `record` is, in every field, the record this tool writes for the create keyed { env, appId, title }; a rerun acts on nothing less.
function isRecordOf(record, { env, appId, title }) {
  if (!isPlainObject(record) || record.version !== 1 || record.env !== env || record.appId !== appId || record.title !== title) return false;
  if (typeof record.name !== 'string' || titleKey(record.name) !== title || !typed(GUID, record.pageId) || !typed(SHA256, record.sourceSha256)) return false;
  const o = record.options;
  return isPlainObject(o) && typeof o.publish === 'boolean' && optionalText(o.dataSources) && optionalText(o.model)
    && (o.bindingsSha256 === null || typed(SHA256, o.bindingsSha256));
}

/**
 * The create of a page the upload places, with its record. `flags` are the upload's (env, app-id); `args` what the upload hands the backend's
 * create; `warn` the upload's warning callback (it says a record this run made and could not remove).
 * @returns {Promise<object>} the create's answer
 */
async function recordedPageCreate(genpage, flags, args = {}, warn) {
  const env = canonicalEnv(flags.env);
  const appId = String(flags['app-id']).toLowerCase();
  const name = effectiveName(args.name);
  const title = titleKey(name);
  const file = recordPath('page-create', { env, appId, title });
  const found = readRecord(file);
  // A record this run could not read says nothing of whether one is there: the stop claims neither (`unconfirmed`).
  if (found.state === 'unusable') {
    throw unresolved(file, found.known === 'present' ? `this machine holds a record of an earlier run of this create, and ${found.reason}.`
      : `the record of an earlier run of this create could not be read (${found.failure}).`, found.known);
  }
  if (found.state === 'present') {
    const record = found.record;
    if (!isRecordOf(record, { env, appId, title })) {
      throw unresolved(file, 'this machine holds a record under this page\'s title that is not a complete record of this create.', 'present');
    }
    const { pageId } = record;
    let page;
    try {
      page = await genpage.read(pageId);
    } catch (e) {
      throw unresolved(file, `an earlier run of this create sent page ${pageId} and did not place it, and that page could not be read (${(e && e.message) || e}).`, 'present');
    }
    // The read must answer the page it was asked for, under the recorded title; anything else is not that page.
    const readId = page && typeof page.id === 'string' ? page.id.toLowerCase() : '';
    if (!page || readId !== pageId || titleKey(page.name === undefined || page.name === null ? '' : page.name) !== title) {
      throw unresolved(file, `an earlier run of this create sent page ${pageId} and did not place it, and that page is no longer named ${JSON.stringify(record.name)}.`, 'present');
    }
    // The placement it suggests is a draft when either run asked for one: a publish the maker did not ask for is never suggested.
    const draft = record.options.publish === false || args.publish === false ? ' --draft' : '';
    throw recoveryRefusal(
      `nothing was written: an earlier run of this create already made page ${pageId} (${JSON.stringify(page.name)}) and did not place it in app ${appId}'s navigation, `
        + `so creating it again would make a second page. Place that page instead: node scripts/genpage.js add-to-app --env ${flags.env} --app-id ${flags['app-id']} --page-id ${pageId}${draft}. `
        + `${checkBeforeClearing(file, 'present')}`,
      'page-create-pending',
      { existingPageId: pageId },
    );
  }

  let mine = false;
  const beforeSend = async (id, sent) => {
    const pageId = String(id).toLowerCase();
    const sourceSha256 = sent && typeof sent.sourceSha256 === 'string' ? sent.sourceSha256.toLowerCase() : '';
    // A send the record could not describe in full is sent unrecorded, as before records existed: a partial record would only stop the rerun.
    const result = GUID.test(pageId) && SHA256.test(sourceSha256)
      ? createRecord(file, { version: 1, env, appId, title, name, pageId, sourceSha256, options: optionsOf(args) })
      : { state: 'unrecorded' };
    // Neither stop saw the record as it is now: the other run may since have retired its record, and a file this run could not remove may be gone.
    if (result.state === 'contended') throw new Error(`another run of this create made its record while this one was starting, so this one sent nothing. ${checkBeforeClearing(file, 'unconfirmed')} ${ESCAPE}`);
    if (result.state === 'stuck') throw new Error(`this run's record could not be made: ${result.reason}, so the page was not sent. ${checkBeforeClearing(file, 'unconfirmed')} ${ESCAPE}`);
    if (result.state === 'created') {
      mine = true;
      made.set(genpage, { file, pageId, owned: result.owned, warn });
    }
    if (typeof args.beforeSend === 'function') await args.beforeSend(id, sent);
  };
  try {
    return await genpage.create({ ...args, beforeSend });
  } catch (e) {
    // A create that proved it wrote nothing leaves nothing for a rerun to find.
    if (mine && e && e.outcome === 'nothing') {
      const entry = made.get(genpage);
      tell(entry, retire(genpage));
    }
    throw e;
  }
}

// Removes this run's record (the file it made, create-intent-store.js removeOwned) and forgets it: null once removed, otherwise the guidance
// that says its removal could not be confirmed - whether the file at that path is still there, and whose it is, is not known, so it says neither.
function retire(genpage) {
  const entry = made.get(genpage);
  made.delete(genpage);
  const removal = removeOwned(entry.owned);
  return removal.removed ? null : `removal of this run's record could not be confirmed (${removal.reason}). ${checkBeforeClearing(entry.file, 'unconfirmed')} ${ESCAPE}`;
}

// Says `guidance` once, on the upload's own warning callback, or on stderr when the create was reached without one.
function tell(entry, guidance) {
  if (!guidance) return;
  if (typeof entry.warn === 'function') entry.warn(guidance);
  else process.stderr.write(`WARNING: ${guidance}\n`);
}

/**
 * The backend as the upload reaches it for the placement: once this run's create made a record, its `placeInApp` removes that record when the
 * page is in the app's saved navigation - placed, or placed and its app's publish not finished (`saved`): either way the navigation check
 * now refuses a rerun for the title, so the record has nothing left to say. Otherwise the backend itself. A removal that could not be confirmed is
 * said: in the placement's own warnings when it succeeded, once on the upload's warning callback when it failed (its failure stands).
 */
function watchedBackend(genpage) {
  const pending = made.get(genpage);
  if (!pending) return genpage;
  const view = Object.create(genpage);
  const placesIt = (options) => Boolean(options && Array.isArray(options.pages) && options.pages.some((p) => p && String(p.pageId).toLowerCase() === pending.pageId));
  // The backend's own placeInApp is taken when the member is looked up, as it was before this view: the caller looks it up before it builds
  // the arguments of its call, so a member swapped while they are built is not the one called.
  Object.defineProperty(view, 'placeInApp', {
    get() {
      const placeInApp = genpage.placeInApp;
      return async (appId, options) => {
        const settle = () => (placesIt(options) && made.get(genpage) === pending ? retire(genpage) : null);
        let placed;
        try {
          placed = await placeInApp.call(genpage, appId, options);
        } catch (e) {
          if (e && e.saved === true) tell(pending, settle());
          throw e;
        }
        const guidance = settle();
        if (guidance && placed && typeof placed === 'object' && Array.isArray(placed.warnings)) placed.warnings.push(guidance);
        else if (guidance && placed && typeof placed === 'object' && placed.warnings === undefined) placed.warnings = [guidance];
        else tell(pending, guidance);
        return placed;
      };
    },
  });
  return view;
}

module.exports = { recordedPageCreate, watchedBackend };
