'use strict';
// Child of managed-bindings-inspect-guards.test.js. It opens the managed binding store of the plugin at argv[2] (scripts/host/managed-bindings.js,
// the old path) in the workspace argv[3], with `fs.lstatSync` answering a stats double for the store's own record (and the real
// lstat for every other path), once per double in DOUBLES. Answers, as JSON on stdout, for each double: what the open did (returned, or
// threw with its `code` and message, the record's file name read as <file>), and which of the double's members were read, in order.
//
// The doubles are the shapes an embedder that supplies or instruments lstat can hand the store; the stock Node stats never throw from
// these members. Where the store asks them, and which throw it turns into its own refusal, is what is pinned.
const fs = require('node:fs');
const path = require('node:path');

const [plugin, workspace] = process.argv.slice(2);
// A module since moved from scripts/lib to scripts/host is found there.
const lib = (name) => require(require('./lib-or-host.js').libOrHost(name, path.join(plugin, 'scripts')));
const ENV = 'https://contoso.crm.dynamics.com';
const scope = { workspaceDir: workspace, environment: ENV, appUniqueName: 'contoso_guards', solutionUniqueName: 'ContosoGuards' };

const thrown = (what) => () => { throw new Error(`the double's ${what} was read`); };
// Each double: what each member answers (a function throws when it is read).
const DOUBLES = {
  'a link whose nlink throws': { isSymbolicLink: true, isFile: true, nlink: thrown('nlink'), size: 10 },
  'a non-file whose nlink throws': { isSymbolicLink: false, isFile: false, nlink: thrown('nlink'), size: 10 },
  'a hard link (nlink 2) whose size throws': { isSymbolicLink: false, isFile: true, nlink: 2, size: thrown('size') },
  'a non-link whose isFile throws': { isSymbolicLink: false, isFile: thrown('isFile'), nlink: 1, size: 10 },
};

function statsDouble(shape, reads) {
  const double = {};
  for (const [name, value] of Object.entries(shape)) {
    const method = name.startsWith('is');
    Object.defineProperty(double, name, {
      enumerable: true,
      get() {
        if (!method) reads.push(name);
        if (!method && typeof value === 'function') return value();
        return method ? () => { reads.push(`${name}()`); return typeof value === 'function' ? value() : value; } : value;
      },
    });
  }
  return double;
}

lib('page-ownership-records.js').workspaceRoot(workspace, true);
const mb = lib('managed-bindings.js');
const realLstat = fs.lstatSync;
const answer = {};
for (const [label, shape] of Object.entries(DOUBLES)) {
  const reads = [];
  let file = null;
  fs.lstatSync = function lstatDouble(target, ...rest) {
    if (path.basename(String(target)).startsWith(mb.PREFIX)) {
      file = path.basename(String(target));
      return statsDouble(shape, reads);
    }
    return Reflect.apply(realLstat, this, [target, ...rest]);
  };
  try {
    mb.openManagedBindings(scope);
    answer[label] = { outcome: 'returned', reads };
  } catch (e) {
    const message = file ? String(e.message).split(file).join('<file>') : String(e.message);
    answer[label] = { outcome: 'threw', code: e.code === undefined ? null : e.code, message, reads };
  } finally {
    fs.lstatSync = realLstat;
  }
}
process.stdout.write(JSON.stringify(answer));
