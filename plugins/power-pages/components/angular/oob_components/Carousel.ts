/**
 * Carousel — responsive horizontal/vertical card scroller with optional header,
 * navigation arrows, dots, edge fades, autoplay, and rich HTML card content.
 * Variants: layout presets single, duo, triple, quad, gallery, features; gap
 * none, sm, md, lg; navigation center, bottom, custom; horizontal or vertical.
 * Accessibility: region carousel semantics, slide position labels, keyboard
 * arrows/Home/End, disabled end buttons, aria-current dots, and ring-ring focus.
 * Responsive: preset breakpoints mirror the React composite with basis classes
 * across mobile, md, lg, and xl items-per-view.
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  SecurityContext,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmCarousel, HlmCarouselImports } from '@spartan-ng/helm/carousel';
import type { OobAction } from '@/lib/oob';

export interface CarouselBreakpoints {
  mobile?: number;
  tablet?: number;
  desktop?: number;
  large?: number;
}

export type CarouselPreset = 'single' | 'duo' | 'triple' | 'quad' | 'gallery' | 'features';

export const CarouselPresets: Record<CarouselPreset, CarouselBreakpoints> = {
  single: { mobile: 1, tablet: 1, desktop: 1, large: 1 },
  duo: { mobile: 1, tablet: 2, desktop: 2, large: 2 },
  triple: { mobile: 1, tablet: 2, desktop: 3, large: 3 },
  quad: { mobile: 1, tablet: 2, desktop: 3, large: 4 },
  gallery: { mobile: 2, tablet: 3, desktop: 4, large: 5 },
  features: { mobile: 1, tablet: 2, desktop: 4, large: 4 },
};
export type CarouselGap = 'none' | 'sm' | 'md' | 'lg';
export type CarouselOrientation = 'horizontal' | 'vertical';
export type CarouselNavigationPosition = 'center' | 'bottom' | 'custom';

export interface CarouselItem {
  id?: string;
  key?: string;
  /** Rich card HTML rendered through Angular's sanitized [innerHTML] binding. */
  content: string;
  className?: string;
  ariaLabel?: string;
  onClick?: (index: number) => void;
}

export type CarouselItemInput = string | CarouselItem;

interface NormalizedCarouselItem extends CarouselItem {
  id: string;
}

const DEFAULT_ITEMS: CarouselItem[] = [
  {
    id: 'strategy',
    content:
      '<div class="flex h-48 flex-col justify-end rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm"><div class="text-xs text-muted-foreground">Plan</div><div class="text-lg font-semibold">Strategy workshop</div></div>',
    ariaLabel: 'Strategy workshop',
  },
  {
    id: 'launch',
    content:
      '<div class="flex h-48 flex-col justify-end rounded-lg border border-border bg-primary p-4 text-primary-foreground shadow-sm"><div class="text-xs opacity-80">Build</div><div class="text-lg font-semibold">Launch sprint</div></div>',
    ariaLabel: 'Launch sprint',
  },
  {
    id: 'insights',
    content:
      '<div class="flex h-48 flex-col justify-end rounded-lg border border-border bg-muted p-4 text-foreground shadow-sm"><div class="text-xs text-muted-foreground">Measure</div><div class="text-lg font-semibold">Insights review</div></div>',
    ariaLabel: 'Insights review',
  },
];

const BASIS_CLASSES: Record<number, string> = {
  1: '!basis-full',
  2: '!basis-1/2',
  3: '!basis-1/3',
  4: '!basis-1/4',
  5: '!basis-1/5',
  6: '!basis-1/6',
  7: '!basis-1/7',
  8: '!basis-1/8',
  9: '!basis-1/9',
  10: '!basis-1/10',
  11: '!basis-1/11',
  12: '!basis-1/12',
};

const MD_BASIS_CLASSES: Record<number, string> = {
  1: 'md:!basis-full',
  2: 'md:!basis-1/2',
  3: 'md:!basis-1/3',
  4: 'md:!basis-1/4',
  5: 'md:!basis-1/5',
  6: 'md:!basis-1/6',
  7: 'md:!basis-1/7',
  8: 'md:!basis-1/8',
  9: 'md:!basis-1/9',
  10: 'md:!basis-1/10',
  11: 'md:!basis-1/11',
  12: 'md:!basis-1/12',
};

