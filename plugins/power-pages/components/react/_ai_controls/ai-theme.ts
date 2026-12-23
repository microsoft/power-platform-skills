// Shared theming for the vendored AI controls (NLSearchBar, SummaryControl).
// Copied to <site>/src/vendor/ai-theme.ts by scripts/components/install-ai-controls.js
// and imported by both wrappers as `@/vendor/ai-theme`.
//
// The controls' colors are a mix of hardcoded values and Fluent/portal CSS vars.
// We re-skin them to the site's shadcn HSL tokens by (a) declaring the vars the
// controls read on a scoped wrapper class, and (b) overriding the inline-only
// styles (the search bar's gradient) via a scoped `!important` rule. Every slot
// defaults to a shadcn token, so the controls match the site theme out of the box
// and callers can override per-instance via the `theme` prop.

export interface AiControlTheme {
  /** Primary accent — search gradient + summary card border. Default `hsl(var(--primary))`. */
  accent?: string;
  /** Soft accent for thin strokes (suggestion chips). Default `hsl(var(--primary) / 0.4)`. */
  accentSoft?: string;
  /** Card / panel surface. Default `hsl(var(--card))`. */
  surface?: string;
  /** Muted surface (chips, dropdown rows). Default `hsl(var(--muted))`. */
  mutedSurface?: string;
  /** Border color. Default `hsl(var(--border))`. */
  border?: string;
  /** Text color. Default `hsl(var(--foreground))`. */
  text?: string;
  /** Danger / warning. Default `hsl(var(--destructive))`. */
  danger?: string;
  /** Neutral icon glyph color (dismiss / dropdown / refresh / donut outline). Default `hsl(var(--foreground))`. */
  iconGlyph?: string;
  /** AI accent gradient stops. Default primary / accent / chart-4. */
  gradientFrom?: string;
  gradientVia?: string;
  gradientTo?: string;
  /** Soft background-tint stops. Default primary @ 8% / accent @ 8%. */
  tintFrom?: string;
  tintTo?: string;
}

export type ResolvedAiTheme = Required<AiControlTheme>;

const DEFAULTS: ResolvedAiTheme = {
  accent: 'hsl(var(--primary))',
  accentSoft: 'hsl(var(--primary) / 0.4)',
  surface: 'hsl(var(--card))',
  mutedSurface: 'hsl(var(--muted))',
  border: 'hsl(var(--border))',
  text: 'hsl(var(--foreground))',
  danger: 'hsl(var(--destructive))',
  iconGlyph: 'hsl(var(--foreground))',
  gradientFrom: 'hsl(var(--primary))',
  gradientVia: 'hsl(var(--accent))',
  gradientTo: 'hsl(var(--chart-4))',
  tintFrom: 'hsl(var(--primary) / 0.08)',
  tintTo: 'hsl(var(--accent) / 0.08)',
};

/** Merge caller overrides over the shadcn-token defaults. */
export function resolveAiTheme(theme?: AiControlTheme): ResolvedAiTheme {
  return { ...DEFAULTS, ...(theme ?? {}) };
}

/**
 * The six `--ai-icon-*` custom properties the install-time-recolored vendored
 * SVG icons read (each `fill`/`stroke`/`stop-color` is rewritten to
 * `var(--ai-icon-*, <orig-hex>)`). Declared on the wrapper `.${scope}` so they
 * inherit into the control's SVG icons (incl. gradient `<stop>`s inside `<defs>`).
 */
function iconVars(t: ResolvedAiTheme): string {
  return [
    `--ai-icon-glyph:${t.iconGlyph};`,
    `--ai-icon-accent:${t.accent};`,
    `--ai-icon-accent-soft:${t.accentSoft};`,
    `--ai-icon-danger:${t.danger};`,
    `--ai-icon-grad-from:${t.gradientFrom};`,
    `--ai-icon-grad-to:${t.gradientTo};`,
  ].join('');
}

/**
 * Scoped CSS that re-skins the vendored NLSearchBar under `.${scope}`:
 *  - declares the Fluent/neutral vars the styles read (both casings — CSS custom
 *    property names are case-sensitive), plus the foreground var the .tsx reads;
 *  - overrides the inline-only textarea background tint + focus gradient border.
 */
export function nlSearchBarCss(scope: string, t: ResolvedAiTheme): string {
  return [
    `.${scope}{`,
    `--Brand-Foreground-1-Rest:${t.accent};`,
    `--Brand-Stroke-2-Rest:${t.accentSoft};`,
    `--Status-Danger-Foreground-1-Rest:${t.danger};`,
    `--Neutral-Background-3-Rest:${t.mutedSurface};`,
    `--neutral-background-3-rest:${t.mutedSurface};`,
    `--Neutral-Stroke-2-Rest:${t.border};`,
    `--neutral-stroke-3-rest:${t.border};`,
    `--Foreground-colorNeutralForeground1:${t.text};`,
    iconVars(t),
    `}`,
    `.${scope} .nlsearchtextarea{`,
    `background:linear-gradient(90deg,${t.tintFrom} 0%,${t.tintTo} 100%) !important;`,
    `border-image-source:linear-gradient(90deg,${t.gradientFrom} 35%,${t.gradientVia} 70%,${t.gradientTo} 92%) !important;`,
    `}`,
  ].join('');
}

/** Scoped CSS setting the SummaryControl inner-box surface var + icon vars under `.${scope}`. */
export function summaryControlCss(scope: string, t: ResolvedAiTheme): string {
  return `.${scope}{--portalThemeColor7:${t.surface};${iconVars(t)}}`;
}

/**
 * `aiInsightsStyle` for the SummaryControl outer card. The control spreads this
 * AFTER its hardcoded gradient + `#464FEB` border, so this overrides them cleanly.
 */
export function summaryInsightsStyle(t: ResolvedAiTheme): { background: string; border: string } {
  return {
    background: `linear-gradient(90deg, ${t.tintFrom} 0%, ${t.tintTo} 100%)`,
    border: `2px solid ${t.accent}`,
  };
}
