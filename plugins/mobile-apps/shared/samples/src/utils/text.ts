/**
 * Text manipulation utilities.
 * Import via `@/utils`.
 */

export function truncate(str: string | undefined | null, max = 40): string {
  if (!str) return '—';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  if (count === 1) return `1 ${singular}`;
  if (plural) return `${count} ${plural}`;
  if (/(?:s|x|z|ch|sh)$/i.test(singular)) return `${count} ${singular}es`;
  if (/[^aeiou]y$/i.test(singular)) return `${count} ${singular.slice(0, -1)}ies`;
  return `${count} ${singular}s`;
}
