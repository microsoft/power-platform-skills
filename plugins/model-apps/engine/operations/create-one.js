'use strict';
// One engine-owned create with intent before send, over the journal port — the recovery shape a lost answer needs.
//
// A create whose answer is lost (the server committed the row and the reply never arrived) leaves the engine unable to
// tell "not made" from "made" by itself. Two things make it decidable after a restart:
//   1. the row's id is chosen by the client and is deterministic for the artifact (`idOf(key)`), so the row can be read
//      by id, and — for a kind whose duplicate-id refusal is proven — a re-send under the same id cannot make a second
//      row;
//   2. the intent to send — that id and the hash of the content — is DURABLE before the request leaves. A row found at
//      the id with no recorded intent is someone else's (or an earlier engine's that never recorded it): it is never
//      adopted, only reported.
//
// Journal value (schema 2; engine/journal/entry-state.js is the one reader of it and says what each state means):
//   { schemaVersion: 2, kind, id, expectedSha256, entity, phase, refusedEarlier?, dispatches: [{ n, op, at, status, by?, refused? }] }
// Phases: begun -> sending -> created -> publish-dispatched -> published, and sending -> abandoned (a run gave up a
// create every request of which was refused) -> sending again when a later run plans it. Each request this entry puts
// on the wire is recorded as a dispatch BEFORE it is sent, and stays `outstanding` until evidence specific to THAT
// request discharges it — its own answer, a read of the row for a create of a proven kind, or a person. Re-sending never forgets an earlier
// request: it may still be in flight, and the entry is not settled until each one is discharged.
//
// What it does with what it reads:
//   - an entry it does not understand (a phase, schema, member or kind it does not know) holds: it is never read as
//     finished and never overwritten;
//   - which kinds may be sent, and which may be re-sent when the row is absent, comes from the register by kind
//     (engine/contract/resend-policy.js) — never from the caller. A kind the register does not hold is refused before
//     anything is sent;
//   - a first create whose answer is not a success and whose row is absent answers `unknown` (not "retry"): the request
//     may still arrive, and the record stays at `sending`;
//   - a publish whose answer was lost holds until a person attests it. Reading the published layer cannot discharge it:
//     another writer's publish shows the same content, and the delayed request, when it lands, publishes whatever draft
//     is saved then.
//
// Authority: just before every send — the first create, a recovery re-send, and every publish — the operation asks the
// journal `mayDispatch(scope)` (engine/ports/journal.js). On the run record that refuses a process whose run was taken
// over by a newer process. This stops NEW sends only: a request already on the wire cannot be recalled by losing
// authority, which is why it stays recorded as outstanding.
//
// The journal must be durable: on a journal that loses its records at a restart (memory), recovery is impossible, so
// the operation refuses before it dispatches anything.
//
// The rows read back are compared with the body sent, so the environment port must hand back the row in its declared
// shape: the platform stamps some content (a view's own id into its fetchxml), which the port maps out with
// engine/contract/platform-stamps.js — otherwise a view's create and publish are never proven and the record holds.

const { canonicalJson } = require('../contract/canonical.js');
const { createPolicyFor } = require('../contract/resend-policy.js');
const { JOURNAL_NOT_DURABLE, journalError } = require('../ports/journal.js');
const {
  CREATE_ONE_PREFIX, CREATE_ONE_SCHEMA, JSON_CODEC_VERSION, MAX_CREATE_DISPATCHES, MAX_PUBLISH_DISPATCHES, classifyEntry,
} = require('../journal/entry-state.js');

const SCHEMA_VERSION = CREATE_ONE_SCHEMA;
const OPTIONS = ['journal', 'environment', 'idOf', 'sha256Hex', 'now', 'kind', 'register'];

// Whether a failed request's answer came from the server. A 4xx other than 408 is the server refusing THIS request: it
// is no longer in flight. A 5xx or 408 is a gateway or the server giving up on waiting, a timeout or a dropped
// connection (no status) is the client giving up: in each the request may still be queued, so it stays outstanding.
const answeredByServer = (e) => Boolean(e) && Number.isInteger(e.status) && e.status >= 400 && e.status < 500 && e.status !== 408;

/**
 * @param {{
 *   journal: import('../ports/journal.js').Journal,
 *   environment: {
 *     create(id: string, body: object): Promise<void>,          // rejects when the answer is not a success (or was lost)
 *     readSaved(id: string): Promise<object | null>,            // the saved (unpublished) layer of the row, null when absent
 *     readPublished(id: string): Promise<object | null>,        // the published layer, null when never published
 *     publish(entity: string): Promise<void>,
 *   },
 *   idOf(key: string): string,
 *   sha256Hex(text: string): string,
 *   now(): number,              // the host's clock, recorded with each dispatch
 *   kind: string,               // a clientIds kind of the create register; decides retry eligibility
 *   register?: object,          // the register to read it from (a test's own; defaults to the shipped one)
 * }} deps
 */
