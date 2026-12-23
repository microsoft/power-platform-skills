import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmProgress, HlmProgressIndicator } from '@spartan-ng/helm/progress';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

export type StatTrend = {
  value: number | string;
  direction: 'up' | 'down' | 'flat';
  label?: string;
  isPositive?: boolean;
  className?: string;
};

export type StatBadge = {
  label: string;
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
};

export type StatItem = {
  id?: string;
  label: string;
  value: string | number;
  prefix?: string;
  suffix?: string;
  description?: string;
  icon?: string;
  iconClassName?: string;
  trend?: StatTrend;
  progress?: number;
  progressLabel?: string;
  badge?: StatBadge;
  href?: string;
  onClick?: () => void;
  accent?: 'primary' | 'success' | 'warning' | 'destructive' | 'muted' | 'default';
  footer?: string;
};

export type StatsRowImageOverlay = 'scrim' | 'gradient' | 'bottom';

export type StatsRowImage = {
  src: string;
  alt: string;
  position?: 'background';
  overlay?: StatsRowImageOverlay;
};

type StatsRowColumns = 1 | 2 | 3 | 4 | 5 | 6;
type StatsRowVariant = 'default' | 'bordered' | 'minimal' | 'gradient' | 'filled' | 'glass' | 'spotlight';
type StatsRowSize = 'sm' | 'md' | 'lg';
type StatsRowAlignment = 'left' | 'center';

type SizeClasses = {
  label: string;
  value: string;
  icon: string;
  iconWrap: string;
  padding: string;
};

const SIZE_MAP: Record<StatsRowSize, SizeClasses> = {
  sm: {
    label: 'text-xs',
    value: 'text-xl md:text-2xl font-semibold',
    icon: '[&>svg]:h-4 [&>svg]:w-4',
    iconWrap: 'h-8 w-8',
    padding: 'p-3',
  },
  md: {
    label: 'text-sm',
    value: 'text-2xl md:text-3xl font-bold',
    icon: '[&>svg]:h-5 [&>svg]:w-5',
    iconWrap: 'h-10 w-10',
    padding: 'p-4',
  },
  lg: {
    label: 'text-sm md:text-base',
    value: 'text-3xl md:text-4xl font-bold',
    icon: '[&>svg]:h-6 [&>svg]:w-6',
    iconWrap: 'h-12 w-12',
    padding: 'p-5',
  },
};

const COLUMN_MAP: Record<StatsRowColumns, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
  5: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5',
  6: 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6',
};

const ACCENT_COLORS: Record<NonNullable<StatItem['accent']>, string> = {
  primary: 'text-primary bg-primary/10',
  success: 'text-accent bg-accent/10',
  warning: 'text-secondary-foreground bg-secondary',
  destructive: 'text-destructive bg-destructive/10',
  muted: 'text-muted-foreground bg-muted',
  default: 'text-foreground bg-muted',
};

const TREND_COLORS: Record<StatTrend['direction'], string> = {
  up: 'text-accent',
  down: 'text-destructive',
  flat: 'text-muted-foreground',
};

function overlayClass(overlay: StatsRowImageOverlay | undefined): string {
  const base = 'pointer-events-none absolute inset-0';
  switch (overlay ?? 'scrim') {
    case 'gradient':
      return `${base} overlay-gradient-l bg-gradient-to-r from-foreground/[0.85] to-transparent`;
    case 'bottom':
      return `${base} overlay-gradient-b bg-gradient-to-t from-foreground/[0.88] via-foreground/20 to-transparent`;
    case 'scrim':
    default:
      return `${base} overlay-scrim-strong bg-foreground/[0.72]`;
  }
}

/**
 * StatsRow — metric tiles in a responsive grid, with icons, trends, badges,
 * progress, clickable tiles, loading skeletons, optional full-bleed background image and multiple visual variants.
 * Variants: default | bordered | minimal | gradient | filled | glass | spotlight. Sizes: sm | md | lg.
 * Accessibility: section/header landmarks with an h2 title; clickable tiles are real
 * <a>/<button> elements with focus-visible:ring-2 focus-visible:ring-ring and an aria-label
 * combining label + value; trend deltas expose direction via text (not colour alone);
 * progress uses the Spartan progressbar; loading skeletons sit in an aria-busy container and
 * are aria-hidden; background images apply a strong theme-token scrim/gradient plus text-background,
 * and transparent variants auto-switch to glass cards to preserve contrast; all colour comes
 * from theme tokens (AA contrast, re-themes with :root).
 * Responsive: columns map 1–6 collapse to a single column on mobile and step up at sm/lg/xl.
 */
