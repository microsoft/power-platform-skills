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
const { userAnswer, makeTempWorkspace, sdkWorkspace } = require('./temp-workspace.js');
const { workspaceBindingError, buildBasesOver } = require('./workspace-binding.js');
const { usesConfiguration } = require('./configuration-artifacts.js');
const { callEntryOf } = require('../../engine/context/scope-lineage.js');
const { assertWorkspaceDir } = require('./safe-fs.js');
const workspaceUpgrade = require('./node/workspace-upgrade.js');

// The bases' one body (host/workspace-binding.js buildBasesOver), over this module's own bindings.
/** @type {(input: object, client: object, opt?: { hostHash?: object }) => Promise<Readonly<{sdk: object, provisionSdk: object, release: () => void}>>} */
const makeBuildBases = buildBasesOver({
  fs, path, makerPorts, userAnswer, makeTempWorkspace, sdkWorkspace, workspaceBindingError, usesConfiguration, callEntryOf, assertWorkspaceDir, workspaceUpgrade,
});

// An apply's bases: the same two SDKs, each opted in to the Node hash port's native SHA-256 as the SDK host's digest
// (engine/transport/sdk-facade.js `hostHash`). The SDK's own digest is plain JavaScript, and its two digests of every workspace baseline
// the provision SDK stores, reads back and compares were about a quarter of a warm 200-page rebuild; the stored files are the same
// bytes either way (scripts/tests/sdk-host-digest.test.js). Only the apply opts in (host/engine-build-parts.js, here and for its page backend): a dry plan makes its
// bases with makeBuildBases and no opt-in (host/build-plan-host.js), so it keeps the SDK's digest and loads neither the port nor the
// maker. The port is made here, at the call, so loading this module loads neither.
// Only an apply writes and publishes, so only its two SDKs know the table of each form, view and chart of the run and which of them it wrote (engine/transport/collection-answers.js
// nameRowTables): one memory for both, since what the one made, the other publishes. The client they are handed stays the run's own, so what a host puts on it in place still holds for both.
function makeApplyBases(input, client) {
  return makeBuildBases(input, client, { hostHash: require('./node/ports/hash.js').hashPort(), rowTables: require('../../engine/transport/collection-answers.js').rowMemory() });
}

module.exports = { makeBuildBases, makeApplyBases };
