/**
 * QueryBar — responsive search and filter bar for record, catalog, and booking flows.
 * Variants: row, stacked, grid, compact; flat, glass, floating, card/elevated, pill inputs, mode tabs, recent queries, mobile filter popover.
 * Accessibility: labelled fields/search role, aria-pressed toggles, aria-expanded popovers, required/invalid states, active-filter remove labels, Escape-to-close panels, and focus-visible rings.
 * Responsive: controls wrap by layout and collapse secondary fields into a "Filters" popover on narrow viewports.
 */
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobBadge } from '@/lib/oob';

export type QueryFieldType =
  | 'text'
  | 'combobox'
  | 'select'
  | 'date'
  | 'daterange'
  | 'number'
  | 'stepper'
  | 'passengers'
  | 'toggle'
  | 'custom';

export type QueryLayout = 'row' | 'stacked' | 'grid' | 'compact';
export type QueryResponsiveBreakpoint = 'sm' | 'md' | 'lg' | 'xl';
export type QuerySurface = 'flat' | 'glass' | 'floating';
export type QueryModeTabsStyle = 'default' | 'segmented';
export type QuerySubmitVariant = 'default' | 'outline' | 'secondary' | 'destructive';
export type QuerySectionType = 'neutral' | 'branded' | 'hero' | 'muted';
export type QueryValues = Record<string, unknown>;

export interface QueryDateRange {
  from?: string | Date | null;
  to?: string | Date | null;
}

export interface QueryFieldOption {
  value: string;
  label: string;
  description?: string;
  icon?: string;
  group?: string;
  disabled?: boolean;
  keywords?: string[];
  badge?: OobBadge;
  meta?: Record<string, unknown>;
}

export interface PassengerGroup {
  id: string;
  label: string;
  description?: string;
  min?: number;
  max?: number;
  defaultValue?: number;
}

export interface QueryField {
  id: string;
  type: QueryFieldType;
  label: string;
  hideLabel?: boolean;
  placeholder?: string;
  icon?: string;
  helpText?: string;
  required?: boolean;
  disabled?: boolean;
  defaultValue?: unknown;
  width?: 'auto' | 'sm' | 'md' | 'lg' | 'fill';
  colSpan?: 1 | 2 | 3 | 4 | 6 | 12;
  options?: QueryFieldOption[];
  loadOptions?: (query: string) => Promise<QueryFieldOption[]>;
  allowFreeform?: boolean;
  multiple?: boolean;
  emptyMessage?: string;
  minDate?: string | Date;
  maxDate?: string | Date;
  disabledDates?: (date: Date) => boolean;
  numberOfMonths?: number;
  min?: number;
  max?: number;
  step?: number;
  groups?: PassengerGroup[];
  formatSummary?: (values: Record<string, number>) => string;
  validator?: (value: unknown, values: QueryValues) => string | null;
}

export interface QueryMode {
  value: string;
  label: string;
  icon?: string;
  fields: QueryField[];
  submitLabel?: string;
}

export interface RecentQuery {
  id: string;
  label: string;
  values: QueryValues;
  timestamp?: Date | string;
  icon?: string;
}

export interface QueryBarState {
  values: QueryValues;
  mode?: string;
  changedField?: string;
}

export interface QueryBarSubmit extends QueryBarState {
  fields: QueryField[];
}

interface ActiveFilter {
  id: string;
  label: string;
  value: string;
  badge?: OobBadge;
}

const ICONS = {
  search:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  x:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  calendar:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>',
  sort:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></svg>',
  filter:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 3H2l8 9.5V20l4 2v-9.5L22 3Z"/></svg>',
  clock:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
  swap:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>',
  plus:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  minus:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg>',
};

const WIDTH_CLASS: Record<NonNullable<QueryField['width']>, string> = {
  auto: '',
  sm: 'md:w-32',
  md: 'md:w-48',
  lg: 'md:w-64',
  fill: 'md:flex-1',
};

const COL_SPAN_CLASS: Record<NonNullable<QueryField['colSpan']>, string> = {
  1: 'md:col-span-1',
  2: 'md:col-span-2',
  3: 'md:col-span-3',
  4: 'md:col-span-4',
  6: 'md:col-span-6',
  12: 'md:col-span-12',
};

