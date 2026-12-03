'use strict';
// A run's folder named by a token in what the run printed and sent, whichever way the run reached it.
//
// WHY. A script resolves the folder it is handed, so what it prints can name the folder's real path rather than the path the test made: on a
// runner whose temp folder is reached through a link (macOS: /var -> /private/var) or a short name (Windows: RUNNER~1) the two differ. Either
// is the folder. Each form is replaced as it is and as JSON writes it (a backslash doubled), the longest first, so a form that holds another
// (/private/var/... holds /var/...) is not left half replaced.
const fs = require('node:fs');

/**
 * @param {string} dir - the folder the test made
 * @param {string} [token] - what stands for it
 * @returns {(text: string) => string}
 */
function runFolderNormaliser(dir, token = '<RUN>') {
  const real = (fn) => { try { return fn(dir); } catch { return dir; } };
  const forms = [...new Set([dir, real(fs.realpathSync.native), real(fs.realpathSync)])]
    .flatMap((form) => [form, JSON.stringify(form).slice(1, -1)])
    .filter((form, i, all) => all.indexOf(form) === i)
    .sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((out, form) => out.split(form).join(token), text);
}

module.exports = { runFolderNormaliser };
