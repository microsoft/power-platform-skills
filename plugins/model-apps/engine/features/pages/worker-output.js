'use strict';
// The page worker-output gate: the dispatch stamp and the check the orchestrator runs before it accepts a page a worker wrote.
//
// A partially written `.tsx` can still contain the token `export default`, so existence plus a token scan is not enough: the page goes
// through the same structural gate (page-structure.js) that protects the promotion of intent pages, giving the orchestration an
// executable yes/no answer before it decides whether to run the inline fallback.
//
// A worker that returns without writing leaves whatever was at its path before, and a complete page an earlier attempt left there passes
// every content check: the stale page was deployed instead of taking the inline fallback. So the orchestrator STAMPS each target right
// before it dispatches the page (`--stamp`), and the check refuses a file exactly as it was stamped - same size, modification time and
// content. Any write moves the modification time, so a page rewritten with identical bytes still counts as written. The stamp is a
// sidecar beside the page, `.<name>.dispatch-stamp.json`; a check that finds the page changed consumes it, and one that finds it unchanged
// keeps it, so a retry is refused the same way. A check with no stamp checks the content alone.
//
// Pure: the working folder is the `files` port and the page readers the `pageViews` port (engine/contract/worker-output-ports.js), each
// taken once, before anything is read; the Node host is scripts/host/worker-output-node.js.

