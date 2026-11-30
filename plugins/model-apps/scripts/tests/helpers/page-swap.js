'use strict';
// The app and the download the page-tree tests run (download-model-app.test.js, and the child process its crash tests stop part-way):
// an app whose navigation names generative pages, served through the stand-in SDK the other runDownload tests use, and a pages/ folder
// a maker has worked in.
const fs = require('node:fs');
const path = require('node:path');
const { runDownload } = require('../../download-model-app.js');
const { pagesApp } = require('./pages-app.js');
const { fakeGenpage } = require('./fake-genpage.js');

const SWAP_A = '13ecbc57-a3a4-4132-b0a2-a6c6b12691e8';
const SWAP_B = '5c0a4889-45fd-46ea-91a8-ff876914d644';
const MAKER_ONLY = '77777777-7777-4777-8777-777777777777';
const DOWNLOADED_A = 'export default () => "downloaded";\n';

// A pages/ the maker has worked in: a page the app still has (`edited`, by its id), edited, and a page only the maker has.
function seedEditedPages(out, edited = SWAP_A) {
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    fs.writeFileSync(path.join(out, rel), text);
  };
  write(`pages/${edited}/page.tsx`, 'export default () => "edited by the maker";\n');
  write(`pages/${edited}/config.json`, '{"dataSources":["contoso_item"]}');
  write(`pages/${MAKER_ONLY}/page.tsx`, 'export default () => "not uploaded yet";\n');
}

// Every file under `dir` as { 'relative/path': hex bytes }, so two trees compare byte for byte.
function treeBytes(dir) {
  const files = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p).toString('hex');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files;
}

const swapGenpage = () => fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: DOWNLOADED_A }, { pageId: SWAP_B, name: 'Beta' }] });

// Downloads the two-page app into `out`, as a direct download (pages/ written by the download itself) or as the managed download does
// (`managed`: the tree is staged, then checked and published).
async function swapDownload(out, managed) {
  const result = await runDownload({ ...pagesApp([SWAP_A, SWAP_B]), genpage: swapGenpage(), outDir: out, ...(managed ? { stagePages: true } : {}) });
  if (!result.ok) throw new Error(`download failed: ${JSON.stringify(result)}`);
  if (managed) {
    result.stagedPages.check();
    result.stagedPages.publish();
  }
  return result;
}

module.exports = { pagesApp, SWAP_A, SWAP_B, MAKER_ONLY, DOWNLOADED_A, seedEditedPages, treeBytes, swapGenpage, swapDownload };
