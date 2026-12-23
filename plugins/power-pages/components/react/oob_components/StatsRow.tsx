import React from "react";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ArrowUp, ArrowDown, Minus } from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from "@/lib/utils";

export type StatTrend = {
  value: number | string;
  direction: "up" | "down" | "flat";
  label?: string;
  isPositive?: boolean;
  className?: string;
};

export type StatBadge = {
  label: string;
  variant?: "default" | "secondary" | "destructive" | "outline";
};

export type StatItem = {
  id?: string;
  label: string;
  value: string | number | React.ReactNode;
  prefix?: string;
  suffix?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  trend?: StatTrend;
  progress?: number;
  progressLabel?: string;
  badge?: StatBadge;
  href?: string;
  onClick?: () => void;
  accent?: "primary" | "success" | "warning" | "destructive" | "muted" | "default";
  footer?: React.ReactNode;
};

export type OOBStatsRowProps = {
  stats: StatItem[];
  title?: string;
  description?: string;
  columns?: 1 | 2 | 3 | 4 | 5 | 6;
  variant?: "default" | "bordered" | "minimal" | "gradient" | "filled" | "glass" | "spotlight";
  size?: "sm" | "md" | "lg";
  isLoading?: boolean;
  skeletonCount?: number;
  alignment?: "left" | "center";
  containerized?: boolean;
  className?: string;
  itemClassName?: string;
  headerClassName?: string;
  gridClassName?: string;
  // Optional full-bleed background photo: KPIs render over a darkened photo
  // (strong scrim + light text). position is "background" only.
  image?: {
    src: string;
    alt: string;
    position?: "background";
    overlay?: OOBImageOverlay;
    className?: string;
  };
} & OOBStyleProps;

const ACCENT_COLORS: Record<NonNullable<StatItem["accent"]>, string> = {
  primary: "text-primary bg-primary/10",
  success: "text-accent-foreground bg-accent",
  warning: "text-secondary-foreground bg-secondary",
  destructive: "text-destructive bg-destructive/10",
  muted: "text-muted-foreground bg-muted",
  default: "text-foreground bg-muted",
};

const TREND_COLORS = {
  up: "text-foreground",
  down: "text-destructive",
  flat: "text-muted-foreground",
};

const TREND_ICONS = {
  up: ArrowUp,
  down: ArrowDown,
  flat: Minus,
};

const SIZE_MAP = {
  sm: {
    label: "text-xs",
    value: "text-xl md:text-2xl font-semibold",
    icon: "h-4 w-4",
    iconWrap: "h-8 w-8",
    padding: "p-3",
  },
  md: {
    label: "text-sm",
    value: "text-2xl md:text-3xl font-bold",
    icon: "h-5 w-5",
    iconWrap: "h-10 w-10",
    padding: "p-4",
  },
  lg: {
    label: "text-sm md:text-base",
    value: "text-3xl md:text-4xl font-bold",
    icon: "h-6 w-6",
    iconWrap: "h-12 w-12",
    padding: "p-5",
  },
} as const;

const COLUMN_MAP: Record<NonNullable<OOBStatsRowProps["columns"]>, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
  5: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5",
  6: "grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6",
};

type StatTileProps = {
  stat: StatItem;
  variant: NonNullable<OOBStatsRowProps["variant"]>;
  size: NonNullable<OOBStatsRowProps["size"]>;
  alignment: NonNullable<OOBStatsRowProps["alignment"]>;
  index?: number;
  className?: string;
};

