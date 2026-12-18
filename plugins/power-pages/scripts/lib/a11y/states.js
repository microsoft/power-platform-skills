'use strict';

// Interaction states: replay a short list of steps (open the menu, switch a tab,
// open a dialog) and run axe on the result, so content that only exists after a
// click is audited too.
//
// States file format (written by the calling agent from discover-mode candidates):
//   {
//     "states": [
//       { "route": "/", "label": "Mobile menu open", "viewport": "mobile",
//         "steps": [ { "action": "click", "role": "button", "name": "Menu" } ] },
//       { "route": "/contact", "label": "Validation errors",
//         "steps": [ { "action": "focus", "role": "textbox", "name": "Email" },
//                    { "action": "press", "key": "Tab" } ] }
//     ]
//   }
// Elements are located by role + accessible name (getByRole) rather than CSS so a
// state keeps working after unrelated markup changes, and because a control the
// agent cannot name by role is itself an accessibility defect.
//
// Safety: an audit must never change data. Steps that would submit a form are
// refused unless the run passes --allow-form-submit AND the state itself sets
// "allowFormSubmit": true, because a Power Pages
// form submit writes a Dataverse record (and may send email) on a live site. The step
// guard only sees the control a step targets, and page scripts can still send data
// on any click (fetch/XHR, Web API calls), so guardMutations() adds a network-level
// backstop that aborts state-changing requests while a state is replayed.
//
// Consent covers the submission the user approved, not every write the page makes, so
// even a consented state stays guarded while it loads and replays its other steps. Only
// the step that would otherwise be refused runs inside a short write window
// (guard.allowWrites), and only requests to the audited site go through in it.

const fs = require('node:fs');
const { VIEWPORTS, routePathError } = require('./args');
const { isSubmitLikeDescriptor } = require('./checks/inventory');

const ACTIONS = Object.freeze(['click', 'hover', 'focus', 'blur', 'press', 'wait']);
// Native controls Playwright's getByRole can't find. A plain <summary> has no implicit
// role in Playwright (microsoft/playwright tests/page/locator-is-visible.spec.ts), so
// an accordion built on <details> is located by element and accessible name instead.
const REPLAY_ELEMENTS = Object.freeze(['summary']);
const LIMITS = Object.freeze({ states: 100, steps: 20, waitMs: 10000, text: 200 });

// RFC 9110 §9.2.1 safe methods: by definition they do not change server state.
// https://www.rfc-editor.org/rfc/rfc9110#section-9.2.1
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Power Pages list (entity grid) controls page and sort through a POST that only
// reads rows, e.g. POST /_services/entity-grid-data.json/<website-id>. Blocking it
// would leave a "next page" or "sort" state empty, so it is the one POST let through.
const READ_ONLY_POST_PATHS = Object.freeze([/^\/_services\/entity-grid-data\.json(\/|$)/i]);
const MAX_BLOCKED_SAMPLES = 20;
// How long the write window stays open after an approved submit step. The click or key
// press returns once the event is dispatched; the form POST (a navigation) or the
// script's fetch is issued right after, so the window has to outlast that hand-off.
const SUBMIT_WINDOW_MS = 2000;

class StatesFileError extends Error {}

function str(value, field, where) {
  if (typeof value !== 'string' || !value.trim()) throw new StatesFileError(`${where}: "${field}" must be a non-empty string`);
  if (value.length > LIMITS.text) throw new StatesFileError(`${where}: "${field}" is longer than ${LIMITS.text} characters`);
  return value;
}

