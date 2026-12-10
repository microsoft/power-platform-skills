'use strict';
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The private workspace of an engine-route activation reclaim (engine/build/managed-lifecycle.js `reclaim`).
//
// A resumed build can find its own business rule or process flow still the Draft an earlier run created, whose activation was
// refused (412) and never sent. It decides on one extra read of that row's body, then replans the create it recorded, so that the
// stored activation is sent again only for the plan the attempt recorded. Neither step may touch the maker's durable workspace. Done
// there, the read fetched over the clean copy and the replan deleted the clean pair and laid the authored draft out in its place: a
// process killed between those writes left a declaration-derived draft (or no copy at all) where the maker's copy was, and a later
// clean-up could remove a maker's own edit.
//
// So each operation here makes ONE fresh SDK over fresh, bounded in-memory storage, runs the real SDK's own recipe (its fetch and
// decode, or its create and prepared push - never a second compiler), hands back a detached plain-JSON copy of the one answer, and
// disposes the SDK before it settles. Nothing is kept: no SDK, storage, prepared push or writer leaves here, and a process that dies
// mid-operation leaves nothing behind. The SDK is handed only what the caller hands this: the client (build-root-leases.js hands
// one sending Dataverse GETs only, over the attempt lease's fenced session), the build's origin and its authoring language. It gets
// no solution header (the provision SDK has none, build-root-bases.js) and makes no transport, token or storage of its own; a storage
// that runs out of room fails the operation, never falls back to disk.
//
// This module reaches no SDK, storage or file system itself: the factories are passed in by the engine host part that composes it
// (host/engine-build-parts.js `workflowReclaim`), so neither settlement, the lifecycle nor the root imports the bundle through it.

// Each family's recipe, as its durable staging runs it (rule-settlement.js / bpf-settlement.js `stageCreate`): the SDK's artifact
// kind, and what follows the create. A rule's root condition is written again after the create, as its staging does, so the SDK
// lays the condition tree out the same way.
const RECIPES = Object.freeze({
  rule: Object.freeze({ kind: 'businessRule', after: async (sdk, id, draft) => { await sdk.updateElement('businessRule', id, '/rootCondition', draft.rootCondition); } }),
  bpf: Object.freeze({ kind: 'bpf', after: null }),
});
// Far above one workflow's artifact and metadata, far below what a process would notice.
const LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxEntries: 4096 });
const detached = (value) => (value === undefined || value === null ? null : JSON.parse(JSON.stringify(value)));

/**
 * @param {object} client - the HTTP client the private SDK sends through (the lease's GET-only one)
 * @param {string} env - the build's Dataverse origin
 * @param {number|undefined} language - the provision SDK's authoring language code, if the build set one
 * @param {{createMakerSdk: Function, createMemoryStorage: Function, disposeSdk: Function}} make - the factories
 * @returns {Readonly<{readBody: (family: string, id: string) => Promise<object|null>,
 *   prepareDraft: (family: string, id: string, draft: object) => Promise<object|null>}>}
 */
function reclaimWorkspaceOver(client, env, language, { createMakerSdk, createMemoryStorage, disposeSdk } = {}) {
  // Refused before anything is made: an SDK handed no client would make its own session.
  if (client === null || typeof client !== 'object') throw new TypeError('the private reclaim workspace is made over the lease\'s client, and none was handed');
  if (typeof env !== 'string' || !env) throw new TypeError('the private reclaim workspace is made for the build\'s origin, and none was handed');
  for (const [name, fn] of Object.entries({ createMakerSdk, createMemoryStorage, disposeSdk })) {
    if (typeof fn !== 'function') throw new TypeError(`the private reclaim workspace needs ${name}`);
  }
  const recipeOf = (family) => {
    if (!Object.hasOwn(RECIPES, family)) throw new TypeError(`no private reclaim recipe for '${family}'`);
    return RECIPES[family];
  };
  async function within(work) {
    const sdk = createMakerSdk({ workspaceStorage: createMemoryStorage(LIMITS), instanceUrl: env, httpClient: client, ...(language ? { languageCode: language } : {}) });
    try {
      return detached(await work(sdk));
    } finally {
      disposeSdk(sdk);
    }
  }
  return Object.freeze({
    // The SDK's decoded artifact as a fresh read gives it (fetch with overwrite, then get), or null when it holds none.
    async readBody(family, id) {
      const { kind } = recipeOf(family);
      return within(async (sdk) => {
        await familiesOf(sdk).session.fetchArtifact(kind, id, { overwrite: true });
        return await familiesOf(sdk).session.getArtifact(kind, id);
      });
    },
    // The SDK's own projection of the record its prepared push would send for `draft` laid out at `id` (nothing is pushed).
    async prepareDraft(family, id, draft) {
      const { kind, after } = recipeOf(family);
      return within(async (sdk) => {
        await sdk.createArtifact(kind, { ...draft, id });
        if (after) await after(sdk, id, draft);
        return (await sdk.preparePush(kind, id)).projection;
      });
    },
  });
}

// A settlement's replan of a reclaim prepares its draft through the lifecycle's armed `prepareDraft` alone; one handed none is
// refused with the settlement's own typed error (`refusal()`) before anything is staged.
async function privateDraft(prepareDraft, draft, refusal) {
  if (typeof prepareDraft !== 'function') throw refusal();
  return { projection: await prepareDraft(draft) };
}

module.exports = { reclaimWorkspaceOver, privateDraft };
