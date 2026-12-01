'use strict';

// The Node host's SDK bases for the build root (build-root.js, its `bases` part): the two SDK instances a build works through,
// made as the plugin has always made them — the solution one over a
// throwaway workspace and with the solution's header, the header-less provision one over the app folder's workspace and
// recovering a lost create's answer — but over the root's Dataverse session, each told how to read a run client's call entry.
// They are made without the theme read policy: on this route theme reads go through the theme port, not the SDK's own guard.
// The workspaces are this host's storage, which is why they are a part: the root itself does no I/O.

const fs = require('node:fs');
const path = require('node:path');
// The SDK and its store are made through the host's one factory (node/maker-ports.js), never constructed here.
const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => require('../lib/maker-sdk.js'));
const { makeTempWorkspace, sdkWorkspace } = require('../lib/temp-workspace.js');
const { workspaceBindingError } = require('../lib/workspace-binding.js');
const { usesConfiguration } = require('../lib/configuration-artifacts.js');
const { callEntryOf } = require('../../engine/context/scope-lineage.js');
const { assertWorkspaceDir } = require('../lib/safe-fs.js');
const workspaceUpgrade = require('./node/workspace-upgrade.js');

/**
 * @param {object} input the build's EngineInput (env, spec, workspaceDir, persistent, authoringLanguageCode)
 * @param {object} client the root's main Dataverse session
 * @returns {Promise<Readonly<{sdk: object, provisionSdk: object, release: () => void}>>} `release` ends both and removes the throwaway folder
 */
async function makeBuildBases(input, client) {
  assertWorkspaceDir(input.workspaceDir, { create: input.persistent });
  const tempDir = makeTempWorkspace('model-app-');
  const { holdSdk, cleanup } = sdkWorkspace(tempDir);
  const provisionDir = input.persistent ? input.workspaceDir : path.join(tempDir, 'preview-workspace');
  const language = input.authoringLanguageCode ? { languageCode: input.authoringLanguageCode } : {};
  const over = { instanceUrl: input.env, httpClient: client, callEntryOf, ...language };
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

module.exports = { makeBuildBases };
