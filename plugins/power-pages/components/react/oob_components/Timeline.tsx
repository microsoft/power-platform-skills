import React, { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  Check,
  Circle,
  CircleDot,
  X as XIcon,
  AlertTriangle,
  CheckCircle2,
} from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils";

export type TimelineStatus =
  | "done"
  | "current"
  | "upcoming"
  | "error"
  | "warning"
  | "success";

export type TimelineAccent =
  | "primary"
  | "success"
  | "warning"
  | "destructive"
  | "muted"
  | "default";

export type TimelineBadge = {
  label: string;
  variant?: "default" | "secondary" | "destructive" | "outline";
};

export type TimelineMedia = {
  src: string;
  alt: string;
  type?: "image" | "video";
  className?: string;
  width?: number | string;
  height?: number | string;
};

export type TimelineAction = {
  label: string;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
};

export type TimelineMeta = {
  label: string;
  value: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
};

export type TimelineItem = {
  id: string;
  title: string;
  date?: string | Date;
  dateFormat?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  accent?: TimelineAccent;
  status?: TimelineStatus;
  badge?: TimelineBadge;
  badges?: TimelineBadge[];
  meta?: TimelineMeta[];
  media?: TimelineMedia;
  actions?: TimelineAction[];
  href?: string;
  onClick?: () => void;
  tag?: string;
  side?: "left" | "right";
  className?: string;
  contentClassName?: string;
  extra?: React.ReactNode;
};

export type TimelineGroupFn = (item: TimelineItem) => string;
export type TimelineGroup = "date" | "month" | "year" | TimelineGroupFn;

export type OOBTimelineProps = {
  items: TimelineItem[];
  orientation?: "vertical" | "horizontal";
  align?: "left" | "right" | "alternating" | "center";
  variant?: "default" | "compact" | "bordered" | "minimal" | "cards";
  density?: "comfortable" | "compact";
  showConnector?: boolean;
  connectorStyle?: "solid" | "dashed" | "dotted";
  dateAlignment?: "leading" | "trailing" | "inside";
  groupBy?: TimelineGroup;
  groupHeading?: (groupKey: string) => React.ReactNode;
  title?: string;
  description?: string;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  isLoading?: boolean;
  skeletonCount?: number;
  emptyMessage?: string;
  emptyIcon?: React.ComponentType<{ className?: string }>;
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "muted";
  className?: string;
  itemClassName?: string;
  headerClassName?: string;
  listClassName?: string;
  onItemClick?: (item: TimelineItem) => void;
} & OOBStyleProps;

const STATUS_TO_ACCENT: Record<TimelineStatus, TimelineAccent> = {
  done: "success",
  current: "primary",
  upcoming: "muted",
  error: "destructive",
  warning: "warning",
  success: "success",
};

const STATUS_TO_ICON: Record<
  TimelineStatus,
  React.ComponentType<{ className?: string }>
> = {
  done: Check,
  current: CircleDot,
  upcoming: Circle,
  error: XIcon,
  warning: AlertTriangle,
  success: CheckCircle2,
};

const ACCENT_CLASSES: Record<
  TimelineAccent,
  { dot: string; ring: string; line: string }
> = {
  primary: {
    dot: "bg-primary text-primary-foreground border-primary",
    ring: "ring-primary/20",
    line: "bg-primary/60",
  },
  success: {
    dot: "bg-accent text-accent-foreground border-accent",
    ring: "ring-accent/20",
    line: "bg-accent/50",
  },
  warning: {
    dot: "bg-secondary text-secondary-foreground border-secondary",
    ring: "ring-secondary/20",
    line: "bg-secondary/50",
  },
  destructive: {
    dot: "bg-destructive text-destructive-foreground border-destructive",
    ring: "ring-destructive/20",
    line: "bg-destructive/50",
  },
  muted: {
    dot:
      "bg-muted text-muted-foreground border-border",
    ring: "ring-muted",
    line: "bg-border",
  },
  default: {
    dot: "bg-card text-foreground border-border",
    ring: "ring-border",
    line: "bg-border",
  },
};

const sectionClassFor = (sectionType: OOBTimelineProps["sectionType"]) => {
  switch (sectionType) {
    case "branded":
      return "section-branded";
    case "muted":
      return "bg-muted text-foreground";
    case "neutral":
    default:
      return "";
  }
};

