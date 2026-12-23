/**
 * ListDetailSplit — responsive master list with a rich detail pane for browsing records.
 * Variants: flat, surface, glass surfaces; bar, fill, ring selected states; plain or blur list header; split ratios 1:2, 1:3, 2:3 plus fixed list widths.
 * Accessibility: labelled search, listbox/option semantics, aria-current and aria-selected on the active item, keyboard-focusable rows, labelled detail region with focus transfer on selection, and announced empty states.
 * Responsive: one pane on mobile with a Back button after selection; configurable breakpoint switches to a two-pane grid at sm, md, or lg.
 */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  SecurityContext,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import type { OobAction, OobBadge } from '@/lib/oob';

export type ListDetailSplitRatio = '1:2' | '1:3' | '2:3';
export type ListDetailSplitWidth = 'sm' | 'md' | 'lg';
export type ListDetailSplitBreakpoint = 'sm' | 'md' | 'lg';
export type ListDetailSplitSurface = 'flat' | 'surface' | 'glass';
export type ListDetailSplitSelectedState = 'bar' | 'fill' | 'ring';
export type ListDetailSplitHeader = 'plain' | 'blur';

export interface ListDetailSplitMetadata {
  label?: string;
  value: string | number;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface ListDetailSplitItem {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  badge?: OobBadge;
  metadata?: string | ListDetailSplitMetadata[];
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  timestamp?: string;
  /** Sanitized rich HTML body used when renderDetail is not supplied. */
  detailHtml?: string;
}

export type ListDetailSplitBadge = OobBadge;
export type ListDetailSplitAction = OobAction;
export type ListDetailSplitDetailRenderer = (item: ListDetailSplitItem) => string;
export type ListDetailSplitSelectHandler = (itemId: string, item: ListDetailSplitItem) => void;
export type ListDetailSplitSearchHandler = (query: string) => void;

const DEFAULT_ITEMS: ListDetailSplitItem[] = [
  {
    id: 't1',
    title: 'Login button broken on mobile',
    subtitle: 'Reported by Ada',
    description: 'The primary sign-in button wraps below the fold on narrow devices.',
    timestamp: '2 min ago',
    badge: { label: 'open', variant: 'destructive' },
  },
  {
    id: 't2',
    title: 'Add dark mode to dashboard',
    subtitle: 'Feature request',
    description: 'Customers want the dashboard to respect their theme preference.',
    timestamp: '15 min ago',
    badge: { label: 'feature', variant: 'secondary' },
  },
  {
    id: 't3',
    title: 'Slow query on report export',
    subtitle: 'P1 incident',
    description: 'Report export exceeds the service-level objective for large tenants.',
    timestamp: '1 hour ago',
    badge: { label: 'p1', variant: 'destructive' },
  },
];

let nextListDetailSplitId = 0;

@Component({
  selector: 'oob-list-detail-split',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmBadge, HlmButton, HlmInput],
  template: `
    <section
      [attr.style]="_styleText()"
      [class]="_rootClass()"
      [attr.aria-labelledby]="listTitle() ? _headingId : null"
    >
      <div [class]="_gridClass()">
        <aside [class]="_listPaneClass()" [attr.aria-labelledby]="listTitle() ? _headingId : null">
          @if (listTitle() || listActions().length || searchEnabled()) {
            <div
              [class]="_listHeaderClass()"
              [attr.data-header]="listHeader()"
              [attr.data-sticky]="stickyListHeader() ? 'true' : 'false'"
            >
              @if (listTitle() || listActions().length) {
                <div class="flex items-center justify-between gap-3">
                  @if (listTitle()) {
                    <h2 [id]="_headingId" class="min-w-0 truncate text-xl font-bold tracking-tight md:text-2xl">
                      {{ listTitle() }}
                    </h2>
                  }

                  @if (listActions().length) {
                    <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      @for (action of listActions(); track action.label) {
                        @if (action.href) {
                          <a
                            hlmBtn
                            size="sm"
                            [variant]="action.variant ?? 'outline'"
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
                            [variant]="action.variant ?? 'outline'"
                            class="focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            @if (action.icon) {
                              <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                            }
                            {{ action.label }}
                          </button>
                        }
                      }
                    </div>
                  }
                </div>
              }

              @if (searchEnabled()) {
                <div class="relative">
                  <label [attr.for]="_searchId" class="sr-only">{{ searchPlaceholder() }}</label>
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
                    role="searchbox"
                    class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-controls]="_listId"
                    [attr.aria-label]="searchPlaceholder()"
                    [placeholder]="searchPlaceholder()"
                    [value]="_query()"
                    (input)="_onSearch($event)"
                  />
                </div>
              }
            </div>
          }

          @if (items().length === 0 || _filteredItems().length === 0) {
            <div
              role="status"
              class="flex min-h-64 flex-1 items-center justify-center rounded-lg border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground"
            >
              {{ emptyListMessage() }}
            </div>
          } @else {
            <ul
              [id]="_listId"
              role="listbox"
              [attr.aria-label]="listTitle() || 'Items'"
              class="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-card text-card-foreground"
            >
              @for (item of _filteredItems(); track item.id) {
                <li role="presentation" class="border-b border-border last:border-b-0">
                  <div
                    role="option"
                    tabindex="0"
                    [attr.data-state]="_isSelected(item.id) ? 'selected' : 'idle'"
                    [attr.data-selected-state]="selectedState()"
                    [attr.aria-selected]="_isSelected(item.id)"
                    [attr.aria-current]="_isSelected(item.id) ? 'true' : null"
                    class="group relative flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring data-[selected-state=bar]:data-[state=selected]:bg-transparent data-[selected-state=bar]:before:absolute data-[selected-state=bar]:before:bottom-2 data-[selected-state=bar]:before:left-0 data-[selected-state=bar]:before:top-2 data-[selected-state=bar]:before:w-1 data-[selected-state=bar]:before:rounded-r-full data-[selected-state=bar]:before:bg-primary data-[selected-state=bar]:before:opacity-0 data-[selected-state=bar]:data-[state=selected]:before:opacity-100 data-[selected-state=fill]:data-[state=selected]:bg-accent data-[selected-state=ring]:data-[state=selected]:ring-1 data-[selected-state=ring]:data-[state=selected]:ring-ring"
                    (click)="_selectItem(item.id)"
                    (keydown.enter)="_selectItem(item.id)"
                    (keydown.space)="$event.preventDefault(); _selectItem(item.id)"
                  >
                    @if (enableSelection()) {
                      <input
                        type="checkbox"
                        class="mt-1 h-4 w-4 shrink-0 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        [attr.aria-label]="'Select ' + item.title"
                        [checked]="_isSelected(item.id)"
                        (click)="$event.stopPropagation()"
                        (change)="_selectItem(item.id)"
                      />
                    }

                    @if (item.icon) {
                      <span
                        class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground [&>svg]:h-4 [&>svg]:w-4"
                        [innerHTML]="_safeSvg(item.icon)"
                      ></span>
                    }

                    <span class="min-w-0 flex-1 space-y-1">
                      <span class="flex min-w-0 items-center justify-between gap-2">
                        <span class="truncate text-sm font-medium text-foreground">{{ item.title }}</span>
                        @if (item.timestamp) {
                          <span class="shrink-0 text-xs text-muted-foreground">{{ item.timestamp }}</span>
                        }
                      </span>

                      @if (item.subtitle || item.description) {
                        <span class="line-clamp-2 block text-sm text-muted-foreground">
                          {{ item.subtitle || item.description }}
                        </span>
                      }

                      @if (item.badge || _metadataText(item)) {
                        <span class="flex flex-wrap items-center gap-2 pt-1">
                          @if (item.badge; as badge) {
                            <span hlmBadge [variant]="badge.variant ?? 'secondary'">{{ badge.label }}</span>
                          }
                          @if (_metadataText(item)) {
                            <span class="text-xs text-muted-foreground">{{ _metadataText(item) }}</span>
                          }
                        </span>
                      }
                    </span>
                  </div>
                </li>
              }
            </ul>
          }
        </aside>

        <section
          #detailPanel
          [class]="_detailPaneClass()"
          role="region"
          tabindex="-1"
          [attr.aria-label]="_detailLabel()"
        >
          <button
            hlmBtn
            type="button"
            variant="ghost"
            size="sm"
            [class]="_backButtonClass()"
            (click)="_backToList()"
          >
            <svg
              class="mr-2 h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
            Back to List
          </button>

          @if (_selectedItem()) {
            <div class="min-h-0 flex-1 overflow-y-auto" [innerHTML]="_detailHtml()"></div>
          } @else {
            <div
              role="status"
              class="flex min-h-64 flex-1 items-center justify-center rounded-lg border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground"
            >
              {{ emptyDetailMessage() }}
            </div>
          }
        </section>
      </div>
    </section>
  `,
})
export class ListDetailSplit {
  readonly items = input<ListDetailSplitItem[]>(DEFAULT_ITEMS);
  readonly selectedItemId = input<string | undefined>(undefined);
  readonly onItemSelect = input<ListDetailSplitSelectHandler | null>(null);
  readonly renderDetail = input<ListDetailSplitDetailRenderer | null>(null);
  readonly listTitle = input('');
  readonly listActions = input<ListDetailSplitAction[]>([]);
  readonly searchPlaceholder = input('Search...');
  readonly searchEnabled = input(true);
  readonly onSearch = input<ListDetailSplitSearchHandler | null>(null);
  readonly splitRatio = input<ListDetailSplitRatio>('1:2');
  readonly listWidth = input<ListDetailSplitWidth | undefined>(undefined);
  readonly mobileBreakpoint = input<ListDetailSplitBreakpoint>('md');
  readonly emptyListMessage = input('No items to display');
  readonly emptyDetailMessage = input('Select an item to view details');
  readonly className = input('');
  readonly style = input<string | Record<string, string | number> | null>(null);
  readonly height = input<number | null>(null);
  readonly listClassName = input('');
  readonly detailClassName = input('');
  readonly surface = input<ListDetailSplitSurface>('flat');
  readonly selectedState = input<ListDetailSplitSelectedState>('bar');
  readonly listHeader = input<ListDetailSplitHeader>('plain');
  readonly stickyListHeader = input(true);
  readonly containerized = input(true);
  readonly enableSelection = input(false);

