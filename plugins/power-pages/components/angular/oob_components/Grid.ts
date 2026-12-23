/**
 * Grid — responsive layout primitive for rendering arbitrary HTML cells, loading skeletons and empty states.
 * Variants: presets auto | 2-col | 3-col | 4-col | masonry | feature-grid | card-grid | bento, plus custom responsive columns.
 * Accessibility: semantic section + optional header, role=list/listitem grid semantics, aria-busy loading state, sanitized rich cell HTML, decorative empty icons hidden from assistive tech, and focus-visible ring-ring outlines for interactive cells.
 * Responsive: static Tailwind column maps mirror the React composite across default/sm/md/lg/xl breakpoints; minItemWidth switches to CSS auto-fill while gap, alignment, masonry and bento behaviours remain responsive.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, SecurityContext } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import type { OobSectionType } from '@/lib/oob';

export type GridPreset = 'auto' | '2-col' | '3-col' | '4-col' | 'masonry' | 'feature-grid' | 'card-grid' | 'bento';
export type GridGap = 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type GridAlign = 'start' | 'center' | 'end' | 'stretch';
export type GridSectionType = OobSectionType | 'accent';
export type GridPadding = 'none' | 'sm' | 'md' | 'lg';
export type GridColumnCount = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export interface GridColumns {
  default?: GridColumnCount | number;
  sm?: GridColumnCount | number;
  md?: GridColumnCount | number;
  lg?: GridColumnCount | number;
  xl?: GridColumnCount | number;
}

export interface GridItem {
  id?: string;
  key?: string;
  /** Rich HTML rendered through DomSanitizer and Angular [innerHTML]. */
  content: string;
  className?: string;
  href?: string;
  target?: '_blank' | '_self' | '_parent' | '_top';
  ariaLabel?: string;
  onClick?: () => void;
}

export type GridItemInput = string | GridItem;

const PRESET_COLUMNS: Record<GridPreset, GridColumns> = {
  auto: { default: 1, sm: 2, md: 3, lg: 4 },
  '2-col': { default: 1, md: 2 },
  '3-col': { default: 1, md: 2, lg: 3 },
  '4-col': { default: 2, md: 3, lg: 4 },
  masonry: { default: 1, sm: 2, md: 3, lg: 4 },
  'feature-grid': { default: 1, lg: 3 },
  'card-grid': { default: 1, sm: 2, lg: 3, xl: 4 },
  bento: { default: 1, md: 4 },
};

const GRID_COL_CLASSES: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6',
  7: 'grid-cols-7',
  8: 'grid-cols-8',
  9: 'grid-cols-9',
  10: 'grid-cols-10',
  11: 'grid-cols-11',
  12: 'grid-cols-12',
};

const SM_GRID_COL_CLASSES: Record<number, string> = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
  5: 'sm:grid-cols-5',
  6: 'sm:grid-cols-6',
  7: 'sm:grid-cols-7',
  8: 'sm:grid-cols-8',
  9: 'sm:grid-cols-9',
  10: 'sm:grid-cols-10',
  11: 'sm:grid-cols-11',
  12: 'sm:grid-cols-12',
};

const MD_GRID_COL_CLASSES: Record<number, string> = {
  1: 'md:grid-cols-1',
  2: 'md:grid-cols-2',
  3: 'md:grid-cols-3',
  4: 'md:grid-cols-4',
  5: 'md:grid-cols-5',
  6: 'md:grid-cols-6',
  7: 'md:grid-cols-7',
  8: 'md:grid-cols-8',
  9: 'md:grid-cols-9',
  10: 'md:grid-cols-10',
  11: 'md:grid-cols-11',
  12: 'md:grid-cols-12',
};

const LG_GRID_COL_CLASSES: Record<number, string> = {
  1: 'lg:grid-cols-1',
  2: 'lg:grid-cols-2',
  3: 'lg:grid-cols-3',
  4: 'lg:grid-cols-4',
  5: 'lg:grid-cols-5',
  6: 'lg:grid-cols-6',
  7: 'lg:grid-cols-7',
  8: 'lg:grid-cols-8',
  9: 'lg:grid-cols-9',
  10: 'lg:grid-cols-10',
  11: 'lg:grid-cols-11',
  12: 'lg:grid-cols-12',
};

