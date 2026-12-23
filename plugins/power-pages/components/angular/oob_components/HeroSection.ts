/**
 * HeroSection — responsive landing hero / CTA band with announcement, eyebrow badge, title, subtitle, description, CTAs, trust signals, stats and optional image or video media. Variants: centered, split, minimal, fullbleed. Sizes: sm, md, lg, xl.
 * Accessibility: semantic section with h1 content, decorative layers hidden from assistive tech, meaningful media alt text / video labels, keyboard-operable links/buttons, visible focus rings, trusted rich-content bindings and token-based contrast.
 * Responsive: centered/minimal stack content, split becomes two columns from md, fullbleed keeps readable copy over a scrim/gradient/bottom overlay, CTA uses the shared section treatment, and stats/logos adapt across breakpoints.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import type { OobAction, OobBadge, OobSectionType, OobTrend } from '@/lib/oob';

export type HeroVariant = 'centered' | 'split' | 'minimal' | 'fullbleed';
export type HeroAlignment = 'left' | 'center';
export type HeroSize = 'sm' | 'md' | 'lg' | 'xl';
export type HeroBackgroundPattern = 'none' | 'dots' | 'grid' | 'gradient' | 'radial' | 'mesh' | 'glow';
export type HeroImageOverlay = 'scrim' | 'gradient' | 'bottom';

export type HeroAction = OobAction & {
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon';
  iconPosition?: 'left' | 'right';
  ariaLabel?: string;
  external?: boolean;
  onClick?: () => void;
};

export interface HeroAnnouncement {
  label: string;
  href?: string;
  external?: boolean;
  ariaLabel?: string;
  onClick?: () => void;
  badge?: OobBadge;
  icon?: string;
}

export interface HeroImage {
  src: string;
  alt?: string;
  position?: 'right' | 'left' | 'below' | 'background';
  overlay?: HeroImageOverlay;
  width?: number | string;
  height?: number | string;
}

export interface HeroVideo {
  src: string;
  poster?: string;
  type?: string;
  title?: string;
  ariaLabel?: string;
  controls?: boolean;
  autoplay?: boolean;
  muted?: boolean;
  loop?: boolean;
  playsInline?: boolean;
}

export interface HeroStat {
  label: string;
  value: string | number;
  description?: string;
  trend?: OobTrend;
}

export interface HeroTrustLogo {
  src: string;
  alt: string;
  href?: string;
}

@Component({
  selector: 'oob-hero-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmButton, HlmBadge],
  template: `
    <section
      [attr.data-variant]="_variant()"
      [attr.data-alignment]="alignment()"
      [attr.data-size]="size()"
      [attr.data-section]="_sectionType()"
      [attr.data-containerized]="containerized()"
      [attr.data-full-height]="fullHeight()"
      [attr.data-has-background-image]="_backgroundImage() ? true : null"
      [attr.data-overlay-bottom]="_backgroundOverlayBottom() ? true : null"
      class="relative w-full overflow-hidden bg-background text-foreground data-[section=branded]:bg-primary data-[section=branded]:text-primary-foreground data-[section=cta]:bg-secondary data-[section=cta]:text-secondary-foreground data-[section=muted]:bg-muted data-[section=muted]:text-foreground data-[has-background-image=true]:flex data-[has-background-image=true]:min-h-[70vh] data-[has-background-image=true]:items-center data-[full-height=true]:flex data-[full-height=true]:min-h-screen data-[full-height=true]:items-center data-[overlay-bottom=true]:items-end"
    >
      @if (_backgroundImage(); as image) {
        <img
          [src]="image.src"
          alt=""
          aria-hidden="true"
          class="absolute inset-0 h-full w-full object-cover"
        />
        <div [class]="_imageOverlayClass(image.overlay)" aria-hidden="true"></div>
      }

      @if (backgroundPattern() !== 'none' && !_backgroundImage()) {
        <div [class]="'pointer-events-none absolute inset-0 opacity-70 ' + _patternClass()" aria-hidden="true"></div>
      }

      <div [class]="_outerClass()">
        <div [class]="_layoutClass()">
          <div [class]="_copyClass()">
            @if (announcement(); as item) {
              <div [class]="'flex ' + (alignment() === 'center' ? 'justify-center' : '')">
                @if (item.href) {
                  <a
                    [attr.href]="item.href"
                    [attr.target]="item.external ? '_blank' : null"
                    [attr.rel]="item.external ? 'noopener noreferrer' : null"
                    [attr.aria-label]="item.ariaLabel ?? item.label"
                    class="group inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1 text-sm transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    @if (item.icon) {
                      <span class="pointer-events-none h-3.5 w-3.5 [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeIcon(item.icon)"></span>
                    }
                    @if (item.badge; as badge) {
                      <span hlmBadge [variant]="badge.variant ?? 'default'" class="h-5 px-1.5 text-[10px]">{{ badge.label }}</span>
                    }
                    <span class="opacity-90">{{ item.label }}</span>
                    <span class="opacity-70 transition group-hover:translate-x-0.5" aria-hidden="true">→</span>
                  </a>
                } @else if (item.onClick) {
                  <button
                    type="button"
                    [attr.aria-label]="item.ariaLabel ?? item.label"
                    class="group inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1 text-sm transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="item.onClick()"
                  >
                    @if (item.icon) {
                      <span class="pointer-events-none h-3.5 w-3.5 [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeIcon(item.icon)"></span>
                    }
                    @if (item.badge; as badge) {
                      <span hlmBadge [variant]="badge.variant ?? 'default'" class="h-5 px-1.5 text-[10px]">{{ badge.label }}</span>
                    }
                    <span class="opacity-90">{{ item.label }}</span>
                    <span class="opacity-70 transition group-hover:translate-x-0.5" aria-hidden="true">→</span>
                  </button>
                } @else {
                  <span class="inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1 text-sm">
                    @if (item.icon) {
                      <span class="pointer-events-none h-3.5 w-3.5 [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeIcon(item.icon)"></span>
                    }
                    @if (item.badge; as badge) {
                      <span hlmBadge [variant]="badge.variant ?? 'default'" class="h-5 px-1.5 text-[10px]">{{ badge.label }}</span>
                    }
                    <span class="opacity-90">{{ item.label }}</span>
                  </span>
                }
              </div>
            }

            @if (eyebrow() || eyebrowBadge()) {
              <div [class]="'flex flex-wrap items-center gap-2 ' + (alignment() === 'center' ? 'justify-center' : '')">
                @if (eyebrowBadge(); as badge) {
                  <span hlmBadge [variant]="badge.variant ?? 'secondary'">{{ badge.label }}</span>
                }
                @if (eyebrow()) {
                  <span hlmBadge variant="secondary" class="uppercase tracking-wider">{{ eyebrow() }}</span>
                }
              </div>
            }

            <h1 [class]="_titleClass()">{{ title() }}</h1>

            @if (subtitle()) {
              <p [class]="_subtitleClass()">{{ subtitle() }}</p>
            }

            @if (description()) {
              <p [class]="_descriptionClass()">{{ description() }}</p>
            }

            @if (_actions().length) {
              <div [class]="'flex flex-wrap gap-3 pt-2 ' + (alignment() === 'center' ? 'justify-center' : '')">
                @for (action of _actions(); track action.label; let i = $index) {
                  @if (action.href) {
                    <a
                      hlmBtn
                      [variant]="_actionVariant(action, i)"
                      [size]="action.size ?? 'lg'"
                      [attr.href]="action.href"
                      [attr.target]="action.external ? '_blank' : null"
                      [attr.rel]="action.external ? 'noopener noreferrer' : null"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="pointer-events-none h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeIcon(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="pointer-events-none h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeIcon(action.icon)"></span>
                      }
                    </a>
                  } @else {
                    <button
                      hlmBtn
                      type="button"
                      [variant]="_actionVariant(action, i)"
                      [size]="action.size ?? 'lg'"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="action.onClick && action.onClick()"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="pointer-events-none h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeIcon(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="pointer-events-none h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeIcon(action.icon)"></span>
                      }
                    </button>
                  }
                }
              </div>
            }

            @if (trustLine()) {
              <p [class]="'pt-2 text-sm opacity-70 ' + (alignment() === 'center' ? 'text-center' : '')">{{ trustLine() }}</p>
            }

            @if (trustLogos().length) {
              <div [class]="'flex flex-wrap items-center gap-x-6 gap-y-3 pt-2 opacity-70 ' + (alignment() === 'center' ? 'justify-center' : '')">
                @for (logo of trustLogos(); track logo.src) {
                  @if (logo.href) {
                    <a [attr.href]="logo.href" class="inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <img [src]="logo.src" [alt]="logo.alt" class="h-6 w-auto grayscale transition hover:grayscale-0 md:h-8" />
                    </a>
                  } @else {
                    <span class="inline-flex">
                      <img [src]="logo.src" [alt]="logo.alt" class="h-6 w-auto grayscale transition hover:grayscale-0 md:h-8" />
                    </span>
                  }
                }
              </div>
            }

            @if (secondaryContent()) {
              <div class="pt-2 text-sm leading-relaxed opacity-80" [innerHTML]="_safeHtml(secondaryContent())"></div>
            }
          </div>

          @if (_hasSideMedia()) {
            <div [class]="_visualClass()">
              @if (_sideVideo(); as video) {
                <video
                  [attr.poster]="video.poster ?? null"
                  [attr.controls]="video.controls === false ? null : ''"
                  [attr.autoplay]="video.autoplay ? '' : null"
                  [attr.muted]="video.muted ? '' : null"
                  [attr.loop]="video.loop ? '' : null"
                  [attr.playsinline]="video.playsInline === false ? null : ''"
                  [attr.aria-label]="video.ariaLabel ?? video.title ?? 'Hero video'"
                  class="h-auto max-w-full rounded-xl border border-border object-cover shadow-lg"
                >
                  <source [src]="video.src" [attr.type]="video.type ?? null" />
                </video>
              } @else if (_sideImage(); as image) {
                <div class="relative inline-flex max-w-full overflow-hidden rounded-xl border border-border shadow-lg">
                  <img
                    [src]="image.src"
                    [alt]="image.alt ?? ''"
                    [attr.width]="image.width ?? null"
                    [attr.height]="image.height ?? null"
                    class="h-auto max-w-full object-cover"
                  />
                  @if (image.overlay) {
                    <div [class]="_imageOverlayClass(image.overlay)" aria-hidden="true"></div>
                  }
                </div>
              }
            </div>
          }
        </div>

        @if (stats().length) {
          <dl [class]="_statsClass()">
            @for (stat of stats(); track stat.label) {
              <div class="rounded-xl border border-border bg-card/70 p-4 text-card-foreground shadow-sm">
                <dt class="text-sm font-medium text-muted-foreground">{{ stat.label }}</dt>
                <dd class="mt-2 text-3xl font-bold tracking-tight md:text-4xl">{{ stat.value }}</dd>
                @if (stat.description) {
                  <p class="mt-1 text-xs text-muted-foreground">{{ stat.description }}</p>
                }
                @if (stat.trend; as trend) {
                  <p
                    [attr.data-direction]="trend.direction"
                    class="mt-2 text-xs font-medium text-muted-foreground data-[direction=down]:text-destructive data-[direction=up]:text-foreground"
                  >
                    {{ trend.value }} {{ trend.label ?? '' }}
                  </p>
                }
              </div>
            }
          </dl>
        }
      </div>
    </section>
  `,
})
export class HeroSection {
  readonly eyebrow = input('New');
  readonly eyebrowBadge = input<OobBadge | null>(null);
  readonly title = input('Ship your portal in days, not months');
  readonly subtitle = input('');
  readonly description = input(
    'A modern starting point for your Power Pages site — accessible components, sensible defaults, and a theme you control.',
  );
  readonly actions = input<HeroAction[]>([]);
  readonly primaryCta = input<OobAction | null>({ label: 'Get started', href: '#' });
  readonly secondaryCta = input<OobAction | null>({ label: 'Learn more', variant: 'outline', href: '#' });
  readonly announcement = input<HeroAnnouncement | null>(null);
  readonly secondaryContent = input<string | null>(null);
  readonly trustLine = input<string | null>(null);
  readonly trustLogos = input<HeroTrustLogo[]>([]);
  readonly image = input<HeroImage | null>(null);
  readonly video = input<HeroVideo | null>(null);
  readonly imageUrl = input('');
  readonly stats = input<HeroStat[]>([]);
  readonly variant = input<HeroVariant>('centered');
  readonly layout = input<'centered' | 'split' | 'background'>('centered');
  readonly alignment = input<HeroAlignment>('center');
  readonly size = input<HeroSize>('md');
  readonly sectionType = input<OobSectionType>('hero');
  readonly surface = input<'neutral' | 'branded' | 'muted'>('neutral');
  readonly backgroundPattern = input<HeroBackgroundPattern>('none');
  readonly containerized = input(true);
  readonly fullHeight = input(false);

  private readonly _san = inject(DomSanitizer);

  protected readonly _variant = computed<HeroVariant>(() => {
    const layout = this.layout();
    if (layout !== 'centered') return layout === 'background' ? 'fullbleed' : layout;
    return this.variant();
  });

  protected readonly _sectionType = computed<OobSectionType>(() => {
    if (this.sectionType() === 'hero' && this.surface() !== 'neutral') return this.surface();
    return this.sectionType();
  });

  protected readonly _image = computed<HeroImage | null>(() => {
    const image = this.image();
    if (image) return image;
    const src = this.imageUrl();
    return src ? { src, alt: '' } : null;
  });

  protected readonly _backgroundImage = computed<HeroImage | null>(() => {
    const image = this._image();
    if (!image) return null;
    return this._variant() === 'fullbleed' || image.position === 'background' ? image : null;
  });

  protected readonly _backgroundOverlayBottom = computed(() => this._backgroundImage()?.overlay === 'bottom');

  protected readonly _sideImage = computed<HeroImage | null>(() => {
    const image = this._image();
    if (!image || this._backgroundImage() || this._variant() === 'minimal') return null;
    return image;
  });

  protected readonly _sideVideo = computed<HeroVideo | null>(() => {
    const video = this.video();
    if (!video || this._backgroundImage() || this._variant() === 'minimal') return null;
    return video;
  });

  protected readonly _hasSideMedia = computed(() => !!this._sideVideo() || !!this._sideImage());

  protected readonly _actions = computed<HeroAction[]>(() => {
    const actions = this.actions();
    if (actions.length) return actions;
    return [this.primaryCta(), this.secondaryCta()].filter((action): action is HeroAction => !!action);
  });

  protected readonly _patternClass = computed(() => {
    switch (this.backgroundPattern()) {
      case 'dots':
        return 'bg-dots';
      case 'grid':
        return 'bg-grid';
      case 'gradient':
        return 'section-gradient';
      case 'radial':
        return 'bg-radial';
      case 'mesh':
        return 'bg-mesh';
      case 'glow':
        return 'bg-glow';
      case 'none':
      default:
        return '';
    }
  });

  protected readonly _outerClass = computed(() => {
    const width = this.containerized() ? 'mx-auto max-w-6xl px-4 sm:px-6 lg:px-8' : 'px-4 sm:px-6 lg:px-8';
    return `relative w-full ${width} ${this._paddingClass()}`;
  });

  protected readonly _layoutClass = computed(() => {
    if (this._variant() === 'split' && !this._backgroundImage()) {
      return 'grid gap-10 md:grid-cols-2 md:items-center';
    }
    return `flex flex-col gap-8 ${this.alignment() === 'center' ? 'items-center' : 'items-start'}`;
  });

  protected readonly _copyClass = computed(() => {
    const width = this._variant() === 'split' && !this._backgroundImage() ? 'max-w-xl' : 'max-w-3xl';
    const align = this.alignment() === 'center' ? 'mx-auto text-center' : 'text-left';
    return `space-y-5 ${width} ${align} ${this._backgroundImage() ? 'text-foreground' : ''}`;
  });

  protected readonly _visualClass = computed(() => {
    const imageOnLeft = this._sideImage()?.position === 'left';
    return `flex justify-center ${this._variant() === 'split' ? (imageOnLeft ? 'md:order-first md:justify-start' : 'md:justify-end') : ''}`;
  });

  protected readonly _titleClass = computed(() => `font-bold tracking-tight ${this._titleSizeClass()}`);
  protected readonly _subtitleClass = computed(() => `font-medium opacity-90 ${this._subtitleSizeClass()}`);
  protected readonly _descriptionClass = computed(() => `leading-relaxed opacity-80 ${this._descriptionSizeClass()}`);

  protected readonly _statsClass = computed(() => {
    const columns = this.stats().length <= 3 ? 'grid-cols-2 md:grid-cols-3' : 'grid-cols-2 md:grid-cols-4';
    return `mt-12 grid gap-4 ${columns} ${this.alignment() === 'center' ? 'text-center' : ''}`;
  });

  protected _safeIcon(value: string | undefined) {
    return value ? this._san.bypassSecurityTrustHtml(value) : null;
  }

  protected _safeHtml(value: string | null | undefined) {
    return value ? this._san.bypassSecurityTrustHtml(value) : null;
  }

  protected _imageOverlayClass(overlay: HeroImageOverlay | undefined): string {
    switch (overlay ?? (this.alignment() === 'center' ? 'scrim' : 'gradient')) {
      case 'gradient':
        return 'absolute inset-0 bg-gradient-to-r from-background/95 via-background/70 to-background/10';
      case 'bottom':
        return 'absolute inset-0 bg-gradient-to-t from-background/90 via-background/55 to-background/10';
      case 'scrim':
      default:
        return 'absolute inset-0 bg-background/80';
    }
  }

  protected _actionVariant(action: HeroAction, index: number): NonNullable<HeroAction['variant']> {
    const variant = action.variant ?? (index === 0 ? 'default' : 'outline');
    if ((this._backgroundImage() || this._sectionType() === 'branded' || this._sectionType() === 'cta') && variant === 'default') return 'secondary';
    return variant;
  }

  private _paddingClass(): string {
    if (this._variant() === 'minimal') return 'py-8 md:py-12';
    switch (this.size()) {
      case 'sm':
        return 'py-10 md:py-14';
      case 'lg':
        return 'py-20 md:py-28';
      case 'xl':
        return 'py-24 md:py-32 lg:py-40';
      case 'md':
      default:
        return 'py-14 md:py-20';
    }
  }

  private _titleSizeClass(): string {
    switch (this.size()) {
      case 'sm':
        return 'text-3xl md:text-4xl';
      case 'lg':
        return 'text-4xl md:text-5xl lg:text-6xl';
      case 'xl':
        return 'text-5xl md:text-6xl lg:text-7xl';
      case 'md':
      default:
        return 'text-4xl md:text-5xl';
    }
  }

  private _subtitleSizeClass(): string {
    switch (this.size()) {
      case 'sm':
        return 'text-base md:text-lg';
      case 'xl':
        return 'text-xl md:text-2xl';
      case 'md':
      case 'lg':
      default:
        return 'text-lg md:text-xl';
    }
  }

  private _descriptionSizeClass(): string {
    switch (this.size()) {
      case 'sm':
        return 'text-sm md:text-base';
      case 'md':
      case 'lg':
      case 'xl':
      default:
        return 'text-base md:text-lg';
    }
  }
}