const toDate = (value: TimelineItem["date"]): Date | null => {
  if (!value) return null;
  if (value instanceof Date) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const formatDate = (
  value: TimelineItem["date"],
  format?: string,
): { display: string; iso?: string } => {
  if (!value) return { display: "" };
  const d = toDate(value);
  if (!d) return { display: typeof value === "string" ? value : "" };
  const iso = d.toISOString();
  if (!format) {
    return {
      display: d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }),
      iso,
    };
  }
  return {
    display: typeof value === "string" ? value : d.toLocaleDateString(),
    iso,
  };
};

const computeGroupKey = (
  item: TimelineItem,
  groupBy: TimelineGroup,
): string => {
  if (typeof groupBy === "function") return groupBy(item);
  const d = toDate(item.date);
  if (!d) return "Other";
  switch (groupBy) {
    case "year":
      return String(d.getFullYear());
    case "month":
      return d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
      });
    case "date":
    default:
      return d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
  }
};

const renderItemAction = (action: TimelineAction, key: string | number) => {
  const Icon = action.icon;
  const inner = (
    <>
      {Icon ? <Icon className="mr-1.5 h-3.5 w-3.5" /> : null}
      {action.label}
    </>
  );
  if (action.href) {
    return (
      <Button
        key={key}
        asChild
        variant={action.variant || "ghost"}
        size={action.size || "sm"}
      >
        <a
          href={action.href}
          target={action.external ? "_blank" : undefined}
          rel={action.external ? "noopener noreferrer" : undefined}
        >
          {inner}
        </a>
      </Button>
    );
  }
  return (
    <Button
      key={key}
      type="button"
      variant={action.variant || "ghost"}
      size={action.size || "sm"}
      onClick={action.onClick}
    >
      {inner}
    </Button>
  );
};

type VerticalItemProps = {
  item: TimelineItem;
  isLast: boolean;
  variant: NonNullable<OOBTimelineProps["variant"]>;
  density: NonNullable<OOBTimelineProps["density"]>;
  align: NonNullable<OOBTimelineProps["align"]>;
  dateAlignment: NonNullable<OOBTimelineProps["dateAlignment"]>;
  showConnector: boolean;
  connectorStyle: NonNullable<OOBTimelineProps["connectorStyle"]>;
  itemClassName?: string;
  onItemClick?: (item: TimelineItem) => void;
  index: number;
};

