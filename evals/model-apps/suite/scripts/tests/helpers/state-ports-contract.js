'use strict';
// The contract of the two ports the workspace-state modules take (engine/state/*.js and the feature halves): `files` and `locks`. It is written once and
// run against every implementation — the Node adapters (scripts/host/node/state-files.js, state-locks.js) and an in-memory one
// (helpers/memory-state-ports.js) — so a host that keeps these records elsewhere can prove its object behaves as the modules rely on.
//
// Only what the modules branch on is asserted: a missing name is an error whose `code` is 'ENOENT' (they read "no record" from it), an
// exclusive write over a taken name is an error whose `reason` is 'exists' and leaves the name as it was (page-turn-store binds a turn
// at most once from it), an atomic write replaces the whole text, and a record's lock has one holder at a time. Error messages, the
// errors' other fields and path spellings are each host's own and are not compared.
//
// `make()` answers `{ files, locks, root, ports, interruptNextWrite }`: fresh ports, a folder of their own that exists and is empty, the
// whole set of ports a state module takes over those two (`ports`: files, locks, clock, entropy, url, redact), and a hook that makes the
// NEXT atomic replace fail at its last step — the moment a killed process or a full disk would stop it — so the contract can prove a
// reader never sees part of a new text.
const assert = require('node:assert/strict');
const { createWebResourceRecords, MAX_BYTES } = require('../../../../../../plugins/model-apps/engine/state/web-resource-records.js');
const { createDefaultViewHolds } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-holds.js');
const { registerWriterFilesConformance } = require('../../../engine/tests/port-conformance/writer-files.js');

const errorOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};

const codeOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e && e.code;
  }
  return 'no error';
};

const comparesAndSets = (files) => typeof files.readVersioned === 'function' && typeof files.writeIfVersion === 'function';

