'use strict';
// app.list on a hosted engine: ONE app, looked for by the word a person has for it - its id, its unique name or its display name - drafts included.
// The command line's app.list (app-list.js) lists every app over the host's environment port; a hosted engine runs this file under the same id
// instead (catalog/app.list.json `hostedModule`), so the command line's operation, its description and what it loads stay as they were.
//
// A NATIVE operation, and the first that is bound to no app chosen beforehand: a host opens it to learn which app is meant. It is handed one
// view, a read session that can ask for the apps that word names and for nothing else (transport/app-find-reads.js), and the app it finds is an
// answer, not a permission: a host opens the next operation for that app by its own decision. The search itself is read/saved-app.js.
//
// A list of every app is not offered here yet: a call without `app` is refused.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { findSavedApp } = lazyFunctions(() => require('../read/saved-app.js'));

const MATCHES = Object.freeze(['id', 'uniqueName', 'displayName']);
const MAX_REFERENCE = 256; // longer than any name of an app, so only a mistake is refused by it
// Half of a surrogate pair is no text a URL can carry.
const sendable = (text) => { try { encodeURIComponent(text); return true; } catch { return false; } };

module.exports = {
  id: 'app.list',
  summary: 'Find one model-driven app by its id, unique name or display name, drafts included. Never chooses between two apps of one name.',
  mutates: false,
  native: true,
  views: ['session.read'],
  capabilities: [],
  conditionalCapabilities: [],
  services: ['url'],
  conditionalServices: [],
  uses: ['failure'],
  features: 'none',
  input: {
    type: 'object',
    required: ['app'],
    properties: {
      app: { type: 'string', description: 'the app\'s id, its unique name, or its display name' },
    },
  },
  async run({ input, ports, failure, CODES, copy }) {
    const nothing = (message) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing' });
    if (input.app.trim() === '' || input.app.length > MAX_REFERENCE || !sendable(input.app)) return failure(CODES.INVALID_INPUT, `app is empty, longer than ${MAX_REFERENCE} characters or not well-formed text, so no app was looked for`, { details: { field: 'app' }, safe: { findings: [{ code: 'invalid', path: ['app'] }] } });
    const outcome = await ports.session.read((sessions) => findSavedApp(sessions.app.dataverse, input.app));
    for (const owner of outcome.retained) owner.release();
    if (outcome.status !== 'ok' || outcome.leaks.length || outcome.retained.length || outcome.quarantined.length) {
      if (outcome.status === 'failed' && outcome.error) throw outcome.error;
      return nothing(outcome.status !== 'ok' ? `the read session ended ${outcome.status}` : 'the read session did not close clean, so the search is not answered');
    }
    return copy.owned(outcome.value);
  },
  // The answer (result-schema.js, read/saved-app.js). The names and ids are the environment's, which the caller asked for; a failed read is a reason
  // of the closed list, never its text.
  result: R.object({
    status: R.engine(['found', 'none', 'ambiguous', 'undecided']),
    matchedBy: R.engine(MATCHES),
    app: R.object({ id: R.requested, name: R.requested, uniqueName: R.requested, published: R.boolean, unpublishedChanges: R.boolean }, { always: ['id', 'name', 'uniqueName'] }),
    count: R.count,
    complete: R.boolean,
    candidates: R.list(R.object({ id: R.requested, name: R.requested, uniqueName: R.requested }, { always: ['id', 'name'] })), // one of several may not say its unique name
    why: R.engine(['forbidden', 'failed', 'partial', 'limit', 'changed']),
  }, { always: ['status'], only: { by: 'status', of: { found: ['matchedBy', 'app'], ambiguous: ['matchedBy', 'count', 'complete', 'candidates'], undecided: ['why'] } } }),
};
