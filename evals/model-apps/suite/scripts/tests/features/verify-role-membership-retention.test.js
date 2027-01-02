'use strict'; // @test area=features layer=root kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The read of one role (engine/features/app/app-roles.js roleMembership, a standalone verify of a spec with one persona) holds no page
// it has read and no id it has read while it asks for the next page: what it keeps is whether the role was among them. The whole-list
// read, which keeps every id, is measured the same way beside it, so the measure is shown to see ids that are kept.
//
// Each page is fresh objects built when it is asked for, its ids its own. During every later request the heap is collected in a later
// turn (a WeakRef keeps its target alive to the end of the job that made it) and each earlier page's body, list and rows are asked
// whether they are still alive; the heap used after that collection, at the second page's request and at the last's, is the growth of
// what the read holds across the pages between them.

const test = require('node:test');
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');
const { createVerifyReader } = require('../../../../../../plugins/model-apps/engine/verify/verify-reader.js');
const { READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const { roleMembership } = require('../../../../../../plugins/model-apps/engine/features/app/app-roles.js');

// A collector this process may call: the flag is set now, and a NEW context gets the `gc` function the flag installs.
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');

const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP_ID = '22222222-2222-4222-8222-222222222222';
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
const PAGES = 12;
const ROWS = 5000;
const MIB = 1024 * 1024;
// The role, on the last page, so every page is read; every other id names its page and row.
const ROLE = '0000000a-0000-4000-8000-0000000000aa';
const idOf = (n, i) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`;

// An SDK stand-in whose association pages are watched. `held` lists every earlier page found alive during a later request; `heap` the
// heap used after the collection made during the requests for page 2 and for the last page.
function watchedSdk() {
  const watched = [];
  const held = [];
  const heap = {};
  const answer = (n) => {
    const value = Array.from({ length: ROWS }, (_, i) => ({ roleid: idOf(n, i) }));
    if (n === PAGES) value.push({ roleid: ROLE.toUpperCase() });
    const body = { value, ...(n < PAGES ? { '@odata.nextLink': `${API}${ASSOCIATION}&$skiptoken=${n + 1}` } : {}) };
    watched.push({ n, refs: [new WeakRef(body), new WeakRef(value), new WeakRef(value[0]), new WeakRef(value[ROWS - 1])] });
    return { status: 200, headers: {}, body };
  };
  const during = async (n) => {
    await new Promise((resolve) => setImmediate(resolve));
    collect();
    for (const w of watched) if (w.n < n && w.refs.some((r) => r.deref() !== undefined)) held.push(`page ${w.n} during the request for page ${n}`);
    if (n === 2 || n === PAGES) heap[n] = process.memoryUsage().heapUsed;
  };
  const sdk = {
    queryRecords: async () => [{ appmoduleid: APP_ID }],
    dataverse: {
      apiUrl: (p) => `${API}${p}`,
      get: async (p) => { assert.equal(p, ASSOCIATION); return answer(1); },
      getAbsolute: async (url) => {
        const n = Number(/skiptoken=(\d+)$/.exec(url)[1]);
        await during(n);
        return answer(n);
      },
    },
  };
  return { sdk, held, heap };
}

const host = Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, () => async () => []]));
const readerOver = (sdk) => createVerifyReader(sdk, 'contoso_kitchen', { isolatedReader: async () => { throw new Error('no isolated reader here'); } }, host);

test('the read of one role holds no earlier page, row or id while it asks for the next; the whole list holds every id', async (t) => {
  const one = watchedSdk();
  const answer = await roleMembership.of(roleMembership.admit(readerOver(one.sdk)))(ROLE);
  assert.deepEqual(answer, { ok: true, roleIds: [ROLE] }, 'the role on the last page is found, and it is all the answer holds');
  assert.deepEqual(one.held, [], 'no earlier page is alive during a later request');
  const oneGrowth = (one.heap[PAGES] - one.heap[2]) / MIB;

  const all = watchedSdk();
  const whole = await readerOver(all.sdk).appRoleIds();
  assert.equal(whole.roleIds.length, PAGES * ROWS + 1);
  assert.deepEqual(all.held, [], 'the whole list keeps ids, not pages');
  const allGrowth = (all.heap[PAGES] - all.heap[2]) / MIB;

  t.diagnostic(`heap growth from page 2 to page ${PAGES} (${ROWS} ids a page): one role ${oneGrowth.toFixed(2)} MiB, the whole list ${allGrowth.toFixed(2)} MiB`);
  // The whole list holds (PAGES - 2) * ROWS more ids at the last request than at the second, about 3 MiB; the read of one role holds
  // none of them. 1 MiB is far above the noise of a collected heap and far below what even a fifth of the ids would cost.
  assert.ok(allGrowth > 2, `the measure sees ids that are kept: the whole list grew ${allGrowth.toFixed(2)} MiB`);
  assert.ok(oneGrowth < 1, `the read of one role keeps no id: it grew ${oneGrowth.toFixed(2)} MiB`);
});

// The same measure through the standalone verify (engine/verify/verify-run.js verifyDeployment) of a spec with one persona: the reader
// it makes reads one role and keeps none of the ids; handed a copy of that reader, the same verify reads the whole list and keeps them.
// This is what tells the two reads apart: they send the same requests and give the same findings.
test('a standalone verify of one persona keeps no id of the role list; the same verify through a copy of its reader keeps every id', async (t) => {
  const { verifyDeployment } = require('../../../../../../plugins/model-apps/engine/verify/verify-run.js');
  const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
  const spec = { schemaVersion: 2, solution: { uniqueName: 'ContosoKitchen', publisherPrefix: 'contoso' }, app: { name: 'Kitchen' }, entities: [], views: [], charts: [], forms: [], appShell: { areas: [] }, personas: [{ persona: 'Kitchen Planner', jobs: [] }] };
  const growth = async (copy) => {
    const watched = watchedSdk();
    const { sdk } = watched;
    const own = sdk.dataverse.get;
    sdk.dataverse.get = async (p) => (p === ASSOCIATION ? own(p) : { status: p.startsWith('/EntityDefinitions') ? 404 : 200, headers: {}, body: { value: [] } });
    sdk.queryRecords = async (set) => {
      if (set === 'appmodule') return [{ appmoduleid: APP_ID, appmoduleidunique: '55555555-5555-4555-8555-555555555555' }];
      if (set === 'businessunit') return [{ businessunitid: '00000000-0000-0000-0000-000000000001' }];
      return set === 'role' ? [{ roleid: ROLE, description: SDK_ROLE_MARKER, ismanaged: false }] : [];
    };
    const environment = {
      checkWorkspace() {}, workspaceRefusal: (e) => e, clientAuth: () => ({}), openClient: () => ({}),
      openSession: async () => ({ sdk, dispose() {} }), openPageBackend: () => ({ dispose: async () => ({}) }),
      environmentOrigin: (env) => env, readBaseline: () => null, readVerifyManifest: () => undefined, specFolder: () => SORTED_TESTS_DIR,
      isolatedReader: () => async () => { throw new Error('no isolated reader here'); }, readerHost: () => host,
      verifySpec: (s, reader, options) => verifySpec(s, copy ? { ...reader } : reader, options),
    };
    const { report } = await verifyDeployment({ env: 'https://contoso.crm.dynamics.com', spec, specPath: __filename, workspaceDir: SORTED_TESTS_DIR }, { warn: () => {} }, environment);
    assert.deepEqual(report.checks.filter((c) => c.kind === 'app-role').map((c) => c.present), [true], 'the role on the last page is found');
    assert.deepEqual(watched.held, [], 'no earlier page is alive during a later request');
    return (watched.heap[PAGES] - watched.heap[2]) / MIB;
  };
  const one = await growth(false);
  const all = await growth(true);
  t.diagnostic(`heap growth from page 2 to page ${PAGES}: the verify's own reader ${one.toFixed(2)} MiB, a copy of it ${all.toFixed(2)} MiB`);
  assert.ok(all > 2, `the measure sees ids that are kept: through a copy the verify grew ${all.toFixed(2)} MiB`);
  assert.ok(one < 1, `the verify's own reader keeps no id: it grew ${one.toFixed(2)} MiB`);
});
