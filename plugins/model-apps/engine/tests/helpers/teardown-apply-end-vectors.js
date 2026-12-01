'use strict';
// Decision vectors of how a teardown's apply ends (engine/teardown/apply-end.js, formerly lib/teardown-apply-end.js), as plain data:
// for scripted collaborators — the teardown root's `own` and `settle`, the run, the --clear-workspace checks and clear, the process
// it writes to — every call made and line written, in order, and the result emitted. keptSnapshot's words are pinned beside them.
// Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the module's own bundled copy.
//
//   await applyEndVectors(applyEnd)

const said = (e) => (e !== null && typeof e === 'object' ? e.message : String(e));
const data = (v) => (v === undefined ? '<undefined>' : JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Error ? { error: x.message } : x))));

function keptSnapshotVectors(keptSnapshot) {
  const out = [];
  const rels = {
    'no others': { reason: 'another teardown is running', left: false },
    'left, no list': { reason: 'others are running', left: true },
    'left, empty list': { reason: 'others are running', left: true, others: [], staleMs: 600000 },
    'left, two others': { reason: 'others are running', left: true, others: [{ pid: 41 }, { pid: 42 }], staleMs: 900000 },
    'not left, a list': { reason: 'kept', left: false, others: [{ pid: 7 }], staleMs: 60000 },
  };
  for (const [name, rel] of Object.entries(rels)) {
    for (const onEngine of [false, true]) {
      const r = { ok: true };
      const words = keptSnapshot(r, rel, onEngine);
      out.push({ case: name, onEngine, words, snapshotKept: r.snapshotKept });
    }
  }
  return out;
}

function proc(writes, { throwOnErr } = {}) {
  return {
    stdout: { write: (m) => { writes.push(['stdout', m]); return true; } },
    stderr: { write: (m) => { if (throwOnErr && throwOnErr(m)) throw new Error('stderr is closed'); writes.push(['stderr', m]); return true; } },
  };
}

async function workspaceClearVectors(workspaceClear) {
  const out = [];
  const results = {
    'survivors': { ok: true, survivors: [{ step: 'views', id: 'v1' }, { step: 'views', id: 'v2' }, 'forms'] },
    'not ok': { ok: false },
    'dry run': { ok: true, dryRun: true },
    'clean': { ok: true },
    'clean, snapshot kept': { ok: true, snapshotKept: 'another teardown is running' },
    'nothing': null,
  };
  const clearables = { clearable: { ok: true, target: 'W' }, refused: { ok: false, reason: 'not a workspace folder' } };
  const clears = { cleared: { ok: true }, leftover: { ok: true, leftover: true, reason: 'a file stayed' }, failed: { ok: false, reason: 'rename failed' } };
  const disposables = { disposable: null, 'pages owned': 'ownership', 'teardown receipt': 'teardown' };
  for (const apply of [false, true]) {
    for (const flag of [false, true]) {
      for (const [rname, result] of Object.entries(results)) {
        for (const workspaceCreated of [false, true]) {
          for (const [cname, clearable] of Object.entries(clearables)) {
            for (const [xname, cleared] of Object.entries(clears)) {
              for (const [dname, refuse] of Object.entries(disposables)) {
                if ((!apply || !flag) && (workspaceCreated || cname !== 'clearable' || xname !== 'cleared' || dname !== 'disposable')) continue;
                const calls = [];
                const writes = [];
                const snapStore = {
                  clearWorkspace: (target, { beforeRename, beforeRemove }) => {
                    calls.push(['clearWorkspace', target]);
                    try { beforeRename(); beforeRemove(`${target}.isolated`); } catch (e) { return { ok: false, reason: `refused: ${e.message}` }; }
                    return cleared;
                  },
                };
                const parts = {
                  snapStore,
                  checkWorkspaceClearable: (dir) => { calls.push(['checkWorkspaceClearable', dir]); return clearable; },
                  checkPageOwnershipClearable: (dir) => { calls.push(['checkPageOwnershipClearable', dir]); return refuse === 'ownership' ? { ok: false, reason: 'pages still owned' } : { ok: true }; },
                  assertTeardownClear: (dir) => { calls.push(['assertTeardownClear', dir]); if (refuse === 'teardown') throw new Error('a teardown receipt is open'); },
                  assertDashboardRecordsClear: (dir) => { calls.push(['assertDashboardRecordsClear', dir]); },
                  assertOrdinaryViewsClear: (dir) => { calls.push(['assertOrdinaryViewsClear', dir]); },
                  makeWritesBlocking: () => calls.push(['makeWritesBlocking']),
                  proc: proc(writes),
                };
                const clear = workspaceClear({ apply, flags: { 'clear-workspace': flag }, workspaceDir: 'W' }, parts);
                await clear.underLease(result, { workspaceCreated });
                clear.report();
                out.push({ apply, flag, result: rname, workspaceCreated, clearable: cname, cleared: xname, disposable: dname, calls, writes });
              }
            }
          }
        }
      }
    }
  }
  return out;
}

