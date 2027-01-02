'use strict';
// A SAVE THE SERVICE REFUSED BECAUSE THE ROW HAD MOVED (HTTP 412), and what the next run does with it.
//
// The SDK keeps the edited copy after such a refusal and never replaces it once the server has moved, so the same command stopped at that copy
// for ever. Clearing the copy alone would be worse: the next run would write the spec over a change somebody has just made, without a word. So the
// conflict is written down - what the build had read (`base`) and the copy it could not save (`local`) - and only then is the server's copy taken.
//
// The refused run only writes it down. The copy stays until the next run that uses the artifact takes it, for two apps in one folder can share a default
// view, and their builds do not wait for each other: one that looked for records just before this one was written still meets the edited copy when it
// reads the view, stops there, and then finds the record. Taken away at once, the copy would let it read, and save over the other change.
//
// The next run makes its edits on that copy and, before it saves, asks lostChanges (save-conflict-facts.js) whether its save would lose anything:
// a change made on the server since the base, or a part of the unsaved edit. Nothing lost: it saves, on the version it has just read. Anything
// lost: it stops, shows both values, and asks for an approval that is good for exactly these changes, this artifact and this version of it.
//
// WHO made the unsaved edit is never decided, so a copy an older version left behind is taken in the same way (`takeCopy`).
//
// A FORM is not judged by its parts: they cannot be told apart for certain. A build goes on without asking only where the whole form there is the one that
// had been read (nobody changed it), or the one that was sent (the save arrived, and only its answer was lost: `sent`). In every other case it asks once, and
// the approval is tied to all it was decided on. The parts are told apart for the words alone (save-conflict-form.js).
//
// Nothing here runs without a conflict: a build that meets none only asks the disk whether the folder of these records exists (host/save-conflicts.js).
//
// One record is one file, made exclusively and never changed: <workspace>/save-conflicts/<type>.<id>.<random>.json
//   { "version": 1, "environment": "https://contoso.crm.dynamics.com", "type": "app", "id": "<guid>", "about": { "name": "Loan Desk", "table": null },
//     "baseVersion": { "etag": "W/\"5357\"", ... }, "parser": 9, "language": 1033, "base": { ... }, "local": { ... } }
// of a form's save whose answer was lost also  "sent": { "formxml": "<form ...>", "name": "Loan", ... }, "over": ["<the files that save was checked against>"]
// A second conflict before the first is settled is a second file, and a save has to pass both. The files go once the artifact was saved after
// that check, and only the ones that were checked: another build of the folder may have added one since. Any other end of a build leaves them.
const { familiesOf } = require('../../support/sdk-families.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { lostChanges, sameState, baseOf, canonical } = require('./save-conflict-facts.js');

const VERSION = 1;

/** The stop of a folder that cannot be looked at: it may hold a record, so no save goes on without knowing. */
const folderUnreadable = (folder, error) => new BuildHalt(`Free the folder ${folder} and run the same command again: it may hold a change that could not be saved, and it cannot be read (${(error && error.message) || error}), so nothing was saved over it.`, { phase: 'push', code: 'save-conflict-unreadable', recoverable: true, cause: error, retry: RETRY.NEVER });

/**
 * @param {object} store scripts/host/save-conflicts.js: folder, list(type, id?) -> [{ name, type, id, text }], add(type, id, text) -> name, remove(name),
 *   header(type, id) -> { version, parser, language } of the workspace copy or null, moveAway(type, id, accept) -> null when the copy was the
 *   accepted one and is gone, else { kept } with the file it is kept in, or null when it stands in its place again; displaced(type, id?) -> [{ name, id, text }]
 *   of such files; fileOf(name) -> the file as a message names it
 * @param {{ environment: string, approved?: Set<string>, sha256Hex: (text: string) => string, warn?: Function, flags?: string }} context
 *   `flags`: what else the run that meets a stop was given and needs again, as it is typed ('--allow-destructive ')
 */
function createSaveConflicts(store, { environment, approved = new Set(), sha256Hex, warn, flags = '' }) {
  const read = (what) => { try { return what(); } catch (error) { throw folderUnreadable(store.folder, error); } };
  const unusable = (names, why) => new BuildHalt(`${[names].flat().map(store.fileOf).join(' and ')} holds a change that could not be saved, and ${why}. Put what you want of it into the spec, then delete that file and run the same command again.`, { phase: 'push', code: 'save-conflict-unreadable', recoverable: true, retry: RETRY.NEVER });

  function recordsOf(type, id) {
    return read(() => store.list(type, id)).map(({ name, text }) => {
      let record;
      try { record = JSON.parse(text); } catch { throw unusable(name, 'it cannot be read'); }
      const whole = record && record.version === VERSION && record.type === type && String(record.id).toLowerCase() === String(id).toLowerCase() && record.base && record.local;
      if (!whole) throw unusable(name, 'it is not a record this version of the plugin can read');
      if (record.environment !== environment) throw unusable(name, `it was made for ${record.environment}`);
      return { ...record, name };
    });
  }

  /** Writes down what the workspace copy of the artifact holds that the server does not. Answers that copy, or null when it holds no such edit, or is a create that was never confirmed (then it has no base).
   *  `unchanged(copy)`: of a save that was just refused, what it had read. A build that changes nothing saves a default view's columns as well; the copy holds no edit then, and the
   *  SDK has replaced it with the server's. What was changed there is written down all the same. */
  async function writeDown(sdk, type, id, about, unchanged = null, more = null) {
    const diff = await familiesOf(sdk).session.diffArtifact(type, id);
    if (!diff || !Array.isArray(diff.changes) || (!diff.changes.length && !unchanged) || diff.changes.some((change) => change.pointer === '')) return null;
    const copy = await familiesOf(sdk).session.getArtifact(type, id);
    const local = diff.changes.length ? copy : unchanged(copy);
    const base = baseOf(local, diff.changes);
    const header = store.header(type, id);
    if (!header) return null;
    const record = { version: VERSION, environment, type, id, about, baseVersion: header.version, parser: header.parser, language: header.language, base, local, ...more };
    // A run that was stopped between the record and the move left the same record behind.
    const same = recordsOf(type, id).some((one) => canonical([one.base, one.local, ...(more ? [one.sent] : [])]) === canonical([base, local, ...(more ? [more.sent] : [])]));
    if (!same) {
      const name = store.add(type, id, JSON.stringify(record, null, 1));
      const kept = store.list(type, id).find((one) => one.name === name);
      if (!kept || canonical(JSON.parse(kept.text)) !== canonical(record)) throw new Error(`${store.fileOf(name)} did not read back as it was written`);
    }
    return local;
  }

  /** Writes the unsaved edit of the copy down, and takes the server's copy. Answers false where there is none to write down: the caller goes on as it did. */
  async function takeCopy(sdk, type, id, about) {
    const local = await writeDown(sdk, type, id, about);
    if (!local) return false;
    // Two apps in one folder can share a view, and their builds do not wait for each other. So the copy is not overwritten: exactly the copy that was
    // written down is moved away, and one that another build has changed since stays.
    const other = store.moveAway(type, id, (text) => canonical(JSON.parse(text)) === canonical(local));
    if (other) throw new BuildHalt(`Run the same command again: another build in this folder changed the same copy at the same moment, so nothing was saved over it${other.kept ? `. The copy it had is kept in ${store.fileOf(other.kept)}` : ''}.`, { phase: 'push', code: 'version-conflict', recoverable: true, retry: RETRY.NEVER });
    await familiesOf(sdk).session.fetchArtifact(type, id);
    return true;
  }

  /**
   * Stops a run that is about to use an artifact (its `id`, or `uses(copy)` where no id is known yet) whose copy was moved away and is not back in its place, and names the file. One that is
   * written down is done with: the run that moved it was interrupted. The copies of other artifacts are another build's matter.
   */
  function refuseDisplaced(type, id, uses = () => true) {
    const left = [];
    for (const { name, id: one, text } of read(() => store.displaced(type, id))) {
      let copy = null;
      try { copy = JSON.parse(text); } catch { /* somebody's all the same */ }
      if (!uses(copy)) continue;
      if (copy && recordsOf(type, one).some((record) => canonical(record.local) === canonical(copy))) store.remove(name); else left.push(name);
    }
    if (left.length) throw unusable(left, 'another copy of the same may stand in its place by now');
  }

  /**
   * What saving the workspace copy now would lose: { lost, dropped, approval, names }, or null when no conflict is waiting for the artifact. A save that
   * changes nothing in the environment touches nobody's work there, so what it lacks of the unsaved edit is no loss to stop at: it is `dropped`, and said.
   */
  async function judge(sdk, type, id, key, definition, passed, addsOnly, goesLive) {
    const records = recordsOf(type, id).filter(({ name }) => !passed.has(name));
    if (!records.length && goesLive) return { lost: [], names: [], goesLive, approval: `${key}@${sha256Hex(canonical([environment, type, String(id).toLowerCase(), (store.header(type, id) || {}).version, goesLive])).slice(0, 12)}` };
    if (!records.length) return null;
    const wanted = await familiesOf(sdk).session.getArtifact(type, id);
    const { changes } = await familiesOf(sdk).session.diffArtifact(type, id);
    const server = baseOf(wanted, changes);
    const header = store.header(type, id) || {};
    for (const { name, parser, language } of records) if (parser !== header.parser || language !== header.language) throw unusable(name, 'it was made by another version of the plugin or in another language, so the two cannot be compared');
    const verdict = { wanted, server, names: records.map(({ name }) => name) };
    const seal = (...parts) => `${key}@${sha256Hex(canonical([environment, type, String(id).toLowerCase(), header.version, ...parts])).slice(0, 12)}`;
    const whole = [records.map(({ base, local }) => [base, local]), server, definition];
    if (type === 'form') {
      const { changedThere, leftOfEdit } = require('./save-conflict-form.js');
      const rest = (now) => once(records.flatMap(({ base, local }) => leftOfEdit(base, local, server, now)));
      if (await isExact(sdk, id, records, server, header)) return { ...verdict, lost: [], rest };
      const there = records.flatMap(({ base, local }) => changedThere(base, local, server, wanted));
      return { ...verdict, lost: once([...there.map(({ line: one }) => one), ...rest(wanted)]), others: there.some(({ own }) => !own), changes: there.some(({ kept }) => !kept), approval: seal(...whole) };
    }
    const lost = [];
    // A default view people have worked on is only added to now, so what a refused save of the whole set would have taken out (the platform's Created On) stays: no loss.
    const meantNoMore = (record, { side, full: [kind, , , , now] }) => addsOnly && record.refused && side !== 'server' && kind === 'in' && !now;
    for (const record of records) for (const one of lostChanges(type, { base: record.base, local: record.local, server, wanted })) if (!meantNoMore(record, one) && !lost.some((other) => canonical(other.full) === canonical(one.full) && other.side === one.side)) lost.push(one);
    // Of the complete values, never of the words: two long texts can read alike.
    const approval = definition === undefined ? seal(lost.map((one) => [one.side, one.full]), ...(goesLive ? [goesLive] : [])) : seal(...whole);
    return { ...verdict, ...(sameState(type, server, wanted) ? { lost: [], dropped: lost } : { lost }), ...(goesLive ? { goesLive } : {}), approval };
  }
  const once = (lines) => [...new Set(lines)];

  /** Whether the form there is, for every record, the one that had been read, the edited one, or one that was sent: then nobody else's change is in it. */
  async function isExact(sdk, id, records, server, header) {
    const there = canonical(server);
    // The edit itself is there where the SDK had nothing to fill in: a description, say. A build that was ended after such a save left no note of what it sent.
    const same = records.filter(({ base, local }) => [base, local].some((one) => canonical(one) === there)).map(({ name }) => name);
    if (same.length === records.length) return true;
    const sent = records.filter((one) => one.sent);
    if (!sent.length) return false;
    const { savedRow, isAsSent, versionOf } = require('../../transport/saved-row.js');
    const settled = new Set(same);
    for (const one of sent) {
      const found = await savedRow(sdk, 'systemforms', id, Object.keys(one.sent));
      // Another version than the copy's: somebody saved it since it was read, so the two are not one answer.
      if (!found.row || found.version !== versionOf(header.version.etag) || !isAsSent(found.row, one.sent)) continue;
      const edit = canonical([one.base, one.local]);
      for (const other of records) if ((one.over || []).includes(other.name) || canonical([other.base, other.local]) === edit) settled.add(other.name);
    }
    return records.every(({ name }) => settled.has(name));
  }

  /** Takes this run's own edit, which was not saved, out of the copy: left there, it would be one more the next run is held to. Best effort; what stays is written down then. */
  async function withdraw(sdk, type, id, wanted) {
    try { if (!store.moveAway(type, id, (text) => canonical(JSON.parse(text)) === canonical(wanted))) await familiesOf(sdk).session.fetchArtifact(type, id); } catch { /* see above */ }
  }

  // One line of the list. An entry that came or went is said as that, with the place where it is or was.
  function line({ side, what, was, theirs, wanted, full: [kind, , , before, now, next] }) {
    const where = side === 'server' ? 'there' : 'in the edit that was not saved';
    if (kind !== 'in') return `${what}: ${side === 'server' ? `changed there from ${was} to ${theirs}` : `${theirs} in the edit that was not saved (before: ${was})`}, this build would save ${wanted}`;
    if (!now) return `${what}: taken out ${where} (it was ${was}), this build would save it again, ${wanted}`;
    return `${what}: ${before ? `moved ${where} from ${was.replace(/^in /, '')} to ${theirs.replace(/^in /, '')}` : `added ${where}, ${theirs}`}, this build would ${next ? `save it ${wanted}` : before ? 'take it out' : 'leave it out'}`;
  }

  function lossHalt(label, { lost, approval, goesLive }, keep = 'To keep what is listed here, put it into the spec and run the same command again') {
    return new BuildHalt(`${keep}; to save the spec as it is, run it with ${flags}--authorize "overwrite:${approval}". ${label} was not saved: an earlier save met a change made by someone else or by another build, and this one would undo a part of it, or of what could not be saved then.${lost.map((one) => `\n  - ${line(one)}`).join('')}${goesLive ? `\nThe same approval also lets this go live, which somebody else, or another build, saved on it and did not publish:${goesLive.lines.map((one) => `\n  - ${one}`).join('')}` : ''}`,
      { phase: 'push', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });
  }
  const formHalt = (label, { lost, approval, others, changes }) => new BuildHalt(`To go on from the form as it is there now, run the same command with ${flags}--authorize "overwrite:${approval}": this build then saves the spec into it and PUBLISHES it${others ? `, with what someone else saved there and may not have published yet${changes ? ', but for what the list says it changes' : ''}` : '. No change of anybody else is seen there, but it is not known for certain what the earlier save sent'}. ${changes ? 'To keep something this build would change, put it into the spec first, run the same command again and approve what it shows then. ' : ''}${label} was not saved: an earlier save of it was refused or never answered, and the form there is not the one that save had read, nor for certain the one it sent.${lost.map((one) => `\n  - ${one}`).join('')}`,
    { phase: 'push', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });

  /**
   * The guard of one artifact's saves in this run. `key` names it in an approval (`app:<unique name>`), `label(name)` in a message, by the name its copy has;
   * `keep` says how to keep what a stop lists, where the spec has no place for it; `unchanged` as in writeDown; `definition`, of a view or a form of the spec: all
   * the spec says of it, which an approval is tied to as well (not what this run would save: the ids in it are drawn anew in every run).
   *   check()        right before a save: throws the stop when the save would lose something nobody approved. A form that passed once has passed for the run.
   *                  With `definition`, the run's own edit is taken out of the copy before the stop
   *   settled(words) after a save that was made: the records it was checked against are done with, and what was dropped of them is said, in `words`. Of a form a later
   *                  save of the run may still bring what this one lacks: then they wait for end()
   *   end()          after the last save of a form
   *   gone()         the artifact was deleted: there is nothing left to protect or to save
   *   refused(error) after a save the service refused: writes the conflict down and answers the stop
   *   unanswered(sent) after a save of a form whose answer was lost: writes down what was sent, by which the next run knows that it arrived
   */
  function guard(sdk, type, id, { key, label, about, keep, unchanged, definition, addsOnly }) {
    const passed = new Set();
    let [checked, dropped, rests, name] = [[], [], [], undefined];
    return Object.freeze({
      async check({ goesLive = null } = {}) {
        refuseDisplaced(type, id);
        const verdict = await judge(sdk, type, id, key, definition, passed, addsOnly, goesLive);
        if (type !== 'form') [checked, dropped, name] = [[], ((verdict && verdict.dropped) || []).map(({ what, theirs }) => `${what}: ${theirs}`), undefined];
        if (!verdict) return;
        [checked, name] = [[...checked, ...verdict.names], verdict.wanted ? verdict.wanted.name : goesLive && goesLive.name];
        if (verdict.rest && verdict.rest(verdict.wanted).length) rests.push(verdict.rest);
        if ((verdict.lost.length || verdict.goesLive) && !approved.has(verdict.approval)) {
          if (definition !== undefined) await withdraw(sdk, type, id, verdict.wanted);
          if (addsOnly && verdict.names.length) keepAdded(type, id, verdict);
          if (!verdict.lost.length) throw require('../views/default-view-additions.js').unpublishedHalt(label(name), verdict.goesLive, `${flags}--authorize "overwrite:${verdict.approval}"`);
          throw type === 'form' ? formHalt(label(name), verdict) : lossHalt(label(name), verdict, keep);
        }
        if (type === 'form') for (const one of verdict.names) passed.add(one);
      },
      settled(words = 'the spec no longer has all of it. The environment holds exactly what this build saves, so the rest of that edit was dropped', isSaid = () => true) {
        if (rests.length) return;
        dropped = dropped.filter(isSaid);
        // Said first: should this run end in between, the next one says it again. What cannot be said keeps its record.
        if (dropped.length) try { warn(`${label(name)}: an earlier edit of it could not be saved, and ${words}:${dropped.map((one) => `\n  - ${one}`).join('')}`); } catch { return; }
        for (const one of checked.splice(0)) store.remove(one);
        dropped = [];
      },
      async end() {
        if (!rests.length) return;
        const now = await familiesOf(sdk).session.getArtifact(type, id);
        [dropped, rests] = [once(rests.flatMap((rest) => rest(now))), []];
        this.settled();
      },
      async unanswered(sent) { await writeDown(sdk, type, id, about, null, { sent, over: [...passed] }).catch(() => null); },
      gone() { for (const { name } of store.list(type, id)) store.remove(name); },
      async refused(error, written = '') {
        // Where it cannot be written down, the copy that stays says the same: the next run takes it as it takes one an older version left.
        let own = true;
        const local = await writeDown(sdk, type, id, about, unchanged && ((copy) => { own = false; return unchanged(copy); }), { refused: true }).catch(() => null);
        // A copy with an edit in it also stops another build of the folder that is at the same artifact now. One without protects nothing, so nothing is promised.
        const next = own ? (type === 'form' ? 'it shows the other change, and asks before it saves or publishes the form' : addsOnly ? 'it shows the other change, and asks before it undoes any of it or puts it live' : 'it reads the other change, and stops before it saves if it would undo any of it') : 'it reads the view as it is then';
        const open = own ? '' : ' This build had no change of its own there, so another build in this folder that runs at the same time can still save its own columns over the other change.';
        return new BuildHalt(`Run the same command again: ${next}. ${label(local ? local.name : undefined)} was not saved, because it was changed by someone else or by another build between this build's read and its save${written} (HTTP 412).${open}`, { phase: 'push', code: 'version-conflict', recoverable: true, cause: error, retry: RETRY.NEVER });
      },
    });
  }

  /** The version of the workspace's copy, or undefined. */
  const versionOf = (type, id) => require('../../transport/saved-row.js').versionOf((((store.header(type, id) || {}).version) || {}).etag);
  /**
   * Writes the copy down, which the server just gave, as what the next save of it is held to: a change somebody makes before that save is met like any other (the
   * SDK's own call for the default views reads them once more). `unpublished`: what the server has of it may not be live yet. `unsaved`: the columns of the lost save it lacks. `judged`:
   * the version of the saved row, which is what was sent or what the maker has approved.
   */
  async function hold(sdk, type, id, about, unsaved = [], judged) {
    const copy = await familiesOf(sdk).session.getArtifact(type, id);
    const header = store.header(type, id);
    store.add(type, id, JSON.stringify({ version: VERSION, environment, type, id, about, baseVersion: header.version, parser: header.parser, language: header.language, base: copy, local: copy, unpublished: true, unsaved, judged }, null, 1));
  }
  const isJudged = (type, id, version) => recordsOf(type, id).some((one) => one.judged !== undefined && one.judged === version);
  const unpublished = (type, id) => recordsOf(type, id).some((one) => one.unpublished === true);

  /** Of these fields of a form, those that were not in it when the save that is waiting had read it, nor in what that save had: somebody put them in since. */
  function addedMeanwhile(id, fields) {
    let states;
    try { states = recordsOf('form', id).flatMap(({ base, local }) => [base, local]); } catch { return []; } // the build's own stop
    const { formFieldLogicals } = require('../forms/artifact-intent.js');
    const known = new Set(states.flatMap(formFieldLogicals));
    return states.length ? fields.filter((field) => !known.has(field)) : [];
  }

  /** The columns an earlier build meant to add to a view and that never were in it, by name: of a save the service refused, of one this build stopped before (keepAdded), and of a lost one the maker has judged (default-view-release.js). Not of a
   *  copy an older version left: nothing tells whether what that added had been taken out before. */
  const unsavedColumns = (id) => recordsOf('view', id).flatMap(({ base, local, refused, unsaved = [] }) => {
    const names = (view) => (view.columns || []).map((c) => String(c.name).toLowerCase());
    return [...unsaved, ...(refused ? names(local).filter((name) => !names(base).includes(name)) : [])];
  });

  // The columns a stopped save was to add to a view: the table has them by then, so the next build would take one that is missing in the view for one somebody took out.
  function keepAdded(type, id, { wanted, server, names }) {
    const there = new Set((server.columns || []).map((c) => String(c.name).toLowerCase()));
    const added = (wanted.columns || []).map((c) => String(c.name).toLowerCase()).filter((name) => !there.has(name));
    const { name, ...record } = recordsOf(type, id).find((one) => names.includes(one.name));
    const unsaved = [...new Set([...(record.unsaved || []), ...added])];
    if (unsaved.length === (record.unsaved || []).length) return;
    store.add(type, id, JSON.stringify({ ...record, unsaved }, null, 1)); // the new one first: a run ended in between leaves both, which say the same
    store.remove(name);
  }

  /** Whether a conflict waits for the artifact; `refused`: one whose save did not arrive, so that the server has moved for certain. */
  const waits = (type, id, refused = false) => (refused ? recordsOf(type, id).some((one) => !one.sent) : read(() => store.list(type, id)).length > 0);
  return Object.freeze({ guard, addedMeanwhile, takeCopy, refuseDisplaced, waits, versionOf, hold, isJudged, unpublished, unsavedColumns, waiting(type) {
    const aboutOf = (text) => { try { return JSON.parse(text).about || {}; } catch { return {}; } };
    const found = read(() => store.list(type)).map(({ id, text }) => ({ id, about: aboutOf(text) }));
    // One each. A default view that the spec also had once has a record with its name and one without: it is the table's.
    return [...new Map([...found.filter((one) => one.about.name), ...found.filter((one) => !one.about.name)].map((one) => [String(one.id).toLowerCase(), one])).values()];
  } });
}

module.exports = { createSaveConflicts, folderUnreadable };
