/**
 * PageHeader — page-level title block with breadcrumbs, badges, meta, actions, optional cover imagery and tabs.
 * Variants: default, centered, compact, split, cover.
 * Accessibility: semantic header/nav/heading structure, ordered breadcrumb list with aria-current, tablist semantics, keyboard-focus rings, decorative layers hidden from assistive tech.
 * Responsive: content stacks on small screens, default/split action columns align from md, cover uses taller md spacing, and tabs scroll horizontally when needed.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobAction, OobBadge, OobSectionType } from '@/lib/oob';

export type PageHeaderVariant = 'default' | 'centered' | 'compact' | 'split' | 'cover';
export type PageHeaderAlignment = 'left' | 'center';
export type PageHeaderBackgroundPattern = 'none' | 'dots' | 'grid' | 'gradient' | 'radial' | 'mesh' | 'glow';
export type PageHeaderSectionType = Extract<OobSectionType, 'neutral' | 'branded' | 'hero' | 'muted'>;
export type PageHeaderImageOverlay = 'scrim' | 'gradient' | 'bottom';
export type PageHeaderBorderStyle = 'solid' | 'dashed' | 'dotted' | 'double' | 'none';

export interface PageHeaderBreadcrumb {
  label: string;
  href?: string;
  onClick?: () => void;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface PageHeaderBadge extends OobBadge {
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  className?: string;
}

export interface PageHeaderMetaItem {
  label: string;
  /** Rendered as HTML so rich values can mirror ReactNode slots. */
  value: string | number;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
}

export interface PageHeaderTab {
  value: string;
  label: string;
  href?: string;
  badge?: string | number;
}

export interface PageHeaderImage {
  src: string;
  alt: string;
  className?: string;
  overlay?: PageHeaderImageOverlay;
}

export interface PageHeaderAction extends OobAction {
  size?: 'default' | 'xs' | 'sm' | 'lg' | 'icon';
  iconPosition?: 'left' | 'right';
  ariaLabel?: string;
  external?: boolean;
  onClick?: () => void;
}

export type PageHeaderActions = string | PageHeaderAction[] | null;

