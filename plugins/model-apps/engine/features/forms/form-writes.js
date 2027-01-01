'use strict';
// What one run of a build sends for its forms, for the verify it ends with. Made, for each attempt, only where a verify follows (build/apply-body.js),
// and kept on the attempt's own sessions while it runs (build/writer/steps.js). Pure.

// A write of a form as the session's client is handed it, and the body of it: an object, or its JSON text. E.g.
//   POST  https://<org>/api/data/v9.0/systemforms                     { "formid": "<id>", "name": "Ticket", "formxml": "<form>...</form>", ... }
//   PATCH https://<org>/api/data/v9.0/systemforms(<id>)?$select=...   { "formxml": "<form>...</form>" }     or, without FormXML, { "isdefault": true }
const FORM_ROW = /\/systemforms\(([0-9a-f-]{36})\)(?:\?[^/]*)?$/i;
const FORM_WRITE = Object.freeze({ __proto__: null, post: /\/systemforms(?:\?[^/]*)?$/i, patch: FORM_ROW, patchRaw: FORM_ROW, put: FORM_ROW });
function formBodyOf(body) {
  const { formid, formxml } = (typeof body === 'string' ? JSON.parse(body) : body) || {};
  return { formid, formxml: formxml === undefined ? undefined : String(formxml) };
}
// What an answer says of the write. These refusals came before that send of it ran - but the client may have sent the same write before, and an earlier send whose answer
// was lost may have run. So a refusal counts only with the client's own account of its sends, which it keeps on the body of a failure (transport/http-client.js
// HTTP_SEND_HISTORY):   { sends: 2, earlierAmbiguous: true }
// It says nothing of the last send itself: a 429 refuses that one only as the service protection limits' own answer, which the client tells from any other by the one rule
// it has (transport/answer-evidence.js isServiceProtectionRefusal).
// No account, or one that is in doubt, and any other answer that is no success - a conflict, a timeout, a server's error, none at all - leaves open whether it ran.
const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const REFUSED = new Set([400, 401, 403, 404, 413]);
function outcomeOf(answer) {
  const { status, body } = answer || {};
  if ([200, 201, 204].includes(status)) return 'saved';
  const sends = body !== null && typeof body === 'object' ? body[SEND_HISTORY] : undefined;
  const before = REFUSED.has(status) || (status === 429 && require('../../transport/answer-evidence.js').isServiceProtectionRefusal({ statusCode: status, body }));
  return before && sends && sends.earlierAmbiguous === false ? 'refused' : 'lost';
}
// A create that left the id to the service: { formid } in the answer, or   OData-EntityId: https://<org>/api/data/v9.0/systemforms(<id>)
function createdIdOf(answer) {
  const headers = (answer && answer.headers) || {};
  const entity = headers[Object.keys(headers).find((name) => name.toLowerCase() === 'odata-entityid')];
  return (answer && answer.body && answer.body.formid) || (FORM_ROW.exec(String(entity)) || [])[1];
}

/**
 * What ONE run of the build sent for each form the spec lists, for the verify that run ends with: the FormXML of every request that left, as it left
 * (`hear`, which the session calls for each write: transport/sdk-session.js REFUSED_WRITES), and what became of it. So it is never what a copy held before
 * a push, and a form's roles, its order and the pages put on it are seen like any other write: each sends the whole form. Nothing is read or asked for it,
 * the XML is looked into only when verify asks (`of`), and a request it cannot read takes the verdict on that run's forms, never the request.
 *   hear(verb, args, sent)       a write as it is sent and the promise of its answer, which is answered as it is: what is noted of it is noted before the
 *                                 caller's own reaction to it, and nothing that fails here reaches the write
 *   heard(verb, args)            the note by itself; answers what to call with the answer, or with undefined for none
 *   leftOut(def, part, name, why, said)  the build could not put a part on (`part`: a kind of form-parts.js KEY); `said`: it told the maker so
 *   bind(index, def, id)        the form at `spec.forms[index]` is the row `id`
 *   of(index)                   undefined where no FormXML of it was saved, else { id, leftOut: Map(key -> { why, said }) } with either `unreadable` or
 *                                 keys       what the last saved FormXML carried
 *                                 earlier    what any saved one carried
 *                                 uncertain  a later write of it was sent and its answer was lost, so the form may hold that one
 */
function createFormWrites() {
  const sent = [];
  const left = new Map();
  const bound = new Map();
  let failed = false;
  const idOf = (id) => String(id === undefined || id === null ? '' : id).toLowerCase().replace(/[{}]/g, '');
  const note = (run) => { try { return run(); } catch { failed = true; return undefined; } };
  const heard = (verb, args) => note(() => {
    const at = FORM_WRITE[verb] && FORM_WRITE[verb].exec(String(args[0]));
    if (!at) return undefined;
    const write = { ...formBodyOf(args[1]), outcome: 'lost' };
    if (write.formxml === undefined) return undefined; // it is made the default, renamed, switched on: nothing of what is on it
    write.id = idOf(at[1] || write.formid);
    sent.push(write);
    return (answer) => note(() => {
      write.outcome = outcomeOf(answer);
      if (!write.id) write.id = idOf(createdIdOf(answer));
    });
  });
  return Object.freeze({
    heard,
    hear: (verb, args, answer) => {
      const answered = heard(verb, args);
      if (answered) note(() => { Promise.resolve(answer).then(answered, () => answered(undefined)); });
      return answer;
    },
    leftOut: (def, part, name, why, said) => { if (!left.has(def)) left.set(def, []); left.get(def).push({ part, name, why, said }); },
    bind: (index, def, id) => { bound.set(index, { def, id: idOf(id) }); },
    of: (index) => {
      const form = bound.get(index);
      if (!form) return undefined;
      const writes = sent.filter(({ id, outcome }) => id === form.id && outcome !== 'refused');
      if (!failed && !writes.some(({ outcome }) => outcome === 'saved')) return undefined;
      const { KEY, readFormParts } = require('./form-parts.js'); // for the verify, not for the build
      const state = { id: form.id, leftOut: new Map((left.get(form.def) || []).map(({ part, name, ...rest }) => [KEY[part](name), rest])), keys: new Set(), earlier: new Set(), uncertain: false };
      for (const { outcome, formxml } of writes) {
        if (outcome !== 'saved') { state.uncertain = true; continue; }
        const parts = readFormParts(formxml);
        if (!parts.ok) return { ...state, unreadable: true };
        Object.assign(state, { keys: parts.keys, uncertain: false });
        for (const key of parts.keys) state.earlier.add(key);
      }
      return failed ? { ...state, unreadable: true } : state;
    },
  });
}

module.exports = { createFormWrites };
