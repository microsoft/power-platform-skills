'use strict';
// Keeps the creation record (contract/creation-record.js): the web resource in the app's solution that lists what builds created there.
// Loaded only by a build that created something, or whose workspace still owes the record something, so any other build loads and sends nothing for it.
//
// Its id is derived from the organization and the solution, not looked up by name: the service holds two rows of one name under two ids, but one
// row of an id. Two builds that write the first record at once therefore send the same id, and the service refuses the second. A copy that an
// import brought along has another id, and is never found here.
//
// All of it is sent once the run is finished, so never before the app's create, and nothing of it by a run that stopped:
//   GET   /webresourceset(<id>)?$select=...                       the PUBLISHED layer: its version is the one If-Match is held to
//   GET   /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=...     the saved layer: the content to add to
//   POST  /webresourceset          { webresourceid, name, displayname, description, webresourcetype: 3, content }   with the solution header
//   PATCH /webresourceset(<id>)    { content }   If-Match: the published version
//   POST  /PublishXml              this one web resource
// A create is in both layers at once and needs no publish. The version is read BEFORE the content: a write of another build in between then moves it, and this one
// is refused; the other way round this one would be accepted and the other lost (measured).
//
// WHAT IS SAVED AND NOT PUBLISHED CAN BE LOST: the service was seen to let records fall back to their published content within minutes, for a reason
// that is not known. So the record is published by its own id, never with PublishAllXml, and read back; an export carries the published content too.
//
// The service refuses a publish while another one holds the customization lock (429 0x80071151, 2 of 6 measured beside an app's publish). The record's is then
// sent once more, LOCK_WAIT_MS later. What this workspace's builds made is kept in a file there (state/creation-record-file.js) until it is known to be published,
// and the next build from there brings the record up to it, also when it makes nothing itself.
//
// The record helps a later removal; the build does not need it. So nothing here fails, stops or changes a build: every entry point keeps what goes wrong to
// itself, and what could not be confirmed is one warning. No request of a run's end is sent once LIMIT_MS have passed; one that is out is waited for.
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { creationsOf } = require('../../transport/write-outcome.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { guid, newRecord, parseRecord, withCreations } = require('../../contract/creation-record.js');
const { postPublishXml, saysPublished } = require('../../codec/publish-xml.js');
const { encodeBase64, decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8, decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');
const { CUSTOMIZATION_LOCK_CODES } = require('../../transport/send-hooks.js');
const { serviceFailure } = require('../../transport/retry-policy.js');
const { createCancelController } = require('../../ports/cancel.js');

const TRIES = 3; // writes that another build may win
const LIMIT_MS = 30000; // what the end of a run may take for the record, the wait below included
// The wait before the one second try of a publish the customization lock refused. An app's publish, which was seen to hold it, takes about 7 s.
const LOCK_WAIT_MS = 10000;
const LOCKED = 'something else was being published';
const TOO_LONG = 'it took too long';
const DISPLAY_NAME = 'App builder: list of what it created';
const DESCRIPTION = 'Lists the tables, links between tables, process flows and apps that the app builder created in this solution, so that a later clean-up can tell '
  + 'them from what other people added. No app uses this file. You can delete it: nothing in your apps changes, but a clean-up can then prove less and may ask you more.';

const LEFT_ALONE = Object.freeze({
  damaged: 'the list in the solution is damaged and was left as it is',
  newer: 'the list in the solution was written by a newer version and was left as it is',
  foreign: 'the solution holds a list that is not this solution\u2019s and was left as it is',
  managed: 'the list in the solution is managed and was left as it is',
  other: 'another web resource is in the place of the list, and was left as it is',
  name: 'another web resource has the name of the list, and was left as it is',
  rights: 'this account may not create or change web resources',
});
// What stops the record for the rest of the run, and for later ones until they make something: a try again would meet the same.
class LeftAlone extends Error { constructor(problem) { super(LEFT_ALONE[problem]); this.problem = problem; } }

// A failure told in the words of this module. Any other is the client's own, with an address and a transport's words in it: the maker is told that no answer came.
const listFailure = (message) => Object.assign(serviceFailure(message), { told: true });
const ok = (answer) => !!answer && answer.status >= 200 && answer.status < 300;
const codeOf = (answer) => String((answer && answer.body && answer.body.error && answer.body.error.code) || '').toLowerCase();
const refused = (what, answer) => listFailure(`${what} answered ${(answer && answer.status) || 'nothing'}${codeOf(answer) ? ` ${codeOf(answer)}` : ''}`);

// A UUID (version 8, RFC 9562 section 5.8: the maker's own layout) from a digest: the record's from what it belongs to, and a run's from the first thing it made and when.
// A run draws none from the host: every id a build sends and keeps is then the one it was without the record.
function derivedId({ sha256Hex }, parts) {
  const hex = sha256Hex(JSON.stringify(parts));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// Which organization and solution the run writes to, by id. The run has read both already on the usual path: the sign-in check's WhoAmI and the
// solution step. A run without either (a stage with no solution step) asks once.
async function placeOf({ spec, opts, ports }, { solutionId, sol }, requests) {
  const known = typeof opts.whoAmI === 'function' ? await Promise.resolve().then(() => opts.whoAmI()).catch(() => null) : null;
  const organization = guid(known && known.OrganizationId) || guid(((await requests.get('/WhoAmI()')).body || {}).OrganizationId);
  if (!organization) throw listFailure('the environment did not say which organization it is');
  let solution = guid(solutionId);
  if (!solution) {
    const answer = await requests.get(`/solutions?$select=solutionid&$filter=uniquename eq ${odataFilterLiteral(sol.uniqueName)}`);
    const rows = ok(answer) && answer.body && answer.body.value;
    solution = Array.isArray(rows) && rows.length === 1 ? guid(rows[0].solutionid) : null;
    if (!solution) throw listFailure('the solution could not be read');
  }
  const id = derivedId(ports.hash, ['model-apps-creation-record', 1, organization, solution]);
  return { organization, solution, id, name: `${spec.solution.publisherPrefix}_buildrecord_${id.slice(0, 8)}` };
}

// One layer of the record's row, or null where there is none. Whatever is not the row a build made - by id, name and type - is left alone. The prefix of the
// name is the one its first build had, which need not be this one's.
async function readLayer(requests, place, view = '') {
  const answer = await requests.get(`/webresourceset(${place.id})${view}?$select=webresourceid,name,webresourcetype,content,ismanaged`);
  if (answer && answer.status === 404) return null;
  const row = ok(answer) && answer.body;
  if (!row || guid(row.webresourceid) !== place.id) throw refused('reading the list', answer);
  if (row.webresourcetype !== 3 || !String(row.name).endsWith(`_buildrecord_${place.id.slice(0, 8)}`)) throw new LeftAlone('other');
  if (row.ismanaged !== false) throw new LeftAlone('managed');
  return row;
}

function recordIn(row, place) {
  const { record, problem } = typeof row.content === 'string' ? parseRecord(decodeUtf8(decodeBase64(row.content), UTF8_MODES.REPLACE), place) : { problem: 'damaged' };
  if (problem) throw new LeftAlone(problem);
  return record;
}

// The record in the solution, `{ record, content, version, published }` (`published`: whether what is saved is what is published), or null when there is none.
async function readRecord(requests, place) {
  const live = await readLayer(requests, place);
  if (!live) return null;
  if (typeof live['@odata.etag'] !== 'string') throw listFailure('the version of the list could not be read');
  const saved = await readLayer(requests, place, '/Microsoft.Dynamics.CRM.RetrieveUnpublished()');
  if (!saved) throw listFailure('the list was deleted while it was read');
  return { record: recordIn(saved, place), content: saved.content, version: live['@odata.etag'], published: saved.content === live.content };
}

// Publishes this one web resource, sent once, and reads back that what is published holds every entry. Answers false when the customization lock refused it.
// A publish takes the whole row along: a display name or description somebody changed on it in the meantime goes live as well. That is accepted - it is this file's
// own label, which no app shows; the content is the one just written or expected.
async function publish(requests, place, { entries, run }) {
  const answer = await postPublishXml(requests, `<importexportxml><webresources><webresource>{${place.id}}</webresource></webresources></importexportxml>`);
  if (CUSTOMIZATION_LOCK_CODES.has(codeOf(answer))) return false;
  if (!saysPublished(answer)) throw refused('publishing the list', answer);
  const live = await readLayer(requests, place);
  const record = live && recordIn(live, place);
  if (!record || withCreations(record, entries, run) !== record) throw listFailure('the published list did not read back whole');
  return true;
}

// Brings the record up to `account`'s entries: writes what is missing and publishes it. Answers false when the customization lock refused the publish. What is saved
// already is published only when it is exactly what was sent from here (`account.saved`): anything else is somebody else's draft.
async function bringUp({ sha256Hex }, requests, place, account) {
  let taken = false;
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    const had = await readRecord(requests, place);
    // Refused for the name while this id has no row: another web resource has it.
    if (!had && taken) throw new LeftAlone('name');
    // A saved, unpublished list with other entries is added to and published along: it is another build's that was refused the lock. A hand edit of it goes live with them.
    const next = withCreations(had ? had.record : newRecord(place), account.entries, account.run);
    if (had && next === had.record) {
      if (had.published) return true;
      if (sha256Hex(had.content) !== account.saved) throw listFailure('somebody else changed it and has not published it');
      return publish(requests, place, account);
    }
    const content = encodeBase64(encodeUtf8(JSON.stringify(next, null, 1)));
    // Kept before it is sent: a run can be killed, or its answer lost, in between.
    account.keep(sha256Hex(content));
    const answer = had
      ? await requests.patch(`/webresourceset(${place.id})`, { content }, { headers: { 'If-Match': had.version } })
      : await requests.create('/webresourceset', { webresourceid: place.id, name: place.name, displayname: DISPLAY_NAME, description: DESCRIPTION, webresourcetype: 3, content });
    if (ok(answer)) return had ? publish(requests, place, account) : true;
    if (answer && answer.status === 403) throw new LeftAlone('rights');
    // Another build was first: its row is read, and this build's entries are added to it.
    taken = !had && !!answer && answer.status === 400 && codeOf(answer) === '0x8004f115';
    if (!taken && (!answer || answer.status !== 412)) throw refused('saving the list', answer);
  }
  throw listFailure('other builds kept changing the list');
}

// The requests of the record, none sent after `until` on the host's clock. `create` goes through the solution's client, whose header puts the new row in the
// solution in the same request.
function timedRequests({ sdk, provision, ports }, until) {
  const [plain, inSolution] = [requestClientOf(provision), requestClientOf(sdk)];
  const timed = (send) => async (...args) => {
    if (ports.clock.now() >= until) throw listFailure(TOO_LONG);
    return send(...args);
  };
  return { get: timed((...args) => plain.get(...args)), patch: timed((...args) => plain.patch(...args)), post: timed((...args) => plain.post(...args)), create: timed((...args) => inSolution.post(...args)) };
}

const quietly = (fn) => { try { return fn(); } catch { return undefined; } };

// What the record is to hold of this workspace's builds: what this run created, and what the workspace's file has of earlier ones, each with the app where the run
// knows it by id. `owed`: something of it is not known to be published. `keep(saved)` writes it to the file, with the digest of the content that is about to be sent.
function accountOf({ spec, ports }, attemptState, openFile, solution = guid(attemptState.solutionId)) {
  const state = creationsOf(attemptState.createdTables);
  const { created } = state;
  const appName = spec.app ? appUniqueName(spec) : null;
  // The app's create can have been answered before the step that hands its id on failed.
  const app = guid(attemptState.result.created.app) || (created.find((c) => c.kind === 'app') || { id: null }).id;
  // Both once, when the create is first seen: nothing later fills or changes them.
  for (const c of created) if (!c.at) Object.assign(c, { at: new Date(ports.clock.now()).toISOString(), answeredAt: (state.answered && state.answered.get(c.id)) || null });
  if (created.length && !state.run) state.run = derivedId(ports.hash, ['model-apps-creation-record-run', created[0].id, created[0].at]);
  const own = created.map((c) => ({ ...c, run: state.run, appName, app }));

  const file = openFile(created.length > 0);
  let held = (file && quietly(() => file.read())) || null;
  if (held && solution && held.solution !== solution) { quietly(() => file.drop()); held = null; } // a solution made again since has a record of its own
  const earlier = held ? held.entries.filter((e) => e.appName === appName && !own.some((c) => c.kind === e.kind && c.id === e.id)) : [];
  // Also where somebody else made an app of that name since: the build takes it over as its own, and the record follows the build.
  const named = earlier.map((e) => (app && e.app === null ? { ...e, app } : e));

  const write = (entries, owed, saved) => (file && solution ? quietly(() => file.write({ solution, owed, saved, entries })) === true : false);
  const account = {
    solution, run: state.run, entries: [...named, ...own], saved: held && held.saved, kept: false,
    owed: own.length > 0 || (earlier.length > 0 && (held.owed || named.some((e, i) => e !== earlier[i]))),
    keep(saved = account.saved) { account.saved = saved; account.kept = write(account.entries, true, saved); },
    // It is published. What only waits for its app is kept for the build from here that has it.
    settle() {
      const open = account.entries.filter((e) => e.appName !== null && e.app === null);
      if (open.length) write(open, false, null); else if (file) quietly(() => file.drop());
    },
    drop() { account.kept = false; if (file) quietly(() => file.drop()); },
  };
  return account;
}

/** Keeps what the run has created so far in the workspace, once a step has made something, and when the run stops. Sends nothing, never throws. */
function keepCreations(callInputs, attemptState, openFile) {
  quietly(() => {
    const state = creationsOf(attemptState.createdTables);
    if (state.kept === state.created.length) return;
    accountOf(callInputs, attemptState, openFile).keep();
    state.kept = state.created.length;
  });
}

/**
 * The end of a finished run: the record is brought up to what this run created and what earlier ones from this workspace left open, and one warning says when that
 * could not be confirmed. Never throws.
 * @param {(create: boolean) => object | undefined} openFile the workspace's file (steps.js recordFileOf)
 */
async function finishCreations(callInputs, attemptState, openFile) {
  try {
    const { ports: { clock, hash }, opts } = callInputs;
    let account = accountOf(callInputs, attemptState, openFile);
    if (!account.owed) return;
    account.keep();
    let place;
    let problem = LOCKED;
    try {
      const until = clock.now() + LIMIT_MS;
      const requests = timedRequests(callInputs, until);
      place = await placeOf(callInputs, attemptState, requests);
      if (!account.solution) {
        // A stage with no solution step: the file is judged, and kept, now that the solution's id is known.
        account = accountOf(callInputs, attemptState, openFile, place.solution);
        if (!account.owed) return;
        account.keep();
      }
      let done = await bringUp(hash, requests, place, account);
      // What is saved is looked at again after the wait, and written again where it was lost: unpublished is when the service was seen to lose it, and a publish sent
      // again was measured to put old content live.
      if (!done && clock.now() + LOCK_WAIT_MS < until) {
        await clock.sleep(LOCK_WAIT_MS, { cancel: createCancelController().signal });
        done = await bringUp(hash, requests, place, account);
      }
      if (done) { account.settle(); return; }
    } catch (err) {
      const leftAlone = err instanceof LeftAlone;
      if (leftAlone) account.drop();
      // An account that may not write web resources would meet this in every build, and nothing follows from it: no command reads the list yet. Nothing is said.
      // The first one that reads it must say what such a list lacks.
      if (leftAlone && err.problem === 'rights') return;
      problem = err && (leftAlone || err.told) ? err.message : 'a request for it got no answer';
    }
    // A build that made nothing does not repeat what the one that did has said.
    if (!creationsOf(attemptState.createdTables).created.length || typeof opts.warn !== 'function') return;
    opts.warn(`The app builder's list of what it created in solution "${attemptState.sol.uniqueName}"${place ? ` (web resource ${place.name})` : ''} could not be confirmed (${problem}): `
      + `entries may be missing from it. That does not affect your app.${account.kept ? ' The next build from this folder tries again.' : ''}`);
  } catch { /* the build's own result is what counts */ }
}

module.exports = { finishCreations, keepCreations };
