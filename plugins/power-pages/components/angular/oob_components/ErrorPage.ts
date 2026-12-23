/**
 * ErrorPage — full-page error state with preset codes, recovery actions, support contact and optional technical details. Variants: default, split, minimal, hero. Code styles: default, display. Backgrounds: none, mesh, glow.
 * Accessibility: alert landmark with polite live region, h1 heading, decorative icons hidden from assistive tech, native details disclosure, keyboard-operable links/buttons and visible focus rings.
 * Responsive: default/hero/minimal stack content, split becomes two columns from md, display code scales from mobile to lg breakpoints, and actions wrap on narrow viewports.
 */
import { NgStyle, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmButton } from '@spartan-ng/helm/button';
import { sectionClass, type OobAction, type OobSectionType } from '@/lib/oob';

export type ErrorPagePreset =
  | '404'
  | '403'
  | '401'
  | '500'
  | '503'
  | 'maintenance'
  | 'offline'
  | 'not-found'
  | 'generic';

export type ErrorPageVariant = 'default' | 'split' | 'minimal' | 'hero';
export type ErrorPageAlignment = 'left' | 'center';
export type ErrorPageCodeStyle = 'default' | 'display';
export type ErrorPageBackground = 'none' | 'mesh' | 'glow';
export type ErrorPageSectionType = Extract<OobSectionType, 'neutral' | 'branded' | 'muted' | 'hero'>;
export type ErrorPageButtonSize = 'default' | 'sm' | 'lg';
export type ErrorPageStyle = Record<string, string | number>;

export type ErrorPageAction = OobAction & {
  onClick?: () => void;
  size?: ErrorPageButtonSize;
  iconPosition?: 'left' | 'right';
  ariaLabel?: string;
  external?: boolean;
};

type ErrorPagePresetConfig = {
  code?: string;
  title: string;
  description: string;
  icon: string;
  accent: 'text-muted-foreground' | 'text-destructive';
};

const alertTriangleIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
const banIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 14.14 14.14"/></svg>`;
const lockIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const serverCrashIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2"/><path d="M6 14H4a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2h-2"/><path d="M6 6h.01"/><path d="M6 18h.01"/><path d="m13 6-4 6h6l-4 6"/></svg>`;
const wrenchIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4.8 4.8 0 0 0-6.5 6.5L2 19l3 3 6.2-6.2a4.8 4.8 0 0 0 6.5-6.5l-3.1 3.1-3-3 3.1-3.1Z"/></svg>`;
const wifiOffIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h.01"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5.11a15 15 0 0 1 11.34 3.71"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><path d="M14.76 10.24A10 10 0 0 1 19 13"/><path d="m2 2 20 20"/></svg>`;
const searchIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
const homeIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7"/><path d="M9 22V12h6v10"/><path d="M21 22H3"/></svg>`;
const arrowLeftIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
const refreshIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;

const presets: Record<ErrorPagePreset, ErrorPagePresetConfig> = {
  '404': {
    code: '404',
    title: 'Page not found',
    description: "We couldn't find the page you were looking for. It may have been moved or deleted.",
    icon: searchIcon,
    accent: 'text-muted-foreground',
  },
  'not-found': {
    code: '404',
    title: 'Page not found',
    description: "We couldn't find the page you were looking for. It may have been moved or deleted.",
    icon: searchIcon,
    accent: 'text-muted-foreground',
  },
  '403': {
    code: '403',
    title: "You don't have access to this page",
    description:
      "Your account doesn't have permission to view this resource. Contact an administrator if you think this is a mistake.",
    icon: lockIcon,
    accent: 'text-muted-foreground',
  },
  '401': {
    code: '401',
    title: 'Sign in required',
    description: 'Please sign in to continue.',
    icon: lockIcon,
    accent: 'text-muted-foreground',
  },
  '500': {
    code: '500',
    title: 'Something went wrong on our end',
    description: 'An unexpected error occurred. Our team has been notified — please try again in a moment.',
    icon: serverCrashIcon,
    accent: 'text-destructive',
  },
  '503': {
    code: '503',
    title: 'Service unavailable',
    description: 'The service is temporarily unavailable. Please try again shortly.',
    icon: banIcon,
    accent: 'text-destructive',
  },
  maintenance: {
    title: 'Down for scheduled maintenance',
    description: "We'll be back shortly. Thanks for your patience.",
    icon: wrenchIcon,
    accent: 'text-muted-foreground',
  },
  offline: {
    title: 'You appear to be offline',
    description: 'Check your internet connection and try again. Your changes are safe.',
    icon: wifiOffIcon,
    accent: 'text-muted-foreground',
  },
  generic: {
    title: 'Something went wrong',
    description: 'Please try again or return to the homepage.',
    icon: alertTriangleIcon,
    accent: 'text-destructive',
  },
};

