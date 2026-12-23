import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  inject,
  input,
  signal,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobAction, OobLink } from '@/lib/oob';

export interface HeaderNavigationItem {
  label?: OobLink['label'];
  href?: OobLink['href'];
  external?: OobLink['external'];
  description?: OobLink['description'];
  icon?: string;
  badge?: string | number | HeaderMegaMenuBadge;
  imageUrl?: string;
  imageAlt?: string;
  name?: string;
  to?: string;
  submenu?: HeaderNavigationItem[];
  children?: HeaderNavigationItem[];
  mega?: HeaderMegaMenuPanel;
}

export interface HeaderMegaMenuBadge {
  label: string;
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
}

export interface HeaderMegaMenuSection {
  title?: string;
  description?: string;
  links?: HeaderNavigationItem[];
  layout?: 'list' | 'grid' | 'icons';
  columnSpan?: 1 | 2 | 3 | 4;
}

export interface HeaderMegaMenuFeatured {
  title: string;
  description?: string;
  imageUrl?: string;
  imageAlt?: string;
  href: string;
  cta?: { label: string; variant?: 'default' | 'outline' | 'secondary' };
  variant?: 'card' | 'promo' | 'stat';
  badge?: HeaderMegaMenuBadge;
  stat?: { value: string | number; label?: string };
}

export interface HeaderMegaMenuPanel {
  sections?: HeaderMegaMenuSection[];
  featured?: HeaderMegaMenuFeatured;
  footer?: string;
  width?: 'container' | 'full' | 'sm' | 'md' | 'lg' | 'xl';
  columns?: 1 | 2 | 3 | 4;
}

export interface HeaderLogo {
  text: string;
  href?: string;
  /** Raw inline SVG markup for an optional logo icon. */
  icon?: string;
  imageUrl?: string;
}

export interface HeaderAuthUser {
  name?: string;
  email?: string;
  role?: string;
  avatar?: string;
}

export interface HeaderAuthConfig {
  isAuthenticated: boolean;
  user?: HeaderAuthUser;
  loginPath?: string;
  signupPath?: string;
  profilePath?: string;
  adminPath?: string;
  onLogin?: () => void;
  onLogout?: () => void;
  onSignup?: () => void;
  showAdminLink?: boolean;
  actions?: OobAction[];
}

export interface HeaderNotificationConfig {
  enabled: boolean;
  count?: number;
  unreadCount?: number;
  notificationPath?: string;
  onClick?: () => void;
  onNotificationClick?: () => void;
}

/**
 * Header — responsive site navigation with logo, auth menu, notifications and mobile drawer.
 * Variants: layout `default` | `centered` | `minimal`; surface `solid` | `glass` | `floating`;
 * menuVariant `auto` | `simple` | `mega`.
 * Accessibility: semantic header/nav landmarks, menu buttons expose aria-expanded/aria-controls,
 * role=menu/menuitem dropdowns, icon-only labels, Escape and outside-click closing. Desktop
 * mega menus open on hover or keyboard focus, expose aria-haspopup/aria-expanded on the trigger,
 * render as an aria-labelledby region, close on Escape, and collapse when focus leaves the item.
 * Responsive: desktop nav hides below md; a hamburger toggles the mobile navigation panel.
 */
