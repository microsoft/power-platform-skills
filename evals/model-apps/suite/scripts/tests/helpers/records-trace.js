'use strict';
// What a write to a workspace folder does to it, for the tests that compare the Node records adapter (scripts/host/node/records.js)
// with today's modules (scripts/tests/hosts/host-node-records-parity.test.js, and the process helpers/records-child.js runs): the steps
// that CHANGE the folder, in order, and the folder as it is — each with the parts that differ by origin alone (a pid, a time, a
// host, a random part) replaced and NOTHING else, so two runs of one write compare equal exactly when they did the same thing.
//
// A step is one call on the node:fs module object that changes a file, as today's helpers make it (they call through the module
// object, at call time): a create or write ('write', 'open-w', 'open-wx'), a copy made by the volume ('copy <from> <to>', a write
// of its target), an fsync, a rename, a link, a removal (an rmSync of a name that is not there changes nothing, and is no step;
// unlinkSync and rmSync of a file are one step, 'remove'), a folder made.
// A call made inside another traced call (Node's own writeFileSync opening its file) is part of that step.
const fs = require('node:fs');
const path = require('node:path');

// Names as today's writers mint them, e.g.
//   apply-snapshot.json.4242.1700000000000.k3j2h1.tmp       writeFileAtomic's staging file
//   apply-snapshot.distrust.4242.1700000000000.k3j2h1.json  a distrust marker (and its '.tmp')
//   .receipt~a.4242.9f8e7d6c.tmp                             writeFileSafe's sibling
// and a staged name staged in turn (the configuration quarantine's marker: writeFileAtomic of its staged name), each suffix
// replaced on its own: configuration-create-state.quarantine.<guid>.json.4242.1700000000000.k3j2h1.tmp.4242.1700000000001.a1b2.tmp
const ATOMIC_TMP = /\.\d+\.\d+\.[0-9a-z]+\.tmp(?=$|\.)/g;
const MARKER = /^apply-snapshot\.distrust\.(\d+\.\d+\.[0-9a-z]+)\.json/;
const SIBLING = /^\.(.+)\.\d+\.[0-9a-f]{8}\.tmp$/;

// A marker keeps an identity of its own: its id (pid.time.random) becomes `<marker-N>`, N counted per folder — the markers
// already there in name order when the folder is first seen, then each new one in the order it appears. Two markers stay apart,
// so the order in which two are removed is part of the steps. A marker's `id` field gets the same label as its name.
const MARKER_ORDINALS = new Map();
function markerLabels(root) {
  const key = path.resolve(root);
  if (!MARKER_ORDINALS.has(key)) {
    const ids = new Map();
    let names = [];
    try { names = fs.readdirSync(key); } catch { /* not there yet */ }
    for (const id of names.map((n) => MARKER.exec(n)).filter(Boolean).map((m) => m[1]).sort()) if (!ids.has(id)) ids.set(id, ids.size + 1);
    MARKER_ORDINALS.set(key, ids);
  }
  return MARKER_ORDINALS.get(key);
}
function markerLabel(ids, id) {
  if (!ids.has(id)) ids.set(id, ids.size + 1);
  return `<marker-${ids.get(id)}>`;
}
function normalName(name, ids = new Map()) {
  return name
    .replace(MARKER, (_all, id) => `apply-snapshot.distrust.${markerLabel(ids, id)}.json`)
    .replace(SIBLING, '.$1.<sibling>.tmp')
    .replace(ATOMIC_TMP, '.<tmp>');
}

