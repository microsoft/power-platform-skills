'use strict'; // @test area=download layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What host/managed-fragments.js asks of Node while it writes the fragments file, held to what it asked before its logic moved into
// the engine (fixtures/managed-fragments-hand-ins.json, recorded by this file from that code). The `path`, `fs` and `crypto` module
// objects and the global `Date` are instrumented for one settleFragments call at a time, and the table is every member READ (the
// moment it is taken), every call (its arguments, as paths under the run's folder, and its receiver), every time the clock is read
// (`new Date()` with no argument, or `Date.now`) and every read of a thrown error's `code`. Faults are injected at each call that can
// fail, so the errors the writer lets through raw, wraps, or rethrows unchanged are the ones it did.
//
// The folder guard (safe-fs.js assertSafeOutputDir) and the output guard (output-redaction.js redactFileData) are the functions the
// module took when it loaded; they are recorded as one call each and what they do inside is theirs, not this module's. The engine's own
// `new Date(<number>)`, made from the time the host's clock answered, reads no clock and is not listed.
//
// MANAGED_FRAGMENTS_HAND_INS_RECORD=1 rewrites the fixture; only ever from the code the table is meant to hold.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'managed-fragments-hand-ins.json');
const RECORD = process.env.MANAGED_FRAGMENTS_HAND_INS_RECORD === '1';
const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const BINDING = path.join(LIB, '..', 'host', 'managed-fragments.js');
const FIXED = Date.parse('2026-11-03T17:14:12.667Z');
const ITEMS = [{ family: 'form', key: 'k', reason: 'r', needs: [{ webResource: 'x_/a.js' }], paste: { forms: [{ name: 'F' }] } }];
const answers = {};
let tmpRoot = null;
let realRoot = null;

const rel = (v) => {
  if (typeof v !== 'string') return v;
  let s = v;
  for (const root of [realRoot, tmpRoot]) if (root) s = s.split(root).join('<tmp>');
  return s.replace(/\\/g, '/');
};
const shown = (v, label) => {
  if (typeof v === 'string') return rel(v);
  if (typeof v === 'number' && label === 'fs') return '<fd>';
  if (Buffer.isBuffer(v)) return `<${v.length} bytes>`;
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : typeof x === 'string' ? rel(x) : x)));
  return v === undefined ? '<undefined>' : v;
};
// The table of the run in progress, for what a thrown error notes when the writer reads its `code`.
let activeNote = () => {};

// One instrumented run. `faults` maps 'path.join' (etc.) to the 1-based call that throws, or to a function answering what that call
// does instead. Recording is suspended inside the two guards the module took at load.
function instrumented(faults = {}) {
  const log = [];
  let on = false;
  let inside = 0;
  const note = (entry) => { if (on && inside === 0) log.push(entry); };
  const counts = {};
  const restores = [];
  const wrapMember = (object, label, member) => {
    const original = Object.getOwnPropertyDescriptor(object, member);
    const real = original.value;
    const key = `${label}.${member}`;
    Object.defineProperty(object, member, {
      configurable: true,
      enumerable: original.enumerable,
      get() {
        note(`get ${key}`);
        return function instrumentedMember(...args) {
          const receiver = this === object ? label : 'other';
          note(`call ${key}(${args.map((a) => JSON.stringify(shown(a, label))).join(', ')}) this=${receiver}`);
          if (on && inside === 0) {
            counts[key] = (counts[key] || 0) + 1;
            const fault = faults[key];
            if (typeof fault === 'number' && fault === counts[key]) throw Object.assign(new Error(`${key} failed`), { code: 'EFAULT' });
            if (typeof fault === 'function') {
              const answer = fault(counts[key], args, real);
              if (answer !== undefined) return answer.value;
            }
          }
          // Only the outermost call is listed: what Node does inside one (path.join through path.normalize, fs through the path
          // object on some versions) is Node's, not the writer's, and differs between platforms and Node versions.
          inside += 1;
          try { return Reflect.apply(real, this, args); } finally { inside -= 1; }
        };
      },
      set(v) { Object.defineProperty(object, member, { ...original, value: v }); },
    });
    restores.push(() => Object.defineProperty(object, member, original));
  };
  for (const m of ['join', 'resolve', 'basename', 'dirname', 'relative', 'normalize']) wrapMember(path, 'path', m);
  for (const m of ['lstatSync', 'openSync', 'fstatSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'statSync', 'mkdirSync', 'realpathSync', 'existsSync']) wrapMember(fs, 'fs', m);
  wrapMember(crypto, 'crypto', 'randomBytes');
  const RealDate = Date;
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      if (args.length === 0) {
        note('new Date()');
        return Reflect.construct(target, [FIXED], newTarget === globalThis.Date ? target : newTarget);
      }
      return Reflect.construct(target, args, newTarget === globalThis.Date ? target : newTarget);
    },
    get(target, prop, receiver) {
      if (prop === 'now') {
        note('get Date.now');
        return () => FIXED;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  restores.push(() => { globalThis.Date = RealDate; });
  // The two guards, replaced before the module loads (it takes them then) and recorded as one call each.
  const safeFs = require(path.join(LIB, '..', 'host', 'safe-fs.js'));
  const redaction = require(path.join(LIB, '..', 'host', 'output-redaction.js'));
  const realSafe = safeFs.assertSafeOutputDir;
  const realRedact = redaction.redactFileData;
  safeFs.assertSafeOutputDir = function guardedDir(dir, options) {
    note(`call safeDir(${JSON.stringify(rel(dir))}, ${JSON.stringify(options)})`);
    inside += 1;
    try { return realSafe.call(this, dir, options); } finally { inside -= 1; }
  };
  redaction.redactFileData = function guardedRedact(data) {
    note('call redact');
    inside += 1;
    try { return realRedact.call(this, data); } finally { inside -= 1; }
  };
  delete require.cache[BINDING];
  let mod;
  try {
    mod = require(BINDING);
  } finally {
    safeFs.assertSafeOutputDir = realSafe;
    redaction.redactFileData = realRedact;
  }
  return {
    log,
    run(fn) {
      on = true;
      activeNote = note;
      try { return fn(mod); } finally { on = false; activeNote = () => {}; }
    },
    restore() { for (const r of restores.reverse()) r(); delete require.cache[BINDING]; },
  };
}

function scenario(label, outDir, options, { faults, before } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  if (before) before(outDir);
  const probe = instrumented(faults);
  let result;
  try {
    result = probe.run((mod) => {
      try {
        return { value: shown(mod.settleFragments(outDir, typeof options === 'function' ? options() : options)) };
      } catch (e) {
        const injected = faults && faults.thrown;
        return { threw: { message: rel(String(e && e.message)), code: e && e.code, same: !!injected && e === injected.error } };
      }
    });
  } finally {
    probe.restore();
  }
  const ws = path.join(outDir, '.maker-workspace');
  const files = fs.existsSync(ws) && fs.statSync(ws).isDirectory() ? fs.readdirSync(ws).sort() : null;
  answers[label] = { table: probe.log, result, files };
}

test.before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fragments-hand-ins-'));
  realRoot = fs.realpathSync.native(tmpRoot);
});
test.after(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  if (RECORD) fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
});

