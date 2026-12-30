#!/usr/bin/env node
'use strict';
// Run in a process of its own: `node probe-genpage-backend-hand-ins.js <plugin root>` prints, as JSON, what the page backend at
// `<plugin root>/scripts/host/genpage-sdk.js` (scripts/lib/genpage-sdk.js before it moved there unchanged) did with what the Node host hands it — the plugin this file is in, or a checkout of the code
// before the backend moved into the engine (the recorder of fixtures/genpage-backend-captures.json runs it on that, so the fixture is
// the base's own answer). A fresh process, because what it probes is taken when the binding LOADS.
//
//   receivers   Before the binding loads, every function the capture table says the base took at load and called bare (`load`, `bare`)
//               is replaced on its module by a strict function that records its `this` and then does what the original does. Each
//               operation below then runs, and each replacement that was called says whether it saw `undefined`, as a bare call gives
//               it, or something else. On a host that hands those functions to the engine (createGenpageBackend), each is also called
//               DIRECTLY through what the engine took of its ports (takePorts), with the replacement answering nothing: so a function
//               no operation below reaches is still probed for the receiver the engine calls it with.
//   accesses    Each member of a module the backend loads when an operation needs it (the maker SDK, the HTTP client, the CLI failure
//               words, the app components) is turned into an accessor that records each read made from scripts/host/genpage-sdk.js —
//               the base read them there, in a destructuring at the operation; the binding reads them there for the engine — in order,
//               per operation. A function read is answered by a strict replacement that records its receiver too.
//
//   --guarded   Each of those load-time replacements also throws when any of its own properties a caller could read instead of calling it
//               (`bind`, `call`, `apply`, `name`, `length`) is read: the base only called them, so a host that reads one fails where the
//               base ran.
//
// Only reads made from scripts/host/genpage-sdk.js (or, once the logic moved, engine/features/app/genpage-backend.js) are recorded: a member the maker SDK itself reads of the HTTP client is not the
// backend's, and those modules may change for reasons of their own.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

const ROOT = path.resolve(process.argv[2] || path.join(PLUGIN_ROOT));
const LIB = path.join(ROOT, 'scripts', 'lib');
const BINDING = fs.existsSync(path.join(LIB, 'genpage-sdk.js')) ? path.join(LIB, 'genpage-sdk.js') : path.join(ROOT, 'scripts', 'host', 'genpage-sdk.js');
const TABLE = require('../fixtures/genpage-backend-captures.json');
// The binding's `from` label in the table: its path at the commit the table was recorded from, not where it is now.
const [RECORDED_BINDING] = require('./record-genpage-backend-captures.js').FILES;
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE: accountTable } = require('./fake-genpage-server.js');

const APP = '11111111-2222-4333-8444-555555555555';
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
const HANDED = ['maker-sdk.js', 'sdk-http-client.js', 'cli-failure.js', 'app-components.js'];
const GUARDED = process.argv.includes('--guarded');
const isClass = (fn) => /^class\b/.test(Function.prototype.toString.call(fn));
const key = (row) => `${row.module} ${row.name}`;

let phase = 'load';
let probing = false;
const receivers = {};
const accesses = {};
const seen = (label, self) => {
  const slot = receivers[label] || (receivers[label] = new Set());
  slot.add(self === undefined ? 'undefined' : typeof self === 'object' && self !== null && Object.keys(self).length ? `object with ${Object.keys(self).slice(0, 3).join(', ')}…` : typeof self);
};
function strict(label, original) {
  return function probe(...args) {
    seen(label, this);
    return probing ? undefined : original.apply(this, args);
  };
}

// The capture table's load-time bare functions of the binding, replaced on their modules before it loads.
// A module the table names beside the binding that a recorded move took elsewhere (helpers/module-history.js) is loaded where it is now.
const MOVES = require('./module-history.js').readMoves();
const libFile = (spec) => { const file = path.resolve(LIB, spec); const rel = path.relative(ROOT, file).split(path.sep).join('/'); return fs.existsSync(file) || !MOVES.has(rel) ? file : path.join(ROOT, ...MOVES.get(rel).split('/')); };
const resolveRow = (row) => (row.module.startsWith('node:') ? row.module : libFile(row.module));
for (const row of TABLE.rows) {
  if (row.from !== RECORDED_BINDING || row.moment !== 'load' || row.receiver !== 'bare') continue;
  const holder = require(resolveRow(row));
  const original = holder[row.name];
  if (typeof original !== 'function' || isClass(original)) continue;
  const replacement = strict(key(row), original);
  if (GUARDED) {
    for (const property of ['bind', 'call', 'apply', 'name', 'length']) {
      Object.defineProperty(replacement, property, { configurable: true, get() { throw new Error(`read ${property} of ${key(row)}`); } });
    }
  }
  holder[row.name] = replacement;
}

