'use strict';
// Vectors of the build plan (the writer's plan part: planFor, annotateLivePlan, previewTargetOf) over a list of App Specs, as ONE
// JSON text. The plan decides what a build will create or change, and what a dry run prints, so its answer is pinned as data.
//
// Written to run in any realm: on Node, in a bare V8 context and in the hosted realm (helpers/hosted-realm.js). It therefore
// requires nothing — the plan part and the spec migration are handed in — takes the specs as one JSON text (a string crosses
// realms as itself) and answers one JSON text, so nothing made in one realm is compared by identity or prototype in another.
//
// For each spec, three plans (every phase; published with sample data; the app and its pages only) and, for the first, the live
// annotation against two readers that record every read in order:
//   - 'offline': every read fails, so every probed item is `unknown` with the reader's words;
//   - 'nothing': every read answers null, the answer a reader gives for a row it did not find.
// The reader is one recording Proxy: any member path is a function whose call is recorded as [path, arguments] and answered by the
// mode, so the vectors hold every read the annotation makes, in order, whatever reader method it reaches for.

const PLANS = [
  ['every phase', {}],
  ['published, with sample data', { publish: true, sampleData: true }],
  ['the app and its pages only', { phases: ['app-shell', 'pages'] }],
];

// A value as plain data: a function becomes the marker '[function <name>]' (a preview target's `liveEdits`, a warn callback handed
// to a read), and undefined members are dropped as JSON drops them.
const plain = (value) => JSON.parse(JSON.stringify(value, (key, v) => (typeof v === 'function' ? `[function ${v.name || 'anonymous'}]` : v)) || 'null');

function recordingReader(mode, calls) {
  const member = (path) => new Proxy(function read() {}, {
    // `then` stays absent: an awaited member must not be taken for a promise.
    get: (target, prop) => (typeof prop === 'symbol' || prop === 'then' ? undefined : member(path ? `${path}.${prop}` : prop)),
    apply: (target, self, args) => {
      calls.push([path, plain(args)]);
      return mode === 'offline' ? Promise.reject(new Error(`offline: ${path}`)) : Promise.resolve(null);
    },
  });
  return member('');
}

const errorOf = (err) => ({ message: String((err && err.message) || err), code: err && err.code, phase: err && err.phase });

async function planVectorsText(plan, migrateAppSpec, specsText) {
  const out = [];
  for (const { name, text } of JSON.parse(specsText)) {
    const runs = [];
    for (const [what, opts] of PLANS) {
      try {
        const spec = migrateAppSpec(JSON.parse(text));
        const items = plan.planFor(spec, opts);
        runs.push({ what, items: plain(items) });
      } catch (err) {
        runs.push({ what, error: errorOf(err) });
      }
    }
    const live = [];
    for (const mode of ['offline', 'nothing']) {
      const calls = [];
      const warnings = [];
      try {
        const spec = migrateAppSpec(JSON.parse(text));
        const items = plan.planFor(spec, PLANS[0][1]);
        await plan.annotateLivePlan(items, { spec, provision: recordingReader(mode, calls), warn: (line) => warnings.push(String(line)) });
        live.push({ mode, items: plain(items), targets: items.map((item) => plain(plan.previewTargetOf(item, spec))), calls, warnings });
      } catch (err) {
        live.push({ mode, error: errorOf(err), calls, warnings });
      }
    }
    out.push({ name, runs, live });
  }
  return `${JSON.stringify(out, null, 1)}\n`;
}

module.exports = { planVectorsText };
