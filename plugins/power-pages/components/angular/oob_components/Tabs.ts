/**
 * Tabs — accessible tabbed content with rich labels, badges, loading skeletons, URL sync and visual variants.
 * Variants: default, pills, underline, segmented, enclosed and card.
 * Accessibility: spartan tabs provide tablist/tab/tabpanel roles, roving focus and keyboard arrow navigation; badges, loading state
 * and the optional mobile select dropdown are labelled.
 * Responsive: horizontal tabs can collapse to a labelled native select below mobileBreakpoint, while vertical tabs stack on small
 * screens and sit beside panels from md up.
 */
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTabsImports } from '@spartan-ng/helm/tabs';
import type { OobBadge } from '@/lib/oob';

export type TabVariant = 'default' | 'pills' | 'underline' | 'segmented' | 'enclosed' | 'card';
export type TabOrientation = 'horizontal' | 'vertical';

export interface TabItem {
  value: string;
  label: string;
  /** Raw inline SVG markup for a leading icon. */
  icon?: string;
  badge?: OobBadge;
  count?: string | number;
  /** Panel content. Rendered as trusted HTML, so rich markup is supported. */
  content: string;
  disabled?: boolean;
}

let nextTabsId = 0;

@Component({
  selector: 'oob-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [...HlmTabsImports, HlmBadge, HlmSkeleton],
  template: `
    <div class="w-full max-w-4xl">
      @if (isLoading()) {
        <div aria-busy="true" aria-live="polite" [attr.data-orientation]="orientation()" class="w-full">
          <span class="sr-only">Loading tabs</span>
          <div
            [attr.data-orientation]="orientation()"
            class="flex flex-col gap-4 data-[orientation=vertical]:md:flex-row data-[orientation=vertical]:md:items-start"
          >
            <div
              aria-hidden="true"
              [attr.data-orientation]="orientation()"
              class="flex gap-2 data-[orientation=horizontal]:flex-row data-[orientation=vertical]:flex-col data-[orientation=vertical]:md:w-56"
            >
              @for (_ of _loadingItems(); track $index) {
                <div
                  hlmSkeleton
                  class="h-10 data-[orientation=horizontal]:w-24 data-[orientation=vertical]:w-full"
                  [attr.data-orientation]="orientation()"
                ></div>
              }
            </div>
            <div
              aria-hidden="true"
              hlmSkeleton
              [attr.data-orientation]="orientation()"
              class="h-40 w-full data-[orientation=vertical]:flex-1"
            ></div>
          </div>
        </div>
      } @else {
        @if (_useMobileDropdown()) {
          <div class="w-full">
            <label [for]="_selectId" class="sr-only">Choose tab</label>
            <div class="relative mb-4">
              <select
                [id]="_selectId"
                [value]="_activeValue()"
                (change)="_selectTab($event)"
                class="h-10 w-full rounded-md border border-input bg-background px-3 py-2 pr-9 text-sm text-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                @for (tab of tabs(); track tab.value) {
                  <option [value]="tab.value" [disabled]="tab.disabled ?? false">
                    {{ _optionLabel(tab) }}
                  </option>
                }
              </select>
              <span
                aria-hidden="true"
                class="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground"
              >
                ▾
              </span>
            </div>

            @if (_selectedTab(); as tab) {
              <section
                role="tabpanel"
                [attr.aria-label]="tab.label"
                [attr.data-variant]="variant()"
                class="mt-3 rounded-xl border border-border bg-card p-6 text-card-foreground data-[variant=enclosed]:mt-0 data-[variant=enclosed]:rounded-b-lg data-[variant=enclosed]:rounded-tr-lg data-[variant=enclosed]:border-t-0 data-[variant=enclosed]:bg-background data-[variant=underline]:border-transparent data-[variant=underline]:bg-transparent data-[variant=underline]:px-0"
              >
                <div class="text-sm text-muted-foreground" [innerHTML]="_safeHtml(tab.content)"></div>
              </section>
            }
          </div>
        } @else {
          <div
            hlmTabs
            [tab]="_activeValue()"
            [orientation]="orientation()"
            (tabActivated)="_tabActivated($event)"
            [attr.data-orientation]="orientation()"
            class="w-full data-[orientation=horizontal]:flex-col data-[orientation=vertical]:flex-col data-[orientation=vertical]:md:flex-row data-[orientation=vertical]:md:items-start"
          >
            <div
              hlmTabsList
              [variant]="_helmListVariant()"
              [attr.data-variant]="variant()"
              [attr.data-orientation]="orientation()"
              class="h-auto min-h-10 flex-wrap justify-start gap-1 data-[orientation=vertical]:w-full data-[orientation=vertical]:items-stretch data-[orientation=vertical]:md:w-56 data-[orientation=vertical]:md:min-w-56 data-[variant=card]:gap-2 data-[variant=card]:bg-transparent data-[variant=card]:p-0 data-[variant=enclosed]:w-full data-[variant=enclosed]:gap-1 data-[variant=enclosed]:rounded-none data-[variant=enclosed]:border-b data-[variant=enclosed]:border-border data-[variant=enclosed]:bg-transparent data-[variant=enclosed]:p-0 data-[variant=pills]:rounded-lg data-[variant=pills]:bg-muted data-[variant=pills]:p-1 data-[variant=segmented]:rounded-xl data-[variant=segmented]:bg-muted data-[variant=segmented]:p-1 data-[variant=underline]:w-full data-[variant=underline]:rounded-none data-[variant=underline]:border-b data-[variant=underline]:border-border data-[variant=underline]:bg-transparent"
            >
              @for (tab of tabs(); track tab.value) {
                <button
                  [hlmTabsTrigger]="tab.value"
                  [disabled]="tab.disabled ?? false"
                  [attr.data-variant]="variant()"
                  [attr.data-orientation]="orientation()"
                  class="min-h-9 gap-2 px-3 py-2 focus-visible:ring-2 focus-visible:ring-ring data-[orientation=vertical]:justify-start data-[variant=card]:rounded-lg data-[variant=card]:border-border data-[variant=card]:bg-background/50 data-[variant=card]:data-active:bg-card data-[variant=card]:data-active:shadow-md data-[variant=enclosed]:rounded-b-none data-[variant=enclosed]:rounded-t-lg data-[variant=enclosed]:border-border data-[variant=enclosed]:border-b-0 data-[variant=enclosed]:data-active:bg-background data-[variant=enclosed]:data-active:shadow-sm data-[variant=pills]:rounded-md data-[variant=pills]:data-active:bg-background data-[variant=pills]:data-active:shadow-sm data-[variant=segmented]:rounded-lg data-[variant=segmented]:data-active:bg-background data-[variant=segmented]:data-active:shadow-sm data-[variant=underline]:rounded-none data-[variant=underline]:border-b-2 data-[variant=underline]:border-transparent data-[variant=underline]:bg-transparent data-[variant=underline]:shadow-none data-[variant=underline]:data-active:border-primary"
                >
                  @if (tab.icon) {
                    <span
                      aria-hidden="true"
                      class="inline-flex h-4 w-4 shrink-0 items-center justify-center [&_svg]:h-4 [&_svg]:w-4"
                      [innerHTML]="_safeHtml(tab.icon)"
                    ></span>
                  }
                  <span>{{ tab.label }}</span>
                  @if (_badgeLabel(tab); as badgeLabel) {
                    <span
                      hlmBadge
                      [variant]="tab.badge?.variant ?? 'secondary'"
                      [attr.aria-label]="'Tab badge: ' + badgeLabel"
                      class="ml-1"
                    >
                      {{ badgeLabel }}
                    </span>
                  }
                </button>
              }
            </div>

            <div class="min-w-0 flex-1">
              @for (tab of tabs(); track tab.value) {
                <div
                  [hlmTabsContent]="tab.value"
                  [attr.data-variant]="variant()"
                  class="mt-3 rounded-xl border border-border bg-card p-6 text-card-foreground data-[variant=enclosed]:mt-0 data-[variant=enclosed]:rounded-b-lg data-[variant=enclosed]:rounded-tr-lg data-[variant=enclosed]:border-t-0 data-[variant=enclosed]:bg-background data-[variant=underline]:border-transparent data-[variant=underline]:bg-transparent data-[variant=underline]:px-0"
                >
                  <div class="text-sm text-muted-foreground" [innerHTML]="_safeHtml(tab.content)"></div>
                </div>
              }
            </div>
          </div>
        }
      }
    </div>
  `,
})
export class Tabs {
  readonly variant = input<TabVariant>('default');
  readonly orientation = input<TabOrientation>('horizontal');
  readonly defaultValue = input<string | undefined>(undefined);
  readonly value = input<string | undefined>(undefined);
  readonly showMobileDropdown = input(false);
  readonly mobileBreakpoint = input(768);
  readonly urlSync = input(false);
  readonly urlParam = input<string | undefined>('tab');
  readonly isLoading = input(false);
  readonly loadingTabsCount = input(3);
  readonly tabs = input<TabItem[]>([
    {
      value: 'overview',
      label: 'Overview',
      content:
        'A high-level summary of your account activity, usage and recent changes across the workspace.',
    },
    {
      value: 'analytics',
      label: 'Analytics',
      content: 'Charts and trends that show how your key metrics move over time.',
    },
    {
      value: 'settings',
      label: 'Settings',
      content: 'Manage your profile, notifications, billing and team members from one place.',
    },
  ]);

