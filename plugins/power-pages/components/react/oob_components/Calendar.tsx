import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { DateRange, Matcher, Locale } from "react-day-picker";
import { Calendar as ShadCalendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn, type OOBStyle } from "@/lib/utils";
import {
  CalendarIcon as CalendarLucide,
  CalendarRange,
  Clock,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type CalendarMode = "single" | "multiple" | "range";
type CalendarDisplay = "inline" | "popover" | "input" | "card";
type CalendarSize = "sm" | "default" | "lg";
type CalendarCaptionLayout =
  | "label"
  | "dropdown"
  | "dropdown-months"
  | "dropdown-years";
type CalendarButtonVariant =
  | "default"
  | "outline"
  | "ghost"
  | "secondary"
  | "destructive"
  | "link";
type CalendarEventColorToken =
  | "primary"
  | "secondary"
  | "accent"
  | "destructive"
  | "muted"
  | "info"
  | "success"
  | "warning"
  | "chart-1"
  | "chart-2"
  | "chart-3"
  | "chart-4"
  | "chart-5";

export type CalendarEvent = {
  id?: string;
  date: Date | string;
  title?: string;
  description?: string;
  /**
   * Visual badge color. Use a finite token name; passing a class via
   * `badgeClassName` lets you override the painted swatch entirely.
   */
  color?: CalendarEventColorToken;
  badgeClassName?: string;
  meta?: unknown;
};

export type CalendarTimeOptions = {
  enabled?: boolean;
  hourCycle?: 12 | 24;
  step?: 5 | 10 | 15 | 30 | 60;
  defaultTime?: string;
  label?: string;
  minTime?: string;
  maxTime?: string;
};

export type CalendarBookingSlot = {
  id?: string;
  time: string;
  label?: string;
  durationMinutes?: number;
  disabled?: boolean;
  badge?: string;
};

export type CalendarBookingOptions = {
  slots?: CalendarBookingSlot[];
  slotsByDate?: Record<string, CalendarBookingSlot[]>;
  loadSlotsForDate?: (date: Date) => CalendarBookingSlot[] | Promise<CalendarBookingSlot[]>;
  selectedSlotId?: string;
  defaultSelectedSlotId?: string;
  onSlotSelect?: (slot: CalendarBookingSlot, date: Date) => void;
  emptyMessage?: string;
  loadingMessage?: string;
  title?: string;
  description?: string;
  position?: "right" | "bottom";
  showDuration?: boolean;
};

export type CalendarFooterAction = {
  showToday?: boolean;
  todayLabel?: string;
  onTodayClick?: (today: Date) => void;
  showClear?: boolean;
  clearLabel?: string;
  onClear?: () => void;
  showApply?: boolean;
  applyLabel?: string;
  onApply?: () => void;
  custom?: React.ReactNode;
};

export type CalendarTriggerOptions = {
  label?: string;
  placeholder?: string;
  icon?: React.ComponentType<{ className?: string }> | false;
  variant?: CalendarButtonVariant;
  size?: CalendarSize;
  className?: string;
  asChild?: boolean;
  fullWidth?: boolean;
};

type DayPickerClassNamesMap = Record<string, string>;

interface OOBCalendarBaseProps {
  display?: CalendarDisplay;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;

  /** Disables the whole control (trigger / input / inline grid). */
  disabled?: boolean;

  trigger?: CalendarTriggerOptions;

  title?: string;
  description?: string;

  numberOfMonths?: number;
  captionLayout?: CalendarCaptionLayout;
  navButtonVariant?: CalendarButtonVariant;

  defaultMonth?: Date;
  month?: Date;
  onMonthChange?: (month: Date) => void;

  showOutsideDays?: boolean;
  showWeekNumber?: boolean;
  weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  fixedWeeks?: boolean;

  /** Date-level matcher (RDP `disabled`). Whole-control disable lives on `disabled` above. */
  disabledDates?: Matcher | Matcher[];

  /** RDP v9 navigation bounds. */
  startMonth?: Date;
  endMonth?: Date;

  /** Legacy aliases for `startMonth`/`endMonth` (RDP v8 naming). */
  fromDate?: Date;
  toDate?: Date;
  fromYear?: number;
  toYear?: number;

  disablePast?: boolean;
  disableFuture?: boolean;
  disableWeekends?: boolean;

  locale?: Locale;
  dir?: "ltr" | "rtl";

  events?: CalendarEvent[];
  maxEventBadges?: number;
  onEventDateClick?: (date: Date, events: CalendarEvent[]) => void;

  /**
   * Input-display parser. Receives raw text and must return a value that
   * matches the active `mode` — `Date` for single, `Date[]` for multiple,
   * `DateRange` for range — or `null` if the text can't be parsed.
   */
  parseInput?: (text: string) => Date | Date[] | DateRange | null;
  inputValue?: string;
  defaultInputValue?: string;
  onInputValueChange?: (text: string) => void;
  onInputParseError?: (text: string) => void;

  isLoading?: boolean;
  loadingMessage?: string;

  className?: string;
  style?: OOBStyle;
  calendarClassName?: string;
  popoverClassName?: string;
  cardClassName?: string;
  triggerClassName?: string;
  inputClassName?: string;

  /** Escape hatch: forwarded to react-day-picker `classNames` (cell width, day shape, etc.). */
  classNames?: DayPickerClassNamesMap;

  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";

  topContent?: React.ReactNode;
  bottomContent?: React.ReactNode;

  ariaLabel?: string;
  ariaLabelledBy?: string;

  surface?: "flat" | "card" | "glass";
}

export interface OOBCalendarSingleProps extends OOBCalendarBaseProps {
  mode?: "single";
  value?: Date;
  defaultValue?: Date;
  onChange?: (value: Date | undefined) => void;
  presets?: Array<{ label: string; value: Date | (() => Date) }>;
  presetsPosition?: "left" | "bottom";
  presetsLabel?: string;
  withTime?: boolean | CalendarTimeOptions;
  booking?: CalendarBookingOptions;
  footer?: CalendarFooterAction;
  formatValue?: (value: Date | undefined) => string;
}

export interface OOBCalendarMultipleProps extends OOBCalendarBaseProps {
  mode: "multiple";
  value?: Date[];
  defaultValue?: Date[];
  onChange?: (value: Date[] | undefined) => void;
  presets?: Array<{ label: string; value: Date[] | (() => Date[]) }>;
  presetsPosition?: "left" | "bottom";
  presetsLabel?: string;
  footer?: CalendarFooterAction;
  formatValue?: (value: Date[] | undefined) => string;
  /** Cap on how many dates the user can select; ignored when 0/undefined. */
  max?: number;
}

export interface OOBCalendarRangeProps extends OOBCalendarBaseProps {
  mode: "range";
  value?: DateRange;
  defaultValue?: DateRange;
  onChange?: (value: DateRange | undefined) => void;
  presets?: Array<{ label: string; value: DateRange | (() => DateRange) }>;
  presetsPosition?: "left" | "bottom";
  presetsLabel?: string;
  withTime?: boolean | CalendarTimeOptions;
  minRangeDays?: number;
  maxRangeDays?: number;
  footer?: CalendarFooterAction;
  formatValue?: (value: DateRange | undefined) => string;
}

export type OOBCalendarProps =
  | OOBCalendarSingleProps
  | OOBCalendarMultipleProps
  | OOBCalendarRangeProps;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateOnly(input: Date | string | undefined): Date | undefined {
  if (!input) return undefined;
  if (input instanceof Date) {
    return isNaN(input.getTime()) ? undefined : input;
  }
  if (typeof input !== "string") return undefined;
  if (ISO_DATE_RE.test(input)) {
    const [y, m, d] = input.split("-").map((p) => Number(p));
    return new Date(y, m - 1, d);
  }
  const parsed = new Date(input);
  return isNaN(parsed.getTime()) ? undefined : parsed;
}

function startOfDay(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
}

function isoDateKey(d: Date | undefined): string {
  if (!d) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatDateLocal(d: Date | undefined, locale?: string | Locale): string {
  if (!d) return "";
  const code =
    typeof locale === "string"
      ? locale
      : (locale as Locale | undefined)?.code ?? undefined;
  try {
    return new Intl.DateTimeFormat(code, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}

function resolveTimeOptions(
  withTime: boolean | CalendarTimeOptions | undefined,
): CalendarTimeOptions | null {
  if (!withTime) return null;
  if (withTime === true) return { enabled: true };
  if (withTime.enabled === false) return null;
  return { enabled: true, ...withTime };
}

function parseTimeString(t: string | undefined): { h: number; m: number } | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})(?:\s*(am|pm|AM|PM))?$/.exec(t.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, m: min };
}

function applyTimeToDate(date: Date, h: number, min: number): Date;
function applyTimeToDate(date: Date | undefined, h: number, min: number): Date | undefined;
function applyTimeToDate(
  date: Date | undefined,
  h: number,
  min: number,
): Date | undefined {
  if (!date) return date;
  const out = new Date(date);
  out.setHours(h, min, 0, 0);
  return out;
}

function isDateRange(v: unknown): v is DateRange {
  return (
    typeof v === "object" &&
    v !== null &&
    !(v instanceof Date) &&
    "from" in (v as Record<string, unknown>)
  );
}

function mergeDisabledMatchers(
  disabledDates: Matcher | Matcher[] | undefined,
  disablePast: boolean | undefined,
  disableFuture: boolean | undefined,
  disableWeekends: boolean | undefined,
): Matcher | Matcher[] | undefined {
  const acc: Matcher[] = [];
  if (Array.isArray(disabledDates)) {
    acc.push(...disabledDates);
  } else if (disabledDates !== undefined) {
    acc.push(disabledDates);
  }
  if (disablePast) {
    const today = startOfDay(new Date());
    acc.push({ before: today } as Matcher);
  }
  if (disableFuture) {
    const today = startOfDay(new Date());
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    acc.push({ after: today } as Matcher);
  }
  if (disableWeekends) {
    acc.push({ dayOfWeek: [0, 6] } as Matcher);
  }
  if (acc.length === 0) return undefined;
  if (acc.length === 1) return acc[0];
  return acc;
}

function buildEventBuckets(
  events: CalendarEvent[] | undefined,
): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  if (!events) return map;
  for (const e of events) {
    const d = parseDateOnly(e.date);
    if (!d) continue;
    const key = isoDateKey(d);
    const list = map.get(key) ?? [];
    list.push(e);
    map.set(key, list);
  }
  return map;
}