@Component({
  selector: 'oob-error-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgStyle, NgTemplateOutlet, HlmButton],
  template: `
    <div
      role="alert"
      aria-live="polite"
      [attr.data-variant]="variant()"
      [attr.data-alignment]="alignment()"
      [attr.data-code-style]="codeStyle()"
      [attr.data-background]="background()"
      [attr.data-section]="sectionType()"
      [attr.data-full-height]="fullHeight()"
      [class]="_rootClass()"
      [ngStyle]="_style()"
    >
      @if (_hasAtmosphere()) {
        <div [class]="_atmosphereClass()" aria-hidden="true"></div>
      }

      <div [class]="_innerClass()">
        <ng-template #visual>
          @if (illustration()) {
            <div
              class="max-w-full text-foreground [&_svg]:h-auto [&_svg]:max-w-full"
              aria-hidden="true"
              [innerHTML]="_safeHtml(illustration())"
            ></div>
          } @else {
            <div [class]="_iconClass()" aria-hidden="true" [innerHTML]="_safeHtml(_icon())"></div>
          }
        </ng-template>

        <ng-template #textBlock>
          <div [class]="_textBlockClass()">
            @if (_code()) {
              <div [class]="_codeClass()">
                {{ codeStyle() === 'display' ? _code() : 'ERROR ' + _code() }}
              </div>
            }

            <h1 [class]="_titleClass()">{{ _title() }}</h1>

            @if (_description()) {
              <div [class]="_descriptionClass()" [innerHTML]="_safeHtml(_description())"></div>
            }

            @if (_allActions().length) {
              <div [class]="_actionsClass()">
                @for (action of _allActions(); track action.label; let i = $index) {
                  @if (action.href) {
                    <a
                      hlmBtn
                      [variant]="_actionVariant(action)"
                      [size]="action.size ?? 'default'"
                      [attr.href]="action.href"
                      [attr.target]="action.external ? '_blank' : null"
                      [attr.rel]="action.external ? 'noopener noreferrer' : null"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span
                          class="pointer-events-none size-4 [&_svg]:size-4"
                          aria-hidden="true"
                          [innerHTML]="_safeHtml(action.icon)"
                        ></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span
                          class="pointer-events-none size-4 [&_svg]:size-4"
                          aria-hidden="true"
                          [innerHTML]="_safeHtml(action.icon)"
                        ></span>
                      }
                    </a>
                  } @else {
                    <button
                      hlmBtn
                      type="button"
                      [variant]="_actionVariant(action)"
                      [size]="action.size ?? 'default'"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_invokeAction(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span
                          class="pointer-events-none size-4 [&_svg]:size-4"
                          aria-hidden="true"
                          [innerHTML]="_safeHtml(action.icon)"
                        ></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span
                          class="pointer-events-none size-4 [&_svg]:size-4"
                          aria-hidden="true"
                          [innerHTML]="_safeHtml(action.icon)"
                        ></span>
                      }
                    </button>
                  }
                }
              </div>
            }

            @if (supportEmail() || supportText()) {
              <p class="pt-2 text-sm text-muted-foreground">
                @if (supportText()) {
                  <span>{{ supportText() }}</span>
                } @else {
                  <span>Need help? Contact </span>
                }
                @if (_supportHref(); as href) {
                  <a
                    [attr.href]="href"
                    class="font-medium underline hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {{ supportEmail() }}
                  </a>
                }
              </p>
            }

            @if (details()) {
              <div class="pt-4 text-left">
                <details class="rounded-md border border-border bg-muted/40 p-3 text-sm">
                  <summary class="cursor-pointer font-medium opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Technical details
                  </summary>
                  <div
                    class="mt-2 whitespace-pre-wrap break-words font-mono text-xs opacity-80"
                    [innerHTML]="_safeHtml(details())"
                  ></div>
                </details>
              </div>
            }
          </div>
        </ng-template>

        @if (_isHero()) {
          <div class="mx-auto max-w-3xl rounded-xl border border-border bg-card/80 p-6 text-card-foreground shadow-lg surface-glass md:p-10">
            <div [class]="_stackClass()">
              <ng-container [ngTemplateOutlet]="visual"></ng-container>
              <ng-container [ngTemplateOutlet]="textBlock"></ng-container>
            </div>
          </div>
        } @else if (_isSplit()) {
          <div class="grid gap-8 md:grid-cols-2 md:items-center">
            <div [class]="_splitPrimaryClass()">
              <div class="mb-6 flex md:justify-start">
                <div class="flex">
                  <ng-container [ngTemplateOutlet]="visual"></ng-container>
                </div>
              </div>
              <ng-container [ngTemplateOutlet]="textBlock"></ng-container>
            </div>
            <div class="flex justify-center md:justify-end">
              @if (!illustration()) {
                <ng-container [ngTemplateOutlet]="visual"></ng-container>
              }
            </div>
          </div>
        } @else {
          <div [class]="_stackClass()">
            <ng-container [ngTemplateOutlet]="visual"></ng-container>
            <ng-container [ngTemplateOutlet]="textBlock"></ng-container>
          </div>
        }
      </div>
    </div>
  `,
})
export class ErrorPage {
  readonly code = input<string | number | null>(null);
  readonly title = input<string | null>(null);
  readonly description = input<string | null>(null);
  readonly icon = input<string | null>(null);
  readonly preset = input<ErrorPagePreset | null>(null);
  readonly actions = input<ErrorPageAction[]>([]);
  readonly showHomeLink = input(true);
  readonly homeHref = input('/');
  readonly homeLabel = input('Go home');
  readonly showBackLink = input(false);
  readonly backLabel = input('Go back');
  readonly showRetry = input(false);
  readonly retryLabel = input('Try again');
  readonly onRetry = input<(() => void) | null>(null);
  readonly supportEmail = input('');
  readonly supportText = input('');
  readonly details = input<string | null>(null);
  readonly illustration = input<string | null>(null);
  readonly alignment = input<ErrorPageAlignment>('center');
  readonly variant = input<ErrorPageVariant>('default');
  readonly codeStyle = input<ErrorPageCodeStyle>('default');
  readonly background = input<ErrorPageBackground>('none');
  readonly fullHeight = input(true);
  readonly containerized = input(true);
  readonly sectionType = input<ErrorPageSectionType>('neutral');
  readonly className = input('');
  readonly codeClassName = input('');
  readonly titleClassName = input('');
  readonly descriptionClassName = input('');
  readonly borderStyle = input('');
  readonly borderWidth = input('');
  readonly borderColor = input('');
  readonly borderRadius = input('');
  readonly padding = input('');
  readonly styleInput = input<ErrorPageStyle | null>(null, { alias: 'style' });