@Component({
  selector: 'oob-page-header',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmBadge, HlmButton, HlmSeparator],
  template: `
    <header
      [attr.data-variant]="variant()"
      [attr.data-alignment]="alignment()"
      [attr.data-section]="sectionType()"
      [attr.data-pattern]="backgroundPattern()"
      [attr.data-border-style]="borderStyle()"
      [class]="_rootClass()"
    >
      @if (_isCover() && image(); as coverImage) {
        <img
          [src]="coverImage.src"
          [alt]="coverImage.alt"
          [class]="'absolute inset-0 h-full w-full object-cover ' + (coverImage.className ?? '')"
        />
        <div [class]="_overlayClass(coverImage.overlay)" aria-hidden="true"></div>
      }

      @if (_hasSubtlePattern()) {
        <div [class]="'pointer-events-none absolute inset-0 opacity-40 ' + _patternClass()" aria-hidden="true"></div>
      }

      <div [class]="_containerClass()">
        @if (topContent(); as content) {
          <div class="mb-4" [innerHTML]="_safeHtml(content)"></div>
        }

        @if (_breadcrumbs().length > 0) {
          <nav aria-label="Breadcrumb" [class]="_breadcrumbsClass()">
            <ol class="flex flex-wrap items-center gap-1">
              @for (crumb of _breadcrumbs(); track _crumbKey(crumb, $index); let isLast = $last; let i = $index) {
                @if (i > 0) {
                  <li aria-hidden="true" class="inline-flex items-center">
                    <svg
                      class="h-3.5 w-3.5 opacity-50"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </li>
                }
                <li class="inline-flex items-center">
                  @if (isLast) {
                    <span aria-current="page" [class]="_breadcrumbItemClass(true)">
                      @if (crumb.icon; as icon) {
                        <span class="inline-flex h-3.5 w-3.5 items-center [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(icon)"></span>
                      }
                      <span>{{ crumb.label }}</span>
                    </span>
                  } @else if (crumb.onClick) {
                    <button
                      type="button"
                      [class]="_breadcrumbLinkClass()"
                      (click)="_handleBreadcrumb(crumb)"
                    >
                      @if (crumb.icon; as icon) {
                        <span class="inline-flex h-3.5 w-3.5 items-center [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(icon)"></span>
                      }
                      <span>{{ crumb.label }}</span>
                    </button>
                  } @else if (crumb.href) {
                    <a [attr.href]="crumb.href" [class]="_breadcrumbLinkClass()">
                      @if (crumb.icon; as icon) {
                        <span class="inline-flex h-3.5 w-3.5 items-center [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(icon)"></span>
                      }
                      <span>{{ crumb.label }}</span>
                    </a>
                  } @else {
                    <span [class]="_breadcrumbItemClass(false)">
                      @if (crumb.icon; as icon) {
                        <span class="inline-flex h-3.5 w-3.5 items-center [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(icon)"></span>
                      }
                      <span>{{ crumb.label }}</span>
                    </span>
                  }
                </li>
              }
            </ol>
          </nav>
        }

        <div [class]="_mainClass()">
          <div [class]="_copyOuterClass()">
            <div [class]="'flex items-start gap-3 ' + (_isCentered() ? 'justify-center' : '')">
              @if (avatar(); as avatarHtml) {
                <div class="shrink-0" [innerHTML]="_safeHtml(avatarHtml)"></div>
              }
              @if (icon(); as iconHtml) {
                <div [class]="_iconWrapClass()">
                  <span class="inline-flex h-5 w-5 items-center justify-center [&_svg]:h-5 [&_svg]:w-5" aria-hidden="true" [innerHTML]="_safeHtml(iconHtml)"></span>
                </div>
              }
              <div class="min-w-0 flex-1">
                <div [class]="'flex flex-wrap items-center gap-2 ' + (_isCentered() ? 'justify-center' : '')">
                  <h1 [class]="_titleClass()">{{ title() }}</h1>
                  @for (badge of _badges(); track _badgeKey(badge, $index)) {
                    <span hlmBadge [variant]="badge.variant ?? 'secondary'" [class]="badge.className ?? ''">
                      @if (badge.icon; as badgeIcon) {
                        <span class="mr-1 inline-flex h-3 w-3 items-center [&_svg]:h-3 [&_svg]:w-3" aria-hidden="true" [innerHTML]="_safeHtml(badgeIcon)"></span>
                      }
                      {{ badge.label }}
                    </span>
                  }
                </div>

                @if (subtitle(); as subtitleHtml) {
                  <p [class]="_subtitleClass()" [innerHTML]="_safeHtml(subtitleHtml)"></p>
                }

                @if (description(); as descriptionHtml) {
                  <div [class]="_descriptionClass()" [innerHTML]="_safeHtml(descriptionHtml)"></div>
                }

                @if (meta().length > 0) {
                  <dl [class]="_metaClass()">
                    @for (item of meta(); track _metaKey(item, $index)) {
                      <div class="inline-flex items-center gap-1.5 text-xs opacity-80 md:text-sm">
                        @if (item.icon; as metaIcon) {
                          <span class="inline-flex h-3.5 w-3.5 items-center [&_svg]:h-3.5 [&_svg]:w-3.5" aria-hidden="true" [innerHTML]="_safeHtml(metaIcon)"></span>
                        }
                        <dt class="font-medium">{{ item.label }}:</dt>
                        <dd [innerHTML]="_safeHtml(item.value)"></dd>
                      </div>
                    }
                  </dl>
                }
              </div>
            </div>
          </div>

          @if (actions() || secondaryActions()) {
            <div [class]="_actionsClass()">
              @if (_actionList(actions()); as actionList) {
                @for (action of actionList; track _actionKey(action, $index)) {
                  @if (action.href) {
                    <a
                      hlmBtn
                      [variant]="_actionVariant(action, $index)"
                      [size]="action.size ?? 'sm'"
                      [attr.href]="action.href"
                      [attr.target]="action.external ? '_blank' : null"
                      [attr.rel]="action.external ? 'noopener noreferrer' : null"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleActionClick(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                    </a>
                  } @else {
                    <button
                      hlmBtn
                      type="button"
                      [variant]="_actionVariant(action, $index)"
                      [size]="action.size ?? 'sm'"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleActionClick(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                    </button>
                  }
                }
              } @else {
                @if (_actionHtml(actions()); as html) {
                  <span class="contents" [innerHTML]="_safeHtml(html)"></span>
                }
              }

              @if (_actionList(secondaryActions()); as secondaryActionList) {
                @for (action of secondaryActionList; track _actionKey(action, $index)) {
                  @if (action.href) {
                    <a
                      hlmBtn
                      [variant]="_actionVariant(action, $index)"
                      [size]="action.size ?? 'sm'"
                      [attr.href]="action.href"
                      [attr.target]="action.external ? '_blank' : null"
                      [attr.rel]="action.external ? 'noopener noreferrer' : null"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleActionClick(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                    </a>
                  } @else {
                    <button
                      hlmBtn
                      type="button"
                      [variant]="_actionVariant(action, $index)"
                      [size]="action.size ?? 'sm'"
                      [attr.aria-label]="action.ariaLabel ?? action.label"
                      class="gap-2 focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_handleActionClick(action)"
                    >
                      @if (action.icon && action.iconPosition !== 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                      <span>{{ action.label }}</span>
                      @if (action.icon && action.iconPosition === 'right') {
                        <span class="inline-flex h-4 w-4 items-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true" [innerHTML]="_safeHtml(action.icon)"></span>
                      }
                    </button>
                  }
                }
              } @else {
                @if (_actionHtml(secondaryActions()); as html) {
                  <span class="contents" [innerHTML]="_safeHtml(html)"></span>
                }
              }
            </div>
          }
        </div>

        @if (tabs().length > 0) {
          <div [class]="_tabsOuterClass()">
            <nav role="tablist" aria-label="Page sections" class="inline-flex min-w-full gap-1 border-b border-border">
              @for (tab of tabs(); track tab.value) {
                @if (tab.href) {
                  <a
                    role="tab"
                    [attr.href]="tab.href"
                    [attr.aria-selected]="_isActiveTab(tab)"
                    [attr.data-active]="_isActiveTab(tab)"
                    [class]="_tabClass()"
                    (click)="_selectTab(tab.value)"
                  >
                    <span>{{ tab.label }}</span>
                    @if (tab.badge !== undefined) {
                      <span hlmBadge [variant]="_isActiveTab(tab) ? 'default' : 'secondary'" class="h-4 px-1.5 text-[10px]">{{ tab.badge }}</span>
                    }
                  </a>
                } @else {
                  <button
                    type="button"
                    role="tab"
                    [attr.aria-selected]="_isActiveTab(tab)"
                    [attr.data-active]="_isActiveTab(tab)"
                    [class]="_tabClass()"
                    (click)="_selectTab(tab.value)"
                  >
                    <span>{{ tab.label }}</span>
                    @if (tab.badge !== undefined) {
                      <span hlmBadge [variant]="_isActiveTab(tab) ? 'default' : 'secondary'" class="h-4 px-1.5 text-[10px]">{{ tab.badge }}</span>
                    }
                  </button>
                }
              }
            </nav>
          </div>
        }

        @if (bottomContent(); as content) {
          <div class="mt-4" [innerHTML]="_safeHtml(content)"></div>
        }
      </div>

      @if (showSeparator() && tabs().length === 0) {
        <hlm-separator [class]="'opacity-60 ' + separatorClassName()" />
      }
    </header>
  `,
})
export class PageHeader {
  readonly title = input('Page title');
  readonly subtitle = input<string | null>(null);
  readonly description = input<string | null>(null);
  readonly breadcrumbs = input<PageHeaderBreadcrumb[]>([]);
  readonly showBreadcrumbHome = input(false);
  readonly homeBreadcrumb = input<PageHeaderBreadcrumb | null>(null);
  readonly badge = input<PageHeaderBadge | null>(null);
  readonly badges = input<PageHeaderBadge[]>([]);
  readonly icon = input<string | null>(null);
  readonly iconClassName = input('');
  readonly avatar = input<string | null>(null);
  readonly meta = input<PageHeaderMetaItem[]>([]);
  readonly actions = input<PageHeaderActions>(null);
  readonly secondaryActions = input<PageHeaderActions>(null);
  readonly tabs = input<PageHeaderTab[]>([]);
  readonly activeTab = input('');
  readonly variant = input<PageHeaderVariant>('default');
  readonly image = input<PageHeaderImage | null>(null);
  readonly backgroundPattern = input<PageHeaderBackgroundPattern>('none');
  readonly alignment = input<PageHeaderAlignment>('left');
  readonly showSeparator = input(true);
  readonly separatorClassName = input('');
  readonly containerized = input(true);
  readonly sectionType = input<PageHeaderSectionType>('neutral');
  readonly className = input('');
  readonly titleClassName = input('');
  readonly subtitleClassName = input('');
  readonly descriptionClassName = input('');
  readonly breadcrumbsClassName = input('');
  readonly actionsClassName = input('');
  readonly metaClassName = input('');
  readonly topContent = input<string | null>(null);
  readonly bottomContent = input<string | null>(null);
  readonly borderStyle = input<PageHeaderBorderStyle | null>(null);
  readonly borderWidth = input<string | null>(null);
  readonly borderColor = input<string | null>(null);
  readonly borderRadius = input<string | null>(null);

