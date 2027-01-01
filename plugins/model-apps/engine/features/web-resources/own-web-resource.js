'use strict';
// A spec web resource that exists with other content than the App Spec's: whether this build may give it the App Spec's. It may where the web resource is one a
// build of this app made (state/written-web-resources.js knows its id) and still holds what that build gave it, published and saved. Whatever somebody else made,
// changed or saved is left as it is, and the build says why and how to go on.
//
// The reads are the declared path's (web-resource-reconcile.js planWebResourceUpdate), which asks the same of a web resource it has a binding for: the saved
// and the published version, which differ where somebody saved a change without publishing it, and then the published content again, right before the write.
const { planWebResourceUpdate } = require('./web-resource-reconcile.js');

/** What is said of a web resource that is left as it is: why, and what to do. */
function leftAsItIs(name, why) {
  const replace = `To replace it with the App Spec's, add "reconcile": "declared" to this web resource in the App Spec (with "minimumPluginVersion": "2.21.0" or later) and build again with --authorize adopt:webresource:${name}`;
  const said = {
    'not-recorded': ['this workspace has no record that a build of this app made it', `${replace}. If it is shared with other apps, add "external": true instead: then it is used as it is`],
    'not-publishing': ['a build without --publish changes nothing that is live', 'Build again with --publish'],
    'web-resource-drift': ['somebody changed it since a build of this app last wrote it', `To keep what is there, put it into the App Spec. ${replace}`],
    'web-resource-saved-change-pending': ['it holds a saved change that is not published', 'Publish that change in Power Apps, or discard it, and build again'],
    'web-resource-clear-not-authorized': ['the App Spec empties it', `${replace} --allow-destructive`],
  }[why.code] || [why.message, 'Build again; if this is said again, look at the web resource in Power Apps'];
  return `web resource ${name}: its deployed content differs from the App Spec's and is left as it is: ${said[0]}. ${said[1]}.`;
}

/**
 * @param {{ webResource: object, options: object, id: string, held: { id: string, content: string } | null, publish: boolean, reads: object }} input
 *   options - webResourceOpts(wr, appDir); id - the row the name answered; held - what the workspace's record says of the name; publish - whether
 *   this build publishes: the SDK's write of a web resource publishes it at once
 * @returns {Promise<{ write: boolean, why?: { code: string, message: string } }>} write false without `why`: it holds the App Spec's content by now
 */
async function judgeOwnWebResource({ webResource, options, id, held, publish, reads }) {
  if (!held || held.id !== String(id).toLowerCase()) return { write: false, why: { code: 'not-recorded', message: '' } };
  if (publish !== true) return { write: false, why: { code: 'not-publishing', message: '' } };
  const binding = { id: held.id, intentSha256: held.content, origin: 'created' };
  const plan = await planWebResourceUpdate({ webResource: { ...webResource, reconcile: 'declared' }, options, reads }, { managed: { lookup: () => binding } });
  const [why] = [...plan.refused, ...plan.unknown];
  return why ? { write: false, why } : { write: plan.action === 'update' };
}

module.exports = { judgeOwnWebResource, leftAsItIs };