const VerticalItem: React.FC<VerticalItemProps> = ({
  item,
  isLast,
  variant,
  density,
  align,
  dateAlignment,
  showConnector,
  connectorStyle,
  itemClassName,
  onItemClick,
  index,
}) => {
  const accent =
    item.accent || (item.status ? STATUS_TO_ACCENT[item.status] : "default");
  const ItemIcon =
    item.icon || (item.status ? STATUS_TO_ICON[item.status] : null);
  const accentStyles = ACCENT_CLASSES[accent];

  const { display: dateDisplay, iso } = formatDate(item.date, item.dateFormat);

  const padding = density === "compact" ? "pb-4" : "pb-8";
  const isAlternating = align === "alternating";
  const side = item.side || (isAlternating && index % 2 === 1 ? "right" : "left");

  const cardClasses = cn(
    "min-w-0",
    variant === "bordered" && "border border-border rounded-lg p-4 bg-card",
    variant === "cards" &&
      "rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-[var(--shadow-2)]",
    variant === "minimal" && "py-0",
    variant === "compact" && "py-1",
    item.contentClassName,
  );

  const handleClick = () => {
    if (item.onClick) item.onClick();
    else if (onItemClick) onItemClick(item);
  };

  const isClickable = !!(item.onClick || onItemClick || item.href);

  const cardContent = (
    <div className={cardClasses}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-base font-semibold leading-tight">
          {item.title}
        </h3>
        {item.badge ? (
          <Badge variant={item.badge.variant || "secondary"}>
            {item.badge.label}
          </Badge>
        ) : null}
        {item.badges?.map((b, i) => (
          <Badge key={`${b.label}-${i}`} variant={b.variant || "secondary"}>
            {b.label}
          </Badge>
        ))}
        {dateAlignment === "inside" && dateDisplay ? (
          <time
            dateTime={iso}
            className="ml-auto text-xs text-muted-foreground"
          >
            {dateDisplay}
          </time>
        ) : null}
      </div>
      {item.description ? (
        <div className="mt-1.5 text-sm text-muted-foreground leading-relaxed">
          {item.description}
        </div>
      ) : null}
      {item.meta && item.meta.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {item.meta.map((m, i) => {
            const MIcon = m.icon;
            return (
              <span
                key={`${m.label}-${i}`}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground"
              >
                {MIcon ? <MIcon className="h-3 w-3" /> : null}
                <span className="font-medium">{m.label}:</span>
                {m.value}
              </span>
            );
          })}
        </div>
      ) : null}
      {item.media ? (
        <div className="mt-3">
          {item.media.type === "video" ? (
            <video
              src={item.media.src}
              controls
              className={cn(
                "rounded-md max-w-full h-auto",
                item.media.className,
              )}
            />
          ) : (
            <img
              src={item.media.src}
              alt={item.media.alt}
              width={item.media.width}
              height={item.media.height}
              className={cn(
                "rounded-md max-w-full h-auto",
                item.media.className,
              )}
            />
          )}
        </div>
      ) : null}
      {item.extra}
      {item.actions && item.actions.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1">
          {item.actions.map((a, i) => renderItemAction(a, i))}
        </div>
      ) : null}
    </div>
  );

  const wrappedContent = isClickable && !item.href ? (
    <button
      type="button"
      onClick={handleClick}
      className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
    >
      {cardContent}
    </button>
  ) : item.href ? (
    <a
      href={item.href}
      onClick={handleClick}
      className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md hover:opacity-90 transition"
    >
      {cardContent}
    </a>
  ) : (
    cardContent
  );

  const lineClass = cn(
    "absolute left-1/2 top-7 -translate-x-1/2 w-px",
    "bottom-0",
    variant === "cards" && connectorStyle === "solid"
      ? "bg-gradient-to-b from-primary/40 via-border to-transparent"
      : accentStyles.line,
    connectorStyle === "dashed" &&
      "bg-transparent border-l border-dashed border-border",
    connectorStyle === "dotted" &&
      "bg-transparent border-l border-dotted border-border",
  );

  const dotClass = cn(
    "inline-flex h-7 w-7 items-center justify-center rounded-full border-2 ring-4",
    accentStyles.dot,
    accentStyles.ring,
    item.iconClassName,
  );

  return (
    <li
      className={cn(
        "relative grid gap-4",
        isAlternating
          ? "md:grid-cols-[1fr_auto_1fr]"
          : align === "right"
          ? "grid-cols-[auto_1fr]"
          : dateAlignment === "leading"
          ? "grid-cols-[auto_auto_1fr]"
          : "grid-cols-[auto_1fr]",
        padding,
        itemClassName,
        item.className,
      )}
    >
      {dateAlignment === "leading" && !isAlternating ? (
        <time
          dateTime={iso}
          className="pt-0.5 text-xs text-muted-foreground whitespace-nowrap"
        >
          {dateDisplay}
        </time>
      ) : null}

      {isAlternating && side === "right" ? (
        <div className="hidden md:block md:pr-6 md:text-right">
          {dateDisplay ? (
            <time
              dateTime={iso}
              className="block text-xs text-muted-foreground"
            >
              {dateDisplay}
            </time>
          ) : null}
        </div>
      ) : isAlternating ? (
        <div className="hidden md:block md:pr-6 md:text-right">
          {side === "left" ? wrappedContent : null}
        </div>
      ) : null}

      <div className="relative flex items-start justify-center w-7">
        <span className={dotClass} aria-hidden>
          {ItemIcon ? <ItemIcon className="h-3.5 w-3.5" /> : null}
        </span>
        {showConnector && !isLast ? (
          <span className={lineClass} aria-hidden />
        ) : null}
      </div>

      {isAlternating ? (
        <div className="md:pl-6">
          {side === "right" ? wrappedContent : (
            <div className="md:hidden">{wrappedContent}</div>
          )}
        </div>
      ) : (
        <div className="min-w-0">
          {wrappedContent}
          {dateAlignment === "trailing" && dateDisplay ? (
            <time
              dateTime={iso}
              className="mt-1 block text-xs text-muted-foreground"
            >
              {dateDisplay}
            </time>
          ) : null}
        </div>
      )}
    </li>
  );
};

