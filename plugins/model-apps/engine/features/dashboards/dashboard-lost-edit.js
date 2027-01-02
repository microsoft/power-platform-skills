'use strict';
// A declared dashboard whose EDIT was sent and never answered. Its attempt in the binding store holds what was sent (`expected`), and an edit is never sent again
// under it. The next run reads the dashboard: holds it exactly that, the attempt is committed (dashboard-reconcile.js proveDashboard). Two things stood in the way for ever:
//   - the workspace still has the copy with the sent edit. It is replaced without a question only where the WHOLE copy is what the environment holds (`covers`): then nothing
//     in it is lost. The store says of what was sent only the managed tiles and a digest of some of the rest, so nothing less tells a copy somebody edited since from the
//     one that was sent; and the SDK reads a saved tile back with values the copy did not have, so after an edit that added one the two are never the same;
//   - a dashboard that holds something else, or never got the edit, can not be proved, in any run.
// In both the stop lists where the copy and the dashboard differ, and names an approval that is good for exactly this attempt, the row that is there and this copy
// (`worded`). Given (`approved`), the copy may be replaced; and where the row is not what was sent, the store stops tracking the attempt and the run plans anew from that
// row, with every check an ordinary change meets (a tile changed outside the spec, a tile already there).
// A create that was never answered has its own way (dashboard-recovery-workspace.js). `deps` are functions of dashboard-reconcile.js.
const { attemptProvenUnsent } = require('../../managed/binding-facts.js');
const { readSystemFormPublication, systemFormRootLayerSha256 } = require('../../managed/systemform-published.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { causeChain } = require('../../transport/retry-policy.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { hasUnsyncedEdits } = require('../../support/unsynced-edits.js');
const { differences, labelText, withoutRepeatedLabels } = require('../../support/form-differences.js');
const { canonicalJson } = require('../../contract/canonical.js');
const { textSha256 } = require('./text-digest.js');

const KIND = 'dashboard';
// What the proof of a recovered edit stops with where the row it read is not the one that was sent, and the check of the copy before it.
const NOT_AS_SENT = new Set(['create-completion-required', 'dashboard-stored-mismatch']);
const EDITED_COPY = 'workspace-copy-unsent-edits';
const NAMED = /^dashboard-held:(.+)@[0-9a-f]{12}$/;
const bare = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
const say = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));

