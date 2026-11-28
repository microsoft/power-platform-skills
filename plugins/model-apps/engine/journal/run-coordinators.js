'use strict';
// Taking a run's coordinators at admission, and the environment SENTINEL.
//
// A run that publishes everything must exclude every other run, and every other run must exclude it — without making
// two admissions that share no scope refuse each other. A version write on one environment row would do the first and
// break the second (whichever set commits second fails its condition and is sent again). So the environment has two
// rows that are never both live:
//   the sentinel  `environment:open`          present while no run publishes everything;
//   the holder    `environment:publish-all`   names the run that publishes everything, else free.
// Every ordinary admission carries `PATCH sentinel If-Match: *` — a condition on EXISTENCE, not on a version, so two
// ordinary admissions both commit (the service serializes them on the row lock and neither is refused). A run that
// publishes everything deletes the sentinel (`If-Match: *`) and takes the holder in its own admission set, after a
// complete read showed no coordinator held; it recreates the sentinel when it releases the holder. An ordinary
// admission whose set reaches the service after that delete fails its sentinel part (404) and names the holder.
// Every admission that committed before the delete is a coordinator the publish-all run's post-commit complete read
// finds, and that run then cancels its own admission.

const I = require('./intent.js');
const { ROW_CODES, errorCodeOf } = require('./dataverse-rows.js');
const { RUN_VERSION, CODES, runError, unknown, decodeBody, isStr } = require('./run-plan.js');

const SENTINEL_SCOPE = 'environment:open';
const coordBody = (scope, holder) => ({ v: RUN_VERSION, schema: 'coord', scope, holder, obligations: [] });
/**
 * A coordinator is read only through this check. Its holder is written twice — the group column (what a filter
 * finds) and the body's `holder` — and both are written in the same request, so they always agree: a coordinator whose
 * column is empty while its body names a run (or the reverse), whose stored tuple is not its scope, or whose
 * obligations have no holder, is not evidence of anything and holds. It is never read as free. (The service stores an
 * empty string column as null, so an empty group reads as '' or null: both mean no holder.)
 */
function checkCoord(c) {
  if (!c) return c;
  const b = decodeBody('coord', c.body);
  let tuple;
  try { tuple = JSON.parse(c.tuple); } catch { tuple = null; }
  if (!Array.isArray(tuple) || tuple.length !== 2 || tuple[0] !== 'coord' || !isStr(b.scope) || tuple[1] !== b.scope) throw unknown('coord', 'scope', b.scope);
  if (b.holder !== null && !isStr(b.holder)) throw unknown('coord', 'holder', b.holder);
  if ((c.group || null) !== b.holder) throw unknown('coord', 'holder', { column: c.group === undefined ? null : c.group, body: b.holder });
  if (!Array.isArray(b.obligations) || b.obligations.some((x) => !isStr(x)) || (b.obligations.length && !b.holder)) throw unknown('coord', 'obligations', b.obligations);
  return c;
}
/** Every coordinator, each through the same check (a complete, paged read: see dataverse-rows.js `list`). */
const readAllCoords = async (rows) => (await rows.listAll('coord')).map(checkCoord);
const sentinelCreate = (rows) => rows.createRequest('coord', { tuple: ['coord', SENTINEL_SCOPE], group: '', body: coordBody(SENTINEL_SCOPE, null) });

/**
 * One admission set: `runRequest` first, then the environment part(s), then each of `own` coordinators in canonical
 * order. Answers the committed change-set answer; throws RUN_EXISTS, RUN_SCOPE_HELD (naming the holder),
 * RUN_RECORD_UNKNOWN (the sentinel and the holder disagree) or RUN_ADMIT_FAILED.
 */