type HorizontalItemProps = Omit<
  VerticalItemProps,
  "align" | "dateAlignment"
>;

const HorizontalItem: React.FC<HorizontalItemProps> = ({
  item,
  isLast,
  variant,
  density,
  showConnector,
  connectorStyle,
  itemClassName,
  onItemClick,
}) => {
  const accent =
    item.accent || (item.status ? STATUS_TO_ACCENT[item.status] : "default");
  const ItemIcon =
    item.icon || (item.status ? STATUS_TO_ICON[item.status] : null);
  const accentStyles = ACCENT_CLASSES[accent];

  const { display: dateDisplay, iso } = formatDate(item.date, item.dateFormat);

  const isClickable = !!(item.onClick || onItemClick || item.href);

  const cardContent = (
    <div
      className={cn(
        "text-center max-w-[16rem]",
        variant === "bordered" && "border border-border rounded-lg p-3 bg-card",
        variant === "cards" &&
          "rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-[var(--shadow-2)]",
        item.contentClassName,
      )}
    >
      {dateDisplay ? (
        <time
          dateTime={iso}
          className="block text-xs text-muted-foreground"
        >
          {dateDisplay}
        </time>
      ) : null}
      <h3 className="mt-1 text-sm font-semibold leading-tight">
        {item.title}
      </h3>
      {item.description ? (
        <p className="mt-1 text-xs text-muted-foreground leading-snug">
          {item.description}
        </p>
      ) : null}
      {item.badge ? (
        <Badge variant={item.badge.variant || "secondary"} className="mt-2">
          {item.badge.label}
        </Badge>
      ) : null}
    </div>
  );

  const wrappedContent = isClickable && !item.href ? (
    <button
      type="button"
      onClick={() => (item.onClick ? item.onClick() : onItemClick?.(item))}
      className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
    >
      {cardContent}
    </button>
  ) : item.href ? (
    <a
      href={item.href}
      onClick={() =>
        item.onClick ? item.onClick() : onItemClick?.(item)
      }
      className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md hover:opacity-90 transition"
    >
      {cardContent}
    </a>
  ) : (
    cardContent
  );

  return (
    <li
      className={cn(
        "relative flex flex-col items-center gap-3 flex-1 min-w-[10rem]",
        density === "compact" ? "px-2" : "px-4",
        itemClassName,
        item.className,
      )}
    >
      <div className="relative flex items-center justify-center w-full">
        <span
          className={cn(
            "z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border-2 ring-4",
            accentStyles.dot,
            accentStyles.ring,
            item.iconClassName,
          )}
          aria-hidden
        >
          {ItemIcon ? <ItemIcon className="h-4 w-4" /> : null}
        </span>
        {showConnector && !isLast ? (
          <span
            className={cn(
              "absolute left-1/2 top-1/2 -translate-y-1/2 right-0 -ml-px h-px",
              "w-full",
              variant === "cards" && connectorStyle === "solid"
                ? "bg-gradient-to-r from-primary/40 via-border to-transparent"
                : accentStyles.line,
              connectorStyle === "dashed" &&
                "bg-transparent border-t border-dashed border-border",
              connectorStyle === "dotted" &&
                "bg-transparent border-t border-dotted border-border",
            )}
            aria-hidden
          />
        ) : null}
      </div>
      {wrappedContent}
    </li>
  );
};

const SkeletonItem: React.FC<{
  orientation: NonNullable<OOBTimelineProps["orientation"]>;
}> = ({ orientation }) =>
  orientation === "horizontal" ? (
    <li className="flex flex-col items-center gap-3 flex-1 min-w-[10rem] px-4">
      <Skeleton className="h-8 w-8 rounded-full" />
      <div className="space-y-2 w-full">
        <Skeleton className="h-3 w-1/2 mx-auto" />
        <Skeleton className="h-4 w-3/4 mx-auto" />
        <Skeleton className="h-3 w-2/3 mx-auto" />
      </div>
    </li>
  ) : (
    <li className="relative grid grid-cols-[auto_1fr] gap-4 pb-8">
      <Skeleton className="h-7 w-7 rounded-full mt-0.5" />
      <div className="space-y-2 flex-1">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    </li>
  );

