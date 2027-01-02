'use strict'; // @test area=teardown layer=unit kind=pin
// The teardown APPLY's schedule, pinned in microtask turns, with the command line's own page-ownership reader (no `pageReaders`):
// it reads the records from the disk synchronously, and runTeardown waits for a reader's answer only when that answer is a promise,
// so a run without `pageReaders` must not gain a promise turn anywhere. A ticker that queues itself once per turn counts the turns
// before each call the run makes, each line it emits and its answer. Between them the cases reach all three places the apply re-reads
// the page-ownership records after its page deletes (no page to delete, every page proven absent, pages deleted), and a delete's 404
// that a read confirms. The marks and the answers were measured on the apply before the `pageReaders` option existed, and must stay
// what they are.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { runTeardown: productRunTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);
const { recordPageCreation, recordPagePending } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ENV, APP_UNIQUE, pageSpec, pageWorld, ticking } = require('../helpers/page-teardown-world.js');

const OWN = '11111111-1111-4111-8111-111111111111';
const PENDING = '22222222-2222-4222-8222-222222222222';
const SOURCE = 'c'.repeat(64);

function workspace() {
  const dir = makeTempDir('contoso-teardown-apply-schedule-');
  recordPageCreation(dir, APP_UNIQUE, 'overview', OWN, 'Overview', ENV);
  recordPagePending(dir, APP_UNIQUE, 'detail', PENDING, 'Detail', ENV, SOURCE);
  return dir;
}

// `guardedPages` runs the page step as a conditional (guarded) one, the only way its deletes end with every page proven ABSENT rather
// than deleted, which is the second re-read. No handler is guarded on today's bundle, so the page handler is swapped for the run.
async function scheduled({ guardedPages = false, ...world }) {
  const workspaceDir = workspace();
  const ticker = ticking();
  const events = [];
  const { sdk } = pageWorld({ ...world, mark: ticker.mark });
  const loaded = KIND_HANDLERS.genpage;
  if (guardedPages) KIND_HANDLERS.genpage = { ...loaded, guarded: true, receipt: () => null };
  try {
    const result = await runTeardown(pageSpec(), { apply: true, workspaceDir, env: ENV }, {
      sdk,
      emit: (e) => { ticker.mark(`emit:${e.n}:${e.status}`); events.push(e.label); },
    });
    ticker.mark('answer');
    return { marks: ticker.marks, result, events, left: fs.readdirSync(workspaceDir).sort() };
  } finally {
    ticker.stop();
    KIND_HANDLERS.genpage = loaded;
  }
}

const LIVE = [{ id: OWN, name: 'Overview' }, { id: PENDING, name: 'Detail' }];
const MANIFEST = [{ key: 'overview', name: 'Overview', pageId: OWN }];

const CASES = {
  'pages deleted': { pages: LIVE, manifest: MANIFEST, navigation: [OWN] },
  'a page delete answers 404 and a read confirms it gone': { pages: LIVE, manifest: MANIFEST, navigation: [OWN], pageDelete: () => 'absent' },
  'every page proven absent': { pages: LIVE, manifest: MANIFEST, navigation: [OWN], guardedPages: true },
  'no page to delete': { pages: [], manifest: MANIFEST, navigation: [] },
};

