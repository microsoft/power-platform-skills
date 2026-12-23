/**
 * Banner — alert / announcement bar with variants, actions, optional imagery,
 * dismiss behavior, and cookie-consent preferences.
 * Variants: info, success, warning, error, promo, announcement, consent.
 * Accessibility: live-region roles by tone, aria-labelled consent dialog,
 * keyboard-operable links/buttons, persistent dismiss/consent state, and
 * contrast-safe overlays for background imagery.
 * Responsive: inline/page bars stack on mobile and become horizontal at md;
 * side imagery remains compact and reorders predictably across breakpoints.
 */
import { NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSeparator } from '@spartan-ng/helm/separator';

export type BannerVariant = 'info' | 'success' | 'warning' | 'error' | 'promo' | 'announcement' | 'consent';
export type BannerPlacement = 'inline' | 'page-top' | 'sticky-top' | 'sticky-bottom';
export type BannerImageOverlay = 'scrim' | 'gradient' | 'bottom';

export interface BannerAction {
  label: string;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'link' | 'destructive';
  size?: 'default' | 'sm' | 'lg';
  /** Raw inline SVG markup for an optional leading/trailing icon. */
  icon?: string;
  iconPosition?: 'left' | 'right';
}

export interface ConsentCategory {
  id: string;
  label: string;
  description?: string;
  required?: boolean;
  defaultEnabled?: boolean;
}

export interface ConsentConfig {
  categories?: ConsentCategory[];
  storageKey?: string;
  acceptAllLabel?: string;
  rejectAllLabel?: string;
  customizeLabel?: string;
  saveLabel?: string;
  policyHref?: string;
  policyLabel?: string;
  layout?: 'bar' | 'dialog';
  position?: 'bottom' | 'top' | 'bottom-left' | 'bottom-right';
  initialPreferences?: Record<string, boolean>;
  onConsentChange?: (prefs: Record<string, boolean>) => void;
  dialogTitle?: string;
  dialogDescription?: string;
}

export interface BannerImage {
  src: string;
  alt: string;
  position?: 'background' | 'left' | 'right';
  overlay?: BannerImageOverlay;
  className?: string;
}

type VariantStyle = {
  container: string;
  icon: string;
  defaultIcon: string;
};

type StyleValue = string | number | null | undefined;

const INFO_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>';
const CHECK_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.8 10A10 10 0 1 1 17 3.3"/><path d="m9 11 3 3L22 4"/></svg>';
const WARNING_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
const ERROR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>';
const SPARKLES_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>';
const MEGAPHONE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3Z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>';
const COOKIE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5"/><path d="M8.5 8.5v.01"/><path d="M16 15.5v.01"/><path d="M12 12v.01"/><path d="M11 17v.01"/><path d="M7 14v.01"/></svg>';
const X_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const ARROW_RIGHT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
const EXTERNAL_LINK_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

const VARIANT_STYLES: Record<Exclude<BannerVariant, 'consent'>, VariantStyle> = {
  info: {
    container: 'bg-primary/10 text-foreground border border-primary/20',
    icon: 'text-primary',
    defaultIcon: INFO_ICON,
  },
  success: {
    container:
      'bg-emerald-50 text-emerald-950 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-50 dark:border-emerald-900',
    icon: 'text-emerald-600 dark:text-emerald-400',
    defaultIcon: CHECK_ICON,
  },
  warning: {
    container:
      'bg-amber-50 text-amber-950 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-50 dark:border-amber-900',
    icon: 'text-amber-600 dark:text-amber-400',
    defaultIcon: WARNING_ICON,
  },
  error: {
    container: 'bg-destructive/10 text-foreground border border-destructive/30',
    icon: 'text-destructive',
    defaultIcon: ERROR_ICON,
  },
  promo: {
    container: 'bg-gradient-to-r from-primary/15 via-primary/10 to-secondary/15 text-foreground border border-primary/20',
    icon: 'text-primary',
    defaultIcon: SPARKLES_ICON,
  },
  announcement: {
    container: 'bg-gradient-to-r from-accent/10 via-transparent to-primary/10 text-foreground border-b border-border',
    icon: 'text-foreground/70',
    defaultIcon: MEGAPHONE_ICON,
  },
};