const { takePorts } = require('../../support/required-ports.js');
const { sha256 } = require('../../support/hash.js');
const { decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');
const { pageStructure } = require('./page-structure.js');
const { typescriptProviderOptions } = require('./typescript-provider.js');
const { WORKER_OUTPUT_PORTS } = require('../../contract/worker-output-ports.js');

const STAMP_SUFFIX = '.dispatch-stamp.json';
const codeOf = (e) => (e && e.code) || e;
// The dispatch stamp's path beside the page: `.<name>.dispatch-stamp.json` in the page's own folder.
const sidecarOf = (files, abs) => files.join(files.parentOf(abs), `.${files.baseName(abs)}${STAMP_SUFFIX}`);

function stampPageTarget({ filePath }, ports) {
  const { files } = takePorts('stampPageTarget', ports, WORKER_OUTPUT_PORTS.stamp);
  if (!filePath) return { ok: false, action: 'stamp', problems: ['--file is required'] };
  const abs = files.resolve(filePath);
  const fail = (problem) => ({ ok: false, action: 'stamp', filePath: abs, problems: [problem] });
  try {
    // A page whose folder does not exist yet cannot be stale - nothing is there to be left behind - so there is nothing to stamp, and
    // the folder is not created for it: a page never written is caught without one.
    try { files.lstat(files.parentOf(abs)); } catch (e) {
      if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { ok: true, action: 'stamp', filePath: abs, existed: false };
      throw e;
    }
    // The sidecar is written in place, so a link there would put it wherever it points - and a folder or a hard link is not the sidecar
    // this wrote. The page path itself was checked by check-page-files.js.
    const sidecar = sidecarOf(files, abs);
    let side = null;
    try { side = files.lstat(sidecar); } catch (e) { if (!(e && e.code === 'ENOENT')) throw e; }
    if (side && (!side.isFile() || side.nlink > 1)) return fail(`${sidecar} is not a plain file (a link, junction, hard link or folder); remove it and re-run`);
    let state = { existed: false };
    let entry = null;
    try { entry = files.lstat(abs); } catch (e) { if (!(e && e.code === 'ENOENT')) throw e; }
    if (entry) {
      if (!entry.isFile()) return fail('is not a regular file');
      state = { existed: true, size: entry.size, mtimeMs: entry.mtimeMs, sha256: sha256(files.readBytes(abs)) };
    }
    files.writeText(sidecar, JSON.stringify({ filePath: abs, ...state }));
    return { ok: true, action: 'stamp', filePath: abs, existed: state.existed };
  } catch (e) {
    return fail(`could not stamp the page (${codeOf(e)})`);
  }
}

// The stamp for `abs`, or null when there is none. A stamp that cannot be read fails closed - the check can no longer tell this run's
// write from what was there before. Reading never removes it: only a page found CHANGED consumes its stamp. Consuming it on a failed
// check let the very next check - the retry the skill prescribes, or the same command run again - see no stamp and pass the stale page.
function readStamp(files, abs) {
  const sidecar = sidecarOf(files, abs);
  let side;
  try { side = files.lstat(sidecar); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return { unreadable: `could not be inspected (${codeOf(e)})` };
  }
  try {
    if (!side.isFile() || side.nlink > 1) return { unreadable: 'is not a plain file' };
    // Decoded as Buffer#toString('utf8') decodes: an ill-formed sequence becomes U+FFFD and a byte order mark stays (and fails the parse).
    const stamp = JSON.parse(decodeUtf8(files.readBytes(sidecar), UTF8_MODES.REPLACE));
    // Trusted only whole, and only for THIS page. A truncated sidecar (`{"existed":true}`) left every field the check compares
    // undefined, so an unchanged page matched nothing and was accepted, the stamp consumed with it; and a stamp copied from another page
    // compared that page's state.
    const whole = !!stamp && typeof stamp.existed === 'boolean' && typeof stamp.filePath === 'string'
      && (!stamp.existed || (Number.isFinite(stamp.size) && Number.isFinite(stamp.mtimeMs) && /^[0-9a-f]{64}$/.test(String(stamp.sha256))));
    if (!whole) return { unreadable: 'is not a dispatch stamp' };
    if (!files.samePath(stamp.filePath, abs)) return { unreadable: 'belongs to another page' };
    return stamp;
  } catch (e) {
    return { unreadable: `could not be read (${(e && e.code) || (e && e.message) || e})` };
  }
}

// Every outcome is a result, never a throw: `ok:false` is what sends the orchestrator to its one inline rewrite, and a folder or an
// unreadable file at the page path used to throw out of the read - an uncaught CLI failure instead of that recovery. lstat, not an
// existence test, so a link there (dangling ones included) is reported as what it is: not a page written in place - the dispatch gate
// (check-page-files.js) refuses a link at a page path before any worker runs.
function validatePageOutput({ filePath, typescript }, ports) {
  const { files, pageViews } = takePorts('validatePageOutput', ports, WORKER_OUTPUT_PORTS.check);
  if (!filePath) return { ok: false, filePath, problems: ['--file is required'] };
  const abs = files.resolve(filePath);
  const fail = (problem) => ({ ok: false, filePath: abs, problems: [problem] });
  let entry;
  try { entry = files.lstat(abs); } catch (e) {
    return fail(e && e.code === 'ENOENT' ? 'file was never written' : `file could not be inspected (${codeOf(e)})`);
  }
  const stamp = readStamp(files, abs);
  if (stamp && stamp.unreadable) {
    // A link or hard link there is refused by --stamp too, so re-stamping cannot clear it: say what does.
    const remedy = /plain file/.test(stamp.unreadable) ? 'remove it and re-run' : 'stamp the page again before its next write';
    return fail(`the dispatch stamp ${stamp.unreadable}; ${remedy}`);
  }
  if (entry.isSymbolicLink()) return fail('is a symbolic link or junction, not a page file written in place');
  if (!entry.isFile()) return fail('is not a regular file');
  let bytes;
  try { bytes = files.readBytes(abs); } catch (e) { return fail(`file could not be read (${codeOf(e)})`); }
  if (stamp && stamp.existed && stamp.size === entry.size && stamp.mtimeMs === entry.mtimeMs && stamp.sha256 === sha256(bytes)) {
    return fail('file is unchanged since the page was dispatched \u2014 the worker did not write it');
  }
  // Written since the stamp (or no stamp at all): the stamp has done its job. Best-effort: the next --stamp overwrites it.
  if (stamp) {
    try { files.remove(sidecarOf(files, abs)); } catch { /* kept */ }
  }
  // `typescript`: a caller's provider (typescript-provider.js) - the parser is handed the resolved namespace, never the provider as given.
  const { ts = null } = typescriptProviderOptions(typescript).parse;
  const { problems, code } = pageStructure(decodeUtf8(bytes, UTF8_MODES.REPLACE), { pageViews, ts });
  // A valid page nested too deeply for the parser is refused with the compile's own code and the page's file, not as the cut-off page the
  // lexer's guess made of it.
  if (code) return { ok: false, filePath: abs, code, problems: problems.map((p) => `page file "${files.baseName(abs)}": ${p}`) };
  return { ok: problems.length === 0, filePath: abs, problems };
}

module.exports = { stampPageTarget, validatePageOutput, STAMP_SUFFIX };
