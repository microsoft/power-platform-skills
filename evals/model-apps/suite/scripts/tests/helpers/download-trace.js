'use strict';
// One download of the two-page app (page-swap.js), with everything it does that the order of the earlier app-spec.json's reads is
// told against written down in one list, in the order it happened:
//   'fs.<name>'                  a call of node's fs on <out>/app-spec.json (and on no other file)
//   'sdk.<method>'               a call of the SDK; 'sdk.get <url up to ?>' a Dataverse read
//   'genpage.enumerateEnv'       the page enumeration; 'genpage.read <id>' the read of one page
//   'prior.<reader>'             a call of a prior-data reader readModelApp was handed (readersOver)
//   'say <first words>'          a WARNING or NOTE line, as stderr or `warn` was handed it
// `lines` is every stderr line whole, with <out> for the output folder. The trace is the same whichever part of the download is run, so a
// trace recorded from the download before it was split (fixtures/download-before-split.json) is the one the split download must give.
const fs = require('node:fs');
const path = require('node:path');
const { pagesApp, SWAP_A, SWAP_B, swapGenpage } = require('./page-swap.js');
const { fakeGenpage } = require('./fake-genpage.js');

const TRACED_FS = ['existsSync', 'readFileSync', 'lstatSync', 'statSync', 'openSync'];
const TASK = '66666666-0000-4000-8000-000000000009';

function tracedSdk(sdk, trace) {
  const call = (label, fn, self) => (...args) => {
    trace.push(label === 'sdk.get' ? `sdk.get ${String(args[0]).split('?')[0]}` : label);
    return fn.apply(self, args);
  };
  const dataverse = { ...sdk.dataverse, get: call('sdk.get', sdk.dataverse.get, sdk.dataverse) };
  const out = { dataverse };
  for (const [name, value] of Object.entries(sdk)) if (name !== 'dataverse') out[name] = typeof value === 'function' ? call(`sdk.${name}`, value, sdk) : value;
  return out;
}

// The app given a hidden table (a type-1 member the sitemap does not name), so the download reaches the late branch that reads the earlier
// spec's authored options (app.tables is written).
function withHiddenTable(sdk) {
  return {
    ...sdk,
    queryRecords: async (set, opts = {}) => {
      if (set === 'appmodulecomponent' && /componenttype eq 1\b/.test(opts.filter || '')) return [{ objectid: TASK, componenttype: 1 }];
      return sdk.queryRecords(set, opts);
    },
    dataverse: { ...sdk.dataverse, get: async (url) => {
      if (url.toLowerCase().startsWith(`/entitydefinitions(${TASK}`)) return { status: 200, body: { LogicalName: 'task', IsCustomEntity: false } };
      return sdk.dataverse.get(url);
    } },
  };
}

// `onEnumerate(out)` runs as the enumeration starts (a file changed meanwhile), and may throw (an enumeration that fails); `readErrors`
// fails page reads (fakeGenpage); `failPageWrite` fails the page tree's first folder (an injected throw after a warning).
function scenarioApp(trace, out, { hidden = false, onEnumerate, readErrors } = {}) {
  const app = pagesApp([SWAP_A, SWAP_B]);
  const base = readErrors
    ? fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: 'export default () => "downloaded";\n' }, { pageId: SWAP_B, name: 'Beta' }], readErrors })
    : swapGenpage();
  const genpage = Object.create(base);
  genpage.enumerateEnv = async (...args) => {
    trace.push('genpage.enumerateEnv');
    if (onEnumerate) onEnumerate(out);
    return base.enumerateEnv(...args);
  };
  genpage.read = async (id, ...rest) => {
    trace.push(`genpage.read ${id}`);
    return base.read(id, ...rest);
  };
  return { ...app, sdk: tracedSdk(hidden ? withHiddenTable(app.sdk) : app.sdk, trace), genpage };
}

// <out> for the output folder, and a path under it written with '/' whatever the platform's separator, so a recorded trace holds on each.
const shownIn = (text, out) => String(text).split(out + path.sep).join('<out>/').split(out).join('<out>');
const sayOf = (text, out) => `say ${shownIn(text, out).slice(0, 60)}`;

