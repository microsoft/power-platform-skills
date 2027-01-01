'use strict'; // @test area=gates layer=root kind=guard
// The read-only facade (engine/transport/read-only-session.js READ_MODEL_APP_SURFACE) against what readModelApp (app.read) does with
// the SDK it is handed, over the reads the read-closure driver stands on: every download-trace scenario through runDownload, a cold read
// whose page makes the lexer guess, and a read that binds an action and captures the theme.
//   - Every member readModelApp touches is on the surface: a member it reached that the facade lacks would be `undefined` in its hands.
//   - Each read gives the same outcome and the same trace through the facade as over the SDK itself.

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { traceRunDownload, SCENARIOS, SWAP_A, SWAP_B } = require('../helpers/download-trace.js');
const { pagesApp } = require('../helpers/page-swap.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { readModelApp, priorSpecReaders, loadPageParser, nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { runDownload } = require('../helpers/handed-sdk-download.js');
const { READ_MODEL_APP_SURFACE, readOnlyFacade } = require('../../../../../../plugins/model-apps/engine/transport/read-only-session.js');

const makeError = (code, message) => Object.assign(new Error(message), { code });
const AMBIGUOUS = `const count = {valueOf(){return 12;}}/2; const half = count / 2;\nexport default () => { navigateTo({pageType:"generative", pageId:"${SWAP_B}"}); return half; };\n`;

// The stand-in SDKs implement what their reads need; the facade binds every listed member when it is made, so each one missing is given
// as a call that fails. Both sides of a comparison run over the completed stand-in.
function completed(sdk) {
  const out = { ...sdk, dataverse: { ...sdk.dataverse } };
  const absent = (name) => async () => { throw new Error(`the stand-in SDK has no ${name}`); };
  for (const name of READ_MODEL_APP_SURFACE.members) if (typeof out[name] !== 'function') out[name] = absent(name);
  for (const name of READ_MODEL_APP_SURFACE.dataverse) if (typeof out.dataverse[name] !== 'function') out.dataverse[name] = name === 'apiUrl' ? (p) => `https://contoso.crm.dynamics.com/api/data/v9.0${p}` : absent(`dataverse.${name}`);
  return out;
}

// Every name read of the SDK and of its `dataverse`, as readModelApp reads them. Members are bound to the stand-in, so a stand-in's own
// use of `this` is not taken for a read of readModelApp's.
function recording(sdk, seen) {
  const note = (prefix, target) => new Proxy(target, {
    get(t, key) {
      const value = Reflect.get(t, key, t);
      if (typeof key !== 'string') return value;
      seen.add(prefix + key);
      if (prefix === '' && key === 'dataverse' && value && typeof value === 'object') return note('dataverse.', value);
      return typeof value === 'function' ? value.bind(t) : value;
    },
  });
  return note('', sdk);
}

const coldRead = (wrap) => {
  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const genpage = fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: AMBIGUOUS }, { pageId: SWAP_B, name: 'Beta' }] });
  return readModelApp(wrap(sdk), { genpage, outDir: 'HELD-OUT-FOLDER', appId, appUnique }, { prior: priorSpecReaders('{ "app": '), parser: loadPageParser, services: nodeReadServices() });
};
const themedRead = (wrap) => {
  const bound = pagesApp([SWAP_A]);
  const genpage = fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', actionBindings: [{ name: 'WhoAmI' }] }] });
  return readModelApp(wrap(bound.sdk), { genpage, outDir: 'HELD-OUT-FOLDER', appId: bound.appId, appUnique: bound.appUnique, captureTheme: true, allowLossy: true }, { services: nodeReadServices() });
};
const viaFacade = (sdk) => readOnlyFacade(completed(sdk), { makeError }).facade;

test('readModelApp touches no member of its SDK that the read-only facade does not offer', { timeout: 120000 }, async () => {
  const seen = new Set();
  const wrap = (sdk) => recording(sdk, seen);
  for (const name of Object.keys(SCENARIOS)) await traceRunDownload((o) => runDownload({ ...o, sdk: wrap(o.sdk) }), name, makeTempDir('read-surface-'));
  assert.ok((await coldRead(wrap)).ok);
  assert.ok((await themedRead(wrap)).ok);
  // `then`: an `await` of the SDK asks for it; the facade answers undefined, as the SDK does.
  // `dataverse.chain`: a raw pager asks for it; the facade makes it (no member of the SDK), and over the SDK itself it is absent.
  const offered = new Set(['then', 'dataverse', 'dataverse.chain', ...READ_MODEL_APP_SURFACE.members, ...READ_MODEL_APP_SURFACE.dataverse.map((name) => `dataverse.${name}`)]);
  const beyond = [...seen].filter((name) => !offered.has(name)).sort();
  assert.deepEqual(beyond, [], `readModelApp reached members the facade does not offer: ${beyond.join(', ')}`);
  assert.ok(seen.has('queryRecords') && seen.has('fetchArtifact') && seen.has('dataverse.get'), 'the reads reached the SDK');
});