@Component({
  selector: 'oob-query-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmBadge, HlmButton, HlmInput, HlmLabel, HlmSeparator],
  template: `
    <section
      [attr.data-section]="sectionType()"
      [attr.data-sticky]="sticky()"
      [attr.data-containerized]="containerized()"
      class="w-full text-foreground data-[containerized=true]:mx-auto data-[containerized=true]:max-w-7xl data-[containerized=true]:px-4 data-[section=branded]:bg-primary data-[section=branded]:text-primary-foreground data-[section=hero]:bg-background data-[section=muted]:bg-muted data-[sticky=true]:sticky data-[sticky=true]:top-0 data-[sticky=true]:z-30"
    >
      @if (title() || description()) {
        <header class="mb-4 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
          <div>
            @if (title()) {
              <h2 class="text-lg font-semibold tracking-tight md:text-xl">{{ title() }}</h2>
            }
            @if (description()) {
              <p class="mt-1 text-sm text-muted-foreground">{{ description() }}</p>
            }
          </div>
        </header>
      }

      <form
        [attr.role]="searchRole() ? 'search' : null"
        [attr.aria-label]="title() || 'Search'"
        (submit)="onSubmit($event)"
      >
        <div
          [attr.data-wrapped]="_isWrapped()"
          [attr.data-surface]="surface()"
          [attr.data-elevated]="elevated()"
          [attr.data-pill]="pill()"
          class="data-[wrapped=true]:rounded-xl data-[wrapped=true]:border data-[wrapped=true]:border-border data-[wrapped=true]:bg-card data-[wrapped=true]:p-4 data-[wrapped=true]:text-card-foreground data-[elevated=true]:shadow-md data-[surface=floating]:rounded-2xl data-[surface=floating]:shadow-lg data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/70 md:data-[wrapped=true]:p-5"
        >
          @if (_isMulti()) {
            <div
              [attr.data-style]="modeTabsStyle()"
              class="mb-3 inline-flex flex-wrap items-center gap-1 rounded-lg data-[style=segmented]:bg-muted data-[style=segmented]:p-1"
              role="group"
              aria-label="Search mode"
            >
              @for (mode of modes(); track mode.value) {
                <button
                  hlmBtn
                  type="button"
                  variant="ghost"
                  size="sm"
                  [attr.aria-pressed]="mode.value === _modeValue()"
                  [attr.data-active]="mode.value === _modeValue()"
                  class="focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm"
                  (click)="setMode(mode.value)"
                >
                  @if (mode.icon) {
                    <span class="mr-2 h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon(mode.icon)"></span>
                  }
                  {{ mode.label }}
                </button>
              }
            </div>
          }

          @if (_useMobileCollapse()) {
            <div class="space-y-3 md:hidden">
              <div class="grid grid-cols-1 gap-3">
                @for (field of _mobilePrimaryFields(); track field.id) {
                  <div [class]="_fieldCellClass(field, false)">
                    <ng-container [ngTemplateOutlet]="fieldTemplate" [ngTemplateOutletContext]="{ $implicit: field }"></ng-container>
                  </div>
                }
              </div>
              <div class="relative flex flex-wrap items-center gap-2">
                <button
                  hlmBtn
                  type="button"
                  variant="outline"
                  class="focus-visible:ring-2 focus-visible:ring-ring"
                  aria-haspopup="dialog"
                  [attr.aria-expanded]="_openPanel() === _panelId('filters')"
                  (click)="togglePanel(_panelId('filters'))"
                >
                  <span class="mr-2 h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon('filter')"></span>
                  Filters
                  @if (_mobileFilterCount() > 0) {
                    <span hlmBadge variant="secondary" class="ml-2 h-5 px-1.5 text-[10px]">{{ _mobileFilterCount() }}</span>
                  }
                </button>
                @if (recentQueries().length > 0) {
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="icon"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="recentQueriesLabel()"
                    aria-haspopup="menu"
                    [attr.aria-expanded]="_openPanel() === _panelId('recent')"
                    (click)="togglePanel(_panelId('recent'))"
                  >
                    <span class="h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon('clock')"></span>
                  </button>
                }
                <button
                  hlmBtn
                  type="submit"
                  [variant]="submitVariant()"
                  [disabled]="disabled() || loading() || _submitting()"
                  [attr.data-full]="submitFullWidth()"
                  class="focus-visible:ring-2 focus-visible:ring-ring data-[full=true]:w-full sm:data-[full=true]:w-auto"
                >
                  @if (loading() || _submitting()) {
                    <span class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" [innerHTML]="trustedIcon('sort')"></span>
                  } @else {
                    <span class="mr-2 h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon(submitIcon())"></span>
                  }
                  {{ _currentSubmitLabel() }}
                </button>

                @if (_openPanel() === _panelId('filters')) {
                  <div
                    class="absolute left-0 top-full z-20 mt-2 w-full min-w-72 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-lg"
                    role="dialog"
                    aria-label="Filters"
                  >
                    <div class="mb-2 flex items-center justify-between gap-2">
                      <p class="text-sm font-medium">Filters</p>
                      <button
                        type="button"
                        class="rounded-sm p-1 text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label="Close filters"
                        (click)="closePanels()"
                      >
                        <span class="block h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon('x')"></span>
                      </button>
                    </div>
                    <div hlmSeparator class="mb-3"></div>
                    <div class="grid grid-cols-1 gap-3">
                      @for (field of _mobileFilterFields(); track field.id) {
                        <div [class]="_fieldCellClass(field, false)">
                          <ng-container [ngTemplateOutlet]="fieldTemplate" [ngTemplateOutletContext]="{ $implicit: field }"></ng-container>
                        </div>
                      }
                    </div>
                  </div>
                }
              </div>
            </div>
          }

          <div [class]="_fieldsContainerClass(_useMobileCollapse())">
            @for (field of _activeFields(); track field.id; let index = $index) {
              <div [class]="_fieldCellClass(field, true)">
                <ng-container [ngTemplateOutlet]="fieldTemplate" [ngTemplateOutletContext]="{ $implicit: field }"></ng-container>
              </div>
              @if (_shouldRenderSwap(field, index)) {
                <div class="hidden items-end justify-center pb-1 md:flex">
                  <button
                    hlmBtn
                    type="button"
                    variant="outline"
                    size="icon"
                    class="h-8 w-8 rounded-full focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Swap fields"
                    (click)="swapFields()"
                  >
                    <span class="h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon('swap')"></span>
                  </button>
                </div>
              }
            }

            <div [class]="_submitCellClass()">
              @if (recentQueries().length > 0) {
                <div class="relative">
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="icon"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="recentQueriesLabel()"
                    aria-haspopup="menu"
                    [attr.aria-expanded]="_openPanel() === _panelId('recent')"
                    (click)="togglePanel(_panelId('recent'))"
                  >
                    <span class="h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon('clock')"></span>
                  </button>
                  @if (_openPanel() === _panelId('recent')) {
                    <ng-container [ngTemplateOutlet]="recentTemplate"></ng-container>
                  }
                </div>
              }
              <button
                hlmBtn
                type="submit"
                [variant]="submitVariant()"
                [disabled]="disabled() || loading() || _submitting()"
                [attr.data-pill]="pill()"
                [attr.data-full]="submitFullWidth()"
                class="focus-visible:ring-2 focus-visible:ring-ring data-[full=true]:w-full data-[pill=true]:rounded-full data-[pill=true]:px-5 md:data-[full=true]:w-auto"
              >
                @if (loading() || _submitting()) {
                  <span class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" [innerHTML]="trustedIcon('sort')"></span>
                } @else {
                  <span class="mr-2 h-4 w-4" aria-hidden="true" [innerHTML]="trustedIcon(submitIcon())"></span>
                }
                {{ _currentSubmitLabel() }}
              </button>
            </div>
          </div>

          @if (showActiveFilters() && _activeFilters().length > 0) {
            <div class="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
              @for (filter of _activeFilters(); track filter.id) {
                <span hlmBadge [variant]="filter.badge?.variant ?? 'secondary'" class="gap-1 pr-1">
                  <span>{{ filter.label }}: {{ filter.value }}</span>
                  <button
                    type="button"
                    class="ml-1 rounded-sm p-0.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="'Remove filter: ' + filter.label"
                    (click)="removeFilter(filter.id)"
                  >
                    <span class="block h-3 w-3" aria-hidden="true" [innerHTML]="trustedIcon('x')"></span>
                  </button>
                </span>
              }
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                (click)="clearFilters()"
              >
                Clear all
              </button>
            </div>
          }

          @if (errorMessage() || _formError()) {
            <p class="mt-3 text-sm text-destructive" role="alert">{{ errorMessage() || _formError() }}</p>
          }
        </div>
      </form>

      @if (_openPanel() === _panelId('recent') && _useMobileCollapse()) {
        <div class="relative md:hidden">
          <ng-container [ngTemplateOutlet]="recentTemplate"></ng-container>
        </div>
      }
    </section>

    <ng-template #recentTemplate>
      <div class="absolute right-0 top-full z-20 mt-2 w-64 rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg" role="menu">
        <div class="px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ recentQueriesLabel() }}</div>
        <div hlmSeparator></div>
        <ul class="max-h-64 overflow-auto py-1">
          @for (query of recentQueries(); track query.id) {
            <li>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                role="menuitem"
                (click)="selectRecent(query)"
              >
                <span class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(query.icon || 'clock')"></span>
                <span class="min-w-0 flex-1 truncate">{{ query.label }}</span>
              </button>
            </li>
          }
        </ul>
      </div>
    </ng-template>

    <ng-template #fieldTemplate let-field>
      @if (!field.hideLabel) {
        <label
          hlmLabel
          [attr.for]="_controlId(field.id)"
          class="mb-1.5 inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          {{ field.label }}
          @if (field.required) {
            <span class="text-destructive" aria-label="required">*</span>
          }
        </label>
      }

      @switch (field.type) {
        @case ('text') {
          <div class="relative">
            <span class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon || 'search')"></span>
            <input
              hlmInput
              [id]="_controlId(field.id)"
              type="search"
              class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
              [placeholder]="field.placeholder || ''"
              [required]="field.required === true"
              [disabled]="disabled() || field.disabled === true"
              [attr.aria-label]="field.hideLabel ? field.label : null"
              [attr.aria-invalid]="_hasError(field.id)"
              [attr.aria-describedby]="_describedBy(field)"
              [value]="stringValue(valueFor(field))"
              (input)="onStringInput(field, $event)"
            />
          </div>
        }
        @case ('number') {
          <input
            hlmInput
            [id]="_controlId(field.id)"
            type="number"
            class="w-full focus-visible:ring-2 focus-visible:ring-ring"
            [placeholder]="field.placeholder || ''"
            [min]="field.min ?? null"
            [max]="field.max ?? null"
            [step]="field.step ?? null"
            [required]="field.required === true"
            [disabled]="disabled() || field.disabled === true"
            [attr.aria-label]="field.hideLabel ? field.label : null"
            [attr.aria-invalid]="_hasError(field.id)"
            [attr.aria-describedby]="_describedBy(field)"
            [value]="stringValue(valueFor(field))"
            (input)="onNumberInput(field, $event)"
          />
        }
        @case ('select') {
          <select
            hlmInput
            [id]="_controlId(field.id)"
            class="w-full focus-visible:ring-2 focus-visible:ring-ring"
            [multiple]="field.multiple === true"
            [required]="field.required === true"
            [disabled]="disabled() || field.disabled === true"
            [attr.aria-label]="field.hideLabel ? field.label : null"
            [attr.aria-invalid]="_hasError(field.id)"
            [attr.aria-describedby]="_describedBy(field)"
            [value]="stringValue(valueFor(field))"
            (change)="onSelectInput(field, $event)"
          >
            @if (!field.multiple) {
              <option value="">{{ field.placeholder || 'Select…' }}</option>
            }
            @for (option of field.options ?? []; track option.value) {
              <option [value]="option.value" [disabled]="option.disabled === true" [selected]="isOptionSelected(field, option.value)">
                {{ option.label }}
              </option>
            }
          </select>
        }
        @case ('combobox') {
          <div class="relative">
            <button
              hlmBtn
              type="button"
              variant="outline"
              class="w-full justify-between font-normal focus-visible:ring-2 focus-visible:ring-ring"
              role="combobox"
              aria-haspopup="listbox"
              [attr.aria-expanded]="_openPanel() === _panelId('field', field.id)"
              [disabled]="disabled() || field.disabled === true"
              (click)="togglePanel(_panelId('field', field.id))"
            >
              <span class="inline-flex min-w-0 items-center gap-2">
                @if (field.icon) {
                  <span class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon)"></span>
                }
                <span class="truncate" [class.text-muted-foreground]="!displayValue(field)">
                  {{ displayValue(field) || field.placeholder || 'Select…' }}
                </span>
              </span>
              <span class="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" [innerHTML]="trustedIcon('sort')"></span>
            </button>
            @if (_openPanel() === _panelId('field', field.id)) {
              <div class="absolute left-0 top-full z-20 mt-2 w-full min-w-64 rounded-xl border border-border bg-card p-2 text-card-foreground shadow-lg" role="listbox">
                <input
                  hlmInput
                  type="search"
                  class="mb-2 w-full focus-visible:ring-2 focus-visible:ring-ring"
                  [placeholder]="field.placeholder || 'Search…'"
                  [value]="comboQuery(field)"
                  (input)="onComboQuery(field, $event)"
                />
                <div class="max-h-64 overflow-auto">
                  @for (option of filteredOptions(field); track option.value) {
                    <button
                      type="button"
                      class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                      role="option"
                      [disabled]="option.disabled === true"
                      [attr.aria-selected]="isOptionSelected(field, option.value)"
                      (click)="selectComboOption(field, option)"
                    >
                      @if (option.icon) {
                        <span class="h-4 w-4 shrink-0" aria-hidden="true" [innerHTML]="trustedIcon(option.icon)"></span>
                      }
                      <span class="min-w-0 flex-1">
                        <span class="block truncate">{{ option.label }}</span>
                        @if (option.description) {
                          <span class="block truncate text-xs text-muted-foreground">{{ option.description }}</span>
                        }
                      </span>
                      @if (option.badge) {
                        <span hlmBadge [variant]="option.badge.variant ?? 'secondary'">{{ option.badge.label }}</span>
                      }
                    </button>
                  } @empty {
                    <div class="px-2 py-6 text-center text-sm text-muted-foreground">
                      {{ field.emptyMessage || 'No results.' }}
                      @if (field.allowFreeform && comboQuery(field)) {
                        <button
                          type="button"
                          class="mt-2 block w-full rounded-md px-2 py-1 text-center text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          (click)="useFreeform(field)"
                        >
                          Use "{{ comboQuery(field) }}"
                        </button>
                      }
                    </div>
                  }
                </div>
              </div>
            }
          </div>
        }
        @case ('date') {
          <div class="relative">
            <span class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon || 'calendar')"></span>
            <input
              hlmInput
              [id]="_controlId(field.id)"
              type="date"
              class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
              [min]="dateInputValue(field.minDate)"
              [max]="dateInputValue(field.maxDate)"
              [required]="field.required === true"
              [disabled]="disabled() || field.disabled === true"
              [attr.aria-label]="field.hideLabel ? field.label : null"
              [attr.aria-invalid]="_hasError(field.id)"
              [attr.aria-describedby]="_describedBy(field)"
              [value]="dateInputValue(valueFor(field))"
              (input)="onStringInput(field, $event)"
            />
          </div>
        }
        @case ('daterange') {
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div class="relative">
              <span class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon || 'calendar')"></span>
              <input
                hlmInput
                type="date"
                class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
                [attr.aria-label]="field.label + ' from'"
                [min]="dateInputValue(field.minDate)"
                [max]="dateInputValue(field.maxDate)"
                [disabled]="disabled() || field.disabled === true"
                [value]="dateRangePart(field, 'from')"
                (input)="onDateRangeInput(field, 'from', $event)"
              />
            </div>
            <input
              hlmInput
              type="date"
              class="w-full focus-visible:ring-2 focus-visible:ring-ring"
              [attr.aria-label]="field.label + ' to'"
              [min]="dateInputValue(field.minDate)"
              [max]="dateInputValue(field.maxDate)"
              [disabled]="disabled() || field.disabled === true"
              [value]="dateRangePart(field, 'to')"
              (input)="onDateRangeInput(field, 'to', $event)"
            />
          </div>
        }
        @case ('stepper') {
          <div class="flex w-full items-center gap-2 rounded-md border border-input bg-background px-2 py-1">
            @if (field.icon) {
              <span class="h-4 w-4 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon)"></span>
            }
            <button
              hlmBtn
              type="button"
              variant="ghost"
              size="icon"
              class="h-7 w-7 focus-visible:ring-2 focus-visible:ring-ring"
              [attr.aria-label]="'Decrease ' + field.label"
              [disabled]="disabled() || field.disabled === true || numericValue(field) <= (field.min ?? 0)"
              (click)="step(field, -1)"
            >
              <span class="h-3.5 w-3.5" aria-hidden="true" [innerHTML]="trustedIcon('minus')"></span>
            </button>
            <span class="flex-1 text-center text-sm font-medium tabular-nums">{{ numericValue(field) }}</span>
            <button
              hlmBtn
              type="button"
              variant="ghost"
              size="icon"
              class="h-7 w-7 focus-visible:ring-2 focus-visible:ring-ring"
              [attr.aria-label]="'Increase ' + field.label"
              [disabled]="disabled() || field.disabled === true || numericValue(field) >= (field.max ?? 99)"
              (click)="step(field, 1)"
            >
              <span class="h-3.5 w-3.5" aria-hidden="true" [innerHTML]="trustedIcon('plus')"></span>
            </button>
          </div>
        }
        @case ('passengers') {
          <div class="relative">
            <button
              hlmBtn
              type="button"
              variant="outline"
              class="w-full justify-start font-normal focus-visible:ring-2 focus-visible:ring-ring"
              aria-haspopup="dialog"
              [attr.aria-expanded]="_openPanel() === _panelId('passengers', field.id)"
              [disabled]="disabled() || field.disabled === true"
              (click)="togglePanel(_panelId('passengers', field.id))"
            >
              @if (field.icon) {
                <span class="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" [innerHTML]="trustedIcon(field.icon)"></span>
              }
              <span class="truncate">{{ passengerSummary(field) }}</span>
            </button>
            @if (_openPanel() === _panelId('passengers', field.id)) {
              <div class="absolute left-0 top-full z-20 mt-2 w-72 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-lg" role="dialog" [attr.aria-label]="field.label">
                <div class="space-y-3">
                  @for (group of field.groups ?? []; track group.id; let first = $first) {
                    @if (!first) {
                      <div hlmSeparator></div>
                    }
                    <div class="flex items-center gap-3">
                      <div class="min-w-0 flex-1">
                        <div class="text-sm font-medium">{{ group.label }}</div>
                        @if (group.description) {
                          <div class="text-xs text-muted-foreground">{{ group.description }}</div>
                        }
                      </div>
                      <div class="flex items-center gap-2">
                        <button
                          hlmBtn
                          type="button"
                          variant="outline"
                          size="icon"
                          class="h-8 w-8 focus-visible:ring-2 focus-visible:ring-ring"
                          [attr.aria-label]="'Decrease ' + group.label"
                          [disabled]="passengerCount(field, group) <= (group.min ?? 0)"
                          (click)="updatePassenger(field, group, -1)"
                        >
                          <span class="h-3.5 w-3.5" aria-hidden="true" [innerHTML]="trustedIcon('minus')"></span>
                        </button>
                        <span class="w-6 text-center tabular-nums">{{ passengerCount(field, group) }}</span>
                        <button
                          hlmBtn
                          type="button"
                          variant="outline"
                          size="icon"
                          class="h-8 w-8 focus-visible:ring-2 focus-visible:ring-ring"
                          [attr.aria-label]="'Increase ' + group.label"
                          [disabled]="passengerCount(field, group) >= (group.max ?? 9)"
                          (click)="updatePassenger(field, group, 1)"
                        >
                          <span class="h-3.5 w-3.5" aria-hidden="true" [innerHTML]="trustedIcon('plus')"></span>
                        </button>
                      </div>
                    </div>
                  }
                </div>
              </div>
            }
          </div>
        }
        @case ('toggle') {
          <div class="flex flex-wrap items-center gap-1" role="group" [attr.aria-label]="field.label">
            @for (option of field.options ?? []; track option.value) {
              <button
                hlmBtn
                type="button"
                variant="outline"
                size="sm"
                [attr.aria-pressed]="isOptionSelected(field, option.value)"
                [attr.data-active]="isOptionSelected(field, option.value)"
                [disabled]="disabled() || field.disabled === true || option.disabled === true"
                class="focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:border-border data-[active=true]:bg-primary data-[active=true]:text-primary-foreground"
                (click)="toggleOption(field, option.value)"
              >
                @if (option.icon) {
                  <span class="mr-1.5 h-3.5 w-3.5" aria-hidden="true" [innerHTML]="trustedIcon(option.icon)"></span>
                }
                {{ option.label }}
              </button>
            }
          </div>
        }
        @default {
          <div class="rounded-md border border-border bg-muted p-3 text-sm text-muted-foreground">
            Custom Angular field rendering is not configured for {{ field.label }}.
          </div>
        }
      }

      @if (_errors()[field.id]) {
        <p [id]="_errorId(field.id)" class="mt-1 text-xs text-destructive" role="alert">{{ _errors()[field.id] }}</p>
      } @else if (field.helpText) {
        <p [id]="_helpId(field.id)" class="mt-1 text-xs text-muted-foreground">{{ field.helpText }}</p>
      }
    </ng-template>
  `,
})
export class QueryBar {
  readonly fields = input<QueryField[]>([]);
  readonly modes = input<QueryMode[]>([]);
  readonly defaultMode = input('');
  readonly initialValues = input<QueryValues>({});
  readonly values = input<QueryValues | null>(null);
  readonly submitLabel = input('Search');
  readonly submitIcon = input('search');
  readonly submitVariant = input<QuerySubmitVariant>('default');
  readonly submitFullWidth = input(false);
  readonly swappableFields = input<[string, string] | null>(null);
  readonly layout = input<QueryLayout>('row');
  readonly responsiveBreakpoint = input<QueryResponsiveBreakpoint>('md');
  readonly card = input(true);
  readonly elevated = input(false);
  readonly surface = input<QuerySurface>('flat');
  readonly pill = input(false);
  readonly modeTabsStyle = input<QueryModeTabsStyle>('default');
  readonly sticky = input(false);
  readonly containerized = input(false);
  readonly title = input('');
  readonly description = input('');
  readonly recentQueries = input<RecentQuery[]>([]);
  readonly recentQueriesLabel = input('Recent searches');
  readonly loading = input(false);
  readonly disabled = input(false);
  readonly errorMessage = input('');
  readonly onValidate = input<((values: QueryValues) => Record<string, string>) | null>(null);
  readonly sectionType = input<QuerySectionType>('neutral');
  readonly validateOnSubmit = input(true);
  readonly searchRole = input(true);
  readonly showActiveFilters = input(true);
  readonly collapseFiltersOnMobile = input(true);

