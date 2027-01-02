'use strict';
// The environment of the tests of what a service does not know yet of what a build has just made (new-metadata-lag-real-bundle.test.js, new-metadata-write-lag-real-bundle.test.js): the real SDK
// and the plugin's own HTTP client over the stateful fake, one app folder, a fault at the socket, and a clock its waits move on.
const assert = require('node:assert/strict');
const { answer } = require('./publish-once-env.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('./lifecycle-harness.js');
const { makeTempDir } = require('./temp-dirs.js');

const NOT_CACHED = (id) => answer(400, '0x80041102', `The entity with EntityId = '${id}' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075`);

// One environment and one app folder. `run(fault)`: a build whose request `fault.when` meets is answered by `fault.how`, `fault.times` times, before the fake sees it.
// `posts`: the writes of the run by path and body; `waits`: the waits the build took, which take no time here: the clock is moved on by them (and by `fault.takes`, for each answer). `fault.hold`: real milliseconds each lasts, for what is
// sent side by side to be refused within one. `fault.onWait(n)`: what happens in the environment during the nth wait.
function world(change = () => {}, kind = {}) {
  const org = createLifecycleOrg(kind);
  const forward = org.request;
  let state = null;
  org.request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d/, '');
    const body = typeof req.body === 'string' ? req.body : '';
    if (req.method !== 'GET') state.sent.push({ where, body });
    const { fault } = state;
    if (!fault || state.met >= (fault.times || 1) || !(fault.methods || ['POST']).includes(req.method) || !fault.when.test(where) || (fault.body && !fault.body.test(body))) return forward(req);
    state.met += 1;
    state.clock += fault.takes || 0;
    return fault.how(state.met, () => forward(req), req);
  };
  const harness = createLifecycleHarness(org, makeTempDir('new-lag-'), { observer: { line: (kind, text) => { if (kind === 'warn' && state) state.warned.push(text); } } });
  const spec = () => { const s = kitchenSinkSpec(); change(s); return s; };
  const w = {
    org,
    tableId: (logical) => org.metadata.tables.get(logical).MetadataId,
    rows: (set, column) => [...org.rowsOf(set).values()].map((r) => r.data[column]).sort(),
    async run(fault = null, options = {}) {
      state = { fault, met: 0, sent: [], warned: [], clock: 0 };
      const waits = [];
      // The host's waits for a new table's lag are Node's own timer and clock, looked up when they are called (scripts/host/sdk-build.js nodeWriterPorts).
      const own = { setTimeout: globalThis.setTimeout, now: Date.now };
      globalThis.setTimeout = (fn, ms, ...rest) => {
        if (!(ms >= 1000 && ms <= 10000)) return own.setTimeout(fn, ms, ...rest);
        waits.push(ms);
        state.clock += ms;
        if (state.fault && state.fault.onWait) state.fault.onWait(waits.length);
        return own.setTimeout(fn, (state.fault && state.fault.hold) || 0, ...rest);
      };
      Date.now = () => own.now() + state.clock;
      let halt;
      let out;
      try { out = await harness.build(options.spec || spec(), options); } catch (error) { halt = error; } finally { globalThis.setTimeout = own.setTimeout; Date.now = own.now; }
      const posts = (when, body) => state.sent.filter((r) => when.test(r.where) && (!body || body.test(r.body)));
      return { halt, out, waits, posts, met: state.met, said: [...state.warned, ...(out ? out.log : [])].join('\n') };
    },
  };
  return w;
}
const finished = (run) => { assert.equal(run.halt, undefined, run.halt && run.halt.message); assert.equal(run.out.result.ok, true, JSON.stringify([run.out.result, run.out.warnings])); };

// The same answer for a write that names the table by its name.
const NO_TABLE = (table) => answer(400, '0x80041102', `The entity with a name = '${table}' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 16217993 and timestamp 16217993`);

module.exports = { world, finished, NOT_CACHED, NO_TABLE };
