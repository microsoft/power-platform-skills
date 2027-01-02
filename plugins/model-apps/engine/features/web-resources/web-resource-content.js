'use strict';
// A spec web resource as the SDK options the build sends, and how it compares with the content an environment holds.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
//
// No Node: a `contentPath` is read through the `files` port (`appSource` confines it to the app folder, `readText` reads it as
// UTF-8, as fs.readFileSync(file, 'utf8') did), and bytes are made and compared with the engine's helpers: decodeBase64 is
// Buffer.from(text, 'base64') exactly, encodeUtf8 is Buffer.from(text, 'utf8') (a lone surrogate is U+FFFD) and bytesEqual is
// Buffer#equals. scripts/tests/web-resource-golden.test.js pins every answer to the ones the Buffer version gave.
const { takePorts } = require('../../support/required-ports.js');
const { decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8 } = require('../../support/utf8.js');
const { bytesEqual } = require('../../support/bytes.js');

/**
 * @param {{ files: { appSource(appDir: string, rel: string): string, readText(file: string): string } }} ports
 */
function createWebResourceContent(ports) {
  const { files } = takePorts('createWebResourceContent', ports, { files: ['appSource', 'readText'] });

  // Map an App Spec web resource to SDK createWebResource options. Content comes from inline
  // `content` (text), `contentBase64`, or a `contentPath` read relative to the app folder.
  function webResourceOpts(wr, appDir) {
    const o = { name: wr.name, displayName: wr.displayName || wr.name, type: String(wr.type || 'js').toLowerCase() };
    if (wr.description) o.description = wr.description;
    if (wr.contentBase64 !== undefined) o.contentBase64 = wr.contentBase64;
    else if (wr.content !== undefined) o.content = wr.content;
    else if (wr.contentPath) o.content = files.readText(files.appSource(appDir, wr.contentPath));
    else o.content = '';
    return o;
  }

  // How the spec's web resource `wr` compares with the content an environment holds for it - `deployed`, the base64 text a read of
  // `webresourceset` answers in `content` (the published layer, for a plain read), or null, which is how Dataverse answers
  // one that is empty (measured: web-resource-reconcile.js webResourceReads):
  //   { state: 'same' }               the bytes the build would write are the deployed bytes
  //   { state: 'differs' }            they are not
  //   { state: 'unknown', reason }    one side cannot be read: the spec's source (a contentPath that is not there), or an answer with no content
  // The bytes are the ones the SDK sends - `contentBase64` as given, `content` as UTF-8 (webResourceOpts) - and compares when it reads a write back
  // to confirm it, so a web resource an earlier build wrote from the same spec compares the same. The ONE comparison behind the build's reuse line
  // and verify's web-resource check, so the two cannot disagree about whether an edit was deployed.
  function webResourceContentState(wr, appDir, deployed) {
    if (deployed !== null && typeof deployed !== 'string') return { state: 'unknown', reason: 'the environment answered no content' };
    let options;
    try {
      options = webResourceOpts(wr, appDir);
    } catch (err) {
      const source = typeof wr.contentPath === 'string' && wr.content === undefined && wr.contentBase64 === undefined ? `contentPath ${JSON.stringify(wr.contentPath)}: ` : '';
      return { state: 'unknown', reason: `the spec's content could not be read (${source}${(err && err.message) || err})` };
    }
    const wanted = options.contentBase64 !== undefined ? decodeBase64(String(options.contentBase64)) : encodeUtf8(String(options.content));
    return { state: bytesEqual(decodeBase64(deployed === null ? '' : deployed), wanted) ? 'same' : 'differs' };
  }

  return { webResourceOpts, webResourceContentState };
}

module.exports = { createWebResourceContent };
