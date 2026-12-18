'use strict';

// Pure, deterministic mapping: evidence.json -> measured (auto) issues for a mobile app's screens. Every threshold lives
// here and is described in shared/references/design-rubric-catalog.json. No randomness, no I/O.

const { loadCatalog } = require('./catalog');
const { parseColor, toHsl, clusterColors, deltaE, toHex } = require('./color');

// A color that reads as an accent rather than a tinted neutral (slate-900 text or a pale grey-blue surface is neutral).
const isAccent = (c) => { if (!c || c.a < 0.5) return false; const { s, l } = toHsl(c); return s >= 0.3 && l >= 0.15 && l <= 0.85; };

const T = {
  touchMin: 44, touchMajor: 32, thumbTop: 0.15, titleZone: 0.25, titleSize: 18, typeRatio: 1.3, tinyText: 11, bodyMin: 14,
  maxTabs: 5, titleShift: 12, deepTaps: 3, flowTaps: 8, blankWords: 4, loadingWords: 10, spinnerMs: 300, topChrome: 0.25,
  darkBright: 0.05, gridShare: 0.3, gridMax: 96, maxRadii: 4, maxShadows: 3, maxSizes: 8, maxFamilies: 2, maxPalette: 6,
  maxAccents: 3, accentArea: 0.01, offBrandArea: 0.02, offBrandText: 3, offBrandDelta: 15, accentUsedDelta: 12, declaredShare: 0.5,
};

const AXE_MAP = {
  'color-contrast': 'ACC-01',
  'image-alt': 'ACC-02', 'role-img-alt': 'ACC-02', 'svg-img-alt': 'ACC-02', 'input-image-alt': 'ACC-02',
  label: 'ACC-03', 'select-name': 'ACC-03', 'aria-input-field-name': 'ACC-03', 'aria-toggle-field-name': 'ACC-03',
  'link-name': 'ACC-04', 'button-name': 'ACC-04', 'aria-command-name': 'ACC-04',
  'nested-interactive': 'TCH-03',
  'target-size': 'TCH-01',
};
// Document-level rules about the HTML page that hosts the web preview, not about the app's screens.
const AXE_IGNORE = new Set(['html-has-lang', 'html-lang-valid', 'valid-lang', 'document-title', 'meta-viewport', 'meta-viewport-large', 'bypass',
  'region', 'landmark-one-main', 'page-has-heading-one', 'landmark-unique', 'landmark-no-duplicate-main', 'heading-order', 'empty-heading']);

const ICON_FAMILY = /ionicons|material|feather|fontawesome|font awesome|antdesign|entypo|evilicons|foundation|octicons|simple-line|zocial|lucide|icomoon/i;
const GENERIC_FAMILY = new Set(['system-ui', '-apple-system', 'blinkmacsystemfont', 'sans-serif', 'serif', 'monospace', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'segoe ui', 'roboto', 'helvetica', 'arial', 'helvetica neue']);
const PLACEHOLDER_IMG = /(^|\.)(placehold\.co|placeholder\.com|via\.placeholder\.com|picsum\.photos|dummyimage\.com|placekitten\.com|fakeimg\.pl|loremflickr\.com|placeimg\.com|placehold\.it|i\.pravatar\.cc|randomuser\.me)$/i;
const NAV_DEFAULT_BLUE = 'rgb(0, 122, 255)';
const BACK = /\b(back|close|cancel|done|dismiss|go back|navigate up)\b/i;
const GENERIC_LABEL = /^(submit|ok|okay|click here|tap here|press here|go|button)$/i;
const EMOJI = /(?![©®™‼⁉])\p{Extended_Pictographic}/u;
const ERROR_SCREEN = /(Render Error|Uncaught Error|Something went wrong|Unable to resolve module|Invariant Violation|TypeError: |ReferenceError: |is not a function|Cannot read propert(y|ies) of)/;
const ERROR_NOISE = /(Permissions policy violation|React DevTools|^Warning: |act\(\.\.\.\)|pointerEvents is deprecated|shadow\*|textShadow|style props are deprecated|Failed to load resource|Cannot record touch|Unexpected text node|useNativeDriver|Running application|Animated: |deprecated|Download the React|Expo Router|\[expo-|Layout children must be of type|React does not recognize|is not a valid (DOM )?(prop|attribute)|unique "key" prop|validateDOMNesting|Invalid DOM property|Received `(true|false)` for a non-boolean)/i;
const ABORTED = /ERR_ABORTED|NS_BINDING_ABORTED|cancel/i;
const REQUEST_NOISE = /(favicon|\.map(\?|$)|\/symbolicate|\/logs|\/message|\/hot|\/status|__expo|\/_expo\/|\/inspector|\/debugger)/i;

const GARBAGE = [
  [/\blorem ipsum\b/i, 'lorem ipsum'], [/\bdolor sit amet\b/i, 'lorem ipsum'],
  [/(^|[\s:(])undefined(?=$|[\s.,)])/, 'undefined'], [/(^|[\s:($])NaN(?=$|[\s.,)%])/, 'NaN'], [/(^|[\s:(])null(?=$|[\s.,)])/, 'null'],
  [/\[object Object\]/, '[object Object]'], [/\{\{[^}]{0,60}\}\}/, 'unrendered {{ }}'], [/\$\{[^}]{0,60}\}/, 'unrendered ${ }'],
  [/\b(TODO|FIXME|TBD)\b/, 'TODO/FIXME/TBD'],
];
const SCAFFOLD = [
  [/Power Apps Standalone/i, 'template starter'], [/Build your first screen/i, 'template starter'], [/Open up App\.(tsx|js)/i, 'Expo starter'],
  [/\bEdit app\//i, 'Expo starter'], [/Welcome to Expo/i, 'Expo starter'], [/\bComing soon\b/i, 'placeholder'], [/\bScreen name\b/i, 'placeholder'],
  [/\bSample screen\b/i, 'placeholder'], [/^My App$/m, 'placeholder'], [/\bYour app\b/, 'placeholder'],
];
const INTERNAL = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, 'GUID'],
  [/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'ISO timestamp'],
  [/(^|[^\d])1\d{12}($|[^\d])/, 'epoch timestamp'],
];
const WHOLE_CODE = [
  [/^[a-z]{2,}(?:[A-Z][a-z0-9]+)+$/, 'camelCase code'],
  [/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/, 'snake_case code'],
  [/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/, 'SCREAMING_CASE code'],
  [/^(true|false)$/, 'raw boolean'],
];
// Units and product names that look like code: mmHg, iPhone, macOS.
const NOT_CODE = /^(mmHg|cmH2O|mEq|mL|dL|pH|iPhone|iPad|iPadOS|macOS|watchOS|tvOS|eBay|iCloud|eSIM|eMail)$/;
const INLINE_CODE = [[/(^|[\s:(])([a-z]{2,}[A-Z][a-z]+[A-Za-z]*)(?=$|[\s.,)])/, 'camelCase code'], [/(^|[\s:(])([a-z0-9]{2,8}_[a-z][a-z0-9_]+)(?=$|[\s.,)])/, 'column or code name']];
const KEYBOARD = [
  [/\bsearch\b/i, ['search'], 'search'],
  [/e-?mail/i, ['email'], 'email'], [/\b(phone|mobile|tel)\b/i, ['tel'], 'phone'],
  [/\b(qty|quantity|count|amount|number|price|cost|total|age|weight|temperature|temp|pulse|heart rate|bp|systolic|diastolic|pin)\b/i, ['numeric', 'decimal', 'number', 'tel'], 'number'],
  [/\b(url|website|web site|link)\b/i, ['url'], 'URL'],
];
const LONG_TEXT = /\b(notes?|description|comments?|details|observations?|summary|reason|explanation|explain)\b/i;

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pathOnly = (key) => key.replace(/ \([^)]*\)$/, '');

