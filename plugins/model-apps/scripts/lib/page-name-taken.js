'use strict';
// The name of a page that a create is about to place in an app, checked against the titles the app's navigation already has.
//
// WHY. A page that a create places in an app becomes an entry of that app's navigation, titled with the page's name. The same create run a second time — the way an
// update is usually mistaken for a create: `--page-id` left out — made a second page and a second entry under the same title, and said nothing: the app then showed
// two "Overview" entries, one of them stale. So a create that places its page asks first, and a title the navigation already has stops it with nothing written.
//
// What is compared is the TITLE of each page entry — what the app's users read in the navigation, which the new entry would repeat — in the app's SAVED navigation
// (what the designer holds: an entry that was saved and is not published yet is as much in the way as a published one). Titles are compared as a person reads them:
// case, and space at the ends or repeated inside, make no difference. An entry of another kind (a table, a dashboard) is not a page and is not compared.
//
// The titles are read in the environment's BASE language, which is read first: it is the language a placement writes a title in, and the SDK gives each entry the
// title of one language only — its own default, 1033, when told nothing. Read that way, every entry of an environment whose base language is another has no title,
// and no name is ever taken.
//
// Cost: the environment's languages and one fetch of the app (several GET requests; the fetch an update makes to prove its page is in the app), and no write. A
// language or a navigation that cannot be read is a refusal too: the placement that follows the write reads both, so a create that went on would leave a page that
// is written and not placed.
//
// It is for a CREATE that places its page, and the caller decides that (scripts/genpage-upload.js). A run that names its page (`--page-id`: an update, or the
// completion of a create that did not finish) and a create its turn resumes are about a page that exists — the entry with the title may be its own — and are not asked.

const { requirePorts } = require('../../engine/support/required-ports.js');

// A title as it is compared: "  stock   Levels " and "Stock levels" are one title.
const titleKey = (text) => String(text).trim().replace(/\s+/g, ' ').toLowerCase();

// The base marker beside the code file when it says THIS upload created `pageId` and did not finish it (lib/genpage-base.js `unfinished`), or null. A marker that
// cannot be read is "not known to be ours": the remedy then is the general one, which is never wrong, only less exact.
function unfinishedCreateOf(base, codeFile, pageId) {
  try {
    const marker = base.readMarker(codeFile);
    return marker && marker.unfinished && marker.pageId === String(pageId).toLowerCase() ? marker : null;
  } catch {
    return null;
  }
}

/**
 * Whether a create may place a page titled `title` in app `appId`: `{ refusal }`, the payload of the refusal when it may not, or `{ languageCode }` when the title
 * is free — the base language the titles were read in, which the caller titles the new entry in, so the environment is asked for it once.
 * @param {object} args
 * @param {object} args.genpage - the page backend (lib/genpage-sdk.js); only `baseLanguage` and `enumeratePages` are called
 * @param {object} args.base - the base-marker store (lib/genpage-base.js); only `readMarker` is called
 * @param {string} args.appId - the app the page is placed in
 * @param {string} args.title - the title the new entry would carry: the page's name
 * @param {string} args.codeFile - the page's code file, beside which a base marker may say the page with that title is this upload's own unfinished create
 * @param {string} [args.turnId] - the caller's turn id, repeated in the answer as every refusal under a turn repeats it
 * @returns {Promise<{ refusal: object } | { languageCode: number }>}
 */
async function checkPageName(args) {
  // Both collaborators are refused at entry, by name, before the environment is asked anything: a backend left out would otherwise
  // reach the `try` below and read as an environment whose language could not be read — a fake refusal with a wrong remedy.
  requirePorts('page-name-taken checkPageName', args, { genpage: ['baseLanguage', 'enumeratePages'], base: ['readMarker'] });
  const { genpage, base, appId, title, codeFile, turnId } = args;
  const facts = { ok: false, outcome: 'nothing', appId, ...(turnId ? { turnId } : {}) };
  let languageCode;
  try {
    languageCode = await genpage.baseLanguage();
  } catch (e) {
    return { refusal: {
      ...facts,
      code: 'page-names-unreadable',
      error: `nothing was written: the environment's base language, which the titles of the pages in app ${appId}'s navigation are read in to check the new page's name `
        + `against them, could not be read (${(e && e.message) || e}). Run the same command again once it can be read.`,
    } };
  }
  const navigation = await genpage.enumeratePages(appId, { includeUnpublished: true, languageCode });
  if (!navigation || navigation.ok !== true) {
    return { refusal: {
      ...facts,
      code: 'page-names-unreadable',
      error: `nothing was written: the titles of the pages in app ${appId}'s navigation, which the new page's name is checked against, could not be read `
        + `(${(navigation && navigation.error) || 'unknown reason'}). Check --app-id, and run the same command again once the app can be read.`,
    } };
  }
  const wanted = titleKey(title);
  const taken = (Array.isArray(navigation.pages) ? navigation.pages : []).find((page) => page && typeof page.name === 'string' && titleKey(page.name) === wanted);
  if (!taken) return { languageCode };
  const existingPageId = String(taken.pageId);
  // The one case where the entry is this upload's own: its create saved the placement and did not finish (the app's publish failed). Dropping --add-to-sitemap, as
  // an ordinary update must, would leave that placement unfinished, so the remedy is the one the failed run gave.
  const way = unfinishedCreateOf(base, codeFile, existingPageId)
    ? `This upload created that page and did not finish it: run the same command again with --page-id ${existingPageId} added and nothing else changed.`
    : `To change that page, run this upload as an update of it: add --page-id ${existingPageId} and drop --add-to-sitemap. To add a second page, give it another name (--name-file).`;
  return { refusal: {
    ...facts,
    code: 'page-name-taken',
    existingPageId,
    error: `nothing was written: app ${appId}'s navigation already has a page titled ${JSON.stringify(taken.name)} (page ${existingPageId}), and this create would add a second page under the same title. ${way}`,
  } };
}

module.exports = { checkPageName, titleKey };