const CONSENT_STYLE: VariantStyle = {
  container: 'bg-card text-card-foreground border border-border shadow-lg',
  icon: 'text-foreground/80',
  defaultIcon: COOKIE_ICON,
};

const DEFAULT_CONSENT_CATEGORIES: ConsentCategory[] = [
  {
    id: 'essential',
    label: 'Essential',
    description: 'Required for the site to function. These cannot be turned off.',
    required: true,
    defaultEnabled: true,
  },
  {
    id: 'analytics',
    label: 'Analytics',
    description: 'Help us understand how visitors interact with the site so we can improve it.',
    defaultEnabled: false,
  },
  {
    id: 'marketing',
    label: 'Marketing',
    description: 'Used to deliver relevant content and measure ad performance.',
    defaultEnabled: false,
  },
];

const DEFAULT_CONSENT_STORAGE_KEY = 'oob-consent';

let nextBannerId = 0;

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter((value): value is string => typeof value === 'string' && value.length > 0).join(' ');
}

function readStorage(key: string): Record<string, boolean> | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage failures so private-mode browsers can still proceed.
  }
}

function placementClass(placement: BannerPlacement): string {
  switch (placement) {
    case 'sticky-top':
      return 'sticky top-0 z-50';
    case 'sticky-bottom':
      return 'fixed inset-x-0 bottom-0 z-50';
    case 'page-top':
      return 'relative w-full';
    case 'inline':
    default:
      return 'relative';
  }
}

function consentPositionClass(position: NonNullable<ConsentConfig['position']>): string {
  switch (position) {
    case 'top':
      return 'fixed inset-x-0 top-0 z-50 m-3 md:m-4';
    case 'bottom-left':
      return 'fixed bottom-0 left-0 z-50 m-3 max-w-md md:m-4';
    case 'bottom-right':
      return 'fixed bottom-0 right-0 z-50 m-3 max-w-md md:m-4';
    case 'bottom':
    default:
      return 'fixed inset-x-0 bottom-0 z-50 m-3 md:m-4';
  }
}

function overlayClass(overlay: BannerImageOverlay | undefined, fallback: BannerImageOverlay = 'scrim'): string {
  switch (overlay ?? fallback) {
    case 'gradient':
      return 'overlay-gradient-l';
    case 'bottom':
      return 'overlay-gradient-b';
    case 'scrim':
    default:
      return 'overlay-scrim';
  }
}