const StatTile: React.FC<StatTileProps> = ({
  stat,
  variant,
  size,
  alignment,
  index = 0,
  className,
}) => {
  const sz = SIZE_MAP[size];
  const accentClass = ACCENT_COLORS[stat.accent || "default"];
  const Icon = stat.icon;
  const TrendIcon = stat.trend ? TREND_ICONS[stat.trend.direction] : null;
  const isCentered = alignment === "center";

  const isMinimal = variant === "minimal";
  const isFilled = variant === "filled";
  const isGradient = variant === "gradient";
  const isGlass = variant === "glass";
  const isSpotlight = variant === "spotlight";

  const isClickable = !!stat.onClick || !!stat.href;
  const valueClass = isSpotlight
    ? "text-4xl md:text-5xl lg:text-6xl font-bold tracking-tight text-gradient"
    : sz.value;

  const content = (
    <>
      <div
        className={cn(
          "flex items-start gap-3",
          isCentered && "flex-col items-center text-center",
        )}
      >
        {Icon ? (
          <div
            className={cn(
              "inline-flex items-center justify-center rounded-md flex-shrink-0",
              sz.iconWrap,
              accentClass,
              stat.iconClassName,
            )}
          >
            <Icon className={sz.icon} />
          </div>
        ) : null}
        <div className={cn("flex-1 min-w-0", isCentered && "w-full")}>
          <div
            className={cn(
              "flex items-center gap-2",
              isCentered && "justify-center",
            )}
          >
            <p
              className={cn(
                sz.label,
                "font-medium uppercase tracking-wide text-muted-foreground",
              )}
            >
              {stat.label}
            </p>
            {stat.badge ? (
              <Badge
                variant={stat.badge.variant || "secondary"}
                className="text-[10px] h-4 px-1.5"
              >
                {stat.badge.label}
              </Badge>
            ) : null}
          </div>
          <div
            className={cn(
              "mt-1 flex items-baseline gap-1.5 flex-wrap",
              isCentered && "justify-center",
            )}
          >
            {stat.prefix ? (
              <span className="text-base text-muted-foreground">
                {stat.prefix}
              </span>
            ) : null}
            <span className={valueClass}>{stat.value}</span>
            {stat.suffix ? (
              <span className="text-base text-muted-foreground">
                {stat.suffix}
              </span>
            ) : null}
            {stat.trend && TrendIcon ? (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 text-xs font-medium ml-1",
                  TREND_COLORS[stat.trend.direction],
                  stat.trend.className,
                )}
              >
                <TrendIcon className="h-3 w-3" />
                {stat.trend.value}
                {stat.trend.label ? (
                  <span className="ml-1 text-muted-foreground font-normal">
                    {stat.trend.label}
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
          {stat.description ? (
            <div
              className={cn(
                "mt-1.5 text-xs md:text-sm text-muted-foreground",
                isCentered && "text-center",
              )}
            >
              {stat.description}
            </div>
          ) : null}
        </div>
      </div>
      {stat.progress !== undefined ? (
        <div className="mt-3">
          <Progress
            value={Math.max(0, Math.min(100, stat.progress))}
            aria-label={stat.progressLabel || `${stat.label} progress`}
          />
          {stat.progressLabel ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {stat.progressLabel}
            </p>
          ) : null}
        </div>
      ) : null}
      {stat.footer ? <div className="mt-3">{stat.footer}</div> : null}
    </>
  );

  const inner = isSpotlight ? (
    <div
      className={cn(
        "h-full py-4 md:py-6",
        index > 0 && "sm:border-l sm:border-border sm:pl-6",
        isClickable && "rounded-[var(--radius-lg)] transition hover:bg-muted/40",
        className,
      )}
    >
      {content}
    </div>
  ) : isMinimal ? (
    <div
      className={cn(
        sz.padding,
        isClickable && "rounded-md transition hover:bg-muted/50",
        className,
      )}
    >
      {content}
    </div>
  ) : (
    <Card
      className={cn(
        "h-full",
        isFilled && "bg-muted/40",
        isGradient &&
          "bg-gradient-to-br from-primary/5 to-transparent border-primary/10",
        isGlass && "surface-glass",
        variant === "bordered" && "border-2",
        isClickable && "transition hover:shadow-md hover:border-primary/40",
        className,
      )}
    >
      <CardContent className={sz.padding}>{content}</CardContent>
    </Card>
  );

  if (stat.href) {
    return (
      <a
        href={stat.href}
        className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
        aria-label={`${stat.label}: ${typeof stat.value === "string" || typeof stat.value === "number" ? stat.value : ""}`}
      >
        {inner}
      </a>
    );
  }
  if (stat.onClick) {
    return (
      <button
        type="button"
        onClick={stat.onClick}
        className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
      >
        {inner}
      </button>
    );
  }
  return inner;
};

const SkeletonTile: React.FC<{
  variant: NonNullable<OOBStatsRowProps["variant"]>;
  size: NonNullable<OOBStatsRowProps["size"]>;
}> = ({ variant, size }) => {
  const sz = SIZE_MAP[size];
  if (variant === "minimal") {
    return (
      <div className={cn(sz.padding, "space-y-2")}>
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-3 w-1/3" />
      </div>
    );
  }
  return (
    <Card>
      <CardContent className={cn(sz.padding, "space-y-2")}>
        <div className="flex items-start gap-3">
          <Skeleton className={cn("rounded-md", sz.iconWrap)} />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-7 w-1/2" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

const OOBStatsRow: React.FC<OOBStatsRowProps> = ({
  stats,
  title,
  description,
  columns,
  variant = "default",
  size = "md",
  isLoading = false,
  skeletonCount,
  alignment = "left",
  containerized = false,
  className,
  itemClassName,
  headerClassName,
  gridClassName,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
  image,
}) => {
  const computedColumns: NonNullable<OOBStatsRowProps["columns"]> =
    columns ??
    ((Math.min(Math.max(stats.length, 1), 4) as 1 | 2 | 3 | 4) || 4);

  const skeletonNum = skeletonCount ?? computedColumns;
  const items = isLoading
    ? Array.from({ length: skeletonNum }).map((_, i) => i)
    : stats;
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });
  // Full-bleed background photo: KPIs over a strong scrim. Transparent tile
  // variants (minimal/spotlight) are bumped to glass so they stay readable.
  const hasBgImage = image?.position === "background";
  const effectiveVariant =
    hasBgImage && (variant === "minimal" || variant === "spotlight")
      ? "glass"
      : variant;
  const statsHeader =
    title || description ? (
      <header
        className={cn(
          "mb-4",
          alignment === "center" && "text-center",
          headerClassName,
        )}
      >
        {title ? (
          <h2 className="text-xl md:text-2xl font-semibold tracking-tight">
            {title}
          </h2>
        ) : null}
        {description ? (
          <p
            className={cn(
              "mt-1 text-sm md:text-base",
              hasBgImage ? "opacity-90" : "text-muted-foreground",
            )}
          >
            {description}
          </p>
        ) : null}
      </header>
    ) : null;
  const statsGrid = (
    <div className={cn("grid gap-4", COLUMN_MAP[computedColumns], gridClassName)}>
      {isLoading
        ? (items as number[]).map((i) => (
            <SkeletonTile key={i} variant={effectiveVariant} size={size} />
          ))
        : (items as StatItem[]).map((stat, i) => (
            <StatTile
              key={stat.id || `${stat.label}-${i}`}
              stat={stat}
              variant={effectiveVariant}
              size={size}
              alignment={alignment}
              index={i}
              className={itemClassName}
            />
          ))}
    </div>
  );

  return (
    <section
      className={cn(
        "w-full",
        hasBgImage
          ? "relative overflow-hidden text-on-scrim"
          : containerized && "container mx-auto px-4",
        className,
      )}
      style={oobStyle}
    >
      {hasBgImage && image ? (
        <>
          <img
            src={image.src}
            alt={image.alt}
            className={cn(
              "absolute inset-0 h-full w-full object-cover",
              image.className,
            )}
          />
          <div
            className={cn(
              "absolute inset-0",
              overlayClass(image.overlay, { fallback: "scrim", strong: true }),
            )}
            aria-hidden
          />
        </>
      ) : null}
      {hasBgImage ? (
        <div className="relative z-10 container mx-auto px-4 py-12 md:py-16">
          {statsHeader}
          {statsGrid}
        </div>
      ) : (
        <>
          {statsHeader}
          {statsGrid}
        </>
      )}
    </section>
  );
};

export { OOBStatsRow };
export default OOBStatsRow;
