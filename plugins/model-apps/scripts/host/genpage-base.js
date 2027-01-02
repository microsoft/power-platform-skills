'use strict';
// The Node host module of genpage-base: its logic is engine/state/genpage-base.js, which takes its files and clock as
// ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had. What the marker is, and why,
// is said there.
const { nodePorts } = require('./node/ports.js');
const pure = require('../../engine/state/genpage-base.js');

const { normalizePageText, lineDelta } = pure;
const ports = nodePorts();
const pageHash = (text) => pure.pageHash(text, ports);
const markerPath = (codeFile) => pure.markerPath(codeFile, ports);
const deployedCopyPath = (codeFile) => pure.deployedCopyPath(codeFile, ports);
const readMarker = (codeFile) => pure.readMarker(codeFile, ports);
const writeMarker = (codeFile, marker) => pure.writeMarker(codeFile, marker, ports);
const deleteMarker = (codeFile) => pure.deleteMarker(codeFile, ports);
const compareWithMarker = (marker, options) => pure.compareWithMarker(marker, options, ports);
const keepPage = (kept) => pure.keepPage(kept, ports);
const finishMarker = (finished) => pure.finishMarker(finished, ports);
const recordedSettings = (page) => pure.recordedSettings(page, ports);
const readPlainText = (filePath) => pure.readPlainText(filePath, ports);

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  normalizePageText, pageHash, markerPath, deployedCopyPath, readMarker, writeMarker, deleteMarker, compareWithMarker, lineDelta, readPlainText, keepPage, recordedSettings, finishMarker,
};
