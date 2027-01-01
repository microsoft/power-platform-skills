'use strict';
// Keeps the creation record (contract/creation-record.js): the web resource in the app's solution that lists what builds created there.
// Loaded only by a build that created something, or is about to create its app, so any other build loads and sends nothing for it.
//
// Its id is derived from the organization and the solution, not looked up by name: the service holds two rows of one name under two ids, but one
// row of an id. Two builds that write the first record at once therefore send the same id, and the second is refused - 412 0x80040237 while the
// first is still out, 400 0x8004f115 (the name) once it is there (both measured) - reads that row and adds to it. A copy that came in with an
// import from another organization has another id and is never found, let alone written.
//   GET   /webresourceset(<id>)?$select=webresourceid,content                       the PUBLISHED layer: its version is the one If-Match is held to
//   GET   /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=...     the saved layer: the content to add to
//   POST  /webresourceset          { webresourceid, name, displayname, description, webresourcetype: 3, content }   with the solution header
//   PATCH /webresourceset(<id>)    { content }   If-Match: the published version
//   POST  /PublishXml              this one web resource
// The version is read BEFORE the content: a write of another build in between then moves it, and this one is refused; the other way round this one
// would be accepted and the other lost (measured).
//
// WHAT IS SAVED AND NOT PUBLISHED CAN BE LOST: the service was seen to let records fall back to their published content within minutes, for a reason
// that is not known. So the record is published at the end of the run - by its own id, never with PublishAllXml - and read back; an export
// carries the published content too. What a run wrote before that is written again by its later checkpoints. A list can still lack entries: a build that
// was killed, a loss before the publish, a failure. WHO READS IT MUST TAKE A MISSING ENTRY AS "NOT KNOWN", never as an answer to whose a thing is.
//
// The service refuses a publish while another one holds the customization lock (429 0x80071151, 2 of 6 measured beside an app's publish). The record's is then
// sent once more, LOCK_WAIT_MS later. Until it is published the workspace keeps a note of that (state/unpublished-record.js), and the next build from there that
// makes nothing itself publishes it (publishSaved); one that makes something does so anyway, from whatever workspace.
//
// The record helps a later removal; the build does not need it. So nothing here fails or stops a build: what cannot be written is one warning at
// the end of the run, and its requests have a time of their own (LIMIT_MS), after which no more are sent.
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { creationsOf, appCreated, appJudged, causeChain, lostUnknownWrite, outcomeLeftOpen } = require('../../transport/write-outcome.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { guid, newRecord, parseRecord, withCreations } = require('../../contract/creation-record.js');
const { postPublishXml, saysPublished } = require('../../codec/publish-xml.js');
const { encodeBase64, decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8, decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');
const { CUSTOMIZATION_LOCK_CODES } = require('../../transport/send-hooks.js');
const { serviceFailure } = require('../../transport/retry-policy.js');
const { createCancelController } = require('../../ports/cancel.js');

const TRIES = 3; // writes of one checkpoint that another build may win
const LIMIT_MS = 20000; // what the requests of one run may take together; one that is out is waited for
// The wait before the one second try of a publish the customization lock refused. An app's publish, which was seen to hold it, takes about 7 s. So a build is held up by
// this wait and the requests' own time at most, and only where somebody publishes at the very moment it ends.
const LOCK_WAIT_MS = 10000;
const LOCKED = 'something else was being published';
const DISPLAY_NAME = 'App builder: list of what it created';
const DESCRIPTION = 'Lists the tables, links between tables, process flows and apps that the app builder created in this solution, so that a later clean-up can tell '
  + 'them from what other people added. No app uses this file. You can delete it: nothing in your apps changes, but a clean-up can then prove less and may ask you more.';

const LEFT_ALONE = Object.freeze({
  damaged: 'the list in the solution is damaged and was left as it is',
  newer: 'the list in the solution was written by a newer version and was left as it is',
  foreign: 'the solution holds a list that is not this solution\u2019s and was left as it is',
  managed: 'the list in the solution is managed and was left as it is',
  name: 'another web resource has the name of the list, and was left as it is',
  rights: 'this account may not create or change web resources',
  slow: 'it took too long',
});
// What stops the record for the rest of the run: a try again would meet the same.
class LeftAlone extends Error { constructor(problem) { super(LEFT_ALONE[problem]); this.problem = problem; } }

// A failure told in the words of this module. Any other is the client's own, with an address and a transport's words in it: the maker is told that no answer came.
const listFailure = (message) => Object.assign(serviceFailure(message), { told: true });
const ok = (answer) => !!answer && answer.status >= 200 && answer.status < 300;
const codeOf = (answer) => String((answer && answer.body && answer.body.error && answer.body.error.code) || '').toLowerCase();
const refused = (what, answer) => listFailure(`${what} answered ${(answer && answer.status) || 'nothing'}${codeOf(answer) ? ` ${codeOf(answer)}` : ''}`);

// A UUID (version 8, RFC 9562 section 5.8: the maker's own layout) from the digest of what the record belongs to.
function recordId(sha256Hex, organization, solution) {
  const hex = sha256Hex(JSON.stringify(['model-apps-creation-record', 1, organization, solution]));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Which organization and solution the run writes to, by id. The run has read both already on the usual path: the sign-in check's WhoAmI and the
// solution step. A run without either (a stage with no solution step) asks once.
async function placeOf({ spec, opts, ports }, { solutionId, sol }, requests) {
  const known = typeof opts.whoAmI === 'function' ? await Promise.resolve(opts.whoAmI()).catch(() => null) : null;
  const organization = guid(known && known.OrganizationId) || guid(((await requests.get('/WhoAmI()')).body || {}).OrganizationId);
  if (!organization) throw listFailure('the environment did not say which organization it is');
  let solution = guid(solutionId);
  if (!solution) {
    const answer = await requests.get(`/solutions?$select=solutionid&$filter=uniquename eq ${odataFilterLiteral(sol.uniqueName)}`);
    const rows = ok(answer) && answer.body && answer.body.value;
    solution = Array.isArray(rows) && rows.length === 1 ? guid(rows[0].solutionid) : null;
    if (!solution) throw listFailure('the solution could not be read');
  }
  const id = recordId(ports.hash.sha256Hex, organization, solution);
  return { organization, solution, id, name: `${spec.solution.publisherPrefix}_buildrecord_${id.slice(0, 8)}` };
}

const jsonOf = (content) => decodeUtf8(decodeBase64(content), UTF8_MODES.REPLACE);
const readPublished = (requests, place) => requests.get(`/webresourceset(${place.id})?$select=webresourceid,content`);

// The record in the solution, `{ record, version, published }` (`published`: whether what was read is what is published), or null when there is none.
async function readRecord(requests, place) {
  const live = await readPublished(requests, place);
  if (live && live.status === 404) return null;
  const version = ok(live) && live.body && live.body['@odata.etag'];
  if (typeof version !== 'string') throw refused('reading the version of the list', live);
  const answer = await requests.get(`/webresourceset(${place.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype,content,ismanaged`);
  const row = ok(answer) && answer.body;
  if (!row || guid(row.webresourceid) !== place.id) throw refused('reading the list', answer);
  if (row.ismanaged !== false) throw new LeftAlone('managed');
  if (typeof row.content !== 'string') throw new LeftAlone('damaged');
  const { record, problem } = parseRecord(jsonOf(row.content), place);
  if (problem) throw new LeftAlone(problem);
  return { record, version, published: row.content === live.body.content };
}

const contentOf = (record) => encodeBase64(encodeUtf8(JSON.stringify(record, null, 1)));

// Writes what `say` adds, if anything. Answers the record as it then is, and whether that is `published` as well: a create is, in both layers at once.
async function write(requests, place, say) {
  let taken = false;
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    const had = await readRecord(requests, place);
    // Refused for the name while this id has no row: another web resource has it.
    if (!had && taken) throw new LeftAlone('name');
    const next = withCreations(had ? had.record : newRecord(place), say);
    if (!next.entries.length) return { record: next, published: true };
    if (had && next === had.record) return had;
    const answer = had
      ? await requests.patch(`/webresourceset(${place.id})`, { content: contentOf(next) }, { headers: { 'If-Match': had.version } })
      : await requests.create('/webresourceset', { webresourceid: place.id, name: place.name, displayname: DISPLAY_NAME, description: DESCRIPTION, webresourcetype: 3, content: contentOf(next) });
    if (ok(answer)) return { record: next, published: !had };
    if (answer && answer.status === 403) throw new LeftAlone('rights');
    // Another build was first: its row is read, and this build's entries are added to it.
    taken = !had && !!answer && answer.status === 400 && codeOf(answer) === '0x8004f115';
    if (!taken && (!answer || answer.status !== 412)) throw refused('saving the list', answer);
  }
  throw listFailure('other builds kept changing the list');
}

// Publishes this one web resource, sent once, and reads back that what is published holds every entry of `record`, for the app named in it. Answers false when
// the customization lock refused it.
async function publishOnce(requests, place, record) {
  const answer = await postPublishXml(requests, `<importexportxml><webresources><webresource>{${place.id}}</webresource></webresources></importexportxml>`);
  if (CUSTOMIZATION_LOCK_CODES.has(codeOf(answer))) return false;
  if (answer && answer.status === 403) throw new LeftAlone('rights');
  if (!saysPublished(answer)) throw refused('publishing the list', answer);
  const live = await readPublished(requests, place);
  const { record: now } = ok(live) && live.body && typeof live.body.content === 'string' ? parseRecord(jsonOf(live.body.content), place) : {};
  const holds = (e) => now.entries.some((other) => other.kind === e.kind && other.id === e.id && (e.app === null || other.app === e.app));
  if (!now || !record.entries.every(holds)) throw listFailure('the published list did not read back whole');
  return true;
}

// The same, and once more after a wait where the lock refused it. What is saved is looked at again first, and written again where it was lost: while it waits
// unpublished is when the service was seen to lose it, and a publish sent again was measured to put old content live.
// One wait in an invocation (`waits`), however often its build starts again.
async function publish({ ports }, requests, place, say, record, waits) {
  if (await publishOnce(requests, place, record)) return;
  if (waits.waited) throw listFailure(LOCKED);
  waits.waited = true;
  await ports.clock.sleep(LOCK_WAIT_MS, { cancel: createCancelController().signal });
  const again = await write(requests, place, say);
  if (!(await publishOnce(requests, place, again.record))) throw listFailure(LOCKED);
}

// The workspace's note that a publish is owed, where the host keeps one.
function noteOf({ ports, opts }, { sol }) {
  if (!ports.unpublishedRecord || !opts.env) return undefined;
  return ports.unpublishedRecord.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: sol.uniqueName, create: true });
}
// The requests of the record, each timed against LIMIT_MS on the host's clock. `create` goes through the solution's client, whose header puts the new
// row in the solution in the same request.
function timedRequests({ sdk, provision, ports }, state) {
  const [plain, inSolution] = [requestClientOf(provision), requestClientOf(sdk)];
  const timed = (send) => async (...args) => {
    if ((state.spentMs || 0) >= LIMIT_MS) throw new LeftAlone('slow');
    const from = ports.clock.now();
    try { return await send(...args); } finally { state.spentMs = (state.spentMs || 0) + Math.max(0, ports.clock.now() - from); }
  };
  return { get: timed((...args) => plain.get(...args)), patch: timed((...args) => plain.patch(...args)), post: timed((...args) => plain.post(...args)), create: timed((...args) => inSolution.post(...args)) };
}

