import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import {
  HlmTable,
  HlmTableContainer,
  HlmTBody,
  HlmTd,
  HlmTh,
  HlmTHead,
  HlmTr,
} from '@spartan-ng/helm/table';
import type { OobAction } from '@/lib/oob';

export type DataTableRow = Record<string, unknown>;

export interface DataTableColumn {
  key: string;
  header: string;
  align?: 'start' | 'end' | 'center';
  width?: string;
  minWidth?: string;
  sortable?: boolean;
  hideable?: boolean;
  html?: boolean;
  cell?: (row: DataTableRow, column: DataTableColumn) => unknown;
}

export type DataTableDensity = 'compact' | 'default' | 'comfortable';
export type DataTableRowStyle = 'default' | 'zebra';
export type DataTableSurface = 'flat' | 'surface' | 'glass';
export type DataTableSortDirection = 'asc' | 'desc' | null;
export type DataTableBorderStyle = 'solid' | 'dashed' | 'dotted' | 'double' | 'none';

export interface DataTableColumnFilter {
  columnId: string;
  label?: string;
  placeholder?: string;
}

export interface DataTableRowAction extends OobAction {
  onClick: (row: DataTableRow) => void;
  separator?: boolean;
}

export interface DataTableToolbarAction extends OobAction {
  onClick?: () => void;
  disabled?: boolean;
  external?: boolean;
  ariaLabel?: string;
}

interface IndexedRow {
  id: string;
  index: number;
  row: DataTableRow;
}

/**
 * DataTable — responsive, client-side records table.
 * Features: sortable headers (including per-column opt-out), global and per-column filtering, column visibility, row selection, row and toolbar actions, pagination with page-size choices, bordered table controls, density, zebra rows, themed surfaces, custom/HTML cells, and empty states.
 * Accessibility: semantic Spartan table primitives, labelled search/filter controls, aria-sort on sortable headers, labelled checkboxes, menu aria-expanded states, Escape-to-close menus, pagination labels, row-click output support without interfering with controls, and focus-visible rings.
 * Responsive: the table is wrapped in hlmTableContainer for horizontal scrolling on narrow viewports.
 */