function eventColorClass(color: CalendarEventColorToken | undefined): string {
  switch (color) {
    case "primary":     return "bg-primary";
    case "secondary":   return "bg-secondary";
    case "accent":      return "bg-accent";
    case "destructive": return "bg-destructive";
    case "muted":       return "bg-muted-foreground/60";
    case "info":        return "bg-[hsl(var(--chart-1))]";
    case "success":     return "bg-[hsl(var(--chart-2))]";
    case "warning":     return "bg-[hsl(var(--chart-4))]";
    case "chart-1":     return "bg-[hsl(var(--chart-1))]";
    case "chart-2":     return "bg-[hsl(var(--chart-2))]";
    case "chart-3":     return "bg-[hsl(var(--chart-3))]";
    case "chart-4":     return "bg-[hsl(var(--chart-4))]";
    case "chart-5":     return "bg-[hsl(var(--chart-5))]";
    default:            return "bg-primary";
  }
}

function formatRangeLabel(r: DateRange | undefined, locale?: string | Locale): string {
  if (!r || !r.from) return "";
  const from = formatDateLocal(r.from, locale);
  if (!r.to) return from;
  return `${from} – ${formatDateLocal(r.to, locale)}`;
}

function defaultFormatValue(
  mode: CalendarMode,
  value: Date | Date[] | DateRange | undefined,
  locale?: string | Locale,
  withTime?: boolean,
): string {
  if (mode === "single") {
    const d = value as Date | undefined;
    if (!d) return "";
    const base = formatDateLocal(d, locale);
    if (!withTime) return base;
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    return `${base} ${h}:${m}`;
  }
  if (mode === "multiple") {
    const arr = (value as Date[] | undefined) ?? [];
    if (arr.length === 0) return "";
    if (arr.length === 1) return formatDateLocal(arr[0], locale);
    if (arr.length === 2) {
      return `${formatDateLocal(arr[0], locale)}, ${formatDateLocal(arr[1], locale)}`;
    }
    return `${formatDateLocal(arr[0], locale)} +${arr.length - 1} more`;
  }
  if (mode === "range") {
    return formatRangeLabel(value as DateRange | undefined, locale);
  }
  return "";
}

function rangeDurationDays(r: DateRange | undefined): number {
  if (!r?.from || !r?.to) return 0;
  const a = startOfDay(r.from).getTime();
  const b = startOfDay(r.to).getTime();
  return Math.round((b - a) / 86_400_000) + 1;
}

