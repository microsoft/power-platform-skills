import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { CSSProperties } from 'react';

/**
 * cn — canonical shadcn className combiner.
 *
 * Merges any number of class inputs (strings, arrays, conditional objects)
 * via `clsx`, then resolves conflicting Tailwind utilities via `tailwind-merge`
 * so that the rightmost class wins (e.g. cn('p-2', 'p-4') === 'p-4').
 *
 * Every component in the catalog (both shadcn_components and oob_components)
 * imports `cn` from '@/lib/utils' — copied to <PROJECT_ROOT>/src/lib/utils.ts
 * by scripts/components/install-scaffold-deps.js.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * OOBStyle — a React `CSSProperties` widened to also accept CSS custom
 * properties (`--foo`). React's own `CSSProperties` rejects `--*` keys without
 * a cast, so composites and the agent use this type for the `style` escape
 * hatch (e.g. `style={{ "--oob-dt-border-color": "hsl(var(--primary))" }}`).
 */
export type OOBStyle = CSSProperties & {
  [key: `--${string}`]: string | number | undefined;
};

/**
 * OOBStyleProps — shared, opt-in CSS overrides that container/frame OOB
 * composites accept so the agent can fine-tune a component's frame beyond its
 * `variant` / `surface` enums (border treatment, corner radius, padding, plus
 * a raw `style` escape hatch).
 *
 * Every field is OPTIONAL and, when unset, contributes nothing — so a component
 * that spreads these onto its root renders identically by default. Values are
 * plain CSS strings: prefer theme-token expressions (e.g. `borderColor:
 * "hsl(var(--border) / 0.5)"`, `borderRadius: "var(--radius)"`) so the override
 * still re-themes with the site palette, but any valid CSS value is accepted.
 *
 * `border*` means "this component's primary border/frame". Components whose
 * border is rendered on inner elements (e.g. a table's cell grid) interpret the
 * same fields appropriately rather than putting a single border on the root.
 *
 * Layout-shell / behavior-heavy components (Header, SideNav, Carousel, Charts,
 * split panes, login layouts, …) intentionally expose only the `style` escape
 * hatch — applying border/padding to their root can break layout — while
 * card / container components accept the full set.
 */
export interface OOBStyleProps {
  /** Raw inline-style escape hatch (advanced; prefer `variant`/`surface`/tokens).
   *  Merged so the component's own invariant inline styles win, so it can't
   *  break the component's internal layout. Accepts CSS custom properties. */
  style?: OOBStyle;
  /** Border line style. Set with `borderWidth`/`borderColor` to draw a border. */
  borderStyle?: 'solid' | 'dashed' | 'dotted' | 'double' | 'none';
  /** Border thickness, e.g. "1px" / "2px". */
  borderWidth?: string;
  /** Border color — a CSS color or token expr like "hsl(var(--border))". */
  borderColor?: string;
  /** Corner radius, e.g. "0.5rem" / "var(--radius)" / "9999px". */
  borderRadius?: string;
  /** Container padding, e.g. "1rem" / "1rem 1.5rem". */
  padding?: string;
}

/**
 * resolveStyleProps — turn an OOBStyleProps bag into a style object containing
 * ONLY the fields the caller set, with the raw `style` escape hatch merged
 * last. Spread the result onto a component root, with the component's own
 * invariant inline styles spread AFTER so they win:
 *
 *   style={{ ...resolveStyleProps(props), ...componentInvariantStyle }}
 *
 * Border ergonomics: if any of `borderStyle`/`borderWidth`/`borderColor` is set
 * (and `borderStyle` isn't "none"), the missing channels default
 * (style→"solid", width→"1px", color→"hsl(var(--border))") so that setting just
 * `borderColor` draws a visible, theme-aware border. With no border field set,
 * nothing is emitted — the default look is untouched.
 */
export function resolveStyleProps(p: OOBStyleProps = {}): OOBStyle {
  const s: OOBStyle = {};
  const hasBorder =
    p.borderStyle !== undefined ||
    p.borderWidth !== undefined ||
    p.borderColor !== undefined;
  if (p.borderStyle === 'none') {
    s.borderStyle = 'none';
  } else if (hasBorder) {
    s.borderStyle = p.borderStyle ?? 'solid';
    s.borderWidth = p.borderWidth ?? '1px';
    s.borderColor = p.borderColor ?? 'hsl(var(--border))';
  }
  if (p.borderRadius !== undefined) s.borderRadius = p.borderRadius;
  if (p.padding !== undefined) s.padding = p.padding;
  return { ...s, ...p.style };
}

/**
 * OOBImageOverlay — the shared readability-overlay vocabulary for any composite
 * that renders text OVER an image (Hero/Banner/StatsRow/DetailView/PageHeader/…).
 * Deliberately omits a "none" value: a bare image under component-owned text
 * risks unreadable text, so an overlay is always applied. To opt out, don't put
 * text over the image (use a side/below layout) or pass a custom `imageClassName`.
 *   - "scrim"    → even full dim (best for centered text)
 *   - "gradient" → side-anchored fade (best for left/edge-aligned text)
 *   - "bottom"   → bottom-anchored fade (magazine look; pair with bottom text)
 */
export type OOBImageOverlay = 'scrim' | 'gradient' | 'bottom';

/**
 * overlayClass — map an OOBImageOverlay to the matching `globals.css` overlay
 * utility. Centralizes the mapping so every image-bearing composite stays
 * consistent and re-themes via the `.overlay-*` tokens.
 *   - `fallback` is used when `overlay` is undefined (callers pass a
 *     context-appropriate default, e.g. centered text → "scrim").
 *   - `strong` upgrades the even scrim to `.overlay-scrim-strong` for busy
 *     photos (e.g. a StatsRow KPI band over a full-bleed image).
 */
export function overlayClass(
  overlay: OOBImageOverlay | undefined,
  opts: { fallback?: OOBImageOverlay; strong?: boolean } = {},
): string {
  switch (overlay ?? opts.fallback ?? 'scrim') {
    case 'gradient':
      return 'overlay-gradient-l';
    case 'bottom':
      return 'overlay-gradient-b';
    case 'scrim':
    default:
      return opts.strong ? 'overlay-scrim-strong' : 'overlay-scrim';
  }
}