  readonly queryChange = output<QueryBarState>();
  readonly valuesChange = output<QueryValues>();
  readonly submitted = output<QueryBarSubmit>();
  readonly modeChange = output<string>();
  readonly recentQuerySelect = output<RecentQuery>();

  protected readonly _activeMode = signal('');
  protected readonly _internalValues = signal<QueryValues>({});
  protected readonly _errors = signal<Record<string, string>>({});
  protected readonly _formError = signal('');
  protected readonly _submitting = signal(false);
  protected readonly _openPanel = signal<string | null>(null);
  protected readonly _comboQuery = signal<Record<string, string>>({});

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _idPrefix = `oob-query-bar-${Math.random().toString(36).slice(2)}`;

  protected readonly _isMulti = computed(() => this.modes().length > 0);
  protected readonly _modeValue = computed(() => {
    const modes = this.modes();
    if (modes.length === 0) return '';
    const active = this._activeMode();
    if (active && modes.some((mode) => mode.value === active)) return active;
    const preferred = this.defaultMode();
    if (preferred && modes.some((mode) => mode.value === preferred)) return preferred;
    return modes[0]?.value ?? '';
  });
  protected readonly _currentMode = computed(() => this.modes().find((mode) => mode.value === this._modeValue()) ?? null);
  protected readonly _activeFields = computed(() => this._currentMode()?.fields ?? this.fields());
  protected readonly _seedValues = computed(() => this.seedDefaults(this._activeFields()));
  protected readonly _values = computed<QueryValues>(() => ({
    ...this._seedValues(),
    ...this.initialValues(),
    ...(this.values() ?? this._internalValues()),
  }));
  protected readonly _useMobileCollapse = computed(() => this.collapseFiltersOnMobile() && this._activeFields().length > 2);
  protected readonly _mobilePrimaryFields = computed(() => this._activeFields().slice(0, 1));
  protected readonly _mobileFilterFields = computed(() => this._activeFields().slice(1));
  protected readonly _mobileFilterCount = computed(() =>
    this._mobileFilterFields().filter((field) => !this.isEmptyValue(this.valueFor(field))).length,
  );
  protected readonly _activeFilters = computed<ActiveFilter[]>(() =>
    this._activeFields()
      .map((field) => ({
        id: field.id,
        label: field.label,
        value: this.displayValue(field),
        badge: this.selectedBadge(field),
      }))
      .filter((filter) => filter.value.length > 0),
  );

