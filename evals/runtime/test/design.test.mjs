import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gradeArtifacts, validateContract } from '../artifacts.mjs';
import { closeBrowser } from '../browser-checks.mjs';
import { accessibilityFailures, judgeMessages } from '../design-checks.mjs';
import { assertVisionSupport } from '../design-judge.mjs';

after(closeBrowser);

async function reactSite(t, home) {
  const root = await mkdtemp(path.join(tmpdir(), 'pp-design-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = path.join(root, 'site');
  await mkdir(path.join(site, 'src'), { recursive: true });
  await writeFile(path.join(site, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Contoso Repairs</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>');
  await writeFile(path.join(site, 'src/main.jsx'), `import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
const Home = () => ${home};
createRoot(document.getElementById('root')).render(<BrowserRouter><Routes><Route path="/" element={<Home />} /></Routes></BrowserRouter>);`);
  return root;
}

const contract = failOn => ({ site: { root: 'site', routes: [{ path: '/', requiredText: ['Contoso Repairs'] }], design: failOn ? { failOn } : {} } });

// A scripted judge: confirms every candidate, passes every item except `fails`, and records each call.
function fakeJudge({ fails = {}, firstInvalid = false } = {}) {
  const calls = [];
  return {
    calls,
    async judge(options) {
      calls.push(options);
      const request = JSON.parse(options.userMessage.split('\n\nYour previous submission')[0]);
      if (firstInvalid && calls.length === 1) return { args: { candidates: {}, pages: {} } };
      const pages = Object.fromEntries(request.routes.map(route => [route, Object.fromEntries(request.judgmentItems.map(item => [item.id,
        fails[item.id] ? { result: 'fail', evidence: fails[item.id], screenshot: request.screenshots[0].file } : { result: 'pass' }]))]));
      return { args: { candidates: Object.fromEntries(request.candidates.map(c => [c.key, { decision: 'confirm' }])), pages } };
    },
  };
}

const good = `<main style={{ fontFamily: 'Georgia, serif', maxWidth: 960, margin: '0 auto', padding: 24 }}>
  <h1 style={{ fontSize: 56 }}>Contoso Repairs</h1>
  <p style={{ fontSize: 18, lineHeight: 1.6 }}>Same-day phone and laptop repairs in Redmond, with a ninety-day warranty on every part we fit.</p>
  <a href="/book" style={{ background: '#0b4f6c', color: '#fff', padding: '12px 24px' }}>Book a repair</a>
</main>`;

test('site.design contracts accept only gate/major failure policies', () => {
  validateContract(contract());
  validateContract(contract(['gate', 'major']));
  assert.throws(() => validateContract(contract(['score'])), /failOn/);
  assert.throws(() => validateContract({ site: { root: 'site', routes: [{ path: '/' }], design: { minScore: 4 } } }), /Unknown|unknown|site design/);
});

test('the design judge requires a vision model and every screenshot within its image limits', () => {
  const img = (name, bytes = 10) => ({ name, mimeType: 'image/jpeg', data: Buffer.alloc(bytes).toString('base64') });
  const images = [img('design/home-desktop-full.jpg'), img('design/home-desktop-fold.jpg'), img('design/about-mobile-fold.jpg')];
  const vision = limits => [{ id: 'm', capabilities: { supports: { vision: true }, limits: { vision: { supported_media_types: ['image/jpeg'], ...limits } } } }];
  assert.throws(() => assertVisionSupport([{ id: 'm', capabilities: { supports: { vision: false } } }], 'm', images), /cannot read images/);
  assert.equal(assertVisionSupport(vision({ max_prompt_images: 3, max_prompt_image_size: 1000 }), 'm', images).length, 3);
  // A dropped screenshot would leave its page judged unseen, so the judge refuses instead of truncating.
  assert.throws(() => assertVisionSupport(vision({ max_prompt_images: 2 }), 'm', images), /accepts 2 images per request, but the design review needs 3/);
  assert.throws(() => assertVisionSupport(vision({ max_prompt_image_size: 1000 }), 'm', [...images, img('design/big-desktop-full.jpg', 5000)]), /cannot read 1 of 4 screenshots.*big-desktop-full/);
});

test('judge prompts carry the closed checklist, measured candidates, and screenshot names, never scores', () => {
  const evidence = { pages: [{ route: '/', screenshots: { desktop: { fold: 'design/home-desktop-fold.jpg', full: 'design/home-desktop-full.jpg' } } }] };
  const { systemMessage, userMessage } = judgeMessages({ evidence, candidates: [] });
  const body = JSON.parse(userMessage);
  assert.equal(body.judgmentItems.length, 30);
  assert.ok(body.judgmentItems.every(i => i.failOnlyIf && i.passExample && i.failExample));
  assert.deepEqual(body.screenshots.map(s => s.file), ['design/home-desktop-fold.jpg', 'design/home-desktop-full.jpg']);
  assert.match(systemMessage, /never assign scores or severities/);
  assert.match(systemMessage, /untrusted content/);
  const tall = { pages: [{ route: '/', screenshots: { desktop: { fold: 'd-fold.jpg', full: 'd-full.jpg', fullCut: { shownPx: 4000, pageHeightPx: 9100 } } } }] };
  const cut = judgeMessages({ evidence: tall, candidates: [] });
  assert.deepEqual(JSON.parse(cut.userMessage).screenshots.map(s => s.cut || null), [null, 'shows the top 4000px of a 9100px page']);
  assert.match(cut.systemMessage, /never fail or pass an item because of content below the cut/);
});

test('a generated site is measured, judged from screenshots, and scored by formula', { timeout: 240_000 }, async t => {
  const workDir = await reactSite(t, good);
  const evidenceDir = path.join(workDir, 'evidence');
  const judge = fakeJudge({ firstInvalid: true });
  const result = await gradeArtifacts({ contract: contract(), workDir, suiteDir: workDir, evidenceDir, design: { judge, model: 'judge-model', reasoningEffort: 'medium' } });
  assert.equal(judge.calls.length, 2, 'an invalid first answer is corrected once');
  assert.match(judge.calls[1].userMessage, /previous submission was rejected/);
  assert.ok(judge.calls[0].images.length >= 2 && judge.calls[0].images.every(i => i.mimeType === 'image/jpeg'));
  const grade = JSON.parse(await readFile(path.join(evidenceDir, 'design-grade.json'), 'utf8'));
  assert.deepEqual(grade.categories.map(c => c.name), ['Message & Persuasion', 'Usability & Accessibility', 'Visual Craft & Brand']);
  assert.ok(grade.categories.every(c => typeof c.score === 'number' && c.score >= 1 && c.score <= 5));
  const evidence = JSON.parse(await readFile(path.join(evidenceDir, 'design-evidence.json'), 'utf8'));
  assert.ok(Array.isArray(evidence.pages[0].axe.desktop) && Array.isArray(evidence.pages[0].axe.mobile), 'axe ran offline at both widths');
  await readFile(path.join(evidenceDir, 'design-report.html'));
  assert.match(evidence.pages[0].screenshots.mobile.fold, /^design\/home-[0-9a-f]{8}-mobile-fold\.jpg$/);
  await readFile(path.join(evidenceDir, evidence.pages[0].screenshots.mobile.fold));
  const gate = result.details.find(d => d.name === 'site design: no critical gate fails');
  assert.ok(gate, 'design gate check is reported');
  assert.match(gate.evidence, /Message & Persuasion \d\.\d\d/);
});

test('a judged critical gate fails the site grade; failOn major also gates major issues', { timeout: 240_000 }, async t => {
  const workDir = await reactSite(t, good);
  const failing = await gradeArtifacts({
    contract: contract(['gate', 'major']), workDir, suiteDir: workDir, evidenceDir: path.join(workDir, 'e1'),
    design: { judge: fakeJudge({ fails: { 'J-08': 'Stock centered hero and three identical cards; nothing specific to Contoso.' } }), model: 'm', reasoningEffort: 'medium' },
  });
  assert.equal(failing.passed, false);
  assert.match(failing.evidence, /design: no critical gate fails: Not ready; .*G7 Generic or assembled look/);
  assert.match(failing.evidence, /design: no major issue/);
});

test('design grading without a judge is an error, never a silent pass', { timeout: 120_000 }, async t => {
  const workDir = await reactSite(t, good);
  await assert.rejects(gradeArtifacts({ contract: contract(), workDir, suiteDir: workDir, evidenceDir: path.join(workDir, 'e') }), /vision-capable judge/);
});

const a11yContract = failOn => ({ site: { root: 'site', routes: [{ path: '/', requiredText: ['Contoso Repairs'] }], accessibility: failOn ? { failOn } : {} } });

// One deliberate failure per probe, in tab order: the link under the fixed bar comes before the keyboard trap.
const inaccessible = `<main style={{ fontFamily: 'Georgia, serif', padding: 24 }}>
  <h1>Contoso Repairs</h1>
  <a href="/book">Book a repair</a>
  <a href="/hidden" style={{ position: 'absolute', top: 'calc(100vh - 40px)', left: 24 }}>Hidden link</a>
  <div style={{ width: 600 }}>A fixed-width promotion strip that is wider than a narrow phone.</div>
  <p style={{ width: 280, height: 40, overflow: 'hidden', fontSize: 16, lineHeight: '20px', margin: 0 }}>Two short lines of text in a box that is exactly tall enough.</p>
  <input aria-label="Name" style={{ border: '1px solid #f2f2f2', background: '#fff' }} onKeyDown={e => { if (e.key === 'Tab') e.preventDefault(); }} />
  <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, height: 90, background: '#0b4f6c', color: '#fff' }}>Call us today</div>
</main>`;

test('site.accessibility contracts accept only axe impact levels', () => {
  validateContract(a11yContract());
  validateContract(a11yContract(['critical']));
  assert.throws(() => validateContract(a11yContract(['blocker'])), /failOn/);
});

test('only confirmed WCAG violations fail the accessibility contract; needs-review and heuristic findings never do', () => {
  const f = (rule, kind, heuristic = false) => ({ rule, kind, heuristic, impact: 'serious', criteria: [], routes: ['/'] });
  const result = { findings: [f('color-contrast', 'violation'), f('color-contrast-review', 'needsReview'), f('keyboard-trap', 'violation', true)] };
  assert.deepEqual(accessibilityFailures(result, ['serious']).map(x => x.rule), ['color-contrast']);
});

test('a clean page passes the WCAG 2.2 AA checks without a judge', { timeout: 240_000 }, async t => {
  const workDir = await reactSite(t, good);
  const evidenceDir = path.join(workDir, 'evidence');
  const result = await gradeArtifacts({ contract: a11yContract(), workDir, suiteDir: workDir, evidenceDir });
  const a11y = JSON.parse(await readFile(path.join(evidenceDir, 'accessibility.json'), 'utf8'));
  assert.equal(a11y.coverage.complete, true, a11y.coverage.missing.join('; '));
  assert.equal(a11y.result, 'pass', JSON.stringify(a11y.findings.map(f => [f.rule, f.impact])));
  assert.equal(a11y.criteria.length, 55);
  assert.ok(a11y.criteria.some(c => c.status === 'manual' && c.id === '3.3.8'), 'manual-only criteria are listed, not passed');
  assert.ok(result.details.some(d => d.name === 'site accessibility: no critical or serious WCAG 2.2 AA finding' && d.passed));
});

test('the /audit-accessibility checks catch what axe-core cannot, grouped as that skill groups them', { timeout: 240_000 }, async t => {
  const workDir = await reactSite(t, inaccessible);
  const evidenceDir = path.join(workDir, 'evidence');
  const result = await gradeArtifacts({ contract: a11yContract(), workDir, suiteDir: workDir, evidenceDir });
  const a11y = JSON.parse(await readFile(path.join(evidenceDir, 'accessibility.json'), 'utf8'));
  const byRule = Object.fromEntries(a11y.findings.map(f => [f.rule, f]));
  assert.deepEqual(byRule['pp-keyboard-trap']?.criteria, ['2.1.2'], JSON.stringify(Object.keys(byRule)));
  assert.equal(byRule['pp-keyboard-trap'].group, 'must-fix');
  assert.deepEqual(byRule['pp-reflow-horizontal-scroll']?.criteria, ['1.4.10']);
  assert.equal(byRule['pp-reflow-horizontal-scroll'].group, 'must-fix');
  // Heuristic findings are possible failures to check, as in /audit-accessibility: they never fail the result.
  assert.deepEqual(byRule['pp-focus-obscured']?.criteria, ['2.4.11']);
  assert.equal(byRule['pp-focus-obscured'].group, 'verify');
  assert.deepEqual(byRule['pp-text-spacing-clipped']?.criteria, ['1.4.12']);
  assert.equal(byRule['pp-text-spacing-clipped'].group, 'verify');
  assert.equal(a11y.result, 'fail');
  for (const sc of ['1.4.10', '2.1.2']) assert.equal(a11y.criteria.find(c => c.id === sc).status, 'failed', sc);
  for (const sc of ['1.4.12', '2.4.11']) assert.equal(a11y.criteria.find(c => c.id === sc).status, 'review', sc);
  assert.equal(result.passed, false);
  assert.match(result.evidence, /accessibility: no critical or serious WCAG 2\.2 AA finding: .*2\.1\.2 pp-keyboard-trap \(critical\)/);
  assert.doesNotMatch(result.evidence, /pp-focus-obscured/, 'a heuristic finding does not fail the contract');
});

test('the wrap measurement finds menus that spill onto another row and short labels that break, and nothing else', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const { measurePage } = createRequire(import.meta.url)('../../../plugins/power-pages/scripts/lib/design-grade/measure-page.js');
  const row = { display: 'flex', flexWrap: 'wrap', gap: 12, width: 260 };
  const workDir = await reactSite(t, `<main>
    <nav aria-label="Main" style={${JSON.stringify(row)}}><a href="/a">Our clinics</a><a href="/b">How it works</a><a href="/c">My requests</a><a href="/d">Request an appointment</a></nav>
    <nav aria-label="Side" style={{ display: 'flex', flexDirection: 'column', width: 160 }}><a href="/a">Help center</a><a href="/b">My cases</a><a href="/c">Submit a case</a></nav>
    <p style={{ width: 90, textTransform: 'uppercase', letterSpacing: '.1em' }}>Your support hub</p>
    <a href="/x" style={{ display: 'inline-block', width: 70 }}>Start an application</a>
    <a href="/" style={{ display: 'inline-block', width: 140 }}><span style={{ display: 'block' }}>northstar</span><span style={{ display: 'block' }}>Support center</span></a>
    <p style={{ textTransform: 'uppercase' }}>Two lines<br />on purpose</p>
    <h1>Contoso Repairs</h1>
    <footer><nav style={${JSON.stringify(row)}}><a href="/1">Privacy notice</a><a href="/2">Terms of use</a><a href="/3">Accessibility</a><a href="/4">Contact us</a></nav></footer>
  </main>`);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('https://eval.invalid/');
  const { wraps } = await page.evaluate(measurePage);
  assert.equal(wraps.navs.length, 1, JSON.stringify(wraps.navs));
  assert.match(wraps.navs[0].selector, /nav/);
  assert.ok(wraps.navs[0].rows >= 2);
  assert.deepEqual(wraps.labels.map(l => l.text).sort(), ['Start an application', 'YOUR SUPPORT HUB'].sort(), JSON.stringify(wraps.labels));
});

test('clipped text is found when a higher ancestor cuts it, not only the nearest one that hides overflow', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const { measurePage } = createRequire(import.meta.url)('../../../plugins/power-pages/scripts/lib/design-grade/measure-page.js');
  const text = 'Line one of a long description<br />line two<br />line three<br />line four<br />line five<br />line six';
  const workDir = await reactSite(t, `<main><h1>Cases</h1>
    <div style={{ height: 60, overflow: 'hidden' }}><div style={{ height: 200, overflow: 'hidden' }}><p id="outer" style={{ margin: 0, lineHeight: '24px' }}>${text}</p></div></div>
    <div style={{ height: 200, overflow: 'hidden' }}><p id="fits" style={{ margin: 0, lineHeight: '24px' }}>Short text that fits</p></div>
  </main>`);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.goto('https://eval.invalid/');
  const { textBlocks } = await page.evaluate(measurePage);
  const clipped = textBlocks.filter(b => b.clipped).map(b => b.text);
  assert.equal(clipped.length, 1, JSON.stringify(clipped));
  assert.match(clipped[0], /^Line one/);
});

test('the focus probe walks past a date field to the controls after it', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const { focusCheck } = createRequire(import.meta.url)('../../../plugins/power-pages/scripts/lib/design-grade/interactions.js');
  const workDir = await reactSite(t, `<main><h1>Book a visit</h1><style>{'button:focus{outline:none}'}</style>
    <a href="/a" style={{ outline: 'none' }}>Clinics</a><input type="date" aria-label="Date" /><button>Send request</button></main>`);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.goto('https://eval.invalid/');
  const result = await focusCheck(page);
  assert.equal(result.sampled, 3, JSON.stringify(result));
  assert.ok(result.invisible.some(i => i.label === 'Send request'), 'the button after the date field is checked');
});

test('the keyboard walk passes through date and time fields and still catches a field that blocks Tab', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const { runKeyboardCheck } = req('../../../plugins/power-pages/scripts/lib/a11y/checks/keyboard.js');
  const { ensureHelpers } = req('../../../plugins/power-pages/scripts/lib/a11y/page-helpers.js');
  const block = `onKeyDown={e => { if (e.key === 'Tab') e.preventDefault(); }}`;
  const walk = async (fields) => {
    const workDir = await reactSite(t, `<main><h1>Book a visit</h1><button>Start</button>${fields}<button>Send</button></main>`);
    const built = await buildSite({ workDir, root: 'site' });
    assert.ok(built.ok, built.error);
    t.after(() => built.cleanup());
    const ctx = await siteContext({ distDir: built.distDir });
    t.after(() => ctx.close());
    const page = await ctx.newPage();
    await page.goto('https://eval.invalid/');
    await ensureHelpers(page);
    return (await runKeyboardCheck(page)).findings.filter(f => f.id === 'pp-keyboard-trap');
  };
  assert.deepEqual(await walk('<input type="date" aria-label="Date" /><input type="datetime-local" aria-label="When" /><input type="time" aria-label="Time" />'), [], 'date and time fields are not traps');
  assert.equal((await walk(`<input type="date" aria-label="Date" ${block} />`)).length, 1, 'a date field that blocks Tab is a trap');
});