@Component({
  selector: 'oob-header',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmButton, HlmBadge, HlmSeparator],
  template: `
    <header
      [attr.data-layout]="layout()"
      [attr.data-surface]="surface()"
      [attr.data-menu-variant]="menuVariant()"
      [class]="_headerClass()"
    >
      <div
        [attr.data-layout]="layout()"
        [attr.data-surface]="surface()"
        class="mx-auto flex min-h-16 max-w-6xl items-center gap-4 px-4 py-3 data-[layout=centered]:min-h-24 data-[layout=centered]:flex-col data-[layout=centered]:justify-center data-[layout=centered]:gap-3 data-[surface=floating]:mt-4 data-[surface=floating]:rounded-full data-[surface=floating]:border data-[surface=floating]:border-border data-[surface=floating]:bg-background data-[surface=floating]:px-6 data-[surface=floating]:shadow"
      >
        <div
          [attr.data-layout]="layout()"
          class="flex min-w-0 items-center gap-3 data-[layout=default]:md:w-1/3 data-[layout=centered]:justify-center"
        >
          <a
            [attr.href]="_logoHref()"
            class="inline-flex min-w-0 items-center gap-2 rounded-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            @if (_logo().imageUrl; as imageUrl) {
              <img [src]="imageUrl" [alt]="_logo().text" class="h-8 w-8 rounded-md" />
            } @else if (_logo().icon; as icon) {
              <span
                class="inline-flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground"
                [innerHTML]="_safeSvg(icon)"
              ></span>
            }
            <span class="truncate text-lg font-semibold tracking-tight">{{ _logo().text }}</span>
          </a>
        </div>

        @if (layout() !== 'minimal' && _navigation().length) {
          <nav
            aria-label="Primary navigation"
            [attr.data-layout]="layout()"
            class="hidden flex-1 items-center justify-center data-[layout=centered]:w-full data-[layout=centered]:flex-none md:flex"
          >
            <ul class="relative flex items-center gap-1">
              @for (item of _navigation(); track _itemKey(item, $index)) {
                <li
                  [class]="_desktopNavItemClass(item)"
                  (mouseenter)="_openMenu(_submenuId('desktop', $index), item)"
                  (mouseleave)="_closeMenu(_submenuId('desktop', $index))"
                  (focusin)="_openMenu(_submenuId('desktop', $index), item)"
                  (focusout)="_closeMenuOnFocusOut($event, _submenuId('desktop', $index))"
                >
                  @if (_hasMenu(item)) {
                    <button
                      [id]="_menuTriggerId('desktop', $index)"
                      type="button"
                      [attr.data-menu-variant]="_menuMode(item)"
                      class="inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-haspopup]="_menuMode(item) === 'mega' ? 'true' : 'menu'"
                      [attr.aria-expanded]="_isMenuOpen(_submenuId('desktop', $index))"
                      [attr.aria-controls]="_submenuId('desktop', $index)"
                      (click)="_toggleMenu($event, _submenuId('desktop', $index))"
                    >
                      @if (item.icon) {
                        <span class="inline-flex h-4 w-4 items-center justify-center" [innerHTML]="_safeHtml(item.icon)"></span>
                      }
                      <span>{{ _itemLabel(item) }}</span>
                      @if (_badgeLabel(item.badge); as badge) {
                        <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {{ badge }}
                        </span>
                      }
                      <svg
                        class="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                    @if (_isMenuOpen(_submenuId('desktop', $index))) {
                      @if (_menuMode(item) === 'mega') {
                        <div
                          [id]="_submenuId('desktop', $index)"
                          role="region"
                          [attr.aria-labelledby]="_menuTriggerId('desktop', $index)"
                          [attr.data-width]="_megaWidth(item)"
                          class="absolute left-1/2 top-full z-50 mt-3 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-lg data-[width=full]:w-[calc(100vw-2rem)] data-[width=sm]:w-96 data-[width=md]:w-[36rem] data-[width=lg]:w-[48rem] data-[width=xl]:w-[60rem] data-[width=container]:w-[min(100vw-2rem,72rem)]"
                        >
                          <div class="grid gap-4 md:gap-6" [style.grid-template-columns]="_megaGridColumns(item)">
                            @for (section of _megaSections(item); track _sectionKey(section, $index)) {
                              <section
                                [attr.data-layout]="_sectionLayout(section)"
                                class="min-w-0"
                                [style.grid-column]="_sectionGridColumn(section)"
                              >
                                @if (section.title) {
                                  <h3 class="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    {{ section.title }}
                                  </h3>
                                }
                                @if (section.description) {
                                  <p class="mb-2 text-xs text-muted-foreground">{{ section.description }}</p>
                                }
                                @switch (_sectionLayout(section)) {
                                  @case ('icons') {
                                    <div class="grid grid-cols-3 gap-1">
                                      @for (link of section.links ?? []; track _itemKey(link, $index)) {
                                        <a
                                          [attr.href]="_itemHref(link)"
                                          [attr.target]="link.external ? '_blank' : null"
                                          [attr.rel]="link.external ? 'noopener noreferrer' : null"
                                          class="flex flex-col items-center justify-center gap-1.5 rounded-md p-3 text-center text-sm outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                          (click)="_closeAll()"
                                        >
                                          @if (link.icon) {
                                            <span class="inline-flex h-9 w-9 items-center justify-center rounded-md bg-muted text-muted-foreground" [innerHTML]="_safeHtml(link.icon)"></span>
                                          }
                                          <span class="text-xs font-medium leading-tight">{{ _itemLabel(link) }}</span>
                                          @if (_badgeLabel(link.badge); as badge) {
                                            <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{{ badge }}</span>
                                          }
                                        </a>
                                      }
                                    </div>
                                  }
                                  @case ('grid') {
                                    <div class="grid grid-cols-2 gap-1">
                                      @for (link of section.links ?? []; track _itemKey(link, $index)) {
                                        <a
                                          [attr.href]="_itemHref(link)"
                                          [attr.target]="link.external ? '_blank' : null"
                                          [attr.rel]="link.external ? 'noopener noreferrer' : null"
                                          class="block rounded-md p-2 text-sm outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                          (click)="_closeAll()"
                                        >
                                          <span class="flex items-start gap-3">
                                            @if (link.imageUrl) {
                                              <img [src]="link.imageUrl" [alt]="link.imageAlt ?? ''" class="h-10 w-10 flex-shrink-0 rounded object-cover" />
                                            } @else if (link.icon) {
                                              <span class="mt-0.5 inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" [innerHTML]="_safeHtml(link.icon)"></span>
                                            }
                                            <span class="min-w-0 flex-1">
                                              <span class="flex items-center gap-1.5">
                                                <span class="font-medium">{{ _itemLabel(link) }}</span>
                                                @if (_badgeLabel(link.badge); as badge) {
                                                  <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{{ badge }}</span>
                                                }
                                              </span>
                                              @if (link.description) {
                                                <span class="mt-0.5 block text-xs text-muted-foreground">{{ link.description }}</span>
                                              }
                                            </span>
                                          </span>
                                        </a>
                                      }
                                    </div>
                                  }
                                  @default {
                                    <ul class="space-y-0.5">
                                      @for (link of section.links ?? []; track _itemKey(link, $index)) {
                                        <li>
                                          <a
                                            [attr.href]="_itemHref(link)"
                                            [attr.target]="link.external ? '_blank' : null"
                                            [attr.rel]="link.external ? 'noopener noreferrer' : null"
                                            class="block rounded-md p-2 text-sm outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                            (click)="_closeAll()"
                                          >
                                            <span class="flex items-start gap-3">
                                              @if (link.imageUrl) {
                                                <img [src]="link.imageUrl" [alt]="link.imageAlt ?? ''" class="h-10 w-10 flex-shrink-0 rounded object-cover" />
                                              } @else if (link.icon) {
                                                <span class="mt-0.5 inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" [innerHTML]="_safeHtml(link.icon)"></span>
                                              }
                                              <span class="min-w-0 flex-1">
                                                <span class="flex items-center gap-1.5">
                                                  <span class="font-medium">{{ _itemLabel(link) }}</span>
                                                  @if (_badgeLabel(link.badge); as badge) {
                                                    <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{{ badge }}</span>
                                                  }
                                                </span>
                                                @if (link.description) {
                                                  <span class="mt-0.5 block text-xs text-muted-foreground">{{ link.description }}</span>
                                                }
                                              </span>
                                            </span>
                                          </a>
                                        </li>
                                      }
                                    </ul>
                                  }
                                }
                              </section>
                            }
                            @if (_megaFeatured(item); as featured) {
                              <a
                                [attr.href]="featured.href"
                                [attr.data-variant]="_featuredVariant(featured)"
                                class="flex min-h-40 flex-col overflow-hidden rounded-md border border-border bg-card p-3 text-card-foreground outline-none transition-colors hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring data-[variant=promo]:border-primary data-[variant=promo]:bg-primary data-[variant=promo]:text-primary-foreground data-[variant=stat]:justify-end data-[variant=stat]:bg-primary/10"
                                (click)="_closeAll()"
                              >
                                @if (featured.imageUrl && _featuredVariant(featured) === 'card') {
                                  <img [src]="featured.imageUrl" [alt]="featured.imageAlt ?? ''" class="-mx-3 -mt-3 mb-3 h-28 object-cover" />
                                }
                                @if (_featuredVariant(featured) === 'stat' && featured.stat) {
                                  <div class="text-3xl font-bold tracking-tight">{{ featured.stat.value }}</div>
                                  @if (featured.stat.label) {
                                    <div class="text-xs uppercase tracking-wide text-muted-foreground">{{ featured.stat.label }}</div>
                                  }
                                }
                                @if (featured.badge) {
                                  <span
                                    [attr.data-variant]="_featuredVariant(featured)"
                                    class="mb-2 inline-flex w-fit rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground data-[variant=promo]:bg-primary-foreground/20 data-[variant=promo]:text-primary-foreground"
                                  >
                                    {{ featured.badge.label }}
                                  </span>
                                }
                                <span class="text-sm font-semibold">{{ featured.title }}</span>
                                @if (featured.description) {
                                  <span class="mt-1 text-xs opacity-90">{{ featured.description }}</span>
                                }
                                @if (featured.cta) {
                                  <span class="mt-3 inline-flex items-center gap-1 text-xs font-medium">
                                    {{ featured.cta.label }}
                                    <span aria-hidden="true">→</span>
                                  </span>
                                }
                              </a>
                            }
                          </div>
                          @if (_megaFooter(item); as footer) {
                            <div class="mt-4 border-t border-border pt-3 text-sm" [innerHTML]="_safeHtml(footer)"></div>
                          }
                        </div>
                      } @else {
                        <div
                          [id]="_submenuId('desktop', $index)"
                          role="menu"
                          class="absolute left-0 top-full z-50 mt-2 min-w-56 rounded-xl border border-border bg-card p-2 shadow"
                        >
                          @for (sub of _submenu(item); track _itemKey(sub, $index)) {
                            <a
                              role="menuitem"
                              [attr.href]="_itemHref(sub)"
                              [attr.target]="sub.external ? '_blank' : null"
                              [attr.rel]="sub.external ? 'noopener noreferrer' : null"
                              class="flex items-start gap-2 rounded-md px-3 py-2 text-sm text-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                              (click)="_closeAll()"
                            >
                              @if (sub.icon) {
                                <span class="mt-0.5 inline-flex h-4 w-4 items-center justify-center" [innerHTML]="_safeHtml(sub.icon)"></span>
                              }
                              <span>
                                <span class="font-medium">{{ _itemLabel(sub) }}</span>
                                @if (sub.description) {
                                  <span class="mt-0.5 block text-xs text-muted-foreground">{{
                                    sub.description
                                  }}</span>
                                }
                              </span>
                            </a>
                          }
                        </div>
                      }
                    }
                  } @else {
                    <a
                      [attr.href]="_itemHref(item)"
                      [attr.target]="item.external ? '_blank' : null"
                      [attr.rel]="item.external ? 'noopener noreferrer' : null"
                      class="inline-flex items-center gap-1 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      @if (item.icon) {
                        <span class="inline-flex h-4 w-4 items-center justify-center" [innerHTML]="_safeHtml(item.icon)"></span>
                      }
                      <span>{{ _itemLabel(item) }}</span>
                      @if (_badgeLabel(item.badge); as badge) {
                        <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {{ badge }}
                        </span>
                      }
                    </a>
                  }
                </li>
              }
            </ul>
          </nav>
        }

        <div
          [attr.data-layout]="layout()"
          class="ml-auto flex items-center gap-2 data-[layout=centered]:ml-0 data-[layout=centered]:justify-center data-[layout=default]:md:w-1/3 data-[layout=default]:md:justify-end"
        >
          @if (_auth().isAuthenticated && _activeNotification()) {
            <button
              hlmBtn
              variant="ghost"
              size="icon"
              type="button"
              class="relative focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Notifications"
              (click)="_handleNotifications($event)"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M10.3 21a1.9 1.9 0 0 0 3.4 0" />
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              </svg>
              @if (_notificationCount() > 0) {
                <span
                  hlmBadge
                  variant="default"
                  class="absolute -right-1 -top-1 h-5 min-w-5 px-1 text-[10px]"
                >
                  {{ _notificationCount() }}
                  <span class="sr-only">unread notifications</span>
                </span>
              }
            </button>
          }

          @if (_auth().isAuthenticated) {
            <div class="relative">
              <button
                hlmBtn
                variant="ghost"
                size="icon"
                type="button"
                class="focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="User menu"
                aria-haspopup="menu"
                [attr.aria-expanded]="_userMenuOpen()"
                aria-controls="header-user-menu"
                (click)="_toggleUserMenu($event)"
              >
                @if (_auth().user?.avatar; as avatar) {
                  <img
                    [src]="avatar"
                    [alt]="_auth().user?.name || 'User'"
                    class="h-8 w-8 rounded-full"
                  />
                } @else if (_userInitials()) {
                  <span
                    class="inline-flex h-8 w-8 items-center justify-center rounded-full bg-muted text-sm font-semibold text-foreground"
                    >{{ _userInitials() }}</span
                  >
                } @else {
                  <svg
                    class="h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M19 21a7 7 0 0 0-14 0" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                }
              </button>

              @if (_userMenuOpen()) {
                <div
                  id="header-user-menu"
                  role="menu"
                  class="absolute right-0 top-full z-50 mt-2 min-w-56 rounded-xl border border-border bg-card p-2 shadow"
                >
                  @if (_auth().user?.name || _auth().user?.email) {
                    <div class="px-3 py-2 text-sm">
                      @if (_auth().user?.name) {
                        <div class="font-medium text-foreground">{{ _auth().user?.name }}</div>
                      }
                      @if (_auth().user?.email) {
                        <div class="text-xs text-muted-foreground">{{ _auth().user?.email }}</div>
                      }
                    </div>
                    <hlm-separator class="my-1" />
                  }

                  <a
                    role="menuitem"
                    [attr.href]="_profileHref()"
                    class="block rounded-md px-3 py-2 text-sm text-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_closeAll()"
                    >Profile</a
                  >
                  @if (_showAdminLink()) {
                    <a
                      role="menuitem"
                      [attr.href]="_adminHref()"
                      class="block rounded-md px-3 py-2 text-sm text-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_closeAll()"
                      >Admin</a
                    >
                  }
                  <hlm-separator class="my-1" />
                  <button
                    type="button"
                    role="menuitem"
                    class="block w-full rounded-md px-3 py-2 text-left text-sm text-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    (click)="_handleLogout($event)"
                  >
                    Sign out
                  </button>
                </div>
              }
            </div>
          } @else {
            <div class="flex items-center gap-2">
              <a
                hlmBtn
                variant="ghost"
                size="sm"
                [attr.href]="_loginHref()"
                (click)="_handleLogin($event)"
                >Sign in</a
              >
              <a
                hlmBtn
                size="sm"
                [attr.href]="_signupHref()"
                (click)="_handleSignup($event)"
                >Sign up</a
              >
            </div>
          }

          @if (layout() !== 'minimal' && _navigation().length) {
            <button
              hlmBtn
              variant="ghost"
              size="icon"
              type="button"
              class="md:hidden focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Toggle navigation menu"
              aria-controls="header-mobile-menu"
              [attr.aria-expanded]="_mobileOpen()"
              (click)="_toggleMobile($event)"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M4 6h16" />
                <path d="M4 12h16" />
                <path d="M4 18h16" />
              </svg>
            </button>
          }
        </div>
      </div>

      @if (_mobileOpen()) {
        <div
          id="header-mobile-menu"
          class="border-t border-border bg-background p-4 shadow md:hidden"
        >
          <nav aria-label="Mobile navigation">
            <ul class="space-y-1">
              @for (item of _navigation(); track _itemKey(item, $index)) {
                <li>
                  @if (_hasMenu(item)) {
                    <button
                      [id]="_menuTriggerId('mobile', $index)"
                      type="button"
                      class="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-haspopup]="_menuMode(item) === 'mega' ? 'true' : 'menu'"
                      [attr.aria-expanded]="_isMenuOpen(_submenuId('mobile', $index))"
                      [attr.aria-controls]="_submenuId('mobile', $index)"
                      (click)="_toggleMenu($event, _submenuId('mobile', $index))"
                    >
                      <span class="inline-flex min-w-0 items-center gap-2">
                        @if (item.icon) {
                          <span class="inline-flex h-4 w-4 items-center justify-center" [innerHTML]="_safeHtml(item.icon)"></span>
                        }
                        <span class="truncate">{{ _itemLabel(item) }}</span>
                        @if (_badgeLabel(item.badge); as badge) {
                          <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{{ badge }}</span>
                        }
                      </span>
                      <svg
                        class="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                    @if (_isMenuOpen(_submenuId('mobile', $index))) {
                      @if (_menuMode(item) === 'mega') {
                        <div
                          [id]="_submenuId('mobile', $index)"
                          role="region"
                          [attr.aria-labelledby]="_menuTriggerId('mobile', $index)"
                          class="mt-2 space-y-3 rounded-lg border border-border bg-card p-3"
                        >
                          @for (section of _megaSections(item); track _sectionKey(section, $index)) {
                            <section>
                              @if (section.title) {
                                <h3 class="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                  {{ section.title }}
                                </h3>
                              }
                              <ul class="space-y-0.5">
                                @for (link of section.links ?? []; track _itemKey(link, $index)) {
                                  <li>
                                    <a
                                      [attr.href]="_itemHref(link)"
                                      [attr.target]="link.external ? '_blank' : null"
                                      [attr.rel]="link.external ? 'noopener noreferrer' : null"
                                      class="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                      (click)="_closeAll()"
                                    >
                                      @if (link.icon) {
                                        <span class="mt-0.5 inline-flex h-4 w-4 items-center justify-center" [innerHTML]="_safeHtml(link.icon)"></span>
                                      }
                                      <span class="min-w-0 flex-1">
                                        <span class="font-medium">{{ _itemLabel(link) }}</span>
                                        @if (link.description) {
                                          <span class="block text-xs text-muted-foreground">{{ link.description }}</span>
                                        }
                                      </span>
                                      @if (_badgeLabel(link.badge); as badge) {
                                        <span class="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{{ badge }}</span>
                                      }
                                    </a>
                                  </li>
                                }
                              </ul>
                            </section>
                          }
                          @if (_megaFeatured(item); as featured) {
                            <a
                              [attr.href]="featured.href"
                              class="flex items-center gap-2 rounded-md border border-border px-2 py-2 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                              (click)="_closeAll()"
                            >
                              <span class="min-w-0 flex-1 truncate">{{ featured.title }}</span>
                              <span aria-hidden="true">→</span>
                            </a>
                          }
                        </div>
                      } @else {
                        <div
                          [id]="_submenuId('mobile', $index)"
                          role="menu"
                          class="mt-1 space-y-1 pl-3"
                        >
                          @for (sub of _submenu(item); track _itemKey(sub, $index)) {
                            <a
                              role="menuitem"
                              [attr.href]="_itemHref(sub)"
                              [attr.target]="sub.external ? '_blank' : null"
                              [attr.rel]="sub.external ? 'noopener noreferrer' : null"
                              class="block rounded-md px-3 py-2 text-sm text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                              (click)="_closeAll()"
                              >{{ _itemLabel(sub) }}</a
                            >
                          }
                        </div>
                      }
                    }
                  } @else {
                    <a
                      [attr.href]="_itemHref(item)"
                      [attr.target]="item.external ? '_blank' : null"
                      [attr.rel]="item.external ? 'noopener noreferrer' : null"
                      class="block rounded-md px-3 py-2 text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                      (click)="_closeAll()"
                      >{{ _itemLabel(item) }}</a
                    >
                  }
                </li>
              }
            </ul>
          </nav>

          @if (!_auth().isAuthenticated) {
            <hlm-separator class="my-4" />
            <div class="grid gap-2">
              <a
                hlmBtn
                variant="outline"
                [attr.href]="_loginHref()"
                (click)="_handleLogin($event)"
                >Sign in</a
              >
              <a hlmBtn [attr.href]="_signupHref()" (click)="_handleSignup($event)">Sign up</a>
            </div>
          }
        </div>
      }
    </header>
  `,
})
export class Header {
  readonly logo = input<HeaderLogo | null>(null);
  readonly navigation = input<HeaderNavigationItem[]>([]);
  readonly auth = input<HeaderAuthConfig>({
    isAuthenticated: false,
    loginPath: '/login',
    signupPath: '/signup',
    profilePath: '/profile',
    adminPath: '/admin',
  });
  readonly notifications = input<HeaderNotificationConfig | null>(null);
  readonly notification = input<HeaderNotificationConfig | null>(null);
  readonly layout = input<'default' | 'centered' | 'minimal'>('default');
  readonly surface = input<'solid' | 'glass' | 'floating'>('solid');
  readonly menuVariant = input<'auto' | 'simple' | 'mega'>('auto');
  readonly sticky = input(false);

