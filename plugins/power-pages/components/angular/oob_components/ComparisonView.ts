/**
 * ComparisonView — pricing and feature comparison block with plan columns, grouped feature rows, highlighted best values, and popular-plan emphasis.
 * Variants: surface flat | card | glass; featured column style highlight | premium; density compact | default | comfortable.
 * Accessibility: semantic table on tablet/desktop, description-list mobile cards, scoped row/column headers, sr-only Included/Not included labels, and focus-visible rings on actions.
 * Responsive: optional mobile card stacking below md; otherwise the real table remains horizontally scrollable with sm/md/lg/xl-friendly minimum column widths.
 */
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import type { OobAction, OobBadge } from '@/lib/oob';

export type ComparisonFeaturedColumnStyle = 'highlight' | 'premium';
export type ComparisonDensity = 'compact' | 'default' | 'comfortable';
export type ComparisonSurface = 'flat' | 'card' | 'glass';
export type ComparisonMaxColumns = 2 | 3 | 4;

export interface ComparisonImage {
  src: string;
  alt: string;
}

export type ComparisonBadge = Partial<OobBadge> & {
  text?: string;
};

export interface ComparisonPrice {
  amount: string;
  period?: string;
  description?: string;
}

export interface ComparisonRichValue {
  html: string;
  text?: string;
}

export type ComparisonValue = string | number | boolean | null | undefined | ComparisonRichValue;

export interface ComparisonColumn {
  id: string;
  title: string;
  subtitle?: string;
  image?: ComparisonImage;
  badge?: ComparisonBadge;
  price?: ComparisonPrice;
  isMostPopular?: boolean;
  isHighlighted?: boolean;
  actions?: OobAction[];
  /** Raw HTML rendered with Angular's sanitized innerHTML binding. */
  headerContent?: string;
}

export interface ComparisonCell {
  columnId: string;
  value: ComparisonValue;
  isBest?: boolean;
  tooltip?: string;
}

export interface ComparisonRow {
  id: string;
  label: string;
  category?: string;
  description?: string;
  info?: string;
  values: ComparisonCell[];
}

interface ComparisonGroup {
  id: string;
  category: string;
  rows: ComparisonRow[];
}

const DEFAULT_COLUMNS: ComparisonColumn[] = [
  {
    id: 'starter',
    title: 'Starter',
    subtitle: 'For small teams',
    price: { amount: '$0', period: '/mo' },
    actions: [{ label: 'Start free', href: '#', variant: 'outline' }],
  },
  {
    id: 'pro',
    title: 'Pro',
    subtitle: 'For growing teams',
    price: { amount: '$15', period: '/user/mo' },
    isMostPopular: true,
    isHighlighted: true,
    actions: [{ label: 'Upgrade', href: '#', variant: 'default' }],
  },
];

const DEFAULT_ROWS: ComparisonRow[] = [
  {
    id: 'seats',
    label: 'Included seats',
    category: 'Core',
    values: [
      { columnId: 'starter', value: 3 },
      { columnId: 'pro', value: 25, isBest: true },
    ],
  },
  {
    id: 'sso',
    label: 'SSO',
    category: 'Security',
    values: [
      { columnId: 'starter', value: false },
      { columnId: 'pro', value: true },
    ],
  },
];

let nextComparisonViewId = 0;