const XL_GRID_COL_CLASSES: Record<number, string> = {
  1: 'xl:grid-cols-1',
  2: 'xl:grid-cols-2',
  3: 'xl:grid-cols-3',
  4: 'xl:grid-cols-4',
  5: 'xl:grid-cols-5',
  6: 'xl:grid-cols-6',
  7: 'xl:grid-cols-7',
  8: 'xl:grid-cols-8',
  9: 'xl:grid-cols-9',
  10: 'xl:grid-cols-10',
  11: 'xl:grid-cols-11',
  12: 'xl:grid-cols-12',
};

const GAP_CLASSES: Record<GridGap, string> = {
  none: 'gap-0',
  xs: 'gap-2',
  sm: 'gap-4',
  md: 'gap-6',
  lg: 'gap-8',
  xl: 'gap-12',
};

const PADDING_CLASSES: Record<GridPadding, string> = {
  none: '',
  sm: 'py-8',
  md: 'py-12',
  lg: 'py-16',
};

const ALIGN_CLASSES: Record<GridAlign, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

const JUSTIFY_CLASSES: Record<GridAlign, string> = {
  start: 'justify-items-start',
  center: 'justify-items-center',
  end: 'justify-items-end',
  stretch: 'justify-items-stretch',
};

const SECTION_CLASSES: Record<GridSectionType, string> = {
  neutral: 'bg-background text-foreground',
  branded: 'bg-primary text-primary-foreground',
  hero: 'bg-background text-foreground bg-mesh',
  cta: 'bg-secondary text-foreground',
  accent: 'bg-accent text-foreground',
  muted: 'bg-muted text-foreground',
};

const BENTO_ITEM_CLASSES = [
  'md:col-span-2 md:row-span-2',
  '',
  '',
  'md:col-span-2',
  '',
  'md:row-span-2',
  'md:col-span-2',
  '',
] as const;

const DEFAULT_ITEMS: GridItem[] = [
  {
    id: 'one',
    content:
      '<div class="h-full rounded-lg border border-border bg-card p-5 text-card-foreground"><div class="font-semibold">Flexible columns</div><p class="mt-1 text-sm text-muted-foreground">Choose a preset or pass custom responsive columns.</p></div>',
  },
  {
    id: 'two',
    content:
      '<div class="h-full rounded-lg border border-border bg-card p-5 text-card-foreground"><div class="font-semibold">Rich content</div><p class="mt-1 text-sm text-muted-foreground">Cells render sanitized HTML for portable demos.</p></div>',
  },
  {
    id: 'three',
    content:
      '<div class="h-full rounded-lg border border-border bg-card p-5 text-card-foreground"><div class="font-semibold">Loading states</div><p class="mt-1 text-sm text-muted-foreground">Skeleton cards keep layout stable while data loads.</p></div>',
  },
];

