'use strict';
// Decision vectors of how a teardown's apply ends (engine/teardown/apply-end.js, formerly lib/teardown-apply-end.js), as plain data:
// keptSnapshot's words, and for scripted collaborators of the --clear-workspace step — its checks and clear, the process it writes
// to — every call made and line written, in order. The engine route's owner, which emits the command line's result, is the host's
// (scripts/host/teardown-apply-end.js): its scripts are scripts/tests/helpers/teardown-apply-on-engine-vectors.js, over `proc` and
// `data` from here. Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the module's own bundled copy.
//
//   await applyEndVectors(applyEnd)

// Both read a value a scripted collaborator may have made unreadable on purpose (a Proxy whose traps throw): the record says so
// rather than ending the vectors.
const said = (e) => { try { return e !== null && typeof e === 'object' ? e.message : String(e); } catch { return '<unreadable>'; } };
const data = (v) => { try { return v === undefined ? '<undefined>' : JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Error ? { error: x.message } : x))); } catch { return '<unreadable>'; } };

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

// One --clear-workspace step over scripted collaborators: `refuse` names the check that refuses ('ownership', 'teardown',
// 'dashboards', 'views'), or is null.
async function clearOnce(workspaceClear, { apply, flag, result, workspaceCreated, clearable, cleared, refuse }) {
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
    assertDashboardRecordsClear: (dir) => { calls.push(['assertDashboardRecordsClear', dir]); if (refuse === 'dashboards') throw new Error('a dashboard record is open'); },
    assertOrdinaryViewsClear: (dir) => { calls.push(['assertOrdinaryViewsClear', dir]); if (refuse === 'views') throw new Error('an ordinary view record is open'); },
    makeWritesBlocking: () => calls.push(['makeWritesBlocking']),
    proc: proc(writes),
  };
  const clear = workspaceClear({ apply, flags: { 'clear-workspace': flag }, workspaceDir: 'W' }, parts);
  await clear.underLease(result, { workspaceCreated });
  clear.report();
  return { calls, writes };
}

// Edges recorded after the first golden, from the same unchanged module: the dashboard-record and ordinary-view checks refusing.
async function workspaceClearEdges(workspaceClear) {
  const out = [];
  for (const refuse of ['dashboards', 'views']) {
    for (const workspaceCreated of [false, true]) {
      const { calls, writes } = await clearOnce(workspaceClear, { apply: true, flag: true, result: { ok: true }, workspaceCreated, clearable: { ok: true, target: 'W' }, cleared: { ok: true }, refuse });
      out.push({ refuse, workspaceCreated, calls, writes });
    }
  }
  return out;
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
                const { calls, writes } = await clearOnce(workspaceClear, { apply, flag, result, workspaceCreated, clearable, cleared, refuse });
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

async function applyEndVectors(applyEnd) {
  return {
    keptSnapshot: keptSnapshotVectors(applyEnd.keptSnapshot),
    workspaceClear: await workspaceClearVectors(applyEnd.workspaceClear),
    workspaceClearEdges: await workspaceClearEdges(applyEnd.workspaceClear),
  };
}

module.exports = { applyEndVectors, proc, said, data };