  private readonly _instanceId = ++nextListDetailSplitId;
  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _detailPanel = viewChild<ElementRef<HTMLElement>>('detailPanel');

  protected readonly _headingId = `list-detail-split-heading-${this._instanceId}`;
  protected readonly _searchId = `list-detail-split-search-${this._instanceId}`;
  protected readonly _listId = `list-detail-split-list-${this._instanceId}`;
  protected readonly _query = signal('');
  protected readonly _selectedId = signal<string | undefined>(undefined);
  protected readonly _showDetailOnMobile = signal(false);

  protected readonly _currentSelectedId = computed(() => {
    const items = this.items();
    const explicit = this.selectedItemId();
    if (explicit && items.some((item) => item.id === explicit)) return explicit;

    const internal = this._selectedId();
    if (internal && items.some((item) => item.id === internal)) return internal;

    return items[0]?.id;
  });

  protected readonly _selectedItem = computed(() => {
    const selectedId = this._currentSelectedId();
    return this.items().find((item) => item.id === selectedId) ?? null;
  });

  protected readonly _filteredItems = computed(() => {
    if (!this.searchEnabled()) return this.items();

    const query = this._query().trim().toLowerCase();
    if (!query) return this.items();

    return this.items().filter((item) => this._searchText(item).includes(query));
  });