  readonly retry = output<void>();

  private readonly _san = inject(DomSanitizer);

  protected readonly _presetData = computed(() => {
    const preset = this.preset();
    return preset ? presets[preset] : undefined;
  });

  protected readonly _code = computed(() => {
    const value = this.code() ?? this._presetData()?.code;
    return value === undefined || value === null || value === '' ? '' : String(value);
  });

  protected readonly _title = computed(() => this.title() ?? this._presetData()?.title ?? 'Something went wrong');
  protected readonly _description = computed(() => this.description() ?? this._presetData()?.description ?? '');
  protected readonly _icon = computed(() => this.icon() || this._presetData()?.icon || alertTriangleIcon);
  protected readonly _accent = computed(() => this._presetData()?.accent ?? 'text-muted-foreground');
  protected readonly _isCentered = computed(() => this.alignment() === 'center');
  protected readonly _isSplit = computed(() => this.variant() === 'split');
  protected readonly _isMinimal = computed(() => this.variant() === 'minimal');
  protected readonly _isHero = computed(() => this.variant() === 'hero');
  protected readonly _hasAtmosphere = computed(() => this.background() !== 'none' || this._isHero());
  protected readonly _supportHref = computed(() => (this.supportEmail() ? `mailto:${this.supportEmail()}` : null));

  protected readonly _style = computed<ErrorPageStyle | null>(() => {
    const style: ErrorPageStyle = { ...(this.styleInput() ?? {}) };
    if (this.borderStyle()) style['border-style'] = this.borderStyle();
    if (this.borderWidth()) style['border-width'] = this.borderWidth();
    if (this.borderColor()) style['border-color'] = this.borderColor();
    if (this.borderRadius()) style['border-radius'] = this.borderRadius();
    if (this.padding()) style.padding = this.padding();
    return Object.keys(style).length ? style : null;
  });

