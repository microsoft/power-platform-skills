/**
 * CatalogView — searchable, filterable product/catalog grid with facets, sort, grid/list toggle, comparison and quick-view dialogs.
 * Variants: default, elevated, bordered, flat, glass, gradient card treatments with 2/3/4-column responsive grids.
 * Accessibility: labelled search/sort controls, aria-pressed facets and view toggles, aria-checked comparison checkboxes, keyboard-openable cards, Escape-to-close dialogs, and role=status empty state.
 * Responsive: stacked toolbar and facets on mobile; lg+ uses a facet sidebar beside the grid/list results.
 */
import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, signal, SecurityContext } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckbox } from '@spartan-ng/helm/checkbox';
import { HlmInput } from '@spartan-ng/helm/input';
import {
  ComparisonView,
  type ComparisonColumn,
  type ComparisonRow,
  type ComparisonValue,
} from './ComparisonView';
import type { OobAction, OobBadge } from '@/lib/oob';

export type CatalogViewMode = 'grid' | 'list';
export type CatalogGridColumns = 2 | 3 | 4;
export type CatalogCardVariant = 'default' | 'elevated' | 'bordered' | 'flat' | 'glass' | 'gradient';
export type CatalogFilterType = 'select' | 'multiselect' | 'range';
export type CatalogSortDirection = 'asc' | 'desc';
export type CatalogAttributePrimitive = string | number | boolean | null | undefined;
export type CatalogAttributeValue = CatalogAttributePrimitive | CatalogRichContent | CatalogAttributePrimitive[];

export interface CatalogRichContent {
  /** Raw HTML rendered through Angular's sanitized [innerHTML] binding. */
  html: string;
  /** Plain-text fallback for search, sorting and aria labels. */
  text?: string;
}

export interface CatalogPrice {
  amount: string;
  period?: string;
  description?: string;
}

export type CatalogBadge = Partial<OobBadge> & {
  text?: string;
};

export interface CatalogMetadata {
  label: string;
  value: CatalogAttributeValue;
}

export interface CatalogImage {
  src: string;
  alt?: string;
}

export interface CatalogItem {
  id: string;
  title: string;
  subtitle?: string;
  /** Rich HTML is supported and rendered through sanitized [innerHTML]. */
  description?: string | CatalogRichContent;
  image?: string | CatalogImage;
  price?: CatalogPrice;
  badge?: CatalogBadge;
  category: string;
  attributes?: Record<string, CatalogAttributeValue>;
  metadata?: CatalogMetadata[];
  actions?: OobAction[] | string;
}

export interface CatalogFilterOption {
  label: string;
  value: string;
}

export interface CatalogFilter {
  id: string;
  label: string;
  type: CatalogFilterType;
  options?: CatalogFilterOption[];
  min?: number;
  max?: number;
}

export interface CatalogComparisonRowConfig {
  id: string;
  label: string;
  category?: string;
  description?: string;
  attributeKey: string;
}

export interface CatalogComparisonConfig {
  rows: CatalogComparisonRowConfig[];
}

export interface CatalogSortOption {
  id: string;
  label: string;
  field?: 'title' | 'subtitle' | 'category' | 'price' | string;
  direction?: CatalogSortDirection;
}

interface FilterRangeValue {
  min?: number;
  max?: number;
}

type FilterValue = string | string[] | FilterRangeValue;

interface AttributeEntry {
  key: string;
  label: string;
  value: CatalogAttributeValue;
}

const DEFAULT_ITEMS: CatalogItem[] = [
  {
    id: 'free',
    title: 'Free',
    subtitle: 'For trying things out',
    description: 'Up to 3 users, 1 GB storage, community support.',
    price: { amount: '$0', period: '/mo' },
    category: 'plans',
    attributes: { seats: 3, storageGb: 1, support: 'community', sso: false },
    actions: [{ label: 'Start free', href: '#', variant: 'outline' }],
  },
  {
    id: 'pro',
    title: 'Pro',
    subtitle: 'For growing teams',
    description: 'Up to 25 users, 100 GB, business hours support, SSO.',
    price: { amount: '$15', period: '/user/mo' },
    badge: { text: 'Popular', variant: 'default' },
    category: 'plans',
    attributes: { seats: 25, storageGb: 100, support: 'business hours', sso: true },
    actions: [{ label: 'Upgrade', href: '#', variant: 'default' }],
  },
  {
    id: 'team',
    title: 'Team',
    subtitle: 'For mid-size organisations',
    description: 'Up to 250 users, 1 TB, priority support, SSO, audit log.',
    price: { amount: '$29', period: '/user/mo' },
    category: 'plans',
    attributes: { seats: 250, storageGb: 1024, support: 'priority', sso: true, audit: true },
    actions: [{ label: 'Contact sales', href: '#', variant: 'secondary' }],
  },
  {
    id: 'ent',
    title: 'Enterprise',
    subtitle: 'Unlimited everything',
    description: 'Custom seats, custom storage, dedicated support.',
    price: { amount: 'Talk to us' },
    badge: { text: 'Custom', variant: 'secondary' },
    category: 'plans',
    attributes: { seats: 'unlimited', storageGb: 'unlimited', support: 'dedicated', sso: true, audit: true, onprem: true },
    actions: [{ label: 'Talk to us', href: '#', variant: 'default' }],
  },
];

