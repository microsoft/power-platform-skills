import React, { useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/ui/toggle-group";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Search as SearchIcon,
  Calendar as CalendarIcon,
  ChevronDown,
  Minus,
  Plus,
  ArrowLeftRight,
  Loader2,
  Clock,
} from "lucide-react";
import { cn, type OOBStyle } from "@/lib/utils";

export type QueryFieldType =
  | "text"
  | "combobox"
  | "select"
  | "date"
  | "daterange"
  | "number"
  | "stepper"
  | "passengers"
  | "toggle"
  | "custom";

export type QueryFieldOption = {
  value: string;
  label: string;
  description?: string;
  icon?: React.ComponentType<{ className?: string }>;
  group?: string;
  disabled?: boolean;
  keywords?: string[];
  meta?: Record<string, any>;
};

export type PassengerGroup = {
  id: string;
  label: string;
  description?: string;
  min?: number;
  max?: number;
  defaultValue?: number;
};

export type QueryField = {
  id: string;
  type: QueryFieldType;
  label: string;
  hideLabel?: boolean;
  placeholder?: string;
  icon?: React.ComponentType<{ className?: string }>;
  helpText?: string;
  required?: boolean;
  disabled?: boolean;
  defaultValue?: any;
  width?: "auto" | "sm" | "md" | "lg" | "fill";
  colSpan?: 1 | 2 | 3 | 4 | 6 | 12;

  options?: QueryFieldOption[];
  loadOptions?: (query: string) => Promise<QueryFieldOption[]>;
  allowFreeform?: boolean;
  multiple?: boolean;
  emptyMessage?: string;

  minDate?: Date;
  maxDate?: Date;
  disabledDates?: (date: Date) => boolean;
  numberOfMonths?: number;

  min?: number;
  max?: number;
  step?: number;

  groups?: PassengerGroup[];
  formatSummary?: (values: Record<string, number>) => string;

  validator?: (value: any, values: Record<string, any>) => string | null;
  render?: (
    value: any,
    onChange: (v: any) => void,
    field: QueryField,
    state: { values: Record<string, any>; error?: string },
  ) => React.ReactNode;
};

export type QueryMode = {
  value: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  fields: QueryField[];
  submitLabel?: string;
};

export type RecentQuery = {
  id: string;
  label: string;
  values: Record<string, any>;
  timestamp?: Date | string;
  icon?: React.ComponentType<{ className?: string }>;
};

export type OOBQueryBarProps = {
  style?: OOBStyle;
  fields?: QueryField[];
  modes?: QueryMode[];
  defaultMode?: string;
  onModeChange?: (mode: string) => void;

  initialValues?: Record<string, any>;
  values?: Record<string, any>;
  onChange?: (values: Record<string, any>) => void;
  onSubmit: (
    values: Record<string, any>,
    mode?: string,
  ) => void | Promise<void>;

  submitLabel?: string;
  submitIcon?: React.ComponentType<{ className?: string }>;
  submitVariant?:
    | "default"
    | "outline"
    | "secondary"
    | "destructive";
  submitFullWidth?: boolean;
  submitClassName?: string;

  swappableFields?: [string, string];

  layout?: "row" | "stacked" | "grid" | "compact";
  responsiveBreakpoint?: "sm" | "md" | "lg" | "xl";
  card?: boolean;
  elevated?: boolean;
  surface?: "flat" | "glass" | "floating";
  pill?: boolean;
  modeTabsStyle?: "default" | "segmented";
  sticky?: boolean;
  containerized?: boolean;

  title?: string;
  description?: string;
  headerActions?: React.ReactNode;
  secondaryActions?: React.ReactNode;
  footer?: React.ReactNode;

  recentQueries?: RecentQuery[];
  recentQueriesLabel?: string;
  onRecentQuerySelect?: (q: RecentQuery) => void;

  loading?: boolean;
  disabled?: boolean;
  errorMessage?: string;

  sectionType?: "neutral" | "branded" | "hero" | "muted";
  className?: string;
  fieldsClassName?: string;
  cardClassName?: string;

  onValidate?: (
    values: Record<string, any>,
  ) => Record<string, string>;
  validateOnSubmit?: boolean;
  searchRole?: boolean;
};

