'use strict';
// The retained exports' options, observed (record-apply-pins.js `exports`): buildModelApp's apply over a caller's own `deps` object,
// handed a writer (`runBuild`) and the seams an apply reads, in a child process so the probes of the process-wide clock and draw
// stay there. The deps object is a Proxy whose trap records every read of it in order (own and inherited members alike: `log`
// comes from its prototype, `warn` is not enumerable), so the record is the order in which an apply reads its caller's
// dependencies, how many times, and what it hands the writer.
//
//   node apply-export-probe.js <workdir> <case>   prints one JSON line

const fs = require('fs');
const path = require('path');

const [workDir, which] = process.argv.slice(2);
const trace = [];
const note = (what) => trace.push(what);

// The process-wide clock and draw, observed by receiver: the base takes `Date.now` itself as the clock (a bare call) and hands
// Math.random to the backoff.
const realNow = Date.now;
const realRandom = Math.random;
Date.now = function now() { note(`Date.now:${this === Date ? 'Date' : this === undefined ? 'undefined' : typeof this}`); return 1735689600000; };
Math.random = function random() { note(`Math.random:${this === Math ? 'Math' : this === undefined ? 'undefined' : typeof this}`); return 0.5; };

const { buildModelApp } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');

const spec = {
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoProbe', displayName: 'Contoso Probe', publisherPrefix: 'contoso' },
  app: { name: 'Probe', uniqueName: 'contoso_probe', description: 'Projects' },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }] }] }] },
};

const CASES = {
  // A writer that halts transiently once, then passes: the whole-build retry runs it again after a wait.
  'retry-then-pass': { maxRetries: 1, results: ['transient', 'pass'] },
  // The default retry budget and wait, the writer passing at once: its own return value is what the caller gets back.
  'pass-defaults': { results: ['pass'] },
  // No retry budget: the transient halt is the end.
  'no-retry': { maxRetries: 0, results: ['transient'] },
};

async function main() {
  const c = CASES[which];
  let call = 0;
  const writerReturn = { ok: true, marker: 'the writer\'s own object', results: {} };
  const proto = { log: (line) => note(`log:${String(line).split('\n').filter(Boolean)[0] || ''}`.slice(0, 120)) };
  const own = {
    runBuild: async function runBuild(...args) {
      const [, opts, deps] = args;
      const kind = c.results[Math.min(call, c.results.length - 1)];
      call += 1;
      note(`runBuild#${call}:this=${this === target ? 'deps' : this === undefined ? 'undefined' : typeof this}:argc=${args.length}:opts=${Object.keys(opts || {}).sort().join(',')}:deps=${deps === undefined ? 'undefined' : Object.keys(deps).sort().join(',')}`);
      if (kind === 'transient') throw Object.assign(new Error('Service Unavailable'), { statusCode: 503, phase: 'model' });
      return writerReturn;
    },
    sleep: async (ms) => { note(`sleep:${ms}`); },
    discoverOpDiffState: async () => { note('discoverOpDiffState'); return {}; },
    emit: (e) => note(`emit:${e && e.type}`),
  };
  const target = Object.create(proto);
  Object.assign(target, own);
  Object.defineProperty(target, 'warn', { value: (m) => note(`warn:${String(m).slice(0, 80)}`), enumerable: false });
  const deps = new Proxy(target, {
    get(t, key, receiver) { if (typeof key === 'string') note(`get:${key}`); return Reflect.get(t, key, receiver); },
    has(t, key) { if (typeof key === 'string') note(`has:${key}`); return Reflect.has(t, key); },
    ownKeys(t) { note('ownKeys'); return Reflect.ownKeys(t); },
  });
  const ws = path.join(workDir, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  const opts = { apply: true, workspaceDir: ws, appDir: workDir, nonInteractive: true, ...(c.maxRetries !== undefined ? { maxRetries: c.maxRetries } : {}), retryDelayMs: c.maxRetries === undefined ? undefined : 7 };
  let outcome;
  try {
    const r = await buildModelApp(spec, opts, deps);
    outcome = { returned: r === writerReturn ? 'the writer\'s object' : { keys: Object.keys(r || {}).sort(), ok: r && r.ok, errors: r && r.errors && r.errors.map((e) => String(e).slice(0, 160)) } };
  } catch (err) {
    outcome = { threw: `${err && err.name}: ${String(err && err.message).slice(0, 200)}` };
  }
  Date.now = realNow;
  Math.random = realRandom;
  process.stdout.write(`${JSON.stringify({ case: which, outcome, calls: call, trace: compress(trace) })}\n`);
}

// Repeated rows in a row are one row with a count.
function compress(rows) {
  const out = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (last && last[0] === row) last[1] += 1;
    else out.push([row, 1]);
  }
  return out.map(([row, n]) => (n > 1 ? `${row} x${n}` : row));
}

main().catch((err) => { process.stdout.write(`${JSON.stringify({ case: which, crashed: String(err && err.stack) })}\n`); });
