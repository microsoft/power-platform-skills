'use strict';
// A SAVE THE SERVICE REFUSED BECAUSE THE ROW HAD MOVED (HTTP 412), and what the next run does with it.
//
// The SDK keeps the edited copy after such a refusal and never replaces it once the server has moved, so the same command stopped at that copy
// for ever. Clearing the copy alone would be worse: the next run would write the spec over a change somebody has just made, without a word. So the
// conflict is written down - what the build had read (`base`) and the copy it could not save (`local`) - and only then is the server's copy taken.
// The next run makes its edits on that copy and, before it saves, asks lostChanges (save-conflict-facts.js) whether its save would lose anything:
// a change made on the server since the base, or a part of the unsaved edit. Nothing lost: it saves, on the version it has just read. Anything
// lost: it stops, shows both values, and asks for an approval that is good for exactly these changes, this artifact and this version of it.
//
// WHO made the unsaved edit is never decided, so a copy an older version left behind is taken in the same way (`takeCopy`).
//
// Nothing here runs without a conflict: a build that meets none asks once whether the folder of these records exists (host/save-conflicts.js).
//
// One record is one file, made exclusively and never changed: <workspace>/save-conflicts/<type>.<id>.<random>.json
//   { "version": 1, "environment": "https://contoso.crm.dynamics.com", "type": "app", "id": "<guid>", "about": { "name": "Loan Desk", "table": null },
//     "baseVersion": { "etag": "W/\"5357\"", ... }, "parser": 9, "language": 1033, "base": { ... }, "local": { ... } }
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
 *   accepted one and is gone, else { kept } with the file it is kept in, or null when it stands in its place again; displaced(type) -> [{ name, id, text }]
 *   of such files; fileOf(name) -> the file as a message names it
 * @param {{ environment: string, approved?: Set<string>, sha256Hex: (text: string) => string, clearFolder: string, warn?: Function, flags?: string }} context
 *   `flags`: what else the run that meets a stop was given and needs again, as it is typed ('--allow-destructive ')
 */
