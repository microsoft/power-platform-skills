'use strict';
// THE RULE. "Publishing AGAIN" is a run that has nothing new to write: it finishes what an earlier run saved and may not have published. Only that run reads the published
// copy first, stops when it cannot tell what is live (cannotTell), and publishes only what is missing (publishedAlready, appShows) - a publish puts live whatever anyone
// has saved by then. What was never published is known to be so, and is published.
// A run that has something new to write - an edit, a placement the saved navigation lacks, a removal it still holds - is an ordinary one, with the reads, words and publish it
// always had. page-republish-rule.test.js names every publish of the page code and holds each to this.
// Apart from that, a run that finishes a page, or repeats a turn that was applied, does not write over what someone changed since: it stops (changedSinceSent). So does an
// update that runs again after its publish failed and has something to write, over the fields it writes (changedForUpdate).
// The page is held to what the earlier run SENT, never to what was read back after it: a value that reads back different may as well be someone's save, so a service that
// rewrote what it was sent stops these runs too.
const { contentMarks, keysDiffering, namesOf, marksDiffering } = require('../../state/page-content-marks.js');
const { normalizePageText } = require('../../state/genpage-base.js');
const { genpageError } = require('../pages/content.js');

// `sent`: the marks of every field the earlier run sent (state/page-content-marks.js). `page`: the page as this run has just read it, which it writes or publishes from.
// The upload words the way on from `differing` and `readsTables` (features/pages/page-upload-ways.js changedPageWays).
function changedSinceSent(sent, page, pageId, hash) {
  const differing = marksDiffering(sent, contentMarks(page, hash));
  if (differing.length) throw changed(sent, page, pageId, differing);
}

// The same for an update that finishes an earlier run (`finishing`: `{ sent, owed?, sourceSha256? }`), before it writes `edits`, [{ key, value }] (genpage-backend.js planEdits).
// With nothing to write, or to finish a create, every field is compared. An update whose own publish is `owed` and that has something to write is held to what it writes; a
// field it leaves alone keeps the change someone made to it, as in any update.
// The source is compared as the base marker compares it (`sourceSha256`: line endings and a byte order mark are no change), here on the very copy the update writes from:
// the upload compared an earlier read. Nobody edits the compiled output by name, but an edit of the source or the tables makes it again, over whatever is there.
function changedForUpdate({ sent, owed, sourceSha256 }, page, pageId, hash, edits) {
  if (!owed || !edits.length) return changedSinceSent(sent, page, pageId, hash);
  const writes = edits.map((edit) => edit.key);
  const settings = writes.filter((key) => key !== 'source');
  const compiles = writes.includes('source') || writes.includes('dataSources');
  const conflicts = [
    ...(sourceSha256 && hash(normalizePageText(page.source)) !== sourceSha256 ? ['source'] : []),
    ...keysDiffering(sent, contentMarks(page, hash), [...settings, ...(compiles ? ['runtime'] : [])]),
  ];
  if (!conflicts.length) return undefined;
  // Leaving the conflicting fields out of the command is a way on only when each is one a command can leave out, and something is left to write: with nothing left, the
  // next run is held to every field (changedSinceSent) and stops again.
  const leaveOut = conflicts.every((key) => settings.includes(key)) && writes.some((key) => !conflicts.includes(key)) ? conflicts : [];
  throw changed(sent, page, pageId, namesOf(conflicts), { leaveOut });
}

function changed(sent, page, pageId, differing, more) {
  return genpageError(`page ${pageId} was changed since the run that wrote it: it does not hold the ${differing.join(', ')} that run sent. Nothing was changed.`,
    { code: 'deployed-changed', outcome: 'nothing', pageId, sent, differing, readsTables: Array.isArray(page.dataSources) && page.dataSources.length > 0, ...more });
}

// The stop of a run that cannot tell what is published. `what` could not be read, and `why`; `code`: publish-owed for a run that finishes an earlier one's publish.
function cannotTell(what, why, props) {
  return genpageError(`${what} could not be read (${why}), so it is not known what is live. Nothing was changed or published: a publish also puts live whatever anyone has saved since. Run the same command again once it can be read.`,
    { outcome: 'nothing', ...props });
}

// The page's published copy, or null when it was never published.
async function publishedCopy(readPublished, pageId) {
  try {
    return await readPublished();
  } catch (error) {
    throw cannotTell(`the published copy of page ${pageId}`, (error && error.message) || error, { code: 'publish-owed', pageId, cause: error });
  }
}

// Whether that copy holds every field of `page`, the draft, and runs the same compiled output.
function publishedAlready(copy, page, hash) {
  if (copy === null) return false;
  const [live, saved] = [contentMarks(copy, hash), contentMarks(page, hash)];
  return live.runtime === saved.runtime && marksDiffering(live, saved).length === 0;
}