@Component({
  selector: 'oob-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmCard, HlmSkeleton],
  template: `
    <section
      [attr.data-section]="sectionType()"
      [attr.data-containerized]="containerized()"
      [class]="_sectionClass()"
      [attr.style]="_styleAttr()"
    >
      @if (showHeader() && (title() || description() || headerActions())) {
        <header class="mb-8 space-y-2">
          <div class="flex items-start justify-between gap-4">
            <div class="space-y-1">
              @if (title()) {
                <h2 class="text-3xl font-bold tracking-tight">{{ title() }}</h2>
              }
              @if (description()) {
                <p class="text-muted-foreground">{{ description() }}</p>
              }
            </div>
            @if (headerActions()) {
              <div class="flex items-center gap-2" [innerHTML]="_safeHtml(headerActions())"></div>
            }
          </div>
        </header>
      }

      <div
        role="list"
        [attr.aria-busy]="isLoading()"
        [class]="_gridClass()"
        [style.grid-template-columns]="_gridTemplateColumns()"
        [style.grid-auto-columns]="_gridAutoColumns()"
        [style.grid-auto-rows]="_gridAutoRows()"
      >
        @if (isLoading()) {
          @if (loadingComponent()) {
            <div role="listitem" class="contents" [innerHTML]="_safeHtml(loadingComponent())"></div>
          } @else {
            @for (item of _skeletonItems(); track item) {
              <article role="listitem" hlmCard [class]="_skeletonCardClass()">
                <div class="space-y-4 p-6">
                  <div hlmSkeleton class="h-4 w-3/4"></div>
                  <div hlmSkeleton class="h-4 w-full"></div>
                  <div hlmSkeleton class="h-4 w-5/6"></div>
                </div>
              </article>
            }
          }
        } @else if (_normalizedItems().length === 0) {
          <div role="listitem" class="col-span-full flex flex-col items-center justify-center px-4 py-16 text-center text-muted-foreground">
            @if (emptyIcon()) {
              <div class="mb-4 h-16 w-16 [&>svg]:h-16 [&>svg]:w-16" aria-hidden="true" [innerHTML]="_safeHtml(emptyIcon())"></div>
            }
            <p class="text-lg font-medium">{{ emptyMessage() }}</p>
          </div>
        } @else {
          @for (item of _normalizedItems(); track item.id; let i = $index) {
            <article
              role="listitem"
              [class]="_itemClass(i, item)"
              [style.animation-delay]="_animationDelay(i)"
              [style.animation-duration]="_animationDuration()"
              [style.animation-fill-mode]="_animationFillMode()"
            >
              @if (item.href) {
                <a
                  [attr.href]="item.href"
                  [attr.target]="item.target ?? null"
                  [attr.rel]="item.target === '_blank' ? 'noopener noreferrer' : null"
                  [attr.aria-label]="item.ariaLabel ?? null"
                  class="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  [innerHTML]="_safeHtml(item.content)"
                ></a>
              } @else if (item.onClick) {
                <button
                  type="button"
                  [attr.aria-label]="item.ariaLabel ?? null"
                  class="block h-full w-full rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  (click)="_handleClick(item)"
                >
                  <span class="block h-full" [innerHTML]="_safeHtml(item.content)"></span>
                </button>
              } @else {
                <div class="h-full" [innerHTML]="_safeHtml(item.content)"></div>
              }
            </article>
          }
        }
      </div>
    </section>
  `,
})
export class Grid {
  readonly items = input<GridItemInput[]>(DEFAULT_ITEMS);
  readonly itemKeys = input<string[]>([]);
  readonly preset = input<GridPreset>('auto');
  readonly customColumns = input<GridColumns | null>(null);
  readonly gap = input<GridGap>('md');
  readonly minItemWidth = input('');
  readonly maxItemWidth = input('');
  readonly alignItems = input<GridAlign>('stretch');
  readonly justifyItems = input<GridAlign>('stretch');
  readonly autoRows = input('');
  readonly title = input('');
  readonly description = input('');
  readonly showHeader = input(true);
  /** Rich HTML for the optional trailing header action area. */
  readonly headerActions = input('');
  readonly emptyMessage = input('No items to display');
  /** Raw inline SVG markup for the empty state icon. */
  readonly emptyIcon = input('');
  readonly isLoading = input(false);
  readonly loadingCount = input(8);
  /** Rich HTML used instead of built-in skeleton cards while loading. */
  readonly loadingComponent = input('');
  readonly className = input('');
  readonly gridClassName = input('');
  readonly itemClassName = input('');
  readonly sectionType = input<GridSectionType>('neutral');
  readonly containerized = input(false);
  readonly padding = input<GridPadding>('none');
  readonly animateItems = input(false);
  readonly staggerDelay = input(50);
  readonly borderStyle = input('');
  readonly borderWidth = input('');
  readonly borderColor = input('');
  readonly borderRadius = input('');
  readonly style = input<string | Record<string, string | number | null | undefined> | null>(null);

  private readonly _sanitizer = inject(DomSanitizer);

  protected readonly _columns = computed(() => this.customColumns() ?? PRESET_COLUMNS[this.preset()] ?? PRESET_COLUMNS.auto);
  protected readonly _normalizedItems = computed<GridItem[]>(() => {
    const keys = this.itemKeys();
    return this.items().map((item, index) => {
      if (typeof item === 'string') {
        return { id: keys[index] ?? `item-${index}`, content: item };
      }

      return {
        ...item,
        id: item.id ?? item.key ?? keys[index] ?? `item-${index}`,
        content: item.content ?? '',
      };
    });
  });
  protected readonly _skeletonItems = computed(() =>
    Array.from({ length: Math.max(1, Math.floor(Number(this.loadingCount()) || 1)) }, (_, i) => i),
  );

