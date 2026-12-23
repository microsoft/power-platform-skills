import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Label as RLabel,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  RadialBar,
  RadialBarChart,
  Radar,
  RadarChart,
  ReferenceLine,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { BarChart3 } from "lucide-react";
import { cn, type OOBStyle } from "@/lib/utils";

type LegendContentProps = {
  className?: string;
  hideIcon?: boolean;
  nameKey?: string;
};
const LegendContent = ChartLegendContent as unknown as React.ComponentType<LegendContentProps>;

type ActiveDatumHandler = (datum: Record<string, unknown>) => void;

type AccessibleTooltipContentProps = React.ComponentProps<typeof ChartTooltipContent> & {
  showVisual: boolean;
  onActiveDatumChange: ActiveDatumHandler;
};

function AccessibleTooltipContent({
  active,
  payload,
  showVisual,
  onActiveDatumChange,
  ...props
}: AccessibleTooltipContentProps) {
  const lastSignatureRef = useRef("");
  const activeDatum = active && payload?.length
    ? payload[0]?.payload as Record<string, unknown> | undefined
    : undefined;
  const signature = activeDatum
    ? Object.entries(activeDatum)
        .map(([key, value]) => `${key}:${String(value)}`)
        .join("|")
    : "";

  useEffect(() => {
    if (!signature) {
      lastSignatureRef.current = "";
      return;
    }
    if (signature !== lastSignatureRef.current && activeDatum) {
      lastSignatureRef.current = signature;
      onActiveDatumChange(activeDatum);
    }
  }, [activeDatum, onActiveDatumChange, signature]);

  return showVisual ? (
    <ChartTooltipContent active={active} payload={payload} {...props} />
  ) : null;
}

export type ChartType =
  | "line"
  | "area"
  | "bar"
  | "hbar"
  | "pie"
  | "donut"
  | "radar"
  | "scatter"
  | "radial"
  | "composed"
  | "sparkline";

export type ChartCurveType =
  | "linear"
  | "monotone"
  | "step"
  | "stepBefore"
  | "stepAfter"
  | "natural"
  | "basis";

export type ChartSeries = {
  dataKey: string;
  name?: string;
  color?: string;
  chartColorSlot?: 1 | 2 | 3 | 4 | 5;
  type?: "line" | "bar" | "area";
  stackId?: string;
  yAxisId?: string;
  hidden?: boolean;
  fillOpacity?: number;
  strokeWidth?: number;
  strokeDasharray?: string;
  curveType?: ChartCurveType;
  showDots?: boolean;
  showLabels?: boolean;
  formatter?: (value: number | string) => string;
  unit?: string;
};

export type ChartReferenceLine = {
  axis: "x" | "y";
  value: number | string;
  label?: string;
  color?: string;
  strokeDasharray?: string;
  yAxisId?: string;
};

export type ChartTrend = {
  value: number | string;
  direction: "up" | "down" | "flat";
  label?: string;
  className?: string;
};

export type OOBChartsProps = {
  type: ChartType;
  data: Array<Record<string, unknown>>;
  series?: ChartSeries[];

  pieDataKey?: string;
  pieNameKey?: string;
  pieInnerRadius?: number | string;
  pieOuterRadius?: number | string;
  pieStartAngle?: number;
  pieEndAngle?: number;
  pieLabel?: boolean | "name" | "percent" | "value" | "name+value";
  pieCenterLabel?: React.ReactNode;
  pieCenterSublabel?: React.ReactNode;
  pieColors?: string[];

  xAxisKey?: string;
  xAxisLabel?: string;
  yAxisLabel?: string;
  xAxisHidden?: boolean;
  yAxisHidden?: boolean;
  xAxisFormatter?: (value: unknown) => string;
  yAxisFormatter?: (value: unknown) => string;
  xAxisAngle?: number;
  yAxisDomain?: [
    number | "auto" | "dataMin" | "dataMax",
    number | "auto" | "dataMin" | "dataMax",
  ];
  yAxisWidth?: number;
  yAxisOrientation?: "left" | "right";
  rightYAxis?: boolean;
  rightYAxisFormatter?: (value: unknown) => string;
  rightYAxisLabel?: string;

  referenceLines?: ChartReferenceLine[];

  showGrid?: boolean;
  gridDashed?: boolean;
  gridHorizontal?: boolean;
  gridVertical?: boolean;
  showLegend?: boolean;
  legendPosition?: "top" | "bottom";
  showTooltip?: boolean;
  tooltipFormatter?: (
    value: number | string,
    name?: string,
  ) => React.ReactNode;
  tooltipLabelFormatter?: (label: unknown) => React.ReactNode;
  tooltipIndicator?: "line" | "dot" | "dashed";

  barRadius?: number;
  barCategoryGap?: string | number;
  stackOffset?: "expand" | "none" | "wiggle" | "silhouette" | "sign";

  height?: number | string;
  aspectRatio?: number;
  minHeight?: number | string;

  title?: string;
  description?: string | React.ReactNode;
  trend?: ChartTrend;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  card?: boolean;
  containerized?: boolean;
  className?: string;
  style?: OOBStyle;
  cardClassName?: string;
  headerClassName?: string;
  contentClassName?: string;
  chartClassName?: string;
  footerClassName?: string;
  surface?: "flat" | "card" | "glass";
  fillStyle?: "solid" | "gradient";
  legendStyle?: "default" | "chip";

  isLoading?: boolean;
  loadingMessage?: string;
  emptyTitle?: string;
  emptyMessage?: string;
  emptyIcon?: React.ComponentType<{ className?: string }>;

  animate?: boolean;
  animationDuration?: number;

  ariaLabel?: string;
  ariaDescription?: string;
};

const DEFAULT_HEIGHT = 320;
const SPARKLINE_HEIGHT = 60;
const COLOR_SLOT_COUNT = 5;