  @HostListener('document:keydown.escape')
  closePanels(): void {
    this._openPanel.set(null);
  }

  onSubmit(event: Event): void {
    event.preventDefault();
    if (this.validateOnSubmit() && !this.validate()) return;

    const payload: QueryBarSubmit = {
      values: this._values(),
      mode: this._isMulti() ? this._modeValue() : undefined,
      fields: this._activeFields(),
    };
    this._submitting.set(true);
    this.submitted.emit(payload);
    this._submitting.set(false);
  }

  setMode(mode: string): void {
    if (mode === this._modeValue()) return;

    this._activeMode.set(mode);
    this.modeChange.emit(mode);
    this._errors.set({});
    this._formError.set('');
    if (this.values() === null) {
      const nextMode = this.modes().find((item) => item.value === mode);
      const next = { ...this.seedDefaults(nextMode?.fields ?? this.fields()), ...this.initialValues() };
      this._internalValues.set(next);
      this.emitState(next);
    }
  }

  onStringInput(field: QueryField, event: Event): void {
    this.setFieldValue(field, (event.target as HTMLInputElement).value);
  }

  onNumberInput(field: QueryField, event: Event): void {
    const raw = (event.target as HTMLInputElement).value;
    this.setFieldValue(field, raw === '' ? '' : Number(raw));
  }

