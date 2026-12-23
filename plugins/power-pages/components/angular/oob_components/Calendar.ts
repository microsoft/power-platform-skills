/**
 * Calendar — a dual-purpose composite that is BOTH an events calendar and a
 * date-picker, switched by the `display` input.
 *
 * EVENTS CALENDAR (`display="events"`, the default — preserves prior behavior):
 *   Month grid, agenda/list views, navigation, event chips, selected-day
 *   details, loading/empty states, and date guards. Variants: default,
 *   bordered, compact, card, glass. Views: month, agenda, list.
 *
 * DATE-PICKER (`display` = inline | popover | input | card):
 *   `mode` single | multiple | range selection over a compact month grid.
 *   Caption nav as a label or month/year dropdown(s) (`captionLayout`),
 *   `size` sm | default | lg cells, navigation `navButtonVariant`, quick-pick
 *   `presets` (left or bottom), Today/Clear/Apply `footer` actions, navigation
 *   bounds (`startMonth`/`endMonth`/`fromDate`/`toDate`/`fromYear`/`toYear`),
 *   `disabledDates` matchers, `locale`/`dir`, and rich `topContent`/
 *   `bottomContent` slots. Selection is emitted via the `valueChange` output;
 *   popover open state via `openChange`. Event chips still render as day dots
 *   when `events` are supplied, so the picker can double as a light agenda.
 *   (Deferred, intentionally NOT implemented to avoid a half-built state:
 *   `withTime` time-of-day picking and `booking` time-slot selection.)
 *
 * Accessibility:
 *   - Events calendar: labelled toolbar, tablist view switcher, role=grid month
 *     view, gridcell day buttons with accessible date/event labels,
 *     aria-selected state, event details region, focus-visible ring-ring.
 *   - Date-picker grid: role=grid / role=row / role=gridcell structure with
 *     aria-selected and aria-disabled per cell. Roving tabindex keeps exactly
 *     one day in the Tab order. Keyboard: Arrow keys move by day (Left/Right
 *     respect `dir`), Up/Down by week, Home/End to week edges, PageUp/PageDown
 *     by month (Shift = by year), Enter/Space select, Escape closes the
 *     popover. Crossing a month boundary auto-advances the visible month and
 *     moves DOM focus. Caption dropdowns are labelled native selects; the
 *     popover/input panels expose role=dialog and aria-haspopup wiring.
 * Responsive: events month grid is shown from md up and falls back to
 * agenda/list cards on mobile; the picker grid is intrinsically compact.
 */
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobBadge } from '@/lib/oob';

export type CalendarView = 'month' | 'agenda' | 'list';
export type CalendarVariant = 'default' | 'bordered' | 'compact' | 'card' | 'glass';
export type CalendarSurface = 'flat' | 'card' | 'glass';
export type CalendarDensity = 'comfortable' | 'compact';

// --- Date-picker types (added to bring the Angular Calendar to parity with the
//     React composite, which is both an events calendar and a date-picker). ---
export type CalendarPickerMode = 'single' | 'multiple' | 'range';
export type CalendarDisplay = 'events' | 'inline' | 'popover' | 'input' | 'card';
export type CalendarSize = 'sm' | 'default' | 'lg';
export type CalendarCaptionLayout = 'label' | 'dropdown' | 'dropdown-months' | 'dropdown-years';
export type CalendarButtonVariant = 'default' | 'outline' | 'ghost' | 'secondary' | 'destructive' | 'link';

export interface CalendarDateRange {
  from?: Date;
  to?: Date;
}

/** The selected value, shaped by the active `mode`. */
export type CalendarValue = Date | Date[] | CalendarDateRange;

/** A quick-pick entry; `value` may be a literal or a lazily-evaluated factory. */
export interface CalendarPreset {
  label: string;
  value: CalendarValue | (() => CalendarValue);
}

export interface CalendarTriggerOptions {
  label?: string;
  placeholder?: string;
  /** Raw inline SVG markup for a leading icon, or `false` to hide it. */
  icon?: string | false;
  variant?: CalendarButtonVariant;
  size?: CalendarSize;
  fullWidth?: boolean;
}

export interface CalendarFooterAction {
  showToday?: boolean;
  todayLabel?: string;
  showClear?: boolean;
  clearLabel?: string;
  showApply?: boolean;
  applyLabel?: string;
}

/** A single date-disable rule. Mirrors the react-day-picker `Matcher` surface. */
export type CalendarDateMatcher =
  | ((date: Date) => boolean)
  | Date
  | string
  | { from?: Date | string; to?: Date | string }
  | { before: Date | string }
  | { after: Date | string }
  | { dayOfWeek: number[] };

export type CalendarDisabledDates = CalendarDateMatcher | CalendarDateMatcher[];
export type CalendarEventColorToken =
  | 'primary'
  | 'secondary'
  | 'accent'
  | 'destructive'
  | 'muted'
  | 'info'
  | 'success'
  | 'warning'
  | 'chart-1'
  | 'chart-2'
  | 'chart-3'
  | 'chart-4'
  | 'chart-5';

export interface CalendarEvent {
  id?: string;
  date: Date | string;
  endDate?: Date | string;
  title?: string;
  description?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  location?: string;
  category?: string;
  color?: CalendarEventColorToken;
  badge?: OobBadge;
  href?: string;
  meta?: unknown;
}

interface CalendarDay {
  key: string;
  date: Date;
  dayNumber: number;
  inMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  disabled: boolean;
  weekNumber: number;
}

interface CalendarMonth {
  key: string;
  label: string;
  weeks: CalendarDay[][];
}

interface PickerDay {
  key: string;
  date: Date;
  dayNumber: number;
  inMonth: boolean;
  isToday: boolean;
  disabled: boolean;
  weekNumber: number;
  selected: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
  rangeMiddle: boolean;
}

interface PickerMonth {
  key: string;
  label: string;
  weeks: PickerDay[][];
}

interface NormalizedEvent extends CalendarEvent {
  id: string;
  start: Date;
  end: Date;
}