  readonly tabChange = output<string>();

  private readonly _san = inject(DomSanitizer);
  private readonly _internalActiveTab = signal('');

  protected readonly _isCover = computed(() => this.variant() === 'cover');
  protected readonly _isCompact = computed(() => this.variant() === 'compact');
  protected readonly _isSplit = computed(() => this.variant() === 'split');
  protected readonly _isCentered = computed(() => this.variant() === 'centered' || this.alignment() === 'center');

  protected readonly _breadcrumbs = computed<PageHeaderBreadcrumb[]>(() => [
    ...(this.showBreadcrumbHome() ? [this.homeBreadcrumb() ?? { label: 'Home', href: '/' }] : []),
    ...this.breadcrumbs(),
  ]);

  protected readonly _badges = computed<PageHeaderBadge[]>(() => [
    ...(this.badge() ? [this.badge() as PageHeaderBadge] : []),
    ...this.badges(),
  ]);

  protected readonly _activeTabValue = computed(() => {
    const controlled = this.activeTab();
    if (controlled) return controlled;
    const local = this._internalActiveTab();
    if (local) return local;
    return this.tabs()[0]?.value ?? '';
  });

  protected readonly _hasSubtlePattern = computed(
    () => !this._isCover() && ['mesh', 'glow', 'radial'].includes(this.backgroundPattern()),
  );