const LG_BASIS_CLASSES: Record<number, string> = {
  1: 'lg:!basis-full',
  2: 'lg:!basis-1/2',
  3: 'lg:!basis-1/3',
  4: 'lg:!basis-1/4',
  5: 'lg:!basis-1/5',
  6: 'lg:!basis-1/6',
  7: 'lg:!basis-1/7',
  8: 'lg:!basis-1/8',
  9: 'lg:!basis-1/9',
  10: 'lg:!basis-1/10',
  11: 'lg:!basis-1/11',
  12: 'lg:!basis-1/12',
};

const XL_BASIS_CLASSES: Record<number, string> = {
  1: 'xl:!basis-full',
  2: 'xl:!basis-1/2',
  3: 'xl:!basis-1/3',
  4: 'xl:!basis-1/4',
  5: 'xl:!basis-1/5',
  6: 'xl:!basis-1/6',
  7: 'xl:!basis-1/7',
  8: 'xl:!basis-1/8',
  9: 'xl:!basis-1/9',
  10: 'xl:!basis-1/10',
  11: 'xl:!basis-1/11',
  12: 'xl:!basis-1/12',
};

const GAP_CLASSES: Record<CarouselGap, string> = {
  none: '!px-0',
  sm: '!px-1',
  md: '!px-2',
  lg: '!px-3',
};

const ACTION_CLASSES: Record<NonNullable<OobAction['variant']>, string> = {
  default: 'bg-primary text-primary-foreground hover:bg-primary/90',
  outline: 'border border-border bg-background text-foreground hover:bg-muted',
  secondary: 'bg-secondary text-foreground hover:bg-secondary/80',
  ghost: 'text-foreground hover:bg-muted',
  destructive: 'border border-border bg-background text-destructive hover:bg-muted',
  link: 'text-primary underline-offset-4 hover:underline',
};

function clampedCount(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  return Math.max(1, Math.min(12, Math.floor(Number(value) || 1)));
}

function basisClass(map: Record<number, string>, value: number | undefined): string {
  const count = clampedCount(value);
  return count ? (map[count] ?? '') : '';
}

export function getResponsiveClasses(breakpoints: CarouselBreakpoints): string {
  return [
    basisClass(BASIS_CLASSES, breakpoints.mobile),
    basisClass(MD_BASIS_CLASSES, breakpoints.tablet),
    basisClass(LG_BASIS_CLASSES, breakpoints.desktop),
    basisClass(XL_BASIS_CLASSES, breakpoints.large),
  ]
    .filter(Boolean)
    .join(' ');
}

