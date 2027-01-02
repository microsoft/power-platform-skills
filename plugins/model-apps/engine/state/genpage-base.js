'use strict';
// Base marker for /genpage divergence detection (#673).
//
// A page kept in source control and a page edited in the maker portal otherwise last-save-wins:
// an upload replaces whatever is deployed, and nothing in the upload says whether that was still
// the copy this file was generated or downloaded from.
//
// The marker is a sibling dotfile of the code file, `<dir>/.<basename>.genpage-base.json`. It
// stores hashes and ids only - never an environment URL - so a user may commit it with the page.
// `appId` is optional: a page created before any app held it (an upload with no --app-id) is recorded
// with the page alone, and the first update that names the app the page was then placed in - which
// proves its own membership first - goes ahead on that marker and records the app (compareWithMarker).
//
// `unfinished` is optional too: an upload that CREATED the page records what is left of it - `publish` (the page was written and its publish failed) or `place` (it was
// asked to place the page in an app, and that, with the publish, is not done) - until it is done. It says "this tool created this page, and its creation is not complete",
// which is what lets exactly that page be completed by an upload that names it (`--page-id`), without the proof an ordinary update makes of the page's place in the app's
// navigation: an unfinished page is not in the navigation yet, so that proof could never be made. It proves nothing else, and no other page. It is cleared when the page is
// finished, so that the proof of the page's place in an app is made again for every update after it.
// `sent` goes with it, and with nothing else: the marks of every field that upload sent (page-content-marks.js), which the run that finishes the page holds the page to.
// A marker an earlier release left unfinished has none.
//
// `publishOwed`, with `sent` in the same way, is an UPDATE whose publish failed or may have been applied: the page is in its app, so nothing about it is unfinished, but the
// run that publishes it again holds the page to what was sent and looks at its published copy first - or, with something new to write, holds the fields it writes to it.
//
// `later`, beside `sent` in either: for each write a run after it sent and never learned the outcome of, the marks of the whole page as that write leaves it, the source hashed as `deployedSha256` is. The page is in one of these states or in `sent`'s, never in a mix; the next answered write drops them.
// An entry that is not a whole set of marks is read as `{}`: a write nothing is known of, which stops the next run (finishing-page.js ownStates).
const UNFINISHED = new Set(['publish', 'place']);
//
// `settings` is what this maker knows of the page's settings (page-content-marks.js SETTINGS): a hash of each as they last GAVE it to an upload or DOWNLOADED it, null for one known to be
// empty. A setting that is not there is one nothing is known of, as in the marker of an earlier release, which has no `settings`. It is never what the page was merely found to hold, which may be
// someone else's, but for a page its maker keeps as it is (keepPage). A value that cannot be read is no page's (readSettings). An earlier release ignores the key, and drops it with the next marker it writes. So it does with `runtime`, the hash of the compiled output the last answered upload left (page-content-marks.js outputLeft), absent where that is not known.
// `settingsSent`, beside it: for each update sent whose outcome nobody learned, { source, settings, runtime }, the page as that write leaves it (`runtime`, its compiled output, where the SDK could still say it). An upload writes a page in one change set, so only a
// page that holds that very source can be that write's. An entry that cannot be read vouches for nothing and is left out; the next answered write drops them all.
//
// A page an earlier release deployed through pac carries a UTF-8 BOM and a final CRLF that pac's
// download wrote (measured); the SDK stores a page's text exactly. A page uploaded as LF with no BOM
// must hash equal to either, or every edit-flow update would look diverged. Trailing whitespace-only
// lines are not content: that final CRLF is one of them. Whitespace inside a line, and blank lines
// between content, stay - those are the page.

const { sha256Of } = require('./hashing.js');
const { areMarks, contentMarks, keysDiffering, leftOut, settingsMarks, SETTINGS, readSettings, settingsOfConfig } = require('./page-content-marks.js');

// The marker's reads and writes go through a `files` port (path math, the checked reads and the plugin's safe write and remove), and
// its stamp through a `clock`; each such function takes them as its last argument. scripts/host/genpage-base.js binds them to Node's,
// so every caller keeps the API it had. Its text is scrubbed through the host's `redact.text` before the store sees it. The hashing and the
// comparisons do no I/O; they take the host's `hash` from the same optional last argument (hashing.js), or hash with the engine's own.

const SOURCES = new Set(['download', 'upload', 'upload-unverified']);
const SHA256_RE = /^[0-9a-f]{64}$/;

function normalizePageText(text) {
  let s = String(text == null ? '' : text);
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = s.split('\n');
  while (lines.length && /^\s*$/.test(lines[lines.length - 1])) lines.pop();
  return lines.join('\n');
}

