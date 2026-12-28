'use strict';
// Every module the build command's own process loads, in the order Node loaded it, for a help, a dry run and an apply on each route
// (helpers/dashboard-lost-create.js ROUTES): each command runs in an OS process of its own, its loaded modules listed at exit
// (helpers/loaded-modules-preload.js; require.cache keeps insertion order). Used by sdk-build-entry.test.js, which compares the order
// against the one record-entry-load-order.js recorded from an earlier checkout, and by that recorder.
//
// Each module is named by its path from the plugin root, with `/`; a writer part is named `writer/<file>` wherever it is loaded from
// (lib/build-writer before it moved to the engine, engine/build/writer after; the retained Node parts now in host/build-writer), so a part's move does not by itself read as a change of
// order — where it is loaded, relative to the rest, still does.
//
// The dry run names its spec as `--spec=@file`: the same plan as `--spec @file`, made over the command's whole composition, which is the one
// the reference recorded. The other spelling is the ordinary offline plan, whose own composition loads far less (command-module-count.test.js).
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.join(PLUGIN_ROOT);
const COMMAND = path.join(PLUGIN, 'scripts', 'build-model-app.js');
const CHILD = path.join(__dirname, 'ordinary-view-process.js');
const PRELOAD = path.join(__dirname, 'loaded-modules-preload.js').split(path.sep).join('/');

const nameOf = (file) => path.relative(PLUGIN, file).split(path.sep).join('/').replace(/^(scripts\/lib\/build-writer|scripts\/host\/build-writer|engine\/build\/writer)\//, 'writer/');

// The line the build command's process appended (a process it spawned appends one of its own): the last that loaded the command — for an
// apply, the process the harness runs it in (helpers/ordinary-view-processes.js inProcess).
function commandLine(list) {
  const lines = fs.readFileSync(list, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const own = lines.filter((keys) => keys.includes(COMMAND) || keys.includes(CHILD));
  if (own.length === 0) throw new Error(`no process listed in ${list} loaded the build command`);
  return own.at(-1).map(nameOf);
}

/**
 * @returns {Promise<Record<string, string[]>>} by command ('help', 'dry run', '<route> apply'), the modules its process loaded, in order
 */
async function loadOrders() {
  const org = require('./route-oracle-org.js');
  const L = require('./dashboard-lost-create.js');
  const { appFolder } = require('./build-command-harness.js');
  const { makeTempDir } = require('./temp-dirs.js');
  const orders = {};
  const dir = makeTempDir('entry-load-order');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(org.spec({})));
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  for (const [what, args] of [['help', ['--help']], ['dry run', ['--env', 'https://contoso.crm.dynamics.com', `--spec=@${path.join(dir, 'app-spec.json')}`, '--no-live-plan']]]) {
    const list = path.join(dir, `${what.replace(' ', '-')}.jsonl`);
    const r = spawnSync(process.execPath, [COMMAND, ...args], { cwd: dir, encoding: 'utf8', env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS || ''} --require "${PRELOAD}"`.trim(), LOADED_MODULES_FILE: list } });
    if (!fs.existsSync(list)) throw new Error(`${what}: nothing listed: ${r.stderr}`);
    orders[what] = commandLine(list);
  }
  const was = { options: process.env.NODE_OPTIONS, file: process.env.LOADED_MODULES_FILE };
  try {
    for (const route of L.ROUTES) {
      const app = org.spec({});
      const folder = appFolder(app);
      const list = path.join(path.dirname(folder.appDir), 'loaded.jsonl');
      process.env.NODE_OPTIONS = `${was.options || ''} --require "${PRELOAD}"`.trim();
      process.env.LOADED_MODULES_FILE = list;
      const run = await L.build(route, { app, folder, orgOf: org.makeOrg() });
      if (run.exit !== 0) throw new Error(`${route} apply exited ${run.exit}: ${run.stderr.slice(-1500)}`);
      orders[`${route} apply`] = commandLine(list);
    }
  } finally {
    for (const [name, value] of [['NODE_OPTIONS', was.options], ['LOADED_MODULES_FILE', was.file]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
  return orders;
}

// The modules both lists load, each in its own list's order: equal when every module both load is loaded in the same relative order.
function sharedOrder(a, b) {
  const inB = new Set(b);
  const inA = new Set(a);
  return [a.filter((name) => inB.has(name)), b.filter((name) => inA.has(name))];
}

module.exports = { loadOrders, sharedOrder, nameOf };