  readonly brand = input('Acme');
  readonly brandHref = input('/');
  readonly logoUrl = input('');
  readonly links = input<OobLink[]>([
    { label: 'Home', href: '#' },
    { label: 'Features', href: '#' },
    { label: 'Pricing', href: '#' },
    { label: 'About', href: '#' },
  ]);
  readonly cta = input<OobAction | null>({ label: 'Get started', variant: 'default', href: '#' });
  readonly secondaryCta = input<OobAction | null>(null);

  protected readonly _mobileOpen = signal(false);
  protected readonly _userMenuOpen = signal(false);
  private readonly _openMenuId = signal<string | null>(null);
  private readonly _host = inject(ElementRef<HTMLElement>);
  protected readonly _san = inject(DomSanitizer);

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this._host.nativeElement.contains(event.target as Node)) {
      this._closeAll();
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this._closeAll();
  }

  protected _headerClass(): string {
    return [
      'w-full border-b border-border bg-background text-foreground',
      'data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/70 data-[surface=glass]:backdrop-blur',
      'data-[surface=floating]:border-b-0 data-[surface=floating]:bg-transparent',
      this.sticky() ? 'sticky top-0 z-50' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _logo(): HeaderLogo {
    return (
      this.logo() ?? {
        text: this.brand(),
        href: this.brandHref(),
        imageUrl: this.logoUrl() || undefined,
      }
    );
  }

  protected _logoHref(): string {
    return this._logo().href ?? '/';
  }

  protected _navigation(): HeaderNavigationItem[] {
    return this.navigation().length ? this.navigation() : (this.links() as HeaderNavigationItem[]);
  }

  protected _desktopNavItemClass(item: HeaderNavigationItem): string {
    return this._menuMode(item) === 'mega' ? 'static' : 'relative';
  }

  protected _hasMenu(item: HeaderNavigationItem): boolean {
    return this._menuMode(item) === 'mega' || this._submenu(item).length > 0;
  }

  protected _menuMode(item: HeaderNavigationItem): 'simple' | 'mega' {
    if (this.menuVariant() === 'simple') return 'simple';
    return this._megaPanel(item) ? 'mega' : 'simple';
  }

  protected _auth(): HeaderAuthConfig {
    return this.auth();
  }

  protected _activeNotification(): HeaderNotificationConfig | null {
    const value = this.notifications() ?? this.notification();
    return value?.enabled ? value : null;
  }

  protected _notificationCount(): number {
    const value = this._activeNotification();
    return Math.max(0, Number(value?.count ?? value?.unreadCount ?? 0));
  }

  protected _itemLabel(item: HeaderNavigationItem): string {
    return item.label ?? item.name ?? '';
  }

  protected _itemHref(item: HeaderNavigationItem): string {
    return item.href ?? item.to ?? '#';
  }

  protected _itemKey(item: HeaderNavigationItem, index: number): string {
    return `${this._itemHref(item)}-${this._itemLabel(item)}-${index}`;
  }

  protected _sectionKey(section: HeaderMegaMenuSection, index: number): string {
    return `${section.title ?? 'section'}-${index}`;
  }

  protected _submenu(item: HeaderNavigationItem): HeaderNavigationItem[] {
    if (item.submenu?.length) return item.submenu;
    if (this.menuVariant() === 'simple') return [];
    if (item.children?.length) return item.children;
    return item.mega?.sections?.flatMap((section) => section.links ?? []) ?? [];
  }

  protected _submenuId(scope: 'desktop' | 'mobile', index: number): string {
    return `header-${scope}-submenu-${index}`;
  }

  protected _menuTriggerId(scope: 'desktop' | 'mobile', index: number): string {
    return `header-${scope}-trigger-${index}`;
  }

  protected _isMenuOpen(id: string): boolean {
    return this._openMenuId() === id;
  }

  protected _openMenu(id: string, item: HeaderNavigationItem): void {
    if (!this._hasMenu(item)) return;
    this._userMenuOpen.set(false);
    this._openMenuId.set(id);
  }

  protected _closeMenu(id: string): void {
    if (this._openMenuId() === id) this._openMenuId.set(null);
  }

  protected _closeMenuOnFocusOut(event: FocusEvent, id: string): void {
    const next = event.relatedTarget as Node | null;
    const current = event.currentTarget as HTMLElement | null;
    if (!next || !current?.contains(next)) {
      this._closeMenu(id);
    }
  }

  protected _toggleMenu(event: Event, id: string): void {
    event.stopPropagation();
    this._userMenuOpen.set(false);
    this._openMenuId.update((current) => (current === id ? null : id));
  }

  protected _toggleUserMenu(event: Event): void {
    event.stopPropagation();
    this._openMenuId.set(null);
    this._userMenuOpen.update((open) => !open);
  }

  protected _toggleMobile(event: Event): void {
    event.stopPropagation();
    this._mobileOpen.update((open) => !open);
    this._openMenuId.set(null);
  }

  protected _closeAll(): void {
    this._openMenuId.set(null);
    this._userMenuOpen.set(false);
    this._mobileOpen.set(false);
  }

  protected _megaPanel(item: HeaderNavigationItem): HeaderMegaMenuPanel | null {
    if (this.menuVariant() === 'simple') return null;
    if (item.mega?.sections?.length || item.mega?.featured || item.mega?.footer) return item.mega;
    const nested = item.children?.length ? item.children : item.submenu ?? [];
    return nested.length
      ? {
          sections: [{ links: nested }],
          width: 'container',
          columns: nested.length > 6 ? 2 : 1,
        }
      : null;
  }

  protected _megaSections(item: HeaderNavigationItem): HeaderMegaMenuSection[] {
    return this._megaPanel(item)?.sections ?? [];
  }

  protected _megaFeatured(item: HeaderNavigationItem): HeaderMegaMenuFeatured | undefined {
    return this._megaPanel(item)?.featured;
  }

  protected _megaFooter(item: HeaderNavigationItem): string | undefined {
    return this._megaPanel(item)?.footer;
  }

  protected _megaWidth(item: HeaderNavigationItem): HeaderMegaMenuPanel['width'] {
    return this._megaPanel(item)?.width ?? 'container';
  }

  protected _megaGridColumns(item: HeaderNavigationItem): string {
    const panel = this._megaPanel(item);
    const count = panel?.columns ?? ((panel?.sections?.length ?? 0) + (panel?.featured ? 1 : 0));
    return `repeat(${Math.max(1, Math.min(count || 1, 4))}, minmax(0, 1fr))`;
  }

  protected _sectionLayout(section: HeaderMegaMenuSection): 'list' | 'grid' | 'icons' {
    return section.layout ?? 'list';
  }

  protected _sectionGridColumn(section: HeaderMegaMenuSection): string | null {
    const span = section.columnSpan ? Math.max(1, Math.min(section.columnSpan, 4)) : 1;
    return span > 1 ? `span ${span} / span ${span}` : null;
  }

  protected _featuredVariant(featured: HeaderMegaMenuFeatured): 'card' | 'promo' | 'stat' {
    return featured.variant ?? 'card';
  }

  protected _badgeLabel(badge: HeaderNavigationItem['badge'] | HeaderMegaMenuBadge | undefined): string {
    if (badge === undefined || badge === null) return '';
    return typeof badge === 'object' ? badge.label : String(badge);
  }

  protected _safeSvg(value: string | undefined) {
    return this._safeHtml(value);
  }

  protected _safeHtml(value: string | undefined) {
    return this._san.bypassSecurityTrustHtml(value ?? '');
  }

  protected _userInitials(): string {
    const name = this._auth().user?.name?.trim();
    if (!name) return '';
    return name
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('');
  }

  protected _showAdminLink(): boolean {
    const auth = this._auth();
    return auth.showAdminLink === true && auth.user?.role === 'admin';
  }

  protected _loginHref(): string {
    return this._auth().loginPath ?? '/login';
  }

  protected _signupHref(): string {
    return this._auth().signupPath ?? '/signup';
  }

  protected _profileHref(): string {
    return this._auth().profilePath ?? '/profile';
  }

  protected _adminHref(): string {
    return this._auth().adminPath ?? '/admin';
  }

  protected _handleLogin(event: Event): void {
    this._auth().onLogin?.();
    this._closeAll();
    if (!this._auth().loginPath) event.preventDefault();
  }

  protected _handleSignup(event: Event): void {
    this._auth().onSignup?.();
    this._closeAll();
    if (!this._auth().signupPath) event.preventDefault();
  }

  protected _handleLogout(event: Event): void {
    event.preventDefault();
    this._auth().onLogout?.();
    this._closeAll();
  }

  protected _handleNotifications(event: Event): void {
    const value = this._activeNotification();
    value?.onClick?.();
    value?.onNotificationClick?.();
    if (!value?.notificationPath) event.preventDefault();
  }
}