@Component({
  selector: 'oob-data-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    HlmButton,
    HlmInput,
    HlmTable,
    HlmTableContainer,
    HlmTBody,
    HlmTd,
    HlmTh,
    HlmTHead,
    HlmTr,
  ],
  styles: [
    `
      :host .oob-dt {
        --oob-dt-border-style: solid;
        --oob-dt-border-width: 1px;
        --oob-dt-border-color: hsl(var(--border));
        --oob-dt-cell-pad-x: 0.75rem;
        --oob-dt-cell-pad-y: 0.625rem;
      }

      :host .oob-dt[data-outer='true'] {
        border: var(--oob-dt-border-width) var(--oob-dt-border-style) var(--oob-dt-border-color);
      }

      :host .oob-dt[data-horizontal='true'] thead tr,
      :host .oob-dt[data-horizontal='true'] tbody tr {
        border-bottom: var(--oob-dt-border-width) var(--oob-dt-border-style) var(--oob-dt-border-color);
      }

      :host .oob-dt[data-horizontal='true'] tbody tr:last-child,
      :host .oob-dt[data-horizontal='false'] thead tr,
      :host .oob-dt[data-horizontal='false'] tbody tr {
        border-bottom-width: 0;
      }

      :host .oob-dt[data-vertical='true'] th:not(:last-child),
      :host .oob-dt[data-vertical='true'] td:not(:last-child) {
        border-right: var(--oob-dt-border-width) var(--oob-dt-border-style) var(--oob-dt-border-color);
      }

      :host .oob-dt[data-padded='true'] th,
      :host .oob-dt[data-padded='true'] td {
        padding: var(--oob-dt-cell-pad-y) var(--oob-dt-cell-pad-x);
      }
    `,
  ],
  template: `
    <div
      class="w-full space-y-4 text-foreground data-[surface=surface]:rounded-xl data-[surface=surface]:border data-[surface=surface]:border-border data-[surface=surface]:bg-card data-[surface=surface]:p-4 data-[surface=glass]:surface-glass data-[surface=glass]:rounded-xl data-[surface=glass]:p-4"
      [attr.data-density]="density()"
      [attr.data-rowstyle]="rowStyle()"
      [attr.data-surface]="surface()"
    >
      @if (title() || caption()) {
        <div class="space-y-1">
          @if (title()) {
            <h3 class="text-base font-semibold text-foreground">{{ title() }}</h3>
          }
          @if (caption()) {
            <p class="text-sm text-muted-foreground">{{ caption() }}</p>
          }
        </div>
      }

      @if (enableFiltering() || enableColumnVisibility() || _hasToolbarActions()) {
        <div
          class="flex flex-col gap-3 data-[density=comfortable]:rounded-lg data-[density=comfortable]:bg-muted/40 data-[density=comfortable]:p-3 sm:flex-row sm:items-center sm:justify-between"
          [attr.data-density]="density()"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            @if (enableFiltering()) {
              <div class="relative w-full max-w-sm">
                <label class="sr-only">Search table</label>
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
                  class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
                  type="search"
                  [attr.aria-label]="searchPlaceholder()"
                  [placeholder]="searchPlaceholder()"
                  [value]="_query()"
                  (input)="onSearch($event)"
                />
              </div>
            }
            @if (enableFiltering()) {
              @for (filter of columnFilters(); track filter.columnId) {
                <div class="relative w-full max-w-sm">
                  <label class="sr-only" [attr.for]="'dt-filter-' + filter.columnId">{{ filter.label || filter.placeholder || ('Filter ' + filter.columnId) }}</label>
                  <input
                    hlmInput
                    [id]="'dt-filter-' + filter.columnId"
                    class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                    type="search"
                    [attr.aria-label]="filter.label || filter.placeholder || ('Filter ' + filter.columnId)"
                    [placeholder]="filter.placeholder || ('Filter ' + filter.columnId + '...')"
                    [value]="columnFilterValue(filter.columnId)"
                    (input)="onColumnFilter(filter.columnId, $event)"
                  />
                </div>
              }
            }
          </div>

          @if (enableColumnVisibility() || _hasToolbarActions()) {
            <div class="relative flex flex-wrap justify-end gap-2">
              @for (action of toolbarActions(); track action.label) {
                @if (action.href) {
                  <a
                    hlmBtn
                    [variant]="action.variant ?? 'default'"
                    [attr.href]="action.href"
                    [attr.target]="action.external ? '_blank' : null"
                    [attr.rel]="action.external ? 'noreferrer' : null"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="action.ariaLabel || action.label"
                  >
                    @if (action.icon) {
                      <span class="mr-2 h-4 w-4 shrink-0" aria-hidden="true" [innerHTML]="trustedIcon(action.icon)"></span>
                    }
                    {{ action.label }}
                  </a>
                } @else {
                  <button
                    hlmBtn
                    type="button"
                    [variant]="action.variant ?? 'default'"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [disabled]="action.disabled"
                    [attr.aria-label]="action.ariaLabel || action.label"
                    (click)="runToolbarAction(action, $event)"
                  >
                    @if (action.icon) {
                      <span class="mr-2 h-4 w-4 shrink-0" aria-hidden="true" [innerHTML]="trustedIcon(action.icon)"></span>
                    }
                    {{ action.label }}
                  </button>
                }
              }

              @if (enableColumnVisibility()) {
                <button
                  hlmBtn
                  type="button"
                  variant="outline"
                  class="focus-visible:ring-2 focus-visible:ring-ring"
                  aria-haspopup="menu"
                  [attr.aria-expanded]="_columnMenuOpen()"
                  (click)="toggleColumnMenu()"
                >
                  Columns
                  <svg
                    class="ml-2 h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
                @if (_columnMenuOpen()) {
                  <div
                    class="absolute right-0 top-full z-20 mt-2 w-56 rounded-md border border-border bg-card p-2 text-card-foreground shadow-lg"
                    role="menu"
                  >
                    @for (col of columns(); track col.key) {
                      <label
                        class="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm hover:bg-accent"
                        role="menuitemcheckbox"
                        [attr.aria-checked]="!isColumnHidden(col.key)"
                      >
                        <input
                          type="checkbox"
                          class="h-4 w-4 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          [checked]="!isColumnHidden(col.key)"
                          [disabled]="!canToggleColumn(col.key)"
                          (change)="toggleColumn(col.key)"
                        />
                        <span class="capitalize">{{ col.header }}</span>
                      </label>
                    }
                  </div>
                }
              }
            </div>
          }
        </div>
      }

      @if (enableRowSelection() && _selectedCount() > 0) {
        <div class="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground" role="status">
          <span class="inline-flex items-center gap-2">
            <svg
              class="h-4 w-4 text-foreground"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
            {{ _selectedCount() }} selected
          </span>
          <button
            hlmBtn
            type="button"
            variant="ghost"
            size="sm"
            class="focus-visible:ring-2 focus-visible:ring-ring"
            (click)="clearSelection()"
          >
            Clear
          </button>
        </div>
      }

      <div
        class="oob-dt rounded-xl bg-card text-card-foreground data-[surface=flat]:bg-card data-[surface=surface]:bg-background/80 data-[surface=glass]:bg-background/80"
        [attr.data-surface]="surface()"
        [attr.data-outer]="showOuterBorder()"
        [attr.data-horizontal]="showHorizontalBorders()"
        [attr.data-vertical]="showVerticalBorders()"
        [attr.data-padded]="cellPaddingX() || cellPaddingY() ? true : false"
        [style.--oob-dt-border-style]="borderStyle() ?? null"
        [style.--oob-dt-border-width]="borderWidth() ?? null"
        [style.--oob-dt-border-color]="borderColor() ?? null"
        [style.border-radius]="borderRadius() ?? null"
        [style.--oob-dt-cell-pad-x]="cellPaddingX() ?? null"
        [style.--oob-dt-cell-pad-y]="cellPaddingY() ?? null"
      >
        <div hlmTableContainer class="overflow-x-auto">
          <table hlmTable>
            <thead hlmTHead>
              <tr hlmTr>
                @if (enableRowSelection()) {
                  <th hlmTh class="w-12" scope="col">
                    <input
                      type="checkbox"
                      class="h-4 w-4 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label="Select all rows on this page"
                      [checked]="_allPageSelected()"
                      [indeterminate]="_somePageSelected()"
                      [disabled]="_selectablePageRowIds().length === 0"
                      (change)="toggleAllPageRows($event)"
                    />
                  </th>
                }
                @for (col of _visibleColumns(); track col.key) {
                  <th
                    hlmTh
                    scope="col"
                    [attr.aria-sort]="enableSorting() && columnSortable(col) ? sortAria(col.key) : null"
                    [attr.data-align]="col.align ?? 'start'"
                    [attr.data-density]="density()"
                    [style.min-width]="columnMinWidth(col)"
                    [style.width]="col.width ?? null"
                    class="data-[align=center]:text-center data-[align=end]:text-end data-[density=compact]:py-2 data-[density=comfortable]:py-4"
                  >
                    @if (enableSorting() && columnSortable(col)) {
                      <button
                        type="button"
                        class="inline-flex items-center gap-2 rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring data-[align=end]:ml-auto"
                        [attr.data-align]="col.align ?? 'start'"
                        (click)="toggleSort(col.key)"
                      >
                        <span>{{ col.header }}</span>
                        @switch (sortIconState(col.key)) {
                          @case ('asc') {
                            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m18 15-6-6-6 6" />
                            </svg>
                          }
                          @case ('desc') {
                            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          }
                          @default {
                            <svg class="h-4 w-4 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="m7 15 5 5 5-5" />
                              <path d="m7 9 5-5 5 5" />
                            </svg>
                          }
                        }
                      </button>
                    } @else {
                      {{ col.header }}
                    }
                  </th>
                }
                @if (_hasRowActions()) {
                  <th hlmTh class="w-12 text-end" scope="col">
                    <span class="sr-only">Actions</span>
                  </th>
                }
              </tr>
            </thead>
            <tbody hlmTBody>
              @for (item of _pageRows(); track item.id) {
                <tr
                  hlmTr
                  [attr.data-rowstyle]="rowStyle()"
                  class="data-[rowstyle=zebra]:even:bg-muted/40"
                  (click)="handleRowClick(item.row)"
                >
                  @if (enableRowSelection()) {
                    <td hlmTd class="w-12" [attr.data-density]="density()">
                      <input
                        type="checkbox"
                        class="h-4 w-4 rounded border-input bg-background text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        [attr.aria-label]="'Select row ' + (item.index + 1)"
                        [checked]="_selected().has(item.id)"
                        (click)="$event.stopPropagation()"
                        (change)="toggleRow(item.id, $event)"
                      />
                    </td>
                  }
                  @for (col of _visibleColumns(); track col.key) {
                    <td
                      hlmTd
                      [attr.data-align]="col.align ?? 'start'"
                      [attr.data-density]="density()"
                      [style.min-width]="columnMinWidth(col)"
                      [style.width]="col.width ?? null"
                      class="data-[align=center]:text-center data-[align=end]:text-end data-[density=compact]:py-2 data-[density=comfortable]:py-4"
                    >
                      @if (col.html) {
                        <span [innerHTML]="trustedCellHtml(item.row, col)"></span>
                      } @else {
                        {{ columnCellValue(item.row, col) }}
                      }
                    </td>
                  }
                  @if (_hasRowActions()) {
                    <td hlmTd class="relative text-end" [attr.data-density]="density()">
                      <button
                        hlmBtn
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="h-8 w-8 p-0 focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label="Open row actions"
                        aria-haspopup="menu"
                        [attr.aria-expanded]="_openMenu() === item.id"
                        (click)="toggleRowMenu(item.id, $event)"
                      >
                        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="1" />
                          <circle cx="12" cy="5" r="1" />
                          <circle cx="12" cy="19" r="1" />
                        </svg>
                      </button>
                      @if (_openMenu() === item.id) {
                        <div
                          class="absolute right-2 top-10 z-20 min-w-40 rounded-md border border-border bg-card p-1 text-start text-card-foreground shadow-lg"
                          role="menu"
                        >
                          @for (action of rowActions(); track action.label; let first = $first) {
                            @if (action.separator && !first) {
                              <div class="my-1 border-t border-border" role="separator"></div>
                            }
                            <button
                              type="button"
                              class="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                              [class.text-destructive]="action.variant === 'destructive'"
                              role="menuitem"
                              (click)="runAction(action, item.row, $event)"
                            >
                              @if (action.icon) {
                                <span class="h-4 w-4 shrink-0" aria-hidden="true" [innerHTML]="trustedIcon(action.icon)"></span>
                              }
                              <span>{{ action.label }}</span>
                            </button>
                          }
                        </div>
                      }
                    </td>
                  }
                </tr>
              } @empty {
                <tr hlmTr>
                  <td
                    hlmTd
                    role="status"
                    [attr.colspan]="_visibleColumnSpan()"
                    class="h-24 text-center text-muted-foreground"
                  >
                    {{ emptyMessage() }}
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>

      @if (enablePagination()) {
        <div class="flex flex-col gap-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <label class="flex items-center gap-2 font-medium text-foreground">
            Rows per page
            <select
              class="h-9 rounded-md border border-input bg-background px-2 text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Rows per page"
              [value]="_effectivePageSize()"
              (change)="onPageSizeChange($event)"
            >
              @for (size of _pageSizeChoices(); track size) {
                <option [value]="size">{{ size }}</option>
              }
            </select>
          </label>
          <div class="flex items-center justify-between gap-4 sm:justify-end">
            <span class="text-sm text-muted-foreground">
              Page {{ _safePage() + 1 }} of {{ _totalPages() }} · {{ _filteredRows().length }} records
            </span>
            <div class="flex items-center gap-2">
              <button
                hlmBtn
                type="button"
                variant="outline"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Go to previous page"
                [disabled]="_safePage() === 0"
                (click)="prev()"
              >
                Previous
              </button>
              <button
                hlmBtn
                type="button"
                variant="outline"
                size="sm"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Go to next page"
                [disabled]="_safePage() >= _totalPages() - 1"
                (click)="next()"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      }
    </div>
  `,
})
export class DataTable {
  readonly title = input('');
  readonly caption = input('');
  readonly columns = input<DataTableColumn[]>([
    { key: 'name', header: 'Name' },
    { key: 'email', header: 'Email' },
    { key: 'role', header: 'Role' },
    { key: 'status', header: 'Status' },
  ]);
  readonly rows = input<DataTableRow[]>([
    { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin', status: 'active' },
    { id: 'u2', name: 'Alan Turing', email: 'alan@example.com', role: 'admin', status: 'active' },
    { id: 'u3', name: 'Grace Hopper', email: 'grace@example.com', role: 'editor', status: 'active' },
    { id: 'u4', name: 'Linus Torvalds', email: 'linus@example.com', role: 'editor', status: 'invited' },
    { id: 'u5', name: 'Margaret Hamilton', email: 'margaret@example.com', role: 'viewer', status: 'active' },
    { id: 'u6', name: 'Tim Berners-Lee', email: 'tim@example.com', role: 'viewer', status: 'suspended' },
    { id: 'u7', name: 'Donald Knuth', email: 'donald@example.com', role: 'editor', status: 'active' },
    { id: 'u8', name: 'Edsger Dijkstra', email: 'edsger@example.com', role: 'viewer', status: 'active' },
    { id: 'u9', name: 'Hedy Lamarr', email: 'hedy@example.com', role: 'editor', status: 'active' },
    { id: 'u10', name: 'Brian Kernighan', email: 'brian@example.com', role: 'admin', status: 'invited' },
  ]);
  readonly enableSorting = input(true);
  readonly enableFiltering = input(true);
  readonly enableColumnVisibility = input(true);
  readonly enableRowSelection = input(false);
  readonly enablePagination = input(true);
  /** @deprecated Use defaultPageSize to mirror the React OOB API. */
  readonly pageSize = input(10);
  readonly defaultPageSize = input<number | null>(null);
  readonly pageSizeOptions = input<number[]>([5, 10, 20]);
  readonly searchColumn = input<string | null>(null);
  readonly searchPlaceholder = input('Search table...');
  readonly columnFilters = input<DataTableColumnFilter[]>([]);
  readonly rowActions = input<DataTableRowAction[]>([]);
  readonly toolbarActions = input<DataTableToolbarAction[]>([]);
  readonly minColumnWidth = input('120px');
  readonly density = input<DataTableDensity>('default');
  readonly rowStyle = input<DataTableRowStyle>('default');
  readonly surface = input<DataTableSurface>('flat');
  readonly borderStyle = input<DataTableBorderStyle | undefined>(undefined);
  readonly borderWidth = input<string | undefined>(undefined);
  readonly borderColor = input<string | undefined>(undefined);
  readonly borderRadius = input<string | undefined>(undefined);
  readonly showVerticalBorders = input(false);
  readonly showHorizontalBorders = input(true);
  readonly showOuterBorder = input(true);
  readonly cellPaddingX = input<string | undefined>(undefined);
  readonly cellPaddingY = input<string | undefined>(undefined);
  readonly emptyMessage = input('No results found.');
  readonly rowClick = output<DataTableRow>();

  protected readonly _query = signal('');
  protected readonly _columnFilterValues = signal<Record<string, string>>({});
  protected readonly _sortKey = signal<string | null>(null);
  protected readonly _sortDir = signal<DataTableSortDirection>(null);
  protected readonly _page = signal(0);
  protected readonly _pageSize = signal<number | null>(null);
  protected readonly _selected = signal<Set<string>>(new Set());
  protected readonly _hiddenCols = signal<Set<string>>(new Set());
  protected readonly _columnMenuOpen = signal(false);
  protected readonly _openMenu = signal<string | null>(null);

  private readonly _sanitizer = inject(DomSanitizer);

  protected readonly _indexedRows = computed<IndexedRow[]>(() =>
    this.rows().map((row, index) => ({
      id: String(row['id'] ?? index),
      index,
      row,
    })),
  );

  protected readonly _visibleColumns = computed(() => {
    if (!this.enableColumnVisibility()) return this.columns();

    const hidden = this._hiddenCols();
    return this.columns().filter((col) => !hidden.has(col.key));
  });

  protected readonly _filteredRows = computed(() => {
    if (!this.enableFiltering()) return this._indexedRows();

    const query = this._query().trim().toLowerCase();
    const cols = this.columns();
    const searchColumn = this.searchColumn();
    const columnFilters = this._columnFilterValues();

    return this._indexedRows().filter((item) => {
      if (query) {
        const queryMatches = searchColumn
          ? this.cellValue(item.row, searchColumn).toLowerCase().includes(query)
          : cols.some((col) => this.columnCellValue(item.row, col).toLowerCase().includes(query));
        if (!queryMatches) return false;
      }

      return Object.entries(columnFilters).every(([columnId, value]) => {
        const filterValue = value.trim().toLowerCase();
        if (!filterValue) return true;
        return this.cellValue(item.row, columnId).toLowerCase().includes(filterValue);
      });
    });
  });

  protected readonly _sortedRows = computed(() => {
    const key = this._sortKey();
    const direction = this._sortDir();
    const rows = this._filteredRows();
    if (!this.enableSorting() || !key || !direction || !this.columnSortable(this.columnByKey(key))) return rows;

    return [...rows].sort((a, b) => this.compareValues(a.row[key], b.row[key], direction));
  });

  protected readonly _effectivePageSize = computed(() =>
    Math.max(1, this._pageSize() ?? (Number(this.defaultPageSize() ?? this.pageSize()) || 1)),
  );
  protected readonly _totalPages = computed(() => Math.max(1, Math.ceil(this._sortedRows().length / this._effectivePageSize())));
  protected readonly _safePage = computed(() => Math.min(this._page(), this._totalPages() - 1));
  protected readonly _pageRows = computed(() => {
    if (!this.enablePagination()) return this._sortedRows();

    const start = this._safePage() * this._effectivePageSize();
    return this._sortedRows().slice(start, start + this._effectivePageSize());
  });

  protected readonly _pageSizeChoices = computed(() => {
    const choices = new Set(this.pageSizeOptions().map((size) => Math.max(1, Number(size) || 1)));
    choices.add(this._effectivePageSize());
    return Array.from(choices).sort((a, b) => a - b);
  });

  protected readonly _hasRowActions = computed(() => this.rowActions().length > 0);
  protected readonly _hasToolbarActions = computed(() => this.toolbarActions().length > 0);
  protected readonly _visibleColumnSpan = computed(() =>
    Math.max(this._visibleColumns().length + (this.enableRowSelection() ? 1 : 0) + (this._hasRowActions() ? 1 : 0), 1),
  );
  protected readonly _selectablePageRowIds = computed(() => this._pageRows().map((item) => item.id));
  protected readonly _selectedCount = computed(() => this._selected().size);
  protected readonly _allPageSelected = computed(() => {
    const ids = this._selectablePageRowIds();
    return ids.length > 0 && ids.every((id) => this._selected().has(id));
  });
  protected readonly _somePageSelected = computed(() => {
    const ids = this._selectablePageRowIds();
    return ids.some((id) => this._selected().has(id)) && !this._allPageSelected();
  });

  @HostListener('document:keydown.escape')
  closeMenus(): void {
    this._columnMenuOpen.set(false);
    this._openMenu.set(null);
  }

  onSearch(event: Event): void {
    this._query.set((event.target as HTMLInputElement).value);
    this._page.set(0);
  }

  onColumnFilter(columnId: string, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this._columnFilterValues.update((current) => ({ ...current, [columnId]: value }));
    this._page.set(0);
  }

  columnFilterValue(columnId: string): string {
    return this._columnFilterValues()[columnId] ?? '';
  }

  onPageSizeChange(event: Event): void {
    this._pageSize.set(Math.max(1, Number((event.target as HTMLSelectElement).value) || 1));
    this._page.set(0);
  }

  prev(): void {
    this._page.set(Math.max(0, this._safePage() - 1));
  }

  next(): void {
    this._page.set(Math.min(this._totalPages() - 1, this._safePage() + 1));
  }

  toggleSort(key: string): void {
    if (!this.enableSorting() || !this.columnSortable(this.columnByKey(key))) return;

    if (this._sortKey() !== key) {
      this._sortKey.set(key);
      this._sortDir.set('asc');
    } else if (this._sortDir() === 'asc') {
      this._sortDir.set('desc');
    } else {
      this._sortKey.set(null);
      this._sortDir.set(null);
    }
    this._page.set(0);
  }

  sortAria(key: string): 'ascending' | 'descending' | 'none' {
    if (this._sortKey() !== key) return 'none';
    return this._sortDir() === 'asc' ? 'ascending' : this._sortDir() === 'desc' ? 'descending' : 'none';
  }

  sortIconState(key: string): DataTableSortDirection {
    return this._sortKey() === key ? this._sortDir() : null;
  }

  toggleColumnMenu(): void {
    this._columnMenuOpen.update((open) => !open);
    this._openMenu.set(null);
  }

  isColumnHidden(key: string): boolean {
    return this._hiddenCols().has(key);
  }

  canToggleColumn(key: string): boolean {
    const column = this.columnByKey(key);
    if (column?.hideable === false) return false;
    return this.isColumnHidden(key) || this._visibleColumns().length > 1;
  }

  toggleColumn(key: string): void {
    if (!this.canToggleColumn(key)) return;

    this._hiddenCols.update((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  toggleAllPageRows(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const ids = this._selectablePageRowIds();
    this._selected.update((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
  }

  toggleRow(id: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this._selected.update((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  clearSelection(): void {
    this._selected.set(new Set());
  }

  toggleRowMenu(id: string, event: Event): void {
    event.stopPropagation();
    this._columnMenuOpen.set(false);
    this._openMenu.update((open) => (open === id ? null : id));
  }

  runAction(action: DataTableRowAction, row: DataTableRow, event: Event): void {
    event.stopPropagation();
    action.onClick(row);
    this._openMenu.set(null);
  }

  runToolbarAction(action: DataTableToolbarAction, event: Event): void {
    event.stopPropagation();
    if (action.disabled) return;
    action.onClick?.();
  }

  handleRowClick(row: DataTableRow): void {
    this.rowClick.emit(row);
  }

  trustedIcon(icon: string): SafeHtml {
    return this._sanitizer.bypassSecurityTrustHtml(icon);
  }

  trustedCellHtml(row: DataTableRow, column: DataTableColumn): SafeHtml {
    return this._sanitizer.bypassSecurityTrustHtml(this.columnCellValue(row, column));
  }

  cellValue(row: DataTableRow, key: string): string {
    const value = row[key];
    return value === undefined || value === null ? '' : String(value);
  }

  columnCellValue(row: DataTableRow, column: DataTableColumn): string {
    const value = column.cell ? column.cell(row, column) : row[column.key];
    return value === undefined || value === null ? '' : String(value);
  }

  columnSortable(column: DataTableColumn | undefined): boolean {
    return column?.sortable !== false;
  }

  columnMinWidth(column: DataTableColumn): string {
    return column.minWidth ?? this.minColumnWidth();
  }

  private columnByKey(key: string): DataTableColumn | undefined {
    return this.columns().find((column) => column.key === key);
  }

  private compareValues(a: unknown, b: unknown, direction: Exclude<DataTableSortDirection, null>): number {
    const aValue = a === undefined || a === null ? '' : String(a);
    const bValue = b === undefined || b === null ? '' : String(b);
    const result = aValue.localeCompare(bValue, undefined, { numeric: true, sensitivity: 'base' });
    return direction === 'asc' ? result : -result;
  }
}