  readonly valueChange = output<string>();

  private readonly _instanceId = `oob-tabs-${nextTabsId++}`;
  protected readonly _selectId = `${this._instanceId}-select`;

  protected readonly _san = inject(DomSanitizer);
  private readonly _router = inject(Router, { optional: true });
  private readonly _route = inject(ActivatedRoute, { optional: true });
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _localValue = signal('');
  private readonly _isNarrow = signal(false);

  protected readonly _activeValue = computed(() => {
    const controlledValue = this.value();
    const requested =
      controlledValue !== undefined
        ? controlledValue
        : this._localValue() || this._urlValue() || this.defaultValue() || this.tabs()[0]?.value || '';
    return this._matchingTabValue(requested) || this._firstEnabledTabValue() || this.tabs()[0]?.value || '';
  });
  protected readonly _selectedTab = computed(() => this.tabs().find((tab) => tab.value === this._activeValue()) ?? null);
  protected readonly _helmListVariant = computed(() =>
    this.variant() === 'underline' ? 'line' : 'default',
  );
  protected readonly _loadingCount = computed(() => Math.max(1, Math.floor(this.loadingTabsCount())));
  protected readonly _loadingItems = computed(() => Array.from({ length: this._loadingCount() }));
  protected readonly _breakpoint = computed(() => {
    const value = Number(this.mobileBreakpoint());
    return Number.isFinite(value) && value > 0 ? value : 768;
  });
  protected readonly _useMobileDropdown = computed(
    () => this.showMobileDropdown() && this.orientation() === 'horizontal' && this._isNarrow(),
  );