// One scripted engine-route apply. `script` says how each collaborator answers; the trail is every call and line, in order.
async function applyOnce(applyOnEngine, script) {
  const trail = [];
  const writes = [];
  const settleOutcome = script.settle || { status: 'ok', cleanup: [] };
  let settles = 0;
  const settle = async (arg) => {
    settles += 1;
    trail.push(['settle', arg === undefined ? '<none>' : { thrown: said(arg.thrown) }]);
    if (script.settleThrows) throw new Error('settle failed');
    return settleOutcome;
  };
  const root = {
    own: async (fn) => {
      trail.push(['own']);
      try {
        const value = await fn({ client: 'client', settle });
        const outcome = script.ownOutcome || (settles ? settleOutcome : { status: 'ok', cleanup: [] });
        return { failed: false, value, outcome };
      } catch (error) {
        return { failed: true, error, outcome: script.ownOutcome || { status: 'failed', cleanup: script.cleanup || [] } };
      }
    },
  };
  const parts = {
    openTeardownApply: (o) => { trail.push(['openTeardownApply', Object.keys(o).sort()]); return root; },
    sdkOver: (client, keep) => {
      trail.push(['sdkOver', client]);
      if (!script.noWorkspace) keep({ cleanup: (o) => { trail.push(['workspace.cleanup', o]); if (script.cleanupThrows) throw new Error('folder is locked'); } });
      return { initWorkspace: async () => { trail.push(['initWorkspace']); if (script.initThrows) throw new Error('the SDK did not start'); } };
    },
    runTeardownApp: async (spec, opts, deps, ending) => {
      trail.push(['runTeardownApp', spec, Object.keys(deps).sort()]);
      return script.run(deps, ending, trail);
    },
    clearParts: {
      snapStore: { clearWorkspace: () => ({ ok: true }) },
      checkWorkspaceClearable: () => ({ ok: true, target: 'W' }),
      checkPageOwnershipClearable: () => ({ ok: true }),
      assertTeardownClear: () => {}, assertDashboardRecordsClear: () => {}, assertOrdinaryViewsClear: () => {},
    },
    emitResult: (ok, value) => { trail.push(['emitResult', ok, data(value)]); return 'emitted'; },
    makeWritesBlocking: () => trail.push(['makeWritesBlocking']),
    proc: proc(writes, { throwOnErr: script.throwOnErr }),
  };
  let returned;
  try {
    returned = await applyOnEngine({ env: 'E', spec: 'S', opts: {}, managed: false, flags: { 'clear-workspace': !!script.clear }, workspaceDir: 'W', host: 'H' }, parts);
  } catch (error) {
    returned = { threw: said(error) };
  }
  return { trail, writes, returned: data(returned) };
}