// A lock, a claim or a marker is JSON with fields of its origin in it, e.g.
//   {"v":1,"pid":4242,"at":1700000000000,"host":"build-box","platform":"win32","rnd":"k3j2h1"}      a lock's token
//   {"id":"4242.1700000000000.k3j2h1","reason":"changed","pid":4242,"at":"2026-01-01T00:00:00.000Z"}  a marker
// The bytes are compared as they are, with only the VALUE TEXT of those fields replaced (by `"<field>"`): a member at the top
// level of the object, when its value has the type its writer gives it (host/process-owner.js ownerStamp, the `rnd` a lock adds,
// host/apply-snapshot-store.js markDistrusted). Nothing is parsed and written again, so whitespace, the order of the keys, a key
// given twice and every other value — `v`, `platform`, a marker's `reason` and anything nested in it, a field of the wrong type —
// stay as the writer wrote them. Every other file, and a lock that is not a JSON object, is compared by its bytes.
const isPid = (v) => Number.isInteger(v) && v > 0;
const isString = (v) => typeof v === 'string';
const LOCK_ORIGIN = {
  pid: isPid, at: (v) => typeof v === 'number' && Number.isFinite(v), host: isString, rnd: isString, ns: isString, start: isString,
};
const MARKER_ORIGIN = { pid: isPid, at: (v) => isString(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) };
const MARKER_ID = /^\d+\.\d+\.[0-9a-z]+$/;
const LOCK = /\.(lock|reclaim)$/;
// A marker as today's reader counts one (host/apply-snapshot-store.js isDistrustMarker: the prefix, any id, `.json`), or its
// staging name (`<marker>.tmp`, markDistrusted and the adapter alike). A look-alike under the prefix — `...distrust.x.txt` — is
// not a marker to anyone, so its bytes are compared whole.
const MARKER_FILE = /^apply-snapshot\.distrust\.[^\\/]+\.json(?:\.tmp)?$/;
// The members at the top level of a JSON object's text, each as { key, start, end } of its value's text, in the order written
// (a key given twice is two members). `text` is known to parse (JSON.parse), so the scan need not check its grammar.
function topMembers(text) {
  const members = [];
  let i = 0;
  const space = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const string = () => { const start = i; i += 1; while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i += 1; return text.slice(start, i); };
  const value = () => {
    if (text[i] === '"') { string(); return; }
    if (text[i] !== '{' && text[i] !== '[') { while (i < text.length && !/[,}\]\s]/.test(text[i])) i += 1; return; }
    let depth = 0;
    do {
      if (text[i] === '"') { string(); continue; }
      if (text[i] === '{' || text[i] === '[') depth += 1;
      else if (text[i] === '}' || text[i] === ']') depth -= 1;
      i += 1;
    } while (depth > 0);
  };
  space();
  i += 1; // the opening brace
  for (;;) {
    space();
    if (text[i] === '}') return members;
    const key = JSON.parse(string());
    space();
    i += 1; // the colon
    space();
    const start = i;
    value();
    members.push({ key, start, end: i });
    space();
    if (text[i] === ',') i += 1;
  }
}
function normalContent(name, bytes, ids = new Map()) {
  if (!LOCK.test(name) && !MARKER_FILE.test(name)) return bytes.toString('base64');
  const text = bytes.toString('utf8');
  let value;
  try { value = JSON.parse(text); } catch { return `bytes:${bytes.toString('base64')}`; }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Buffer.from(text, 'utf8').equals(bytes)) return `bytes:${bytes.toString('base64')}`;
  const marker = MARKER_FILE.test(name);
  const origin = marker ? MARKER_ORIGIN : LOCK_ORIGIN;
  let out = text;
  for (const { key, start, end } of topMembers(text).reverse()) {
    const v = JSON.parse(text.slice(start, end));
    let mask = null;
    if (Object.prototype.hasOwnProperty.call(origin, key) && origin[key](v)) mask = `<${key}>`;
    else if (marker && key === 'id' && isString(v) && MARKER_ID.test(v)) mask = markerLabel(ids, v);
    if (mask !== null) out = `${out.slice(0, start)}${JSON.stringify(mask)}${out.slice(end)}`;
  }
  return `text:${out}`;
}

/**
 * The folder `root` as [normal name, normal content] pairs, sorted: a sub-folder is 'dir' and its entries follow as
 * `<folder>/<name>`, to any depth; a link is 'link <target>' and is not followed.
 */
function treeOf(root) {
  const ids = markerLabels(root);
  const out = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      const shown = `${prefix}${normalName(name, ids)}`;
      if (st.isSymbolicLink()) out.push([shown, `link ${fs.readlinkSync(full)}`]);
      else if (st.isDirectory()) { out.push([shown, 'dir']); walk(full, `${shown}/`); }
      else out.push([shown, normalContent(name, fs.readFileSync(full), ids)]);
    }
  };
  walk(root, '');
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
}

const WRITE_FLAG = /[wax+]/;
const exists = (p, lstat) => { try { lstat.call(fs, p); return true; } catch { return false; } };

