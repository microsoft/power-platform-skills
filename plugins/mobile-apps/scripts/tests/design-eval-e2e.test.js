'use strict';

// Real-browser check of the in-page measurement on two static screens written the way react-native-web renders them.
// Opt-in: set DESIGN_EVAL_PLAYWRIGHT to a playwright or playwright-core folder (and optionally DESIGN_EVAL_CHANNEL,
// DESIGN_EVAL_AXE). CI has no browser install and skips it.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { loadPlaywright, browserLaunchOptions, loadAxeSource } = require('../lib/design-grade/browser');
const { measureLoadedScreen, emptyRecord } = require('../lib/design-grade/collect-screen');
const { NORMALIZE_SCRIPT } = require('../lib/design-grade/interactions');
const { runChecks } = require('../lib/design-grade/checks');
const { evidence } = require('./helpers/design-eval-synthetic');

const FIXTURES = path.join(__dirname, 'fixtures', 'design-eval');
const playwright = process.env.DESIGN_EVAL_PLAYWRIGHT ? loadPlaywright() : null;

async function captureFixture(browser, base, name, axeSource) {
  const shotsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-eval-e2e-'));
  const rec = { ...emptyRecord(`/${name}`), path: `/${name}`, pattern: `/${name}`, file: null };
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: theme });
    await ctx.addInitScript(NORMALIZE_SCRIPT);
    const page = await ctx.newPage();
    await page.goto(`${base}/${name}.html`);
    await measureLoadedScreen(page, { record: rec, theme, viewport: { width: 390, height: 844 }, shotsDir, rootDir: shotsDir, axeSource });
    await ctx.close();
  }
  const e = evidence([rec]);
  e.app.navigation = { edges: {}, tabRoots: [`/${name}`], entry: `/${name}`, depth: { [`/${name}`]: 0 } };
  e.app.design.fonts = [];
  e.app.design.loadedFonts = [];
  return { rec, ids: [...new Set(runChecks(e).issues.map((i) => i.id))].sort() };
}

test('react-native-web screens: seeded defects are measured and a clean screen stays clean', { skip: !playwright && 'set DESIGN_EVAL_PLAYWRIGHT to run' }, async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(FIXTURES, path.basename(req.url.split('?')[0]));
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let axeSource = null;
  if (process.env.DESIGN_EVAL_AXE) axeSource = await loadAxeSource();
  const browser = await playwright.chromium.launch({ ...browserLaunchOptions(), headless: true });
  try {
    const bad = await captureFixture(browser, base, 'bad', axeSource);
    for (const id of ['LAY-01', 'LAY-02', 'LAY-04', 'LAY-06', 'CON-02', 'CON-03', 'ACC-04', 'ACC-05', 'ACC-07', 'TCH-01', 'VIS-02', 'FRM-01', 'FRM-03', 'DRK-03']) {
      assert.ok(bad.ids.includes(id), `bad fixture: ${id} not found (got ${bad.ids.join(', ')})`);
    }
    assert.ok(bad.rec.bottom.hidden.length, 'the last row under the pinned bar is measured');
    const good = await captureFixture(browser, base, 'good', axeSource);
    assert.deepEqual(good.ids, [], `good fixture should be clean, got ${good.ids.join(', ')}`);
  } finally {
    await browser.close();
    server.close();
  }
});
