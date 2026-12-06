#!/usr/bin/env node
'use strict';
// The build entry's rules, answered by the entry itself (scripts/build-model-app.js), for the apply pins (record-apply-pins.js `rules`):
//
//   node scripts/tests/helpers/apply-rule-probe.js <rule-cases.json>
//
// prints one JSON object: each export's shape, then each rule's answer over its cases — the `--authorize` grammar and the language code
// over the argument lists the plugin's own tests call them with (fixtures/apply-pins/rule-cases.json, one `[name, ...args]` row each),
// and the outcome classifier, the halt display, the snapshot guard, the baseline predicate and the preflight's collision and op-diff
// reads over the cases below. A Set or a Map is written as { $set: [...] } / { $map: [...] }; a thrown error as { throws: message, code }.
// What a preflight read asks is the provision's call log, each call by method and arguments, in order.

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('fs');
const path = require('path');

const entry = require(path.resolve(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));

const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value, (k, x) => (x instanceof Set ? { $set: [...x] } : x instanceof Map ? { $map: [...x] } : x instanceof Error ? { error: x.message, code: x.code } : x)));
const thrown = (err) => ({ throws: err && err.message, code: err && err.code, type: err && err.constructor && err.constructor.name });
const settle = async (fn) => { try { return { value: plain(await fn()) }; } catch (err) { return thrown(err); } };

const SHAPED = ['authorizationKeys', 'checkCollisions', 'discoverOpDiffState', 'parseLanguageCode', 'assertSnapshotInvalidated', 'persistAppliedBaseline', 'completionFor', 'haltDisplay'];
const shapeOf = (fn) => ({ type: typeof fn, name: fn.name, length: fn.length, async: fn.constructor && fn.constructor.name === 'AsyncFunction', constructible: !!fn.prototype });

const tally = (snapshot) => ({ snapshot: () => snapshot });
const run = (over) => ({ tally: tally({}), changedOnly: false, staged: false, opts: {}, ...over });
const failedSteps = { data: { ok: 1, error: 1 } };
const COMPLETIONS = [
  ['success', run({ opts: { publish: true } }), { ok: true, payload: { ok: true, verify: { ok: true } } }],
  ['success, no verify', run({ changedOnly: true }), { ok: true, payload: { ok: true } }],
  ['locked', run({ staged: true }), { ok: false, error: Object.assign(new Error('x'), { code: 'build-locked' }) }],
  ['pages-locked', run({}), { ok: false, error: Object.assign(new Error('x'), { code: 'pages-locked' }) }],
  ['lease-invalid', run({}), { ok: false, error: Object.assign(new Error('x'), { code: 'build-lease-invalid' }) }],
  ['workspace-busy', run({}), { ok: false, error: Object.assign(new Error('x'), { code: 'workspace-busy' }) }],
  ['halted with a phase', run({}), { ok: false, error: Object.assign(new Error('x'), { phase: 'forms' }) }],
  ['halted, phase not text', run({}), { ok: false, error: Object.assign(new Error('x'), { phase: 3 }) }],
  ['unexpected', run({}), { ok: false, error: new Error('x') }],
  ['thrown non-error', run({}), { ok: false, error: 'text' }],
  ['verify-failed', run({}), { ok: false, payload: { ok: true, verify: { ok: false } } }],
  ['auth', run({}), { ok: false, payload: { ok: false, error: 'no identity' } }],
  ['auth beside errors', run({}), { ok: false, payload: { ok: false, error: 'no identity', errors: [] } }],
  ['deploy-failed', run({ tally: tally(failedSteps) }), { ok: false, payload: { ok: false, errors: ['x'] } }],
  ['halted at preflight', run({ tally: tally({ data: { ok: 1, error: 0 } }) }), { ok: false, payload: { ok: false, errors: ['x'] } }],
  ['no payload', run({}), { ok: false }],
  ['verify in payload with error', run({}), { ok: false, payload: { verify: { ok: true } }, error: new Error('x') }],
];

const noted = () => { const e = new Error('halted'); Object.defineProperty(e, 'formCaptionSharingNote', { value: 'note text', enumerable: false }); return e; };
const HALTS = [
  ['plain error', () => new Error('plain')],
  ['noted error', noted],
  ['noted cause', () => new Error('outer', { cause: noted() })],
  ['noted non-error', () => ({ message: 'm', formCaptionSharingNote: 'n' })],
  ['text', () => 'text'],
  ['nothing', () => undefined],
];

