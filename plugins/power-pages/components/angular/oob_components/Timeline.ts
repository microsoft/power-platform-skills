/**
 * Timeline — vertical or horizontal chronology with status icons, badges, media, actions, grouping, empty and loading states.
 * Variants: default, compact, bordered, minimal, cards. Alignment: left, right, alternating, center. Density: comfortable, compact.
 * Accessibility: semantic section/header plus ordered-list/list-item structure; headings, times, status text, real links/buttons and focus-visible:ring-2 focus-visible:ring-ring for interactive items/actions.
 * Responsive: horizontal timelines scroll on small screens; vertical right/center/alternating layouts collapse to a single readable side on mobile and alternate from md+.
 */
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import type { OobAction, OobBadge } from '@/lib/oob';

export type TimelineStatus = 'done' | 'current' | 'upcoming' | 'error' | 'warning' | 'success';
export type TimelineAccent = 'primary' | 'success' | 'warning' | 'destructive' | 'muted' | 'default';
export type TimelineOrientation = 'vertical' | 'horizontal';
export type TimelineAlign = 'left' | 'right' | 'alternating' | 'center';
export type TimelineVariant = 'default' | 'compact' | 'bordered' | 'minimal' | 'cards';
export type TimelineDensity = 'comfortable' | 'compact';
export type TimelineConnectorStyle = 'solid' | 'dashed' | 'dotted';
export type TimelineDateAlignment = 'leading' | 'trailing' | 'inside';
export type TimelineGroup = 'date' | 'month' | 'year' | ((item: TimelineItem) => string);
export type TimelineSectionType = 'neutral' | 'branded' | 'muted';

export type TimelineBadge = OobBadge;

export interface TimelineMedia {
  src: string;
  alt: string;
  type?: 'image' | 'video';
  className?: string;
  width?: number | string;
  height?: number | string;
}

export type TimelineAction = OobAction & {
  onClick?: () => void;
  external?: boolean;
  size?: 'default' | 'sm' | 'lg';
};