function validateStep(step, where) {
  if (!step || typeof step !== 'object') throw new StatesFileError(`${where}: step must be an object`);
  if (!ACTIONS.includes(step.action)) throw new StatesFileError(`${where}: action must be one of ${ACTIONS.join(', ')}`);
  const out = { action: step.action };
  // "submit": true marks the step the user approved as the submission, for a save
  // button the submit-like check can't recognize (a type="button" that writes from
  // script, common on code sites). It only means something on a click or key press.
  if (step.submit !== undefined) {
    if (typeof step.submit !== 'boolean') throw new StatesFileError(`${where}: submit must be true or false`);
    if (step.action !== 'click' && step.action !== 'press') throw new StatesFileError(`${where}: submit is only allowed on a click or press step`);
    if (step.submit) out.submit = true;
  }
  if (step.action === 'wait') {
    const ms = step.ms;
    if (!Number.isInteger(ms) || ms < 0 || ms > LIMITS.waitMs) throw new StatesFileError(`${where}: wait "ms" must be an integer 0-${LIMITS.waitMs}`);
    out.ms = ms;
    return out;
  }
  if (step.action === 'press') {
    out.key = str(step.key, 'key', where);
    // press may target an element or the currently focused one.
    if (step.role === undefined && step.element === undefined) return out;
  }
  if (step.element !== undefined) {
    if (step.role !== undefined) throw new StatesFileError(`${where}: use "role" or "element", not both`);
    if (!REPLAY_ELEMENTS.includes(step.element)) throw new StatesFileError(`${where}: element must be one of ${REPLAY_ELEMENTS.join(', ')}`);
    out.element = step.element;
  } else {
    out.role = str(step.role, 'role', where);
  }
  out.name = str(step.name, 'name', where);
  out.exact = step.exact !== false;
  return out;
}

function validateStates(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.states)) {
    throw new StatesFileError('States file must be an object with a "states" array');
  }
  if (data.states.length > LIMITS.states) throw new StatesFileError(`At most ${LIMITS.states} states are allowed`);
  return data.states.map((s, i) => {
    const where = `states[${i}]`;
    if (!s || typeof s !== 'object') throw new StatesFileError(`${where}: must be an object`);
    const route = str(s.route, 'route', where);
    const routeProblem = routePathError(route);
    if (routeProblem) throw new StatesFileError(`${where}: route ${routeProblem}`);
    const label = str(s.label, 'label', where);
    if (s.viewport !== undefined && !Object.hasOwn(VIEWPORTS, s.viewport)) {
      throw new StatesFileError(`${where}: viewport must be one of ${Object.keys(VIEWPORTS).join(', ')}`);
    }
    if (!Array.isArray(s.steps) || s.steps.length === 0 || s.steps.length > LIMITS.steps) {
      throw new StatesFileError(`${where}: steps must be an array of 1-${LIMITS.steps} steps`);
    }
    const steps = s.steps.map((st, j) => validateStep(st, `${where}.steps[${j}]`));
    if (steps.some((st) => st.submit) && s.allowFormSubmit !== true) {
      throw new StatesFileError(`${where}: a step marked "submit": true needs "allowFormSubmit": true on the state`);
    }
    // Per-state consent: a state may submit a form only when it opts in here AND the
    // run passes --allow-form-submit. Consent therefore covers the states the user
    // approved, not every state in the file.
    if (s.allowFormSubmit !== undefined && typeof s.allowFormSubmit !== 'boolean') {
      throw new StatesFileError(`${where}: allowFormSubmit must be true or false`);
    }
    return { route, label, viewport: s.viewport || null, allowFormSubmit: s.allowFormSubmit === true, steps };
  });
}

function loadStatesFile(file, { readFile = fs.readFileSync } = {}) {
  let data;
  try {
    data = JSON.parse(readFile(file, 'utf8'));
  } catch (err) {
    throw new StatesFileError(`Cannot read states file ${file}: ${err.message}`);
  }
  return validateStates(data);
}

// Runs in the page against a located element, or (no argument) against the focused
// element for a bare `press`. `el.form` also covers controls associated through the
// form="<id>" attribute that sit outside the <form> element.
function describeForSubmitCheck(el) {
  const t = el || document.activeElement;
  if (!t || t === document.body || t === document.documentElement) return { tag: 'body', type: null, inForm: false };
  return {
    tag: t.tagName.toLowerCase(),
    type: t.getAttribute('type'),
    inForm: Boolean(t.form || t.closest('form')),
  };
}

// Normalizes a Playwright key string to the activation key it ends with. Playwright
// accepts chords ("Shift+Enter", "Control+Space") and either the key name or the
// character (" " and "Space" are both the space bar).
function activationKey(key) {
  const last = key.length > 1 ? key.split('+').pop() : key;
  if (/^(Numpad)?Enter$/i.test(last)) return 'enter';
  if (last === ' ' || /^space$/i.test(last)) return 'space';
  return null;
}