const SNAPSHOTS = [
  ['ok', () => ({ ok: true, reason: 'gone' })],
  ['not ok', () => ({ ok: false, reason: 'busy' })],
  ['not ok, no reason', () => ({ ok: false })],
  ['throws', () => { throw new Error('locked'); }],
  ['throws text', () => { throw 'raw'; }],
  ['nothing', () => undefined],
  ['ok not true', () => ({ ok: 1 })],
];

const PHASE_COUNT = require(path.resolve(PLUGIN_ROOT, 'engine', 'support', 'stages.js')).PHASES.length;
const BASELINES = [
  ['full apply', { ok: true }, { apply: true }],
  ['verify failed', { ok: true, verify: { ok: false } }, { apply: true }],
  ['verify passed', { ok: true, verify: { ok: true }, created: { pageSourceShas: { a: 'b' } } }, { apply: true }],
  ['dry run', { ok: true, dryRun: true }, { apply: true }],
  ['not apply', { ok: true }, {}],
  ['partial phases', { ok: true }, { apply: true, phases: ['data'] }],
  ['all phases', { ok: true }, { apply: true, phases: new Array(PHASE_COUNT).fill('x') }],
  ['changed-only fast', { ok: true, changedOnly: { decision: 'fast' } }, { apply: true, phases: ['ui'] }],
  ['changed-only full noop', { ok: true, noop: true, changedOnly: { decision: 'full' } }, { apply: true, phases: ['ui'] }],
  ['changed-only skip', { ok: true, changedOnly: { decision: 'skip' } }, { apply: true, phases: ['ui'] }],
  ['failed', { ok: false }, { apply: true }],
  ['no result', null, { apply: true }],
  ['writer throws', { ok: true }, { apply: true }, 'throws'],
];

// A provision that answers each read from `answers` and logs every call in order. Each member is an own function, so the log is the
// reads the rule made, not a Proxy's traps.
function provisionOf(answers) {
  const log = [];
  const as = (name) => async (...args) => { log.push([name, ...plain(args)]); const a = answers[name]; return typeof a === 'function' ? a(...args) : a; };
  return {
    log,
    provision: {
      queryRecords: as('queryRecords'), findArtifact: as('findArtifact'), fetchArtifact: as('fetchArtifact'), getArtifact: as('getArtifact'), findTables: as('findTables'),
      dataverse: { get: async (url) => { log.push(['dataverse.get', url]); return answers.table ? { status: 200, body: { LogicalName: answers.table, EntitySetName: `${answers.table}s` } } : { status: 404 }; } },
    },
  };
}
const ticket = { schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] };
const explicitForm = { entity: 'new_ticket', name: 'Ticket', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'A', fields: ['new_name'] }] }] };
const shell = { areas: [{ title: 'Main', groups: [{ title: 'G', subAreas: [{ entity: 'new_ticket' }] }] }] };
const rowsFor = (rows) => (set) => rows[set] || [];
const sol = { uniqueName: 'Desk', publisherPrefix: 'new' };
const lagging = (set) => {
  if (set !== 'systemform') return [];
  throw Object.assign(new Error("The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache"), { statusCode: 400 });
};
const DISCOVERIES = [
  ['no publisher', { app: { name: 'Desk' } }, { queryRecords: rowsFor({}) }],
  ['nothing deployed', { solution: { publisherPrefix: 'new' }, app: { name: 'Desk' } }, { queryRecords: rowsFor({}) }],
  ['solution and app, quoted names', { solution: { uniqueName: "o'neil", publisherPrefix: 'new' }, app: { name: "O'Neil Desk" } }, { queryRecords: rowsFor({ solution: [{ solutionid: 's1' }], appmodule: [{ appmoduleid: 'a1' }] }) }],
  ['rows without ids', { solution: sol, app: { name: 'Desk' } }, { queryRecords: rowsFor({ solution: [{}], appmodule: [null] }) }],
  ['navigation over a deployed app', { solution: sol, app: { name: 'Desk' }, entities: [ticket], appShell: shell },
    { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: 'a1', getArtifact: { siteMap: { areas: [{ title: 'Old', groups: [{ title: 'G', subAreas: [{ entity: 'contact' }, { url: 'https://contoso.example/x' }] }] }] } } }],
  ['navigation, app not found by name', { solution: sol, app: { name: 'Desk' }, appShell: shell }, { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: null }],
  ['navigation, empty deployed app', { solution: sol, app: { name: 'Desk' }, appShell: shell }, { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: 'a1', getArtifact: null }],
  ['appShell without areas', { solution: sol, app: { name: 'Desk' }, appShell: {} }, { queryRecords: rowsFor({ appmodule: [{ appmoduleid: 'a1' }] }), findArtifact: 'a1' }],
  ['explicit form deployed', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [explicitForm] },
    { queryRecords: rowsFor({ systemform: [{ formid: 'f1', name: 'Ticket', type: 2 }] }), getArtifact: { tabs: [] } }],
  ['explicit form, prune off', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [{ ...explicitForm, prune: false }] }, { queryRecords: rowsFor({ systemform: [{ formid: 'f1' }] }) }],
  ['auto form', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [{ entity: 'new_ticket', name: 'Ticket' }] }, { queryRecords: rowsFor({}) }],
  ['declared form', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [{ ...explicitForm, reconcile: 'declared' }] }, { queryRecords: rowsFor({ systemform: [{ formid: 'f1' }] }) }],
  ['explicit form, not deployed', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [explicitForm] }, { queryRecords: rowsFor({}) }],
  // The form lookup meets the MetadataCache answer of a table created moments ago: "no form" only when the table reads absent.
  ['localized table, lookup lags, table absent', { solution: sol, app: { name: 'Desk' }, entities: [{ ...ticket, displayName: { 1033: 'Ticket', 3082: 'Entrada' } }], forms: [explicitForm] }, { queryRecords: lagging }],
  ['table present, lookup lags', { solution: sol, app: { name: 'Desk' }, entities: [ticket], forms: [explicitForm] }, { queryRecords: lagging, table: 'new_ticket' }],
  ['a read fails', { solution: sol, app: { name: 'Desk' } }, { queryRecords: (set) => { if (set === 'appmodule') throw Object.assign(new Error('503'), { statusCode: 503 }); return []; } }],
];