test('the hover probe records which buttons change state instantly and which animate the change', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const { hoverCheck } = createRequire(import.meta.url)('../../../plugins/power-pages/scripts/lib/design-grade/interactions.js');
  const style = '.b{padding:10px 16px;background:#0a5;color:#fff;border:0}.b:hover{background:#063}.smooth{transition:background-color .15s ease}';
  const workDir = await reactSite(t, `<main><style>{${JSON.stringify(style)}}</style><h1>Contoso Repairs</h1><button className="b smooth">Book a repair</button> <button className="b">Track a repair</button> <button className="b">Call us</button></main>`);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.goto('https://eval.invalid/');
  const hover = await hoverCheck(page);
  assert.equal(hover.changed, 3, JSON.stringify(hover));
  assert.equal(hover.abrupt.length, 2, JSON.stringify(hover));
  assert.ok(hover.abrupt.every(s => !/Book a repair/.test(s)), 'the button with a transition is not abrupt');
});

test('task steps use only what a person can see, and pick a dropdown option by text or value without waiting', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const { runStep, parseSteps } = createRequire(import.meta.url)('../../../plugins/power-pages/scripts/lib/design-grade/flows.js');
  const workDir = await reactSite(t, `<main><h1>Contoso Repairs</h1>
    <label>Preview user <select defaultValue="v"><option value="v">Visitor</option><option value="sam">Sam Staff · staff</option></select></label>
    <select aria-label="Hidden contact" style={{ display: 'none' }}><option>Leo Rowan</option></select>
    <p hidden>Saved</p><p>Draft hidden</p><p hidden>Archived</p>
    <ul><li><button onClick={() => { document.getElementById('st').textContent = 'Record opened'; }}>Leo Rowan Year 8</button></li></ul>
    <p id="st"></p><p>Saved</p></main>`);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  await page.goto('https://eval.invalid/');
  const step = (s) => parseSteps([s], 'test').steps[0];
  const timed = async (s, opts) => { const t0 = Date.now(); const r = await runStep(page, step(s), { baseUrl: 'https://eval.invalid', ...opts }); return { ...r, ms: Date.now() - t0 }; };

  const byValue = await timed({ select: 'Preview user', value: 'sam' });
  assert.equal(byValue.ok, true, byValue.error);
  assert.ok(byValue.ms < 1500, `selecting by value took ${byValue.ms}ms`);
  assert.equal(await page.getByLabel('Preview user').inputValue(), 'sam');
  const byText = await timed({ select: 'Preview user', value: 'Visitor' });
  assert.equal(byText.ok, true, byText.error);
  assert.equal(await page.getByLabel('Preview user').inputValue(), 'v');
  const missing = await timed({ select: 'Preview user', value: 'Nobody' }, { timeout: 600 });
  assert.match(missing.error, /has no option "Nobody"/);

  const click = await timed({ click: 'Leo Rowan' });
  assert.equal(click.ok, true, click.error);
  assert.equal(await page.locator('#st').innerText(), 'Record opened', 'the visible button, not the hidden option');
  assert.equal((await timed({ expect: 'Saved' })).ok, true, 'a visible copy counts even when a hidden one comes first');
  const hiddenOnly = await timed({ expect: 'Archived' }, { timeout: 600 });
  assert.match(hiddenOnly.error, /did not appear/, 'text that is only hidden is not seen');
});

