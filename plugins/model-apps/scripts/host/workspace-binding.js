'use strict';
// The Node host module of workspace-binding: its logic is engine/state/workspace-binding.js, which takes the folder's
// reads and the URL parse as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// What the binding is, and why, is said there.
const { nodePorts } = require('./node/ports.js');
const { createWorkspaceBinding } = require('../../engine/state/workspace-binding.js');

const {
  WORKSPACE_ORG_MISMATCH, WORKSPACE_MANIFEST_INVALID, WORKSPACE_PROBE_READ_ONLY, isWorkspaceOrgMismatch, workspaceBindingError, workspaceBindingNote,
  readOnlyWorkspaceStorage, probeWorkspaceBindingNote: bindingNote, probeWorkspaceBindingError,
} = createWorkspaceBinding(nodePorts());

// What a dry run says of the app folder it does not open: that an --apply would be refused it, and that a save of an earlier build still waits in it
// (engine/features/app/save-conflict-note.js). Null when there is nothing to say.
function waitingNote(workspaceDir) {
  const [fs, path] = [require('node:fs'), require('node:path')];
  if (!fs.existsSync(workspaceDir)) return null;
  return require('../../engine/features/app/save-conflict-note.js').waitingNote({ join: path.join, list: fs.readdirSync, read: (file) => fs.readFileSync(file, 'utf8') }, workspaceDir);
}
async function probeWorkspaceBindingNote(createMakerSdk, storage, given) {
  const notes = [await bindingNote(createMakerSdk, storage, given), waitingNote(given.workspaceDir)].filter(Boolean);
  return notes.length ? notes.join('\n\u26a0 ') : null;
}

// The SDK bases of a build (host/build-root-bases.js says what each is), made over what a composition holds, so that the build root and
// the command line's offline plan (host/build-plan-ports.js) run the one body and each loads only what it holds. This module requires none
// of it: every member is handed in, `workspaceUpgrade` as an object whose two members are looked up at the call. A composition that asks
// nothing early leaves `userAnswer` out, and there is nothing to wait for.
function buildBasesOver({
  fs, path, makerPorts, userAnswer = () => null, makeTempWorkspace, sdkWorkspace, workspaceBindingError, usesConfiguration, callEntryOf, assertWorkspaceDir, workspaceUpgrade,
}) {
  /**
   * @param {object} input the build's EngineInput (env, spec, workspaceDir, persistent, authoringLanguageCode)
   * @param {object} client the root's main Dataverse session
   * @param {{ hostHash?: { sha256Hex: Function }, rowTables?: object }} [opt] `rowTables`: what both SDKs know of the rows an apply works on (engine/transport/collection-answers.js rowMemory). `hostHash`: the hash port both SDKs hand the SDK as its host digest (an apply's
   *   bases, build-root-bases.js makeApplyBases); without it they keep the SDK's own digest
   * @returns {Promise<Readonly<{sdk: object, provisionSdk: object, release: () => void}>>} `release` ends both and removes the throwaway folder
   */
  async function makeBuildBases(input, client, { hostHash, rowTables } = {}) {
    assertWorkspaceDir(input.workspaceDir, { create: input.persistent });
    const asked = userAnswer(); // the command asked Windows who its user is as it started (host/windows-folder-acl.js ASKED EARLY)
    if (asked !== null) await asked;
    const tempDir = makeTempWorkspace('model-app-');
    const { holdSdk, cleanup } = sdkWorkspace(tempDir);
    const provisionDir = input.persistent ? input.workspaceDir : path.join(tempDir, 'preview-workspace');
    const language = input.authoringLanguageCode ? { languageCode: input.authoringLanguageCode } : {};
    const over = { instanceUrl: input.env, httpClient: client, callEntryOf, ...language, ...(hostHash !== undefined ? { hostHash } : {}), ...(rowTables !== undefined ? { rowTables } : {}) };
    const spec = input.spec || {};
    try {
      const sdk = holdSdk(makerPorts.sdk({ workspaceStorage: makerPorts.workspaceStorage(tempDir), ...over, solutionUniqueName: spec.solution && spec.solution.uniqueName }));
      // The app folder's store announces, or refuses, the SDK's one-way upgrade of an older folder (node/workspace-upgrade.js).
      const provisionStore = input.persistent ? workspaceUpgrade.announcingStorage(makerPorts.workspaceStorage(provisionDir), { workspaceDir: provisionDir, spec }) : makerPorts.workspaceStorage(provisionDir);
      const provisionSdk = holdSdk(makerPorts.sdk({ workspaceStorage: provisionStore, ...over, createRecovery: 'adoptExact' }));
      if (!input.persistent) fs.mkdirSync(provisionDir);
      try {
        await provisionSdk.initWorkspace();
      } catch (err) {
        throw workspaceBindingError(err, { env: input.env, workspaceDir: input.workspaceDir }) || workspaceUpgrade.workspaceUpgradeError(err, { workspaceDir: input.workspaceDir }) || err;
      }
      if (usesConfiguration(spec)) await sdk.initWorkspace();
      return Object.freeze({ sdk, provisionSdk, release: cleanup });
    } catch (err) {
      cleanup({ quietly: true });
      throw err;
    }
  }

  return makeBuildBases;
}

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  WORKSPACE_ORG_MISMATCH, WORKSPACE_MANIFEST_INVALID, WORKSPACE_PROBE_READ_ONLY, isWorkspaceOrgMismatch, workspaceBindingError, workspaceBindingNote,
  readOnlyWorkspaceStorage, probeWorkspaceBindingNote, probeWorkspaceBindingError, buildBasesOver, waitingNote,
};