function pageHash(text, ports) {
  return sha256Of(ports)(normalizePageText(text));
}

function markerPath(codeFile, { files }) {
  return files.join(files.dirname(codeFile), `.${files.basename(codeFile)}.genpage-base.json`);
}

function deployedCopyPath(codeFile, { files }) {
  return files.join(files.dirname(codeFile), `${files.basename(codeFile)}.deployed.tsx`);
}

const sentOf = ({ sent, later }) => (areMarks(sent) ? { sent, ...(later === undefined ? {} : { later: [].concat(later).map((marks) => (areMarks(marks) ? marks : {})) }) } : {});
const unfinishedOf = (marker) => (marker && UNFINISHED.has(marker.unfinished) ? { unfinished: marker.unfinished, ...sentOf(marker) }
  : marker && marker.publishOwed === true && areMarks(marker.sent) ? { publishOwed: true, ...sentOf(marker) } : {});

const settingsOf = ({ settings, settingsSent, runtime } = {}) => {
  const sent = (Array.isArray(settingsSent) ? settingsSent : []).filter((write) => write && SHA256_RE.test(write.source) && write.settings && typeof write.settings === 'object')
    .map((write) => ({ source: write.source, settings: readSettings(write.settings), ...(SHA256_RE.test(write.runtime) ? { runtime: write.runtime } : {}) }));
  return { ...(settings === undefined ? {} : { settings: readSettings(settings) }), ...(sent.length ? { settingsSent: sent } : {}), ...(SHA256_RE.test(runtime) ? { runtime } : {}) };
};

// A marker that is not a regular file with one name is absent, not a base. A symlink would be
// read from outside the folder; a hard link shares its bytes with another name, so it is not a
// file this tool recorded. Missing, unreadable, and the wrong shape are the same answer: no base.
function readMarker(codeFile, ports) {
  const { files } = ports;
  const p = markerPath(codeFile, ports);
  let st;
  try {
    st = files.lstat(p);
  } catch {
    return null;
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink > 1) return null;
  let raw;
  try {
    raw = files.readText(p).replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.version !== 1) return null;
  if (typeof parsed.pageId !== 'string' || !parsed.pageId.trim()) return null;
  // Absent, or null, is a page recorded before any app held it; a value must be a usable id.
  const hasApp = parsed.appId !== undefined && parsed.appId !== null;
  if (hasApp && (typeof parsed.appId !== 'string' || !parsed.appId.trim())) return null;
  const deployedSha256 = String(parsed.deployedSha256 || '').toLowerCase();
  const localSha256 = String(parsed.localSha256 || '').toLowerCase();
  if (!SHA256_RE.test(deployedSha256) || !SHA256_RE.test(localSha256)) return null;
  if (!SOURCES.has(parsed.source)) return null;
  return {
    version: 1,
    pageId: parsed.pageId.toLowerCase(),
    ...(hasApp ? { appId: parsed.appId.toLowerCase() } : {}),
    deployedSha256,
    localSha256,
    recordedAt: parsed.recordedAt,
    source: parsed.source,
    // Only a state this module writes is one, so a hand-edited value can never be read as one.
    ...unfinishedOf(parsed),
    ...settingsOf(parsed),
  };
}

function writeMarker(codeFile, marker, ports) {
  const pageId = String(marker && marker.pageId || '').trim().toLowerCase();
  const appId = String(marker && marker.appId || '').trim().toLowerCase();
  const deployedSha256 = String(marker && marker.deployedSha256 || '').toLowerCase();
  const localSha256 = String(marker && marker.localSha256 || '').toLowerCase();
  const source = marker && marker.source;
  if (!pageId) {
    throw new Error('writeMarker: pageId is required');
  }
  if (!SHA256_RE.test(deployedSha256) || !SHA256_RE.test(localSha256)) {
    throw new Error('writeMarker: deployedSha256 and localSha256 must be sha256 hex');
  }
  if (!SOURCES.has(source)) {
    throw new Error('writeMarker: source must be download, upload, or upload-unverified');
  }
  const body = {
    version: 1,
    pageId,
    // No key at all for a page no app held yet, rather than an empty one a reader would have to tell from a bad value.
    ...(appId ? { appId } : {}),
    deployedSha256,
    localSha256,
    recordedAt: (marker && marker.recordedAt) || new Date(ports.clock.now()).toISOString(),
    source,
    // Absent unless set: a finished page's marker says nothing of what is left.
    ...unfinishedOf(marker),
    ...settingsOf(marker),
  };
  // writeFileSafe refuses a link, a junction, a hard link, and a non-file at the marker name,
  // and replaces the directory entry rather than following one planted after the check.
  ports.files.writeSafe(markerPath(codeFile, ports), ports.redact.text(`${JSON.stringify(body, null, 2)}\n`), { encoding: 'utf8' });
  return body;
}

