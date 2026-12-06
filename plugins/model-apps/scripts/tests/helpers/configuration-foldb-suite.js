'use strict';

// The pin machinery of the protected configuration write tests (configuration-foldb-*.test.js): each file pins its records, section
// by section, against a committed fixture recorded from the code before it moved into the engine, in a temporary folder of its own
// with the timers made instant (helpers/configuration-fold-vectors.js fastTimers).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('./configuration-fold-vectors.js');

// `fixture`: the file under tests/fixtures; `record`: rewrite it (only ever from the code the pins are meant to hold). Answers
// `pin(section, value)`, compared section by section so a failure names the section, and `env()`, a fresh case folder with its
// normaliser. `shared`: several test files pin sections of this one fixture (helpers/configuration-foldb-fault-groups.js), so a
// recording rewrites only the sections this file pinned and keeps the others as they are; record such files one at a time
// (`node --test --test-concurrency=1 <files>`), since two of them writing the fixture together would each drop the other's sections.
function pinSuite({ fixture, record, shared = false }) {
  const FIXTURE = path.join(__dirname, '..', 'fixtures', fixture);
  const answers = {};
  let tmpRoot = null;
  let restoreTimers = null;
  let recorded = null;

  test.before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-foldb-'));
    restoreTimers = V.fastTimers();
  });
  test.after(() => {
    restoreTimers();
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (!record) return;
    const kept = shared && fs.existsSync(FIXTURE) ? readFixture() : {};
    fs.writeFileSync(FIXTURE, `${JSON.stringify({ ...kept, ...answers }, null, 2)}\n`);
  });

  const readFixture = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
  function pin(section, value) {
    answers[section] = value;
    if (record) return;
    if (!recorded) recorded = readFixture();
    assert.deepEqual(value, recorded[section], section);
  }
  function env() {
    const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    return { makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm: require('./configuration-foldb-vectors.js').caseNorm([caseDir]) };
  }
  return { pin, env, sections: () => Object.keys(readFixture()) };
}

function constructible(fn) {
  try {
    Reflect.construct(String, [], fn);
    return true;
  } catch {
    return false;
  }
}

// What a value IS, all the way down: a caller that walks a table, reads a function's length or name, or constructs one finds what
// it found. Whether a collection is frozen is not part of it: the engine freezes what it exports.
function describe(v, depth = 0) {
  if (v === undefined) return { undefined: true };
  if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return typeof v === 'bigint' ? { bigint: String(v) } : v;
  if (typeof v === 'function') {
    return { fn: v.name, length: v.length, kind: v.constructor.name, constructible: constructible(v), ownPrototype: Object.prototype.hasOwnProperty.call(v, 'prototype') };
  }
  if (depth > 8) return { deep: true };
  if (v instanceof RegExp) return { regexp: String(v) };
  if (v instanceof Set) return { set: [...v].map((x) => describe(x, depth + 1)) };
  if (v instanceof Map) return { map: [...v].map(([k, x]) => [describe(k, depth + 1), describe(x, depth + 1)]) };
  if (Array.isArray(v)) return { array: v.map((x) => describe(x, depth + 1)) };
  const proto = Object.getPrototypeOf(v);
  return { proto: proto === null ? null : proto === Object.prototype ? 'Object' : (proto.constructor && proto.constructor.name) || '?',
    keys: Object.fromEntries(Object.keys(v).map((k) => [k, describe(v[k], depth + 1)])) };
}

function shapeOf(mod) {
  return Object.keys(mod).map((name) => {
    const d = Object.getOwnPropertyDescriptor(mod, name);
    return { name, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, value: describe(d.value) };
  });
}

const items = (list, fields) => (list || []).map((x) => fields.map((f) => (x[f] === undefined ? null : x[f])).join(' '));
// What a configuration pass decided, short enough to read in the fixture; the hash of the whole pass beside it holds the rest.
function passSummary(run) {
  const out = { writes: run.requests.filter((r) => r[0] !== 'GET').map((r) => `${r[0]} ${r[1].replace(/\?.*$/, '')} ${r[2]}`) };
  if (run.preflight && run.preflight.threw) out.preflight = { code: run.preflight.threw.code === undefined ? null : run.preflight.threw.code };
  const step = run.step && (run.step.value || run.step.threw);
  if (run.step && run.step.threw) out.threw = { code: step.code === undefined ? null : step.code, retry: step.retry === undefined ? null : step.retry };
  const outcome = run.step && run.step.value && run.step.value.outcome;
  if (outcome) {
    out.saved = items(outcome.saved, ['kind', 'key', 'action']);
    out.unknown = items(outcome.unknown, ['kind', 'key', 'code']);
    out.refused = items(outcome.refused, ['kind', 'key', 'code']);
    out.unchanged = items(outcome.unchanged, ['kind', 'key']);
  }
  if (run.incomplete && run.incomplete.threw) out.incomplete = { code: run.incomplete.threw.code === undefined ? null : run.incomplete.threw.code };
  out.files = run.files.map(([name]) => name);
  return out;
}

module.exports = { pinSuite, describe, shapeOf, passSummary, sha: V.sha };
