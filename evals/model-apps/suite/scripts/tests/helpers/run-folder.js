'use strict';
// A run's folder named by a token in what the run printed and sent, whichever way the run reached it — and the other parts of a recorded path
// that belong to the machine and not to the run: the plugin's temp folder's POSIX `-<uid>` suffix, the platform's separator, and the folder's
// depth (a path recorded relative to the run's folder, whichever spelling the run used).
//
// WHY. A script resolves the folder it is handed, so what it prints can name the folder's real path rather than the path the test made: on a
// runner whose temp folder is reached through a link (macOS: /var -> /private/var) or a short name (Windows: C:\Users\RUNNER~1, which
// fs.realpathSync.native writes out as C:\Users\runneradmin) the two differ. Either is the folder. Each form is replaced as it is and as JSON
// writes it (a backslash doubled), the longest first, so a form that holds another (/private/var/... holds /var/...) is not left half replaced.
// On Windows a path is also written with forward slashes (C:/Users/...), and the file system ignores letter case — a drive letter can come back
// as `c:` from one call and `C:` from another — so there a form is matched in either case. Without this a recorded path depends on how the
// runner's temp folder is spelled, and a pin recorded on one machine fails on another: a path made relative to the folder as the test spelled
// it, while the script named the file through the real path, climbs out of the folder (`../../../../runneradmin/AppData/...`).
const fs = require('node:fs');
const path = require('node:path');

// The plugin's own temp folder (scripts/host/temp-workspace.js workspaceParent): `<temp>/power-platform-skills-model-apps` on Windows,
// `<temp>/power-platform-skills-model-apps-<uid>` on POSIX, e.g. `/tmp/power-platform-skills-model-apps-1001`.
const PLUGIN_TEMP_FOLDER = /^power-platform-skills-model-apps(?:-\d+)?$/;

// `deps` (tests): `platform` ('win32' or a POSIX name; default process.platform) and `realpaths` (the functions that answer the folder's other
// spellings; default fs.realpathSync.native and fs.realpathSync). A spelling that cannot be read (the folder is gone) is the folder as made.
function spellingsOf(dir, { platform = process.platform, realpaths = [fs.realpathSync.native, fs.realpathSync] } = {}) {
  const win = platform === 'win32';
  const seen = new Set();
  const out = [];
  const add = (form) => {
    const key = win ? form.toLowerCase() : form;
    if (!seen.has(key)) { seen.add(key); out.push(form); }
  };
  const real = (fn) => { try { return fn(dir); } catch { return dir; } };
  for (const form of [dir, ...realpaths.map(real)]) {
    if (typeof form !== 'string' || form === '') continue;
    add(form);
    if (win) add(form.replace(/\\/g, '/'));
  }
  return out.sort((a, b) => b.length - a.length);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} dir - the folder the test made
 * @param {string} [token] - what stands for it
 * @param {{ platform?: string, realpaths?: Function[] }} [deps]
 * @returns {(text: string) => string}
 */
function runFolderNormaliser(dir, token = '<RUN>', deps = {}) {
  const win = (deps.platform || process.platform) === 'win32';
  const forms = spellingsOf(dir, deps)
    .flatMap((form) => [form, JSON.stringify(form).slice(1, -1)])
    .filter((form, i, all) => all.indexOf(form) === i)
    .sort((a, b) => b.length - a.length);
  // One pass, the alternatives longest first: at each place the longest spelling that matches is the one replaced.
  const pattern = new RegExp(forms.map(escapeRegExp).join('|'), win ? 'gi' : 'g');
  return (text) => text.replace(pattern, () => token);
}

/**
 * A path the run named, relative to the run's folder in whichever spelling it was named, with forward slashes ('' for the folder itself);
 * null for a path outside the folder. A relative path is resolved against the process's working folder, as the run resolved it.
 * @param {string} dir - the folder the test made
 * @param {{ platform?: string, realpaths?: Function[] }} [deps]
 * @returns {(p: unknown) => string | null}
 */
function runFolderRelative(dir, deps = {}) {
  const win = (deps.platform || process.platform) === 'win32';
  const api = win ? path.win32 : path.posix;
  const fold = (text) => (win ? text.toLowerCase() : text);
  const bases = [...new Set(spellingsOf(dir, deps).map((form) => api.resolve(form)))].sort((a, b) => b.length - a.length);
  return (p) => {
    if (typeof p !== 'string' || p === '') return null;
    const abs = api.resolve(p);
    for (const base of bases) {
      if (fold(abs) === fold(base)) return '';
      const prefix = base.endsWith(api.sep) ? base : `${base}${api.sep}`;
      if (fold(abs).startsWith(fold(prefix))) return abs.slice(prefix.length).split(api.sep).join('/');
    }
    return null;
  };
}

// A path under the run's folder written with forward slashes, whatever the platform's separator, as it is and JSON-escaped:
// `<RUN>\\app\\page.tsx` and `<RUN>\app\page.tsx` are both `<RUN>/app/page.tsx`.
const slashRunPaths = (text) => text.replace(/<RUN>(?:\\\\|\\|\/|[\w.@$-])*/g, (p) => p.replace(/\\\\|\\/g, '/'));

// The plugin's temp folder named as it is on Windows: `power-platform-skills-model-apps-1001` is `power-platform-skills-model-apps`.
const withoutUid = (text) => text.replace(/(power-platform-skills-model-apps)-\d+/g, '$1');

/**
 * How many entries a run left in the plugin's temp folder under `tmp` (the run's own TMP / TEMP / TMPDIR): the workspaces nothing removed.
 * The folder is found by its name on either platform — with the POSIX `-<uid>` or without it; a temp folder that holds no plugin folder
 * holds no workspace. Two such folders in one run's temp folder cannot be told apart, and are refused rather than summed.
 * @param {string} tmp
 * @param {{ fs?: typeof fs }} [deps]
 * @returns {number}
 */
function workspacesLeftIn(tmp, deps = {}) {
  const fsx = deps.fs || fs;
  let names;
  try { names = fsx.readdirSync(tmp); } catch (e) { if (e && e.code === 'ENOENT') return 0; throw e; }
  const parents = names.filter((name) => PLUGIN_TEMP_FOLDER.test(name)).sort();
  if (parents.length > 1) throw new Error(`more than one plugin temp folder in ${tmp}: ${parents.join(', ')}`);
  return parents.length ? fsx.readdirSync(path.join(tmp, parents[0])).length : 0;
}

module.exports = { runFolderNormaliser, runFolderRelative, slashRunPaths, withoutUid, workspacesLeftIn };