// The modules an operation loads, each member an accessor that records a read made from the binding's file.
// The base read them in its own file; the engine reads what the binding hands it (a module, or the binding's forwarding accessors).
const READERS = [path.join('scripts', 'lib', 'genpage-sdk.js'), path.join('scripts', 'host', 'genpage-sdk.js'), path.join('engine', 'features', 'app', 'genpage-backend.js')].map((file) => `${path.sep}${file}`);
const fromBinding = () => {
  const stack = new Error().stack.split('\n');
  // [0] "Error", [1] this function, [2] the accessor, [3] the frame that read the member.
  const reader = stack[3] || '';
  return READERS.some((file) => reader.includes(file));
};
const stubs = {};
for (const file of HANDED) {
  const exportsOf = require(libFile(file));
  for (const name of Object.keys(exportsOf)) {
    const original = exportsOf[name];
    const replacement = typeof original === 'function' && !isClass(original) ? strict(`./${file} ${name}`, original) : original;
    Object.defineProperty(exportsOf, name, {
      configurable: true,
      enumerable: true,
      get() {
        if (fromBinding()) (accesses[phase] || (accesses[phase] = [])).push(`${file} ${name}`);
        return stubs[`${phase} ${file} ${name}`] || replacement;
      },
    });
  }
}

// On a host whose binding makes the backend through the engine's factory, what the engine takes of its ports is captured as it takes it.
let taken = null;
const portsFile = path.join(ROOT, 'engine', 'support', 'required-ports.js');
if (fs.existsSync(path.join(ROOT, 'engine', 'features', 'app', 'genpage-backend.js'))) {
  const ports = require(portsFile);
  const real = ports.takePorts;
  // Every argument is passed on: a caller's fourth (the optional ports it takes) is part of what it is answered.
  ports.takePorts = (where, given, ...rest) => {
    const answer = real(where, given, ...rest);
    if (where === 'createGenpageBackend') taken = answer;
    return answer;
  };
}

async function main() {
  const genpageSdk = require(BINDING);
  const run = async (name, fn) => {
    phase = name;
    try {
      await fn();
    } catch (error) {
      (accesses[name] || (accesses[name] = [])).push(`threw ${error && error.code ? error.code : error && error.message}`);
    }
    phase = 'between';
  };

  await run('watchThrottles', () => genpageSdk.watchThrottles({ postRaw: async () => ({ status: 204 }) }, () => {}));
  const server = new FakeGenPageServer();
  server.serveTable(accountTable);
  const genpage = genpageSdk.makeGenpageSdk(INSTANCE, { httpClient: server.http() });
  let pageId;
  const asked = { name: 'Probe', source: SOURCE, dataSources: 'account', model: 'm1', prompt: 'p', agentMessage: 'a' };
  try {
    await run('enumerateEnv', () => genpage.enumerateEnv());
    await run('create', async () => { pageId = (await genpage.create(asked)).pageId; });
    await run('publishedDiffers', () => genpage.publishedDiffers(pageId, asked));
    await run('update', () => genpage.update(pageId, { source: SOURCE.replace('Hello', 'Again'), prompt: 'again', agentMessage: 'again' }));
  } finally {
    await run('dispose', () => genpage.dispose());
  }
  stubs['appUniqueName app-components.js collectionRows'] = strict('./app-components.js collectionRows', async () => [{ appmoduleid: APP, uniquename: 'contoso_app' }]);
  const lent = genpageSdk.makeGenpageSdk(INSTANCE, { sdk: { dataverse: {} } });
  await run('appUniqueName', async () => {
    const unique = await lent.appUniqueName(APP);
    if (unique !== 'contoso_app') throw new Error(`answered ${unique}`);
  });
  await lent.dispose();

  // Each function the engine took of the binding's library and page reads, called as the engine calls it, answering nothing.
  let direct = null;
  if (taken) {
    direct = [];
    probing = true;
    for (const group of ['library', 'pageView']) {
      for (const [name, fn] of Object.entries(taken[group])) {
        direct.push(`${group}.${name}`);
        fn();
      }
    }
    probing = false;
  }
  // `hashed`: whether the engine took the binding's optional `hash` port (null on a host whose binding does not make the backend through
  // the engine's factory). With it the backend names its pages through the port, not the engine's own sha256 (genpage-backend.js sha256Of).
  const hashed = taken ? Boolean(taken.hash) : null;
  const out = { accesses, receivers: Object.fromEntries(Object.entries(receivers).map(([label, set]) => [label, [...set].sort()])), direct, hashed };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main().then(() => process.exit(0), (error) => {
  process.stderr.write(`${util.inspect(error)}\n`);
  process.exit(1);
});