@Component({
  selector: 'oob-carousel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [...HlmCarouselImports],
  template: `
    <section [class]="'w-full ' + containerClassName()" [attr.style]="_styleAttr()">
      @if (showHeader() && (title() || description() || _headerActionList().length || _headerActionHtml())) {
        <header [class]="'mb-6 md:mb-8 ' + headerClassName()">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0 flex-1">
              @if (title()) {
                <h2 class="text-2xl font-bold tracking-tight md:text-3xl lg:text-4xl">{{ title() }}</h2>
              }
              @if (description()) {
                <p class="mt-2 max-w-3xl text-muted-foreground">{{ description() }}</p>
              }
            </div>

            @if (_headerActionList().length || _headerActionHtml()) {
              <div class="flex shrink-0 items-center gap-2">
                @for (action of _headerActionList(); track action.label) {
                  @if (action.href) {
                    <a
                      [attr.href]="action.href"
                      [class]="_actionClass(action.variant)"
                    >
                      @if (action.icon) {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      {{ action.label }}
                    </a>
                  } @else {
                    <button type="button" [class]="_actionClass(action.variant)">
                      @if (action.icon) {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      {{ action.label }}
                    </button>
                  }
                }
                @if (_headerActionHtml()) {
                  <span [innerHTML]="_safeHtml(_headerActionHtml())"></span>
                }
              </div>
            }
          </div>
        </header>
      }

      @if (_normalizedItems().length === 0) {
        <div class="rounded-lg border border-border bg-card px-4 py-12 text-center text-muted-foreground">
          No items to display
        </div>
      } @else {
        <hlm-carousel
          #carousel
          [orientation]="orientation()"
          [options]="_carouselOptions()"
          [attr.aria-label]="_carouselLabel()"
          [attr.data-orientation]="orientation()"
          [class]="_carouselClass()"
          (mouseenter)="_paused.set(true)"
          (mouseleave)="_paused.set(false)"
          (focusin)="_paused.set(true)"
          (focusout)="_paused.set(false)"
          (keydown)="_onCarouselKeydown($event, carousel)"
        >
          <div hlmCarouselContent [class]="_contentClass()">
            @for (item of _normalizedItems(); track item.id; let i = $index) {
              <div
                hlmCarouselItem
                [attr.aria-label]="_slideLabel(i, item)"
                [class]="_itemClass(item)"
              >
                <div
                  role="button"
                  tabindex="0"
                  class="block h-full w-full rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring data-[focused=true]:ring-2 data-[focused=true]:ring-ring"
                  [attr.aria-label]="item.ariaLabel || _slideLabel(i, item)"
                  [attr.data-focused]="_focusedIndex() === i"
                  data-carousel-card
                  (click)="_handleCardClick(i, item)"
                  (focus)="_focusedIndex.set(i)"
                  (blur)="_focusedIndex.set(-1)"
                  (keydown)="_onCardKeydown($event, i, item)"
                >
                  <span class="block h-full" [innerHTML]="_safeHtml(item.content)"></span>
                </div>
              </div>
            }
          </div>

          @if (edgeFade() && orientation() === 'horizontal') {
            <div
              class="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-background to-background/0 md:w-16"
              aria-hidden="true"
            ></div>
            <div
              class="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-background to-background/0 md:w-16"
              aria-hidden="true"
            ></div>
          }

          @if (_shouldShowNavigation() && !customNavigation() && navigationPosition() === 'center') {
            <button
              type="button"
              aria-label="Previous slide"
              [disabled]="!carousel.canScrollPrev()"
              [attr.data-orientation]="orientation()"
              [class]="'absolute z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[orientation=horizontal]:left-2 data-[orientation=horizontal]:top-1/2 data-[orientation=horizontal]:-translate-y-1/2 data-[orientation=vertical]:left-1/2 data-[orientation=vertical]:top-2 data-[orientation=vertical]:-translate-x-1/2 ' + navigationClassName()"
              (click)="carousel.scrollPrev()"
            >
              <svg
                aria-hidden="true"
                class="h-4 w-4 data-[orientation=vertical]:rotate-90"
                [attr.data-orientation]="orientation()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>

            <button
              type="button"
              aria-label="Next slide"
              [disabled]="!carousel.canScrollNext()"
              [attr.data-orientation]="orientation()"
              [class]="'absolute z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[orientation=horizontal]:right-2 data-[orientation=horizontal]:top-1/2 data-[orientation=horizontal]:-translate-y-1/2 data-[orientation=vertical]:bottom-2 data-[orientation=vertical]:left-1/2 data-[orientation=vertical]:-translate-x-1/2 ' + navigationClassName()"
              (click)="carousel.scrollNext()"
            >
              <svg
                aria-hidden="true"
                class="h-4 w-4 data-[orientation=vertical]:rotate-90"
                [attr.data-orientation]="orientation()"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          }

          @if (customNavigation()) {
            <div [innerHTML]="_safeHtml(customNavigation())"></div>
          }
        </hlm-carousel>

        @if (_shouldShowNavigation() && !customNavigation() && navigationPosition() === 'bottom') {
          <nav [class]="'mt-6 flex justify-center gap-2 ' + navigationClassName()" aria-label="Carousel navigation">
            <button
              type="button"
              aria-label="Previous slide"
              [disabled]="!carousel.canScrollPrev()"
              class="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              (click)="carousel.scrollPrev()"
            >
              <svg aria-hidden="true" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Next slide"
              [disabled]="!carousel.canScrollNext()"
              class="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              (click)="carousel.scrollNext()"
            >
              <svg aria-hidden="true" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </nav>
        }

        @if (showDots() && _slideIndexes().length > 1) {
          <nav class="mt-4 flex justify-center gap-2" aria-label="Carousel slides">
            @for (slide of _slideIndexes(); track slide) {
              <button
                type="button"
                class="h-2.5 w-2.5 rounded-full bg-muted transition-colors aria-[current=true]:bg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                [attr.aria-label]="'Go to slide ' + (slide + 1)"
                [attr.aria-current]="carousel.currentSlide() === slide ? 'true' : null"
                (click)="_goToSlide(slide, carousel)"
              ></button>
            }
          </nav>
        }
      }
    </section>
  `,
})
export class Carousel {
  readonly cards = input<CarouselItemInput[] | null>(null);
  readonly items = input<CarouselItemInput[]>(DEFAULT_ITEMS);
  readonly itemKeys = input<string[]>([]);
  readonly preset = input<CarouselPreset>('triple');
  readonly customLayout = input<CarouselBreakpoints | null>(null);
  readonly title = input('');
  readonly description = input('');
  readonly headerActions = input<OobAction[] | string>([]);
  readonly showHeader = input(true);
  readonly showNavigation = input(true);
  readonly navigationPosition = input<CarouselNavigationPosition>('center');
  readonly showDots = input(false);
  readonly gap = input<CarouselGap>('md');
  readonly className = input('');
  readonly containerClassName = input('');
  readonly headerClassName = input('');
  readonly navigationClassName = input('');
  readonly orientation = input<CarouselOrientation>('horizontal');
  readonly loop = input(false);
  readonly autoplay = input(false);
  readonly autoplayDelay = input(3000);
  readonly customNavigation = input('');
  readonly edgeFade = input(false);
  readonly style = input<string | Record<string, string | number | null | undefined> | null>(null);
  readonly onCardClick = input<((cardIndex: number) => void) | null>(null);
  readonly onSlideChange = input<((slideIndex: number) => void) | null>(null);

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _carousel = viewChild(HlmCarousel);