const OOBTimeline: React.FC<OOBTimelineProps> = ({
  items,
  orientation = "vertical",
  align = "left",
  variant = "default",
  density = "comfortable",
  showConnector = true,
  connectorStyle = "solid",
  dateAlignment = "inside",
  groupBy,
  groupHeading,
  title,
  description,
  headerActions,
  footer,
  isLoading = false,
  skeletonCount = 3,
  emptyMessage = "No timeline events yet.",
  emptyIcon,
  containerized = false,
  sectionType = "neutral",
  className,
  itemClassName,
  headerClassName,
  listClassName,
  onItemClick,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const groups = useMemo(() => {
    if (!groupBy) return null;
    const map = new Map<string, TimelineItem[]>();
    for (const item of items) {
      const key = computeGroupKey(item, groupBy);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return Array.from(map.entries()).map(([key, groupItems]) => ({
      key,
      items: groupItems,
    }));
  }, [items, groupBy]);

  const EmptyIcon = emptyIcon;

  const isHorizontal = orientation === "horizontal";
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  const renderList = (list: TimelineItem[]) =>
    isHorizontal ? (
      <ol
        className={cn(
          "relative flex items-start gap-2 overflow-x-auto pb-2",
          listClassName,
        )}
      >
        {list.map((item, i) => (
          <HorizontalItem
            key={item.id}
            item={item}
            isLast={i === list.length - 1}
            variant={variant}
            density={density}
            showConnector={showConnector}
            connectorStyle={connectorStyle}
            itemClassName={itemClassName}
            onItemClick={onItemClick}
            index={i}
          />
        ))}
      </ol>
    ) : (
      <ol className={cn("relative", listClassName)}>
        {list.map((item, i) => (
          <VerticalItem
            key={item.id}
            item={item}
            isLast={i === list.length - 1}
            variant={variant}
            density={density}
            align={align}
            dateAlignment={dateAlignment}
            showConnector={showConnector}
            connectorStyle={connectorStyle}
            itemClassName={itemClassName}
            onItemClick={onItemClick}
            index={i}
          />
        ))}
      </ol>
    );

  return (
    <section
      className={cn(
        "w-full",
        sectionClassFor(sectionType),
        containerized && "container mx-auto px-4",
        className,
      )}
      style={oobStyle}
    >
      {(title || description || headerActions) && (
        <header
          className={cn(
            "mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between",
            headerClassName,
          )}
        >
          <div>
            {title ? (
              <h2 className="text-xl md:text-2xl font-semibold tracking-tight">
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

      {isLoading ? (
        isHorizontal ? (
          <ol className="flex items-start gap-2 overflow-x-auto pb-2">
            {Array.from({ length: skeletonCount }).map((_, i) => (
              <SkeletonItem key={i} orientation="horizontal" />
            ))}
          </ol>
        ) : (
          <ol>
            {Array.from({ length: skeletonCount }).map((_, i) => (
              <SkeletonItem key={i} orientation="vertical" />
            ))}
          </ol>
        )
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center">
            {EmptyIcon ? (
              <EmptyIcon className="mx-auto h-8 w-8 text-muted-foreground" />
            ) : null}
            <p className="mt-2 text-sm text-muted-foreground">
              {emptyMessage}
            </p>
          </CardContent>
        </Card>
      ) : groups ? (
        <div className="space-y-8">
          {groups.map(({ key, items: groupItems }, idx) => (
            <div key={key}>
              {idx > 0 ? <Separator className="mb-6" /> : null}
              <h3 className="mb-3 text-sm font-semibold tracking-wide uppercase text-muted-foreground">
                {groupHeading ? groupHeading(key) : key}
              </h3>
              {renderList(groupItems)}
            </div>
          ))}
        </div>
      ) : (
        renderList(items)
      )}

      {footer ? <div className="mt-6">{footer}</div> : null}
    </section>
  );
};

export { OOBTimeline };
export default OOBTimeline;
