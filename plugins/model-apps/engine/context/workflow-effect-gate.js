'use strict';
// The workflow effect gate, with its context passed explicitly (see host/workflow-effect-context.js for the rules it
// enforces; they are unchanged). What differs from the Node module:
//   - no AsyncLocalStorage: the context of an effect is the object `openWorkflowEffect(effect)` returns, and a request
//     carries it as the `workflowEffect` facet of its scope (engine/context/request-scope.js). The Node host may still
//     supply an ambient lookup (`ambient()`), which is how host/workflow-effect-context.js keeps its old exports;
//   - no Node built-ins: hashing, fresh tokens, byte decoding and URL parsing come from the host, so the module runs in
//     a bare V8 context.

const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');

const MISMATCH = 'managed-workflow-effect-mismatch';
// A store's refusal to note an outcome the explicit fence asked it to note only for a dispatch that is no longer the
// record's (host/managed-bindings.js noteEffectOutcome with `expect`): the reply came too late to settle anything.
const OUTCOME_STALE = 'managed-effect-outcome-stale';
const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
const UNCERTAIN = new Set(['dispatching', 'unconfirmed']);
// The state a `state` effect asks for, as the workflow row's statecode/statuscode pair.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/workflow#statecode-choicesstates
const WORKFLOW_STATES = Object.freeze({
  Draft: Object.freeze({ statecode: 0, statuscode: 1 }),
  Active: Object.freeze({ statecode: 1, statuscode: 2 }),
});

function mismatch(message) {
  return Object.assign(new Error(message), { code: MISMATCH });
}

function headerValue(headers, name) {
  for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === name) return v == null ? null : String(v);
  return null;
}

