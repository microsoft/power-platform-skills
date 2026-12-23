/**
 * FeatureCard — flexible content card with icon, media, badges, status, progress,
 * metadata, actions, menu actions, loading, and expandable content states.
 * Variants: default, elevated, bordered, flat, glass, gradient.
 * Accessibility: article semantics, aria-busy skeletons, labelled menu and expand
 * toggles, hover/focus auto-expansion, real links/buttons, progressbar primitive,
 * and screen-reader status text.
 * Responsive: media stacks by default and shifts left/right image layouts at sm+.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmProgress, HlmProgressIndicator } from '@spartan-ng/helm/progress';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import type { OobAction, OobBadge } from '@/lib/oob';

export type FeatureCardVariant = 'default' | 'elevated' | 'bordered' | 'flat' | 'glass' | 'gradient';
export type FeatureCardSurface = 'neutral' | 'branded';
export type FeatureCardImagePosition = 'header' | 'top' | 'content' | 'left' | 'right';

export interface FeatureCardImage {
  src: string;
  alt: string;
  position?: FeatureCardImagePosition;
}

export type FeatureCardBadge = OobBadge;
export type FeatureCardAction = OobAction;

export interface FeatureCardStatus {
  label: string;
  variant?: 'default' | 'success' | 'warning' | 'error';
  showDot?: boolean;
}

export interface FeatureCardMetadata {
  label: string;
  value: string | number;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface FeatureCardMenuAction {
  label: string;
  href?: string;
  variant?: 'default' | 'destructive';
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

let nextFeatureCardId = 0;

@Component({
  selector: 'oob-feature-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmCard, HlmButton, HlmBadge, HlmProgress, HlmProgressIndicator, HlmSkeleton],
  template: `
    <article
      hlmCard
      [attr.data-variant]="variant()"
      [attr.data-surface]="surface()"
      [attr.data-image-position]="_image()?.position"
      [attr.aria-busy]="_isLoading()"
      [attr.aria-controls]="_isAutoExpandable() ? _contentId : null"
      [attr.aria-expanded]="_isAutoExpandable() ? _isContentExpanded() : null"
      [attr.tabindex]="_isAutoExpandable() ? 0 : null"
      class="relative h-full [--card-spacing:--spacing(0)] border border-border p-0 transition-all data-[image-position=left]:sm:flex-row data-[image-position=right]:sm:flex-row data-[variant=bordered]:border-2 data-[variant=elevated]:shadow-lg data-[variant=elevated]:hover:shadow-xl data-[variant=flat]:border-transparent data-[variant=flat]:bg-muted/40 data-[variant=flat]:shadow-none data-[variant=glass]:surface-glass data-[variant=glass]:bg-background/60 data-[variant=gradient]:section-gradient data-[variant=gradient]:border-transparent data-[surface=branded]:bg-primary data-[surface=branded]:text-primary-foreground data-[surface=neutral]:bg-card"
      (mouseenter)="_setAutoExpanded(true)"
      (mouseleave)="_setAutoExpanded(false)"
      (focusin)="_setAutoExpanded(true)"
      (focusout)="_handleAutoFocusOut($event)"
    >
      @if (_isLoading()) {
        <section class="flex flex-1 flex-col gap-4 p-5 md:p-6" aria-hidden="true">
          <div class="flex items-center gap-3">
            <div hlmSkeleton class="h-11 w-11 rounded-xl"></div>
            <div class="flex flex-1 flex-col gap-2">
              <div hlmSkeleton class="h-5 w-2/3"></div>
              <div hlmSkeleton class="h-4 w-1/3"></div>
            </div>
          </div>
          <div hlmSkeleton class="h-36 w-full rounded-xl"></div>
          <div class="space-y-2">
            <div hlmSkeleton class="h-4 w-full"></div>
            <div hlmSkeleton class="h-4 w-5/6"></div>
            <div hlmSkeleton class="h-4 w-2/3"></div>
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <div hlmSkeleton class="h-8 w-24 rounded-lg"></div>
            <div hlmSkeleton class="h-8 w-20 rounded-lg"></div>
          </div>
        </section>
      } @else {
        @if (_image(); as img) {
          @if (img.position === 'left' || img.position === 'right') {
            <img
              [src]="img.src"
              [alt]="img.alt"
              [attr.data-image-position]="img.position"
              class="h-48 w-full object-cover data-[image-position=right]:sm:order-last sm:h-auto sm:w-44 md:w-56"
            />
          } @else if (img.position === 'top') {
            <img [src]="img.src" [alt]="img.alt" class="h-48 w-full object-cover" />
          }
        }

        <section class="flex min-w-0 flex-1 flex-col gap-4 p-5 md:p-6">
          <header class="flex items-start justify-between gap-4">
            <div class="flex min-w-0 flex-1 items-start gap-3">
              @if (_headerImage(); as headerImage) {
                <img [src]="headerImage.src" [alt]="headerImage.alt" class="h-12 w-12 rounded-xl object-cover" />
              } @else if (icon()) {
                <div
                  class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary data-[surface=branded]:bg-primary-foreground/15 data-[surface=branded]:text-primary-foreground [&>svg]:h-5 [&>svg]:w-5"
                  [attr.data-surface]="surface()"
                  [innerHTML]="_safeIcon()"
                ></div>
              }

              <div class="min-w-0 flex-1 space-y-2">
                <div class="flex flex-wrap items-center gap-2">
                  <h3
                    class="text-lg font-semibold leading-tight tracking-tight data-[variant=gradient]:text-gradient md:text-xl"
                    [attr.data-variant]="variant()"
                  >
                    {{ title() }}
                  </h3>

                  @if (status(); as s) {
                    <span
                      class="inline-flex items-center gap-1.5 text-xs text-muted-foreground data-[surface=branded]:text-primary-foreground/80"
                      [attr.data-surface]="surface()"
                    >
                      @if (s.showDot ?? true) {
                        <span
                          aria-hidden="true"
                          [attr.data-variant]="s.variant ?? 'default'"
                          class="h-2 w-2 rounded-full bg-muted-foreground data-[variant=error]:bg-current data-[variant=error]:text-destructive data-[variant=success]:bg-primary data-[variant=warning]:bg-secondary"
                        ></span>
                        <span class="sr-only">Status:</span>
                      }
                      <span>{{ s.label }}</span>
                    </span>
                  }
                </div>

                @if (badges().length) {
                  <div class="flex flex-wrap gap-2">
                    @for (badge of badges(); track badge.label) {
                      <span hlmBadge [variant]="badge.variant ?? 'default'">{{ badge.label }}</span>
                    }
                  </div>
                }
              </div>
            </div>

            @if (menuActions().length) {
              <div class="relative shrink-0">
                <button
                  hlmBtn
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More actions"
                  [attr.aria-controls]="_menuId"
                  [attr.aria-expanded]="_menuOpen()"
                  class="focus-visible:ring-2 focus-visible:ring-ring"
                  (click)="_toggleMenu($event)"
                >
                  <span aria-hidden="true" class="text-lg leading-none">⋮</span>
                </button>

                @if (_menuOpen()) {
                  <div
                    [id]="_menuId"
                    role="menu"
                    class="absolute right-0 z-10 mt-2 min-w-40 overflow-hidden rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg"
                  >
                    @for (action of menuActions(); track action.label) {
                      @if (action.href) {
                        <a
                          role="menuitem"
                          [attr.href]="action.href"
                          class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[variant=destructive]:text-destructive"
                          [attr.data-variant]="action.variant ?? 'default'"
                        >
                          @if (action.icon) {
                            <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                          }
                          {{ action.label }}
                        </a>
                      } @else {
                        <button
                          type="button"
                          role="menuitem"
                          class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[variant=destructive]:text-destructive"
                          [attr.data-variant]="action.variant ?? 'default'"
                          (click)="_closeMenu($event)"
                        >
                          @if (action.icon) {
                            <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                          }
                          {{ action.label }}
                        </button>
                      }
                    }
                  </div>
                }
              </div>
            }
          </header>

          <div class="flex flex-1 flex-col gap-4">
            <div
              [id]="_contentId"
              class="relative flex flex-col gap-4 overflow-hidden transition-all"
              [style.max-height]="_isContentCollapsed() ? _collapsedHeightCss() : null"
              [attr.aria-live]="_isAutoExpandable() ? 'polite' : null"
              [attr.data-surface]="surface()"
            >
              @if (_contentImage(); as contentImage) {
                <img [src]="contentImage.src" [alt]="contentImage.alt" class="h-40 w-full rounded-xl object-cover" />
              }

              <div
                class="text-sm leading-relaxed text-muted-foreground data-[surface=branded]:text-primary-foreground/80"
                [attr.data-surface]="surface()"
              >
                {{ description() }}
              </div>

              @if (_progressValue() !== null) {
                <div class="space-y-1">
                  <hlm-progress class="h-2" [value]="_progressValue() ?? 0">
                    <div hlmProgressIndicator></div>
                  </hlm-progress>
                  <p
                    class="text-xs text-muted-foreground data-[surface=branded]:text-primary-foreground/80"
                    [attr.data-surface]="surface()"
                  >
                    {{ _progressValue() ?? 0 }}% complete
                  </p>
                </div>
              }

              @if (_isContentCollapsed()) {
                <div
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-b from-transparent to-card data-[surface=branded]:to-primary"
                  [attr.data-surface]="surface()"
                ></div>
              }
            </div>

            @if (_isExpandable()) {
              <button
                hlmBtn
                type="button"
                variant="ghost"
                size="sm"
                class="w-fit focus-visible:ring-2 focus-visible:ring-ring"
                [attr.aria-controls]="_contentId"
                [attr.aria-expanded]="_expanded()"
                (click)="_toggleExpanded($event)"
              >
                {{ _expanded() ? 'Show less' : 'Show more' }}
              </button>
            }
          </div>

          @if (metadata().length || actions().length) {
            <footer class="mt-auto flex flex-col gap-4 pt-2">
              @if (metadata().length) {
                <dl class="grid gap-2 text-sm">
                  @for (item of metadata(); track item.label) {
                    <div
                      class="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 px-3 py-2 data-[surface=branded]:border-primary-foreground/20 data-[surface=branded]:bg-primary-foreground/10"
                      [attr.data-surface]="surface()"
                    >
                      <dt class="flex items-center gap-2 font-medium">
                        @if (item.icon) {
                          <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(item.icon)"></span>
                        }
                        {{ item.label }}
                      </dt>
                      <dd
                        class="text-right text-muted-foreground data-[surface=branded]:text-primary-foreground/80"
                        [attr.data-surface]="surface()"
                      >
                        {{ item.value }}
                      </dd>
                    </div>
                  }
                </dl>
              }

              @if (actions().length) {
                <div
                  class="flex w-full flex-wrap items-center gap-2"
                  [class.justify-end]="actionsAlignment() === 'right'"
                  [class.justify-start]="actionsAlignment() === 'left'"
                  [class.justify-between]="actionsAlignment() === 'between'"
                >
                  @for (action of actions(); track action.label) {
                    @if (action.href) {
                      <a
                        hlmBtn
                        size="sm"
                        [variant]="action.variant ?? 'default'"
                        [attr.href]="action.href"
                        class="focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        @if (action.icon) {
                          <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                        }
                        {{ action.label }}
                      </a>
                    } @else {
                      <button
                        hlmBtn
                        type="button"
                        size="sm"
                        [variant]="action.variant ?? 'default'"
                        class="focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        @if (action.icon) {
                          <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeSvg(action.icon)"></span>
                        }
                        {{ action.label }}
                      </button>
                    }
                  }
                </div>
              }
            </footer>
          }
        </section>
      }
    </article>
  `,
})
export class FeatureCard {
  readonly title = input('Real-time alerts');
  readonly description = input(
    'Get notified the moment something needs attention so your team can act fast and keep customers happy.',
  );
  /** Raw SVG markup string for the icon slot (kept framework-agnostic). */
  readonly icon = input<string>(
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  );
  readonly image = input<FeatureCardImage | string | null>(null);
  readonly badges = input<FeatureCardBadge[]>([]);
  readonly status = input<FeatureCardStatus | null>(null);
  readonly progress = input<number | null>(null);
  readonly metadata = input<FeatureCardMetadata[]>([]);
  readonly actions = input<FeatureCardAction[]>([{ label: 'Configure', href: '#' }]);
  readonly actionsAlignment = input<'left' | 'right' | 'between'>('right');
  readonly menuActions = input<FeatureCardMenuAction[]>([]);
  readonly variant = input<FeatureCardVariant>('default');
  readonly surface = input<FeatureCardSurface>('neutral');
  readonly isLoading = input(false);
  readonly isExpandable = input(false);
  readonly autoExpandable = input(false);
  readonly collapsedHeight = input<number | string>('100px');
  /** Back-compat aliases used by earlier Angular playground snippets. */
  readonly loading = input<boolean | undefined>(undefined);
  readonly expandable = input<boolean | undefined>(undefined);

  private readonly _instanceId = ++nextFeatureCardId;
  protected readonly _menuId = `feature-card-menu-${this._instanceId}`;
  protected readonly _contentId = `feature-card-content-${this._instanceId}`;

  private readonly _sanitizer = inject(DomSanitizer);
  protected readonly _expanded = signal(false);
  protected readonly _autoExpanded = signal(false);
  protected readonly _menuOpen = signal(false);
  protected readonly _isLoading = computed(() => this.loading() ?? this.isLoading());
  protected readonly _isAutoExpandable = computed(() => this.autoExpandable() && !this._isLoading());
  protected readonly _isExpandable = computed(
    () => (this.expandable() ?? this.isExpandable()) && !this._isAutoExpandable() && !this._isLoading(),
  );
  protected readonly _isContentExpanded = computed(() => this._expanded() || (this._isAutoExpandable() && this._autoExpanded()));
  protected readonly _isContentCollapsed = computed(() => (this._isExpandable() || this._isAutoExpandable()) && !this._isContentExpanded());
  protected readonly _collapsedHeightCss = computed(() => {
    const value = this.collapsedHeight();
    if (typeof value === 'number') return Number.isFinite(value) ? `${value}px` : '100px';
    const trimmed = value.trim();
    if (!trimmed) return '100px';
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) && /^-?\d+(\.\d+)?$/.test(trimmed) ? `${numeric}px` : trimmed;
  });
  protected readonly _image = computed<FeatureCardImage | null>(() => {
    const value = this.image();
    if (!value) return null;
    if (typeof value === 'string') return { src: value, alt: '', position: 'top' };
    if (!value.src) return null;
    return { position: 'top', ...value, alt: value.alt ?? '' };
  });
  protected readonly _headerImage = computed(() => {
    const image = this._image();
    return image?.position === 'header' ? image : null;
  });
  protected readonly _contentImage = computed(() => {
    const image = this._image();
    return image?.position === 'content' ? image : null;
  });
  protected readonly _progressValue = computed(() => {
    const value = this.progress();
    if (value === null || value === undefined) return null;
    const numeric = Number(value);
    if (Number.isNaN(numeric)) return null;
    return Math.min(100, Math.max(0, numeric));
  });
  protected readonly _safeIcon = computed(() => this._safeSvg(this.icon()));

  protected _safeSvg(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _toggleExpanded(event: MouseEvent): void {
    event.stopPropagation();
    this._expanded.update((value) => !value);
  }

  protected _setAutoExpanded(value: boolean): void {
    if (this._isAutoExpandable()) this._autoExpanded.set(value);
  }

  protected _handleAutoFocusOut(event: FocusEvent): void {
    const nextTarget = event.relatedTarget;
    const currentTarget = event.currentTarget;
    if (nextTarget instanceof Node && currentTarget instanceof HTMLElement && currentTarget.contains(nextTarget)) return;
    this._setAutoExpanded(false);
  }

  protected _toggleMenu(event: MouseEvent): void {
    event.stopPropagation();
    this._menuOpen.update((value) => !value);
  }

  protected _closeMenu(event: MouseEvent): void {
    event.stopPropagation();
    this._menuOpen.set(false);
  }
}