async function applyOnEngineVectors(applyOnEngine) {
  const cut = { status: 'failed', error: new Error('the send was cut'), cleanup: [{ step: 'drain', error: new Error('a send was cut'), maybeApplied: true }] };
  const unclean = { status: 'failed', error: null, cleanup: [{ step: 'close', error: new Error('close failed') }, { step: 'revoke', error: 'revoke failed' }] };
  const scripts = {
    'returns before the lease': { run: async () => ({ ok: true, deleted: 1 }) },
    'refused before the lease, unclean end': { ownOutcome: unclean, run: async () => ({ ok: false, retry: 'never', errors: ['refused'] }) },
    'fenced, clean': { run: async (d, ending) => ending.fenced(Promise.resolve({ ok: true, deleted: 2 }), false) },
    'fenced, cut send, tombstoned': { settle: cut, run: async (d, ending) => ending.fenced(Promise.resolve({ ok: true, errors: ['kept'] }), true) },
    'fenced, unclean, retry never': { settle: unclean, run: async (d, ending) => ending.fenced(Promise.resolve({ ok: false, retry: 'never' }), false) },
    'fenced, result not an object': { settle: unclean, run: async (d, ending) => ending.fenced(Promise.resolve('done'), false) },
    'fenced, run threw': { cleanup: [{ step: 'drain', error: new Error('drain failed') }], run: async (d, ending) => ending.fenced(Promise.reject(new Error('delete failed')), true) },
    'fenced, run threw, settle throws': { settleThrows: true, run: async (d, ending) => ending.fenced(Promise.reject(new Error('delete failed')), true) },
    'leased, warning held then said': {
      run: async (d, ending, trail) => {
        const warn = ending.warned((m) => trail.push(['warn', m]));
        warn('took over a stale lock');
        trail.push(['before work']);
        const r = await ending.leased(async () => { trail.push(['work']); return { ok: true }; })();
        warn('said at once');
        return r;
      },
    },
    'leased, work throws': { cleanup: [], run: async (d, ending) => ending.leased(async () => { throw new Error('tombstone not written'); })() },
    'leased, work throws nothing': { cleanup: [], run: async (d, ending) => ending.leased(async () => { throw undefined; })() },
    'leased, then fenced inside': { settle: unclean, run: async (d, ending) => ending.leased(async () => ending.fenced(Promise.resolve({ ok: true }), true))() },
    'leased, clear under the lease': {
      clear: true,
      run: async (d, ending) => ending.leased(async () => { const r = { ok: true }; await d.underLease(r, { workspaceCreated: false }); return r; })(),
    },
    'clear outcome cannot be written': {
      clear: true,
      throwOnErr: (m) => m.includes('cleared workspace'),
      run: async (d, ending) => ending.leased(async () => { const r = { ok: true }; await d.underLease(r, { workspaceCreated: false }); return r; })(),
    },
    'sdk does not start': { initThrows: true, run: async () => ({ ok: true }) },
    'sdk does not start, no folder': { initThrows: true, noWorkspace: true, run: async () => ({ ok: true }) },
    'folder cannot be removed': { cleanupThrows: true, run: async () => ({ ok: true, deleted: 3 }) },
    'own fails with an unclean end': { cleanup: [{ step: 'drain', error: new Error('drain failed') }, { step: 'close', error: 'close failed' }], run: async () => { throw new Error('run failed'); } },
  };
  const out = [];
  for (const [name, script] of Object.entries(scripts)) out.push({ case: name, ...(await applyOnce(applyOnEngine, script)) });
  return out;
}

async function applyEndVectors(applyEnd) {
  return {
    keptSnapshot: keptSnapshotVectors(applyEnd.keptSnapshot),
    workspaceClear: await workspaceClearVectors(applyEnd.workspaceClear),
    applyOnEngine: await applyOnEngineVectors(applyEnd.applyOnEngine),
  };
}

module.exports = { applyEndVectors };