function resolveSeriesColor(s: ChartSeries, index: number): string {
  if (s.color) return s.color;
  const slot = s.chartColorSlot ?? ((index % COLOR_SLOT_COUNT) + 1);
  return `hsl(var(--chart-${slot}))`;
}

function buildChartConfig(
  series: ChartSeries[] | undefined,
  data: OOBChartsProps["data"],
  pieNameKey: string,
  pieColors?: string[],
): ChartConfig {
  const cfg: ChartConfig = {};
  if (series && series.length) {
    series.forEach((s, i) => {
      cfg[s.dataKey] = {
        label: s.name || s.dataKey,
        color: resolveSeriesColor(s, i),
      };
    });
    return cfg;
  }
  data.forEach((row, i) => {
    const key = String(row[pieNameKey] ?? `slice-${i}`);
    const color =
      pieColors?.[i % pieColors.length] ??
      `hsl(var(--chart-${(i % COLOR_SLOT_COUNT) + 1}))`;
    cfg[key] = { label: key, color };
  });
  return cfg;
}

function pickXAxisKey(
  explicit: string | undefined,
  data: OOBChartsProps["data"],
  series: ChartSeries[] | undefined,
): string {
  if (explicit) return explicit;
  if (!data.length) return "name";
  const seriesKeys = new Set((series ?? []).map((s) => s.dataKey));
  const candidates = Object.keys(data[0]).filter((k) => !seriesKeys.has(k));
  return candidates[0] || "name";
}

function isEmpty(data: OOBChartsProps["data"]): boolean {
  return !data || data.length === 0;
}

function gridStroke(dashed?: boolean): string | undefined {
  return dashed ? "4 4" : undefined;
}

