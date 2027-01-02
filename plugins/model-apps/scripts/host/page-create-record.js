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
//          "sourceSha256": "<64 hex>", "sent": { "source": "<64 hex>", "name": "<64 hex>", "dataSources": null, ... },
//          "options": { "publish": true, "dataSources": null, "model": null, "bindingsSha256": null } }
//      `sent` is the marks of every field sent (engine/state/page-content-marks.js): the run that finishes the page writes over that content alone.
//      If the store cannot save the record and leaves no file, the create continues after warning with the ID it is about to send.
//      Contention or an incomplete record left on disk still stops it. Every field is checked on read-back.
//      The id is never handed to the create as `pageId`: a create given an id is a RESUMED one, which changes how it is sent. The record is
//      removed once the page is placed (the navigation check then speaks for it), or when the create proved it wrote nothing.
//   3. A record: the rerun reads the page under the recorded id, drafts included, and sends nothing. Still under this title, it is refused
//      (`page-create-pending`) and named, with what finishes it: the same command with --page-id added, which publishes the page, places it and
//      adds it to the solution, as asked, or for a draft the placement that publishes nothing. The base marker beside the code file is what lets that
//      run through, and holds what it compares the page with before it writes; a first run stopped too early to write one has it written here
//      (markUnfinished). Gone, renamed or unreadable, it stops (`page-create-unresolved`) and names the record. A rerun never sends that page itself.
//   4. The run that places the recorded page - that one, or `genpage.js add-to-app` - removes the record (watchedBackend).
// The navigation check runs before all of this, as it always did, so a page already placed is refused for its title first.
const { createHash } = require('node:crypto');
const { recordPath, readRecord, recordsOf, createRecord, removeOwned, checkBeforeClearing } = require('./create-intent-store.js');
const { readMarker, writeMarker, pageHash } = require('./genpage-base.js');
const { recoveryRefusal } = require('../../engine/features/pages/page-upload.js');
const { titleKey } = require('../../engine/features/pages/page-name-taken.js');
const { createdFieldsOf } = require('../../engine/features/pages/content.js');
const { contentMarks, areMarks } = require('../../engine/state/page-content-marks.js');
const { placePage, joinSolution } = require('../../engine/features/pages/page-upload-ways.js');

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
  if (typeof record.name !== 'string' || titleKey(record.name) !== title || !typed(GUID, record.pageId) || !typed(SHA256, record.sourceSha256) || !areMarks(record.sent)) return false;
  const o = record.options;
  return isPlainObject(o) && typeof o.publish === 'boolean' && optionalText(o.dataSources) && optionalText(o.model)
    && (o.bindingsSha256 === null || typed(SHA256, o.bindingsSha256));
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// Makes the base marker beside the code file say what the record does: this upload created `record.pageId` and has not placed it. That is what lets the
// same command with --page-id finish the page (engine/features/pages/page-upload-checks.js completionMarker). The marker's hash is of the text the first
// run SENT, found in the page as it reads now or in the file as it is now; when it is in neither, the recorded hash stands for it, which no other text
// has: a page someone changed since is then refused by that run (`deployed-changed`), never written over. `sent` holds it to every other field the same way.
// A marker that is there for this page keeps its hashes, and the marks a run that went further left in it. Answers null, or why the marker cannot say it: one for another page is not replaced, nor is a name that is a link or in a folder that takes no file.
function markUnfinished(codeFile, record, page, source) {
  const marker = readMarker(codeFile);
  if (marker && (marker.pageId !== record.pageId || (marker.appId !== undefined && marker.appId !== record.appId))) return `is for page ${marker.pageId}${marker.appId ? ` in app ${marker.appId}` : ''}`;
  if (marker && marker.unfinished === 'place' && marker.sent) return null;
  const sent = [page.source, source].find((text) => typeof text === 'string' && sha256(text) === record.sourceSha256);
  const hash = sent === undefined ? record.sourceSha256 : pageHash(sent);
  try {
    writeMarker(codeFile, { pageId: record.pageId, appId: record.appId, ...(marker || { deployedSha256: hash, localSha256: hash, source: sent !== undefined && sent === page.source ? 'upload' : 'upload-unverified', settings: record.sent }), unfinished: 'place', sent: record.sent });
    return null;
  } catch (e) {
    return `could not be written (${(e && e.message) || e})`;
  }
}