const MEASURED = {
  "pages deleted": {
    marks: [
      'query:webresource@0 get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@1 query:appmodule@4',
      'query:appmodulecomponent@5 query:sitemap@7 query:appmodule@9',
      'get:/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@10 query:appmodulecomponent@13',
      'get:/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@15 get:/systemforms@20',
      'get:/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@24 emit:1:start@32 delete:app@36',
      'emit:1:ok@39 emit:2:start@40 delete:genPage:11111111-1111-4111-8111-111111111111@40',
      'delete:genPage:22222222-2222-4222-8222-222222222222@42 emit:2:ok@45 emit:3:start@46 resolve:webResource@46',
      'delete:webresource:wr-icon@48 emit:3:ok@50 emit:4:start@51 resolve:webResource@51 delete:webresource:wr-manifest@53',
      'emit:4:ok@55 emit:5:start@56 resolve:solution@56 delete:solution@59 emit:5:ok@61 answer@64',
    ].join(' ').split(' '),
    result: {"ok":true,"dryRun":false,"deleted":{"app":["33333333-3333-4333-8333-333333333333"],"genpage":["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"],"webResource":["wr-icon","wr-manifest"],"solution":["sol-1"]},"skipped":[],"errors":[]},
    events: ["app module \"Contoso Pages\"","app module \"Contoso Pages\" (1 deleted)","generative pages proven for this app","generative pages proven for this app (2 deleted)","web resource contoso_pages_icon (generated app icon)","web resource contoso_pages_icon (generated app icon) (1 deleted)","web resource contoso_pages_pagemanifest (page manifest)","web resource contoso_pages_pagemanifest (page manifest) (1 deleted)","solution ContosoPages","solution ContosoPages (1 deleted)"],
    left: [],
  },
  "a page delete answers 404 and a read confirms it gone": {
    marks: [
      'query:webresource@0 get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@1 query:appmodule@4',
      'query:appmodulecomponent@5 query:sitemap@7 query:appmodule@9',
      'get:/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@10 query:appmodulecomponent@13',
      'get:/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@15 get:/systemforms@20',
      'get:/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@24 emit:1:start@32 delete:app@36',
      'emit:1:ok@39 emit:2:start@40 delete:genPage:11111111-1111-4111-8111-111111111111@40',
      'get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@42',
      'delete:genPage:22222222-2222-4222-8222-222222222222@46',
      'get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@48 emit:2:ok@53 emit:3:start@54',
      'resolve:webResource@54 delete:webresource:wr-icon@56 emit:3:ok@58 emit:4:start@59 resolve:webResource@59',
      'delete:webresource:wr-manifest@61 emit:4:ok@63 emit:5:start@64 resolve:solution@64 delete:solution@67 emit:5:ok@69',
      'answer@72',
    ].join(' ').split(' '),
    result: {"ok":true,"dryRun":false,"deleted":{"app":["33333333-3333-4333-8333-333333333333"],"genpage":["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"],"webResource":["wr-icon","wr-manifest"],"solution":["sol-1"]},"skipped":[],"errors":[]},
    events: ["app module \"Contoso Pages\"","app module \"Contoso Pages\" (1 deleted)","generative pages proven for this app","generative pages proven for this app (2 deleted)","web resource contoso_pages_icon (generated app icon)","web resource contoso_pages_icon (generated app icon) (1 deleted)","web resource contoso_pages_pagemanifest (page manifest)","web resource contoso_pages_pagemanifest (page manifest) (1 deleted)","solution ContosoPages","solution ContosoPages (1 deleted)"],
    left: [],
  },
  // Its turns are as measured. Its page line and result are a guarded delete's that answered no receipt and was then proven gone: said
  // on the line as gone after its delete — neither deleted nor "not found".
  "every page proven absent": {
    marks: [
      'query:webresource@0 get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@1 query:appmodule@4',
      'query:appmodulecomponent@5 query:sitemap@7 query:appmodule@9',
      'get:/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@10 query:appmodulecomponent@13',
      'get:/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@15 get:/systemforms@20',
      'get:/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@24 emit:1:start@32 delete:app@36',
      'emit:1:ok@39 emit:2:start@40 delete:genPage:11111111-1111-4111-8111-111111111111@40',
      'get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@42',
      'delete:genPage:22222222-2222-4222-8222-222222222222@49',
      'get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@51 emit:2:ok@60 emit:3:start@61',
      'resolve:webResource@61 delete:webresource:wr-icon@63 emit:3:ok@65 emit:4:start@66 resolve:solution@66 delete:solution@69',
      'emit:4:ok@71 emit:5:start@72 resolve:webResource@72 delete:webresource:wr-manifest@74 emit:5:ok@76 answer@79',
    ].join(' ').split(' '),
    result: {"ok":true,"dryRun":false,"deleted":{"app":["33333333-3333-4333-8333-333333333333"],"genpage":[],"webResource":["wr-icon","wr-manifest"],"solution":["sol-1"]},"skipped":[],"errors":[]},
    events: ["app module \"Contoso Pages\"","app module \"Contoso Pages\" (1 deleted)","generative pages proven for this app","generative pages proven for this app (0 deleted, 2 gone after its delete answered (a read proved them gone))","web resource contoso_pages_icon (generated app icon)","web resource contoso_pages_icon (generated app icon) (1 deleted)","solution ContosoPages","solution ContosoPages (1 deleted)","web resource contoso_pages_pagemanifest (page manifest)","web resource contoso_pages_pagemanifest (page manifest) (1 deleted)"],
    left: ["page-ownership.pending.7e5533c7c80a6bd09256aff0105b30e310298b5026a4f692f549cf9bebb54d7a.json"],
  },
  "no page to delete": {
    marks: [
      'query:webresource@0 get:/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()@1 emit:1:start@6',
      'delete:app@10 emit:1:ok@13 emit:2:start@14 emit:2:skip@14 emit:3:start@15 resolve:webResource@15',
      'delete:webresource:wr-icon@17 emit:3:ok@19 emit:4:start@20 resolve:webResource@20 delete:webresource:wr-manifest@22',
      'emit:4:ok@24 emit:5:start@25 resolve:solution@25 delete:solution@28 emit:5:ok@30 answer@33',
    ].join(' ').split(' '),
    result: {"ok":true,"dryRun":false,"deleted":{"app":["33333333-3333-4333-8333-333333333333"],"webResource":["wr-icon","wr-manifest"],"solution":["sol-1"]},"skipped":["generative pages proven for this app"],"errors":[]},
    events: ["app module \"Contoso Pages\"","app module \"Contoso Pages\" (1 deleted)","generative pages proven for this app","generative pages proven for this app (not found)","web resource contoso_pages_icon (generated app icon)","web resource contoso_pages_icon (generated app icon) (1 deleted)","web resource contoso_pages_pagemanifest (page manifest)","web resource contoso_pages_pagemanifest (page manifest) (1 deleted)","solution ContosoPages","solution ContosoPages (1 deleted)"],
    left: ["page-ownership.pending.7e5533c7c80a6bd09256aff0105b30e310298b5026a4f692f549cf9bebb54d7a.json"],
  },
};

