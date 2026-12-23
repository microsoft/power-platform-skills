/**
 * SideNav — collapsible app-shell side navigation with projected page content.
 * Variants: sidebar, floating, inset and glass; active bar or pill; compact, comfortable and spacious densities.
 * Accessibility: landmark nav, aria-current active links, labelled disclosure buttons, focus rings, Escape closes mobile drawer.
 * Responsive: persistent desktop sidebar collapses to an icon rail or off-canvas; mobile uses a hamburger, backdrop and drawer.
 */
import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmAvatarImports } from '@spartan-ng/helm/avatar';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobBadge, OobLink } from '@/lib/oob';

type BadgeVariant = NonNullable<OobBadge['variant']>;
type InlineStyle = string | Record<string, string | number | null | undefined>;

export interface SideNavSubItem extends OobLink {
  id?: string;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  badge?: OobBadge | string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  disabled?: boolean;
  onClick?: () => void;
}

export interface SideNavLinkItem extends OobLink {
  type?: 'link';
  id?: string;
  href: string;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  badge?: OobBadge | string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  disabled?: boolean;
  items?: SideNavSubItem[];
  defaultOpen?: boolean;
  onClick?: () => void;
}

export interface SideNavButtonItem {
  type: 'button';
  id?: string;
  label: string;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  badge?: OobBadge | string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  disabled?: boolean;
  onClick: () => void;
}

export interface SideNavGroupItem {
  type: 'group';
  id?: string;
  label: string;
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  items: SideNavSubItem[];
  defaultOpen?: boolean;
}

export interface SideNavSeparatorItem {
  type: 'separator';
  id?: string;
}

export type SideNavItem =
  | SideNavLinkItem
  | SideNavButtonItem
  | SideNavGroupItem
  | SideNavSeparatorItem;

export interface SideNavSection {
  id?: string;
  title?: string;
  items: SideNavItem[];
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  pinBottom?: boolean;
  className?: string;
}

export interface SideNavLogo {
  text?: string;
  href?: string;
  /** Raw inline SVG markup for an optional logo icon. */
  icon?: string;
  imageUrl?: string;
  imageAlt?: string;
}

export interface SideNavSearch {
  enabled?: boolean;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  onClick?: () => void;
  shortcut?: string;
}

export interface SideNavUserMenuItem extends OobLink {
  /** Raw inline SVG markup for an optional leading icon. */
  icon?: string;
  separator?: boolean;
  onClick?: () => void;
}

export interface SideNavUserBlock {
  name?: string;
  email?: string;
  avatarUrl?: string;
  initials?: string;
  href?: string;
  menu?: SideNavUserMenuItem[];
  status?: 'online' | 'away' | 'offline';
  onSignOut?: () => void;
  signOutLabel?: string;
}