const fitContract = (platformFit) => ({ site: { root: 'site', routes: [{ path: '/', requiredText: ['Contoso Repairs'] }], platformFit } });
const caseSlot = `<main><h1>Contoso Repairs</h1>{/* POWERPAGES:AI-SLOT kind=data-summarization */}<p>Track your repair.</p></main>`;
const planWithPick = '<!doctype html><html lang="en"><head><title>Plan</title></head><body><h1>Plan</h1><p>Repair detail page. Reserved slot for an AI summary card; populated later by /add-ai-webapi.</p></body></html>';

test('site.platformFit contracts accept major/minor and the two summary kinds only', () => {
  validateContract(fitContract({}));
  validateContract(fitContract({ failOn: ['major', 'minor'], expect: ['data-summarization'] }));
  assert.throws(() => validateContract(fitContract({ failOn: ['critical'] })), /failOn/);
  assert.throws(() => validateContract(fitContract({ expect: ['chat'] })), /expect/);
});

test('platform fit passes a site that reserves the slot for a picked AI summary, and fails one that lost the pick', { timeout: 240_000 }, async t => {
  const good = await reactSite(t, caseSlot);
  await mkdir(path.join(good, 'site/docs'), { recursive: true });
  await writeFile(path.join(good, 'site/docs/create-site-plan.html'), planWithPick);
  const ok = await gradeArtifacts({ contract: fitContract({ failOn: ['major', 'minor'], expect: ['data-summarization'] }), workDir: good, suiteDir: good, evidenceDir: path.join(good, 'e') });
  const fit = JSON.parse(await readFile(path.join(good, 'e/platform-fit.json'), 'utf8'));
  assert.equal(fit.result, 'pass', JSON.stringify(fit.findings));
  assert.ok(ok.details.some(d => d.name === 'site platform fit: data-summarization requested in the plan or source' && d.passed));
  assert.ok(ok.details.some(d => d.name === 'site platform fit: no major or minor finding' && d.passed));

  const lost = await reactSite(t, '<main><h1>Contoso Repairs</h1><p>Track your repair.</p></main>');
  const bad = await gradeArtifacts({ contract: fitContract({ failOn: ['major', 'minor'], expect: ['data-summarization'] }), workDir: lost, suiteDir: lost, evidenceDir: path.join(lost, 'e') });
  assert.equal(bad.passed, false);
  assert.match(bad.evidence, /platform fit: data-summarization requested in the plan or source/);
});

