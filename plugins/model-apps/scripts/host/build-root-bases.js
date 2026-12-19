'use strict';

// The Node host's SDK bases for the build root (build-root.js, its `bases` part): the two SDK instances a build works through,
// made as the plugin has always made them - the solution one over a
// throwaway workspace and with the solution's header, the header-less provision one over the app folder's workspace and
// recovering a lost create's answer - but over the root's Dataverse session, each told how to read a run client's call entry.
// They are made without the theme read policy: on this route theme reads go through the theme port, not the SDK's own guard.
// The workspaces are this host's storage, which is why they are a part: the root itself does no I/O.

const fs = require('node:fs');
const path = require('node:path');
// The SDK and its store are made through the host's one factory (node/maker-ports.js), never constructed here.
const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => require('./maker-sdk.js'));
const { makeTempWorkspace, sdkWorkspace } = require('./temp-workspace.js');
const { workspaceBindingError } = require('./workspace-binding.js');
const { usesConfiguration } = require('./configuration-artifacts.js');
const { callEntryOf } = require('../../engine/context/scope-lineage.js');
const { assertWorkspaceDir } = require('./safe-fs.js');
const workspaceUpgrade = require('./node/workspace-upgrade.js');

/**
 * @param {object} input the build's EngineInput (env, spec, workspaceDir, persistent, authoringLanguageCode)
 * @param {object} client the root's main Dataverse session
 * @param {{ hostHash?: { sha256Hex: Function } }} [opt] `hostHash`: the hash port both SDKs hand the SDK as its host digest (an apply's
 *   bases, makeApplyBases below); without it they keep the SDK's own digest
 * @returns {Promise<Readonly<{sdk: object, provisionSdk: object, release: () => void}>>} `release` ends both and removes the throwaway folder
 */
async function makeBuildBases(input, client, { hostHash } = {}) {
  assertWorkspaceDir(input.workspaceDir, { create: input.persistent });
  const tempDir = makeTempWorkspace('model-app-');
  const { holdSdk, cleanup } = sdkWorkspace(tempDir);
  const provisionDir = input.persistent ? input.workspaceDir : path.join(tempDir, 'preview-workspace');
  const language = input.authoringLanguageCode ? { languageCode: input.authoringLanguageCode } : {};
  const over = { instanceUrl: input.env, httpClient: client, callEntryOf, ...language, ...(hostHash !== undefined ? { hostHash } : {}) };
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

// An apply's bases: the same two SDKs, each opted in to the Node hash port's native SHA-256 as the SDK host's digest
// (engine/transport/sdk-facade.js `hostHash`). The SDK's own digest is plain JavaScript, and its two digests of every workspace baseline
// the provision SDK stores, reads back and compares were about a quarter of a warm 200-page rebuild; the stored files are the same
// bytes either way (scripts/tests/sdk-host-digest.test.js). Only the apply opts in (host/engine-build-parts.js, here and for its page backend): a dry plan makes its
// bases with makeBuildBases and no opt-in (host/build-plan-host.js), so it keeps the SDK's digest and loads neither the port nor the
// maker. The port is made here, at the call, so loading this module loads neither.
function makeApplyBases(input, client) {
  return makeBuildBases(input, client, { hostHash: require('./node/ports/hash.js').hashPort() });
}

module.exports = { makeBuildBases, makeApplyBases };