@Component({
  selector: 'oob-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgStyle, HlmButton, HlmSeparator],
  template: `
    @if (_isVisible()) {
      <div
        [attr.role]="_computedRole()"
        [attr.aria-label]="_computedAriaLabel()"
        [attr.aria-live]="_computedRole() === 'alert' ? 'assertive' : 'polite'"
        [ngStyle]="_style()"
        [class]="_rootClass()"
      >
        @if (_hasBackgroundImage() && image(); as bgImage) {
          <img [src]="bgImage.src" [alt]="bgImage.alt" [class]="_backgroundImageClass(bgImage)" />
          <div [class]="'absolute inset-0 ' + _backgroundOverlayClass()" aria-hidden="true"></div>
        }

        <div [class]="_outerClass()">
          <div
            class="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:gap-4"
            [class.md:items-start]="_isConsent()"
            [class.md:gap-6]="_isConsent()"
          >
            <div [class]="_bodyClass()">
              @if (_safeResolvedIcon(); as iconMarkup) {
                <span
                  [class]="'mt-0.5 h-5 w-5 flex-shrink-0 sm:mt-0 [&>svg]:h-5 [&>svg]:w-5 ' + _variantStyle().icon"
                  aria-hidden="true"
                  [innerHTML]="iconMarkup"
                ></span>
              }

              <div class="min-w-0 flex-1 space-y-0.5">
                @if (title()) {
                  <p class="text-sm font-semibold leading-tight">{{ title() }}</p>
                }
                @if (description()) {
                  <div class="text-sm leading-relaxed opacity-90">{{ description() }}</div>
                }
              </div>
            </div>

            @if (_isConsent() && _consentBarLayout()) {
              <div [class]="_actionsClass()">
                <button hlmBtn type="button" size="sm" (click)="_handleAcceptAll()">
                  {{ consent()?.acceptAllLabel || 'Accept all' }}
                </button>
                <button hlmBtn type="button" size="sm" variant="outline" (click)="_handleRejectAll()">
                  {{ consent()?.rejectAllLabel || 'Reject all' }}
                </button>
                <button hlmBtn type="button" size="sm" variant="ghost" (click)="_customizeOpen.set(true)">
                  {{ consent()?.customizeLabel || 'Customize' }}
                </button>
                @if (consent()?.policyHref) {
                  <a
                    [href]="consent()?.policyHref"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="ml-1 text-xs underline underline-offset-4 opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {{ consent()?.policyLabel || 'Privacy policy' }}
                  </a>
                }
              </div>
            } @else if (!_isConsent() && _hasStandardActions()) {
              <div [class]="_actionsClass()">
                @for (action of actions(); track action.label; let i = $index) {
                  @if (action.href) {
                    <a
                      hlmBtn
                      [variant]="action.variant || 'default'"
                      [size]="action.size || 'sm'"
                      [href]="action.href"
                      [attr.target]="action.external ? '_blank' : null"
                      [attr.rel]="action.external ? 'noopener noreferrer' : null"
                      class="gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      @if (action.external) {
                        <span class="ml-1 h-3 w-3 opacity-70 [&>svg]:h-3 [&>svg]:w-3" aria-hidden="true" [innerHTML]="_safeHtml(_externalLinkIcon)"></span>
                      }
                    </a>
                  } @else {
                    <button
                      hlmBtn
                      type="button"
                      [variant]="action.variant || 'default'"
                      [size]="action.size || 'sm'"
                      class="gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleAction(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                    </button>
                  }
                }

                @if (link(); as inlineLink) {
                  @if (inlineLink.href) {
                    <a
                      [href]="inlineLink.href"
                      [attr.target]="inlineLink.external ? '_blank' : null"
                      [attr.rel]="inlineLink.external ? 'noopener noreferrer' : null"
                      class="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleAction(inlineLink)"
                    >
                      {{ inlineLink.label }}
                      <span class="h-3.5 w-3.5 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(inlineLink.icon || _arrowRightIcon)"></span>
                    </a>
                  } @else {
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleAction(inlineLink)"
                    >
                      {{ inlineLink.label }}
                      <span class="h-3.5 w-3.5 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(inlineLink.icon || _arrowRightIcon)"></span>
                    </button>
                  }
                }
              </div>
            }

            @if (dismissible()) {
              <button
                type="button"
                (click)="_handleDismiss()"
                [attr.aria-label]="dismissLabel()"
                class="ml-auto inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md opacity-70 transition hover:bg-foreground/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" class="[&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_safeHtml(_xIcon)"></span>
              </button>
            }

            @if (_sideImage(); as sideImage) {
              <img [src]="sideImage.src" [alt]="sideImage.alt" [class]="_sideImageClass(sideImage)" />
            }
          </div>
        </div>
      </div>

      @if (_isConsent() && _customizeOpen()) {
        <div class="fixed inset-0 z-[60] flex items-center justify-center p-4" role="presentation">
          <div class="absolute inset-0 bg-background/80 backdrop-blur-sm" aria-hidden="true" (click)="_customizeOpen.set(false)"></div>
          <section
            role="dialog"
            aria-modal="true"
            [attr.aria-labelledby]="_dialogTitleId"
            [attr.aria-describedby]="_dialogDescriptionId"
            class="relative w-full max-w-md rounded-lg border border-border bg-card p-6 text-card-foreground shadow-lg"
          >
            <header class="space-y-1.5">
              <h2 [id]="_dialogTitleId" class="text-lg font-semibold leading-none tracking-tight">
                {{ consent()?.dialogTitle || 'Cookie preferences' }}
              </h2>
              <p [id]="_dialogDescriptionId" class="text-sm text-muted-foreground">
                {{ consent()?.dialogDescription || "Choose which categories of cookies you'd like to allow." }}
              </p>
            </header>

            <div class="mt-6 space-y-4">
              @for (category of _consentCategories(); track category.id; let i = $index) {
                @if (i > 0) {
                  <div hlmSeparator></div>
                }
                <div class="flex items-start gap-3">
                  <input
                    class="mt-0.5 h-4 w-4 rounded border-border accent-primary disabled:cursor-not-allowed disabled:opacity-60"
                    type="checkbox"
                    [id]="_categoryInputId(category)"
                    [checked]="category.required ? true : _pref(category.id)"
                    [disabled]="category.required"
                    (change)="_setConsentCategory(category, $event)"
                  />
                  <label [for]="_categoryInputId(category)" class="flex-1 cursor-pointer">
                    <span class="font-medium">{{ category.label }}</span>
                    @if (category.required) {
                      <span class="ml-2 text-xs uppercase tracking-wider opacity-60">Always on</span>
                    }
                    @if (category.description) {
                      <p class="mt-1 text-sm text-muted-foreground">{{ category.description }}</p>
                    }
                  </label>
                </div>
              }
            </div>

            <footer class="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button hlmBtn type="button" variant="outline" (click)="_handleRejectAll()">
                {{ consent()?.rejectAllLabel || 'Reject all' }}
              </button>
              <button hlmBtn type="button" (click)="_handleSavePrefs()">
                {{ consent()?.saveLabel || 'Save preferences' }}
              </button>
            </footer>
          </section>
        </div>
      }
    }
  `,
})
export class Banner implements OnInit {
  readonly variant = input<BannerVariant>('info');
  readonly title = input('Heads up — scheduled maintenance');
  readonly description = input<string | null>(
    "We'll be deploying performance improvements this Sunday at 02:00 UTC. Expect a 15-minute window.",
  );
  readonly icon = input<string | false | null | undefined>(undefined);
  readonly actions = input<BannerAction[]>([]);
  readonly link = input<BannerAction | null>(null);

