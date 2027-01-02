'use strict';
// A dashboard whose publish is still owed, and whose saved row somebody changed since it was proved. Its publish ships every caption that is saved, in every
// language, so what was changed must not pass for what the build proved; and a change that is published already leaves nothing to protect. Loaded by
// dashboard-reconcile.js only where a publish is owed; what it reads a dashboard with is handed in by it.
const { readSystemFormSaved, systemFormRootLayerSha256, dashboardLayerHashes, dashboardProofLanguage, dashboardInSeveralLanguages, dashboardUncomparedLanguages } = require('../../managed/systemform-published.js');
const { asLastDeclared } = require('./answered-captions.js');
const DEFAULT_LCID = 1033;

/**
 * Whether what a group owes can be paid as it is before the dashboard is settled: its saved row is still the one that was proved. One that changed is left to
 * the settle, which goes on when the change is published and stops when it is not (refuseChangedWhileOwed). Not read, it is left to the publish, which reads
 * it again, holds it to that proof, and says so.
 */
async function savedAsLastProved(client, group) {
  try {
    return systemFormRootLayerSha256(await readSystemFormSaved(client, group.root.id, { rootFields: true })) === group.proof.savedSha256;
  } catch { return true; }
}

function createOwedRules({ projectDashboard, preservationMatches, committedProjectionInput, savedSnapshot, stop, provedIn }) {
  // Whether the saved row of a dashboard, changed since `committed` was proved, demonstrably is the published one in every language: both read the same; or the
  // change shows on both, and all the published read leaves out of the saved one (captions in a language this account is not shown there, formxml-layers.js
  // comparableSavedFormXml) is what was proved: then the dashboard was published after its last change, and a publish ships all of it. A change in what the
  // published read leaves out shows nowhere, and a layer that was not read, or not in full, agrees with nothing.
  function layersAgreeWhole(s, pub, committed) {
    if (!pub.published || typeof pub.saved.formxml !== 'string' || typeof pub.published.formxml !== 'string') return false;
    if (systemFormRootLayerSha256(pub.saved) === systemFormRootLayerSha256(pub.published)) return true;
    if (pub.state !== 'equal' && !pub.captionsUnseen) return false;
    const languageCode = dashboardProofLanguage(committed);
    if (languageCode === null) return false;
    const { savedSha256, publishedSha256 } = dashboardLayerHashes(pub, languageCode);
    return savedSha256 === publishedSha256 && preservationMatches(
      projectDashboard(asLastDeclared(committed, savedSnapshot(languageCode, pub.saved, s.key, s.env), languageCode), { ...committedProjectionInput(committed), languageCode }), committed.proof.preservationSha256);
  }

  /**
   * A publish an earlier release left owed, of a dashboard with captions in another language than 1033 (or for a build in another): what comes before anything is
   * proved in one language. Its proof names none, and need not be of the row the debt was made of (that release proved a changed row again and kept the debt). So
   * only the recorded hash says what is owed, and it is compared as that release compares it, over every language the published read carries:
   *   'pay'   the saved row is what is owed: it is published and confirmed by that comparison, and the dashboard is settled after it;
   *   'live'  both layers are the same: nothing is left to publish, and the dashboard is settled at once;
   *   null    no such debt. Anything else stops here: a language the account is not shown would be left out of that comparison unsaid.
   */
  function earlierDebt(s, pub, committed) {
    if (dashboardProofLanguage(committed) !== null || (provedIn(committed, s.languageCode) && !dashboardInSeveralLanguages(pub, DEFAULT_LCID))) return null;
    const unseen = dashboardUncomparedLanguages(pub);
    const what = `dashboard "${s.key}" has a publish still to be sent that an earlier version of this plugin left`;
    const undone = 'Nothing was sent, and nothing of the spec was recorded as built';
    if (unseen.length && pub.published) throw stop('create-completion-required', `${what}, and this account is not shown its published text in language ${unseen.join(', ')}, so the build cannot tell whether somebody changed it since. ${undone}. Run the build once as a user who reads language ${unseen.join(', ')}. If that user gets this message too, publish the dashboard in the maker first`);
    if (pub.state === 'equal') return 'live';
    if (!unseen.length && dashboardLayerHashes(pub, null).savedSha256 === committed.publication.desiredSha256) return 'pay';
    throw stop('create-completion-required', `${what}, and what is saved now does not read as what that version was to publish, so somebody may have changed it since, and the publish would put that live. ${undone}. In the maker, publish the dashboard if what is saved should be kept, or undo the change there and save, then run the build again`);
  }

  /**
   * Stop, before anything is recorded or sent, over a saved row that changed since its last proof while a publish of it is still owed: that publish ships every
   * caption saved, so proved again now, whatever the spec declares, a text somebody drafted in another language would pass for proved and go live. Where both
   * layers agree the change is live already and the dashboard is settled as any other. In one language the hash that is owed tells it at the publish, as before.
   * An earlier release's debt is earlierDebt's.
   */
  function refuseChangedWhileOwed(s, pub, committed) {
    if (!committed || !committed.publication || committed.publication.state !== 'owed' || committed.proof.savedSha256 === systemFormRootLayerSha256(pub.saved)) return;
    const owedIn = dashboardProofLanguage(committed);
    if (owedIn === null || (provedIn(committed, s.languageCode) && !dashboardInSeveralLanguages(pub, owedIn))) return;
    if (layersAgreeWhole(s, pub, committed)) return;
    throw stop('create-completion-required', `dashboard "${s.key}" has a saved change this build did not make and that is not published, as far as this account is shown, while an earlier publish of it is still to be sent: that publish would put the change live. Nothing was sent, and nothing of the spec was recorded as built. In the maker, publish that change if it should be kept, or undo it there and save, then run the build again. If it is published already, run the build once as a user who reads the language it was made in`);
  }

  return { layersAgreeWhole, earlierDebt, refuseChangedWhileOwed };
}

module.exports = { createOwedRules, savedAsLastProved };
