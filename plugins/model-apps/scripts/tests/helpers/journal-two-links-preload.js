'use strict';
// Preloaded into a build (the command or a direct app.build request) to make the workspace's build journal (`build-log.jsonl`) read as
// a file with a second hard link, which a test cannot make everywhere (a hard link needs one volume and, on some systems, rights): the
// file system's own answer for every path, and for that one its answer with a link count of two.
const fs = require('node:fs');
const path = require('node:path');

const lstat = fs.lstatSync;
fs.lstatSync = function lstatWithTwoLinks(target, ...rest) {
  const st = Reflect.apply(lstat, fs, [target, ...rest]);
  if (st && st.isFile() && path.basename(String(target)) === 'build-log.jsonl') Object.defineProperty(st, 'nlink', { value: 2 });
  return st;
};