// Between the look at the workspace's records and the first step come the answers of the preflight (engine/teardown/preflight.js), which this test's stand-in gives
// in this many turns; the app is found for them, so its find is their first mark. Everything after is counted without them.
// The marks after `delete:solution` are one turn later than they were first measured: the stand-in answers the solution's find with `ismanaged` out of its
// SDK's own find (helpers/teardown-preflight-answers.js), one promise further.
// The same holds for the app, two turns: its find is answered out of the SDK's own find.
const PREFLIGHT_TURNS = 28;
const afterPreflight = (marks) => {
  const look = marks.findIndex((mark) => mark.startsWith('resolve:app@'));
  assert.ok(look >= 0, 'the first look finds the app');
  return [...marks.slice(0, look), ...marks.slice(look + 1).map((mark) => mark.replace(/@(\d+)$/, (_, turn) => `@${turn - PREFLIGHT_TURNS}`))];
};

for (const [name, world] of Object.entries(CASES)) {
  test(`without pageReaders the apply's sends, lines and answer keep their turns: ${name}`, async () => {
    const run = await scheduled(world);
    assert.deepEqual(afterPreflight(run.marks), MEASURED[name].marks);
    assert.deepEqual(run.result, MEASURED[name].result);
    assert.deepEqual(run.events, MEASURED[name].events);
    assert.deepEqual(run.left, MEASURED[name].left);
  });
}