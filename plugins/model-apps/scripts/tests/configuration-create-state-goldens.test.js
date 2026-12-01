'use strict'; // @test area=build layer=unit kind=golden
// The configuration create receipt answers, refuses and writes as the released module did. The scenarios
// (helpers/configuration-create-state-vectors.js) were run on lib/configuration-create-state.js as it was before its logic moved into
// the engine, and fixtures/configuration-create-state-goldens.json is what they answered, file bytes included: a receipt a released
// plugin wrote must be continued identically. Here they run again over the library binding every importer requires, and over the
// engine half on in-memory ports (helpers/memory-state-ports.js, helpers/memory-receipts.js): what it answers and writes is the
// receipt's logic, not Node's.
//
// `node scripts/tests/configuration-create-state-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE,
// before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const V = require('./helpers/configuration-create-state-vectors.js');
const { createMemoryStatePorts } = require('./helpers/memory-state-ports.js');
const { createMemoryReceipts } = require('./helpers/memory-receipts.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'configuration-create-state-goldens.json');
const PREFIX = 'configuration-create-state.';
const LEASE_RE = /\.lock(?:\.reclaim)?$/;
// `<file>.<pid>.<ms>.<random>.tmp`: the staged names carry the process, the time and a random part; only their place is compared.
const STAGED_RE = /\.\d+\.\d+\.[0-9a-z]*\.tmp/g;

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
      return names.filter((n) => n.startsWith(PREFIX) && !LEASE_RE.test(n)).sort()
        .map((n) => [n.replace(STAGED_RE, '.<staged>.tmp'), fs.readFileSync(path.join(dir, n), 'utf8')]);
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

function nodeAnswers(S) {
  const entropy = V.entropySequence();
  const real = { randomUUID: crypto.randomUUID, randomBytes: crypto.randomBytes };
  crypto.randomUUID = () => entropy.uuid();
  crypto.randomBytes = (n) => Buffer.from(entropy.bytes(n));
  try {
    return V.createStateVectors({ S, host: nodeHost(), entropy });
  } finally {
    crypto.randomUUID = real.randomUUID;
    crypto.randomBytes = real.randomBytes;
  }
}

// The same scenarios over the engine half, every port in memory. A planted write failure is the memory files' interrupted publish,
// which fails with EIO as the Node host's planted rename does.
function memoryAnswers() {
  const { createConfigurationCreateState, ...constants } = require('../../engine/features/configuration/configuration-create-state.js');
  const mem = createMemoryStatePorts('/memory');
  const { files } = mem;
  const entropy = V.entropySequence();
  const engine = createConfigurationCreateState({
    ...mem.ports,
    entropy: { uuid: () => entropy.uuid(), bytes: (n) => Uint8Array.from(entropy.bytes(n)) },
    receipts: createMemoryReceipts(files),
  });
  const host = {
    workspace(name, { create }) {
      const dir = files.resolve(name);
      if (create) files.mkdirp(dir);
      return dir;
    },
    files(dir) {
      let names;
      try { names = files.readdir(dir); } catch { return []; }
      return names.filter((n) => n.startsWith(PREFIX) && !LEASE_RE.test(n)).sort()
        .map((n) => [n.replace(STAGED_RE, '.<staged>.tmp'), files.readText(files.join(dir, n))]);
    },
    write(dir, name, text) { files.writeAtomic(files.join(dir, name), text); },
    failNextWrite(fn) { mem.interruptNextWrite(); return fn(); },
  };
  return V.createStateVectors({ S: { ...constants, ...engine }, host, entropy });
}

if (process.argv.includes('--write')) {
  fs.writeFileSync(FIXTURE, `${JSON.stringify(nodeAnswers(require('../lib/configuration-create-state.js')), null, 2)}\n`);
} else {
  test('the library binding answers and writes what the released receipt did', () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(nodeAnswers(require('../lib/configuration-create-state.js')), golden);
  });

  test('the engine half answers and writes the same on in-memory ports', () => {
    const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepStrictEqual(memoryAnswers(), golden);
  });
}
