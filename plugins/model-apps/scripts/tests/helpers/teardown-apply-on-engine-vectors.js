'use strict';
// Decision vectors of the engine route's owner of a teardown's apply (scripts/host/teardown-apply-end.js applyOnEngine, formerly
// lib/teardown-apply-end.js), as plain data: for scripted collaborators — the teardown root's `own` and `settle`, the run, the
// --clear-workspace checks and clear, the process it writes to — every call made and line written, in order, and the result
// emitted. Node only: the owner ends the command line's process, so it is host code and no hosted realm runs it.
//
//   await applyOnEngineVectors(applyOnEngine)
const { proc, said, data } = require('../../../engine/tests/helpers/teardown-apply-end-vectors.js');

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
      if (script.ownRejects) throw new Error('the lease could not be taken');
      try {
        const value = await fn({ client: 'client', settle });
        const outcome = script.ownOutcome || (settles ? settleOutcome : { status: 'ok', cleanup: [] });
        return { failed: false, value, outcome };
      } catch (error) {
        return { failed: true, error, outcome: script.ownOutcome || { status: 'failed', cleanup: script.sameErrorCleanup ? [{ step: 'drain', error }] : script.cleanup || [] } };
      }
    },
  };
  const parts = {
    openTeardownApply: (o) => { trail.push(['openTeardownApply', Object.keys(o).sort()]); if (script.openThrows) throw new Error('the lock folder is not writable'); return root; },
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
    // Edges recorded after the first golden, from the same unchanged module.
    'the apply cannot be opened': { openThrows: true, run: async () => ({ ok: true }) },
    'own rejects': { ownRejects: true, run: async () => ({ ok: true }) },
    'own fails, its cleanup names the same error': { sameErrorCleanup: true, run: async () => { throw new Error('run failed'); } },
    'fenced, unclean, retry unreadable': { settle: unclean, run: async (d, ending) => ending.fenced(Promise.resolve(Object.defineProperty({ ok: false }, 'retry', { enumerable: true, get() { throw new Error('retry unreadable'); } })), false) },
    'fenced, unclean, result not spreadable': { settle: unclean, run: async (d, ending) => ending.fenced(Promise.resolve(new Proxy({ ok: false }, { ownKeys() { throw new Error('keys unreadable'); } })), false) },
    'run throws an unreadable value': { cleanup: [], run: async () => { throw new Proxy({}, { get() { throw new Error('trap'); }, getPrototypeOf() { throw new Error('trap'); }, has() { throw new Error('trap'); } }); } },
    'unclean end, the same reason twice': { ownOutcome: { status: 'failed', error: null, cleanup: [{ step: 'close', error: new Error('close failed') }, { step: 'close', error: new Error('close failed') }] }, run: async () => ({ ok: false, retry: 'never', errors: ['refused'] }) },
  };
  const out = [];
  for (const [name, script] of Object.entries(scripts)) out.push({ case: name, ...(await applyOnce(applyOnEngine, script)) });
  return out;
}

module.exports = { applyOnEngineVectors };