// Pure decision so it can be tested without a browser. Returns the refusal message,
// or null when the step is safe. Activation keys submit just like a click:
//   - Space on a submit button activates it (HTML: button activation behavior)
//   - Enter on a submit button activates it, and Enter in a text field submits the
//     form implicitly (HTML "implicit submission")
// https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#implicit-submission
function submitRefusal(step, target) {
  const submitLike = isSubmitLikeDescriptor(target);
  if (step.action === 'click') {
    return submitLike ? `Refusing to click "${step.name}": it would submit a form.` : null;
  }
  if (step.action !== 'press') return null;
  const key = activationKey(step.key);
  if (key === 'enter' && (submitLike || target.inForm)) return 'Refusing to press Enter inside a form: it may submit.';
  if (key === 'space' && submitLike) return 'Refusing to press Space on a submit button: it would submit a form.';
  return null;
}

// `allowWrites(fn)` comes from guardMutations(). Without one (unit tests, or a caller
// that doesn't guard), an approved submit step simply runs.
// A native <summary>'s accessible name is its aria-label (or aria-labelledby) when set,
// otherwise its text, so match either: getByLabel covers the first, a text filter the
// second. Exact matching compares the whole trimmed text, like getByRole's exact.
function locateTarget(page, step) {
  if (step.role) return page.getByRole(step.role, { name: step.name, exact: step.exact }).first();
  if (step.element !== 'summary') return null;
  const summaries = page.locator('details > summary');
  const escaped = step.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const text = step.exact ? new RegExp(`^\\s*${escaped}\\s*$`) : step.name;
  return summaries.filter({ hasText: text }).or(summaries.and(page.getByLabel(step.name, { exact: step.exact }))).first();
}

async function applyStep(page, step, { allowFormSubmit = false, allowWrites = null, timeoutMs = 10000 } = {}) {
  if (step.action === 'wait') {
    await page.waitForTimeout(step.ms);
    return;
  }
  const locator = locateTarget(page, step);
  if (locator) {
    try {
      await locator.waitFor({ state: 'visible', timeout: timeoutMs });
    } catch {
      throw new Error(`Could not find a visible ${step.role || step.element} named "${step.name}" within ${timeoutMs} ms`);
    }
  }

  // Checked for consented states too: the answer decides whether this step gets the
  // write window, so a consented state's other clicks stay guarded.
  let submits = false;
  if (step.action === 'click' || step.action === 'press') {
    const target = locator ? await locator.evaluate(describeForSubmitCheck) : await page.evaluate(describeForSubmitCheck);
    const refusal = submitRefusal(step, target) || (step.submit ? 'Refusing a step marked "submit": true.' : null);
    if (refusal && !allowFormSubmit) throw new Error(`${refusal} To permit it, set "allowFormSubmit": true on this state and pass --allow-form-submit.`);
    submits = Boolean(refusal);
  }

  if (submits && allowWrites) {
    await allowWrites(async () => {
      await performStep(page, step, locator, timeoutMs);
      await page.waitForTimeout(SUBMIT_WINDOW_MS);
    });
    return;
  }
  await performStep(page, step, locator, timeoutMs);
}

async function performStep(page, step, locator, timeoutMs) {
  switch (step.action) {
    case 'click': await locator.click({ timeout: timeoutMs }); break;
    case 'hover': await locator.hover({ timeout: timeoutMs }); break;
    case 'focus': await locator.focus({ timeout: timeoutMs }); break;
    case 'blur': await locator.blur({ timeout: timeoutMs }); break;
    case 'press':
      if (locator) await locator.press(step.key, { timeout: timeoutMs });
      else await page.keyboard.press(step.key);
      break;
    default: throw new Error(`Unsupported action ${step.action}`);
  }
}

async function applyState(page, state, opts) {
  for (const step of state.steps) {
    await applyStep(page, step, opts);
  }
  // Let open animations and lazy content settle before axe reads the DOM.
  await page.waitForTimeout(400);
}

