/**
 * Footer — responsive site footer with logo, description, columns, socials,
 * legal links, optional newsletter signup, optional background image, and
 * variant/section styling.
 * Variants: default, minimal, bordered, centered, gradient.
 * Accessibility: footer landmark, labelled navigation regions, labelled social
 * links, visible focus rings, safe external-link target/rel attributes, and
 * contrast-safe overlays when text is rendered over a background image.
 * Responsive: single-column mobile layout that expands to multi-column grids at
 * sm/md/lg breakpoints with optional centered and containerized presentation.
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobLink } from '@/lib/oob';

export type FooterVariant = 'default' | 'minimal' | 'bordered' | 'centered' | 'gradient';
export type FooterSectionType = 'neutral' | 'branded' | 'cta' | 'muted';
export type FooterImageOverlay = 'scrim' | 'gradient' | 'bottom';

export interface FooterColumn {
  title: string;
  links: OobLink[];
}

export interface FooterLogo {
  text?: string;
  href?: string;
  icon?: string;
  imageUrl?: string;
  imageAlt?: string;
  external?: boolean;
}

export interface FooterSocial {
  label: string;
  href: string;
  icon: string;
}

export interface FooterNewsletter {
  title?: string;
  description?: string;
  placeholder?: string;
  buttonLabel?: string;
  successMessage?: string;
}

export interface FooterImage {
  src: string;
  alt: string;
  position?: 'background';
  overlay?: FooterImageOverlay;
}

const defaultColumns: FooterColumn[] = [
  {
    title: 'Product',
    links: [
      { label: 'Pages', href: '/pages' },
      { label: 'Forms', href: '/forms' },
      { label: 'Data', href: '/data' },
      { label: 'Pricing', href: '/pricing' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', href: '/about' },
      { label: 'Blog', href: '/blog' },
      { label: 'Careers', href: '/careers' },
      { label: 'Contact', href: '/contact' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { label: 'Documentation', href: '/docs' },
      { label: 'Changelog', href: '/changelog' },
      { label: 'Status', href: 'https://status.example.com', external: true },
    ],
  },
];

const defaultLegalLinks: OobLink[] = [
  { label: 'Privacy', href: '/privacy' },
  { label: 'Terms', href: '/terms' },
  { label: 'Cookies', href: '/cookies' },
];

const defaultSocialLinks: FooterSocial[] = [
  {
    label: 'X',
    href: 'https://x.com',
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M18.244 2H21.5l-7.11 8.126L22.75 22h-6.545l-5.126-6.7L5.21 22H1.95l7.604-8.69L1.5 2h6.71l4.633 6.126L18.244 2Zm-1.143 17.91h1.804L7.23 3.98H5.293L17.1 19.91Z"/></svg>',
  },
  {
    label: 'GitHub',
    href: 'https://github.com',
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.11-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.65 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.83.58A12 12 0 0 0 12 .5Z"/></svg>',
  },
  {
    label: 'LinkedIn',
    href: 'https://linkedin.com',
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.98 3.5C4.98 4.88 3.86 6 2.5 6S.02 4.88.02 3.5 1.14 1 2.5 1s2.48 1.12 2.48 2.5ZM.5 8.25h4V23h-4V8.25Zm7.25 0h3.83v2.02h.05c.53-1 1.84-2.27 3.78-2.27 4.04 0 4.79 2.66 4.79 6.12V23h-4v-7.87c0-1.88-.03-4.29-2.61-4.29-2.62 0-3.02 2.04-3.02 4.15V23h-4V8.25Z"/></svg>',
  },
];

@Component({
  selector: 'oob-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HlmButton, HlmInput, HlmSeparator],
  template: `
    <footer
      [attr.aria-label]="ariaLabel()"
      [attr.data-image]="_backgroundImage() ? 'background' : null"
      [attr.data-section]="_backgroundImage() ? null : sectionType()"
      [attr.data-variant]="variant()"
      [class.text-foreground]="!_backgroundImage()"
      [class.text-background]="_backgroundImage()"
      class="w-full data-[image=background]:relative data-[image=background]:overflow-hidden data-[section=branded]:bg-primary data-[section=branded]:text-primary-foreground data-[section=cta]:bg-secondary data-[section=cta]:text-secondary-foreground data-[section=muted]:bg-muted data-[section=neutral]:bg-background data-[variant=bordered]:border-y data-[variant=bordered]:border-border data-[variant=default]:border-t data-[variant=default]:border-border data-[variant=gradient]:section-gradient data-[variant=minimal]:border-t data-[variant=minimal]:border-border"
    >
      @if (_backgroundImage(); as bgImage) {
        <img [src]="bgImage.src" [alt]="bgImage.alt" class="absolute inset-0 h-full w-full object-cover" />
        <div class="absolute inset-0" [style.background]="_overlayBackground(bgImage.overlay)" aria-hidden="true"></div>
      }

      <div
        [attr.data-image]="_backgroundImage() ? 'background' : null"
        class="py-12 data-[image=background]:relative data-[image=background]:z-10 data-[variant=minimal]:py-6"
        [attr.data-variant]="variant()"
        [class.mx-auto]="containerized()"
        [class.max-w-6xl]="containerized()"
        [class.px-4]="containerized()"
      >
        @if (variant() === 'minimal') {
          <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            @if (_resolvedLogo(); as logo) {
              <a
                [attr.href]="logo.href ?? '/'"
                [attr.rel]="logo.external ? 'noopener noreferrer' : null"
                [attr.target]="logo.external ? '_blank' : null"
                class="inline-flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                @if (logo.imageUrl) {
                  <img
                    [src]="logo.imageUrl"
                    [alt]="logo.imageAlt ?? logo.text ?? 'Logo'"
                    class="h-8 w-auto"
                  />
                } @else if (logo.icon) {
                  <span class="flex h-8 w-8 items-center justify-center" [innerHTML]="_safeHtml(logo.icon)"></span>
                }
                @if (logo.text) {
                  <span>{{ logo.text }}</span>
                }
              </a>
            }

            @if (socialLinks().length) {
              <nav aria-label="Social links" class="flex items-center gap-2">
                @for (social of socialLinks(); track social.label) {
                  <a
                    [attr.aria-label]="social.label"
                    [attr.href]="social.href"
                    rel="noopener noreferrer"
                    target="_blank"
                    class="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border transition hover:-translate-y-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <span aria-hidden="true" [innerHTML]="_safeHtml(social.icon)"></span>
                    <span class="sr-only">{{ social.label }}</span>
                  </a>
                }
              </nav>
            }
          </div>
        } @else {
          <div
            [attr.data-variant]="variant()"
            class="grid gap-8 data-[variant=centered]:place-items-center data-[variant=centered]:text-center md:grid-cols-2 lg:grid-cols-4"
          >
            <div
              [attr.data-variant]="variant()"
              class="space-y-4 data-[variant=centered]:max-w-md lg:col-span-1"
            >
              @if (_resolvedLogo(); as logo) {
                <a
                  [attr.href]="logo.href ?? '/'"
                  [attr.rel]="logo.external ? 'noopener noreferrer' : null"
                  [attr.target]="logo.external ? '_blank' : null"
                  class="inline-flex items-center gap-2 rounded-md text-lg font-semibold tracking-tight transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  @if (logo.imageUrl) {
                    <img
                      [src]="logo.imageUrl"
                      [alt]="logo.imageAlt ?? logo.text ?? 'Logo'"
                      class="h-8 w-auto"
                    />
                  } @else if (logo.icon) {
                    <span class="flex h-8 w-8 items-center justify-center" [innerHTML]="_safeHtml(logo.icon)"></span>
                  }
                  @if (logo.text) {
                    <span>{{ logo.text }}</span>
                  }
                </a>
              }

              @if (_resolvedDescription()) {
                <p class="max-w-sm text-sm leading-relaxed opacity-80">{{ _resolvedDescription() }}</p>
              }

              @if (socialLinks().length) {
                <nav
                  [attr.data-variant]="variant()"
                  aria-label="Social links"
                  class="flex gap-3 data-[variant=centered]:justify-center"
                >
                  @for (social of socialLinks(); track social.label) {
                    <a
                      [attr.aria-label]="social.label"
                      [attr.href]="social.href"
                      rel="noopener noreferrer"
                      target="_blank"
                      class="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border transition hover:-translate-y-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    >
                      <span aria-hidden="true" [innerHTML]="_safeHtml(social.icon)"></span>
                      <span class="sr-only">{{ social.label }}</span>
                    </a>
                  }
                </nav>
              }
            </div>

            @if (showColumns()) {
              @for (col of columns(); track col.title) {
                <nav [attr.aria-label]="col.title + ' links'" class="space-y-3">
                  <h3 class="text-sm font-semibold uppercase tracking-wide">{{ col.title }}</h3>
                  <ul [attr.data-variant]="variant()" class="space-y-2 data-[variant=centered]:text-center">
                    @for (link of col.links; track link.label) {
                      <li>
                        <a
                          [attr.href]="link.href ?? '#'"
                          [attr.rel]="link.external ? 'noopener noreferrer' : null"
                          [attr.target]="link.external ? '_blank' : null"
                          class="inline-flex items-center gap-2 rounded-sm text-sm opacity-80 transition hover:opacity-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        >
                          {{ link.label }}
                        </a>
                      </li>
                    }
                  </ul>
                </nav>
              }
            }

            @if (newsletter(); as signup) {
              <div
                [attr.data-variant]="variant()"
                class="space-y-3 data-[variant=centered]:w-full data-[variant=centered]:max-w-sm"
              >
                @if (signup.title) {
                  <h3 class="text-sm font-semibold uppercase tracking-wide">{{ signup.title }}</h3>
                }
                @if (signup.description) {
                  <p class="text-sm leading-relaxed opacity-80">{{ signup.description }}</p>
                }
                @if (_newsletterSubmitted()) {
                  <p class="text-sm opacity-90">{{ signup.successMessage ?? 'Thanks for subscribing!' }}</p>
                } @else {
                  <form class="space-y-2" (submit)="_submitNewsletter($event)">
                    <label class="sr-only" for="oob-footer-newsletter">Email address</label>
                    <div class="flex flex-col gap-2 sm:flex-row">
                      <input
                        hlmInput
                        id="oob-footer-newsletter"
                        type="email"
                        required
                        [attr.placeholder]="signup.placeholder ?? 'you@example.com'"
                        class="min-w-0 flex-1 bg-background text-foreground"
                      />
                      <button hlmBtn type="submit" size="sm" class="shrink-0">
                        {{ signup.buttonLabel ?? 'Subscribe' }}
                      </button>
                    </div>
                  </form>
                }
              </div>
            }
          </div>
        }

        @if (showSeparator() && variant() !== 'minimal') {
          <hlm-separator class="my-8 opacity-60" />
        }

        <div
          [attr.data-variant]="variant()"
          class="mt-8 flex flex-col gap-3 text-sm opacity-80 data-[variant=centered]:items-center data-[variant=centered]:text-center md:flex-row md:items-center md:justify-between md:data-[variant=centered]:flex-col data-[variant=minimal]:mt-6"
        >
          <p>{{ _computedCopyright() }}</p>

          @if (showLegal() && legalLinks().length) {
            <nav aria-label="Legal links">
              <ul
                [attr.data-variant]="variant()"
                class="flex flex-wrap items-center gap-x-4 gap-y-2 data-[variant=centered]:justify-center"
              >
                @for (link of legalLinks(); track link.label) {
                  <li>
                    <a
                      [attr.href]="link.href ?? '#'"
                      [attr.rel]="link.external ? 'noopener noreferrer' : null"
                      [attr.target]="link.external ? '_blank' : null"
                      class="rounded-sm transition hover:opacity-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    >
                      {{ link.label }}
                    </a>
                  </li>
                }
              </ul>
            </nav>
          }
        </div>
      </div>
    </footer>
  `,
})
export class Footer {
  readonly variant = input<FooterVariant>('default');
  readonly sectionType = input<FooterSectionType>('neutral');
  readonly logo = input<FooterLogo | null>(null);
  readonly description = input('');
  readonly columns = input<FooterColumn[]>(defaultColumns);
  readonly legalLinks = input<OobLink[]>(defaultLegalLinks);
  readonly socialLinks = input<FooterSocial[]>(defaultSocialLinks);
  readonly newsletter = input<FooterNewsletter | null>(null);
  readonly image = input<FooterImage | null>(null);
  readonly copyright = input('© 2026 Acme Inc. All rights reserved.');
  readonly copyrightAutoYear = input(true);
  readonly showSeparator = input(true);
  readonly containerized = input(true);
  readonly showColumns = input(true);
  readonly showLegal = input(true);
  readonly ariaLabel = input('Site footer');

  /** @deprecated Use `logo.text` instead. */
  readonly brand = input('Acme');
  /** @deprecated Use `logo.imageUrl` instead. */
  readonly logoUrl = input('');
  /** @deprecated Use `description` instead. */
  readonly tagline = input('Build delightful experiences for your customers, faster.');

  protected readonly _san = inject(DomSanitizer);
  protected readonly _newsletterSubmitted = signal(false);

  protected readonly _resolvedLogo = computed<FooterLogo | null>(() => {
    const logo = this.logo();
    if (logo) return logo;
    return {
      text: this.brand(),
      href: '/',
      imageUrl: this.logoUrl(),
      imageAlt: this.brand(),
    };
  });

  protected readonly _resolvedDescription = computed(() => this.description() || this.tagline());

  protected readonly _backgroundImage = computed(() => {
    const image = this.image();
    return image?.position === 'background' ? image : null;
  });

  protected readonly _computedCopyright = computed(() => {
    const value = this.copyright();
    const year = new Date().getFullYear();
    if (value) {
      return this.copyrightAutoYear() && !value.includes(String(year)) ? `© ${year} ${value}` : value;
    }
    const logoText = this._resolvedLogo()?.text;
    return logoText ? `© ${year} ${logoText}. All rights reserved.` : `© ${year} All rights reserved.`;
  });

  protected _safeHtml(value: string | null | undefined) {
    return value ? this._san.bypassSecurityTrustHtml(value) : null;
  }

  protected _overlayBackground(overlay: FooterImageOverlay | undefined): string {
    switch (overlay ?? 'scrim') {
      case 'gradient':
        return 'linear-gradient(to right, color-mix(in oklch, var(--foreground) 85%, transparent), transparent 65%)';
      case 'bottom':
        return 'linear-gradient(to top, color-mix(in oklch, var(--foreground) 88%, transparent), color-mix(in oklch, var(--foreground) 20%, transparent) 55%, transparent)';
      case 'scrim':
      default:
        return 'color-mix(in oklch, var(--foreground) 72%, transparent)';
    }
  }

  protected _submitNewsletter(event: Event): void {
    event.preventDefault();
    this._newsletterSubmitted.set(true);
  }
}