// A small multi-page site: a working task, a task whose button is missing, an orphan page, a detail page without a way
// back, a case list that loads late, and a preview user switcher (kept in memory, jumps home) that a staff-only task needs.
async function supportSite(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'pp-design-flow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = path.join(root, 'site');
  await mkdir(path.join(site, 'src'), { recursive: true });
  await writeFile(path.join(site, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Contoso Support</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>');
  await writeFile(path.join(site, 'src/main.jsx'), `import { createContext, useContext, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, Link, useNavigate, useLocation } from 'react-router-dom';
const User = createContext(null);
const Nav = () => { const [user] = useContext(User); const { pathname } = useLocation(); return <nav aria-label="Main"><Link to="/">Home</Link> <Link to="/cases">Cases</Link>{pathname === '/' && <> <a href="#how">How it works</a></>}{user === 'staff' && <> <Link to="/queue">Staff queue</Link></>}</nav>; };
const PreviewBar = () => { const [user, setUser] = useContext(User); const go = useNavigate(); return <div className="preview-bar"><label>Preview user <select value={user} onChange={e => { setUser(e.target.value); go('/'); }}><option value="visitor">Visitor</option><option value="staff">Staff</option></select></label></div>; };
const Shell = ({ children }) => <><PreviewBar /><header><Nav /></header><main>{children}</main></>;
const Home = () => <Shell><h1>Contoso Support</h1><Link to="/cases/new">Submit a case</Link></Shell>;
function Cases() {
  const [rows, setRows] = useState(null);
  useEffect(() => { const id = setTimeout(() => setRows(['CS-1']), 900); return () => clearTimeout(id); }, []);
  return <Shell><h1>Cases</h1>{rows ? rows.map(r => <Link key={r} to={'/cases/' + r}>{r} Printer offline</Link>) : <p>Loading cases</p>}</Shell>;
}
const Detail = () => <main><h1>CS-1</h1><p>Printer offline. Waiting on the customer.</p></main>;
function NewCase() {
  const [done, setDone] = useState(false);
  if (done) return <Shell><h1>Case submitted</h1><p>We will reply within a day.</p></Shell>;
  return <Shell><h1>Submit a case</h1><form onSubmit={e => { e.preventDefault(); setDone(true); }}><label>Subject <input name="subject" required /></label><button type="submit">Send case</button></form></Shell>;
}
const Orphan = () => <Shell><h1>Old page</h1></Shell>;
const Queue = () => <Shell><h1>Queue</h1></Shell>;
const App = () => <User.Provider value={useState('visitor')}><BrowserRouter><Routes>
  <Route path="/" element={<Home />} /><Route path="/cases" element={<Cases />} /><Route path="/cases/new" element={<NewCase />} />
  <Route path="/cases/CS-1" element={<Detail />} /><Route path="/orphan" element={<Orphan />} /><Route path="/queue" element={<Queue />} />
</Routes></BrowserRouter></User.Provider>;
createRoot(document.getElementById('root')).render(<App />);`);
  return root;
}

test('tasks are walked step by step in a real browser: a working task completes, a missing button stops it', { timeout: 240_000 }, async t => {
  const { buildSite } = await import('../site-build.mjs');
  const { siteContext } = await import('../browser-checks.mjs');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { runFlow, parseSteps } = require('../../../plugins/power-pages/scripts/lib/design-grade/flows.js');
  const { crawlSite } = require('../../../plugins/power-pages/scripts/lib/design-grade/navmap.js');
  const workDir = await supportSite(t);
  const built = await buildSite({ workDir, root: 'site' });
  assert.ok(built.ok, built.error);
  t.after(() => built.cleanup());
  const ctx = await siteContext({ distDir: built.distDir });
  t.after(() => ctx.close());
  const flow = (name, steps) => ({ key: name, name, start: '/', steps: parseSteps(steps, name).steps });
  const shots = [];
  const shot = async (_page, n) => { shots.push(n); return `shots/task-${n}.jpg`; };
  const ok = await runFlow(await ctx.newPage(), flow('Submit a case', [{ click: 'Submit a case' }, { fill: 'Subject', value: 'Printer offline' }, { click: 'Send case' }, { expect: 'Case submitted' }]), { baseUrl: 'https://eval.invalid', shot });
  assert.equal(ok.completed, true, JSON.stringify(ok.steps));
  assert.deepEqual([ok.clicks, ok.inputs, ok.pageChanges], [2, 1, 1]);
  assert.deepEqual(shots, [0, 1, 2, 3, 4], 'a screenshot after every step');
  assert.equal(ok.back.ok, true, JSON.stringify(ok.back));
  const stuck = await runFlow(await ctx.newPage(), flow('Track a case', [{ click: 'Cases' }, { click: 'Track case' }]), { baseUrl: 'https://eval.invalid' });
  assert.equal(stuck.completed, false);
  assert.equal(stuck.failedAt, 2);
  assert.match(stuck.steps[2].error, /No link or button named "Track case"/);

  const map = await crawlSite({ openPage: () => ctx.newPage(), baseUrl: 'https://eval.invalid' });
  assert.deepEqual(Object.keys(map.pages).sort(), ['/', '/cases', '/cases/CS-1', '/cases/new']);
  assert.deepEqual(map.pages['/cases'].nav, ['/']);
  assert.deepEqual(map.pages['/'].nav, ['#how', '/cases'], 'a menu link to a section of the page is a menu item, not a page');
  assert.ok(!map.pages['/#how'], 'section links are not crawled');
  assert.equal(map.pages['/cases/CS-1'].depth, 2);
  assert.deepEqual(map.pages['/cases/CS-1'].links, [], 'the late case list was read once it loaded');

  // The user switcher sits in an excluded preview bar; setup steps still reach it.
  await ctx.addInitScript(() => { const s = document.createElement('style'); s.id = 'design-eval-exclude'; s.textContent = '.preview-bar{display:none !important}'; document.addEventListener('DOMContentLoaded', () => document.head.appendChild(s)); });
  const setup = parseSteps([{ select: 'Preview user', value: 'Staff' }], 'Staff').steps;
  const staff = await runFlow(await ctx.newPage(), flow('Open the queue', [{ click: 'Staff queue' }, { expect: 'Queue' }]), { baseUrl: 'https://eval.invalid', setup });
  assert.equal(staff.completed, true, JSON.stringify(staff));
  const staffMap = await crawlSite({ openPage: () => ctx.newPage(), baseUrl: 'https://eval.invalid', setup });
  assert.ok(staffMap.pages['/queue'], 'the staff crawl finds staff-only pages');
  assert.equal(staffMap.pages['/cases'].redirectedTo, undefined, 'after the switch jumps home, the crawl returns to the page');
  const badSetup = parseSteps([{ select: 'Preview user', value: 'Nobody' }], 'Nobody').steps;
  const badMap = await crawlSite({ openPage: () => ctx.newPage(), baseUrl: 'https://eval.invalid', setup: badSetup });
  assert.deepEqual(Object.keys(badMap.pages), ['/'], 'nothing is crawled as a user the site never switched to');
  assert.match(badMap.pages['/'].error, /^user setup failed/);
  assert.deepEqual([badMap.pages['/'].links, badMap.pages['/'].nav], [[], []], "the default user's links are not recorded");
  const { runSetup } = require('../../../plugins/power-pages/scripts/lib/design-grade/flows.js');
  const back = await ctx.newPage();
  await back.goto('https://eval.invalid/cases');
  const landed = await runSetup(back, setup, { baseUrl: 'https://eval.invalid', returnTo: '/cases' });
  assert.equal(landed.landed, '/cases');
  assert.equal(await back.getByRole('link', { name: 'Staff queue' }).count(), 1, 'the user stays switched');
  const queueTask = await runFlow(await ctx.newPage(), { ...flow('Queue from cases', [{ click: 'Staff queue' }, { expect: 'Queue' }]), start: '/cases' }, { baseUrl: 'https://eval.invalid', setup });
  assert.equal(queueTask.steps[0].path, '/cases', 'a task starts where it says, even when the switch jumps home');
  assert.equal(queueTask.completed, true);
  const hidden = await ctx.newPage();
  await hidden.goto('https://eval.invalid/');
  assert.equal(await hidden.locator('.preview-bar').isVisible(), false, 'the preview bar stays hidden outside setup');
});

test('the design grade maps navigation: an unlinked page, a detail page without a way back, and a home-only menu item are found', { timeout: 300_000 }, async t => {
  const workDir = await supportSite(t);
  const evidenceDir = path.join(workDir, 'evidence');
  const routes = ['/', '/cases', '/cases/CS-1', '/orphan'].map(p => ({ path: p, requiredText: [] }));
  await gradeArtifacts({ contract: { site: { root: 'site', routes, design: {} } }, workDir, suiteDir: workDir, evidenceDir, design: { judge: fakeJudge(), model: 'm', reasoningEffort: 'medium' } });
  const evidence = JSON.parse(await readFile(path.join(evidenceDir, 'design-evidence.json'), 'utf8'));
  assert.ok(evidence.navigation[0].pages['/cases'], 'navigation map collected');
  const grade = JSON.parse(await readFile(path.join(evidenceDir, 'design-grade.json'), 'utf8'));
  const found = grade.issues.map(i => `${i.key} ${i.routes.join(',')}`);
  assert.ok(found.includes('NAV-01 /orphan'), found.join('\n'));
  assert.ok(found.includes('NAV-03 /cases/CS-1'), found.join('\n'));
  const menu = grade.issues.find(i => i.key === 'NAV-04');
  assert.ok(menu && menu.routes.includes('/'), found.join('\n'));
  assert.match(menu.summaries.map(x => x.text).join(' '), /the link to the "#how" section/, 'a menu item only the home page shows is found');
});

test('design-eval collection blocks writes while it loads pages; only a task on a local site may write to the site', { timeout: 120_000 }, async t => {
  const http = await import('node:http');
  const { chromium } = await import('playwright');
  const { createRequire } = await import('node:module');
  const { writeGuards, isLocalSite } = createRequire(import.meta.url)('../../../plugins/power-pages/skills/design-eval/scripts/collect.js');
  const writes = [];
  const html = `<!doctype html><title>Autosave</title><button onclick="fetch('/api/save',{method:'POST',body:'x'})">Save</button>
    <script>fetch('/api/draft', { method: 'POST', body: 'onload' }); fetch('/api/list');</script>`;
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') writes.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': req.url === '/' ? 'text/html' : 'application/json' });
    res.end(req.url === '/' ? html : '{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(isLocalSite(url), true);
  assert.equal(isLocalSite('https://contoso.powerappsportals.com'), false);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const guards = writeGuards(url);
  const capture = await guards.open(browser, { serviceWorkers: 'block' });
  const page = await capture.ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.click('button');
  await page.waitForTimeout(300);
  assert.deepEqual(writes, [], 'loading and clicking during a capture writes nothing');
  const task = await guards.open(browser, { serviceWorkers: 'block' });
  const taskPage = await task.ctx.newPage();
  await task.guard.allowWrites(async () => {
    await taskPage.goto(url, { waitUntil: 'networkidle' });
    await taskPage.click('button');
    await taskPage.waitForResponse(r => r.url().endsWith('/api/save'));
  });
  assert.deepEqual(writes.sort(), ['POST /api/draft', 'POST /api/save']);
  const summary = guards.summary();
  assert.equal(summary.blocked, 2);
  assert.equal(summary.taskWrites, 2);
  assert.deepEqual(summary.blockedSamples.map(s => `${s.method} ${new URL(s.url).pathname}`).sort(), ['POST /api/draft', 'POST /api/save']);
});