function buildHourOptions(hourCycle: 12 | 24): number[] {
  if (hourCycle === 12) return Array.from({ length: 12 }, (_, i) => (i === 0 ? 12 : i));
  return Array.from({ length: 24 }, (_, i) => i);
}

function buildMinuteOptions(step: number): number[] {
  const safeStep = step >= 1 && step <= 60 ? step : 5;
  const out: number[] = [];
  for (let m = 0; m < 60; m += safeStep) out.push(m);
  return out;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

// ---------------------------------------------------------------------------
// TimeInputControl
// ---------------------------------------------------------------------------

function TimeInputControl({
  value,
  onChange,
  hourCycle = 24,
  step = 5,
  disabled,
  label,
  minTime,
  maxTime,
}: {
  value: Date | undefined;
  onChange: (h: number, m: number) => void;
  hourCycle?: 12 | 24;
  step?: number;
  disabled?: boolean;
  label?: string;
  minTime?: string;
  maxTime?: string;
}): React.ReactElement {
  const fallback = value ?? new Date();
  const hours = fallback.getHours();
  const minutes = fallback.getMinutes();

  const hourOptions = useMemo(() => buildHourOptions(hourCycle), [hourCycle]);
  const minuteOptions = useMemo(() => buildMinuteOptions(step), [step]);

  const minBound = parseTimeString(minTime);
  const maxBound = parseTimeString(maxTime);

  function isHourAllowed(h24: number): boolean {
    if (minBound && h24 < minBound.h) return false;
    if (maxBound && h24 > maxBound.h) return false;
    return true;
  }

  function isMinuteAllowed(h24: number, m: number): boolean {
    if (minBound && h24 === minBound.h && m < minBound.m) return false;
    if (maxBound && h24 === maxBound.h && m > maxBound.m) return false;
    return true;
  }

  const ampm: "AM" | "PM" = hours >= 12 ? "PM" : "AM";
  const displayHour = hourCycle === 12 ? ((hours % 12) === 0 ? 12 : hours % 12) : hours;

  function handleHour(next: number) {
    let h24 = next;
    if (hourCycle === 12) {
      h24 = ampm === "PM" ? (next === 12 ? 12 : next + 12) : (next === 12 ? 0 : next);
    }
    onChange(h24, minutes);
  }

  function handleMinute(next: number) {
    onChange(hours, next);
  }

  function handleAmPm(next: "AM" | "PM") {
    let h24 = hours;
    if (next === "PM" && hours < 12) h24 = hours + 12;
    if (next === "AM" && hours >= 12) h24 = hours - 12;
    onChange(h24, minutes);
  }

  const triggerCls = "h-8 w-[64px] px-2 text-sm";

  return (
    <div className="flex flex-col gap-1.5">
      {label ? (
        <Label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </Label>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Select
          value={String(displayHour)}
          onValueChange={(v) => handleHour(Number(v))}
          disabled={disabled}
        >
          <SelectTrigger className={triggerCls} aria-label="Hour">
            <SelectValue placeholder="HH" />
          </SelectTrigger>
          <SelectContent>
            {hourOptions.map((h) => {
              const h24 = hourCycle === 12
                ? (ampm === "PM" ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h))
                : h;
              return (
                <SelectItem
                  key={`h-${h}`}
                  value={String(h)}
                  disabled={!isHourAllowed(h24)}
                >
                  {hourCycle === 24 ? pad2(h) : String(h)}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        <span className="select-none text-sm text-muted-foreground" aria-hidden="true">:</span>
        <Select
          value={String(minutes)}
          onValueChange={(v) => handleMinute(Number(v))}
          disabled={disabled}
        >
          <SelectTrigger className={triggerCls} aria-label="Minute">
            <SelectValue placeholder="MM" />
          </SelectTrigger>
          <SelectContent>
            {minuteOptions.map((m) => (
              <SelectItem
                key={`m-${m}`}
                value={String(m)}
                disabled={!isMinuteAllowed(hours, m)}
              >
                {pad2(m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hourCycle === 12 ? (
          <Select
            value={ampm}
            onValueChange={(v) => handleAmPm(v as "AM" | "PM")}
            disabled={disabled}
          >
            <SelectTrigger className={cn(triggerCls, "w-[64px]")} aria-label="AM or PM">
              <SelectValue placeholder="AM" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="AM">AM</SelectItem>
              <SelectItem value="PM">PM</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PresetsPanel
// ---------------------------------------------------------------------------

function PresetsPanel<T>({
  presets,
  label,
  orientation,
  onSelect,
  className,
}: {
  presets: Array<{ label: string; value: T | (() => T) }>;
  label?: string;
  orientation: "vertical" | "horizontal";
  onSelect: (value: T) => void;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        orientation === "vertical"
          ? "flex flex-row flex-wrap gap-1.5 border-b border-border pb-2 md:flex-col md:flex-nowrap md:border-b-0 md:border-r md:pb-0 md:pr-3 md:min-w-[140px]"
          : "flex flex-wrap items-center gap-1.5 border-t border-border pt-2 mt-2",
        className,
      )}
    >
      {label ? (
        <p
          className={cn(
            "text-xs font-medium uppercase tracking-wide text-muted-foreground",
            orientation === "vertical"
              ? "hidden basis-full md:block md:px-1 md:pb-0.5"
              : "px-1 pb-0.5",
          )}
        >
          {label}
        </p>
      ) : null}
      {presets.map((p, i) => (
        <Button
          key={`${p.label}-${i}`}
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "justify-start font-normal",
            orientation === "vertical"
              ? "h-7 px-2.5 md:h-9 md:w-full md:px-3"
              : "h-7 px-2.5",
          )}
          onClick={() => {
            const resolved = typeof p.value === "function" ? (p.value as () => T)() : p.value;
            onSelect(resolved);
          }}
        >
          {p.label}
        </Button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// BookingPanel
// ---------------------------------------------------------------------------

function BookingPanel({
  date,
  options,
  disabled,
}: {
  date: Date | undefined;
  options: CalendarBookingOptions;
  disabled?: boolean;
}): React.ReactElement {
  const [internalSlotId, setInternalSlotId] = useState<string | undefined>(
    options.defaultSelectedSlotId,
  );
  const isControlled = options.selectedSlotId !== undefined;
  const slotId = isControlled ? options.selectedSlotId : internalSlotId;

  const [asyncSlots, setAsyncSlots] = useState<CalendarBookingSlot[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!date || !options.loadSlotsForDate) {
      setAsyncSlots(null);
      return;
    }
    setLoading(true);
    Promise.resolve(options.loadSlotsForDate(date))
      .then((s) => {
        if (!cancelled) setAsyncSlots(Array.isArray(s) ? s : []);
      })
      .catch(() => {
        if (!cancelled) setAsyncSlots([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [date, options.loadSlotsForDate]);

  const slotsForDate: CalendarBookingSlot[] = useMemo(() => {
    if (options.loadSlotsForDate) return asyncSlots ?? [];
    if (options.slotsByDate && date) {
      return options.slotsByDate[isoDateKey(date)] ?? [];
    }
    return options.slots ?? [];
  }, [asyncSlots, options.slots, options.slotsByDate, options.loadSlotsForDate, date]);

  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        options.position === "bottom"
          ? "border-t border-border pt-3 mt-2"
          : "border-t border-border pt-3 mt-2 md:border-t-0 md:border-l md:pt-0 md:mt-0 md:pl-3 md:min-w-[180px] md:max-h-[320px] md:overflow-auto",
      )}
      role="listbox"
      aria-label={options.title ?? "Available time slots"}
    >
      {options.title ? (
        <p className="text-sm font-medium text-foreground">{options.title}</p>
      ) : null}
      {options.description ? (
        <p className="text-xs text-muted-foreground">{options.description}</p>
      ) : null}
      {!date ? (
        <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Select a date to see available times.
        </p>
      ) : loading ? (
        <>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          {options.loadingMessage ? (
            <p className="text-xs text-muted-foreground">{options.loadingMessage}</p>
          ) : null}
        </>
      ) : slotsForDate.length === 0 ? (
        <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {options.emptyMessage ?? "No available times for this date."}
        </p>
      ) : (
        <div
          className={cn(
            options.position === "bottom"
              ? "grid grid-cols-3 gap-1.5 sm:grid-cols-4"
              : "grid grid-cols-2 gap-1.5",
          )}
        >
          {slotsForDate.map((slot, i) => {
            const id = slot.id ?? `${slot.time}-${i}`;
            const isSelected = slotId === id;
            return (
              <Button
                key={id}
                type="button"
                size="sm"
                variant={isSelected ? "default" : "outline"}
                disabled={disabled || slot.disabled}
                role="option"
                aria-selected={isSelected}
                className="h-8 justify-center font-normal"
                onClick={() => {
                  if (!isControlled) setInternalSlotId(id);
                  options.onSlotSelect?.(slot, date);
                }}
              >
                <span className="flex flex-col items-center leading-tight">
                  <span>{slot.label ?? slot.time}</span>
                  {options.showDuration && slot.durationMinutes ? (
                    <span className="text-[10px] text-muted-foreground">
                      {slot.durationMinutes} min
                    </span>
                  ) : null}
                </span>
                {slot.badge ? (
                  <Badge variant="secondary" className="ml-1.5 h-4 px-1 text-[10px]">
                    {slot.badge}
                  </Badge>
                ) : null}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Day cell renderer (event badges + click bridge)
// ---------------------------------------------------------------------------

function buildDayButtonComponent(
  eventBuckets: Map<string, CalendarEvent[]>,
  maxBadges: number,
  onEventDateClick: ((date: Date, events: CalendarEvent[]) => void) | undefined,
) {
  return function CalendarDayButton(props: {
    day: { date: Date };
    modifiers: Record<string, boolean>;
    className?: string;
    children?: React.ReactNode;
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  } & React.ButtonHTMLAttributes<HTMLButtonElement>): React.ReactElement {
    const { day, modifiers, className, children, onClick, ...rest } = props;
    const key = isoDateKey(day.date);
    const events = eventBuckets.get(key) ?? [];
    const badges = events.slice(0, maxBadges);
    const overflow = events.length > maxBadges ? events.length - maxBadges : 0;
    const isSelected =
      modifiers.selected ||
      modifiers.range_start ||
      modifiers.range_end ||
      modifiers.range_middle;
    const isOutside = modifiers.outside;
    return (
      <button
        type="button"
        data-day={day.date.toLocaleDateString()}
        data-selected-single={
          modifiers.selected &&
          !modifiers.range_start &&
          !modifiers.range_end &&
          !modifiers.range_middle
        }
        data-range-start={modifiers.range_start}
        data-range-end={modifiers.range_end}
        data-range-middle={modifiers.range_middle}
        aria-describedby={
          events.length > 0 ? `oob-cal-event-${key}` : undefined
        }
        className={cn(
          "data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground",
          "data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground",
          "data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground",
          "data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground",
          "group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-ring/50",
          "flex w-8 h-8 flex-col items-center justify-center gap-0.5 rounded-md text-sm font-normal",
          "transition-colors hover:bg-accent hover:text-accent-foreground",
          "group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:ring-[3px]",
          "data-[range-start=true]:rounded-l-md data-[range-end=true]:rounded-r-md data-[range-middle=true]:rounded-none",
          "data-[selected-single=true]:forced-colors:outline data-[selected-single=true]:forced-colors:outline-2 data-[selected-single=true]:forced-colors:outline-[Highlight]",
          "data-[range-start=true]:forced-colors:outline data-[range-start=true]:forced-colors:outline-2 data-[range-start=true]:forced-colors:outline-[Highlight]",
          "data-[range-end=true]:forced-colors:outline data-[range-end=true]:forced-colors:outline-2 data-[range-end=true]:forced-colors:outline-[Highlight]",
          "data-[range-middle=true]:forced-colors:border-y data-[range-middle=true]:forced-colors:border-[Highlight]",
          isOutside && "text-muted-foreground",
          className,
        )}
        onClick={(e) => {
          onClick?.(e);
          if (events.length > 0 && onEventDateClick) {
            onEventDateClick(day.date, events);
          }
        }}
        {...rest}
      >
        <span className="leading-none">{children}</span>
        {events.length > 0 ? (
          <span
            id={`oob-cal-event-${key}`}
            className="flex items-center gap-0.5"
            aria-label={`${events.length} event${events.length === 1 ? "" : "s"}`}
          >
            {badges.map((ev, i) => (
              <span
                key={ev.id ?? `${key}-${i}`}
                className={cn(
                  "block h-1 w-1 rounded-full",
                  ev.badgeClassName ?? eventColorClass(ev.color),
                  isSelected && !ev.badgeClassName && "bg-primary-foreground/90",
                )}
              />
            ))}
            {overflow > 0 ? (
              <span
                className={cn(
                  "ml-0.5 text-[8px] leading-none text-muted-foreground",
                  isSelected && "text-primary-foreground/90",
                )}
              >
                +{overflow}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    );
  };
}

// ---------------------------------------------------------------------------
// CalendarBody (shared inline render — used by inline, card, popover, input)
// ---------------------------------------------------------------------------

type AnyValue = Date | Date[] | DateRange | undefined;

interface CalendarBodyProps {
  mode: CalendarMode;
  value: AnyValue;
  onChange: (next: AnyValue) => void;

  numberOfMonths?: number;
  captionLayout?: CalendarCaptionLayout;
  navButtonVariant?: CalendarButtonVariant;
  defaultMonth?: Date;
  month?: Date;
  onMonthChange?: (month: Date) => void;
  showOutsideDays?: boolean;
  showWeekNumber?: boolean;
  weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  fixedWeeks?: boolean;
  disabledMatcher?: Matcher | Matcher[];
  startMonth?: Date;
  endMonth?: Date;
  locale?: Locale;
  dir?: "ltr" | "rtl";
  events?: CalendarEvent[];
  maxEventBadges: number;
  onEventDateClick?: (date: Date, events: CalendarEvent[]) => void;
  calendarClassName?: string;
  classNamesOverride?: DayPickerClassNamesMap;
  disabled?: boolean;
}

function CalendarBody(props: CalendarBodyProps): React.ReactElement {
  const eventBuckets = useMemo(
    () => buildEventBuckets(props.events),
    [props.events],
  );

  const DayButton = useMemo(
    () =>
      props.events && props.events.length > 0
        ? buildDayButtonComponent(eventBuckets, props.maxEventBadges, props.onEventDateClick)
        : undefined,
    [props.events, eventBuckets, props.maxEventBadges, props.onEventDateClick],
  );

  const commonRdpProps: Record<string, unknown> = {
    numberOfMonths: props.numberOfMonths,
    captionLayout: props.captionLayout,
    buttonVariant: props.navButtonVariant,
    defaultMonth: props.defaultMonth,
    month: props.month,
    onMonthChange: props.onMonthChange,
    showOutsideDays: props.showOutsideDays,
    showWeekNumber: props.showWeekNumber,
    weekStartsOn: props.weekStartsOn,
    fixedWeeks: props.fixedWeeks,
    disabled: props.disabledMatcher,
    startMonth: props.startMonth,
    endMonth: props.endMonth,
    locale: props.locale,
    dir: props.dir,
    className: cn(
      props.disabled && "pointer-events-none opacity-60",
      "[&_button[data-selected-single=true]]:forced-colors:outline [&_button[data-selected-single=true]]:forced-colors:outline-2 [&_button[data-selected-single=true]]:forced-colors:outline-[Highlight]",
      "[&_button[data-range-start=true]]:forced-colors:outline [&_button[data-range-start=true]]:forced-colors:outline-2 [&_button[data-range-start=true]]:forced-colors:outline-[Highlight]",
      "[&_button[data-range-end=true]]:forced-colors:outline [&_button[data-range-end=true]]:forced-colors:outline-2 [&_button[data-range-end=true]]:forced-colors:outline-[Highlight]",
      "[&_button[data-range-middle=true]]:forced-colors:border-y [&_button[data-range-middle=true]]:forced-colors:border-[Highlight]",
      props.calendarClassName,
    ),
    classNames: {
      dropdown_root:
        "relative rounded-md border border-input shadow-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
      dropdown:
        "absolute inset-0 opacity-0 focus-visible:outline-none",
      caption_label:
        props.captionLayout === "label"
          ? "select-none font-medium text-sm"
          : "select-none font-medium rounded-md pl-2 pr-1 flex items-center gap-1 text-sm h-8 [&>svg]:text-muted-foreground [&>svg]:size-3.5",
      ...props.classNamesOverride,
    },
  };
  if (DayButton) {
    commonRdpProps.components = { DayButton } as Record<string, unknown>;
  }

  if (props.mode === "single") {
    const ShadCal = ShadCalendar as unknown as React.ComponentType<Record<string, unknown>>;
    return (
      <ShadCal
        mode="single"
        selected={props.value as Date | undefined}
        onSelect={(d: Date | undefined) => props.onChange(d)}
        {...commonRdpProps}
      />
    );
  }
  if (props.mode === "multiple") {
    const ShadCal = ShadCalendar as unknown as React.ComponentType<Record<string, unknown>>;
    return (
      <ShadCal
        mode="multiple"
        selected={(props.value as Date[] | undefined) ?? []}
        onSelect={(arr: Date[] | undefined) => props.onChange(arr)}
        {...commonRdpProps}
      />
    );
  }
  // range
  const ShadCal = ShadCalendar as unknown as React.ComponentType<Record<string, unknown>>;
  return (
    <ShadCal
      mode="range"
      selected={props.value as DateRange | undefined}
      onSelect={(r: DateRange | undefined) => props.onChange(r)}
      {...commonRdpProps}
    />
  );
}

// ---------------------------------------------------------------------------
// Main composite
// ---------------------------------------------------------------------------

const SURFACE_CARD = "bg-card border border-border shadow-[var(--shadow-1)]";
const SURFACE_GLASS = "bg-background/60 backdrop-blur supports-[backdrop-filter]:bg-background/40 border border-border/60 shadow-[var(--shadow-2)]";

function surfaceClass(surface: "flat" | "card" | "glass" | undefined): string {
  if (surface === "glass") return SURFACE_GLASS;
  if (surface === "card") return SURFACE_CARD;
  return "";
}

const OOBCalendar: React.FC<OOBCalendarProps> = (rawProps) => {
  const props = rawProps;
  const mode: CalendarMode = (props as { mode?: CalendarMode }).mode ?? "single";
  const display: CalendarDisplay = props.display ?? "inline";

  const captionId = useId();
  const titleId = props.title ? `${captionId}-title` : undefined;
  const triggerId = `${captionId}-trigger`;
  const triggerLabelId = props.ariaLabelledBy ?? titleId;

  const startMonth = props.startMonth ?? props.fromDate;
  const endMonth = props.endMonth ?? props.toDate;

  const disabledMatcher = useMemo(
    () =>
      mergeDisabledMatchers(
        props.disabledDates,
        props.disablePast,
        props.disableFuture,
        props.disableWeekends,
      ),
    [props.disabledDates, props.disablePast, props.disableFuture, props.disableWeekends],
  );

  const initialValue: AnyValue = (props as { value?: AnyValue }).value ?? (props as { defaultValue?: AnyValue }).defaultValue ?? undefined;
  const [internalValue, setInternalValue] = useState<AnyValue>(initialValue);
  const isControlled = (props as { value?: AnyValue }).value !== undefined;
  const currentValue: AnyValue = isControlled
    ? ((props as { value?: AnyValue }).value)
    : internalValue;

  const onChangeRef = useRef<((next: AnyValue) => void) | undefined>(undefined);
  onChangeRef.current = (next: AnyValue) => {
    if (mode === "single") {
      (props as OOBCalendarSingleProps).onChange?.(next as Date | undefined);
    } else if (mode === "multiple") {
      (props as OOBCalendarMultipleProps).onChange?.(next as Date[] | undefined);
    } else {
      (props as OOBCalendarRangeProps).onChange?.(next as DateRange | undefined);
    }
  };

  const setValue = useCallback(
    (next: AnyValue) => {
      if (!isControlled) setInternalValue(next);
      onChangeRef.current?.(next);
    },
    [isControlled],
  );

  // time options
  const timeOptions = useMemo(() => {
    if (mode === "single") {
      return resolveTimeOptions((props as OOBCalendarSingleProps).withTime);
    }
    if (mode === "range") {
      return resolveTimeOptions((props as OOBCalendarRangeProps).withTime);
    }
    return null;
  }, [mode, (props as OOBCalendarSingleProps).withTime, (props as OOBCalendarRangeProps).withTime]);

  // popover open state
  const [internalOpen, setInternalOpen] = useState(props.defaultOpen ?? false);
  const isOpenControlled = props.open !== undefined;
  const openValue = isOpenControlled ? !!props.open : internalOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isOpenControlled) setInternalOpen(next);
      props.onOpenChange?.(next);
    },
    [isOpenControlled, props.onOpenChange],
  );

  // input mode local text
  const [internalInput, setInternalInput] = useState<string>(props.defaultInputValue ?? "");
  const isInputControlled = props.inputValue !== undefined;
  const inputText = isInputControlled ? (props.inputValue ?? "") : internalInput;
  const setInputText = useCallback(
    (next: string) => {
      if (!isInputControlled) setInternalInput(next);
      props.onInputValueChange?.(next);
    },
    [isInputControlled, props.onInputValueChange],
  );

  // when value changes externally and we're in input mode, reflect into text (uncontrolled text only)
  useEffect(() => {
    if (display !== "input" || isInputControlled) return;
    const formatted = formatValueOuter(mode, currentValue, props);
    setInternalInput(formatted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentValue, mode, display, isInputControlled]);

  const handleValueChange = useCallback(
    (next: AnyValue) => {
      let coerced = next;

      // Enforce range guards
      if (mode === "range" && next && isDateRange(next)) {
        const r = next;
        const minD = (props as OOBCalendarRangeProps).minRangeDays;
        const maxD = (props as OOBCalendarRangeProps).maxRangeDays;
        if (r.from && r.to) {
          const days = rangeDurationDays(r);
          if (maxD && days > maxD) {
            const cap = new Date(r.from);
            cap.setDate(r.from.getDate() + (maxD - 1));
            coerced = { from: r.from, to: cap } as DateRange;
          }
          if (minD && days < minD) {
            // Don't auto-extend — surface to onChange but caller can re-prompt; we accept the partial.
          }
        }
      }

      // Enforce multiple max
      if (mode === "multiple" && Array.isArray(next)) {
        const cap = (props as OOBCalendarMultipleProps).max;
        if (cap && next.length > cap) {
          coerced = next.slice(next.length - cap);
        }
      }

      // Carry time forward when withTime
      if (mode === "single" && timeOptions && next instanceof Date) {
        const prev = currentValue as Date | undefined;
        const carryH = prev?.getHours() ?? parseTimeString(timeOptions.defaultTime)?.h ?? 9;
        const carryM = prev?.getMinutes() ?? parseTimeString(timeOptions.defaultTime)?.m ?? 0;
        const withTime = applyTimeToDate(next, carryH, carryM);
        coerced = withTime;
      } else if (mode === "range" && timeOptions && coerced && isDateRange(coerced)) {
        const r = coerced;
        const prevR = currentValue as DateRange | undefined;
        const defaultParsed = parseTimeString(timeOptions.defaultTime);
        const fromH = prevR?.from?.getHours() ?? defaultParsed?.h ?? 9;
        const fromM = prevR?.from?.getMinutes() ?? defaultParsed?.m ?? 0;
        const toH = prevR?.to?.getHours() ?? defaultParsed?.h ?? 17;
        const toM = prevR?.to?.getMinutes() ?? defaultParsed?.m ?? 0;
        coerced = {
          from: r.from ? applyTimeToDate(r.from, fromH, fromM) : r.from,
          to: r.to ? applyTimeToDate(r.to, toH, toM) : r.to,
        } as DateRange;
      }

      setValue(coerced);

      if (display === "popover" && mode === "single") {
        setOpen(false);
      }
    },
    [mode, timeOptions, currentValue, props, setValue, display, setOpen],
  );

  const handleInputCommit = useCallback(
    (text: string) => {
      if (!text) {
        setValue(undefined);
        return;
      }
      if (props.parseInput) {
        const parsed = props.parseInput(text);
        if (parsed === null) {
          props.onInputParseError?.(text);
          return;
        }
        setValue(parsed as AnyValue);
        return;
      }
      const d = parseDateOnly(text);
      if (!d) {
        props.onInputParseError?.(text);
        return;
      }
      if (mode === "single") setValue(d);
      else if (mode === "multiple") setValue([d]);
      else setValue({ from: d } as DateRange);
    },
    [mode, props.parseInput, props.onInputParseError, setValue],
  );

  // Footer wiring
  const footerCfg: CalendarFooterAction | undefined =
    mode === "single"
      ? (props as OOBCalendarSingleProps).footer
      : mode === "multiple"
        ? (props as OOBCalendarMultipleProps).footer
        : (props as OOBCalendarRangeProps).footer;

  const presetsCfg = mode === "single"
    ? (props as OOBCalendarSingleProps).presets
    : mode === "multiple"
      ? (props as OOBCalendarMultipleProps).presets
      : (props as OOBCalendarRangeProps).presets;
  const presetsPosition = mode === "single"
    ? (props as OOBCalendarSingleProps).presetsPosition ?? "left"
    : mode === "multiple"
      ? (props as OOBCalendarMultipleProps).presetsPosition ?? "left"
      : (props as OOBCalendarRangeProps).presetsPosition ?? "left";
  const presetsLabel = mode === "single"
    ? (props as OOBCalendarSingleProps).presetsLabel
    : mode === "multiple"
      ? (props as OOBCalendarMultipleProps).presetsLabel
      : (props as OOBCalendarRangeProps).presetsLabel;

  const booking = mode === "single"
    ? (props as OOBCalendarSingleProps).booking
    : undefined;

  // Body element
  function renderBody(): React.ReactElement {
    const grid = (
      <CalendarBody
        mode={mode}
        value={currentValue}
        onChange={handleValueChange}
        numberOfMonths={props.numberOfMonths}
        captionLayout={props.captionLayout}
        navButtonVariant={props.navButtonVariant}
        defaultMonth={props.defaultMonth}
        month={props.month}
        onMonthChange={props.onMonthChange}
        showOutsideDays={props.showOutsideDays}
        showWeekNumber={props.showWeekNumber}
        weekStartsOn={props.weekStartsOn}
        fixedWeeks={props.fixedWeeks}
        disabledMatcher={disabledMatcher}
        startMonth={startMonth}
        endMonth={endMonth}
        locale={props.locale}
        dir={props.dir}
        events={props.events}
        maxEventBadges={props.maxEventBadges ?? 3}
        onEventDateClick={props.onEventDateClick}
        calendarClassName={props.calendarClassName}
        classNamesOverride={props.classNames}
        disabled={props.disabled}
      />
    );

    const presetsPanel = presetsCfg && presetsCfg.length > 0 ? (
      <PresetsPanel
        presets={presetsCfg as Array<{ label: string; value: unknown | (() => unknown) }>}
        label={presetsLabel}
        orientation={presetsPosition === "left" ? "vertical" : "horizontal"}
        onSelect={(v) => handleValueChange(v as AnyValue)}
      />
    ) : null;

    const timePanel = timeOptions ? (
      mode === "single" ? (
        <TimeInputControl
          value={currentValue as Date | undefined}
          onChange={(h, m) => {
            const base = (currentValue as Date | undefined) ?? new Date();
            const next = applyTimeToDate(base, h, m);
            setValue(next);
          }}
          hourCycle={timeOptions.hourCycle ?? 24}
          step={timeOptions.step ?? 5}
          label={timeOptions.label ?? "Time"}
          minTime={timeOptions.minTime}
          maxTime={timeOptions.maxTime}
          disabled={props.disabled}
        />
      ) : mode === "range" ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
          <TimeInputControl
            value={(currentValue as DateRange | undefined)?.from}
            onChange={(h, m) => {
              const cur = currentValue as DateRange | undefined;
              const baseFrom = cur?.from ?? new Date();
              const newFrom = applyTimeToDate(baseFrom, h, m);
              const next: DateRange = { from: newFrom, to: cur?.to };
              setValue(next);
            }}
            hourCycle={timeOptions.hourCycle ?? 24}
            step={timeOptions.step ?? 5}
            label="From"
            disabled={props.disabled}
          />
          <TimeInputControl
            value={(currentValue as DateRange | undefined)?.to}
            onChange={(h, m) => {
              const cur = currentValue as DateRange | undefined;
              const baseTo = cur?.to ?? cur?.from ?? new Date();
              const newTo = applyTimeToDate(baseTo, h, m);
              const next: DateRange = { from: cur?.from ?? newTo, to: newTo };
              setValue(next);
            }}
            hourCycle={timeOptions.hourCycle ?? 24}
            step={timeOptions.step ?? 5}
            label="To"
            disabled={props.disabled}
          />
        </div>
      ) : null
    ) : null;

    const bookingPanel = booking ? (
      <BookingPanel
        date={currentValue as Date | undefined}
        options={booking}
        disabled={props.disabled}
      />
    ) : null;

    const footerRow = (footerCfg && (footerCfg.showToday || footerCfg.showClear || footerCfg.showApply || footerCfg.custom)) ? (
      <div className="flex items-center justify-end gap-2 border-t border-border pt-2 mt-1">
        {footerCfg.custom ? <div className="mr-auto">{footerCfg.custom}</div> : null}
        {footerCfg.showToday !== false && footerCfg.showToday ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => {
              const today = startOfDay(new Date());
              footerCfg.onTodayClick?.(today);
              if (mode === "single") handleValueChange(today);
              if (mode === "multiple") handleValueChange([today]);
              if (mode === "range") handleValueChange({ from: today, to: today } as DateRange);
            }}
          >
            {footerCfg.todayLabel ?? "Today"}
          </Button>
        ) : null}
        {footerCfg.showClear ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => {
              footerCfg.onClear?.();
              setValue(undefined);
              setInputText("");
            }}
          >
            {footerCfg.clearLabel ?? "Clear"}
          </Button>
        ) : null}
        {footerCfg.showApply ? (
          <Button
            type="button"
            size="sm"
            disabled={props.disabled}
            onClick={() => {
              footerCfg.onApply?.();
              if (display === "popover") setOpen(false);
            }}
          >
            {footerCfg.applyLabel ?? "Apply"}
          </Button>
        ) : null}
      </div>
    ) : null;

    const horizontalBlock = (
      <div className="flex flex-col gap-3 md:flex-row">
        {presetsPanel && presetsPosition === "left" ? presetsPanel : null}
        <div className="flex min-w-0 flex-col gap-3">
          {props.topContent}
          {grid}
          {timePanel}
          {presetsPanel && presetsPosition === "bottom" ? presetsPanel : null}
          {props.bottomContent}
          {footerRow}
        </div>
        {bookingPanel && (booking?.position ?? "right") === "right" ? bookingPanel : null}
      </div>
    );

    if (bookingPanel && (booking?.position ?? "right") === "bottom") {
      return (
        <div className="flex flex-col gap-3">
          {horizontalBlock}
          {bookingPanel}
        </div>
      );
    }

    return horizontalBlock;
  }

  // Loading state
  if (props.isLoading) {
    return (
      <div
        role="status"
        aria-label={props.loadingMessage ?? "Calendar loading"}
        className={cn(
          "flex flex-col gap-3 rounded-md border border-border bg-background p-4",
          surfaceClass(props.surface),
          props.className,
        )}
        style={props.style as React.CSSProperties | undefined}
      >
        <Skeleton className="h-6 w-40" />
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 35 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-8 rounded-md" />
          ))}
        </div>
        {props.loadingMessage ? (
          <p className="text-xs text-muted-foreground">{props.loadingMessage}</p>
        ) : null}
      </div>
    );
  }

  // Display dispatch
  if (display === "inline") {
    return (
      <div
        className={cn(
          "w-full max-w-full overflow-x-auto rounded-md p-3",
          surfaceClass(props.surface),
          props.className,
        )}
        style={props.style as React.CSSProperties | undefined}
        role="group"
        aria-label={props.ariaLabel}
        aria-labelledby={triggerLabelId}
      >
        {props.title ? (
          <h3 id={titleId} className="text-sm font-semibold text-foreground">
            {props.title}
          </h3>
        ) : null}
        {props.description ? (
          <p className="mb-2 text-xs text-muted-foreground">{props.description}</p>
        ) : null}
        {renderBody()}
      </div>
    );
  }

  if (display === "card") {
    return (
      <Card
        className={cn(
          "w-full max-w-full",
          props.cardClassName,
          surfaceClass(props.surface),
          props.className,
        )}
        style={props.style as React.CSSProperties | undefined}
        aria-labelledby={props.ariaLabelledBy ?? titleId}
      >
        {(props.title || props.description) ? (
          <CardHeader className="pb-3">
            {props.title ? <CardTitle id={titleId} className="text-base">{props.title}</CardTitle> : null}
            {props.description ? <CardDescription>{props.description}</CardDescription> : null}
          </CardHeader>
        ) : null}
        <CardContent className="pt-0">{renderBody()}</CardContent>
      </Card>
    );
  }

  // Popover + Input share trigger logic
  const trigger = props.trigger ?? {};
  const TriggerIcon = trigger.icon === false
    ? null
    : (trigger.icon ?? (mode === "range" ? CalendarRange : CalendarLucide));
  const formatted = formatValueOuter(mode, currentValue, props);

  if (display === "popover") {
    return (
      <div
        className={cn(
          trigger.fullWidth ? "flex w-full flex-col gap-1" : "inline-flex flex-col gap-1",
          props.className,
        )}
        style={props.style as React.CSSProperties | undefined}
      >
        {props.title ? (
          <Label id={titleId} className="text-sm font-medium">
            {props.title}
          </Label>
        ) : null}
        {props.description ? (
          <p className="text-xs text-muted-foreground">{props.description}</p>
        ) : null}
        <Popover open={openValue} onOpenChange={setOpen}>
          <PopoverTrigger asChild={trigger.asChild}>
            {trigger.asChild ? (
              (trigger as unknown as { children?: React.ReactElement }).children ?? (
                <button type="button">{formatted || trigger.placeholder || "Pick a date"}</button>
              )
            ) : (
              <Button
                id={triggerId}
                type="button"
                variant={trigger.variant ?? "outline"}
                size={trigger.size === "sm" ? "sm" : trigger.size === "lg" ? "lg" : "default"}
                disabled={props.disabled}
                aria-labelledby={triggerLabelId ? `${triggerLabelId} ${triggerId}` : undefined}
                aria-haspopup="dialog"
                aria-expanded={openValue}
                className={cn(
                  "justify-start font-normal",
                  trigger.fullWidth && "w-full",
                  !formatted && "text-muted-foreground",
                  trigger.className,
                  props.triggerClassName,
                )}
              >
                {TriggerIcon ? <TriggerIcon className="mr-2 h-4 w-4 shrink-0" /> : null}
                <span className="truncate">{formatted || trigger.placeholder || trigger.label || "Pick a date"}</span>
              </Button>
            )}
          </PopoverTrigger>
          <PopoverContent
            aria-labelledby={props.ariaLabelledBy ?? titleId}
            aria-label={props.ariaLabelledBy || titleId ? undefined : trigger.label ?? "Calendar"}
            align={props.align ?? "start"}
            side={props.side}
            collisionPadding={8}
            className={cn(
              "w-auto max-w-[calc(100vw-1rem)] max-h-[80vh] overflow-auto p-3",
              props.popoverClassName,
            )}
          >
            {renderBody()}
          </PopoverContent>
        </Popover>
      </div>
    );
  }

  // display === "input"
  return (
    <div
      className={cn(
        trigger.fullWidth ? "flex w-full flex-col gap-1" : "inline-flex flex-col gap-1",
        props.className,
      )}
      style={props.style as React.CSSProperties | undefined}
    >
      {props.title ? (
        <Label id={titleId} className="text-sm font-medium">
          {props.title}
        </Label>
      ) : null}
      {props.description ? (
        <p className="text-xs text-muted-foreground">{props.description}</p>
      ) : null}
      <div
        className={cn(
          "relative flex items-center",
          trigger.fullWidth ? "w-full" : "w-full max-w-[260px]",
        )}
      >
        <Input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onBlur={(e) => handleInputCommit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleInputCommit((e.target as HTMLInputElement).value);
            }
          }}
          placeholder={trigger.placeholder ?? "YYYY-MM-DD"}
          disabled={props.disabled}
          aria-labelledby={props.ariaLabelledBy ?? titleId}
          className={cn("pr-9", props.inputClassName)}
        />
        <Popover open={openValue} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={props.disabled}
              className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2"
              aria-label={trigger.label ?? "Open calendar"}
              aria-haspopup="dialog"
            >
              {TriggerIcon ? <TriggerIcon className="h-4 w-4" /> : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            aria-labelledby={props.ariaLabelledBy ?? titleId}
            aria-label={props.ariaLabelledBy || titleId ? undefined : trigger.label ?? "Calendar"}
            align={props.align ?? "end"}
            side={props.side}
            collisionPadding={8}
            className={cn(
              "w-auto max-w-[calc(100vw-1rem)] max-h-[80vh] overflow-auto p-3",
              props.popoverClassName,
            )}
          >
            {renderBody()}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
};

// Convenience: external helper for the input mirror effect (kept inside the file
// to avoid widening the export surface — used by the `useEffect` above).
function formatValueOuter(
  mode: CalendarMode,
  value: AnyValue,
  props: OOBCalendarProps,
): string {
  if (mode === "single") {
    const f = (props as OOBCalendarSingleProps).formatValue;
    if (f) return f(value as Date | undefined);
    const wt = resolveTimeOptions((props as OOBCalendarSingleProps).withTime);
    return defaultFormatValue("single", value, undefined, !!wt);
  }
  if (mode === "multiple") {
    const f = (props as OOBCalendarMultipleProps).formatValue;
    if (f) return f(value as Date[] | undefined);
    return defaultFormatValue("multiple", value);
  }
  const f = (props as OOBCalendarRangeProps).formatValue;
  if (f) return f(value as DateRange | undefined);
  return defaultFormatValue("range", value);
}

export default OOBCalendar;