function deleteMarker(codeFile, ports) {
  ports.files.removeSafe(markerPath(codeFile, ports));
}

function compareWithMarker(marker, { pageId, appId, deployedText, localText } = {}, ports) {
  if (!marker) return { marker: 'absent', deployed: 'unknown', local: 'no-base' };
  // A marker recorded with an app is for that page in that app. One recorded with none - the page was created before any app held it -
  // is for the page alone: the update that names an app proves the page is in that app's navigation before it asks about the marker, so
  // the app adds nothing to what the marker has to match, and the update then records it (genpage-upload.js).
  const samePage = marker.pageId === String(pageId || '').toLowerCase()
    && (marker.appId === undefined || marker.appId === String(appId || '').toLowerCase());
  if (!samePage) return { marker: 'other-page', deployed: 'unknown', local: 'no-base' };
  const deployed = deployedText == null
    ? 'unknown'
    : (pageHash(deployedText, ports) === marker.deployedSha256 ? 'unchanged' : 'changed');
  const local = localText == null
    ? 'no-base'
    : (pageHash(localText, ports) === marker.localSha256 ? 'unchanged' : 'changed');
  return { marker: 'present', deployed, local };
}

/**
 * Keeps what someone changed on a page (genpage-base.js check --keep): a setting that is not as this maker last gave it, or, while an update still owes the page's publish, anything that update did
 * not send. The next upload is then held to the page as it is now (`page`, as the backend reads it), so what is changed after this is still caught; an owed publish stays owed. Only the marker is
 * written. An upload that gives one of these settings again writes it, so both answers say which flag to leave out.
 * `localSha256`: the hash of the code file, whose own source is never someone's change to lose.
 * @returns {null | { code?: string, error: string }} why nothing was kept: nothing was changed, or the page's source is neither the file's nor one this maker's uploads sent - that change would be
 *   lost with the next upload of the file, which does not have it
 */
function keepPage({ codeFile, pageId, appId, page, localSha256 }, ports) {
  const marker = readMarker(codeFile, ports);
  const { marker: here } = compareWithMarker(marker, { pageId, appId }, ports);
  const now = settingsMarks(page, SETTINGS, sha256Of(ports));
  const { later = [], settingsSent, recordedAt, ...rest } = here === 'present' ? marker : {};
  // By what was last given or by what was sent: a run that left someone's setting alone, and whose publish failed too, has theirs on record as sent.
  const before = [rest.unfinished ? {} : rest.settings || {}, rest.publishOwed ? rest.sent : {}];
  const changed = SETTINGS.filter((key) => before.some((marks) => key in marks && marks[key] !== now[key]));
  const source = pageHash(page.source, ports);
  const inFile = source === localSha256; // a write of this file whose answer was lost, or the same code saved by someone else: nothing of it is lost with the next upload
  if (!rest.publishOwed && !changed.length && !(here === 'present' && source !== rest.deployedSha256)) return { error: 'there is nothing to keep: the base marker beside the file records no publish of this page that is owed, and no setting that was changed since. Nothing was recorded.' };
  if (source !== rest.deployedSha256 && !inFile && !later.some((state) => state.source === source)) {
    const without = leftOut(changed);
    return { code: 'deployed-changed', error: `the page's source was changed too, and your file does not have that change: take it into the file, and then upload it with --overwrite-deployed${without ? ` added and ${without}, or it writes over what you want to keep` : ''}. Nothing was recorded.` };
  }
  try { writeMarker(codeFile, { ...rest, deployedSha256: source, ...(inFile ? { localSha256: source } : {}), settings: now, runtime: contentMarks(page, sha256Of(ports)).runtime, ...(rest.publishOwed ? { sent: contentMarks(page, sha256Of(ports)) } : {}) }, ports); } catch (e) { return { error: `the base marker could not be written (${(e && e.message) || e}), so nothing was kept` }; }
  return null;
}

/**
 * Takes `unfinished` off the marker of a page another command finished (genpage.js add-to-app --code-file), which that command has proved to be published as it is saved and shown by its app: the
 * proof of its place in the app is made again for every update from here on. What the page holds is kept as its maker keeps it with keepPage: the settings are known as they are now. A source that
 * is not the one this maker's upload sent is not taken over: the marker keeps its hash, so the next upload of the file stops over that change as over any other, and shows it.
 * @returns {{ kept: string[] }} the fields (page-content-marks.js) in which the page is not as that upload, or a later one without an answer, sent it; what a marker without `sent` cannot tell is the source alone
 */
