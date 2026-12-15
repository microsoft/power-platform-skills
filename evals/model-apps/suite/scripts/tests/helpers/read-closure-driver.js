'use strict';
// Run as a script (read-closure.test.js): readModelApp over the downloads that stand for every read the suite makes — each scenario of
// download-trace.js through runDownload, a cold read in memory whose page makes the lexer guess (so the page parser is asked for), and the
// download phase of the lifecycle trail (the kitchen-sink app built, rebuilt and edited in the fake environment first, then downloaded by
// download-model-app.js main()) — under the read-closure measurement, and prints one line of JSON: what readModelApp executed.
//
// The measurement is installed before anything else is loaded, so every module the read reaches is seen through its exports.
const closure = require('./read-closure.js');
const fs = require('node:fs');
const { makeTempDir } = require('./temp-dirs.js');
const { traceRunDownload, SCENARIOS, SWAP_A, SWAP_B } = require('./download-trace.js');
const { pagesApp } = require('./page-swap.js');
const { fakeGenpage } = require('./fake-genpage.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, seedForeignWork } = require('./lifecycle-harness.js');
const { lifecycleSteps } = require('./lifecycle-trail-format.js');
const { seedAppTheme, pointThemeAtLogo } = require('./app-theme-seed.js');
const { readModelApp, priorSpecReaders, loadPageParser, nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { runDownload } = require('./handed-sdk-download.js');

// As read-model-app-cold.js gives it: an object literal divided by a number, which the lexer reads as a regex and so has to guess at.
const AMBIGUOUS = `const count = {valueOf(){return 12;}}/2; const half = count / 2;\nexport default () => { navigateTo({pageType:"generative", pageId:"${SWAP_B}"}); return half; };\n`;

(async () => {
  for (const name of Object.keys(SCENARIOS)) await traceRunDownload(runDownload, name, makeTempDir('read-closure-'));

  const { sdk, appId, appUnique } = pagesApp([SWAP_A, SWAP_B]);
  const genpage = fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', source: AMBIGUOUS }, { pageId: SWAP_B, name: 'Beta' }] });
  const cold = await readModelApp(sdk, { genpage, outDir: 'HELD-OUT-FOLDER', appId, appUnique }, { prior: priorSpecReaders('{ "app": '), parser: loadPageParser, services: nodeReadServices() });
  if (!cold.ok) throw new Error(`the cold read failed: ${cold.error}`);

  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('read-closure-lifecycle-'));
  await seedForeignWork(org);
  for (const step of lifecycleSteps(harness)) {
    if (step.before) step.before();
    const done = await step.run();
    if (step.phase === 'download') {
      if (!done.emitted || !done.emitted.ok) throw new Error(`the lifecycle download failed: ${done.stderr}`);
      break;
    }
  }
  // A theme captured for real: the lifecycle's app given a theme that names a header logo, downloaded with --include-capabilities, so the
  // read runs the whole capture (the SDK's theme read, the strict logo lookup, the verdict) through the command line's own client and theme
  // route. The SDK and the theme route are handed in, so their work stays outside the measurement; the capture's own work is inside it.
  seedAppTheme(org);
  pointThemeAtLogo(org);
  const themedDownload = await harness.download('contoso_kitchensink', makeTempDir('read-closure-theme-'), { includeCapabilities: true });
  if (!themedDownload.emitted || !themedDownload.emitted.ok) throw new Error(`the themed lifecycle download failed: ${themedDownload.stderr}`);
  const theme = themedDownload.spec && themedDownload.spec.app && themedDownload.spec.app.theme;
  if (!theme || theme.basePaletteColor !== '#0F6CBD' || !theme.logo) throw new Error(`the themed lifecycle download captured no theme: ${JSON.stringify(theme)}`);

  // The reads no download above reaches: a page that binds an action (the catalogue of reviewed Dataverse operations is asked), the
  // app's theme refused (this stand-in SDK was not made for theme reads, so it is left out as lossy), and a
  // custom field security profile on a secured column (named in the result as an omission).
  const bound = pagesApp([SWAP_A]);
  const withAction = fakeGenpage({ pages: [{ pageId: SWAP_A, name: 'Alpha', actionBindings: [{ name: 'WhoAmI' }] }] });
  const themed = await readModelApp(bound.sdk, { genpage: withAction, outDir: 'HELD-OUT-FOLDER', appId: bound.appId, appUnique: bound.appUnique, captureTheme: true, allowLossy: true }, { services: nodeReadServices() });
  if (!themed.ok) throw new Error(`the bound, themed read failed: ${themed.error}`);

  const secured = createLifecycleOrg({ fieldSecurity: true });
  const securedHarness = createLifecycleHarness(secured, makeTempDir('read-closure-secured-'));
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'ContosoReview', displayName: 'Review', publisherPrefix: 'contoso' },
    app: { name: 'Review', uniqueName: 'contoso_review' },
    entities: [{
      schemaName: 'contoso_item', displayName: 'Item', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_salary', displayName: 'Salary', type: 'Text', isSecured: true }],
    }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
  };
  const built = await securedHarness.build(spec);
  if (!built.result.ok) throw new Error(`the secured build failed: ${JSON.stringify(built.result.steps || built.result)}`);
  const profile = '7a1c0e55-0000-4000-8000-00000000c0a5';
  secured.seedRow('fieldsecurityprofiles', { fieldsecurityprofileid: profile, name: 'Contoso Reviewers', ismanaged: false });
  secured.seedRow('fieldpermissions', { fieldpermissionid: '7a1c0e55-0000-4000-8000-00000000c0a3', _fieldsecurityprofileid_value: profile, entityname: 'contoso_item', attributelogicalname: 'contoso_salary', canread: 4, cancreate: 0, canupdate: 0 });
  const securedDownload = await securedHarness.download('contoso_review', makeTempDir('read-closure-secured-out-'));
  if (!securedDownload.emitted || !securedDownload.emitted.ok) throw new Error(`the secured download failed: ${securedDownload.stderr}`);

  fs.writeSync(1, `${JSON.stringify(closure.collected())}\n`);
})().catch((error) => {
  fs.writeSync(2, `${(error && error.stack) || error}\n`);
  process.exitCode = 1;
});