export interface TimelineMeta {
  label: string;
  value: string | number;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface TimelineItem {
  id: string;
  title: string;
  date?: string | Date;
  dateFormat?: string;
  /** Plain text or safe application-owned HTML rendered through DomSanitizer. */
  description?: string | number;
  /** Raw inline SVG markup for a custom marker icon. */
  icon?: string;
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
  side?: 'left' | 'right';
  className?: string;
  contentClassName?: string;
  /** Plain text or safe application-owned HTML rendered through DomSanitizer. */
  extra?: string | number;
}

interface TimelineGroupEntry {
  key: string;
  items: TimelineItem[];
}

const STATUS_TO_ACCENT: Record<TimelineStatus, TimelineAccent> = {
  done: 'success',
  current: 'primary',
  upcoming: 'muted',
  error: 'destructive',
  warning: 'warning',
  success: 'success',
};

const ACCENT_DOT: Record<TimelineAccent, string> = {
  primary: 'bg-primary text-primary-foreground border-border ring-ring',
  success: 'bg-accent text-foreground border-border ring-ring',
  warning: 'bg-secondary text-foreground border-border ring-ring',
  destructive: 'bg-background text-destructive border-border ring-ring',
  muted: 'bg-muted text-muted-foreground border-border ring-ring',
  default: 'bg-card text-foreground border-border ring-ring',
};

@Component({
  selector: 'oob-timeline',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmBadge, HlmButton, HlmCard, HlmSeparator, HlmSkeleton],
  template: `
    <section
      [attr.id]="sectionId() || null"
      [attr.data-orientation]="_orientation()"
      [attr.data-variant]="variant()"
      [attr.data-size]="density()"
      [attr.data-align]="align()"
      [attr.data-section]="sectionType()"
      [attr.data-containerized]="containerized()"
      [attr.aria-busy]="isLoading()"
      [attr.style]="_styleAttr()"
      [class]="_sectionClass()"
    >
      @if (title() || description() || headerActions()) {
        <header [class]="_headerClass()">
          <div>
            @if (title()) {
              <h2 class="text-xl font-semibold tracking-tight md:text-2xl">{{ title() }}</h2>
            }
            @if (description()) {
              <p class="mt-1 text-sm text-muted-foreground" [innerHTML]="_safeHtml(description())"></p>
            }
          </div>
          @if (headerActions()) {
            <div class="shrink-0" [innerHTML]="_safeHtml(headerActions())"></div>
          }
        </header>
      }

      @if (isLoading()) {
        @if (_orientation() === 'horizontal') {
          <ol class="flex items-start gap-2 overflow-x-auto pb-2" aria-label="Timeline loading">
            @for (item of _skeletonItems(); track item) {
              <li class="flex min-w-[10rem] flex-1 flex-col items-center gap-3 px-4" aria-hidden="true">
                <div hlmSkeleton class="h-8 w-8 rounded-full"></div>
                <div class="w-full space-y-2">
                  <div hlmSkeleton class="mx-auto h-3 w-1/2"></div>
                  <div hlmSkeleton class="mx-auto h-4 w-3/4"></div>
                  <div hlmSkeleton class="mx-auto h-3 w-2/3"></div>
                </div>
              </li>
            }
          </ol>
        } @else {
          <ol aria-label="Timeline loading">
            @for (item of _skeletonItems(); track item) {
              <li class="relative grid grid-cols-[auto_1fr] gap-4 pb-8" aria-hidden="true">
                <div hlmSkeleton class="mt-0.5 h-7 w-7 rounded-full"></div>
                <div class="flex-1 space-y-2">
                  <div hlmSkeleton class="h-4 w-1/3"></div>
                  <div hlmSkeleton class="h-3 w-2/3"></div>
                  <div hlmSkeleton class="h-3 w-1/2"></div>
                </div>
              </li>
            }
          </ol>
        }
      } @else if (!items().length) {
        <div hlmCard class="border border-border bg-card p-8 text-center text-card-foreground">
          @if (emptyIcon()) {
            <div class="mx-auto h-8 w-8 text-muted-foreground [&>svg]:h-8 [&>svg]:w-8" aria-hidden="true" [innerHTML]="_safeHtml(emptyIcon())"></div>
          }
          <p class="mt-2 text-sm text-muted-foreground">{{ emptyMessage() }}</p>
        </div>
      } @else if (_groups(); as groups) {
        <div class="space-y-8">
          @for (group of groups; track group.key; let groupIndex = $index) {
            <div>
              @if (groupIndex > 0) {
                <div hlmSeparator class="mb-6"></div>
              }
              <h3 class="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground" [innerHTML]="_safeHtml(_groupHeading(group.key))"></h3>
              @if (_orientation() === 'horizontal') {
                <ng-container [ngTemplateOutlet]="horizontalList" [ngTemplateOutletContext]="{ $implicit: group.items }"></ng-container>
              } @else {
                <ng-container [ngTemplateOutlet]="verticalList" [ngTemplateOutletContext]="{ $implicit: group.items }"></ng-container>
              }
            </div>
          }
        </div>
      } @else {
        @if (_orientation() === 'horizontal') {
          <ng-container [ngTemplateOutlet]="horizontalList" [ngTemplateOutletContext]="{ $implicit: items() }"></ng-container>
        } @else {
          <ng-container [ngTemplateOutlet]="verticalList" [ngTemplateOutletContext]="{ $implicit: items() }"></ng-container>
        }
      }

      @if (footer()) {
        <div class="mt-6" [innerHTML]="_safeHtml(footer())"></div>
      }

      <ng-template #verticalList let-list>
        <ol [class]="_verticalListClass()">
          @for (item of list; track item.id; let i = $index; let isLast = $last) {
            <li [attr.data-align]="align()" [attr.data-side]="_side(item, i)" [attr.data-variant]="variant()" [class]="_verticalItemClass(item)">
              @if (dateAlignment() === 'leading' && align() !== 'alternating') {
                <time [attr.datetime]="_dateIso(item)" class="whitespace-nowrap pt-0.5 text-xs text-muted-foreground">
                  {{ _dateDisplay(item) }}
                </time>
              }

              @if (align() === 'alternating' && _side(item, i) === 'right') {
                <div class="hidden md:block md:pr-6 md:text-right">
                  @if (_dateDisplay(item)) {
                    <time [attr.datetime]="_dateIso(item)" class="block text-xs text-muted-foreground">{{ _dateDisplay(item) }}</time>
                  }
                </div>
              } @else if (align() === 'alternating') {
                <div class="hidden md:block md:pr-6 md:text-right">
                  @if (_side(item, i) === 'left') {
                    <ng-container [ngTemplateOutlet]="verticalContent" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
                  }
                </div>
              }

              <div class="relative flex w-7 items-start justify-center">
                <span [class]="_dotClass(item, 'vertical')" [attr.aria-label]="_statusLabel(item)" role="img">
                  @if (item.icon) {
                    <span class="h-3.5 w-3.5 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(item.icon)"></span>
                  } @else {
                    <ng-container [ngTemplateOutlet]="statusIcon" [ngTemplateOutletContext]="{ $implicit: _status(item), size: 'sm' }"></ng-container>
                  }
                </span>
                @if (showConnector() && !isLast) {
                  <span [class]="_verticalLineClass()" aria-hidden="true"></span>
                }
              </div>

              @if (align() === 'alternating') {
                <div class="min-w-0 md:pl-6">
                  @if (_side(item, i) === 'right') {
                    <ng-container [ngTemplateOutlet]="verticalContent" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
                  } @else {
                    <div class="md:hidden">
                      <ng-container [ngTemplateOutlet]="verticalContent" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
                    </div>
                  }
                </div>
              } @else {
                <div class="min-w-0">
                  <ng-container [ngTemplateOutlet]="verticalContent" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
                  @if (dateAlignment() === 'trailing' && _dateDisplay(item)) {
                    <time [attr.datetime]="_dateIso(item)" class="mt-1 block text-xs text-muted-foreground">{{ _dateDisplay(item) }}</time>
                  }
                </div>
              }
            </li>
          }
        </ol>
      </ng-template>

      <ng-template #horizontalList let-list>
        <ol [class]="_horizontalListClass()">
          @for (item of list; track item.id; let isLast = $last) {
            <li [attr.data-variant]="variant()" [class]="_horizontalItemClass(item)">
              <div class="relative flex w-full items-center justify-center">
                <span [class]="_dotClass(item, 'horizontal')" [attr.aria-label]="_statusLabel(item)" role="img">
                  @if (item.icon) {
                    <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(item.icon)"></span>
                  } @else {
                    <ng-container [ngTemplateOutlet]="statusIcon" [ngTemplateOutletContext]="{ $implicit: _status(item), size: 'md' }"></ng-container>
                  }
                </span>
                @if (showConnector() && !isLast) {
                  <span [class]="_horizontalLineClass()" aria-hidden="true"></span>
                }
              </div>
              <ng-container [ngTemplateOutlet]="horizontalContent" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
            </li>
          }
        </ol>
      </ng-template>

      <ng-template #verticalContent let-item>
        @if (_hasHref(item)) {
          <a [href]="item.href" (click)="_activateItem(item)" class="block rounded-md transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ng-container [ngTemplateOutlet]="verticalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
          </a>
        } @else if (_isClickable(item)) {
          <button type="button" (click)="_activateItem(item)" class="block w-full rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ng-container [ngTemplateOutlet]="verticalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
          </button>
        } @else {
          <ng-container [ngTemplateOutlet]="verticalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
        }
      </ng-template>

      <ng-template #horizontalContent let-item>
        @if (_hasHref(item)) {
          <a [href]="item.href" (click)="_activateItem(item)" class="block rounded-md transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ng-container [ngTemplateOutlet]="horizontalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
          </a>
        } @else if (_isClickable(item)) {
          <button type="button" (click)="_activateItem(item)" class="block w-full rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ng-container [ngTemplateOutlet]="horizontalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
          </button>
        } @else {
          <ng-container [ngTemplateOutlet]="horizontalCard" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
        }
      </ng-template>

      <ng-template #verticalCard let-item>
        <div [class]="_verticalCardClass(item)">
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 class="text-base font-semibold leading-tight">{{ item.title }}</h3>
            @if (item.badge) {
              <span hlmBadge [variant]="item.badge.variant ?? 'secondary'">{{ item.badge.label }}</span>
            }
            @for (badge of item.badges ?? []; track badge.label + $index) {
              <span hlmBadge [variant]="badge.variant ?? 'secondary'">{{ badge.label }}</span>
            }
            @if (dateAlignment() === 'inside' && _dateDisplay(item)) {
              <time [attr.datetime]="_dateIso(item)" class="ml-auto text-xs text-muted-foreground">{{ _dateDisplay(item) }}</time>
            }
          </div>
          @if (item.description !== undefined && item.description !== null) {
            <div class="mt-1.5 text-sm leading-relaxed text-muted-foreground" [innerHTML]="_safeHtml(item.description)"></div>
          }
          @if (item.meta?.length) {
            <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              @for (meta of item.meta; track meta.label + $index) {
                <span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  @if (meta.icon) {
                    <span class="h-3 w-3 [&>svg]:h-3 [&>svg]:w-3" aria-hidden="true" [innerHTML]="_safeHtml(meta.icon)"></span>
                  }
                  <span class="font-medium">{{ meta.label }}:</span>
                  <span [innerHTML]="_safeHtml(meta.value)"></span>
                </span>
              }
            </div>
          }
          <ng-container [ngTemplateOutlet]="mediaBlock" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
          @if (item.extra !== undefined && item.extra !== null) {
            <div class="mt-3" [innerHTML]="_safeHtml(item.extra)"></div>
          }
          <ng-container [ngTemplateOutlet]="actionsBlock" [ngTemplateOutletContext]="{ $implicit: item }"></ng-container>
        </div>
      </ng-template>

      <ng-template #horizontalCard let-item>
        <div [class]="_horizontalCardClass(item)">
          @if (_dateDisplay(item)) {
            <time [attr.datetime]="_dateIso(item)" class="block text-xs text-muted-foreground">{{ _dateDisplay(item) }}</time>
          }
          <h3 class="mt-1 text-sm font-semibold leading-tight">{{ item.title }}</h3>
          @if (item.description !== undefined && item.description !== null) {
            <p class="mt-1 text-xs leading-snug text-muted-foreground" [innerHTML]="_safeHtml(item.description)"></p>
          }
          @if (item.badge) {
            <span hlmBadge [variant]="item.badge.variant ?? 'secondary'" class="mt-2">{{ item.badge.label }}</span>
          }
          @if (item.badges?.length) {
            <div class="mt-2 flex flex-wrap justify-center gap-1">
              @for (badge of item.badges; track badge.label + $index) {
                <span hlmBadge [variant]="badge.variant ?? 'secondary'">{{ badge.label }}</span>
              }
            </div>
          }
        </div>
      </ng-template>

      <ng-template #mediaBlock let-item>
        @if (item.media; as media) {
          <div class="mt-3">
            @if (media.type === 'video') {
              <video [src]="media.src" controls [class]="'h-auto max-w-full rounded-md ' + (media.className ?? '')"></video>
            } @else {
              <img
                [src]="media.src"
                [alt]="media.alt"
                [attr.width]="media.width ?? null"
                [attr.height]="media.height ?? null"
                [class]="'h-auto max-w-full rounded-md ' + (media.className ?? '')"
              />
            }
          </div>
        }
      </ng-template>

      <ng-template #actionsBlock let-item>
        @if (item.actions?.length) {
          <div class="mt-3 flex flex-wrap gap-1">
            @for (action of item.actions; track action.label + $index) {
              @if (action.href) {
                <a
                  hlmBtn
                  [variant]="action.variant ?? 'ghost'"
                  [size]="action.size ?? 'sm'"
                  [href]="action.href"
                  [attr.target]="action.external ? '_blank' : null"
                  [attr.rel]="action.external ? 'noopener noreferrer' : null"
                  class="gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  @if (action.icon) {
                    <span class="h-3.5 w-3.5 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                  }
                  {{ action.label }}
                </a>
              } @else {
                <button
                  hlmBtn
                  type="button"
                  [variant]="action.variant ?? 'ghost'"
                  [size]="action.size ?? 'sm'"
                  class="gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                  (click)="_activateAction(action, $event)"
                >
                  @if (action.icon) {
                    <span class="h-3.5 w-3.5 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                  }
                  {{ action.label }}
                </button>
              }
            }
          </div>
        }
      </ng-template>

      <ng-template #statusIcon let-status let-size="size">
        <span class="sr-only">{{ status ?? 'default' }}</span>
        @switch (status) {
          @case ('done') {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>
          }
          @case ('current') {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" aria-hidden="true"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" /></svg>
          }
          @case ('error') {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
          }
          @case ('warning') {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 10 18H2L12 3Z" /><path d="M12 9v5" /><path d="M12 17h.01" /></svg>
          }
          @case ('success') {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="9" /></svg>
          }
          @default {
            <svg [class]="size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" aria-hidden="true"><circle cx="12" cy="12" r="8" /></svg>
          }
        }
      </ng-template>
    </section>
  `,
})
export class Timeline {
  readonly items = input<TimelineItem[]>([]);
  readonly orientation = input<TimelineOrientation>('vertical');
  readonly align = input<TimelineAlign>('left');
  readonly variant = input<TimelineVariant>('default');
  readonly density = input<TimelineDensity>('comfortable');
  readonly showConnector = input(true);
  readonly connectorStyle = input<TimelineConnectorStyle>('solid');
  readonly dateAlignment = input<TimelineDateAlignment>('inside');
  readonly groupBy = input<TimelineGroup | null>(null);
  readonly groupHeading = input<((groupKey: string) => string | number) | null>(null);
  readonly title = input('');
  readonly description = input<string | number>('');
  readonly headerActions = input<string | number>('');
  readonly footer = input<string | number>('');
  readonly isLoading = input(false);
  readonly skeletonCount = input(3);
  readonly emptyMessage = input('No timeline events yet.');
  readonly emptyIcon = input('');
  readonly containerized = input(false);
  readonly sectionType = input<TimelineSectionType>('neutral');
  readonly className = input('');
  readonly itemClassName = input('');
  readonly headerClassName = input('');
  readonly listClassName = input('');
  readonly onItemClick = input<((item: TimelineItem) => void) | null>(null);
  readonly sectionId = input('');
  readonly borderStyle = input('');
  readonly borderWidth = input('');
  readonly borderColor = input('');
  readonly borderRadius = input('');
  readonly padding = input('');
  readonly style = input<string | Record<string, string | number> | null>(null);

