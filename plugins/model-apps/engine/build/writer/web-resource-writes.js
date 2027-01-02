'use strict';
// Writing a web resource the build owns, and keeping one whose write was not confirmed. Shared by the web resources,
// app icon and page manifest writes. Moved from host/sdk-build.js unchanged.

const { odataLit } = require('../../contract/odata.js');
const { RETRY, retryPolicyFor, refusal, serviceFailure } = require('../../transport/retry-policy.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// --- web resources whose publication the SDK could not confirm ---------------------------------------------------------------------------------------------
// The bundled SDK reads a web resource's PUBLISHED content back after every create and every write of content it publishes, and throws
// WEB_RESOURCE_UNVERIFIED when its publish failed or the read-back could not confirm the content - AFTER the row exists, with its id:
//   { code: 'WEB_RESOURCE_UNVERIFIED', id: '<guid>', webResourceName: '<name>' (after a create), message: "Web resource '<name>' (<id>) was written,
//     but publishing it failed, so whether its published content is what was sent is unconfirmed (<the failure>). ...", cause: <the failure, not enumerable> }
// The row is therefore never created again (a second create of the name is refused), and its content may be what was written, the old content, or
// none. What the build does about it is the same at every site that writes one (the spec's web resources, the generated app icon, the page manifest):
// it records the row - in the run's result, and in the workspace (host/web-resource-records.js), so that the run that follows writes its content again
// by id instead of reusing it untouched (the page manifest: unless its published copy already holds what that run would write, which it keeps) - adds it
// to the solution as the success path does, and stops with what a run again does.
const isUnconfirmedWrite = (e) => Boolean(e) && e.code === 'WEB_RESOURCE_UNVERIFIED' && typeof e.id === 'string' && e.id.length > 0;
// The SDK's answer to a write by an id whose row is gone: HTTP 404 (`ensureSuccess` throws it as a ConnectionError).
const isGoneRow = (e) => Boolean(e) && e.code === 'CONNECTION_ERROR' && e.statusCode === 404;
const contentOf = (options) => (options.contentBase64 !== undefined ? { contentBase64: options.contentBase64 } : { content: options.content });

// The error a step stops with for such a row: the SDK's own words (which name the row, its id, why its publication is unconfirmed, and the SDK call
// that recovers it), then the plugin's - what this build did with the row and what a run again does, which makes that call. Its code is the SDK's, so the
// runner's halt carries it, and the SDK's error is its cause: the build's retry reads that as the wrapper it is (host/retry-policy.js, CAUSE_WRAPPER_CODES),
// judged by the failure the SDK's error carries, and run again when it carries none.
// What a run again does is not the same at every site. The spec's web resources and the generated icon are written again by id whatever was published
// (writeOwnedWebResource). The page manifest is first compared with its PUBLISHED copy, and written again only where that copy is not the content the run
// would write (persistPageManifest, `comparesPublished`): live, a manifest created and never published - each of its publishes refused - was read back
// with that content by the run that followed (the build's own retry), and kept, its record cleared. So its stop says so, and does not promise a write.
function unconfirmedWebResource(error, { name, recorded, inSolution, comparesPublished = false, ownUpdate = false }) {
  const solution = inSolution === true ? 'added it to the solution' : `could not add it to the solution (${(inSolution && inSolution.message) || inSolution}; a run again adds it)`;
  const nextRun = ownUpdate ? 'with --publish it writes the content again by that id, publishes it and reads it back, unless somebody changed the web resource meanwhile' : comparesPublished
    ? 'it reads the published copy and keeps it if it already holds the content that build would write; otherwise it writes the content again by that id, publishes it and reads it back (the call the message names is made for you)'
    : 'it writes the content again by that id, publishes it and reads it back (the call the message names is made for you)';
  const remedy = recorded
    ? `this build recorded the row as its own and ${solution}. Its publication is UNCONFIRMED, not lost: run the build again \u2014 ${nextRun}.`
    : `this build ${solution}, but could not save its local recovery record. Its publication is UNCONFIRMED, not lost: this build will not automatically retry it without that record. Write its content again by the id above in Power Apps once the cause is resolved; keep the same writable build workspace for automatic recovery.`;
  // SDK updates report only the id; the build also knows the authored name, which is what a maker needs to find the resource.
  const detail = error.webResourceName ? error.message : `Web resource '${name}' (${error.id}): ${error.message}`;
  const failure = Object.assign(serviceFailure(`${detail} \u2014 ${remedy}`, { cause: error }), { code: 'WEB_RESOURCE_UNVERIFIED', id: error.id });
  // A phase replay without a saved identity could create the name again when the row has no published layer. Likewise, a permanent
  // solution-add refusal must be resolved first even when the publish itself was transient.
  if (!recorded || (inSolution !== true && retryPolicyFor(inSolution) === RETRY.NEVER)) failure.transient = false;
  return failure;
}

// Records a row the SDK wrote and could not confirm, puts it in the solution, and answers the error to stop the step with (unconfirmedWebResource).
// The record is written FIRST: it is local, and it is what the next run needs whatever happens to the add. `comparesPublished` is the page manifest's:
// the next run compares it with its published copy before it writes it again (see unconfirmedWebResource).
async function keepUnconfirmedWebResource(error, { name, unconfirmed, addToSolution, comparesPublished = false, ownUpdate = false }) {
  const recorded = unconfirmed.note(name, error.id);
  let inSolution = true;
  try { await addToSolution(error.id); } catch (e) { inSolution = e; }
  return unconfirmedWebResource(error, { name, recorded, inSolution, comparesPublished, ownUpdate });
}

// A receipt authorizes only its original id, never a different row that came to hold the same name after it. This check costs nothing
// on an ordinary rebuild: the manifest already reads by name; spec resources/icons check only after an update proves their recorded row gone.
function assertUnconfirmedWebResourceIdentity(name, recordedId, foundId) {
  if (!recordedId || !foundId || String(recordedId).toLowerCase() === String(foundId).toLowerCase()) return;
  throw Object.assign(refusal(`Web resource '${name}' was recorded as ${recordedId}, but its name now belongs to ${foundId}. Refusing to overwrite or adopt that replacement; inspect both ids and resolve the local recovery record before rebuilding.`), { code: 'WEB_RESOURCE_IDENTITY_CONFLICT' });
}

async function checkRecordedWebResourceName(provision, name, id) {
  let row;
  try { row = await familiesOf(provision).webResources.getWebResource(id); } catch (e) {
    // A plain GET can miss a never-published row; the receipt still proves which id this build wrote. Unpublished content
    // is not ownership evidence, and a later publish may still serve old content. Only the subsequent PATCH's 404 proves the row gone.
    if (isGoneRow(e)) return;
    throw e;
  }
  if (row && typeof row.name === 'string' && row.name.toLowerCase() === String(name).toLowerCase()) return;
  throw Object.assign(refusal(`Web resource '${name}' was recorded as ${id}, but that id now reads as ${row && typeof row.name === 'string' ? `'${row.name}'` : 'a row with no verifiable name'}. Refusing to overwrite it; inspect the row and resolve the local recovery record before rebuilding.`), { code: 'WEB_RESOURCE_IDENTITY_CONFLICT' });
}

const joinSolution = (provision, sol) => { const addToSolution = (componentId) => provision.addSolutionComponent({ componentId, componentType: COMPONENT_TYPE.webResource, solutionUniqueName: sol.uniqueName }); return addToSolution; }; // named, as the route recordings tell who sent a request by its callers

// Write a web resource the build OWNS by name - the spec's, or the generated app icon - and add it to the solution: create it, or, when an earlier run
// of this build wrote it and could not confirm its publication (`recordedId`, from the record), write its content again by that id, which publishes and
// verifies it again. The entry is cleared only once that write verified and the row is in the solution. A row that is gone by then (404) is created as on
// a first build. Answers the row's id. A web resource of that name that the record does not hold is the caller's to reuse untouched, as before.
async function writeOwnedWebResource(provision, unconfirmed, sol, options, recordedId) {
  const addToSolution = joinSolution(provision, sol);
  if (recordedId) {
    await checkRecordedWebResourceName(provision, options.name, recordedId);
    let gone = false;
    try {
      await provision.updateWebResource(recordedId, contentOf(options));
    } catch (e) {
      if (isUnconfirmedWrite(e)) throw await keepUnconfirmedWebResource(e, { name: options.name, unconfirmed, addToSolution });
      if (!isGoneRow(e)) throw e;
      gone = true;
    }
    if (!gone) {
      // Keep the receipt when only the solution add fails. Its 404 is not proof that the web-resource row is gone.
      await addToSolution(recordedId);
      unconfirmed.clear(options.name);
      return recordedId;
    }
    const rows = await familiesOf(provision).records.queryRecords('webresource', { select: ['webresourceid'], filter: `name eq '${odataLit(options.name)}'`, top: 1 });
    assertUnconfirmedWebResourceIdentity(options.name, recordedId, rows && rows[0] && rows[0].webresourceid);
    unconfirmed.clear(options.name);
  }
  let created;
  try {
    created = await provision.createWebResource(options);
  } catch (e) {
    if (isUnconfirmedWrite(e)) throw await keepUnconfirmedWebResource(e, { name: options.name, unconfirmed, addToSolution });
    throw e;
  }
  await addToSolution(created.id);
  return created.id;
}

// Gives a web resource a build of this app made (written-web-resources.js) the spec's content, by its id: the SDK saves it, publishes it and reads it back. Answers
// null, or the error of a save that Dataverse refused: nothing was written then, and the build goes on with the web resource as it is, as it does with one it may
// not write. What is sent is kept in that record before it is sent (`written`, `content`: what the web resource holds). A write whose publication, or whose answer,
// is not known leaves it there, and no receipt in the record of unconfirmed web resources: that one has the next run write by the id alone, which is right for a
// create nobody else has seen, while here somebody can have changed the web resource since. The next run judges it again (own-web-resource.js).
async function updateOwnWebResource(provision, written, sol, options, { id, content, sent }) {
  written.keep(options.name, id, content, sent);
  try {
    await provision.updateWebResource(id, contentOf(options));
    written.keep(options.name, id, sent);
    return null;
  } catch (e) {
    if (isUnconfirmedWrite(e)) {
      throw await keepUnconfirmedWebResource(e, { name: options.name, unconfirmed: { note: () => true }, addToSolution: joinSolution(provision, sol), ownUpdate: true });
    }
    const status = Number(e && e.statusCode) || 0;
    // Not 401, 408 and 429: those are the run's (a sign-in that lapsed, a service that is busy), not this web resource's.
    if (status >= 400 && status < 500 && ![401, 408, 429].includes(status)) {
      written.keep(options.name, id, content);
      return e;
    }
    throw e;
  }
}

// Runs a write of a web resource and hands the id of the row it leaves to `keep` - when the write stops the step because the row's publication
// could not be confirmed too (isUnconfirmedWrite: the row exists, under `error.id`), so the run's result names the row either way.
async function keepRowOf(write, keep) {
  try {
    const id = await write();
    keep(id);
    return id;
  } catch (e) {
    if (isUnconfirmedWrite(e)) keep(e.id);
    throw e;
  }
}

module.exports = { assertUnconfirmedWebResourceIdentity, checkRecordedWebResourceName, isGoneRow, isUnconfirmedWrite, keepRowOf, keepUnconfirmedWebResource, updateOwnWebResource, writeOwnedWebResource };
