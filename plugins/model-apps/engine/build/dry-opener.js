'use strict';
// The build root's dry create: the JSON body the SDK's push would send to create one view, chart or dashboard, worked out over a
// throwaway workspace of the lease's own and never sent. The recipe - load the draft, push it, keep the first write as a snapshot
// and check it is one create of the row - is create-request-body.js `captureCreateBody`, the one the ambient route runs too. It
// and the throwaway workspace reach the root as the host's `readers` part `dryCreate` (engine-build-parts.js), so the root's own
// modules reach no file system; this module owns what is left to an opener:
//   - what the workspace's SDK is made with: the language and solution header of the SDK whose push is predicted - fixed by the
//     root, never a caller; the part makes it in a fresh workspace for each call and ends it, then removes it, once;
//   - the one path to the service: the lease's own GET-only client (apply-lease-ports.js `readerClient`), so each metadata read is
//     an ordinary gated, evidenced read of the lease. The push's write never reaches it: the recipe's client keeps it and stops the
//     push, so it spends no write budget, admission, physical attempt, dispatch mark, journal entry, receipt or send epoch, and
//     neither consults nor satisfies a create pin or the publication barrier;
//   - the call's lifetime: a task of the lease (registered before anything is allocated, so the lease's finish joins it before it
//     releases anything else), refused once the lease is no longer the one being worked, and never answering a body once it is;
//   - the store: with none latched there is no protected create to predict, so a call is refused `protected-store-missing` before
//     its draft is read, a workspace is made or a GET is sent. The capability is still handed: absence is never signalled by
//     leaving it out (create-request-body.js reads an absent dry create as the ambient route).

