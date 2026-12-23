/**
 * EmptyState — friendly placeholder for empty lists, pages, searches, and drop zones.
 * Variants: default, compact, card, bordered, dashed, glass.
 * Accessibility: labelled region/article, optional described-by copy, real buttons/links,
 * keyboard-focus rings, disabled action handling, and decorative atmosphere hidden from AT.
 * Responsive: size maps match React sm/md/lg typography, icon, spacing, and padding breakpoints.
 */
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmButton } from '@spartan-ng/helm/button';
import {
  HlmCard,
  HlmCardContent,
  HlmCardDescription,
  HlmCardFooter,
  HlmCardHeader,
  HlmCardTitle,
} from '@spartan-ng/helm/card';
import type { OobAction } from '@/lib/oob';

export type EmptyStateVariant = 'default' | 'compact' | 'card' | 'bordered' | 'dashed' | 'glass';
export type EmptyStateBackground = 'none' | 'mesh' | 'glow';
export type EmptyStateIconTreatment = 'default' | 'ring';
export type EmptyStateSize = 'sm' | 'md' | 'lg';
export type EmptyStateAlignment = 'left' | 'center';

export interface EmptyStateAction extends OobAction {
  external?: boolean;
  size?: 'default' | 'sm' | 'lg';
  iconPosition?: 'left' | 'right';
  ariaLabel?: string;
  disabled?: boolean;
  onClick?: (action?: EmptyStateAction, event?: MouseEvent) => void;
}

export type EmptyStateInlineStyle = string | Record<string, string | number | null | undefined>;

const DEFAULT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"/></svg>';

const STANDARD_ROOT_CLASS =
  'w-full bg-background text-foreground data-[background=glow]:relative data-[background=glow]:isolate data-[background=glow]:overflow-hidden data-[background=mesh]:relative data-[background=mesh]:isolate data-[background=mesh]:overflow-hidden data-[full-height=true]:flex data-[full-height=true]:min-h-[60vh] data-[full-height=true]:items-center data-[full-height=true]:justify-center data-[alignment=center]:flex data-[alignment=center]:flex-col data-[alignment=center]:items-center data-[alignment=center]:justify-center data-[containerized=true]:container data-[containerized=true]:mx-auto data-[size=sm]:px-4 data-[size=sm]:py-6 data-[size=md]:px-6 data-[size=md]:py-10 data-[size=lg]:px-8 data-[size=lg]:py-16 data-[variant=bordered]:rounded-lg data-[variant=bordered]:border data-[variant=bordered]:border-border data-[variant=compact]:px-2 data-[variant=compact]:py-4 data-[variant=dashed]:rounded-lg data-[variant=dashed]:border-2 data-[variant=dashed]:border-dashed data-[variant=dashed]:border-border data-[variant=glass]:surface-glass data-[variant=glass]:rounded-lg data-[variant=glass]:shadow-[var(--shadow-2)]';
const CARD_ROOT_CLASS =
  'w-full bg-card text-card-foreground data-[background=glow]:relative data-[background=glow]:isolate data-[background=glow]:overflow-hidden data-[background=mesh]:relative data-[background=mesh]:isolate data-[background=mesh]:overflow-hidden data-[variant=card]:shadow-sm';
const CONTENT_CLASS =
  'data-[alignment=center]:mx-auto data-[alignment=center]:text-center data-[alignment=left]:text-left data-[size=sm]:max-w-sm data-[size=sm]:space-y-2 data-[size=md]:max-w-md data-[size=md]:space-y-3 data-[size=lg]:max-w-2xl data-[size=lg]:space-y-4';
const VISUAL_ALIGN_CLASS = 'flex items-center justify-center data-[alignment=center]:mx-auto data-[alignment=left]:mx-0';
const ICON_WRAPPER_CLASS =
  'inline-flex items-center justify-center rounded-full bg-muted text-muted-foreground data-[size=sm]:h-12 data-[size=sm]:w-12 data-[size=md]:h-16 data-[size=md]:w-16 data-[size=lg]:h-20 data-[size=lg]:w-20 data-[treatment=ring]:bg-primary/10 data-[treatment=ring]:text-primary data-[treatment=ring]:shadow-[var(--shadow-1)] data-[treatment=ring]:ring-1 data-[treatment=ring]:ring-primary/30 [&>svg]:shrink-0 data-[size=sm]:[&>svg]:h-8 data-[size=sm]:[&>svg]:w-8 data-[size=md]:[&>svg]:h-10 data-[size=md]:[&>svg]:w-10 data-[size=lg]:[&>svg]:h-12 data-[size=lg]:[&>svg]:w-12';
