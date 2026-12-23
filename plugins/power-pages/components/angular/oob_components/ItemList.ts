/**
 * ItemList — searchable, filterable, selectable vertical list for notifications, files, activity, contacts, messages, or custom records.
 * Variants: notifications, files, activity, contacts, messages, custom. Item styles: default, outline, muted. Surfaces: flat, card, glass. Density: sm, default. Frame styling: border, radius, padding and inline style.
 * Accessibility: semantic list/listitem structure, labelled search and filter controls, labelled row checkboxes, selection status, keyboard focus rings, grouped headings, custom HTML render slots, and empty state role=status.
 * Responsive: toolbar stacks on narrow screens and switches to row layout at sm; pagination and item action areas wrap responsively.
 */
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmAvatarImports } from '@spartan-ng/helm/avatar';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmItemImports } from '@spartan-ng/helm/item';
import type { OobAction, OobBadge } from '@/lib/oob';

export type ItemListVariant = 'notifications' | 'files' | 'activity' | 'contacts' | 'messages' | 'custom';
export type ItemListItemSize = 'sm' | 'default';
export type ItemListItemVariant = 'default' | 'outline' | 'muted';
export type ItemListSurface = 'flat' | 'card' | 'glass';
export type ItemListSelectionAccent = 'subtle' | 'highlight';
export type ItemListImageShape = 'circle' | 'square' | 'rounded';
export type ItemListImageSize = 'sm' | 'md' | 'lg';
export type ItemListSortOrder = 'asc' | 'desc';

export interface ItemListAction extends Omit<OobAction, 'icon'> {
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  onClick?: (item: ItemListItem) => void;
  showWhen?: (item: ItemListItem) => boolean;
}

export interface ItemListMetadata {
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  text: string;
  label?: string;
  className?: string;
}

export interface ItemListBadge extends OobBadge {
  /** Back-compat alias used by the React OOB data shape. */
  text?: string;
  className?: string;
}

export interface ItemListStatus {
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  text: string;
  variant?: 'default' | 'success' | 'warning' | 'error';
  className?: string;
}

export interface ItemListItem {
  id: string;
  title: string;
  /** Supports trusted rich inline content through DomSanitizer. */
  description?: string;
  /** Raw inline SVG markup for the leading icon. */
  icon?: string;
  image?: string;
  imageAlt?: string;
  timestamp?: string | Date;
  badge?: ItemListBadge;
  metadata?: ItemListMetadata[];
  status?: ItemListStatus;
  actions?: ItemListAction[];
  isRead?: boolean;
  isUnread?: boolean;
  fileType?: string;
  fileSize?: string;
  downloadUrl?: string;
  customData?: Record<string, unknown>;
}

export interface ItemListFilterConfig {
  field: keyof ItemListItem;
  label: string;
  options: Array<{ label: string; value: string }>;
}

export interface ItemListGroupConfig {
  field: keyof ItemListItem | 'date';
  formatHeader?: (value: unknown) => string;
}

export type ItemListRenderer = (item: ItemListItem) => string | number;
export type ItemListEmptyRenderer = string | number | (() => string | number);

interface ItemListVariantDefaults {
  icon: string;
  searchPlaceholder: string;
  emptyMessage: string;
  showTimestamp: boolean;
}

interface ItemListGroup {
  key: string;
  label: string;
  items: ItemListItem[];
}

export interface ItemListActionEvent {
  action: string;
  item: ItemListItem;
}

let nextItemListId = 0;

const bellIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
const fileTextIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/></svg>';
const clockIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>';
const userIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21a7 7 0 0 0-14 0"/><circle cx="12" cy="7" r="4"/></svg>';
const messageSquareIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a4 4 0 0 1-4 4H7l-4 4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/></svg>';

