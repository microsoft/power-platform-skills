'use strict';
// Whether a page edit may go ahead, given the OTHER apps whose navigation shows the page (the page.sharedCheck operation, printed by
// scripts/genpage-shared-check.js, which says why the check exists). Moved here verbatim from the script: the judgement of the apps
// found against the apps the user confirmed, and the words of the question put to the user. Read-only.
//
// The apps are read through one injected method, `pageSharedWith(pageId, appId)`: the page backend's scan of every app's navigation
// (published and saved), which throws when an app cannot be read (fail closed — the page is never taken to be unshared then).

// An app as the maker would call it, for the question put to the user: its display name with the unique name that confirms it, or the unique name alone when the name could not be read.
const describeApp = (app) => `${app.name ? `${JSON.stringify(app.name)} (${app.uniqueName})` : app.uniqueName}${app.savedOnly ? ' [saved, not published]' : ''}`;

/**
 * What the apps found and the apps the user confirmed come to. An app is confirmed by its unique name in lower case, which is how Dataverse compares it; nothing but a name in `confirmed` covers it.
 * @param {{ uniqueName: string }[]} apps the other apps whose navigation names the page
 * @param {string[]} confirmed the unique names the user confirmed
 */
function decide(apps, confirmed) {
  const covered = new Set(confirmed.map((name) => name.toLowerCase()));
  const unconfirmed = apps.filter((app) => !covered.has(String(app.uniqueName).toLowerCase())).map((app) => app.uniqueName);
  return { shared: apps.length > 0, confirmed: apps.length > 0 && unconfirmed.length === 0, unconfirmed };
}

// The refusal's words: who is affected, why it matters, what happens next.
function unconfirmedMessage({ pageId, apps, unconfirmed }) {
  const list = apps.map(describeApp);
  const who = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  const confirmedBefore = unconfirmed.length < apps.length;
  return `this change also affects ${who}: page ${pageId} is in ${apps.length === 1 ? 'its' : 'their'} navigation too, and an upload replaces the page itself, so ${apps.length === 1 ? 'that app shows' : 'those apps show'} the edited page as well. Nothing was changed. `
    + `${confirmedBefore ? `Not yet confirmed: ${unconfirmed.join(', ')}. ` : ''}Ask the user to confirm the change for ${apps.length === 1 ? 'that app' : 'these apps'}, then run this check again with --confirmed-apps '${apps.map((a) => a.uniqueName).join(',')}'. `
    + 'An unattended run stops here and reports the apps: suppressing the question never authorizes a change to other apps.';
}

/**
 * Reads the other apps that show the page and judges them against the confirmed ones:
 *   { shared: false, pageId, appId, apps: [] }                                   no other app shows it
 *   { shared: true, confirmed: true, pageId, appId, apps }                        every one is confirmed
 *   { shared: true, confirmed: false, pageId, appId, apps, unconfirmed, message } some are not: the caller asks, or stops
 * A failed scan is thrown as the backend threw it.
 * @param {{ pageSharedWith: Function }} environment
 * @param {{ pageId: string, appId: string, confirmed: string[] }} input
 */
async function checkPageShared(environment, { pageId, appId, confirmed }) {
  const found = await environment.pageSharedWith(pageId, appId);
  const verdict = decide(found.apps, confirmed);
  if (verdict.shared && !verdict.confirmed) {
    return { shared: true, confirmed: false, pageId: found.pageId, appId: found.appId, apps: found.apps, unconfirmed: verdict.unconfirmed,
      message: unconfirmedMessage({ pageId: found.pageId, apps: found.apps, unconfirmed: verdict.unconfirmed }) };
  }
  return { shared: verdict.shared, ...(verdict.shared ? { confirmed: true } : {}), pageId: found.pageId, appId: found.appId, apps: found.apps };
}

module.exports = { describeApp, decide, unconfirmedMessage, checkPageShared };