  onSelectInput(field: QueryField, event: Event): void {
    const select = event.target as HTMLSelectElement;
    if (field.multiple) {
      this.setFieldValue(
        field,
        Array.from(select.selectedOptions).map((option) => option.value),
      );
      return;
    }
    this.setFieldValue(field, select.value);
  }

  onDateRangeInput(field: QueryField, part: 'from' | 'to', event: Event): void {
    const current = this.asDateRange(this.valueFor(field));
    this.setFieldValue(field, { ...current, [part]: (event.target as HTMLInputElement).value });
  }

  onComboQuery(field: QueryField, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this._comboQuery.update((queries) => ({ ...queries, [field.id]: value }));
  }

  selectComboOption(field: QueryField, option: QueryFieldOption): void {
    if (field.multiple) {
      this.toggleOption(field, option.value);
      return;
    }
    this.setFieldValue(field, option.value);
    this._comboQuery.update((queries) => ({ ...queries, [field.id]: '' }));
    this._openPanel.set(null);
  }

  useFreeform(field: QueryField): void {
    const value = this.comboQuery(field);
    if (!value) return;
    this.setFieldValue(field, field.multiple ? [...this.asArray(this.valueFor(field)), value] : value);
    this._comboQuery.update((queries) => ({ ...queries, [field.id]: '' }));
    if (!field.multiple) this._openPanel.set(null);
  }