const MS_PER_DAY = 86_400_000;
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parseDateOnly(input: Date | string | undefined): Date | null {
  if (!input) return null;
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : new Date(input);
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [year, month, day] = input.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function startOfDay(date: Date): Date {
  const out = new Date(date);
  out.setHours(0, 0, 0, 0);
  return out;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addDays(date: Date, days: number): Date {
  const out = new Date(date);
  out.setDate(out.getDate() + days);
  return out;
}

function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function isoDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function monthLabel(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(date);
}

function dateLabel(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
}

function weekNumber(date: Date): number {
  const first = new Date(date.getFullYear(), 0, 1);
  const diff = Math.floor((startOfDay(date).getTime() - startOfDay(first).getTime()) / MS_PER_DAY);
  return Math.floor((diff + first.getDay()) / 7) + 1;
}

function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

function sameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

/** Add `months` while preserving the day-of-month (clamped to the new month's length). */
function addMonthsKeepDay(date: Date, months: number): Date {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = endOfMonth(target).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return startOfDay(target);
}

function formatDateLocalized(date: Date, locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

function isDateRangeValue(value: CalendarValue | undefined): value is CalendarDateRange {
  return !!value && !(value instanceof Date) && !Array.isArray(value);
}

const PICKER_CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/></svg>';
const PICKER_RANGE_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M17 14h-6"/><path d="M13 18H7"/></svg>';

@Component({
  selector: 'oob-calendar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmBadge, HlmButton, HlmCard, HlmInput, HlmSeparator],
  template: `
    @if (display() === 'events') {
    <section
      hlmCard
      [attr.data-variant]="variant()"
      [attr.data-surface]="surface()"
      [attr.data-density]="density()"
      [attr.aria-busy]="isLoading()"
      class="w-full border border-border bg-card text-card-foreground [--card-spacing:--spacing(0)] data-[density=compact]:text-sm data-[surface=flat]:border-transparent data-[surface=flat]:bg-background data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/60 data-[variant=bordered]:border-2 data-[variant=compact]:text-sm data-[variant=glass]:surface-glass data-[variant=glass]:bg-background/60"
    >
      <div class="space-y-4 p-4 md:p-5">
        <header class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div class="min-w-0 space-y-1">
            @if (title()) {
              <h2 class="text-xl font-semibold tracking-tight text-foreground md:text-2xl">{{ title() }}</h2>
            }
            @if (description()) {
              <p class="max-w-3xl text-sm text-muted-foreground">{{ description() }}</p>
            }
          </div>

          <div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center lg:justify-end">
            @if (showViewSwitcher()) {
              <div
                role="tablist"
                aria-label="Calendar view"
                class="inline-flex w-full rounded-lg border border-border bg-muted p-1 sm:w-auto"
              >
                @for (view of _views(); track view) {
                  <button
                    hlmBtn
                    type="button"
                    role="tab"
                    size="sm"
                    [variant]="_activeView() === view ? 'default' : 'ghost'"
                    [attr.aria-selected]="_activeView() === view"
                    [attr.aria-pressed]="_activeView() === view"
                    [disabled]="disabled()"
                    class="flex-1 capitalize focus-visible:ring-2 focus-visible:ring-ring sm:flex-none"
                    (click)="setView($any(view))"
                  >
                    {{ view }}
                  </button>
                }
              </div>
            }

            @if (showNavigation()) {
              <nav class="flex items-center gap-2" aria-label="Calendar navigation">
                <button
                  hlmBtn
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Previous month"
                  class="focus-visible:ring-2 focus-visible:ring-ring"
                  [disabled]="disabled()"
                  (click)="previousMonth()"
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m15 18-6-6 6-6" />
                  </svg>
                </button>
                @if (showTodayButton()) {
                  <button
                    hlmBtn
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label="Go to today"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    [disabled]="disabled()"
                    (click)="goToToday()"
                  >
                    Today
                  </button>
                }
                <button
                  hlmBtn
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Next month"
                  class="focus-visible:ring-2 focus-visible:ring-ring"
                  [disabled]="disabled()"
                  (click)="nextMonth()"
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </button>
              </nav>
            }
          </div>
        </header>

        <div hlmSeparator aria-hidden="true"></div>

        @if (isLoading()) {
          <div role="status" class="space-y-3 rounded-xl border border-border bg-background p-4">
            <span class="sr-only">{{ loadingMessage() }}</span>
            <div class="h-6 w-44 rounded-md bg-muted"></div>
            <div class="grid grid-cols-7 gap-2" aria-hidden="true">
              @for (_ of _loadingCells(); track $index) {
                <div class="h-16 rounded-lg bg-muted md:h-24"></div>
              }
            </div>
          </div>
        } @else {
          <div
            [attr.data-view]="_activeView()"
            class="grid gap-4 data-[view=month]:md:grid-cols-[minmax(0,1fr)_20rem]"
          >
            @if (_activeView() === 'month') {
              <div class="hidden min-w-0 space-y-4 md:block">
                @for (month of _monthViews(); track month.key) {
                  <section class="rounded-xl border border-border bg-background p-3" [attr.aria-label]="month.label">
                    <div class="mb-3 flex items-center justify-between gap-3">
                      <h3 class="text-base font-semibold text-foreground">{{ month.label }}</h3>
                      @if (showWeekNumber()) {
                        <span hlmBadge variant="outline">Week numbers</span>
                      }
                    </div>

                    <div role="grid" [attr.aria-label]="month.label + ' calendar grid'" class="space-y-2">
                      <div role="row" class="grid gap-1 text-center text-xs font-medium text-muted-foreground" [style.grid-template-columns]="_gridTemplateColumns()">
                        @if (showWeekNumber()) {
                          <div role="columnheader" class="py-1">Wk</div>
                        }
                        @for (weekday of _weekdayLabels(); track weekday) {
                          <div role="columnheader" class="py-1">{{ weekday }}</div>
                        }
                      </div>

                      @for (week of month.weeks; track _weekTrack(week)) {
                        <div role="row" class="grid gap-1" [style.grid-template-columns]="_gridTemplateColumns()">
                          @if (showWeekNumber()) {
                            <div class="flex items-start justify-center pt-3 text-xs text-muted-foreground" aria-hidden="true">
                              {{ _weekNumber(week) }}
                            </div>
                          }
                          @for (day of week; track day.key) {
                            <div role="gridcell" [attr.aria-selected]="day.isSelected" class="min-w-0">
                              @if (day.inMonth || showOutsideDays()) {
                                <button
                                  type="button"
                                  [attr.data-today]="day.isToday"
                                  [attr.data-selected]="day.isSelected"
                                  [attr.data-outside]="!day.inMonth"
                                  [attr.aria-label]="_dayAriaLabel(day)"
                                  [disabled]="disabled() || day.disabled"
                                  class="flex h-28 w-full min-w-0 flex-col rounded-lg border border-border bg-card p-2 text-left text-card-foreground outline-none transition hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[outside=true]:opacity-60 data-[selected=true]:border-input data-[selected=true]:bg-accent data-[today=true]:ring-1 data-[today=true]:ring-ring"
                                  (click)="selectDate(day.date)"
                                >
                                  <span class="mb-1 flex items-center justify-between gap-1">
                                    <span class="text-sm font-medium">{{ day.dayNumber }}</span>
                                    @if (_eventsForDay(day.key).length > 0) {
                                      <span class="text-xs text-muted-foreground">{{ _eventsForDay(day.key).length }}</span>
                                    }
                                  </span>
                                  <span class="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden">
                                    @for (event of _visibleEventsForDay(day.key); track event.id) {
                                      <span
                                        hlmBadge
                                        [variant]="_badgeVariant(event)"
                                        class="max-w-full justify-start truncate"
                                        [attr.title]="event.title || 'Event'"
                                      >
                                        <span
                                          aria-hidden="true"
                                          class="mr-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary data-[color=accent]:bg-accent data-[color=chart-1]:bg-primary data-[color=chart-2]:bg-secondary data-[color=chart-3]:bg-accent data-[color=chart-4]:bg-secondary data-[color=chart-5]:bg-muted-foreground data-[color=destructive]:bg-current data-[color=destructive]:text-destructive data-[color=info]:bg-primary data-[color=muted]:bg-muted-foreground data-[color=secondary]:bg-secondary data-[color=success]:bg-primary data-[color=warning]:bg-secondary"
                                          [attr.data-color]="_eventColor(event)"
                                        ></span>
                                        <span class="truncate">{{ event.title || 'Untitled event' }}</span>
                                      </span>
                                    }
                                    @if (_overflowCount(day.key) > 0) {
                                      <span class="text-xs text-muted-foreground">+{{ _overflowCount(day.key) }} more</span>
                                    }
                                  </span>
                                </button>
                              }
                            </div>
                          }
                        </div>
                      }
                    </div>
                  </section>
                }
              </div>

              <aside class="min-w-0 space-y-4" aria-label="Selected day agenda">
                <section class="rounded-xl border border-border bg-background p-4">
                  <div class="mb-3 flex items-start justify-between gap-3">
                    <div>
                      <h3 class="text-base font-semibold text-foreground">{{ _selectedDateLabel() }}</h3>
                      <p class="text-sm text-muted-foreground">{{ _selectedEvents().length }} event{{ _selectedEvents().length === 1 ? '' : 's' }}</p>
                    </div>
                    <span hlmBadge variant="secondary">{{ _activeView() }}</span>
                  </div>
                  <ng-container [ngTemplateOutlet]="agendaList" [ngTemplateOutletContext]="{ events: _selectedEvents(), empty: emptyMessage() }" />
                </section>

                @if (showEventDetails() && _detailEvent(); as detail) {
                  <section class="rounded-xl border border-border bg-card p-4 text-card-foreground" aria-label="Event details">
                    <div class="space-y-2">
                      <span hlmBadge [variant]="_badgeVariant(detail)">{{ detail.category || detail.badge?.label || 'Event' }}</span>
                      <h3 class="text-lg font-semibold text-foreground">{{ detail.title || 'Untitled event' }}</h3>
                      <p class="text-sm text-muted-foreground">{{ _eventTimeLabel(detail) }}</p>
                      @if (detail.location) {
                        <p class="text-sm text-muted-foreground">{{ detail.location }}</p>
                      }
                      @if (detail.description) {
                        <p class="text-sm leading-relaxed text-foreground">{{ detail.description }}</p>
                      }
                    </div>
                  </section>
                }
              </aside>
            } @else if (_activeView() === 'agenda') {
              <section class="space-y-3" aria-label="Agenda view">
                <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background p-4">
                  <div>
                    <h3 class="text-base font-semibold text-foreground">{{ _agendaRangeLabel() }}</h3>
                    <p class="text-sm text-muted-foreground">{{ _agendaEvents().length }} scheduled event{{ _agendaEvents().length === 1 ? '' : 's' }}</p>
                  </div>
                  <span hlmBadge variant="outline">Agenda</span>
                </div>
                @for (group of _agendaGroups(); track group.key) {
                  <section class="rounded-xl border border-border bg-card p-4 text-card-foreground">
                    <h4 class="mb-3 text-sm font-semibold text-foreground">{{ group.label }}</h4>
                    <ng-container [ngTemplateOutlet]="agendaList" [ngTemplateOutletContext]="{ events: group.events, empty: emptyMessage() }" />
                  </section>
                } @empty {
                  <p class="rounded-xl border border-border bg-muted p-4 text-sm text-muted-foreground" role="status">{{ emptyMessage() }}</p>
                }
              </section>
            } @else {
              <section class="rounded-xl border border-border bg-card p-4 text-card-foreground" aria-label="Calendar event list">
                <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 class="text-base font-semibold text-foreground">All events</h3>
                    <p class="text-sm text-muted-foreground">{{ _sortedEvents().length }} event{{ _sortedEvents().length === 1 ? '' : 's' }}</p>
                  </div>
                  <span hlmBadge variant="outline">List</span>
                </div>
                <ng-container [ngTemplateOutlet]="agendaList" [ngTemplateOutletContext]="{ events: _sortedEvents(), empty: emptyMessage() }" />
              </section>
            }
          </div>
        }
      </div>
    </section>
    } @else {
      <div class="text-foreground" [attr.dir]="dir() || null" [attr.aria-busy]="isLoading() || null">
        @if (isLoading()) {
          <div role="status" class="inline-flex flex-col gap-3 rounded-lg border border-border bg-background p-3">
            <span class="sr-only">{{ loadingMessage() }}</span>
            <div class="h-6 w-40 rounded-md bg-muted" aria-hidden="true"></div>
            <div class="grid grid-cols-7 gap-1" aria-hidden="true">
              @for (cell of _loadingCells(); track $index) {
                <div class="size-9 rounded-md bg-muted"></div>
              }
            </div>
          </div>
        } @else {
          @switch (display()) {
            @case ('card') {
              <section
                hlmCard
                [attr.data-size]="size()"
                class="inline-block w-auto max-w-full border border-border bg-card text-card-foreground"
                [attr.aria-labelledby]="ariaLabelledBy() || _titleId()"
                [attr.aria-label]="ariaLabel() || null"
              >
                @if (title() || description()) {
                  <header class="space-y-1 p-4 pb-2">
                    @if (title()) {
                      <h3 [id]="_titleId()" class="text-base font-semibold text-foreground">{{ title() }}</h3>
                    }
                    @if (description()) {
                      <p class="text-sm text-muted-foreground">{{ description() }}</p>
                    }
                  </header>
                }
                <div class="p-4 pt-2">
                  <ng-container [ngTemplateOutlet]="pickerBody" />
                </div>
              </section>
            }
            @case ('popover') {
              <div [class]="trigger().fullWidth ? 'relative flex w-full flex-col gap-1' : 'relative inline-flex flex-col gap-1'">
                @if (title()) {
                  <span [id]="_titleId()" class="text-sm font-medium text-foreground">{{ title() }}</span>
                }
                @if (description()) {
                  <p class="text-xs text-muted-foreground">{{ description() }}</p>
                }
                <button
                  hlmBtn
                  type="button"
                  [variant]="_triggerVariant()"
                  [size]="_triggerSize()"
                  [disabled]="disabled()"
                  class="justify-start font-normal focus-visible:ring-2 focus-visible:ring-ring"
                  [class.w-full]="trigger().fullWidth"
                  aria-haspopup="dialog"
                  [attr.aria-expanded]="_open()"
                  [attr.aria-label]="ariaLabel() || null"
                  [attr.aria-labelledby]="!ariaLabel() ? (ariaLabelledBy() || _titleId()) : null"
                  (click)="_toggleOpen()"
                >
                  @if (_triggerIcon(); as icon) {
                    <span class="mr-2 inline-flex size-4 items-center justify-center [&_svg]:size-4" [innerHTML]="icon"></span>
                  }
                  <span class="truncate" [class.text-muted-foreground]="!_hasValue()">{{ _triggerText() }}</span>
                </button>
                @if (_open()) {
                  <div
                    role="dialog"
                    [attr.aria-label]="ariaLabel() || title() || 'Choose date'"
                    class="absolute left-0 top-full z-50 mt-2 w-auto max-w-[calc(100vw-1rem)] overflow-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md"
                  >
                    <ng-container [ngTemplateOutlet]="pickerBody" />
                  </div>
                }
              </div>
            }
            @case ('input') {
              <div [class]="trigger().fullWidth ? 'relative flex w-full flex-col gap-1' : 'relative inline-flex flex-col gap-1'">
                @if (title()) {
                  <span [id]="_titleId()" class="text-sm font-medium text-foreground">{{ title() }}</span>
                }
                @if (description()) {
                  <p class="text-xs text-muted-foreground">{{ description() }}</p>
                }
                <div class="relative flex items-center" [class.w-full]="trigger().fullWidth">
                  <input
                    hlmInput
                    type="text"
                    class="w-full pr-9"
                    [value]="_inputDisplay()"
                    [disabled]="disabled()"
                    [attr.placeholder]="trigger().placeholder || 'YYYY-MM-DD'"
                    [attr.aria-label]="ariaLabel() || null"
                    [attr.aria-labelledby]="!ariaLabel() ? (ariaLabelledBy() || _titleId()) : null"
                    (input)="_onInputType($event)"
                    (change)="_commitInput()"
                    (keydown.enter)="$event.preventDefault(); _commitInput()"
                  />
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="absolute right-1 top-1/2 -translate-y-1/2 focus-visible:ring-2 focus-visible:ring-ring"
                    [disabled]="disabled()"
                    [attr.aria-label]="trigger().label || 'Open calendar'"
                    aria-haspopup="dialog"
                    [attr.aria-expanded]="_open()"
                    (click)="_toggleOpen()"
                  >
                    @if (_triggerIcon(); as icon) {
                      <span class="inline-flex size-4 items-center justify-center [&_svg]:size-4" [innerHTML]="icon"></span>
                    }
                  </button>
                </div>
                @if (_open()) {
                  <div
                    role="dialog"
                    [attr.aria-label]="ariaLabel() || title() || 'Choose date'"
                    class="absolute right-0 top-full z-50 mt-2 w-auto max-w-[calc(100vw-1rem)] overflow-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md"
                  >
                    <ng-container [ngTemplateOutlet]="pickerBody" />
                  </div>
                }
              </div>
            }
            @default {
              <div
                class="inline-block w-auto max-w-full rounded-lg border border-border bg-card p-3 text-card-foreground"
                [attr.data-size]="size()"
                [attr.aria-label]="ariaLabel() || null"
                [attr.aria-labelledby]="ariaLabelledBy() || _titleId()"
              >
                @if (title()) {
                  <h3 [id]="_titleId()" class="mb-0.5 text-sm font-semibold text-foreground">{{ title() }}</h3>
                }
                @if (description()) {
                  <p class="mb-2 text-xs text-muted-foreground">{{ description() }}</p>
                }
                <ng-container [ngTemplateOutlet]="pickerBody" />
              </div>
            }
          }
        }
      </div>
    }

    <ng-template #pickerBody>
      <div class="flex flex-col gap-3" [class.md:flex-row]="_presetsLeft() && presets().length > 0">
        @if (presets().length > 0 && _presetsLeft()) {
          <div
            role="group"
            [attr.aria-label]="presetsLabel() || 'Quick selections'"
            class="flex flex-row flex-wrap gap-1.5 md:min-w-[9rem] md:flex-col md:flex-nowrap md:border-r md:border-border md:pr-3"
          >
            @if (presetsLabel()) {
              <p class="hidden basis-full px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground md:block">{{ presetsLabel() }}</p>
            }
            @for (preset of presets(); track $index) {
              <button hlmBtn type="button" variant="ghost" size="sm" class="justify-start font-normal focus-visible:ring-2 focus-visible:ring-ring md:w-full" [disabled]="disabled()" (click)="_applyPreset(preset)">{{ preset.label }}</button>
            }
          </div>
        }
        <div class="flex min-w-0 flex-col gap-3">
          @if (topContent()) {
            <div class="text-sm text-foreground [&_a]:text-primary [&_a]:underline" [innerHTML]="_san.bypassSecurityTrustHtml(topContent() ?? '')"></div>
          }
          <ng-container [ngTemplateOutlet]="pickerGrid" />
          @if (presets().length > 0 && !_presetsLeft()) {
            <div
              role="group"
              [attr.aria-label]="presetsLabel() || 'Quick selections'"
              class="flex flex-wrap items-center gap-1.5 border-t border-border pt-2"
            >
              @if (presetsLabel()) {
                <p class="w-full px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ presetsLabel() }}</p>
              }
              @for (preset of presets(); track $index) {
                <button hlmBtn type="button" variant="ghost" size="sm" class="font-normal focus-visible:ring-2 focus-visible:ring-ring" [disabled]="disabled()" (click)="_applyPreset(preset)">{{ preset.label }}</button>
              }
            </div>
          }
          @if (bottomContent()) {
            <div class="text-sm text-foreground [&_a]:text-primary [&_a]:underline" [innerHTML]="_san.bypassSecurityTrustHtml(bottomContent() ?? '')"></div>
          }
          @if (_footerVisible()) {
            <div class="flex items-center justify-end gap-2 border-t border-border pt-2">
              @if (footer().showToday) {
                <button hlmBtn type="button" variant="ghost" size="sm" class="focus-visible:ring-2 focus-visible:ring-ring" [disabled]="disabled()" (click)="_footerToday()">{{ footer().todayLabel || 'Today' }}</button>
              }
              @if (footer().showClear) {
                <button hlmBtn type="button" variant="ghost" size="sm" class="focus-visible:ring-2 focus-visible:ring-ring" [disabled]="disabled()" (click)="_footerClear()">{{ footer().clearLabel || 'Clear' }}</button>
              }
              @if (footer().showApply) {
                <button hlmBtn type="button" variant="default" size="sm" class="focus-visible:ring-2 focus-visible:ring-ring" [disabled]="disabled()" (click)="_footerApply()">{{ footer().applyLabel || 'Apply' }}</button>
              }
            </div>
          }
        </div>
      </div>
    </ng-template>

    <ng-template #pickerGrid>
      <div class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2 px-1">
          <button
            hlmBtn
            type="button"
            [variant]="navButtonVariant()"
            size="icon-sm"
            class="focus-visible:ring-2 focus-visible:ring-ring"
            [disabled]="disabled() || _prevDisabled()"
            aria-label="Previous month"
            (click)="_pickerPrev()"
          >
            <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          </button>
          <div class="flex items-center gap-1.5">
            @switch (captionLayout()) {
              @case ('dropdown') {
                <select aria-label="Month" class="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" [disabled]="disabled()" (change)="_onMonthSelect($event)">
                  @for (name of _monthNames(); track $index) {
                    <option [value]="$index" [selected]="$index === _pickerMonthIndex()">{{ name }}</option>
                  }
                </select>
                <select aria-label="Year" class="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" [disabled]="disabled()" (change)="_onYearSelect($event)">
                  @for (year of _yearOptions(); track year) {
                    <option [value]="year" [selected]="year === _pickerYear()">{{ year }}</option>
                  }
                </select>
              }
              @case ('dropdown-months') {
                <select aria-label="Month" class="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" [disabled]="disabled()" (change)="_onMonthSelect($event)">
                  @for (name of _monthNames(); track $index) {
                    <option [value]="$index" [selected]="$index === _pickerMonthIndex()">{{ name }}</option>
                  }
                </select>
                <span class="text-sm font-medium text-foreground">{{ _pickerYear() }}</span>
              }
              @case ('dropdown-years') {
                <span class="text-sm font-medium text-foreground">{{ _monthNames()[_pickerMonthIndex()] }}</span>
                <select aria-label="Year" class="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" [disabled]="disabled()" (change)="_onYearSelect($event)">
                  @for (year of _yearOptions(); track year) {
                    <option [value]="year" [selected]="year === _pickerYear()">{{ year }}</option>
                  }
                </select>
              }
              @default {
                <div class="text-sm font-medium text-foreground" aria-live="polite">{{ _pickerMonthLabel() }}</div>
              }
            }
          </div>
          <button
            hlmBtn
            type="button"
            [variant]="navButtonVariant()"
            size="icon-sm"
            class="focus-visible:ring-2 focus-visible:ring-ring"
            [disabled]="disabled() || _nextDisabled()"
            aria-label="Next month"
            (click)="_pickerNext()"
          >
            <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
          </button>
        </div>
        <div class="flex flex-col gap-4 sm:flex-row sm:gap-4">
          @for (month of _pickerMonths(); track month.key) {
            <div class="space-y-1">
              @if (_pickerMonths().length > 1) {
                <div class="text-center text-sm font-medium text-foreground">{{ month.label }}</div>
              }
              <div role="grid" [attr.aria-label]="month.label + ' date picker grid'" class="space-y-1">
                <div role="row" class="grid gap-1 text-center text-xs font-medium text-muted-foreground" [style.grid-template-columns]="_gridTemplateColumns()">
                  @if (showWeekNumber()) {
                    <div role="columnheader" class="py-1">Wk</div>
                  }
                  @for (weekday of _weekdayLabels(); track weekday) {
                    <div role="columnheader" class="py-1">{{ weekday }}</div>
                  }
                </div>
                @for (week of month.weeks; track _pickerWeekTrack(week)) {
                  <div role="row" class="grid items-center gap-1" [style.grid-template-columns]="_gridTemplateColumns()">
                    @if (showWeekNumber()) {
                      <div class="flex items-center justify-center text-xs text-muted-foreground" aria-hidden="true">{{ _pickerWeekNumber(week) }}</div>
                    }
                    @for (day of week; track day.key) {
                      <div role="gridcell" [attr.aria-selected]="day.selected" class="flex items-center justify-center">
                        @if (day.inMonth || showOutsideDays()) {
                          <button
                            type="button"
                            [attr.data-pickerday]="day.inMonth ? day.key : null"
                            [attr.tabindex]="_isFocusDay(day) ? 0 : -1"
                            [attr.data-selected]="day.selected || null"
                            [attr.data-range-start]="day.rangeStart || null"
                            [attr.data-range-end]="day.rangeEnd || null"
                            [attr.data-range-middle]="day.rangeMiddle || null"
                            [attr.data-today]="day.isToday || null"
                            [attr.data-outside]="!day.inMonth || null"
                            [attr.data-size]="size()"
                            [attr.aria-label]="_pickerDayLabel(day)"
                            [attr.aria-disabled]="disabled() || day.disabled || null"
                            [disabled]="disabled() || day.disabled"
                            class="relative flex size-9 items-center justify-center rounded-md text-sm font-normal outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 data-[outside=true]:text-muted-foreground/60 data-[today=true]:ring-1 data-[today=true]:ring-ring data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:rounded-l-md data-[range-end=true]:rounded-r-md data-[selected=true]:bg-primary data-[selected=true]:text-primary-foreground data-[selected=true]:hover:bg-primary data-[size=sm]:size-7 data-[size=lg]:size-11"
                            (click)="_onPickerDayClick(day)"
                            (keydown)="_onPickerDayKeydown($event, day)"
                          >
                            <span>{{ day.dayNumber }}</span>
                            @if (_eventsForDay(day.key).length > 0) {
                              <span class="pointer-events-none absolute inset-x-0 bottom-1 flex items-center justify-center gap-0.5" aria-hidden="true">
                                @for (event of _visibleEventsForDay(day.key); track event.id) {
                                  <span
                                    class="h-1 w-1 rounded-full bg-primary data-[color=accent]:bg-accent data-[color=destructive]:bg-destructive data-[color=muted]:bg-muted-foreground data-[color=secondary]:bg-secondary data-[color=warning]:bg-secondary"
                                    [class.bg-primary-foreground]="day.selected"
                                    [attr.data-color]="_eventColor(event)"
                                  ></span>
                                }
                              </span>
                            }
                          </button>
                        } @else {
                          <div class="size-9 data-[size=sm]:size-7 data-[size=lg]:size-11" [attr.data-size]="size()" aria-hidden="true"></div>
                        }
                      </div>
                    }
                  </div>
                }
              </div>
            </div>
          }
        </div>
      </div>
    </ng-template>

    <ng-template #agendaList let-events="events" let-empty="empty">
      <div class="space-y-2">
        @for (event of events; track event.id) {
          <article
            class="group rounded-lg border border-border bg-background p-3 transition hover:bg-muted"
            [attr.data-selected]="_detailEvent()?.id === event.id"
          >
            <button
              type="button"
              class="flex w-full gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              [attr.aria-label]="'Show details for ' + (event.title || 'event')"
              [disabled]="disabled()"
              (click)="selectEvent(event)"
            >
              <span
                aria-hidden="true"
                class="mt-1 h-3 w-3 shrink-0 rounded-full bg-primary data-[color=accent]:bg-accent data-[color=chart-1]:bg-primary data-[color=chart-2]:bg-secondary data-[color=chart-3]:bg-accent data-[color=chart-4]:bg-secondary data-[color=chart-5]:bg-muted-foreground data-[color=destructive]:bg-current data-[color=destructive]:text-destructive data-[color=info]:bg-primary data-[color=muted]:bg-muted-foreground data-[color=secondary]:bg-secondary data-[color=success]:bg-primary data-[color=warning]:bg-secondary"
                [attr.data-color]="_eventColor(event)"
              ></span>
              <span class="min-w-0 flex-1 space-y-1">
                <span class="flex flex-wrap items-center gap-2">
                  <span class="font-medium text-foreground">{{ event.title || 'Untitled event' }}</span>
                  <span hlmBadge [variant]="_badgeVariant(event)">{{ event.category || event.badge?.label || _eventTimeLabel(event) }}</span>
                </span>
                <span class="block text-sm text-muted-foreground">{{ _eventDateLabel(event) }} · {{ _eventTimeLabel(event) }}</span>
                @if (event.description) {
                  <span class="block text-sm text-foreground">{{ event.description }}</span>
                }
                @if (event.location) {
                  <span class="block text-xs text-muted-foreground">{{ event.location }}</span>
                }
              </span>
              @if (event.href) {
                <span class="text-sm text-muted-foreground" aria-hidden="true">↗</span>
              }
            </button>
          </article>
        } @empty {
          <p class="rounded-lg border border-border bg-muted p-3 text-sm text-muted-foreground" role="status">{{ empty }}</p>
        }
      </div>
    </ng-template>
  `,
})
export class Calendar {
  readonly title = input('Team calendar');
  readonly description = input('Month grid with agenda/list views, event chips, navigation, and selected-day details.');
  readonly events = input<CalendarEvent[]>([]);
  readonly variant = input<CalendarVariant>('default');
  readonly surface = input<CalendarSurface>('card');
  readonly density = input<CalendarDensity>('comfortable');
  readonly view = input<CalendarView | undefined>(undefined);
  readonly defaultView = input<CalendarView>('month');
  readonly availableViews = input<CalendarView[]>(['month', 'agenda', 'list']);
  readonly currentMonth = input<Date | string | undefined>(undefined);
  readonly defaultMonth = input<Date | string | undefined>(undefined);
  readonly selectedDate = input<Date | string | undefined>(undefined);
  readonly defaultSelectedDate = input<Date | string | undefined>(undefined);
  readonly numberOfMonths = input(1);
  readonly weekStartsOn = input<0 | 1 | 2 | 3 | 4 | 5 | 6>(0);
  readonly showOutsideDays = input(true);
  readonly showWeekNumber = input(false);
  readonly fixedWeeks = input(false);
  readonly maxEventBadges = input(3);
  readonly agendaDays = input(14);
  readonly showViewSwitcher = input(true);
  readonly showNavigation = input(true);
  readonly showTodayButton = input(true);
  readonly showEventDetails = input(true);
  readonly disabled = input(false);
  readonly disablePast = input(false);
  readonly disableFuture = input(false);
  readonly disableWeekends = input(false);
  readonly dateDisabled = input<((date: Date) => boolean) | null>(null);
  readonly isLoading = input(false);
  readonly loadingMessage = input('Loading calendar');
  readonly emptyMessage = input('No events scheduled.');
  readonly onDateSelect = input<((date: Date, events: CalendarEvent[]) => void) | undefined>(undefined);
  readonly onEventClick = input<((event: CalendarEvent, date: Date) => void) | undefined>(undefined);

  // --- Date-picker inputs (active when `display` is not 'events'). ---
  readonly display = input<CalendarDisplay>('events');
  readonly mode = input<CalendarPickerMode>('single');
  readonly size = input<CalendarSize>('default');
  readonly captionLayout = input<CalendarCaptionLayout>('label');
  readonly navButtonVariant = input<CalendarButtonVariant>('ghost');
  readonly value = input<CalendarValue | undefined>(undefined);
  readonly defaultValue = input<CalendarValue | undefined>(undefined);
  /** Cap on selected dates in `multiple` mode; ignored when falsy. */
  readonly max = input<number | undefined>(undefined);
  readonly presets = input<CalendarPreset[]>([]);
  readonly presetsPosition = input<'left' | 'bottom'>('left');
  readonly presetsLabel = input<string | undefined>(undefined);
  readonly trigger = input<CalendarTriggerOptions>({});
  readonly footer = input<CalendarFooterAction>({});
  readonly startMonth = input<Date | string | undefined>(undefined);
  readonly endMonth = input<Date | string | undefined>(undefined);
  readonly fromDate = input<Date | string | undefined>(undefined);
  readonly toDate = input<Date | string | undefined>(undefined);
  readonly fromYear = input<number | undefined>(undefined);
  readonly toYear = input<number | undefined>(undefined);
  readonly disabledDates = input<CalendarDisabledDates | undefined>(undefined);
  readonly locale = input<string | undefined>(undefined);
  readonly dir = input<'ltr' | 'rtl' | undefined>(undefined);
  readonly topContent = input<string | null>(null);
  readonly bottomContent = input<string | null>(null);
  readonly ariaLabel = input<string | undefined>(undefined);
  readonly ariaLabelledBy = input<string | undefined>(undefined);
  readonly defaultOpen = input(false);

  readonly valueChange = output<CalendarValue | undefined>();
  readonly openChange = output<boolean>();

  protected readonly _loadingCells = computed(() => Array.from({ length: 35 }));
  private readonly _viewOverride = signal<CalendarView | null>(null);
  private readonly _monthOverride = signal<Date | null>(null);
  private readonly _selectedOverride = signal<Date | null>(null);
  private readonly _detailEventId = signal<string | null>(null);

  protected readonly _activeView = computed(() => this._viewOverride() ?? this.view() ?? this.defaultView());
  protected readonly _views = computed(() => {
    const views = this.availableViews().filter((view): view is CalendarView => view === 'month' || view === 'agenda' || view === 'list');
    return views.length ? views : ['month', 'agenda', 'list'];
  });
  protected readonly _today = computed(() => startOfDay(new Date()));
  protected readonly _selectedDate = computed(() =>
    startOfDay(
      this._selectedOverride() ??
        parseDateOnly(this.selectedDate()) ??
        parseDateOnly(this.defaultSelectedDate()) ??
        this._today(),
    ),
  );
  protected readonly _visibleMonth = computed(() =>
    startOfMonth(
      this._monthOverride() ??
        parseDateOnly(this.currentMonth()) ??
        parseDateOnly(this.defaultMonth()) ??
        this._selectedDate(),
    ),
  );
  protected readonly _normalizedEvents = computed(() => this.events().map((event, index) => this._normalizeEvent(event, index)).filter((event): event is NormalizedEvent => event !== null));
  protected readonly _sortedEvents = computed(() => [...this._normalizedEvents()].sort((a, b) => a.start.getTime() - b.start.getTime()));
  protected readonly _eventsByDay = computed(() => {
    const map = new Map<string, NormalizedEvent[]>();
    for (const event of this._normalizedEvents()) {
      let cursor = startOfDay(event.start);
      const end = startOfDay(event.end);
      while (cursor.getTime() <= end.getTime()) {
        const key = isoDateKey(cursor);
        const list = map.get(key) ?? [];
        list.push(event);
        map.set(key, list);
        cursor = addDays(cursor, 1);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.start.getTime() - b.start.getTime());
    return map;
  });
  protected readonly _monthViews = computed(() => {
    const count = clamp(Math.floor(Number(this.numberOfMonths()) || 1), 1, 3);
    return Array.from({ length: count }, (_, index) => this._buildMonth(addMonths(this._visibleMonth(), index)));
  });
  protected readonly _weekdayLabels = computed(() => {
    const start = this.weekStartsOn();
    return Array.from({ length: 7 }, (_, index) => WEEKDAY_NAMES[(start + index) % 7]);
  });
  protected readonly _selectedEvents = computed(() => this._eventsForDay(isoDateKey(this._selectedDate())));
  protected readonly _selectedDateLabel = computed(() => dateLabel(this._selectedDate()));
  protected readonly _agendaEvents = computed(() => {
    const start = startOfDay(this._selectedDate());
    const days = clamp(Math.floor(Number(this.agendaDays()) || 14), 1, 90);
    const end = addDays(start, days - 1);
    return this._sortedEvents().filter((event) => event.end >= start && event.start <= end);
  });
  protected readonly _agendaGroups = computed(() => {
    const groups = new Map<string, { key: string; label: string; events: NormalizedEvent[] }>();
    for (const event of this._agendaEvents()) {
      const key = isoDateKey(event.start);
      const group = groups.get(key) ?? { key, label: dateLabel(event.start), events: [] };
      group.events.push(event);
      groups.set(key, group);
    }
    return [...groups.values()];
  });
  protected readonly _agendaRangeLabel = computed(() => {
    const start = this._selectedDate();
    const end = addDays(start, clamp(Math.floor(Number(this.agendaDays()) || 14), 1, 90) - 1);
    return `${dateLabel(start)} – ${dateLabel(end)}`;
  });
  protected readonly _detailEvent = computed(() => {
    const id = this._detailEventId();
    if (id) {
      const found = this._normalizedEvents().find((event) => event.id === id);
      if (found) return found;
    }
    const events = this._selectedEvents();
    return events.length ? events[0] : null;
  });
  protected readonly _gridTemplateColumns = computed(() => (this.showWeekNumber() ? '3rem repeat(7, minmax(0, 1fr))' : 'repeat(7, minmax(0, 1fr))'));

  protected setView(view: CalendarView): void {
    if (this.disabled()) return;
    this._viewOverride.set(view);
  }

  protected previousMonth(): void {
    if (this.disabled()) return;
    this._monthOverride.set(addMonths(this._visibleMonth(), -1));
  }

  protected nextMonth(): void {
    if (this.disabled()) return;
    this._monthOverride.set(addMonths(this._visibleMonth(), 1));
  }

  protected goToToday(): void {
    if (this.disabled()) return;
    const today = this._today();
    this._monthOverride.set(startOfMonth(today));
    this.selectDate(today);
  }

  protected selectDate(date: Date): void {
    if (this.disabled()) return;
    const selected = startOfDay(date);
    const events = this._eventsForDay(isoDateKey(selected));
    this._selectedOverride.set(selected);
    this._detailEventId.set(events[0]?.id ?? null);
    this.onDateSelect()?.(new Date(selected), events);
  }

  protected selectEvent(event: NormalizedEvent): void {
    if (this.disabled()) return;
    this._selectedOverride.set(startOfDay(event.start));
    this._monthOverride.set(startOfMonth(event.start));
    this._detailEventId.set(event.id);
    this.onEventClick()?.(event, event.start);
  }

  protected _eventsForDay(key: string): NormalizedEvent[] {
    return this._eventsByDay().get(key) ?? [];
  }

  protected _visibleEventsForDay(key: string): NormalizedEvent[] {
    return this._eventsForDay(key).slice(0, clamp(Math.floor(Number(this.maxEventBadges()) || 3), 1, 8));
  }

  protected _overflowCount(key: string): number {
    return Math.max(0, this._eventsForDay(key).length - clamp(Math.floor(Number(this.maxEventBadges()) || 3), 1, 8));
  }

  protected _dayAriaLabel(day: CalendarDay): string {
    const count = this._eventsForDay(day.key).length;
    const disabled = day.disabled ? ', unavailable' : '';
    return `${dateLabel(day.date)}${disabled}, ${count} event${count === 1 ? '' : 's'}`;
  }

  protected _weekTrack(week: CalendarDay[]): string {
    return week.map((day) => day.key).join('|');
  }

  protected _weekNumber(week: CalendarDay[]): number {
    return week[0]?.weekNumber ?? 0;
  }

  protected _eventColor(event: CalendarEvent): CalendarEventColorToken {
    return event.color ?? 'primary';
  }

  protected _badgeVariant(event: CalendarEvent): OobBadge['variant'] {
    if (event.badge?.variant) return event.badge.variant;
    switch (event.color) {
      case 'secondary':
      case 'accent':
      case 'muted':
      case 'warning':
      case 'chart-2':
      case 'chart-3':
      case 'chart-4':
      case 'chart-5':
        return 'secondary';
      case 'destructive':
        return 'destructive';
      default:
        return 'default';
    }
  }

  protected _eventDateLabel(event: NormalizedEvent): string {
    if (isSameDay(event.start, event.end)) return dateLabel(event.start);
    return `${dateLabel(event.start)} – ${dateLabel(event.end)}`;
  }

  protected _eventTimeLabel(event: CalendarEvent): string {
    if (event.allDay) return 'All day';
    if (event.startTime && event.endTime) return `${event.startTime} – ${event.endTime}`;
    if (event.startTime) return event.startTime;
    const start = parseDateOnly(event.date);
    if (!start || (start.getHours() === 0 && start.getMinutes() === 0)) return 'All day';
    const label = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(start);
    return event.endTime ? `${label} – ${event.endTime}` : label;
  }

  private _buildMonth(month: Date): CalendarMonth {
    const first = startOfMonth(month);
    const offset = (first.getDay() - this.weekStartsOn() + 7) % 7;
    const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const cells = this.fixedWeeks() ? 42 : Math.ceil((offset + daysInMonth) / 7) * 7;
    const start = addDays(first, -offset);
    const days = Array.from({ length: cells }, (_, index) => {
      const date = startOfDay(addDays(start, index));
      const inMonth = date.getMonth() === first.getMonth();
      return {
        key: isoDateKey(date),
        date,
        dayNumber: date.getDate(),
        inMonth,
        isToday: isSameDay(date, this._today()),
        isSelected: isSameDay(date, this._selectedDate()),
        disabled: this._isDateDisabled(date),
        weekNumber: weekNumber(date),
      };
    });
    const weeks: CalendarDay[][] = [];
    for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
    return { key: isoDateKey(first), label: monthLabel(first), weeks };
  }

  private _normalizeEvent(event: CalendarEvent, index: number): NormalizedEvent | null {
    const start = parseDateOnly(event.date);
    if (!start) return null;
    const end = parseDateOnly(event.endDate) ?? start;
    return {
      ...event,
      id: event.id ?? `${isoDateKey(start)}-${index}-${event.title ?? 'event'}`,
      start,
      end: end < start ? start : end,
    };
  }

  private _isDateDisabled(date: Date): boolean {
    const day = startOfDay(date);
    const today = this._today();
    if (this.disablePast() && day < today) return true;
    if (this.disableFuture() && day > today) return true;
    if (this.disableWeekends() && (day.getDay() === 0 || day.getDay() === 6)) return true;
    return this.dateDisabled()?.(new Date(day)) ?? false;
  }

  // ----------------------------------------------------------------------------
  // Date-picker state, derivations, and handlers (active when display !== 'events')
  // ----------------------------------------------------------------------------
  private readonly _host = inject(ElementRef<HTMLElement>);
  protected readonly _san = inject(DomSanitizer);
  private static _idSeq = 0;
  private readonly _uid = `oob-cal-${Calendar._idSeq++}`;

  /** `null` = uncontrolled & untouched (fall back to defaultValue); otherwise the user-set value. */
  private readonly _pickerValueOverride = signal<{ v: CalendarValue | undefined } | null>(null);
  private readonly _pickerMonthOverride = signal<Date | null>(null);
  private readonly _pickerFocus = signal<Date | null>(null);
  /** `null` = follow `defaultOpen`; otherwise the user-driven open state. */
  private readonly _openOverride = signal<boolean | null>(null);
  protected readonly _open = computed(() => this._openOverride() ?? this.defaultOpen());
  /** Editable input text while typing; `null` means "mirror the formatted value". */
  protected readonly _inputEdit = signal<string | null>(null);

  protected readonly _titleId = computed<string | null>(() => (this.title() ? `${this._uid}-title` : null));
  protected readonly _presetsLeft = computed(() => this.presetsPosition() !== 'bottom');

  protected readonly _pickerValue = computed<CalendarValue | undefined>(() => {
    const controlled = this.value();
    if (controlled !== undefined) return controlled;
    const override = this._pickerValueOverride();
    if (override) return override.v;
    return this.defaultValue();
  });

  private readonly _minDate = computed<Date | null>(() => {
    const month = parseDateOnly(this.startMonth()) ?? parseDateOnly(this.fromDate());
    if (month) return startOfMonth(month);
    const year = this.fromYear();
    if (year != null && Number.isFinite(Number(year))) return new Date(Number(year), 0, 1);
    return null;
  });
  private readonly _maxDate = computed<Date | null>(() => {
    const month = parseDateOnly(this.endMonth()) ?? parseDateOnly(this.toDate());
    if (month) return endOfMonth(month);
    const year = this.toYear();
    if (year != null && Number.isFinite(Number(year))) return new Date(Number(year), 11, 31);
    return null;
  });

  protected readonly _pickerVisibleMonth = computed(() => {
    const override = this._pickerMonthOverride();
    if (override) return startOfMonth(override);
    const explicit = parseDateOnly(this.defaultMonth()) ?? parseDateOnly(this.currentMonth());
    if (explicit) return startOfMonth(explicit);
    const fromValue = this._firstDateOf(this._pickerValue());
    if (fromValue) return startOfMonth(fromValue);
    const today = this._today();
    const min = this._minDate();
    if (min && today < startOfDay(min)) return startOfMonth(min);
    const max = this._maxDate();
    if (max && today > startOfDay(max)) return startOfMonth(max);
    return startOfMonth(today);
  });

  protected readonly _pickerMonths = computed<PickerMonth[]>(() => {
    const count = clamp(Math.floor(Number(this.numberOfMonths()) || 1), 1, 3);
    return Array.from({ length: count }, (_, index) => this._buildPickerMonth(addMonths(this._pickerVisibleMonth(), index)));
  });

  protected readonly _effectiveFocusDate = computed(() => {
    const focus = this._pickerFocus();
    if (focus) return startOfDay(focus);
    const visibleMonth = this._pickerVisibleMonth();
    const selected = this._firstDateOf(this._pickerValue());
    if (selected && sameMonth(selected, visibleMonth)) return startOfDay(selected);
    const today = this._today();
    if (sameMonth(today, visibleMonth)) return today;
    return startOfDay(visibleMonth);
  });

  protected readonly _pickerMonthLabel = computed(() => this._monthLabelLocalized(this._pickerVisibleMonth()));
  protected readonly _pickerMonthIndex = computed(() => this._pickerVisibleMonth().getMonth());
  protected readonly _pickerYear = computed(() => this._pickerVisibleMonth().getFullYear());

  protected readonly _monthNames = computed(() => {
    const locale = this.locale();
    return Array.from({ length: 12 }, (_, month) => {
      try {
        return new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(2020, month, 1));
      } catch {
        return new Date(2020, month, 1).toLocaleDateString(undefined, { month: 'long' });
      }
    });
  });

  protected readonly _yearOptions = computed(() => {
    const current = this._pickerYear();
    const min = this._minDate();
    const max = this._maxDate();
    const lo = Math.min(min ? min.getFullYear() : current - 10, current);
    const hi = Math.max(max ? max.getFullYear() : current + 10, current);
    const out: number[] = [];
    for (let year = lo; year <= hi; year++) out.push(year);
    return out;
  });

  protected readonly _prevDisabled = computed(() => {
    const min = this._minDate();
    if (!min) return false;
    return addMonths(this._pickerVisibleMonth(), -1).getTime() < startOfMonth(min).getTime();
  });
  protected readonly _nextDisabled = computed(() => {
    const max = this._maxDate();
    if (!max) return false;
    const count = clamp(Math.floor(Number(this.numberOfMonths()) || 1), 1, 3);
    const lastVisible = addMonths(this._pickerVisibleMonth(), count - 1);
    return addMonths(lastVisible, 1).getTime() > startOfMonth(max).getTime();
  });

  protected readonly _footerVisible = computed(() => {
    const footer = this.footer();
    return !!(footer.showToday || footer.showClear || footer.showApply);
  });

  protected readonly _hasValue = computed(() => {
    const value = this._pickerValue();
    if (!value) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (isDateRangeValue(value)) return !!value.from;
    return true;
  });
  protected readonly _triggerText = computed(() => {
    const formatted = this._formatValue(this._pickerValue());
    if (formatted) return formatted;
    const trigger = this.trigger();
    return trigger.placeholder || trigger.label || 'Pick a date';
  });
  protected readonly _triggerVariant = computed<CalendarButtonVariant>(() => this.trigger().variant ?? 'outline');
  protected readonly _triggerSize = computed<CalendarSize>(() => this.trigger().size ?? this.size());
  protected readonly _triggerIcon = computed<SafeHtml | null>(() => {
    const trigger = this.trigger();
    if (trigger.icon === false) return null;
    const svg = typeof trigger.icon === 'string' && trigger.icon.length > 0
      ? trigger.icon
      : this.mode() === 'range'
        ? PICKER_RANGE_ICON
        : PICKER_CALENDAR_ICON;
    return this._san.bypassSecurityTrustHtml(svg);
  });

  protected readonly _inputDisplay = computed(() => this._inputEdit() ?? this._formatValue(this._pickerValue()));

  protected _isFocusDay(day: PickerDay): boolean {
    return day.inMonth && isSameDay(day.date, this._effectiveFocusDate());
  }

  protected _pickerWeekTrack(week: PickerDay[]): string {
    return week.map((day) => day.key).join('|');
  }

  protected _pickerWeekNumber(week: PickerDay[]): number {
    return week[0]?.weekNumber ?? 0;
  }

  protected _pickerDayLabel(day: PickerDay): string {
    const parts: string[] = [this._dateLabelLocalized(day.date)];
    if (day.rangeStart) parts.push('range start');
    else if (day.rangeEnd) parts.push('range end');
    else if (day.selected) parts.push('selected');
    if (day.isToday) parts.push('today');
    if (day.disabled) parts.push('unavailable');
    return parts.join(', ');
  }

  protected _pickerPrev(): void {
    if (this.disabled() || this._prevDisabled()) return;
    this._pickerMonthOverride.set(addMonths(this._pickerVisibleMonth(), -1));
  }
  protected _pickerNext(): void {
    if (this.disabled() || this._nextDisabled()) return;
    this._pickerMonthOverride.set(addMonths(this._pickerVisibleMonth(), 1));
  }

  protected _onMonthSelect(event: Event): void {
    const month = Number((event.target as HTMLSelectElement).value);
    this._pickerMonthOverride.set(new Date(this._pickerYear(), month, 1));
  }
  protected _onYearSelect(event: Event): void {
    const year = Number((event.target as HTMLSelectElement).value);
    this._pickerMonthOverride.set(new Date(year, this._pickerMonthIndex(), 1));
  }

  protected _onPickerDayClick(day: PickerDay): void {
    if (this.disabled() || day.disabled) return;
    const date = startOfDay(day.date);
    const mode = this.mode();
    let next: CalendarValue | undefined;
    if (mode === 'single') {
      next = date;
    } else if (mode === 'multiple') {
      const current = this._pickerValue();
      const list = Array.isArray(current) ? current.map((d) => startOfDay(d)) : [];
      const index = list.findIndex((d) => isSameDay(d, date));
      if (index >= 0) {
        list.splice(index, 1);
      } else {
        list.push(date);
        const cap = Number(this.max());
        if (Number.isFinite(cap) && cap > 0 && list.length > cap) list.splice(0, list.length - cap);
      }
      list.sort((a, b) => a.getTime() - b.getTime());
      next = list;
    } else {
      const current = this._pickerValue();
      const range = isDateRangeValue(current) ? current : undefined;
      if (!range || !range.from || (range.from && range.to)) {
        next = { from: date, to: undefined };
      } else {
        const from = startOfDay(range.from);
        next = date < from ? { from: date, to: from } : { from, to: date };
      }
    }
    this._pickerFocus.set(date);
    if (!day.inMonth) this._pickerMonthOverride.set(startOfMonth(date));
    this._setPickerValue(next);
    const overlay = this.display() === 'popover' || this.display() === 'input';
    if (overlay && mode === 'single' && !this.footer().showApply) this._setOpen(false);
  }

  protected _onPickerDayKeydown(event: KeyboardEvent, day: PickerDay): void {
    const key = event.key;
    if (key === 'Escape') {
      if (this._open()) {
        event.preventDefault();
        this._setOpen(false);
      }
      return;
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      this._onPickerDayClick(day);
      return;
    }
    const rtl = this.dir() === 'rtl';
    const base = startOfDay(day.date);
    const offset = (base.getDay() - this.weekStartsOn() + 7) % 7;
    let target: Date | null = null;
    switch (key) {
      case 'ArrowLeft': target = addDays(base, rtl ? 1 : -1); break;
      case 'ArrowRight': target = addDays(base, rtl ? -1 : 1); break;
      case 'ArrowUp': target = addDays(base, -7); break;
      case 'ArrowDown': target = addDays(base, 7); break;
      case 'Home': target = addDays(base, -offset); break;
      case 'End': target = addDays(base, 6 - offset); break;
      case 'PageUp': target = addMonthsKeepDay(base, event.shiftKey ? -12 : -1); break;
      case 'PageDown': target = addMonthsKeepDay(base, event.shiftKey ? 12 : 1); break;
      default: return;
    }
    if (!target) return;
    event.preventDefault();
    const min = this._minDate();
    const max = this._maxDate();
    if (min && target < startOfDay(min)) target = startOfDay(min);
    if (max && target > startOfDay(max)) target = startOfDay(max);
    this._moveFocusTo(target);
  }

  protected _applyPreset(preset: CalendarPreset): void {
    if (this.disabled()) return;
    const value = typeof preset.value === 'function' ? (preset.value as () => CalendarValue)() : preset.value;
    const first = this._firstDateOf(value);
    if (first) {
      this._pickerFocus.set(first);
      this._pickerMonthOverride.set(startOfMonth(first));
    }
    this._setPickerValue(value);
  }

  protected _footerToday(): void {
    if (this.disabled()) return;
    const today = this._today();
    const mode = this.mode();
    const value: CalendarValue = mode === 'single' ? today : mode === 'multiple' ? [today] : { from: today, to: today };
    this._pickerFocus.set(today);
    this._pickerMonthOverride.set(startOfMonth(today));
    this._setPickerValue(value);
  }
  protected _footerClear(): void {
    if (this.disabled()) return;
    this._inputEdit.set(null);
    this._setPickerValue(undefined);
  }
  protected _footerApply(): void {
    if (this.disabled()) return;
    if (this.display() === 'popover' || this.display() === 'input') this._setOpen(false);
  }

  protected _onInputType(event: Event): void {
    this._inputEdit.set((event.target as HTMLInputElement).value);
  }
  protected _commitInput(): void {
    const text = (this._inputEdit() ?? '').trim();
    this._inputEdit.set(null);
    if (!text) {
      this._setPickerValue(undefined);
      return;
    }
    const parsed = parseDateOnly(text);
    if (!parsed) return;
    const date = startOfDay(parsed);
    const mode = this.mode();
    const value: CalendarValue = mode === 'single' ? date : mode === 'multiple' ? [date] : { from: date, to: undefined };
    this._pickerFocus.set(date);
    this._pickerMonthOverride.set(startOfMonth(date));
    this._setPickerValue(value);
  }

  protected _toggleOpen(): void {
    if (this.disabled()) return;
    this._setOpen(!this._open());
  }

  @HostListener('document:click', ['$event'])
  protected _onDocumentClick(event: MouseEvent): void {
    if (!this._open()) return;
    if (!this._host.nativeElement.contains(event.target as Node)) this._setOpen(false);
  }

  @HostListener('document:keydown.escape')
  protected _onDocumentEscape(): void {
    if (this._open()) this._setOpen(false);
  }

  private _setOpen(next: boolean): void {
    if (this._open() === next) return;
    this._openOverride.set(next);
    this.openChange.emit(next);
    if (next) this._queueFocus(isoDateKey(this._effectiveFocusDate()));
  }

  private _setPickerValue(value: CalendarValue | undefined): void {
    if (this.value() === undefined) this._pickerValueOverride.set({ v: value });
    this._inputEdit.set(null);
    this.valueChange.emit(value);
  }

  private _moveFocusTo(target: Date): void {
    this._pickerFocus.set(target);
    const targetKey = isoDateKey(startOfMonth(target));
    const visible = this._pickerMonths().some((month) => month.key === targetKey);
    if (!visible) this._pickerMonthOverride.set(startOfMonth(target));
    this._queueFocus(isoDateKey(target));
  }

  private _queueFocus(key: string): void {
    if (typeof requestAnimationFrame === 'undefined') return;
    requestAnimationFrame(() => {
      const element = this._host.nativeElement.querySelector(`[data-pickerday="${key}"]`) as HTMLElement | null;
      element?.focus();
    });
  }

  private _firstDateOf(value: CalendarValue | undefined): Date | null {
    if (!value) return null;
    if (value instanceof Date) return startOfDay(value);
    if (Array.isArray(value)) return value.length ? startOfDay(value[0]) : null;
    if (value.from) return startOfDay(value.from);
    return null;
  }

  private _buildPickerMonth(month: Date): PickerMonth {
    const first = startOfMonth(month);
    const offset = (first.getDay() - this.weekStartsOn() + 7) % 7;
    const daysInMonth = endOfMonth(first).getDate();
    const cells = this.fixedWeeks() ? 42 : Math.ceil((offset + daysInMonth) / 7) * 7;
    const start = addDays(first, -offset);
    const value = this._pickerValue();
    const mode = this.mode();
    const days = Array.from({ length: cells }, (_, index) => {
      const date = startOfDay(addDays(start, index));
      const flags = this._selectionFlags(date, value, mode);
      return {
        key: isoDateKey(date),
        date,
        dayNumber: date.getDate(),
        inMonth: date.getMonth() === first.getMonth(),
        isToday: isSameDay(date, this._today()),
        disabled: this._pickerDateDisabled(date),
        weekNumber: weekNumber(date),
        ...flags,
      };
    });
    const weeks: PickerDay[][] = [];
    for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
    return { key: isoDateKey(first), label: this._monthLabelLocalized(first), weeks };
  }

  private _selectionFlags(
    date: Date,
    value: CalendarValue | undefined,
    mode: CalendarPickerMode,
  ): { selected: boolean; rangeStart: boolean; rangeEnd: boolean; rangeMiddle: boolean } {
    const none = { selected: false, rangeStart: false, rangeEnd: false, rangeMiddle: false };
    if (!value) return none;
    if (mode === 'single') {
      return value instanceof Date && isSameDay(date, value) ? { ...none, selected: true } : none;
    }
    if (mode === 'multiple') {
      return Array.isArray(value) && value.some((d) => isSameDay(date, d)) ? { ...none, selected: true } : none;
    }
    if (!isDateRangeValue(value)) return none;
    const from = value.from ? startOfDay(value.from) : undefined;
    const to = value.to ? startOfDay(value.to) : undefined;
    const isStart = !!from && isSameDay(date, from);
    const isEnd = !!to && isSameDay(date, to);
    const isMiddle = !!from && !!to && date > from && date < to;
    return { selected: isStart || isEnd, rangeStart: isStart, rangeEnd: isEnd, rangeMiddle: isMiddle };
  }

  private _pickerDateDisabled(date: Date): boolean {
    const day = startOfDay(date);
    const min = this._minDate();
    if (min && day < startOfDay(min)) return true;
    const max = this._maxDate();
    if (max && day > startOfDay(max)) return true;
    if (this.disablePast() && day < this._today()) return true;
    if (this.disableFuture() && day > this._today()) return true;
    if (this.disableWeekends() && (day.getDay() === 0 || day.getDay() === 6)) return true;
    if (this.dateDisabled()?.(new Date(day))) return true;
    return this._matchDisabled(day, this.disabledDates());
  }

  private _matchDisabled(day: Date, matcher: CalendarDisabledDates | undefined): boolean {
    if (!matcher) return false;
    const list = Array.isArray(matcher) ? matcher : [matcher];
    return list.some((entry) => this._matchOne(day, entry));
  }

  private _matchOne(day: Date, matcher: CalendarDateMatcher): boolean {
    if (typeof matcher === 'function') return !!matcher(new Date(day));
    if (matcher instanceof Date) return isSameDay(day, startOfDay(matcher));
    if (typeof matcher === 'string') {
      const parsed = parseDateOnly(matcher);
      return parsed ? isSameDay(day, parsed) : false;
    }
    if ('dayOfWeek' in matcher) return matcher.dayOfWeek.includes(day.getDay());
    if ('before' in matcher) {
      const parsed = parseDateOnly(matcher.before);
      return parsed ? day < startOfDay(parsed) : false;
    }
    if ('after' in matcher) {
      const parsed = parseDateOnly(matcher.after);
      return parsed ? day > startOfDay(parsed) : false;
    }
    const from = parseDateOnly(matcher.from);
    const to = parseDateOnly(matcher.to);
    if (from && to) return day >= startOfDay(from) && day <= startOfDay(to);
    if (from) return day >= startOfDay(from);
    if (to) return day <= startOfDay(to);
    return false;
  }

  private _formatValue(value: CalendarValue | undefined): string {
    const locale = this.locale();
    if (!value) return '';
    if (value instanceof Date) return formatDateLocalized(value, locale);
    if (Array.isArray(value)) {
      if (value.length === 0) return '';
      if (value.length === 1) return formatDateLocalized(value[0], locale);
      if (value.length === 2) return `${formatDateLocalized(value[0], locale)}, ${formatDateLocalized(value[1], locale)}`;
      return `${formatDateLocalized(value[0], locale)} +${value.length - 1} more`;
    }
    if (value.from && value.to) return `${formatDateLocalized(value.from, locale)} – ${formatDateLocalized(value.to, locale)}`;
    if (value.from) return formatDateLocalized(value.from, locale);
    return '';
  }

  private _monthLabelLocalized(date: Date): string {
    const locale = this.locale();
    try {
      return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(date);
    } catch {
      return monthLabel(date);
    }
  }

  private _dateLabelLocalized(date: Date): string {
    const locale = this.locale();
    try {
      return new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date);
    } catch {
      return dateLabel(date);
    }
  }
}