test('each read gives the same outcome and trace through the read-only facade as over the SDK itself', { timeout: 120000 }, async () => {
  for (const name of Object.keys(SCENARIOS)) {
    const direct = await traceRunDownload((o) => runDownload({ ...o, sdk: completed(o.sdk) }), name, makeTempDir('read-surface-direct-'));
    const faced = await traceRunDownload((o) => runDownload({ ...o, sdk: viaFacade(o.sdk) }), name, makeTempDir('read-surface-facade-'));
    assert.equal(faced.outcome, direct.outcome, name);
    assert.deepEqual(faced.trace, direct.trace, name);
    assert.deepEqual(faced.lines, direct.lines, name);
  }
  assert.deepEqual(await coldRead(viaFacade), await coldRead(completed));
  assert.deepEqual(await themedRead(viaFacade), await themedRead(completed));
});

// The facade binds each member where the SDK places it (engine/support/sdk-families.js, whose PLACEMENT places each): when
// the SDK carries its own map of families, from the family the member is placed in, as own data - never a getter's answer, an inherited
// value, another family that happens to hold the name, or the member by name; a member its family does not hold is refused when the facade
// is made. An SDK with no map of its own (none, or one behind a getter) is read by name, as the stand-ins always were.
const { READ_ONLY_SURFACE_INCOMPLETE } = require('../../../../../../plugins/model-apps/engine/transport/read-only-session.js');
const PLACED_ARGS = ['appmodule', { select: ['appmoduleid'], top: 1 }];
// A completed stand-in whose own map places each surface member in its family, `records` given by the case.
const placedIn = (records, extra = {}) => (sdk) => ({ value: {
  session: { fetchArtifact: sdk.fetchArtifact, fetchArtifactList: sdk.fetchArtifactList, fetchEntityMetadata: sdk.fetchEntityMetadata, ...extra },
  solutions: { getSolution: sdk.getSolution },
  records,
} });
const openPlaced = (marker, options = {}) => {
  const sdk = completed({ dataverse: {}, queryRecords: async () => [{ appmoduleid: 'by name' }] });
  if (marker) Object.defineProperty(sdk, FAMILIES_MARK, marker(sdk));
  return { sdk, ...readOnlyFacade(sdk, { makeError, ...options }) };
};
const FAMILIES_MARK = Symbol.for('power-platform-skills.model-apps.sdk-families');

test('the facade binds each member from the family the SDK places it in, as own data only; an SDK with no map of its own is read by name', async () => {
  const placed = async () => [{ appmoduleid: 'placed' }];
  const read = async (marker) => (await openPlaced(marker).facade.queryRecords(...PLACED_ARGS))[0].appmoduleid;
  assert.equal(await read(placedIn({ queryRecords: placed })), 'placed');
  assert.equal(await read(null), 'by name', 'no families');
  let asked = 0;
  assert.equal(await read(() => ({ get: () => { asked += 1; return { records: { queryRecords: placed } }; } })), 'by name', 'families behind a getter are not read');
  const refused = { code: READ_ONLY_SURFACE_INCOMPLETE };
  assert.throws(() => openPlaced(placedIn({ get queryRecords() { asked += 1; return placed; } })), refused, 'a getter in a family is not read, and the member by name is no fallback');
  assert.throws(() => openPlaced((sdk) => {
    const { value } = placedIn(undefined)(sdk);
    return { value: Object.assign(Object.create({ records: { queryRecords: placed } }), { session: value.session, solutions: value.solutions }) };
  }), refused, 'an inherited family is not read');
  assert.equal(asked, 0);
});

test('the facade reads each member\'s descriptor once, and calls the very function that read gave, on its owner', async () => {
  let reads = 0;
  const receivers = [];
  const first = async function first() { receivers.push(this); return [{ appmoduleid: 'first' }]; };
  const second = async function second() { receivers.push(this); return [{ appmoduleid: 'second' }]; };
  const records = new Proxy({ queryRecords: first }, {
    getOwnPropertyDescriptor(t, key) {
      if (key !== 'queryRecords') return Reflect.getOwnPropertyDescriptor(t, key);
      reads += 1;
      return { value: reads === 1 ? first : second, writable: true, enumerable: true, configurable: true };
    },
  });
  const { facade } = openPlaced(placedIn(records));
  assert.equal(reads, 1, 'read once when the facade is made');
  assert.equal((await facade.queryRecords(...PLACED_ARGS))[0].appmoduleid, 'first');
  assert.deepEqual(receivers, [records], 'on the family that holds it');
  // With logical calls, each call's own SDK is read again, once.
  reads = 0;
  receivers.length = 0;
  const { sdk, facade: perCall } = openPlaced(placedIn(records), { calls: { open: () => ({ sdk, end() {} }) } });
  assert.equal(reads, 1);
  reads = 0;
  assert.equal((await perCall.queryRecords(...PLACED_ARGS))[0].appmoduleid, 'first', 'the call\'s own read');
  assert.equal(reads, 1, 'one read for the call');
  assert.deepEqual(receivers, [records]);
});

test('the facade binds a member from its declared family only: never from another family that holds the name, nor by name when its family lacks it', async () => {
  const placed = async () => [{ appmoduleid: 'records' }];
  const elsewhere = async () => [{ appmoduleid: 'session' }];
  const { facade } = openPlaced(placedIn({ queryRecords: placed }, { queryRecords: elsewhere }));
  assert.equal((await facade.queryRecords(...PLACED_ARGS))[0].appmoduleid, 'records', 'the family PLACEMENT names');
  assert.throws(() => openPlaced(placedIn({})), { code: READ_ONLY_SURFACE_INCOMPLETE }, 'its family lacks it: refused, though the SDK has one by name');
});