async function takeCoordinators({ rows, runId, runRequest, scopes, readCoord, heldBy }) {
  const exclusive = scopes.includes(I.ENVIRONMENT_SCOPE);
  const own = scopes.filter((s) => s !== I.ENVIRONMENT_SCOPE);
  const holderHeld = async () => {
    const env = await readCoord(I.ENVIRONMENT_SCOPE);
    return env && env.group && env.group !== runId ? env : null;
  };
  for (let tries = 0; tries < 6; tries += 1) {
    if (exclusive) {
      const other = (await readAllCoords(rows)).find((c) => c.group && c.group !== runId);
      if (other) throw heldBy(other.body && other.body.scope, other);
    }
    let sentinel = await readCoord(SENTINEL_SCOPE);
    let env = await readCoord(I.ENVIRONMENT_SCOPE);
    if (!sentinel) {
      if (env && env.group && env.group !== runId) throw heldBy(I.ENVIRONMENT_SCOPE, env);
      if (env) throw runError(CODES.RUN_RECORD_UNKNOWN, 'the environment sentinel is missing while no run holds the environment; the coordinators hold until they are repaired', { scope: SENTINEL_SCOPE });
      // First use: provision both rows in one set; a concurrent first use fails one of its keys, and both re-read. The
      // answer settles nothing either way — a lost or refused one included — because the read that follows is what
      // counts: both rows are there (whoever made them), or neither is and the loop tries again. A set held in the
      // network that lands later fails on the keys this read found.
      try { await rows.changeSet([sentinelCreate(rows), rows.createRequest('coord', { tuple: ['coord', I.ENVIRONMENT_SCOPE], group: '', body: coordBody(I.ENVIRONMENT_SCOPE, null) })]); } catch { /* read again below */ }
      sentinel = await readCoord(SENTINEL_SCOPE);
      env = await readCoord(I.ENVIRONMENT_SCOPE);
      if (!sentinel || !env) continue;
    }
    // Both rows are made in one set, so a sentinel without the environment coordinator is a damaged record or a read
    // that is behind. An ordinary admission needs only the sentinel; an exclusive one would take a row it cannot see.
    if (exclusive && !env) throw runError(CODES.RUN_RECORD_UNKNOWN, 'the environment coordinator is missing while its sentinel is there; the coordinators hold until they are repaired', { scope: I.ENVIRONMENT_SCOPE });
    const coordRequests = [];
    for (const scope of own) {
      const c = await readCoord(scope);
      if (c && c.group) {
        if (c.group === runId) throw runError(CODES.RUN_EXISTS, `run ${runId} was already admitted; resume it instead`);
        throw heldBy(scope, c);
      }
      const body = coordBody(scope, runId);
      coordRequests.push(c ? rows.updateRequest('coord', c.id, c.etag, { group: runId, body }) : rows.createRequest('coord', { tuple: ['coord', scope], group: runId, body }));
    }
    const star = { 'If-Match': '*' };
    const envParts = exclusive
      ? [rows.updateRequest('coord', env.id, env.etag, { group: runId, body: coordBody(I.ENVIRONMENT_SCOPE, runId) }), { ...rows.deleteRequest('coord', sentinel.id), headers: star }]
      : [rows.updateRequest('coord', sentinel.id, '*', { group: '' })];
    // An admission that loses its answer (a cut connection, an unreadable or unframed answer) may have committed, or
    // may still commit while held in the network; nothing this process holds can tell. It is not retried here: the
    // caller resumes (a takeover of the run row, if the set committed, also stales a copy still in flight) or, when no
    // run row exists, admits again — the run row's key refuses whichever of two copies lands second.
    let answer;
    try { answer = await rows.changeSet([runRequest, ...envParts, ...coordRequests]); } catch (e) { answer = { lost: e }; }
    if (answer.lost || answer.unreadable || (!answer.ok && !answer.failed)) {
      throw runError(CODES.RUN_ADMIT_UNKNOWN, `the admission of run ${runId} lost its answer; resume the run, or admit it again if it has no run row`, { resumable: true, cause: answer.lost || null });
    }
    if (answer.ok) return answer;
    const cid = answer.failed ? Number(answer.failed.contentId) : 0;
    const code = answer.failed ? errorCodeOf(answer.failed.body) : null;
    if (cid === 1 && code === ROW_CODES.KEY_VIOLATION) throw runError(CODES.RUN_EXISTS, `run ${runId} was already admitted; resume it instead`, { answer });
    if (cid >= 2 && cid < 2 + envParts.length) {
      // The environment moved between the read and the set: a run took (or released) it. Read again.
      const holder = await holderHeld();
      if (holder) throw heldBy(I.ENVIRONMENT_SCOPE, holder);
      continue;
    }
    if (cid >= 2 + envParts.length) {
      const scope = own[cid - 2 - envParts.length];
      const c = await readCoord(scope);
      throw runError(CODES.RUN_SCOPE_HELD, `${scope} was taken by run ${c && c.group ? c.group : '(unknown)'} while this run was admitted`, { scope, holder: c ? c.group : null });
    }
    throw runError(CODES.RUN_ADMIT_FAILED, `admission was refused: ${answer.status} ${code || ''}`, { answer });
  }
  throw runError(CODES.RUN_ADMIT_FAILED, 'the environment coordinators kept moving: six admissions in a row were overtaken');
}

module.exports = { takeCoordinators, sentinelCreate, checkCoord, readAllCoords, SENTINEL_SCOPE };