/**
 * Traces the steps that change files in `root` until `stop()` is called. `onStep(step, index)` runs after each step returns (the
 * child that is killed after a step stops there). `locksAtWrite` lists, after each step that writes (a create, an open for
 * writing, a write, a copy), the locks and claims then in the folder with their normal contents: which leases a write ran under.
 */
function traceSteps(root, { onStep } = {}) {
  const dir = path.resolve(root);
  const saved = {};
  const steps = [];
  const locksAtWrite = [];
  const fdNames = new Map();
  const lstat = fs.lstatSync;
  const ids = markerLabels(dir);
  let depth = 0;
  // The folder by either name: as the caller gave it, or its real path, which the adapter works under (a hosted Windows runner's
  // temporary folder is an 8.3 name, `C:\Users\RUNNER~1\…`; macOS's is under /var, a link to /private/var). Asked once the folder
  // is there: a trace may start before it is made.
  let realDir = null;
  const isDir = (p) => {
    if (p === dir) return true;
    if (realDir === null) { try { realDir = fs.realpathSync.native(dir); } catch { return false; } }
    return p === realDir;
  };
  const mine = (p) => typeof p === 'string' && isDir(path.dirname(path.resolve(p)));
  const base = (p) => normalName(path.basename(p), ids);
  const locksNow = () => fs.readdirSync(dir).filter((n) => /\.(lock|reclaim)$/.test(n)).sort().map((n) => {
    try { return [normalName(n, ids), normalContent(n, fs.readFileSync(path.join(dir, n)), ids)]; } catch { return [normalName(n, ids), 'gone']; }
  });
  const record = (step) => {
    steps.push(step);
    if (/^(write|open-|copy )/.test(step)) {
      depth += 1;
      try { locksAtWrite.push(locksNow()); } finally { depth -= 1; }
    }
    if (onStep) onStep(step, steps.length);
  };
  function wrap(name, describe) {
    const original = fs[name];
    saved[name] = original;
    fs[name] = function traced(...args) {
      if (depth > 0) return original.apply(fs, args);
      const before = describe.before ? describe.before(...args) : undefined;
      depth += 1;
      let result;
      try { result = original.apply(fs, args); } finally { depth -= 1; }
      const step = describe.after(result, before, ...args);
      if (step) record(step);
      return result;
    };
  }
  wrap('writeFileSync', {
    after: (_r, _b, target) => {
      if (typeof target === 'number') return fdNames.has(target) ? `write ${fdNames.get(target)}` : null;
      return mine(target) ? `write ${base(target)}` : null;
    },
  });
  wrap('openSync', {
    after: (fd, _b, target, flags) => {
      if (!mine(target) || typeof flags !== 'string' || !WRITE_FLAG.test(flags)) return null;
      fdNames.set(fd, base(target));
      return `open-${flags} ${base(target)}`;
    },
  });
  wrap('closeSync', { after: (_r, _b, fd) => { fdNames.delete(fd); return null; } });
  wrap('fsyncSync', { after: (_r, _b, fd) => (fdNames.has(fd) ? `fsync ${fdNames.get(fd)}` : null) });
  wrap('renameSync', { after: (_r, _b, from, to) => (mine(to) ? `rename ${base(from)} ${base(to)}` : null) });
  wrap('copyFileSync', { after: (_r, _b, from, to) => (mine(to) ? `copy ${base(from)} ${base(to)}` : null) });
  wrap('linkSync', { after: (_r, _b, from, to) => (mine(to) ? `link ${base(from)} ${base(to)}` : null) });
  const removal = { before: (target) => mine(target) && exists(target, lstat), after: (_r, was, target) => (was ? `remove ${base(target)}` : null) };
  wrap('unlinkSync', removal);
  wrap('rmSync', removal);
  wrap('mkdirSync', {
    before: (target) => !exists(target, lstat),
    after: (_r, absent, target) => (absent && typeof target === 'string' && (isDir(path.resolve(target)) || mine(target)) ? `mkdir ${path.basename(target)}` : null),
  });
  return {
    steps,
    locksAtWrite,
    stop() { Object.assign(fs, saved); },
  };
}

module.exports = { treeOf, traceSteps, normalName, normalContent };
