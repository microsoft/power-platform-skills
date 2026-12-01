'use strict';
// The two hosts the configuration create golden scenarios run over (helpers/configuration-create-state-vectors.js and
// helpers/configuration-create-recovery-vectors.js): real folders through node:fs, and the in-memory ports the engine halves run on.
// Each lists the receipt's files of a workspace with the staged names' random part masked, so the two answer the same text.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('./temp-dirs.js');
const V = require('./configuration-create-state-vectors.js');
const { createMemoryStatePorts } = require('./memory-state-ports.js');
const { createMemoryReceipts } = require('./memory-receipts.js');

const PREFIX = 'configuration-create-state.';
const LEASE_RE = /\.lock(?:\.reclaim)?$/;
// `<file>.<pid>.<ms>.<random>.tmp`: the staged names carry the process, the time and a random part; only their place is compared.
const STAGED_RE = /\.\d+\.\d+\.[0-9a-z]*\.tmp/g;
const listed = (names) => names.filter((n) => n.startsWith(PREFIX) && !LEASE_RE.test(n)).sort();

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
      return listed(names).map((n) => [n.replace(STAGED_RE, '.<staged>.tmp'), fs.readFileSync(path.join(dir, n), 'utf8')]);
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

// The engine create-state over in-memory ports, and a host over the same files. A planted write failure is the memory files'
// interrupted publish, which fails with EIO as the Node host's planted rename does.
function memoryWorld() {
  const { createConfigurationCreateState, ...constants } = require('../../../engine/features/configuration/configuration-create-state.js');
  const mem = createMemoryStatePorts('/memory');
  const { files } = mem;
  const entropy = V.entropySequence();
  const receipts = createMemoryReceipts(files);
  const S = { ...constants, ...createConfigurationCreateState({
    ...mem.ports,
    entropy: { uuid: () => entropy.uuid(), bytes: (n) => Uint8Array.from(entropy.bytes(n)) },
    receipts,
  }) };
  const host = {
    workspace(name, { create }) {
      const dir = files.resolve(name);
      if (create) files.mkdirp(dir);
      return dir;
    },
    files(dir) {
      let names;
      try { names = files.readdir(dir); } catch { return []; }
      return listed(names).map((n) => [n.replace(STAGED_RE, '.<staged>.tmp'), files.readText(files.join(dir, n))]);
    },
    write(dir, name, text) { files.writeAtomic(files.join(dir, name), text); },
    failNextWrite(fn) { mem.interruptNextWrite(); return fn(); },
  };
  return { S, host, entropy, files, receipts };
}

module.exports = { nodeHost, withNodeEntropy, memoryWorld };