function finishMarker({ codeFile, pageId, appId, page }, ports) {
  const { unfinished, sent, later = [], settingsSent, recordedAt, ...rest } = readMarker(codeFile, ports);
  const now = { ...contentMarks(page, sha256Of(ports)), source: pageHash(page.source, ports) };
  const states = [{ ...sent, source: rest.deployedSha256 }, ...later.filter(areMarks)];
  const nearest = states.map((state) => ({ state, kept: keysDiffering(state, now, Object.keys(state)) })).reduce((best, next) => (next.kept.length <= best.kept.length ? next : best));
  writeMarker(codeFile, { ...rest, pageId, appId, deployedSha256: nearest.state.source, settings: settingsMarks(page, SETTINGS, sha256Of(ports)), runtime: now.runtime }, ports);
  return { kept: nearest.kept };
}

// LCS-free multiset delta: a line that appears twice on one side and once on the other counts
// as one added or removed, not as a full rewrite. Normalized the same way as the hash, so the
// BOM and final CRLF a page an earlier release deployed carries do not inflate a summary of a real
// content change.
function lineDelta(a, b) {
  const count = (text) => {
    const normalized = normalizePageText(text);
    const lines = normalized === '' ? [] : normalized.split('\n');
    const map = new Map();
    for (const line of lines) map.set(line, (map.get(line) || 0) + 1);
    return map;
  };
  const left = count(a);
  const right = count(b);
  let added = 0;
  let removed = 0;
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const na = left.get(key) || 0;
    const nb = right.get(key) || 0;
    if (nb > na) added += nb - na;
    if (na > nb) removed += na - nb;
  }
  return { added, removed };
}

// Read a code file only when it is a regular file with one name. Hashing through a symlink would
// record bytes from outside the folder the caller named.
function readPlainText(filePath, { files }) {
  let st;
  try {
    st = files.lstat(filePath);
  } catch (e) {
    const err = new Error(`could not read ${filePath}: ${(e && e.message) || e}`);
    err.code = e && e.code;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
    const err = new Error(`${filePath} is not a plain file`);
    err.code = 'UNSAFE_OUTPUT';
    throw err;
  }
  return files.readText(filePath);
}

/**
 * What `genpage-base.js record` knows of the settings of the page it records, as marks, or undefined: from the config.json beside the code file in a folder named after the page, which is where a
 * download puts the two - unless the marker is newer, for an upload changes the page and leaves that file as it was. Taken whole: a value the marker held is not mixed in.
 * Else as the marker of the same page has them: those of a write without an answer where the page now holds that write's source, and without the model where it holds another one.
 * @throws when that config.json is there and cannot be used: a link, not JSON, not a page's settings
 */
function recordedSettings({ codeFile, pageId, deployedSha256 }, ports) {
  const { files } = ports;
  const page = String(pageId).trim().toLowerCase();
  const marker = readMarker(codeFile, ports);
  const own = marker && marker.pageId === page ? marker : {};
  const folder = files.dirname(files.resolve(codeFile));
  if (files.basename(folder).toLowerCase() === page) {
    const config = files.join(folder, 'config.json');
    let st = null;
    try { st = files.lstat(config); } catch (e) { if (!e || e.code !== 'ENOENT') throw new Error(`could not read ${config}: ${(e && e.message) || e}`); }
    if (st) {
      let settings;
      try { settings = settingsOfConfig(readPlainText(config, ports)); } catch (e) { throw new Error(`the settings in ${config} cannot be used: ${(e && e.message) || e}`); }
      if (!(st.mtimeMs < Date.parse(own.recordedAt))) return settings;
    }
  }
  const sent = (own.settingsSent || []).filter((write) => write.source === deployedSha256).pop();
  // Over a source that is not the marker's, what is known of the model is out of date: a prompt in Maker writes the code and, asked or not, its own model with it, and keeps the rest.
  const { model, ...rest } = own.settings || {};
  return sent ? sent.settings : own.settings && own.deployedSha256 !== deployedSha256 ? rest : own.settings;
}

module.exports = {
  normalizePageText,
  pageHash,
  markerPath,
  deployedCopyPath,
  readMarker,
  writeMarker,
  deleteMarker,
  compareWithMarker,
  keepPage,
  finishMarker,
  lineDelta,
  readPlainText,
  recordedSettings,
};
