'use strict';

/**
 * Power Pages OOB — install-time recolor of the vendored AI-control SVG icons.
 *
 * The compiled Sophia icons (`lib/sophia/constants/*.js`) hardcode their colors
 * as `React.createElement` props — e.g. `fill: "#424242"`, `"stop-color": "#335CCC"`,
 * `stopColor: '#335CCC'`. That stops them re-skinning with the site theme.
 *
 * This module rewrites ONLY those color literals to
 * `var(--ai-icon-<slot>, <orig-hex>)`, preserving the exact prop shape and quote
 * style. `var()` resolves correctly inside SVG presentation attributes (incl.
 * gradient `<stop>`s inside `<defs>`) on the evergreen-Chromium create-site
 * target, so no attribute→style rewriting is needed. The wrapper's scoped
 * `<style>` (see `_ai_controls/ai-theme.ts`) declares the `--ai-icon-*` vars from
 * the control's `theme` prop, which inherit into the SVG.
 *
 * The fallback hex makes each rewrite self-sufficient (works even without the
 * vars) AND idempotent: after a pass, each target hex survives only inside a
 * `var(..., #hex)` fallback, where it is no longer immediately preceded by
 * `<colorProp>: <quote>`, so no rule re-matches.
 *
 * The map is a strict whitelist of the exact themable hexes, so it can never
 * touch `fill: "none"`, `#FFFFFF` / `#E6E6E6` / `#FAFAFA` (Donut centre / Shimmer),
 * `white`, or `url(#gradientN)` gradient references.
 *
 * Consumed by: scripts/lib/install-ai-controls.js (constants copy),
 *              scripts/tests/components/recolor-ai-icons.test.js.
 */

/** The six CSS custom properties emitted by `ai-theme.ts` (keep in sync). */
const AI_ICON_VARS = Object.freeze([
  '--ai-icon-glyph',
  '--ai-icon-accent',
  '--ai-icon-accent-soft',
  '--ai-icon-danger',
  '--ai-icon-grad-from',
  '--ai-icon-grad-to',
]);

/** Exact themable hex → `--ai-icon-*` slot. Whitelist; anything else is left alone. */
const ICON_COLOR_SLOTS = Object.freeze({
  '#424242': '--ai-icon-glyph', // dismiss / dropdown / donut ring glyphs
  '#3B3A39': '--ai-icon-glyph', // refresh glyph
  '#B10E1C': '--ai-icon-danger', // warning
  '#0F6CBD': '--ai-icon-accent', // loader head
  '#B4D6FA': '--ai-icon-accent-soft', // loader track
  '#335CCC': '--ai-icon-grad-from', // sparkle gradient start
  '#8330E9': '--ai-icon-grad-to', // sparkle gradient end
});

function slotFor(hex) {
  return ICON_COLOR_SLOTS[hex.toUpperCase()];
}

const GLYPH_GROUP = '#424242|#3B3A39|#B10E1C|#0F6CBD|#B4D6FA';
const STOP_GROUP = '#335CCC|#8330E9';

/**
 * Rule set. Each rule's regex captures (prop/key bits, value-quote, target-hex)
 * and its `replace` rebuilds the same syntax with the hex wrapped in `var()`.
 * Regexes are tolerant of quote style and surrounding whitespace, and use `\b`
 * boundaries so `strokeWidth` / `stopOpacity` etc. are never matched.
 */
const RECOLOR_RULES = Object.freeze([
  {
    name: 'fill/stroke attribute',
    regex: new RegExp(`\\b(fill|stroke)\\b(\\s*:\\s*)(["'])(${GLYPH_GROUP})\\3`, 'gi'),
    replace: (_m, prop, sep, q, hex) => `${prop}${sep}${q}var(${slotFor(hex)}, ${hex})${q}`,
  },
  {
    name: 'kebab "stop-color" attribute',
    regex: new RegExp(`(["']stop-color["'])(\\s*:\\s*)(["'])(${STOP_GROUP})\\3`, 'gi'),
    replace: (_m, key, sep, q, hex) => `${key}${sep}${q}var(${slotFor(hex)}, ${hex})${q}`,
  },
  {
    name: 'camel stopColor (style object)',
    regex: new RegExp(`\\b(stopColor)\\b(\\s*:\\s*)(["'])(${STOP_GROUP})\\3`, 'gi'),
    replace: (_m, key, sep, q, hex) => `${key}${sep}${q}var(${slotFor(hex)}, ${hex})${q}`,
  },
]);

/**
 * Recolor a single compiled icon source. Pure. Returns the input unchanged when
 * it carries no themable colors (safe to run on any file). Idempotent.
 * @param {string} src
 * @returns {string}
 */
function recolorIconSource(src) {
  if (typeof src !== 'string') return src;
  let out = src;
  for (const rule of RECOLOR_RULES) out = out.replace(rule.regex, rule.replace);
  return out;
}

function countMatches(src, literal) {
  const re = new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const m = src.match(re);
  return m ? m.length : 0;
}

/**
 * Post-transform sanity guard. After `recolorIconSource`, every themable hex
 * should live ONLY inside a `var(--ai-icon-*, #hex)` fallback. If a recompile of
 * the monorepo changes formatting so a rule silently misses, a raw occurrence
 * survives — this reports it so the installer can emit a NON-FATAL warning.
 * @param {string} src - already-transformed source
 * @returns {Array<{hex:string, slot:string, remaining:number}>}
 */
function findRemainingHardcoded(src) {
  const findings = [];
  for (const [hex, slot] of Object.entries(ICON_COLOR_SLOTS)) {
    const total = countMatches(src, hex);
    const inFallback = countMatches(src, `var(${slot}, ${hex})`);
    if (total > inFallback) findings.push({ hex, slot, remaining: total - inFallback });
  }
  return findings;
}

module.exports = {
  AI_ICON_VARS,
  ICON_COLOR_SLOTS,
  RECOLOR_RULES,
  recolorIconSource,
  findRemainingHardcoded,
};
