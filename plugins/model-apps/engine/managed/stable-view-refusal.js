'use strict';
// A declared (`createIdentity: "stable-v1"`) view create that Dataverse's service protection limits refused before it ran, every
// physical send of it (host/managed-feature-contract.js view refusal witness). Each refusal is a complete 429 with one of three codes:
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits). The store then proves the attempt unsent
// (managed-bindings.js attemptProvenUnsent), but proves nothing of the local draft: the binding store keeps a projection of the view,
// while the draft the SDK made and the request body it was pinned to (creates-stable-build.js materialised) live only in that run.
// So the run that saw the refusal writes one small companion beside the binding store, named by the attempt, once the refusal is proved:
//   stable-view-refused.<64 hex>.json
//   { "schemaVersion": 1, "storeSha256": "<sha256 of the store's file name>", "keySha256": "<sha256 of the view's key>", "viewId": "<guid>",
//     "token": "<attempt token>", "epoch": 3, "declarationSha256": "<64 hex>", "draftSha256": "<64 hex>", "bodySha256": "<64 hex>" }
// No spec or row payload, no credential. It never authorizes a send by itself: the next build reads it only for a pending view attempt
// of the same token and epoch that the store still proves unsent, and resends only the same draft, pinned to the same body, at the same
// id, after both layers read that id absent. Any other companion is inert; the attempt's commit retires it.
// It also holds the stable create's advice and resume reader (moved here from creates-stable-build.js, which loads this module lazily), and the rule for
// a view create that stopped before it was sent for any other reason (acceptUnsent): the read of its table that the push needs failed, say, or the run
// was ended. There is no companion then and none is needed: what the store proves unsent is sent again when the kept draft still makes exactly the
// create request the unchanged declaration makes.
// The companion's file is the host's (createStableViewRefusal below: the writer's `stores.refusedViewCreates` port); every rule here only
// decides what is written, read and said.
const { sha256 } = require('../support/hash.js');
const { normalizeGuid } = require('../contract/canonical.js');
const { portsOnUse, takePorts } = require('../support/required-ports.js');
const { authorizeFlag } = require('../contract/cli-failure.js');
const { attemptProvenUnsent } = require('./binding-facts.js');
const { diagnosticText } = require('../contract/token-shapes.js');

const PREFIX = 'stable-view-refused.';
const SCHEMA_VERSION = 1;
// Nine short fields; a file much larger is not one of these.
const MAX_BYTES = 4096;
// Frozen, as everything COMPANION exports is: a caller of one engine must not change what another reads. The pattern is neither global
// nor sticky, so a test of it never writes its lastIndex.
const HEX64 = Object.freeze(/^[0-9a-f]{64}$/);
const FIELDS = Object.freeze(['bodySha256', 'declarationSha256', 'draftSha256', 'epoch', 'keySha256', 'schemaVersion', 'storeSha256', 'token', 'viewId']);

// What the maker does about a local copy at an artifact whose change the store still holds pending. Order matters: the pending
// change is proved (or its unsent create finished) only against the declaration it was prepared from - a run with any other
// declaration stops with create-completion-required ("declared differently since its change was prepared") and keeps the
// attempt - so the change the maker wants is set aside and applied only after the original declaration has settled. The
// discard is the SDK's local one: it removes the workspace copy only, never the row on the service and never the binding store.
// `held` (creates-stable-build.js refusedHeld) may name a record of this artifact's rate-limited create that the build could not read
// (acceptRefusal): no proof and no obstacle, so the steps name the file, which the maker may remove.
const pendingAdvice = (kind, key, held = null, approvalId = key) => [
  `To go on, in this order: 1. keep the change you want (from the local copy or from the spec) somewhere apart;`,
  `2. keep the spec's declaration of this ${kind} (${key}) exactly as it was when its change was prepared, or put it back;`,
  `3. discard only the local copy of this ${kind} \u2014 the maker SDK's local discard (deleteArtifact) or a refresh of the local copy \u2014 which removes nothing on the service and leaves the managed binding store as it is;`,
  `4. run the build again with that original declaration (add ${authorizeFlag(`adopt:${kind}:${approvalId}`)} if the build asks for it), which proves the change or finishes its create;`,
  `5. only then put your change into the spec and run the build again.`,
  `A changed declaration before step 4 stops at this ${kind} with create-completion-required and keeps the pending change`,
].join(' ') + unreadableNote(kind, held && held.get(`${kind}\0${key}\0unreadable`));
const unreadableNote = (kind, unreadable) => (unreadable
  ? `. The file ${unreadable.file} records this ${kind}'s rate-limited create, but this build cannot read it (${unreadable.why}); these steps do not need it, and you may remove it`
  : '');