  protected _safeHtml(value: unknown): SafeHtml {
    return this._san.bypassSecurityTrustHtml(String(value ?? ''));
  }

  protected _rootClass(): string {
    return [
      'w-full',
      this._isCover() ? this._coverBackgroundClass() : this._sectionClass(),
      this._isCover() || this._hasSubtlePattern() ? 'relative overflow-hidden' : '',
      this._frameClass(),
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _containerClass(): string {
    return [
      this._isCover() || this._hasSubtlePattern() ? 'relative z-10' : '',
      this.containerized() ? 'container mx-auto px-4' : '',
      this._isCover()
        ? 'flex min-h-72 flex-col justify-center py-16 md:py-20'
        : this._isCompact()
          ? 'py-4'
          : 'py-6 md:py-8',
      this._isCentered() ? 'text-center' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _breadcrumbsClass(): string {
    return [
      'mb-3 flex flex-wrap items-center gap-1',
      this._isCentered() ? 'justify-center' : '',
      this.breadcrumbsClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _breadcrumbItemClass(isLast: boolean): string {
    return [
      'inline-flex items-center gap-1.5 text-sm',
      isLast ? 'font-medium' : 'opacity-70',
    ].join(' ');
  }

  protected _breadcrumbLinkClass(): string {
    return 'inline-flex items-center gap-1.5 rounded-md text-sm opacity-70 outline-none hover:underline hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring';
  }

  protected _mainClass(): string {
    const layout = this._isSplit()
      ? 'md:flex-row md:items-start md:justify-between'
      : this._isCentered()
        ? 'items-center'
        : 'md:flex-row md:items-start md:justify-between';
    return `flex flex-col gap-4 ${layout}`;
  }

  protected _copyOuterClass(): string {
    return ['min-w-0 flex-1', this._isCentered() ? 'mx-auto max-w-3xl' : ''].filter(Boolean).join(' ');
  }

  protected _iconWrapClass(): string {
    return [
      'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted text-foreground',
      this.iconClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _titleClass(): string {
    const size = this._isCompact()
      ? 'text-xl font-semibold tracking-tight md:text-2xl'
      : this._isCover()
        ? 'text-3xl font-bold tracking-tight md:text-5xl'
        : 'text-2xl font-bold tracking-tight md:text-3xl lg:text-4xl';
    return [size, this.titleClassName()].filter(Boolean).join(' ');
  }

  protected _subtitleClass(): string {
    return ['mt-1 text-base opacity-90 md:text-lg', this.subtitleClassName()].filter(Boolean).join(' ');
  }

  protected _descriptionClass(): string {
    return [
      'mt-3 max-w-3xl text-sm opacity-80 md:text-base',
      this._isCentered() ? 'mx-auto' : '',
      this.descriptionClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _metaClass(): string {
    return [
      'mt-3 flex flex-wrap gap-x-4 gap-y-2',
      this._isCentered() ? 'justify-center' : '',
      this.metaClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _actionsClass(): string {
    return [
      'flex flex-wrap items-center gap-2',
      this._isCentered() ? 'justify-center' : '',
      this.actionsClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _tabsOuterClass(): string {
    return [
      'mt-6 -mx-4 overflow-x-auto px-4',
      this._isCentered() ? 'flex justify-center' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _tabClass(): string {
    return [
      'inline-flex items-center gap-2 border-b-2 border-transparent px-4 py-2 -mb-px text-sm font-medium opacity-70 outline-none transition hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
      'data-[active=true]:border-border data-[active=true]:bg-muted data-[active=true]:text-foreground data-[active=true]:opacity-100',
    ].join(' ');
  }

  protected _overlayClass(overlay: PageHeaderImageOverlay | undefined): string {
    switch (overlay) {
      case 'gradient':
        return 'absolute inset-0 bg-background/80';
      case 'bottom':
        return 'absolute inset-0 bg-background/70';
      case 'scrim':
      default:
        return 'absolute inset-0 bg-background/75';
    }
  }

  protected _patternClass(): string {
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
  }

  protected _sectionClass(): string {
    switch (this.sectionType()) {
      case 'branded':
        return 'bg-primary text-primary-foreground';
      case 'muted':
        return 'bg-muted text-foreground';
      case 'hero':
      case 'neutral':
      default:
        return 'bg-background text-foreground';
    }
  }

  protected _coverBackgroundClass(): string {
    if (this.image()) return 'bg-card text-foreground';
    const pattern = this.backgroundPattern();
    if (pattern === 'none' || pattern === 'gradient') return 'section-gradient text-primary-foreground';
    return ['bg-card text-card-foreground', this._patternClass()].filter(Boolean).join(' ');
  }

  protected _frameClass(): string {
    const hasBorder = this.borderStyle() || this.borderWidth() || this.borderColor();
    return [
      this._borderStyleClass(),
      hasBorder && this.borderStyle() !== 'none' ? this._borderWidthClass() : '',
      hasBorder && this.borderStyle() !== 'none' ? this._borderColorClass() : '',
      this._borderRadiusClass(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _actionList(value: PageHeaderActions): PageHeaderAction[] | null {
    return Array.isArray(value) ? value : null;
  }

  protected _actionHtml(value: PageHeaderActions): string {
    return typeof value === 'string' ? value : '';
  }

  protected _actionVariant(action: PageHeaderAction, index: number): NonNullable<PageHeaderAction['variant']> {
    return action.variant ?? (index === 0 ? 'default' : 'outline');
  }

  protected _handleActionClick(action: PageHeaderAction): void {
    action.onClick?.();
  }

  protected _handleBreadcrumb(crumb: PageHeaderBreadcrumb): void {
    crumb.onClick?.();
  }

  protected _isActiveTab(tab: PageHeaderTab): boolean {
    return this._activeTabValue() === tab.value;
  }

  protected _selectTab(value: string): void {
    this._internalActiveTab.set(value);
    this.tabChange.emit(value);
  }

  protected _crumbKey(crumb: PageHeaderBreadcrumb, index: number): string {
    return `${crumb.href ?? ''}-${crumb.label}-${index}`;
  }

  protected _badgeKey(badge: PageHeaderBadge, index: number): string {
    return `${badge.label}-${index}`;
  }

  protected _metaKey(item: PageHeaderMetaItem, index: number): string {
    return `${item.label}-${index}`;
  }

  protected _actionKey(action: PageHeaderAction, index: number): string {
    return `${action.href ?? ''}-${action.label}-${index}`;
  }

  private _borderStyleClass(): string {
    switch (this.borderStyle()) {
      case 'dashed':
        return 'border-dashed';
      case 'dotted':
        return 'border-dotted';
      case 'double':
        return 'border-double';
      case 'none':
        return 'border-0';
      case 'solid':
        return 'border-solid';
      default:
        return '';
    }
  }

  private _borderWidthClass(): string {
    const value = this.borderWidth();
    if (value === '0' || value === '0px') return 'border-0';
    if (value === '2px') return 'border-2';
    if (value === '4px') return 'border-4';
    if (value === '8px') return 'border-8';
    return 'border';
  }

  private _borderColorClass(): string {
    const value = this.borderColor();
    return value === 'input' || value === 'border-input' ? 'border-input' : 'border-border';
  }

  private _borderRadiusClass(): string {
    const value = this.borderRadius();
    if (!value) return '';
    if (value === '0' || value === '0px') return 'rounded-none';
    if (value === '9999px' || value === 'full') return 'rounded-full';
    if (value === '12px' || value === '0.75rem') return 'rounded-xl';
    if (value === '8px' || value === '0.5rem') return 'rounded-lg';
    return 'rounded-md';
  }
}