  toggleOption(field: QueryField, value: string): void {
    if (field.multiple) {
      const current = this.asArray(this.valueFor(field));
      this.setFieldValue(field, current.includes(value) ? current.filter((item) => item !== value) : [...current, value]);
      return;
    }
    this.setFieldValue(field, value);
  }

  step(field: QueryField, direction: -1 | 1): void {
    const min = field.min ?? 0;
    const max = field.max ?? 99;
    const step = field.step ?? 1;
    const next = Math.max(min, Math.min(max, this.numericValue(field) + direction * step));
    this.setFieldValue(field, next);
  }

  updatePassenger(field: QueryField, group: PassengerGroup, direction: -1 | 1): void {
    const current = this.asPassengerValues(this.valueFor(field));
    const min = group.min ?? 0;
    const max = group.max ?? 9;
    const base = current[group.id] ?? group.defaultValue ?? 0;
    this.setFieldValue(field, {
      ...current,
      [group.id]: Math.max(min, Math.min(max, base + direction)),
    });
  }

  swapFields(): void {
    const pair = this.swappableFields();
    if (!pair) return;

    const [first, second] = pair;
    const values = this._values();
    const next = { ...values, [first]: values[second], [second]: values[first] };
    this.commitValues(next, 'swap');
  }

  selectRecent(query: RecentQuery): void {
    const next = { ...this._values(), ...query.values };
    this.commitValues(next);
    this.recentQuerySelect.emit(query);
    this._openPanel.set(null);
  }

