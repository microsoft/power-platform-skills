'use strict';
// `--require`d into a command's process through NODE_OPTIONS, so a Node process the command starts is recorded too. When the process
// exits it appends ONE JSON line to the file MODULE_COUNT_FILE names:
//   { pid, ppid, main, first, loaded }
// `loaded` is every file this process's requires loaded, each once: those whose load finished, in the order they finished (recorded
// when the load returns, whatever the cache holds then or later: a module that took itself out of the cache as it was evaluated, or
// was evicted before the process ends, is still counted, and one whose evaluation threw is not), then those still being evaluated when the process ended (the entry script itself, when it exits
// from its own top level). `first` is the same list as it stood when the process first wrote to stdout or stderr (null when it
// wrote nothing): what a person waits for before the command answers. `main` (the script Node was started with) and `ppid` tell
// the command's own process from a child's.
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const out = process.env.MODULE_COUNT_FILE;
if (out) {
  const loaded = [];
  const seen = new Set();
  let first = null;
  // What is loaded now: every finished load, and every file the cache holds that is still being evaluated.
  const now = () => [...loaded, ...Object.keys(require.cache).filter((file) => !seen.has(file))];
  const realLoad = Module._load;
  Module._load = function countedLoad(request, parent, isMain) {
    const exports = realLoad.apply(this, arguments);
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the real load has answered; nothing to name */ }
    // A built-in has no file (it resolves to its own name, `fs` or `node:fs`): what resolves to a path is a loaded file.
    if (file !== null && path.isAbsolute(file) && !seen.has(file)) { seen.add(file); loaded.push(file); }
    return exports;
  };
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    stream.write = function countedWrite(...args) {
      if (first === null) first = now();
      return write.apply(this, args);
    };
  }
  process.on('exit', () => {
    fs.appendFileSync(out, `${JSON.stringify({ pid: process.pid, ppid: process.ppid, main: process.argv[1] || null, first, loaded: now() })}\n`);
  });
}
