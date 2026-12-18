'use strict';
// The build host's decision tables, played as plain scenarios and written down as one JSON trace, so the same trace can be compared
// against a golden recorded from the code before it moved, on Node and in the hosted realm (helpers/hosted-realm.js) alike:
//   - which host an invocation runs on (buildHostOf: apply → engine, plan or preview → plan, a named look-alike refused);
//   - what the engine is told (engineInput) and how its bootstrap reads are shared (engineBootstrap, onceEach);
//   - the ORDER in which a run is ended (settleNet): the root's end, the journal's close, the outer settle, and where a failure met
//     while ending is kept (on the work's error, as `settleFailure`, or as one reported line when the error cannot carry it).
// It requires nothing: the caller hands in the four functions, so the realm's bundled copies are the ones played there. Every value
// is made here, in the caller's realm, and only a string leaves.

/**
 * @param {{ buildHostOf: Function, engineInput: Function, engineBootstrap: Function, settleNet: (built: object, ports: { report: (line: string) => void }) => object }} api
 * @returns {Promise<string>} the trace, as JSON
 */
async function traceWith(api) {
  return JSON.stringify({
    hostOf: hostTable(api.buildHostOf),
    engineInput: inputTable(api.engineInput),
    bootstrap: await bootstrapTrace(api.engineBootstrap),
    settle: await settleTable(api.settleNet),
  }, null, 2);
}

// ---- values as the trace shows them --------------------------------------------------------------------------------------------
// An object the scenario named (a result, an error) is shown by its name, so the trace says whether a value handed back is that
// very object or a fresh copy; an error also shows what was kept on it.
const KEPT = ['settleFailure', 'disposeFailure', 'settlementFailure'];
function shower(names) {
  const show = (v, depth = 0) => {
    if (v === undefined) return '<undefined>';
    if (v === null || typeof v !== 'object') return typeof v === 'function' ? '<function>' : v;
    if (depth > 6) return '<deep>';
    const named = names.get(v);
    if (v instanceof Error) {
      const out = { error: named || v.name, message: v.message };
      if (v.code !== undefined) out.code = v.code;
      if (Object.prototype.hasOwnProperty.call(v, 'cause')) out.cause = show(v.cause, depth + 1);
      if (Array.isArray(v.errors)) out.errors = v.errors.map((e) => show(e, depth + 1));
      for (const key of KEPT) if (Object.prototype.hasOwnProperty.call(v, key)) out[key] = show(v[key], depth + 1);
      return out;
    }
    if (named) return `@${named}`;
    if (Array.isArray(v)) return v.map((e) => show(e, depth + 1));
    const out = {};
    for (const key of Object.keys(v).sort()) out[key] = show(v[key], depth + 1);
    if (Object.isFrozen(v)) out['<frozen>'] = true;
    return out;
  };
  return show;
}
const refusal = (e) => ({ refused: e && e.message, code: e && e.code });

// ---- buildHostOf -----------------------------------------------------------------------------------------------------------------
function hostTable(buildHostOf) {
  const OPTS = [['none', undefined], ['empty', {}], ['apply', { apply: true }], ['apply+preview', { apply: true, previewPush: true }],
    ['no apply', { apply: false }], ['preview', { previewPush: true }], ['apply as text', { apply: 'true' }], ['apply+preview as text', { apply: true, previewPush: 'true' }]];
  const ENGINE = Object.freeze({ host: 'engine' });
  const PLAN = Object.freeze({ host: 'plan' });
  const HOSTS = [['unnamed', null], ['the engine host', ENGINE], ['a look-alike', Object.freeze({ host: 'engine' })], ['the plan host', PLAN], ['null', 'null'], ['undefined', 'undefined']];
  const rows = [];
  for (const [optsName, opts] of OPTS) {
    for (const [hostName, host] of HOSTS) {
      const input = opts === undefined ? {} : { opts };
      if (host !== null) input.host = host === 'null' ? null : host === 'undefined' ? undefined : host;
      const asked = [];
      let answer;
      try {
        const chosen = buildHostOf(input, { engine: () => { asked.push('engine'); return ENGINE; }, plan: () => { asked.push('plan'); return PLAN; } });
        answer = chosen === ENGINE ? 'engine' : chosen === PLAN ? 'plan' : 'another';
      } catch (e) {
        answer = refusal(e);
      }
      rows.push({ opts: optsName, host: hostName, answer, asked });
    }
  }
  return rows;
}