function createOneOperation(deps) {
  for (const k of Object.keys(deps)) {
    if (!OPTIONS.includes(k)) {
      throw new TypeError(`create-one does not take ${k}: whether a create may be re-sent is read from the create register by kind, never passed by a caller`);
    }
  }
  const { journal, environment, idOf, sha256Hex, now, kind, register } = deps;
  const policy = createPolicyFor(kind, register);
  if (typeof now !== 'function') throw new TypeError('create-one needs the host clock (now) to record when each request was sent');
  const contentSha = (body, row) => sha256Hex(canonicalJson(Object.fromEntries(Object.keys(body).sort().map((k) => [k, row[k]]))));

  return async function ensure({ key, entity, body }) {
    if (!journal.durable) {
      throw journalError(JOURNAL_NOT_DURABLE, `the create of ${key} needs a journal that outlives a restart to recover a lost answer; nothing was sent`);
    }
    if (typeof journal.mayDispatch !== 'function') throw new TypeError('create-one needs a journal that answers mayDispatch before each send');
    const scope = `${CREATE_ONE_PREFIX}${key}`;
    const id = idOf(key);
    const expectedSha256 = contentSha(body, body);
    const intent = { schemaVersion: SCHEMA_VERSION, kind, id, expectedSha256, entity };
    const held = (reason) => ({ status: 'held', reason, id });

    const begun = await journal.begin(scope, { ...intent, phase: 'begun', dispatches: [] });
    let record = begun.record;
    const known = classifyEntry(scope, JSON_CODEC_VERSION, record.value, register);
    if (known.state === 'unknown') return { status: 'held', reason: `the journal holds an entry this engine does not understand (${known.reason}); it is left as it is`, record: record.value };
    const v0 = record.value;
    if (v0.kind !== kind || v0.id !== id || v0.expectedSha256 !== expectedSha256 || v0.entity !== entity) {
      return { status: 'held', reason: 'the journal holds another intent for this key', record: v0 };
    }
    const value = () => record.value;
    // Every move of the record is compare-and-set from the revision this engine read: another engine that moved it
    // first wins, and this one stops rather than act on a phase it no longer holds.
    const write = async (next) => {
      const r = await journal.replace(scope, record.revision, next);
      if (!r.ok) throw Object.assign(new Error(`the record of ${key} was moved by another engine`), { code: 'CREATE_ONE_CONTENDED' });
      record = { revision: r.revision, value: next };
    };
    const withDispatches = (phase, map) => ({ ...value(), phase, dispatches: value().dispatches.map(map) });
    const outstandingCreates = () => value().dispatches.filter((d) => d.op === 'create' && d.status === 'outstanding');

    switch (value().phase) {
      case 'begun':
      case 'abandoned':
        // Nothing this record sent made anything (begun: nothing was sent; abandoned: every request was refused). A row at
        // the id now was not made by it: report it, never adopt it.
        if (await environment.readSaved(id)) return held('a row exists at the deterministic id and no intent to create it was recorded');
        return dispatchCreate();
      case 'sending': return resumeSending();
      case 'created': return dispatchPublish();
      case 'publish-dispatched': return resumePublish();
      case 'published': return { status: 'published', id };
      default: return held(`the journal holds a phase this engine does not understand (${JSON.stringify(value().phase)})`);
    }

    // Record the request, check authority, then send. The dispatch is durable before the request leaves; if the check
    // refuses, the dispatch stays recorded as outstanding although nothing was sent — the safe direction.
    // A refused request of the same operation changed nothing and carries no evidence: it is folded into the count
    // (engine/journal/entry-state.js), so refusals never fill the entry's bounded list.
    async function dispatch(op, phase) {
      const kept = value().dispatches.filter((d) => !(d.op === op && d.refused));
      const refusedEarlier = (value().refusedEarlier || 0) + value().dispatches.length - kept.length;
      const n = refusedEarlier + kept.length + 1;
      await write({ ...value(), ...(refusedEarlier ? { refusedEarlier } : {}), phase, dispatches: [...kept, { n, op, at: now(), status: 'outstanding' }] });
      await journal.mayDispatch(scope);
      try {
        await (op === 'create' ? environment.create(id, body) : environment.publish(entity));
        return { n, answer: 'success' };
      } catch (e) {
        return { n, answer: answeredByServer(e) ? 'refused' : 'unknown', status: e && e.status };
      }
    }

    async function dispatchCreate() {
      const unrefusedCreates = value().dispatches.filter((d) => d.op === 'create' && !d.refused);
      if (unrefusedCreates.length >= MAX_CREATE_DISPATCHES) return capped('create', unrefusedCreates);
      const { n, answer, status } = await dispatch('create', 'sending');
      if (answer === 'success') {
        // This request made the row with the intended content, so any earlier create still in flight can only meet a
        // row at its id — bounded by the row for a kind whose duplicate refusal is proven, an open question otherwise.
        const mark = (d) => (d.n === n ? { ...d, status: 'answered' } : d);
        const earlier = outstandingCreates().filter((d) => d.n !== n);
        if (earlier.length && !policy.resendWhenAbsent) {
          await write(withDispatches('sending', mark));
          return held(`the row is made, and earlier create request(s) ${earlier.map((d) => `#${d.n}`).join(', ')} may still arrive; this kind's refusal of a second create under the id is not proven`);
        }
        await write(withDispatches('created', (d) => (d.n === n ? { ...d, status: 'answered' } : d.status === 'outstanding' && d.op === 'create' ? { ...d, status: 'row-bounded' } : d)));
        return dispatchPublish();
      }
      if (answer === 'refused' && policy.answersAreEvidence) {
        await write(withDispatches('sending', (d) => (d.n === n ? { ...d, status: 'answered', refused: status } : d)));
      }
      const row = await environment.readSaved(id);
      if (row) return rowFound(row);
      if (answer === 'refused' && policy.answersAreEvidence && !outstandingCreates().length) {
        return held(`the create was refused (${status}) and no row is at the id; nothing is in flight, and the next run sends it again`);
      }
      return { status: 'unknown', reason: 'no row at the id yet; the create may still be in flight, and the record stays at sending', id };
    }

    // The row is at the id: it holds the intended content or it does not. Outstanding creates are discharged by it
    // only for a kind whose duplicate refusal is proven (row-bounded); for any other kind they stay open and hold.
    async function rowFound(row) {
      if (contentSha(body, row) !== expectedSha256) return held('the row at the deterministic id does not hold the intended content');
      const open = outstandingCreates();
      if (open.length && !policy.resendWhenAbsent) {
        return held(`the row is at the id, and create request(s) ${open.map((d) => `#${d.n}`).join(', ')} may still arrive; this kind's refusal of a second create under the id is not proven`);
      }
      await write(withDispatches('created', (d) => (d.op === 'create' && d.status === 'outstanding' ? { ...d, status: 'row-bounded' } : d)));
      return dispatchPublish();
    }

    async function resumeSending() {
      const row = await environment.readSaved(id);
      if (row) return rowFound(row);
      if (outstandingCreates().length && !policy.resendWhenAbsent) {
        return held('no row at the id yet, and the earlier create may still be in flight; it is not sent again for a kind whose duplicate-id refusal is not proven');
      }
      // Absent, and either nothing is in flight (every earlier create was refused) or this kind's duplicate-id refusal
      // is proven: whichever of a late request and this re-send arrives second is refused, so at most one row results.
      return dispatchCreate();
    }

    async function dispatchPublish() {
      const unrefusedPublishes = value().dispatches.filter((d) => d.op === 'publish' && !d.refused);
      if (unrefusedPublishes.length >= MAX_PUBLISH_DISPATCHES) return capped('publish', unrefusedPublishes);
      const { n, answer, status } = await dispatch('publish', 'publish-dispatched');
      if (answer === 'unknown') {
        return held('a publish was dispatched and its answer was lost; it may still arrive, so it is not sent again, and it holds until a person attests it');
      }
      // The answer is written before anything else may fail: a read-back that throws after it leaves an entry a later
      // run settles by content, where an unwritten answer would leave a request only a person can attest.
      await write(withDispatches('publish-dispatched', (d) => (d.n === n ? { ...d, status: 'answered', ...(answer === 'refused' ? { refused: status } : {}) } : d)));
      if (answer === 'refused') {
        return held(`the publish was refused (${status}); nothing is in flight, and the next run publishes again`);
      }
      const published = await environment.readPublished(id);
      if (published && contentSha(body, published) === expectedSha256) {
        await write({ ...value(), phase: 'published' });
        return { status: 'published', id };
      }
      return held('the publish was answered, and the published layer does not show the intended content');
    }

    // The bound counts every request of the operation the server did not refuse: one that may still arrive, one bounded
    // by a row or attested, or one answered with a success that did not prove the content. Refusals never count.
    function capped(op, counted) {
      return held(`the ${op} was not sent again: ${counted.length} ${op} request(s) for this row were not refused by the server (${counted.map((d) => `#${d.n} (${d.status})`).join(', ')}), and that is as many as one entry may hold`);
    }

    async function resumePublish() {
      const open = value().dispatches.filter((d) => d.op === 'publish' && d.status === 'outstanding');
      if (open.length) {
        return held(`publish request(s) ${open.map((d) => `#${d.n}`).join(', ')} may still arrive; the published layer cannot tell their effect from another writer's, so this holds until a person attests them`);
      }
      const published = await environment.readPublished(id);
      if (published && contentSha(body, published) === expectedSha256) {
        await write({ ...value(), phase: 'published' });
        return { status: 'published', id };
      }
      return dispatchPublish();
    }
  };
}

module.exports = { createOneOperation, SCHEMA_VERSION };