function gradientId(prefix: string, dataKey: string): string {
  return `${prefix}-${dataKey.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function renderChartLegend(
  legendPosition: OOBChartsProps["legendPosition"],
  legendStyle: OOBChartsProps["legendStyle"],
  nameKey?: string,
) {
  return (
    <ChartLegend
      verticalAlign={legendPosition ?? "bottom"}
      content={
        <LegendContent
          nameKey={nameKey}
          className={cn(
            "flex-wrap",
            "[&>div>div:first-child]:border [&>div>div:first-child]:border-current",
            "forced-colors:[&>div>div:first-child]:forced-color-adjust-none forced-colors:[&>div>div:first-child]:border-white",
            "forced-colors:[&>div:nth-child(2)>div:first-child]:rounded-full",
            "forced-colors:[&>div:nth-child(3)>div:first-child]:rotate-45",
            "forced-colors:[&>div:nth-child(4)>div:first-child]:border-dashed",
            "forced-colors:[&>div:nth-child(5)>div:first-child]:border-double forced-colors:[&>div:nth-child(5)>div:first-child]:border-[3px]",
            legendStyle === "chip" &&
              "gap-2 [&>div]:rounded-full [&>div]:border [&>div]:border-border [&>div]:bg-muted/40 [&>div]:px-2.5 [&>div]:py-1"
          )}
        />
      }
    />
  );
}

function renderCartesianGradients(series: ChartSeries[], gradientIdPrefix: string) {
  const visibleFillSeries = series
    .map((s, i) => ({ series: s, index: i }))
    .filter(({ series: s }) => !s.hidden && (s.type === "area" || s.type === "bar" || !s.type));
  if (!visibleFillSeries.length) return null;

  return (
    <defs>
      {visibleFillSeries.map(({ series: s, index: i }) => {
        const slot = s.chartColorSlot ?? ((i % COLOR_SLOT_COUNT) + 1);
        return (
          <linearGradient key={s.dataKey} id={gradientId(gradientIdPrefix, s.dataKey)} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={`hsl(var(--chart-${slot}) / 0.65)`} />
            <stop offset="100%" stopColor={`hsl(var(--chart-${slot}) / 0.08)`} />
          </linearGradient>
        );
      })}
    </defs>
  );
}

function ChartEmpty({
  title,
  message,
  icon: Icon = BarChart3,
  height,
}: {
  title?: string;
  message?: string;
  icon?: React.ComponentType<{ className?: string }>;
  height: number | string;
}) {
  return (
    <div
      className="flex w-full flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border bg-muted/20 p-6 text-center"
      style={{ minHeight: typeof height === "number" ? `${height}px` : height }}
      role="status"
    >
      <Icon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
      {title ? (
        <p className="text-sm font-medium text-foreground">{title}</p>
      ) : null}
      {message ? (
        <p className="text-xs text-muted-foreground">{message}</p>
      ) : null}
    </div>
  );
}

function ChartSkeleton({
  height,
  message,
}: {
  height: number | string;
  message?: string;
}) {
  return (
    <div
      className="flex w-full flex-col items-stretch gap-3"
      role="status"
      aria-label={message || "Chart loading"}
    >
      <Skeleton
        className="w-full"
        style={{
          height: typeof height === "number" ? `${height}px` : height,
        }}
      />
      <div className="flex gap-3">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-16" />
      </div>
    </div>
  );
}

function renderReferenceLines(
  refs: ChartReferenceLine[] | undefined,
  defaultYAxisId?: string,
) {
  if (!refs?.length) return null;
  return refs.map((r, i) => (
    <ReferenceLine
      key={`ref-${i}`}
      x={r.axis === "x" ? r.value : undefined}
      y={r.axis === "y" ? r.value : undefined}
      yAxisId={r.axis === "y" ? r.yAxisId ?? defaultYAxisId : undefined}
      stroke={r.color || "hsl(var(--muted-foreground))"}
      strokeDasharray={r.strokeDasharray ?? "4 4"}
      label={
        r.label
          ? { value: r.label, position: "insideTopRight", fill: "hsl(var(--muted-foreground))", fontSize: 11 }
          : undefined
      }
    />
  ));
}

function defaultRadius(
  type: ChartType,
  series: ChartSeries[],
  barRadius?: number,
): number | [number, number, number, number] {
  if (barRadius !== undefined) return barRadius;
  const stackedKeys = series.filter((s) => s.stackId).length;
  if (stackedKeys > 0) return 0;
  if (type === "hbar") return 4;
  return 4;
}

function CartesianAxes({
  type,
  xAxisKey,
  xAxisHidden,
  yAxisHidden,
  xAxisFormatter,
  yAxisFormatter,
  xAxisAngle,
  xAxisLabel,
  yAxisLabel,
  yAxisDomain,
  yAxisWidth,
  yAxisOrientation,
  rightYAxis,
  rightYAxisFormatter,
  rightYAxisLabel,
}: {
  type: ChartType;
  xAxisKey: string;
  xAxisHidden?: boolean;
  yAxisHidden?: boolean;
  xAxisFormatter?: (v: unknown) => string;
  yAxisFormatter?: (v: unknown) => string;
  xAxisAngle?: number;
  xAxisLabel?: string;
  yAxisLabel?: string;
  yAxisDomain?: OOBChartsProps["yAxisDomain"];
  yAxisWidth?: number;
  yAxisOrientation?: "left" | "right";
  rightYAxis?: boolean;
  rightYAxisFormatter?: (v: unknown) => string;
  rightYAxisLabel?: string;
}) {
  const isHorizontal = type === "hbar";
  const tickLineColor = "hsl(var(--muted-foreground))";
  const tickFontSize = 11;
  const xProps = {
    tickLine: false,
    axisLine: false,
    tickMargin: 8,
    tick: { fontSize: tickFontSize, fill: tickLineColor },
    hide: xAxisHidden,
    angle: xAxisAngle,
    height: xAxisAngle ? 60 : undefined,
    textAnchor: xAxisAngle ? "end" : undefined,
    label: xAxisLabel
      ? { value: xAxisLabel, position: "insideBottom" as const, offset: -4, fill: tickLineColor, fontSize: 12 }
      : undefined,
  } as const;
  const yProps = {
    tickLine: false,
    axisLine: false,
    tickMargin: 8,
    tick: { fontSize: tickFontSize, fill: tickLineColor },
    width: yAxisWidth ?? (isHorizontal ? 100 : 48),
    hide: yAxisHidden,
    domain: yAxisDomain,
    orientation: yAxisOrientation,
    label: yAxisLabel
      ? { value: yAxisLabel, angle: -90, position: "insideLeft" as const, offset: 10, fill: tickLineColor, fontSize: 12 }
      : undefined,
  } as const;

  if (isHorizontal) {
    return (
      <>
        <XAxis
          type="number"
          {...xProps}
          tickFormatter={(v: unknown) =>
            xAxisFormatter ? xAxisFormatter(v) : String(v)
          }
        />
        <YAxis
          type="category"
          dataKey={xAxisKey}
          {...yProps}
          tickFormatter={(v: unknown) =>
            yAxisFormatter ? yAxisFormatter(v) : String(v)
          }
        />
      </>
    );
  }
  return (
    <>
      <XAxis
        dataKey={xAxisKey}
        {...xProps}
        tickFormatter={(v: unknown) =>
          xAxisFormatter ? xAxisFormatter(v) : String(v)
        }
      />
      <YAxis
        {...yProps}
        tickFormatter={(v: unknown) =>
          yAxisFormatter ? yAxisFormatter(v) : String(v)
        }
      />
      {rightYAxis ? (
        <YAxis
          yAxisId="right"
          orientation="right"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          tick={{ fontSize: tickFontSize, fill: tickLineColor }}
          width={48}
          tickFormatter={(v: unknown) =>
            rightYAxisFormatter ? rightYAxisFormatter(v) : String(v)
          }
          label={
            rightYAxisLabel
              ? { value: rightYAxisLabel, angle: 90, position: "insideRight" as const, offset: 10, fill: tickLineColor, fontSize: 12 }
              : undefined
          }
        />
      ) : null}
    </>
  );
}

function renderCartesianSeries(
  type: ChartType,
  series: ChartSeries[],
  animate: boolean,
  animationDuration: number,
  barRadius: number | undefined,
  fillStyle: OOBChartsProps["fillStyle"],
  gradientIdPrefix: string,
) {
  return series
    .filter((s) => !s.hidden)
    .map((s) => {
      const color = `var(--color-${s.dataKey})`;
      const seriesType =
        type === "composed"
          ? s.type || "bar"
          : type === "hbar"
            ? "bar"
            : type;
      const fill =
        fillStyle === "gradient" && (seriesType === "area" || seriesType === "bar")
          ? `url(#${gradientId(gradientIdPrefix, s.dataKey)})`
          : color;
      const common = {
        // NOTE: `key` is intentionally NOT spread here — React warns when a
        // key arrives via {...spread}. It's passed directly on <Line>/<Area>/
        // <Bar> below instead.
        dataKey: s.dataKey,
        name: s.name || s.dataKey,
        yAxisId: s.yAxisId,
        isAnimationActive: animate,
        animationDuration,
      } as const;

      if (seriesType === "line") {
        return (
          <Line
            key={s.dataKey}
            {...common}
            type={s.curveType ?? "monotone"}
            stroke={color}
            strokeWidth={s.strokeWidth ?? 2}
            strokeDasharray={s.strokeDasharray}
            dot={s.showDots ?? false}
            activeDot={{ r: 4 }}
          >
            {s.showLabels ? (
              <LabelList
                dataKey={s.dataKey}
                position="top"
                className="fill-foreground"
                fontSize={11}
              />
            ) : null}
          </Line>
        );
      }
      if (seriesType === "area") {
        return (
          <Area
            key={s.dataKey}
            {...common}
            type={s.curveType ?? "monotone"}
            stroke={color}
            fill={fill}
            fillOpacity={fillStyle === "gradient" ? 1 : s.fillOpacity ?? 0.2}
            strokeWidth={s.strokeWidth ?? 2}
            stackId={s.stackId}
            dot={s.showDots ?? false}
          />
        );
      }
      return (
        <Bar
          key={s.dataKey}
          {...common}
          fill={fill}
          stackId={s.stackId}
          radius={defaultRadius(type, series, barRadius)}
          maxBarSize={64}
        >
          {s.showLabels ? (
            <LabelList
              dataKey={s.dataKey}
              position={type === "hbar" ? "right" : "top"}
              className="fill-foreground"
              fontSize={11}
            />
          ) : null}
        </Bar>
      );
    });
}