// A record (and then its context) carrying a private ingress: the mark and the dispatch-qualified note of ITS one send go
// through that ingress instead of the gate's store, so they carry the claim of the invocation that made it
// (engine/build/managed-lifecycle.js `keyed.effect`). A private field, never a table: only this module can read one,
// a `#x in` check runs no trap of a Proxy, and a plain record - an ordinary replay of the same descriptor - carries none.
class KeyedEffect {
  #ingress;
  constructor(fields, ingress) { Object.assign(this, fields); this.#ingress = ingress; }
  static ingressOf(x) { return x !== null && typeof x === 'object' && #ingress in x ? x.#ingress : null; }
}
const keyedWorkflowEffect = (record, ingress) => Object.freeze(new KeyedEffect(record, Object.freeze({ ...ingress })));

/** The context of one persisted effect: a frozen copy of the record and the count of sends it has spent. */
function openWorkflowEffect(effect) {
  const ctx = { effect: Object.freeze({ ...effect, request: Object.freeze({ ...effect.request }) }), sends: 0 };
  const ingress = KeyedEffect.ingressOf(effect);
  return ingress ? new KeyedEffect(ctx, ingress) : ctx;
}

/** The workflow-effect context a request's scope carries, or null. */
const workflowEffectOf = (scope) => (scope && scope.workflowEffect) || null;

// The parts of a `$batch` body (OData multipart/mixed, change sets nested in it), e.g.:
//   --batch_1
//   Content-Type: multipart/mixed; boundary=changeset_1
//
//   --changeset_1
//   Content-Type: application/http
//   Content-Transfer-Encoding: binary
//   Content-ID: 1
//
//   PATCH https://contoso.crm.dynamics.com/api/data/v9.2/workflows(<id>) HTTP/1.1
//   Content-Type: application/json
//   If-Match: W/"3"
//
//   {"statecode":1,"statuscode":2}
//   --changeset_1--
//   --batch_1--
// The body is read strictly, because a part the gate cannot read is a part it cannot account for:
//   - the first non-blank line opens the batch (`--<boundary>`), and the batch must end with its close delimiter
//     (`--<boundary>--`); a delimiter is a line that is exactly one of those, so a body line that merely starts with
//     `--` is body;
//   - each part's MIME headers run to the first blank line. A `multipart/mixed` part is a change set: its content is
//     a nested batch with its own boundary, and nothing else. An `application/http` part's content is one request: a
//     request line (`METHOD url HTTP/1.x`), its headers to the next blank line, and the rest is its body. A part of
//     any other type, a request line the gate does not know, a part with no request, or a batch with no part at all is
//     an error;
//   - text after the outer close delimiter is ignored only when it is blank.
// Answers { parts, error }: `error` names the first thing that could not be read, and then `parts` is not to be used.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api
// and the multipart grammar of https://www.rfc-editor.org/rfc/rfc2046#section-5.1.1
const REQUEST_LINE = /^(GET|HEAD|POST|PATCH|PUT|DELETE)\s+(\S+)\s+HTTP\/1\.[01]$/i;

function parseBatchText(rawBody, headerBoundary = null) {
  const text = String(rawBody == null ? '' : rawBody);
  const lines = text.split(/\r?\n/);
  const parts = [];
  const fail = (error) => ({ parts: [], error });
  const blank = (l) => l.trim() === '';

  // Read the multipart body in lines[from, to) whose boundary is `boundary`; answers an error string or null.
  function readMultipart(from, to, boundary, outer) {
    let i = from;
    while (i < to && blank(lines[i])) i += 1;
    if (i >= to) return 'the batch has no part';
    const open = /^--(\S+?)\s*$/.exec(lines[i]);
    if (!open || open[1].endsWith('--')) return 'the batch does not open with a boundary line';
    if (boundary !== null && open[1] !== boundary) return 'the batch opens with another boundary than its content type names';
    const b = open[1];
    const delim = `--${b}`;
    const close = `--${b}--`;
    let start = i + 1;
    let closedAt = -1;
    const segments = [];
    for (let j = start; j < to; j += 1) {
      // trimEnd, not /\s+$/: that pattern restarts at every white space character of a run inside the line and scans to
      // the run's end, so a long run costs the square of its length. Both remove the same characters (ECMAScript
      // WhiteSpace and LineTerminator, which is what \s matches).
      const l = lines[j].trimEnd();
      if (l === delim) { segments.push([start, j]); start = j + 1; } else if (l === close) { segments.push([start, j]); closedAt = j; break; }
    }
    if (closedAt < 0) return 'the batch has no close delimiter';
    for (let j = closedAt + 1; j < to; j += 1) if (!blank(lines[j])) return outer ? 'text follows the close delimiter' : 'a change set holds more than its parts';
    for (const [s, e] of segments) {
      const headers = {};
      let k = s;
      for (; k < e && !blank(lines[k]); k += 1) {
        const c = lines[k].indexOf(':');
        if (c <= 0) return 'a part header is not a header';
        headers[lines[k].slice(0, c).trim().toLowerCase()] = lines[k].slice(c + 1).trim();
      }
      const type = (headers['content-type'] || '').toLowerCase();
      if (/^multipart\/mixed\b/.test(type)) {
        const nested = /boundary="?([^";]+)"?/i.exec(headers['content-type']);
        if (!nested) return 'a change set names no boundary';
        const err = readMultipart(k + 1, e, nested[1].trim(), false);
        if (err) return err;
        continue;
      }
      if (!/^application\/http\b/.test(type)) return `a part is ${type || 'untyped'}, not a request or a change set`;
      let r = k + 1;
      while (r < e && blank(lines[r])) r += 1;
      if (r >= e) return 'a part holds no request';
      const m = REQUEST_LINE.exec(lines[r].trim());
      if (!m) return 'a part\'s request line is not one the gate reads';
      const reqHeaders = {};
      let h = r + 1;
      for (; h < e && !blank(lines[h]); h += 1) {
        const c = lines[h].indexOf(':');
        if (c <= 0) return 'a request header is not a header';
        reqHeaders[lines[h].slice(0, c).trim()] = lines[h].slice(c + 1).trim();
      }
      parts.push({ method: m[1].toUpperCase(), url: m[2], headers: reqHeaders, body: lines.slice(h + 1, e).join('\n').trim() || null });
    }
    return null;
  }

  const error = readMultipart(0, lines.length, headerBoundary, true);
  if (error) return fail(error);
  if (parts.length === 0) return fail('the batch has no request');
  return { parts, error: null };
}

const isRead = (method) => method === 'GET' || method === 'HEAD';

// The fields that say what an effect is: everything but its progress (state, dispatchToken). An absent optional field
// reads as null, as the store writes it.
const DESCRIPTOR = ['token', 'attemptToken', 'baseGeneration', 'family', 'key', 'rowId', 'effect', 'request', 'desiredSha256', 'desiredState', 'expectedVersion'];
const descriptor = (e) => Object.fromEntries(DESCRIPTOR.map((k) => [k, e[k] === undefined ? null : e[k]]));

