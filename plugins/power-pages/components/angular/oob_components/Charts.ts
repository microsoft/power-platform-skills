/**
 * Charts - lightweight, interactive inline-SVG chart card for Angular Power Pages sites.
 * Types: bar, hbar, line, area, pie, donut, radar, scatter, radial, composed, sparkline.
 * Interactivity: hover cartesian/scatter charts for the preserved crosshair, highlighted marks and
 * tooltip; hover pie/donut/radial slices for slice highlighting and value/share tooltip.
 * Accessibility: role="img" summary + a screen-reader-only data table; slices are focusable.
 * Responsive: ResizeObserver keeps the SVG viewBox 1:1 with rendered width, so text and geometry
 * never stretch; height remains input-controlled.
 * Rich slots: headerActions/footer are trusted HTML strings via DomSanitizer.bypassSecurityTrustHtml.
 */
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

export type ChartType = 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'radar' | 'scatter' | 'radial' | 'composed' | 'sparkline';
export type ChartCurveType = 'linear' | 'monotone' | 'step' | 'stepBefore' | 'stepAfter' | 'natural' | 'basis';
export type ChartNumberFormat = 'compact' | 'number' | 'currency' | 'percent';
export type ChartSurface = 'flat' | 'card' | 'glass';
export type ChartLegendPosition = 'top' | 'bottom';
export type ChartLegendStyle = 'default' | 'chip';
export type ChartFillStyle = 'solid' | 'gradient';
export type ChartPieLabel = boolean | 'name' | 'percent' | 'value' | 'name+value';

export interface ChartDatum {
  label?: string;
  name?: string;
  value?: number | string;
  [key: string]: unknown;
}

export interface ChartSeries {
  dataKey: string;
  name?: string;
  color?: string;
  chartColorSlot?: 1 | 2 | 3 | 4 | 5;
  type?: 'line' | 'bar' | 'area';
  stackId?: string;
  yAxisId?: string;
  hidden?: boolean;
  fillOpacity?: number;
  strokeWidth?: number;
  strokeDasharray?: string;
  curveType?: ChartCurveType;
  showDots?: boolean;
  showLabels?: boolean;
  unit?: string;
}

export interface ChartReferenceLine {
  axis: 'x' | 'y';
  value: number | string;
  label?: string;
  color?: string;
  strokeDasharray?: string;
  yAxisId?: string;
}

export interface ChartTrend {
  value: number | string;
  direction: 'up' | 'down' | 'flat';
  label?: string;
}

interface NormalizedPoint { label: string; values: Record<string, number>; }
interface SvgPoint { x: number; y: number; value: number; label: string; }
interface BarRect { x: number; y: number; width: number; height: number; labelX: number; labelY: number; value: number; }
interface Shape {
  dataKey: string;
  name: string;
  color: string;
  type: 'line' | 'bar' | 'area';
  strokeWidth: number;
  strokeDasharray?: string;
  fillOpacity: number;
  showDots: boolean;
  showLabels: boolean;
  points: SvgPoint[];
  bars: BarRect[];
  linePath: string;
  areaPath: string;
}
interface Slice { label: string; value: number; percent: number; color: string; path: string; midX: number; midY: number; labelX: number; labelY: number; labelText: string; }
interface ReferenceMarker { x1: number; x2: number; y1: number; y2: number; labelX: number; labelY: number; label: string; color: string; dash: string; anchor: 'start' | 'middle' | 'end'; }
interface TooltipRow { name: string; color: string; value: string; }
interface DataTableRow { label: string; values: { name: string; value: string }[]; }

const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 320;
const SPARKLINE_HEIGHT = 72;
const MIN_HEIGHT = 48;
const MAX_HEIGHT = 720;
const MARGIN = { top: 22, right: 28, bottom: 46, left: 58 } as const;
const TOKEN_PALETTE = [
  'var(--chart-1, var(--primary))',
  'var(--chart-2, var(--secondary))',
  'var(--chart-3, var(--accent))',
  'var(--chart-4, var(--muted-foreground))',
  'var(--chart-5, var(--primary))',
] as const;
let chartInstance = 0;