  readonly placement = input<BannerPlacement>('inline');
  readonly containerized = input(true);
  readonly alignment = input<'left' | 'center'>('left');

  readonly dismissible = input(false);
  readonly dismissLabel = input('Dismiss');
  readonly onDismiss = input<(() => void) | null>(null);
  readonly dismissKey = input<string | null>(null);
  readonly visible = input<boolean | undefined>(undefined);
  readonly defaultVisible = input(true);

  readonly consent = input<ConsentConfig | null>(null);
  readonly image = input<BannerImage | null>(null);

  readonly className = input('');
  readonly contentClassName = input('');
  readonly actionsClassName = input('');
  readonly role = input<'alert' | 'status' | 'region' | undefined>(undefined);
  readonly ariaLabel = input<string | undefined>(undefined);

  readonly borderStyle = input<string | undefined>(undefined);
  readonly borderWidth = input<string | undefined>(undefined);
  readonly borderColor = input<string | undefined>(undefined);
  readonly borderRadius = input<string | undefined>(undefined);
  readonly style = input<Record<string, StyleValue> | null>(null);

  protected readonly _xIcon = X_ICON;
  protected readonly _arrowRightIcon = ARROW_RIGHT_ICON;
  protected readonly _externalLinkIcon = EXTERNAL_LINK_ICON;
  protected readonly _customizeOpen = signal(false);

