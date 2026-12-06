'use strict';
// The two hosts the configuration create golden scenarios (helpers/configuration-create-state-vectors.js and
// helpers/configuration-create-recovery-vectors.js) run over: real folders through node:fs, and the in-memory ports the engine halves run
// on (helpers/configuration-create-memory-world.js, which a hosted realm loads too). Each lists the receipt's files of a workspace with
// the staged names' random part masked, so the two answer the same text.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('./temp-dirs.js');
const V = require('./configuration-create-state-vectors.js');
const { listed, masked, memoryWorld } = require('./configuration-create-memory-world.js');

// A real folder per scenario, ids from the shared sequence through node:crypto (the module reads it when it draws an id).
function nodeHost() {
  const base = makeTempDir('cc-state-golden-');
  return {
    workspace(name, { create }) {
      const dir = path.join(base, name);
      if (create) fs.mkdirSync(dir, { recursive: true });
      return dir;
    },
    files(dir) {
      let names;
      try { names = fs.readdirSync(dir); } catch { return []; }
      return listed(names).map((n) => [masked(n), fs.readFileSync(path.join(dir, n), 'utf8')]);
    },
    write(dir, name, text) { fs.writeFileSync(path.join(dir, name), text); },
    failNextWrite(fn) {
      const real = fs.renameSync;
      let armed = true;
      fs.renameSync = (...args) => {
        if (armed) { armed = false; throw Object.assign(new Error('EIO: planted'), { code: 'EIO' }); }
        return real(...args);
      };
      try { return fn(); } finally { fs.renameSync = real; }
    },
  };
}

// Runs `run(entropy)` with node:crypto drawing from the shared sequence, restored after (also when `run` answers a promise).
async function withNodeEntropy(run) {
  const entropy = V.entropySequence();
  const real = { randomUUID: crypto.randomUUID, randomBytes: crypto.randomBytes };
  crypto.randomUUID = () => entropy.uuid();
  crypto.randomBytes = (n) => Buffer.from(entropy.bytes(n));
  try {
    return await run(entropy);
  } finally {
    crypto.randomUUID = real.randomUUID;
    crypto.randomBytes = real.randomBytes;
  }
}

// Ports a factory may read only ONCE: each port, and each method of it, answers what it holds on its first read; from the second
// read on a port is gone and a method throws — a getter-backed host whose ports change after they were handed in. A factory that
// reads its ports once, up front, runs over these as over the ports themselves.
function readOnce(ports) {
  const once = (value, after) => {
    let read = false;
    return { enumerable: true, get() { if (read) return after; read = true; return value; } };
  };
  const methodsOnce = (port, name) => {
    const out = {};
    for (const key of Object.keys(port)) {
      const value = port[key];
      Object.defineProperty(out, key, once(typeof value === 'function' ? value.bind(port) : value, () => { throw new Error(`${name}.${key} was read again`); }));
    }
    return out;
  };
  const out = {};
  for (const [name, port] of Object.entries(ports)) Object.defineProperty(out, name, once(port && typeof port === 'object' ? methodsOnce(port, name) : port, undefined));
  return out;
}

// A url port that answers what Node's answered when `record` ran, from JSON text, for a hosted realm that has no URL of its own:
// `record()` answers the table's text after a run over Node's parse.
function recordedUrl() {
  const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
  const node = createNodeUrl();
  const table = {};
  return {
    port: { parse(text, base) { const facts = base === undefined ? node.parse(text) : node.parse(text, base); table[JSON.stringify(base === undefined ? [text] : [text, base])] = facts; return facts; } },
    table: () => JSON.stringify(table),
  };
}

// The engine halves bundled and run in the strict realm a hosting worker's V8 is (engine/tests/helpers/hosted-realm.js), over the
// in-memory world built THERE: the scenarios of `kind` ('state' or 'recovery') answer as JSON text, and nothing made in Node is handed
// in — the url port answers, from text, what Node's parse answered for the same scenarios run here first. Answers what the realm
// answered, its trespass list, and the realm's engine (for a probe of its own).
const HELPERS = '../../../scripts/tests/helpers/';
const RUN = `(function (world, V, RV, recovery, kind, tableText) {
  'use strict';
  var table = JSON.parse(tableText);
  var has = Object.prototype.hasOwnProperty;
  var url = Object.freeze({ parse: function (text, base) {
    var key = JSON.stringify(base === undefined ? [text] : [text, base]);
    if (!has.call(table, key)) throw new TypeError('hosted url: ' + key + ' was not parsed in the recording run');
    return JSON.parse(JSON.stringify(table[key]));
  } });
  var w = world.memoryWorld({ url: url });
  if (kind === 'state') return JSON.stringify(V.createStateVectors({ S: w.S, host: w.host, entropy: w.entropy }));
  var R = recovery.createConfigurationCreateRecovery({ files: w.files, receipts: w.receipts, state: w.S });
  return RV.createRecoveryVectors({ S: w.S, R: R, host: w.host, entropy: w.entropy }).then(function (a) { return JSON.stringify(a); });
})`;

async function hostedAnswers(kind) {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRecoveryVectors } = require('./configuration-create-recovery-vectors.js');
  const { createConfigurationCreateRecovery } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-recovery.js');
  const url = recordedUrl();
  const w = memoryWorld({ url: url.port });
  if (kind === 'state') V.createStateVectors({ S: w.S, host: w.host, entropy: w.entropy });
  else await createRecoveryVectors({ S: w.S, R: createConfigurationCreateRecovery({ files: w.files, receipts: w.receipts, state: w.S }), host: w.host, entropy: w.entropy });
  const hosted = createHostedRealm({
    entries: {
      state: 'features/configuration/configuration-create-state.js', recovery: 'features/configuration/configuration-create-recovery.js',
      appSourcePath: 'contract/app-source-path.js', utf8: 'support/utf8.js', bytes: 'support/bytes.js',
    },
    helpers: Object.fromEntries(Object.entries({
      vectors: 'configuration-create-state-vectors.js', recoveryVectors: 'configuration-create-recovery-vectors.js',
      statePorts: 'memory-state-ports.js', receipts: 'memory-receipts.js', world: 'configuration-create-memory-world.js',
    }).map(([name, file]) => [name, `${HELPERS}${file}`])),
  });
  const run = hosted.realm.evaluate(RUN, { filename: 'configuration-create-hosted-run.js', owner: 'harness' });
  const { helpers } = hosted;
  const answered = await run(helpers.world, helpers.vectors, helpers.recoveryVectors, hosted.engine.recovery, kind, url.table());
  return { answers: JSON.parse(answered), trespass: hosted.trespass(), engine: hosted.engine };
}

module.exports = { nodeHost, withNodeEntropy, memoryWorld, readOnce, recordedUrl, hostedAnswers };