function CartesianBody({
  type,
  data,
  series,
  xAxisKey,
  xAxisHidden,
  yAxisHidden,
  xAxisFormatter,
  yAxisFormatter,
  xAxisAngle,
  xAxisLabel,
  yAxisLabel,
  yAxisDomain,
  yAxisWidth,
  yAxisOrientation,
  rightYAxis,
  rightYAxisFormatter,
  rightYAxisLabel,
  showGrid,
  gridDashed,
  gridHorizontal,
  gridVertical,
  showLegend,
  legendPosition,
  legendStyle,
  showTooltip,
  tooltipFormatter,
  tooltipLabelFormatter,
  tooltipIndicator,
  barRadius,
  barCategoryGap,
  stackOffset,
  referenceLines,
  fillStyle = "solid",
  animate,
  animationDuration,
  gradientIdPrefix,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  series: ChartSeries[];
  xAxisKey: string;
  animate: boolean;
  animationDuration: number;
  gradientIdPrefix: string;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  const isHorizontal = type === "hbar";
  const Wrapper =
    type === "composed"
      ? ComposedChart
      : type === "area"
        ? AreaChart
        : type === "line"
          ? LineChart
          : BarChart;

  return (
    <Wrapper
      data={data}
      width={width}
      height={height}
      layout={isHorizontal ? "vertical" : "horizontal"}
      barCategoryGap={barCategoryGap}
      stackOffset={stackOffset}
      margin={{ top: 12, right: 12, left: 0, bottom: xAxisAngle ? 24 : 4 }}
      accessibilityLayer
    >
      {fillStyle === "gradient" ? renderCartesianGradients(series, gradientIdPrefix) : null}
      {showGrid ? (
        <CartesianGrid
          horizontal={gridHorizontal ?? !isHorizontal}
          vertical={gridVertical ?? isHorizontal}
          strokeDasharray={gridStroke(gridDashed ?? true)}
        />
      ) : null}
      <CartesianAxes
        type={type}
        xAxisKey={xAxisKey}
        xAxisHidden={xAxisHidden}
        yAxisHidden={yAxisHidden}
        xAxisFormatter={xAxisFormatter}
        yAxisFormatter={yAxisFormatter}
        xAxisAngle={xAxisAngle}
        xAxisLabel={xAxisLabel}
        yAxisLabel={yAxisLabel}
        yAxisDomain={yAxisDomain}
        yAxisWidth={yAxisWidth}
        yAxisOrientation={yAxisOrientation}
        rightYAxis={rightYAxis}
        rightYAxisFormatter={rightYAxisFormatter}
        rightYAxisLabel={rightYAxisLabel}
      />
      <ChartTooltip
        cursor={showTooltip ? { fill: "hsl(var(--muted) / 0.4)" } : false}
        content={
          <AccessibleTooltipContent
            showVisual={!!showTooltip}
            onActiveDatumChange={onActiveDatumChange}
            indicator={tooltipIndicator ?? "dot"}
            labelFormatter={
              tooltipLabelFormatter as
                | ((label: unknown) => React.ReactNode)
                | undefined
            }
            formatter={
              tooltipFormatter
                ? (value, name) =>
                    tooltipFormatter(value as number | string, name as string)
                : undefined
            }
          />
        }
      />
      {showLegend ? (
        renderChartLegend(legendPosition, legendStyle)
      ) : null}
      {renderReferenceLines(referenceLines)}
      {renderCartesianSeries(
        type,
        series,
        animate,
        animationDuration,
        barRadius,
        fillStyle,
        gradientIdPrefix,
      )}
    </Wrapper>
  );
}

function PieBody({
  type,
  data,
  pieDataKey,
  pieNameKey,
  pieInnerRadius,
  pieOuterRadius,
  pieStartAngle,
  pieEndAngle,
  pieLabel,
  pieCenterLabel,
  pieCenterSublabel,
  pieColors,
  showLegend,
  legendPosition,
  legendStyle,
  showTooltip,
  tooltipFormatter,
  animate,
  animationDuration,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  animate: boolean;
  animationDuration: number;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  const valueKey = pieDataKey || "value";
  const nameKey = pieNameKey || "name";
  const isDonut = type === "donut";
  const inner =
    pieInnerRadius ?? (isDonut ? "55%" : 0);
  const outer = pieOuterRadius ?? "85%";

  return (
    <PieChart width={width} height={height} accessibilityLayer>
      <ChartTooltip
        content={
          <AccessibleTooltipContent
            showVisual={!!showTooltip}
            onActiveDatumChange={onActiveDatumChange}
            hideLabel
            nameKey={nameKey}
            formatter={
              tooltipFormatter
                ? (value, name) =>
                    tooltipFormatter(value as number | string, name as string)
                : undefined
            }
          />
        }
      />
      <Pie
        data={data}
        dataKey={valueKey}
        nameKey={nameKey}
        innerRadius={inner}
        outerRadius={outer}
        startAngle={pieStartAngle ?? 90}
        endAngle={pieEndAngle ?? -270}
        paddingAngle={2}
        isAnimationActive={animate}
        animationDuration={animationDuration}
        label={
          (pieLabel === true || pieLabel === "name"
            ? (entry: { [k: string]: unknown }) => String(entry[nameKey] ?? "")
            : pieLabel === "value"
              ? (entry: { [k: string]: unknown }) =>
                  String(entry[valueKey] ?? "")
              : pieLabel === "percent"
                ? ({ percent }: { percent?: number }) =>
                    percent !== undefined ? `${(percent * 100).toFixed(0)}%` : ""
                : pieLabel === "name+value"
                  ? (entry: { [k: string]: unknown }) =>
                      `${entry[nameKey] ?? ""} (${entry[valueKey] ?? ""})`
                  : false) as never
        }
        labelLine={
          pieLabel === true ||
          pieLabel === "name" ||
          pieLabel === "value" ||
          pieLabel === "name+value"
        }
      >
        {data.map((row, i) => {
          const sliceName = String(row[nameKey] ?? `slice-${i}`);
          const fallback = `hsl(var(--chart-${(i % COLOR_SLOT_COUNT) + 1}))`;
          const fill =
            pieColors?.[i % pieColors.length] ??
            (`var(--color-${sliceName})` || fallback);
          const sliceValue = row[valueKey];
          return (
            <Cell
              key={`cell-${i}`}
              fill={fill}
              role="img"
              aria-label={`${sliceName}: ${String(sliceValue ?? "")}`}
            />
          );
        })}
        {isDonut && (pieCenterLabel || pieCenterSublabel) ? (
          <RLabel
            position="center"
            content={({ viewBox }) => {
              if (!viewBox || !("cx" in viewBox) || !("cy" in viewBox))
                return null;
              const cx = viewBox.cx as number;
              const cy = viewBox.cy as number;
              return (
                <g>
                  {pieCenterLabel ? (
                    <text
                      x={cx}
                      y={cy - 6}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      className="fill-foreground text-2xl font-semibold"
                    >
                      {pieCenterLabel as string}
                    </text>
                  ) : null}
                  {pieCenterSublabel ? (
                    <text
                      x={cx}
                      y={cy + 18}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      className="fill-muted-foreground text-xs"
                    >
                      {pieCenterSublabel as string}
                    </text>
                  ) : null}
                </g>
              );
            }}
          />
        ) : null}
      </Pie>
      {showLegend ? (
        renderChartLegend(legendPosition, legendStyle, nameKey)
      ) : null}
    </PieChart>
  );
}

function RadarBody({
  data,
  series,
  xAxisKey,
  showGrid,
  showLegend,
  legendPosition,
  legendStyle,
  showTooltip,
  tooltipFormatter,
  animate,
  animationDuration,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  series: ChartSeries[];
  xAxisKey: string;
  animate: boolean;
  animationDuration: number;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  return (
    <RadarChart data={data} width={width} height={height} accessibilityLayer>
      {showGrid ? <PolarGrid /> : null}
      <PolarAngleAxis dataKey={xAxisKey} tick={{ fontSize: 11 }} />
      <PolarRadiusAxis tick={{ fontSize: 10 }} />
      <ChartTooltip
        content={
          <AccessibleTooltipContent
            showVisual={!!showTooltip}
            onActiveDatumChange={onActiveDatumChange}
            formatter={
              tooltipFormatter
                ? (value, name) =>
                    tooltipFormatter(value as number | string, name as string)
                : undefined
            }
          />
        }
      />
      {series
        .filter((s) => !s.hidden)
        .map((s) => (
          <Radar
            key={s.dataKey}
            dataKey={s.dataKey}
            name={s.name || s.dataKey}
            stroke={`var(--color-${s.dataKey})`}
            fill={`var(--color-${s.dataKey})`}
            fillOpacity={s.fillOpacity ?? 0.25}
            strokeWidth={s.strokeWidth ?? 2}
            isAnimationActive={animate}
            animationDuration={animationDuration}
            dot={s.showDots ?? false}
          />
        ))}
      {showLegend ? (
        renderChartLegend(legendPosition, legendStyle)
      ) : null}
    </RadarChart>
  );
}

function ScatterBody({
  data,
  series,
  xAxisKey,
  xAxisFormatter,
  yAxisFormatter,
  xAxisLabel,
  yAxisLabel,
  yAxisDomain,
  showGrid,
  gridDashed,
  showLegend,
  legendPosition,
  legendStyle,
  showTooltip,
  tooltipFormatter,
  animate,
  animationDuration,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  series: ChartSeries[];
  xAxisKey: string;
  animate: boolean;
  animationDuration: number;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  const tickColor = "hsl(var(--muted-foreground))";
  return (
    <ScatterChart width={width} height={height} accessibilityLayer margin={{ top: 12, right: 12, left: 0, bottom: 4 }}>
      {showGrid ? (
        <CartesianGrid strokeDasharray={gridStroke(gridDashed ?? true)} />
      ) : null}
      <XAxis
        type="number"
        dataKey={xAxisKey}
        tickLine={false}
        axisLine={false}
        tick={{ fontSize: 11, fill: tickColor }}
        tickFormatter={(v) => (xAxisFormatter ? xAxisFormatter(v) : String(v))}
        label={
          xAxisLabel
            ? { value: xAxisLabel, position: "insideBottom" as const, offset: -4, fill: tickColor, fontSize: 12 }
            : undefined
        }
      />
      <YAxis
        type="number"
        tickLine={false}
        axisLine={false}
        tick={{ fontSize: 11, fill: tickColor }}
        tickFormatter={(v) => (yAxisFormatter ? yAxisFormatter(v) : String(v))}
        domain={yAxisDomain}
        label={
          yAxisLabel
            ? { value: yAxisLabel, angle: -90, position: "insideLeft" as const, offset: 10, fill: tickColor, fontSize: 12 }
            : undefined
        }
      />
      <ZAxis range={[60, 240]} />
      <ChartTooltip
        cursor={showTooltip ? { strokeDasharray: "3 3" } : false}
        content={
          <AccessibleTooltipContent
            showVisual={!!showTooltip}
            onActiveDatumChange={onActiveDatumChange}
            formatter={
              tooltipFormatter
                ? (value, name) =>
                    tooltipFormatter(value as number | string, name as string)
                : undefined
            }
          />
        }
      />
      {series
        .filter((s) => !s.hidden)
        .map((s) => (
          <Scatter
            key={s.dataKey}
            name={s.name || s.dataKey}
            dataKey={s.dataKey}
            data={data}
            fill={`var(--color-${s.dataKey})`}
            isAnimationActive={animate}
            animationDuration={animationDuration}
          />
        ))}
      {showLegend ? (
        renderChartLegend(legendPosition, legendStyle)
      ) : null}
    </ScatterChart>
  );
}

function RadialBody({
  data,
  pieDataKey,
  pieNameKey,
  pieInnerRadius,
  pieOuterRadius,
  pieStartAngle,
  pieEndAngle,
  pieColors,
  showLegend,
  legendPosition,
  legendStyle,
  showTooltip,
  tooltipFormatter,
  animate,
  animationDuration,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  animate: boolean;
  animationDuration: number;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  const valueKey = pieDataKey || "value";
  const nameKey = pieNameKey || "name";
  return (
    <RadialBarChart
      data={data}
      width={width}
      height={height}
      innerRadius={pieInnerRadius ?? "20%"}
      outerRadius={pieOuterRadius ?? "100%"}
      startAngle={pieStartAngle ?? 90}
      endAngle={pieEndAngle ?? -270}
      accessibilityLayer
    >
      <ChartTooltip
        content={
          <AccessibleTooltipContent
            showVisual={!!showTooltip}
            onActiveDatumChange={onActiveDatumChange}
            hideLabel
            nameKey={nameKey}
            formatter={
              tooltipFormatter
                ? (value, name) =>
                    tooltipFormatter(value as number | string, name as string)
                : undefined
            }
          />
        }
      />
      <RadialBar
        dataKey={valueKey}
        background
        cornerRadius={6}
        isAnimationActive={animate}
        animationDuration={animationDuration}
      >
        {data.map((row, i) => {
          const sliceName = String(row[nameKey] ?? `slice-${i}`);
          const fallback = `hsl(var(--chart-${(i % COLOR_SLOT_COUNT) + 1}))`;
          const fill =
            pieColors?.[i % pieColors.length] ??
            (`var(--color-${sliceName})` || fallback);
          const sliceValue = row[valueKey];
          return (
            <Cell
              key={`rcell-${i}`}
              fill={fill}
              role="img"
              aria-label={`${sliceName}: ${String(sliceValue ?? "")}`}
            />
          );
        })}
      </RadialBar>
      {showLegend ? (
        renderChartLegend(legendPosition, legendStyle, nameKey)
      ) : null}
    </RadialBarChart>
  );
}

function SparklineBody({
  data,
  series,
  xAxisKey,
  animate,
  animationDuration,
  onActiveDatumChange,
  width,
  height,
}: OOBChartsProps & {
  series: ChartSeries[];
  xAxisKey: string;
  animate: boolean;
  animationDuration: number;
  onActiveDatumChange: ActiveDatumHandler;
  width?: number;
  height?: number;
}) {
  return (
    <LineChart
      data={data}
      width={width}
      height={height}
      margin={{ top: 2, right: 2, left: 2, bottom: 2 }}
      accessibilityLayer
    >
      <XAxis dataKey={xAxisKey} hide />
      <YAxis hide />
      <ChartTooltip
        cursor={false}
        content={
          <AccessibleTooltipContent
            showVisual={false}
            onActiveDatumChange={onActiveDatumChange}
          />
        }
      />
      {series
        .filter((s) => !s.hidden)
        .map((s) => (
          <Line
            key={s.dataKey}
            dataKey={s.dataKey}
            type={s.curveType ?? "monotone"}
            stroke={`var(--color-${s.dataKey})`}
            strokeWidth={s.strokeWidth ?? 2}
            dot={false}
            isAnimationActive={animate}
            animationDuration={animationDuration}
          />
        ))}
    </LineChart>
  );
}

function TrendBadge({ trend }: { trend?: ChartTrend }) {
  if (!trend) return null;
  const tone =
    trend.direction === "up"
      ? "text-primary"
      : trend.direction === "down"
        ? "text-destructive"
        : "text-muted-foreground";
  const arrow =
    trend.direction === "up" ? "↑" : trend.direction === "down" ? "↓" : "→";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium",
        tone,
        trend.className,
      )}
    >
      <span aria-hidden="true">{arrow}</span>
      {trend.value}
      {trend.label ? (
        <span className="text-muted-foreground font-normal">{trend.label}</span>
      ) : null}
    </span>
  );
}

const OOBCharts: React.FC<OOBChartsProps> = (props) => {
  const {
    type,
    data,
    series,
    pieNameKey = "name",
    pieColors,
    xAxisKey: xAxisKeyProp,
    showGrid = type !== "pie" &&
      type !== "donut" &&
      type !== "radial" &&
      type !== "sparkline",
    showLegend = type !== "sparkline",
    showTooltip = type !== "sparkline",
    height,
    aspectRatio,
    minHeight,
    title,
    description,
    trend,
    headerActions,
    footer,
    card = true,
    containerized = false,
    className,
    style,
    cardClassName,
    headerClassName,
    contentClassName,
    chartClassName,
    footerClassName,
    surface,
    fillStyle = "solid",
    legendStyle = "default",
    isLoading = false,
    loadingMessage,
    emptyTitle = "No data",
    emptyMessage = "There's nothing to chart yet.",
    emptyIcon,
    animate = true,
    animationDuration = 800,
    ariaLabel,
    ariaDescription,
  } = props;

  const resolvedSeries: ChartSeries[] = series ?? [];
  const xAxisKey = pickXAxisKey(xAxisKeyProp, data, resolvedSeries);
  const chartConfig = useMemo(
    () => buildChartConfig(resolvedSeries, data, pieNameKey, pieColors),
    [resolvedSeries, data, pieNameKey, pieColors],
  );
  const labelledById = useId();
  const describedById = useId();
  const dataSummaryId = useId();
  const gradientIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const chartRegionRef = useRef<HTMLDivElement>(null);
  const chartKeyboardFocusedRef = useRef(false);
  const [activeDataAnnouncement, setActiveDataAnnouncement] = useState("");
  const isSparkline = type === "sparkline";
  const resolvedHeight =
    height ?? (isSparkline ? SPARKLINE_HEIGHT : DEFAULT_HEIGHT);
  const resolvedMinHeight = minHeight ?? (isSparkline ? 32 : 160);

  const containerStyle: React.CSSProperties = {
    height: aspectRatio ? undefined : resolvedHeight,
    minHeight: resolvedMinHeight,
    aspectRatio,
  };

  const announceDataPoint = (row: Record<string, unknown>) => {
    const isPieLike = type === "pie" || type === "donut" || type === "radial";
    const categoryKey = isPieLike ? pieNameKey : xAxisKey;
    const rowIndex = data.indexOf(row);
    const category = String(row[categoryKey] ?? `Data point ${rowIndex >= 0 ? rowIndex + 1 : ""}`.trim());
    const valueKeys = isPieLike
      ? [props.pieDataKey || "value"]
      : resolvedSeries.filter((item) => !item.hidden).map((item) => item.dataKey);
    const values = valueKeys.map((key) => {
      const seriesItem = resolvedSeries.find((item) => item.dataKey === key);
      const rawValue = row[key];
      const formattedValue =
        seriesItem?.formatter && (typeof rawValue === "number" || typeof rawValue === "string")
          ? seriesItem.formatter(rawValue)
          : String(rawValue ?? "");
      return `${chartConfig[key]?.label || seriesItem?.name || key}: ${formattedValue}${seriesItem?.unit || ""}`;
    });
    setActiveDataAnnouncement(`${category}. ${values.join(". ")}`);
  };

  const handleActiveDatumChange: ActiveDatumHandler = (row) => {
    if (chartKeyboardFocusedRef.current) {
      announceDataPoint(row);
    }
  };

  useEffect(() => {
    const updateSvgAccessibility = () => {
      const svgElements = chartRegionRef.current?.querySelectorAll("svg.recharts-surface");
      svgElements?.forEach((svg) => {
      if (title) {
        svg.setAttribute("aria-labelledby", labelledById);
        svg.removeAttribute("aria-label");
      } else {
        svg.setAttribute("aria-label", ariaLabel || `${type} chart`);
      }
      if (ariaDescription || description) {
        svg.setAttribute("aria-describedby", describedById);
      } else {
        svg.removeAttribute("aria-describedby");
      }
      });
    };
    updateSvgAccessibility();
    const observer = new MutationObserver(updateSvgAccessibility);
    if (chartRegionRef.current) {
      observer.observe(chartRegionRef.current, { childList: true, subtree: true });
    }
    return () => observer.disconnect();
  }, [ariaDescription, ariaLabel, describedById, description, labelledById, title, type, data]);

  const accessibleData = (
    <div id={dataSummaryId} className="sr-only">
      <p>{ariaDescription || (typeof description === "string" ? description : `${type} chart data`)}</p>
      <table>
        <caption>{title || ariaLabel || `${type} chart`} data</caption>
        <thead>
          <tr>
            <th scope="col">{type === "pie" || type === "donut" || type === "radial" ? pieNameKey : xAxisKey}</th>
            {(type === "pie" || type === "donut" || type === "radial"
              ? [props.pieDataKey || "value"]
              : resolvedSeries.map((item) => item.dataKey)
            ).map((key) => (
              <th key={key} scope="col">{chartConfig[key]?.label || key}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row, index) => (
            <tr key={index}>
              <th scope="row">{String(row[type === "pie" || type === "donut" || type === "radial" ? pieNameKey : xAxisKey] ?? index + 1)}</th>
              {(type === "pie" || type === "donut" || type === "radial"
                ? [props.pieDataKey || "value"]
                : resolvedSeries.map((item) => item.dataKey)
              ).map((key) => (
                <td key={key}>{String(row[key] ?? "")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  // ChartContainer injects the measured numeric width/height into the chart body,
  // so the public (number | string) height must not be spread into it.
  const { height: _height, ...bodyProps } = props;

  let body: React.ReactNode = null;
  if (isLoading) {
    body = (
      <ChartSkeleton height={resolvedHeight} message={loadingMessage} />
    );
  } else if (isEmpty(data)) {
    body = (
      <ChartEmpty
        title={emptyTitle}
        message={emptyMessage}
        icon={emptyIcon}
        height={resolvedHeight}
      />
    );
  } else {
    let inner: React.ReactElement;
    switch (type) {
      case "pie":
      case "donut":
        inner = (
          <PieBody
            {...bodyProps}
            animate={animate}
            animationDuration={animationDuration}
            legendStyle={legendStyle}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
        break;
      case "radial":
        inner = (
          <RadialBody
            {...bodyProps}
            animate={animate}
            animationDuration={animationDuration}
            legendStyle={legendStyle}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
        break;
      case "radar":
        inner = (
          <RadarBody
            {...bodyProps}
            series={resolvedSeries}
            xAxisKey={xAxisKey}
            animate={animate}
            animationDuration={animationDuration}
            legendStyle={legendStyle}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
        break;
      case "scatter":
        inner = (
          <ScatterBody
            {...bodyProps}
            series={resolvedSeries}
            xAxisKey={xAxisKey}
            animate={animate}
            animationDuration={animationDuration}
            legendStyle={legendStyle}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
        break;
      case "sparkline":
        inner = (
          <SparklineBody
            {...bodyProps}
            series={resolvedSeries}
            xAxisKey={xAxisKey}
            animate={animate}
            animationDuration={animationDuration}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
        break;
      default:
        inner = (
          <CartesianBody
            {...bodyProps}
            series={resolvedSeries}
            xAxisKey={xAxisKey}
            showGrid={showGrid}
            showLegend={showLegend}
            showTooltip={showTooltip}
            fillStyle={fillStyle}
            legendStyle={legendStyle}
            animate={animate}
            animationDuration={animationDuration}
            gradientIdPrefix={gradientIdPrefix}
            onActiveDatumChange={handleActiveDatumChange}
          />
        );
    }

    body = (
      <div
        ref={chartRegionRef}
        onFocusCapture={(event) => {
          if (event.target instanceof SVGElement && event.target.classList.contains("recharts-surface")) {
            chartKeyboardFocusedRef.current = true;
          }
        }}
        onBlurCapture={(event) => {
          if (event.target instanceof SVGElement && event.target.classList.contains("recharts-surface")) {
            chartKeyboardFocusedRef.current = false;
            setActiveDataAnnouncement("");
          }
        }}
      >
        <ChartContainer
          config={chartConfig}
          className={cn(
            "w-full [&_svg.recharts-surface:focus-visible]:outline [&_svg.recharts-surface:focus-visible]:outline-2 [&_svg.recharts-surface:focus-visible]:outline-offset-2 [&_svg.recharts-surface:focus-visible]:outline-ring",
            isSparkline ? "aspect-auto" : "aspect-auto",
            chartClassName,
          )}
          style={containerStyle}
        >
          {inner}
        </ChartContainer>
        <p
          className={cn(
            isSparkline ? "sr-only" : "mt-2 min-h-5 text-xs text-muted-foreground",
          )}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {activeDataAnnouncement}
        </p>
      </div>
    );
  }

  const ariaProps: React.HTMLAttributes<HTMLDivElement> = {
    role: "figure",
    "aria-labelledby": title ? labelledById : undefined,
    "aria-describedby": ariaDescription || description ? describedById : undefined,
    "aria-label": !title && ariaLabel ? ariaLabel : undefined,
  };
  const resolvedSurface = surface ?? (card ? "card" : "flat");
  const renderAsCard = resolvedSurface !== "flat";

  if (!renderAsCard) {
    return (
      <section
        className={cn(
          "w-full",
          containerized && "container mx-auto px-4",
          className,
        )}
        style={style}
        {...ariaProps}
      >
        {ariaDescription && !description ? (
          <span id={describedById} className="sr-only">
            {ariaDescription}
          </span>
        ) : null}
        {(title || description || headerActions || trend) && (
          <header
            className={cn(
              "mb-3 flex flex-wrap items-start justify-between gap-3",
              headerClassName,
            )}
          >
            <div className="space-y-1">
              {title ? (
                <h3
                  id={labelledById}
                  className="text-base font-semibold leading-none"
                >
                  {title}
                </h3>
              ) : null}
              {description ? (
                <p
                  id={describedById}
                  className="text-sm text-muted-foreground"
                >
                  {description}
                </p>
              ) : null}
              {trend ? <TrendBadge trend={trend} /> : null}
            </div>
            {headerActions ? (
              <div className="flex-shrink-0">{headerActions}</div>
            ) : null}
          </header>
        )}
        <div className={contentClassName}>{body}{!isLoading && !isEmpty(data) ? accessibleData : null}</div>
        {footer ? (
          <footer
            className={cn(
              "mt-3 text-xs text-muted-foreground",
              footerClassName,
            )}
          >
            {footer}
          </footer>
        ) : null}
      </section>
    );
  }

  return (
    <section
      className={cn(
        "w-full",
        containerized && "container mx-auto px-4",
        className,
      )}
      style={style}
    >
      <Card
        className={cn(
          "overflow-hidden",
          resolvedSurface === "glass" && "surface-glass",
          surface === "card" && "shadow-[var(--shadow-1)]",
          cardClassName
        )}
        {...ariaProps}
      >
        {ariaDescription && !description ? (
          <span id={describedById} className="sr-only">
            {ariaDescription}
          </span>
        ) : null}
        {(title || description || headerActions || trend) && (
          <CardHeader
            className={cn(
              "flex flex-wrap items-start justify-between gap-3 space-y-0 pb-2",
              headerClassName,
            )}
          >
            <div className="space-y-1">
              {title ? (
                <CardTitle id={labelledById} className="text-base">
                  {title}
                </CardTitle>
              ) : null}
              {description ? (
                <CardDescription id={describedById}>
                  {description}
                </CardDescription>
              ) : null}
              {trend ? <TrendBadge trend={trend} /> : null}
            </div>
            {headerActions ? (
              <div className="flex-shrink-0">{headerActions}</div>
            ) : null}
          </CardHeader>
        )}
        <CardContent className={cn("pt-2", contentClassName)}>
          {body}
          {!isLoading && !isEmpty(data) ? accessibleData : null}
        </CardContent>
        {footer ? (
          <CardFooter
            className={cn(
              "border-t bg-muted/20 py-3 text-xs text-muted-foreground",
              footerClassName,
            )}
          >
            {footer}
          </CardFooter>
        ) : null}
      </Card>
    </section>
  );
};

export { OOBCharts };
export default OOBCharts;