  private readonly _instanceId = ++nextBannerId;
  protected readonly _dialogTitleId = `banner-consent-title-${this._instanceId}`;
  protected readonly _dialogDescriptionId = `banner-consent-description-${this._instanceId}`;

  private readonly _sanitizer = inject(DomSanitizer);
  private readonly _internalVisible = signal(true);
  private readonly _prefs = signal<Record<string, boolean>>({});

  protected readonly _isConsent = computed(() => this.variant() === 'consent');
  protected readonly _consentCategories = computed(() => this.consent()?.categories ?? DEFAULT_CONSENT_CATEGORIES);
  protected readonly _consentStorageKey = computed(
    () => this.consent()?.storageKey || this.dismissKey() || DEFAULT_CONSENT_STORAGE_KEY,
  );
  protected readonly _isVisible = computed(() =>
    this.visible() !== undefined ? Boolean(this.visible()) : this._internalVisible(),
  );
  protected readonly _variantStyle = computed(() =>
    this._isConsent()
      ? CONSENT_STYLE
      : VARIANT_STYLES[this.variant() as Exclude<BannerVariant, 'consent'>] ?? VARIANT_STYLES.info,
  );
  protected readonly _safeResolvedIcon = computed(() => {
    if (this.icon() === false) return null;
    return this._safeHtml(this.icon() || this._variantStyle().defaultIcon);
  });
  protected readonly _hasBackgroundImage = computed(() => {
    const image = this.image();
    return Boolean(image?.src && image.position === 'background' && !this._isConsent());
  });
  protected readonly _sideImage = computed(() => {
    const image = this.image();
    return image?.src && (image.position === 'left' || image.position === 'right') && !this._isConsent()
      ? image
      : null;
  });
  protected readonly _consentBarLayout = computed(() => this.consent()?.layout !== 'dialog');
  protected readonly _hasStandardActions = computed(
    () => this.actions().length > 0 || Boolean(this.link()) || this.dismissible(),
  );

  ngOnInit(): void {
    const seed = this._initialPrefs();
    const stored = this._isConsent() ? readStorage(this._consentStorageKey()) : null;
    this._prefs.set(stored ? { ...seed, ...stored } : seed);
    this._internalVisible.set(this._computeInitialVisible());
  }

  protected _computedRole(): 'alert' | 'status' | 'region' {
    return this.role() ?? (this._isConsent() ? 'region' : this.variant() === 'error' || this.variant() === 'warning' ? 'alert' : 'status');
  }

  protected _computedAriaLabel(): string | null {
    return this.ariaLabel() ?? (this._isConsent() ? 'Cookie consent' : null);
  }

  protected _rootClass(): string {
    return classes(
      'w-full',
      this._hasBackgroundImage() && 'overflow-hidden',
      this._hasBackgroundImage() && this.placement() === 'inline' && 'relative',
      this._isConsent()
        ? consentPositionClass(this.consent()?.position || 'bottom')
        : placementClass(this.placement()),
      !this._isConsent() && this.placement().startsWith('sticky') && 'shadow-sm',
      this._isConsent() && 'rounded-lg',
      this._hasBackgroundImage() ? 'text-on-scrim' : this._variantStyle().container,
      this.className(),
    );
  }

  protected _outerClass(): string {
    return classes(
      this._hasBackgroundImage() && 'relative z-10',
      this.containerized() && !this._isConsent() && 'container mx-auto',
      this._isConsent() && 'max-w-none',
    );
  }

  protected _bodyClass(): string {
    return classes(
      'flex flex-1 gap-3',
      this.alignment() === 'center'
        ? 'items-center justify-center flex-col text-center sm:flex-row sm:text-left'
        : 'items-start sm:items-center',
      this.contentClassName(),
    );
  }

  protected _actionsClass(): string {
    return classes(
      'flex flex-wrap items-center gap-2',
      this.alignment() === 'center' && 'justify-center',
      this.actionsClassName(),
    );
  }

