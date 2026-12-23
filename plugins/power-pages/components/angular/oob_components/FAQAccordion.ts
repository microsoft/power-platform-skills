/**
 * FAQAccordion — searchable, categorized FAQ accordion with optional helpfulness voting.
 * Variants: default, bordered, separated, card, and glass item treatments.
 * Accessibility: section heading, labelled search, aria-pressed filters/votes,
 * accordion trigger state/controls/regions via Spartan, trusted rich HTML
 * answers/footer, and announced empty state.
 * Responsive: containerized layout with adaptive header, toolbar, and grouped content spacing.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { HlmAccordionImports } from '@spartan-ng/helm/accordion';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import type { OobBadge } from '@/lib/oob';

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
  category?: string;
  keywords?: string[];
  badge?: OobBadge;
}

export interface FaqCategory {
  id: string;
  label: string;
  description?: string;
  count?: number;
}

type FaqAccordionType = 'single' | 'multiple';
type FaqAccordionVariant = 'default' | 'bordered' | 'separated' | 'card' | 'glass';
type FaqAccordionSectionType = 'neutral' | 'branded' | 'muted';
type FaqCategoryStyle = 'buttons' | 'chips';
type FaqAlignment = 'left' | 'center';
export type FaqDefaultOpen = string | string[];
type HelpfulVote = 'up' | 'down';

interface FaqGroup {
  id: string;
  label: string;
  description?: string;
  items: FaqItem[];
}

const DEFAULT_ITEMS: FaqItem[] = [
  {
    id: 'q1',
    question: 'How do I deploy my Power Pages site?',
    answer:
      'Use pac pages deploy from the CLI, or click the Deploy button in the Power Pages portal. Both push your code to the same environment.',
    category: 'deploy',
    keywords: ['pac', 'cli', 'publish'],
  },
  {
    id: 'q2',
    question: 'Can I customize the OOB components?',
    answer:
      'Yes. Open the playground, tweak the controls, and copy the generated wrapper into your site.',
    category: 'oob',
    badge: { label: 'tip', variant: 'secondary' },
  },
  {
    id: 'q3',
    question: 'What authentication providers are supported?',
    answer:
      'Microsoft Entra ID, local accounts, and any OIDC-compliant provider. See the auth setup skill for the full list.',
    category: 'auth',
  },
  {
    id: 'q4',
    question: 'How do I set up table permissions?',
    answer:
      'Use the table-permissions-architect agent in the create-site skill. It generates the YAML for each web role automatically.',
    category: 'auth',
    keywords: ['rbac', 'web roles'],
  },
];

const DEFAULT_CATEGORIES: FaqCategory[] = [
  { id: 'deploy', label: 'Deployment' },
  { id: 'oob', label: 'Components' },
  { id: 'auth', label: 'Auth & permissions' },
];

let nextFaqAccordionId = 0;

@Component({
  selector: 'oob-faq-accordion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmAccordionImports, HlmBadge, HlmButton, HlmInput],
  template: `
    <section
      [attr.aria-labelledby]="title() ? _headingId : null"
      [attr.data-alignment]="alignment()"
      [attr.data-section]="sectionType()"
      class="w-full bg-background text-foreground data-[section=branded]:bg-primary data-[section=branded]:text-primary-foreground data-[section=muted]:bg-muted data-[section=muted]:text-foreground data-[section=neutral]:bg-background data-[section=neutral]:text-foreground"
    >
      <div [class]="_containerClass()">
        @if (title() || _headerDescription()) {
          <header
            [attr.data-alignment]="alignment()"
            class="mb-6 max-w-2xl data-[alignment=center]:mx-auto data-[alignment=center]:text-center md:mb-8"
          >
            @if (title()) {
              <h2 [id]="_headingId" class="text-2xl font-bold tracking-tight md:text-3xl">
                {{ title() }}
              </h2>
            }
            @if (_headerDescription()) {
              <p
                [attr.data-alignment]="alignment()"
                class="mt-2 text-sm leading-6 text-muted-foreground data-[alignment=center]:mx-auto md:text-base"
              >
                {{ _headerDescription() }}
              </p>
            }
          </header>
        }

        @if (searchEnabled() || showCategories()) {
          <div class="mb-6 flex flex-col gap-4 md:mb-8">
            @if (searchEnabled()) {
              <div [attr.data-alignment]="alignment()" class="max-w-xl data-[alignment=center]:mx-auto">
                <label [attr.for]="_searchId" class="sr-only">Search FAQs</label>
                <div class="relative">
                  <svg
                    aria-hidden="true"
                    class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    hlmInput
                    [id]="_searchId"
                    type="search"
                    role="searchbox"
                    class="w-full pl-9 focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-controls]="_listId"
                    aria-label="Search FAQs"
                    [placeholder]="searchPlaceholder()"
                    [value]="_query()"
                    (input)="_onSearch($event)"
                  />
                </div>
              </div>
            }

            @if (showCategories() && _categories().length > 0) {
              <div
                [attr.data-alignment]="alignment()"
                class="flex flex-wrap gap-2 data-[alignment=center]:justify-center"
                aria-label="FAQ categories"
              >
                <button
                  hlmBtn
                  type="button"
                  size="sm"
                  [variant]="_categoryButtonVariant('all')"
                  [class]="_categoryButtonClass('all')"
                  [attr.aria-pressed]="_isCategoryActive('all')"
                  [attr.aria-controls]="_listId"
                  (click)="_selectCategory('all')"
                >
                  All
                </button>
                @for (category of _categories(); track category.id) {
                  <button
                    hlmBtn
                    type="button"
                    size="sm"
                    [variant]="_categoryButtonVariant(category.id)"
                    [class]="_categoryButtonClass(category.id)"
                    [attr.aria-pressed]="_isCategoryActive(category.id)"
                    [attr.aria-controls]="_listId"
                    (click)="_selectCategory(category.id)"
                  >
                    {{ category.label }}
                    @if (category.count !== undefined) {
                      <span hlmBadge variant="secondary" class="ml-1 h-4 px-1.5 text-[10px]">
                        {{ category.count }}
                      </span>
                    }
                  </button>
                }
              </div>
            }
          </div>
        }

        <div [id]="_listId">
          @if (_filteredItems().length === 0) {
            <p role="status" class="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
              {{ emptyMessage() }}
            </p>
          } @else if (groupByCategory()) {
            <div class="space-y-8">
              @for (group of _groups(); track group.id) {
                <div>
                  <h3 class="mb-2 text-lg font-semibold tracking-tight">{{ group.label }}</h3>
                  @if (group.description) {
                    <p class="mb-3 text-sm text-muted-foreground">{{ group.description }}</p>
                  }
                  <div hlmAccordion [type]="type()" class="w-full">
                    @for (item of group.items; track item.id) {
                      <div
                        hlmAccordionItem
                        [isOpened]="_isItemOpen(item.id)"
                        (openedChange)="_onItemOpenedChange(item.id, $event)"
                        [attr.data-variant]="variant()"
                        class="transition data-[variant=bordered]:rounded-lg data-[variant=bordered]:border data-[variant=bordered]:border-border data-[variant=bordered]:px-4 data-[variant=card]:mb-3 data-[variant=card]:rounded-xl data-[variant=card]:border data-[variant=card]:border-border data-[variant=card]:bg-card data-[variant=card]:px-4 data-[variant=card]:shadow-sm data-[variant=glass]:surface-glass data-[variant=glass]:mb-3 data-[variant=glass]:rounded-xl data-[variant=glass]:border data-[variant=glass]:border-border data-[variant=glass]:px-4 data-[variant=glass]:shadow-sm data-[variant=separated]:mb-3 data-[variant=separated]:rounded-lg data-[variant=separated]:border data-[variant=separated]:border-border data-[variant=separated]:px-4"
                      >
                        <hlm-accordion-trigger>
                          <span class="flex flex-1 items-center gap-2 pr-2">
                            <span>{{ item.question }}</span>
                            @if (item.badge) {
                              <span hlmBadge [variant]="item.badge.variant ?? 'secondary'">
                                {{ item.badge.label }}
                              </span>
                            }
                          </span>
                        </hlm-accordion-trigger>
                        <hlm-accordion-content>
                          <div
                            class="text-sm leading-6 text-muted-foreground"
                            [innerHTML]="_safeHtml(item.answer)"
                          ></div>
                          @if (helpfulRating()) {
                            <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
                              <span class="text-muted-foreground">
                                {{ _voteFor(item.id) ? 'Thanks for your feedback!' : helpfulPrompt() }}
                              </span>
                              <div class="flex gap-1">
                                <button
                                  hlmBtn
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  class="focus-visible:ring-2 focus-visible:ring-ring"
                                  aria-label="Mark helpful"
                                  [attr.aria-pressed]="_voteFor(item.id) === 'up'"
                                  (click)="_vote(item.id, 'up')"
                                >
                                  <svg
                                    aria-hidden="true"
                                    class="h-4 w-4"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    stroke-width="2"
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                  >
                                    <path d="M7 10v12" />
                                    <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2h0a3.13 3.13 0 0 1 3 3.88Z" />
                                  </svg>
                                </button>
                                <button
                                  hlmBtn
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  class="focus-visible:ring-2 focus-visible:ring-ring"
                                  aria-label="Mark not helpful"
                                  [attr.aria-pressed]="_voteFor(item.id) === 'down'"
                                  (click)="_vote(item.id, 'down')"
                                >
                                  <svg
                                    aria-hidden="true"
                                    class="h-4 w-4"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    stroke-width="2"
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                  >
                                    <path d="M17 14V2" />
                                    <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22h0a3.13 3.13 0 0 1-3-3.88Z" />
                                  </svg>
                                </button>
                              </div>
                            </div>
                          }
                        </hlm-accordion-content>
                      </div>
                    }
                  </div>
                </div>
              }
            </div>
          } @else {
            <div hlmAccordion [type]="type()" class="w-full">
              @for (item of _filteredItems(); track item.id) {
                <div
                  hlmAccordionItem
                  [isOpened]="_isItemOpen(item.id)"
                  (openedChange)="_onItemOpenedChange(item.id, $event)"
                  [attr.data-variant]="variant()"
                  class="transition data-[variant=bordered]:rounded-lg data-[variant=bordered]:border data-[variant=bordered]:border-border data-[variant=bordered]:px-4 data-[variant=card]:mb-3 data-[variant=card]:rounded-xl data-[variant=card]:border data-[variant=card]:border-border data-[variant=card]:bg-card data-[variant=card]:px-4 data-[variant=card]:shadow-sm data-[variant=glass]:surface-glass data-[variant=glass]:mb-3 data-[variant=glass]:rounded-xl data-[variant=glass]:border data-[variant=glass]:border-border data-[variant=glass]:px-4 data-[variant=glass]:shadow-sm data-[variant=separated]:mb-3 data-[variant=separated]:rounded-lg data-[variant=separated]:border data-[variant=separated]:border-border data-[variant=separated]:px-4"
                >
                  <hlm-accordion-trigger>
                    <span class="flex flex-1 items-center gap-2 pr-2">
                      <span>{{ item.question }}</span>
                      @if (item.badge) {
                        <span hlmBadge [variant]="item.badge.variant ?? 'secondary'">
                          {{ item.badge.label }}
                        </span>
                      }
                    </span>
                  </hlm-accordion-trigger>
                  <hlm-accordion-content>
                    <div
                      class="text-sm leading-6 text-muted-foreground"
                      [innerHTML]="_safeHtml(item.answer)"
                    ></div>
                    @if (helpfulRating()) {
                      <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
                        <span class="text-muted-foreground">
                          {{ _voteFor(item.id) ? 'Thanks for your feedback!' : helpfulPrompt() }}
                        </span>
                        <div class="flex gap-1">
                          <button
                            hlmBtn
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label="Mark helpful"
                            [attr.aria-pressed]="_voteFor(item.id) === 'up'"
                            (click)="_vote(item.id, 'up')"
                          >
                            <svg
                              aria-hidden="true"
                              class="h-4 w-4"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="2"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            >
                              <path d="M7 10v12" />
                              <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2h0a3.13 3.13 0 0 1 3 3.88Z" />
                            </svg>
                          </button>
                          <button
                            hlmBtn
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label="Mark not helpful"
                            [attr.aria-pressed]="_voteFor(item.id) === 'down'"
                            (click)="_vote(item.id, 'down')"
                          >
                            <svg
                              aria-hidden="true"
                              class="h-4 w-4"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="2"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            >
                              <path d="M17 14V2" />
                              <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22h0a3.13 3.13 0 0 1-3-3.88Z" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    }
                  </hlm-accordion-content>
                </div>
              }
            </div>
          }
        </div>

        @if (footer()) {
          <footer
            [attr.data-alignment]="alignment()"
            class="mt-8 border-t border-border pt-6 text-sm leading-6 text-muted-foreground data-[alignment=center]:text-center [&_a]:font-medium [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4"
            [innerHTML]="_safeHtml(footer())"
          ></footer>
        }
      </div>
    </section>
  `,
})
export class FAQAccordion {
  private readonly _sanitizer = inject(DomSanitizer);

  readonly title = input('Frequently asked questions');
  readonly description = input('Answers to the most common Power Pages setup questions.');
  readonly subtitle = input('');
  readonly type = input<FaqAccordionType>('single');
  readonly collapsible = input(true);
  readonly items = input<FaqItem[]>(DEFAULT_ITEMS);
  readonly searchEnabled = input(false);
  readonly searchPlaceholder = input('Search questions...');
  readonly categories = input<FaqCategory[]>(DEFAULT_CATEGORIES);
  readonly showCategories = input(true);
  readonly groupByCategory = input(false);
  readonly defaultCategory = input('');
  readonly defaultOpen = input<FaqDefaultOpen | undefined>(undefined);
  readonly helpfulRating = input(false);
  readonly helpfulPrompt = input('Was this helpful?');
  readonly footer = input<string | null>('');
  readonly emptyMessage = input('No matching questions found.');
  readonly variant = input<FaqAccordionVariant>('default');
  readonly categoryStyle = input<FaqCategoryStyle>('buttons');
  readonly alignment = input<FaqAlignment>('left');
  readonly containerized = input(false);
  readonly sectionType = input<FaqAccordionSectionType>('neutral');

  protected readonly _componentId = ++nextFaqAccordionId;
  protected readonly _headingId = `faq-accordion-heading-${this._componentId}`;
  protected readonly _searchId = `faq-accordion-search-${this._componentId}`;
  protected readonly _listId = `faq-accordion-list-${this._componentId}`;
  protected readonly _query = signal('');
  protected readonly _selectedCategory = signal<string | null>(null);
  protected readonly _votes = signal<Record<string, HelpfulVote>>({});
  private readonly _manualOpenItems = signal<Record<string, boolean> | null>(null);

  protected readonly _headerDescription = computed(() => this.description() || this.subtitle());

  protected readonly _activeCategory = computed(() => (this._selectedCategory() ?? this.defaultCategory()) || 'all');

  protected readonly _containerClass = computed(() =>
    this.containerized()
      ? 'container mx-auto w-full max-w-4xl px-4 py-12 sm:px-6 lg:px-8'
      : 'mx-auto w-full max-w-4xl py-12',
  );

  protected readonly _categories = computed<FaqCategory[]>(() => {
    const configured = this.categories();
    if (configured.length > 0) return configured;

    const seen = new Set<string>();
    return this.items()
      .filter((item) => {
        if (!item.category || seen.has(item.category)) return false;
        seen.add(item.category);
        return true;
      })
      .map((item) => ({ id: item.category ?? '', label: item.category ?? '' }));
  });

  protected readonly _filteredItems = computed(() => {
    const query = this._query().trim().toLowerCase();
    const activeCategory = this._activeCategory();

    return this.items().filter((item) => {
      if (activeCategory !== 'all' && item.category !== activeCategory) return false;
      if (!query) return true;

      const searchable = [item.question, item.answer, ...(item.keywords ?? [])].join(' ').toLowerCase();
      return searchable.includes(query);
    });
  });

  private readonly _defaultOpenItems = computed<Record<string, boolean>>(() => {
    const itemIds = new Set(this.items().map((item) => item.id));
    const defaultOpenIds = this._defaultOpenIds(this.defaultOpen());
    const ids = this.type() === 'single' ? defaultOpenIds.slice(0, 1) : defaultOpenIds;

    return ids.reduce<Record<string, boolean>>((open, id) => {
      if (itemIds.has(id)) open[id] = true;
      return open;
    }, {});
  });

  private readonly _openItems = computed(() => this._manualOpenItems() ?? this._defaultOpenItems());

  protected readonly _groups = computed<FaqGroup[]>(() => {
    const filtered = this._filteredItems();
    const groups = this._categories()
      .map((category) => ({
        ...category,
        items: filtered.filter((item) => item.category === category.id),
      }))
      .filter((group) => group.items.length > 0);

    const knownCategoryIds = new Set(this._categories().map((category) => category.id));
    const orphan = filtered.filter((item) => !item.category || !knownCategoryIds.has(item.category));
    if (orphan.length > 0) {
      groups.push({ id: 'other', label: 'Other', items: orphan });
    }

    return groups;
  });

  protected _onSearch(event: Event): void {
    this._query.set((event.target as HTMLInputElement).value);
  }

  protected _selectCategory(categoryId: string): void {
    this._selectedCategory.set(categoryId);
  }

  protected _isCategoryActive(categoryId: string): boolean {
    const activeCategory = this._activeCategory();
    return activeCategory === categoryId || (categoryId === 'all' && activeCategory === '');
  }

  protected _categoryButtonVariant(categoryId: string): 'default' | 'outline' | 'ghost' {
    if (this.categoryStyle() === 'chips') return 'ghost';
    return this._isCategoryActive(categoryId) ? 'default' : 'outline';
  }

  protected _categoryButtonClass(categoryId: string): string {
    if (this.categoryStyle() !== 'chips') {
      return 'focus-visible:ring-2 focus-visible:ring-ring';
    }

    return this._isCategoryActive(categoryId)
      ? 'rounded-full bg-primary text-primary-foreground hover:bg-primary focus-visible:ring-2 focus-visible:ring-ring'
      : 'rounded-full bg-muted text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
  }

  protected _isItemOpen(itemId: string): boolean {
    const openItems = this._openItems();
    if (this.type() === 'multiple') return openItems[itemId] === true;

    const firstOpenId = Object.keys(openItems).find((id) => openItems[id]);
    return firstOpenId === itemId;
  }

  protected _onItemOpenedChange(itemId: string, opened: unknown): void {
    const isOpen = opened === true;

    this._manualOpenItems.update((current) => {
      const openItems = current ?? this._openItems();

      if (isOpen) {
        return this.type() === 'single' ? { [itemId]: true } : { ...openItems, [itemId]: true };
      }

      if (this.type() === 'single' && !this.collapsible() && openItems[itemId]) {
        return openItems;
      }

      const next = { ...openItems };
      delete next[itemId];
      return next;
    });
  }

  protected _vote(itemId: string, vote: HelpfulVote): void {
    this._votes.update((votes) => ({ ...votes, [itemId]: vote }));
  }

  protected _voteFor(itemId: string): HelpfulVote | null {
    return this._votes()[itemId] ?? null;
  }

  protected _safeHtml(value: string | null | undefined): SafeHtml | null {
    return value ? this._sanitizer.bypassSecurityTrustHtml(value) : null;
  }

  private _defaultOpenIds(defaultOpen: FaqDefaultOpen | null | undefined): string[] {
    const entries = Array.isArray(defaultOpen) ? defaultOpen : defaultOpen ? [defaultOpen] : [];
    const visibleItems = this._filteredItems();
    const firstVisibleId = visibleItems[0]?.id;
    const ids: string[] = [];

    for (const entry of entries) {
      const value = entry.trim();
      if (!value) continue;

      if (value === 'all') {
        if (this.type() === 'multiple') {
          ids.push(...visibleItems.map((item) => item.id));
        } else if (firstVisibleId) {
          ids.push(firstVisibleId);
        }
        continue;
      }

      if (value === 'first') {
        if (firstVisibleId) ids.push(firstVisibleId);
        continue;
      }

      ids.push(value);
    }

    return [...new Set(ids)];
  }
}