const variantDefaults: Record<ItemListVariant, ItemListVariantDefaults> = {
  notifications: {
    icon: bellIcon,
    searchPlaceholder: 'Search notifications...',
    emptyMessage: 'No notifications found.',
    showTimestamp: true,
  },
  files: {
    icon: fileTextIcon,
    searchPlaceholder: 'Search files...',
    emptyMessage: 'No files found.',
    showTimestamp: true,
  },
  activity: {
    icon: clockIcon,
    searchPlaceholder: 'Search activity...',
    emptyMessage: 'No activity found.',
    showTimestamp: true,
  },
  contacts: {
    icon: userIcon,
    searchPlaceholder: 'Search contacts...',
    emptyMessage: 'No contacts found.',
    showTimestamp: false,
  },
  messages: {
    icon: messageSquareIcon,
    searchPlaceholder: 'Search messages...',
    emptyMessage: 'No messages found.',
    showTimestamp: true,
  },
  custom: {
    icon: fileTextIcon,
    searchPlaceholder: 'Search...',
    emptyMessage: 'No items found.',
    showTimestamp: true,
  },
};

function normalizedDate(value: string | Date): Date | null {
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTimestamp(timestamp: string | Date | undefined): string {
  if (!timestamp) return '';

  const date = normalizedDate(timestamp);
  if (!date) return String(timestamp);

  const diffMs = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString();
}

@Component({
  selector: 'oob-item-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmBadge, HlmButton, HlmInput, ...HlmAvatarImports, ...HlmItemImports],
  template: `
    <div
      class="w-full space-y-4 text-foreground data-[surface=card]:rounded-xl data-[surface=card]:border data-[surface=card]:border-border data-[surface=card]:bg-card data-[surface=card]:p-4 data-[surface=card]:text-card-foreground data-[surface=glass]:surface-glass data-[surface=glass]:rounded-xl data-[surface=glass]:p-4"
      [attr.data-variant]="variant()"
      [attr.data-density]="itemSize()"
      [attr.data-surface]="surface()"
      [attr.style]="_styleAttr()"
    >
      @if (_showToolbar()) {
        <section class="flex flex-col gap-3" aria-label="List controls">
          <div class="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            @if (enableSearch()) {
              <div class="relative min-w-0 flex-1 sm:min-w-52">
                <label class="sr-only" [attr.for]="_searchId">{{ _searchPlaceholder() }}</label>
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
                  class="w-full pl-9 pr-9 focus-visible:ring-2 focus-visible:ring-ring"
                  [placeholder]="_searchPlaceholder()"
                  [value]="_query()"
                  (input)="onSearch($event)"
                />
                @if (_query()) {
                  <button
                    type="button"
                    class="absolute right-3 top-1/2 -translate-y-1/2 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Clear search"
                    (click)="clearSearch()"
                  >
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                }
              </div>
            }

            @if (enableSelection() && data().length > 0) {
              <label class="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  class="h-4 w-4 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Select all items"
                  [checked]="_allSelected()"
                  [indeterminate]="_someSelected()"
                  (change)="toggleAll($event)"
                />
                <span role="status">{{ _selected().size > 0 ? _selected().size + ' selected' : 'Select all' }}</span>
              </label>
            }
          </div>

          @if (enableFilters() && filters().length > 0) {
            <div class="flex flex-wrap items-center gap-2">
              <svg class="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M7 12h10" />
                <path d="M10 18h4" />
              </svg>
              @for (filter of filters(); track filter.field) {
                <label class="sr-only" [attr.for]="_filterId(filter.field)">{{ filter.label }}</label>
                <select
                  hlmInput
                  [id]="_filterId(filter.field)"
                  class="h-9 w-44 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  [value]="_activeFilter(filter.field)"
                  (change)="setFilter(filter.field, $event)"
                >
                  <option value="all">All {{ filter.label }}</option>
                  @for (option of filter.options; track option.value) {
                    <option [value]="option.value">{{ option.label }}</option>
                  }
                </select>
              }
              @if (_hasActiveFilters()) {
                <button hlmBtn type="button" variant="ghost" size="sm" class="focus-visible:ring-2 focus-visible:ring-ring" (click)="clearFilters()">
                  Clear filters
                </button>
              }
            </div>
          }
        </section>
      }

      @if (_pageItemCount() === 0) {
        @if (_renderEmptyHtml(); as customEmptyHtml) {
          <section class="px-4 py-12" role="status" [innerHTML]="customEmptyHtml"></section>
        } @else {
          <section class="flex flex-col items-center justify-center px-4 py-12 text-center" role="status">
            <div class="mb-4 h-12 w-12 text-muted-foreground [&>svg]:h-12 [&>svg]:w-12" aria-hidden="true" [innerHTML]="_safeSvg(emptyIcon() || _defaults().icon)"></div>
            <p class="text-sm text-muted-foreground">{{ emptyMessage() || _defaults().emptyMessage }}</p>
            @if (_query()) {
              <button hlmBtn type="button" variant="outline" size="sm" class="mt-4 focus-visible:ring-2 focus-visible:ring-ring" (click)="clearSearch()">
                Clear search
              </button>
            }
          </section>
        }
      } @else {
        @if (enableSelection() && _selected().size > 0) {
          <div class="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground" role="status">
            <span>{{ _selected().size }} selected</span>
            <button hlmBtn type="button" variant="ghost" size="sm" class="focus-visible:ring-2 focus-visible:ring-ring" (click)="clearSelection()">
              Clear
            </button>
          </div>
        }

        <div hlmItemGroup role="list">
          @for (group of _pageGroups(); track group.key; let groupIndex = $index) {
            @if (enableGrouping() && groupBy() && group.key !== 'all') {
              <section class="rounded-lg bg-muted/50 px-4 py-2" [attr.aria-labelledby]="_groupLabelId(group.key)">
                <div class="flex items-center justify-between gap-3">
                  <h3 class="text-sm font-semibold" [id]="_groupLabelId(group.key)">
                    {{ group.label }}
                    <span class="ml-2 font-normal text-muted-foreground">({{ group.items.length }})</span>
                  </h3>
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-expanded]="!_collapsed().has(group.key)"
                    [attr.aria-controls]="_groupItemsId(group.key)"
                    (click)="toggleGroup(group.key)"
                  >
                    <span class="sr-only">{{ _collapsed().has(group.key) ? 'Expand group' : 'Collapse group' }}</span>
                    @if (_collapsed().has(group.key)) {
                      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                    } @else {
                      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6" /></svg>
                    }
                  </button>
                </div>
              </section>
            }

            @if (!_collapsed().has(group.key)) {
              <ul class="space-y-0" role="list" [id]="_groupItemsId(group.key)">
                @for (item of group.items; track item.id; let itemIndex = $index) {
                  <li
                    hlmItem
                    tabindex="0"
                    [variant]="itemVariant()"
                    [size]="itemSize()"
                    [attr.data-state]="_isSelected(item) ? 'selected' : null"
                    [attr.data-unread]="_isUnread(item)"
                    [attr.data-surface]="surface()"
                    [attr.data-accent]="selectionAccent() || 'default'"
                    [attr.data-density]="itemSize()"
                    [class.animate-reveal]="reveal() && !_initialRevealComplete()"
                    [class.animate-reveal-1]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 0"
                    [class.animate-reveal-2]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 1"
                    [class.animate-reveal-3]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 2"
                    [class.animate-reveal-4]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 3"
                    [class.animate-reveal-5]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 4"
                    [class.animate-reveal-6]="reveal() && !_initialRevealComplete() && itemIndex % 6 === 5"
                    class="cursor-pointer focus-visible:ring-2 focus-visible:ring-ring data-[accent=default]:data-[state=selected]:bg-accent/50 data-[accent=highlight]:data-[state=selected]:bg-primary/10 data-[accent=subtle]:data-[state=selected]:bg-primary/5 data-[surface=card]:border-border data-[surface=card]:bg-card data-[surface=card]:shadow-sm data-[surface=card]:hover:bg-accent/30 data-[surface=glass]:surface-glass data-[unread=true]:bg-muted/50 hover:bg-accent/30"
                    (click)="clickItem(item)"
                    (keydown.enter)="clickItem(item)"
                    (keydown.space)="clickItem(item); $event.preventDefault()"
                  >
                    @if (enableSelection()) {
                      <div class="flex items-center" (click)="$event.stopPropagation()">
                        <input
                          type="checkbox"
                          class="h-4 w-4 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          [attr.aria-label]="'Select ' + item.title"
                          [checked]="_selected().has(item.id)"
                          (change)="toggleItem(item, $event)"
                        />
                      </div>
                    }

                    @if (_renderItemHtml(item); as customItemHtml) {
                      <div class="min-w-0 flex-1" [innerHTML]="customItemHtml"></div>
                    } @else {
                      @if (item.image) {
                        <div hlmItemMedia variant="image" [attr.data-shape]="imageShape()" [attr.data-image-size]="imageSize()" class="data-[image-size=lg]:size-14 data-[image-size=sm]:size-8 data-[shape=circle]:rounded-full data-[shape=rounded]:rounded-lg data-[shape=square]:rounded-none">
                          <hlm-avatar [size]="_avatarSize()">
                            <img hlmAvatarImage [src]="item.image" [alt]="item.imageAlt || item.title" />
                            <span hlmAvatarFallback>{{ _fallback(item.title) }}</span>
                          </hlm-avatar>
                        </div>
                      } @else {
                        <div hlmItemMedia variant="icon" class="h-10 w-10 rounded-lg bg-muted text-muted-foreground [&>svg]:h-5 [&>svg]:w-5" aria-hidden="true" [innerHTML]="_safeSvg(_itemIcon(item))"></div>
                      }

                      <div hlmItemContent class="min-w-0">
                        <div hlmItemTitle [class.font-semibold]="_isUnread(item)" class="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                          <span class="min-w-0 truncate">{{ item.title }}</span>
                          @if (item.badge) {
                            <span hlmBadge [variant]="item.badge.variant ?? 'default'">{{ _badgeText(item.badge) }}</span>
                          }
                        </div>

                        @if (item.description) {
                          <div hlmItemDescription [innerHTML]="_safeHtml(item.description)"></div>
                        }

                        @if (item.metadata?.length) {
                          <dl class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            @for (meta of item.metadata; track meta.label ?? meta.text) {
                              <div class="flex items-center gap-1">
                                @if (meta.icon) {
                                  <span class="h-3 w-3 [&>svg]:h-3 [&>svg]:w-3" aria-hidden="true" [innerHTML]="_safeSvg(meta.icon)"></span>
                                }
                                @if (meta.label) {
                                  <dt class="sr-only">{{ meta.label }}</dt>
                                }
                                <dd>{{ meta.text }}</dd>
                              </div>
                            }
                          </dl>
                        }

                        @if (item.status) {
                          <div class="mt-1 flex items-center gap-1 text-sm text-muted-foreground data-[variant=error]:text-destructive" [attr.data-variant]="item.status.variant ?? 'default'">
                            @if (item.status.icon) {
                              <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeSvg(item.status.icon)"></span>
                            }
                            <span
                              class="h-2 w-2 rounded-full bg-muted-foreground data-[variant=error]:bg-current data-[variant=success]:bg-primary data-[variant=warning]:bg-secondary"
                              [attr.data-variant]="item.status.variant ?? 'default'"
                              aria-hidden="true"
                            ></span>
                            <span>{{ item.status.text }}</span>
                          </div>
                        }
                      </div>

                      <div hlmItemActions class="ml-auto flex-wrap justify-end">
                        @if (_shouldShowTimestamp(item)) {
                          <time class="text-xs text-muted-foreground" [attr.datetime]="_timestampIso(item.timestamp)">
                            {{ _formatTimestamp(item.timestamp) }}
                          </time>
                        }

                        @for (action of _visibleActions(item); track action.label) {
                          @if (action.href) {
                            <a
                              hlmBtn
                              size="sm"
                              [variant]="action.variant ?? 'ghost'"
                              [attr.href]="action.href"
                              class="focus-visible:ring-2 focus-visible:ring-ring"
                              [attr.aria-label]="action.icon ? action.label : null"
                              (click)="$event.stopPropagation(); runAction(action, item)"
                            >
                              @if (action.icon) {
                                <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeSvg(action.icon)"></span>
                                <span class="sr-only">{{ action.label }}</span>
                              } @else {
                                {{ action.label }}
                              }
                            </a>
                          } @else {
                            <button
                              hlmBtn
                              type="button"
                              size="sm"
                              [variant]="action.variant ?? 'ghost'"
                              class="focus-visible:ring-2 focus-visible:ring-ring"
                              [attr.aria-label]="action.icon ? action.label : null"
                              (click)="runAction(action, item, $event)"
                            >
                              @if (action.icon) {
                                <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeSvg(action.icon)"></span>
                                <span class="sr-only">{{ action.label }}</span>
                              } @else {
                                {{ action.label }}
                              }
                            </button>
                          }
                        }
                      </div>
                    }
                  </li>
                  @if (showSeparators() && itemIndex < group.items.length - 1) {
                    <li class="my-1 border-t border-border" aria-hidden="true"></li>
                  }
                }
              </ul>
            }

            @if (enableGrouping() && groupIndex < _pageGroups().length - 1) {
              <div class="h-4" aria-hidden="true"></div>
            }
          }
        </div>

        @if (enablePagination() && _totalPages() > 1) {
          <nav class="flex flex-col gap-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between" aria-label="List pagination">
            <span>Page {{ _safePage() }} of {{ _totalPages() }}</span>
            <div class="flex items-center gap-2">
              <button
                hlmBtn
                type="button"
                variant="outline"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                [disabled]="_safePage() === 1"
                (click)="prevPage()"
              >
                Previous
              </button>
              <button
                hlmBtn
                type="button"
                variant="outline"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                [disabled]="_safePage() === _totalPages()"
                (click)="nextPage()"
              >
                Next
              </button>
            </div>
          </nav>
        }
      }
    </div>
  `,
})
export class ItemList {
  readonly variant = input<ItemListVariant>('custom');
  readonly data = input<ItemListItem[]>([]);
  readonly selectedItemId = input<string | null>(null);
  readonly enableSearch = input(false);
  readonly searchPlaceholder = input('');
  readonly searchFields = input<Array<keyof ItemListItem>>(['title', 'description']);
  readonly enableSelection = input(false);
  readonly enableFilters = input(false);
  readonly filters = input<ItemListFilterConfig[]>([]);
  readonly enableGrouping = input(false);
  readonly groupBy = input<ItemListGroupConfig | null>(null);
  readonly enableSorting = input(false);
  readonly sortBy = input<keyof ItemListItem>('timestamp');
  readonly sortOrder = input<ItemListSortOrder>('desc');
  readonly emptyMessage = input('');
  /** Raw inline SVG markup for the empty-state icon. */
  readonly emptyIcon = input<string | null>(null);
  readonly showTimestamp = input(true);
  readonly showSeparators = input(true);
  readonly itemSize = input<ItemListItemSize>('default');
  readonly itemVariant = input<ItemListItemVariant>('default');
  readonly imageShape = input<ItemListImageShape>('rounded');
  readonly imageSize = input<ItemListImageSize>('md');
  readonly globalActions = input<ItemListAction[]>([]);
  readonly surface = input<ItemListSurface>('flat');
  readonly selectionAccent = input<ItemListSelectionAccent | null>(null);
  readonly reveal = input(false);
  readonly enablePagination = input(false);
  readonly pageSize = input(10);
  readonly renderItem = input<ItemListRenderer | null>(null);
  readonly renderEmpty = input<ItemListEmptyRenderer | null>(null);
  readonly borderStyle = input('');
  readonly borderWidth = input('');
  readonly borderColor = input('');
  readonly borderRadius = input('');
  readonly padding = input('');
  readonly style = input<string | Record<string, string | number | null | undefined> | null>(null);

  readonly itemClick = output<ItemListItem>();
  readonly selectedItemsChange = output<ItemListItem[]>();
  readonly action = output<ItemListActionEvent>();

  protected readonly _query = signal('');
  protected readonly _selected = signal<Set<string>>(new Set());
  protected readonly _activeFilters = signal<Record<string, string>>({});
  protected readonly _page = signal(1);
  protected readonly _collapsed = signal<Set<string>>(new Set());
  protected readonly _initialRevealComplete = signal(false);

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _instanceId = ++nextItemListId;
  protected readonly _searchId = `item-list-search-${this._instanceId}`;

  protected readonly _defaults = computed(() => variantDefaults[this.variant()]);
  protected readonly _searchPlaceholder = computed(() => this.searchPlaceholder() || this._defaults().searchPlaceholder);
  protected readonly _showToolbar = computed(
    () => this.enableSearch() || this.enableSelection() || (this.enableFilters() && this.filters().length > 0),
  );

  protected readonly _searchedItems = computed(() => {
    if (!this.enableSearch()) return this.data();

    const query = this._query().trim().toLowerCase();
    if (!query) return this.data();

    const fields = this.searchFields();
    return this.data().filter((item) =>
      fields.some((field) => {
        const value = item[field];
        return typeof value === 'string' && value.toLowerCase().includes(query);
      }),
    );
  });

  protected readonly _filteredItems = computed(() => {
    if (!this.enableFilters()) return this._searchedItems();

    const active = this._activeFilters();
    const entries = Object.entries(active).filter(([, value]) => value && value !== 'all');
    if (entries.length === 0) return this._searchedItems();

    return this._searchedItems().filter((item) =>
      entries.every(([field, value]) => this.filterValue(item, field as keyof ItemListItem) === value),
    );
  });

  protected readonly _sortedItems = computed(() => {
    if (!this.enableSorting()) return this._filteredItems();

    const field = this.sortBy();
    const direction = this.sortOrder();
    return [...this._filteredItems()].sort((a, b) => this.compareItems(a[field], b[field], field, direction));
  });

  protected readonly _groups = computed<ItemListGroup[]>(() => {
    if (!this.enableGrouping() || !this.groupBy()) {
      return this._sortedItems().length ? [{ key: 'all', label: 'All', items: this._sortedItems() }] : [];
    }

    const config = this.groupBy();
    if (!config) return [];
    if (config.field === 'date') return this.groupItemsByDate(this._sortedItems(), config);

    const groups = new Map<string, ItemListItem[]>();
    for (const item of this._sortedItems()) {
      const key = String(item[config.field] ?? 'Other');
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }

    return Array.from(groups.entries()).map(([key, items]) => ({
      key,
      label: config.formatHeader ? config.formatHeader(key) : key,
      items,
    }));
  });

  protected readonly _allGroupedItems = computed(() => this._groups().flatMap((group) => group.items));
  protected readonly _totalPages = computed(() =>
    this.enablePagination()
      ? Math.max(1, Math.ceil(this._allGroupedItems().length / this._effectivePageSize()))
      : 1,
  );
  protected readonly _safePage = computed(() => Math.min(Math.max(1, this._page()), this._totalPages()));
  protected readonly _pageGroups = computed<ItemListGroup[]>(() => {
    if (!this.enablePagination()) return this._groups();

    const start = (this._safePage() - 1) * this._effectivePageSize();
    const pageItems = this._allGroupedItems().slice(start, start + this._effectivePageSize());
    return pageItems.length ? [{ key: 'all', label: 'All', items: pageItems }] : [];
  });
  protected readonly _pageItemCount = computed(() => this._pageGroups().reduce((count, group) => count + group.items.length, 0));
  protected readonly _allSelected = computed(() => this.data().length > 0 && this.data().every((item) => this._selected().has(item.id)));
  protected readonly _someSelected = computed(() => this._selected().size > 0 && !this._allSelected());

  constructor() {
    effect((onCleanup) => {
      if (!this.reveal()) {
        this._initialRevealComplete.set(true);
        return;
      }

      this._initialRevealComplete.set(false);
      const timer = globalThis.setTimeout(() => this._initialRevealComplete.set(true), 900);
      onCleanup(() => globalThis.clearTimeout(timer));
    });
  }

  onSearch(event: Event): void {
    this._query.set((event.target as HTMLInputElement).value);
    this._page.set(1);
  }

  clearSearch(): void {
    this._query.set('');
    this._page.set(1);
  }

  setFilter(field: keyof ItemListItem, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const key = String(field);
    this._activeFilters.update((current) => {
      const next = { ...current };
      if (!value || value === 'all') {
        delete next[key];
      } else {
        next[key] = value;
      }
      return next;
    });
    this._page.set(1);
  }

  clearFilters(): void {
    this._activeFilters.set({});
    this._page.set(1);
  }

  toggleAll(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this._selected.update(() => (checked ? new Set(this.data().map((item) => item.id)) : new Set()));
    this.selectedItemsChange.emit(checked ? this.data() : []);
  }

  toggleItem(item: ItemListItem, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this._selected.update((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(item.id);
      } else {
        next.delete(item.id);
      }
      this.selectedItemsChange.emit(this.data().filter((candidate) => next.has(candidate.id)));
      return next;
    });
  }

  clearSelection(): void {
    this._selected.set(new Set());
    this.selectedItemsChange.emit([]);
  }

  toggleGroup(key: string): void {
    this._collapsed.update((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  clickItem(item: ItemListItem): void {
    this.itemClick.emit(item);
  }

  runAction(action: ItemListAction, item: ItemListItem, event?: Event): void {
    event?.stopPropagation();
    action.onClick?.(item);
    this.action.emit({ action: action.label, item });
  }

  prevPage(): void {
    this._page.set(Math.max(1, this._safePage() - 1));
  }

  nextPage(): void {
    this._page.set(Math.min(this._totalPages(), this._safePage() + 1));
  }

  protected _safeSvg(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _safeHtml(value: string): SafeHtml {
    return this._sanitizer.bypassSecurityTrustHtml(value);
  }

  protected _renderItemHtml(item: ItemListItem): SafeHtml | null {
    const renderer = this.renderItem();
    return renderer ? this._safeHtml(String(renderer(item) ?? '')) : null;
  }

  protected _renderEmptyHtml(): SafeHtml | null {
    const renderer = this.renderEmpty();
    if (renderer === null || renderer === undefined || renderer === '') return null;
    const value = typeof renderer === 'function' ? renderer() : renderer;
    return this._safeHtml(String(value ?? ''));
  }

  protected _styleAttr(): string | null {
    const style = this.style();
    const parts: string[] = [];

    if (typeof style === 'string' && style.trim()) {
      parts.push(style.trim().replace(/;?$/, ';'));
    } else if (style) {
      for (const [key, value] of Object.entries(style)) {
        if (value !== undefined && value !== null && value !== '') parts.push(`${this._kebab(key)}: ${value};`);
      }
    }

    if (this.borderStyle()) parts.push(`border-style: ${this.borderStyle()};`);
    if (this.borderWidth()) parts.push(`border-width: ${this.borderWidth()};`);
    if (this.borderColor()) parts.push(`border-color: ${this.borderColor()};`);
    if (this.borderRadius()) parts.push(`border-radius: ${this.borderRadius()};`);
    if (this.padding()) parts.push(`padding: ${this.padding()};`);
    return parts.length ? parts.join(' ') : null;
  }

  protected _badgeText(badge: ItemListBadge): string {
    return badge.label ?? badge.text ?? '';
  }

  protected _itemIcon(item: ItemListItem): string {
    return item.icon || (this.variant() === 'files' ? fileTextIcon : this._defaults().icon);
  }

  protected _fallback(title: string): string {
    return title.trim().slice(0, 2).toUpperCase() || 'IT';
  }

  protected _avatarSize(): 'sm' | 'default' | 'lg' {
    if (this.imageSize() === 'sm') return 'sm';
    if (this.imageSize() === 'lg') return 'lg';
    return 'default';
  }

  protected _isUnread(item: ItemListItem): boolean {
    return (this.variant() === 'notifications' || this.variant() === 'messages') && (item.isUnread ?? !item.isRead);
  }

  protected _isSelected(item: ItemListItem): boolean {
    return this._selected().has(item.id) || (!!this.selectionAccent() && this.selectedItemId() === item.id);
  }

  protected _visibleActions(item: ItemListItem): ItemListAction[] {
    return [...this.globalActions(), ...(item.actions ?? [])].filter((action) => !action.showWhen || action.showWhen(item));
  }

  protected _shouldShowTimestamp(item: ItemListItem): boolean {
    return this.showTimestamp() && !!item.timestamp;
  }

  protected _formatTimestamp(timestamp: string | Date | undefined): string {
    return formatTimestamp(timestamp);
  }

  protected _timestampIso(timestamp: string | Date | undefined): string | null {
    if (!timestamp) return null;
    const date = normalizedDate(timestamp);
    return date ? date.toISOString() : String(timestamp);
  }

  protected _filterId(field: keyof ItemListItem): string {
    return `item-list-filter-${this._instanceId}-${String(field)}`;
  }

  protected _groupLabelId(key: string): string {
    return `item-list-group-label-${this._instanceId}-${this.safeId(key)}`;
  }

  protected _groupItemsId(key: string): string {
    return `item-list-group-items-${this._instanceId}-${this.safeId(key)}`;
  }

  protected _activeFilter(field: keyof ItemListItem): string {
    return this._activeFilters()[String(field)] ?? 'all';
  }

  protected _hasActiveFilters(): boolean {
    return Object.keys(this._activeFilters()).length > 0;
  }

  private _effectivePageSize(): number {
    return Math.max(1, Number(this.pageSize()) || 1);
  }

  private filterValue(item: ItemListItem, field: keyof ItemListItem): string {
    if (field === 'isRead') return String(item.isRead ?? !item.isUnread);
    if (field === 'isUnread') return String(item.isUnread ?? !item.isRead);
    return String(item[field] ?? '');
  }

  private safeId(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  }

  private _kebab(value: string): string {
    return value.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }

  private compareItems(a: unknown, b: unknown, field: keyof ItemListItem, direction: ItemListSortOrder): number {
    let result = 0;
    if (field === 'timestamp') {
      const aDate = typeof a === 'string' || a instanceof Date ? normalizedDate(a) : null;
      const bDate = typeof b === 'string' || b instanceof Date ? normalizedDate(b) : null;
      result = (aDate?.getTime() ?? 0) - (bDate?.getTime() ?? 0);
    } else {
      result = String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
    }

    return direction === 'asc' ? result : -result;
  }

  private groupItemsByDate(items: ItemListItem[], config: ItemListGroupConfig): ItemListGroup[] {
    const groups = new Map<string, ItemListItem[]>();
    for (const item of items) {
      const key = this.dateGroupKey(item.timestamp);
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }

    const order = ['Today', 'Yesterday', 'This Week', 'This Month', 'Older', 'Other'];
    return order
      .filter((key) => groups.has(key))
      .map((key) => ({
        key,
        label: config.formatHeader ? config.formatHeader(key) : key,
        items: groups.get(key) ?? [],
      }));
  }

  private dateGroupKey(timestamp: string | Date | undefined): string {
    if (!timestamp) return 'Other';
    const date = normalizedDate(timestamp);
    if (!date) return 'Other';

    const diffDays = Math.floor((Date.now() - date.getTime()) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return 'This Week';
    if (diffDays < 30) return 'This Month';
    return 'Older';
  }
}

export default ItemList;
