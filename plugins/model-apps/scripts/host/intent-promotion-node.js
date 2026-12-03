'use strict';
// The Node host of the intent-page promotion (engine/features/pages/intent-promotion.js): the working folder and the App Spec through
// node:fs and node:path, and this process's shared page readers (lib/typescript-views.js — the vendored compiler and the lexer-alone
// switch). The modules are read at each call, as the promotion always read them.
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../../engine/features/pages/intent-promotion.js');
const { typescriptViews, parseViews, guessedPageViews } = require('../lib/typescript-views.js');

const files = Object.freeze({
  resolveIn: (folder, file) => path.resolve(folder, file),
  relative: (from, to) => path.relative(from, to),
  isAbsolute: (p) => path.isAbsolute(p),
  exists: (p) => fs.existsSync(p),
  readText: (p) => fs.readFileSync(p, 'utf8'),
  writeText: (p, text) => fs.writeFileSync(p, text, 'utf8'),
  remove: (p) => fs.unlinkSync(p),
  rename: (from, to) => fs.renameSync(from, to),
});
const pageViews = Object.freeze({
  typescriptViews: (...args) => typescriptViews(...args),
  parseViews: (...args) => parseViews(...args),
  guessedPageViews: (...args) => guessedPageViews(...args),
});

const validatePage = (page, absWorkingDir, options) => engine.validatePage(page, absWorkingDir, options, { files, pageViews });
const promoteIntentPages = (input) => engine.promoteIntentPages(input, { files, pageViews });

module.exports = { validatePage, promoteIntentPages };
