'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const {
  BUILD_ORDERS, DEFAULT_BUILD_ORDER, EDIT_ITEM_STATUSES, PHASES_BY_BUILD_ORDER, PHONE_STAGES, SECTIONS, VERSION_FILE, applyStep, initState, loadState,
  normalizePreviewUrl, outputPath, save, setPhone, setSection, summarize, syncPlanToCurrentApp,
  writeEditProgress, editTempDir, prepareEditTempDir,
} = require('../app-docs');
const {
  createSkillDataModelFirst, createSkillExecution, createSkillWorkflow,
} = require('./helpers/create-skill');
const { phoneShellCss } = require('../lib/phone-shell');

// Most tests here exercise the screens-first plan, whose phases include the preview and the
// switch to real data. Data-model-first phase ordering is covered by its own contract tests.
const PHASES = PHASES_BY_BUILD_ORDER['screens-first'];
const SCREENS_FIRST = { buildOrder: 'screens-first' };

const scriptPath = path.resolve(__dirname, '..', 'app-docs.js');

function project(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

function seeded(root) {
  return save(root, initState(root, { appName: 'Field Inspections', dataPlatform: 'dataverse' }));
}

// Execute the script emitted into the real artifact across simulated navigations.
// Time advances only at timer ticks, so the production reload budget is tested without
// spending five minutes per case.
// `docs` is the folder the page was opened from. The create plan loads its version file from
// there; given the folder, a probe runs the real file app-docs.js wrote, and without it every
// probe fails, as in a browser that blocks file scripts, so the page uses the timed refresh.
// `focused: false` models a reader in another app, such as the terminal, with the page visible;
// `setFocused` moves them later without firing any event, as when focus returns straight into the
// cross-origin preview frame. `window.planRefreshBusy` is the page's own busy signal.
function refreshPage(html, href, {
  hidden = false, focused = true, storageUnavailable = false, navigationType = 'navigate', docs,
} = {}) {
  const script = html.match(/<script[^>]*id="planRefreshScript"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(script, 'the generated plan must include its refresh controller');
  const handlers = {};
  const intervals = [];
  const navigations = [];
  const message = { textContent: '' };
  const probes = [];
  let now = 100000;
  const loadProbe = (probe) => {
    probes.push(probe);
    const file = docs && path.join(docs, probe.src.split('?')[0]);
    if (!file || !fs.existsSync(file)) {
      probe.listeners.error();
      return;
    }
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
    probe.listeners.load();
  };
  const context = {
    URL,
    performance: { getEntriesByType: () => [{ type: navigationType }] },
    Date: { now: () => now },
    location: { href, replace: (fresh) => navigations.push(fresh) },
    document: {
      hidden,
      hasFocus: () => focused,
      addEventListener: (event, callback) => { handlers[event] = callback; },
      getElementById: (id) => id === 'refreshStatus' ? message : null,
      createElement: () => ({
        listeners: {},
        setAttribute() {},
        addEventListener(type, callback) { this.listeners[type] = callback; },
        remove() {},
      }),
      head: { appendChild: loadProbe },
    },
    window: { addEventListener: (event, callback) => { handlers[event] = callback; } },
    sessionStorage: storageUnavailable ? {
      getItem() { throw new Error('Storage unavailable'); },
      setItem() { throw new Error('Storage unavailable'); },
    } : {},
    setInterval: (callback) => intervals.push(callback),
  };
  vm.runInNewContext(script[1], context);
  return {
    intervals, navigations, handlers, message, probes, window: context.window,
    tick() { now += 10000; intervals.forEach((callback) => callback()); },
    setFocused(value) { focused = value; },
  };
}

test('create and edit plans bound unchanged reloads, even without browser storage', () => {
  for (const edit of [false, true]) {
    const root = project('docs-refresh-cap');
    try {
      const state = initState(root, { appName: 'App' });
      applyStep(state, { id: 'requirements', status: 'active', note: 'Working' });
      const render = () => {
        if (edit) return writeEditProgress(root, { status: 'active', note: 'Working' });
        return save(root, state) && outputPath(root);
      };
      let href = 'file:///app/docs/plan.html?keep=value#changes';
      for (let attempt = 0; attempt < 30; attempt += 1) {
        // Each render stamps a new generated time/nonce but makes no progress.
        state.updatedAt = new Date(attempt * 1000).toISOString();
        const page = refreshPage(fs.readFileSync(render(), 'utf8'), href, { storageUnavailable: true });
        page.tick();
        assert.equal(page.navigations.length, 1);
        href = page.navigations[0];
      }
      const paused = refreshPage(fs.readFileSync(render(), 'utf8'), href);
      assert.equal(paused.intervals.length, 0, 'an interrupted run must stop polling');
      assert.match(paused.message.textContent, /no new progress/);
      assert.equal(new URL(href).searchParams.get('keep'), 'value');
      assert.equal(new URL(href).hash, '#changes');
      const manual = refreshPage(fs.readFileSync(render(), 'utf8'), href, { navigationType: 'reload' });
      assert.equal(manual.intervals.length, 1, 'manual refresh renews the progress check');
      manual.tick();
      assert.equal(new URL(manual.navigations[0]).searchParams.get('planReloads'), '1',
        'browser reload starts a fresh budget even when the URL still carries the exhausted count');

      applyStep(state, { id: 'requirements', status: 'done' });
      applyStep(state, { id: 'architecture', status: 'active', note: 'Planning' });
      const changedFile = edit
        ? writeEditProgress(root, { status: 'active', phase: 'build', note: 'Building' })
        : save(root, state) && outputPath(root);
      const changed = refreshPage(fs.readFileSync(changedFile, 'utf8'), href);
      changed.tick();
      assert.equal(new URL(changed.navigations[0]).searchParams.get('planReloads'), '1',
        'real progress renews the budget');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('initial and between-phase plans keep polling within the unchanged-reload budget', () => {
  const root = project('docs-refresh-between-phases');
  try {
    const state = initState(root, { appName: 'App' });
    for (const betweenPhases of [false, true]) {
      if (betweenPhases) applyStep(state, { id: 'requirements', status: 'done' });
      save(root, state);
      const html = fs.readFileSync(outputPath(root), 'utf8');
      let href = 'file:///app/docs/plan.html';
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const page = refreshPage(html, href);
        page.tick();
        assert.equal(page.navigations.length, 1,
          `${betweenPhases ? 'between-phase' : 'initial'} plan must pick up the next update`);
        href = page.navigations[0];
      }
      assert.equal(refreshPage(html, href).intervals.length, 0,
        'a plan with no active phase must still stop if progress never changes');
      applyStep(state, { id: 'architecture', status: 'active', note: 'Planning' });
      save(root, state);
      const resumed = refreshPage(fs.readFileSync(outputPath(root), 'utf8'), href);
      resumed.tick();
      assert.equal(new URL(resumed.navigations[0]).searchParams.get('planReloads'), '1',
        'the next phase renews the budget');
      applyStep(state, { id: 'architecture', status: 'pending' });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('input gates, terminal plans and reader activity do not trigger automatic reloads', () => {
  const root = project('docs-refresh-states');
  try {
    const state = initState(root, { appName: 'App' });
    for (const edit of [false, true]) {
      for (const status of ['waiting', 'done', 'failed']) {
        applyStep(state, {
          id: 'requirements', status: status === 'waiting' ? 'active' : status,
          note: status === 'waiting' ? 'Gate 1 - awaiting your approval' : '',
        });
        if (!edit && status === 'done') {
          // Completing one phase is a between-phase snapshot, not a finished run.
          for (const phase of state.phases) applyStep(state, { id: phase.id, status: 'done' });
        }
        const file = edit
          ? writeEditProgress(root, { status, waiting: status === 'waiting' })
          : save(root, state) && outputPath(root);
        const html = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(html, /id="refreshPlan"/, 'use browser reload instead of a dedicated button');
        const page = refreshPage(html, 'file:///app/plan.html', { navigationType: 'reload' });
        assert.equal(page.intervals.length, 0, `${edit ? 'edit' : 'create'} ${status}`);
      }
    }
    applyStep(state, { id: 'requirements', status: 'active', note: 'Working' });
    save(root, state);
    const html = fs.readFileSync(outputPath(root), 'utf8');
    const hidden = refreshPage(html, 'file:///app/plan.html', { hidden: true });
    hidden.tick();
    assert.equal(hidden.navigations.length, 0);
    const reading = refreshPage(html, 'file:///app/plan.html');
    reading.handlers.pointerdown();
    reading.tick();
    assert.equal(reading.navigations.length, 0);
    reading.tick();
    reading.tick();
    assert.equal(reading.navigations.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('both plans reload only when they change, keep checking, and update for a reader who left', () => {
  // Each page loads the version file written beside it and reloads only on a change. Two earlier
  // rules left both pages stale until a manual reload, and this test pins their replacements:
  // polling stopped for good after 30 unchanged checks (75 s on the edit plan), and a recent
  // interaction held off the update even after the reader had gone to the terminal to answer.
  const root = project('docs-refresh-version');
  try {
    const state = initState(root, { appName: 'App', ...SCREENS_FIRST });
    const pages = [
      {
        name: 'create',
        write: (note, waiting) => {
          applyStep(state, { id: 'requirements', status: 'active', note: waiting ? `${note} - waiting for you` : note });
          save(root, state);
          return outputPath(root);
        },
      },
      {
        name: 'edit',
        write: (note, waiting) => writeEditProgress(root, { status: waiting ? 'waiting' : 'active', waiting, note }),
      },
    ];
    for (const { name, write } of pages) {
      const file = write('Working');
      const docs = path.dirname(file);
      const open = () => refreshPage(fs.readFileSync(file, 'utf8'), 'file:///app/plan.html', { docs });

      const idle = open();
      assert.match(idle.message.textContent, /Auto-refresh on: this page updates when the plan changes\./, name);
      for (let attempt = 0; attempt < 40; attempt += 1) idle.tick();
      assert.deepEqual(idle.navigations, [], `${name}: an unchanged plan never reloads`);
      assert.equal(idle.probes.length, 41, `${name}: checks continue past the old 30-check stop`);
      assert.match(idle.message.textContent, /No new progress for a while\. Still checking/, name);
      write('Next step');
      idle.tick();
      assert.equal(idle.navigations.length, 1, `${name}: a change long after the last one still shows`);

      write('Approve the plan', true);
      const gate = open();
      assert.match(gate.message.textContent, /Waiting for your input\. This page updates when the run continues\./, name);
      gate.tick();
      assert.deepEqual(gate.navigations, [], `${name}: waiting is not a change`);
      write('Building');
      gate.tick();
      assert.equal(gate.navigations.length, 1, `${name}: the check that finds the change reloads at once`);

      // A reader who just used the page holds the reload off; one who has since gone to another app
      // does not, because nothing they are doing here can be interrupted.
      write('Step one');
      const reading = open();
      reading.handlers.pointerdown();
      write('Step two');
      // Check without moving the clock: a tick is longer than the edit plan's quiet window.
      reading.handlers.focus();
      assert.deepEqual(reading.navigations, [], `${name}: a reader using the page is not interrupted`);
      write('Step three');
      const elsewhere = refreshPage(fs.readFileSync(file, 'utf8'), 'file:///app/plan.html', { docs, focused: false });
      elsewhere.handlers.pointerdown();
      write('Step four');
      elsewhere.tick();
      assert.equal(elsewhere.navigations.length, 1, `${name}: a reader in the terminal gets the update`);

      // Coming back to the page checks at once rather than on the next tick.
      write('Step five');
      const back = open();
      write('Step six');
      back.handlers.visibilitychange();
      assert.equal(back.navigations.length, 1, `${name}: returning to the page shows the change`);

      // A reader can come back straight into the live preview frame: no event reaches this page,
      // and the pointer resting on the frame is the only sign they are using it. A change made
      // while they were away still shows on their return, but once back, the next change waits
      // until they stop rather than reloading the preview under them.
      write('Step seven');
      const preview = open();
      preview.window.planRefreshBusy = () => true;
      preview.setFocused(false);
      preview.tick();
      write('Step eight');
      preview.setFocused(true);
      preview.tick();
      assert.equal(preview.navigations.length, 1, `${name}: a change made while away shows on return`);
      const using = open();
      using.window.planRefreshBusy = () => true;
      using.setFocused(false);
      using.tick();
      using.setFocused(true);
      using.tick();
      write('Step nine');
      using.tick();
      assert.deepEqual(using.navigations, [], `${name}: a reader back in the preview is not interrupted`);
      using.window.planRefreshBusy = () => false;
      using.tick();
      assert.equal(using.navigations.length, 1, `${name}: the change shows once they stop`);

      // A browser that cannot load the version file gets the timed refresh, which pauses at gates.
      write('Approve again', true);
      const blocked = refreshPage(fs.readFileSync(file, 'utf8'), 'file:///app/plan.html');
      assert.equal(blocked.intervals.length, 0, name);
      assert.match(blocked.message.textContent, /paused while waiting for input/, name);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('init creates docs/ with a plan that carries its own brand mark', () => {
  const root = project('docs-init');
  seeded(root);
  assert.ok(fs.existsSync(path.join(root, 'docs', 'create-app-plan.html')));

  // The mark is inlined rather than copied beside the page. The plan is opened over file://,
  // where the origin is opaque, so a CSP `img-src 'self'` would not reliably match a sibling -
  // and inlining also makes the plan a single shareable file rather than a folder.
  assert.ok(!fs.existsSync(path.join(root, 'docs', 'power-apps-icon.svg')),
    'no sibling asset should be written');
  const html = fs.readFileSync(outputPath(root), 'utf8');
  assert.match(html, /<img class="logo" id="brandLogo" src="data:image\/svg\+xml;base64,/);
});

test('a resumed run keeps the progress already recorded', () => {
  const root = project('docs-resume');
  seeded(root);
  save(root, applyStep(loadState(root), { id: 'requirements', status: 'done' }));

  // init must be safe to call again; it must not reset completed phases.
  const again = initState(root, { appName: 'Field Inspections' });
  assert.equal(again.phases.find((p) => p.id === 'requirements').status, 'done');
});

test('only one phase can be in progress at a time', () => {
  const root = project('docs-active');
  const state = initState(root, { appName: 'App' });
  applyStep(state, { id: 'requirements', status: 'active' });
  applyStep(state, { id: 'architecture', status: 'active' });

  assert.equal(state.phases.find((p) => p.id === 'requirements').status, 'done');
  assert.equal(state.phases.filter((p) => p.status === 'active').length, 1);
});

test('skipped phases leave the percentage honest', () => {
  const root = project('docs-skip');
  const state = initState(root, { appName: 'App', ...SCREENS_FIRST });
  // A connector-only app skips both Dataverse phases; they must not count as outstanding
  // work or the plan would never reach 100%.
  applyStep(state, { id: 'data-model', status: 'skipped' });
  applyStep(state, { id: 'dataverse', status: 'skipped' });
  for (const phase of state.phases.filter((p) => p.status !== 'skipped')) {
    applyStep(state, { id: phase.id, status: 'done' });
  }

  const summary = summarize(state);
  assert.equal(summary.total, PHASES.length - 2);
  assert.equal(summary.percent, 100);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.settled, true, 'a finished plan must stop reloading itself');
});

test('a failed phase settles the page and is counted', () => {
  const root = project('docs-fail');
  const state = initState(root, { appName: 'App' });
  applyStep(state, { id: 'scaffold', status: 'failed' });
  const summary = summarize(state);
  assert.equal(summary.failed, 1);
  assert.equal(summary.settled, true);
});

test('a note does not outlive the status it was written with', () => {
  const root = project('docs-note');
  const state = initState(root, { appName: 'App' });

  // How the gate protocol actually runs: open with an "awaiting" note, close with a bare
  // --status done. The note used to stick, so an approved gate kept asking for approval.
  applyStep(state, { id: 'architecture', status: 'active', note: 'Architecture gate - awaiting your approval' });
  applyStep(state, { id: 'architecture', status: 'done' });
  const architecture = state.phases.find((phase) => phase.id === 'architecture');
  assert.equal(architecture.status, 'done');
  assert.equal(architecture.note, '', 'the awaiting-approval note must not survive approval');

  // An explicit note on the closing call is kept.
  applyStep(state, { id: 'data-model', status: 'active', note: 'Data model gate - awaiting your approval' });
  applyStep(state, { id: 'data-model', status: 'done', note: 'Data model gate - 6 tables approved' });
  assert.equal(state.phases.find((p) => p.id === 'data-model').note, 'Data model gate - 6 tables approved');

  // A repeated status keeps its note, so progress updates survive a refresh.
  applyStep(state, { id: 'screens', status: 'active', note: '3 of 12 screens built' });
  applyStep(state, { id: 'screens', status: 'active' });
  assert.equal(state.phases.find((p) => p.id === 'screens').note, '3 of 12 screens built');

  // Opening the next phase auto-closes the live one, and the note goes with that status too.
  // A gate left open on its awaiting note otherwise kept asking for approval on a phase the plan
  // already showed as done.
  applyStep(state, { id: 'screen-plan', status: 'active', note: 'Screen graph gate - awaiting your approval' });
  applyStep(state, { id: 'screens', status: 'active' });
  const screenPlan = state.phases.find((p) => p.id === 'screen-plan');
  assert.equal(screenPlan.status, 'done');
  assert.equal(screenPlan.note, '', 'an auto-closed phase must not keep its awaiting note');
});

test('the skill closes every gate with a fresh note', () => {
  const skill = createSkillWorkflow();
  const body = skill.slice(skill.indexOf('\n### Step '));
  // Clearing on status change means a gate closed without a note simply goes blank, which is
  // correct but less useful than saying it was approved.
  for (const gate of ['screen-plan', 'preview', 'architecture', 'data-model']) {
    const closes = [...body.matchAll(new RegExp(`step --id ${gate} --status done([^\n]*)`, 'g'))];
    assert.ok(closes.length > 0, `${gate} must be closed somewhere`);
    for (const [, rest] of closes) {
      assert.match(rest, /--note /, `${gate} is closed without a note`);
    }
  }
});

test('the trust report is written as soon as the gate it depends on closes', () => {
  const skill = createSkillWorkflow();
  const body = skill.slice(skill.indexOf('\n### Step '));

  // The tab told the user it would fill after the architecture gate while the skill only wrote
  // it once capabilities were wired, so it sat empty for most of the run. A proposed pass lands
  // with the architecture gate (Step 10.9) and Step 13.1 finalises it.
  const writes = [...body.matchAll(/set --section trust[^\n]*--state (proposed|approved)/g)].map((m) => m[1]);
  assert.deepEqual(writes, ['proposed', 'approved'],
    'trust must be proposed at the gate that settles capabilities, then approved once wired');

  const proposedAt = body.indexOf('set --section trust');
  const gate1Close = body.indexOf('step --id architecture --status done');
  assert.ok(gate1Close !== -1 && proposedAt > gate1Close, 'the first pass belongs with the architecture gate batch');
});

test('sections merge so a later step can add to an earlier one', () => {
  const root = project('docs-sections');
  const state = initState(root, { appName: 'App' });
  setSection(state, 'environment', { displayName: 'Contoso Dev' });
  setSection(state, 'environment', { publisherPrefix: 'cr8142a' });

  assert.deepEqual(state.sections.environment, {
    displayName: 'Contoso Dev', publisherPrefix: 'cr8142a',
  });
});

test('unknown phases, statuses and sections are rejected by name', () => {
  const state = initState(project('docs-reject'), { appName: 'App', ...SCREENS_FIRST });
  assert.throws(() => applyStep(state, { id: 'nope', status: 'done' }), /Unknown phase 'nope'/);
  assert.throws(() => applyStep(state, { id: 'requirements', status: 'nope' }), /Unknown status 'nope'/);
  assert.throws(() => setSection(state, 'nope', {}), /Unknown section 'nope'/);
  assert.throws(() => setSection(state, 'environment', ['a']), /must be a JSON object/);
  assert.ok(SECTIONS.has('dataModel'));
  assert.deepEqual(state.phases.map((p) => p.id), PHASES.map((p) => p.id),
    'a rejected step must not change the phase list');
});

test('each build order seeds its own phases, and a plan keeps the order it started with', (t) => {
  const root = project('docs-build-order');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(BUILD_ORDERS, ['screens-first', 'data-model-first']);

  const screensFirst = initState(root, { appName: 'App', buildOrder: 'screens-first' });
  assert.equal(screensFirst.buildOrder, 'screens-first');
  assert.deepEqual(screensFirst.phases.map((p) => p.id), PHASES.map((p) => p.id));
  assert.equal(summarize(screensFirst).buildOrder, 'screens-first', '`show` reports the order');

  const dataModelFirst = initState(project('docs-build-order-dmf'), { appName: 'App', buildOrder: 'data-model-first' });
  assert.deepEqual(dataModelFirst.phases.map((p) => p.id),
    PHASES_BY_BUILD_ORDER['data-model-first'].map((p) => p.id));
  // The data model is approved before any screen is planned in this order.
  const ids = dataModelFirst.phases.map((p) => p.id);
  assert.ok(ids.indexOf('data-model') < ids.indexOf('screen-plan'));
  assert.ok(!ids.includes('preview') && !ids.includes('wiring'));

  assert.throws(() => initState(project('docs-build-order-bad'), { buildOrder: 'sideways' }),
    /Unknown build order 'sideways'/);

  // A continuation re-runs `init`; it must keep the recorded order and its progress even if the
  // caller names the other one.
  save(root, screensFirst);
  const resumed = initState(root, { appName: 'App', buildOrder: 'data-model-first' });
  assert.equal(resumed.buildOrder, 'screens-first');

  // The phases of the other order are rejected by name rather than spliced into this plan.
  assert.throws(() => applyStep(dataModelFirst, { id: 'preview', status: 'active' }), /Unknown phase 'preview'/);
});

test('a plan written before build orders existed reads as data model first', (t) => {
  const root = project('docs-legacy-phases');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(DEFAULT_BUILD_ORDER, 'data-model-first');

  // Every plan from before build orders came from the data-model-first workflow and recorded no
  // `buildOrder`. It must keep resolving its own phases, and nothing from screens first.
  const legacy = initState(root, { appName: 'Legacy', buildOrder: 'data-model-first' });
  delete legacy.buildOrder;
  save(root, legacy);

  const resumed = initState(root, { appName: 'Legacy' });
  assert.equal(resumed.buildOrder, undefined, 'init hands back the stored plan unchanged');
  assert.equal(summarize(resumed).buildOrder, 'data-model-first');
  applyStep(resumed, { id: 'architecture', status: 'active' });
  assert.throws(() => applyStep(resumed, { id: 'wiring', status: 'active' }), /Unknown phase 'wiring'/);

  // A phase this order gained since the plan was written is still restored where it runs.
  resumed.phases = resumed.phases.filter((p) => p.id !== 'design');
  applyStep(resumed, { id: 'design', status: 'pending' });
  assert.deepEqual(resumed.phases.map((p) => p.id),
    PHASES_BY_BUILD_ORDER['data-model-first'].map((p) => p.id));
});

test('init takes the build order from the CLI and from the seed file', (t) => {
  const root = project('docs-build-order-cli');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'init', '--app-name', 'App', '--build-order', 'screens-first',
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(loadState(root).buildOrder, 'screens-first');

  const seeded = project('docs-build-order-seed');
  t.after(() => fs.rmSync(seeded, { recursive: true, force: true }));
  const seed = path.join(seeded, 'plan-init.json');
  fs.writeFileSync(seed, JSON.stringify({ appName: "Dave's Rounds", dataPlatform: 'unknown', buildOrder: 'data-model-first' }));
  const fromFile = spawnSync(process.execPath, [scriptPath, '--working-dir', seeded, 'init', '--json-file', seed],
    { encoding: 'utf8' });
  assert.equal(fromFile.status, 0, fromFile.stderr);
  assert.equal(loadState(seeded).buildOrder, 'data-model-first');
});

test('a missing phase is restored to its exact place in a plan already in run order', () => {
  const state = initState(project('docs-missing-phase'), { appName: 'App', ...SCREENS_FIRST });
  state.phases = state.phases.filter((p) => p.id !== 'preview' && p.id !== 'wiring');

  applyStep(state, { id: 'wiring', status: 'pending' });
  applyStep(state, { id: 'preview', status: 'pending' });
  assert.deepEqual(state.phases.map((p) => p.id), PHASES.map((p) => p.id));
  for (const id of ['preview', 'wiring']) {
    const phase = state.phases.find((p) => p.id === id);
    assert.equal(phase.status, 'pending');
    assert.equal(phase.note, '');
  }
});

test('captured choices reach the rendered page', () => {
  const root = project('docs-render');
  const state = initState(root, { appName: 'Field Inspections', dataPlatform: 'dataverse' });
  setSection(state, 'environment', { displayName: 'Contoso Dev', publisherPrefix: 'cr8142a' });
  setSection(state, 'dataModel', { mermaid: 'erDiagram\n  A ||--o{ B : has', tables: [{ name: 'cr8142a_inspection', action: 'create' }] });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  for (const value of ['Contoso Dev', 'cr8142a_inspection', 'erDiagram', 'tab-datamodel']) {
    assert.ok(html.includes(value), `missing ${value}`);
  }
  assert.doesNotMatch(html, /__[A-Z][A-Z0-9_]*__/, 'no placeholder may survive rendering');
});

test('a hostile note cannot break out of the JSON script block', () => {
  const root = project('docs-xss');
  const state = initState(root, { appName: 'App' });
  applyStep(state, { id: 'requirements', status: 'done', note: '</script><img src=x onerror=alert(1)>' });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  assert.doesNotMatch(html, /<\/script><img/);
  assert.match(html, /u003c\/script/);
});

test('the CLI refuses a step before init and reports the reason', () => {
  const root = project('docs-cli');
  const early = spawnSync(process.execPath, [scriptPath, '--working-dir', root, 'step', '--id', 'requirements', '--status', 'done'], { encoding: 'utf8' });
  assert.equal(early.status, 1);
  assert.match(early.stderr, /run `init` first/);

  spawnSync(process.execPath, [scriptPath, '--working-dir', root, '--app-name', 'App', 'init'], { encoding: 'utf8' });
  const set = spawnSync(process.execPath, [scriptPath, '--working-dir', root, 'set', '--section', 'auth', '--json', '{"status":"skipped"}'], { encoding: 'utf8' });
  assert.equal(set.status, 0, set.stderr);
  assert.equal(JSON.parse(set.stdout.trim()).section, 'auth');
});

test('edit temp paths are stable, private, and reject redirected namespaces', (t) => {
  const root = project('docs-edit-temp');
  const directory = prepareEditTempDir(root);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  assert.equal(prepareEditTempDir(root), directory, 'separate invocations must reuse the namespace');
  assert.equal(fs.lstatSync(directory).isSymbolicLink(), false);
  if (process.platform !== 'win32') {
    assert.equal(path.basename(path.dirname(directory)), `power-platform-mobile-app-uid-${process.getuid()}`,
      'shared POSIX temp roots need one private parent per user');
    assert.equal(fs.statSync(directory).mode & 0o077, 0, 'project namespace must be owner-only');
    assert.equal(fs.statSync(path.dirname(directory)).mode & 0o077, 0,
      'stable parent namespace must be owner-only');
  }

  const redirectedTarget = project('docs-edit-temp-target');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.symlinkSync(redirectedTarget, directory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => prepareEditTempDir(root), /Refusing unsafe temporary directory/);
  fs.rmSync(directory, { force: true });
  fs.rmSync(redirectedTarget, { recursive: true, force: true });
});

test('edit progress renders each operation state and settles when work completes', (t) => {
  const root = project('docs-edit-progress');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  const progress = writeEditProgress(root, {
    phase: 'planning',
    note: 'Waiting for your approval',
    waiting: true,
    changes: [
      {
        kind: 'data-model',
        title: 'Add inspection evidence',
        detail: 'Introduce a child table for captured evidence.',
        rationale: 'Evidence needs its own lifecycle and can contain multiple files per inspection.',
        dataModel: {
          tables: [
            {
              name: 'Inspection',
              columns: [{ name: 'inspectionid', type: 'guid', primaryKey: true }],
            },
            {
              name: 'Evidence',
              columns: [
                { name: 'evidenceid', type: 'guid', primaryKey: true },
                { name: 'inspectionid', type: 'guid', foreignKey: true },
              ],
            },
          ],
          relationships: [
            {
              from: 'Inspection',
              to: 'Evidence',
              cardinality: 'one-to-many',
              label: 'contains',
            },
          ],
        },
      },
      {
        kind: 'screen',
        title: 'Add inspection detail',
        detail: 'Introduce a detail route for each inspection.',
        rationale: 'Inspectors need one place to review findings and open captured evidence.',
        screenGraph: {
          screens: [
            { id: 'list', name: 'Inspections', route: '/inspections' },
            { id: 'detail', name: 'Inspection detail', route: '/inspections/[id]' },
          ],
          edges: [{ from: 'list', to: 'detail', label: 'Select inspection' }],
        },
      },
    ],
    items: [
      { id: 'inspect', label: 'Inspect app', status: 'done' },
      { id: 'approve', label: 'Approve changes', status: 'waiting', note: 'Review the plan delta' },
      { id: 'screens', label: 'Update screens', status: 'pending' },
    ],
  });
  assert.ok(fs.existsSync(progress));
  const html = fs.readFileSync(progress, 'utf8');
  assert.match(html, /Mobile app edit plan/);
  assert.match(html, /data-tab="changes"/);
  assert.match(html, /data-tab="steps"/);
  assert.match(html, /Add inspection detail/);
  assert.match(html, /Why this matters:/);
  assert.match(html, /Evidence needs its own lifecycle/);
  assert.match(html, /class="diagram-canvas" role="img" aria-label="Proposed data model diagram"/);
  assert.match(html, /<pre>erDiagram/);
  assert.match(html, /Inspection \|\|--o\{ Evidence : &quot;contains&quot;/);
  assert.match(html, /aria-label="Proposed screen navigation graph"/);
  assert.match(html, /<pre>flowchart LR/);
  assert.match(html, /S_list --&gt;\|&quot;Select inspection&quot;\| S_detail/);
  assert.match(html, /mermaid@11\.17\.2/);
  assert.match(html, /window\.mermaid\.render/);
  assert.doesNotMatch(html, /<pre class="change-diagram">/);
  assert.match(html, /AI-generated content may be incorrect/);
  assert.match(html, /class="device-rail"/);
  assert.match(html, /Waiting for approval/);
  assert.match(html, /The phone preview follows the current edit step/);
  assert.doesNotMatch(html, /Scan to test the changes/);
  assert.match(html, /Waiting for your input/);
  assert.ok(
    html.indexOf('class="input-banner"') < html.indexOf('<div class="shell">'),
    'the pill must sit outside both tab panels so it stays visible on Build steps',
  );
  assert.match(html, /position:fixed;top:calc\(var\(--topbar-h, 65px\) \+ 13px\);right:24px/);
  assert.match(html, /id="inputBannerClose"/);
  assert.match(html, /class="item done" data-item-id="inspect"/);
  assert.match(html, /class="item waiting" data-item-id="approve"/);
  assert.match(html, /1 of 3 operations complete/);
  assert.match(html, /aria-valuenow="33"/);
  assert.equal(refreshPage(html, 'file:///app/edit.html').intervals.length, 0,
    'waiting for approval must pause polling');
  assert.match(html, /sessionStorage\.setItem\(STORE_SCROLL/);
  assert.match(html, /sessionStorage\.getItem\(STORE_SCROLL/);
  assert.match(html, /window\.scrollTo\(0, savedScroll\)/);
  assert.match(html, /Waiting for your approval/);

  seeded(root);
  const state = loadState(root);
  setPhone(state, {
    stage: 'qr',
    qrImage: 'data:image/png;base64,iVBORw0KGgo=',
    qrUrl: 'exp://192.168.1.4:8081',
  });
  save(root, state);
  writeEditProgress(root, {
    phase: 'done',
    status: 'done',
    note: 'Edit verified',
    devicePreviewReady: true,
    items: [
      { id: 'inspect', label: 'Inspect app', status: 'done' },
      { id: 'approve', label: 'Approve changes', status: 'done' },
      { id: 'screens', label: 'Update screens', status: 'done' },
    ],
  });
  const completedHtml = fs.readFileSync(progress, 'utf8');
  assert.equal(refreshPage(completedHtml, 'file:///app/edit.html').intervals.length, 0,
    'completed edits must stop polling');
  assert.match(completedHtml, /sessionStorage\.getItem\(STORE_SCROLL/);
  assert.match(completedHtml, /window\.scrollTo\(0, savedScroll\)/);
  assert.match(completedHtml, /Scan to test the changes/);
  assert.match(completedHtml, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(completedHtml, /exp:\/\/192\.168\.1\.4:8081/);
  assert.match(completedHtml, /Edits hot-reload onto the device/);
  assert.match(completedHtml, /Open Power Apps Mobile Preview and scan this code/);
  assert.match(completedHtml, /apps\.apple\.com/);
  assert.match(completedHtml, /play\.google\.com/);
  assert.doesNotMatch(completedHtml, /pill-phase">done</);

  writeEditProgress(root, {
    phase: 'done',
    status: 'done',
    note: 'Edit verified without a current device preview',
    devicePreviewReady: false,
    items: [
      { id: 'inspect', label: 'Inspect app', status: 'done' },
      { id: 'approve', label: 'Approve changes', status: 'done' },
      { id: 'screens', label: 'Update screens', status: 'done' },
    ],
  });
  const unavailableHtml = fs.readFileSync(progress, 'utf8');
  assert.match(unavailableHtml, /Device preview unavailable/);
  assert.doesNotMatch(unavailableHtml, /Scan to test the changes/);
  assert.doesNotMatch(unavailableHtml, /data:image\/png;base64,iVBORw0KGgo=/);

  fs.mkdirSync(path.join(root, 'modules/bridge'), { recursive: true });
  fs.writeFileSync(path.join(root, 'modules/bridge/expo-module.config.json'), '{"platforms":["android"]}');
  fs.writeFileSync(path.join(root, 'modules/bridge/package.json'), '{"name":"bridge","version":"1.0.0","private":true}');
  for (const modules of [['bridge'], ['missing']]) {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      powerAppsCustomNative: { schemaVersion: 1, packages: {}, modules },
    }));
    for (const devicePreviewReady of [false, true]) {
      writeEditProgress(root, { phase: 'done', status: 'done', devicePreviewReady, items: [] });
      const customHtml = fs.readFileSync(progress, 'utf8');
      assert.doesNotMatch(customHtml, /Scan to test the changes|exp:\/\/192\.168\.1\.4|apps\.apple\.com|play\.google\.com|Open Power Apps Mobile Preview|Metro did not provide a QR code/);
      if (modules[0] === 'bridge') {
        assert.match(customHtml, /Custom development client required/);
        assert.match(customHtml, /Build and install a development client containing the approved native integrations/);
      } else {
        assert.match(customHtml, /Custom native integration needs reconciliation/);
        assert.match(customHtml, /Reconcile with \/add-native-library/);
      }
    }
  }
  syncPlanToCurrentApp(root, { summary: 'Switch to a custom client' });
  const phone = loadState(root).phone;
  assert.notEqual(phone.stage, 'qr');
  assert.equal(phone.qrImage, undefined);
  assert.equal(phone.qrUrl, undefined);
  assert.doesNotMatch(fs.readFileSync(outputPath(root), 'utf8'), /exp:\/\/192\.168\.1\.4/);

  assert.ok(EDIT_ITEM_STATUSES.has('waiting'));
  assert.throws(() => writeEditProgress(root, {
    items: [{ id: 'inspect', label: 'Inspect app', status: 'unknown' }],
  }), /Unknown progress item status/);
  assert.throws(() => writeEditProgress(root, {
    status: 'pending',
    items: [{ id: 'inspect', label: 'Inspect app', status: 'pending' }],
  }), /Unknown edit progress status/);
  assert.throws(() => writeEditProgress(root, {
    changes: [{ detail: 'Missing title' }],
  }), /requires a title/);
  assert.throws(() => writeEditProgress(root, {
    changes: [{ title: 'Missing rationale', kind: 'general' }],
  }), /requires a rationale/);
  assert.throws(() => writeEditProgress(root, {
    changes: [{
      title: 'Disconnected screens',
      rationale: 'Add a detail route.',
      kind: 'screen',
      screenGraph: {
        screens: [{ id: 'list', name: 'List' }, { id: 'detail', name: 'Detail' }],
        edges: [],
      },
    }],
  }), /requires navigation edges/);
  assert.throws(() => writeEditProgress(root, {
    changes: [{
      title: 'Raw diagram',
      rationale: 'Structured data must remain the source of truth.',
      kind: 'screen',
      mermaid: 'flowchart LR\nA --> B',
      screenGraph: {
        screens: [{ id: 'a', name: 'A' }],
      },
    }],
  }), /cannot carry raw diagram or Mermaid source/);
  for (const cardinality of ['constructor', '__proto__']) {
    assert.throws(() => writeEditProgress(root, {
      changes: [{
        title: 'Invalid relationship',
        rationale: 'Only allowlisted relationship shapes can render.',
        kind: 'data-model',
        dataModel: {
          tables: [{ name: 'A' }, { name: 'B' }],
          relationships: [{ from: 'A', to: 'B', cardinality }],
        },
      }],
    }), /Unknown data-model relationship cardinality/);
  }
  assert.throws(() => writeEditProgress(root, {
    changes: [{
      title: 'Nested raw diagram',
      rationale: 'Structured data must remain the source of truth.',
      kind: 'data-model',
      dataModel: {
        mermaid: 'erDiagram\nA ||--o{ B : contains',
        tables: [{ name: 'A' }],
      },
    }],
  }), /cannot carry raw diagram or Mermaid source/);
});

test('coarse progress follows the top-level phase when rows are omitted', (t) => {
  const root = project('docs-coarse-phase');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));

  const progress = writeEditProgress(root, {
    phase: 'approval',
    status: 'waiting',
    waiting: true,
    note: 'Waiting for approval of the proposed changes.',
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /class="item done" data-item-id="inspect"/);
  assert.match(html, /class="item waiting" data-item-id="plan"/);
  assert.doesNotMatch(html, /class="item active" data-item-id="inspect"/);
  assert.match(html, /1 of 5 operations complete/);
});

test('failed fallback progress marks the failed phase and skips later phases', (t) => {
  const root = project('docs-coarse-failed');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));

  const progress = writeEditProgress(root, {
    phase: 'verification',
    status: 'failed',
    note: 'Verification failed.',
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /class="item done" data-item-id="inspect"/);
  assert.match(html, /class="item done" data-item-id="plan"/);
  assert.match(html, /class="item done" data-item-id="apply"/);
  assert.match(html, /class="item failed" data-item-id="verify"/);
  assert.match(html, /class="item skipped" data-item-id="preview"/);
  assert.doesNotMatch(html, /class="item active" data-item-id="inspect"/);
});

test('explicit coarse progress preserves skipped operations', (t) => {
  const root = project('docs-explicit-coarse');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  const progress = writeEditProgress(root, {
    phase: 'verification',
    status: 'active',
    items: [
      { id: 'inspect', label: 'Inspect', status: 'done' },
      { id: 'plan', label: 'Plan', status: 'done' },
      { id: 'apply', label: 'Apply', status: 'skipped' },
      { id: 'verify', label: 'Verify', status: 'active' },
      { id: 'preview', label: 'Preview', status: 'skipped' },
    ],
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /class="item skipped" data-item-id="apply"/);
  assert.match(html, /class="item active" data-item-id="verify"/);
  assert.match(html, /class="item skipped" data-item-id="preview"/);
  assert.doesNotMatch(html, /class="item done" data-item-id="apply"/);
});

test('the device preview follows the active checklist operation', (t) => {
  const root = project('docs-device-phase');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));

  const progress = writeEditProgress(root, {
    phase: 'preview',
    status: 'active',
    items: [
      { id: 'inspect', label: 'Inspect the current app', status: 'done' },
      { id: 'plan', label: 'Plan the requested changes', status: 'done' },
      { id: 'apply', label: 'Apply the approved changes', status: 'done' },
      { id: 'verify', label: 'Verify the edited app', status: 'done' },
      { id: 'preview', label: 'Refresh the preview and app plan', status: 'active' },
    ],
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /Refreshing your preview/);
  assert.match(html, /The live preview and app plan are being updated/);
  assert.doesNotMatch(html, /Applying your changes/);
});

test('edit progress embeds preview screens and links to the full HTML', (t) => {
  const root = project('docs-device-screens');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  const preview = '<!doctype html><html><head><style>.screen{display:none}</style></head>'
    + '<body><button data-screen="screen-home">Home</button>'
    + '<div class="phone"><div class="screen" id="screen-home">Home screen</div></div></body></html>';
  fs.writeFileSync(path.join(root, 'preview.html'), preview);
  const state = initState(root, { appName: 'Field Readings' });
  save(root, setPhone(state, {
    stage: 'screens',
    previewHtml: preview,
    previewHref: '../preview.html',
  }));

  const progress = writeEditProgress(root, {
    phase: 'preview',
    status: 'active',
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /id="devicePreviewFrame"/);
  assert.match(html, /var phonePreviewHtml = /);
  assert.match(html, /Home screen/);
  assert.match(html, /Open screens full size/);
  assert.match(html, /file:\/\/.*preview\.html/);
  assert.match(html, /id="previousScreen"/);
  assert.doesNotMatch(html, /Scan to test the changes/);
});

test('embedded preview skips the untouched starter home when real screens exist', (t) => {
  const root = project('docs-preview-starter-home');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  seeded(root);
  const state = loadState(root);
  setPhone(state, {
    stage: 'screens',
    previewHtml: '<div class="screen" id="screen-home">'
      + '<h1>Power Apps Standalone</h1>'
      + '<p>Build your first screen by connecting data sources</p></div>'
      + '<div class="screen" id="screen-readings"><h1>Field Readings</h1></div>',
  });
  save(root, state);

  const progress = writeEditProgress(root, {
    phase: 'preview',
    status: 'active',
    items: [
      { id: 'inspect', label: 'Inspect', status: 'done' },
      { id: 'plan', label: 'Plan', status: 'done' },
      { id: 'apply', label: 'Apply', status: 'done' },
      { id: 'verify', label: 'Verify', status: 'done' },
      { id: 'preview', label: 'Preview', status: 'active' },
    ],
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /var appScreens = screens\.filter/);
  assert.match(html, /Build your first screen by connecting data sources/);
  assert.match(html, /if \(appScreens\.length\) screens = appScreens/);
});

test('the final QR replaces embedded screens and adds mobile app downloads', (t) => {
  const root = project('docs-device-qr');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.expo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'preview.html'), '<div class="screen">Preview</div>');
  fs.writeFileSync(path.join(root, '.expo', 'metro-qr.png'), 'qr');
  const state = initState(root, { appName: 'Field Readings' });
  setPhone(state, {
    stage: 'screens',
    previewHtml: '<div class="screen">Preview</div>',
    previewHref: '../preview.html',
  });
  setPhone(state, {
    stage: 'qr',
    qrImage: 'data:image/png;base64,aW1hZ2U=',
    qrHref: '../.expo/metro-qr.png',
    qrUrl: 'exp://192.0.2.1:8081',
  });
  save(root, state);

  const progress = writeEditProgress(root, {
    phase: 'done',
    status: 'done',
    devicePreviewReady: true,
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /Scan to test the changes/);
  assert.doesNotMatch(html, /id="devicePreviewFrame"/);
  assert.match(html, /Open screens full size/);
  assert.match(html, /Open QR code full size/);
  assert.match(html, /Download Power Apps Mobile Preview/);
  assert.match(html, /App Store/);
  assert.match(html, /Google Play/);
  assert.match(html, /5 of 5 operations complete/);
});

test('screen diagram labels keep Expo dynamic route segments', () => {
  // Expo file-based routing names dynamic segments `[id]`, so these brackets are the
  // common case in a screen graph rather than an edge case. Dropping them rewrote the
  // route the maker reads (`/inspections/[id]` became `/inspections/ id`), so the
  // characters are escaped with Mermaid entity codes and must survive to the source.
  const root = project('docs-edit-routes');
  const progress = writeEditProgress(root, {
    changes: [{
      title: 'Add the inspection detail route',
      rationale: 'Inspectors open one record before capturing evidence against it.',
      kind: 'screen',
      screenGraph: {
        screens: [
          { id: 'list', name: 'Inspections', route: '/inspections' },
          { id: 'detail', name: 'Inspection detail', route: '/inspections/[id]' },
        ],
        edges: [{ from: 'list', to: 'detail', label: 'select {row}' }],
      },
    }],
  });
  const html = fs.readFileSync(progress, 'utf8');
  assert.match(html, /\/inspections\/#91;id#93;/);
  assert.match(html, /select #123;row#125;/);
  assert.doesNotMatch(html, /\/inspections\/ id/);
});

test('data-model diagrams do not invent columns when schema details are unknown', () => {
  const root = project('docs-data-model-unknown-columns');
  const progress = writeEditProgress(root, {
    changes: [{
      kind: 'data-model',
      title: 'Reuse account data',
      rationale: 'Use the existing account table.',
      dataModel: {
        tables: [{ logicalName: 'account' }],
      },
    }],
  });
  const html = fs.readFileSync(progress, 'utf8');

  assert.match(html, /account \{\n\n  \}/);
  assert.doesNotMatch(html, /string id PK/);
});

test('diagram node IDs remain distinct when normalized names collide', () => {
  const root = project('docs-edit-id-collisions');
  const progress = writeEditProgress(root, {
    changes: [
      {
        title: 'Connect colliding routes',
        rationale: 'Both routes must remain visible as separate screens.',
        kind: 'screen',
        screenGraph: {
          screens: [
            { name: 'Hyphen route', route: '/a-b' },
            { name: 'Slash route', route: '/a/b' },
          ],
          edges: [{ from: '/a-b', to: '/a/b' }],
        },
      },
      {
        title: 'Relate colliding table names',
        rationale: 'Both tables must remain visible as separate entities.',
        kind: 'data-model',
        dataModel: {
          tables: [{ name: 'a-b' }, { name: 'a/b' }],
          relationships: [{ from: 'a-b', to: 'a/b', cardinality: 'one-to-many' }],
        },
      },
    ],
  });
  const html = fs.readFileSync(progress, 'utf8');
  assert.match(html, /S__a_b\[&quot;Hyphen route · \/a-b&quot;\]/);
  assert.match(html, /S__a_b_2\[&quot;Slash route · \/a\/b&quot;\]/);
  assert.match(html, /S__a_b --&gt; S__a_b_2/);
  assert.match(html, /a_b \{/);
  assert.match(html, /a_b_2 \{/);
  assert.match(html, /a_b \|\|--o\{ a_b_2/);
});

test('edit progress is published atomically for the auto-refreshing browser', () => {
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.match(source, /publishAtomic\(filePath, html\);/);
  assert.doesNotMatch(source, /fs\.writeFileSync\(filePath, html/);
});

test('plan sync creates an inferred full snapshot and replaces changed sections', () => {
  const root = project('docs-edit-sync');
  const inferred = syncPlanToCurrentApp(root, {
    appName: 'Survey app',
    dataPlatform: 'dataverse',
    summary: 'Plan inferred from existing app state because no prior create-run plan was present.',
    sections: {
      architecture: {
        dataPlatform: 'dataverse',
        nativeCapabilities: [{ name: 'camera', reason: 'Capture evidence' }],
        connectors: [{ name: 'Office 365 Users', reason: 'Resolve inspectors' }],
      },
      dataModel: { tables: [{ logicalName: 'contoso_survey', status: 'reuse' }] },
      screens: { navigation: 'tabs', list: [{ name: 'Surveys', route: '/surveys' }] },
      design: { direction: 'Field utility', palette: [] },
    },
  });
  assert.equal(inferred, outputPath(root));
  const state = loadState(root);
  assert.equal(state.sections.requirements.source, 'existing app state');
  assert.equal(state.sectionStates.requirements, 'approved');
  assert.equal(state.sections.architecture.connectors[0].name, 'Office 365 Users');
  assert.equal(state.sections.dataModel.tables[0].logicalName, 'contoso_survey');
  assert.equal(state.sections.screens.list[0].route, '/surveys');
  assert.equal(summarize(state).percent, 100, 'an imported existing app must not look unbuilt');

  syncPlanToCurrentApp(root, {
    summary: 'Replaced the surveys screen with survey detail.',
    sections: {
      screens: { navigation: 'stack', list: [{ name: 'Survey detail', route: '/surveys/[id]' }] },
    },
  });
  const updated = loadState(root);
  assert.deepEqual(updated.sections.screens.list, [
    { name: 'Survey detail', route: '/surveys/[id]' },
  ]);
  assert.equal(updated.sections.architecture.connectors[0].name, 'Office 365 Users',
    'unsupplied sections must remain intact');
  assert.deepEqual(updated.lastEdit.sections, ['screens']);

  const empty = project('docs-edit-sync-empty');
  assert.throws(() => syncPlanToCurrentApp(empty, { summary: 'Generic shell' }),
    /requires structured current-app sections/);
});

test('edit progress and plan sync CLI commands consume JSON files', (t) => {
  const root = project('docs-edit-cli');
  t.after(() => fs.rmSync(editTempDir(root), { recursive: true, force: true }));
  const progressPayload = path.join(root, 'progress.json');
  fs.writeFileSync(progressPayload, JSON.stringify({
    phase: 'verifying',
    status: 'active',
    note: 'Running TypeScript',
    items: [{ id: 'verify', label: 'Verify app', status: 'active' }],
  }));
  const progress = spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'progress', '--json-file', progressPayload,
  ], { encoding: 'utf8' });
  assert.equal(progress.status, 0, progress.stderr);
  assert.match(fs.readFileSync(path.join(editTempDir(root), 'edit-app-progress.html'), 'utf8'),
    /Running TypeScript/);

  const syncPayload = path.join(root, 'sync.json');
  fs.writeFileSync(syncPayload, JSON.stringify({
    appName: 'Imported app',
    dataPlatform: 'connector-only',
    sections: {
      architecture: {
        dataPlatform: 'connector-only',
        nativeCapabilities: [],
        connectors: [{ name: 'SharePoint', reason: 'Existing list data' }],
      },
      screens: { navigation: 'tabs', list: [{ name: 'Home', route: '/' }] },
    },
  }));
  const sync = spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'sync', '--json-file', syncPayload,
  ], { encoding: 'utf8' });
  assert.equal(sync.status, 0, sync.stderr);
  assert.equal(loadState(root).sections.architecture.connectors[0].name, 'SharePoint');
});

test('edit-app wires progress, imported-app inference, and final plan sync into the workflow', () => {
  const skill = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'skills', 'edit-app', 'SKILL.md'), 'utf8',
  ).replace(/\r\n/g, '\n');
  const previewSkill = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'skills', 'preview-screens', 'SKILL.md'), 'utf8',
  ).replace(/\r\n/g, '\n');
  assert.match(skill, /progress \\\n\s+--json-file '<edit-temp-dir>\/edit-app-progress\.json'/);
  assert.match(skill, /--working-dir '<working_dir>' temp/);
  assert.match(skill, /user's OS temp directory/);
  assert.match(skill, /top-level `changes` array/);
  assert.match(skill, /every entry requires `kind`, `title`, `rationale`/);
  assert.match(skill, /"dataModel": \{/);
  assert.match(skill, /"screenGraph": \{/);
  assert.match(skill, /Do not hand-author Mermaid source/);
  assert.match(skill, /validated normalized contract[\s\S]*updated screen graph/);
  assert.match(skill, /Do not open or focus it during `\/edit-app`/);
  assert.match(skill, /Claim the plan was updated only when the final sync succeeded/);
  assert.match(skill, /living plan refresh failed and include that concern/);
  assert.match(skill, /set `approve: waiting`/i);
  assert.match(skill, /set `verify: active`/i);
  assert.match(skill, /`sync-plan: active`/);
  assert.match(skill, /Inferred current-state baseline/);
  assert.match(skill, /routes\/layouts[\s\S]*generated[\s\S]*src\/native\/[\s\S]*brand\/token/);
  const step4 = skill.slice(skill.indexOf('### Step 4'), skill.indexOf('### Step 5'));
  assert.doesNotMatch(step4, /app-docs\.js sync --json-file/);
  assert.match(step4, /keep `docs\/create-app-plan\.html` unchanged until Step 8 verifies/);
  assert.match(skill, /Step 8[\s\S]*scripts\/app-docs\.js" --working-dir '<working_dir>' sync/);
  assert.match(skill, /\/create-mobile-app` Step 12/);
  assert.match(skill, /MOBILE_APP_ORCHESTRATING=1/);
  assert.match(skill, /MOBILE_APP_EMBED_PREVIEW=1/);
  assert.match(previewSkill, /\| `MOBILE_APP_EMBED_PREVIEW=1` \| Print the link and stop/);
  assert.doesNotMatch(previewSkill, /\| `MOBILE_APP_ORCHESTRATING=1` \|/);
  assert.match(previewSkill, /untouched template `app\/\(app\)\/home\.tsx`/);
  assert.match(previewSkill, /Keep it when it is the only visible screen/);
  assert.match(skill, /phone --stage screens[\s\S]*--preview-file '<working_dir>\/preview\.html'/);
  assert.match(skill, /without opening a separate browser page/);
  assert.match(skill, /phone --stage qr/);
  assert.match(skill, /custom-invalid`.*skip the entire Preview handoff[\s\S]*?devicePreviewReady: false[\s\S]*?Only for `nativeBuild: standard`[\s\S]*?phone --stage qr/);
  assert.match(skill, /replaces the screen carousel with the same QR code/);
  assert.match(skill, /App Store and Google Play/);
  assert.match(skill, /Run the final\s+`progress` write with `devicePreviewReady: true` after this command succeeds/);
  assert.doesNotMatch(skill, /If `native-app-plan\.md` is missing → STOP/);
  assert.match(skill, /devicePreviewReady: false[\s\S]*earlier run/);
  assert.match(skill, /`--plan-only`[\s\S]*mark `save-plan: done`[\s\S]*publish one final progress/);
  assert.match(skill, /Keep `docs\/create-app-plan\.html` unchanged because it describes the current app/);
  assert.match(skill, /Every branch that ends the workflow must publish a terminal progress write/);
  assert.match(skill, /configuration-only request[\s\S]*`configure-insights` checklist row/);
  assert.match(skill, /planning-phase handoff[\s\S]*validated proposal was returned to the owning workflow/);
  assert.match(skill, /When exactly one session is live, reuse it/);
  assert.match(skill, /do not run `npm run dev`/);
  assert.match(skill, /When several sessions are live[\s\S]*Do not start another server/);
  const tempAllocation = skill.indexOf('Immediately run the edit documentation protocol');
  const inferredPlanSync = skill.indexOf('Create `<edit-temp-dir>/app-plan-sync.json`');
  assert.ok(tempAllocation > -1 && tempAllocation < inferredPlanSync);
  assert.ok(step4.indexOf('If this is `--plan-only`') < step4.indexOf('For an implementation run'),
    'plan-only must return before implementation work begins');
});

test('the phone CLI carries the full preview, including shared CSS, without rewriting screens', (t) => {
  const root = project('docs-phone-preview');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  seeded(root);
  const preview = '<!doctype html><html><head><style>:root{--brand:#0078d4}.card{display:flex}</style>'
    + '</head><body><div class="screen" id="products">Products</div>'
    + '<div class="screen" id="detail">Detail</div></body></html>';
  const previewPath = path.join(root, 'preview.html');
  fs.writeFileSync(previewPath, preview);
  const result = spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'phone', '--stage', 'screens', '--preview-file', previewPath,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(loadState(root).phone.previewHtml, preview);
  assert.equal(loadState(root).phone.previewHref, '../preview.html');
  const html = fs.readFileSync(outputPath(root), 'utf8');
  const phone = JSON.parse(html.match(/<script id="phoneData" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(phone.previewHtml, preview);
  assert.equal(phone.previewHref, '../preview.html');
});

test('replacing a full preview with legacy screens cannot leave stale markup selected', (t) => {
  const root = project('docs-phone-source');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = initState(root, { appName: 'Screens' });
  const screens = [{ name: 'Products', html: '<div>Products</div>' }];
  setPhone(state, { stage: 'screens', previewHtml: '<div class="screen">Old</div>' });
  setPhone(state, { screens });
  assert.equal(state.phone.previewHtml, undefined);
  assert.deepEqual(state.phone.screens, screens);
  setPhone(state, { previewHtml: '<div class="screen">New</div>' });
  assert.deepEqual(state.phone.screens, []);
  assert.match(state.phone.previewHtml, /New/);
});

test('the phone CLI rejects conflicting or empty preview inputs without changing the plan', (t) => {
  const root = project('docs-phone-input');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  seeded(root);
  const previewPath = path.join(root, '_plan_preview.html');
  fs.writeFileSync(previewPath, ' \n');
  const previous = loadState(root);
  const run = (...args) => spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'phone', '--stage', 'screens', ...args,
  ], { encoding: 'utf8' });
  const empty = run('--preview-file', previewPath);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /preview HTML is empty/);
  const conflicting = run('--preview-file', previewPath, '--screens-file', 'unused.json');
  assert.equal(conflicting.status, 1);
  assert.match(conflicting.stderr, /not both/);
  const missing = run('--preview-file');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /requires an HTML file path/);
  assert.deepEqual(loadState(root), previous);
});

test('the data model tab carries the power-pages colour vocabulary', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // Same three-state legend power-pages uses, so a reader moving between the two plugins
  // reads the same colours: new = accent blue, extended = warn orange, reused = pass green.
  for (const marker of [
    'status-new', 'status-modified', 'status-reused',
    'key-PK', 'key-FK', 'type-chip', 'col-table',
    'er-legend', 'erCompactBtn',
  ]) {
    assert.ok(template.includes(marker), `missing ${marker}`);
  }
  assert.match(template, /#0078d4/);
  assert.match(template, /#ca5010/);
  assert.match(template, /#107c10/);
});

test('erDiagram source strips characters that would abort the mermaid parse', () => {
  const root = project('docs-er');
  const state = initState(root, { appName: 'App' });
  // "Yes/No" is a real Dataverse type name and its slash is invalid in an ATTRIBUTE_WORD;
  // one bad column must not blank the whole diagram.
  setSection(state, 'dataModel', {
    tables: [{
      logicalName: 'cr8142a_inspection',
      status: 'new',
      columns: [{ logicalName: 'cr8142a_flag', type: 'Yes/No', key: 'PK' }],
    }],
  });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  // The raw value still appears in the data block; the sanitiser runs at diagram build time.
  assert.match(html, /Yes\/No/);
  assert.match(html, /replace\(\/\[\^A-Za-z0-9_\]\/g, '_'\)/);
});

test('table action verbs from the plan map onto the three visual states', () => {
  const root = project('docs-alias');
  const state = initState(root, { appName: 'App' });
  setSection(state, 'dataModel', {
    tables: [
      { logicalName: 'a', action: 'create' },
      { logicalName: 'b', action: 'reuse' },
      { logicalName: 'c', action: 'extend' },
    ],
  });
  save(root, state);
  const html = fs.readFileSync(outputPath(root), 'utf8');
  // native-app-plan.md says create/reuse/extend; the page says new/reused/modified.
  assert.match(html, /STATUS_ALIAS/);
  assert.match(html, /create: 'new'/);
  assert.match(html, /extend: 'modified'/);
  assert.match(html, /reuse: 'reused'/);
});

test('nav icons come from blocks that actually render', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  const icons = [...template.matchAll(/<span class="nav-icon">&#(\d+);<\/span>/g)].map((m) => Number(m[1]));
  assert.ok(icons.length >= 6, 'every tab needs an icon');

  // U+2610 BALLOT BOX and U+2637 TRIGRAM FOR EARTH shipped once and rendered as a missing
  // glyph in common Segoe UI stacks. Keep icons inside Geometric Shapes (U+25A0-U+25FF) or
  // the Dingbats/Misc-Symbols characters already proven in the power-pages plans.
  const PROVEN = new Set([0x2600, 0x270E]);
  for (const code of icons) {
    const geometric = code >= 0x25a0 && code <= 0x25ff;
    assert.ok(geometric || PROVEN.has(code), `U+${code.toString(16).toUpperCase()} is not a proven glyph`);
  }
  assert.equal(icons.includes(0x2610), false, 'BALLOT BOX does not render');
  assert.equal(icons.includes(0x2637), false, 'TRIGRAM FOR EARTH does not render');
});

test('an ordinary question raises the banner, not just an approval gate', () => {
  const root = project('docs-waiting');
  const state = initState(root, { appName: 'App' });

  // The first real prompt is the Step 2b setup questions, long before any section is proposed.
  // Matching only /awaiting/ missed it, so the page looked busy while the run was blocked.
  applyStep(state, { id: 'requirements', status: 'active', note: 'Waiting for your answers to the setup questions' });
  assert.equal(summarize(state).awaitingInput, 'Waiting for your answers to the setup questions');

  // A gate's own wording still works.
  applyStep(state, { id: 'architecture', status: 'active', note: 'Architecture gate - awaiting your approval' });
  assert.match(summarize(state).awaitingInput, /awaiting your approval/);

  // Answering clears it, because the note does not outlive its status.
  applyStep(state, { id: 'architecture', status: 'done' });
  assert.equal(summarize(state).awaitingInput, '');

  // An active phase that is merely working must not raise it.
  applyStep(state, { id: 'screens', status: 'active', note: '3 of 12 screens built' });
  assert.equal(summarize(state).awaitingInput, '');
});

test('the plan opens with the brief already recorded, because its only question came first', () => {
  const skill = createSkillWorkflow();
  // The setup question (Step 2) is the run's first and is asked before the plan exists, so no
  // banner can be raised for it. The plan therefore opens at Step 3 with requirements done, and
  // a later `requirements --status active` would re-open a question nobody is being asked.
  const step3 = skill.slice(skill.indexOf('### Step 3 '), skill.indexOf('### Step 4 '));
  const initAt = step3.indexOf('init --json-file');
  const doneAt = step3.search(/step --id requirements --status done --note "/);
  assert.ok(initAt !== -1 && doneAt > initAt, 'Step 3 creates the plan, then records the brief as done');
  assert.doesNotMatch(skill, /step --id requirements --status active/);
});

test('a failed run says so, because that is the last thing the page will ever show', () => {
  const root = project('docs-failed');
  const state = initState(root, { appName: 'Field App' });
  applyStep(state, { id: 'scaffold', status: 'failed' });

  // A failure sets `settled`, which stops the self-refresh - so whatever the page says at that
  // moment is what the user is left looking at. It used to read "Waiting to start" and
  // "Preparing to build", hiding the failure exactly when refreshes stopped.
  const summary = summarize(state);
  assert.equal(summary.failed, 1);
  assert.equal(summary.settled, true);
  assert.match(summary.currentTitle, /^Stopped — /);
  assert.match(summary.currentTitle, /Bring the app online/);
  assert.match(summary.narrative, /stopped during "Bring the app online"\./);
  assert.doesNotMatch(summary.narrative, /Preparing to build/);
});

test('the narrative names the live phase without bending its title into a sentence', () => {
  const root = project('docs-narrative');
  const state = applyStep(initState(root, { appName: 'App' }), { id: 'data-model', status: 'active' });
  assert.equal(summarize(state).narrative, 'In progress: Design the data model. Tables, columns, and relationships.');
});

test('the topbar shows the approved data platform, not the placeholder init was given', () => {
  const root = project('docs-platform');
  let state = initState(root, { appName: 'App', dataPlatform: 'unknown' });
  // `init` runs at Step 2b, before the platform is chosen, and nothing updates the top-level
  // value - so the pill read "Data: unknown" for the whole run. Before the architecture gate it
  // says so in words.
  save(root, state);
  let html = fs.readFileSync(outputPath(root), 'utf8');
  assert.match(html, /Data: not decided yet/);

  state = setSection(state, 'architecture', { dataPlatform: 'Dataverse + connectors' }, 'approved');
  save(root, state);
  html = fs.readFileSync(outputPath(root), 'utf8');
  assert.match(html, /Data: Dataverse \+ connectors/);
  assert.doesNotMatch(html, /Data: unknown/);
});

test('a section nobody is asked to approve does not raise the waiting banner', () => {
  const root = project('docs-trust-banner');
  let state = initState(root, { appName: 'App' });
  // `trust` is written `proposed` at the architecture gate and only finalised at Step 13, but no
  // gate asks the user to answer for it. Treating it as a gate held the banner up for most of the
  // run.
  state = setSection(state, 'trust', { permissions: [] }, 'proposed');
  assert.equal(summarize(state).awaitingInput, '');

  // A section that really is a gate still raises it.
  state = setSection(state, 'dataModel', { tables: [] }, 'proposed');
  assert.match(summarize(state).awaitingInput, /Review the data model/);
});

test('the skill records creation failures without mutating routing exits', () => {
  for (const [order, skill] of [
    ['screens-first', createSkillWorkflow()],
    ['data-model-first', createSkillDataModelFirst()],
  ]) {
    // `failed` settles the page, which stops the self-refresh. Listing the value without ever
    // issuing it left the last phase `active`, so a terminal STOP produced a plan that reloaded
    // forever reporting work in progress on a run that had ended.
    assert.match(skill, /step --id <phase> --status failed/, order);
    assert.match(skill, /Mark the active creation phase `failed` before stopping on a creation error/, order);
    assert.match(skill, /Step 0 routing exits leave existing creation history untouched/, order);

    // And nothing may switch the protocol off: the plan is how an abandoned run explains itself.
    assert.doesNotMatch(skill, /Skip the protocol entirely when/, order);
    assert.match(skill, /No argument switches this protocol off/, order);
  }
});

test('an editor link survives a path containing ?, # or %', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-url-#1 100% Done-'));
  fs.writeFileSync(path.join(root, 'native-app-plan.md'), '# plan\n');
  save(root, initState(root, { appName: 'App' }));

  const summary = JSON.parse(
    fs.readFileSync(outputPath(root), 'utf8')
      .match(/<script id="summaryData" type="application\/json">([\s\S]*?)<\/script>/)[1],
  );

  // encodeURI keeps `/` as a separator but leaves `?` and `#` alone, and both are legal in a
  // POSIX path. Unescaped, `/tmp/app#1/plan.md` parses as pathname `/tmp/app` with the rest a
  // fragment, so the editor opens nothing.
  assert.doesNotMatch(summary.planDocEditorHref, /#(?!23)/, 'a # must be percent-encoded');
  const pathname = new URL(summary.planDocEditorHref).pathname;
  assert.match(pathname, /native-app-plan\.md$/, 'the whole path must survive into the URL');

  // A literal `%` starts an escape, so `100% Done` would be an invalid sequence if it were left
  // alone. Decoding must give back exactly the path on disk, in the forward-slashed, rooted form
  // the VS Code URL handler expects.
  assert.match(summary.planDocEditorHref, /100%25%20Done/, 'a literal % must be percent-encoded');
  const onDisk = path.join(root, 'native-app-plan.md').replace(/\\/g, '/');
  assert.equal(decodeURIComponent(pathname), onDisk.startsWith('/') ? onDisk : `/${onDisk}`);
});

test('the skill records a skipped design step instead of leaving it open', () => {
  const skill = createSkillWorkflow();
  const design = skill.slice(skill.indexOf('### Step 9 — Design system'), skill.indexOf('### Step 9.2 '));

  // `--no-design` returns before the `done` call. Opening the phase on that branch left it
  // active through the architecture gate, until opening the next phase auto-closed it as
  // done - reporting a design system that was never built.
  const skipAt = design.indexOf('step --id design --status skipped');
  const openAt = design.indexOf('step --id design --status active');
  assert.ok(skipAt !== -1, 'the skip branch must record itself');
  assert.ok(openAt !== -1, 'the real path must open the phase');
  assert.ok(skipAt < openAt, 'the skip branch comes first, so the phase is only opened when used');
});

test('nested skills are handed the orchestration flag, not just told about it', () => {
  const skill = createSkillWorkflow();
  // `/design-system` and its style picker gate every browser opener on this variable. Asserting
  // it was set without passing it made those guards dead code: the nested skill saw a standalone
  // run and opened tabs over the build plan anyway.
  const invocation = skill.slice(skill.indexOf('Invoke skill: /design-system'));
  const block = invocation.slice(0, invocation.indexOf('```'));
  assert.match(block, /Environment:\s*\n\s*CODE_APPS_NATIVE_ORCHESTRATING=1/,
    'the invocation must pass the flag the guards read');
});

test('a section still proposed between two gates does not read as a question', () => {
  const root = project('docs-between-gates');
  const state = initState(root, { appName: 'Field Readings', ...SCREENS_FIRST });

  // `screens` is proposed at the screen graph gate and stays proposed while the planner writes
  // the per-screen specs into it. Once the graph was approved the plan therefore showed "Review
  // the screen plan, then answer in your terminal" while the planner was busy and nobody had been
  // asked anything.
  setSection(state, 'screens', { list: [] }, 'proposed');

  applyStep(state, { id: 'screen-plan', status: 'active', note: 'Screen graph gate - awaiting your approval' });
  assert.match(summarize(state).awaitingInput, /awaiting your approval/);

  applyStep(state, { id: 'screen-plan', status: 'active', note: 'Screen graph approved - writing per-screen specs' });
  assert.equal(summarize(state).awaitingInput, '', 'a progress note means the run is working, not waiting');

  // The next question comes from a later gate, and it is that gate's note the banner shows.
  applyStep(state, { id: 'preview', status: 'active', note: 'Preview gate - awaiting your answer' });
  assert.match(summarize(state).awaitingInput, /Preview gate/);
});

test('a gate that forgets its note is still not silent', () => {
  const root = project('docs-gate-no-note');
  const state = initState(root, { appName: 'App' });
  // The note is the authority, but a proposed section with nothing said about it is the safety
  // net - otherwise a skill that proposes a section and omits the note blocks in silence.
  setSection(state, 'dataModel', { tables: [] }, 'proposed');
  applyStep(state, { id: 'data-model', status: 'active' });
  assert.match(summarize(state).awaitingInput, /Review the data model/);
});

test('every step that blocks on the user says so in the plan', () => {
  const skill = createSkillWorkflow();
  const lines = skill.split('\n');

  const headings = [];
  lines.forEach((line, i) => {
    const m = /^### Step ([0-9a-z.]+) /.exec(line);
    if (m) headings.push([i, m[1]]);
  });
  const stepAt = (i) => {
    let name = '(preamble)';
    for (const [pos, id] of headings) {
      if (pos <= i) name = id; else break;
    }
    return name;
  };

  // Derived from the skill, not listed here. A hard-coded list is what let Step 7 ship asking
  // for an app registration with no phase open at all - the plan showed nothing in progress
  // while the run was blocked, and the test passed because 7 was not on the list.
  const asks = new Set();
  const raises = new Set();
  lines.forEach((line, i) => {
    if (line.includes('AskUserQuestion')) asks.add(stepAt(i));
    if (/--status active[^\n]*--note "[^"]*(?:[Ww]aiting for|awaiting)/.test(line)) raises.add(stepAt(i));
  });
  asks.delete('(preamble)');

  // Step 0 (the build order) and Step 2 ask before `init` runs at Step 3, so there is no plan
  // to raise a banner on. Step 17 is the closing menu, checked separately below.
  const EXEMPT = new Set(['0', '2', '17']);
  const silent = [...asks].filter((step) => !raises.has(step) && !EXEMPT.has(step)).sort();
  assert.deepEqual(silent, [], 'these steps ask the user but never raise the waiting banner');

  // The exemption must stay true: the plan is created at Step 3, after the setup question.
  assert.match(skill, /### Step 3 [\s\S]{0,1600}init --json-file/, 'the plan is created at Step 3');

  // Every named gate has a row in the build-plan protocol's gate table, with the phase it
  // raises. A gate missing from the table once shipped with no banner at all, and an earlier
  // version opened planning on "approval gates ahead" with no gate ever raising its own note.
  for (const [gate, id] of [['Screen graph', 'screen-plan'], ['Preview', 'preview'], ['Architecture', 'architecture'], ['Data model', 'data-model']]) {
    assert.match(skill, new RegExp(`^\\| ${gate}[^|]*\\| [^|]+\\| \`${id}\` \\|`, 'm'), `${gate} gate has no row in the gate table`);
  }

  // Step 17's menu is not a gate. The build has finished and the plan has settled, so
  // re-opening a phase there would restart the reload loop.
  assert.ok(!raises.has('17'), 'the closing menu must not re-open a phase');
  assert.match(skill, /Do \*\*not\*\* re-open the `run` phase/);
});

test('each phase opens before its first step does any work', () => {
  const skill = createSkillWorkflow();
  assert.match(skill, /^DOCS="\$\{PLUGIN_ROOT\}\/scripts\/app-docs\.js"$/m);
  const lines = skill.split('\n');

  // With no phase open the plan reads "Waiting to start". An earlier version opened `dataverse`
  // only after its tables were created, and `screens` at the end of the first screen wave - so
  // the two longest stretches of the run showed nothing in progress.
  // Gate phases are opened where their gate is raised, which the blocking-step test checks
  // through the gate table. Requirements' work (Steps 2 and 2b) finishes before the plan exists,
  // so the plan records it as done at Step 3, which the test above checks.
  const OPENED_AT = {};
  for (const phase of PHASES) {
    if (/gate/i.test(phase.skillSteps) || phase.id === 'requirements') continue;
    const step = OPENED_AT[phase.id] || phase.skillSteps.split(/[,\s]+/)[0];
    const start = lines.findIndex((line) => line.startsWith(`### Step ${step} `));
    assert.ok(start >= 0, `no heading for Step ${step}`);
    const next = lines.findIndex((line, i) => i > start && line.startsWith('### '));
    const opens = lines.findIndex((line, i) => i > start && i < next
      && line.includes(`step --id ${phase.id} --status active`));
    assert.ok(opens > 0, `'${phase.id}' is not opened in Step ${step}, where its work starts`);

    // Nothing runs before it: every code block above the call is the plan's own, or the JSON it
    // is given.
    let fence = null;
    for (let i = start; i < opens; i += 1) {
      const marker = /^\s*```(\w*)/.exec(lines[i]);
      if (marker) { fence = fence === null ? marker[1] : null; continue; }
      if (fence === null || fence === 'json' || !lines[i].trim()) continue;
      // `$DOCS` is how a block names app-docs.js once it has assigned it.
      assert.match(lines[i], /app-docs\.js|^\s*node "\$DOCS" |^\s*#/,
        `Step ${step} runs \`${lines[i].trim().slice(0, 60)}\` before opening '${phase.id}'`);
    }
  }
});

test('a stopped plan names the failed phase by id, and a resume reopens it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-docs-resume-'));
  let state = initState(root, { appName: 'Resume', dataPlatform: 'dataverse' });
  state = applyStep(state, { id: 'scaffold', status: 'failed', note: 'npm install failed' });
  assert.equal(summarize(state).failedPhase, 'scaffold');
  assert.equal(summarize(state).settled, true);

  // Reopening is what takes the plan out of its stopped state, so it reloads again.
  state = applyStep(state, { id: 'scaffold', status: 'active' });
  assert.equal(summarize(state).failedPhase, '');
  assert.equal(summarize(state).settled, false);

  const skill = createSkillWorkflow();
  const resume = skill.slice(skill.indexOf('### Step 0 '), skill.indexOf('### Step 1 '));
  assert.match(resume, /step --id <failedPhase> --status active/);
  assert.match(resume, /docs\/create-app-plan\.html/, 'a resume skips 2b, so it must reopen the plan');
  assert.match(resume, /Reopen the build plan only after continuation approval/);
  assert.match(resume, /failedPhase` matching the approved continuation/);
  assert.ok(
    resume.indexOf('return without entering Step 1 or modifying creation progress')
      < resume.indexOf('step --id <failedPhase> --status active'),
    'Existing-app routing must return before reopening a creation phase',
  );
});

test('every waiting note is taken down by the step that set it', () => {
  const skill = createSkillWorkflow();
  const calls = [...skill.matchAll(/step --id ([a-z-]+) --status ([a-z]+)([^\n]*)/g)].map((m) => ({
    phase: m[1],
    status: m[2],
    waiting: /--note "[^"]*(?:[Ww]aiting for|awaiting)/.test(m[3]),
  }));

  // A note does not outlive its status, so any later call on the same phase clears it. What
  // must not happen is a phase left waiting with nothing after it.
  for (let i = 0; i < calls.length; i += 1) {
    if (!calls[i].waiting) continue;
    const cleared = calls.slice(i + 1).some((c) => c.phase === calls[i].phase);
    assert.ok(cleared, `'${calls[i].phase}' is left waiting with no later call to take it down`);
  }
});

test('phase order matches the order the skill actually runs them', () => {
  const order = PHASES.map((phase) => phase.id);
  const at = (id) => order.indexOf(id);

  // The preview-first order. These two lists drifted apart once before, and because the test
  // agreed with the stale list it stayed green while a completed "Bring the app online" rendered
  // above three still-pending gates.
  assert.deepEqual(order, [
    'requirements', 'scaffold', 'screen-plan', 'screens', 'preview', 'design', 'architecture',
    'data-model', 'auth', 'dataverse', 'capabilities', 'wiring', 'run',
  ]);
  // Sample-data previews run in Power Apps Mobile Preview's no-auth mode without a client ID, so
  // Entra ID sign-in waits until Phase B Step 11 (after architecture/connectors are approved).
  assert.ok(at('preview') < at('auth') && at('auth') < at('dataverse'), 'sign-in is configured after preview and before Dataverse wiring');

  assert.ok(at('requirements') < at('scaffold'), 'the brief is confirmed before anything is built');
  assert.ok(at('scaffold') < at('screens'), 'the project exists before screens are written into it');
  assert.ok(at('screen-plan') < at('screens'), 'screens are built from the approved screen graph');
  assert.ok(at('screens') < at('preview'), 'the preview shows screens that already exist');
  for (const later of ['design', 'architecture', 'data-model', 'dataverse', 'capabilities']) {
    assert.ok(at('preview') < at(later), `the user sees the app before ${later} is settled`);
  }
  assert.ok(at('data-model') < at('dataverse'), 'tables are approved before they are created');
  assert.ok(at('architecture') < at('capabilities'), 'capabilities are wired once approved');
  assert.ok(at('dataverse') < at('wiring'), 'generated services exist before sample data is swapped out');
  assert.ok(at('capabilities') < at('wiring'), 'connectors exist before sample data is swapped out');
  assert.equal(order[order.length - 1], 'run', 'running on a device is the last thing that happens');
});

test('phase order is derived from where the skill actually runs each step', () => {
  // The pairwise assertions above encode intent, but they were written by hand and once
  // agreed with a stale PHASES list while contradicting the skill. This check takes the
  // order from SKILL.md itself, using the `step --id` transition calls rather than the
  // `skillSteps` metadata: the metadata records which steps a phase spans, and those spans
  // legitimately interleave (setup's background install is collected long after discovery
  // starts), whereas the transition calls are the moments the plan actually advances.
  // The build-plan protocol (SKILL.md) and make-it-real.md's preamble show worked examples of
  // the gate calls. They are documentation, not execution, so scan only the steps.
  const body = createSkillExecution();

  // e.g. `node "$DOCS" --working-dir "<working_dir>" step --id data-model --status done`
  // `skipped` is excluded: the connector-only branch at Step 10.9 marks both Dataverse
  // phases skipped up front, which is a statement about applicability rather than a point
  // in the execution order.
  const calls = [...body.matchAll(/step --id ([a-z-]+) --status (active|done)\b/g)];
  assert.ok(calls.length > 0, 'the skill must drive the plan with `step --id` calls');

  const firstTransition = new Map();
  for (const call of calls) {
    if (!firstTransition.has(call[1])) firstTransition.set(call[1], call.index);
  }

  let previous = -1;
  let previousPhase = null;
  for (const phase of PHASES) {
    const at = firstTransition.get(phase.id);
    assert.ok(
      at !== undefined,
      `phase '${phase.id}' is never opened or closed by the skill, so it would sit pending ` +
      'in the plan while later phases complete',
    );
    assert.ok(
      at >= previous,
      `phase '${phase.id}' first transitions before phase '${previousPhase}' — PHASES and ` +
      'the skill have drifted apart',
    );
    previous = at;
    previousPhase = phase.id;
  }
});

test('every phase the skill opens is also closed', () => {
  const skill = createSkillWorkflow();
  const body = skill.slice(skill.indexOf('\n### Step '));
  const calls = [...body.matchAll(/step --id ([a-z-]+) --status (active|done|skipped)/g)];

  for (const phase of PHASES) {
    const statuses = calls.filter((c) => c[1] === phase.id).map((c) => c[2]);
    // `active` auto-closes the previous phase, so a phase that is only ever opened still
    // resolves - but only if a later phase opens. `run` is last, so it must close itself.
    assert.ok(
      statuses.includes('done') || statuses.includes('skipped'),
      `phase '${phase.id}' is never marked done or skipped`,
    );
  }
});

test('each phase points at skill steps that still exist', () => {
  const skill = createSkillWorkflow();
  const headings = new Set(
    [...skill.matchAll(/^### Step ([0-9a-z.]+)/gm)].map((m) => m[1].replace(/\.$/, '')),
  );

  for (const phase of PHASES) {
    // "2e-2h" is a range and "3 / Gate 1" names a gate; take the leading step of each token.
    const referenced = phase.skillSteps
      .split(/[,/]/)
      .map((part) => part.trim().split(/[-\s]/)[0])
      .filter((part) => /^[0-9]/.test(part));
    for (const step of referenced) {
      assert.ok(headings.has(step), `phase '${phase.id}' cites Step ${step}, which no longer exists`);
    }
  }
});

test('no relationship value can produce an unrenderable diagram', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // Power Pages guarantees its ER always draws by emitting one of a few hardcoded tokens and
  // never a value from the plan. A single unrecognised token aborts the parse, so passthrough
  // of any kind reintroduces "renders as source".
  assert.doesNotMatch(template, /MERMAID_CARDINALITY/, 'no regex passthrough of plan values');
  assert.doesNotMatch(template, /return raw;/, 'no plan value may reach the mermaid source');
  for (const token of ["'\\|\\|--\\|\\|'", "'\\}o--o\\{'", "'\\}o--\\|\\|'", "'\\|\\|--o\\{'"]) {
    assert.match(template, new RegExp(`return ${token};`), `missing literal ${token}`);
  }
  // Labels end early on a newline, quote or angle bracket, and wrap the box when over-long.
  assert.match(template, /\.replace\(\/\[\\r\\n\]\+\/g, ' '\)/);
  assert.match(template, /\.slice\(0, 40\)/);
  // Both directions of a relationship are one edge.
  assert.match(template, /\[from, to\]\.sort\(\)\.join\('\|'\)/);
  // The diagram itself carries the status colours, not just the legend.
  assert.match(template, /function colorErDiagram/);
  assert.match(template, /#0078d4/);
});

test('build steps sits second, and nav order matches document order', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  const nav = [...template.matchAll(/<button class="nav-btn[^"]*" data-tab="([a-z]+)"/g)].map((m) => m[1]);
  const sections = [...template.matchAll(/<div class="section[^"]*" id="tab-([a-z]+)"/g)].map((m) => m[1]);

  // Progress is what a user watching a running build wants first, so it leads after Overview.
  assert.deepEqual(nav.slice(0, 2), ['overview', 'steps']);
  // A tab whose section sits elsewhere in the document still works, but reading the file then
  // no longer matches reading the page.
  assert.deepEqual(nav, sections, 'nav order must match section order');
  assert.equal(nav.length, 8,
    'overview, steps, requirements, data model, capabilities, screens, design, trust');
});

test('capabilities, connectors and offline each carry a rationale', () => {
  const root = project('docs-caps');
  const state = initState(root, { appName: 'App', dataPlatform: 'Connectors only' });
  setSection(state, 'architecture', {
    dataPlatform: 'Connectors only',
    nativeCapabilities: [{ name: 'Camera', reason: 'Photograph meter damage on site' }],
    connectors: [{ name: 'SharePoint', reason: 'Site documents already live there' }],
  });
  setSection(state, 'offline', {
    enabled: true, mode: 'related rows', tables: ['Site visit'],
    rationale: 'Readings are taken where there is no signal',
  });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  // A bare capability name cannot be approved or rejected; the reason is the decision.
  for (const value of ['Photograph meter damage on site', 'Site documents already live there',
    'Readings are taken where there is no signal', 'tab-capabilities']) {
    assert.ok(html.includes(value), `missing ${value}`);
  }
  // The kind is already the section heading and the border colour; repeating it per row is noise.
  assert.doesNotMatch(html, /cap-kind-connector', ?\n? *kind === 'connector'/);
  assert.match(html, /already says which list this is/);
  // The offline pill stays: sync mode is information the heading does not carry.
  assert.match(html, /offline\.mode\) head\.appendChild/);
});

test('a connector-only app is a first-class shape, not an empty data model', () => {
  const root = project('docs-connector-only');
  const state = initState(root, { appName: 'App', dataPlatform: 'Connectors only' });
  setSection(state, 'dataModel', { connectorOnly: true, tables: [] });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  assert.match(html, /runs on connectors/);
  // Offline is still a decision worth recording even with no tables to sync.
  assert.match(html, /Offline has not been decided yet/);
});

test('a plan that recorded bare capability names still renders', () => {
  const root = project('docs-caps-legacy');
  const state = initState(root, { appName: 'App' });
  setSection(state, 'architecture', { nativeCapabilities: ['Camera'], connectors: ['SharePoint'] });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  assert.match(html, /typeof entry === 'string'/, 'string entries must be tolerated');
  assert.match(html, /No rationale recorded/);
});

test('every table shows why it is created, reused or extended, without expanding', () => {
  const root = project('docs-table-why');
  const state = initState(root, { appName: 'App', dataPlatform: 'Dataverse' });
  setSection(state, 'dataModel', {
    tables: [
      { logicalName: 'new_sitevisit', status: 'new', reason: 'Nothing models a timed visit' },
      { logicalName: 'account', status: 'reused', reason: 'Sites are maintained there already' },
      { logicalName: 'contact', status: 'extend', reason: 'Only one column is missing' },
    ],
  });
  save(root, state);

  const html = fs.readFileSync(outputPath(root), 'utf8');
  // Each sourcing decision is labelled by its own verb, so the reason reads as an answer.
  assert.match(html, /new: 'Why create it:'/);
  assert.match(html, /reused: 'Why reuse it:'/);
  assert.match(html, /modified: 'Why extend it:'/);
  // The reason sits in entity-summary, outside entity-body, which is display:none until opened.
  // Rationale behind a click is rationale nobody reads before approving.
  assert.match(html, /el\('div', 'entity-summary'\)/);
  assert.match(html, /entity-summary\{[^}]*display:grid/);
  assert.match(html, /\.entity-body\{display:none/);
  const summaryIndex = html.indexOf("summary.appendChild(why)");
  const bodyIndex = html.indexOf("var body = el('div', 'entity-body')");
  assert.ok(summaryIndex > 0 && summaryIndex < bodyIndex, 'the reason must render before the collapsed body');
});

test('the plan never reloads over a reader, and never resets their place', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // It reloaded unconditionally every 5s, which flickered and threw the reader back to Overview.
  assert.doesNotMatch(template, /\}, 5000\);/, 'no blind 5s reload');
  assert.doesNotMatch(template, /location\.hash = active/, 'hash juggling lost scroll position');

  // Open tab and scroll survive the reload.
  assert.match(template, /sessionStorage\.setItem\(STORE_TAB/);
  assert.match(template, /sessionStorage\.setItem\(STORE_SCROLL/);
  assert.match(template, /window\.scrollTo\(0, savedScroll\)/);

  // Reading, typing, scrolling or clicking defers the reload; a hidden tab never reloads.
  const controller = fs.readFileSync(path.resolve(__dirname, '..', 'lib', 'plan-refresh.js'), 'utf8');
  assert.match(controller, /Date\.now\(\) - lastInteraction < QUIET_MS/);
  assert.match(controller, /if \(stopped \|\| !stale \|\| document\.hidden\) return;/);
  // So does using the live preview, whose events never reach this page: it is a cross-origin
  // frame, so pointer entry is the only signal. The page reports it through planRefreshBusy, and
  // run-plan-page.test.js drives the whole exchange. Focus in the frame is deliberately not a
  // signal: it outlasts use, and counting it froze the page once the reader went to the terminal.
  assert.match(template, /liveFrame\.addEventListener\('pointerenter'/);
  assert.match(template, /liveFrame\.addEventListener\('pointerleave'/);
  assert.doesNotMatch(template, /document\.activeElement === liveFrame/);
  assert.match(controller, /typeof window\.planRefreshBusy === 'function' && Boolean\(window\.planRefreshBusy\(\)\)/);
  // And it stops altogether once the build is finished.
  assert.match(controller, /if \(options\.settled\)/);

  // A bare reload() may serve the cached copy: a file:// page has no cache headers, and each
  // rewrite lands as a new inode at the same path via an atomic rename. The animation could
  // therefore persist until a hard refresh, so the refresh goes through a changing URL.
  assert.doesNotMatch(controller, /(?<!\/\/.*)\blocation\.reload\(\)/,
    'a plain reload can be served from the file:// cache');
  assert.match(controller, /location\.replace\(fresh\.href\)/);
  assert.match(controller, /searchParams\.set\('t', String\(Date\.now\(\)\)\)/,
    'the reload URL must differ every time');
  // replace(), not assign(): this fires every few seconds and must not fill the back button.
  assert.doesNotMatch(template, /location\.assign\(/);

  // sessionStorage throws in some privacy modes; the page must still render.
  const guarded = template.match(/sessionStorage\.(get|set)Item/g) || [];
  const tries = template.match(/try \{/g) || [];
  assert.ok(tries.length >= 4, `every sessionStorage access needs a guard (${guarded.length} accesses)`);
});

test('every renderer the page defines is also invoked', () => {
  // A refactor once sliced out the invocation block, leaving the page defining seven renderers
  // and calling none. Grepping the source still passed, because the functions and their data
  // were all present - the page just rendered nothing.
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // Only zero-argument definitions are top-level renderers; helpers like renderMermaid(id, src)
  // are called with arguments from inside them.
  const defined = [...template.matchAll(/function (render[A-Za-z]+)\(([^)]*)\)/g)]
    .filter((m) => m[2].trim() === '')
    .map((m) => m[1]);
  const called = [...template.matchAll(/^ {2}(render[A-Za-z]+)\(\);/gm)].map((m) => m[1]);

  assert.ok(defined.length >= 8, `expected the full renderer set, found ${defined.length}`);
  for (const fn of defined) {
    assert.ok(called.includes(fn), `${fn} is defined but never called`);
  }
  for (const fn of called) {
    assert.ok(defined.includes(fn), `${fn} is called but never defined`);
  }
});

test('the device rail moves through building, live and QR, and still accepts the legacy carousel', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // Both pages size the phone by its screen; the bezel sits outside (content-box), so the whole
  // phone still tops out at 620px.
  assert.match(phoneShellCss(), /\.device\{[^}]*box-sizing:content-box;aspect-ratio:402\/874;flex:0 1 606px;min-height:346px;max-height:606px;/);
  assert.match(template, /__RAW_PHONE_SHELL_CSS__/);
  assert.match(template, /@media\(max-width:1180px\)[\s\S]*\.device\{flex:none;height:auto;min-height:0;max-height:none;width:min\(286px/);
  assert.match(template, /\.qr img\{flex:0 1 196px;min-height:84px;max-height:196px;[^}]*aspect-ratio:1\/1;/);

  const root = project('docs-rail');
  const state = initState(root, { appName: 'App' });
  const progress = writeEditProgress(root, { phase: 'preview', status: 'active' });
  const html = fs.readFileSync(progress, 'utf8');
  assert.match(html, /\.device-rail\{[^}]*justify-content:safe center;[^}]*overflow-y:auto;/);
  assert.ok(html.includes(phoneShellCss()), 'the edit page draws the same phone');
  assert.match(html, /\.device-screen\{[^}]*container-type:size;/);
  assert.match(html, /\.device-qr img\{flex:0 1 196px;min-height:84px;max-height:196px;/);
  assert.match(html, /@container \(max-height:520px\)\{\.device-qr/);
  assert.equal(state.phone.stage, 'building', 'a new plan starts on the animation');

  setPhone(state, { stage: 'live', previewUrl: 'http://localhost:8082' });
  assert.equal(state.phone.stage, 'live');
  assert.equal(state.phone.previewUrl, 'http://localhost:8082/');

  // Step 14 stops the web preview and returns to the animation. The address stays: the page
  // reads it to say the run is now connecting real data.
  setPhone(state, { stage: 'building' });
  assert.equal(state.phone.stage, 'building');
  assert.equal(state.phone.previewUrl, 'http://localhost:8082/');

  setPhone(state, { stage: 'qr', qrUrl: 'exp://192.168.1.4:8081' });
  assert.equal(state.phone.qrUrl, 'exp://192.168.1.4:8081');
  // The preview address survives the move to QR, so the stage is a view choice rather than a
  // data reset.
  assert.equal(state.phone.previewUrl, 'http://localhost:8082/');

  // `screens` stays for `/design-system`'s mockup carousel.
  setPhone(state, { stage: 'screens', screens: [{ name: 'Home', html: '<div>Home</div>' }] });
  assert.equal(state.phone.stage, 'screens');
  assert.equal(state.phone.screens.length, 1);

  assert.throws(() => setPhone(state, { stage: 'nope' }), /Unknown stage 'nope'/);
  for (const stage of ['building', 'live', 'screens', 'qr']) assert.ok(PHONE_STAGES.has(stage), stage);
});

test('the live stage needs a preview address, and a rejected one changes nothing', () => {
  const state = initState(project('docs-live-url'), { appName: 'App' });
  const before = JSON.stringify(state.phone);

  assert.throws(() => setPhone(state, { stage: 'live' }), /needs --preview-url/);
  assert.throws(() => setPhone(state, { stage: 'live', previewUrl: 'https://example.com:443/' }),
    /Invalid --preview-url/);
  assert.equal(JSON.stringify(state.phone), before, 'a refused update must leave the phone as it was');

  // Once an address is recorded, returning to the stage reuses it.
  setPhone(state, { stage: 'live', previewUrl: 'http://127.0.0.1:19006/' });
  setPhone(state, { stage: 'building' });
  setPhone(state, { stage: 'live' });
  assert.equal(state.phone.previewUrl, 'http://127.0.0.1:19006/');
});

test('the preview address must be the local Expo web server and nothing else', () => {
  // Accepted, and rebuilt into one canonical form.
  assert.equal(normalizePreviewUrl('http://localhost:8082'), 'http://localhost:8082/');
  assert.equal(normalizePreviewUrl('http://127.0.0.1:19006/'), 'http://127.0.0.1:19006/');
  assert.equal(normalizePreviewUrl('  http://LOCALHOST:8082/app  '), 'http://localhost:8082/app');

  // The page frames this URL, so anything that is not loopback http with an explicit port is
  // refused - including values that merely start with an accepted prefix.
  const rejected = {
    'https://localhost:8082': /only http:/,
    'http://example.com:80': /localhost or 127\.0\.0\.1/,
    'http://localhost.example.com:8082': /localhost or 127\.0\.0\.1/,
    'http://localhost:8082@example.com/': /localhost or 127\.0\.0\.1/,
    'http://[::1]:8082/': /localhost or 127\.0\.0\.1/,
    'javascript:alert(1)': /only http:/,
    'data:text/html,<b>x</b>': /only http:/,
    'http://user:pw@localhost:8082': /credentials/,
    'http://user@localhost:8082': /credentials/,
    'http://localhost': /explicit port/,
    'http://localhost/': /explicit port/,
    'http://localhost:80/': /explicit port/,
    'http://localhost:8082/?x=1': /query or fragment/,
    'http://localhost:8082/#top': /query or fragment/,
    'http://localhost:8082/?': /query or fragment/,
    'localhost:8082': /only http:/,
    '': /not a URL/,
  };
  for (const [value, reason] of Object.entries(rejected)) {
    assert.throws(() => normalizePreviewUrl(value), reason, `'${value}' must be refused`);
  }
  assert.throws(() => normalizePreviewUrl(undefined), /not a URL/);
});

test('the phone CLI records a live preview and refuses a remote one', (t) => {
  const root = project('docs-phone-live');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  seeded(root);
  const run = (...args) => spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'phone', '--stage', 'live', ...args,
  ], { encoding: 'utf8' });

  const ok = run('--preview-url', 'http://localhost:8082');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout.trim()).stage, 'live');
  assert.equal(loadState(root).phone.previewUrl, 'http://localhost:8082/');
  const html = fs.readFileSync(outputPath(root), 'utf8');
  const phone = JSON.parse(html.match(/<script id="phoneData" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual([phone.stage, phone.previewUrl], ['live', 'http://localhost:8082/']);

  const previous = loadState(root);
  const remote = run('--preview-url', 'https://contoso.com:8082/');
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /Invalid --preview-url/);
  const missing = run('--preview-url');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--preview-url requires/);
  assert.deepEqual(loadState(root), previous, 'a refused address must not change the plan');

  // What Step 14 runs once it stops the web server: back to the animation, address kept.
  const back = spawnSync(process.execPath, [
    scriptPath, '--working-dir', root, 'phone', '--stage', 'building',
  ], { encoding: 'utf8' });
  assert.equal(back.status, 0, back.stderr);
  assert.deepEqual([loadState(root).phone.stage, loadState(root).phone.previewUrl],
    ['building', 'http://localhost:8082/']);
});

test('URL-only phone CLI updates clear old QR images and links without resetting the preview', (t) => {
  const root = project('docs-phone-url-only');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = initState(root, { appName: 'URL handoff' });
  const oldImage = 'data:image/png;base64,iVBORw0KGgo=';
  const oldUrl = 'http://192.0.2.1:8082/';
  setPhone(state, {
    stage: 'live', previewUrl: 'http://localhost:8082/',
    qrImage: oldImage, qrHref: '../.expo/old-qr.png', qrUrl: oldUrl,
  });
  setPhone(state, { stage: 'building' });
  assert.equal(state.phone.qrImage, oldImage, 'A stage-only update retains its existing handoff');
  setPhone(state, { stage: 'live' });
  save(root, state);

  for (const [url, stageArgs] of [
    [oldUrl, []],
    ['http://192.0.2.2:8090/', ['--stage', 'qr']],
  ]) {
    const before = loadState(root);
    setPhone(before, { qrImage: oldImage, qrHref: '../.expo/old-qr.png' });
    save(root, before);
    const result = spawnSync(process.execPath, [
      scriptPath, '--working-dir', root, 'phone', ...stageArgs, '--qr-url', url,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const phone = loadState(root).phone;
    assert.equal(phone.qrUrl, url);
    assert.equal(phone.qrImage, undefined);
    assert.equal(phone.qrHref, undefined);
    assert.equal(phone.previewUrl, 'http://localhost:8082/');
    assert.equal(phone.stage, stageArgs.length ? 'qr' : 'live');
    const html = fs.readFileSync(outputPath(root), 'utf8');
    const renderedState = JSON.parse(html.match(/<script id="phoneData" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(renderedState.qrUrl, url);
    assert.equal(renderedState.qrImage, undefined);
    assert.equal(renderedState.qrHref, undefined);
  }
});

test('progress is reported as steps, never as a percentage', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // Phases differ wildly in duration, so a percentage reads as a time estimate the plan cannot
  // make. The bar still fills proportionally - that is a count of steps, not a claim about time.
  // Only style.width may use percent - that is a fill ratio, not a statement to the reader.
  const textUses = [...template.matchAll(/textContent = [^;]*percent[^;]*;/g)].map((m) => m[0]);
  assert.deepEqual(textUses, [], 'no visible label may be a percentage');
  assert.doesNotMatch(template, /percent \+ '% complete'/);
  assert.match(template, /summary\.done \+ ' of ' \+ summary\.total/);
  assert.match(template, /'Step ' \+ Math\.min\(summary\.done \+ 1, summary\.total\)/);
});

test('both diagrams render through the same path', () => {
  const template = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'assets', 'run-plan.html'), 'utf8',
  );
  // The ER called mermaid.render() while the screen graph relied on startOnLoad. Turning
  // startOnLoad off to control the ER silently left the screen graph as raw source.
  assert.match(template, /function renderMermaid\(/);
  assert.doesNotMatch(template, /function diagram\(/, 'the startOnLoad-dependent helper is gone');
  assert.match(template, /renderMermaid\('erContainer'/);
  assert.match(template, /renderMermaid\('graphContainer'/);
  assert.match(template, /startOnLoad: false/);
  // Exactly one place calls mermaid.render, so the two can never diverge again.
  // One call site, so the two diagrams cannot drift apart again. Strip comments first: the
  // explanation above names mermaid.render(), and matching prose would count it twice.
  const code = template.split('\n').filter((line) => !/^\s*(\*|\/\/)/.test(line)).join('\n');
  assert.equal((code.match(/mermaid\.render\(/g) || []).length, 1);
});

test('each render publishes the version an open plan checks, and it moves only with the plan', () => {
  // The open page reloads only when this version differs from its own, because a reload restarts
  // the live app in the phone. So a re-render that changes nothing must keep the version, and
  // a real change must move it.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-docs-version-'));
  const state = initState(root, { appName: 'Version check' });
  const versionOf = () => {
    const sidecar = fs.readFileSync(path.join(path.dirname(outputPath(root)), VERSION_FILE), 'utf8');
    const reported = sidecar.match(/window\.__planVersion\("([0-9a-f]{16})"\)/);
    assert.ok(reported, 'the sidecar reports a version to the page');
    const embedded = fs.readFileSync(outputPath(root), 'utf8').match(/"version":"([0-9a-f]{16})"/);
    assert.equal(embedded[1], reported[1], 'the page and its sidecar agree after a render');
    return reported[1];
  };

  save(root, state);
  const first = versionOf();
  save(root, state);
  assert.equal(versionOf(), first, 'a render that changes nothing keeps the version');

  applyStep(state, { id: 'requirements', status: 'done', note: 'Brief confirmed' });
  save(root, state);
  assert.notEqual(versionOf(), first, 'a changed plan gets a new version');
});