  constructor() {
    afterNextRender(() => {
      this._updateNarrowState();
      if (typeof window !== 'undefined') {
        const onResize = () => this._updateNarrowState();
        window.addEventListener('resize', onResize);
        this._destroyRef.onDestroy(() => window.removeEventListener('resize', onResize));
      }
    });

    effect(() => {
      this._breakpoint();
      this.showMobileDropdown();
      this.orientation();
      this._updateNarrowState();
    });

    effect(() => {
      if (!this.urlSync()) return;
      const value = this._activeValue();
      if (value) this._replaceUrlParam(value);
    });
  }

  protected _badgeLabel(tab: TabItem): string {
    const label = tab.badge?.label ?? tab.count;
    return label === undefined || label === null ? '' : String(label);
  }

  protected _optionLabel(tab: TabItem): string {
    const badge = this._badgeLabel(tab);
    return badge ? `${tab.label} (${badge})` : tab.label;
  }

  protected _safeHtml(value: string | null | undefined): SafeHtml | null {
    return value ? this._san.bypassSecurityTrustHtml(value) : null;
  }

  protected _selectTab(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    this._setActive(select?.value ?? '');
  }

  protected _tabActivated(value: unknown): void {
    this._setActive(String(value ?? ''));
  }

  private _setActive(value: string): void {
    const next = this._matchingTabValue(value);
    if (!next) return;

    const previous = this._activeValue();
    this._localValue.set(next);
    if (this.urlSync()) this._replaceUrlParam(next);
    if (next !== previous) this.valueChange.emit(next);
  }

  private _matchingTabValue(value: string | null | undefined): string {
    if (!value) return '';
    return this.tabs().some((tab) => tab.value === value) ? value : '';
  }

  private _firstEnabledTabValue(): string {
    return this.tabs().find((tab) => !(tab.disabled ?? false))?.value ?? '';
  }

  private _urlValue(): string {
    if (!this.urlSync()) return '';
    return this._matchingTabValue(this._readUrlParam());
  }

  private _urlParamName(): string {
    return (this.urlParam() ?? '').trim() || 'tab';
  }

  private _readUrlParam(): string {
    const param = this._urlParamName();
    const fromLocation = this._readLocationParam(param);
    if (fromLocation) return fromLocation;
    return this._route?.snapshot.queryParamMap.get(param) ?? '';
  }

  private _readLocationParam(param: string): string {
    if (typeof window === 'undefined' || typeof URLSearchParams === 'undefined') return '';
    return new URLSearchParams(window.location.search).get(param) ?? '';
  }

  private _replaceUrlParam(value: string): void {
    if (!this.urlSync()) return;
    if (typeof window === 'undefined') return;
    const param = this._urlParamName();
    if (this._readUrlParam() === value) return;

    if (this._router) {
      try {
        void this._router
          .navigate([], {
            relativeTo: this._route ?? undefined,
            queryParams: { [param]: value },
            queryParamsHandling: 'merge',
            replaceUrl: true,
          })
          .then((updated) => {
            if (!updated) this._replaceUrlParamWithHistory(param, value);
          })
          .catch(() => this._replaceUrlParamWithHistory(param, value));
        return;
      } catch {
        // Fall through to the history API when the router is not fully configured.
      }
    }

    this._replaceUrlParamWithHistory(param, value);
  }

  private _replaceUrlParamWithHistory(param: string, value: string): void {
    if (
      typeof window === 'undefined' ||
      typeof URLSearchParams === 'undefined' ||
      typeof window.history?.replaceState !== 'function'
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    params.set(param, value);
    const query = params.toString();
    const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  }

  private _updateNarrowState(): void {
    if (typeof window === 'undefined') {
      this._isNarrow.set(false);
      return;
    }
    this._isNarrow.set(window.innerWidth < this._breakpoint());
  }
}