  protected readonly _allActions = computed<ErrorPageAction[]>(() => {
    const builtInActions: ErrorPageAction[] = [];

    if (this.showRetry()) {
      builtInActions.push({
        label: this.retryLabel(),
        variant: 'default',
        icon: refreshIcon,
        onClick: () => this._handleRetry(),
      });
    }

    if (this.showHomeLink()) {
      builtInActions.push({
        label: this.homeLabel(),
        href: this.homeHref(),
        variant: this.showRetry() ? 'outline' : 'default',
        icon: homeIcon,
      });
    }

    if (this.showBackLink()) {
      builtInActions.push({
        label: this.backLabel(),
        variant: 'ghost',
        icon: arrowLeftIcon,
        onClick: () => this._goBack(),
      });
    }

    return [...(this.actions() ?? []), ...builtInActions];
  });

  protected readonly _rootClass = computed(() =>
    [
      'w-full',
      sectionClass(this.sectionType()),
      this.sectionType() === 'hero' ? 'section-gradient' : '',
      this._hasAtmosphere() ? 'relative isolate overflow-hidden' : '',
      this.fullHeight() ? 'flex min-h-[80vh] items-center justify-center' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _innerClass = computed(() =>
    [this.containerized() ? 'container mx-auto px-4' : '', this._isMinimal() ? 'py-8' : 'py-12 md:py-20']
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _atmosphereClass = computed(() =>
    [
      'pointer-events-none absolute inset-0 -z-10 opacity-30',
      this.background() === 'glow' ? 'bg-glow' : '',
      this.background() === 'mesh' || (this._isHero() && this.background() === 'none') ? 'bg-mesh' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _stackClass = computed(() =>
    ['flex flex-col gap-6', this._isCentered() ? 'items-center' : 'items-start'].join(' '),
  );

  protected readonly _splitPrimaryClass = computed(() =>
    this._isCentered() ? 'text-center md:text-left' : 'text-left',
  );

  protected readonly _textBlockClass = computed(() =>
    [
      'space-y-3',
      this._isCentered() && !this._isSplit() ? 'text-center' : 'text-left',
      this._isSplit() ? 'max-w-md' : 'max-w-xl',
      this._isCentered() && !this._isSplit() ? 'mx-auto' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _iconClass = computed(() =>
    [
      'inline-flex items-center justify-center rounded-full bg-muted',
      this._isMinimal() ? 'h-12 w-12 [&_svg]:h-6 [&_svg]:w-6' : 'h-20 w-20 [&_svg]:h-10 [&_svg]:w-10',
      this._accent(),
    ].join(' '),
  );

  protected readonly _codeClass = computed(() =>
    [
      this.codeStyle() === 'display'
        ? 'text-gradient text-7xl font-black leading-none tracking-tight md:text-8xl lg:text-9xl'
        : 'font-mono text-sm font-medium tracking-wider opacity-70',
      this.codeClassName(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _titleClass = computed(() =>
    [
      this._isMinimal()
        ? 'text-xl font-semibold md:text-2xl'
        : 'text-3xl font-bold tracking-tight md:text-4xl lg:text-5xl',
      this.titleClassName(),
    ]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _descriptionClass = computed(() =>
    ['text-base leading-relaxed text-muted-foreground md:text-lg', this.descriptionClassName()]
      .filter(Boolean)
      .join(' '),
  );

  protected readonly _actionsClass = computed(() =>
    ['flex flex-wrap gap-2 pt-2', this._isCentered() && !this._isSplit() ? 'justify-center' : '']
      .filter(Boolean)
      .join(' '),
  );

  protected _safeHtml(value: string | null | undefined): SafeHtml | null {
    return value ? this._san.bypassSecurityTrustHtml(value) : null;
  }

  protected _actionVariant(action: ErrorPageAction): NonNullable<ErrorPageAction['variant']> {
    return action.variant ?? 'default';
  }

  protected _invokeAction(action: ErrorPageAction): void {
    action.onClick?.();
  }

  private _handleRetry(): void {
    this.onRetry()?.();
    this.retry.emit();
  }

  private _goBack(): void {
    if (typeof window !== 'undefined' && window.history) {
      window.history.back();
    }
  }
}
