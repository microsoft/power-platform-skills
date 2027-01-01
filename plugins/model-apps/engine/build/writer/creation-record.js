'use strict';
// Keeps the creation record (contract/creation-record.js): the web resource in the app's solution that lists what builds created there.
// Loaded only by a build that created something, or is about to create its app, so any other build loads and sends nothing for it.
//
// Its id is derived from the organization and the solution, not looked up by name. Two builds that write the first record at once therefore
// send the same id, and the service keeps one row and refuses the other (412 0x80040237, contract/create-kinds.json `webResource`), which
// then reads that row and adds to it. A copy that came in with an import has another id and is never found, let alone written.
//   GET   /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype,content,ismanaged
//         the saved layer: the record is never published, so a plain read need not find it
//   POST  /webresourceset          { webresourceid, name, displayname, description, webresourcetype: 3, content }   with the solution header
//   PATCH /webresourceset(<id>)    { content }   If-Match: the version read
//
// The record helps a later removal; the build does not need it. So nothing here fails or stops a build: what cannot be written is one warning
// at the end of the run, and the next checkpoint of the same run tries again.
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { creationsOf, appCreated, appJudged, causeChain, lostUnknownWrite, outcomeLeftOpen } = require('../../transport/write-outcome.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { guid, newRecord, parseRecord, withCreations } = require('../../contract/creation-record.js');
const { encodeBase64, decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8, decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');

const TRIES = 3; // writes of one checkpoint that another build may win
const DISPLAY_NAME = 'App builder: list of what it created';
const DESCRIPTION = 'Lists the tables, links between tables, process flows and apps that the app builder created in this solution, so that a later clean-up can tell '
  + 'them from what other people added. No app uses this file. You can delete it: nothing in your apps changes, but a clean-up can then prove less and may ask you more.';

const LEFT_ALONE = Object.freeze({
  damaged: 'the list in the solution is damaged and was left as it is',
  newer: 'the list in the solution was written by a newer version and was left as it is',
  foreign: 'the solution holds a list that is not this solution\u2019s and was left as it is',
  managed: 'the list in the solution is managed and was left as it is',
});
// What stops the record for the rest of the run: a try again would meet the same row.
class LeftAlone extends Error { constructor(problem) { super(LEFT_ALONE[problem]); } }

const ok = (answer) => !!answer && answer.status >= 200 && answer.status < 300;
const codeOf = (answer) => String((answer && answer.body && answer.body.error && answer.body.error.code) || '').toLowerCase();
const refused = (what, answer) => new Error(`${what} answered ${(answer && answer.status) || 'nothing'}${codeOf(answer) ? ` ${codeOf(answer)}` : ''}`);

// A UUID (version 8, RFC 9562 section 5.8: the maker's own layout) from the digest of what the record belongs to.
function recordId(sha256Hex, organization, solution) {
  const hex = sha256Hex(JSON.stringify(['model-apps-creation-record', 1, organization, solution]));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Which organization and solution the run writes to, by id. The run has read both already on the usual path: the sign-in check's WhoAmI and the
// solution step. A run without either (a stage with no solution step) asks once.
async function placeOf({ spec, opts, provision, ports }, { solutionId, sol }) {
  const requests = requestClientOf(provision);
  const known = typeof opts.whoAmI === 'function' ? await Promise.resolve(opts.whoAmI()).catch(() => null) : null;
  const organization = guid(known && known.OrganizationId) || guid(((await requests.get('/WhoAmI()')).body || {}).OrganizationId);
  if (!organization) throw new Error('the environment did not say which organization it is');
  let solution = guid(solutionId);
  if (!solution) {
    const answer = await requests.get(`/solutions?$select=solutionid&$filter=uniquename eq ${odataFilterLiteral(sol.uniqueName)}`);
    const rows = ok(answer) && answer.body && answer.body.value;
    solution = Array.isArray(rows) && rows.length === 1 ? guid(rows[0].solutionid) : null;
    if (!solution) throw new Error('the solution could not be read');
  }
  const id = recordId(ports.hash.sha256Hex, organization, solution);
  return { organization, solution, id, name: `${spec.solution.publisherPrefix}_buildrecord_${id.slice(0, 8)}` };
}

// The record in the solution, `{ record, etag }`, or null when there is none.
async function readRecord(requests, place) {
  const answer = await requests.get(`/webresourceset(${place.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype,content,ismanaged`);
  if (answer && answer.status === 404) return null;
  const row = ok(answer) && answer.body;
  if (!row || guid(row.webresourceid) !== place.id) throw refused('reading the list', answer);
  if (row.ismanaged !== false) throw new LeftAlone('managed');
  if (typeof row.content !== 'string') throw new LeftAlone('damaged');
  const { record, problem } = parseRecord(decodeUtf8(decodeBase64(row.content), UTF8_MODES.REPLACE), place);
  if (problem) throw new LeftAlone(problem);
  if (typeof row['@odata.etag'] !== 'string') throw new Error('the list was read without its version');
  return { record, etag: row['@odata.etag'] };
}

const contentOf = (record) => encodeBase64(encodeUtf8(JSON.stringify(record, null, 1)));

async function write({ sdk, provision }, place, say) {
  const requests = requestClientOf(provision);
  let sent = null; // the version of the last conditional write that was refused
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    const had = await readRecord(requests, place);
    // Refused at a version the record still has: no other build was in between, so the service does not take the version this read answers.
    if (sent !== null && had && had.etag === sent) throw new Error('the service refused the version the list was read with');
    const next = withCreations(had ? had.record : newRecord(place), say);
    if (had && next === had.record) return;
    if (!next.entries.length) return;
    let answer;
    if (had) answer = await requests.patch(`/webresourceset(${place.id})`, { content: contentOf(next) }, { headers: { 'If-Match': had.etag } });
    else {
      // Through the solution's client: its header puts the new row in the solution, in the same request.
      answer = await requestClientOf(sdk).post('/webresourceset', { webresourceid: place.id, name: place.name, displayname: DISPLAY_NAME, description: DESCRIPTION, webresourcetype: 3, content: contentOf(next) });
    }
    if (ok(answer)) return;
    // Another build was first: its row is read, and this build's entries are added to it.
    if (!answer || answer.status !== 412) throw refused('saving the list', answer);
    sent = had ? had.etag : null;
  }
  throw new Error('other builds kept changing the list');
}

/**
 * Bring the record up to what this build has created. Never throws.
 * @param {object} [at] `{ claim: true }` right before the app's create is sent, `{ claim: false }` when it made nothing, `{ app }` right after the
 *   service answered it
 */
async function saveCreations(callInputs, attemptState, { claim, app = null } = {}) {
  const { spec, opts, sdk, provision, ports, has } = callInputs;
  const state = creationsOf(attemptState.createdTables);
  const requests = requestClientOf(provision);
  if (state.leftAlone || !requests || typeof requests.post !== 'function' || typeof requests.patch !== 'function') return;
  if (claim !== undefined) state.claim = claim;
  if (app) { state.app = guid(app); state.appMade = true; }
  try {
    const { uuid } = ports.entropy;
    if (!state.run) state.run = String(uuid()).toLowerCase();
    if (!state.place) state.place = await placeOf(callInputs, attemptState);
    const appName = spec.app ? appUniqueName(spec) : null;
    if (!state.app) {
      // The app the preflight found - not once this run has sent a create of its own: that create's id is noted there before it is answered.
      const judged = appCreated(attemptState.createdTables) === null ? appJudged(attemptState.createdTables) : null;
      state.app = guid(attemptState.result.created.app || (judged && judged.id));
      // A run with no app step never looks for the app itself.
      if (!state.app && appName && !has('app-shell')) state.app = guid(await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appName }));
    }
    const say = { run: state.run, at: new Date(ports.clock.now()).toISOString(), appName, created: state.created, app: state.app, appMade: state.appMade === true, claim: state.claim };
    await write({ sdk, provision }, state.place, say);
    state.saved = state.created.length;
    state.open = !state.app && appName !== null && state.created.length > 0;
    state.problem = null;
  } catch (err) {
    state.leftAlone = err instanceof LeftAlone;
    state.problem = String((err && err.message) || err);
  }
}