  removeFilter(fieldId: string): void {
    const field = this._activeFields().find((item) => item.id === fieldId);
    if (!field) return;
    this.setFieldValue(field, this.emptyValue(field));
  }

  clearFilters(): void {
    const next = { ...this._values() };
    for (const field of this._activeFields()) {
      next[field.id] = this.emptyValue(field);
    }
    this.commitValues(next);
  }

  togglePanel(id: string): void {
    this._openPanel.update((open) => (open === id ? null : id));
  }

  trustedIcon(icon: string): SafeHtml {
    const source = Object.prototype.hasOwnProperty.call(ICONS, icon) ? ICONS[icon as keyof typeof ICONS] : icon;
    return this._sanitizer.bypassSecurityTrustHtml(source);
  }

  valueFor(field: QueryField): unknown {
    return this._values()[field.id];
  }

  stringValue(value: unknown): string {
    return value === undefined || value === null ? '' : String(value);
  }

  numericValue(field: QueryField): number {
    const value = Number(this.valueFor(field));
    if (Number.isFinite(value)) return value;
    return field.min ?? 0;
  }

  comboQuery(field: QueryField): string {
    return this._comboQuery()[field.id] ?? '';
  }

  filteredOptions(field: QueryField): QueryFieldOption[] {
    const query = this.comboQuery(field).trim().toLowerCase();
    const options = field.options ?? [];
    if (!query) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(query) ||
        option.value.toLowerCase().includes(query) ||
        option.description?.toLowerCase().includes(query) ||
        option.keywords?.some((keyword) => keyword.toLowerCase().includes(query)),
    );
  }

  displayValue(field: QueryField): string {
    const value = this.valueFor(field);
    if (this.isEmptyValue(value)) return '';

    if (field.type === 'daterange') {
      const range = this.asDateRange(value);
      return [this.formatDate(range.from), this.formatDate(range.to)].filter(Boolean).join(' → ');
    }

    if (field.type === 'passengers') return this.passengerSummary(field);

    if (field.type === 'select' || field.type === 'combobox' || field.type === 'toggle') {
      const values = field.multiple ? this.asArray(value) : [String(value)];
      const labels = values.map((item) => field.options?.find((option) => option.value === item)?.label ?? item);
      return labels.join(', ');
    }

    if (field.type === 'date') return this.formatDate(value);
    return this.stringValue(value);
  }

  passengerSummary(field: QueryField): string {
    const values = this.asPassengerValues(this.valueFor(field));
    if (field.formatSummary) return field.formatSummary(values);

    const total = Object.values(values).reduce((sum, count) => sum + (count || 0), 0);
    if (total === 0) return field.placeholder || 'Passengers';
    return `${total} ${total === 1 ? 'passenger' : 'passengers'}`;
  }

  passengerCount(field: QueryField, group: PassengerGroup): number {
    const values = this.asPassengerValues(this.valueFor(field));
    return values[group.id] ?? group.defaultValue ?? 0;
  }

  isOptionSelected(field: QueryField, value: string): boolean {
    const current = this.valueFor(field);
    return field.multiple ? this.asArray(current).includes(value) : String(current ?? '') === value;
  }

  dateInputValue(value: unknown): string {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return typeof value === 'string' ? value.slice(0, 10) : '';
  }

  dateRangePart(field: QueryField, part: 'from' | 'to'): string {
    return this.dateInputValue(this.asDateRange(this.valueFor(field))[part]);
  }

  protected _controlId(id: string): string {
    return `${this._idPrefix}-${id}`;
  }

  protected _errorId(id: string): string {
    return `${this._controlId(id)}-error`;
  }

  protected _helpId(id: string): string {
    return `${this._controlId(id)}-help`;
  }

  protected _hasError(id: string): 'true' | null {
    return this._errors()[id] ? 'true' : null;
  }

  protected _describedBy(field: QueryField): string | null {
    if (this._errors()[field.id]) return this._errorId(field.id);
    return field.helpText ? this._helpId(field.id) : null;
  }

  protected _panelId(kind: string, id = ''): string {
    return id ? `${kind}:${id}` : kind;
  }

  protected _isWrapped(): boolean {
    return this.card() || this.surface() !== 'flat';
  }

  protected _currentSubmitLabel(): string {
    return this._currentMode()?.submitLabel || this.submitLabel();
  }

  protected _fieldsContainerClass(desktopOnly: boolean): string {
    const layout = this.layout();
    if (this.pill() && layout !== 'grid') {
      return `${desktopOnly ? 'hidden md:flex' : 'flex'} flex-col gap-2 rounded-xl border border-border bg-background p-2 shadow-sm md:flex-row md:items-end md:gap-0 md:divide-x md:divide-border md:rounded-full md:p-1`;
    }
    if (layout === 'compact') return `${desktopOnly ? 'hidden md:flex' : 'flex'} flex-wrap items-end gap-2`;
    if (layout === 'grid') return `${desktopOnly ? 'hidden md:grid' : 'grid'} grid-cols-1 gap-3 md:grid-cols-12`;
    if (layout === 'stacked') return `${desktopOnly ? 'hidden md:flex' : 'flex'} flex-col gap-3`;

    const responsive = this.responsiveBreakpoint();
    if (desktopOnly) return 'hidden gap-3 md:flex md:flex-row md:items-end';
    if (responsive === 'sm') return 'flex flex-col gap-3 sm:flex-row sm:items-end';
    if (responsive === 'lg') return 'flex flex-col gap-3 lg:flex-row lg:items-end';
    if (responsive === 'xl') return 'flex flex-col gap-3 xl:flex-row xl:items-end';
    return 'flex flex-col gap-3 md:flex-row md:items-end';
  }

  protected _fieldCellClass(field: QueryField, desktop: boolean): string {
    const widthClass = field.width ? WIDTH_CLASS[field.width] : 'md:flex-1';
    const colSpanClass = this.layout() === 'grid' ? COL_SPAN_CLASS[field.colSpan ?? 3] : widthClass;
    const pillClass = this.pill() && this.layout() !== 'grid' ? 'px-2 py-1 md:py-0' : '';
    return `relative min-w-0 ${desktop ? colSpanClass : ''} ${pillClass}`;
  }

  protected _submitCellClass(): string {
    const gridClass = this.layout() === 'grid' ? 'md:col-span-12 md:justify-end' : '';
    const pillClass = this.pill() && this.layout() !== 'grid' ? 'px-2 py-1 md:py-0' : '';
    const fullClass = this.submitFullWidth() ? 'w-full' : '';
    return `flex items-end gap-2 ${gridClass} ${pillClass} ${fullClass}`;
  }

  protected _shouldRenderSwap(field: QueryField, index: number): boolean {
    const pair = this.swappableFields();
    return !!pair && field.id === pair[0] && this._activeFields()[index + 1]?.id === pair[1];
  }

  private setFieldValue(field: QueryField, value: unknown): void {
    const next = { ...this._values(), [field.id]: value };
    this.commitValues(next, field.id);
    if (this._errors()[field.id]) {
      this._errors.update((errors) => ({ ...errors, [field.id]: '' }));
    }
  }

  private commitValues(values: QueryValues, changedField?: string): void {
    if (this.values() === null) this._internalValues.set(values);
    this.emitState(values, changedField);
  }

  private emitState(values: QueryValues, changedField?: string): void {
    this.valuesChange.emit(values);
    this.queryChange.emit({
      values,
      mode: this._isMulti() ? this._modeValue() : undefined,
      changedField,
    });
  }

  private validate(): boolean {
    const values = this._values();
    const errors: Record<string, string> = {};
    for (const field of this._activeFields()) {
      const value = values[field.id];
      if (field.required && this.isEmptyValue(value)) {
        errors[field.id] = `${field.label} is required`;
        continue;
      }
      const message = field.validator?.(value, values);
      if (message) errors[field.id] = message;
    }
    Object.assign(errors, this.onValidate()?.(values) ?? {});
    this._errors.set(errors);
    this._formError.set(Object.keys(errors).length > 0 ? 'Please fix the highlighted filters.' : '');
    return Object.keys(errors).length === 0;
  }

  private seedDefaults(fields: QueryField[]): QueryValues {
    const seed: QueryValues = {};
    for (const field of fields) {
      if (field.defaultValue !== undefined) {
        seed[field.id] = field.defaultValue;
      } else if (field.multiple) {
        seed[field.id] = [];
      } else if (field.type === 'passengers') {
        seed[field.id] = this.defaultPassengers(field);
      } else if (field.type === 'stepper') {
        seed[field.id] = field.min ?? 0;
      }
    }
    return seed;
  }

  private emptyValue(field: QueryField): unknown {
    if (field.multiple) return [];
    if (field.type === 'daterange') return {};
    if (field.type === 'passengers') return this.defaultPassengers(field, true);
    if (field.type === 'stepper') return field.min ?? 0;
    return '';
  }

  private defaultPassengers(field: QueryField, empty = false): Record<string, number> {
    const values: Record<string, number> = {};
    for (const group of field.groups ?? []) {
      values[group.id] = empty ? group.min ?? 0 : group.defaultValue ?? group.min ?? 0;
    }
    return values;
  }

  private asArray(value: unknown): string[] {
    return Array.isArray(value) ? value.map((item) => String(item)) : value === undefined || value === null || value === '' ? [] : [String(value)];
  }

  private asDateRange(value: unknown): QueryDateRange {
    return value && typeof value === 'object' ? (value as QueryDateRange) : {};
  }

  private asPassengerValues(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object') return {};
    const result: Record<string, number> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = Number(item) || 0;
    }
    return result;
  }

  private isEmptyValue(value: unknown): boolean {
    if (value === undefined || value === null || value === '') return true;
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return Object.values(record).every((item) => item === undefined || item === null || item === '' || item === 0);
    }
    return false;
  }

  private selectedBadge(field: QueryField): OobBadge | undefined {
    const value = this.valueFor(field);
    if (field.multiple) {
      const first = this.asArray(value)[0];
      return field.options?.find((option) => option.value === first)?.badge;
    }
    return field.options?.find((option) => option.value === String(value ?? ''))?.badge;
  }

  private formatDate(value: unknown): string {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
}
