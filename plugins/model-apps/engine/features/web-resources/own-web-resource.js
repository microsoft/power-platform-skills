'use strict';
// A spec web resource that exists with other content than the App Spec's: whether this build may give it the App Spec's. It may where the web resource is one a
// build of this app made (state/written-web-resources.js knows its id) and still holds what that build gave it, published and saved. Whatever somebody else made,
// changed or saved is left as it is, and the build says why and how to go on.
//
// The reads are the declared path's (web-resource-reconcile.js planWebResourceUpdate), which asks the same of a web resource it has a binding for: the saved
// and the published version, which differ where somebody saved a change without publishing it, and then the published content again, right before the write.
const { planWebResourceUpdate } = require('./web-resource-reconcile.js');
const { bytesSha, wantedBytes } = require('./web-resource-bytes.js');
const { decodeBase64 } = require('../../support/base64.js');

const hashOf = (content) => bytesSha(decodeBase64(content === null ? '' : content));

/** The tables of the spec whose forms load this script. Publishing a table publishes the saved version of every script its forms load (measured live; publishing the app does not). */
function tablesLoading(spec, name) {
  const key = String(name).toLowerCase();
  const loads = (form) => (Array.isArray(form.events) ? form.events : []).some((ev) => ev && ev.function && String(ev.library || '').toLowerCase() === key);
  return [...new Set((spec.forms || []).filter((form) => form && form.entity && loads(form)).map((form) => String(form.entity).toLowerCase()))];
}

// Why a web resource is kept whose saved and published versions were the same when the build looked. Otherwise a saved change can be there, seen or not.
const NOTHING_SAVED = new Set(['web-resource-drift', 'web-resource-clear-not-authorized', 'write-refused']);

/**
 * What is said of a web resource the build does not write: `skip`, for its line, and `warning`: why, and what to do. `approval`: 'adopt', or 'overwrite' for one the workspace
 * has a binding for. `tables` (tablesLoading): the build publishes those after this, and with them what somebody saved in it, so then it is not said to stay as it is.
 */
function leftAsItIs(name, why, { approval = 'adopt', tables = [] } = {}) {
  const replaceWith = (flags = '') => `To replace it with the App Spec's, add "reconcile": "declared" to this web resource in the App Spec (with "minimumPluginVersion": "2.21.0" or later), build again with --authorize ${approval}:webresource:${name}${flags}, and take "reconcile" out again afterwards`;
  const replace = replaceWith();
  const goesLive = tables.length && (why.ownSave || why.unpublished || !NOTHING_SAVED.has(why.code)) ? `goes live when the build publishes table ${tables.join(', ')}, whose form loads it` : '';
  const kept = goesLive ? 'this build does not replace it' : 'is left as it is';
  const pending = why.code === 'web-resource-saved-change-pending';
  const said = {
    'not-recorded': ['this workspace has no record that a build of this app made it', `${replace}. If it is shared with other apps, add "external": true instead: then it is used as it is`],
    'not-publishing': [goesLive ? 'a build without --publish does not write it' : 'a build without --publish changes nothing that is live', `Build again with --publish${goesLive ? '. If such a change went live, that build leaves it there too, and says how to keep or replace it' : ''}`],
    'web-resource-drift': ['somebody changed it since a build of this app last wrote it', `To keep what is there, put it into the App Spec. ${why.unpublished ? replaceWith(' --publish') : replace}`],
    'web-resource-saved-change-pending': goesLive
      ? [`somebody saved a change in it and did not publish it. That change ${goesLive}`, `To keep it, put it into the App Spec. ${replace}`]
      : ['it holds a saved change that is not published', 'Publish that change in Power Apps and build again'],
    'web-resource-clear-not-authorized': ['the App Spec empties it', replaceWith(' --allow-destructive')],
  }[why.code] || [why.message, 'Build again; if this is said again, look at the web resource in Power Apps'];
  const open = goesLive && !pending ? ` ${why.ownSave ? 'What an interrupted build saved in it' : 'A change that somebody saved in it and did not publish'} ${goesLive}.` : '';
  const differs = `its deployed content differs from the App Spec's and ${kept}`;
  return { skip: differs, warning: `web resource ${name}: ${differs}: ${said[0]}.${open} ${said[1]}.` };
}

/**
 * @param {{ webResource: object, options: object, id: string, live: string|null, held: { id: string, content: string, sent?: string } | null, publish: boolean, reads: object }} input
 *   options - webResourceOpts(wr, appDir); id, live - the row the name answered and its published content; held - what the workspace's record says of the name; publish - whether
 *   this build publishes: the SDK's write of a web resource publishes it at once
 * @returns {Promise<{ write: boolean, holds?: string, why?: { code: string, message: string, ownSave?: true, unpublished?: true } }>} holds - the hash of what it holds, published; write false without
 *   `why`: it holds the App Spec's content by now
 */
async function judgeOwnWebResource({ webResource, options, id, live, held, publish, reads }) {
  if (!held || held.id !== String(id).toLowerCase()) return { write: false, why: { code: 'not-recorded', message: '' } };
  // An update of an earlier build that was interrupted after it was published: what is live is what that build sent.
  const holds = held.sent !== undefined && hashOf(live) === held.sent ? held.sent : held.content;
  // Not publishing, nothing is written. Where somebody's change is live already, a build with --publish would not write either (`unpublished`: this one has not looked for a saved change).
  if (publish !== true) return { write: false, why: hashOf(live) === holds ? { code: 'not-publishing', message: '' } : { code: 'web-resource-drift', message: '', unpublished: true } };
  const binding = { id: held.id, intentSha256: holds, origin: 'created' };
  const plan = await planWebResourceUpdate({ webResource: { ...webResource, reconcile: 'declared' }, options, reads }, { managed: { lookup: () => binding } });
  const [why] = [...plan.refused, ...plan.unknown];
  if (!why) return { write: plan.action === 'update', holds };
  // Or before it was: the saved change is then that build's own content and nothing else, over the content it replaced. Any other saved change is somebody's.
  if (why.code === 'web-resource-saved-change-pending' && held.sent !== undefined) {
    const layers = await reads.layers(held.id);
    const ours = layers && hashOf(layers.saved[0]) === held.sent && hashOf(layers.published[0]) === holds && layers.saved[1] === layers.published[1] && layers.saved[2] === layers.published[2];
    if (ours) return wantedBytes(options).length ? { write: true, holds } : { write: false, why: { code: 'web-resource-clear-not-authorized', message: '', ownSave: true } };
  }
  return { write: false, why };
}

module.exports = { judgeOwnWebResource, leftAsItIs, tablesLoading };