// ---- engineInput ------------------------------------------------------------------------------------------------------------------
function inputTable(engineInput) {
  const reads = (log) => ({ whoAmI: () => { log.push('whoAmI'); return 'me'; }, languages: () => { log.push('languages'); return [1033]; } });
  const gates = (workflow, managed) => ({ workflow: () => workflow, managed: () => managed });
  const bindings = { environmentVariables: new Map([['a_var', { value: 'x', extra: 1 }]]), connectionReferences: new Map([['a_ref', { connectionId: 'c1', other: 2 }]]) };
  const CASES = [
    ['a plain apply', {}, { apply: true }, gates(false, false)],
    ['a plan', {}, {}, gates(false, false)],
    ['verify asked', {}, { apply: true, verify: true }, gates(true, true)],
    ['a tsx page with code, phases default', { pages: [{ name: 'p', source: { kind: 'tsx', codeFile: 'p.tsx' } }] }, { apply: true }, gates(false, 'yes')],
    ['a tsx page with code, pages phase skipped', { pages: [{ name: 'p', codeFile: 'p.tsx' }] }, { apply: true, phases: ['tables'] }, gates(false, false)],
    ['a tsx page with code, no apply', { pages: [{ name: 'p', codeFile: 'p.tsx' }] }, { previewPush: true }, gates(false, false)],
    ['an intent page', { pages: [{ name: 'p', source: { kind: 'intent' } }] }, { apply: true }, gates(false, false)],
    ['a blank code file', { pages: [{ name: 'p', codeFile: '   ' }] }, { apply: true }, gates(false, false)],
    ['command states', { commandStates: [{}] }, { apply: true }, gates(false, false)],
    ['a solution version', { solution: { version: '1.0.0.0' } }, { apply: true }, gates(false, false)],
    ['tokens and bindings', {}, { apply: true, configurationApprovals: new Set(['a']), configurationRetirements: new Set(['b', 'c']), configurationBindings: bindings }, gates(false, false)],
    ['bindings not read into maps', {}, { apply: true, configurationBindings: { environmentVariables: {}, connectionReferences: new Map() } }, gates(false, false)],
  ];
  return CASES.map(([name, spec, opts, gate]) => {
    const log = [];
    const names = new Map([[spec, 'spec']]);
    try {
      const made = engineInput({ env: 'https://contoso.crm.dynamics.com', spec, workspaceDir: 'ws', authoringLanguageCode: 1033, throttle: 2, opts, seal: 'seal', gates: gate, bootstrap: reads(log) });
      const shown = shower(names)(made);
      const boot = made.bootstrap;
      return { name, input: shown, bootstrapOnce: boot && typeof boot.whoAmI === 'function' && boot.whoAmI === boot.whoAmI, reads: log };
    } catch (e) {
      return { name, answer: refusal(e) };
    }
  });
}

// ---- engineBootstrap and onceEach ---------------------------------------------------------------------------------------------------
async function bootstrapTrace(engineBootstrap) {
  const log = [];
  const settle = async (label, run) => {
    try {
      log.push([label, 'resolved', await run()]);
    } catch (e) {
      log.push([label, 'rejected', refusal(e)]);
    }
  };
  let sent = 0;
  let langs = 0;
  const boot = engineBootstrap((...args) => { sent += 1; log.push(['request', args]); return Promise.resolve({ answer: sent, args }); },
    () => { langs += 1; log.push(['languages read', langs]); return langs === 1 ? Promise.reject(Object.assign(new Error('no languages'), { code: 'L' })) : [1033]; });
  log.push(['shape', Object.keys(boot).sort(), Object.keys(boot.bootstrap).sort(), Object.isFrozen(boot), Object.isFrozen(boot.bootstrap)]);
  await settle('whoAmI before a request', () => boot.bootstrap.whoAmI());
  await settle('first request', () => boot.request('WhoAmI', { h: 1 }));
  await settle('second request', () => boot.request('Other'));
  await settle('whoAmI after', () => boot.bootstrap.whoAmI());
  await settle('languages 1', () => boot.bootstrap.provisionedLanguages());
  await settle('languages 2', () => boot.bootstrap.provisionedLanguages());
  log.push(['counts', sent, langs]);
  return log;
}

