'use strict';
// A dashboard whose publish is still owed, and whose saved row somebody changed since it was proved. Its publish ships every caption that is saved, in every
// language, so what was changed must not pass for what the build proved; and a change that is published already leaves nothing to protect. Loaded by
// dashboard-reconcile.js only where a publish is owed; what it reads a dashboard with is handed in by it.
const { readSystemFormSaved, systemFormRootLayerSha256, dashboardLayerHashes, dashboardProofLanguage, dashboardInSeveralLanguages } = require('../../managed/systemform-published.js');
const DEFAULT_LCID = 1033;

/**
 * Whether what a group owes can be paid as it is before the dashboard is settled: its saved row is still the one that was proved. One that changed is left to
 * the settle, which goes on when the change is published and stops when it is not (refuseChangedWhileOwed).
 */
async function savedAsLastProved(client, group) {
  return systemFormRootLayerSha256(await readSystemFormSaved(client, group.root.id, { rootFields: true })) === group.proof.savedSha256;
}

function createOwedRules({ projectDashboard, preservationMatches, committedProjectionInput, savedSnapshot, stop, provedIn }) {
  // Whether the saved row of a dashboard, changed since `committed` was proved, demonstrably is the published one in every language: both read the same; or the
  // change shows on both, and all the published read leaves out of the saved one (captions in a language this account is not shown there, formxml-layers.js
  // comparableSavedFormXml) is what was proved: then the dashboard was published after its last change, and a publish ships all of it. A change in what the
  // published read leaves out shows nowhere, and a layer that was not read, or not in full, agrees with nothing.
  function layersAgreeWhole(s, pub, committed) {
    if (!pub.published || typeof pub.saved.formxml !== 'string' || typeof pub.published.formxml !== 'string') return false;
    if (systemFormRootLayerSha256(pub.saved) === systemFormRootLayerSha256(pub.published)) return true;
    if (pub.state !== 'equal') return false;
    const made = dashboardProofLanguage(committed);
    const carried = [...pub.saved.formxml.matchAll(/\slanguagecode="(\d+)"/g)].map((m) => Number(m[1]));
    const sameIn = (lcid) => { const h = dashboardLayerHashes(pub, lcid); return h.savedSha256 === h.publishedSha256; };
    // A proof of an earlier release does not say its language: any in which the kept content is the one it holds.
    return (made ? [made] : [...new Set([DEFAULT_LCID, ...carried])]).some((languageCode) => sameIn(languageCode) && preservationMatches(
      projectDashboard(savedSnapshot(languageCode, pub.saved, s.key, s.env), { ...committedProjectionInput(committed), languageCode }), committed.proof.preservationSha256));
  }

  /**
   * Stop, before anything is recorded or sent, over a saved row that changed since its last proof while a publish of it is still owed: that publish ships every
   * caption saved, so proved again now, whatever the spec declares, a text somebody drafted in another language would pass for proved and go live. Where both
   * layers agree the change is live already and the dashboard is settled as any other. In one language the hash that is owed tells it at the publish, as before.
   */
  function refuseChangedWhileOwed(s, pub, committed) {
    if (!committed || !committed.publication || committed.publication.state !== 'owed' || committed.proof.savedSha256 === systemFormRootLayerSha256(pub.saved)) return;
    const owedIn = dashboardProofLanguage(committed);
    if (provedIn(committed, s.languageCode) && (owedIn === null || !dashboardInSeveralLanguages(pub, owedIn))) return;
    if (layersAgreeWhole(s, pub, committed)) return;
    throw stop('create-completion-required', `dashboard "${s.key}" has a saved change this build did not make and that is not published, as far as this account is shown, while an earlier publish of it is still to be sent: that publish would put the change live. Nothing was sent, and nothing of the spec was recorded as built. In the maker, publish that change if it should be kept, or undo it there and save, then run the build again. If it is published already, run the build once as a user who reads the language it was made in`);
  }

  return { layersAgreeWhole, refuseChangedWhileOwed };
}

module.exports = { createOwedRules, savedAsLastProved };