const GATE_WHEN = {
  'ACC-01': (f) => !!f.gateHit,
  'ACC-03': () => true,
  'LAY-01': () => true, 'LAY-02': () => true, 'LAY-04': () => true,
  'SCR-01': () => true,
  'FLOW-01': () => true,
  'VIS-04': () => true, 'FIT-01': () => true,
};

function makeIssue(id, route, fields) {
  const cat = loadCatalog().byId.get(id);
  if (!cat) throw new Error(`Unknown catalog id ${id}`);
  const f = { ...fields, viewports: fields.viewports || [] };
  const gate = cat.gate && GATE_WHEN[id] && GATE_WHEN[id](f) ? cat.gate : null;
  return {
    id, variant: fields.variant || null, dimension: cat.dimension, detection: 'auto', gate,
    severity: gate ? 'major' : fields.severity || cat.severity, title: fields.title || cat.title, route,
    viewports: fields.viewports || [], aboveFold: fields.aboveFold !== false, summary: fields.summary,
    instances: (fields.instances || []).slice(0, 10), instanceCount: fields.instanceCount != null ? fields.instanceCount : (fields.instances || []).length,
    metrics: fields.metrics || {}, screenshot: fields.screenshot || null,
  };
}

const ok = (t) => !!(t && !t.error && t.document);
const contentBlocks = (t) => (t.textBlocks || []).filter((b) => !b.inTabBar);
const bodySizeOf = (t) => {
  const tally = new Map();
  for (const b of contentBlocks(t)) if (b.textLength >= 15 && !b.isHeading && !b.inControl) tally.set(b.fontSize, (tally.get(b.fontSize) || 0) + b.textLength);
  return [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => k)[0] || null;
};
const normFamily = (f) => String(f || '').toLowerCase().replace(/[_\s-]+/g, '').replace(/\d{3}\w*$/, '');
const shot = (rec, theme = 'light') => ((rec.screenshots || {})[theme] || {}).fold || null;

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
}

// Findings about how react-native-web writes the DOM rather than about the app: a React Native header role has no
// level on web (aria-required-attr on role="heading"), and a ScrollView is not keyboard-focusable on web, which a phone
// never needs (scrollable-region-focusable).
function webArtifact(rule, node) {
  if (rule === 'scrollable-region-focusable') return true;
  if (rule === 'aria-required-attr' && /role="heading"/.test(node.html || '')) return true;
  return false;
}