@Component({
  selector: 'oob-stats-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmBadge, HlmProgress, HlmProgressIndicator, HlmSkeleton],
  template: `
    <section [class]="_sectionClass()" [attr.aria-busy]="isLoading() ? 'true' : null">
      @if (_backgroundImage(); as bgImage) {
        <img [src]="bgImage.src" [alt]="bgImage.alt" class="absolute inset-0 h-full w-full object-cover" />
        <div [class]="_overlayClass(bgImage.overlay)" aria-hidden="true"></div>
      }

      <ng-template #statsBody>
        @if (title() || description()) {
          <header [class]="_headerClass()">
            @if (title()) {
              <h2 class="text-xl font-semibold tracking-tight md:text-2xl">{{ title() }}</h2>
            }
            @if (description()) {
              <p [class]="_descriptionClass()">{{ description() }}</p>
            }
          </header>
        }

        <div [class]="_gridClass()">
          @if (isLoading()) {
            @for (item of _skeletonItems(); track item) {
              <div [class]="_skeletonTileClass()" aria-hidden="true">
                <div class="flex items-start gap-3">
                  <div hlmSkeleton [class]="'rounded-md ' + _size().iconWrap"></div>
                  <div class="flex-1 space-y-2">
                    <div hlmSkeleton class="h-3 w-2/3"></div>
                    <div hlmSkeleton class="h-7 w-1/2"></div>
                    <div hlmSkeleton class="h-3 w-3/4"></div>
                  </div>
                </div>
              </div>
            }
          } @else {
            @for (stat of stats(); track stat.id ?? stat.label; let i = $index) {
              @if (stat.href) {
                <a
                  [href]="stat.href"
                  [attr.aria-label]="_ariaLabel(stat)"
                  class="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ng-container
                    [ngTemplateOutlet]="statTile"
                    [ngTemplateOutletContext]="{ $implicit: stat, index: i }"
                  ></ng-container>
                </a>
              } @else if (stat.onClick) {
                <button
                  type="button"
                  (click)="_handleClick(stat)"
                  [attr.aria-label]="_ariaLabel(stat)"
                  class="block w-full rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ng-container
                    [ngTemplateOutlet]="statTile"
                    [ngTemplateOutletContext]="{ $implicit: stat, index: i }"
                  ></ng-container>
                </button>
              } @else {
                <ng-container
                  [ngTemplateOutlet]="statTile"
                  [ngTemplateOutletContext]="{ $implicit: stat, index: i }"
                ></ng-container>
              }
            }
          }
        </div>
      </ng-template>

      @if (_hasBackgroundImage()) {
        <div class="relative z-10 container mx-auto px-4 py-12 md:py-16">
          <ng-container [ngTemplateOutlet]="statsBody"></ng-container>
        </div>
      } @else {
        <ng-container [ngTemplateOutlet]="statsBody"></ng-container>
      }

      <ng-template #statTile let-stat let-index="index">
        <div [class]="_tileClass(index, !!stat.href || !!stat.onClick)">
          <ng-container
            [ngTemplateOutlet]="statContent"
            [ngTemplateOutletContext]="{ $implicit: stat }"
          ></ng-container>
        </div>
      </ng-template>

      <ng-template #statContent let-stat>
        <div [class]="'flex items-start gap-3 ' + (alignment() === 'center' ? 'flex-col items-center text-center' : '')">
          @if (stat.icon) {
            <div [class]="_iconWrapClass(stat)" [innerHTML]="_safeIcon(stat.icon)"></div>
          }
          <div [class]="'min-w-0 flex-1 ' + (alignment() === 'center' ? 'w-full' : '')">
            <div [class]="'flex items-center gap-2 ' + (alignment() === 'center' ? 'justify-center' : '')">
              <p [class]="_size().label + ' font-medium uppercase tracking-wide text-muted-foreground'">
                {{ stat.label }}
              </p>
              @if (stat.badge) {
                <span hlmBadge [variant]="stat.badge.variant ?? 'secondary'" class="h-4 px-1.5 text-[10px]">
                  {{ stat.badge.label }}
                </span>
              }
            </div>

            <div [class]="'mt-1 flex flex-wrap items-baseline gap-1.5 ' + (alignment() === 'center' ? 'justify-center' : '')">
              @if (stat.prefix) {
                <span class="text-base text-muted-foreground">{{ stat.prefix }}</span>
              }
              <span [class]="_valueClass()">{{ stat.value }}</span>
              @if (stat.suffix) {
                <span class="text-base text-muted-foreground">{{ stat.suffix }}</span>
              }
              @if (stat.trend) {
                <span [class]="_trendClass(stat.trend)">
                  <span aria-hidden="true">{{ _trendArrow(stat.trend.direction) }}</span>
                  {{ stat.trend.value }}
                  @if (stat.trend.label) {
                    <span class="ml-1 font-normal text-muted-foreground">{{ stat.trend.label }}</span>
                  }
                </span>
              }
            </div>

            @if (stat.description) {
              <p [class]="'mt-1.5 text-xs text-muted-foreground md:text-sm ' + (alignment() === 'center' ? 'text-center' : '')">
                {{ stat.description }}
              </p>
            }
          </div>
        </div>

        @if (stat.progress !== undefined) {
          <div class="mt-3">
            <hlm-progress class="h-2" [value]="_clampProgress(stat.progress)">
              <div hlmProgressIndicator></div>
            </hlm-progress>
            @if (stat.progressLabel) {
              <p class="mt-1 text-xs text-muted-foreground">{{ stat.progressLabel }}</p>
            }
          </div>
        }

        @if (stat.footer) {
          <div class="mt-3 text-xs text-muted-foreground">{{ stat.footer }}</div>
        }
      </ng-template>
    </section>
  `,
})
export class StatsRow {
  readonly stats = input<StatItem[]>([
    {
      id: 'users',
      label: 'Active users',
      value: '12,438',
      description: 'Signed in during the last 30 days',
      trend: { value: '12%', direction: 'up' },
      accent: 'primary',
    },
    {
      id: 'revenue',
      label: 'Revenue (MTD)',
      value: '84,260',
      prefix: '$',
      description: 'Recognized recurring revenue',
      trend: { value: '8.2%', direction: 'up' },
      accent: 'success',
    },
    {
      id: 'requests',
      label: 'API requests',
      value: '2.4M',
      description: 'Gateway volume across regions',
      trend: { value: '3.1%', direction: 'down' },
      accent: 'warning',
    },
    {
      id: 'uptime',
      label: 'Uptime (90d)',
      value: '99.97',
      suffix: '%',
      progress: 99,
      progressLabel: 'SLO target: 99.9%',
      accent: 'success',
    },
  ]);
  readonly title = input('');
  readonly description = input('');
  readonly columns = input<StatsRowColumns>(4);
  readonly variant = input<StatsRowVariant>('default');
  readonly size = input<StatsRowSize>('md');
  readonly isLoading = input(false);
  readonly skeletonCount = input<number | null>(null);
  readonly alignment = input<StatsRowAlignment>('left');
  readonly containerized = input(false);
  readonly image = input<StatsRowImage | null>(null);

