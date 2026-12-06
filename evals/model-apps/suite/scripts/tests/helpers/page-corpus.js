'use strict';
// Every generative page committed to the repository, in a fixed order: the samples (plugins/model-apps/samples) and the evaluation fixtures
// (evals/model-apps/genpage/fixtures). A fixture folder that holds a RuntimeTypes.ts hands it to each page in that folder, as the build does.
// `id` is the page's path from the repository root with forward slashes, so a report names a page the same way on every OS.
const { REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(REPO_ROOT);
const ROOTS = ['plugins/model-apps/samples', 'evals/model-apps/genpage/fixtures'];

function tsxUnder(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...tsxUnder(full));
    else if (entry.name.endsWith('.tsx')) found.push(full);
  }
  return found;
}

/** @returns {Array<{ id: string, source: string, runtimeTypes: string|undefined }>} */
function committedPages() {
  const pages = [];
  for (const root of ROOTS) {
    for (const file of tsxUnder(path.join(REPO, root))) {
      const types = path.join(path.dirname(file), 'RuntimeTypes.ts');
      pages.push({
        id: path.relative(REPO, file).split(path.sep).join('/'),
        source: fs.readFileSync(file, 'utf8'),
        runtimeTypes: fs.existsSync(types) ? fs.readFileSync(types, 'utf8') : undefined,
      });
    }
  }
  return pages;
}

module.exports = { committedPages, REPO };