  readonly itemClick = output<TimelineItem>();
  protected readonly _san = inject(DomSanitizer);

  protected readonly _orientation = computed<TimelineOrientation>(() =>
    this.orientation() === 'horizontal' ? 'horizontal' : 'vertical',
  );

  protected readonly _skeletonItems = computed(() =>
    Array.from({ length: this._resolvedSkeletonCount() }, (_, index) => index),
  );

  protected readonly _groups = computed<TimelineGroupEntry[] | null>(() => {
    const groupBy = this.groupBy();
    if (!groupBy) return null;
    const map = new Map<string, TimelineItem[]>();
    for (const item of this.items()) {
      const key = this._computeGroupKey(item, groupBy);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return Array.from(map.entries()).map(([key, groupItems]) => ({ key, items: groupItems }));
  });

  protected _sectionClass(): string {
    return [
      'w-full bg-background text-foreground data-[section=branded]:bg-primary data-[section=branded]:text-primary-foreground data-[section=muted]:bg-muted data-[section=muted]:text-foreground data-[containerized=true]:container data-[containerized=true]:mx-auto data-[containerized=true]:px-4',
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _headerClass(): string {
    return [
      'mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between',
      this.headerClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _verticalListClass(): string {
    return ['relative', this.listClassName()].filter(Boolean).join(' ');
  }

  protected _horizontalListClass(): string {
    return ['relative flex items-start gap-2 overflow-x-auto pb-2', this.listClassName()].filter(Boolean).join(' ');
  }

  protected _verticalItemClass(item: TimelineItem): string {
    const align = this.align();
    const columns =
      align === 'alternating'
        ? 'md:grid-cols-[1fr_auto_1fr]'
        : align === 'right'
          ? 'grid-cols-[auto_1fr] md:grid-cols-[1fr_auto]'
          : this.dateAlignment() === 'leading'
            ? 'grid-cols-[auto_auto_1fr]'
            : 'grid-cols-[auto_1fr]';

    return [
      'relative grid gap-4',
      columns,
      this.density() === 'compact' ? 'pb-4' : 'pb-8',
      align === 'right' ? 'md:[&>div:last-child]:order-first md:[&>div:last-child]:text-right' : '',
      this.itemClassName(),
      item.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _horizontalItemClass(item: TimelineItem): string {
    return [
      'relative flex min-w-[10rem] flex-1 flex-col items-center gap-3',
      this.density() === 'compact' ? 'px-2' : 'px-4',
      this.itemClassName(),
      item.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _verticalCardClass(item: TimelineItem): string {
    const variant = this.variant();
    return [
      'min-w-0',
      variant === 'bordered' ? 'rounded-lg border border-border bg-card p-4 text-card-foreground' : '',
      variant === 'cards' ? 'rounded-[var(--radius-lg)] border border-border bg-card p-4 text-card-foreground shadow-[var(--shadow-2)]' : '',
      variant === 'minimal' ? 'py-0' : '',
      variant === 'compact' ? 'py-1' : '',
      item.contentClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _horizontalCardClass(item: TimelineItem): string {
    const variant = this.variant();
    return [
      'max-w-[16rem] text-center',
      variant === 'bordered' ? 'rounded-lg border border-border bg-card p-3 text-card-foreground' : '',
      variant === 'cards' ? 'rounded-[var(--radius-lg)] border border-border bg-card p-4 text-card-foreground shadow-[var(--shadow-2)]' : '',
      item.contentClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _dotClass(item: TimelineItem, orientation: 'vertical' | 'horizontal'): string {
    const size = orientation === 'horizontal' ? 'h-8 w-8 [&>svg]:h-4 [&>svg]:w-4' : 'h-7 w-7 [&>svg]:h-3.5 [&>svg]:w-3.5';
    return [
      'z-10 inline-flex items-center justify-center rounded-full border-2 ring-4',
      size,
      ACCENT_DOT[this._accent(item)],
      item.iconClassName ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _verticalLineClass(): string {
    return [
      'absolute left-1/2 top-7 bottom-0 -translate-x-1/2 border-l border-border',
      this.connectorStyle() === 'dashed' ? 'border-dashed' : '',
      this.connectorStyle() === 'dotted' ? 'border-dotted' : '',
      this.connectorStyle() === 'solid' ? 'border-solid' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _horizontalLineClass(): string {
    return [
      'absolute left-1/2 right-0 top-1/2 -ml-px w-full -translate-y-1/2 border-t border-border',
      this.connectorStyle() === 'dashed' ? 'border-dashed' : '',
      this.connectorStyle() === 'dotted' ? 'border-dotted' : '',
      this.connectorStyle() === 'solid' ? 'border-solid' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _safeHtml(value: unknown): SafeHtml | null {
    if (value === undefined || value === null || value === '') return null;
    return this._san.bypassSecurityTrustHtml(String(value));
  }

  protected _status(item: TimelineItem): TimelineStatus | null {
    return item.status ?? null;
  }

  protected _statusLabel(item: TimelineItem): string {
    return item.status ? `Status: ${item.status}` : item.icon ? 'Timeline marker' : 'Status: default';
  }

  protected _side(item: TimelineItem, index: number): 'left' | 'right' {
    if (item.side) return item.side;
    return this.align() === 'alternating' && index % 2 === 1 ? 'right' : 'left';
  }

  protected _hasHref(item: TimelineItem): boolean {
    return !!item.href;
  }

  protected _isClickable(item: TimelineItem): boolean {
    return !!(item.onClick || this.onItemClick());
  }

  protected _activateItem(item: TimelineItem): void {
    item.onClick?.();
    this.onItemClick()?.(item);
    this.itemClick.emit(item);
  }

  protected _activateAction(action: TimelineAction, event: MouseEvent): void {
    event.stopPropagation();
    action.onClick?.();
  }

  protected _dateDisplay(item: TimelineItem): string {
    return this._formatDate(item.date, item.dateFormat).display;
  }

  protected _dateIso(item: TimelineItem): string | null {
    return this._formatDate(item.date, item.dateFormat).iso ?? null;
  }

  protected _groupHeading(key: string): string | number {
    return this.groupHeading()?.(key) ?? key;
  }

  protected _styleAttr(): string | null {
    const style = this.style();
    const parts: string[] = [];
    if (typeof style === 'string' && style.trim()) parts.push(style.trim().replace(/;?$/, ';'));
    if (style && typeof style === 'object') {
      for (const [key, value] of Object.entries(style)) {
        if (value !== undefined && value !== null && value !== '') parts.push(`${this._kebab(key)}: ${value};`);
      }
    }
    if (this.borderStyle()) parts.push(`border-style: ${this.borderStyle()};`);
    if (this.borderWidth()) parts.push(`border-width: ${this.borderWidth()};`);
    if (this.borderColor()) parts.push(`border-color: ${this.borderColor()};`);
    if (this.borderRadius()) parts.push(`border-radius: ${this.borderRadius()};`);
    if (this.padding()) parts.push(`padding: ${this.padding()};`);
    return parts.length ? parts.join(' ') : null;
  }

  private _accent(item: TimelineItem): TimelineAccent {
    return item.accent ?? (item.status ? STATUS_TO_ACCENT[item.status] : 'default');
  }

  private _resolvedSkeletonCount(): number {
    const count = Math.floor(Number(this.skeletonCount()) || 3);
    return Math.max(1, count);
  }

  private _computeGroupKey(item: TimelineItem, groupBy: TimelineGroup): string {
    if (typeof groupBy === 'function') return groupBy(item);
    const date = this._toDate(item.date);
    if (!date) return 'Other';
    if (groupBy === 'year') return String(date.getFullYear());
    if (groupBy === 'month') return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long' });
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  private _formatDate(value: TimelineItem['date'], format?: string): { display: string; iso?: string } {
    if (!value) return { display: '' };
    const date = this._toDate(value);
    if (!date) return { display: typeof value === 'string' ? value : '' };
    const iso = date.toISOString();
    if (!format) {
      return {
        display: date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
        iso,
      };
    }
    return {
      display: typeof value === 'string' ? value : date.toLocaleDateString(),
      iso,
    };
  }

  private _toDate(value: TimelineItem['date']): Date | null {
    if (!value) return null;
    if (value instanceof Date) return value;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private _kebab(value: string): string {
    return value.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }
}
