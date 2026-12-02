'use strict';
// The writer's three host stores (engine/ports/writer.js `stores.viewContinuations`, `stores.managedBindings`,
// `stores.refusedViewCreates`) over memory, for the
// in-memory composition (memory-writer-ports.js). Each store stays host code (the view continuation's decisions are
// engine/features/views/ordinary-view-continuation.js; only its record files are this store), so the memory stores ARE the library
// bindings — scripts/lib/ordinary-view-continuation.js, scripts/lib/managed-bindings.js and scripts/lib/stable-view-refusal.js, their own
// source, loaded afresh for each composition — with their I/O pointed at the composition's memory files and locks rather than the disk:
// every refusal, schema check, message, barrier call and write rule is the library's, so a proof over memory holds of the Node store
// too, and the later fold has a faithful double to drive from a bare V8 context. What is pointed elsewhere, by the module's own
// specifier (each a seam the library module already takes from another module):
//   node:fs                         lstatSync, readFileSync, readdirSync and unlinkSync over the memory files (the calls these modules make;
//                                   any other is not modelled and throws a TypeError);
//   node:path                       path.posix: the memory files are '/'-joined on every host;
//   ./page-ownership-records.js     the engine records over the memory ports (environmentFingerprint, workspaceRoot);
//   ./record-lease.js               the engine record lease over the memory locks;
//   ./apply-snapshot-store.js       writeFileAtomic: the memory files' atomic replace of the library's own redaction of the text.
// ./managed-epoch-hold.js (managed-bindings' lazy partner) is loaded the same way, so its per-process claims are this composition's.
// Every other module (the engine, node:crypto, the output redaction) is the one Node has loaded. Node-side, as every memory helper is:
// the composition is made in Node and handed to a bare context.
//
//   createMemoryWriterHostStores(state, records) -> { viewContinuations, managedBindings, refusedViewCreates }
//     `state` the memory-state-ports fixture, `records` its page ownership records (memory-writer-ports.js makes both).
//     viewContinuations: { port, plantUntrusted(dir, file, text?), putDraft(dir, id), holdLease(dir, file) }
//       plantUntrusted leaves `text` at the record's name (by default `{}`, not a record this build can read), putDraft the SDK's views/<id>.json, and
//       holdLease takes the record's lease as another build would, and keeps it.
//     managedBindings: { port, fileOf(scope), plant(scope, envelope | text), plantUnreadable(scope) }
//       fileOf names the scope's store file as the library does; plant writes an envelope (JSON-encoded as the library writes it) or
//       a text there, making the workspace; plantUnreadable writes a text that is not a store.
//     refusedViewCreates: { port, plant(at, text), holdLease(at) }
//       plant leaves `text` at the companion's place `at` (making its folder); holdLease takes its lease as another build would, and keeps it.

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const vm = require('node:vm');
const { createRecordLease } = require('../../../engine/state/record-lease.js');
const { redactFileData } = require('../../lib/output-redaction.js');

const LIB = nodePath.join(__dirname, '..', '..', 'lib');
const OWN = new Set(['ordinary-view-continuation.js', 'managed-bindings.js', 'managed-epoch-hold.js', 'stable-view-refusal.js'].map((f) => nodePath.join(LIB, f)));

// Load `entry` (one of OWN) with the library's own source, its specifiers in `seams` answered by them, the rest of OWN loaded the same
// way (one copy per call of loadOver: `cache`), and anything else by Node's require.
function loaderOver(seams) {
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const dir = nodePath.dirname(file);
    const own = (id) => {
      if (Object.hasOwn(seams, id)) return seams[id];
      const resolved = id.startsWith('.') ? nodePath.resolve(dir, id) : id;
      if (Object.hasOwn(seams, resolved)) return seams[resolved];
      return OWN.has(resolved) ? load(resolved) : require(resolved);
    };
    const body = vm.compileFunction(nodeFs.readFileSync(file, 'utf8'), ['exports', 'require', 'module', '__filename', '__dirname'], { filename: file });
    body.call(module.exports, module.exports, own, module, file, dir);
    return module.exports;
  };
  return load;
}

function createMemoryWriterHostStores(state, records) {
  const files = state.ports.files;
  const memoryFs = Object.freeze({
    lstatSync: (file) => files.lstat(file),
    readFileSync: (file, encoding) => (encoding === 'utf8' ? files.readText(file) : files.readBytes(file)),
    readdirSync: (dir) => files.readdir(dir),
    unlinkSync: (file) => files.unlink(file),
  });
  const { withRecordLease } = createRecordLease(state.ports);
  const seams = {
    'node:fs': memoryFs,
    'node:path': nodePath.posix,
    [nodePath.join(LIB, 'page-ownership-records.js')]: Object.freeze({ environmentFingerprint: records.environmentFingerprint, workspaceRoot: records.workspaceRoot }),
    [nodePath.join(LIB, 'record-lease.js')]: Object.freeze({ withRecordLease }),
    [nodePath.join(LIB, 'apply-snapshot-store.js')]: Object.freeze({ writeFileAtomic: (file, text) => files.writeAtomic(file, redactFileData(text)) }),
  };
  // Loaded at the first call, so a composition that never reads these stores compiles neither module.
  let load;
  const lib = (name) => { load = load || loaderOver(seams); return load(nodePath.join(LIB, name)); };
  const continuations = () => lib('ordinary-view-continuation.js');
  const bindings = () => lib('managed-bindings.js');
  const refusals = () => lib('stable-view-refusal.js');
  const write = (file, text) => { files.mkdirp(nodePath.posix.dirname(file)); files.writeAtomic(file, text); };

  const fileOf = (scope) => nodePath.posix.join(files.resolve(scope.workspaceDir), bindings().storeFileName(records.environmentFingerprint(scope.environment), scope.appUniqueName, scope.solutionUniqueName));
  return {
    viewContinuations: {
      port: Object.freeze({
        readRecord: (...args) => continuations().readRecord(...args),
        amendRecord: (...args) => continuations().amendRecord(...args),
        holdsDraftFile: (...args) => continuations().holdsDraftFile(...args),
      }),
      plantUntrusted: (dir, file, text = '{}\n') => write(nodePath.posix.join(files.resolve(dir), file), text),
      putDraft: (dir, id) => write(nodePath.posix.join(files.resolve(dir), 'views', `${id}.json`), '{}'),
      holdLease: (dir, file) => { files.mkdirp(dir); state.ports.locks.takeRecordLock(files.resolve(dir), `${file}.lock`, {}); },
    },
    managedBindings: {
      port: Object.freeze({
        open: (...args) => bindings().openManagedContext(...args),
        discover: (...args) => bindings().discoverManagedStore(...args),
      }),
      fileOf,
      plant: (scope, envelope) => write(fileOf(scope), typeof envelope === 'string' ? envelope : `${JSON.stringify(envelope, null, 2)}\n`),
      plantUnreadable: (scope) => write(fileOf(scope), 'not a store'),
    },
    refusedViewCreates: {
      port: Object.freeze({
        placeOf: (...args) => refusals().placeOf(...args),
        readAt: (...args) => refusals().readAt(...args),
        underLease: (...args) => refusals().underLease(...args),
        fileOf: (...args) => refusals().fileOf(...args),
      }),
      plant: (at, text) => write(nodePath.posix.join(at.root, at.name), text),
      holdLease: (at) => { files.mkdirp(at.root); state.ports.locks.takeRecordLock(files.resolve(at.root), `${at.name}.lock`, {}); },
    },
  };
}

module.exports = { createMemoryWriterHostStores };