function uncertainRows(store) {
  const rows = new Set();
  for (const e of store.snapshot().envelope.workflowEffects) if (UNCERTAIN.has(e.state)) rows.add(e.rowId);
  return rows;
}

/**
 * The gate functions over host capabilities.
 * @param {{ sha256Hex(text: string): string, newToken(): string, decodeText(raw: unknown): string, pathnameOf(url: string): string|null }} host
 *   `pathnameOf` answers the path of `url` resolved against any base (null when it is not a URL).
 */
function createWorkflowEffectKit(host) {
  for (const f of ['sha256Hex', 'newToken', 'decodeText', 'pathnameOf']) {
    if (!host || typeof host[f] !== 'function') throw new TypeError(`createWorkflowEffectKit: host.${f} is required`);
  }

  /** The sha256 a `create` or `body` effect records as `desiredSha256`: of the canonical JSON of the request body. */
  const requestBodySha256 = (body) => host.sha256Hex(canonicalJson(body));

  function parseJson(raw) {
    if (raw == null) return null;
    const s = host.decodeText(raw);
    if (!s.trim()) return null;
    try { return JSON.parse(s); } catch { return undefined; }
  }

  // The Web API path after the version segment: `https://contoso.crm.dynamics.com/api/data/v9.2/workflows(...)` -> `workflows(...)`.
  function apiPath(url) {
    const p = host.pathnameOf(url);
    if (p === null) return null;
    const m = /\/api\/data\/v\d+(?:\.\d+)?\/(.*)$/i.exec(p);
    return decodeURIComponent(m ? m[1] : p.replace(/^\//, ''));
  }

  const keyOf = (raw) => normalizeGuid(String(raw).replace(/^workflowid=/i, ''));

  /**
   * Classify one mutation against the frozen workflow shapes. Answers { shape, row, body } for a workflow mutation
   * that is one of them, { shape: null, row } for one that touches a workflow row in another way (row may be null), or
   * null for a request that touches no workflow row. `body` is the parsed JSON body (undefined when not JSON).
   */
  function classify(method, url, rawBody) {
    const p = apiPath(url);
    if (p === null) return { shape: null, row: null };
    const body = parseJson(rawBody);
    let m = /^workflows\(([^)]*)\)\/Microsoft\.Dynamics\.CRM\.(CreateProcessWithWfomJson|UpdateProcessWithWfomJson)$/i.exec(p);
    if (m) {
      const row = body && body.Entity ? normalizeGuid(body.Entity.workflowid) || null : null;
      if (method !== 'POST' || keyOf(m[1]) !== ZERO_GUID) return { shape: null, row };
      return { shape: /^Create/i.test(m[2]) ? 'rule-create' : 'rule-update', row, body };
    }
    if (/^workflows$/i.test(p)) {
      const row = body ? normalizeGuid(body.workflowid) || null : null;
      return method === 'POST' ? { shape: 'bpf-create', row, body } : { shape: null, row };
    }
    m = /^workflows\(([^)]*)\)(\/.*)?$/i.exec(p);
    if (m) {
      const row = keyOf(m[1]) || null;
      return method === 'PATCH' && !m[2] ? { shape: 'workflow-patch', row, body } : { shape: null, row };
    }
    return null;
  }

  const parseBatch = (rawBody, headerBoundary = null) => parseBatchText(rawBody == null ? rawBody : host.decodeText(rawBody), headerBoundary);
  /** The request parts of a `$batch` body, or [] when it cannot be read whole (see parseBatch). */
  const batchParts = (rawBody) => parseBatch(rawBody).parts;

  // Does the classified mutation `c` (with its If-Match) carry out the effect `effect` exactly?
  function matches(effect, c, ifMatch) {
    if (!c || !c.shape) return 'it is not one of the workflow write shapes';
    if (c.shape !== effect.request.shape) return `it is a ${c.shape}, not the effect's ${effect.request.shape}`;
    if (c.row !== effect.rowId) return 'it targets another workflow row';
    if (effect.effect === 'state') {
      const want = WORKFLOW_STATES[effect.desiredState];
      const keys = c.body && typeof c.body === 'object' ? Object.keys(c.body).sort() : null;
      if (!want || !keys || keys.join(',') !== 'statecode,statuscode' || c.body.statecode !== want.statecode || c.body.statuscode !== want.statuscode) {
        return 'its body is not exactly the state the effect asks for';
      }
    } else if (c.body === undefined || c.body === null || requestBodySha256(c.body) !== effect.desiredSha256) {
      return 'its body is not the one the effect records';
    }
    if ((effect.expectedVersion || null) !== (ifMatch || null)) return 'its If-Match is not the version the effect records';
    return null;
  }

  /**
   * The gate the client asks before each request (`deps.workflowEffectGate` of createAzHttpClient). `store` is the
   * managed binding handle (host/managed-bindings.js) that holds the effects. The context of a request is its scope's
   * `workflowEffect` facet; `ambient`, when given, is asked for one only when the request carries none. `newToken`, when given,
   * mints this gate's dispatch tokens instead of the kit's: a caller that shares one kit keeps drawing its tokens from its own
   * source (engine/transport/run-transport.js mints them from its entropy port, the library's other gates from theirs).
   * @param {{ store: object, ambient?: () => object|null, newToken?: () => string }} options
   */
  function createWorkflowEffectGate({ store, ambient = null, newToken = null } = {}) {
    if (!store || typeof store.snapshot !== 'function') throw new TypeError('createWorkflowEffectGate: a managed binding store is required');

    function refuseUncertain(rows, what) {
      const uncertain = uncertainRows(store);
      for (const row of rows) {
        if (row && uncertain.has(row)) throw mismatch(`${what} was not sent: an earlier change of workflow ${row} may have been sent and is not yet confirmed`);
      }
    }

    // The mutations a request carries, each classified with its If-Match: the request itself, or the change parts of a
    // `$batch`. `error` (and no parts) when a batch cannot be read whole.
    function mutationsOf(m, url, body, headers) {
      const isBatch = m === 'POST' && apiPath(url) === '$batch';
      if (!isBatch) return { isBatch, parts: [{ c: classify(m, url, body), ifMatch: headerValue(headers, 'if-match') }] };
      const ct = headerValue(headers, 'content-type');
      const declared = ct ? /boundary="?([^";]+)"?/i.exec(ct) : null;
      const parsed = parseBatch(body, declared ? declared[1].trim() : null);
      if (parsed.error) return { isBatch, error: parsed.error };
      return { isBatch, parts: parsed.parts.filter((x) => !isRead(x.method)).map((x) => ({ c: classify(x.method, x.url, x.body), ifMatch: headerValue(x.headers, 'if-match') })) };
    }

    // The record of `token` as the store holds it now, or null.
    const recordOf = (token) => store.snapshot().envelope.workflowEffects.find((e) => e.token === token) || null;
    const late = [];
    const attemptPending = (effect, attempt) => !!attempt && attempt.family === effect.family && attempt.key === effect.key && attempt.baseGeneration === effect.baseGeneration;

    return {
      screen({ method, url, body, headers, scope } = {}) {
        const m = String(method || 'GET').toUpperCase();
        if (isRead(m)) return null;
        const ctx = workflowEffectOf(scope) || (ambient ? ambient() : null);
        const { isBatch, error, parts } = mutationsOf(m, url, body, headers);
        if (error) {
          // A batch the gate cannot read whole is refused inside a context: it could carry any write. Outside one,
          // the legacy client keeps sending what it always sent, unless a row's earlier write is uncertain - then
          // a batch whose rows cannot be listed may touch that row, so it is refused too.
          const why = `a $batch was not sent: ${error}`;
          if (ctx) throw mismatch(`${why}, so it cannot be held to the ${ctx.effect.effect} of ${ctx.effect.family} "${ctx.effect.key}"`);
          if (uncertainRows(store).size > 0) throw mismatch(`${why}, and a workflow's earlier change may have been sent and is not yet confirmed`);
          return null;
        }

        if (!ctx) {
          // Legacy: unchanged, but for a row whose outcome is unknown.
          refuseUncertain(parts.map((x) => x.c && x.c.row), `a ${m} of a workflow`);
          return null;
        }
        // A `$batch` of reads only is a read: it passes inside a context as a GET does.
        if (isBatch && parts.length === 0) return null;

        // The context is a copy; the persisted record is the authority. The context must be that record - every field
        // that says what the effect is, who owns it and which row it changes - and the request is matched against the
        // record, never against the copy, so a context altered after it was persisted sends nothing.
        const what = `the ${ctx.effect.effect} of ${ctx.effect.family} "${ctx.effect.key}"`;
        const snap = store.snapshot().envelope;
        const effect = snap.workflowEffects.find((e) => e.token === ctx.effect.token);
        if (!effect) throw mismatch(`${what} was not sent: no persisted effect has its token`);
        if (canonicalJson(descriptor(ctx.effect)) !== canonicalJson(descriptor(effect))) throw mismatch(`${what} was not sent: its context is not the persisted effect`);
        const attempt = snap.attempts.find((a) => a.token === effect.attemptToken);
        if (!attemptPending(effect, attempt)) {
          throw mismatch(`${what} was not sent: its attempt is no longer pending at that generation`);
        }
        if (!attempt.root || attempt.root.id !== effect.rowId) throw mismatch(`${what} was not sent: it changes another row than its attempt's root`);
        if (parts.length !== 1) throw mismatch(`a request inside ${what} was not sent: it carries ${parts.length} changes, and the effect is one`);
        if (ctx.sends > 0) throw mismatch(`a second change inside ${what} was not sent: the effect is sent once`);
        const why = matches(effect, parts[0].c, parts[0].ifMatch);
        if (why) throw mismatch(`a request inside ${what} was not sent: ${why}`);
        refuseUncertain([effect.rowId], `${what}`);
        if (effect.state !== 'definitely-unsent') throw mismatch(`${what} was not sent: its record is not waiting to be sent`);
        ctx.sends += 1;
        const conditional = parts[0].ifMatch !== null;
        // The dispatch token this handle's mark recorded: the explicit fence (engine/gates/gate-run.js) holds the send to
        // it, never to a token read back from the record, which another dispatch may have replaced.
        let minted = null;
        // `expect` - `{ dispatchToken }` - is given by the explicit fence: the store then notes the outcome only while that
        // dispatch is still the record's and its attempt still pending (host/managed-bindings.js noteEffectOutcome), so a
        // late reply cannot overwrite what a newer dispatch or a later note recorded. The ambient route gives none, and
        // calls the store as it always has - except for a 412 (below).
        // A keyed context's mark and dispatch-qualified notes go through its own ingress; nothing else of the gate does.
        const ingress = KeyedEffect.ingressOf(ctx);
        const note = (outcome, expect) => (expect === undefined
          ? store.noteEffectOutcome(effect.token, outcome)
          : (ingress || store).noteEffectOutcome(effect.token, outcome, expect));
        // A 412 on the ambient route is noted for the dispatch this handle marked. Without that, a 412 that came back after
        // the dispatch was already marked unconfirmed (another handle read the answer as lost) or after a newer dispatch
        // would reopen the effect as definitely-unsent, and a later run would send the change a second time although the
        // first may have been applied. Such a 412 is for a dispatch the record no longer holds: the store refuses it as
        // stale, nothing is written, and it is kept as evidence (`lateAnswers`) - the answer still reaches the caller.
        // A 412 that is for the record's current dispatch is noted exactly as before. The other outcomes (unconfirmed)
        // are unchanged: noting a possibly-sent write as unconfirmed again cannot make it be sent.
        const noteNoStart = (expect) => {
          if (expect !== undefined || minted === null) return note('definite-no-start', expect);
          const keepLate = (error) => {
            if (!error || error.code !== OUTCOME_STALE) throw error;
            late.push(Object.freeze({ token: effect.token, status: 412, dispatchToken: minted }));
            return undefined;
          };
          let result;
          try {
            result = store.noteEffectOutcome(effect.token, 'definite-no-start', { dispatchToken: minted });
          } catch (error) {
            return keepLate(error);
          }
          // A store over a remote records port answers a promise; its stale refusal arrives as a rejection.
          return result && typeof result.then === 'function' ? result.then((value) => value, keepLate) : result;
        };
        return {
          // The store's answer is handed back (a store over a remote records port answers a promise), so the client waits for the mark.
          dispatching() {
            minted = newToken !== null ? newToken() : host.newToken();
            return (ingress || store).markEffectDispatching(effect.token, minted);
          },
          get dispatchToken() { return minted; },
          answered(res, expect) {
            const status = res && Number.isInteger(res.statusCode) ? res.statusCode : res && Number.isInteger(res.status) ? res.status : null;
            if (!res || res.error || status === null) return note('unconfirmed', expect);
            // A success stays dispatching until a fresh read proves it (confirmEffect). A 412 to a conditional write is
            // the service saying the version did not match, so the write was not applied: the effect is recorded unsent
            // again (a later plan may send it at the new version, under a new context; this one has spent its send).
            // Every other answer - a 5xx, a 429, any other refusal - may sit in front of a write that ran, so it is
            // unconfirmed and never sent again.
            // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
            if (status >= 200 && status < 300) return undefined;
            if (status === 412 && conditional) return noteNoStart(expect);
            return note('unconfirmed', expect);
          },
        };
      },
      /**
       * The 412 answers this gate's ambient sends received for a dispatch the record no longer held (it had been marked
       * unconfirmed, or replaced): `{ token, status, dispatchToken }` each, the dispatch being the one the answer was for,
       * in arrival order. Evidence only - none of them changed the record.
       */
      lateAnswers: () => late.slice(),
      /** The record of the effect `token` as the store holds it now (its state and dispatch token), or null. */
      effectRecord: (token) => {
        const record = recordOf(token);
        return record ? { state: record.state, dispatchToken: record.dispatchToken === undefined ? null : record.dispatchToken } : null;
      },
      /**
       * Asked again at each physical handoff of a request this gate screened (engine/gates/gate-run.js), with what leaves:
       * throws when it may no longer leave. `own` - `{ token, dispatchToken, effect }` - is the dispatch a send handle
       * marked for it (the token its mark minted) and the effect it was screened as: it leaves only while that dispatch is
       * what the record holds, the record is still that effect, its attempt is still pending with the effect's row as its
       * root, and no other change of that row may have been sent and is not yet confirmed. Any other mutation is held
       * again to the universal rule, which the state of the store may have changed since the screen: no change of a
       * workflow row whose earlier write may have been sent and is not yet confirmed.
       */
      recheck({ method, url, body, headers } = {}, own = null) {
        const m = String(method || 'GET').toUpperCase();
        if (isRead(m)) return;
        if (own) {
          const snap = store.snapshot().envelope;
          const effect = snap.workflowEffects.find((e) => e.token === own.token);
          const what = effect ? `the ${effect.effect} of ${effect.family} "${effect.key}"` : 'a workflow effect';
          if (!effect || effect.state !== 'dispatching' || typeof own.dispatchToken !== 'string' || effect.dispatchToken !== own.dispatchToken) {
            throw mismatch(`${what} was not sent: its record is no longer the dispatch it was marked for`);
          }
          if (!own.effect || canonicalJson(descriptor(own.effect)) !== canonicalJson(descriptor(effect))) {
            throw mismatch(`${what} was not sent: its record is no longer the effect it was screened as`);
          }
          const attempt = snap.attempts.find((a) => a.token === effect.attemptToken);
          if (!attemptPending(effect, attempt)) {
            throw mismatch(`${what} was not sent: its attempt is no longer pending at that generation`);
          }
          if (!attempt.root || attempt.root.id !== effect.rowId) throw mismatch(`${what} was not sent: it changes another row than its attempt's root`);
          if (snap.workflowEffects.some((e) => e.token !== effect.token && e.rowId === effect.rowId && UNCERTAIN.has(e.state))) {
            throw mismatch(`${what} was not sent: another change of workflow ${effect.rowId} may have been sent and is not yet confirmed`);
          }
          return;
        }
        const { error, parts } = mutationsOf(m, url, body, headers);
        if (error) {
          if (uncertainRows(store).size > 0) throw mismatch(`a $batch was not sent: ${error}, and a workflow's earlier change may have been sent and is not yet confirmed`);
          return;
        }
        refuseUncertain(parts.map((x) => x.c && x.c.row), `a ${m} of a workflow`);
      },
    };
  }

  return { requestBodySha256, apiPath, classify, parseBatch, batchParts, createWorkflowEffectGate };
}

module.exports = { MISMATCH, OUTCOME_STALE, WORKFLOW_STATES, headerValue, openWorkflowEffect, keyedWorkflowEffect, workflowEffectOf, createWorkflowEffectKit };