@Component({
  selector: 'oob-charts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmCard, HlmSkeleton, NgTemplateOutlet],
  template: `
    <article hlmCard [class]="_articleClass()" [attr.aria-busy]="_isLoading()">
      @if (title() || description() || headerActions() || trend()) {
        <header class="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 space-y-1">
            @if (title()) { <h2 class="text-lg font-semibold tracking-tight md:text-xl">{{ title() }}</h2> }
            @if (description()) { <p class="text-sm text-muted-foreground">{{ description() }}</p> }
            @if (trend(); as currentTrend) {
              <span [class]="'inline-flex items-center gap-1 text-xs font-medium ' + _trendClass()">
                <span aria-hidden="true">{{ _trendArrow() }}</span><span>{{ currentTrend.value }}</span>
                @if (currentTrend.label) { <span class="font-normal text-muted-foreground">{{ currentTrend.label }}</span> }
              </span>
            }
          </div>
          @if (_headerActionsHtml(); as headerHtml) { <div class="shrink-0 text-sm" [innerHTML]="headerHtml"></div> }
        </header>
      }

      @if (_isLoading()) {
        <div class="space-y-3" role="status" [attr.aria-label]="loadingMessage()">
          <div hlmSkeleton class="w-full rounded-lg" [style.height.px]="_height()"></div>
          <div class="flex flex-wrap gap-3" aria-hidden="true"><div hlmSkeleton class="h-3 w-16"></div><div hlmSkeleton class="h-3 w-20"></div><div hlmSkeleton class="h-3 w-14"></div></div>
        </div>
      } @else if (!_hasData()) {
        <div class="flex items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 p-6 text-center text-sm text-muted-foreground" [style.min-height.px]="_height()" role="status">{{ emptyMessage() }}</div>
      } @else {
        <div class="w-full">
          <ng-template #legendTpl>
            <ul class="flex flex-wrap gap-x-4 gap-y-2 text-sm text-muted-foreground" [class.mt-4]="legendPosition() === 'bottom'" [class.mb-4]="legendPosition() === 'top'" aria-hidden="true">
              @for (item of _legendItems(); track item.name) {
                <li [class]="_legendItemClass()"><span class="h-2.5 w-2.5 rounded-full" [style.background]="item.color"></span><span>{{ item.name }}</span></li>
              }
            </ul>
          </ng-template>
          @if (_showLegend() && legendPosition() === 'top') { <ng-container [ngTemplateOutlet]="legendTpl"></ng-container> }
          <div #plot class="relative w-full" [style.height.px]="_height()">
            <svg class="block h-full w-full overflow-visible" [attr.viewBox]="_viewBox()" role="img" [attr.aria-label]="_ariaLabel()">
              <title>{{ _ariaLabel() }}</title>
              @if (_needsGradients()) {
                <defs>
                  @for (shape of _shapes(); track shape.dataKey) {
                    <linearGradient [attr.id]="_gradientId(shape.dataKey)" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" [attr.stop-color]="shape.color" stop-opacity="0.65"></stop><stop offset="100%" [attr.stop-color]="shape.color" stop-opacity="0.08"></stop></linearGradient>
                  }
                </defs>
              }

              @if (_isPieType()) {
                @for (slice of _pieSlices(); track slice.label + '-' + $index) {
                  <path [attr.d]="slice.path" [attr.fill]="slice.color" stroke="var(--card)" stroke-width="3" tabindex="0" [attr.aria-label]="slice.label + ': ' + _format(slice.value) + ' (' + _percent(slice.percent) + ')'" [attr.opacity]="_hoverSlice() === null || _hoverSlice() === $index ? 1 : 0.4" class="cursor-pointer outline-none transition-opacity focus-visible:opacity-100" (mouseenter)="_hoverSlice.set($index)" (mouseleave)="_hoverSlice.set(null)" (focus)="_hoverSlice.set($index)" (blur)="_hoverSlice.set(null)"></path>
                  @if (slice.labelText) { <text [attr.x]="slice.labelX" [attr.y]="slice.labelY" text-anchor="middle" dominant-baseline="middle" class="fill-foreground text-[11px] font-medium">{{ slice.labelText }}</text> }
                }
                @if (type() === 'donut') {
                  <text [attr.x]="_center().x" [attr.y]="_center().y - 4" text-anchor="middle" dominant-baseline="middle" class="fill-foreground text-xl font-semibold">{{ pieCenterLabel() || _formattedTotal() }}</text>
                  <text [attr.x]="_center().x" [attr.y]="_center().y + 18" text-anchor="middle" dominant-baseline="middle" class="fill-muted-foreground text-xs">{{ pieCenterSublabel() || 'total' }}</text>
                }
              } @else if (type() === 'radial') {
                @for (ring of _radialRings(); track ring.label + '-' + $index) {
                  <path [attr.d]="ring.background" fill="none" stroke="var(--muted)" [attr.stroke-width]="ring.width" stroke-linecap="round"></path>
                  <path [attr.d]="ring.path" fill="none" [attr.stroke]="ring.color" [attr.stroke-width]="ring.width" stroke-linecap="round" tabindex="0" [attr.aria-label]="ring.label + ': ' + _format(ring.value)" [attr.opacity]="_hoverSlice() === null || _hoverSlice() === $index ? 1 : 0.4" class="cursor-pointer outline-none transition-opacity" (mouseenter)="_hoverSlice.set($index)" (mouseleave)="_hoverSlice.set(null)" (focus)="_hoverSlice.set($index)" (blur)="_hoverSlice.set(null)"></path>
                }
              } @else if (type() === 'radar') {
                @if (_showGrid()) {
                  @for (ring of _radarRings(); track ring) { <polygon [attr.points]="ring" fill="none" stroke="var(--border)" [attr.stroke-dasharray]="_gridDash()"></polygon> }
                  @for (axis of _radarAxes(); track axis.label) { <line [attr.x1]="_center().x" [attr.y1]="_center().y" [attr.x2]="axis.x" [attr.y2]="axis.y" stroke="var(--border)"></line><text [attr.x]="axis.labelX" [attr.y]="axis.labelY" text-anchor="middle" class="fill-muted-foreground text-[11px]">{{ axis.label }}</text> }
                }
                @for (shape of _radarShapes(); track shape.name) { <polygon [attr.points]="shape.points" [attr.fill]="shape.color" [attr.fill-opacity]="shape.fillOpacity" [attr.stroke]="shape.color" [attr.stroke-width]="shape.strokeWidth"></polygon> }
              } @else {
                @if (type() !== 'sparkline') {
                  @if (_showGrid()) {
                    @if (type() === 'hbar') {
                      @if (gridVertical()) { @for (tick of _xValueTicks(); track tick.value) { <line [attr.x1]="tick.x" [attr.x2]="tick.x" [attr.y1]="MARGIN.top" [attr.y2]="_baselineY()" stroke="var(--border)" [attr.stroke-dasharray]="_gridDash()"></line> } }
                      @if (gridHorizontal()) { @for (label of _axisLabels(); track label.label) { <line [attr.x1]="MARGIN.left" [attr.x2]="_width() - MARGIN.right" [attr.y1]="label.y" [attr.y2]="label.y" stroke="var(--border)" [attr.stroke-dasharray]="_gridDash()"></line> } }
                    } @else {
                      @if (gridHorizontal()) { @for (tick of _yTicks(); track tick.value) { <line [attr.x1]="MARGIN.left" [attr.x2]="_width() - MARGIN.right" [attr.y1]="tick.y" [attr.y2]="tick.y" stroke="var(--border)" [attr.stroke-dasharray]="_gridDash()"></line> } }
                      @if (gridVertical()) { @for (label of _axisLabels(); track label.label) { <line [attr.x1]="label.x" [attr.x2]="label.x" [attr.y1]="MARGIN.top" [attr.y2]="_baselineY()" stroke="var(--border)" [attr.stroke-dasharray]="_gridDash()"></line> } }
                    }
                  }
                  <line [attr.x1]="MARGIN.left" [attr.x2]="_width() - MARGIN.right" [attr.y1]="_baselineY()" [attr.y2]="_baselineY()" stroke="var(--border)"></line>
                  <line [attr.x1]="MARGIN.left" [attr.x2]="MARGIN.left" [attr.y1]="MARGIN.top" [attr.y2]="_baselineY()" stroke="var(--border)"></line>
                  @if (!yAxisHidden() && type() !== 'hbar') { @for (tick of _yTicks(); track tick.value) { <text [attr.x]="_yAxisTickX()" [attr.y]="tick.y + 4" [attr.text-anchor]="_yAxisTickAnchor()" class="fill-muted-foreground text-[11px]">{{ tick.label }}</text> } @if (rightYAxis()) { @for (tick of _yTicks(); track 'right-' + tick.value) { <text [attr.x]="_width() - MARGIN.right + 10" [attr.y]="tick.y + 4" text-anchor="start" class="fill-muted-foreground text-[11px]">{{ tick.label }}</text> } } }
                  @if (!xAxisHidden() && type() === 'hbar') { @for (tick of _xValueTicks(); track tick.value) { <text [attr.x]="tick.x" [attr.y]="_height() - 12" text-anchor="middle" class="fill-muted-foreground text-[11px]">{{ tick.label }}</text> } }
                  @for (ref of _referenceMarkers(); track ref.label + ref.x1 + ref.y1) { <line [attr.x1]="ref.x1" [attr.x2]="ref.x2" [attr.y1]="ref.y1" [attr.y2]="ref.y2" [attr.stroke]="ref.color" [attr.stroke-dasharray]="ref.dash"></line>@if (ref.label) { <text [attr.x]="ref.labelX" [attr.y]="ref.labelY" [attr.text-anchor]="ref.anchor" class="fill-muted-foreground text-[11px]">{{ ref.label }}</text> } }
                  @if (_activeIndex() !== null) { <line [attr.x1]="type() === 'hbar' ? MARGIN.left : _activeX()" [attr.x2]="type() === 'hbar' ? _width() - MARGIN.right : _activeX()" [attr.y1]="type() === 'hbar' ? _activeY() : MARGIN.top" [attr.y2]="type() === 'hbar' ? _activeY() : _baselineY()" stroke="var(--muted-foreground)" stroke-opacity="0.4" stroke-dasharray="3 3"></line> }
                }
                @if (type() === 'scatter') {
                  @for (shape of _scatterShapes(); track shape.dataKey) {
                    @for (point of shape.points; track point.label + '-' + $index) { <circle [attr.cx]="point.x" [attr.cy]="point.y" [attr.r]="_hoverIndex() === $index ? 6 : 4" [attr.fill]="shape.color" stroke="var(--card)" stroke-width="1.5" class="transition-all"></circle> }
                  }
                } @else {
                  @for (shape of _shapes(); track shape.dataKey) {
                    @if (shape.type === 'area') { <path [attr.d]="shape.areaPath" [attr.fill]="_shapeFill(shape)" [attr.fill-opacity]="fillStyle() === 'gradient' ? 1 : shape.fillOpacity"></path> }
                    @if (shape.type === 'bar') {
                      @for (bar of shape.bars; track $index) {
                        <rect [attr.x]="bar.x" [attr.y]="bar.y" [attr.width]="bar.width" [attr.height]="bar.height" [attr.rx]="barRadius()" [attr.fill]="_shapeFill(shape)" [attr.opacity]="_hoverIndex() === null || _hoverIndex() === $index ? 1 : 0.55" class="transition-opacity"></rect>
                        @if (shape.showLabels) { <text [attr.x]="bar.labelX" [attr.y]="bar.labelY" text-anchor="middle" class="fill-foreground text-[11px]">{{ _format(bar.value) }}</text> }
                      }
                    }
                    @if (shape.type === 'line' || shape.type === 'area') {
                      <path [attr.d]="shape.linePath" fill="none" [attr.stroke]="shape.color" [attr.stroke-width]="shape.strokeWidth" [attr.stroke-dasharray]="shape.strokeDasharray" stroke-linecap="round" stroke-linejoin="round"></path>
                      @for (point of shape.points; track $index) {
                        @if (shape.showDots || _hoverIndex() === $index) { <circle [attr.cx]="point.x" [attr.cy]="point.y" [attr.r]="_hoverIndex() === $index ? 5 : 3" [attr.fill]="shape.color" stroke="var(--card)" stroke-width="1.5" class="transition-all"></circle> }
                        @if (shape.showLabels) { <text [attr.x]="point.x" [attr.y]="point.y - 8" text-anchor="middle" class="fill-foreground text-[11px]">{{ _format(point.value) }}</text> }
                      }
                    }
                  }
                }
                @if (type() !== 'sparkline') {
                  @if (!xAxisHidden() && type() !== 'hbar') { @for (label of _axisLabels(); track label.label) { <text [attr.x]="label.x" [attr.y]="_height() - 12" [attr.text-anchor]="_xLabelAnchor()" [attr.transform]="_xLabelTransform(label.x)" class="fill-muted-foreground text-[11px]">{{ label.label }}</text> } }
                  @if (!yAxisHidden() && type() === 'hbar') { @for (label of _axisLabels(); track label.label) { <text [attr.x]="MARGIN.left - 10" [attr.y]="label.y + 4" text-anchor="end" class="fill-muted-foreground text-[11px]">{{ label.label }}</text> } }
                  @if (xAxisLabel() && !xAxisHidden()) { <text [attr.x]="MARGIN.left + _plotWidth() / 2" [attr.y]="_height() + 18" text-anchor="middle" class="fill-muted-foreground text-xs">{{ xAxisLabel() }}</text> }
                  @if (yAxisLabel() && !yAxisHidden()) { <text [attr.x]="14" [attr.y]="MARGIN.top + _plotHeight() / 2" text-anchor="middle" class="fill-muted-foreground text-xs" [attr.transform]="'rotate(-90 14 ' + (MARGIN.top + _plotHeight() / 2) + ')'">{{ yAxisLabel() }}</text> } @if (rightYAxis() && rightYAxisLabel() && !yAxisHidden()) { <text [attr.x]="_width() - 14" [attr.y]="MARGIN.top + _plotHeight() / 2" text-anchor="middle" class="fill-muted-foreground text-xs" [attr.transform]="'rotate(90 ' + (_width() - 14) + ' ' + (MARGIN.top + _plotHeight() / 2) + ')'">{{ rightYAxisLabel() }}</text> }
                  <rect x="0" y="0" [attr.width]="_width()" [attr.height]="_height()" fill="transparent" class="cursor-crosshair" (mousemove)="onMove($event)" (mouseleave)="_hoverIndex.set(null)"></rect>
                }
              }
            </svg>

            @if (_showTooltip() && _tooltip(); as tip) {
              <div class="pointer-events-none absolute z-10 min-w-32 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md" [style.left.px]="tip.x" [style.top.px]="tip.top">
                <p class="mb-1.5 font-medium text-popover-foreground">{{ tip.label }}</p>
                @for (row of tip.rows; track row.name) { <p class="flex items-center gap-2"><span [class]="_tooltipMarkerClass()" [style.background]="row.color"></span><span class="text-muted-foreground">{{ row.name }}</span><span class="ml-auto font-medium text-popover-foreground">{{ row.value }}</span></p> }
              </div>
            }
            @if (_showTooltip() && _pieTooltip(); as tip) {
              <div class="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-popover px-3 py-2 text-center text-xs shadow-md" [style.left.px]="tip.x" [style.top.px]="tip.top"><p class="font-medium text-popover-foreground">{{ tip.label }}</p><p class="text-muted-foreground">{{ tip.value }} Ã‚/ {{ tip.percent }}</p></div>
            }
          </div>

          @if (_showLegend() && legendPosition() === 'bottom') { <ng-container [ngTemplateOutlet]="legendTpl"></ng-container> }


          <table class="sr-only"><caption>{{ _ariaLabel() }}</caption><thead><tr><th scope="col">Label</th>@for (column of _tableColumns(); track column.name) { <th scope="col">{{ column.name }}</th> }</tr></thead><tbody>@for (row of _tableRows(); track row.label) { <tr><th scope="row">{{ row.label }}</th>@for (cell of row.values; track cell.name) { <td>{{ cell.value }}</td> }</tr> }</tbody></table>
        </div>
      }
      @if (_footerHtml(); as footerHtml) { <footer class="mt-4 border-t border-border pt-3 text-xs text-muted-foreground" [innerHTML]="footerHtml"></footer> }
    </article>
  `,
})
export class Charts {
  readonly type = input<ChartType>('bar');
  readonly data = input<ChartDatum[]>([
    { label: 'Jan', value: 40 }, { label: 'Feb', value: 55 }, { label: 'Mar', value: 48 }, { label: 'Apr', value: 72 }, { label: 'May', value: 64 },
  ]);
  readonly series = input<ChartSeries[] | null>(null);
  readonly categories = input<string[] | null>(null);
  readonly colors = input<string[] | null>(null);
  readonly pieColors = input<string[] | null>(null);
  readonly title = input('Chart');
  readonly description = input('');
  readonly trend = input<ChartTrend | null>(null);
  readonly headerActions = input('');
  readonly footer = input('');
  readonly surface = input<ChartSurface>('card');
  readonly height = input<number | string | null>(DEFAULT_HEIGHT);
  readonly minHeight = input<number | string | null>(null);
  readonly showGrid = input<boolean | undefined>(undefined);
  readonly grid = input<boolean | undefined>(undefined);
  readonly gridDashed = input(true);
  readonly gridHorizontal = input(true);
  readonly gridVertical = input(false);
  readonly showLegend = input<boolean | undefined>(undefined);
  readonly legend = input<boolean | undefined>(undefined);
  readonly legendPosition = input<ChartLegendPosition>('bottom');
  readonly legendStyle = input<ChartLegendStyle>('default');
  readonly showTooltip = input<boolean | undefined>(undefined);
  readonly tooltipIndicator = input<'line' | 'dot' | 'dashed'>('dot');
  readonly fillStyle = input<ChartFillStyle>('solid');
  readonly barRadius = input(4);
  readonly barCategoryGap = input<number | string | null>(null);
  readonly numberFormat = input<ChartNumberFormat>('compact');
  readonly tooltipFormat = input<ChartNumberFormat | null>(null);
  readonly currency = input('USD');
  readonly isLoading = input(false);
  readonly loading = input<boolean | undefined>(undefined);
  readonly loadingMessage = input('Chart loading');
  readonly emptyMessage = input('No chart data available.');
  readonly xAxisKey = input<string | null>(null);
  readonly xAxisLabel = input('');
  readonly yAxisLabel = input('');
  readonly xAxisHidden = input(false);
  readonly yAxisHidden = input(false);
  readonly xAxisAngle = input(0);
  readonly yAxisDomain = input<[number | 'auto' | 'dataMin' | 'dataMax', number | 'auto' | 'dataMin' | 'dataMax'] | null>(null);
  readonly yAxisOrientation = input<'left' | 'right'>('left');
  readonly rightYAxis = input(false);
  readonly rightYAxisLabel = input('');
  readonly pieDataKey = input('value');
  readonly pieNameKey = input<string | null>(null);
  readonly pieInnerRadius = input<number | string | null>(null);
  readonly pieOuterRadius = input<number | string | null>(null);
  readonly pieStartAngle = input(90);
  readonly pieEndAngle = input(-270);
  readonly pieLabel = input<ChartPieLabel>(false);
  readonly pieCenterLabel = input('');
  readonly pieCenterSublabel = input('');
  readonly referenceLines = input<ChartReferenceLine[] | null>(null);

