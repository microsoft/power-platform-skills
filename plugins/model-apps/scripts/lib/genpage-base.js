'use strict';
// The Node binding of genpage-base: its logic is state/genpage-base.js (bound for engine/state/), which takes its files and clock as
// ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had. What the marker is, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const pure = require('./state/genpage-base.js');

module.exports = {
  normalizePageText: pure.normalizePageText,
  pageHash: pure.pageHash,
  markerPath: (codeFile) => pure.markerPath(codeFile, nodePorts()),
  deployedCopyPath: (codeFile) => pure.deployedCopyPath(codeFile, nodePorts()),
  readMarker: (codeFile) => pure.readMarker(codeFile, nodePorts()),
  writeMarker: (codeFile, marker) => pure.writeMarker(codeFile, marker, nodePorts()),
  deleteMarker: (codeFile) => pure.deleteMarker(codeFile, nodePorts()),
  compareWithMarker: pure.compareWithMarker,
  lineDelta: pure.lineDelta,
  readPlainText: (filePath) => pure.readPlainText(filePath, nodePorts()),
};