  private readonly _sanitizer = inject(DomSanitizer);

  protected readonly _skeletonItems = computed(() =>
    Array.from({ length: this._resolvedSkeletonCount() }, (_, i) => i),
  );
  protected readonly _backgroundImage = computed(() => {
    const image = this.image();
    return image?.src && image.position === 'background' ? image : null;
  });
  protected readonly _hasBackgroundImage = computed(() => this._backgroundImage() !== null);
  protected readonly _effectiveVariant = computed<StatsRowVariant>(() => {
    const variant = this.variant();
    return this._hasBackgroundImage() && (variant === 'minimal' || variant === 'spotlight')
      ? 'glass'
      : variant;
  });

  protected _sectionClass(): string {
    return this._hasBackgroundImage()
      ? 'relative w-full overflow-hidden text-on-scrim text-background'
      : 'w-full' + (this.containerized() ? ' container mx-auto px-4' : '');
  }

  protected _headerClass(): string {
    return 'mb-4' + (this.alignment() === 'center' ? ' text-center' : '');
  }

  protected _descriptionClass(): string {
    return 'mt-1 text-sm md:text-base ' + (this._hasBackgroundImage() ? 'opacity-90' : 'text-muted-foreground');
  }

  protected _gridClass(): string {
    return `grid gap-4 ${COLUMN_MAP[this._resolvedColumns()]}`;
  }