  protected readonly MARGIN = MARGIN;
  private readonly _plotEl = viewChild<ElementRef<HTMLDivElement>>('plot');
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _gradientPrefix = `oob-chart-${++chartInstance}`;
  protected readonly _width = signal(DEFAULT_WIDTH);
  protected readonly _hoverIndex = signal<number | null>(null);
  protected readonly _hoverSlice = signal<number | null>(null);
  constructor() {
    afterNextRender(() => {
      const el = this._plotEl()?.nativeElement;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        const width = Math.round(entries[0]?.contentRect.width ?? 0);
        if (width > 0) this._width.set(width);
      });
      observer.observe(el);
      this._destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected readonly _articleClass = computed(() => {
    const base = 'w-full rounded-xl text-card-foreground transition-shadow';
    return this.surface() === 'flat'
      ? `${base} p-0`
      : this.surface() === 'glass'
        ? `${base} border border-border bg-card/80 p-5 shadow-xl backdrop-blur md:p-6`
        : `${base} border border-border bg-card p-5 shadow-sm md:p-6`;
  });
  protected readonly _height = computed(() => {
    const fallback = this.type() === 'sparkline' ? SPARKLINE_HEIGHT : DEFAULT_HEIGHT;
    const numeric = Number(this.height() ?? fallback);
    const minimum = Number(this.minHeight() ?? (this.type() === 'sparkline' ? 32 : MIN_HEIGHT));
    return Number.isFinite(numeric) ? Math.max(minimum, Math.min(MAX_HEIGHT, numeric)) : fallback;
  });
  protected readonly _viewBox = computed(() => `0 0 ${this._width()} ${this._height()}`);
  protected readonly _isLoading = computed(() => this.loading() ?? this.isLoading());
  protected readonly _isPieType = computed(() => this.type() === 'pie' || this.type() === 'donut');
  protected readonly _showGrid = computed(() => (this.grid() ?? this.showGrid()) !== false && !this._isPieType() && this.type() !== 'radial' && this.type() !== 'sparkline');
  protected readonly _showLegend = computed(() => (this.legend() ?? this.showLegend()) !== false && this.type() !== 'sparkline');
  protected readonly _showTooltip = computed(() => this.showTooltip() !== false && this.type() !== 'sparkline');
  protected readonly _baselineY = computed(() => this._height() - MARGIN.bottom);
  protected readonly _plotWidth = computed(() => this._width() - MARGIN.left - MARGIN.right);
  protected readonly _plotHeight = computed(() => this._height() - MARGIN.top - MARGIN.bottom);
  protected readonly _center = computed(() => ({ x: this._width() / 2, y: this._height() / 2 }));
  protected readonly _headerActionsHtml = computed<SafeHtml | null>(() => this.headerActions() ? this._sanitizer.bypassSecurityTrustHtml(this.headerActions()) : null);
  protected readonly _footerHtml = computed<SafeHtml | null>(() => this.footer() ? this._sanitizer.bypassSecurityTrustHtml(this.footer()) : null);

  protected readonly _resolvedSeries = computed<ChartSeries[]>(() => {
    const configured = this.series()?.filter((item) => item.dataKey && !item.hidden);
    if (configured?.length) return configured;
    const categories = this.categories()?.filter(Boolean);
    if (categories?.length) return categories.map((dataKey) => ({ dataKey, name: this._titleize(dataKey) }));
    const first = this.data()[0];
    if (!first) return [{ dataKey: 'value', name: 'Value' }];
    const labelKey = this._resolvedLabelKey();
    const numericKeys = Object.keys(first).filter((key) => key !== labelKey && Number.isFinite(Number(first[key])));
    return numericKeys.length ? numericKeys.map((dataKey) => ({ dataKey, name: this._titleize(dataKey) })) : [{ dataKey: 'value', name: 'Value' }];
  });
  protected readonly _normalizedData = computed<NormalizedPoint[]>(() => {
    const labelKey = this._resolvedLabelKey();
    return this.data().map((row, index) => ({
      label: String(row[labelKey] ?? row['label'] ?? row['name'] ?? `Item ${index + 1}`),
      values: this._resolvedSeries().reduce<Record<string, number>>((acc, series) => {
        acc[series.dataKey] = Math.max(0, this._number(row[series.dataKey]));
        return acc;
      }, {}),
    }));
  });
  protected readonly _maxValue = computed(() => {
    const domain = this.yAxisDomain();
    if (typeof domain?.[1] === 'number') return Math.max(domain[1], 1);
    const points = this._normalizedData();
    const series = this._resolvedSeries();
    const values = points.map((point) => {
      const groups = new Map<string, number>();
      for (const item of series) groups.set(item.stackId || item.dataKey, (groups.get(item.stackId || item.dataKey) ?? 0) + (point.values[item.dataKey] ?? 0));
      return Math.max(...groups.values(), 0);
    });
    return this._niceMax(Math.max(...values, 0));
  });
  protected readonly _minValue = computed(() => typeof this.yAxisDomain()?.[0] === 'number' ? (this.yAxisDomain()?.[0] as number) : 0);
  protected readonly _yTicks = computed(() => Array.from({ length: 5 }, (_, index) => {
    const value = this._maxValue() - ((this._maxValue() - this._minValue()) / 4) * index;
    return { value, y: this._scaleY(value), label: this._format(value) };
  }));
  protected readonly _xValueTicks = computed(() => Array.from({ length: 5 }, (_, index) => {
    const max = this.type() === 'scatter' ? this._scatterXMax() : this._maxValue();
    const min = this.type() === 'scatter' ? this._scatterXMin() : this._minValue();
    const value = min + ((max - min) / 4) * index;
    return { value, x: this.type() === 'scatter' ? this._scaleScatterX(value) : this._scaleXValue(value), label: this._format(value) };
  }));
  protected readonly _axisLabels = computed(() => {
    const points = this._normalizedData();
    return points.map((point, index) => ({
      x: this.type() === 'bar' || this.type() === 'composed' ? this._barCategoryCenter(index, points.length) : this._scaleX(index, points.length),
      y: this.type() === 'hbar' ? this._barCategoryCenterY(index, points.length) : this._baselineY(),
      label: point.label,
    }));
  });
  protected readonly _shapes = computed<Shape[]>(() => {
    const points = this._normalizedData();
    const series = this._resolvedSeries();
    const offsets = this._stackOffsets(points, series);
    return series.map((item, seriesIndex) => {
      const type = this._seriesType(item);
      const svgPoints = points.map((point, pointIndex) => {
        const offset = offsets[pointIndex]?.[item.dataKey] ?? 0;
        const value = point.values[item.dataKey] ?? 0;
        return {
          x: this.type() === 'hbar' ? this._scaleXValue(offset + value) : this._scaleX(pointIndex, points.length),
          y: this.type() === 'hbar' ? this._barCategoryCenterY(pointIndex, points.length) : this._scaleY(offset + value),
          value,
          label: point.label,
        };
      });
      return {
        dataKey: item.dataKey,
        name: item.name ?? this._titleize(item.dataKey),
        color: this._color(seriesIndex, item),
        type,
        strokeWidth: item.strokeWidth ?? 2,
        strokeDasharray: item.strokeDasharray,
        fillOpacity: item.fillOpacity ?? 0.18,
        showDots: item.showDots ?? this.type() !== 'sparkline',
        showLabels: item.showLabels ?? false,
        points: svgPoints,
        bars: this._barsFor(points, series, seriesIndex, item.dataKey, offsets),
        linePath: this._linePath(svgPoints, item.curveType ?? 'linear'),
        areaPath: this._areaPath(svgPoints),
      };
    });
  });
  protected readonly _scatterShapes = computed<Shape[]>(() => {
    const xKey = this.xAxisKey() ?? this._resolvedLabelKey();
    return this._resolvedSeries().map((item, seriesIndex) => {
      const points = this.data().map((row, index) => ({ x: this._scaleScatterX(this._number(row[xKey])), y: this._scaleY(this._number(row[item.dataKey])), value: this._number(row[item.dataKey]), label: String(row['label'] ?? row['name'] ?? `Point ${index + 1}`) }));
      return { dataKey: item.dataKey, name: item.name ?? this._titleize(item.dataKey), color: this._color(seriesIndex, item), type: 'line', strokeWidth: item.strokeWidth ?? 2, fillOpacity: 0.18, showDots: true, showLabels: false, points, bars: [], linePath: '', areaPath: '' };
    });
  });
  protected readonly _pieValues = computed(() => {
    const valueKey = this.pieDataKey();
    const nameKey = this.pieNameKey() ?? this._resolvedLabelKey();
    return this.data().map((row, index) => ({ label: String(row[nameKey] ?? row['label'] ?? row['name'] ?? `Slice ${index + 1}`), value: Math.max(0, this._number(row[valueKey])) })).filter((item) => item.value > 0);
  });
  protected readonly _hasData = computed(() => this._isPieType() || this.type() === 'radial' ? this._pieValues().length > 0 : this._normalizedData().length > 0);
  protected readonly _pieSlices = computed<Slice[]>(() => this._buildSlices(this.type() === 'donut' ? 0.55 : 0));
  protected readonly _radialRings = computed(() => {
    const values = this._pieValues();
    const max = Math.max(...values.map((item) => item.value), 1);
    const center = this._center();
    const outer = Math.min(this._plotWidth(), this._plotHeight()) * 0.43;
    const width = Math.max(8, outer / Math.max(values.length * 2.3, 4));
    return values.map((item, index) => {
      const radius = outer - index * width * 1.45;
      const sweep = (this.pieEndAngle() - this.pieStartAngle()) * (item.value / max);
      const mid = this._polar(center.x, center.y, radius, this.pieStartAngle() + sweep);
      return { label: item.label, value: item.value, percent: item.value / max, color: this._pieColor(index), width, background: this._arcLinePath(center.x, center.y, radius, this.pieStartAngle(), this.pieEndAngle()), path: this._arcLinePath(center.x, center.y, radius, this.pieStartAngle(), this.pieStartAngle() + sweep), midX: mid.x, midY: mid.y };
    });
  });
  protected readonly _radarAxes = computed(() => {
    const points = this._normalizedData();
    const center = this._center();
    const radius = Math.min(this._plotWidth(), this._plotHeight()) * 0.38;
    return points.map((point, index) => {
      const angle = -90 + (360 / Math.max(points.length, 1)) * index;
      const end = this._polar(center.x, center.y, radius, angle);
      const label = this._polar(center.x, center.y, radius + 18, angle);
      return { ...end, labelX: label.x, labelY: label.y, label: point.label };
    });
  });
  protected readonly _radarRings = computed(() => {
    const center = this._center();
    const count = this._normalizedData().length;
    const radius = Math.min(this._plotWidth(), this._plotHeight()) * 0.38;
    return [0.25, 0.5, 0.75, 1].map((scale) => Array.from({ length: count }, (_, index) => {
      const point = this._polar(center.x, center.y, radius * scale, -90 + (360 / Math.max(count, 1)) * index);
      return `${point.x},${point.y}`;
    }).join(' '));
  });
  protected readonly _radarShapes = computed(() => {
    const center = this._center();
    const radius = Math.min(this._plotWidth(), this._plotHeight()) * 0.38;
    const points = this._normalizedData();
    return this._resolvedSeries().map((series, seriesIndex) => {
      const vertices = points.map((point, index) => {
        const ratio = Math.max(0, Math.min(1, (point.values[series.dataKey] ?? 0) / this._maxValue()));
        return this._polar(center.x, center.y, radius * ratio, -90 + (360 / Math.max(points.length, 1)) * index);
      });
      return { name: series.name ?? this._titleize(series.dataKey), color: this._color(seriesIndex, series), points: vertices.map((point) => `${point.x},${point.y}`).join(' '), fillOpacity: series.fillOpacity ?? 0.22, strokeWidth: series.strokeWidth ?? 2 };
    });
  });
  protected readonly _activeIndex = computed(() => this._hoverIndex());
  protected readonly _activeX = computed(() => {
    const index = this._hoverIndex();
    if (index === null) return null;
    const count = this._normalizedData().length;
    return this.type() === 'hbar' ? this._scaleXValue(this._normalizedData()[index]?.values[this._resolvedSeries()[0]?.dataKey ?? 'value'] ?? 0) : this.type() === 'bar' || this.type() === 'composed' ? this._barCategoryCenter(index, count) : this._scaleX(index, count);
  });
  protected readonly _activeY = computed(() => this._hoverIndex() === null ? null : this._barCategoryCenterY(this._hoverIndex() ?? 0, this._normalizedData().length));
  protected readonly _tooltip = computed(() => {
    if (this._isPieType() || this.type() === 'radial' || this.type() === 'radar') return null;
    const index = this._hoverIndex();
    if (index === null) return null;
    if (this.type() === 'scatter') {
      const point = this._scatterShapes()[0]?.points[index];
      if (!point) return null;
      return { x: point.x, top: Math.max(MARGIN.top, point.y - 12), label: point.label, rows: this._scatterShapes().map((shape) => ({ name: shape.name, color: shape.color, value: this._format(shape.points[index]?.value ?? 0, true) })) };
    }
    const point = this._normalizedData()[index];
    if (!point) return null;
    const shapes = this._shapes();
    const topY = Math.min(...shapes.map((shape) => shape.points[index]?.y ?? this._baselineY()), this._baselineY());
    const rows: TooltipRow[] = shapes.map((shape) => ({ name: shape.name, color: shape.color, value: this._format(point.values[shape.dataKey] ?? 0, true) }));
    return { x: this._activeX() ?? 0, top: Math.max(MARGIN.top, topY - 12), label: point.label, rows };
  });
  protected readonly _pieTooltip = computed(() => {
    if (!this._isPieType() && this.type() !== 'radial') return null;
    const index = this._hoverSlice();
    if (index === null) return null;
    const slice = this.type() === 'radial' ? this._radialRings()[index] : this._pieSlices()[index];
    return slice ? { x: slice.midX, top: slice.midY, label: slice.label, value: this._format(slice.value, true), percent: this._percent(slice.percent) } : null;
  });
  protected readonly _legendItems = computed(() => {
    if (this._isPieType()) return this._pieSlices().map((slice) => ({ name: slice.label, color: slice.color }));
    if (this.type() === 'radial') return this._radialRings().map((slice) => ({ name: slice.label, color: slice.color }));
    if (this.type() === 'radar') return this._radarShapes().map((shape) => ({ name: shape.name, color: shape.color }));
    if (this.type() === 'scatter') return this._scatterShapes().map((shape) => ({ name: shape.name, color: shape.color }));
    return this._shapes().map((shape) => ({ name: shape.name, color: shape.color }));
  });
  protected readonly _tableColumns = computed(() => this._isPieType() || this.type() === 'radial' ? [{ name: 'Value' }] : this._resolvedSeries().map((series) => ({ name: series.name ?? this._titleize(series.dataKey) })));
  protected readonly _tableRows = computed<DataTableRow[]>(() => {
    if (this._isPieType() || this.type() === 'radial') return this._pieValues().map((item) => ({ label: item.label, values: [{ name: 'Value', value: this._format(item.value) }] }));
    return this._normalizedData().map((point) => ({ label: point.label, values: this._resolvedSeries().map((series) => ({ name: series.name ?? this._titleize(series.dataKey), value: this._format(point.values[series.dataKey] ?? 0) })) }));
  });
  protected readonly _formattedTotal = computed(() => this._format(this._pieValues().reduce((sum, item) => sum + item.value, 0)));
  protected readonly _ariaLabel = computed(() => {
    const typeLabel = `${this.type().charAt(0).toUpperCase()}${this.type().slice(1)} chart`;
    const rows = this._tableRows().map((row) => `${row.label} ${row.values.map((cell) => `${cell.name} ${cell.value}`).join(' ')}`).join(', ');
    return rows ? `${typeLabel}: ${rows}` : `${typeLabel}: no data`;
  });
  protected readonly _needsGradients = computed(() => this.fillStyle() === 'gradient' && ['area', 'bar', 'hbar', 'composed'].includes(this.type()));
  protected readonly _referenceMarkers = computed<ReferenceMarker[]>(() => (this.referenceLines() ?? []).map((ref) => this._referenceMarker(ref)).filter((item): item is ReferenceMarker => item !== null));

  onMove(event: MouseEvent): void {
    const type = this.type();
    const count = type === 'scatter' ? this.data().length : this._normalizedData().length;
    if (!count) return;
    const x = event.offsetX;
    const y = event.offsetY;
    let index: number;
    if (type === 'hbar') index = Math.floor((y - MARGIN.top) / (this._plotHeight() / count));
    else if (type === 'scatter') {
      const points = this._scatterShapes()[0]?.points ?? [];
      index = points.reduce((best, point, pointIndex) => Math.abs(point.x - x) < Math.abs(points[best]?.x - x) ? pointIndex : best, 0);
    } else if (type === 'bar' || type === 'composed') index = Math.floor((x - MARGIN.left) / (this._plotWidth() / count));
    else index = Math.round(((x - MARGIN.left) / Math.max(this._plotWidth(), 1)) * (count - 1));
    this._hoverIndex.set(Math.max(0, Math.min(count - 1, index)));
  }

  protected _percent(value: number): string { return `${Math.round(value * 100)}%`; }
  protected _format(value: number, tooltip = false): string {
    const format = tooltip ? (this.tooltipFormat() ?? this.numberFormat()) : this.numberFormat();
    if (format === 'currency') return new Intl.NumberFormat(undefined, { style: 'currency', currency: this.currency(), maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 1 }).format(value);
    if (format === 'percent') return new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(Math.abs(value) <= 1 ? value : value / 100);
    if (format === 'number') return new Intl.NumberFormat(undefined, { maximumFractionDigits: Number.isInteger(value) ? 0 : 1 }).format(value);
    const abs = Math.abs(value);
    if (abs >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`;
    if (abs >= 1_000) return `${Number((value / 1_000).toFixed(1))}K`;
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }
  protected _gridDash(): string | null { return this.gridDashed() ? '4 4' : null; }
  protected _gradientId(dataKey: string): string { return `${this._gradientPrefix}-${dataKey.replace(/[^a-zA-Z0-9_-]/g, '-')}`; }
  protected _shapeFill(shape: Shape): string { return this.fillStyle() === 'gradient' && (shape.type === 'area' || shape.type === 'bar') ? `url(#${this._gradientId(shape.dataKey)})` : shape.color; }
  protected _xLabelTransform(x: number): string | null { return this.xAxisAngle() ? `rotate(${this.xAxisAngle()} ${x} ${this._height() - 12})` : null; }
  protected _xLabelAnchor(): 'middle' | 'end' | 'start' { return this.xAxisAngle() > 0 ? 'start' : this.xAxisAngle() < 0 ? 'end' : 'middle'; }
  protected _yAxisTickX(): number { return this.yAxisOrientation() === 'right' ? this._width() - MARGIN.right + 10 : MARGIN.left - 10; }
  protected _yAxisTickAnchor(): 'start' | 'end' { return this.yAxisOrientation() === 'right' ? 'start' : 'end'; }
  protected _trendArrow(): string { return this.trend()?.direction === 'up' ? '\u2191' : this.trend()?.direction === 'down' ? '\u2193' : '\u2192'; }
  protected _trendClass(): string { return this.trend()?.direction === 'up' ? 'text-primary' : this.trend()?.direction === 'down' ? 'text-destructive' : 'text-muted-foreground'; }
  protected _legendItemClass(): string {
    const base = 'inline-flex items-center gap-2';
    return this.legendStyle() === 'chip' ? `${base} rounded-full border border-border bg-muted/40 px-2.5 py-1` : base;
  }
  protected _tooltipMarkerClass(): string {
    return this.tooltipIndicator() === 'line' || this.tooltipIndicator() === 'dashed'
      ? 'h-px w-4 shrink-0'
      : 'h-2 w-2 shrink-0 rounded-full';
  }

  private _seriesType(series: ChartSeries): 'line' | 'bar' | 'area' {
    if (this.type() === 'composed') return series.type ?? 'bar';
    if (this.type() === 'area') return 'area';
    if (this.type() === 'line' || this.type() === 'sparkline') return 'line';
    return 'bar';
  }
  private _resolvedLabelKey(): string {
    const explicit = this.xAxisKey();
    if (explicit && this.type() !== 'scatter') return explicit;
    const first = this.data()[0];
    if (!first) return 'label';
    if ('label' in first) return 'label';
    if ('name' in first) return 'name';
    const seriesKeys = new Set((this.series() ?? []).map((series) => series.dataKey));
    return Object.keys(first).find((key) => !seriesKeys.has(key) && !Number.isFinite(Number(first[key]))) ?? 'label';
  }
  private _number(value: unknown): number { const numeric = Number(value); return Number.isFinite(numeric) ? numeric : 0; }
  private _niceMax(value: number): number {
    if (value <= 0) return 1;
    const exponent = Math.floor(Math.log10(value));
    const magnitude = Math.pow(10, exponent);
    const fraction = value / magnitude;
    return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude;
  }
  private _scaleX(index: number, count: number): number { return count <= 1 ? MARGIN.left + this._plotWidth() / 2 : MARGIN.left + (index / (count - 1)) * this._plotWidth(); }
  private _scaleY(value: number): number {
    const ratio = Math.max(0, Math.min(1, (value - this._minValue()) / Math.max(this._maxValue() - this._minValue(), 1)));
    return this._baselineY() - ratio * this._plotHeight();
  }
  private _scaleXValue(value: number): number {
    const ratio = Math.max(0, Math.min(1, (value - this._minValue()) / Math.max(this._maxValue() - this._minValue(), 1)));
    return MARGIN.left + ratio * this._plotWidth();
  }
  private _barCategoryCenter(index: number, count: number): number { return MARGIN.left + (index + 0.5) * (this._plotWidth() / Math.max(count, 1)); }
  private _barCategoryCenterY(index: number, count: number): number { return MARGIN.top + (index + 0.5) * (this._plotHeight() / Math.max(count, 1)); }
  private _barGap(): number {
    const raw = this.barCategoryGap();
    if (typeof raw === 'number') return Math.max(0, Math.min(0.8, raw));
    if (typeof raw === 'string' && raw.endsWith('%')) return Math.max(0, Math.min(0.8, Number(raw.slice(0, -1)) / 100));
    return 0.32;
  }
  private _stackGroups(series: ChartSeries[]): string[] { return Array.from(new Set(series.map((item) => item.stackId || item.dataKey))); }
  private _stackOffsets(points: NormalizedPoint[], series: ChartSeries[]): Record<string, number>[] {
    return points.map((point) => {
      const totals = new Map<string, number>();
      const offsets: Record<string, number> = {};
      for (const item of series) {
        const group = item.stackId || item.dataKey;
        offsets[item.dataKey] = totals.get(group) ?? 0;
        totals.set(group, (totals.get(group) ?? 0) + (point.values[item.dataKey] ?? 0));
      }
      return offsets;
    });
  }
  private _barsFor(points: NormalizedPoint[], series: ChartSeries[], seriesIndex: number, dataKey: string, offsets: Record<string, number>[]): BarRect[] {
    const item = series[seriesIndex];
    const groups = this._stackGroups(series);
    const groupIndex = groups.indexOf(item.stackId || item.dataKey);
    const horizontal = this.type() === 'hbar';
    const categorySize = (horizontal ? this._plotHeight() : this._plotWidth()) / Math.max(points.length, 1);
    const groupSize = categorySize * (1 - this._barGap());
    const gap = Math.min(6, groupSize * 0.08);
    const barSize = Math.max(2, (groupSize - gap * Math.max(groups.length - 1, 0)) / Math.max(groups.length, 1));
    return points.map((point, pointIndex) => {
      const value = point.values[dataKey] ?? 0;
      const offset = offsets[pointIndex]?.[dataKey] ?? 0;
      if (horizontal) {
        const y = MARGIN.top + pointIndex * categorySize + (categorySize - groupSize) / 2 + groupIndex * (barSize + gap);
        const x0 = this._scaleXValue(offset);
        const x1 = this._scaleXValue(offset + value);
        return { x: x0, y, width: Math.max(0, x1 - x0), height: barSize, labelX: x1 + 14, labelY: y + barSize / 2 + 4, value };
      }
      const x = MARGIN.left + pointIndex * categorySize + (categorySize - groupSize) / 2 + groupIndex * (barSize + gap);
      const y0 = this._scaleY(offset);
      const y1 = this._scaleY(offset + value);
      return { x, y: y1, width: barSize, height: Math.max(0, y0 - y1), labelX: x + barSize / 2, labelY: y1 - 6, value };
    });
  }
  private _linePath(points: SvgPoint[], curveType: ChartCurveType): string {
    if (!points.length) return '';
    if (curveType === 'step' || curveType === 'stepBefore' || curveType === 'stepAfter') {
      return points.reduce((path, point, index) => {
        if (index === 0) return `M ${point.x} ${point.y}`;
        const previous = points[index - 1];
        const midX = curveType === 'stepBefore' ? previous.x : curveType === 'stepAfter' ? point.x : (previous.x + point.x) / 2;
        return `${path} L ${midX} ${previous.y} L ${midX} ${point.y} L ${point.x} ${point.y}`;
      }, '');
    }
    return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  }
  private _areaPath(points: SvgPoint[]): string {
    if (!points.length) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${this._linePath(points, 'linear')} L ${last.x} ${this._baselineY()} L ${first.x} ${this._baselineY()} Z`;
  }
  private _buildSlices(defaultInnerRatio: number): Slice[] {
    const values = this._pieValues();
    const total = values.reduce((sum, item) => sum + item.value, 0);
    if (total <= 0) return [];
    const center = this._center();
    const maxRadius = Math.min(this._plotWidth(), this._plotHeight()) * 0.43;
    const outer = this._radius(this.pieOuterRadius(), maxRadius, maxRadius);
    const innerDefault = outer * defaultInnerRatio;
    const inner = defaultInnerRatio > 0 || this.pieInnerRadius() !== null ? this._radius(this.pieInnerRadius(), outer, innerDefault) : 0;
    const labelRadius = Math.max(inner + 14, (outer + inner) / 2);
    let current = this.pieStartAngle();
    const sweep = this.pieEndAngle() - this.pieStartAngle();
    return values.map((item, index) => {
      const sliceSweep = values.length === 1 ? Math.sign(sweep || -1) * Math.min(Math.abs(sweep), 359.99) : (item.value / total) * sweep;
      const start = current;
      const end = current + sliceSweep;
      const midAngle = (start + end) / 2;
      const mid = this._polar(center.x, center.y, inner > 0 ? (outer + inner) / 2 : outer * 0.62, midAngle);
      const label = this._polar(center.x, center.y, labelRadius, midAngle);
      current = end;
      return { label: item.label, value: item.value, percent: item.value / total, color: this._pieColor(index), path: this._arcPath(center.x, center.y, outer, inner, start, end), midX: mid.x, midY: mid.y, labelX: label.x, labelY: label.y, labelText: this._pieLabelText(item.label, item.value, item.value / total) };
    });
  }
  private _arcPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
    const sweep = end - start;
    const os = this._polar(cx, cy, outer, start);
    const oe = this._polar(cx, cy, outer, end);
    const large = Math.abs(sweep) > 180 ? 1 : 0;
    const dir = sweep >= 0 ? 1 : 0;
    if (inner <= 0) return `M ${cx} ${cy} L ${os.x} ${os.y} A ${outer} ${outer} 0 ${large} ${dir} ${oe.x} ${oe.y} Z`;
    const is = this._polar(cx, cy, inner, start);
    const ie = this._polar(cx, cy, inner, end);
    return `M ${os.x} ${os.y} A ${outer} ${outer} 0 ${large} ${dir} ${oe.x} ${oe.y} L ${ie.x} ${ie.y} A ${inner} ${inner} 0 ${large} ${dir ? 0 : 1} ${is.x} ${is.y} Z`;
  }
  private _arcLinePath(cx: number, cy: number, radius: number, start: number, end: number): string {
    const sweep = end - start;
    const s = this._polar(cx, cy, radius, start);
    const e = this._polar(cx, cy, radius, end);
    return `M ${s.x} ${s.y} A ${radius} ${radius} 0 ${Math.abs(sweep) > 180 ? 1 : 0} ${sweep >= 0 ? 1 : 0} ${e.x} ${e.y}`;
  }
  private _polar(cx: number, cy: number, radius: number, angle: number): { x: number; y: number } {
    const radians = (angle * Math.PI) / 180;
    return { x: cx + radius * Math.cos(radians), y: cy + radius * Math.sin(radians) };
  }
  private _radius(value: number | string | null, base: number, fallback: number): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.endsWith('%')) return base * (Number(value.slice(0, -1)) / 100);
    if (typeof value === 'string' && value) return Number(value) || fallback;
    return fallback;
  }
  private _pieLabelText(name: string, value: number, percent: number): string {
    const label = this.pieLabel();
    if (label === true || label === 'name') return name;
    if (label === 'value') return this._format(value);
    if (label === 'percent') return this._percent(percent);
    if (label === 'name+value') return `${name} (${this._format(value)})`;
    return '';
  }
  private _pieColor(index: number): string { const colors = this.pieColors() ?? this.colors(); return colors?.[index % colors.length] ?? TOKEN_PALETTE[index % TOKEN_PALETTE.length]; }
  private _color(index: number, series?: ChartSeries): string {
    const colors = this.colors();
    if (series?.color) return series.color;
    if (colors?.length) return colors[index % colors.length] ?? TOKEN_PALETTE[index % TOKEN_PALETTE.length];
    if (series?.chartColorSlot) return `var(--chart-${series.chartColorSlot}, ${TOKEN_PALETTE[index % TOKEN_PALETTE.length]})`;
    return TOKEN_PALETTE[index % TOKEN_PALETTE.length];
  }
  private _scatterXMin(): number { const key = this.xAxisKey() ?? this._resolvedLabelKey(); return Math.min(...this.data().map((row) => this._number(row[key])), 0); }
  private _scatterXMax(): number { const key = this.xAxisKey() ?? this._resolvedLabelKey(); return this._niceMax(Math.max(...this.data().map((row) => this._number(row[key])), 1)); }
  private _scaleScatterX(value: number): number {
    const min = this._scatterXMin();
    const max = this._scatterXMax();
    const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(max - min, 1)));
    return MARGIN.left + ratio * this._plotWidth();
  }
  private _referenceMarker(ref: ChartReferenceLine): ReferenceMarker | null {
    if (this._isPieType() || this.type() === 'radial' || this.type() === 'radar' || this.type() === 'sparkline') return null;
    const color = ref.color || 'var(--muted-foreground)';
    const dash = ref.strokeDasharray ?? '4 4';
    if (ref.axis === 'x') {
      const x = this.type() === 'scatter'
        ? this._scaleScatterX(this._number(ref.value))
        : this.type() === 'hbar'
          ? this._scaleXValue(this._number(ref.value))
          : this._xForCategory(ref.value);
      return x === null ? null : { x1: x, x2: x, y1: MARGIN.top, y2: this._baselineY(), labelX: x + 6, labelY: MARGIN.top + 12, label: ref.label ?? '', color, dash, anchor: 'start' };
    }
    if (this.type() === 'hbar') {
      const y = this._yForCategory(ref.value);
      return y === null ? null : { x1: MARGIN.left, x2: this._width() - MARGIN.right, y1: y, y2: y, labelX: this._width() - MARGIN.right - 6, labelY: y - 6, label: ref.label ?? '', color, dash, anchor: 'end' };
    }
    const y = this._scaleY(this._number(ref.value));
    return { x1: MARGIN.left, x2: this._width() - MARGIN.right, y1: y, y2: y, labelX: this._width() - MARGIN.right - 6, labelY: y - 6, label: ref.label ?? '', color, dash, anchor: 'end' };
  }
  private _xForCategory(value: number | string): number | null {
    if (typeof value === 'number') return this._scaleX(Math.max(0, Math.min(this._normalizedData().length - 1, value)), this._normalizedData().length);
    const index = this._normalizedData().findIndex((point) => point.label === String(value));
    return index >= 0 ? (this.type() === 'bar' || this.type() === 'composed' ? this._barCategoryCenter(index, this._normalizedData().length) : this._scaleX(index, this._normalizedData().length)) : null;
  }
  private _yForCategory(value: number | string): number | null {
    if (typeof value === 'number') return this._barCategoryCenterY(Math.max(0, Math.min(this._normalizedData().length - 1, value)), this._normalizedData().length);
    const index = this._normalizedData().findIndex((point) => point.label === String(value));
    return index >= 0 ? this._barCategoryCenterY(index, this._normalizedData().length) : null;
  }
  private _titleize(value: string): string { return value.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (letter) => letter.toUpperCase()); }
}
