'use strict';
// A tiny engine folder written for one test — `plant({ 'index.js': '…', 'lib/a.js': '…' })` → its root — removed when the
// test file ends. Used to feed the bundler, the static scan and the strict realm a fixture engine with one planted fault.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** @param {typeof import('node:test')} test  the test module whose `after` hook removes the folders */
function planter(test) {
  const roots = [];
  test.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });
  return function plant(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-bundle-'));
    roots.push(root);
    for (const [rel, text] of Object.entries(files)) {
      const file = path.join(root, ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    return root;
  };
}

module.exports = { planter };