// ---- settleNet --------------------------------------------------------------------------------------------------------------------
// A stub of what the root hands the command (`built`): its end (`settle`) and its outer settle (`settleOuter`), each answering as the
// scenario says, and a journal that records what it is told. Every call is logged in order.
function scenario(name, how) {
  const log = [];
  const lines = [];
  const names = new Map();
  const named = (label, value) => { names.set(value, label); return value; };
  const show = shower(names);
  const built = {
    settle: async (outcome, before) => {
      log.push(['root end', show(outcome), show(before)]);
      if (how.settle === undefined) return Object.freeze({ status: 'ok', cleanup: Object.freeze([]) });
      return how.settle(outcome);
    },
    settleOuter: async (outcome) => {
      log.push(['outer settle', show(outcome)]);
      if (how.settleOuter) return how.settleOuter(outcome);
      return outcome.thrown ? undefined : outcome.r;
    },
  };
  const journal = {
    path: 'run.journal', statusPath: 'run.status',
    record: (e) => log.push(['journal record', show(e)]),
    close: (e) => { log.push(['journal close', show(e)]); if (how.closeThrows) throw how.closeThrows; },
  };
  const step = async (label, run) => {
    try {
      log.push([label, 'resolved', show(await run())]);
    } catch (e) {
      log.push([label, 'rejected', show(e)]);
    }
  };
  return { name, log, lines, named, built, journal, step, report: (line) => { lines.push(line); } };
}

const SETTLE = [
  ['ok without a journal', (s, net, v) => s.step('ok', () => net.ok(v.r1))],
  ['ok whose outer settle throws, then the net thrown', { settleOuter: (_, v) => { throw v.e2; } }, async (s, net, v) => {
    await s.step('ok', () => net.ok(v.r1));
    await s.step('thrown', () => net.thrown(v.e2));
  }],
  ['thrown, the outer settle clean', (s, net, v) => s.step('thrown', () => net.thrown(v.e1))],
  ['thrown, the outer settle throws', { settleOuter: (_, v) => { throw v.e2; } }, (s, net, v) => s.step('thrown', () => net.thrown(v.e1))],
  ['thrown a frozen error, the outer settle throws', { settleOuter: (_, v) => { throw v.e2; } }, (s, net, v) => s.step('thrown', () => net.thrown(v.frozen))],
  ['thrown a string, the outer settle throws', { settleOuter: (_, v) => { throw v.e2; } }, (s, net) => s.step('thrown', () => net.thrown('boom'))],
  ['thrown an error that already carries one, the outer settle throws', { settleOuter: (_, v) => { throw v.e2; } }, (s, net, v) => s.step('thrown', () => net.thrown(v.carrying))],
  ['thrown its own outer failure', { settleOuter: (_, v) => { throw v.e1; } }, (s, net, v) => s.step('thrown', () => net.thrown(v.e1))],
  ['thrown twice', async (s, net, v) => { await s.step('thrown 1', () => net.thrown(v.e1)); await s.step('thrown 2', () => net.thrown(v.e1)); }],
  ['closing, the build closes, ok, a clean end', async (s, net, v) => {
    const held = net.closing(s.journal);
    s.log.push(['held', Object.keys(held).sort(), held.path, held.statusPath, Object.isFrozen(held)]);
    held.record({ step: 1 });
    held.close({ status: 'ok', n: 1 });
    held.close({ status: 'ok', n: 2 });
    await s.step('ok', () => net.ok(v.r1));
  }],
  ['closing, ok, the end failed on another error', { settle: (_, v) => Object.freeze({ status: 'failed', error: v.e2, cleanup: Object.freeze([]) }) }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'ok' });
    await s.step('ok', () => net.ok(v.r1));
  }],
  ['closing, a refusal, the end failed', { settle: (_, v) => Object.freeze({ status: 'failed', error: v.e2, cleanup: Object.freeze([]) }) }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('ok', () => net.ok(v.refused));
  }],
  ['closing, the build halted, the end failed', { settle: (_, v) => Object.freeze({ status: 'failed', error: v.e2, cleanup: Object.freeze([{ error: v.e3 }]) }) }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'halt', phase: 'pages', code: 'P' });
    await s.step('ok', () => net.ok(v.refused));
  }],
  ['closing, ok, the end rejected', { settle: (_, v) => Promise.reject(v.e2) }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'ok' });
    await s.step('ok', () => net.ok(v.r1));
  }],
  ['closing, ok with no result, the end failed', { settle: (_, v) => ({ status: 'failed', error: v.e2 }) }, async (s, net) => {
    net.closing(s.journal);
    await s.step('ok', () => net.ok(undefined));
  }],
  ['closing, thrown, the end failed on its own error with two failed steps', { settle: (o, v) => ({ status: 'failed', error: o.thrown.error, cleanup: [{ error: v.e3 }, { error: v.e4 }, { error: v.e3 }] }) }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(v.e1));
  }],
  ['closing, thrown, the end failed on its own error alone', { settle: (o) => ({ status: 'failed', error: o.thrown.error, cleanup: [] }) }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(v.e1));
  }],
  ['closing, thrown, the end failed on its own error with an empty step', { settle: (o) => ({ status: 'failed', error: o.thrown.error, cleanup: [{ error: null }] }) }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(v.e1));
  }],
  ['closing, thrown undefined, the end wraps it', { settle: (o) => ({ status: 'failed', error: Object.assign(new Error('wrapped'), { cause: o.thrown.error }), cleanup: [] }) }, async (s, net) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(undefined));
  }],
  ['closing, thrown an empty string with a phase-less code', { settle: (o, v) => ({ status: 'failed', error: v.e2, cleanup: [] }) }, async (s, net) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(''));
  }],
  ['closing, the build halted, thrown with a phase', { settle: (o, v) => ({ status: 'failed', error: v.e2, cleanup: [] }) }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'halt', phase: 'tables', code: 'T' });
    await s.step('thrown', () => net.thrown(v.phased));
  }],
  ['two completions, a clean end', async (s, net, v) => {
    net.closing(s.journal).close({ status: 'ok' });
    await s.step('complete', () => net.complete({ r: v.r1, thrown: null }, v.before));
    await s.step('ok', () => net.ok(v.r2));
  }],
  ['two completions, a failed end', { settle: (_, v) => ({ status: 'failed', error: v.e2, cleanup: [] }) }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'ok' });
    await s.step('complete', () => net.complete({ r: v.r1, thrown: null }, v.before));
    await s.step('ok', () => net.ok(v.r2));
  }],
  ['a thrown completion, then the net thrown with the same error', { settle: (_, v) => ({ status: 'failed', error: v.e2, cleanup: [] }) }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('complete', () => net.complete({ r: null, thrown: { error: v.e1 } }, v.before));
    await s.step('thrown', () => net.thrown(v.e1));
  }],
  ['the journal cannot close, ok', { closeThrows: 'e5' }, async (s, net, v) => {
    net.closing(s.journal).close({ status: 'ok' });
    await s.step('ok', () => net.ok(v.r1));
  }],
  ['the journal cannot close, thrown', { closeThrows: 'e5' }, async (s, net, v) => {
    net.closing(s.journal);
    await s.step('thrown', () => net.thrown(v.e1));
  }],
  ['closing without a journal', async (s, net, v) => {
    const held = net.closing(null);
    s.log.push(['held', held === null ? 'null' : held === undefined ? '<undefined>' : typeof held]);
    await s.step('ok', () => net.ok(v.r1));
  }],
];

