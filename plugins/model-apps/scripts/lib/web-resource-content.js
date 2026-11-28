'use strict';
// A spec web resource as the SDK options the build sends, and how it compares with the content an environment holds.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const fs = require('node:fs');
const { resolveAppSource } = require('./app-source-path.js');

// Map an App Spec web resource to SDK createWebResource options. Content comes from inline
// `content` (text), `contentBase64`, or a `contentPath` read relative to the app folder.
function webResourceOpts(wr, appDir) {
  const o = { name: wr.name, displayName: wr.displayName || wr.name, type: String(wr.type || 'js').toLowerCase() };
  if (wr.description) o.description = wr.description;
  if (wr.contentBase64 !== undefined) o.contentBase64 = wr.contentBase64;
  else if (wr.content !== undefined) o.content = wr.content;
  else if (wr.contentPath) o.content = fs.readFileSync(resolveAppSource(appDir, wr.contentPath), 'utf8');
  else o.content = '';
  return o;
}

// How the spec's web resource `wr` compares with the content an environment holds for it — `deployed`, the base64 text a read of
// `webresourceset` answers in `content` (the published layer, for a plain read):
//   { state: 'same' }               the bytes the build would write are the deployed bytes
//   { state: 'differs' }            they are not
//   { state: 'unknown', reason }    one side cannot be read: the spec's source (a contentPath that is not there), or an answer with no content
// The bytes are the ones the SDK sends — `contentBase64` as given, `content` as UTF-8 (webResourceOpts) — and compares when it reads a write back
// to confirm it, so a web resource an earlier build wrote from the same spec compares the same. The ONE comparison behind the build's reuse line
// and verify's web-resource check, so the two cannot disagree about whether an edit was deployed.
function webResourceContentState(wr, appDir, deployed) {
  if (typeof deployed !== 'string') return { state: 'unknown', reason: 'the environment answered no content' };
  let options;
  try {
    options = webResourceOpts(wr, appDir);
  } catch (err) {
    const source = typeof wr.contentPath === 'string' && wr.content === undefined && wr.contentBase64 === undefined ? `contentPath ${JSON.stringify(wr.contentPath)}: ` : '';
    return { state: 'unknown', reason: `the spec's content could not be read (${source}${(err && err.message) || err})` };
  }
  const wanted = options.contentBase64 !== undefined ? Buffer.from(String(options.contentBase64), 'base64') : Buffer.from(String(options.content), 'utf8');
  return { state: Buffer.from(deployed, 'base64').equals(wanted) ? 'same' : 'differs' };
}

module.exports = { webResourceOpts, webResourceContentState };