// The kept draft of a create the store proved unsent but whose refusal could not be recorded (refusedStop's unrecorded stop) is no
// create in doubt: it is said to have been refused before it ran, never to have maybe reached the server.
const keptDraft = (kind, key, id, stop = null, approvalId = key) => (stop && stop.unsent ? keptUnsent(kind, id) : {
  key: `${kind}:${id}`,
  code: 'create-local-draft-kept',
  orderedSteps: true,
  // A lost answer goes on by itself where the row is what was sent, and the next build gives the steps where it is not. A draft somebody changed while it was pushed never does, so its steps are said here.
  message: stop && (stop.changed || stop.code === 'view-create-rate-limited-unrecorded')
    ? `the local draft of the ${kind} ${id} was kept exactly as it is: the build never removes a local draft (the SDK has no discard that holds only while the draft is unchanged, and a second local process may have edited it). ${keptLead(stop)}, so its attempt stays pending and nothing is sent for it again in this run; until the local copy is discarded every build stops at this ${kind} with create-completion-required. ${pendingAdvice(kind, key, null, approvalId)}`
    : `the local draft of the ${kind} ${id} was kept exactly as it is. ${keptLead(stop)}, so nothing is sent for it again in this run. Run the same command again: that build first reads whether the ${kind} is there. Where it is exactly what was sent, the build goes on from it by itself; otherwise it says what to do`,
});

// The same draft when the store proves that nothing of its create was sent: the next build takes it up by itself (acceptRefusal).
const keptUnsent = (kind, id) => ({
  key: `${kind}:${id}`,
  code: 'create-local-draft-kept',
  unsent: true,
  message: `nothing of the create of the ${kind} ${id} was sent, and its local draft was kept. Run the same command again: it sends the create from that draft, as long as the draft and the declaration are unchanged`,
});

const keptLead = (stop) => (stop && stop.code === 'view-create-rate-limited-unrecorded'
  ? 'Dataverse refused its create before it ran, but with no record of that refusal no build sends it again by itself'
  : 'Its create may still have reached the server');

// A rate-limited create refusedStop did not prove refused (a sibling's write shared its window, or a send of it is in doubt) is
// worded as the 429 it is, never "no attempt created the row": the kept draft beside it says the create may have reached the server.
// `unsent`: the store proves that nothing of it was sent (keptUnsent says what to do), so the row cannot exist by this create.
const unproved = (unknown, key, id, unsent = false) => unknown.map((entry) => { const { rateLimited, ...u } = entry; return unsent ? { ...u, message: `the create of view '${key}' stopped before it was sent${entry.why || ''}` } : rateLimited !== true ? u : {
  ...u,
  message: `The create of view '${key}' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at ${normalizeGuid(id)} was created. The build stopped rather than sending the create again. Check the table's views`,
}; });

// A stop the managed contract raised itself after this build accepted a refused create to send again (`held`): its plan no longer
// matched the attempt (managed-feature-contract.js sendAgain, "declared differently since its change was prepared"). Those words name
// no way on, so the steps are added, in order, and the halt's footer sends the maker through them (sdk-build.js managedStop).
// `held`: the accepted entry; one with `unsent` (acceptUnsent) was not rate-limited.
function heldStop(cause, held = null) {
  if (!cause || cause.code !== 'create-completion-required' || cause.orderedSteps === true || (cause.findings && cause.findings.length) || typeof cause.message !== 'string') return cause;
  const steps = [
    'To go on: 1. keep your edit of its declaration somewhere apart;',
    `2. put the declaration back exactly as it was when its create was ${held && held.unsent ? 'prepared' : 'rate-limited'};`,
    '3. run the build again, which sends that create once;',
    '4. only then make your edit again and run the build again',
  ];
  return Object.assign(cause, { orderedSteps: true, message: `${cause.message}. ${steps.join(' ')}` });
}