/**
 * Whether the published app names every page of `pages` ([{ pageId }]). `shown` is its published navigation as read ({ ok, pages, neverPublished }).
 * `props` null: the run has something to publish anyway, so a navigation that cannot be read is one that shows none of them.
 * @throws the stop of cannotTell, for a navigation that could not be read
 */
function appShows(pages, shown, props) {
  if (props && !shown.ok && !shown.neverPublished) throw cannotTell(`the published navigation of app ${props.appId}`, shown.reason || shown.error, props);
  const showing = new Set(shown.ok ? shown.pages.map((p) => String(p.pageId).toLowerCase()) : []);
  return pages.every((p) => showing.has(String(p.pageId).toLowerCase()));
}

// Whether a failed publish may have been applied all the same: an answer that contradicts itself, or one that proves nothing.
const mayHaveApplied = (published) => Boolean(published.code) || require('../../transport/retry-policy.js').maybeApplied(published.cause);

/**
 * The error of a placement whose app publish failed: what it saved, and whether the publish may have taken effect all the same.
 * @param {{ kind: 'failed', detail: string, code?: string, cause?: unknown }} published the backend's account of the publish
 * @param {{ appId: string, navigation: boolean, views: string[], absent: string[], unconfirmed: boolean, placed: boolean, who: object }} saved
 *   whether the navigation was saved; the `views` seen saved, and those asked for that were not (`absent`) - or, `unconfirmed`, that could
 *   not be looked for; `placed`: the saved navigation names the pages asked for
 * The error's `saved` is true only for something seen saved; `placed` tells the caller of a run that saved nothing that its page is in the
 * navigation all the same. `savedViewsOnly` says that what is left concerns the views alone, saved or not.
 */
function placementPublishFailure(published, { appId, navigation, views, absent, unconfirmed, placed, who }) {
  const nothing = !navigation && !views.length;
  const named = (ids) => `the default view${ids.length === 1 ? '' : 's'} ${ids.join(', ')} of the tables the pages read`;
  const were = (ids) => (ids.length === 1 ? 'was' : 'were');
  const missed = !absent.length ? '' : unconfirmed ? `it could not be confirmed that ${named(absent)} ${were(absent)} added` : `${named(absent)} ${were(absent)} not added`;
  const kept = absent.length ? named(views) : 'the default views of the tables the pages read';
  const saved = nothing ? `${missed} to app ${appId}, and`
    : `${navigation && views.length ? `the navigation of app ${appId} and ${kept} were saved`
      : navigation ? `the navigation of app ${appId} was saved`
        : `${kept} ${absent.length ? were(views) : 'were'} saved in app ${appId}`}${missed ? ` (${missed})` : ''}, but`;
  const props = { ...(nothing ? { ...(unconfirmed ? {} : { saved: false }), ...(placed ? { placed: true } : {}) } : { saved: true }), ...(navigation ? {} : { savedViewsOnly: true }), ...who };
  // Owed: an answer that contradicts itself, and one that proves nothing (a lost or cut one, a gateway's, the customization lock's). It is not said to have
  // failed, and nothing sends it again unseen: another publish would put live whatever the app has saved by then.
  if (mayHaveApplied(published)) {
    return genpageError(`${saved} ${published.code ? 'the publish' : `publishing the app failed (${published.detail}), and that publish`} may still take effect. It was not sent again; check the published app before publishing it again.`,
      { code: 'publish-owed', cause: published.cause, ...props });
  }
  const left = navigation ? "the pages are in the app's saved navigation and show once it is published"
    : !nothing ? 'they take effect once the app is published'
      : unconfirmed ? 'look for them in the app before publishing it again' : 'they still have to be added, and the app published';
  return genpageError(`${saved} publishing the app failed (${published.detail}) \u2014 ${left}`,
    { code: 'GENPAGE_APP_PUBLISH_FAILED', ...props });
}

// The same of a removal. `saved`: where the page is out of ("taken out of the saved navigation of app ...").
function removalPublishFailure(published, saved, { appId, pageId }) {
  const owed = mayHaveApplied(published);
  return genpageError(owed
    ? `page ${pageId} was ${saved}, but ${published.code ? 'the publish' : `publishing the app failed (${published.detail}), and that publish`} may still take effect, so it is not known whether the page still shows in the app that runs. It was not sent again; check the published app before publishing it again.`
    : `page ${pageId} was ${saved}, but publishing the app failed (${published.detail}) \u2014 it still shows in the app that runs until the app is published`,
  { code: owed ? 'publish-owed' : 'GENPAGE_APP_PUBLISH_FAILED', ...(owed ? { cause: published.cause } : {}), saved: true, appId, pageId });
}

module.exports = { contentMarks, changedSinceSent, changedForUpdate, cannotTell, publishedCopy, publishedAlready, appShows, placementPublishFailure, removalPublishFailure };