async function main() {
  const cases = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const out = { shapes: Object.fromEntries(SHAPED.map((name) => [name, shapeOf(entry[name])])) };
  out.authorizationKeys = cases.filter((c) => c[0] === 'authorizationKeys').map((c) => settle(() => entry.authorizationKeys(c[1], c[2])));
  out.parseLanguageCode = [...cases.filter((c) => c[0] === 'parseLanguageCode').map((c) => c.slice(1)), [], ['0'], ['65536'], [' 1033'], [null], [1033]]
    .map((args) => settle(() => entry.parseLanguageCode(...args)));
  out.completionFor = COMPLETIONS.map(([label, r, result]) => [label, entry.completionFor(r, result)]);
  out.haltDisplay = HALTS.map(([label, make]) => { const err = make(); const shown = entry.haltDisplay(err); return [label, { same: shown === err, shown: plain(shown) }]; });
  out.assertSnapshotInvalidated = SNAPSHOTS.map(([label, answer]) => {
    const calls = [];
    const r = (() => { try { return { value: entry.assertSnapshotInvalidated({ invalidateSnapshot: (...args) => { calls.push(args); return answer(); } }, 'D:/w') }; } catch (err) { return thrown(err); } })();
    return [label, { ...r, calls }];
  });
  out.persistAppliedBaseline = BASELINES.map(([label, r, opts, mode]) => {
    const writes = [];
    const write = (...args) => { writes.push(plain(args)); if (mode === 'throws') throw new Error('disk full'); };
    const done = entry.persistAppliedBaseline(r, { spec: { app: { name: 'Desk' } }, opts: { ...opts, baselineSpec: { previous: true } }, workspaceDir: 'W', appDirAbs: 'A', baselineIdentity: { env: 'E', appId: 'I' } }, write);
    return [label, { done, writes }];
  });
  for (const name of ['checkCollisions', 'discoverOpDiffState']) {
    out[name] = [];
    for (const [label, spec, answers] of DISCOVERIES) {
      const { log, provision } = provisionOf(answers);
      out[name].push([label, { ...(await settle(() => entry[name](spec, provision))), log }]);
    }
  }
  for (const key of ['authorizationKeys', 'parseLanguageCode']) out[key] = await Promise.all(out[key]);
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main().catch((err) => { process.stderr.write(`${err && err.stack}\n`); process.exitCode = 1; });