/**
 * Bring the record up to what this build has created. Never throws.
 * @param {object} [at] `{ claim: true }` right before the app's create is sent, `{ claim: false }` when it made nothing, `{ last: true }` when the
 *   run ends: what was saved is then published
 */
async function saveCreations(callInputs, attemptState, { claim, last = false } = {}) {
  const { spec, provision, ports, has } = callInputs;
  const state = creationsOf(attemptState.createdTables);
  const client = requestClientOf(provision);
  if (state.leftAlone || !client || typeof client.post !== 'function' || typeof client.patch !== 'function') return;
  if (claim !== undefined) state.claim = claim;
  try {
    const requests = timedRequests(callInputs, state);
    const { uuid } = ports.entropy;
    if (!state.run) state.run = String(uuid()).toLowerCase();
    if (!state.place) state.place = await placeOf(callInputs, attemptState, requests);
    const appName = spec.app ? appUniqueName(spec) : null;
    if (!state.app) {
      // The app the preflight found - not once this run has sent a create of its own: that create's id is noted there before it is answered.
      const judged = appCreated(attemptState.createdTables) === null ? appJudged(attemptState.createdTables) : null;
      state.app = guid(attemptState.result.created.app || (judged && judged.id));
      // A run with no app step never looks for the app itself.
      if (!state.app && appName && !has('app-shell')) state.app = guid(await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appName }));
    }
    const say = { run: state.run, at: new Date(ports.clock.now()).toISOString(), appName, created: state.created, app: state.app, appMade: state.appMade === true, claim: state.claim };
    const { record, published } = await write(requests, state.place, say);
    state.saved = state.created.length;
    // A write of an earlier checkpoint of this run is owed its publish as well, whatever the two layers hold by now.
    state.unpublished = !published || state.unpublished === true;
    if (state.unpublished && !state.note) {
      // Noted as soon as it is so, not when the run ends: a run can be killed before that.
      const note = noteOf(callInputs, attemptState);
      if (note && note.keep(state.place)) state.note = note;
    }
    if (last && state.unpublished) {
      await publish(callInputs, requests, state.place, say, record, state);
      state.unpublished = false;
      if (state.note) state.note.drop();
    }
    state.open = !state.app && appName !== null && state.created.length > 0;
    state.problem = null;
  } catch (err) {
    state.leftAlone = err instanceof LeftAlone;
    state.rights = state.leftAlone && err.problem === 'rights';
    state.problem = err && (state.leftAlone || err.told) ? err.message : 'a request for it got no answer';
    // A publish this account may not send is not owed by its next build either.
    if (state.rights && state.note) state.note.drop();
  }
}