const DEFAULT_SORT_OPTIONS: CatalogSortOption[] = [
  { id: 'relevance', label: 'Relevance' },
  { id: 'title-asc', label: 'Title A-Z', field: 'title', direction: 'asc' },
  { id: 'title-desc', label: 'Title Z-A', field: 'title', direction: 'desc' },
  { id: 'price-asc', label: 'Price low-high', field: 'price', direction: 'asc' },
  { id: 'price-desc', label: 'Price high-low', field: 'price', direction: 'desc' },
];

let nextCatalogViewId = 0;

@Component({
  selector: 'oob-catalog-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComparisonView, HlmBadge, HlmButton, HlmCheckbox, HlmInput],
  template: `
    <section
      [id]="_rootId"
      [class]="_rootClass()"
      [attr.style]="_styleAttr()"
      [attr.aria-labelledby]="title() ? _headingId : null"
    >
      @if (title() || subtitle()) {
        <header class="mb-8 space-y-3">
          @if (title()) {
            <h2 [id]="_headingId" class="text-3xl font-bold tracking-tight text-foreground md:text-4xl">
              {{ title() }}
            </h2>
          }
          @if (subtitle()) {
            <p class="max-w-3xl text-base leading-7 text-muted-foreground md:text-lg">
              {{ subtitle() }}
            </p>
          }
        </header>
      }

      <div class="mb-6 space-y-4">
        <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          @if (enableSearch()) {
            <div class="relative w-full max-w-md">
              <label class="sr-only" [for]="_searchId">{{ searchPlaceholder() }}</label>
              <svg
                class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                hlmInput
                [id]="_searchId"
                type="search"
                class="pl-9 focus-visible:ring-2 focus-visible:ring-ring"
                [attr.aria-label]="searchPlaceholder()"
                [placeholder]="searchPlaceholder()"
                [value]="_query()"
                (input)="onSearch($event)"
              />
            </div>
          }

          <div class="flex flex-wrap items-center gap-2">
            @if (showSort() && sortOptions().length > 0) {
              <label class="sr-only" [for]="_sortId">Sort catalog</label>
              <select
                hlmInput
                [id]="_sortId"
                class="w-44 focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Sort catalog"
                [value]="_activeSort()"
                (change)="onSortChange($event)"
              >
                @for (option of sortOptions(); track option.id) {
                  <option [value]="option.id">{{ option.label }}</option>
                }
              </select>
            }

            <div class="inline-flex rounded-lg border border-border bg-background p-1" role="group" aria-label="Catalog view">
              <button
                hlmBtn
                type="button"
                size="icon-sm"
                [variant]="_viewMode() === 'grid' ? 'default' : 'ghost'"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Grid view"
                [attr.aria-pressed]="_viewMode() === 'grid'"
                (click)="setViewMode('grid')"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect width="7" height="7" x="3" y="3" rx="1" />
                  <rect width="7" height="7" x="14" y="3" rx="1" />
                  <rect width="7" height="7" x="14" y="14" rx="1" />
                  <rect width="7" height="7" x="3" y="14" rx="1" />
                </svg>
              </button>
              <button
                hlmBtn
                type="button"
                size="icon-sm"
                [variant]="_viewMode() === 'list' ? 'default' : 'ghost'"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="List view"
                [attr.aria-pressed]="_viewMode() === 'list'"
                (click)="setViewMode('list')"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" x2="21" y1="6" y2="6" />
                  <line x1="8" x2="21" y1="12" y2="12" />
                  <line x1="8" x2="21" y1="18" y2="18" />
                  <line x1="3" x2="3.01" y1="6" y2="6" />
                  <line x1="3" x2="3.01" y1="12" y2="12" />
                  <line x1="3" x2="3.01" y1="18" y2="18" />
                </svg>
              </button>
            </div>

            @if (_hasFacets()) {
              <button
                hlmBtn
                type="button"
                size="sm"
                [variant]="_filterPanelOpen() ? 'default' : 'outline'"
                class="lg:hidden focus-visible:ring-2 focus-visible:ring-ring"
                [attr.aria-controls]="_filtersId"
                [attr.aria-expanded]="_filterPanelOpen()"
                (click)="toggleFilterPanel()"
              >
                <svg class="mr-2 h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="21" x2="14" y1="4" y2="4" />
                  <line x1="10" x2="3" y1="4" y2="4" />
                  <line x1="21" x2="12" y1="12" y2="12" />
                  <line x1="8" x2="3" y1="12" y2="12" />
                  <line x1="21" x2="16" y1="20" y2="20" />
                  <line x1="12" x2="3" y1="20" y2="20" />
                  <line x1="14" x2="14" y1="2" y2="6" />
                  <line x1="8" x2="8" y1="10" y2="14" />
                  <line x1="16" x2="16" y1="18" y2="22" />
                </svg>
                Filters
              </button>
            }
          </div>
        </div>

        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-sm text-muted-foreground" role="status">
            Showing {{ _sortedItems().length }} of {{ items().length }} items
          </p>

          @if (enableComparison() && _selectedCount() > 0) {
            <div class="flex flex-wrap items-center gap-2">
              <span hlmBadge variant="secondary">{{ _selectedCount() }} selected</span>
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                (click)="clearSelections()"
              >
                Clear
              </button>
              <button
                hlmBtn
                type="button"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                [disabled]="!_canCompare()"
                [attr.aria-disabled]="!_canCompare()"
                (click)="openComparison()"
              >
                <svg class="mr-2 h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10 3H5a2 2 0 0 0-2 2v5" />
                  <path d="M14 21h5a2 2 0 0 0 2-2v-5" />
                  <path d="m21 3-7 7" />
                  <path d="m3 21 7-7" />
                </svg>
                Compare ({{ _selectedCount() }})
              </button>
            </div>
          }
        </div>
      </div>

      <div
        class="grid gap-6 data-[facets=true]:lg:grid-cols-[18rem_minmax(0,1fr)]"
        [attr.data-facets]="_hasFacets() ? 'true' : 'false'"
      >
        @if (_hasFacets()) {
          <aside
            [id]="_filtersId"
            [attr.data-open]="_filterPanelOpen()"
            [class]="_facetPanelClass()"
            aria-label="Catalog filters"
          >
            @if (showCategoryFilter() && _categories().length > 0) {
              <section class="space-y-3">
                <h3 class="text-sm font-semibold text-foreground">Category</h3>
                <div class="flex flex-wrap gap-2 lg:flex-col">
                  <button
                    hlmBtn
                    type="button"
                    size="sm"
                    [variant]="_activeCategory() === 'all' ? 'default' : 'outline'"
                    class="justify-start focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-pressed]="_activeCategory() === 'all'"
                    (click)="setCategory('all')"
                  >
                    All
                  </button>
                  @for (category of _categories(); track category.value) {
                    <button
                      hlmBtn
                      type="button"
                      size="sm"
                      [variant]="_activeCategory() === category.value ? 'default' : 'outline'"
                      class="justify-start focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-pressed]="_activeCategory() === category.value"
                      (click)="setCategory(category.value)"
                    >
                      {{ category.label }}
                    </button>
                  }
                </div>
              </section>
            }

            @for (filter of filters(); track filter.id) {
              <section class="space-y-3">
                <h3 class="text-sm font-semibold text-foreground">{{ filter.label }}</h3>
                @switch (filter.type) {
                  @case ('select') {
                    <label class="sr-only" [for]="_filterId(filter.id)">{{ filter.label }}</label>
                    <select
                      hlmInput
                      [id]="_filterId(filter.id)"
                      class="focus-visible:ring-2 focus-visible:ring-ring"
                      [value]="_selectFilterValue(filter.id)"
                      (change)="setSelectFilter(filter.id, $event)"
                    >
                      <option value="">All</option>
                      @for (option of filter.options ?? []; track option.value) {
                        <option [value]="option.value">{{ option.label }}</option>
                      }
                    </select>
                  }
                  @case ('multiselect') {
                    <div class="space-y-2">
                      @for (option of filter.options ?? []; track option.value) {
                        <label class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-accent">
                          <hlm-checkbox
                            [checked]="_isMultiFilterSelected(filter.id, option.value)"
                            [aria-label]="filter.label + ': ' + option.label"
                            (checkedChange)="toggleMultiFilter(filter.id, option.value, $event)"
                          />
                          <span>{{ option.label }}</span>
                        </label>
                      }
                    </div>
                  }
                  @case ('range') {
                    <div class="grid grid-cols-2 gap-2">
                      <label class="space-y-1 text-xs text-muted-foreground">
                        Min
                        <input
                          hlmInput
                          type="number"
                          [attr.min]="filter.min ?? null"
                          [attr.max]="filter.max ?? null"
                          [value]="_rangeFilterValue(filter.id, 'min')"
                          (input)="setRangeFilter(filter.id, 'min', $event)"
                        />
                      </label>
                      <label class="space-y-1 text-xs text-muted-foreground">
                        Max
                        <input
                          hlmInput
                          type="number"
                          [attr.min]="filter.min ?? null"
                          [attr.max]="filter.max ?? null"
                          [value]="_rangeFilterValue(filter.id, 'max')"
                          (input)="setRangeFilter(filter.id, 'max', $event)"
                        />
                      </label>
                    </div>
                  }
                }
              </section>
            }

            @if (_hasActiveFilters()) {
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="sm"
                class="w-fit focus-visible:ring-2 focus-visible:ring-ring"
                (click)="clearFilters()"
              >
                Clear filters
              </button>
            }
          </aside>
        }

        <div class="min-w-0">
          <div [class]="_layoutClass()" [attr.data-view]="_viewMode()">
            @for (item of _sortedItems(); track item.id) {
              <article
                role="button"
                tabindex="0"
                [attr.aria-label]="'Open quick view for ' + item.title"
                [attr.data-variant]="cardVariant()"
                [attr.data-view]="_viewMode()"
                [attr.data-selected]="_isSelected(item.id)"
                class="group relative h-full overflow-hidden rounded-xl border border-border bg-card text-card-foreground transition-all hover:border-ring hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[selected=true]:ring-2 data-[selected=true]:ring-ring data-[variant=bordered]:border-2 data-[variant=elevated]:shadow-lg data-[variant=elevated]:hover:shadow-xl data-[variant=flat]:border-transparent data-[variant=flat]:bg-muted/40 data-[variant=flat]:shadow-none data-[variant=glass]:surface-glass data-[variant=glass]:bg-background/70 data-[variant=gradient]:section-gradient data-[variant=gradient]:border-transparent data-[variant=gradient]:text-primary-foreground data-[view=list]:md:grid data-[view=list]:md:grid-cols-[minmax(0,1fr)_auto]"
                (click)="openItem(item, $event)"
                (keydown.enter)="openItem(item, $event)"
                (keydown.space)="openItem(item, $event)"
              >
                @if (enableComparison()) {
                  <div class="absolute left-3 top-3 z-10 rounded-md bg-background/90 p-1 shadow-sm" (click)="$event.stopPropagation()">
                    <hlm-checkbox
                      [checked]="_isSelected(item.id)"
                      [disabled]="_selectionDisabled(item.id)"
                      [aria-label]="'Select ' + item.title + ' for comparison'"
                      [attr.aria-checked]="_isSelected(item.id)"
                      (checkedChange)="toggleSelection(item.id, $event)"
                    />
                  </div>
                }

                @if (_imageFor(item); as image) {
                  <img
                    [src]="image.src"
                    [alt]="image.alt"
                    class="h-44 w-full object-cover data-[view=list]:md:order-last data-[view=list]:md:h-full data-[view=list]:md:w-56"
                    [attr.data-view]="_viewMode()"
                  />
                }

                <div class="flex h-full min-w-0 flex-col gap-4 p-5">
                  <header class="space-y-3">
                    <div class="flex items-start justify-between gap-3">
                      <div class="min-w-0">
                        <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground data-[variant=gradient]:text-primary-foreground/80" [attr.data-variant]="cardVariant()">
                          {{ item.category }}
                        </p>
                        <h3 class="mt-1 text-xl font-semibold leading-tight tracking-tight">
                          {{ item.title }}
                        </h3>
                      </div>
                      @if (_badgeText(item.badge)) {
                        <span hlmBadge [variant]="_badgeVariant(item.badge)" class="shrink-0">
                          {{ _badgeText(item.badge) }}
                        </span>
                      }
                    </div>
                    @if (item.subtitle) {
                      <p class="text-sm font-medium text-muted-foreground data-[variant=gradient]:text-primary-foreground/80" [attr.data-variant]="cardVariant()">
                        {{ item.subtitle }}
                      </p>
                    }
                  </header>

                  @if (item.description) {
                    <div
                      class="text-sm leading-6 text-muted-foreground data-[variant=gradient]:text-primary-foreground/80"
                      [attr.data-variant]="cardVariant()"
                      [innerHTML]="_contentHtml(item.description)"
                    ></div>
                  }

                  @if (item.metadata?.length) {
                    <dl class="flex flex-wrap gap-3 text-sm">
                      @for (meta of item.metadata; track meta.label) {
                        <div class="inline-flex items-center gap-1">
                          <dt class="text-muted-foreground data-[variant=gradient]:text-primary-foreground/70" [attr.data-variant]="cardVariant()">{{ meta.label }}:</dt>
                          <dd class="font-medium" [innerHTML]="_valueHtml(meta.value)"></dd>
                        </div>
                      }
                    </dl>
                  }

                  @if (item.price; as price) {
                    <div class="mt-auto border-t border-border pt-4 data-[variant=gradient]:border-primary-foreground/20" [attr.data-variant]="cardVariant()">
                      <div class="flex flex-wrap items-baseline gap-1">
                        <span class="text-2xl font-bold tracking-tight">{{ price.amount }}</span>
                        @if (price.period) {
                          <span class="text-sm text-muted-foreground data-[variant=gradient]:text-primary-foreground/75" [attr.data-variant]="cardVariant()">{{ price.period }}</span>
                        }
                      </div>
                      @if (price.description) {
                        <p class="mt-1 text-xs text-muted-foreground data-[variant=gradient]:text-primary-foreground/75" [attr.data-variant]="cardVariant()">
                          {{ price.description }}
                        </p>
                      }
                    </div>
                  }

                  @if (_actionList(item).length || _actionsHtml(item)) {
                    <footer class="flex flex-wrap items-center gap-2 pt-1" (click)="$event.stopPropagation()">
                      @for (action of _actionList(item); track action.label) {
                        @if (action.href) {
                          <a
                            hlmBtn
                            size="sm"
                            [variant]="action.variant ?? 'default'"
                            [attr.href]="action.href"
                            class="focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            @if (action.icon) {
                              <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                            }
                            {{ action.label }}
                          </a>
                        } @else {
                          <button
                            hlmBtn
                            type="button"
                            size="sm"
                            [variant]="action.variant ?? 'default'"
                            class="focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            @if (action.icon) {
                              <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                            }
                            {{ action.label }}
                          </button>
                        }
                      }
                      @if (_actionsHtml(item)) {
                        <div class="contents" [innerHTML]="_actionsHtml(item)"></div>
                      }
                    </footer>
                  }
                </div>
              </article>
            } @empty {
              <div role="status" class="col-span-full rounded-xl border border-border bg-card px-6 py-14 text-center text-card-foreground">
                <svg class="mx-auto h-12 w-12 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <p class="mt-4 text-lg font-semibold">{{ emptyMessage() }}</p>
                <p class="mt-1 text-sm text-muted-foreground">Try a different search, category, filter or sort.</p>
                @if (_hasActiveFilters()) {
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="mt-4 focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="clearFilters()"
                  >
                    Clear all filters
                  </button>
                }
              </div>
            }
          </div>
        </div>
      </div>

      @if (_quickViewItem(); as item) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm" (click)="closeQuickView()">
          <section
            role="dialog"
            aria-modal="true"
            [attr.aria-labelledby]="_quickViewTitleId"
            class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-card text-card-foreground shadow-xl"
            (click)="$event.stopPropagation()"
          >
            <header class="flex items-start justify-between gap-4 border-b border-border p-5">
              <div class="min-w-0">
                <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ item.category }}</p>
                <h2 [id]="_quickViewTitleId" class="mt-1 text-2xl font-bold tracking-tight">{{ item.title }}</h2>
                @if (item.subtitle) {
                  <p class="mt-1 text-sm text-muted-foreground">{{ item.subtitle }}</p>
                }
              </div>
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close quick view"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                (click)="closeQuickView()"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </header>

            <div class="grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_18rem]">
              <div class="space-y-5">
                @if (_imageFor(item); as image) {
                  <img [src]="image.src" [alt]="image.alt" class="h-56 w-full rounded-xl object-cover" />
                }
                @if (item.description) {
                  <div class="text-sm leading-7 text-muted-foreground" [innerHTML]="_contentHtml(item.description)"></div>
                }
                @if (_attributeEntries(item).length) {
                  <section class="space-y-3">
                    <h3 class="text-sm font-semibold text-foreground">Details</h3>
                    <dl class="grid gap-2 sm:grid-cols-2">
                      @for (entry of _attributeEntries(item); track entry.key) {
                        <div class="rounded-lg border border-border bg-muted/30 px-3 py-2">
                          <dt class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ entry.label }}</dt>
                          <dd class="mt-1 text-sm font-semibold" [innerHTML]="_valueHtml(entry.value)"></dd>
                        </div>
                      }
                    </dl>
                  </section>
                }
              </div>

              <aside class="space-y-4">
                @if (_badgeText(item.badge)) {
                  <span hlmBadge [variant]="_badgeVariant(item.badge)">{{ _badgeText(item.badge) }}</span>
                }
                @if (item.price; as price) {
                  <div class="rounded-xl border border-border bg-background p-4">
                    <div class="flex flex-wrap items-baseline gap-1">
                      <span class="text-3xl font-bold">{{ price.amount }}</span>
                      @if (price.period) {
                        <span class="text-sm text-muted-foreground">{{ price.period }}</span>
                      }
                    </div>
                    @if (price.description) {
                      <p class="mt-1 text-sm text-muted-foreground">{{ price.description }}</p>
                    }
                  </div>
                }
                @if (_actionList(item).length || _actionsHtml(item)) {
                  <div class="flex flex-col gap-2">
                    @for (action of _actionList(item); track action.label) {
                      @if (action.href) {
                        <a hlmBtn [variant]="action.variant ?? 'default'" [attr.href]="action.href" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                          {{ action.label }}
                        </a>
                      } @else {
                        <button hlmBtn type="button" [variant]="action.variant ?? 'default'" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                          {{ action.label }}
                        </button>
                      }
                    }
                    @if (_actionsHtml(item)) {
                      <div [innerHTML]="_actionsHtml(item)"></div>
                    }
                  </div>
                }
              </aside>
            </div>
          </section>
        </div>
      }

      @if (_comparisonOpen()) {
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm" (click)="closeComparison()">
          <section
            role="dialog"
            aria-modal="true"
            [attr.aria-labelledby]="_comparisonTitleId"
            class="max-h-[90vh] w-full max-w-7xl overflow-y-auto rounded-xl border border-border bg-card text-card-foreground shadow-xl"
            (click)="$event.stopPropagation()"
          >
            <header class="flex items-center justify-between gap-4 border-b border-border p-5">
              <h2 [id]="_comparisonTitleId" class="text-xl font-bold tracking-tight">Compare selected items</h2>
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close comparison"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                (click)="closeComparison()"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </header>
            <div class="p-5">
              <oob-comparison-view
                [columns]="_comparisonColumns()"
                [rows]="_comparisonRows()"
                [stickyHeaders]="false"
                [mobileStack]="true"
                surface="flat"
              />
            </div>
          </section>
        </div>
      }
    </section>
  `,
})
export class CatalogView {
  readonly title = input('');
  readonly subtitle = input('');
  readonly items = input<CatalogItem[]>(DEFAULT_ITEMS);
  readonly filters = input<CatalogFilter[]>([]);
  readonly enableComparison = input(false);
  readonly minCompareItems = input(2);
  readonly maxCompareItems = input(4);
  readonly comparisonConfig = input<CatalogComparisonConfig | null>(null);
  readonly enableSearch = input(true);
  readonly searchPlaceholder = input('Search...');
  readonly defaultView = input<CatalogViewMode>('grid');
  readonly gridColumns = input<CatalogGridColumns | number>(3);
  readonly cardVariant = input<CatalogCardVariant>('default');
  readonly showFilters = input(true);
  readonly showCategoryFilter = input(true);
  readonly showSort = input(true);
  readonly sortOptions = input<CatalogSortOption[]>(DEFAULT_SORT_OPTIONS);
  readonly defaultSort = input('relevance');
  readonly enableQuickView = input(true);
  readonly emptyMessage = input('No items found');
  readonly className = input('');
  readonly borderStyle = input('');
  readonly borderWidth = input('');
  readonly borderColor = input('');
  readonly borderRadius = input('');
  readonly padding = input('');
  readonly style = input<string | Record<string, string | number | null | undefined> | null>(null);
  readonly onItemClick = input<((item: CatalogItem) => void) | null>(null);
  readonly onCompare = input<((items: CatalogItem[]) => void) | null>(null);

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _instanceId = ++nextCatalogViewId;

