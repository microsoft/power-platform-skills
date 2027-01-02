'use strict'; // @test area=build layer=unit kind=behaviour
// The two waits two writer parts take — the whole shared-page scan again after an app it could not read, and the form read again after
// a local workspace metadata race — are timed by the run's clock (`ports.clock`), not a timer of the part's own, so the engine runs them
// where there is no timer. Driven here on the memory writer ports' hand clock: each wait is pending on that clock, and nothing is sent
// again until exactly its time has passed. The same waits, in the same order, as the timers they replaced.
const test = require('node:test');
const assert = require('node:assert');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { setupSharedPageScan } = require('../../../../../../plugins/model-apps/engine/build/writer/pages-shared-scan.js');
const { setupFormGrids } = require('../../../../../../plugins/model-apps/engine/build/writer/run-form-grids.js');

const PAGE = '11111111-1111-4111-8111-111111111111';
const SITEMAP = '5111e0f2-0000-4000-8000-000000000001';
const layer = (i) => `c0ffee00-0000-4000-8000-${String(i).padStart(12, '0')}`;

// An environment of this app and one other whose published sitemap has no XML yet: the scan reads that app as unreadable every time,
// so a scan taken again waits each of its three waits. `sent` counts the requests, so a scan taken early shows.
function unreadableEnv() {
  const sent = [];
  const provision = {
    queryRecords: async (entity) => {
      sent.push(entity);
      if (entity === 'appmodule') return [{ appmoduleid: 'a0', uniquename: 'contoso_desk', appmoduleidunique: layer(0) }, { appmoduleid: 'a1', uniquename: 'contoso_other', appmoduleidunique: layer(1) }];
      if (entity === 'appmodulecomponent') return [{ objectid: SITEMAP, componenttype: 62 }];
      if (entity === 'sitemap') return [{ sitemapxml: '' }];
      return [];
    },
    dataverse: {
      get: async (url) => {
        sent.push(url);
        return { status: 200, body: { value: url.startsWith('/appmodules/') ? [{ appmoduleid: 'a1', appmoduleidunique: layer(1), uniquename: 'contoso_other', componentstate: 0 }] : [] } };
      },
    },
  };
  return { provision, sent };
}

function sharedScan(opts) {
  const host = createMemoryWriterPorts();
  const { provision, sent } = unreadableEnv();
  const pagesRun = { opts, provision, appUnique: 'contoso_desk', enumd: { ids: [] }, sitemapIds: [], keyToId: new Map(), callInputs: { ports: host.ports } };
  setupSharedPageScan(pagesRun);
  return { pagesRun, sent, time: host.time };
}

test('the shared-page scan waits on the run\'s clock between whole scans: 5 s, 10 s, 20 s, nothing sent early', async () => {
  const { pagesRun, sent, time } = sharedScan({});
  let answer;
  const scanning = pagesRun.scanShared([PAGE], { rescan: true }).then((r) => { answer = r; });
  await time.advance(0);
  const perScan = sent.length;
  assert.ok(perScan > 0);
  for (const [i, ms] of [5000, 10000, 20000].entries()) {
    assert.strictEqual(time.pendingTimers(), 1, `wait ${i + 1} is pending on the clock`);
    await time.advance(ms - 1);
    assert.strictEqual(sent.length, perScan * (i + 1), `nothing is sent before wait ${i + 1} is over`);
    await time.advance(1);
    assert.strictEqual(sent.length, perScan * (i + 2), `the whole scan is taken again once wait ${i + 1} is over`);
  }
  await scanning;
  assert.strictEqual(time.pendingTimers(), 0);
  assert.deepStrictEqual(answer.scan.unreadable, ['contoso_other']);
});

test('the shared-page scan still waits with opts.sleep when one is given, and not on the clock', async () => {
  const sleeps = [];
  const { pagesRun, time } = sharedScan({ sleep: async (ms) => { sleeps.push(ms); } });
  const { scan } = await pagesRun.scanShared([PAGE], { rescan: true });
  assert.deepStrictEqual(sleeps, [5000, 10000, 20000]);
  assert.strictEqual(time.pendingTimers(), 0);
  assert.deepStrictEqual(scan.unreadable, ['contoso_other']);
});

test('the form read waits on the run\'s clock after a workspace metadata race: 150, 300, 450 ms, nothing read early', async () => {
  const host = createMemoryWriterPorts();
  const reads = [];
  const race = () => new Error('UNKNOWN: unknown error, open \'/work/.metadata/forms/f-1.meta.json\'');
  const provision = {
    fetchArtifact: async (kind, id) => {
      reads.push([kind, id]);
      if (reads.length < 4) throw race();
      return { id, kind };
    },
  };
  const run = { opts: {}, provision, ports: host.ports };
  setupFormGrids(run);
  let answer;
  const fetching = run.fetchFormForWiring('f-1', { name: 'Main' }).then((r) => { answer = r; });
  await host.time.advance(0);
  for (const [i, ms] of [150, 300, 450].entries()) {
    assert.strictEqual(host.time.pendingTimers(), 1, `wait ${i + 1} is pending on the clock`);
    await host.time.advance(ms - 1);
    assert.strictEqual(reads.length, i + 1, `nothing is read before wait ${i + 1} is over`);
    await host.time.advance(1);
    assert.strictEqual(reads.length, i + 2);
  }
  await fetching;
  assert.deepStrictEqual(answer, { id: 'f-1', kind: 'form' });
  assert.strictEqual(host.time.pendingTimers(), 0);
});