@Component({
  selector: 'oob-side-nav',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, HlmButton, HlmBadge, HlmSeparator, ...HlmAvatarImports],
  template: `
    <div
      [attr.data-position]="position()"
      [attr.data-variant]="variant()"
      [attr.data-state]="_state()"
      [attr.data-mode]="collapseMode()"
      [attr.style]="_styleText()"
      [class]="_shellClass()"
    >
      <div class="flex items-center justify-between gap-3 border-b border-border bg-background p-3 md:hidden">
        <button
          hlmBtn
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Open navigation menu"
          aria-controls="sidenav-mobile-drawer"
          [attr.aria-expanded]="_mobileOpen()"
          class="focus-visible:ring-2 focus-visible:ring-ring"
          (click)="_setMobileOpen(true)"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M4 6h16" />
            <path d="M4 12h16" />
            <path d="M4 18h16" />
          </svg>
        </button>
        @if (logo(); as logoValue) {
          <a [attr.href]="logoValue.href ?? '#'" class="inline-flex min-w-0 items-center gap-2 rounded-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            @if (logoValue.imageUrl) {
              <img [src]="logoValue.imageUrl" [alt]="logoValue.imageAlt ?? logoValue.text ?? ''" class="h-7 w-7 rounded-md object-cover" />
            } @else if (logoValue.icon) {
              <span class="inline-flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(logoValue.icon)"></span>
            }
            @if (logoValue.text) {
              <span class="truncate text-sm font-semibold">{{ logoValue.text }}</span>
            }
          </a>
        }
        <span class="h-8 w-8" aria-hidden="true"></span>
      </div>

      @if (_mobileOpen()) {
        <button
          type="button"
          class="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm md:hidden"
          aria-label="Close navigation menu"
          (click)="_setMobileOpen(false)"
        ></button>
      }

      <aside
        id="sidenav-mobile-drawer"
        [attr.data-position]="position()"
        [attr.data-variant]="variant()"
        [attr.data-state]="_state()"
        [attr.data-mode]="collapseMode()"
        [class]="_asideClass()"
      >
        @if (_hasHeader()) {
          <div [class]="_headerClass()">
            @if (logo() || (collapseMode() !== 'none' && showHeaderTrigger())) {
              <div class="flex min-w-0 items-center justify-between gap-2">
                @if (logo(); as logoValue) {
                  <a
                    [attr.href]="logoValue.href ?? '#'"
                    class="inline-flex min-w-0 items-center gap-2 rounded-md text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    @if (logoValue.imageUrl) {
                      <img [src]="logoValue.imageUrl" [alt]="logoValue.imageAlt ?? logoValue.text ?? ''" class="h-7 w-7 shrink-0 rounded-md object-cover" />
                    } @else if (logoValue.icon) {
                      <span class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(logoValue.icon)"></span>
                    }
                    @if (logoValue.text) {
                      <span [class]="_railHiddenClass('truncate text-sm font-semibold')">{{ logoValue.text }}</span>
                    }
                  </a>
                }
                @if (collapseMode() !== 'none' && showHeaderTrigger()) {
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    [attr.aria-label]="_isCollapsed() ? 'Expand sidebar' : 'Collapse sidebar'"
                    [attr.aria-expanded]="!_isCollapsed()"
                    class="ml-auto hidden text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring md:inline-flex"
                    (click)="_toggleCollapsed()"
                  >
                    <svg class="h-4 w-4 transition-transform data-[position=right]:rotate-180" [attr.data-position]="position()" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="m15 18-6-6 6-6" />
                    </svg>
                  </button>
                  <button
                    hlmBtn
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Close navigation menu"
                    class="ml-auto text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring md:hidden"
                    (click)="_setMobileOpen(false)"
                  >
                    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                }
              </div>
            }

            @if (_searchEnabled()) {
              <div [class]="_railHiddenClass('relative')">
                @if (search()?.onClick) {
                  <button
                    type="button"
                    class="flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-sidebar-accent/40 px-3 text-xs text-sidebar-foreground/70 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_handleSearchClick()"
                  >
                    <svg class="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                      <circle cx="11" cy="11" r="8" />
                      <path d="m21 21-4.3-4.3" />
                    </svg>
                    <span class="min-w-0 flex-1 truncate text-left">{{ _searchPlaceholder() }}</span>
                    @if (search()?.shortcut) {
                      <kbd class="ml-auto hidden h-5 select-none items-center rounded border border-sidebar-border bg-sidebar px-1.5 font-mono text-[10px] font-medium text-sidebar-foreground/60 md:inline-flex">{{ search()?.shortcut }}</kbd>
                    }
                  </button>
                } @else {
                  <svg class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sidebar-foreground/60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    type="search"
                    [value]="search()?.value ?? ''"
                    [placeholder]="_searchPlaceholder()"
                    [attr.aria-label]="_searchPlaceholder()"
                    class="h-8 w-full rounded-md border border-sidebar-border bg-sidebar px-3 pl-8 text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-foreground/60 focus-visible:ring-2 focus-visible:ring-ring"
                    (input)="_handleSearchInput($any($event.target).value)"
                  />
                }
              </div>
            }

            @if (_topHtml()) {
              <div [class]="_railHiddenClass('text-sm text-sidebar-foreground/80')" [innerHTML]="_safeSvg(_topHtml())"></div>
            }
          </div>
        }

        <nav [attr.aria-label]="ariaLabel()" [class]="_contentClass()">
          @for (section of _topSections(); track _sectionKey(section, $index)) {
            @if (showSeparator() && $index > 0) {
              <hlm-separator class="my-1" />
            }
            <section [class]="_sectionClass(section)">
              @if (section.title) {
                @if (section.collapsible) {
                  <button
                    type="button"
                    class="flex w-full items-center justify-between rounded-md px-2 py-1 text-xs font-medium uppercase tracking-wide text-sidebar-foreground/60 outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-expanded]="_sectionOpen(section, $index)"
                    [attr.aria-controls]="_sectionId(section, $index)"
                    (click)="_toggleSection(section, $index)"
                  >
                    <span [class]="_railHiddenClass('truncate')">{{ section.title }}</span>
                    <svg [class]="_sectionChevronClass(section, $index)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                } @else {
                  <h2 [class]="_railHiddenClass('px-2 py-1 text-xs font-medium uppercase tracking-wide text-sidebar-foreground/60')">{{ section.title }}</h2>
                }
              }

              @if (_sectionOpen(section, $index)) {
                <ul [id]="_sectionId(section, $index)" class="space-y-1">
                  @for (item of section.items; track _itemKey(item, $index)) {
                    @switch (_itemType(item)) {
                      @case ('separator') {
                        <li class="px-2 py-1" role="none"><hlm-separator /></li>
                      }
                      @case ('button') {
                        <li>
                          <button
                            type="button"
                            [disabled]="_itemDisabled(item)"
                            [class]="_itemClass(false)"
                            (click)="_activateItem($event, item)"
                          >
                            @if (_itemIcon(item)) {
                              <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                            }
                            <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                            @if (_badgeLabel(_itemBadge(item))) {
                              <span [class]="_railHiddenClass('ml-auto')">
                                <span hlmBadge [variant]="_badgeVariant(_itemBadge(item), item)" [attr.aria-label]="_itemBadgeAria(item)" class="h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(_itemBadge(item)) }}</span>
                              </span>
                            }
                          </button>
                        </li>
                      }
                      @case ('group') {
                        <li>
                          <button
                            type="button"
                            [class]="_itemClass(false)"
                            [attr.aria-expanded]="_groupOpen(item, $index)"
                            [attr.aria-controls]="_groupId(item, $index)"
                            (click)="_toggleGroup(item, $index)"
                          >
                            @if (_itemIcon(item)) {
                              <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                            }
                            <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                            <svg [class]="_groupChevronClass(item, $index)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </button>
                          @if (_groupOpen(item, $index)) {
                            <ul [id]="_groupId(item, $index)" [class]="_subListClass()">
                              @for (sub of _subItems(item); track _subItemKey(sub, $index)) {
                                <li>
                                  <a
                                    [attr.href]="_subHref(sub)"
                                    [attr.target]="sub.external ? '_blank' : null"
                                    [attr.rel]="sub.external ? 'noopener noreferrer' : null"
                                    [attr.aria-current]="_subActive(sub) ? 'page' : null"
                                    [attr.aria-disabled]="sub.disabled ? 'true' : null"
                                    [class]="_subItemClass(_subActive(sub), sub.disabled)"
                                    (click)="_activateSubItem($event, sub)"
                                  >
                                    @if (sub.icon) {
                                      <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(sub.icon)"></span>
                                    }
                                    <span class="min-w-0 flex-1 truncate">{{ sub.label }}</span>
                                    @if (sub.external) {
                                      <svg class="h-3 w-3 opacity-60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                                        <path d="M7 17 17 7" />
                                        <path d="M7 7h10v10" />
                                      </svg>
                                    }
                                    @if (_badgeLabel(sub.badge)) {
                                      <span hlmBadge [variant]="_badgeVariant(sub.badge, sub)" [attr.aria-label]="sub.badgeAriaLabel ?? null" class="ml-auto h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(sub.badge) }}</span>
                                    }
                                  </a>
                                </li>
                              }
                            </ul>
                          }
                        </li>
                      }
                      @default {
                        <li>
                          <div class="relative">
                            <a
                              [attr.href]="_itemDisabled(item) ? null : _itemHref(item)"
                              [attr.target]="_itemExternal(item) ? '_blank' : null"
                              [attr.rel]="_itemExternal(item) ? 'noopener noreferrer' : null"
                              [attr.aria-current]="_itemActive(item) ? 'page' : null"
                              [attr.aria-disabled]="_itemDisabled(item) ? 'true' : null"
                              [class]="_itemClass(_itemActive(item))"
                              (click)="_activateItem($event, item)"
                            >
                              @if (_itemIcon(item)) {
                                <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                              }
                              <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                              @if (_itemExternal(item)) {
                                <svg [class]="_railHiddenClass('h-3 w-3 opacity-60')" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                                  <path d="M7 17 17 7" />
                                  <path d="M7 7h10v10" />
                                </svg>
                              }
                              @if (_badgeLabel(_itemBadge(item))) {
                                <span [class]="_railHiddenClass('ml-auto')">
                                  <span hlmBadge [variant]="_badgeVariant(_itemBadge(item), item)" [attr.aria-label]="_itemBadgeAria(item)" class="h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(_itemBadge(item)) }}</span>
                                </span>
                              }
                            </a>
                            @if (_subItems(item).length) {
                              <button
                                type="button"
                                [attr.aria-label]="'Toggle ' + _itemLabel(item) + ' subitems'"
                                [attr.aria-expanded]="_groupOpen(item, $index)"
                                [attr.aria-controls]="_groupId(item, $index)"
                                [class]="_itemChevronButtonClass()"
                                (click)="_toggleGroup(item, $index)"
                              >
                                <svg [class]="_groupChevronClass(item, $index)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                              @if (_groupOpen(item, $index)) {
                                <ul [id]="_groupId(item, $index)" [class]="_subListClass()">
                                  @for (sub of _subItems(item); track _subItemKey(sub, $index)) {
                                    <li>
                                      <a
                                        [attr.href]="_subHref(sub)"
                                        [attr.target]="sub.external ? '_blank' : null"
                                        [attr.rel]="sub.external ? 'noopener noreferrer' : null"
                                        [attr.aria-current]="_subActive(sub) ? 'page' : null"
                                        [attr.aria-disabled]="sub.disabled ? 'true' : null"
                                        [class]="_subItemClass(_subActive(sub), sub.disabled)"
                                        (click)="_activateSubItem($event, sub)"
                                      >
                                        @if (sub.icon) {
                                          <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(sub.icon)"></span>
                                        }
                                        <span class="min-w-0 flex-1 truncate">{{ sub.label }}</span>
                                        @if (sub.external) {
                                          <svg class="h-3 w-3 opacity-60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                                            <path d="M7 17 17 7" />
                                            <path d="M7 7h10v10" />
                                          </svg>
                                        }
                                        @if (_badgeLabel(sub.badge)) {
                                          <span hlmBadge [variant]="_badgeVariant(sub.badge, sub)" [attr.aria-label]="sub.badgeAriaLabel ?? null" class="ml-auto h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(sub.badge) }}</span>
                                        }
                                      </a>
                                    </li>
                                  }
                                </ul>
                              }
                            }
                          </div>
                        </li>
                      }
                    }
                  }
                </ul>
              }
            </section>
          }
        </nav>

        @if (_hasFooter()) {
          <div [class]="_footerClass()">
            @for (section of _bottomSections(); track _sectionKey(section, $index)) {
              <section [class]="_sectionClass(section)">
                @if (section.title) {
                  <h2 [class]="_railHiddenClass('px-2 py-1 text-xs font-medium uppercase tracking-wide text-sidebar-foreground/60')">{{ section.title }}</h2>
                }
                <ul class="space-y-1">
                  @for (item of section.items; track _itemKey(item, $index)) {
                    @switch (_itemType(item)) {
                      @case ('separator') {
                        <li class="px-2 py-1" role="none"><hlm-separator /></li>
                      }
                      @case ('button') {
                        <li>
                          <button type="button" [disabled]="_itemDisabled(item)" [class]="_itemClass(false)" (click)="_activateItem($event, item)">
                            @if (_itemIcon(item)) {
                              <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                            }
                            <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                            @if (_badgeLabel(_itemBadge(item))) {
                              <span [class]="_railHiddenClass('ml-auto')">
                                <span hlmBadge [variant]="_badgeVariant(_itemBadge(item), item)" [attr.aria-label]="_itemBadgeAria(item)" class="h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(_itemBadge(item)) }}</span>
                              </span>
                            }
                          </button>
                        </li>
                      }
                      @case ('group') {
                        <li>
                          <button type="button" [class]="_itemClass(false)" [attr.aria-expanded]="_groupOpen(item, $index)" [attr.aria-controls]="_groupId(item, $index)" (click)="_toggleGroup(item, $index)">
                            @if (_itemIcon(item)) {
                              <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                            }
                            <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                            <svg [class]="_groupChevronClass(item, $index)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                              <path d="m9 18 6-6-6-6" />
                            </svg>
                          </button>
                          @if (_groupOpen(item, $index)) {
                            <ul [id]="_groupId(item, $index)" [class]="_subListClass()">
                              @for (sub of _subItems(item); track _subItemKey(sub, $index)) {
                                <li>
                                  <a [attr.href]="_subHref(sub)" [attr.target]="sub.external ? '_blank' : null" [attr.rel]="sub.external ? 'noopener noreferrer' : null" [attr.aria-current]="_subActive(sub) ? 'page' : null" [attr.aria-disabled]="sub.disabled ? 'true' : null" [class]="_subItemClass(_subActive(sub), sub.disabled)" (click)="_activateSubItem($event, sub)">
                                    @if (sub.icon) {
                                      <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(sub.icon)"></span>
                                    }
                                    <span class="min-w-0 flex-1 truncate">{{ sub.label }}</span>
                                    @if (_badgeLabel(sub.badge)) {
                                      <span hlmBadge [variant]="_badgeVariant(sub.badge, sub)" [attr.aria-label]="sub.badgeAriaLabel ?? null" class="ml-auto h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(sub.badge) }}</span>
                                    }
                                  </a>
                                </li>
                              }
                            </ul>
                          }
                        </li>
                      }
                      @default {
                        <li>
                          <div class="relative">
                            <a [attr.href]="_itemDisabled(item) ? null : _itemHref(item)" [attr.target]="_itemExternal(item) ? '_blank' : null" [attr.rel]="_itemExternal(item) ? 'noopener noreferrer' : null" [attr.aria-current]="_itemActive(item) ? 'page' : null" [attr.aria-disabled]="_itemDisabled(item) ? 'true' : null" [class]="_itemClass(_itemActive(item))" (click)="_activateItem($event, item)">
                              @if (_itemIcon(item)) {
                                <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(_itemIcon(item))"></span>
                              }
                              <span [class]="_railHiddenClass('min-w-0 flex-1 truncate text-left')">{{ _itemLabel(item) }}</span>
                              @if (_badgeLabel(_itemBadge(item))) {
                                <span [class]="_railHiddenClass('ml-auto')">
                                  <span hlmBadge [variant]="_badgeVariant(_itemBadge(item), item)" [attr.aria-label]="_itemBadgeAria(item)" class="h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(_itemBadge(item)) }}</span>
                                </span>
                              }
                            </a>
                            @if (_subItems(item).length) {
                              <button type="button" [attr.aria-label]="'Toggle ' + _itemLabel(item) + ' subitems'" [attr.aria-expanded]="_groupOpen(item, $index)" [attr.aria-controls]="_groupId(item, $index)" [class]="_itemChevronButtonClass()" (click)="_toggleGroup(item, $index)">
                                <svg [class]="_groupChevronClass(item, $index)" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                                  <path d="m9 18 6-6-6-6" />
                                </svg>
                              </button>
                              @if (_groupOpen(item, $index)) {
                                <ul [id]="_groupId(item, $index)" [class]="_subListClass()">
                                  @for (sub of _subItems(item); track _subItemKey(sub, $index)) {
                                    <li>
                                      <a [attr.href]="_subHref(sub)" [attr.target]="sub.external ? '_blank' : null" [attr.rel]="sub.external ? 'noopener noreferrer' : null" [attr.aria-current]="_subActive(sub) ? 'page' : null" [attr.aria-disabled]="sub.disabled ? 'true' : null" [class]="_subItemClass(_subActive(sub), sub.disabled)" (click)="_activateSubItem($event, sub)">
                                        @if (sub.icon) {
                                          <span class="h-4 w-4 shrink-0 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(sub.icon)"></span>
                                        }
                                        <span class="min-w-0 flex-1 truncate">{{ sub.label }}</span>
                                        @if (_badgeLabel(sub.badge)) {
                                          <span hlmBadge [variant]="_badgeVariant(sub.badge, sub)" [attr.aria-label]="sub.badgeAriaLabel ?? null" class="ml-auto h-4 px-1.5 py-0 text-[10px]">{{ _badgeLabel(sub.badge) }}</span>
                                        }
                                      </a>
                                    </li>
                                  }
                                </ul>
                              }
                            }
                          </div>
                        </li>
                      }
                    }
                  }
                </ul>
              </section>
            }
            @if (_bottomHtml()) {
              <div [class]="_railHiddenClass('text-sm text-sidebar-foreground/80')" [innerHTML]="_safeSvg(_bottomHtml())"></div>
            }
            @if (userBlock(); as user) {
              <div class="relative">
                @if (_userHasMenu(user)) {
                  <button
                    type="button"
                    class="flex w-full items-center gap-2 rounded-md p-1.5 text-left text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="user.name ? 'Account menu for ' + user.name : 'Account menu'"
                    aria-haspopup="menu"
                    aria-controls="sidenav-user-menu"
                    [attr.aria-expanded]="_userMenuOpen()"
                    (click)="_toggleUserMenu($event)"
                  >
                    <ng-container [ngTemplateOutlet]="userTemplate"></ng-container>
                  </button>
                } @else if (user.href) {
                  <a [attr.href]="user.href" class="flex w-full items-center gap-2 rounded-md p-1.5 text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring">
                    <ng-container [ngTemplateOutlet]="userTemplate"></ng-container>
                  </a>
                } @else {
                  <div class="flex w-full items-center gap-2 p-1.5">
                    <ng-container [ngTemplateOutlet]="userTemplate"></ng-container>
                  </div>
                }

                <ng-template #userTemplate>
                  <div class="relative shrink-0">
                    <hlm-avatar size="sm">
                      @if (user.avatarUrl) {
                        <img hlmAvatarImage [src]="user.avatarUrl" [alt]="user.name ?? ''" />
                      }
                      <span hlmAvatarFallback class="text-[10px] font-medium">{{ _initials(user) }}</span>
                    </hlm-avatar>
                    @if (user.status) {
                      <span aria-hidden="true" [class]="_statusClass(user.status)"></span>
                    }
                  </div>
                  <span [class]="_railHiddenClass('flex min-w-0 flex-1 flex-col')">
                    @if (user.name) {
                      <span class="truncate text-xs font-medium leading-tight">{{ user.name }}</span>
                    }
                    @if (user.email) {
                      <span class="truncate text-[11px] leading-tight text-sidebar-foreground/60">{{ user.email }}</span>
                    }
                  </span>
                </ng-template>

                @if (_userMenuOpen()) {
                  <div id="sidenav-user-menu" role="menu" class="absolute bottom-full left-0 z-50 mb-2 min-w-56 rounded-xl border border-border bg-card p-2 text-card-foreground shadow">
                    @for (menuItem of user.menu ?? []; track _userMenuKey(menuItem, $index)) {
                      @if (menuItem.separator) {
                        <hlm-separator class="my-1" />
                      }
                      @if (menuItem.href) {
                        <a role="menuitem" [attr.href]="menuItem.href" [attr.target]="menuItem.external ? '_blank' : null" [attr.rel]="menuItem.external ? 'noopener noreferrer' : null" class="flex items-center gap-2 rounded-md px-3 py-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring" (click)="_handleUserMenu($event, menuItem)">
                          @if (menuItem.icon) {
                            <span class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(menuItem.icon)"></span>
                          }
                          <span>{{ menuItem.label }}</span>
                        </a>
                      } @else if (!menuItem.separator) {
                        <button type="button" role="menuitem" class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring" (click)="_handleUserMenu($event, menuItem)">
                          @if (menuItem.icon) {
                            <span class="h-4 w-4 [&_svg]:h-4 [&_svg]:w-4" [innerHTML]="_safeSvg(menuItem.icon)"></span>
                          }
                          <span>{{ menuItem.label }}</span>
                        </button>
                      }
                    }
                    @if (user.onSignOut) {
                      @if ((user.menu?.length ?? 0) > 0) {
                        <hlm-separator class="my-1" />
                      }
                      <button type="button" role="menuitem" class="block w-full rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring" (click)="_handleSignOut($event)">
                        {{ user.signOutLabel ?? 'Sign out' }}
                      </button>
                    }
                  </div>
                }
              </div>
            }
          </div>
        }
      </aside>

      <main [class]="_mainClass()">
        <ng-content />
      </main>
    </div>
  `,
})
export class SideNav {
  readonly logo = input<SideNavLogo | null>(null);
  readonly sections = input<SideNavSection[]>([]);
  readonly search = input<SideNavSearch | null>(null);
  readonly userBlock = input<SideNavUserBlock | null>(null);
  readonly topHtml = input('');
  readonly bottomHtml = input('');
  readonly topContent = input('', { alias: 'topContent' });
  readonly bottomContent = input('', { alias: 'bottomContent' });

