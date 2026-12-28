'use strict';
// When an unnamed `apps.js create` keeps a record, and what a rerun of it does with one. The name the SDK chooses for such an app (a suffix drawn
// at random) is the one fact the command line cannot give again, so a run that stopped part-way through could otherwise only make a second app.
//
//   <config>/model-apps/app-create/<sha256 of the request>.json   (host/create-intent-store.js recordPath)
//
// The request is the environment, the name, the solution, the pages, the description and whether it publishes: the same command line is the same
// record. A FIRST run (no record there) creates through a ledger (host/app-create-ledger.js) that writes the record at the app's POST and removes it
// once the create is proved finished, or proved to have made nothing; any other ending leaves it. A LATER run (a record there) sends nothing the
// SDK would: it reads the record and the environment and finishes the create from the record (engine/features/app/create-resume.js), or stops
// with the record's path. A record whose presence cannot be told stops too - it is never taken for "no record".
//
// Beside what scripts/apps.js says a create prints, such a create prints two answers of its own, each with exit 1:
//   { "ok": false, "code": "APP_CREATE_REFUSED", "error": ..., "written": false, "stage": "create", "uniqueName": ..., "sitemapId": ..., "left": ..., ... }
//       it was refused here before its app was sent (refusedUnsent): nothing was written to the environment
//   { "ok": false, "code": "APP_CREATE_UNRESOLVED", "error": ..., "record": "<path>" }
//       what this run, or an earlier one of the same command, wrote could not be proved: nothing more was sent, and the record is kept
const { recordPath, checkBeforeClearing } = require('./create-intent-store.js');
const { lookup, createJournal, openJournal } = require('./app-create-journal.js');
const { createLedger, requestConflict, serviceIn } = require('./app-create-ledger.js');
const { fold } = require('../../engine/features/app/create-reconcile.js');
const { resumeCreate, resultOf } = require('../../engine/features/app/create-resume.js');
const { markWriteOnce } = require('../../engine/transport/push-result.js');
const { dataverseOrigin } = require('../../engine/contract/dataverse-origin.js');

const UNIQUE_NAME_HINT = 'To create a different app, pass --unique-name.';

/**
 * The record of a request: the same command line is the same file, whatever the case of its ids and of its solution's name or a trailing '/' on
 * the URL. Every spelling host/app-create-ledger.js REQUEST_BINDING takes for the same request must name the same file: a rerun that did not find
 * the record would make a second app. (A solution's unique name is letters, digits and underscores, which the platform finds in any case.)
 */
function recordFileOf(input) {
  return recordPath('app-create', {
    env: String(input.env).toLowerCase().replace(/\/+$/, ''),
    name: input.name,
    solution: String(input.solution).toLowerCase(),
    pageIds: input.pageIds.map((id) => String(id).toLowerCase()),
    description: input.description || '',
    publish: Boolean(input.publish),
  });
}

const unresolved = (file, why, known) => ({ ok: false, code: 'APP_CREATE_UNRESOLVED', error: `${why} ${checkBeforeClearing(file, known)} ${UNIQUE_NAME_HINT}`, record: file });
const parsed = (body) => {
  if (typeof body !== 'string') return body;
  try { return JSON.parse(body); } catch { return body; }
};

// Whether a folded record `m` is this invocation's, before anything is read or sent for it: null, or what is not. The record's file is named by
// the request, environment included, but its checksum is its own. A record whose service root names another origin than the one this command
// was given is not this create's, and this invocation's token is never sent there: the recorded root must be the canonical origin of `env`
// (engine/contract/dataverse-origin.js) exactly, then the API root - `https://contoso.crm.dynamics.com/api/data/v9.0` under
// `--env https://contoso.crm.dynamics.com` - so a host in other letter case, with a port, credentials or a path is not. Its request-borne leaves
// must be this request's (host/app-create-ledger.js requestConflict, the derivations the first run made the record with).
function ingressConflict(m, env, input) {
  if (!serviceIn(m.service, dataverseOrigin(env))) return `names the service root ${m.service}, which is not in the environment ${env}`;
  const other = requestConflict(m, input);
  return other ? `does not match this command: ${other.why}` : null;
}