const sectionClassFor = (
  sectionType: OOBQueryBarProps["sectionType"],
) => {
  switch (sectionType) {
    case "branded":
      return "section-branded";
    case "hero":
      return "section-hero";
    case "muted":
      return "bg-muted text-foreground";
    case "neutral":
    default:
      return "";
  }
};

const WIDTH_CLASS: Record<NonNullable<QueryField["width"]>, string> = {
  auto: "",
  sm: "md:w-32",
  md: "md:w-48",
  lg: "md:w-64",
  fill: "md:flex-1",
};

const COL_SPAN_CLASS: Record<NonNullable<QueryField["colSpan"]>, string> = {
  1: "md:col-span-1",
  2: "md:col-span-2",
  3: "md:col-span-3",
  4: "md:col-span-4",
  6: "md:col-span-6",
  12: "md:col-span-12",
};

const formatDateDisplay = (date: Date | undefined) => {
  if (!date) return "";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

const matchOption = (option: QueryFieldOption, query: string) => {
  if (!query) return true;
  const q = query.toLowerCase();
  if (option.label.toLowerCase().includes(q)) return true;
  if (option.value.toLowerCase().includes(q)) return true;
  if (option.description?.toLowerCase().includes(q)) return true;
  if (option.keywords?.some((k) => k.toLowerCase().includes(q))) return true;
  return false;
};

const ComboboxField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [asyncOptions, setAsyncOptions] = useState<QueryFieldOption[] | null>(
    null,
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!field.loadOptions) return;
    let cancelled = false;
    setLoading(true);
    const handle = setTimeout(() => {
      field
        .loadOptions!(query)
        .then((opts) => {
          if (!cancelled) setAsyncOptions(opts);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, field]);

  const baseOptions = field.options ?? [];
  const allOptions = asyncOptions ?? baseOptions;
  const filtered = field.loadOptions
    ? allOptions
    : allOptions.filter((o) => matchOption(o, query));

  const selected = allOptions.find((o) => o.value === value) ||
    baseOptions.find((o) => o.value === value);

  const display =
    selected?.label ||
    (field.allowFreeform && typeof value === "string" ? value : "") ||
    "";

  const handleSelect = (val: string) => {
    onChange(val);
    setOpen(false);
    setQuery("");
  };

  const Icon = field.icon;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={controlId}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-labelledby={`${labelId} ${controlId}`}
          aria-describedby={describedBy}
          disabled={disabled || field.disabled}
          className={cn(
            "w-full justify-between font-normal",
            !display && "text-muted-foreground",
          )}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {Icon ? (
              <Icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            ) : null}
            <span className="truncate">
              {display || field.placeholder || "Select..."}
            </span>
          </span>
          <ChevronDown className="ml-2 h-4 w-4 opacity-50 flex-shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[--radix-popover-trigger-width] min-w-[16rem]">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={field.placeholder || "Search..."}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {loading ? (
              <div className="py-6 text-center text-sm text-muted-foreground">
                <Loader2 className="mx-auto h-4 w-4 animate-spin" />
              </div>
            ) : filtered.length === 0 ? (
              <CommandEmpty>
                {field.emptyMessage || "No results."}
                {field.allowFreeform && query ? (
                  <button
                    type="button"
                    className="mt-2 block w-full text-center text-sm font-medium text-primary"
                    onClick={() => handleSelect(query)}
                  >
                    Use "{query}"
                  </button>
                ) : null}
              </CommandEmpty>
            ) : (
              <CommandGroup>
                {filtered.map((opt) => {
                  const OIcon = opt.icon;
                  return (
                    <CommandItem
                      key={opt.value}
                      value={opt.value}
                      disabled={opt.disabled}
                      onSelect={() => handleSelect(opt.value)}
                    >
                      {OIcon ? (
                        <OIcon className="mr-2 h-4 w-4" />
                      ) : null}
                      <div className="flex-1 min-w-0">
                        <div className="truncate">{opt.label}</div>
                        {opt.description ? (
                          <div className="truncate text-xs text-muted-foreground">
                            {opt.description}
                          </div>
                        ) : null}
                      </div>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

const DateField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const [open, setOpen] = useState(false);
  const Icon = field.icon || CalendarIcon;
  const display = value instanceof Date ? formatDateDisplay(value) : "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={controlId}
          type="button"
          variant="outline"
          disabled={disabled || field.disabled}
          aria-labelledby={`${labelId} ${controlId}`}
          aria-describedby={describedBy}
          className={cn(
            "w-full justify-start font-normal",
            !display && "text-muted-foreground",
          )}
        >
          <Icon className="mr-2 h-4 w-4 text-muted-foreground" />
          <span className="truncate">
            {display || field.placeholder || "Pick a date"}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={value instanceof Date ? value : undefined}
          onSelect={(d) => {
            onChange(d);
            setOpen(false);
          }}
          disabled={field.disabledDates}
          fromDate={field.minDate}
          toDate={field.maxDate}
          numberOfMonths={field.numberOfMonths || 1}
        />
      </PopoverContent>
    </Popover>
  );
};

const DateRangeField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const [open, setOpen] = useState(false);
  const Icon = field.icon || CalendarIcon;
  const range = value as { from?: Date; to?: Date } | undefined;
  const display = range
    ? range.from && range.to
      ? `${formatDateDisplay(range.from)} → ${formatDateDisplay(range.to)}`
      : range.from
      ? `${formatDateDisplay(range.from)} →`
      : ""
    : "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={controlId}
          type="button"
          variant="outline"
          disabled={disabled || field.disabled}
          aria-labelledby={`${labelId} ${controlId}`}
          aria-describedby={describedBy}
          className={cn(
            "w-full justify-start font-normal",
            !display && "text-muted-foreground",
          )}
        >
          <Icon className="mr-2 h-4 w-4 text-muted-foreground" />
          <span className="truncate">
            {display || field.placeholder || "Pick dates"}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="range"
          selected={range as any}
          onSelect={(d) => onChange(d)}
          disabled={field.disabledDates}
          fromDate={field.minDate}
          toDate={field.maxDate}
          numberOfMonths={field.numberOfMonths || 2}
        />
      </PopoverContent>
    </Popover>
  );
};

const StepperField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const min = field.min ?? 0;
  const max = field.max ?? 99;
  const step = field.step ?? 1;
  const current = typeof value === "number" ? value : min;
  return (
    <div
      id={controlId}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      className={cn(
        "flex items-center gap-2 rounded-md border border-input bg-background px-2 py-1 w-full",
        (disabled || field.disabled) && "opacity-60 pointer-events-none",
      )}
    >
      {field.icon ? (
        <field.icon className="h-4 w-4 text-muted-foreground" />
      ) : null}
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={`Decrease ${field.label}`}
        onClick={() => onChange(Math.max(min, current - step))}
        disabled={current <= min}
        className="h-7 w-7"
      >
        <Minus className="h-3.5 w-3.5" />
      </Button>
      <span className="flex-1 text-center text-sm font-medium tabular-nums">
        {current}
      </span>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={`Increase ${field.label}`}
        onClick={() => onChange(Math.min(max, current + step))}
        disabled={current >= max}
        className="h-7 w-7"
      >
        <Plus className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
};

const PassengersField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const groups = field.groups || [];
  const current = (value as Record<string, number>) || {};
  const Icon = field.icon;
  const total = Object.values(current).reduce((s, n) => s + (n || 0), 0);
  const summary = field.formatSummary
    ? field.formatSummary(current)
    : `${total} ${total === 1 ? "passenger" : "passengers"}`;

  const update = (groupId: string, delta: number) => {
    const group = groups.find((g) => g.id === groupId);
    if (!group) return;
    const min = group.min ?? 0;
    const max = group.max ?? 9;
    const cur = current[groupId] ?? group.defaultValue ?? 0;
    const next = Math.max(min, Math.min(max, cur + delta));
    onChange({ ...current, [groupId]: next });
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          id={controlId}
          type="button"
          variant="outline"
          disabled={disabled || field.disabled}
          aria-labelledby={`${labelId} ${controlId}`}
          aria-describedby={describedBy}
          className="w-full justify-start font-normal"
        >
          {Icon ? (
            <Icon className="mr-2 h-4 w-4 text-muted-foreground" />
          ) : null}
          <span className="truncate">{summary}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3 space-y-3" align="start">
        {groups.map((g, idx) => {
          const cur = current[g.id] ?? g.defaultValue ?? 0;
          const min = g.min ?? 0;
          const max = g.max ?? 9;
          return (
            <React.Fragment key={g.id}>
              {idx > 0 ? <Separator /> : null}
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm">{g.label}</div>
                  {g.description ? (
                    <div className="text-xs text-muted-foreground">
                      {g.description}
                    </div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    onClick={() => update(g.id, -1)}
                    disabled={cur <= min}
                    aria-label={`Decrease ${g.label}`}
                    className="h-8 w-8"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </Button>
                  <span className="w-6 text-center tabular-nums">{cur}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    onClick={() => update(g.id, 1)}
                    disabled={cur >= max}
                    aria-label={`Increase ${g.label}`}
                    className="h-8 w-8"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </React.Fragment>
          );
        })}
      </PopoverContent>
    </Popover>
  );
};

const ToggleField: React.FC<{
  field: QueryField;
  value: any;
  onChange: (v: any) => void;
  disabled?: boolean;
  controlId: string;
  labelId: string;
  describedBy?: string;
}> = ({ field, value, onChange, disabled, controlId, labelId, describedBy }) => {
  const options = field.options || [];
  return (
    <ToggleGroup
      id={controlId}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      type="single"
      value={value || ""}
      onValueChange={(v) => v && onChange(v)}
      disabled={disabled || field.disabled}
      className="justify-start"
    >
      {options.map((opt) => (
        <ToggleGroupItem
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
        >
          {opt.icon ? <opt.icon className="mr-1.5 h-3.5 w-3.5" /> : null}
          {opt.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

type RenderFieldArgs = {
  field: QueryField;
  values: Record<string, any>;
  errors: Record<string, string>;
  disabled?: boolean;
  setValue: (id: string, v: any) => void;
  controlId: string;
  labelId: string;
  describedBy?: string;
};

const renderField = ({
  field,
  values,
  errors,
  disabled,
  setValue,
  controlId,
  labelId,
  describedBy,
}: RenderFieldArgs) => {
  const value = values[field.id];
  const error = errors[field.id];
  const onChange = (v: any) => setValue(field.id, v);

  switch (field.type) {
    case "text":
      return (
        <div className="relative">
          {field.icon ? (
            <field.icon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          ) : null}
          <Input
            id={controlId}
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-invalid={!!error}
            type="text"
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder}
            disabled={disabled || field.disabled}
            required={field.required}
            className={cn(field.icon && "pl-9")}
          />
        </div>
      );
    case "number":
      return (
        <Input
          id={controlId}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-invalid={!!error}
          type="number"
          value={value ?? ""}
          onChange={(e) =>
            onChange(e.target.value === "" ? "" : Number(e.target.value))
          }
          min={field.min}
          max={field.max}
          step={field.step}
          placeholder={field.placeholder}
          disabled={disabled || field.disabled}
          required={field.required}
        />
      );
    case "select":
      return (
        <Select
          value={value ?? ""}
          onValueChange={onChange}
          disabled={disabled || field.disabled}
        >
          <SelectTrigger
            id={controlId}
            aria-labelledby={`${labelId} ${controlId}`}
            aria-describedby={describedBy}
            aria-invalid={!!error}
          >
            <SelectValue placeholder={field.placeholder || "Select..."} />
          </SelectTrigger>
          <SelectContent>
            {(field.options || []).map((opt) => (
              <SelectItem
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
              >
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    case "combobox":
      return (
        <ComboboxField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "date":
      return (
        <DateField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "daterange":
      return (
        <DateRangeField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "stepper":
      return (
        <StepperField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "passengers":
      return (
        <PassengersField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "toggle":
      return (
        <ToggleField
          field={field}
          value={value}
          onChange={onChange}
          disabled={disabled}
          controlId={controlId}
          labelId={labelId}
          describedBy={describedBy}
        />
      );
    case "custom":
      return field.render
        ? field.render(value, onChange, field, { values, error })
        : null;
    default:
      return null;
  }
};

const seedDefaults = (fields: QueryField[]) => {
  const seed: Record<string, any> = {};
  for (const f of fields) {
    if (f.defaultValue !== undefined) seed[f.id] = f.defaultValue;
    else if (f.type === "passengers" && f.groups) {
      const initial: Record<string, number> = {};
      for (const g of f.groups) {
        initial[g.id] = g.defaultValue ?? 0;
      }
      seed[f.id] = initial;
    } else if (f.type === "stepper") {
      seed[f.id] = f.min ?? 0;
    }
  }
  return seed;
};

const OOBQueryBar: React.FC<OOBQueryBarProps> = ({
  style,
  fields,
  modes,
  defaultMode,
  onModeChange,
  initialValues,
  values: controlledValues,
  onChange,
  onSubmit,
  submitLabel = "Search",
  submitIcon: SubmitIcon = SearchIcon,
  submitVariant = "default",
  submitFullWidth = false,
  submitClassName,
  swappableFields,
  layout = "row",
  responsiveBreakpoint = "md",
  card = true,
  elevated = false,
  surface = "flat",
  pill = false,
  modeTabsStyle = "default",
  sticky = false,
  containerized = false,
  title,
  description,
  headerActions,
  secondaryActions,
  footer,
  recentQueries,
  recentQueriesLabel = "Recent searches",
  onRecentQuerySelect,
  loading = false,
  disabled = false,
  errorMessage,
  sectionType = "neutral",
  className,
  fieldsClassName,
  cardClassName,
  onValidate,
  validateOnSubmit = true,
  searchRole = true,
}) => {
  const instanceId = useId();
  const isMulti = !!modes && modes.length > 0;
  const [activeMode, setActiveMode] = useState<string>(() => {
    if (!isMulti) return "";
    return defaultMode || modes![0].value;
  });
  const currentModeDef = isMulti
    ? modes!.find((m) => m.value === activeMode) || modes![0]
    : null;
  const activeFields = isMulti ? currentModeDef!.fields : fields || [];

  const seed = useMemo(() => seedDefaults(activeFields), [activeFields]);
  const [internalValues, setInternalValues] = useState<Record<string, any>>(
    () => ({ ...seed, ...(initialValues || {}) }),
  );
  const isControlled = controlledValues !== undefined;
  const values = isControlled ? controlledValues! : internalValues;

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isMulti) {
      const next = { ...seedDefaults(activeFields), ...(initialValues || {}) };
      if (!isControlled) setInternalValues(next);
      setErrors({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMode]);

  const setValue = (id: string, v: any) => {
    const next = { ...values, [id]: v };
    if (!isControlled) setInternalValues(next);
    onChange?.(next);
    if (errors[id]) setErrors((e) => ({ ...e, [id]: "" }));
  };

  const handleModeChange = (m: string) => {
    setActiveMode(m);
    onModeChange?.(m);
  };

  const handleSwap = () => {
    if (!swappableFields) return;
    const [aId, bId] = swappableFields;
    const a = values[aId];
    const b = values[bId];
    const next = { ...values, [aId]: b, [bId]: a };
    if (!isControlled) setInternalValues(next);
    onChange?.(next);
  };

  const validate = (): boolean => {
    const errs: Record<string, string> = {};
    for (const f of activeFields) {
      if (
        f.required &&
        (values[f.id] === undefined ||
          values[f.id] === "" ||
          values[f.id] === null)
      ) {
        errs[f.id] = `${f.label} is required`;
        continue;
      }
      if (f.validator) {
        const err = f.validator(values[f.id], values);
        if (err) errs[f.id] = err;
      }
    }
    if (onValidate) {
      const extra = onValidate(values);
      Object.assign(errs, extra);
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validateOnSubmit && !validate()) return;
    setSubmitting(true);
    try {
      await onSubmit(values, isMulti ? activeMode : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecentSelect = (q: RecentQuery) => {
    const next = { ...values, ...q.values };
    if (!isControlled) setInternalValues(next);
    onChange?.(next);
    onRecentQuerySelect?.(q);
  };

  const containerLayoutClass = (() => {
    if (pill && layout !== "grid") {
      return cn(
        "flex flex-col gap-2 rounded-[var(--radius-lg)] border border-border bg-background p-2 shadow-[var(--shadow-1)] md:flex-row md:items-end md:gap-0 md:rounded-full md:p-1 md:divide-x md:divide-border",
        layout === "stacked" && "md:flex-col md:items-stretch md:divide-x-0 md:divide-y",
      );
    }
    if (layout === "compact") {
      return "flex flex-wrap items-end gap-2";
    }
    if (layout === "grid") {
      return "grid grid-cols-1 md:grid-cols-12 gap-3";
    }
    if (layout === "stacked") {
      return "flex flex-col gap-3";
    }
    const bp = responsiveBreakpoint;
    return cn(
      "flex flex-col gap-3",
      bp === "sm" && "sm:flex-row sm:items-end",
      bp === "md" && "md:flex-row md:items-end",
      bp === "lg" && "lg:flex-row lg:items-end",
      bp === "xl" && "xl:flex-row xl:items-end",
    );
  })();

  const renderFieldCell = (f: QueryField) => {
    const widthClass = f.width ? WIDTH_CLASS[f.width] : "md:flex-1";
    const colSpanClass =
      layout === "grid" && f.colSpan
        ? COL_SPAN_CLASS[f.colSpan]
        : layout === "grid"
        ? "md:col-span-3"
        : "";
    const err = errors[f.id];
    const controlId = `${instanceId}-${f.id}`;
    const labelId = `${controlId}-label`;
    const descriptionId = `${controlId}-${err ? "error" : "help"}`;
    const describedBy = err || f.helpText ? descriptionId : undefined;
    return (
      <div
        key={f.id}
        className={cn(
          "min-w-0",
          layout === "grid" ? colSpanClass : widthClass,
          pill && layout !== "grid" && "px-2 py-1 md:py-0",
        )}
      >
        <Label
          id={labelId}
          htmlFor={f.type === "stepper" || f.type === "toggle" ? undefined : controlId}
          className={cn(
            "mb-1.5 inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground",
            f.hideLabel && "sr-only",
          )}
        >
          {f.label}
          {f.required ? (
            <span className="text-destructive" aria-label="required">
              *
            </span>
          ) : null}
        </Label>
        {renderField({
          field: f,
          values,
          errors,
          disabled,
          setValue,
          controlId,
          labelId,
          describedBy,
        })}
        {err ? (
          <p id={descriptionId} className="mt-1 text-xs text-destructive" role="alert">
            {err}
          </p>
        ) : f.helpText ? (
          <p id={descriptionId} className="mt-1 text-xs text-muted-foreground">{f.helpText}</p>
        ) : null}
      </div>
    );
  };

  const fieldElements: React.ReactNode[] = [];
  for (let i = 0; i < activeFields.length; i++) {
    const f = activeFields[i];
    fieldElements.push(renderFieldCell(f));
    if (
      swappableFields &&
      f.id === swappableFields[0] &&
      activeFields[i + 1]?.id === swappableFields[1]
    ) {
      fieldElements.push(
        <div
          key={`swap-${f.id}`}
          className="hidden md:flex items-center justify-center pb-1"
        >
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleSwap}
            aria-label="Swap fields"
            className="h-8 w-8 rounded-full"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </Button>
        </div>,
      );
    }
  }

  const submitButton = (
    <div
      className={cn(
        "flex items-end gap-2",
        layout === "grid" && "md:col-span-12 md:justify-end",
        pill && layout !== "grid" && "px-2 py-1 md:py-0",
        submitFullWidth && "w-full",
      )}
    >
      {recentQueries && recentQueries.length > 0 ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={recentQueriesLabel}
              title={recentQueriesLabel}
            >
              <Clock className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="p-1 w-64" align="end">
            <div className="px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {recentQueriesLabel}
            </div>
            <Separator />
            <ul className="max-h-64 overflow-auto py-1">
              {recentQueries.map((q) => {
                const QIcon = q.icon || Clock;
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      onClick={() => handleRecentSelect(q)}
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent"
                    >
                      <QIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="flex-1 truncate">{q.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </PopoverContent>
        </Popover>
      ) : null}
      <Button
        type="submit"
        variant={submitVariant}
        disabled={disabled || loading || submitting}
        className={cn(
          pill && "rounded-full px-5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          submitFullWidth && "w-full md:w-auto",
          submitClassName,
        )}
      >
        {loading || submitting ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <SubmitIcon className="mr-2 h-4 w-4" />
        )}
        {currentModeDef?.submitLabel || submitLabel}
      </Button>
    </div>
  );

  const formInner = (
    <>
      {isMulti ? (
        <Tabs
          value={activeMode}
          onValueChange={handleModeChange}
          className="mb-3"
        >
          <TabsList
            className={cn(
              "max-w-full justify-start overflow-x-auto",
              modeTabsStyle === "segmented" &&
                "bg-muted p-1 shadow-[var(--shadow-1)]",
            )}
          >
            {modes!.map((m) => (
              <TabsTrigger
                key={m.value}
                value={m.value}
                className={cn(
                  modeTabsStyle === "segmented" &&
                    "data-[state=active]:bg-background data-[state=active]:shadow-[var(--shadow-1)]",
                )}
              >
                {m.icon ? <m.icon className="mr-2 h-4 w-4" /> : null}
                {m.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}
      <div className={cn(containerLayoutClass, fieldsClassName)}>
        {fieldElements}
        {submitButton}
      </div>
      {errorMessage ? (
        <p className="mt-3 text-sm text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}
      {secondaryActions ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {secondaryActions}
        </div>
      ) : null}
    </>
  );

  const formWrapped = card || surface !== "flat" ? (
    <div
      className={cn(
        "border border-border p-4 md:p-5",
        surface === "glass"
          ? "surface-glass rounded-lg"
          : surface === "floating"
          ? "rounded-[var(--radius-lg)] bg-card shadow-[var(--shadow-3)]"
          : "rounded-lg bg-card",
        elevated && surface !== "floating" && "shadow-md",
        cardClassName,
      )}
    >
      {formInner}
    </div>
  ) : (
    formInner
  );

  return (
    <section
      style={style}
      className={cn(
        "w-full",
        sectionClassFor(sectionType),
        sticky && "sticky top-0 z-30",
        containerized && "container mx-auto px-4",
        className,
      )}
    >
      {(title || description || headerActions) && (
        <header className="mb-4 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
          <div>
            {title ? (
              <h2 className="text-lg md:text-xl font-semibold tracking-tight">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
          {headerActions ? <div>{headerActions}</div> : null}
        </header>
      )}

      <form
        onSubmit={handleSubmit}
        role={searchRole ? "search" : undefined}
        aria-label={title || "Search"}
      >
        {formWrapped}
      </form>

      {footer ? <div className="mt-3">{footer}</div> : null}
    </section>
  );
};

export { OOBQueryBar };
export default OOBQueryBar;