// The plan of an accepted refusal (`heldByKey`), made again before it is sent. With its id read absent the planner looks the view up by
// name, and finds one this build did not create at another id (made by hand meanwhile); the managed contract would call that plan
// "declared differently", so it is said as what it is, with steps that lead on. Adopting that view does not finish the create, so no approval is offered.
// Two or more of that name leave no id in the plan (the planner refuses the name as ambiguous), so they are read by name to be named.
// For one that was never sent (acceptUnsent) the kept draft has to be what this plan would make: its `same(source)` throws when not.
function heldPlan(heldByKey, kind, key, label, source, client, next) {
  const held = heldByKey.get(`${kind}\0${key}`);
  if (!held || !source) return next(source);
  if (!source.viewId && (source.refused || []).some((f) => f && f.code === 'view-name-ambiguous')) {
    return namesakes(client, source.intent).then((ids) => { throw sameName(label, ids.filter((id) => id !== held.viewId), held); });
  }
  const other = source.viewId ? normalizeGuid(source.viewId) : null;
  if (other && other !== held.viewId) throw sameName(label, [other], held);
  return held.unsent && source.action === 'create' ? held.same(source).then(() => next(source)) : next(source);
}

// The ids of the views named like `intent` on its table, the planner's own lookup by name (GET only):
//   GET <env>/api/data/v9.2/savedqueries?$select=savedqueryid&$filter=returnedtypecode eq 'contoso_project' and name eq 'Open Projects'
//   200 { "value": [ { "savedqueryid": "<guid>" }, ... ] }
// A quote in the name is doubled (an OData string literal). A read that fails names none; the stop still says why it stopped.
async function namesakes(client, intent) {
  const { odataLit } = require('../contract/odata.js');
  try {
    const res = await client.get(`/savedqueries?$select=savedqueryid&$filter=${encodeURIComponent(`returnedtypecode eq '${odataLit(intent.entity)}' and name eq '${odataLit(intent.name)}'`)}`);
    const body = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
    return res.status >= 200 && res.status < 300 && Array.isArray(body.value) ? body.value.map((v) => normalizeGuid(String(v.savedqueryid))).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// The stop for views of this name at `ids` (none when they could not be read): the first three are named, and how many more there are.
function sameName(label, ids, { viewId: id, unsent }) {
  const at = ids.length ? ` at ${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ` and ${ids.length - 3} more` : ''}` : '';
  const what = ids.length === 1 ? `a view with this name now exists on its table${at}, which this build did not create` : `several views with this name now exist on its table${at}, none of which this build created`;
  const step = ids.length === 1 ? `the view${at}` : 'those views';
  return Object.assign(new Error(`${label}: ${what}; nothing was sent. To go on: 1. rename or delete ${step}; 2. run the build again, which sends the ${unsent ? 'unsent' : 'rate-limited'} create once at ${id}`), { code: 'create-completion-required', orderedSteps: true });
}

// The pending create's root by its stable id, in both layers: 'absent' only when each answers 404 with the Dataverse
// "object does not exist" code, { "error": { "code": "0x80040217", ... } } - a 404 an intermediary answers carries no such
// code and proves nothing. RetrieveUnpublished reads the saved layer; a plain retrieve the published one.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const resumeReader = ({ client, label, fam, code, coded, notFoundCode }) => async ({ pending }) => {
  const id = normalizeGuid(pending.root.id);
  const select = `$select=${fam.idField}`;
  const state = async (p) => {
    const res = await client.get(p);
    if (res && res.status === 404 && notFoundCode(res.body)) return 'absent';
    if (res && res.status >= 200 && res.status < 300) return 'present';
    throw coded(code, `${label}: whether ${id} exists could not be read (status ${res && res.status})`);
  };
  const saved = await state(`/${fam.collection}(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${select}`);
  const published = await state(`/${fam.collection}(${id})?${select}`);
  return { root: saved === 'absent' && published === 'absent' ? 'absent' : 'present' };
};

// The draft a companion accepted in `heldByKey` (acceptRefusal) names at `id`, read again right before its push: the same whole draft,
// or it throws and nothing is sent. Null, synchronously, when no accepted refusal names `id` (an unreadable record's entry names none):
// the push then makes its draft in the same turn as for any create (build-root-stable-siblings.test.js pins those turns).
function keptRefusedDraft(sdk, heldByKey, kind, id) {
  const held = [...heldByKey.values()].find((h) => h.viewId === normalizeGuid(id));
  return held ? rereadKept(sdk, held, kind, id) : null;
}
async function rereadKept(sdk, held, kind, id) {
  const local = await require('./creates-local.js').readLocalCreateState(sdk, kind, id);
  if (local.state !== 'pending' || require('../contract/declared-reconcile.js').intentSha256(local.draft) !== held.draftSha256) {
    throw Object.assign(new Error(`${kind} ${id}: the local draft changed since its ${held.unsent ? 'unsent' : 'rate-limited'} create was checked, so it was not sent; the local copy was kept as it is`), { code: 'create-local-draft-changed' });
  }
  return local.draft;
}

// The companion record's format: the binding's file code (placeOf, readAt) reads and names it by these, and refusedStop writes it.
const COMPANION = Object.freeze({ PREFIX, SCHEMA_VERSION, MAX_BYTES, HEX64, FIELDS });

// What the refusal rules read through the host that makes them (createStableViewRefusal):
//   refusedViewCreates { placeOf(store, token), readAt(at), underLease(at, change), fileOf(at) }
//                      the companion's file store (engine/ports/writer.js `stores.refusedViewCreates`): where the companion of an
//                      attempt lives, the companion read (null when there is none; throws for one that cannot be trusted), a change
//                      made under its lease and read back, and its file as the messages name it (on Node: host/stable-view-refusal.js)
//   expectedCreateBody(sdk, family, id, draft)
//                      the create request a local draft makes (engine/managed/create-request-body.js expectedCreateBody, as the
//                      host's binding of it answers at the call)
// Each is taken by the function made here that uses it, before that function's first effect (engine/support/required-ports.js
// portsOnUse), and expectedCreateBody only when a held draft is to be checked. The companion store is read from the host once, the
// first time any function needs it, and each function then takes only the store methods it calls (takePorts), before it calls them:
// a lookup takes placeOf, and readAt only once there is a place to read; refusedStop and retireRefusal take placeOf and underLease
// before they write or forget anything; fileOf is taken only where a message names the file. A host that hands one wrongly is
// refused then, typed PORT_MISSING (`refusedViewCreates.<method>`), with nothing of that function done.
const HOST = Object.freeze({ expectedCreateBody: null });

/**
 * The refusal rules that read or write the companion through a host: refusedStop, heldRefusal, acceptRefusal and retireRefusal.
 * Every other rule of this module is a plain export.
 * @param {{ refusedViewCreates: object, expectedCreateBody: Function }} host
 */
function createStableViewRefusal(host) {
  const take = portsOnUse('createStableViewRefusal', host, HOST);
  // The companion store, held once (a read that throws holds it as absent), and the named methods of it, checked and bound.
  const hold = { read: false, companion: undefined };
  const companion = (...methods) => {
    if (!hold.read) {
      hold.read = true;
      try { hold.companion = host === null || host === undefined ? undefined : host.refusedViewCreates; } catch { hold.companion = undefined; }
    }
    return takePorts('createStableViewRefusal', { refusedViewCreates: hold.companion }, { refusedViewCreates: methods }).refusedViewCreates;
  };

  /**
   * At the end of an apply whose own create of view `id` met a service protection refusal on every send (`limited`: the reconciler's
   * rate-limited unknown, the primary answer's own `rateLimitedCreate(...).refused`): the finding the build stops with, or null when this
   * is not such a refusal. The store's own record decides, never a count this code makes: the attempt `token` holds the pending create at
   * `id`, its window is still the apply's `epoch`, it counted at least one not-started answer and the store proves it unsent
   * (`provenUnsent`, managed-bindings.js attemptProvenUnsent). `witness` holds the hashes the same apply captured of the draft it made and
   * of the body it pinned (never a file read now). Proved, the companion is written; the stop is definite only once it reads back.
   */
  function refusedStop({ store, barrier = null, scope = null, kind, key, label, id, token, epoch, r, witness, provenUnsent }) {
    if (kind !== 'view' || !store || r.refused.length !== 0 || r.unknown.length !== 1 || r.unknown[0].rateLimited !== true) return null;
    const g = store.readGroup(kind, key);
    const a = g.pending;
    const w = a && a.sendWindow;
    if (g.committed || !a || a.token !== token || a.baseGeneration !== null || normalizeGuid(a.root.id) !== normalizeGuid(id) || !w || w.epoch !== epoch || !(w.notStarted > 0)) return null;
    if (!provenUnsent(a, store.snapshot().envelope.workflowEffects)) return null;
    const said = `Dataverse rate-limited the create of view '${key}' (HTTP 429); no attempt created the row at ${normalizeGuid(id)}.`;
    // Taken before the try below, so a host that hands the store wrongly is refused loudly, never read as a companion not written.
    const refused = companion('placeOf', 'underLease');
    let why = null;
    try {
      if (!witness || !HEX64.test(String(witness.draftSha256)) || !HEX64.test(String(witness.bodySha256))) throw new Error('the draft this run made was not pinned');
      const at = refused.placeOf(store, token);
      if (!at) throw new Error('the binding store is kept in no folder');
      const record = { schemaVersion: SCHEMA_VERSION, storeSha256: at.storeSha256, keySha256: sha256(key), viewId: normalizeGuid(id), token, epoch, declarationSha256: a.declarationSha256, draftSha256: witness.draftSha256, bodySha256: witness.bodySha256 };
      // A second refusal of the same attempt replaces its own earlier epoch's proof; a later epoch's is another run's, never replaced.
      refused.underLease(at, (now) => { if (now && now.epoch > epoch) throw new Error('a later run of this attempt recorded its own'); return record; });
    } catch (error) {
      why = (error && error.message) || String(error);
    }
    if (why === null) {
      // Its hold was placed as a change being saved, which the withheld line says "ended refused or unknown after saving"; this one is
      // proved unsent, so the hold is placed again in the same turn as the pending change it is: no publish can pass between the two.
      if (barrier && scope) {
        barrier.release(token);
        barrier.hold(token, require('../support/publication-withheld-text.js').withPendingOwner([scope], { family: kind, key }), [normalizeGuid(id)], label);
      }
      return { key: label, code: 'view-create-rate-limited', definite: true, message: `${said} Wait before running the build again.` };
    }
    return { key: label, code: 'view-create-rate-limited-unrecorded', message: `${said} But the workspace could not record a safe retry (${why}), so the next build cannot send it again by itself; the draft and the pending change are kept.` };
  }

  // An attempt a companion may be held for: a pending view create, at its reserved id, with no committed group or base, still proved unsent.
  const heldCandidate = ({ kind, committed, pending, effects, provenUnsent }) => kind === 'view' && !committed && Boolean(pending) && pending.baseGeneration === null
    && Boolean(pending.sendWindow) && Boolean(provenUnsent(pending, effects));
  // The companion of a candidate, read through the store; null unless it names exactly that attempt, epoch, key, id and declaration.
  const matching = (record, key, pending) => (!record || record.token !== pending.token || record.epoch !== pending.sendWindow.epoch
    || record.viewId !== normalizeGuid(pending.root.id) || record.keySha256 !== sha256(key) || record.declarationSha256 !== pending.declarationSha256 ? null : record);

  /**
   * The companion that lets the next build send attempt `pending` again, or null: a pending view create, at its reserved id, with no
   * committed group or base, still proved unsent, whose companion names exactly that attempt, epoch, key, id and declaration. A
   * companion that cannot be read throws (the caller stops). The draft and body checks, and the two absence reads, are the caller's.
   */
  function heldRefusal(store, { kind, key, committed, pending, effects, provenUnsent }) {
    if (!heldCandidate({ kind, committed, pending, effects, provenUnsent })) return null;
    const at = companion('placeOf').placeOf(store, pending.token);
    return matching(at ? companion('readAt').readAt(at) : null, key, pending);
  }

  /**
   * The preflight of an unchanged rerun (creates-stable-build.js): the companion held for attempt `pending`, set in `into` by kind and key, once the local
   * draft at its id is still the one hashed (whole), the create request it makes is still the pinned body and both layers read the id
   * absent (`resume`). With no companion, a create that was never sent is asked for (acceptUnsent), else null: the kept-draft path answers. Anything else stops (`stop(message)`), with
   * nothing sent: a draft or request that differs is said, and so is a row now at the id.
   */
  async function acceptRefusal({ store, sdk, kind, key, label, fam, committed, pending, effects, resume, stop, into, approvalId }) {
    // A record that cannot be read is no proof, and no reason to forget the attempt it may name: the kept-draft steps apply without it
    // (null: today's path), and they name the file (pendingAdvice), which no build reads as a proof, so the maker may remove it.
    const unreadable = (error) => {
      const at = companion('placeOf').placeOf(store, pending.token);
      if (at) into.set(`${kind}\0${key}\0unreadable`, { file: companion('fileOf').fileOf(at), why: (error && error.message) || String(error) });
      return null;
    };
    let candidate;
    try {
      candidate = heldCandidate({ kind, committed, pending, effects, provenUnsent: attemptProvenUnsent });
    } catch (error) {
      return unreadable(error);
    }
    if (!candidate) return null;
    // Taken outside the trys below, so a host that hands the store wrongly is refused loudly, never read as a record that cannot be
    // read: the place first, and the read only once there is a place to read.
    const { placeOf } = companion('placeOf');
    let place;
    try {
      place = placeOf(store, pending.token);
    } catch (error) {
      return unreadable(error);
    }
    const readAt = place ? companion('readAt').readAt : null;
    let held;
    try {
      held = matching(place ? readAt(place) : null, key, pending);
    } catch (error) {
      return unreadable(error);
    }
    if (!held) return acceptUnsent({ sdk, kind, key, label, fam, pending, resume, stop, into, approvalId });
    const { intentSha256 } = require('../contract/declared-reconcile.js');
    const local = await require('./creates-local.js').readLocalCreateState(sdk, kind, held.viewId);
    const draft = local.state === 'pending' && intentSha256(local.draft) === held.draftSha256;
    const body = draft ? await take('expectedCreateBody').expectedCreateBody(sdk, { kind, collection: fam.collection, idField: fam.idField, load: 'create' }, held.viewId, local.draft) : null;
    if (!body || intentSha256(body) !== held.bodySha256) {
      // The record matched the draft as it was, so the steps set it aside with the copy: with neither, the next build makes the draft
      // again from the unchanged declaration and sends the create once (the kept-draft path, creates-stable-build.js assertCleanContinuation).
      const { fileOf } = companion('fileOf');
      const at = placeOf(store, pending.token);
      const steps = [`To go on: 1. keep a copy of any edit of this draft or of its declaration somewhere apart; 2. discard only the local copy of this view \u2014 the maker SDK's local discard (deleteArtifact) or a refresh of the local copy \u2014 which removes nothing on the service;`,
        `3. remove the file ${fileOf(at)}, the record of that create, which held only for the draft as it was;`,
        `4. run the build again, with the declaration as it was when its create was rate-limited, which makes the draft again and sends that create once at ${held.viewId}; 5. only then make your edit again and run the build again`];
      throw Object.assign(stop(`${label}: the local draft at ${held.viewId} is not the one whose create Dataverse rate-limited (${draft ? 'the create request it makes differs' : 'it was changed or removed'}); nothing was sent. ${steps.join(' ')}`), { orderedSteps: true });
    }
    let seen;
    try {
      seen = await resume({ pending });
    } catch (error) {
      // Neither absent nor a row (e.g. a 404 with no Dataverse code, an intermediary's): the create is sent again only once both layers
      // answer, so this read stops with nothing sent, and a later build reads again.
      throw stop(`${(error && error.message) || error}; nothing was sent. The rate-limited create is sent again only once both reads answer, so run the build again later`);
    }
    if (seen.root !== 'absent') throw stop(`${label}: a row now exists at ${held.viewId}, where the rate-limited create was to make the view; nothing was sent, changed or bound. Check the table's views before running the build again`);
    into.set(`${kind}\0${key}`, held);
    return held;
  }

  /**
   * A create with no such companion that stopped before it was sent. It needs the store's proof that nothing was sent, a local draft at the reserved id, and both
   * layers to read that id absent. It is then held in `into` as `unsent`. Null where one of these does not hold: the stop at the local draft answers, as ever.
   */
  async function acceptUnsent({ sdk, kind, key, label, fam, pending, resume, stop, into, approvalId }) {
    // A create that was refused is sent again only by its own record (above), which is missing or of another build then.
    if (pending.sendWindow.notStarted > 0) return null;
    const viewId = normalizeGuid(pending.root.id);
    const local = await require('./creates-local.js').readLocalCreateState(sdk, kind, viewId).catch(() => null);
    if (!local || local.state !== 'pending') return null;
    let seen;
    try { seen = await resume({ pending }); } catch (error) {
      throw stop(`${(error && error.message) || error}; nothing was sent. An earlier build stopped before it sent this create, and it is sent only once both reads answer: run the same command again`);
    }
    if (seen.root !== 'absent') return null;
    const held = { viewId, token: pending.token, draftSha256: require('../contract/declared-reconcile.js').intentSha256(local.draft), unsent: true };
    held.same = (source) => sameDraft({ sdk, kind, key, label, fam, held, source, stop, approvalId });
    into.set(`${kind}\0${key}`, held);
    return held;
  }

  // Whether the kept draft of `held` makes exactly the create request the plan `source` would: nobody changed the draft or the declaration since. Compared as the
  // two requests, which is all of a draft that is ever sent; the kept draft itself is then the one pushed (keptRefusedDraft). Different: the stop at it, with its steps.
  async function sameDraft({ sdk, kind, key, label, fam, held, source, stop, approvalId }) {
    const { intentSha256 } = require('../contract/declared-reconcile.js');
    const { readLocalCreateState, assertCleanContinuation } = require('./creates-local.js');
    const { expectedCreateBody } = take('expectedCreateBody');
    const bodyOf = (draft) => expectedCreateBody(sdk, { kind, collection: fam.collection, idField: fam.idField, load: 'create' }, held.viewId, draft);
    const local = await readLocalCreateState(sdk, kind, held.viewId);
    let bodies;
    try {
      bodies = [await bodyOf(local.draft), await bodyOf({ ...source.createArtifact, id: held.viewId })].map(intentSha256);
    } catch (error) {
      throw stop(`${label}: whether the local draft an earlier build kept is still the declaration's could not be worked out (${diagnosticText((error && error.message) || error).replace(/\s+/g, ' ').slice(0, 300)}); nothing was sent. Run the same command again`);
    }
    if (bodies[0] === bodies[1] && intentSha256(local.draft) === held.draftSha256) { held.bodySha256 = bodies[0]; return; }
    try { await assertCleanContinuation(sdk, kind, held.viewId, { advice: pendingAdvice(kind, key, null, approvalId) }); } catch (error) { throw Object.assign(error, { orderedSteps: true }); }
  }
  // The accepted refusal of `kind` `key` sent again and committed: it leaves `heldByKey`, so the build checks the copy as any other from
  // here on, and its companion is removed. A stale one is inert anyway, so a removal that fails is left as it is.
  function retireRefusal(heldByKey, store, kind, key) {
    const held = heldByKey.get(`${kind}\0${key}`);
    if (!held) return;
    const { placeOf, underLease } = companion('placeOf', 'underLease');
    if (!heldByKey.delete(`${kind}\0${key}`)) return;
    const at = placeOf(store, held.token);
    if (!at) return;
    try { underLease(at, (now) => (now ? false : null)); } catch { /* inert: it names an attempt the store no longer holds */ }
  }

  return Object.freeze({ refusedStop, heldRefusal, acceptRefusal, retireRefusal });
}

module.exports = { COMPANION, pendingAdvice, keptDraft, unproved, heldStop, heldPlan, resumeReader, keptRefusedDraft, createStableViewRefusal };
