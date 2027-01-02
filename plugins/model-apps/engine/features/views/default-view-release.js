'use strict';
// How a held default view is let go (default-view-holds.js says what a hold is). A save of it was sent, and its answer was lost or the workspace did not
// record it. So what that save carried is kept with the hold, and the next build reads the view before its first phase:
//   - the saved row is exactly what was sent, in every column of it: the save arrived. The server's copy is taken and the hold goes;
//   - the view is gone (the service's own "does not exist"): there is nothing left to hold;
//   - anything else - another row, or a hold that does not say what was sent (an earlier version made it): the build stops before it writes, shows both,
//     and asks for an approval that is good for exactly the row it showed. Given, the server's copy is taken and the hold goes;
//   - a read that fails, or a row that lacks one of the columns: still held, and the build stops.
// What was decided is good for the version of the row it was decided on: a server's copy of another version releases nothing. And the save of the same build that
// follows is held to that copy (save-conflict.js hold), for the SDK's own call for the default views reads them once more.
// A hold of a table the spec does not have (another app's of this folder, or one taken out of the spec) is settled by the same build: a held table left every build of
// the folder unfinished at its end, and a teardown waits for all of them. Nothing of this runs without a hold.
const { familiesOf } = require('../../support/sdk-families.js');
const { savedRow, isSame, isAsSent } = require('../../transport/saved-row.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');

const COLUMNS = ['name', 'description', 'fetchxml', 'layoutxml', 'returnedtypecode'];
const plain = (value) => (value === undefined || value === '' ? null : value);
// <grid name="resultset" ...><row name="result" id="contoso_loanid"><cell name="contoso_name" width="300" />...: each column with its width, in order.
const shownColumns = (layout) => [...String(layout).matchAll(/<cell\b([^>]*)>/g)].map(([, cell]) => ['name', 'width'].map((member) => (new RegExp(`\\b${member}="([^"]*)"`).exec(cell) || [])[1]).filter(Boolean).join(' ')).join(', ') || 'none';
// What is said of one side: its columns, and every other value that differs, whole - an approval is asked for what is printed.
const said = (row, other) => [`columns ${shownColumns(row.layoutxml)}`, ...Object.keys(row).filter((name) => name !== 'layoutxml' && name in other && !isSame(name, row[name], other[name])).map((name) => `${name} ${JSON.stringify(plain(row[name]))}`),
  ...(shownColumns(row.layoutxml) === shownColumns(other.layoutxml) && !isSame('layoutxml', row.layoutxml, other.layoutxml) ? [`layoutxml ${JSON.stringify(row.layoutxml)}`] : [])].join('; ');

const heldHalt = (message) => new BuildHalt(message, { phase: 'views', code: 'default-view-held', recoverable: true, retry: RETRY.NEVER });
const unreadable = ({ logical, id, why }) => heldHalt(`Run the same command again: the default view ${id} of ${logical} could not be read (${why}). An earlier build sent a save of it and never learned whether it arrived, so the build waits for that read. Nothing was written.`);
function differs(views, flags) {
  const keys = views.map((one) => `--authorize "overwrite:${one.approval}"`).join(' ');
  const list = views.map(({ logical, row, sent }) => `\n  - "${row.name}" of ${logical}${sent ? `\n      sent: ${said(sent, row)}` : ': an earlier version of the plugin made that save, so it is not known what it sent'}\n      there now: ${said(row, sent || {})}`).join('');
  const many = views.length > 1;
  return heldHalt(`Run the same command with ${flags}${keys} to go on from the default view${many ? 's' : ''} as ${many ? 'they stand' : 'it stands'} now; this build then only adds what is new in the spec, and publishes the table, so what is there goes live. An earlier build sent a save of ${many ? 'them' : 'it'} and got no answer, and what is there is not what was sent: someone changed it since, or the save never arrived. Nothing was written.${list}`);
}