const TITLE_CLASS =
  'tracking-tight data-[size=sm]:text-base data-[size=sm]:font-semibold data-[size=md]:text-lg data-[size=md]:font-semibold data-[size=lg]:text-xl data-[size=lg]:font-semibold md:data-[size=md]:text-xl md:data-[size=lg]:text-2xl';
const DESCRIPTION_CLASS =
  'leading-relaxed text-muted-foreground data-[size=sm]:text-sm data-[size=md]:text-sm data-[size=lg]:text-base md:data-[size=md]:text-base md:data-[size=lg]:text-lg';
const ACTIONS_CLASS = 'flex flex-wrap items-center gap-2 pt-2 data-[alignment=center]:justify-center';

let nextEmptyStateId = 0;

function cx(...values: Array<string | null | undefined | false>): string {
  return values.filter(Boolean).join(' ');
}

@Component({
  selector: 'oob-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    HlmButton,
    HlmCard,
    HlmCardHeader,
    HlmCardTitle,
    HlmCardDescription,
    HlmCardContent,
    HlmCardFooter,
  ],
  template: `
    @if (_isCard()) {
      <article
        hlmCard
        [attr.data-variant]="variant()"
        [attr.data-size]="size()"
        [attr.data-alignment]="alignment()"
        [attr.data-background]="background()"
        [attr.aria-labelledby]="_titleId"
        [attr.aria-describedby]="_hasDescription() ? _descriptionId : null"
        [attr.style]="_styleAttr()"
        [class]="_cardRootClass()"
      >
        @if (background() !== 'none') {
          <div
            aria-hidden="true"
            [attr.data-background]="background()"
            class="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] opacity-40 data-[background=glow]:bg-glow data-[background=mesh]:bg-mesh"
          ></div>
        }

        <header
          hlmCardHeader
          [attr.data-alignment]="alignment()"
          class="p-6 data-[alignment=center]:items-center data-[alignment=center]:text-center"
        >
          <ng-container [ngTemplateOutlet]="_visual"></ng-container>
          <h3 hlmCardTitle [id]="_titleId" [attr.data-size]="size()" [class]="_titleClass()">{{ title() }}</h3>
          @if (description(); as desc) {
            <div
              hlmCardDescription
              [id]="_descriptionId"
              [attr.data-size]="size()"
              [class]="_descriptionClass()"
              [innerHTML]="_san.bypassSecurityTrustHtml(desc)"
            ></div>
          }
        </header>

        @if (topContent()) {
          <div
            hlmCardContent
            [attr.data-alignment]="alignment()"
            class="px-6 data-[alignment=center]:flex data-[alignment=center]:flex-col data-[alignment=center]:items-center"
            [innerHTML]="_san.bypassSecurityTrustHtml(topContent() ?? '')"
          ></div>
        }

        @if (actions().length || secondaryAction() || bottomContent()) {
          <footer
            hlmCardFooter
            [attr.data-alignment]="alignment()"
            [class]="_cardFooterClass()"
          >
            <ng-container [ngTemplateOutlet]="_actions"></ng-container>
            @if (bottomContent()) {
              <div [innerHTML]="_san.bypassSecurityTrustHtml(bottomContent() ?? '')"></div>
            }
          </footer>
        }
      </article>
    } @else {
      <section
        role="region"
        [attr.data-variant]="variant()"
        [attr.data-size]="size()"
        [attr.data-alignment]="alignment()"
        [attr.data-background]="background()"
        [attr.data-full-height]="fullHeight()"
        [attr.data-containerized]="containerized()"
        [attr.aria-labelledby]="_titleId"
        [attr.aria-describedby]="_hasDescription() ? _descriptionId : null"
        [attr.style]="_styleAttr()"
        [class]="_standardRootClass()"
      >
        @if (background() !== 'none') {
          <div
            aria-hidden="true"
            [attr.data-background]="background()"
            class="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] opacity-40 data-[background=glow]:bg-glow data-[background=mesh]:bg-mesh"
          ></div>
        }

        <div
          [attr.data-alignment]="alignment()"
          [attr.data-size]="size()"
          [class]="_contentClass()"
        >
          @if (topContent()) {
            <div [innerHTML]="_san.bypassSecurityTrustHtml(topContent() ?? '')"></div>
          }

          <ng-container [ngTemplateOutlet]="_visual"></ng-container>

          <div class="space-y-1.5">
            <h3 [id]="_titleId" [attr.data-size]="size()" [class]="_titleClass()">{{ title() }}</h3>
            @if (description(); as desc) {
              <div
                [id]="_descriptionId"
                [attr.data-size]="size()"
                [class]="_descriptionClass()"
                [innerHTML]="_san.bypassSecurityTrustHtml(desc)"
              ></div>
            }
          </div>

          @if (actions().length || secondaryAction()) {
            <div [attr.data-alignment]="alignment()" [class]="_actionsClass()">
              <ng-container [ngTemplateOutlet]="_actions"></ng-container>
            </div>
          }

          @if (bottomContent()) {
            <div [innerHTML]="_san.bypassSecurityTrustHtml(bottomContent() ?? '')"></div>
          }
        </div>
      </section>
    }

    <ng-template #_visual>
      @if (illustration(); as art) {
        <div [attr.data-alignment]="alignment()" [class]="_visualClass()" [innerHTML]="_san.bypassSecurityTrustHtml(art)"></div>
      } @else if (icon(); as svg) {
        <div
          [attr.data-alignment]="alignment()"
          [attr.data-size]="size()"
          [attr.data-treatment]="iconTreatment()"
          [class]="_iconWrapperClass()"
        >
          <span [class]="_iconClass()" [innerHTML]="_san.bypassSecurityTrustHtml(svg)"></span>
        </div>
      }
    </ng-template>

    <ng-template #_actions>
      @for (action of actions(); track $index) {
        @if (action.href) {
          <a
            hlmBtn
            [variant]="_actionVariant(action)"
            [size]="_actionSize(action)"
            [attr.href]="action.disabled ? null : action.href"
            [attr.target]="action.external && !action.disabled ? '_blank' : null"
            [attr.rel]="action.external && !action.disabled ? 'noopener noreferrer' : null"
            [attr.aria-label]="action.ariaLabel ?? null"
            [attr.aria-disabled]="action.disabled ? 'true' : null"
            [attr.tabindex]="action.disabled ? -1 : null"
            class="focus-visible:ring-2 focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-50"
            (click)="_handleActionClick(action, $event)"
          >
            @if (_leftIcon(action); as leftIcon) {
              <span class="mr-2 h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_san.bypassSecurityTrustHtml(leftIcon)"></span>
            }
            {{ action.label }}
            @if (_rightIcon(action); as rightIcon) {
              <span class="ml-2 h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_san.bypassSecurityTrustHtml(rightIcon)"></span>
            }
          </a>
        } @else {
          <button
            hlmBtn
            type="button"
            [variant]="_actionVariant(action)"
            [size]="_actionSize(action)"
            [disabled]="!!action.disabled"
            [attr.aria-label]="action.ariaLabel ?? null"
            class="focus-visible:ring-2 focus-visible:ring-ring"
            (click)="_handleActionClick(action, $event)"
          >
            @if (_leftIcon(action); as leftIcon) {
              <span class="mr-2 h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_san.bypassSecurityTrustHtml(leftIcon)"></span>
            }
            {{ action.label }}
            @if (_rightIcon(action); as rightIcon) {
              <span class="ml-2 h-4 w-4 [&>svg]:h-4 [&>svg]:w-4" [innerHTML]="_san.bypassSecurityTrustHtml(rightIcon)"></span>
            }
          </button>
        }
      }

      @if (secondaryAction()) {
        <div [innerHTML]="_san.bypassSecurityTrustHtml(secondaryAction() ?? '')"></div>
      }
    </ng-template>
  `,
})
export class EmptyState {
  readonly title = input('No items yet');
  readonly description = input<string | null>('Nothing here just yet. Create your first item to get started.');
  /** Raw inline SVG markup for the icon slot (kept framework-agnostic). */
  readonly icon = input<string | null>(DEFAULT_ICON);
  readonly iconClassName = input('');
  readonly illustration = input<string | null>(null);
  readonly actions = input<EmptyStateAction[]>([]);
  readonly secondaryAction = input<string | null>(null);
  readonly variant = input<EmptyStateVariant>('default');
  readonly background = input<EmptyStateBackground>('none');
  readonly iconTreatment = input<EmptyStateIconTreatment>('default');
  readonly size = input<EmptyStateSize>('md');
  readonly alignment = input<EmptyStateAlignment>('center');
  readonly fullHeight = input(false);
  readonly containerized = input(false);
  readonly className = input('');
  readonly iconWrapperClassName = input('');
  readonly titleClassName = input('');
  readonly descriptionClassName = input('');
  readonly actionsClassName = input('');
  readonly contentClassName = input('');
  readonly topContent = input<string | null>(null);
  readonly bottomContent = input<string | null>(null);
  readonly borderStyle = input<string | null>(null);
  readonly borderWidth = input<string | number | null>(null);
  readonly borderColor = input<string | null>(null);
  readonly borderRadius = input<string | number | null>(null);
  readonly padding = input<string | number | null>(null);
  readonly style = input<EmptyStateInlineStyle | null>(null);