function axeChecks(rec, darkSupported) {
  const issues = [];
  const grouped = new Map();
  for (const theme of ['light', 'dark']) {
    for (const v of (rec.axe || {})[theme] || []) {
      if (AXE_IGNORE.has(v.id)) continue;
      const kept = (v.nodes || []).filter((n) => !webArtifact(v.id, n));
      if ((v.nodes || []).length && !kept.length) continue;
      const wcag = (v.tags || []).some((t) => /^wcag2/.test(t));
      let id = AXE_MAP[v.id] || (wcag ? 'ACC-11' : null);
      if (!id) continue;
      // Dark mode adds only its own contrast failures; everything else repeats the light screen.
      if (theme === 'dark') { if (v.id !== 'color-contrast' || !darkSupported) continue; id = 'DRK-02'; }
      let g = grouped.get(id);
      if (!g) { g = { id, rules: new Map(), themes: new Set() }; grouped.set(id, g); }
      g.themes.add(theme);
      const r = g.rules.get(v.id) || { id: v.id, impact: v.impact, helpUrl: v.helpUrl, nodes: [], nodeCount: 0 };
      const nodes = kept;
      r.nodeCount = Math.max(r.nodeCount, (v.nodeCount || (v.nodes || []).length) - ((v.nodes || []).length - nodes.length));
      for (const n of nodes) if (!r.nodes.some((x) => x.target === n.target)) r.nodes.push(n);
      g.rules.set(v.id, r);
    }
  }
  for (const g of [...grouped.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const rules = [...g.rules.values()];
    const nodes = rules.flatMap((r) => r.nodes.map((n) => ({ ...n, rule: r.id })));
    const count = rules.reduce((a, r) => a + r.nodeCount, 0);
    const ratios = nodes.map((n) => n.contrastRatio).filter((x) => typeof x === 'number');
    const severity = g.id === 'ACC-11' ? (rules.some((r) => ['critical', 'serious'].includes(r.impact)) ? 'major' : 'minor') : undefined;
    issues.push(makeIssue(g.id, rec.key, {
      severity, gateHit: g.id === 'ACC-01' && ratios.length > 0 && Math.min(...ratios) < 2.5, viewports: [...g.themes],
      summary: `${count} element(s) fail axe rule(s) ${rules.map((r) => r.id).join(', ')}${g.id === 'DRK-02' ? ' in dark mode' : ''}.`,
      instances: nodes.map((n) => ({ selector: n.target, detail: n.rule === 'color-contrast' && n.contrastRatio ? `contrast ${n.contrastRatio}:1 (${n.fgColor} on ${n.bgColor}, ${n.fontSize})` : `${n.rule}: ${n.html}` })),
      instanceCount: count, metrics: { rules: rules.map((r) => ({ id: r.id, impact: r.impact, helpUrl: r.helpUrl })) }, screenshot: shot(rec, g.id === 'DRK-02' ? 'dark' : 'light'),
    }));
  }
  return issues;
}

// The plugin's own screen-quality validator findings for this screen's file.
const VALIDATOR_MAP = {
  'dynamic-type-disabled': 'ACC-09',
  'missing-safe-area-chrome': 'SAF-01', 'loading-branch-missing-safe-area': 'SAF-01', 'error-branch-missing-safe-area': 'SAF-01', 'absolute-bottom-without-inset': 'SAF-01',
  'raw-hex': 'SYS-07',
  'inline-shadow': 'SYS-08', 'vague-token': 'SYS-08', 'unsupported-button-theme': 'SYS-08',
  'dominant-red-detail-header': 'VIS-03', 'redundant-status-cues': 'VIS-03',
};
function sourceChecks(rec, ctx) {
  const out = [];
  if (!rec.file) return out;
  const byId = new Map();
  for (const v of (ctx.validator || []).filter((x) => x.file === rec.file && VALIDATOR_MAP[x.rule])) {
    const id = VALIDATOR_MAP[v.rule];
    byId.set(id, (byId.get(id) || []).concat(v));
  }
  for (const [id, list] of [...byId.entries()].sort()) {
    out.push(makeIssue(id, rec.key, {
      viewports: ['source'], aboveFold: false, summary: `${list.length} finding(s) in ${rec.file} from the plugin's screen-quality validator (${[...new Set(list.map((v) => v.rule))].join(', ')}).`,
      instances: list.map((v) => ({ selector: `${v.file}:${v.line}`, detail: `${v.rule}: ${v.match}`.slice(0, 160) })), instanceCount: list.length, metrics: { source: true },
    }));
  }
  return out;
}

function textFindings(blocks, patterns, whole = false) {
  const hits = [];
  for (const b of blocks) {
    for (const [re, label] of patterns) {
      if (re.test(whole ? b.text.trim() : b.text)) { hits.push({ selector: b.selector, detail: `${label}: "${b.text.slice(0, 50)}"` }); break; }
    }
  }
  return hits;
}

function checkScreen(rec, ctx) {
  const issues = [];
  const L = rec.themes && ok(rec.themes.light) ? rec.themes.light : null;
  const D = rec.themes && ok(rec.themes.dark) ? rec.themes.dark : null;
  if (!L) return issues;
  const add = (id, f) => issues.push(makeIssue(id, rec.key, { viewports: ['light'], screenshot: shot(rec), ...f }));
  const vh = L.viewport.height, vw = L.viewport.width;
  const blocks = contentBlocks(L);
  const words = blocks.reduce((n, b) => n + b.text.split(/\s+/).filter((w) => w.length > 1).length, 0);
  const controls = (L.controls || []).filter((c) => !c.disabled);

  // ---- States ----
  const errorText = (L.document.visibleText || '').match(ERROR_SCREEN);
  const loadError = (rec.errors || []).find((e) => e.type === 'pageerror');
  if (errorText || (loadError && words < 10)) {
    add('SCR-01', { summary: errorText ? `The screen shows "${errorText[0]}".` : `The screen threw while rendering: ${loadError.message.slice(0, 120)}`, instances: [{ selector: 'screen', detail: (errorText ? errorText[0] : loadError.message).slice(0, 150) }] });
  } else if (words < T.blankWords && !(L.images || []).length && !(L.inputs || []).length && !(L.progress || []).length) {
    add('SCR-02', { summary: `Only ${words} word(s) visible outside the tab bar, with no image or field.`, metrics: { words } });
  }
  if ((L.progress || []).length && words < T.loadingWords) add('STA-03', { summary: 'A loading indicator is still showing after the screen settled.', instances: L.progress.map((p) => ({ selector: p.selector, detail: `${p.width}x${p.height}` })) });
  if (rec.loading && rec.loading.spinnerOnlyMs >= T.spinnerMs) add('STA-04', { summary: `A centered spinner was the only content for about ${rec.loading.spinnerOnlyMs}ms while the screen loaded.`, metrics: rec.loading });
  const errs = (rec.errors || []).filter((e) => !ERROR_NOISE.test(e.message || ''));
  if (errs.length) add('STA-01', { aboveFold: false, summary: `${errs.length} script error(s) while the screen loaded.`, instances: errs.slice(0, 6).map((e) => ({ selector: e.type, detail: (e.message || '').slice(0, 150) })) });
  const failed = (rec.failedRequests || []).filter((r) => !REQUEST_NOISE.test(r.url || '') && !ABORTED.test(r.reason || ''));
  if (failed.length) add('STA-06', { aboveFold: false, summary: `${failed.length} request(s) failed.`, instances: failed.slice(0, 6).map((r) => ({ selector: r.type || 'request', detail: `${r.status} ${r.url}` })) });
  const broken = (L.images || []).filter((i) => i.complete && i.naturalWidth === 0);
  if (broken.length) add('STA-02', { summary: `${broken.length} image(s) failed to load.`, instances: broken.map((i) => ({ selector: i.selector, detail: i.src })) });
  const pressed = rec.pressed && (rec.pressed.results || []).filter((x) => x.changed !== null);
  if (pressed && pressed.length >= 2) {
    const flat = pressed.filter((x) => !x.changed);
    if (flat.length > pressed.length / 2) add('STA-05', { summary: `${flat.length} of ${pressed.length} pressed controls showed no visible change.`, instances: flat.map((x) => ({ selector: 'control', detail: x.label })) });
  }

  // ---- Screen purpose and hierarchy ----
  const titled = (L.headings || []).some((h) => h.top >= 0 && h.top < vh * T.titleZone) || blocks.some((b) => b.top >= 0 && b.top < vh * T.titleZone && b.fontSize >= T.titleSize && Number(b.fontWeight) >= 600);
  if (!titled && words >= T.blankWords) add('SCR-04', { summary: 'No heading or bold text of 18px or more in the top quarter of the screen.' });
  const body = bodySizeOf(L);
  const largest = Math.max(0, ...blocks.map((b) => b.fontSize));
  if (body && largest && largest / body < T.typeRatio) add('TYP-01', { summary: `The largest text is ${largest}px against ${body}px body text (ratio ${round(largest / body)}).`, metrics: { body, largest } });
  if (!(L.headings || []).length && words >= T.blankWords) add('ACC-06', { summary: 'No heading element or role="heading" on the screen.' });
  const tiny = blocks.filter((b) => b.fontSize < T.tinyText && b.text.length >= 2 && b.opacity >= 0.5);
  if (tiny.length) add('ACC-07', { summary: `${tiny.length} text element(s) below ${T.tinyText}px.`, instances: tiny.map((b) => ({ selector: b.selector, detail: `${b.fontSize}px "${b.text.slice(0, 40)}"` })) });
  if (body && body < T.bodyMin) add('ACC-08', { summary: `Body text is ${body}px.`, metrics: { body } });

  // ---- Copy ----
  const garbage = textFindings(blocks, GARBAGE);
  if (garbage.length) add('CON-01', { summary: `${garbage.length} text element(s) contain placeholder or broken values.`, instances: garbage });
  const internal = textFindings(blocks, INTERNAL).concat(textFindings(blocks.filter((b) => b.text.length <= 40 && !NOT_CODE.test(b.text.trim())), WHOLE_CODE, true));
  for (const b of blocks) {
    if (internal.some((x) => x.selector === b.selector)) continue;
    for (const [re, label] of INLINE_CODE) {
      const m = re.exec(b.text);
      if (m && !NOT_CODE.test(m[2]) && !/@|\.\w/.test(b.text.slice(Math.max(0, m.index - 1), m.index + m[0].length + 2))) { internal.push({ selector: b.selector, detail: `${label}: "${b.text.slice(0, 50)}"` }); break; }
    }
  }
  if (internal.length) add('CON-02', { summary: `${internal.length} text element(s) show internal values.`, instances: internal });
  const generic = controls.filter((c) => GENERIC_LABEL.test((c.visibleText || c.name || '').trim()));
  if (generic.length) add('CON-03', { summary: `${generic.length} button(s) with a generic label.`, instances: generic.map((c) => ({ selector: c.selector, detail: `"${c.visibleText || c.name}"` })) });
  // The same word twice in a row ("Zone Zone A"); a few words legitimately repeat ("very very", "had had") but rarely in UI.
  const repeated = blocks.filter((b) => /\b([A-Za-z]{3,})\s+\1\b/i.test(b.text)).map((b) => ({ selector: b.selector, detail: `"${b.text.slice(0, 50)}"` }));
  if (repeated.length) add('CON-06', { summary: `${repeated.length} text element(s) repeat a word.`, instances: repeated });
  const scaffold = textFindings(blocks, SCAFFOLD);
  if (scaffold.length) add('CON-04', { summary: 'Template or placeholder copy is visible.', instances: scaffold });
  const placeholderImgs = (L.images || []).filter((i) => { try { return PLACEHOLDER_IMG.test(new URL(i.src).hostname); } catch { return false; } });
  if (placeholderImgs.length) add('CON-05', { summary: `${placeholderImgs.length} image(s) from a placeholder service.`, instances: placeholderImgs.map((i) => ({ selector: i.selector, detail: i.src })) });

  // ---- Forms ----
  const kb = [], longText = [], placeholderOnly = [];
  for (const i of L.inputs || []) {
    const label = `${i.label} ${i.labelAbove} ${i.placeholder}`;
    const name = (i.label || i.labelAbove || i.placeholder).slice(0, 40);
    const hint = [i.type, i.inputMode, i.autoComplete].filter(Boolean).join(' ').toLowerCase();
    // The first field type the label names decides the keyboard it needs ("Search bin number" is a search field).
    const kind = KEYBOARD.find(([re]) => re.test(label));
    if (kind && !kind[1].some((w) => hint.includes(w))) kb.push({ selector: i.selector, detail: `${kind[2]} field "${name}" (type ${i.type || 'text'}, inputMode ${i.inputMode || 'none'})` });
    if (i.tag === 'input' && LONG_TEXT.test(label) && !/search/i.test(label)) longText.push({ selector: i.selector, detail: `"${name}" is a one-line input` });
    if (i.placeholder && !i.label && !i.labelAbove) placeholderOnly.push({ selector: i.selector, detail: `only the placeholder "${i.placeholder.slice(0, 40)}"` });
  }
  if (kb.length) add('FRM-01', { summary: `${kb.length} field(s) open the wrong keyboard.`, instances: kb });
  if (longText.length) add('FRM-02', { summary: `${longText.length} long-text field(s) are one line.`, instances: longText });
  if (placeholderOnly.length) add('FRM-03', { summary: `${placeholderOnly.length} field(s) have no visible or accessible label.`, instances: placeholderOnly });

  // ---- Touch ----
  const sizeOf = (c) => Math.min(c.targetWidth || c.width, c.targetHeight || c.height);
  const tappable = controls.filter((c) => !c.inTabBar && !['textbox', 'combobox', 'switch', 'checkbox', 'radio', 'slider'].includes(c.role) && !['input', 'textarea', 'select'].includes(c.tag));
  const small = tappable.filter((c) => sizeOf(c) < T.touchMin);
  if (small.length) {
    const smallest = Math.min(...small.map(sizeOf));
    add('TCH-01', { severity: smallest < T.touchMajor ? 'major' : 'minor', summary: `${small.length} control(s) smaller than ${T.touchMin}x${T.touchMin} (smallest side ${smallest}px).`,
      instances: small.map((c) => ({ selector: c.selector, detail: `${c.targetWidth || c.width}x${c.targetHeight || c.height} "${c.name || c.visibleText || '(no name)'}"` })), metrics: { smallest } });
  }
  // Primary actions are buttons and links (not tabs or segments); "only in the top bar" means compact controls in the
  // fixed chrome above the content, not a full-width call to action placed in the content.
  // A filled chip or segment (a selected filter) is a state, not an action, so a filled control counts only when wide.
  const primary = controls.filter((c) => c.aboveFold && !c.inTabBar && ['button', 'link'].includes(c.role) && ((c.filled && c.width >= vw * 0.3) || /^(\+|add|new|create)\b/i.test((c.name || c.visibleText || '').trim())));
  const inTopBar = (c) => c.top < vh * T.thumbTop && !c.inScroll && c.width < vw * 0.6;
  if (primary.length && primary.every(inTopBar)) add('TCH-02', { summary: `The primary action${primary.length > 1 ? 's sit' : ' sits'} only in the top bar.`, instances: primary.map((c) => ({ selector: c.selector, detail: `"${c.name || c.visibleText}" at ${c.top}px` })) });
  const nested = controls.filter((c) => c.nestedIn && !['input', 'textarea', 'select'].includes(c.tag));
  if (nested.length) add('TCH-03', { summary: `${nested.length} tappable element(s) inside another tappable element.`, instances: nested.map((c) => ({ selector: c.selector, detail: `inside ${c.nestedIn}` })) });
  const nameless = controls.filter((c) => !c.name && !c.inTabBar && !['input', 'textarea', 'select'].includes(c.tag));
  if (nameless.length) add('ACC-04', { summary: `${nameless.length} control(s) have no accessible name.`, instances: nameless.map((c) => ({ selector: c.selector, detail: `${c.iconOnly ? 'icon-only ' : ''}${c.tag} ${c.width}x${c.height}` })) });
  const roleless = controls.filter((c) => !c.explicitRole);
  if (roleless.length) add('ACC-05', { summary: `${roleless.length} tappable element(s) without a role.`, instances: roleless.map((c) => ({ selector: c.selector, detail: c.name || '(no name)' })) });
  issues.push(...axeChecks(rec, ctx.darkSupported(rec)));
  if (rec.reducedMotion && rec.reducedMotion.some((a) => a.infinite)) add('ACC-10', { aboveFold: false, summary: 'A looping animation keeps running with reduced motion requested.', instances: rec.reducedMotion.filter((a) => a.infinite).map((a) => ({ selector: a.selector, detail: a.animation })) });

  // ---- Navigation ----
  const isTabRoot = ctx.tabRoots.includes(rec.pattern);
  const hasBack = controls.some((c) => c.top < vh * 0.2 && (BACK.test(c.name || '') || BACK.test(c.visibleText || '') || (c.iconOnly && c.left < 60 && c.top < vh * 0.15)));
  if (!isTabRoot && !L.tabBar && !hasBack) add('NAV-03', { summary: 'No tab bar and no Back, Close, or Cancel control at the top of the screen.' });
  if (L.tabBar && L.tabBar.items.length > T.maxTabs) add('NAV-04', { summary: `${L.tabBar.items.length} tabs.`, instances: L.tabBar.items.map((t) => ({ selector: 'tab', detail: t.name })) });
  if (L.tabBar && L.tabBar.items.some((t) => !t.text)) add('NAV-05', { summary: 'Some tabs have no visible label.', instances: L.tabBar.items.filter((t) => !t.text).map((t) => ({ selector: 'tab', detail: t.name || t.href || '(icon only)' })) });
  const depth = ctx.depth[rec.pattern];
  if (ctx.graphUsable && rec.pattern && depth === undefined) add('NAV-01', { aboveFold: false, summary: `No tap path from ${ctx.entry} leads to ${rec.pattern} in the screen source.`, metrics: { entry: ctx.entry } });
  else if (ctx.graphUsable && depth > T.deepTaps) add('NAV-02', { aboveFold: false, summary: `${rec.pattern} is ${depth} taps from the nearest tab.`, metrics: { depth } });

  // ---- Layout ----
  if ((L.overflowers || []).length) add('LAY-01', { summary: `${L.overflowers.length} element(s) extend past the right edge of the ${vw}px screen.`, instances: L.overflowers.map((o) => ({ selector: o.selector, detail: `right edge ${o.right}px${o.text ? ` "${o.text}"` : ''}` })) });
  if ((L.overlaps || []).length) add('LAY-02', { summary: `${L.overlaps.length} pair(s) of overlapping text.`, instances: L.overlaps.map((o) => ({ selector: o.a, detail: `"${o.aText}" overlaps "${o.bText}" (${Math.round(o.ratio * 100)}%)` })) });
  const clipped = blocks.filter((b) => b.clipped);
  if (clipped.length) add('LAY-03', { summary: `${clipped.length} text element(s) cut off without an ellipsis.`, instances: clipped.map((b) => ({ selector: b.selector, detail: `"${b.text.slice(0, 40)}"` })) });
  if (rec.bottom && (rec.bottom.hidden || []).length) add('LAY-04', { aboveFold: false, summary: `Scrolled to the end, ${rec.bottom.hidden.reduce((n, h) => n + h.count, 0)} element(s) sit under a pinned bottom bar.`, instances: rec.bottom.hidden.flatMap((h) => h.items.map((x) => ({ selector: h.bar, detail: `"${x.text}" ends at ${x.bottom}px, bar starts at ${h.barTop}px` }))) });
  if (L.topChrome != null && L.topChrome > vh * T.topChrome) add('LAY-05', { summary: `The fixed area above the content is ${L.topChrome}px (${Math.round((L.topChrome / vh) * 100)}% of the screen).`, metrics: { topChrome: L.topChrome } });
  if (rec.narrow && ((rec.narrow.overflowers || []).length || (rec.narrow.overlaps || []).length)) {
    add('LAY-06', { viewports: ['narrow'], aboveFold: false, summary: `At 320px wide, ${(rec.narrow.overflowers || []).length} element(s) are cut off and ${(rec.narrow.overlaps || []).length} text pair(s) overlap.`,
      instances: (rec.narrow.overflowers || []).map((o) => ({ selector: o.selector, detail: `right edge ${o.right}px` })).concat((rec.narrow.overlaps || []).map((o) => ({ selector: o.a, detail: `"${o.aText}" overlaps "${o.bText}"` }))) });
  }

  // ---- Dark mode ----
  if (D) {
    if (!ctx.darkSupported(rec)) {
      if (!ctx.lightOnly) add('DRK-01', { viewports: ['dark'], screenshot: shot(rec, 'dark'), summary: `With dark mode requested, the screen background stays ${D.document.screenBg}.` });
    } else {
      const area = vw * vh;
      const bright = Object.entries(D.foldFills || {}).filter(([c]) => { const p = parseColor(c); return p && p.a >= 0.9 && toHsl(p).l > 0.85; });
      const brightArea = bright.reduce((n, [, a]) => n + a, 0);
      if (brightArea / area >= T.darkBright) add('DRK-03', { viewports: ['dark'], screenshot: shot(rec, 'dark'), summary: `Near-white fills cover ${Math.round((brightArea / area) * 100)}% of the first screen in dark mode.`, instances: bright.map(([c, a]) => ({ selector: c, detail: `${Math.round((a / area) * 100)}% of the screen` })) });
    }
  }

  // ---- Design system ----
  const spacing = Object.keys(L.spacing || {}).map(Number).filter((v) => v > 2 && v <= T.gridMax);
  const offGrid = spacing.filter((v) => v % 4 !== 0).sort((a, b) => a - b);
  if (spacing.length >= 5 && offGrid.length / spacing.length > T.gridShare) add('SYS-01', { aboveFold: false, summary: `${offGrid.length} of ${spacing.length} distinct spacing values are off the 4px grid: ${offGrid.join(', ')}px.`, metrics: { offGrid } });
  const radii = Object.keys(L.radii || {}).filter((k) => k !== 'pill');
  if (radii.length > T.maxRadii) add('SYS-02', { aboveFold: false, summary: `${radii.length} corner radii: ${radii.map(Number).sort((a, b) => a - b).join(', ')}px.` });
  const shadows = Object.keys(L.shadows || {});
  if (shadows.length > T.maxShadows) add('SYS-03', { aboveFold: false, summary: `${shadows.length} distinct shadows.`, instances: shadows.slice(0, 6).map((s) => ({ selector: 'box-shadow', detail: s.slice(0, 120) })) });
  const sizes = [...new Set(blocks.map((b) => Math.round(b.fontSize * 2) / 2))].sort((a, b) => a - b);
  if (sizes.length > T.maxSizes) add('SYS-04', { aboveFold: false, summary: `${sizes.length} font sizes: ${sizes.join(', ')}px.` });
  const families = [...new Set(blocks.map((b) => b.fontFamily).filter((f) => f && !ICON_FAMILY.test(f) && !GENERIC_FAMILY.has(f.toLowerCase())))];
  if (families.length > T.maxFamilies) add('SYS-05', { aboveFold: false, summary: `${families.length} font families: ${families.join(', ')}.` });
  const chroma = Object.entries(L.colors || {}).map(([key, count]) => ({ key, count, color: parseColor(key) })).filter((e) => isAccent(e.color));
  const palette = clusterColors(chroma);
  if (palette.length > T.maxPalette) add('SYS-06', { aboveFold: false, summary: `${palette.length} distinct chromatic colors: ${palette.map((c) => toHex(c.color)).join(', ')}.` });
  if (ctx.tokenColors.length) {
    const far = (p) => ctx.tokenColors.every((t) => deltaE(t, p) > T.offBrandDelta);
    const offBrand = [];
    for (const [c, a] of Object.entries(L.foldFills || {})) { const p = parseColor(c); if (isAccent(p) && a / (vw * vh) >= T.offBrandArea && far(p)) offBrand.push({ selector: 'fill', detail: `${toHex(p)} covers ${Math.round((a / (vw * vh)) * 100)}%` }); }
    const textColors = {};
    for (const b of blocks) textColors[b.color] = (textColors[b.color] || 0) + 1;
    for (const [c, n] of Object.entries(textColors)) { const p = parseColor(c); if (isAccent(p) && n >= T.offBrandText && far(p)) offBrand.push({ selector: 'text', detail: `${toHex(p)} on ${n} text elements` }); }
    if (offBrand.length) add('SYS-09', { aboveFold: false, summary: `${offBrand.length} color(s) not close to any brand token.`, instances: offBrand });
  }
  const accents = [];
  for (const [c, a] of Object.entries(L.foldFills || {})) { const p = parseColor(c); if (isAccent(p) && a / (vw * vh) >= T.accentArea) accents.push({ key: c, count: a, color: p }); }
  for (const b of blocks.filter((x) => x.aboveFold)) { const p = parseColor(b.color); if (isAccent(p)) accents.push({ key: b.color, count: 1, color: p }); }
  const hues = clusterColors(accents, 20);
  if (hues.length > T.maxAccents) add('VIS-01', { summary: `${hues.length} non-neutral colors on the first screen: ${hues.map((h) => toHex(h.color)).join(', ')}.` });
  const emoji = blocks.filter((b) => b.text.length <= 3 && EMOJI.test(b.text)).map((b) => ({ selector: b.selector, detail: `"${b.text}"` }))
    .concat(controls.filter((c) => EMOJI.test(c.name || '')).map((c) => ({ selector: c.selector, detail: `"${c.name.slice(0, 30)}"` })));
  if (emoji.length) add('VIS-02', { summary: `${emoji.length} emoji used as icons.`, instances: emoji });
  if ((L.fonts.syntheticWeights || []).length) add('VIS-04', { summary: `${L.fonts.syntheticWeights.length} text element(s) use a weight their font did not load.`, instances: L.fonts.syntheticWeights.map((s) => ({ selector: s.selector, detail: `${s.family} ${s.weight} "${s.text}"` })) });

  // ---- Brand fit ----
  if (ctx.declaredFonts.length && blocks.length >= 5) {
    const share = blocks.filter((b) => ctx.declaredFonts.some((f) => normFamily(b.fontFamily).startsWith(normFamily(f)))).length / blocks.length;
    if (share < T.declaredShare) add('FIT-02', { aboveFold: false, summary: `Only ${Math.round(share * 100)}% of the text uses the declared font(s) ${ctx.declaredFonts.join(', ')}.`, metrics: { share: round(share) } });
  }
  if (L.tabBar && ctx.accent) {
    const sel = L.tabBar.items.find((t) => t.selected);
    if (sel && sel.color === NAV_DEFAULT_BLUE && deltaE(ctx.accent, parseColor(NAV_DEFAULT_BLUE)) > T.accentUsedDelta) add('FIT-03', { summary: `The selected tab "${sel.text}" uses the library default blue, not the brand accent ${toHex(ctx.accent)}.` });
  }
  issues.push(...sourceChecks(rec, ctx));
  return issues;
}

// Checks across all screens of the app, and the walked tasks.
function appChecks(evidence, ctx) {
  const issues = [];
  const screens = (evidence.screens || []).filter((s) => s.themes && ok(s.themes.light));
  for (const m of (evidence.app || {}).missing || []) {
    issues.push(makeIssue('SCR-03', m.pattern || m.route, { viewports: ['source'], aboveFold: false, summary: `The Screen Map lists "${m.name || m.route}" at ${m.file}, but the file does not exist.`, instances: [{ selector: m.file, detail: m.route }] }));
  }
  // Tab screens share one header pattern; pushed screens put the title beside a back button, so they are not compared.
  const pos = screens.filter((s) => ctx.tabRoots.includes(s.pattern)).map((s) => ({ s, h: s.themes.light.firstHeading })).filter((x) => x.h && x.h.top < x.s.themes.light.viewport.height * 0.2);
  if (pos.length >= 3) {
    const mode = (vals) => { const t = new Map(); for (const v of vals) t.set(v, (t.get(v) || 0) + 1); return [...t.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]; };
    const left = mode(pos.map((x) => Math.round(x.h.left / 4) * 4));
    const top = mode(pos.map((x) => Math.round(x.h.top / 4) * 4));
    for (const { s, h } of pos) {
      if (Math.abs(h.left - left) > T.titleShift || Math.abs(h.top - top) > T.titleShift) {
        issues.push(makeIssue('NAV-06', s.key, { viewports: ['light'], screenshot: shot(s), summary: `The title "${h.text.slice(0, 30)}" is at ${h.left},${h.top}px; most screens put it at about ${left},${top}px.`, metrics: { left: h.left, top: h.top } }));
      }
    }
  }
  for (const f of ctx.loadedFonts) {
    const nf = normFamily(f);
    const loaded = screens.some((s) => (s.themes.light.fonts.faces || []).some((x) => x.status === 'loaded' && normFamily(x.family).startsWith(nf))
      || Object.entries(s.themes.light.fonts.availability || {}).some(([fam, avail]) => avail && normFamily(fam).startsWith(nf)));
    if (!loaded && screens.length) issues.push(makeIssue('FIT-01', screens[0].key, { viewports: ['light'], screenshot: shot(screens[0]), summary: `The app loads ${f}, but no screen rendered it.`, instances: [{ selector: 'font', detail: f }] }));
  }
  if (ctx.accent && screens.length) {
    const used = screens.some((s) => Object.keys(s.themes.light.colors || {}).some((c) => { const p = parseColor(c); return p && deltaE(p, ctx.accent) <= T.accentUsedDelta; }));
    if (!used) issues.push(makeIssue('FIT-04', screens[0].key, { viewports: ['light'], screenshot: shot(screens[0]), aboveFold: false, summary: `The brand accent ${toHex(ctx.accent)} (${ctx.accentToken}) is not rendered on any screen.` }));
  }
  for (const f of evidence.flows || []) {
    const key = `Task: ${f.key}`;
    if (f.setupError) continue;
    if (!f.completed) {
      const failedStep = (f.steps || []).find((st) => !st.ok);
      const at = failedStep ? `step ${failedStep.n} (${failedStep.label})` : 'the start';
      issues.push(makeIssue('FLOW-01', key, { viewports: ['light'], screenshot: failedStep ? failedStep.shot : null, aboveFold: false, summary: `"${f.name}" stopped at ${at}: ${(failedStep && failedStep.error) || f.error || 'unknown error'}`, instances: failedStep ? [{ selector: failedStep.path || f.start, detail: failedStep.error || '' }] : [], metrics: { failedAt: f.failedAt } }));
      continue;
    }
    if ((f.clicks || 0) > T.flowTaps) issues.push(makeIssue('FLOW-02', key, { viewports: ['light'], aboveFold: false, summary: `"${f.name}" takes ${f.clicks} taps.`, metrics: { clicks: f.clicks } }));
    if (f.back && !f.back.ok) issues.push(makeIssue('FLOW-03', key, { viewports: ['light'], aboveFold: false, summary: `${f.back.reason} (from ${f.back.from} to ${f.back.to || 'nowhere'})`, metrics: f.back }));
  }
  return issues;
}

// Facts shared by all screens: navigation, brand tokens, declared fonts, dark-mode support.
function contextOf(evidence) {
  const app = evidence.app || {};
  const nav = app.navigation || {};
  const tabRoots = nav.tabRoots || [];
  const graphUsable = Object.values(nav.edges || {}).some((e) => e.length) || tabRoots.length > 0;
  const design = app.design || {};
  const tokens = (design.tokens || {}).colors || {};
  const tokenColors = Object.values(tokens).map(hexToRgb).filter(Boolean).filter((c, i, arr) => arr.findIndex((x) => x.r === c.r && x.g === c.g && x.b === c.b) === i);
  const chromaticToken = ([, v]) => isAccent(hexToRgb(v));
  const accentEntry = Object.entries(tokens).find((e) => /^(accent|primary|brand)$/i.test(e[0]) && chromaticToken(e))
    || Object.entries(tokens).find((e) => /^(accent|primary|brand)/i.test(e[0]) && chromaticToken(e));
  const usable = (f) => !GENERIC_FAMILY.has(f.toLowerCase()) && !ICON_FAMILY.test(f);
  const declaredFonts = (design.fonts || []).filter(usable);
  const loadedFonts = (design.loadedFonts || []).filter(usable);
  const lightOnly = /\blight[- ]only\b|\bno dark mode\b|\bdark mode:\s*(no|none|off)\b/i.test(`${(design.designSystem || {}).excerpt || ''}\n${design.planDesign || ''}`);
  return {
    tabRoots, graphUsable, entry: nav.entry || tabRoots[0] || '/', depth: nav.depth || {},
    tokenColors, accent: accentEntry ? hexToRgb(accentEntry[1]) : null, accentToken: accentEntry ? accentEntry[0] : null,
    declaredFonts, loadedFonts, lightOnly,
    validator: ((evidence.source || {}).validator || {}).issues || [],
    darkSupported: (rec) => {
      const L = rec.themes && rec.themes.light, D = rec.themes && rec.themes.dark;
      if (!ok(L) || !ok(D)) return false;
      return L.document.screenBg !== D.document.screenBg || L.document.bodyBg !== D.document.bodyBg;
    },
  };
}

function profileFor(rec) {
  const L = rec.themes && ok(rec.themes.light) ? rec.themes.light : null;
  if (!L) return null;
  const blocks = contentBlocks(L);
  const body = bodySizeOf(L);
  const largest = Math.max(0, ...blocks.map((b) => b.fontSize));
  return { bodySize: body, largest, typeRatio: body ? round(largest / body) : null, families: [...new Set(blocks.map((b) => b.fontFamily))].slice(0, 4) };
}

function runChecks(evidence) {
  const ctx = contextOf(evidence);
  const issues = [];
  const profiles = {};
  for (const rec of evidence.screens || []) {
    issues.push(...checkScreen(rec, ctx));
    profiles[rec.key] = profileFor(rec);
  }
  issues.push(...appChecks(evidence, ctx));
  return { issues, profiles };
}

module.exports = { runChecks, checkScreen, appChecks, contextOf, profileFor, hexToRgb, pathOnly, webArtifact, isAccent, AXE_MAP, AXE_IGNORE, VALIDATOR_MAP, THRESHOLDS: T };
