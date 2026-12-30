'use strict';
// THE RULE. "Publishing AGAIN" is a run that has nothing new to write: it finishes what an earlier run saved and may not have published. Only that run reads the published
// copy first, stops when it cannot tell what is live (cannotTell), and publishes only what is missing (publishedAlready, appShows) - a publish puts live whatever anyone
// has saved by then. What was never published is known to be so, and is published.
// A run that has something new to write - an edit, a placement the saved navigation lacks, a removal it still holds - is an ordinary one, with the reads, words and publish it
// always had. page-republish-rule.test.js names every publish of the page code and holds each to this.
// Apart from that, a run that finishes a page, or repeats a turn that was applied, does not write over what someone changed since: it stops (changedSinceSent). So does an
// update that runs again after its publish failed and has something to write, over the fields it writes (changedUnderEdits).
// The page is held to what the earlier run SENT, never to what was read back after it: a value that reads back different may as well be someone's save, so a service that
// rewrote what it was sent stops these runs too.
const { contentMarks, keysDiffering, namesOf, marksDiffering } = require('../../state/page-content-marks.js');
const { normalizePageText } = require('../../state/genpage-base.js');
const { decodeBase64 } = require('../../support/base64.js');
const { genpageError } = require('../pages/content.js');

// What a run that finishes an earlier one holds the page to: `finishing` as the upload gives it - `sent`, the marks of every field that run sent (state/page-content-marks.js);
// `later`, those of writes sent after it whose outcome nobody learned; `sourceSha256`, the base marker's hash of the source - and `given`, the marks of what this command gives.
// `turnOpen`: it repeats a turn the page's history does not hold, so an earlier send of the turn may still arrive; what it gives was then sent, or may have been.
function heldBy(finishing, fields, turnOpen, hash) {
  const marks = { ...contentMarks(fields, hash), source: hash(normalizePageText(fields.source)) };
  const given = Object.fromEntries(Object.entries(marks).filter(([key]) => fields[key] !== undefined));
  return { ...finishing, given, turnOpen, later: [...(finishing.later || []), ...(turnOpen ? [given] : [])] };
}

// The fields, of `among`, in which `page` (as this run has just read it) holds neither what was sent nor what was sent later. Line endings and a byte order mark are no change:
// the source of `later` is hashed as the base marker's is.
function keysChanged({ sent, later = [], sourceSha256 }, page, hash, among) {
  const now = contentMarks(page, hash);
  const [source, own] = [hash(normalizePageText(page.source)), [{ source: sourceSha256 }, ...later]];
  return keysDiffering(sent, now, among).filter((key) => !own.some((marks) => marks[key] === (key === 'source' ? source : now[key])));
}

function changedSinceSent(held, page, pageId, hash) {
  const conflicts = keysChanged(held, page, hash);
  if (conflicts.length) throw changed(held, page, pageId, conflicts);
}

// Whether a run told to replace what the page holds has its compiled output made again: 'missing', or 'changed' - the SDK would keep that one, so it is taken out of the copy first.
function remakes({ replace, sent }, page, hash) {
  if (!replace) return false;
  const { runtime } = contentMarks(page, hash);
  return runtime === null ? 'missing' : sent.runtime && runtime !== sent.runtime ? 'changed' : false;
}

// What the push of the staged page does to its compiled output, as the SDK decides it: `kept`, or the hash of what it compiled. Nothing is written, and the push does not read the tables' columns again.
// A page that cannot be prepared is not sent - the push would prepare it again, and what it then sent would be on no record: `refused(error)` makes the stop.
async function outputToSend(sdk, pageId, hash, refused) {
  const { payload } = await sdk.preparePush('genPage', pageId).catch((error) => { throw refused(error); });
  const { content } = payload.files.find((file) => file.name.includes('page.compiled'));
  return content.status === 'retain' ? { kept: true } : { runtime: hash(decodeBase64(content.data)) };
}

// Right before such a run sends its staged edits: an update whose publish is owed is held to what it writes, and `onSend` is told the marks of what goes out:
// the fields this write changes, not every field the command names, since one the page held already may be someone else's.
async function beforeSend(sdk, held, page, pageId, hash, edits, refused) {
  const { kept, runtime } = await outputToSend(sdk, pageId, hash, refused);
  if (held.owed && !held.replace) changedUnderEdits(held, page, pageId, hash, edits, kept);
  if (held.onSend) held.onSend({ ...Object.fromEntries(edits.map(({ key }) => [key, held.given[key]])), ...(runtime ? { runtime } : {}) });
}

// The same for an update that has something to write (`edits`, [{ key, value }]: genpage-backend.js planEdits), over what it writes: a field it leaves alone keeps the change
// someone made to it, as in any update. The copy compared is the very one it writes from; the upload compared an earlier read. `kept`: its compiled output stays.
function changedUnderEdits(held, page, pageId, hash, edits, kept) {
  const writes = edits.map((edit) => edit.key);
  const conflicts = keysChanged(held, page, hash, kept ? writes : [...writes, 'runtime']);
  if (!conflicts.length) return;
  // Leaving the conflicting fields out of the command is a way on only when each is one a command can leave out, and something is left to write: with nothing left, the
  // next run is held to every field (changedSinceSent) and stops again.
  const leaveOut = !conflicts.includes('source') && !conflicts.includes('runtime') && writes.some((key) => !conflicts.includes(key)) ? conflicts : [];
  throw changed(held, page, pageId, conflicts, { leaveOut });
}

// The upload words the way on from what the error carries (features/pages/page-upload-ways.js changedPageWays).
function changed({ sent, turnOpen }, page, pageId, conflicts, more) {
  const differing = namesOf(conflicts);
  return genpageError(`page ${pageId} was changed since the run that wrote it: it does not hold the ${differing.join(', ')} that run sent. Nothing was changed.`,
    { code: 'deployed-changed', outcome: 'nothing', pageId, sent, differing, readsTables: Array.isArray(page.dataSources) && page.dataSources.length > 0, turnOpen: turnOpen === true, ...more });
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

module.exports = { contentMarks, heldBy, changedSinceSent, remakes, outputToSend, beforeSend, cannotTell, publishedCopy, publishedAlready, appShows, placementPublishFailure, removalPublishFailure };