function createSaveConflicts(store, { environment, approved = new Set(), sha256Hex, clearFolder, warn, flags = '' }) {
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

  /**
   * Writes down what the workspace copy of the artifact holds that the server does not, and takes the server's copy. Answers false when the copy
   * holds no such edit, or is a create that was never confirmed (then it has no base): the caller goes on as it did.
   */
  async function takeCopy(sdk, type, id, about) {
    const diff = await familiesOf(sdk).session.diffArtifact(type, id);
    if (!diff || !Array.isArray(diff.changes) || !diff.changes.length || diff.changes.some((change) => change.pointer === '')) return false;
    const local = await familiesOf(sdk).session.getArtifact(type, id);
    const base = baseOf(local, diff.changes);
    const header = store.header(type, id);
    if (!header) return false;
    const record = { version: VERSION, environment, type, id, about, baseVersion: header.version, parser: header.parser, language: header.language, base, local };
    // A run that was stopped between the record and the move left the same record behind.
    const same = recordsOf(type, id).some((one) => canonical([one.base, one.local]) === canonical([base, local]));
    if (!same) {
      const name = store.add(type, id, JSON.stringify(record, null, 1));
      const kept = store.list(type, id).find((one) => one.name === name);
      if (!kept || canonical(JSON.parse(kept.text)) !== canonical(record)) throw new Error(`${store.fileOf(name)} did not read back as it was written`);
    }
    // Two apps in one folder can share a view, and their builds do not wait for each other. So the copy is not overwritten: exactly the copy that was
    // written down is moved away, and one that another build has changed since stays.
    const other = store.moveAway(type, id, (text) => canonical(JSON.parse(text)) === canonical(local));
    if (other) throw new Error(`another build in this folder changed the same copy at the same moment${other.kept ? `; the copy it had is kept in ${store.fileOf(other.kept)}` : ''}`);
    await familiesOf(sdk).session.fetchArtifact(type, id);
    return true;
  }

  /**
   * Stops a run that is about to use an artifact (`uses(id, copy)`) whose copy was moved away and is not back in its place, and names the file. One that is
   * written down is done with: the run that moved it was interrupted. The copies of other artifacts are another build's matter.
   */
  function refuseDisplaced(type, uses) {
    const left = [];
    for (const { name, id, text } of read(() => store.displaced(type))) {
      let copy = null;
      try { copy = JSON.parse(text); } catch { /* somebody's all the same */ }
      if (!uses(id, copy)) continue;
      if (copy && recordsOf(type, id).some((one) => canonical(one.local) === canonical(copy))) store.remove(name); else left.push(name);
    }
    if (left.length) throw unusable(left, 'another copy of the same may stand in its place by now');
  }
  const sameId = (id) => (other) => String(other).toLowerCase() === String(id).toLowerCase();

  /**
   * What saving the workspace copy now would lose: { lost, dropped, approval, names }, or null when no conflict is waiting for the artifact. A save that
   * changes nothing in the environment touches nobody's work there, so what it lacks of the unsaved edit is no loss to stop at: it is `dropped`, and said.
   */
  async function judge(sdk, type, id, key) {
    const records = recordsOf(type, id);
    if (!records.length) return null;
    const wanted = await familiesOf(sdk).session.getArtifact(type, id);
    const { changes } = await familiesOf(sdk).session.diffArtifact(type, id);
    const server = baseOf(wanted, changes);
    const header = store.header(type, id) || {};
    const lost = [];
    for (const { name, base, local, parser, language } of records) {
      if (parser !== header.parser || language !== header.language) throw unusable(name, 'it was made by another version of the plugin or in another language, so the two cannot be compared');
      for (const one of lostChanges(type, { base, local, server, wanted })) if (!lost.some((other) => canonical(other.full) === canonical(one.full) && other.side === one.side)) lost.push(one);
    }
    // Of the complete values, never of the words: two long texts can read alike.
    const seal = sha256Hex(canonical([environment, type, String(id).toLowerCase(), header.version, lost.map((one) => [one.side, one.full])])).slice(0, 12);
    return { ...(sameState(type, server, wanted) ? { lost: [], dropped: lost } : { lost, dropped: [] }), approval: `${key}@${seal}`, names: records.map((record) => record.name) };
  }

  function lossHalt(label, { lost, approval }) {
    const line = ({ side, what, was, theirs, wanted }) => `${what}: ${side === 'server' ? `changed there from ${was} to ${theirs}` : `${theirs} in the edit that was not saved (before: ${was})`}, this build would save ${wanted}`;
    return new BuildHalt(`To keep what is listed here, put it into the spec and run the same command again; to save the spec as it is, run it with ${flags}--authorize "overwrite:${approval}". ${label} was not saved: an earlier save met a change made by someone else or by another build, and this one would undo a part of it, or of what could not be saved then.${lost.map((one) => `\n  - ${line(one)}`).join('')}`,
      { phase: 'push', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });
  }

  /**
   * The guard of one artifact's saves in this run. `key` names it in an approval (`app:<unique name>`), `label` in a message.
   *   check()        right before a save: throws the stop when the save would lose something nobody approved
   *   settled()      after a save that was made: the records it was checked against are done with, and what was dropped of them is said
   *   gone()         the artifact was deleted: there is nothing left to protect or to save
   *   refused(error) after a save the service refused: writes the conflict down, takes the server's copy, and answers the stop
   */
  function guard(sdk, type, id, { key, label, about }) {
    let [checked, dropped] = [[], []];
    return Object.freeze({
      async check() {
        refuseDisplaced(type, sameId(id));
        const verdict = await judge(sdk, type, id, key);
        [checked, dropped] = verdict ? [verdict.names, verdict.dropped] : [[], []];
        if (verdict && verdict.lost.length && !approved.has(verdict.approval)) throw lossHalt(label, verdict);
      },
      settled() {
        // Said first: should this run end in between, the next one says it again. What cannot be said keeps its record.
        if (dropped.length) try { warn(`${label}: an earlier edit of it could not be saved, and the spec no longer has all of it. The environment holds exactly what this build saves, so the rest of that edit was dropped:${dropped.map(({ what, theirs }) => `\n  - ${what}: ${theirs}`).join('')}`); } catch { return; }
        for (const name of checked.splice(0)) store.remove(name);
        dropped = [];
      },
      gone() { for (const { name } of store.list(type, id)) store.remove(name); },
      async refused(error, written = '') {
        const why = String((error && error.message) || 'version conflict (412)');
        const halt = (message) => new BuildHalt(`${message} (${why})`, { phase: 'push', code: 'version-conflict', recoverable: true, cause: error, retry: RETRY.NEVER });
        try {
          await takeCopy(sdk, type, id, about);
        } catch (failure) {
          return halt(`Run the same command again. ${label} was not saved, because it was changed by someone else or by another build between this build's read and its save${written}, and the edit could not be put aside (${failure.message}). If the next run stops at the local copy, ${clearFolder}.`);
        }
        return halt(`Run the same command again: it reads the other change, and stops before it saves if it would undo any of it. ${label} was not saved, because it was changed by someone else or by another build between this build's read and its save${written}.`);
      },
    });
  }

  return Object.freeze({ guard, takeCopy, refuseDisplaced, waiting: (type) => [...new Map(read(() => store.list(type)).map((one) => [String(one.id).toLowerCase(), one])).values()].map(({ id, text }) => { try { return { id, about: JSON.parse(text).about || {} }; } catch { return { id, about: {} }; } }) });
}

module.exports = { createSaveConflicts, folderUnreadable };