// Runs `run(app, out)` with node's fs and stderr traced, and answers { outcome, trace, lines }. `outcome` is 'ok', 'refused <code>: <error>'
// or 'threw <message>', with <out> for the folder.
async function traceDownload(run, out, scenario = {}) {
  const trace = [];
  const lines = [];
  const restores = [];
  const patch = (owner, name, wrap) => {
    const real = owner[name];
    owner[name] = wrap(real);
    restores.push(() => { owner[name] = real; });
  };
  for (const name of TRACED_FS) {
    patch(fs, name, (real) => function traced(p, ...rest) {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(out, 'app-spec.json')) trace.push(`fs.${name}`);
      return real.call(this, p, ...rest);
    });
  }
  if (scenario.failPageWrite) {
    patch(fs, 'mkdirSync', (real) => function failing(p, ...rest) {
      if (typeof p === 'string' && path.basename(p) === 'new' && path.basename(path.dirname(p)).startsWith('.pages-replace')) {
        throw Object.assign(new Error('injected page write failure'), { code: 'EIO' });
      }
      return real.call(this, p, ...rest);
    });
  }
  patch(process.stderr, 'write', () => (text) => {
    lines.push(shownIn(text, out));
    trace.push(sayOf(text, out));
    return true;
  });
  const shown = (text) => shownIn(text, out);
  let outcome;
  try {
    const result = await run(scenarioApp(trace, out, scenario), out, trace);
    outcome = result.ok ? 'ok' : `refused ${result.code || ''}: ${shown(result.error)}`;
  } catch (error) {
    outcome = `threw ${shown(error.message)}`;
  } finally {
    for (const restore of restores.reverse()) restore();
  }
  return { outcome, trace, lines };
}

// Prior-data readers for readModelApp over the file at `specPath`, each recording its call in `trace` before doing the read the
// command-line host does at that point.
function readersOver(trace, readers) {
  const recorded = {};
  for (const [name, fn] of Object.entries(readers)) recorded[name] = (...args) => { trace.push(`prior.${name}`); return fn(...args); };
  return recorded;
}

const NOT_JSON = '{ "app": ';
const keyedSpec = (pages) => JSON.stringify({ app: { uniqueName: 'test_pages' }, languageCode: 1031, minimumPluginVersion: '9.0.0', pages });

// The downloads fixtures/download-before-split.json holds the record of. `spec` is the earlier app-spec.json written to <out> first.
const SCENARIOS = {
  // A warning of every kind the stand-in SDK leads to (it answers no table detail), the first from the earlier spec.
  'warnings-unstaged': { spec: NOT_JSON },
  'warnings-staged': { spec: NOT_JSON, stagePages: true },
  // The authored options are read late, once the membership branch is reached, and only then.
  'options-read-late': { spec: keyedSpec([{ key: 'alpha', pageId: SWAP_A }, { key: 'beta', pageId: SWAP_B }]), hidden: true },
  // The page keys are read after the enumeration: what the file holds then decides.
  'spec-created-during-enumeration': {
    onEnumerate: (out) => fs.writeFileSync(path.join(out, 'app-spec.json'), keyedSpec([{ key: 'same', pageId: SWAP_A }, { key: 'same', pageId: SWAP_B }])),
  },
  'malformed-spec-removed-during-enumeration': { spec: NOT_JSON, onEnumerate: (out) => fs.unlinkSync(path.join(out, 'app-spec.json')) },
  'enumeration-throws': { spec: NOT_JSON, onEnumerate: () => { throw new Error('enumeration failed'); } },
  // A warning, then a refusal; a warning, then a throw: each warning is out before the download stops.
  'warning-then-refusal': { spec: NOT_JSON, readErrors: { [SWAP_B]: new Error('page read failed') } },
  'warning-then-throw': { spec: NOT_JSON, failPageWrite: true },
};

// One scenario through runDownload in a fresh folder `out` (made by the caller, removed by it).
async function traceRunDownload(runDownload, name, out) {
  const scenario = SCENARIOS[name];
  if (scenario.spec !== undefined) fs.writeFileSync(path.join(out, 'app-spec.json'), scenario.spec);
  return traceDownload((app, o) => runDownload({ ...app, outDir: o, ...(scenario.stagePages ? { stagePages: true } : {}) }), out, scenario);
}

module.exports = { traceDownload, traceRunDownload, readersOver, sayOf, shownIn, withHiddenTable, SCENARIOS, NOT_JSON, keyedSpec, SWAP_A, SWAP_B };