/**
 * Lets go of the folder's held default views, or stops the build.
 * @param {object} sdk the build's SDK client for artifacts
 * @param {{ logical: string, id: string, sent: object | null }[]} views the held ones
 * @param {{ environment: string, approved?: Set<string>, sha256Hex: Function, flags?: string, conflicts: object, release: (logical: string, id: string) => void }} run
 *   `conflicts`: engine/build/writer/run-save-conflicts.js, which puts an edited copy aside; `saves(logical, id)`: whether this build saves that view's columns; `release`: takes one view's hold out of the workspace
 */
async function releaseHeldViews(sdk, views, { environment, approved = new Set(), sha256Hex, flags = '', conflicts, saves = () => false, release, owe = () => {} }) {
  const [settled, other] = [[], []];
  for (const one of views) {
    const found = await savedRow(sdk, 'savedqueries', one.id, one.sent ? Object.keys(one.sent) : COLUMNS);
    if (found.why) throw unreadable({ ...one, why: found.why });
    if (found.gone || isAsSent(found.row, one.sent)) { settled.push({ ...one, ...found }); continue; }
    const view = { ...one, version: found.version, row: { name: one.id, layoutxml: '', ...found.row } };
    view.approval = `held-view:${one.logical}/${one.id}@${sha256Hex(JSON.stringify([environment, one.logical, one.id, ...[one.sent, found.row].map((row) => COLUMNS.map((name) => (row && name in row ? row[name] : null)))])).slice(0, 12)}`;
    (approved.has(view.approval) ? settled : other).push(view);
  }
  for (const { logical, id, gone, version, approval, sent, row } of settled) {
    const names = (one) => [...String((one && one.layoutxml) || '').matchAll(/<cell\b[^>]*?\bname="([^"]*)"/g)].map(([, name]) => name.toLowerCase());
    const lacking = names(sent).filter((name) => !names(row).includes(name));
    if (!gone) await takeServerCopy(sdk, { logical, id, version, saves, unsaved: lacking, owe }, conflicts, approval ? 'you approved going on from the view as it is now. This is not in it and was dropped' : undefined);
    release(logical, id);
  }
  if (other.length) throw differs(other, flags);
}

// The copy still holds the edit that was sent. It goes the way of a copy a refused save left: written down, moved away, and the server's taken; what the server does
// not have of it is said before the record goes.
async function takeServerCopy(sdk, { logical, id, version, saves, unsaved, owe }, conflicts, words) {
  // The build that stopped there may never have come to the table's other default view: what it had put into this copy is meant for both.
  const meant = (((await familiesOf(sdk).session.getArtifact('view', id).catch(() => null)) || {}).columns || []).map((column) => String(column.name).toLowerCase());
  if (meant.length) owe(logical, meant, { isNew: false });
  try { await familiesOf(sdk).session.fetchArtifact('view', id); } catch (error) { if (!(await conflicts.takeView(error, logical))) throw error; }
  await conflicts.takeViewCopy(id, logical);
  // The SDK reads a copy's version first and its content after that, so a save in between leaves new content under the old version. Only a saved row that still has the
  // version it was judged at says that the copy is what was judged. And the copy has to be the one of now: its version is the published row's, so that is the one it is held to.
  const after = await savedRow(sdk, 'savedqueries', id, []);
  const live = after.version === version ? await savedRow(sdk, 'savedqueries', id, [], { published: true }) : after;
  if (after.why || live.why) throw unreadable({ logical, id, why: after.why || live.why });
  if (after.version !== version || conflicts.viewVersion(id) !== live.version) throw heldHalt(`Run the same command again: someone saved the default view ${id} of ${logical} at the very moment this build read it. Nothing was written.`);
  const guard = conflicts.defaultView(id, logical);
  await guard.check();
  // A column the build is about to add again is not dropped.
  const comes = saves(logical, id) ? [...unsaved, ...meant] : [];
  guard.settled(words, (line) => !comes.some((name) => line.startsWith(`the column ${name}: in the view`)));
  if (saves(logical, id)) await conflicts.holdView(id, logical, unsaved, version);
}

module.exports = { releaseHeldViews };