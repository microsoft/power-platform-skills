// Shared helpers + types for OOB composites. Importable via the `@/lib/oob` alias.
export { hlm } from '@spartan-ng/helm/utils';

/** A nav / footer / generic link. */
export interface OobLink {
  label: string;
  href?: string;
  external?: boolean;
  /** Optional one-level submenu (Header dropdown nav). */
  submenu?: OobLink[];
  description?: string;
}

/** A call-to-action / action button descriptor used across composites. */
export interface OobAction {
  label: string;
  href?: string;
  variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive' | 'link';
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

/** A small status/label chip. */
export interface OobBadge {
  label: string;
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
}

/** A trend delta shown next to a KPI value. */
export interface OobTrend {
  value: number | string;
  direction: 'up' | 'down' | 'flat';
  label?: string;
}

/** Section background treatment shared by hero / footer / FAQ composites. */
export type OobSectionType = 'hero' | 'neutral' | 'branded' | 'cta' | 'muted';

/** The class applied to a wrapping section for a given section type. */
export function sectionClass(type: OobSectionType | undefined): string {
  switch (type) {
    case 'branded':
      return 'bg-primary text-primary-foreground';
    case 'muted':
      return 'bg-muted text-foreground';
    case 'cta':
      return 'bg-secondary text-secondary-foreground';
    case 'hero':
    case 'neutral':
    default:
      return 'bg-background text-foreground';
  }
}