const { normalizeGuid } = require('../contract/reconcile-common.js');
const { TERMINAL_CODES } = require('../gates/build-ports.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

const DRY_KINDS = Object.freeze(['view', 'chart', 'dashboard']);
// The families a create pin holds (create-run.js createMaterialisedHook `families`): the collection and key the pinned create POST
// names, as the default route's stable creates name them. A dashboard is never pinned.
const PIN_FAMILIES = Object.freeze({
  view: Object.freeze({ collection: 'savedqueries', idField: 'savedqueryid' }),
  chart: Object.freeze({ collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid' }),
});
const PIN_KINDS = Object.freeze(Object.keys(PIN_FAMILIES));
const DRY_CODES = Object.freeze({ REFUSED: 'dry-create-refused' });
const refused = (why) => Object.assign(new Error(`no create body was worked out: ${why}`), { code: DRY_CODES.REFUSED });
const storeMissing = () => Object.assign(new Error('no create body was worked out: the managed binding store is not latched'), { code: TERMINAL_CODES.STORE_MISSING });

// What the throwaway SDK is made with, read from the SDK whose push is predicted exactly as create-request-body.js
// `expectedCreateBody` reads the build's SDK: its language when it has one, its solution header only when it names a solution
// (an SDK made with none sends no header, and neither does its prediction), and its environment, which must be the pinned one.
const origin = (url) => url.replace(/\/+$/, '').toLowerCase();
function predictedOf(sdk, env) {
  const conn = sdk && requestClientOf(sdk);
  if (!conn || typeof conn.instanceUrl !== 'string' || origin(conn.instanceUrl) !== origin(env)) throw refused('the SDK whose create is predicted is not connected to the build\'s environment');
  const languageCode = sdk.languageCode;
  const solution = conn.solutionUniqueName;
  return Object.freeze({
    ...(typeof languageCode === 'number' || typeof languageCode === 'string' ? { languageCode } : {}),
    ...(typeof solution === 'string' && solution ? { solutionUniqueName: solution } : {}),
  });
}

/**
 * The dry creates of one lease.
 *
 * @param {object} parts
 * @param {string} parts.env - the build's pinned Dataverse origin
 * @param {() => Error|null} parts.closed - the lease's refusal once it is no longer the one being worked (lease-finishing,
 *   lease-finished, WRITE_ROOT_CLOSED), else null
 * @param {(name: string, fn: () => Promise<unknown>) => Promise<unknown>} parts.task - registers a task the lease's finish joins
 * @param {() => object|null} parts.store - the store the build latched, read at each call
 * @param {((predicted: object, kind: string, id: string, artifact: object) => Promise<object>)|null} parts.capture - the
 *   `readers` part's dry create made over the lease's GET-only Web API path; null when the host composed no readers, and then a
 *   call is refused after its other checks, before anything is read or made
 * @returns {Readonly<{dryFor: (binding: {kinds: string[], sdk: object, id?: string}) => (kind: string, id: string, artifact: object) => Promise<object>}>}
 *   `dryFor` is the root's alone: it fixes the kinds a recipient may work out, the SDK whose push is predicted and, for a recipient
 *   bound to one declared create, its row. What it answers is a frozen function with no members, for that recipient only.
 *   `pinFor` (below) is the root's pin of its own view and chart creates.
 */
function createDryOpener({ env, closed, task, store, capture } = {}) {
  if (typeof env !== 'string' || typeof closed !== 'function' || typeof task !== 'function' || typeof store !== 'function' || (capture !== null && typeof capture !== 'function')) {
    throw new TypeError('createDryOpener: the environment, the lease\'s refusal, its task, the latched store and its dry create are required');
  }

  async function workOut(kind, id, artifact, predicting) {
    const options = predictedOf(predicting, env);
    let body;
    try {
      // The part was made over the lease's own fenced GET path: a read the push makes once the lease's ingress has closed is
      // refused there, unsent.
      body = await capture(options, kind, id, artifact);
    } catch (error) {
      // A push whose read was refused by its closing lease fails with the SDK's own wrapping of that refusal: the lease's own
      // refusal is the answer then, as it is below for a push that finished anyway.
      throw closed() || error;
    }
    // Worked out after the lease stopped being the one worked is not handed on: what it answers would outlive the lease.
    const why = closed();
    if (why) throw why;
    return body;
  }

  function dryFor({ kinds, sdk, id: target } = {}) {
    const allowed = Object.freeze([...kinds]);
    if (allowed.length === 0 || !allowed.every((k) => DRY_KINDS.includes(k)) || sdk === null || typeof sdk !== 'object'
      || (target !== undefined && !normalizeGuid(target))) {
      throw new TypeError('dryFor: the kinds a recipient may work out, the SDK whose push is predicted and any bound row are required');
    }
    // Checked in this order, each before anything after it is read, allocated or sent: the lease, the store, then the kind and
    // the row - a primitive each, compared without running anything of the caller's. The draft is read only by the recipe.
    return Object.freeze((kind, id, artifact) => {
      const why = closed();
      if (why) return Promise.reject(why);
      let latched;
      try { latched = store(); } catch (error) { return Promise.reject(error); }
      if (!latched) return Promise.reject(storeMissing());
      if (typeof kind !== 'string' || !allowed.includes(kind)) return Promise.reject(refused(`this recipient works out no create of a ${typeof kind === 'string' ? kind : typeof kind}`));
      if (typeof id !== 'string' || !normalizeGuid(id) || (target !== undefined && normalizeGuid(id) !== normalizeGuid(target))) {
        return Promise.reject(refused('the row is not the one this recipient is bound to'));
      }
      if (!capture) return Promise.reject(refused('the host composed no dry create for this root'));
      return task('dry-create', () => workOut(kind, id, artifact, sdk));
    });
  }

  /**
   * The root's pin of a view or chart create to the draft it made, over the run's one bound barrier (gate-run.js
   * `materialisedHook`; the write root bound that barrier once when it was made, and nothing here binds another). The answer,
   * `(child, { kind, id, artifact })`, is for the root's own view and chart creation port: `child` is the create child it opened
   * for the reserved row, never one a family names. Each call checks, before the hook is entered, the lease, then the store -
   * none latched refuses protected-store-missing, whatever the build's eligibility, because the run's hook pins nothing and answers
   * nothing without one - then the kind and the row. The hook's evidence (`prepare`) reads the local draft first, over the child's
   * own provision workspace fixed to that kind and row (`localDraft`, the `readers` part's: true only for the pending draft this
   * build made, hashed as `artifact` is), and only then works out the body the push must carry (the dry create over the same
   * artifact); a draft that is not that one is refused create-local-draft-changed before anything is worked out, pinned or sent.
   *
   * @param {{run: object, provisionOf: (child: object) => object, localDraft: Function|null, sdk: object}} parts
   */
  function pinFor({ run, provisionOf, localDraft, sdk } = {}) {
    if (run === null || typeof run !== 'object' || typeof run.materialisedHook !== 'function' || typeof provisionOf !== 'function'
      || (localDraft !== null && typeof localDraft !== 'function')) {
      throw new TypeError('pinFor: the run, the create child\'s workspace and the local draft check are required');
    }
    const dry = dryFor({ kinds: PIN_KINDS, sdk });
    async function prepare({ kind, id, artifact, view: child }, refuse) {
      const why = closed();
      if (why) throw why;
      if (!localDraft) refuse('the host composed no local draft check for this root');
      // Fixed to the create's own kind and row: a check that reads another row of the workspace is refused, never answered.
      const workspace = provisionOf(child);
      const off = () => Promise.reject(refused('the local draft check read another row than the create\'s'));
      const local = Object.freeze({
        listArtifacts: (type) => (type === kind ? familiesOf(workspace).session.listArtifacts(kind) : off()),
        diffArtifact: (type, row) => (type === kind && row === id ? familiesOf(workspace).session.diffArtifact(kind, id) : off()),
      });
      const pending = await localDraft(local, kind, id, artifact);
      const late = closed();
      if (late) throw late;
      if (pending !== true) refuse('the local draft is not the one this build just made');
      return dry(kind, id, artifact);
    }
    // Made once, with the store the build latched (latched once, so every later call sees that one).
    let hook = null;
    return Object.freeze((child, { kind, id, artifact } = {}) => {
      const why = closed();
      if (why) return Promise.reject(why);
      let latched;
      try { latched = store(); } catch (error) { return Promise.reject(error); }
      if (!latched) return Promise.reject(storeMissing());
      if (typeof kind !== 'string' || !PIN_KINDS.includes(kind)) return Promise.reject(refused(`no create of a ${typeof kind === 'string' ? kind : typeof kind} is pinned`));
      if (typeof id !== 'string' || !normalizeGuid(id)) return Promise.reject(refused('the row is not an id'));
      if (hook === null) hook = run.materialisedHook({ store: latched, families: PIN_FAMILIES, prepare });
      return task('create-pin', () => hook(child, { kind, id, artifact }));
    });
  }

  return Object.freeze({ dryFor, pinFor });
}

module.exports = { createDryOpener };