@Component({
  selector: 'oob-comparison-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmBadge, HlmButton],
  template: `
    <section
      [class]="_rootClass()"
      [attr.aria-labelledby]="title() ? _headingId : null"
      [attr.data-surface]="surface()"
      [attr.data-density]="density()"
      [attr.data-featured-style]="featuredColumnStyle()"
    >
      @if (title() || subtitle()) {
        <header class="mb-8 text-center md:mb-12">
          @if (title()) {
            <h2 [id]="_headingId" class="text-3xl font-bold tracking-tight text-foreground md:text-4xl">
              {{ title() }}
            </h2>
          }
          @if (subtitle()) {
            <p class="mx-auto mt-3 max-w-3xl text-base leading-7 text-muted-foreground md:text-lg">
              {{ subtitle() }}
            </p>
          }
        </header>
      }

      @if (mobileStack()) {
        <div class="space-y-4 md:hidden">
          @for (column of _limitedColumns(); track column.id) {
            <article
              class="overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm"
              [attr.data-highlighted]="column.isHighlighted ? 'true' : 'false'"
              [attr.data-featured-style]="featuredColumnStyle()"
            >
              <header [class]="_mobileHeaderClass(column)">
                <ng-container [ngTemplateOutlet]="columnHeader" [ngTemplateOutletContext]="{ $implicit: column, compact: true }"></ng-container>
              </header>

              <div class="divide-y divide-border">
                @for (group of _groupedRows(); track group.id) {
                  <section class="p-4">
                    <h3 class="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {{ group.category }}
                    </h3>
                    <dl class="space-y-3">
                      @for (row of group.rows; track row.id) {
                        <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                          <dt class="min-w-0">
                            <span class="block text-sm font-medium text-foreground">{{ row.label }}</span>
                            @if (row.description) {
                              <span class="mt-1 block text-xs leading-5 text-muted-foreground">{{ row.description }}</span>
                            }
                            @if (row.info) {
                              <span class="mt-1 block text-xs italic text-muted-foreground">{{ row.info }}</span>
                            }
                          </dt>
                          <dd class="flex min-w-20 items-center justify-end text-right text-sm">
                            @if (_cellFor(row, column); as cell) {
                              <ng-container [ngTemplateOutlet]="cellValue" [ngTemplateOutletContext]="{ $implicit: cell }"></ng-container>
                            } @else {
                              <ng-container [ngTemplateOutlet]="emptyValue"></ng-container>
                            }
                          </dd>
                        </div>
                      }
                    </dl>
                  </section>
                }
              </div>
            </article>
          }
        </div>
      }

      <div [class]="_tableViewportClass()">
        <table class="w-full table-fixed border-collapse bg-card text-card-foreground" [style.min-width.px]="_tableMinWidth()">
          <caption class="sr-only">{{ title() || 'Comparison table' }}</caption>
          <colgroup>
            <col class="w-[280px]" />
            @for (column of _limitedColumns(); track column.id) {
              <col class="w-[220px]" />
            }
          </colgroup>
          <thead [class]="_theadClass()">
            <tr>
              <th scope="col" class="border-b border-r border-border bg-background p-4 text-left md:p-6">
                <span class="sr-only">Features</span>
              </th>
              @for (column of _limitedColumns(); track column.id; let i = $index) {
                <th
                  scope="col"
                  [class]="_columnHeaderCellClass(column, i)"
                  [attr.data-highlighted]="column.isHighlighted ? 'true' : 'false'"
                  [attr.data-featured-style]="featuredColumnStyle()"
                >
                  <ng-container [ngTemplateOutlet]="columnHeader" [ngTemplateOutletContext]="{ $implicit: column, compact: false }"></ng-container>
                </th>
              }
            </tr>
          </thead>
          <tbody>
            @for (group of _groupedRows(); track group.id) {
              <tr class="border-b border-border bg-muted/50">
                <th
                  scope="colgroup"
                  [attr.colspan]="_columnSpan()"
                  class="px-4 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground md:px-6 md:py-3"
                >
                  {{ group.category }}
                </th>
              </tr>
              @for (row of group.rows; track row.id; let rowIndex = $index) {
                <tr class="border-b border-border transition-colors hover:bg-muted/30 data-[stripe=odd]:bg-muted/10" [attr.data-stripe]="rowIndex % 2 === 1 ? 'odd' : 'even'">
                  <th scope="row" [class]="_rowHeaderClass()">
                    <span class="block text-xs font-medium text-foreground md:text-sm">{{ row.label }}</span>
                    @if (row.description) {
                      <span class="mt-1 block text-xs leading-5 text-muted-foreground md:text-sm">{{ row.description }}</span>
                    }
                    @if (row.info) {
                      <span class="mt-1 block text-xs italic text-muted-foreground">{{ row.info }}</span>
                    }
                  </th>
                  @for (column of _limitedColumns(); track column.id) {
                    <td
                      [class]="_valueCellClass()"
                      [attr.data-highlighted]="column.isHighlighted ? 'true' : 'false'"
                      [attr.data-featured-style]="featuredColumnStyle()"
                    >
                      @if (_cellFor(row, column); as cell) {
                        <ng-container [ngTemplateOutlet]="cellValue" [ngTemplateOutletContext]="{ $implicit: cell }"></ng-container>
                      } @else {
                        <ng-container [ngTemplateOutlet]="emptyValue"></ng-container>
                      }
                    </td>
                  }
                </tr>
              }
            }
          </tbody>
        </table>
      </div>

      <ng-template #columnHeader let-column let-compact="compact">
        <div class="space-y-4 text-center">
          @if (column.isMostPopular) {
            <div>
              <span hlmBadge class="shadow-sm">
                <svg class="mr-1 h-3 w-3 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m12 3 2.7 5.47 6.04.88-4.37 4.26 1.03 6.02L12 16.79l-5.4 2.84 1.03-6.02-4.37-4.26 6.04-.88L12 3Z" />
                </svg>
                Most Popular
              </span>
            </div>
          }

          @if (column.image) {
            <img [src]="column.image.src" [alt]="column.image.alt" class="mx-auto h-16 w-16 rounded-lg object-cover" />
          }

          <div>
            <h3 class="text-lg font-bold leading-tight tracking-tight text-foreground md:text-xl">{{ column.title }}</h3>
            @if (column.subtitle) {
              <p class="mt-1.5 text-xs leading-5 text-muted-foreground md:text-sm">{{ column.subtitle }}</p>
            }
          </div>

          @if (column.badge && !column.isMostPopular && _badgeText(column.badge)) {
            <div>
              <span hlmBadge [variant]="_badgeVariant(column.badge)" class="text-xs">
                {{ _badgeText(column.badge) }}
              </span>
            </div>
          }

          @if (column.price) {
            <div class="py-1">
              <div class="flex items-baseline justify-center gap-1">
                <span class="text-2xl font-bold tracking-tight text-foreground md:text-4xl">{{ column.price.amount }}</span>
                @if (column.price.period) {
                  <span class="text-xs font-medium text-muted-foreground md:text-sm">{{ column.price.period }}</span>
                }
              </div>
              @if (column.price.description) {
                <p class="mt-1 text-xs leading-5 text-muted-foreground md:text-sm">{{ column.price.description }}</p>
              }
            </div>
          }

          @if (column.headerContent) {
            <div class="text-sm leading-6 text-muted-foreground" [innerHTML]="_safeHtml(column.headerContent)"></div>
          }

          @if ((column.actions?.length ?? 0) > 0) {
            <div class="flex flex-col gap-2 pt-1 sm:flex-row">
              @for (action of column.actions ?? []; track action.label) {
                @if (action.href) {
                  <a
                    hlmBtn
                    size="sm"
                    [variant]="action.variant ?? 'default'"
                    [attr.href]="action.href"
                    class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_selectAction(column, action)"
                  >
                    @if (action.icon) {
                      <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                    }
                    {{ action.label }}
                  </a>
                } @else {
                  <button
                    hlmBtn
                    type="button"
                    size="sm"
                    [variant]="action.variant ?? 'default'"
                    class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_selectAction(column, action)"
                  >
                    @if (action.icon) {
                      <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                    }
                    {{ action.label }}
                  </button>
                }
              }
            </div>
          }
        </div>
      </ng-template>

      <ng-template #cellValue let-cell>
        <span class="inline-flex items-center justify-center" [attr.title]="cell.tooltip ?? null">
          @if (_isBoolean(cell.value) && showCheckmarks()) {
            @if (cell.value) {
              <svg class="h-5 w-5 text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 6 9 17l-5-5" />
              </svg>
              <span class="sr-only">Included</span>
            } @else {
              <svg class="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
              <span class="sr-only">Not included</span>
            }
          } @else if (_isEmpty(cell.value)) {
            <svg class="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
            </svg>
            <span class="sr-only">Not available</span>
          } @else if (_isRich(cell.value)) {
            <span
              [class]="_textValueClass(cell)"
              [innerHTML]="_safeHtml(_richHtml(cell.value))"
            ></span>
          } @else {
            <span [class]="_textValueClass(cell)">{{ _displayValue(cell.value) }}</span>
          }
        </span>
      </ng-template>

      <ng-template #emptyValue>
        <span class="inline-flex items-center justify-center">
          <svg class="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
          <span class="sr-only">Not available</span>
        </span>
      </ng-template>
    </section>
  `,
})
export class ComparisonView {
  readonly title = input('');
  readonly subtitle = input('');
  readonly columns = input<ComparisonColumn[]>(DEFAULT_COLUMNS);
  readonly rows = input<ComparisonRow[]>(DEFAULT_ROWS);
  readonly showCheckmarks = input(true);
  readonly highlightBestValues = input(true);
  readonly stickyHeaders = input(true);
  readonly maxColumns = input<ComparisonMaxColumns>(4);
  readonly mobileStack = input(true);
  readonly className = input('');
  readonly featuredColumnStyle = input<ComparisonFeaturedColumnStyle>('highlight');
  readonly density = input<ComparisonDensity>('default');
  readonly surface = input<ComparisonSurface>('flat');