function stateFilesContract(test, label, make) {
  test(`${label}: a name that is not there is ENOENT to every read, and to a delete`, () => {
    const { files, root } = make();
    const missing = files.join(root, 'missing.json');
    assert.equal(codeOf(() => files.readText(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.readBytes(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.lstat(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.unlink(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.readdir(files.join(root, 'no-folder'))), 'ENOENT');
  });

  // readText is described once, by the writer's files conformance (its text is Node's fs.readFileSync(file, 'utf8'): byte order mark
  // and line ends kept, ill-formed UTF-8 replaced, ENOENT / EISDIR with Node's messages); every state files port is held to it.
  registerWriterFilesConformance(label, () => {
    const { files, root } = make();
    return {
      files,
      put: (name, bytes) => {
        const file = files.join(root, name);
        files.writeAtomic(file, bytes);
        return file;
      },
      folder: () => {
        const dir = files.join(root, 'a-folder');
        files.mkdirp(dir);
        return dir;
      },
      missing: () => files.join(root, 'missing.js'),
    };
  }, test);

  test(`${label}: a text holding a lone surrogate is written as UTF-8 can hold it, and read back with U+FFFD in its place`, () => {
    const { files, root } = make();
    const file = files.join(root, 'lone.txt');
    files.writeAtomic(file, 'a\uD800b\uDC00c\uD83D\uDE00');
    assert.equal(files.readText(file), 'a\uFFFDb\uFFFDc\u{1F600}');
    assert.deepEqual([...files.readBytes(file)], [0x61, 0xef, 0xbf, 0xbd, 0x62, 0xef, 0xbf, 0xbd, 0x63, 0xf0, 0x9f, 0x98, 0x80]);
  });

  test(`${label}: an atomic write is read back whole, and a second one replaces it`, () => {
    const { files, root } = make();
    const file = files.join(root, 'record.json');
    files.writeAtomic(file, '{"a":1}');
    assert.equal(files.readText(file), '{"a":1}');
    files.writeAtomic(file, '{"b":2}', { retryLock: false });
    assert.equal(files.readText(file), '{"b":2}');
    assert.equal(Buffer.from(files.readBytes(file)).toString('utf8'), '{"b":2}', 'the bytes are the text');
    assert.ok(files.lstat(file).isFile());
    assert.deepEqual(files.readdir(root), ['record.json'], 'nothing else is left beside it');
  });

  test(`${label}: an exclusive write never replaces a taken name: it fails with reason 'exists', the first text stays`, () => {
    const { files, root } = make();
    const file = files.join(root, 'turn.json');
    files.writeSafe(file, 'first\n', { exclusive: true });
    let error = null;
    try { files.writeSafe(file, 'second\n', { exclusive: true }); } catch (e) { error = e; }
    assert.ok(error, 'the second exclusive write fails');
    assert.equal(error.reason, 'exists');
    assert.equal(files.readText(file), 'first\n');
    files.writeSafe(file, 'third\n');
    assert.equal(files.readText(file), 'third\n', 'a plain safe write replaces it');
  });

  test(`${label}: an append adds to the end; a safe remove and a delete take the name away`, () => {
    const { files, root } = make();
    const log = files.join(root, 'build-log.jsonl');
    files.appendSafe(log, 'one\n');
    files.appendSafe(log, 'two\n');
    assert.equal(files.readText(log), 'one\ntwo\n');
    files.removeSafe(log);
    assert.equal(codeOf(() => files.readText(log)), 'ENOENT');
    const other = files.join(root, 'other.json');
    files.writeAtomic(other, 'x');
    files.unlink(other);
    assert.deepEqual(files.readdir(root), []);
  });

  test(`${label}: a folder made twice is one folder, listed by name and by kind`, () => {
    const { files, root } = make();
    const folder = files.join(root, 'a', 'b');
    files.mkdirp(folder);
    files.mkdirp(folder);
    files.writeAtomic(files.join(folder, 'f.json'), '{}');
    assert.deepEqual(files.readdir(files.join(root, 'a')), ['b']);
    const entries = files.readdirEntries(folder).map((e) => [e.name, e.isFile(), e.isDirectory()]);
    assert.deepEqual(entries, [['f.json', true, false]]);
    assert.ok(files.lstat(folder).isDirectory());
  });

  test(`${label}: path math is consistent: a join's dirname and basename are its parts`, () => {
    const { files, root } = make();
    const file = files.join(root, 'sub', 'name.json');
    assert.equal(files.basename(file), 'name.json');
    assert.equal(files.basename(file, '.json'), 'name');
    assert.equal(files.dirname(file), files.join(root, 'sub'));
    assert.equal(files.resolve(file), file, 'a joined path under the root is already resolved');
    assert.equal(files.resolve(root, 'sub', '..', 'name.json'), files.join(root, 'name.json'), 'resolve takes a parent step away');
    assert.equal(files.joinResolved(files.join(root, 'sub', '..'), 'a', 'name.json'), files.join(root, 'a', 'name.json'), 'joinResolved is resolve, then join');
  });

  test(`${label}: an interrupted atomic replace leaves the previous text whole: no part of the new one is ever read`, () => {
    const { files, root, interruptNextWrite } = make();
    const file = files.join(root, 'record.json');
    files.writeAtomic(file, '{"old":true}');
    interruptNextWrite();
    assert.ok(errorOf(() => files.writeAtomic(file, `{"new":true,"padding":"${'x'.repeat(4096)}"}`)), 'the interrupted replace fails');
    assert.equal(files.readText(file), '{"old":true}', 'the previous target stays, whole');
    assert.deepEqual(files.readdir(root), ['record.json'], 'no staged part is left beside it');
    files.writeAtomic(file, '{"new":true}');
    assert.equal(files.readText(file), '{"new":true}', 'the next replace goes through');
  });

  test(`${label}: lstat().size is the record's length in UTF-8 bytes, which a 1 MiB guard reads`, () => {
    const { files, root } = make();
    const file = files.join(root, 'sized.json');
    files.writeAtomic(file, 'aé€😀');
    assert.equal(files.lstat(file).size, 1 + 2 + 3 + 4);
    assert.equal(files.lstat(file).isSymbolicLink(), false);
    assert.equal(files.lstat(file).nlink, 1);
  });

  test(`${label}: safeDir without create refuses a folder that is not there and a file, and answers one that is`, () => {
    const { files, root } = make();
    const missing = errorOf(() => files.safeDir(files.join(root, 'absent')));
    assert.equal(missing && missing.code, 'UNSAFE_OUTPUT');
    assert.equal(missing.reason, 'uninspectable');
    assert.equal(codeOf(() => files.safeDir(files.join(root, 'absent'), { create: false })), 'UNSAFE_OUTPUT');
    assert.equal(codeOf(() => files.readdir(files.join(root, 'absent'))), 'ENOENT', 'and does not make it');
    const file = files.join(root, 'plain.txt');
    files.writeAtomic(file, 'x');
    assert.equal(codeOf(() => files.safeDir(file)), 'UNSAFE_OUTPUT');
    files.safeDir(files.join(root, 'made'), { create: true });
    assert.ok(files.lstat(files.join(root, 'made')).isDirectory(), 'with create it makes the folder');
    files.safeDir(root);
  });

  test(`${label}: appSource answers a confined file of the app folder, and refuses the rest with code APP_SOURCE_PATH`, () => {
    const { files, root } = make();
    files.mkdirp(files.join(root, 'src'));
    files.writeAtomic(files.join(root, 'src', 'page.tsx'), 'export {};');
    assert.equal(files.readText(files.appSource(root, 'src/page.tsx')), 'export {};');
    assert.equal(files.readText(files.appSource(root, 'src\\page.tsx')), 'export {};', 'a back slash separates, as a slash does');
    for (const [rel, reason] of [['../outside.tsx', 'invalid-path'], ['/rooted.tsx', 'invalid-path'], ['src/missing.tsx', 'not-file'], ['src', 'not-file']]) {
      const error = errorOf(() => files.appSource(root, rel));
      assert.equal(error && error.code, 'APP_SOURCE_PATH', rel);
      assert.equal(error.reason, reason, rel);
      if (reason === 'invalid-path') assert.equal(error.message, 'must be an app-folder-confined relative path (no parent escape, rooted or drive path, or alternate stream)', rel);
    }
  });

  test(`${label}: an exclusive write over a taken name fails with code IO_ERROR, and into a missing folder with UNSAFE_OUTPUT`, () => {
    const { files, root } = make();
    const file = files.join(root, 'once.json');
    files.writeSafe(file, '1', { exclusive: true });
    const taken = errorOf(() => files.writeSafe(file, '2', { exclusive: true }));
    assert.equal(taken && taken.code, 'IO_ERROR');
    assert.equal(taken.reason, 'exists');
    assert.equal(codeOf(() => files.writeSafe(files.join(root, 'no-folder', 'f.json'), '3')), 'UNSAFE_OUTPUT');
  });

  // files.createNew (the managed download's fragments file, engine/managed/managed-fragments.js) never writes over a name holding
  // anything: it answers 'taken' and leaves it as it was, and the caller tries another name.
  test(`${label}: createNew makes a new name and answers null; a name a file or a folder holds is 'taken' and stays as it was`, () => {
    const { files, root } = make();
    const file = files.join(root, 'new.json');
    assert.equal(files.createNew(file, 'first\n'), null);
    assert.equal(files.readText(file), 'first\n');
    assert.equal(files.createNew(file, 'second\n'), 'taken');
    assert.equal(files.readText(file), 'first\n');
    const folder = files.join(root, 'held');
    files.mkdirp(folder);
    assert.equal(files.createNew(folder, 'third\n'), 'taken');
    assert.equal(files.lstat(folder).isDirectory(), true);
    assert.equal(codeOf(() => files.createNew(files.join(root, 'no-folder', 'f.json'), '4')), 'ENOENT');
  });

  // A compare-and-set is a capability: a store offers both members or neither (the Node folder port offers neither), and a module asks
  // for them before it relies on them (features/views/default-view-holds.js). What a store that offers them must do is below.
  test(`${label}: a compare-and-set is offered whole or not at all`, () => {
    const { files } = make();
    assert.equal(typeof files.readVersioned === 'function', typeof files.writeIfVersion === 'function', 'readVersioned and writeIfVersion come together');
  });

  test(`${label}: a compare-and-set writes only over the version it read: a write between the read and the write is a conflict`, (t) => {
    const { files, root } = make();
    if (!comparesAndSets(files)) { t.skip('this store offers no compare-and-set'); return; }
    const file = files.join(root, 'holds.json');
    assert.equal(files.readVersioned(file), null, 'absent: null');
    assert.equal(files.writeIfVersion(file, 'one', { ifVersion: 'never-was' }).kind, 'conflict', 'absent is not any version');
    const created = files.writeIfVersion(file, 'one', { ifVersion: null });
    assert.equal(created.kind, 'done');
    const read = files.readVersioned(file);
    assert.equal(read.text, 'one');
    assert.equal(typeof read.version, 'string');
    assert.equal(files.writeIfVersion(file, 'stale', { ifVersion: null }).kind, 'conflict', 'present is not absent');
    files.writeAtomic(file, 'two');
    assert.equal(files.writeIfVersion(file, 'lost', { ifVersion: read.version }).kind, 'conflict', 'a write since the read');
    assert.equal(files.readText(file), 'two');
    const now = files.readVersioned(file);
    assert.equal(files.writeIfVersion(file, 'three', { ifVersion: now.version }).kind, 'done');
    assert.equal(files.readText(file), 'three');
    assert.deepEqual(files.readdir(root), ['holds.json'], 'nothing else is left behind');
  });
}

// State modules end to end over each implementation, so the contract is proven to be what the modules use, not only what it says.
function stateModulesContract(test, label, make) {
  const env = 'https://contoso.crm.dynamics.com';

  test(`${label}: web-resource records: written, read back, and a record over the 1 MiB guard is refused`, () => {
    const { ports, files, root } = make();
    const records = createWebResourceRecords(ports);
    const name = 'new_/scripts/a.js';
    records.writeUnconfirmedWebResources(root, env, new Map([[name, { name, id: '00000000-0000-0000-0000-000000000001' }]]));
    assert.deepEqual([...records.readUnconfirmedWebResources(root, env).values()].map((r) => [r.name, r.id]), [[name, '00000000-0000-0000-0000-000000000001']]);
    const file = records.unconfirmedRecordPath(root, env);
    const text = files.readText(file);
    files.writeAtomic(file, `${text.trimEnd()}${' '.repeat(MAX_BYTES + 1 - new TextEncoder().encode(text.trimEnd()).length)}`);
    assert.equal(files.lstat(file).size, MAX_BYTES + 1, 'still valid JSON, one byte over the guard');
    assert.match(String(errorOf(() => records.readUnconfirmedWebResources(root, env))), /not a plain file of a web-resource record/);
  });

  // Kept only on a store that compares and sets: on one that does not (the Node folder port), the released read and replace runs, and
  // the later of two such merges drops the other's hold, as it always did.
  test(`${label}: default-view holds: a hold another build records between this one's read and its write is kept`, (t) => {
    const { ports, root } = make();
    if (!comparesAndSets(ports.files)) { t.skip('this store offers no compare-and-set'); return; }
    const record = (filesPort, logical, id) => createDefaultViewHolds({ ...ports, files: filesPort })
      .defaultViewHolds({ workspaceDir: root, environment: env, apply: true }).record(logical, [id]);
    // Build A's files port runs build B's whole record the first time A writes — after A read the holds, before A's write lands: the
    // interleaving that lost B's hold when the merge was a plain read and replace.
    let interleaved = false;
    const afterB = (write) => (...args) => {
      if (!interleaved) {
        interleaved = true;
        record(ports.files, 'b_entity', '22222222-2222-2222-2222-222222222222');
      }
      return write(...args);
    };
    const filesA = { ...ports.files };
    for (const member of ['writeAtomic', 'writeIfVersion', 'writeSafe']) if (typeof filesA[member] === 'function') filesA[member] = afterB(filesA[member]);
    record(filesA, 'a_entity', '11111111-1111-1111-1111-111111111111');
    assert.equal(interleaved, true, 'B ran between A\'s read and its write');
    assert.deepEqual(createDefaultViewHolds(ports).readDefaultViewHolds(root, env), {
      a_entity: ['11111111-1111-1111-1111-111111111111'],
      b_entity: ['22222222-2222-2222-2222-222222222222'],
    });
  });

  // The ids are whatever iterable the caller hands (the export took any, and read it once): a merge made again after a conflict must
  // still hold them, so they are read once, before the first try — a retry over a spent iterator would record nothing and say done.
  test(`${label}: default-view holds: ids given as an iterator are still recorded when the merge is made again after a conflict`, (t) => {
    const { ports, root } = make();
    if (!comparesAndSets(ports.files)) { t.skip('this store offers no compare-and-set'); return; }
    let interleaved = false;
    const filesA = { ...ports.files };
    for (const member of ['writeAtomic', 'writeIfVersion']) {
      const write = filesA[member];
      filesA[member] = (...args) => {
        if (!interleaved) {
          interleaved = true;
          createDefaultViewHolds(ports).defaultViewHolds({ workspaceDir: root, environment: env, apply: true }).record('account', ['22222222-2222-2222-2222-222222222222']);
        }
        return write(...args);
      };
    }
    createDefaultViewHolds({ ...ports, files: filesA }).defaultViewHolds({ workspaceDir: root, environment: env, apply: true })
      .record('account', ['11111111-1111-1111-1111-111111111111'].values());
    assert.deepEqual(createDefaultViewHolds(ports).readDefaultViewHolds(root, env), {
      account: ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'],
    });
  });

  // As before the split: the record is read and parsed before the environment is looked at, so a damaged file is what the maker is told
  // about first, whatever else is wrong with the call.
  test(`${label}: default-view holds: a damaged hold file is the error, before an environment that is not an origin`, () => {
    const { ports, files, root } = make();
    files.writeAtomic(files.join(root, 'default-view-holds.json'), '{');
    const error = errorOf(() => createDefaultViewHolds(ports).defaultViewHolds({ workspaceDir: root, environment: 'not-an-origin', apply: true }).record('account', ['11111111-1111-1111-1111-111111111111']));
    assert.ok(error instanceof SyntaxError, String(error));
    assert.equal(files.readText(files.join(root, 'default-view-holds.json')), '{', 'the file is left as it was');
  });
}

function stateLocksContract(test, label, make) {
  test(`${label}: a record's lock has one holder: a second take fails while it is held, and succeeds once it is released`, () => {
    const { locks, root } = make();
    const owner = { purpose: 'contract' };
    const first = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(first.ok, true);
    const second = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(second.ok, false, 'held: refused');
    const another = locks.takeRecordLock(root, 'other.json.lock', owner);
    assert.equal(another.ok, true, 'another record has its own lock');
    locks.release(first);
    const third = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(third.ok, true, 'released: taken again');
    locks.release(third);
    locks.release(another);
  });

  test(`${label}: a release frees only the holder it names: a stale handle's second release does not free the next holder`, () => {
    const { locks, root } = make();
    const owner = { purpose: 'contract' };
    const a = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(a.ok, true);
    locks.release(a);
    const b = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(b.ok, true, 'B holds it');
    locks.release(a);
    assert.equal(locks.takeRecordLock(root, 'record.json.lock', owner).ok, false, "A's late release left B holding it");
    locks.release(b);
    const c = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(c.ok, true, "B's own release frees it");
    locks.release(c);
  });

  test(`${label}: a synchronous pause returns`, () => {
    const { locks } = make();
    assert.equal(locks.pauseSync(1), undefined);
  });
}

module.exports = { stateFilesContract, stateLocksContract, stateModulesContract };
