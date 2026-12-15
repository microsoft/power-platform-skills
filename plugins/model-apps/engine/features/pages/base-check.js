'use strict';
// How a local page file stands against the page deployed and the base marker beside it (the page.baseCheck operation, printed by
// scripts/genpage-base.js check). Moved here from the script's `check`: read the local file, read the deployed page, read the marker,
// compare. Read-only: what the caller writes after it (the deployed copy for review) is the caller's. The marker's rules, the hashing
// and the line delta are engine/state/genpage-base.js's, over the `files` methods this is handed — reads and path math only.

const base = require('../../state/genpage-base.js');

/**
 * @param {{ files: object, pageRead: (pageId: string) => Promise<{ source: string }> }} ports
 *   files: resolve, join, dirname, basename, lstat, readText; pageRead: the deployed page's text (`source`)
 * @param {{ pageId: string, appId: string, file: string }} input
 * @returns {Promise<{ unreadable: string } | { comparison, deployedSha256, localSha256, contentSame, lines?, deployedText?, deployedCopyPath?, downloadError? }>}
 *   `unreadable`: the local file could not be read (its message), and nothing else was read. `deployedText` and `deployedCopyPath` are
 *   there when the deployed page was read and its content differs from the local file's: the copy the caller writes for review.
 */
async function checkPageBase({ files, pageRead }, { pageId, appId, file }) {
  const ports = { files };
  let localText;
  try {
    localText = base.readPlainText(files.resolve(file), ports);
  } catch (e) {
    // A host's files port may throw something that is not an Error; it is still the file that could not be read.
    return { unreadable: (e && e.message) || String(e) };
  }
  let deployedText = null;
  let downloadError = null;
  try {
    deployedText = (await pageRead(pageId)).source;
  } catch (e) {
    downloadError = (e && e.message) || String(e);
  }
  const comparison = base.compareWithMarker(base.readMarker(file, ports), { pageId, appId, deployedText, localText }, ports);
  const localSha256 = base.pageHash(localText, ports);
  const deployedSha256 = deployedText == null ? null : base.pageHash(deployedText, ports);
  const lines = deployedText == null ? null : base.lineDelta(localText, deployedText);
  const contentSame = deployedSha256 != null && deployedSha256 === localSha256;
  return {
    comparison,
    deployedSha256,
    localSha256,
    contentSame,
    ...(lines ? { lines } : {}),
    // Raw text, not the normalized form: the copy is what the page holds, for the user to diff.
    ...(deployedText != null && !contentSame ? { deployedText, deployedCopyPath: base.deployedCopyPath(file, ports) } : {}),
    ...(downloadError !== null ? { downloadError } : {}),
  };
}

module.exports = { checkPageBase };
