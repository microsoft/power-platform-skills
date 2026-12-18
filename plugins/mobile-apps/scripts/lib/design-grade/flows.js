'use strict';

// Steps and tasks for the design evaluation. A step is one user action written as data, so the collector can switch to
// a preview user and walk through a task (for example "start an inspection") on the app's web preview without running
// any caller code:
//   {"click": "Start inspection"}         a button, link, tab, or row by its accessible name, else its exact text
//   {"fill": "Title", "value": "..."}     a text field by its label, its placeholder, or the label text just above it
//   {"select": "Category", "value": "..."} a native select by its label; value is an option label or value
//   {"check": "Follow-up needed"}         a switch, checkbox, or radio by its label
//   {"press": "Enter"}                    one of a few keys
//   {"expect": "Inspection saved"}        wait until this text is visible (a step that fails if it never appears)
//   {"goto": "/inspections"}              open a screen path in the app (counts as a screen change, not a tap)

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Space', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']);
const ACTIONS = ['click', 'fill', 'select', 'check', 'press', 'expect', 'goto'];
const MAX_STEPS = 25;
const MAX_TEXT = 160;
const MAX_VALUE = 500;
const STEP_TIMEOUT_MS = 6000;
const { waitForStableLayout } = require('./interactions');

const isText = (v, max = MAX_TEXT) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);

// Validates a list of steps; returns { steps } or { error }.
function parseSteps(steps, where) {
  if (!Array.isArray(steps)) return { error: `${where}: steps must be a list.` };
  if (steps.length > MAX_STEPS) return { error: `${where}: at most ${MAX_STEPS} steps.` };
  const out = [];
  for (const [n, s] of steps.entries()) {
    const at = `${where} step ${n + 1}`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { error: `${at}: a step is an object such as {"click": "Save"}.` };
    const keys = Object.keys(s);
    const action = keys.find((k) => ACTIONS.includes(k));
    if (!action) return { error: `${at}: use one of ${ACTIONS.join(', ')}.` };
    const allowed = ['fill', 'select'].includes(action) ? [action, 'value'] : [action];
    const extra = keys.filter((k) => !allowed.includes(k));
    if (extra.length) return { error: `${at}: unexpected field "${extra[0]}".` };
    const target = s[action];
    if (action === 'press') {
      if (!KEYS.has(target)) return { error: `${at}: press accepts ${[...KEYS].join(', ')}.` };
    } else if (action === 'goto') {
      if (typeof target !== 'string' || !/^\/(?!\/)[^\s]*$/.test(target) || target.length > 200) return { error: `${at}: goto takes a path on the same site, such as "/cases".` };
    } else if (!isText(target)) {
      return { error: `${at}: "${action}" needs a short text (at most ${MAX_TEXT} characters).` };
    }
    if (['fill', 'select'].includes(action) && !(typeof s.value === 'string' && s.value.length <= MAX_VALUE)) return { error: `${at}: "${action}" needs a "value" (at most ${MAX_VALUE} characters).` };
    out.push({ action, target, ...(s.value !== undefined ? { value: s.value } : {}) });
  }
  return { steps: out };
}

function describe(step) {
  const v = step.value !== undefined ? ` = "${String(step.value).slice(0, 40)}"` : '';
  return `${step.action} ${step.action === 'goto' || step.action === 'press' ? step.target : `"${step.target}"`}${v}`;
}

// Pages often hold hidden copies of visible text (an <option> in a closed dropdown, a collapsed panel), so a step
// only ever uses an element a person could see.
const MAX_MATCHES = 25;
async function firstVisible(loc, { skipFields = false } = {}) {
  const n = Math.min(await loc.count(), MAX_MATCHES);
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    // Text a person typed into a field is not a confirmation the app showed.
    if (skipFields && await el.evaluate((e) => !!e.closest('input, textarea, [contenteditable="true"]')).catch(() => false)) continue;
    return el;
  }
  return null;
}

// The first visible control that matches a name: links, buttons, and other clickable roles first, then exact text.
async function clickable(page, name) {
  const roles = ['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch'];
  for (const role of roles) {
    const hit = await firstVisible(page.getByRole(role, { name, exact: true }));
    if (hit) return hit;
  }
  for (const role of roles.slice(0, 3)) {
    const hit = await firstVisible(page.getByRole(role, { name }));
    if (hit) return hit;
  }
  return firstVisible(page.getByText(name, { exact: true }));
}