  protected readonly _paused = signal(false);
  protected readonly _focusedIndex = signal(-1);

  protected readonly _layout = computed(() => {
    if (this.orientation() === 'vertical') return CarouselPresets.single;
    return this.customLayout() ?? CarouselPresets[this.preset()] ?? CarouselPresets.triple;
  });
  protected readonly _responsiveClasses = computed(() => getResponsiveClasses(this._layout()));
  protected readonly _normalizedItems = computed<NormalizedCarouselItem[]>(() => {
    const keys = this.itemKeys();
    const source = this.cards() ?? this.items();
    return source
      .filter((item): item is CarouselItemInput => item !== null && item !== undefined)
      .map((item, index) => {
        if (typeof item === 'string') {
          return {
            id: keys[index] ?? `slide-${index}`,
            content: item,
          };
        }

        return {
          ...item,
          id: item.id ?? item.key ?? keys[index] ?? `slide-${index}`,
          content: item.content ?? '',
        };
      });
  });
  protected readonly _slideIndexes = computed(() => this._normalizedItems().map((_, index) => index));
  protected readonly _carouselOptions = computed(() => ({
    loop: this.orientation() === 'horizontal' && this.loop(),
  }));
  protected readonly _headerActionList = computed(() => {
    const value = this.headerActions();
    return Array.isArray(value) ? value : [];
  });
  protected readonly _headerActionHtml = computed(() => {
    const value = this.headerActions();
    return typeof value === 'string' ? value : '';
  });