function isMutatingRequest(method, url, origin) {
  if (SAFE_METHODS.has(String(method).toUpperCase())) return false;
  if (String(method).toUpperCase() === 'POST') {
    let parsed = null;
    try { parsed = new URL(url); } catch { /* not a URL: treat as mutating */ }
    // The grid exemption is path-only, so bind it to the audited origin: a script on
    // the page could otherwise POST to https://other.example/_services/entity-grid-data.json
    // and have it let through. Without an origin the exemption never applies.
    if (parsed && origin && parsed.origin === origin
      && READ_ONLY_POST_PATHS.some((re) => re.test(parsed.pathname))) return false;
  }
  return true;
}

// Aborts state-changing requests (POST/PUT/PATCH/DELETE, including a form POST
// navigation) until dispose() is called, except inside allowWrites(fn): while fn runs,
// writes to the audited origin go through and are recorded in `submitted` instead.
// Writes to any other origin (analytics, third-party APIs) stay blocked even then, and
// without an origin the window allows nothing. Records the method and path only — never
// the query string or body, which can carry tokens or form data. Analytics beacons
// are blocked too; that is harmless for an audit. The route is registered on the
// browser context, not the page, so a popup or new tab opened by a state step is
// guarded too. Requests from service workers bypass routing, so the audit context is
// created with serviceWorkers: 'block'. Routing also misses a write the page defers
// past dispose() (a timer) or sends while unloading (keepalive fetch, sendBeacon), so
// callers install the guard before navigation and end the page's renderer before
// dispose() — see retireGuardedPage() in a11y-audit.js.
// https://playwright.dev/docs/api/class-browsercontext#browser-context-route
async function guardMutations(page, { origin = null } = {}) {
  const blocked = { count: 0, requests: [] };
  const submitted = { count: 0, requests: [] };
  let windowOpen = false;
  const record = (log, request) => {
    log.count++;
    if (log.requests.length >= MAX_BLOCKED_SAMPLES) return;
    let where = '(unparseable URL)';
    try {
      const u = new URL(request.url());
      where = `${u.origin}${u.pathname}`;
    } catch { /* keep placeholder */ }
    log.requests.push({ method: request.method(), url: where });
  };
  const sameOrigin = (url) => {
    try { return Boolean(origin) && new URL(url).origin === origin; } catch { return false; }
  };
  const handler = (route) => {
    const request = route.request();
    if (!isMutatingRequest(request.method(), request.url(), origin)) return route.continue();
    if (windowOpen && sameOrigin(request.url())) {
      record(submitted, request);
      return route.continue();
    }
    record(blocked, request);
    return route.abort('blockedbyclient');
  };
  const context = page.context();
  await context.route('**/*', handler);
  // Also guard WebSocket traffic when Playwright >= 1.48 exposes routeWebSocket:
  // context.route() only intercepts HTTP(S), so a page using WebSockets for autosave
  // could otherwise write during discovery or checks.
  const wsEnabled = typeof context.routeWebSocket === 'function';
  if (wsEnabled) {
    await context.routeWebSocket('**/*', (ws) => {
      const wsUrl = ws.url();
      let where = '(unparseable URL)';
      try {
        const u = new URL(wsUrl);
        where = `${u.origin}${u.pathname}`;
      } catch { /* keep placeholder */ }
      ws.onMessage(() => {
        if (windowOpen && sameOrigin(wsUrl.replace(/^ws/, 'http'))) return;
        blocked.count++;
        if (blocked.requests.length < MAX_BLOCKED_SAMPLES) {
          blocked.requests.push({ method: 'WS', url: where });
        }
      });
      // Do not call ws.connectToServer() — outbound frames are dropped before reaching
      // any backend while keeping the client socket from throwing synchronously.
    });
  }
  return {
    blocked,
    submitted,
    allowWrites: async (fn) => {
      windowOpen = true;
      try { return await fn(); } finally { windowOpen = false; }
    },
    dispose: async () => { await context.unroute('**/*', handler).catch(() => {}); },
  };
}

module.exports = {
  ACTIONS,
  LIMITS,
  SUBMIT_WINDOW_MS,
  StatesFileError,
  activationKey,
  applyState,
  guardMutations,
  isMutatingRequest,
  loadStatesFile,
  submitRefusal,
  validateStates,
};