/** The edit of this dashboard that was sent and never settled, or null (nothing pending, a create, or a store that cannot be read: the settle says so itself). */
function lostEditOf(s, deps) {
  let read;
  try { read = s.store.readGroup(KIND, s.key); } catch { return null; }
  const { pending, effects } = read || {};
  if (!pending || !pending.root || !pending.expected || !pending.expected.baseObservation) return null;
  const { expected, token } = pending;
  const unsent = attemptProvenUnsent(pending, effects);
  const rootId = bare(expected.rootId);
  let taken = null; // the digest of the copy an approval was given for

  // The copy of the maker's workspace where it holds an edit, else null.
  const editedCopy = async (sdk) => ((await hasUnsyncedEdits(sdk, KIND, rootId)) ? JSON.parse(JSON.stringify(await familiesOf(sdk).session.getArtifact(KIND, rootId))) : null);
  const digestOf = (copy) => (copy ? textSha256(canonicalJson(copy)) : null);
  // The saved row now, as the SDK reads it, the copy, and the approval that is good for both and this attempt.
  const there = async () => {
    const { saved } = await readSystemFormPublication(requestClientOf(s.sdk), rootId, { rootFields: true });
    const copy = await editedCopy(deps.sourceSdkOf(s));
    const seal = [s.ctx.environmentFingerprint, s.ctx.appUniqueName, s.key, token, systemFormRootLayerSha256(saved), digestOf(copy)];
    return { saved, row: deps.savedSnapshot(s.languageCode, saved, s.key, s.env), copy, approval: `dashboard-held:${s.key}@${textSha256(JSON.stringify(seal)).slice(0, 12)}` };
  };
  // As proveDashboard asks it: the managed tiles and everything else the store keeps a digest of.
  const isSent = (row) => {
    const projected = deps.projectDashboard(row, { managed: expected.children.map(({ key, id }) => ({ key, id })), languageCode: s.languageCode });
    return !projected.invalid.length && !projected.missing.length && projected.semanticSha256 === expected.sentProjectionSha256 && deps.preservationMatches(projected, expected.preservationSha256);
  };

  // A tile's record is named 'board/mine': the dashboard's key and the tile's own.
  const keyOf = new Map(expected.children.map(({ key, id }) => [bare(id), key.startsWith(`${s.key}/`) ? key.slice(s.key.length + 1) : key]));
  const tileName = (one) => say(keyOf.get(bare(one.id)) || one.name || one.label || one.title || one.type);
  // With the tiles of the spec by the key they have there, and each language's caption as a line of its own. The name a tile has is kept beside the key: an edit that was never sent
  // changed that one alone in the copy, for the captions are written from it as it is sent.
  const named = (state) => ({ ...state, components: (state.components || []).map((one) => ({ ...one, name: JSON.parse(tileName(one)), caption: one.name })) });
  // On one line: the stop of a declared item is printed as one. An id with and without its braces is one.
  const places = (copy, row) => withoutRepeatedLabels(differences(named(copy), named(row), 'the dashboard'), 'caption').filter(({ kind, from, to }) => kind !== 'value' || bare(from) !== bare(to)).map(({ what, kind, from, to }) => `${what}${labelText({ kind, from, to }) === undefined ? '' : ` ${say(labelText({ kind, from, to }))}`}: ${{ value: `${say(from)} in the copy, ${say(to)} there`, added: 'only there', removed: 'only in the copy', order: 'in another order' }[kind]}`).join('; ');

  return Object.freeze({
    /** Whether the edited copy of `id` in the maker's workspace may be replaced: the environment holds all of it, or the maker approved exactly this. */
    async covers(sdk, id) {
      if (id !== rootId) return false;
      try {
        const now = await there();
        return digestOf(now.copy) === taken || (!!now.copy && canonicalJson({ ...now.copy, id: rootId }) === canonicalJson({ ...JSON.parse(JSON.stringify(now.row)), id: rootId }));
      } catch { return false; }
    },
    /** Takes the approval of a maker, when it is of exactly what is there. */
    async approved(halt, label) {
      if (unsent || ![...(s.approvals.overwrite || [])].some((key) => (NAMED.exec(key) || [])[1] === s.key)) return;
      let now;
      try { now = await there(); } catch { return; } // not read, not approved: the proof reads it again, and says what failed
      if (!s.approvals.overwrite.has(now.approval)) return;
      taken = digestOf(now.copy);
      if (isSent(now.row)) return; // the proof commits it
      try { s.store.abandonAttempt({ token, family: KIND, key: s.key }); } catch (error) { throw halt('dashboards', label, error.code || 'managed-not-settled', { cause: error }); }
    },
    /** The stop of a run that could not prove the attempt, with what a maker can do; any other failure as it is. */
    async worded(error, halt, label) {
      // The innermost coded one is the proof's own; another `category` is a refusal of another kind (a store that lost its declaration).
      const cause = causeChain(error).filter((one) => one && typeof one.code === 'string').pop();
      const ofCopy = !!cause && cause.category === EDITED_COPY && bare(cause.id) === rootId;
      if (unsent || !cause || !NOT_AS_SENT.has(cause.code) || (cause.category && !ofCopy)) return error;
      let now;
      try { now = await there(); } catch { return error; }
      const tiles = (pending.declaration && pending.declaration.tiles) || [];
      const untouched = systemFormRootLayerSha256(now.saved) === expected.baseObservation.savedSha256;
      const how = isSent(now.row) ? 'the dashboard holds what was sent, as far as that was written down. But it is not certain that the copy in the workspace is just that edit, and this build replaces the copy'
        : untouched ? 'the dashboard is as it was before, so the edit has not arrived' : 'what is there is not what was sent: someone changed it since, or only a part of it is there';
      const then = isSent(now.row) ? 'this build then publishes it' : 'this build then makes the changes of the spec there, and asks before it replaces a tile somebody changed';
      const different = now.copy ? places(now.copy, now.row) : '';
      const words = `Run the same command with --authorize "overwrite:${now.approval}" to go on from the dashboard as it stands now; ${then}. `
        + `An earlier build sent an edit of it and could not confirm it, and ${how}. Nothing was written. `
        + `Sent: the tiles ${tiles.map((tile) => say(tile.key)).join(', ')}${pending.declaration && typeof pending.declaration.description === 'string' ? `, the description ${say(pending.declaration.description)}` : ''}. `
        + `There now: the tiles ${(now.row.components || []).map(tileName).join(', ') || 'none'}, the description ${say(now.row.description || '')}. `
        + (!now.copy ? `The check: ${cause.message}.` : different ? `The copy in the workspace and the dashboard differ here (a new tile always does, for the service fills in values of its own): ${different}.` : 'No difference was found between the copy in the workspace and the dashboard.');
      return halt('dashboards', label, cause.code, { cause: Object.assign(new Error(words), { code: cause.code, cause, ...(ofCopy ? { category: EDITED_COPY, id: rootId } : {}) }) });
    },
  });
}

module.exports = { lostEditOf };