  readonly pathname = input('/');
  readonly activeMatch = input<'exact' | 'prefix'>('prefix');
  readonly collapseMode = input<'none' | 'icon' | 'offcanvas'>('icon');
  readonly defaultCollapsed = input(false);
  readonly collapsed = input<boolean | null>(null);
  readonly onCollapseChange = input<((collapsed: boolean) => void) | null>(null);
  readonly disableProvider = input(false);

  readonly position = input<'left' | 'right'>('left');
  readonly variant = input<'sidebar' | 'floating' | 'inset' | 'glass'>('sidebar');
  readonly activeIndicator = input<'bar' | 'pill'>('bar');
  readonly density = input<'comfortable' | 'compact' | 'spacious'>('comfortable');

  readonly showSeparator = input(true);
  readonly showHeaderTrigger = input(true);
  readonly ariaLabel = input('Site navigation');
  readonly insetClassName = input('');
  readonly className = input('');
  readonly style = input<InlineStyle | null>(null);
  readonly headerClassName = input('');
  readonly contentClassName = input('');
  readonly sectionClassName = input('');
  readonly itemClassName = input('');
  readonly footerClassName = input('');

  protected readonly _mobileOpen = signal(false);
  protected readonly _userMenuOpen = signal(false);
  private readonly _collapsedOverride = signal<boolean | null>(null);
  private readonly _openGroups = signal<Record<string, boolean>>({});
  private readonly _openSections = signal<Record<string, boolean>>({});
  protected readonly _san = inject(DomSanitizer);