function pin(labels) {
  if (RECORD) return;
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
  for (const label of labels) assert.deepEqual(answers[label], recorded[label], label);
}

// A thrown error whose `code` is a getter, so the table shows each time the writer reads it, and where.
const codeGetterError = (code) => {
  const e = new Error('device error');
  Object.defineProperty(e, 'code', { get() { activeNote('get error.code'); return code; } });
  return e;
};

test('a write in a new folder: the members taken, the clock and entropy read, and every call, in order', () => {
  scenario('first', path.join(tmpRoot, 'first'), { app: 'contoso_app', items: ITEMS }, { faults: { 'crypto.randomBytes': () => ({ value: Buffer.from([0x3f, 0xa9, 0xc2]) }) } });
  let n = 0;
  scenario('taken', path.join(tmpRoot, 'taken'), { app: 'contoso_app', items: ITEMS }, {
    faults: { 'crypto.randomBytes': () => ({ value: Buffer.from(n++ === 0 ? [0xaa, 0xbb, 0xcc] : [0xdd, 0xee, 0xff]) }) },
    before: (dir) => {
      fs.mkdirSync(path.join(dir, '.maker-workspace'));
      fs.writeFileSync(path.join(dir, '.maker-workspace', 'managed-fragments-20261103T171412Z-aabbcc.json'), 'held');
    },
  });
  scenario('overrides', path.join(tmpRoot, 'overrides'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, {
    faults: { 'crypto.randomBytes': 1 },
  });
  scenario('none', path.join(tmpRoot, 'none'), { app: 'a', items: [] });
  pin(['first', 'taken', 'overrides', 'none']);
});

test('a path call that fails: let through raw outside the create, worded as unwritable inside it', () => {
  for (const nth of [1, 2, 3, 4]) scenario(`join${nth}`, path.join(tmpRoot, `join${nth}`), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, { faults: { 'path.join': nth } });
  scenario('resolve', path.join(tmpRoot, 'resolve'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, { faults: { 'path.resolve': 1 } });
  pin(['join1', 'join2', 'join3', 'join4', 'resolve']);
});

test('a write that fails: an unwritable error is rethrown unchanged, a failing fsync\'s code is read once before the close', () => {
  const tagged = { error: Object.assign(new Error('the managed fragments file could not be written in X (late).'), { code: 'managed-fragments-unwritable' }) };
  scenario('writeTagged', path.join(tmpRoot, 'write-tagged'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, {
    faults: { thrown: tagged, 'fs.writeFileSync': () => { throw tagged.error; } },
  });
  const plain = { error: Object.assign(new Error('disk full'), { code: 'ENOSPC' }) };
  scenario('writeFails', path.join(tmpRoot, 'write-fails'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, {
    faults: { thrown: plain, 'fs.writeFileSync': () => { throw plain.error; } },
  });
  scenario('fsyncCode', path.join(tmpRoot, 'fsync-code'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, {
    faults: { 'fs.fsyncSync': () => { throw codeGetterError('EIO'); } },
  });
  scenario('moved', path.join(tmpRoot, 'moved'), { app: 'a', items: ITEMS, now: () => new Date(FIXED), suffix: () => '3fa9c2' }, {
    faults: { 'fs.lstatSync': (_n, args) => (args[1] && args[1].bigint ? { value: { isFile: () => false, ino: 0n } } : undefined) },
  });
  pin(['writeTagged', 'writeFails', 'fsyncCode', 'moved']);
});