// React Native forms often show the label as plain text above an unlabelled input, so after the accessible label and the
// placeholder, the first text field after the exact label text counts too.
async function field(page, label) {
  const byLabel = (await firstVisible(page.getByLabel(label, { exact: true }))) || (await firstVisible(page.getByLabel(label)));
  if (byLabel) return byLabel;
  const byPlaceholder = await firstVisible(page.getByPlaceholder(label, { exact: true }));
  if (byPlaceholder) return byPlaceholder;
  const text = await firstVisible(page.getByText(label, { exact: true }));
  if (!text) return null;
  const marked = await text.evaluate((el) => {
    const all = [...document.querySelectorAll('input:not([type=hidden]), textarea, select')];
    const next = all.find((f) => el.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!next) return false;
    document.querySelectorAll('[data-dg-field]').forEach((f) => f.removeAttribute('data-dg-field'));
    next.setAttribute('data-dg-field', '1');
    return true;
  }).catch(() => false);
  return marked ? firstVisible(page.locator('[data-dg-field="1"]')) : null;
}

async function toggle(page, label) {
  for (const role of ['switch', 'checkbox', 'radio']) {
    const hit = (await firstVisible(page.getByRole(role, { name: label, exact: true }))) || (await firstVisible(page.getByRole(role, { name: label })));
    if (hit) return hit;
  }
  return firstVisible(page.getByLabel(label));
}

// The dropdown option a step names, by its visible text or its value, read at once ({ value }); null when the
// dropdown has no such option yet.
async function optionValue(select, wanted) {
  return select.evaluate((el, w) => {
    const opts = [...(el.options || [])];
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
    const hit = opts.find((o) => norm(o.label || o.text) === norm(w)) || opts.find((o) => o.value === w);
    return hit ? { value: hit.value } : null;
  }, wanted);
}

// Runs one step. Returns { ok, error? }. Never throws for a missing control: that is the finding.
async function runStep(page, step, { baseUrl, timeout = STEP_TIMEOUT_MS } = {}) {
  try {
    switch (step.action) {
      case 'click': {
        const loc = await waitFor(() => clickable(page, step.target), timeout);
        if (!loc) return { ok: false, error: `No link or button named "${step.target}" was found.` };
        await loc.scrollIntoViewIfNeeded({ timeout }).catch(() => {});
        // A disabled control is a finding about the step before it (a required field or scan left out), not a timeout.
        const disabled = await loc.evaluate((el) => el.disabled === true || el.getAttribute('aria-disabled') === 'true' || !!el.closest('[aria-disabled="true"]')).catch(() => false);
        if (disabled) return { ok: false, error: `"${step.target}" is disabled.` };
        await loc.click({ timeout });
        return { ok: true };
      }
      case 'check': {
        const loc = await waitFor(() => toggle(page, step.target), timeout);
        if (!loc) return { ok: false, error: `No switch or checkbox labelled "${step.target}" was found.` };
        const on = await loc.evaluate((el) => el.checked === true || el.getAttribute('aria-checked') === 'true').catch(() => false);
        if (!on) await loc.click({ timeout });
        return { ok: true };
      }
      case 'fill': case 'select': {
        const loc = await waitFor(() => field(page, step.target), timeout);
        if (!loc) return { ok: false, error: `No field labelled "${step.target}" was found.` };
        if (step.action === 'fill') await loc.fill(step.value, { timeout });
        else {
          // Options can arrive after the dropdown; wait for the named one, then select it by value with no further wait.
          const hit = await waitFor(() => optionValue(loc, step.value), timeout);
          if (!hit) return { ok: false, error: `The "${step.target}" list has no option "${step.value}".` };
          await loc.selectOption({ value: hit.value }, { timeout });
        }
        return { ok: true };
      }
      case 'press':
        await page.keyboard.press(step.target);
        return { ok: true };
      case 'expect': {
        const seen = await waitFor(() => firstVisible(page.getByText(step.target), { skipFields: true }), timeout);
        return seen ? { ok: true } : { ok: false, error: `"${step.target}" did not appear.` };
      }
      case 'goto':
        await page.goto(`${baseUrl}${step.target}`, { waitUntil: 'load', timeout: timeout * 3 });
        return { ok: true };
      default:
        return { ok: false, error: `Unknown step ${step.action}.` };
    }
  } catch (error) {
    return { ok: false, error: String(error.message || error).split('\n')[0].slice(0, 200) };
  }
}