  readonly actionClick = output<EmptyStateAction>();

  private readonly _instanceId = ++nextEmptyStateId;
  protected readonly _titleId = `empty-state-title-${this._instanceId}`;
  protected readonly _descriptionId = `empty-state-description-${this._instanceId}`;
  protected readonly _san = inject(DomSanitizer);

  protected readonly _isCard = computed(() => this.variant() === 'card');
  protected readonly _hasDescription = computed(() => !!this.description());
  protected readonly _standardRootClass = computed(() => cx(STANDARD_ROOT_CLASS, this.className()));
  protected readonly _cardRootClass = computed(() => cx(CARD_ROOT_CLASS, this.className()));
  protected readonly _contentClass = computed(() => cx(CONTENT_CLASS, this.contentClassName()));
  protected readonly _visualClass = computed(() => VISUAL_ALIGN_CLASS);
  protected readonly _iconWrapperClass = computed(() => cx(ICON_WRAPPER_CLASS, this.iconWrapperClassName()));
  protected readonly _iconClass = computed(() => cx('block text-current', this.iconClassName()));
  protected readonly _titleClass = computed(() => cx(TITLE_CLASS, this.titleClassName()));
  protected readonly _descriptionClass = computed(() => cx(DESCRIPTION_CLASS, this.descriptionClassName()));
  protected readonly _actionsClass = computed(() => cx(ACTIONS_CLASS, this.actionsClassName()));
  protected readonly _cardFooterClass = computed(() =>
    cx('flex flex-wrap gap-2 p-6 data-[alignment=center]:justify-center', this.actionsClassName()),
  );
  protected readonly _styleAttr = computed(() => {
    const declarations: string[] = [];
    const add = (property: string, value: string | number | null | undefined) => {
      if (value !== null && value !== undefined && value !== '') declarations.push(`${property}: ${value}`);
    };

    add('border-style', this.borderStyle());
    add('border-width', this.borderWidth());
    add('border-color', this.borderColor());
    add('border-radius', this.borderRadius());
    add('padding', this.padding());

    const style = this.style();
    if (typeof style === 'string') {
      if (style.trim()) declarations.push(style.trim().replace(/;$/, ''));
    } else if (style) {
      for (const [property, value] of Object.entries(style)) {
        add(property.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`), value);
      }
    }

    return declarations.length ? `${declarations.join('; ')};` : null;
  });

  protected _actionVariant(action: EmptyStateAction): NonNullable<EmptyStateAction['variant']> {
    return action.variant ?? 'default';
  }

  protected _actionSize(action: EmptyStateAction): NonNullable<EmptyStateAction['size']> {
    return action.size ?? 'default';
  }

  protected _leftIcon(action: EmptyStateAction): string | null {
    return action.icon && action.iconPosition !== 'right' ? action.icon : null;
  }

  protected _rightIcon(action: EmptyStateAction): string | null {
    return action.icon && action.iconPosition === 'right' ? action.icon : null;
  }

  protected _handleActionClick(action: EmptyStateAction, event: MouseEvent): void {
    if (action.disabled) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    action.onClick?.(action, event);
    this.actionClick.emit(action);
  }
}
