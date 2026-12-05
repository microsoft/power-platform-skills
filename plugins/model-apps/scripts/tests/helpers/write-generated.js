'use strict';
// Writes a generated file (the architecture baselines, the structure and test maps, the operations catalogue) the way a clean
// checkout holds it. The repository stores these files with LF, but a Windows checkout with core.autocrlf=true holds them as CRLF
// in the working tree. A generator that wrote LF over such a file would leave it showing as modified in `git status` although
// `git diff` is empty, so a clean checkout would not stay clean after the regenerate commands. So the text is written in the
// file's own line endings (LF for a new file), and not written at all when no byte would change.

const fs = require('node:fs');
const path = require('node:path');

// `text` in the line endings of `existing` (null for a file that is not there yet): CRLF when the file holds any CRLF, else LF.
function inLineEndingsOf(existing, text) {
  const lf = text.replace(/\r\n/g, '\n');
  return existing !== null && existing.includes('\r\n') ? lf.replace(/\n/g, '\r\n') : lf;
}

/** Writes `text` to `file` in the file's own line endings; returns false, and leaves the file untouched, when nothing would change. */
function writeGenerated(file, text) {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const next = inLineEndingsOf(existing, text);
  if (existing === next) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return true;
}

module.exports = { writeGenerated, inLineEndingsOf };