async function waitFor(find, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const found = await find();
    if (found || Date.now() > end) return found;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function settle(page, ms = 350) {
  await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
  await page.waitForTimeout(ms);
}

// Runs a user's setup steps (for example a preview role switcher). Excluded elements are hidden from the screenshots but
// often hold the switcher, so the exclude style is off while the steps run. A switcher that jumps to another screen is
// followed by going back to `returnTo` inside the app (no reload, so the user stays switched). `landed` is where it ended
// up; callers compare it with `returnTo`.
async function runSetup(page, steps, { baseUrl, ms, returnTo } = {}) {
  if (!steps || !steps.length) return { ok: true, landed: pathOf(page.url()) };
  const toggle = (off) => page.evaluate((o) => { const el = document.getElementById('design-eval-exclude'); if (el) el.disabled = o; }, off).catch(() => {});
  await toggle(true);
  try {
    for (const s of steps) {
      const r = await runStep(page, s, { baseUrl });
      if (!r.ok) return r;
      await settle(page, ms);
    }
  } finally {
    await toggle(false);
  }
  if (returnTo && !samePath(pathOf(page.url()), returnTo)) {
    await page.evaluate((to) => {
      if (to.includes('#')) { window.location.hash = to.slice(to.indexOf('#') + 1); return; }
      window.history.pushState(window.history.state, '', to);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, returnTo).catch(() => {});
    await settle(page, ms);
  }
  return { ok: true, landed: pathOf(page.url()) };
}

const samePath = (landed, path) => !!landed && (landed === path || landed.split('#')[0] === path || landed.startsWith(`${path}#`)
  || landed.replace(/\/$/, '') === path.replace(/\/$/, '') || (!path.includes('?') && landed.split('?')[0].replace(/\/$/, '') === path.replace(/\/$/, '')));

const pathOf = (u) => { try { const x = new URL(u); return `${x.pathname}${x.search}${x.hash && x.hash.startsWith('#/') ? x.hash : ''}`; } catch { return null; } };

// Walks one task: setup steps (sign in as the role), then the task's steps. Records each step's outcome, a first-screen
// screenshot after it, clicks, typed fields, and page changes; then checks that the browser's Back button still works.
async function runFlow(page, flow, { baseUrl, setup = [], shot }) {
  const errors = [];
  const onError = (e) => errors.push(String(e.message || e).slice(0, 200));
  page.on('pageerror', onError);
  const result = { key: flow.key, name: flow.name, role: flow.role || null, start: flow.start, steps: [], completed: false, failedAt: null, clicks: 0, inputs: 0, pageChanges: 0, back: null, errors };
  try {
    await page.goto(`${baseUrl}${flow.start}`, { waitUntil: 'load', timeout: STEP_TIMEOUT_MS * 3 });
    await settle(page, 600);
    const r = await runSetup(page, setup, { baseUrl, returnTo: flow.start });
    if (!r.ok) { result.failedAt = 0; result.setupError = `Could not switch to this user: ${r.error}`; return result; }
    if (setup.length && !samePath(r.landed, flow.start)) { result.failedAt = 0; result.setupError = `After switching to this user the site stayed on ${r.landed}, not ${flow.start}.`; return result; }
    let last = pathOf(page.url());
    const startShot = shot ? await shot(page, 0) : null;
    result.steps.push({ n: 0, label: `start at ${flow.start}`, ok: true, path: last, shot: startShot });
    for (const [i, step] of flow.steps.entries()) {
      const t0 = Date.now();
      const r = await runStep(page, step, { baseUrl });
      await settle(page);
      // The screenshot after a step shows where the step leads, not a save or a load still in progress.
      await waitForStableLayout(page);
      const now = pathOf(page.url());
      if (step.action === 'click') result.clicks++;
      if (['fill', 'select', 'check'].includes(step.action)) result.inputs++;
      if (now !== last) result.pageChanges++;
      last = now;
      const s = { n: i + 1, label: describe(step), ok: r.ok, error: r.error || null, path: now, ms: Date.now() - t0, shot: shot ? await shot(page, i + 1) : null };
      result.steps.push(s);
      if (!r.ok) { result.failedAt = i + 1; return result; }
    }
    result.completed = true;
    // Back: after finishing, the previous screen should come back without an error or a blank page.
    if (result.pageChanges > 0) {
      const before = pathOf(page.url());
      const errorsBefore = errors.length;
      await page.goBack({ waitUntil: 'load', timeout: STEP_TIMEOUT_MS }).catch(() => null);
      await settle(page);
      const after = pathOf(page.url());
      const content = await page.evaluate(() => ({ text: (document.body.innerText || '').trim().length })).catch(() => ({ text: 0 }));
      const ok = after !== null && after !== before && content.text > 20 && errors.length === errorsBefore;
      result.back = { ok, from: before, to: after, reason: ok ? null : after === before ? 'Back did not leave the last screen.' : content.text <= 20 ? 'Back showed a blank page.' : 'Back caused a script error.' };
    }
    return result;
  } catch (error) {
    if (result.failedAt === null) result.failedAt = result.steps.length;
    result.steps.push({ n: result.steps.length, label: 'task stopped', ok: false, error: String(error.message || error).split('\n')[0].slice(0, 200), path: pathOf(page.url()), shot: null });
    return result;
  } finally {
    page.off('pageerror', onError);
  }
}

module.exports = { parseSteps, runStep, runSetup, runFlow, describe, settle, pathOf, samePath, ACTIONS, MAX_STEPS };
