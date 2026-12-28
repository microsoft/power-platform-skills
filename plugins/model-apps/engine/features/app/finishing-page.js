'use strict';
// What the page backend (genpage-backend.js) does only for a run that FINISHES a page or a placement an earlier run left undone. That run comes after a time in
// which anyone may have worked on the page or the app, so it looks before it writes or publishes:
//   changedSinceSent   an update is made only over the page the earlier run sent, held to it field by field on the very copy the update is planned from;
//   publishedAlready   a page whose published copy is the draft is not published again;
//   appShowsAll        an app whose published layer shows the placement already is not published again: a publish whose answer was lost may have taken effect.
// An ordinary create, update or placement calls none of them, and sends what it always did.
const { contentMarks, marksDiffering } = require('../../state/page-content-marks.js');
const { genpageError } = require('../pages/content.js');

// `sent`: the marks of every field the earlier run sent (state/page-content-marks.js), or undefined when the caller asks for the page to be replaced whatever it
// holds. `page`: the page as the update has just read it. The upload words the way on from `differing` (features/pages/page-upload-ways.js).
function changedSinceSent(sent, page, pageId, hash) {
  if (sent === undefined) return;
  const differing = marksDiffering(sent, contentMarks(page, hash));
  if (!differing.length) return;
  throw genpageError(`page ${pageId} was changed after the run that created it: it does not hold the ${differing.join(', ')} that run sent. Nothing was changed.`,
    { code: 'deployed-changed', outcome: 'nothing', pageId, differing });
}

// The page's published copy, when the compiled output it runs is the draft's; null for any other, and for one that cannot be read. `readPublished` answers the copy
// with the hash of its compiled output (`runtimeSha256`), or null; `readRuntime` the hash of the draft's. It is read BEFORE the page is: a change saved while these
// reads are made is then in the page the update is held to (changedSinceSent), and is not published unseen because of them.
async function publishedCopy(readPublished, readRuntime) {
  try {
    const copy = await readPublished();
    return copy && copy.runtimeSha256 && copy.runtimeSha256 === await readRuntime() ? copy : null;
  } catch {
    return null;
  }
}

// Whether that copy holds every field of `page`, the draft.
const publishedAlready = (copy, page, hash) => marksDiffering(contentMarks(copy, hash), contentMarks(page, hash)).length === 0;

// Whether the published app names every page of `pages` ([{ pageId }]) and holds the views the saved one does. `shown` is the published navigation as read
// ({ ok, pages }); `viewsLeft` answers whether a view is saved and not published, and throws when that cannot be told - which is then not known either.
async function appShowsAll(pages, shown, viewsLeft) {
  const showing = new Set(shown.ok ? shown.pages.map((p) => String(p.pageId).toLowerCase()) : []);
  if (!pages.every((p) => showing.has(String(p.pageId).toLowerCase()))) return false;
  try {
    return !(await viewsLeft());
  } catch {
    return false;
  }
}

/**
 * The error of a placement whose app publish failed: what it saved, and whether the publish may have taken effect all the same.
 * @param {{ kind: 'failed', detail: string, code?: string, cause?: unknown }} published the backend's account of the publish
 * @param {{ appId: string, navigation: boolean, views: boolean, who: object }} saved whether the navigation, and whether views, were saved
 */
function placementPublishFailure(published, { appId, navigation, views, who }) {
  const saved = navigation && views ? `the navigation of app ${appId} and the default views of the tables the pages read were saved`
    : navigation ? `the navigation of app ${appId} was saved`
      : `the default views of the tables the pages read were saved in app ${appId}`;
  const props = { saved: true, ...(navigation ? {} : { savedViewsOnly: true }), ...who };
  // Owed: an answer that contradicts itself, and one that proves nothing (a lost or cut one, a gateway's, the customization lock's). It is not said to have
  // failed, and nothing sends it again unseen: another publish would put live whatever the app has saved by then.
  if (published.code || require('../../transport/retry-policy.js').maybeApplied(published.cause)) {
    return genpageError(`${saved}, but ${published.code ? 'the publish' : `publishing the app failed (${published.detail}), and that publish`} may still take effect. It was not sent again; check the published app before publishing it again.`,
      { code: 'publish-owed', cause: published.cause, ...props });
  }
  return genpageError(`${saved}, but publishing the app failed (${published.detail}) \u2014 ${navigation ? "the pages are in the app's saved navigation and show once it is published" : 'they take effect once the app is published'}`,
    { code: 'GENPAGE_APP_PUBLISH_FAILED', ...props });
}

module.exports = { contentMarks, changedSinceSent, publishedCopy, publishedAlready, appShowsAll, placementPublishFailure };
