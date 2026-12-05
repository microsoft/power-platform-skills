'use strict';
// V8 precise coverage around each step of op-closure-driver.js (OP_CLOSURE_COVERAGE=1): which lines of each first-party module an
// operation executes, and which top-level functions of the build writer — scripts/host/sdk-build.js and the modules it was cut into,
// scripts/lib/build-writer/*.js and engine/build/writer/*.js, read as one. The call measurement (op-closure.js) sees only calls that cross a module's exports; inside the
// writer (eleven thousand lines, most of it closures behind a few exports) only coverage can say what share of it each operation runs. Analysis only: a coverage count changes with every refactor of a function's body, so no test asserts it.
//
// A line counts as executed when the innermost coverage range around its first non-blank character ran at least once in the step's
// window and lies inside a function. A module's top-level code runs as it loads, so it is counted for no operation; blank lines and lines
// that start a comment are not code and are counted for neither side.
// See: https://chromedevtools.github.io/devtools-protocol/tot/Profiler/#method-takePreciseCoverage
const fs = require('node:fs');
const inspector = require('node:inspector');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { PLUGIN } = require('./op-closure.js');

const SDK_BUILD = 'scripts/host/sdk-build.js';
// Every part of the writer, read from its folders so a part a later cut adds is counted without a change here: the parts cut into
// scripts/lib/build-writer/ and the ones since moved on into engine/build/writer/ (a moved part must stay in the writer it measures).
const partsIn = (dir) => (fs.existsSync(path.join(PLUGIN, dir)) ? fs.readdirSync(path.join(PLUGIN, dir)).filter((f) => f.endsWith('.js')).sort().map((f) => `${dir}/${f}`) : []);
const WRITER = [SDK_BUILD, ...partsIn('scripts/lib/build-writer'), ...partsIn('engine/build/writer')];
const inWriter = (key) => WRITER.includes(key);
const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');
const measured = (key) => !key.startsWith('..') && !path.isAbsolute(key) && !key.includes('node_modules/') && !key.startsWith('scripts/tests/') && !key.startsWith('engine/tests/') && !key.startsWith('scripts/vendor/');

// An in-process inspector session answers `post` before it returns, so the coverage can be taken between two awaits of the driver.
function post(session, method, params) {
  let answer;
  let failure;
  let done = false;
  session.post(method, params, (error, result) => { failure = error; answer = result; done = true; });
  if (!done) throw new Error(`op-closure-coverage: ${method} did not answer synchronously`);
  if (failure) throw failure;
  return answer;
}

// The code lines of a source: the offset of each one's first non-blank character, its 1-based number, and the top-level functions.
function layoutOf(source) {
  const offsets = [];
  const numbers = [];
  const topLevel = new Set();
  let at = 0;
  source.split('\n').forEach((line, i) => {
    const text = line.replace(/\r$/, '');
    const indent = text.search(/\S/);
    const trimmed = text.trim();
    if (indent >= 0 && !/^(\/\/|\/\*|\*)/.test(trimmed)) { offsets.push(at + indent); numbers.push(i + 1); }
    const declared = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(text);
    if (declared) topLevel.add(declared[1]);
    at += line.length + 1;
  });
  return { offsets, numbers, topLevel };
}

// Line numbers as spans, '3-7,12': which lines ran, so an analysis can ask whether a given line (a gate's use, a file write) did.
function spans(set) {
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]));
    i = j;
  }
  return out.join(',');
}

function start(hook) {
  const session = new inspector.Session();
  session.connect();
  post(session, 'Profiler.enable');
  post(session, 'Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const layouts = new Map();
  const lines = new Map(); // op -> module -> Set of line numbers
  const functions = new Map(); // op -> Set of the writer's top-level function names

  const layout = (key) => {
    if (!layouts.has(key)) { const source = hook.source(key); layouts.set(key, source === undefined ? null : layoutOf(source)); }
    return layouts.get(key);
  };

  // Takes the counts since the last take (which resets them), and adds what ran to `op`; without an op the counts are dropped.
  function take(op) {
    const { result } = post(session, 'Profiler.takePreciseCoverage');
    if (!op) return;
    if (!lines.has(op)) lines.set(op, new Map());
    if (!functions.has(op)) functions.set(op, new Set());
    for (const script of result) {
      if (!script.url.startsWith('file:')) continue;
      const key = rel(fileURLToPath(script.url));
      if (!measured(key)) continue;
      const shape = layout(key);
      if (!shape) continue;
      const counts = new Int32Array(shape.offsets.length);
      const ranges = [];
      for (const fn of script.functions) {
        // The module's own top-level function spans the file and ran as it loaded, in no window: only code inside a function counts.
        if (fn.functionName === '' && fn.ranges[0].startOffset === 0) continue;
        for (const r of fn.ranges) ranges.push(r);
        if (inWriter(key) && shape.topLevel.has(fn.functionName) && fn.ranges[0].count > 0) functions.get(op).add(fn.functionName);
      }
      // Outer ranges first: a nested range (a block, a function inside) is painted over the one around it.
      ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
      for (const r of ranges) {
        let lo = 0;
        let hi = shape.offsets.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (shape.offsets[mid] < r.startOffset) lo = mid + 1; else hi = mid; }
        for (let i = lo; i < shape.offsets.length && shape.offsets[i] < r.endOffset; i++) counts[i] = r.count;
      }
      const ran = lines.get(op);
      counts.forEach((count, i) => {
        if (count <= 0) return;
        if (!ran.has(key)) ran.set(key, new Set());
        ran.get(key).add(shape.numbers[i]);
      });
    }
  }
  function report() {
    const out = { modules: {}, sdkBuild: {} };
    for (const [op, byModule] of lines) {
      for (const [key, set] of byModule) {
        if (!out.modules[key]) out.modules[key] = { codeLines: layout(key).offsets.length, byOp: {}, ran: {} };
        out.modules[key].byOp[op] = set.size;
        out.modules[key].ran[op] = spans(set);
      }
      const shapes = WRITER.map(layout).filter(Boolean);
      out.sdkBuild[op] = {
        codeLines: shapes.reduce((n, s) => n + s.offsets.length, 0),
        linesExecuted: WRITER.reduce((n, key) => n + (byModule.has(key) ? byModule.get(key).size : 0), 0),
        functions: shapes.reduce((n, s) => n + s.topLevel.size, 0),
        functionsExecuted: [...functions.get(op)].sort(),
      };
    }
    // The union over the operations, so a module's share of "anything at all" is beside each one's.
    for (const key of Object.keys(out.modules)) {
      const all = new Set();
      for (const byModule of lines.values()) for (const n of byModule.get(key) || []) all.add(n);
      out.modules[key].anyOp = all.size;
    }
    return out;
  }

  return { take, report };
}

module.exports = { start, layoutOf };