// A rerun: the recorded create finished from its record, through the host's client the SDK would have used (never through the SDK). `env` is
// the environment this invocation was given (and its token is for), as scripts/apps.js made it canonical, and `input` its request: a record
// that is not theirs (ingressConflict) is neither read from nor sent to.
async function recover(make, file, env, input) {
  const opened = await openJournal(file);
  // Nothing is wrong with a record that could not be checked in time, so nobody is sent to clear it: that would make the second app it is there to prevent.
  if (opened.late) {
    return { ok: false, code: 'APP_CREATE_UNRESOLVED', error: `The record of an earlier run of this create could not be used: ${opened.stop}. This run sent nothing and kept the record (${file}). Run the same command again.`, record: file };
  }
  if (opened.stop !== undefined) return unresolved(file, `The record of an earlier run of this create could not be used: ${opened.stop}.`, 'present');
  const { journal, lines } = opened;
  let m;
  try { m = fold(lines).manifest; } catch (e) {
    journal.close();
    return unresolved(file, `The record of an earlier run of this create could not be read: ${(e && e.message) || e}.`, 'present');
  }
  // Every branch - a next attempt, a resume, a finished create whose record is only being removed - passes here before the client is made.
  const conflict = ingressConflict(m, env, input);
  if (conflict) {
    journal.close();
    return unresolved(file, `The record of an earlier run of this create ${conflict}.`, 'present');
  }
  // The client the SDK's own reads go through, as its transport view hands it to a wrapper first (engine/transport/sdk-session.js transportView).
  const seen = [];
  make().withTransport((t) => { seen.push(t); return t; });
  const client = seen[0];
  const read = async (path) => {
    const answer = await client.get(`${m.service}${path}`);
    return { status: answer.status, body: parsed(answer.body) };
  };
  const send = (req) => (req.method === 'DELETE' ? client[req.call](req.url, markWriteOnce(req.options)) : client[req.call](req.url, req.body, markWriteOnce(req.options)));
  const r = await resumeCreate({ lines, append: (payload) => journal.append(payload), read, send });
  if (!r.done) {
    journal.close();
    return unresolved(file, r.unresolved, 'present');
  }
  const retired = journal.retire();
  if (!retired.ok) return unresolved(file, `The create finished, but its record could not be removed: ${retired.why}.`, 'present');
  return r.result;
}

// A create refused here before its app was sent (host/app-create-ledger.js `first`: its app is not the one it read and chose, or its record is
// another run's or could not be made whole). The app's POST is a create's first write and every later one was refused too, so nothing was
// written. The refusal reaches the SDK as that POST's failure, and its own line for a POST with no answer cannot tell this apart: "a write was
// sent and its answer was lost or ambiguous". Its line is not printed; the code says who refused, and the message why. What the read-back
// would have the user look for, or could not read, is left out: nothing of this create is there to find.
function refusedUnsent(result, why) {
  const { lookFor, readBackError, ...facts } = result;
  return { ...facts, code: 'APP_CREATE_REFUSED', error: `The create stopped before its app was sent: ${why}. Nothing was written.`, written: false, left: { app: false, sitemap: false } };
}

// A first run's ending: the record goes only when what it says proves the create finished, or proves it made nothing.
function finish(ledger, file, result) {
  const { mode, journal, lines, why, stopped, recordFailed } = ledger.state();
  // No record: the create was refused before its first write was sent, or it ran unrecorded or never came to a write - then what the SDK says of
  // it stands, an app POST whose answer was lost included.
  if (!journal) return stopped && result && result.ok === false ? refusedUnsent(result, why) : result;
  let s = null;
  try { s = fold(lines); } catch { /* judged below as not proved */ }
  const settled = s && !s.pending && !s.conflict;
  const finished = settled && mode !== 'halted' && s.next === null && !s.rollback;
  const madeNothing = settled && !s.rollback && (s.ops.get('app') || {}).disposition === 'N';
  if (finished || madeNothing) {
    const retired = journal.retire();
    if (!retired.ok) return unresolved(file, `The create ended, but its record could not be removed: ${retired.why}.`, 'present');
    return result;
  }
  journal.close();
  // The SDK ended on a failure of its own (its rollback included), no write of it was refused here and every line its record was given was
  // written: its own line is printed, as it was before records existed, and the record is kept for the rerun. A create stopped by its record -
  // an uncertain role or setting the SDK would have gone past, a write the record cannot account for - or one whose record could not take a
  // line says so instead, with the record's path: what that record holds is not what the platform does.
  if (result && result.ok === false && !stopped && !recordFailed) return result;
  return unresolved(file, `The create stopped before it was proved finished${why ? `: ${why}` : ''}.`, 'present');
}

/**
 * The create's environment port (engine/contract/app-create-ports.js) with its record kept: `base` the port as the entry makes it, `input` the
 * request. Only the methods whose facts the record needs are wrapped; each still does what it did.
 */
function recordedPorts(base, input) {
  const file = recordFileOf(input);
  let ledger = null;
  const noted = (name, fn) => async (...args) => {
    const value = await fn(...args);
    if (ledger) ledger.note(name, value);
    return value;
  };
  return {
    ...base,
    randomHex: (...args) => { const v = base.randomHex(...args); if (ledger) ledger.note('hex', v); return v; },
    newId: (...args) => { const v = base.newId(...args); if (ledger) ledger.note('newId', v); return v; },
    readViewPins: noted('pins', base.readViewPins),
    withThrowawaySdk: (env, fn) => {
      const there = lookup(file);
      if (there.state === 'indeterminate') return Promise.resolve(unresolved(file, `Whether an earlier run of this create left a record could not be told (${there.reason}).`, 'unconfirmed'));
      if (there.state === 'present') return base.withThrowawaySdk(env, (make) => recover(make, file, env, input));
      ledger = createLedger({ input, file, createJournal, origin: dataverseOrigin(env) });
      return base.withThrowawaySdk(env, async (make) => finish(ledger, file, await fn((...a) => make(...a).withTransport(ledger.wrap))));
    },
  };
}

module.exports = { recordedPorts, recordFileOf, recover, ingressConflict, finish, resultOf };