// What finishes the recorded page, for the refusal: every part of what this run asked for.
function wayToFinish(flags, record, page, args) {
  const { pageId } = record;
  const solution = typeof flags.solution === 'string' && flags.solution.trim() ? flags.solution.trim() : null;
  // A draft when either run asked for one: a publish the maker did not ask for is never suggested. The same command with --page-id would publish (or, as a
  // draft, be refused for a page in no navigation), so a draft is placed by the page command's own draft placement.
  if (record.options.publish === false || args.publish === false) {
    return `Place that page instead, as a draft: ${placePage(flags, pageId, ' --draft')}. ${solution ? `Then add it to the solution: ${joinSolution(flags, pageId, solution)}. ` : ''}`;
  }
  const held = markUnfinished(flags['code-file'], record, page, args.source);
  const does = `publishes the page, places it in the app${solution ? `, adds it to solution ${solution}` : ''}`;
  if (held) {
    return `To finish that page, copy ${flags['code-file']} to a file of its own first (the base marker beside it, which has to say that this page is unfinished, ${held}) and run the same command with that file: it then says how to finish the page. `;
  }
  return `To finish that page, run the same command again with --page-id ${pageId} added and nothing else changed: it ${does}, and stops instead of writing over a change someone made to the page since. `;
}

/**
 * The create of a page the upload places, with its record. `flags` are the upload's (env, app-id, app-dir, code-file, solution); `args` what the upload hands the backend's
 * create; `warn` the upload's warning callback. The unrecorded warning waits for the CLI's output before sending the create.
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
    const way = wayToFinish(flags, record, page, args);
    throw recoveryRefusal(
      `nothing was sent: an earlier run of this create already made page ${pageId} (${JSON.stringify(page.name)}) and did not place it in app ${appId}'s navigation, `
        + `so creating it again would make a second page. ${way}${checkBeforeClearing(file, 'present')}`,
      'page-create-pending',
      { existingPageId: pageId },
    );
  }

  let mine = false;
  const beforeSend = async (id, sent) => {
    const pageId = String(id).toLowerCase();
    const sourceSha256 = sent && typeof sent.sourceSha256 === 'string' ? sent.sourceSha256.toLowerCase() : '';
    const result = GUID.test(pageId) && SHA256.test(sourceSha256)
      ? createRecord(file, { version: 1, env, appId, title, name, pageId, sourceSha256, sent: contentMarks(createdFieldsOf(args)), options: optionsOf(args) })
      : { state: 'unrecorded', reason: 'the page ID or source hash was not available' };
    // Neither stop saw the record as it is now: the other run may since have retired its record, and a file this run could not remove may be gone.
    if (result.state === 'contended') throw new Error(`another run of this create made its record while this one was starting, so this one sent nothing. ${checkBeforeClearing(file, 'unconfirmed')} ${ESCAPE}`);
    if (result.state === 'stuck') throw new Error(`this run's record could not be made: ${result.reason}, so the page was not sent. ${checkBeforeClearing(file, 'unconfirmed')} ${ESCAPE}`);
    if (result.state === 'created') {
      mine = true;
      made.set(genpage, { file, pageId, owned: result.owned, warn });
    } else {
      // A read-only or full config directory need not prevent a create, but a kill before placement can hide the page from the title check.
      const guidance = `the recovery record could not be saved (${result.reason}) at ${file}. About to create page ${pageId} (${JSON.stringify(name)}) without it. If interrupted, look for that page before running the command again.`;
      if (typeof warn === 'function') await warn(guidance, { flush: true });
      else await require('./output-redaction.js').writeWarning(guidance, { flush: true });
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

// The record of page `pageId`'s create, whatever the page is called now: read from this machine's records, none when there is none.
function adopt(genpage, { env: typed, appId: app, pageId: page, warn }) {
  const [env, appId, pageId] = [canonicalEnv(typed), String(app).toLowerCase(), String(page).toLowerCase()];
  const found = recordsOf('page-create').find(({ file, record }) => record.pageId === pageId && isRecordOf(record, { env, appId, title: record.title }) && file === recordPath('page-create', { env, appId, title: record.title }));
  if (found) made.set(genpage, { file: found.file, pageId, owned: found.owned, warn });
}

/**
 * The backend as the upload reaches it for the placement: once this run's create made a record, its `placeInApp` removes that record when the
 * page is in the app's saved navigation - placed, or placed and its app's publish not finished (`saved`): either way the navigation check
 * now refuses a rerun for the title, so the record has nothing left to say. Otherwise the backend itself. A removal that could not be confirmed is
 * said: in the placement's own warnings when it succeeded, once on the upload's warning callback when it failed (its failure stands).
 * `finishing` ({ env, appId, pageId, warn }): a run that places a page an earlier run may have created - the upload with --page-id, or add-to-app. The
 * record that run left of it, if any, is then this run's to remove.
 */
function watchedBackend(genpage, finishing) {
  if (finishing && !made.has(genpage)) adopt(genpage, finishing);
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
          if (e && (e.saved === true || e.placed === true)) tell(pending, settle());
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