  protected readonly _topSections = computed(() => this.sections().filter((section) => !section.pinBottom));
  protected readonly _bottomSections = computed(() => this.sections().filter((section) => section.pinBottom));
  protected readonly _isCollapsed = computed(() =>
    this.collapseMode() === 'none'
      ? false
      : (this.collapsed() ?? this._collapsedOverride() ?? this.defaultCollapsed()),
  );
  protected readonly _state = computed(() => (this._isCollapsed() ? 'collapsed' : 'expanded'));

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this._setMobileOpen(false);
    this._userMenuOpen.set(false);
  }

  protected _safeSvg(value: string | undefined | null) {
    return this._san.bypassSecurityTrustHtml(value ?? '');
  }

  protected _setMobileOpen(open: boolean): void {
    this._mobileOpen.set(open);
    if (!open) this._userMenuOpen.set(false);
  }

  protected _toggleCollapsed(): void {
    if (this.collapseMode() === 'none') return;
    const next = !this._isCollapsed();
    this._collapsedOverride.set(next);
    this.onCollapseChange()?.(next);
  }

  protected _shellClass(): string {
    return [
      'relative flex min-h-svh w-full bg-background text-foreground data-[position=right]:md:flex-row-reverse',
      this.variant() === 'inset' ? 'bg-sidebar' : '',
      this.className(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _asideClass(): string {
    const collapsed = this._isCollapsed();
    const mode = this.collapseMode();
    const width =
      mode === 'offcanvas' && collapsed
        ? 'md:w-0 md:min-w-0 md:border-0 md:p-0'
        : collapsed
          ? 'md:w-16 md:min-w-16'
          : 'md:w-64 md:min-w-64';
    return [
      'fixed inset-y-0 z-50 flex w-72 flex-col border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl transition-all duration-200 md:sticky md:top-0 md:z-auto md:h-svh md:translate-x-0 md:shadow-none',
      this.position() === 'right' ? 'right-0 border-l' : 'left-0 border-r',
      this._mobileOpen()
        ? 'translate-x-0'
        : this.position() === 'right'
          ? 'translate-x-full md:translate-x-0'
          : '-translate-x-full md:translate-x-0',
      width,
      this.variant() === 'floating' || this.variant() === 'glass'
        ? 'md:m-2 md:h-[calc(100svh-1rem)] md:rounded-xl md:border md:shadow-sm'
        : '',
      this.variant() === 'glass' ? 'bg-sidebar/80 backdrop-blur supports-[backdrop-filter]:bg-sidebar/70' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _mainClass(): string {
    return [
      'min-w-0 flex-1 bg-background',
      this.variant() === 'inset' ? 'm-0 md:m-2 md:rounded-xl md:shadow-sm' : '',
      this.insetClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _headerClass(): string {
    return ['flex flex-col gap-2 border-b border-sidebar-border p-2', this.headerClassName()]
      .filter(Boolean)
      .join(' ');
  }

  protected _contentClass(): string {
    return ['min-h-0 flex-1 overflow-y-auto p-2', this.contentClassName()].filter(Boolean).join(' ');
  }

  protected _footerClass(): string {
    return ['border-t border-sidebar-border p-2', this.footerClassName()].filter(Boolean).join(' ');
  }

  protected _sectionClass(section: SideNavSection): string {
    return [this._densitySectionClass(), this.sectionClassName(), section.className].filter(Boolean).join(' ');
  }

  protected _itemClass(active: boolean): string {
    return [
      'group relative flex w-full items-center gap-2 rounded-md px-2 text-sm outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-50 disabled:pointer-events-none disabled:opacity-50',
      this._densityItemClass(),
      active
        ? this.activeIndicator() === 'pill'
          ? 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
          : 'bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:inset-y-1 before:left-0 before:w-1 before:rounded-full before:bg-primary'
        : 'text-sidebar-foreground',
      this.itemClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _subItemClass(active: boolean, disabled?: boolean): string {
    return [
      'flex w-full items-center gap-2 rounded-md px-2 text-sm outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
      this._densitySubItemClass(),
      active
        ? this.activeIndicator() === 'pill'
          ? 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
          : 'bg-sidebar-accent text-sidebar-accent-foreground'
        : 'text-sidebar-foreground/80',
      disabled ? 'pointer-events-none opacity-50' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _subListClass(): string {
    return this._railHiddenClass('ml-4 mt-1 space-y-1 border-l border-sidebar-border pl-2');
  }

  protected _railHiddenClass(value: string): string {
    return this._isCollapsed() && this.collapseMode() === 'icon' ? `${value} md:hidden` : value;
  }

  protected _itemChevronButtonClass(): string {
    return this._railHiddenClass(
      'absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-md text-sidebar-foreground/70 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
    );
  }

  protected _sectionChevronClass(section: SideNavSection, index: number): string {
    return [
      'h-3 w-3 shrink-0 transition-transform',
      this._sectionOpen(section, index) ? '' : '-rotate-90',
      this._isCollapsed() && this.collapseMode() === 'icon' ? 'md:hidden' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _groupChevronClass(item: SideNavItem, index: number): string {
    return [
      'ml-auto h-4 w-4 shrink-0 transition-transform',
      this._groupOpen(item, index) ? 'rotate-90' : '',
      this._isCollapsed() && this.collapseMode() === 'icon' ? 'md:hidden' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _hasHeader(): boolean {
    return !!(
      this.logo() ||
      (this.collapseMode() !== 'none' && this.showHeaderTrigger()) ||
      this._searchEnabled() ||
      this._topHtml()
    );
  }

  protected _hasFooter(): boolean {
    return !!(this._bottomSections().length || this._bottomHtml() || this.userBlock());
  }

  protected _topHtml(): string {
    return this.topHtml() || this.topContent();
  }

  protected _bottomHtml(): string {
    return this.bottomHtml() || this.bottomContent();
  }

  protected _searchEnabled(): boolean {
    const value = this.search();
    return !!value && value.enabled !== false;
  }

  protected _searchPlaceholder(): string {
    return this.search()?.placeholder ?? 'Search…';
  }

  protected _handleSearchClick(): void {
    this.search()?.onClick?.();
  }

  protected _handleSearchInput(value: string): void {
    this.search()?.onChange?.(value);
  }

  protected _sectionKey(section: SideNavSection, index: number): string {
    return section.id ?? section.title ?? `section-${index}`;
  }

  protected _sectionId(section: SideNavSection, index: number): string {
    return `sidenav-section-${this._slug(this._sectionKey(section, index))}`;
  }

  protected _sectionOpen(section: SideNavSection, index: number): boolean {
    const key = this._sectionKey(section, index);
    return this._openSections()[key] ?? !section.defaultCollapsed;
  }

  protected _toggleSection(section: SideNavSection, index: number): void {
    const key = this._sectionKey(section, index);
    this._openSections.update((state) => ({ ...state, [key]: !this._sectionOpen(section, index) }));
  }

  protected _itemType(item: SideNavItem): SideNavItem['type'] | 'link' {
    return item.type ?? 'link';
  }

  protected _itemKey(item: SideNavItem, index: number): string {
    if (this._itemType(item) === 'separator') return `sep-${(item as SideNavSeparatorItem).id ?? index}`;
    return (item as SideNavLinkItem | SideNavButtonItem | SideNavGroupItem).id ?? this._itemHref(item) ?? this._itemLabel(item) ?? String(index);
  }

  protected _groupId(item: SideNavItem, index: number): string {
    return `sidenav-group-${this._slug(this._itemKey(item, index))}`;
  }

  protected _subItemKey(item: SideNavSubItem, index: number): string {
    return item.id ?? item.href ?? item.label ?? String(index);
  }

  protected _itemLabel(item: SideNavItem): string {
    return 'label' in item ? item.label : '';
  }

  protected _itemHref(item: SideNavItem): string | null {
    return 'href' in item ? item.href ?? null : null;
  }

  protected _itemExternal(item: SideNavItem): boolean {
    const href = this._itemHref(item);
    return ('external' in item && item.external === true) || this._isExternal(href);
  }

  protected _itemIcon(item: SideNavItem): string | undefined {
    return 'icon' in item ? item.icon : undefined;
  }

  protected _itemBadge(item: SideNavItem): OobBadge | string | number | undefined {
    return 'badge' in item ? item.badge : undefined;
  }

  protected _itemBadgeAria(item: SideNavItem): string | null {
    return 'badgeAriaLabel' in item ? item.badgeAriaLabel ?? null : null;
  }

  protected _itemDisabled(item: SideNavItem): boolean {
    return 'disabled' in item && item.disabled === true;
  }

  protected _subItems(item: SideNavItem): SideNavSubItem[] {
    return 'items' in item && Array.isArray(item.items) ? item.items : [];
  }

  protected _itemActive(item: SideNavItem): boolean {
    return this._isActivePath(this._itemHref(item));
  }

  protected _subActive(item: SideNavSubItem): boolean {
    return this._isActivePath(item.href ?? null);
  }

  protected _subHref(item: SideNavSubItem): string | null {
    return item.disabled ? null : item.href ?? null;
  }

  protected _groupOpen(item: SideNavItem, index: number): boolean {
    const key = this._itemKey(item, index);
    const open = this._openGroups()[key];
    if (open !== undefined) return open;
    const defaultOpen = 'defaultOpen' in item ? item.defaultOpen : undefined;
    return defaultOpen ?? this._subItems(item).some((sub) => this._subActive(sub));
  }

  protected _toggleGroup(item: SideNavItem, index: number): void {
    const key = this._itemKey(item, index);
    this._openGroups.update((state) => ({ ...state, [key]: !this._groupOpen(item, index) }));
  }

  protected _activateItem(event: Event, item: SideNavItem): void {
    if (this._itemDisabled(item)) {
      event.preventDefault();
      return;
    }
    if (this._itemType(item) === 'button' || !this._itemHref(item)) event.preventDefault();
    if ('onClick' in item) item.onClick?.();
    this._setMobileOpen(false);
  }

  protected _activateSubItem(event: Event, item: SideNavSubItem): void {
    if (item.disabled) {
      event.preventDefault();
      return;
    }
    if (!item.href) event.preventDefault();
    item.onClick?.();
    this._setMobileOpen(false);
  }

  protected _badgeLabel(value: OobBadge | string | number | undefined): string {
    if (value === undefined || value === null || value === '') return '';
    return typeof value === 'object' ? value.label : String(value);
  }

  protected _badgeVariant(
    value: OobBadge | string | number | undefined,
    item?: SideNavItem | SideNavSubItem,
  ): BadgeVariant {
    if (value && typeof value === 'object') return value.variant ?? 'secondary';
    const v = item && 'badgeVariant' in item ? item.badgeVariant : undefined;
    return v ?? 'secondary';
  }

  protected _userHasMenu(user: SideNavUserBlock): boolean {
    return !!(user.menu?.length || user.onSignOut);
  }

  protected _toggleUserMenu(event: Event): void {
    event.stopPropagation();
    this._userMenuOpen.update((open) => !open);
  }

  protected _handleUserMenu(event: Event, item: SideNavUserMenuItem): void {
    if (!item.href) event.preventDefault();
    item.onClick?.();
    this._userMenuOpen.set(false);
  }

  protected _handleSignOut(event: Event): void {
    event.preventDefault();
    this.userBlock()?.onSignOut?.();
    this._userMenuOpen.set(false);
  }

  protected _userMenuKey(item: SideNavUserMenuItem, index: number): string {
    return `${item.label}-${item.href ?? ''}-${index}`;
  }

  protected _initials(user: SideNavUserBlock): string {
    if (user.initials?.trim()) return user.initials.trim();
    const name = user.name?.trim();
    if (!name) return '?';
    const parts = name.split(/\s+/);
    return parts.length === 1
      ? parts[0].slice(0, 2).toUpperCase()
      : `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
  }

  protected _statusClass(status: NonNullable<SideNavUserBlock['status']>): string {
    const color =
      status === 'online' ? 'bg-primary' : status === 'away' ? 'bg-secondary' : 'bg-muted';
    return [
      'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar',
      color,
    ].join(' ');
  }

  protected _styleText(): string | null {
    const value = this.style();
    if (!value) return null;
    if (typeof value === 'string') return value;
    return Object.entries(value)
      .filter((entry): entry is [string, string | number] => entry[1] !== null && entry[1] !== undefined)
      .map(([key, val]) => `${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}: ${val}`)
      .join('; ');
  }

  private _densityItemClass(): string {
    switch (this.density()) {
      case 'compact':
        return 'min-h-7 py-1 text-xs';
      case 'spacious':
        return 'min-h-10 py-2.5';
      default:
        return 'min-h-8 py-1.5';
    }
  }

  private _densitySubItemClass(): string {
    switch (this.density()) {
      case 'compact':
        return 'py-1 text-xs';
      case 'spacious':
        return 'py-2';
      default:
        return 'py-1.5';
    }
  }

  private _densitySectionClass(): string {
    switch (this.density()) {
      case 'compact':
        return 'py-1';
      case 'spacious':
        return 'py-3';
      default:
        return 'py-2';
    }
  }

  private _isActivePath(href: string | null): boolean {
    if (!href || this._isExternal(href)) return false;
    const item = this._normalizePath(href);
    const current = this._normalizePath(this.pathname());
    if (this.activeMatch() === 'exact' || item === '/') return item === current;
    return item === current || current.startsWith(`${item}/`);
  }

  private _normalizePath(value: string): string {
    if (!value) return '/';
    return value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;
  }

  private _isExternal(href: string | null): boolean {
    return !!href && /^(https?:|mailto:|tel:)/i.test(href);
  }

  private _slug(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  }
}

export function sidenavInitialOpen(defaultCollapsed?: boolean): boolean {
  return !defaultCollapsed;
}
