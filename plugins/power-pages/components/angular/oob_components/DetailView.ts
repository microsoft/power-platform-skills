/**
 * DetailView — single-record detail page with hero/header, tabbed sections, metadata sidebar and related content.
 * Variants: plain, banner and glass hero treatments; flat or glass sidebar surface; optional image hero overlay.
 * Accessibility: article landmark, breadcrumb nav, heading hierarchy, spartan tabs, description-list metadata and real button/link actions.
 * Responsive: single-column on mobile, md+ two-column content/sidebar layout with optional md+ sticky sidebar.
 */
import { NgStyle, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import { HlmTabsImports } from '@spartan-ng/helm/tabs';
import type { OobAction, OobBadge } from '@/lib/oob';

export type DetailViewHeroStyle = 'plain' | 'banner' | 'glass';
export type DetailViewSidebarSurface = 'flat' | 'glass';
export type DetailViewImageOverlay = 'scrim' | 'gradient' | 'bottom';
export type DetailViewHeaderImageHeight = 'sm' | 'md' | 'lg';

type StyleValue = string | number | null | undefined;
type DetailViewBadgeVariant = NonNullable<OobBadge['variant']>;

export interface DetailViewHeader {
  title: string;
  subtitle?: string;
  breadcrumbs?: string[];
  badge?: OobBadge;
  badges?: OobBadge[];
  actions?: OobAction[];
}

export interface DetailViewTab {
  value: string;
  label: string;
  /** Raw inline SVG markup for a leading icon. */
  icon?: string;
  badge?: OobBadge | string | number;
  count?: string | number;
  /** Panel content. Rendered as HTML (sanitized), so rich markup is supported. */
  content: string;
  disabled?: boolean;
}

export interface DetailViewAvatar {
  src?: string;
  alt?: string;
  fallback?: string;
  /** Raw inline SVG markup for an avatar/icon placeholder. */
  icon?: string;
}

export interface DetailViewMetadataItem {
  label: string;
  value: string | number;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface DetailViewSidebar {
  avatar?: DetailViewAvatar;
  price?: string;
  metadata: DetailViewMetadataItem[];
  actions: OobAction[];
  sticky?: boolean;
  className?: string;
}

export interface DetailViewRelatedItems {
  title: string;
  /** Related-items body rendered as sanitized HTML. */
  items: string;
  showDivider?: boolean;
}

export interface DetailViewHeaderImage {
  src: string;
  alt: string;
  overlay?: DetailViewImageOverlay;
  height?: DetailViewHeaderImageHeight;
}

export interface DetailViewActionEvent {
  action: OobAction;
  area: 'header' | 'sidebar';
}

const DEFAULT_TABS: DetailViewTab[] = [
  {
    value: 'overview',
    label: 'Overview',
    content:
      '<p>A concise overview of the selected record, key attributes and recent activity.</p>',
  },
  {
    value: 'details',
    label: 'Details',
    content: '<p>Detailed information and supporting content for this record.</p>',
  },
];

const DEFAULT_SIDEBAR: DetailViewSidebar = {
  price: '$899',
  metadata: [
    { label: 'SKU', value: 'LMN-PRO-X-2026' },
    { label: 'In stock', value: '12 units' },
    { label: 'Warranty', value: '2 years' },
  ],
  actions: [{ label: 'Buy now', href: '#', variant: 'default' }],
  sticky: true,
};

let nextDetailViewId = 0;

@Component({
  selector: 'oob-detail-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgStyle, NgTemplateOutlet, HlmBadge, HlmButton, HlmSeparator, ...HlmTabsImports],
  template: `
    <article
      [attr.aria-labelledby]="_titleId"
      [attr.data-containerized]="containerized()"
      [ngStyle]="_style()"
      [class]="_rootClass()"
    >
      @if (header(); as h) {
        <header class="mb-6">
          @if (headerImage(); as image) {
            <section
              [attr.data-height]="image.height ?? 'auto'"
              class="relative flex overflow-hidden rounded-xl border border-border bg-card text-primary-foreground data-[height=lg]:min-h-[22rem] data-[height=md]:min-h-[16rem] data-[height=sm]:min-h-[12rem]"
            >
              <img [src]="image.src" [alt]="image.alt" class="absolute inset-0 h-full w-full object-cover" />
              <div [class]="_overlayClass(image.overlay)" aria-hidden="true"></div>
              <div class="relative z-10 flex w-full items-end p-6 md:p-8">
                <div class="w-full">
                  <ng-container [ngTemplateOutlet]="headerContent" [ngTemplateOutletContext]="{ $implicit: h }" />
                </div>
              </div>
            </section>
          } @else {
            <section
              [attr.data-hero]="heroStyle()"
              class="rounded-xl data-[hero=banner]:section-gradient data-[hero=banner]:p-6 data-[hero=banner]:text-primary-foreground data-[hero=banner]:shadow-sm data-[hero=glass]:surface-glass data-[hero=glass]:border data-[hero=glass]:border-border data-[hero=glass]:p-6"
            >
              <ng-container [ngTemplateOutlet]="headerContent" [ngTemplateOutletContext]="{ $implicit: h }" />
            </section>
          }
        </header>
      }

      <ng-template #headerContent let-h>
        @if (h.breadcrumbs?.length) {
          <nav aria-label="Breadcrumb" class="mb-3 text-sm">
            <ol class="flex flex-wrap items-center gap-2">
              @for (crumb of h.breadcrumbs ?? []; track $index) {
                <li class="flex items-center gap-2">
                  @if ($index > 0) {
                    <svg
                      aria-hidden="true"
                      class="h-4 w-4 shrink-0 opacity-70"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  }
                  <span
                    [attr.aria-current]="$last ? 'page' : null"
                    class="data-[current=true]:font-medium data-[current=false]:opacity-70"
                    [attr.data-current]="$last"
                  >
                    {{ crumb }}
                  </span>
                </li>
              }
            </ol>
          </nav>
        }

        <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div class="min-w-0 flex-1">
            <div class="mb-2 flex flex-wrap items-center gap-3">
              <h1 [id]="_titleId" class="text-3xl font-bold tracking-tight md:text-4xl">{{ h.title }}</h1>
              @if (h.badge; as badge) {
                <span hlmBadge [variant]="badge.variant ?? 'default'">{{ badge.label }}</span>
              }
              @for (badge of h.badges ?? []; track badge.label) {
                <span hlmBadge [variant]="badge.variant ?? 'default'">{{ badge.label }}</span>
              }
            </div>
            @if (h.subtitle) {
              <p class="text-lg opacity-90">{{ h.subtitle }}</p>
            }
          </div>

          @if (h.actions?.length) {
            <div class="flex shrink-0 flex-wrap items-center gap-2">
              @for (action of h.actions ?? []; track action.label) {
                @if (action.href) {
                  <a
                    hlmBtn
                    [variant]="action.variant ?? 'default'"
                    [attr.href]="action.href"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_emitAction(action, 'header')"
                  >
                    @if (action.icon) {
                      <span aria-hidden="true" class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                    }
                    {{ action.label }}
                  </a>
                } @else {
                  <button
                    hlmBtn
                    type="button"
                    [variant]="action.variant ?? 'default'"
                    class="focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_emitAction(action, 'header')"
                  >
                    @if (action.icon) {
                      <span aria-hidden="true" class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                    }
                    {{ action.label }}
                  </button>
                }
              }
            </div>
          }
        </div>
      </ng-template>

      <div class="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <section aria-label="Detail sections" [class]="_contentClass()">
          <div
            hlmTabs
            [tab]="_defaultTab()"
            orientation="horizontal"
            (tabActivated)="_tabActivated($event)"
            class="w-full flex-col"
          >
            <div
              hlmTabsList
              variant="line"
              class="h-auto min-h-10 w-full flex-wrap justify-start gap-1 rounded-none border-b border-border bg-transparent p-0"
            >
              @for (tab of tabs(); track tab.value) {
                <button
                  [hlmTabsTrigger]="tab.value"
                  [disabled]="tab.disabled ?? false"
                  class="min-h-9 gap-2 rounded-none border-b-2 border-transparent bg-transparent px-3 py-2 shadow-none focus-visible:ring-2 focus-visible:ring-ring data-active:border-primary data-active:bg-transparent"
                >
                  @if (tab.icon) {
                    <span aria-hidden="true" class="inline-flex h-4 w-4 items-center justify-center [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(tab.icon)"></span>
                  }
                  <span>{{ tab.label }}</span>
                  @if (_badgeLabel(tab); as badgeLabel) {
                    <span hlmBadge [variant]="_badgeVariant(tab)" [attr.aria-label]="'Tab badge: ' + badgeLabel" class="ml-1">
                      {{ badgeLabel }}
                    </span>
                  }
                </button>
              }
            </div>

            <div class="min-w-0">
              @for (tab of tabs(); track tab.value) {
                <section
                  [hlmTabsContent]="tab.value"
                  class="mt-3 rounded-xl border border-border bg-card p-6 text-card-foreground"
                  [attr.aria-label]="tab.label"
                >
                  <div class="text-sm leading-relaxed text-muted-foreground" [innerHTML]="_safeHtml(tab.content)"></div>
                </section>
              }
            </div>
          </div>
        </section>

        @if (sidebar(); as side) {
          <aside [attr.aria-labelledby]="_sidebarTitleId">
            <section
              [attr.data-surface]="sidebarSurface()"
              [attr.data-sticky]="side.sticky ?? false"
              [class]="_sidebarClass(side)"
            >
              <div class="space-y-5">
                @if (side.avatar || side.price) {
                  <div class="flex items-center gap-3">
                    @if (side.avatar; as avatar) {
                      <div class="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-muted-foreground">
                        @if (avatar.src) {
                          <img [src]="avatar.src" [alt]="avatar.alt ?? ''" class="h-full w-full object-cover" />
                        } @else if (avatar.icon) {
                          <span aria-hidden="true" class="h-5 w-5 [&_svg]:h-5 [&_svg]:w-5" [innerHTML]="_safeHtml(avatar.icon)"></span>
                        } @else {
                          <span class="text-sm font-semibold">{{ avatar.fallback ?? '•' }}</span>
                        }
                      </div>
                    }
                    @if (side.price) {
                      <h2 [id]="_sidebarTitleId" class="text-2xl font-bold tracking-tight">{{ side.price }}</h2>
                    } @else {
                      <h2 [id]="_sidebarTitleId" class="sr-only">Details</h2>
                    }
                  </div>
                } @else {
                  <h2 [id]="_sidebarTitleId" class="sr-only">Details</h2>
                }

                @if (side.metadata.length) {
                  <dl class="space-y-3">
                    @for (item of side.metadata; track item.label) {
                      <div class="flex items-start justify-between gap-4 text-sm">
                        <dt class="flex items-center gap-2 font-medium text-muted-foreground">
                          @if (item.icon) {
                            <span aria-hidden="true" class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(item.icon)"></span>
                          }
                          <span>{{ item.label }}</span>
                        </dt>
                        <dd class="ml-2 flex-1 text-right font-semibold text-foreground">{{ item.value }}</dd>
                      </div>
                    }
                  </dl>
                }

                @if (side.actions.length) {
                  <hlm-separator class="my-1" />
                  <div class="space-y-2">
                    @for (action of side.actions; track action.label) {
                      @if (action.href) {
                        <a
                          hlmBtn
                          [variant]="action.variant ?? 'default'"
                          [attr.href]="action.href"
                          class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                          (click)="_emitAction(action, 'sidebar')"
                        >
                          @if (action.icon) {
                            <span aria-hidden="true" class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                          }
                          {{ action.label }}
                        </a>
                      } @else {
                        <button
                          hlmBtn
                          type="button"
                          [variant]="action.variant ?? 'default'"
                          class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                          (click)="_emitAction(action, 'sidebar')"
                        >
                          @if (action.icon) {
                            <span aria-hidden="true" class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                          }
                          {{ action.label }}
                        </button>
                      }
                    }
                  </div>
                }
              </div>
            </section>
          </aside>
        }
      </div>

      @if (relatedItems(); as related) {
        <section class="mt-12" [attr.aria-labelledby]="_relatedTitleId">
          @if (related.showDivider !== false) {
            <hlm-separator class="mb-8" />
          }
          <h2 [id]="_relatedTitleId" class="mb-6 text-2xl font-bold md:text-3xl">{{ related.title }}</h2>
          <div class="text-sm text-muted-foreground" [innerHTML]="_safeHtml(related.items)"></div>
        </section>
      }
    </article>
  `,
})
export class DetailView {
  readonly header = input<DetailViewHeader>({
    breadcrumbs: ['Shop', 'Cameras', 'Lumen Pro X'],
    title: 'Lumen Pro X',
    subtitle: 'Compact 4K · 30-second continuous capture',
    badge: { label: 'In stock', variant: 'default' },
    actions: [
      { label: 'Save', href: '#', variant: 'outline' },
      { label: 'Add to cart', href: '#', variant: 'default' },
    ],
  });
  readonly tabs = input<DetailViewTab[]>(DEFAULT_TABS);
  readonly sidebar = input<DetailViewSidebar>(DEFAULT_SIDEBAR);
  readonly relatedItems = input<DetailViewRelatedItems | null>(null);
  readonly defaultTab = input<string | undefined>(undefined);

  readonly className = input('');
  readonly contentClassName = input('');
  readonly containerized = input(true);
  readonly heroStyle = input<DetailViewHeroStyle>('plain');
  readonly headerImage = input<DetailViewHeaderImage | null>(null);
  readonly sidebarSurface = input<DetailViewSidebarSurface>('flat');

  readonly borderStyle = input<string | undefined>(undefined);
  readonly borderWidth = input<string | number | undefined>(undefined);
  readonly borderColor = input<string | undefined>(undefined);
  readonly borderRadius = input<string | number | undefined>(undefined);
  readonly padding = input<string | number | undefined>(undefined);
  readonly style = input<Record<string, StyleValue> | null>(null);

  readonly tabChange = output<string>();
  readonly onTabChange = output<string>();
  readonly actionSelect = output<DetailViewActionEvent>();

  private readonly _instanceId = ++nextDetailViewId;
  protected readonly _titleId = `detail-view-title-${this._instanceId}`;
  protected readonly _sidebarTitleId = `detail-view-sidebar-${this._instanceId}`;
  protected readonly _relatedTitleId = `detail-view-related-${this._instanceId}`;

  private readonly _sanitizer = inject(DomSanitizer);

  protected readonly _defaultTab = computed(() => this.defaultTab() || this.tabs()[0]?.value || '');

  protected _rootClass(): string {
    return [
      'w-full text-foreground',
      this.containerized() ? 'container mx-auto px-4 py-8' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _contentClass(): string {
    return ['min-w-0', this.contentClassName()].filter(Boolean).join(' ');
  }

  protected _sidebarClass(sidebar: DetailViewSidebar): string {
    return [
      'rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm',
      'data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/60',
      'data-[sticky=true]:md:sticky data-[sticky=true]:md:top-6',
      sidebar.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _style(): Record<string, StyleValue> {
    const out: Record<string, StyleValue> = {};
    const hasBorder =
      this.borderStyle() !== undefined || this.borderWidth() !== undefined || this.borderColor() !== undefined;

    if (this.borderStyle() === 'none') {
      out['borderStyle'] = 'none';
    } else if (hasBorder) {
      out['borderStyle'] = this.borderStyle() ?? 'solid';
      if (this.borderWidth() !== undefined) out['borderWidth'] = this._cssLength(this.borderWidth());
      if (this.borderColor() !== undefined) out['borderColor'] = this._cssColor(this.borderColor());
    }

    if (this.borderRadius() !== undefined) out['borderRadius'] = this._cssLength(this.borderRadius());
    if (this.padding() !== undefined) out['padding'] = this._cssLength(this.padding());
    return { ...out, ...(this.style() ?? {}) };
  }

  protected _cssLength(value: string | number | undefined): string | undefined {
    return typeof value === 'number' ? `${value}px` : value;
  }

  protected _cssColor(value: string | undefined): string | undefined {
    switch (value) {
      case 'border':
        return 'hsl(var(--border))';
      case 'input':
        return 'hsl(var(--input))';
      default:
        return value;
    }
  }

  protected _overlayClass(overlay: DetailViewImageOverlay | undefined): string {
    switch (overlay) {
      case 'gradient':
        return 'absolute inset-0 bg-gradient-to-r from-foreground/70 via-foreground/40 to-foreground/10';
      case 'bottom':
        return 'absolute inset-0 bg-gradient-to-t from-foreground/70 via-foreground/40 to-foreground/10';
      case 'scrim':
      default:
        return 'absolute inset-0 bg-foreground/60';
    }
  }

  protected _badgeLabel(tab: DetailViewTab): string {
    if (typeof tab.badge === 'object' && tab.badge !== null) return tab.badge.label;
    const value = tab.badge ?? tab.count;
    return value === undefined || value === null ? '' : String(value);
  }

  protected _badgeVariant(tab: DetailViewTab): DetailViewBadgeVariant {
    return typeof tab.badge === 'object' && tab.badge !== null ? (tab.badge.variant ?? 'secondary') : 'secondary';
  }

  protected _safeHtml(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _tabActivated(value: unknown): void {
    const tab = String(value ?? '');
    if (!tab) return;
    this.tabChange.emit(tab);
    this.onTabChange.emit(tab);
  }

  protected _emitAction(action: OobAction, area: 'header' | 'sidebar'): void {
    this.actionSelect.emit({ action, area });
  }
}