  constructor() {
    effect((onCleanup) => {
      if (!this.autoplay() || this._normalizedItems().length < 2) return;

      const delay = Math.max(500, Number(this.autoplayDelay()) || 3000);
      const timer = setInterval(() => {
        if (this._paused()) return;
        const carousel = this._carousel();
        if (!carousel) return;
        if (carousel.canScrollNext()) {
          carousel.scrollNext();
        } else if (this.loop() && carousel.canScrollPrev()) {
          carousel.scrollPrev();
        }
      }, delay);

      onCleanup(() => clearInterval(timer));
    });

    effect(() => {
      const carousel = this._carousel();
      const callback = this.onSlideChange();
      if (carousel && callback) callback(carousel.currentSlide());
    });
  }

  protected _carouselLabel(): string {
    return this.title() || 'Carousel';
  }

  protected _carouselClass(): string {
    return [
      'relative',
      this.orientation() === 'vertical' ? 'h-96 [&>div]:h-full' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _contentClass(): string {
    return [this.orientation() === 'vertical' ? 'h-full' : ''].filter(Boolean).join(' ');
  }

  protected _itemClass(item: CarouselItem): string {
    return [
      this.orientation() === 'vertical' ? 'basis-full' : this._responsiveClasses(),
      GAP_CLASSES[this.gap()] ?? GAP_CLASSES.md,
      'min-w-0 shrink-0',
      item.className ?? '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _slideLabel(index: number, item: CarouselItem): string {
    return item.ariaLabel || `Slide ${index + 1} of ${this._normalizedItems().length}`;
  }

  protected _shouldShowNavigation(): boolean {
    return this.showNavigation() && (this._normalizedItems().length > 1 || this.loop());
  }

  protected _safeHtml(value: string | null | undefined) {
    return this._sanitizer.bypassSecurityTrustHtml(value ?? '');
  }

  protected _actionClass(variant: OobAction['variant'] = 'default'): string {
    return [
      'inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      ACTION_CLASSES[variant ?? 'default'] ?? ACTION_CLASSES.default,
    ].join(' ');
  }

  protected _handleCardClick(index: number, item: CarouselItem): void {
    item.onClick?.(index);
    this.onCardClick()?.(index);
  }

  protected _onCardKeydown(event: KeyboardEvent, index: number, item: CarouselItem): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this._handleCardClick(index, item);
  }

  protected _onCarouselKeydown(event: KeyboardEvent, carousel: HlmCarousel): void {
    if (this.orientation() === 'vertical' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.key === 'ArrowUp' ? carousel.scrollPrev() : carousel.scrollNext();
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      this._goToSlide(0, carousel);
    } else if (event.key === 'End') {
      event.preventDefault();
      this._goToSlide(this._normalizedItems().length - 1, carousel);
    }
  }

  protected _goToSlide(index: number, carousel: HlmCarousel = this._carousel() as HlmCarousel): void {
    if (!carousel) return;
    const current = carousel.currentSlide();
    const distance = index - current;
    const steps = Math.abs(distance);
    for (let step = 0; step < steps; step += 1) {
      distance > 0 ? carousel.scrollNext() : carousel.scrollPrev();
    }
  }

  protected _styleAttr(): string | null {
    const style = this.style();
    if (typeof style === 'string') return style || null;
    if (!style) return null;

    const entries = Object.entries(style)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([name, value]) => `${this._cssName(name)}: ${String(value)}`);

    return entries.length ? entries.join('; ') : null;
  }

  private _cssName(name: string): string {
    return name.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
  }
}

export const CommonCarouselConfigs = {
  productShowcase: {
    preset: 'triple' as const,
    gap: 'sm' as const,
    navigationPosition: 'bottom' as const,
    showHeader: true,
  },
  heroBanner: {
    preset: 'single' as const,
    gap: 'none' as const,
    navigationPosition: 'center' as const,
    autoplay: true,
    loop: true,
    showHeader: false,
  },
  testimonials: {
    preset: 'single' as const,
    gap: 'md' as const,
    navigationPosition: 'bottom' as const,
    showHeader: true,
  },
  features: {
    preset: 'features' as const,
    gap: 'sm' as const,
    navigationPosition: 'center' as const,
    showHeader: true,
  },
  gallery: {
    preset: 'gallery' as const,
    gap: 'sm' as const,
    navigationPosition: 'center' as const,
    showHeader: false,
  },
};