async function settleTable(settleNet) {
  const out = [];
  for (const row of SETTLE) {
    const [name, how, play] = row.length === 2 ? [row[0], {}, row[1]] : row;
    const v = {
      r1: { ok: true, id: 1 }, r2: { ok: true, id: 2, decided: 'changed-only' },
      refused: { ok: false, code: 'REFUSED', detail: 'kept' }, before: { before: true },
      e1: Object.assign(new Error('the work failed'), { code: 'W' }), e2: new Error('the end failed'),
      e3: new Error('a step failed'), e4: new Error('another step failed'),
      e5: new Error('the journal could not close'),
      frozen: Object.freeze(new Error('a frozen failure')),
      carrying: Object.defineProperty(new Error('already carries one'), 'settleFailure', { value: 'earlier', enumerable: false }),
      phased: Object.assign(new Error('a phased failure'), { code: 'PH', phase: 'views' }),
    };
    const bound = {
      settle: how.settle && ((o) => how.settle(o, v)),
      settleOuter: how.settleOuter && ((o) => how.settleOuter(o, v)),
      closeThrows: how.closeThrows && v[how.closeThrows],
    };
    const t = scenario(name, bound);
    // The named values belong to the scenario that plays; carry the names over.
    for (const key of Object.keys(v)) t.named(key, v[key]);
    const net = settleNet(t.built, { report: t.report });
    await play(t, net, v);
    out.push({ name, log: t.log, reported: t.lines });
  }
  return out;
}

module.exports = { traceWith };