  protected readonly _rootId = `catalog-view-${this._instanceId}`;
  protected readonly _headingId = `catalog-view-heading-${this._instanceId}`;
  protected readonly _searchId = `catalog-view-search-${this._instanceId}`;
  protected readonly _sortId = `catalog-view-sort-${this._instanceId}`;
  protected readonly _filtersId = `catalog-view-filters-${this._instanceId}`;
  protected readonly _quickViewTitleId = `catalog-view-quick-title-${this._instanceId}`;
  protected readonly _comparisonTitleId = `catalog-view-comparison-title-${this._instanceId}`;

  protected readonly _query = signal('');
  protected readonly _activeCategory = signal('all');
  protected readonly _filterValues = signal<Record<string, FilterValue>>({});
  protected readonly _sortValue = signal<string | null>(null);
  protected readonly _viewOverride = signal<CatalogViewMode | null>(null);
  protected readonly _selected = signal<Set<string>>(new Set());
  protected readonly _filterPanelOpen = signal(false);
  protected readonly _quickViewItem = signal<CatalogItem | null>(null);
  protected readonly _comparisonOpen = signal(false);

  protected readonly _activeSort = computed(() => this._sortValue() ?? this.defaultSort());
  protected readonly _viewMode = computed<CatalogViewMode>(() => this._viewOverride() ?? this._normalizeView(this.defaultView()));
  protected readonly _selectedCount = computed(() => this._selected().size);
  protected readonly _selectedItems = computed(() => this.items().filter((item) => this._selected().has(item.id)));
  protected readonly _canCompare = computed(() => {
    const count = this._selectedCount();
    return count >= Number(this.minCompareItems()) && count <= Number(this.maxCompareItems());
  });
  protected readonly _categories = computed(() => {
    const categories = new Map<string, string>();
    for (const item of this.items()) {
      if (!item.category) continue;
      categories.set(item.category, this._labelize(item.category));
    }
    return Array.from(categories, ([value, label]) => ({ value, label }));
  });
  protected readonly _hasFacets = computed(
    () => this.showFilters() && ((this.showCategoryFilter() && this._categories().length > 0) || this.filters().length > 0),
  );
  protected readonly _filteredItems = computed(() => {
    let filtered = this.items();
    const query = this._query().trim().toLowerCase();
    const category = this._activeCategory();

    if (query) {
      filtered = filtered.filter((item) => this._searchText(item).includes(query));
    }

    if (category && category !== 'all') {
      filtered = filtered.filter((item) => item.category === category);
    }

    const values = this._filterValues();
    for (const filter of this.filters()) {
      const value = values[filter.id];
      if (!this._filterHasValue(value)) continue;

      filtered = filtered.filter((item) => this._matchesFilter(item, filter, value));
    }

    return filtered;
  });
  protected readonly _sortedItems = computed(() => {
    const option = this.sortOptions().find((item) => item.id === this._activeSort());
    if (!option || option.id === 'relevance' || !option.field) return this._filteredItems();

    const direction = option.direction ?? 'asc';
    const field = option.field;
    return [...this._filteredItems()].sort((a, b) => {
      const result = this._sortValueFor(a, field).localeCompare(this._sortValueFor(b, field), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      return direction === 'asc' ? result : -result;
    });
  });
  protected readonly _comparisonColumns = computed<ComparisonColumn[]>(() =>
    this._selectedItems().map((item) => ({
      id: item.id,
      title: item.title,
      subtitle: item.subtitle,
      badge: item.badge ? { label: this._badgeText(item.badge), variant: this._badgeVariant(item.badge) } : undefined,
      price: item.price,
      image: this._imageFor(item) ?? undefined,
      actions: this._actionList(item),
    })),
  );
  protected readonly _comparisonRows = computed<ComparisonRow[]>(() => {
    const rows = this.comparisonConfig()?.rows ?? this._derivedComparisonRows();
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      category: row.category,
      description: row.description,
      values: this._selectedItems().map((item) => ({
        columnId: item.id,
        value: this._comparisonValue(item.attributes?.[row.attributeKey]),
      })),
    }));
  });

  @HostListener('document:keydown.escape')
  closeDialogs(): void {
    this.closeQuickView();
    this.closeComparison();
  }

  onSearch(event: Event): void {
    this._query.set((event.target as HTMLInputElement).value);
  }

  onSortChange(event: Event): void {
    this._sortValue.set((event.target as HTMLSelectElement).value);
  }

  setViewMode(mode: CatalogViewMode): void {
    this._viewOverride.set(mode);
  }

  toggleFilterPanel(): void {
    this._filterPanelOpen.update((open) => !open);
  }

  setCategory(category: string): void {
    this._activeCategory.set(category);
  }

  setSelectFilter(id: string, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this._filterValues.update((current) => ({ ...current, [id]: value }));
  }

  toggleMultiFilter(id: string, value: string, checked: boolean): void {
    this._filterValues.update((current) => {
      const existing = Array.isArray(current[id]) ? [...(current[id] as string[])] : [];
      const next = new Set(existing);
      if (checked) {
        next.add(value);
      } else {
        next.delete(value);
      }
      return { ...current, [id]: Array.from(next) };
    });
  }

  setRangeFilter(id: string, bound: 'min' | 'max', event: Event): void {
    const raw = (event.target as HTMLInputElement).value;
    const value = raw === '' ? undefined : Number(raw);
    this._filterValues.update((current) => {
      const existing = this._rangeValue(current[id]);
      return { ...current, [id]: { ...existing, [bound]: value } };
    });
  }

  clearFilters(): void {
    this._query.set('');
    this._activeCategory.set('all');
    this._filterValues.set({});
  }

  toggleSelection(id: string, checked: boolean): void {
    this._selected.update((current) => {
      const next = new Set(current);
      if (checked) {
        if (next.size < Number(this.maxCompareItems()) || next.has(id)) next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  clearSelections(): void {
    this._selected.set(new Set());
  }

  openItem(item: CatalogItem, event?: Event): void {
    event?.preventDefault();
    this.onItemClick()?.(item);
    if (this.enableQuickView()) this._quickViewItem.set(item);
  }

  closeQuickView(): void {
    this._quickViewItem.set(null);
  }

  openComparison(): void {
    if (!this._canCompare()) return;
    const items = this._selectedItems();
    this.onCompare()?.(items);
    this._comparisonOpen.set(true);
  }

  closeComparison(): void {
    this._comparisonOpen.set(false);
  }

  protected _rootClass(): string {
    return ['w-full text-foreground', this.className()].filter(Boolean).join(' ');
  }

  protected _facetPanelClass(): string {
    return [
      'rounded-xl border border-border bg-card p-4 text-card-foreground shadow-sm lg:sticky lg:top-4 lg:self-start',
      this._filterPanelOpen() ? 'block' : 'hidden lg:block',
      'space-y-6',
    ].join(' ');
  }

  protected _layoutClass(): string {
    if (this._viewMode() === 'list') return 'space-y-4';

    switch (Number(this.gridColumns())) {
      case 2:
        return 'grid grid-cols-1 gap-6 md:grid-cols-2';
      case 4:
        return 'grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
      case 3:
      default:
        return 'grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3';
    }
  }

  protected _filterId(id: string): string {
    return `${this._filtersId}-${id}`;
  }

  protected _selectFilterValue(id: string): string {
    const value = this._filterValues()[id];
    return typeof value === 'string' ? value : '';
  }

  protected _isMultiFilterSelected(id: string, value: string): boolean {
    const current = this._filterValues()[id];
    return Array.isArray(current) && current.includes(value);
  }

  protected _rangeFilterValue(id: string, bound: 'min' | 'max'): string {
    const value = this._rangeValue(this._filterValues()[id])[bound];
    return value === undefined ? '' : String(value);
  }

  protected _hasActiveFilters(): boolean {
    return (
      this._query().trim().length > 0 ||
      this._activeCategory() !== 'all' ||
      Object.values(this._filterValues()).some((value) => this._filterHasValue(value))
    );
  }

  protected _isSelected(id: string): boolean {
    return this._selected().has(id);
  }

  protected _selectionDisabled(id: string): boolean {
    return !this._selected().has(id) && this._selected().size >= Number(this.maxCompareItems());
  }

  protected _badgeText(badge: CatalogBadge | null | undefined): string {
    return badge?.label ?? badge?.text ?? '';
  }

  protected _badgeVariant(badge: CatalogBadge | null | undefined): NonNullable<OobBadge['variant']> {
    return badge?.variant ?? 'default';
  }

  protected _imageFor(item: CatalogItem): { src: string; alt: string } | null {
    if (!item.image) return null;
    if (typeof item.image === 'string') return { src: item.image, alt: item.title };
    if (!item.image.src) return null;
    return { src: item.image.src, alt: item.image.alt ?? item.title };
  }

  protected _contentHtml(value: string | CatalogRichContent | null | undefined): SafeHtml | null {
    if (!value) return null;
    const raw = typeof value === 'string' ? value : value.html;
    return raw ? this._sanitizer.bypassSecurityTrustHtml(raw) : null;
  }

  protected _valueHtml(value: CatalogAttributeValue): SafeHtml {
    if (this._isRich(value)) return this._sanitizer.bypassSecurityTrustHtml(value.html);
    if (Array.isArray(value)) {
      return this._sanitizer.bypassSecurityTrustHtml(value.map((item) => this._primitiveText(item)).join(', '));
    }
    return this._sanitizer.bypassSecurityTrustHtml(this._primitiveText(value));
  }

  protected _safeSvg(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _actionList(item: CatalogItem): OobAction[] {
    return Array.isArray(item.actions) ? item.actions : [];
  }

  protected _actionsHtml(item: CatalogItem): SafeHtml | null {
    return typeof item.actions === 'string' && item.actions
      ? this._sanitizer.bypassSecurityTrustHtml(item.actions)
      : null;
  }

  protected _attributeEntries(item: CatalogItem): AttributeEntry[] {
    return Object.entries(item.attributes ?? {}).map(([key, value]) => ({
      key,
      label: this._labelize(key),
      value,
    }));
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
    if (this.padding()) entries.push(`padding: ${this.padding()}`);

    return entries.length ? entries.join('; ') : null;
  }

  private _normalizeView(value: CatalogViewMode): CatalogViewMode {
    return value === 'list' ? 'list' : 'grid';
  }

  private _filterHasValue(value: FilterValue | undefined): boolean {
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value !== '' && value !== 'all';
    if (Array.isArray(value)) return value.length > 0;
    return value.min !== undefined || value.max !== undefined;
  }

  private _matchesFilter(item: CatalogItem, filter: CatalogFilter, value: FilterValue): boolean {
    const raw = filter.id === 'category' ? item.category : item.attributes?.[filter.id];

    if (filter.type === 'select' && typeof value === 'string') {
      return this._matchesSingleValue(raw, value);
    }

    if (filter.type === 'multiselect' && Array.isArray(value)) {
      return value.some((selected) => this._matchesSingleValue(raw, selected));
    }

    if (filter.type === 'range') {
      const range = this._rangeValue(value);
      const numeric = this._numberValue(raw);
      if (numeric === null) return false;
      if (range.min !== undefined && numeric < range.min) return false;
      if (range.max !== undefined && numeric > range.max) return false;
      return true;
    }

    return true;
  }

  private _matchesSingleValue(raw: CatalogAttributeValue, expected: string): boolean {
    if (Array.isArray(raw)) return raw.some((value) => this._primitiveText(value) === expected);
    return this._attributeText(raw) === expected;
  }

  private _rangeValue(value: FilterValue | undefined): FilterRangeValue {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
    return {};
  }

  private _searchText(item: CatalogItem): string {
    const chunks: string[] = [
      item.title,
      item.subtitle ?? '',
      item.category,
      this._contentText(item.description),
      ...(item.metadata ?? []).map((meta) => `${meta.label} ${this._attributeText(meta.value)}`),
      ...Object.entries(item.attributes ?? {}).map(([key, value]) => `${key} ${this._attributeText(value)}`),
    ];
    return chunks.join(' ').toLowerCase();
  }

  private _sortValueFor(item: CatalogItem, field: string): string {
    if (field === 'title') return item.title;
    if (field === 'subtitle') return item.subtitle ?? '';
    if (field === 'category') return item.category;
    if (field === 'price') return String(this._priceNumber(item.price));
    return this._attributeText(item.attributes?.[field]);
  }

  private _priceNumber(price: CatalogPrice | undefined): number {
    if (!price) return Number.MAX_SAFE_INTEGER;
    const match = price.amount.match(/[\d,.]+/);
    return match ? Number(match[0].replace(/,/g, '')) || 0 : Number.MAX_SAFE_INTEGER;
  }

  private _derivedComparisonRows(): CatalogComparisonRowConfig[] {
    const keys = new Set<string>();
    for (const item of this._selectedItems()) {
      Object.keys(item.attributes ?? {}).forEach((key) => keys.add(key));
    }
    return Array.from(keys).map((key) => ({ id: key, label: this._labelize(key), attributeKey: key }));
  }

  private _comparisonValue(value: CatalogAttributeValue): ComparisonValue {
    if (this._isRich(value)) return { html: this._safeHtml(value.html), text: value.text };
    if (Array.isArray(value)) return value.map((item) => this._primitiveText(item)).join(', ');
    return value;
  }

  private _attributeText(value: CatalogAttributeValue): string {
    if (this._isRich(value)) return value.text ?? this._stripHtml(value.html);
    if (Array.isArray(value)) return value.map((item) => this._primitiveText(item)).join(', ');
    return this._primitiveText(value);
  }

  private _contentText(value: string | CatalogRichContent | null | undefined): string {
    if (!value) return '';
    return typeof value === 'string' ? this._stripHtml(value) : value.text ?? this._stripHtml(value.html);
  }

  private _primitiveText(value: CatalogAttributePrimitive): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return String(value);
  }

  private _numberValue(value: CatalogAttributeValue): number | null {
    if (Array.isArray(value) || this._isRich(value)) return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  private _isRich(value: CatalogAttributeValue | string | CatalogRichContent): value is CatalogRichContent {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && 'html' in value;
  }

  private _safeHtml(value: string): string {
    return this._sanitizer.sanitize(SecurityContext.HTML, value) ?? '';
  }

  private _stripHtml(value: string): string {
    return value.replace(/<[^>]*>/g, ' ');
  }

  private _labelize(value: string): string {
    return value
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[-_]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (match) => match.toUpperCase());
  }

  private _cssName(name: string): string {
    return name.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }
}