  protected _style(): Record<string, StyleValue> {
    const out: Record<string, StyleValue> = {};
    const hasBorder =
      this.borderStyle() !== undefined || this.borderWidth() !== undefined || this.borderColor() !== undefined;

    if (this.borderStyle() === 'none') {
      out['borderStyle'] = 'none';
    } else if (hasBorder) {
      out['borderStyle'] = this.borderStyle() ?? 'solid';
      out['borderWidth'] = this.borderWidth() ?? '1px';
      out['borderColor'] = this.borderColor() ?? 'hsl(var(--border))';
    }

    if (this.borderRadius() !== undefined) out['borderRadius'] = this.borderRadius();
    return { ...out, ...(this.style() ?? {}) };
  }

  protected _backgroundOverlayClass(): string {
    return overlayClass(this.image()?.overlay, 'scrim');
  }

  protected _backgroundImageClass(image: BannerImage): string {
    return classes('absolute inset-0 h-full w-full object-cover', image.className);
  }

  protected _sideImageClass(image: BannerImage): string {
    return classes(
      'h-12 w-12 flex-shrink-0 rounded-md object-cover sm:h-16 sm:w-16',
      image.position === 'left' && 'md:order-first',
      image.className,
    );
  }

  protected _safeHtml(value: string | false | null | undefined): SafeHtml | null {
    return typeof value === 'string' && value.length > 0 ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  protected _handleAction(action: BannerAction): void {
    action.onClick?.();
  }

  protected _handleDismiss(): void {
    const key = this.dismissKey();
    if (key) {
      try {
        window.localStorage.setItem(key, 'dismissed');
      } catch {
        // Ignore storage failures.
      }
    }
    this._internalVisible.set(false);
    this.onDismiss()?.();
  }

  protected _handleAcceptAll(): void {
    const next: Record<string, boolean> = {};
    for (const category of this._consentCategories()) next[category.id] = true;
    this._prefs.set(next);
    this._persistConsent(next);
  }

  protected _handleRejectAll(): void {
    const next: Record<string, boolean> = {};
    for (const category of this._consentCategories()) next[category.id] = Boolean(category.required);
    this._prefs.set(next);
    this._persistConsent(next);
  }

  protected _handleSavePrefs(): void {
    const next = { ...this._prefs() };
    for (const category of this._consentCategories()) {
      if (category.required) next[category.id] = true;
    }
    this._persistConsent(next);
    this._customizeOpen.set(false);
  }

  protected _categoryInputId(category: ConsentCategory): string {
    return `banner-consent-${this._instanceId}-${category.id}`;
  }

  protected _pref(categoryId: string): boolean {
    return Boolean(this._prefs()[categoryId]);
  }

  protected _setConsentCategory(category: ConsentCategory, event: Event): void {
    if (category.required) return;
    const checked = event.target instanceof HTMLInputElement ? event.target.checked : false;
    this._prefs.update((prev) => ({ ...prev, [category.id]: checked }));
  }

  private _initialPrefs(): Record<string, boolean> {
    const seed: Record<string, boolean> = {};
    for (const category of this._consentCategories()) {
      seed[category.id] = Boolean(category.required || category.defaultEnabled);
    }
    return { ...seed, ...(this.consent()?.initialPreferences ?? {}) };
  }

  private _computeInitialVisible(): boolean {
    if (this._isConsent()) {
      return !readStorage(this._consentStorageKey());
    }

    const key = this.dismissKey();
    if (key) {
      try {
        return window.localStorage.getItem(key) !== 'dismissed';
      } catch {
        return this.defaultVisible();
      }
    }

    return this.defaultVisible();
  }

  private _persistConsent(next: Record<string, boolean>): void {
    writeStorage(this._consentStorageKey(), next);
    this.consent()?.onConsentChange?.(next);
    this._internalVisible.set(false);
  }
}