  protected readonly _detailHtml = computed(() => {
    const item = this._selectedItem();
    if (!item) return '';

    const renderer = this.renderDetail();
    const raw = renderer ? renderer(item) : item.detailHtml || this._defaultDetailHtml(item);
    return this._sanitizer.bypassSecurityTrustHtml(raw);
  });

  protected readonly _styleText = computed(() => {
    const height = this.height();
    const style = this.style();
    const parts: string[] = [];

    if (height !== null && height !== undefined && !Number.isNaN(Number(height))) {
      parts.push(`height: ${Number(height)}px`);
    }

    if (typeof style === 'string') {
      if (style.trim()) parts.push(style.trim().replace(/;$/, ''));
    } else if (style) {
      for (const [key, value] of Object.entries(style)) {
        parts.push(`${this._toKebabCase(key)}: ${String(value)}`);
      }
    }

    return parts.length ? `${parts.join('; ')};` : null;
  });

  protected readonly _rootClass = computed(() =>
    [
      'w-full text-foreground',
      this.height() || this.style() ? 'h-full' : '',
      this.containerized() ? 'container mx-auto px-4 py-8' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _gridClass = computed(() =>
    [
      'grid min-h-0 grid-cols-1 gap-6',
      this.height() || this.style() ? 'h-full' : '',
      this._breakpointClass('grid'),
      this._columnClass(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _listPaneClass = computed(() =>
    [
      'min-h-0 flex-col gap-4 overflow-hidden',
      this._paneSurfaceClass(),
      this._showDetailOnMobile() ? `hidden ${this._breakpointClass('flex')}` : 'flex',
      this.listClassName(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _detailPaneClass = computed(() =>
    [
      'min-h-0 flex-col overflow-hidden outline-none',
      this._paneSurfaceClass(),
      this._showDetailOnMobile() ? 'flex' : `hidden ${this._breakpointClass('flex')}`,
      this.detailClassName(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _listHeaderClass = computed(() =>
    [
      'space-y-4',
      this.stickyListHeader() ? 'sticky top-0 z-10' : '',
      this.listHeader() === 'blur' ? 'rounded-lg border border-border bg-background/80 p-3 backdrop-blur' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected _backButtonClass(): string {
    return ['mb-4 w-fit focus-visible:ring-2 focus-visible:ring-ring', this._breakpointClass('hidden')].join(' ');
  }

  protected _isSelected(itemId: string): boolean {
    return this._currentSelectedId() === itemId;
  }

  protected _selectItem(itemId: string): void {
    const item = this.items().find((candidate) => candidate.id === itemId);
    if (!item) return;

    if (!this.selectedItemId()) {
      this._selectedId.set(itemId);
    }
    this.onItemSelect()?.(itemId, item);
    this._showDetailOnMobile.set(true);
    queueMicrotask(() => this._detailPanel()?.nativeElement.focus());
  }

  protected _backToList(): void {
    this._showDetailOnMobile.set(false);
  }

  protected _onSearch(event: Event): void {
    const query = (event.target as HTMLInputElement).value;
    this._query.set(query);
    this.onSearch()?.(query);
  }

  protected _safeSvg(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _metadataText(item: ListDetailSplitItem): string {
    const metadata = item.metadata;
    if (!metadata) return '';
    if (typeof metadata === 'string') return metadata;
    return metadata.map((entry) => `${entry.label ? `${entry.label}: ` : ''}${entry.value}`).join(' · ');
  }

  protected _detailLabel(): string {
    const item = this._selectedItem();
    return item ? `Details for ${item.title}` : 'Details';
  }

  private _paneSurfaceClass(): string {
    switch (this.surface()) {
      case 'surface':
        return 'rounded-xl border border-border bg-card p-4 shadow-lg';
      case 'glass':
        return 'surface-glass rounded-xl border border-border p-4';
      case 'flat':
      default:
        return '';
    }
  }

  private _breakpointClass(kind: 'grid' | 'flex' | 'hidden'): string {
    const breakpoint = this.mobileBreakpoint();
    if (breakpoint === 'sm' && kind === 'grid') return 'sm:grid';
    if (breakpoint === 'sm' && kind === 'flex') return 'sm:flex';
    if (breakpoint === 'sm' && kind === 'hidden') return 'sm:hidden';
    if (breakpoint === 'lg' && kind === 'grid') return 'lg:grid';
    if (breakpoint === 'lg' && kind === 'flex') return 'lg:flex';
    if (breakpoint === 'lg' && kind === 'hidden') return 'lg:hidden';
    if (kind === 'grid') return 'md:grid';
    if (kind === 'flex') return 'md:flex';
    return 'md:hidden';
  }

  private _columnClass(): string {
    const breakpoint = this.mobileBreakpoint();
    const width = this.listWidth();
    if (width) {
      if (breakpoint === 'sm' && width === 'sm') return 'sm:grid-cols-[18rem_minmax(0,1fr)]';
      if (breakpoint === 'sm' && width === 'md') return 'sm:grid-cols-[22rem_minmax(0,1fr)]';
      if (breakpoint === 'sm' && width === 'lg') return 'sm:grid-cols-[28rem_minmax(0,1fr)]';
      if (breakpoint === 'lg' && width === 'sm') return 'lg:grid-cols-[18rem_minmax(0,1fr)]';
      if (breakpoint === 'lg' && width === 'md') return 'lg:grid-cols-[22rem_minmax(0,1fr)]';
      if (breakpoint === 'lg' && width === 'lg') return 'lg:grid-cols-[28rem_minmax(0,1fr)]';
      if (width === 'sm') return 'md:grid-cols-[18rem_minmax(0,1fr)]';
      if (width === 'lg') return 'md:grid-cols-[28rem_minmax(0,1fr)]';
      return 'md:grid-cols-[22rem_minmax(0,1fr)]';
    }

    const ratio = this.splitRatio();
    if (breakpoint === 'sm' && ratio === '1:2') return 'sm:grid-cols-[1fr_2fr]';
    if (breakpoint === 'sm' && ratio === '1:3') return 'sm:grid-cols-[1fr_3fr]';
    if (breakpoint === 'sm' && ratio === '2:3') return 'sm:grid-cols-[2fr_3fr]';
    if (breakpoint === 'lg' && ratio === '1:2') return 'lg:grid-cols-[1fr_2fr]';
    if (breakpoint === 'lg' && ratio === '1:3') return 'lg:grid-cols-[1fr_3fr]';
    if (breakpoint === 'lg' && ratio === '2:3') return 'lg:grid-cols-[2fr_3fr]';
    if (ratio === '1:3') return 'md:grid-cols-[1fr_3fr]';
    if (ratio === '2:3') return 'md:grid-cols-[2fr_3fr]';
    return 'md:grid-cols-[1fr_2fr]';
  }

  private _searchText(item: ListDetailSplitItem): string {
    return [
      item.title,
      item.subtitle,
      item.description,
      item.timestamp,
      item.badge?.label,
      this._metadataText(item),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  private _defaultDetailHtml(item: ListDetailSplitItem): string {
    const title = this._escapeHtml(item.title);
    const subtitle = this._escapeHtml(item.subtitle ?? '');
    const description = this._escapeHtml(item.description ?? 'Select an item to render custom detail content.');
    const timestamp = this._escapeHtml(item.timestamp ?? '');
    const subtitleHtml = subtitle ? `<p class="text-sm text-muted-foreground">${subtitle}</p>` : '';
    const timestampHtml = timestamp ? `<p class="text-xs text-muted-foreground">${timestamp} · #${this._escapeHtml(item.id)}</p>` : '';

    return `
      <div class="space-y-4 p-6">
        <div>
          <h2 class="text-xl font-semibold tracking-tight">${title}</h2>
          ${subtitleHtml}
        </div>
        <div class="rounded-md border border-border bg-card p-3 text-sm">
          <div class="mb-1 font-semibold">Detail</div>
          <p class="text-muted-foreground">${description}</p>
        </div>
        ${timestampHtml}
      </div>
    `;
  }

  private _escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private _toKebabCase(value: string): string {
    return value.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }
}
