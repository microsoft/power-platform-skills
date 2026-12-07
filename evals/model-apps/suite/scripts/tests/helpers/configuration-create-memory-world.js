'use strict';
// The in-memory world the configuration create golden scenarios (helpers/configuration-create-state-vectors.js and
// helpers/configuration-create-recovery-vectors.js) run the engine halves in: the engine create receipt over helpers/memory-state-ports.js
// and helpers/memory-receipts.js, and a host over the same files that lists the receipt's files of a workspace with the staged names'
// random part masked, as helpers/configuration-create-state-hosts.js's Node host lists a real folder, so the two answer the same text.
//
// It loads in a hosted realm too (engine/tests/helpers/hosted-realm.js): it requires only engine modules and helpers that load there,
// and reaches no Node global. A realm caller hands its own `url` port; `take(ports)` is what the receipt's factory is given (a test
// hands ports that change after the factory read them).
const { createConfigurationCreateState, ...constants } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-state.js');
const V = require('./configuration-create-state-vectors.js');
const { createMemoryStatePorts } = require('./memory-state-ports.js');
const { createMemoryReceipts } = require('./memory-receipts.js');

const PREFIX = 'configuration-create-state.';
const LEASE_RE = /\.lock(?:\.reclaim)?$/;
// `<file>.<pid>.<ms>.<random>.tmp`: the staged names carry the process, the time and a random part; only their place is compared.
const STAGED_RE = /\.\d+\.\d+\.[0-9a-z]*\.tmp/g;
const listed = (names) => names.filter((n) => n.startsWith(PREFIX) && !LEASE_RE.test(n)).sort();
const masked = (name) => name.replace(STAGED_RE, '.<staged>.tmp');

// A planted write failure is the memory files' interrupted publish, which fails with EIO as the Node host's planted rename does.
function memoryWorld({ url, take = (ports) => ports } = {}) {
  const mem = createMemoryStatePorts('/memory', { url });
  const { files } = mem;
  const entropy = V.entropySequence();
  const receipts = createMemoryReceipts(files);
  const S = { ...constants, ...createConfigurationCreateState(take({
    ...mem.ports,
    entropy: { uuid: () => entropy.uuid(), bytes: (n) => Uint8Array.from(entropy.bytes(n)) },
    receipts,
  })) };
  const host = {
    workspace(name, { create }) {
      const dir = files.resolve(name);
      if (create) files.mkdirp(dir);
      return dir;
    },
    files(dir) {
      let names;
      try { names = files.readdir(dir); } catch { return []; }
      return listed(names).map((n) => [masked(n), files.readText(files.join(dir, n))]);
    },
    write(dir, name, text) { files.writeAtomic(files.join(dir, name), text); },
    failNextWrite(fn) { mem.interruptNextWrite(); return fn(); },
  };
  return { S, host, entropy, files, receipts };
}

module.exports = { listed, masked, memoryWorld };