/** The app this run's own create made, once the service answered it: the record is told at the run's end. */
function madeApp({ createdTables }, id) { Object.assign(creationsOf(createdTables), { app: guid(id), appMade: true }); }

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

/**
 * The last checkpoint of a run, finished or stopped: what is still to be said, its publish, and the one warning when that could not be. `send` false: the
 * run ended on a stop after which nothing may be sent, so what is open stays so, and is warned of.
 */
async function finishCreations(callInputs, attemptState, { send = true } = {}) {
  const state = creationsOf(attemptState.createdTables);
  const appKnown = !!attemptState.result.created.app;
  if (state.saved !== state.created.length || (state.open && appKnown) || state.problem || state.unpublished) {
    if (send) await saveCreations(callInputs, attemptState, { last: true });
    else state.problem = state.problem || 'the build stopped first';
  }
  // An account that may not write web resources would meet this in every build, and nothing follows from it: no command reads the list yet. Nothing is said.
  // The first one that reads it must say what such a list lacks.
  if (!state.problem || state.rights || state.warned || typeof callInputs.opts.warn !== 'function') return;
  state.warned = true;
  const list = `The app builder's list of what it created in solution "${attemptState.sol.uniqueName}"${state.place ? ` (web resource ${state.place.name})` : ''}`;
  callInputs.opts.warn(state.unpublished && state.saved === state.created.length
    ? `${list} is saved but not published (${state.problem}); that does not affect your app, and the next build ${state.note ? 'from this folder' : 'that creates something in this solution'} publishes it.`
    : `${list} could not be completed (${state.problem}); that does not affect your app and needs nothing from you.`);
}

/**
 * For a finished build that created nothing itself, where this workspace has a `note` that the record is only saved: publishes it, unless it is published by now.
 * Never throws. What fails stays noted for the next build, and is not said again: the build that left it said it.
 */
async function publishSaved(callInputs, attemptState, note) {
  const owed = note.read();
  if (!owed) return;
  try {
    // A solution made again since has a record of its own.
    if (guid(attemptState.solutionId) && guid(attemptState.solutionId) !== owed.solution) { note.drop(); return; }
    const requests = timedRequests(callInputs, {});
    const place = { ...owed, id: recordId(callInputs.ports.hash.sha256Hex, owed.organization, owed.solution) };
    const nothing = { run: null, at: null, appName: null, created: [] };
    const { record, published } = await write(requests, place, nothing);
    if (!published) await publish(callInputs, requests, place, nothing, record, {});
    note.drop();
  } catch (err) {
    if (err instanceof LeftAlone && err.problem !== 'slow') note.drop(); // not this account's, or not this solution's, to publish
  }
}
module.exports = { claimForApp, finishCreations, madeApp, publishSaved, saveCreations };
