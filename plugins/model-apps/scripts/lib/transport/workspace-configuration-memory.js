'use strict';
// The SDK workspace never holds sensitive configuration at rest (#846, #847): engine/transport/sensitive-configuration.js keeps the
// environment-variable and connection-reference copies in memory and refuses a legacy copy it cannot prove clean; its header says
// why and how. This module re-exports it, and adds the two listings of a file-backed storage's folders (only names, never content),
// which read the folders through the `files` port the caller hands in — `readdirEntries(dir)`, the entries of a folder as
// { name, isFile() }, throwing an error whose `code` is 'ENOENT' for a folder that is absent (scripts/host/node/state-files.js on
// Node). It is bound for engine/transport/workspace-configuration-memory.js; scripts/lib/workspace-configuration-memory.js is its
// Node binding, whose callers keep the one-argument listings they had.

const {
  keepSensitiveConfigurationInMemory,
  checkLegacyConfigurationPair,
  legacyCopyWarning,
  isLegacyCopyRefusal,
  SENSITIVE_FOLDERS,
  METADATA_FOLDER,
  LEGACY_COPY_CODE,
} = require('../../../engine/transport/sensitive-configuration.js');
const { requirePorts } = require('../../../engine/support/required-ports.js');

const FILES_PORT = Object.freeze({ files: ['readdirEntries'] });

// The sensitive folders of a file-system storage that hold `.json` files (the SDK's artifact and metadata files), as paths
// relative to its root, e.g. ['environment-variables', '.metadata/environment-variables']. Only names are read, never content.
// A storage with no `pathFor` (not file-backed) or a folder that cannot be listed answers nothing; a missing `files` port is refused first.
function legacyCopyFolders(storage, files) {
  requirePorts('legacyCopyFolders', { files }, FILES_PORT);
  if (!storage || typeof storage.pathFor !== 'function') return [];
  const found = [];
  for (const folder of SENSITIVE_FOLDERS) {
    for (const key of [[folder], [METADATA_FOLDER, folder]]) {
      try {
        const entries = files.readdirEntries(storage.pathFor(key));
        if (entries.some((e) => e.isFile() && /\.json$/i.test(e.name))) found.push(key.join('/'));
      } catch { /* absent or unlistable: nothing to name */ }
    }
  }
  return found;
}

// The ids of every artifact of the sensitive kinds that a file-system storage holds a copy OR a metadata snapshot of, orphans
// included, as [{ folder, id }] sorted, e.g. a lone '.metadata/environment-variables/<id>.meta.json' answers that id too. Only names
// are read. A folder that is absent answers nothing; one that exists but cannot be listed throws (a pair this cannot see is never
// read as absent). A storage with no `pathFor` (not file-backed) holds nothing on disk and answers nothing.
function legacyConfigurationArtifacts(storage, files) {
  requirePorts('legacyConfigurationArtifacts', { files }, FILES_PORT);
  if (!storage || typeof storage.pathFor !== 'function') return [];
  const found = new Map();
  for (const folder of SENSITIVE_FOLDERS) {
    for (const [key, suffix] of [[[folder], '.json'], [[METADATA_FOLDER, folder], '.meta.json']]) {
      let entries;
      try {
        entries = files.readdirEntries(storage.pathFor(key));
      } catch (err) {
        if (err && err.code === 'ENOENT') continue;
        throw err;
      }
      for (const e of entries) {
        if (!e.isFile() || !e.name.toLowerCase().endsWith(suffix)) continue;
        if (suffix === '.json' && /\.meta\.json$/i.test(e.name)) continue;
        const id = e.name.slice(0, -suffix.length);
        found.set(`${folder}/${id}`, { folder, id });
      }
    }
  }
  return [...found.keys()].sort().map((k) => found.get(k));
}

module.exports = {
  keepSensitiveConfigurationInMemory,
  checkLegacyConfigurationPair,
  legacyConfigurationArtifacts,
  legacyCopyFolders,
  legacyCopyWarning,
  isLegacyCopyRefusal,
  SENSITIVE_FOLDERS,
  LEGACY_COPY_CODE,
};