  protected _sectionClass(): string {
    return [
      'w-full',
      this.containerized() ? 'container mx-auto px-4' : '',
      PADDING_CLASSES[this.padding()] ?? '',
      SECTION_CLASSES[this.sectionType()] ?? SECTION_CLASSES.neutral,
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _gridClass(): string {
    return [
      'grid',
      this.minItemWidth() ? '' : this._columnClasses(),
      GAP_CLASSES[this.gap()] ?? GAP_CLASSES.md,
      ALIGN_CLASSES[this.alignItems()] ?? ALIGN_CLASSES.stretch,
      JUSTIFY_CLASSES[this.justifyItems()] ?? JUSTIFY_CLASSES.stretch,
      this.preset() === 'masonry' ? 'auto-rows-auto' : '',
      this._isBento() ? 'md:auto-rows-[minmax(12rem,auto)]' : '',
      this.gridClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _itemClass(index: number, item: GridItem): string {
    return [
      'h-full',
      this._isBento() ? BENTO_ITEM_CLASSES[index % BENTO_ITEM_CLASSES.length] : '',
      this.animateItems() ? 'animate-reveal' : '',
      this.itemClassName(),
      item.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _skeletonCardClass(): string {
    return ['h-full overflow-hidden', this.itemClassName()].filter(Boolean).join(' ');
  }

  protected _gridTemplateColumns(): string | null {
    const minWidth = this.minItemWidth();
    return minWidth ? `repeat(auto-fill, minmax(${minWidth}, 1fr))` : null;
  }

  protected _gridAutoColumns(): string | null {
    return this.maxItemWidth() || null;
  }

  protected _gridAutoRows(): string | null {
    return this.autoRows() || null;
  }

  protected _safeHtml(value: string | null | undefined) {
    return this._sanitizer.bypassSecurityTrustHtml(value ?? '');
  }

  protected _handleClick(item: GridItem): void {
    item.onClick?.();
  }

  protected _styleAttr(): string | null {
    const entries: string[] = [];
    const style = this.style();

    if (typeof style === 'string') {
      entries.push(style);
    } else if (style) {
      for (const [name, value] of Object.entries(style)) {
        if (value !== null && value !== undefined && value !== '') {
          entries.push(`${this._cssName(name)}: ${String(value)}`);
        }
      }
    }

    if (this.borderStyle()) entries.push(`border-style: ${this.borderStyle()}`);
    if (this.borderWidth()) entries.push(`border-width: ${this.borderWidth()}`);
    if (this.borderColor()) entries.push(`border-color: ${this.borderColor()}`);
    if (this.borderRadius()) entries.push(`border-radius: ${this.borderRadius()}`);

    return entries.length ? entries.join('; ') : null;
  }

  protected _animationDelay(index: number): string | null {
    return this.animateItems() ? `${index * (Number(this.staggerDelay()) || 0)}ms` : null;
  }

  protected _animationDuration(): string | null {
    return this.animateItems() ? '500ms' : null;
  }

  protected _animationFillMode(): string | null {
    return this.animateItems() ? 'both' : null;
  }

  private _columnClasses(): string {
    const columns = this._columns();
    return [
      this._columnClass(GRID_COL_CLASSES, columns.default ?? 1),
      this._columnClass(SM_GRID_COL_CLASSES, columns.sm),
      this._columnClass(MD_GRID_COL_CLASSES, columns.md),
      this._columnClass(LG_GRID_COL_CLASSES, columns.lg),
      this._columnClass(XL_GRID_COL_CLASSES, columns.xl),
    ]
      .filter(Boolean)
      .join(' ');
  }

  private _columnClass(map: Record<number, string>, value: number | undefined): string {
    return value ? (map[value] ?? '') : '';
  }

  private _isBento(): boolean {
    return this.preset() === 'bento' && !this.minItemWidth();
  }

  private _cssName(name: string): string {
    return name.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }
}
