/**
 * Tamagui v3 Dataverse choice-column helpers.
 * Import via `@/utils`.
 */

export type ChoiceMap<T extends number | string = number> = Record<T, string>;

/**
 * Resolve a Dataverse choice column value to its display label.
 * Returns '—' for null/undefined values.
 */
export function choiceLabel<T extends number | string>(
  value: T | undefined | null,
  map: ChoiceMap<T>,
): string {
  if (value == null) return '—';
  return map[value] ?? '—';
}

/**
 * Standard tone tokens for status-based UI (pills, badges, dots).
 *
 * Uses bare Tamagui v3 color tokens that invert in dark mode. The text is step 12 because step 11
 * on a step 3 fill is only 3.99-4.25:1 for blue, green, and orange in light mode.
 *
 * Why tokens, not raw hex / rgba: rgba(...,0.10) backgrounds blend with whatever's
 * behind them — fg/bg contrast collapses in dark mode, and the chip can become
 * invisible when bg is a similar tint.
 *
 * Use with StatusPill or inline styling. Pass these bare token strings directly
 * to Tamagui v3 `bg=` / `color=` props — they resolve to the active theme's color.
 */
export const STATUS_TONES = {
  info:    { bg: 'blue3',   fg: 'blue12'   },
  success: { bg: 'green3',  fg: 'green12'  },
  danger:  { bg: 'red3',    fg: 'red11'    },
  warning: { bg: 'orange3', fg: 'orange12' },
  neutral: { bg: 'color3',  fg: 'color11'  },
} as const;

export type StatusTone = keyof typeof STATUS_TONES;