  readonly actionSelected = output<{ column: ComparisonColumn; action: OobAction }>();

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _instanceId = ++nextComparisonViewId;
  protected readonly _headingId = `comparison-view-${this._instanceId}`;

  protected readonly _limitedColumns = computed(() => this.columns().slice(0, this._resolvedMaxColumns()));
  protected readonly _groupedRows = computed<ComparisonGroup[]>(() => {
    const groups: ComparisonGroup[] = [];
    const groupIndex = new Map<string, ComparisonGroup>();

    for (const row of this.rows()) {
      const category = row.category || 'Features';
      let group = groupIndex.get(category);
      if (!group) {
        group = { id: category, category, rows: [] };
        groupIndex.set(category, group);
        groups.push(group);
      }
      group.rows.push(row);
    }

    return groups;
  });

  protected _rootClass(): string {
    return [
      'w-full text-foreground',
      this.surface() === 'card'
        ? 'rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-sm md:p-6'
        : '',
      this.surface() === 'glass' ? 'surface-glass rounded-[var(--radius-lg)] p-4 md:p-6' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _tableViewportClass(): string {
    return [
      'rounded-xl border border-border bg-card text-card-foreground',
      'overflow-x-auto',
      this.mobileStack() ? 'hidden md:block' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _theadClass(): string {
    return [
      'bg-muted/30',
      this.stickyHeaders() ? 'sticky top-0 z-10 bg-muted/50 backdrop-blur-sm' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _columnHeaderCellClass(column: ComparisonColumn, index: number): string {
    return [
      'relative border-b border-border bg-background p-4 align-top md:p-6',
      index < this._limitedColumns().length - 1 ? 'border-r border-border' : '',
      column.isHighlighted && this.featuredColumnStyle() === 'highlight' ? 'bg-primary/5 ring-2 ring-inset ring-ring' : '',
      column.isHighlighted && this.featuredColumnStyle() === 'premium'
        ? 'section-gradient text-primary-foreground shadow-sm'
        : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _mobileHeaderClass(column: ComparisonColumn): string {
    return [
      'p-5',
      column.isHighlighted && this.featuredColumnStyle() === 'highlight' ? 'bg-primary/5 ring-2 ring-inset ring-ring' : '',
      column.isHighlighted && this.featuredColumnStyle() === 'premium'
        ? 'section-gradient text-primary-foreground'
        : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _rowHeaderClass(): string {
    return `${this._densityPadding()} border-r border-border text-left align-middle`;
  }

  protected _valueCellClass(): string {
    return [
      this._densityPadding(),
      'border-r border-border text-center align-middle text-xs md:text-sm',
      'data-[highlighted=true]:bg-primary/5 data-[featured-style=premium]:shadow-sm',
    ].join(' ');
  }

  protected _textValueClass(cell: ComparisonCell): string {
    return cell.isBest && this.highlightBestValues() ? 'font-semibold text-primary' : '';
  }

  protected _cellFor(row: ComparisonRow, column: ComparisonColumn): ComparisonCell | null {
    return row.values.find((value) => value.columnId === column.id) ?? null;
  }

  protected _columnSpan(): number {
    return this._limitedColumns().length + 1;
  }

  protected _tableMinWidth(): number {
    return 280 + this._limitedColumns().length * 220;
  }

  protected _badgeText(badge: ComparisonBadge): string {
    return badge.label ?? badge.text ?? '';
  }

  protected _badgeVariant(badge: ComparisonBadge): OobBadge['variant'] {
    return badge.variant ?? 'default';
  }

  protected _safeHtml(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _isBoolean(value: ComparisonValue): value is boolean {
    return typeof value === 'boolean';
  }

  protected _isRich(value: ComparisonValue): value is ComparisonRichValue {
    return typeof value === 'object' && value !== null && 'html' in value;
  }

  protected _richHtml(value: ComparisonValue): string {
    return this._isRich(value) ? value.html : '';
  }

  protected _isEmpty(value: ComparisonValue): boolean {
    return value === null || value === undefined || value === '' || value === 'N/A' || value === '-';
  }

  protected _displayValue(value: ComparisonValue): string {
    return typeof value === 'number' || typeof value === 'boolean' ? String(value) : typeof value === 'string' ? value : '';
  }

  protected _selectAction(column: ComparisonColumn, action: OobAction): void {
    this.actionSelected.emit({ column, action });
  }

  private _densityPadding(): string {
    switch (this.density()) {
      case 'compact':
        return 'px-3 py-2 md:px-4 md:py-3';
      case 'comfortable':
        return 'px-5 py-4 md:px-8 md:py-5';
      case 'default':
      default:
        return 'px-4 py-3 md:px-6 md:py-4';
    }
  }

  private _resolvedMaxColumns(): ComparisonMaxColumns {
    const value = Number(this.maxColumns());
    return value === 2 || value === 3 || value === 4 ? value : 4;
  }
}
