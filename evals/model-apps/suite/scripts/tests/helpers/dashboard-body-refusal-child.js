'use strict';
// One OS process: a new declared dashboard settled over the real maker SDK (helpers/dashboard-maker-run.js) while the create body the
// SDK would send, as create-request-body.js works it out, is replaced by a value with no JSON text. The library path reads that function
// once at load, so it is replaced here BEFORE the path loads, in a process of its own.
//   node dashboard-body-refusal-child.js <vector>     vector: undefined | symbol | function | throwing-toJSON
// Writes one JSON line: the error the settle threw, whether the attempt holds a create receipt, and the requests that reached the wire.
const bodies = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');

const VECTORS = {
  undefined: () => undefined,
  symbol: () => Symbol('bad-body'),
  function: () => function badBody() {},
  'throwing-toJSON': () => ({ toJSON() { throw Object.assign(new Error('no JSON for this body'), { code: 'BODY_TOJSON' }); } }),
};
const vector = process.argv[2];
const own = bodies.expectedCreateBody;
bodies.expectedCreateBody = async (...args) => (args[1] && args[1].collection === 'systemforms' ? VECTORS[vector]() : own(...args));

const { makerRun, settle, declared } = require('./dashboard-maker-run.js');

(async () => {
  const w = await makerRun({ workspaceDir: require('./temp-dirs.js').makeTempDir('dash-body-ws-') });
  let error = null;
  try {
    await settle(w, declared([{ key: 'open', type: 'list', view: 'Open cases' }]));
  } catch (e) {
    // The halt names the code; its cause chain carries what refused (the receipt's own stop, or the hash's TypeError).
    error = [];
    for (let c = e, n = 0; c && n < 4; c = c.cause, n += 1) error.push({ name: c.name, code: c.code, message: c.message, text: String(c) });
  }
  const group = w.store.readGroup('dashboard', 'ops');
  const pending = group && group.pending;
  process.stdout.write(`${JSON.stringify({
    error,
    receipt: !!(pending && pending.dashboardCreate),
    pendingPhase: pending ? pending.phase || null : null,
    writes: w.wire.writes().map((e) => `${e.method} ${e.path}`),
  })}\n`);
})().catch((e) => { process.stderr.write(`${e && e.stack ? e.stack : e}\n`); process.exit(1); });