/**
 * Before the app's create is sent, and what to do when it fails: a create refused with no row left behind takes the claim back, so that the next
 * build's create may name the app in what is recorded so far. Whether there is a row is asked by the id the create was sent with; a failure that
 * leaves the outcome open, or a read that does not answer, keeps the claim.
 */
async function claimForApp(callInputs, attemptState, create) {
  await saveCreations(callInputs, attemptState, { claim: true });
  try {
    return await create();
  } catch (err) {
    const { id } = appJudged(attemptState.createdTables) || {};
    if (guid(id) && creationsOf(attemptState.createdTables).place && !lostUnknownWrite(err) && !causeChain(err).some((e) => outcomeLeftOpen(e) || e.stopsServiceWrites === true)) {
      const row = await requestClientOf(callInputs.provision).get(`/appmodules(${guid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=appmoduleid`).catch(() => null);
      if (row && row.status === 404) await saveCreations(callInputs, attemptState, { claim: false });
    }
    throw err;
  }
}

/** The last checkpoint of a run, finished or stopped: what is still to be said, and the one warning when it could not be. */
async function finishCreations(callInputs, attemptState) {
  const state = creationsOf(attemptState.createdTables);
  const appKnown = !!attemptState.result.created.app;
  if (state.saved !== state.created.length || (state.open && appKnown) || state.problem) await saveCreations(callInputs, attemptState);
  if (!state.problem || state.warned || typeof callInputs.opts.warn !== 'function') return;
  state.warned = true;
  callInputs.opts.warn(`The list of what the app builder created in solution "${attemptState.sol.uniqueName}" could not be brought up to date: ${state.problem}. The app itself is not affected; a later clean-up can prove less and may ask more.`);
}

module.exports = { claimForApp, finishCreations, saveCreations };
