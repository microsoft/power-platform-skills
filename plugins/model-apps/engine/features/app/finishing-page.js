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
const { contentMarks, keysDiffering, namesOf, marksDiffering, areMarks, NO_PAGES_VALUE, settingsMarks, SETTINGS } = require('../../state/page-content-marks.js');
const { normalizePageText } = require('../../state/genpage-base.js');
const { decodeBase64 } = require('../../support/base64.js');
const { genpageError } = require('../pages/content.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { goesOn } = require('../../support/query-completeness.js');

// The mark of a field that held someone else's value when a write left it alone: no SHA-256 is it, so no page is ever taken to hold it.
const SOMEONE_ELSES = NO_PAGES_VALUE;

// What a run that finishes an earlier one holds the page to: `finishing` as the upload gives it - `sent`, the marks of every field that run sent (state/page-content-marks.js);
// `later`, for each write sent after it whose outcome nobody learned, the marks of the whole page that write leaves; `sourceSha256`, the base marker's hash of the source -
// and `given`, the marks of what this command gives. `turnOpen`: it repeats a turn the page's history does not hold, so an earlier send of the turn may still arrive.
function heldBy(finishing, fields, turnOpen, hash) {
  const marks = { ...contentMarks(fields, hash), source: hash(normalizePageText(fields.source)) };
  return { ...finishing, turnOpen, given: Object.fromEntries(Object.entries(marks).filter(([key]) => fields[key] !== undefined)) };
}

// The states our own sends can have left the page in, each WHOLE. An upload writes the page's name, files and turn as one change set or is refused (it records two messages, which
// the SDK sends no other way), so a send leaves the page as it was or as it made it, and nothing in between. Values of two sends side by side are therefore someone else's work.
// With an entry of `later` that is no whole state, no page can be vouched for: the one state then is one no page holds.
// `now`: the page's marks, the source hashed as the base marker's is, so line endings and a byte order mark are no change.
function ownStates({ sent, later = [], sourceSha256 }, page, hash) {
  const raw = contentMarks(page, hash);
  const now = { ...raw, source: hash(normalizePageText(page.source)) };
  const first = { ...sent, source: raw.source === sent.source ? now.source : sourceSha256 || sent.source };
  return { states: later.every(areMarks) ? [first, ...later] : [Object.fromEntries(Object.keys(first).map((key) => [key, SOMEONE_ELSES]))], now };
}

// Changing a page's tables compiles it again, so a compiled output that differs beside the tables is made of them and of the source that is ours. A run that writes the page makes it again of
// both, and loses nothing of theirs; one that only publishes is still held to it.
const madeOfTheirTables = (state, now) => state.dataSources !== now.dataSources && state.source === now.source;

// The state the page is in, or nearest to (the newest of those equally near), and the fields that say it is not that one. `writes`: a run that writes only these leaves the others
// alone, and one that holds a value none of our sends made keeps it, as in any update; one that holds another state's value says that the page is a mix of two.
function nearestState({ states, now }, writes) {
  const ours = (key) => states.some((state) => state[key] === now[key]);
  return states.map((state) => ({ state, conflicts: keysDiffering(state, now).filter((key) => !writes || ((writes.includes(key) || ours(key)) && !(key === 'runtime' && madeOfTheirTables(state, now)))) }))
    .reduce((best, next) => (next.conflicts.length <= best.conflicts.length ? next : best));
}

// Whether the page's history holds the two messages of this very turn. Its entries are read without their ids, and an earlier edit may have said the same, so the SDK is asked which ids it
// gives this turn's messages (nothing is sent), and the rows are looked up by them, as the SDK does before it sends a turn again:
//   GET /agentconversationmessages?$select=agentconversationmessageid&$filter=agentconversationmessageid eq <id> or agentconversationmessageid eq <id>
// What cannot be told - a read that fails, or an answer that is not the whole list - is taken for a turn that was applied: that run stops over what differs, and writes nothing.
async function turnOnRecord(sdk, pageId, turn) {
  try {
    await sdk.addElement('genPage', pageId, '', { newTurn: turn });
    const { payload } = await sdk.preparePush('genPage', pageId);
    await sdk.removeElement('genPage', pageId, '/newTurn');
    const [asked, answered] = payload.messages;
    const found = await requestClientOf(sdk).get(`/agentconversationmessages?$select=agentconversationmessageid&$filter=agentconversationmessageid eq ${odataGuid(asked.id)} or agentconversationmessageid eq ${odataGuid(answered.id)}`, { headers: { 'MSCRM.IncludeUnpublished': 'true' } });
    return !(found.status === 200 && Array.isArray(found.body.value) && found.body.value.length === 0 && !goesOn(found.body));
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    return true;
  }
}

function changedSinceSent(held, page, pageId, hash) {
  const known = ownStates(held, page, hash);
  const nearest = nearestState(known);
  if (nearest.conflicts.length) throw changed(held, page, pageId, nearest, known);
}

// The same for a run that has nothing to write (`idle`): a page that is live as it is saved holds nothing that run would write over, or put live unseen, so it goes on. Only a page that would stop it is
// asked about (`live`), and one that cannot be read stops as it is. So does a page whose compiled output is not that run's, unless its tables were changed too, which compiles it again: what was sent
// is saved there and does not run, and the run would report it done. Answers the sentence that says what stayed, in a list, for the run's warnings.
async function changedAndNotLive(held, page, pageId, hash, nothingToWrite, live) {
  try { changedSinceSent(held, page, pageId, hash); } catch (error) {
    const changed = error.conflicts;
    const idle = nothingToWrite && changed.length > 0 && (!changed.includes('runtime') || changed.includes('dataSources'));
    if (!idle || !await live().catch((unread) => { if (unread && unread.name === 'AbortError') throw unread; return false; })) throw Object.assign(error, { idle, nothingToWrite });
    return [`page ${pageId} keeps the ${error.differing.join(' and the ')} someone changed since the run that wrote it: that is live already, and nothing was written over it`];
  }
  return [];
}

// Whether a run told to replace what the page holds has its compiled output made again: 'missing', or 'changed' - the SDK would keep that one, so it is taken out of the copy first.
// `ours`: the outputs on record as the caller's uploads' own, for a page nothing is left to finish of.
function remakes({ replace, sent, ours = sent.runtime ? [sent.runtime] : [] }, page, hash) {
  if (!replace) return false;
  const { runtime } = contentMarks(page, hash);
  return runtime === null ? 'missing' : ours.length && !ours.includes(runtime) ? 'changed' : false;
}

// What the push of the staged page does to its compiled output, as the SDK decides it: `kept`, or the hash of what it compiled. Nothing is written, and the push does not read the tables' columns again.
// A page that cannot be prepared is not sent - the push would prepare it again, and what it then sent would be on no record: `refused(error)` makes the stop.
async function outputToSend(sdk, pageId, hash, refused) {
  const { payload } = await sdk.preparePush('genPage', pageId).catch((error) => { throw refused(error); });
  const { content } = payload.files.find((file) => file.name.includes('page.compiled'));
  return content.status === 'retain' ? { kept: true } : { runtime: hash(decodeBase64(content.data)) };
}

// The compiled output an update sent, asked of the SDK once the send ended without an answer: nothing has read the page since, so the SDK still holds what it sent. `runtimeSent`, for the upload to put on
// record with the write; nothing when it cannot be told, and the page is then not known by that write.
async function outputSent(sdk, pageId, baseline, hash) {
  try {
    const { kept, runtime } = await outputToSend(sdk, pageId, hash, (error) => error);
    return { runtimeSent: kept ? contentMarks(baseline, hash).runtime : runtime };
  } catch { return {}; }
}

// Right before such a run sends its staged edits: an update whose publish is owed is held to what it writes, and `onSend` is told the marks of the page as this write leaves it:
// what it changes over the state it found, and a field that was someone else's as theirs - also one the command names and the page held already.
async function beforeSend(sdk, held, page, pageId, hash, edits, refused) {
  const { kept, runtime } = await outputToSend(sdk, pageId, hash, refused);
  const writes = [...edits.map(({ key }) => key), ...(kept ? [] : ['runtime'])]; // `kept`: the SDK keeps the page's compiled output
  const known = ownStates(held, page, hash);
  if (held.owed && !held.replace) {
    changedUnderEdits(held, page, pageId, known, writes);
    if (held.known) heldToKnown(held.known, edits, page, pageId, hash, { sent: held.sent, turnOpen: held.turnOpen });
  }
  const { state } = nearestState(known, writes);
  const theirs = keysDiffering(state, known.now).filter((key) => !writes.includes(key));
  if (held.onSend) held.onSend(Object.fromEntries(Object.keys(state).map((key) => [key, theirs.includes(key) ? SOMEONE_ELSES : !writes.includes(key) ? state[key] : key === 'runtime' ? runtime : held.given[key]])));
}

// The same for an update that has something to write, over what it writes. The copy compared is the very one it writes from; the upload compared an earlier read.
function changedUnderEdits(held, page, pageId, known, writes) {
  const nearest = nearestState(known, writes);
  const { conflicts } = nearest;
  if (!conflicts.length) return;
  // Leaving the conflicting fields out of the command is a way on only when each is one it writes and can leave out, something else is left to write - with nothing left, the
  // next run is held to every field and stops again - and that run would go on.
  const left = writes.filter((key) => !conflicts.includes(key));
  const leaves = conflicts.every((key) => writes.includes(key) && key !== 'source' && key !== 'runtime') && left.some((key) => key !== 'runtime');
  throw changed(held, page, pageId, nearest, known, { edits: true, leaveOut: leaves && !nearestState(known, left).conflicts.length ? conflicts : [] });
}

// The upload compared the page's source with its base marker and left the page to the update, which reads it again: a source that is not the one compared (the marker's `deployedSha256`), and that this
// update would write over, was saved in between. `page` is that page; the upload makes the stop it makes over a source that was changed before it looked. From this read on the SDK's version check holds.
function heldToCompared({ deployedSha256 }, edits, page, pageId, hash) {
  const mark = (source) => hash(normalizePageText(source));
  const given = edits.find(({ key }) => key === 'source');
  if (!given || [deployedSha256, mark(given.value)].includes(mark(page.source))) return;
  throw genpageError(`the source of page ${pageId} was changed while this upload ran. Nothing was changed.`, { code: 'deployed-changed', outcome: 'nothing', pageId, sourceSaved: page });
}

// The settings an update would write (`edits`) are held to what this maker knows of them (the base marker's `settings`): one that is not as they last gave or downloaded it was changed since.
// A write of theirs without an answer is a second thing they know, for a page that holds that write's source. Only what is written is compared, and only what is known.
function heldToKnown({ settings = {}, settingsSent = [] }, edits, page, pageId, hash, more) {
  const source = hash(normalizePageText(page.source));
  const now = settingsMarks(page, SETTINGS, hash);
  const writes = edits.map(({ key }) => key);
  const conflicts = [settings, ...settingsSent.filter((write) => write.source === source).map((write) => write.settings)]
    .map((state) => writes.filter((key) => key in state && state[key] !== now[key])).reduce((best, next) => (next.length < best.length ? next : best));
  if (!conflicts.length) return;
  throw genpageError(`page ${pageId} was changed since this file was last uploaded or its page downloaded: its ${namesOf(conflicts).join(' and the ')} ${conflicts.length === 1 && ['name', 'model'].includes(conflicts[0]) ? 'is' : 'are'} not what was given or downloaded then. Nothing was changed.`,
    { code: 'deployed-changed', outcome: 'nothing', pageId, differing: namesOf(conflicts), conflicts, edits: true, leaveOut: writes.length > conflicts.length ? conflicts : [], readsTables: Array.isArray(page.dataSources) && page.dataSources.length > 0, ...more });
}

// The upload words the way on from what the error carries (features/pages/page-upload-ways.js changedPageWays).
// `putBack`: with these fields put back to what this command gives, the same command goes on; `first`: put back to what the earlier run sent, it does - which no value does for a field that run left as someone else's.
function changed({ sent, given = {}, turnOpen, applied }, page, pageId, { state, conflicts }, { states, now }, more) {
  const vouched = state.source !== SOMEONE_ELSES;
  const differing = vouched ? namesOf(conflicts) : [];
  const then = { ...now, ...Object.fromEntries(conflicts.map((key) => [key, given[key]])) };
  const writes = Object.keys(given).filter((key) => given[key] !== then[key]);
  const putBack = conflicts.every((key) => key in given) && !nearestState({ states, now: then }, writes.length ? [...writes, 'runtime'] : undefined).conflicts.length;
  return genpageError(`page ${pageId} ${vouched ? `was changed since the run that wrote it: it does not hold the ${differing.join(', ')} that run sent` : 'may have been changed: the base marker holds a record of a write to it that cannot be read'}. Nothing was changed.`,
    { code: 'deployed-changed', outcome: 'nothing', pageId, sent, differing, conflicts: vouched ? conflicts : [], applied, readsTables: Array.isArray(page.dataSources) && page.dataSources.length > 0, turnOpen: turnOpen === true, putBack, first: vouched && state === states[0] && conflicts.every((key) => state[key] !== SOMEONE_ELSES), ...more });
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

module.exports = { turnOnRecord, contentMarks, heldToCompared, heldToKnown, heldBy, changedSinceSent, changedAndNotLive, remakes, outputSent, beforeSend, cannotTell, publishedCopy, publishedAlready, appShows, placementPublishFailure, removalPublishFailure };
