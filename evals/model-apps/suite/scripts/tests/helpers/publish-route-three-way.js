'use strict';
// Every publish route of helpers/publish-route-trace.js traced in three checkouts of this repository: an older release, the build this
// change starts from, and this checkout. Each other checkout is given this suite (copied to its evals/model-apps/suite, so its recorder,
// preloads and drivers observe that checkout's own plugins, helpers/plugin-layout.js) and the same seeded inputs — but for the release,
// which cannot read what today's build leaves and so seeds its own (helpers/publish-route-trace.js traceRoute). Nothing in a plugin is
// changed: the observers are preloads, installed before the plugin's first module loads.
//
//   node publish-route-three-way.js --release <checkout> --parent <checkout> --out <file.json>
//
// The output holds, per route and part, the digest in each checkout and which of them are equal (the change's one allowed difference, the
// lazy classifier load after a failed answer on a faulted route, is taken out as helpers/publish-route-trace.js does), that every
// observer saw something in the release (a dead probe would make two checkouts look the same), and the release's model-apps routes run
// again with no observer: their stream and exit must be the observed run's.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const trace = require('./publish-route-trace.js');
const recorder = require('./route-oracle-recorder.js');

const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const SENT = /"ev":"(request|send|http)"/;

function argOf(name) {
  const at = process.argv.indexOf(name);
  if (at < 0 || !process.argv[at + 1]) throw new Error(`usage: ${path.basename(__filename)} --release <checkout> --parent <checkout> --out <file.json>`);
  return path.resolve(process.argv[at + 1]);
}

// What a probe saw: an observer that never ran leaves its part null or empty. A send is a model-apps stream's `send` event (a JSON
// line) or a pcf stream's `["send", …]` entry.
function liveness(parts) {
  const empty = (value) => value === null || value === undefined || (Array.isArray(value) ? value.length === 0 : typeof value === 'object' && Object.keys(value).length === 0);
  const dead = ['stream', 'modules', 'exports', 'client', 'counts'].filter((part) => empty(parts[part]));
  const isSend = (line) => (Array.isArray(line) ? line[0] === 'send' : SENT.test(typeof line === 'string' ? line : JSON.stringify(line)));
  const sends = Array.isArray(parts.stream) ? parts.stream.filter(isSend).length : 0;
  // The answers that were not a success (a status of 400 or more, or none): a faulted route that never met its fault has none.
  const statusOf = (line) => {
    if (Array.isArray(line)) return line[0] === 'answer' ? line[1] : undefined;
    const event = typeof line === 'string' ? JSON.parse(line) : line;
    return event.ev === 'answer' ? (event.lost ? 'lost' : event.status) : undefined;
  };
  const refused = Array.isArray(parts.stream) ? parts.stream.map(statusOf).filter((s) => s === 'lost' || (typeof s === 'number' && s >= 400)) : [];
  return { dead, streamLines: Array.isArray(parts.stream) ? parts.stream.length : 0, sends, refused, exit: parts.exit ? parts.exit.status : null, ...(parts.inputs ? { inputs: 'seeded by the release itself' } : {}) };
}

async function main() {
  const release = argOf('--release');
  const parent = argOf('--parent');
  const out = argOf('--out');
  const checkouts = { release, parent, candidate: path.resolve(recorder.PLUGIN_DIR, '..', '..') };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'three-way-'));
  const traces = {};
  try {
    for (const [label, root] of Object.entries(checkouts)) {
      const started = Date.now();
      traces[label] = await trace.traceRoutes({ workDir: path.join(work, label), pluginDir: path.join(root, 'plugins', 'model-apps') });
      process.stderr.write(`${label}: ${Object.keys(traces[label]).length} routes in ${Math.round((Date.now() - started) / 1000)} s\n`);
    }
    const control = {};
    for (const [i, route] of trace.ROUTES.entries()) {
      const bare = await trace.traceRoute(route, path.join(work, 'control', String(i)), { preload: false, pluginDir: path.join(release, 'plugins', 'model-apps') });
      const seen = traces.release[route.name];
      control[route.name] = { stream: sha(bare.stream) === sha(seen.stream), exit: sha(bare.exit) === sha(seen.exit) };
    }
    const digests = Object.fromEntries(Object.entries(traces).map(([label, t]) => [label, trace.digestOf(t)]));
    const routes = {};
    for (const name of Object.keys(traces.candidate)) {
      const parts = {};
      for (const part of new Set(Object.keys(digests.candidate[name]))) {
        const [r, p, c] = ['release', 'parent', 'candidate'].map((label) => (digests[label][name] && digests[label][name][part] ? digests[label][name][part].sha256 : null));
        parts[part] = { release: r, parent: p, candidate: c, RP: r === p, RC: r === c, PC: p === c };
      }
      routes[name] = { parts, live: Object.fromEntries(Object.keys(traces).map((label) => [label, liveness(traces[label][name] || {})])), control: control[name] || null };
    }
    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'publish-route-trace.base.json'), 'utf8'))[process.platform] || null;
    const report = {
      node: process.version,
      platform: process.platform,
      checkouts,
      routes,
      parentAgainstBase: fixture ? trace.differences(fixture, traces.parent) : 'no base for this system',
    };
    fs.writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
    fs.writeFileSync(out.replace(/\.json$/, '.full.json'), `${JSON.stringify(traces)}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => { process.stderr.write(`${e && e.stack}\n`); process.exit(1); });