  protected _size(): SizeClasses {
    return SIZE_MAP[this.size()] ?? SIZE_MAP.md;
  }

  protected _valueClass(): string {
    return this._effectiveVariant() === 'spotlight'
      ? 'text-4xl font-bold tracking-tight text-gradient md:text-5xl lg:text-6xl'
      : this._size().value;
  }

  protected _iconWrapClass(stat: StatItem): string {
    return [
      'inline-flex flex-shrink-0 items-center justify-center rounded-md',
      this._size().iconWrap,
      this._size().icon,
      ACCENT_COLORS[stat.accent ?? 'default'],
      stat.iconClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _tileClass(index: number, isClickable: boolean): string {
    const variant = this._effectiveVariant();
    const clickable = isClickable ? ' transition hover:shadow-md hover:border-primary/40' : '';

    if (variant === 'spotlight') {
      return [
        'h-full py-4 md:py-6',
        index > 0 ? 'sm:border-l sm:border-border sm:pl-6' : '',
        isClickable ? 'rounded-[var(--radius-lg)] transition hover:bg-muted/40' : '',
      ]
        .filter(Boolean)
        .join(' ');
    }

    if (variant === 'minimal') {
      return [this._size().padding, isClickable ? 'rounded-md transition hover:bg-muted/50' : '']
        .filter(Boolean)
        .join(' ');
    }

    const variantClass =
      variant === 'filled'
        ? ' bg-muted/40'
        : variant === 'gradient'
          ? ' bg-gradient-to-br from-primary/5 to-transparent border-primary/10'
          : variant === 'glass'
            ? ' surface-glass bg-background/60 backdrop-blur'
            : variant === 'bordered'
              ? ' border-2'
              : '';

    return `h-full rounded-xl border bg-card text-card-foreground shadow-sm ${this._size().padding}${variantClass}${clickable}`;
  }

  protected _skeletonTileClass(): string {
    if (this._effectiveVariant() === 'minimal') {
      return `${this._size().padding} space-y-2`;
    }

    return `rounded-xl border bg-card text-card-foreground shadow-sm ${this._size().padding}`;
  }

  protected _trendClass(trend: StatTrend): string {
    return [
      'ml-1 inline-flex items-center gap-0.5 text-xs font-medium',
      TREND_COLORS[trend.direction],
      trend.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _trendArrow(direction: StatTrend['direction']): string {
    return direction === 'up' ? '▲' : direction === 'down' ? '▼' : '—';
  }

  protected _clampProgress(value: number | null | undefined): number {
    return Math.max(0, Math.min(100, Number(value) || 0));
  }

  protected _safeIcon(icon: string) {
    return this._sanitizer.bypassSecurityTrustHtml(icon);
  }

  protected _overlayClass(overlay: StatsRowImageOverlay | undefined): string {
    return overlayClass(overlay);
  }

  protected _ariaLabel(stat: StatItem): string {
    return `${stat.label}: ${stat.value}`;
  }

  protected _handleClick(stat: StatItem): void {
    stat.onClick?.();
  }

  private _resolvedColumns(): StatsRowColumns {
    const value = Number(this.columns());
    return value === 1 || value === 2 || value === 3 || value === 4 || value === 5 || value === 6
      ? value
      : 4;
  }

  private _resolvedSkeletonCount(): number {
    const value = this.skeletonCount() ?? this._resolvedColumns();
    return Math.max(1, Math.floor(Number(value) || this._resolvedColumns()));
  }
}
