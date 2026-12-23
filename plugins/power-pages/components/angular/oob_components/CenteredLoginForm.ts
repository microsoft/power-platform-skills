/** CenteredLoginForm — full-height centered authentication card with sign-in/register tabs, optional logo, social providers, glow/image backgrounds, and a glass surface. Variants: defaultTab (`signin`, `register`), surface (`default`, `glass`), background (`none`, `glow`), image background, and headerAccent (`none`, `gradient`). Accessibility: named forms, tablist semantics, labelled required controls, validation alerts, password visibility toggles with pressed state, and visible focus rings. Responsive: full-height centered shell with compact mobile padding and a `sm` card width cap. */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
  type OnChanges,
  type SimpleChanges,
} from '@angular/core';
import { NgStyle } from '@angular/common';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  type AbstractControl,
} from '@angular/forms';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobLink } from '@/lib/oob';

export type CenteredLoginFormTab = 'signin' | 'register';
export type CenteredLoginFormSurface = 'default' | 'glass';
export type CenteredLoginFormBackground = 'none' | 'glow';
export type CenteredLoginFormHeaderAccent = 'none' | 'gradient';
export type CenteredLoginFormImageOverlay = 'scrim' | 'gradient' | 'bottom';
export type CenteredLoginFormIcon = 'building' | 'github' | 'mail' | 'user';
export type CenteredLoginFormStyle = Record<string, string | number | null | undefined>;

type TextControl = FormControl<string>;
type BooleanControl = FormControl<boolean>;

export interface CenteredLoginFormLogo {
  label?: string;
  icon?: CenteredLoginFormIcon;
}

export interface CenteredLoginSocialProvider extends OobLink {
  name?: string;
  icon?: CenteredLoginFormIcon;
  onClick?: () => void;
}

export interface CenteredLoginFormImage {
  src: string;
  alt: string;
  position?: 'background';
  overlay?: CenteredLoginFormImageOverlay;
}

export interface CenteredLoginSubmit {
  email: string;
  password: string;
}

export interface CenteredRegisterSubmit {
  fullName: string;
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
  address?: string;
  agreeToTerms: boolean;
}

let nextCenteredLoginFormId = 0;

@Component({
  selector: 'oob-centered-login-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgStyle, ReactiveFormsModule, HlmButton, HlmCard, HlmInput, HlmLabel, HlmSeparator],
  template: `
    <section
      [ngStyle]="style()"
      [attr.data-variant]="_activeTab()"
      class="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-background p-6 text-foreground sm:p-10"
    >
      @if (_backgroundImage(); as image) {
        <img [src]="image.src" [alt]="image.alt" class="absolute inset-0 h-full w-full object-cover" />
        <div [class]="_overlayClass(image.overlay)" aria-hidden="true"></div>
      } @else if (background() === 'glow') {
        <div class="pointer-events-none absolute inset-0 bg-glow" aria-hidden="true"></div>
      }

      <div class="relative z-10 w-full max-w-md">
        <section hlmCard [attr.data-surface]="_effectiveSurface()" [class]="_cardClass()">
          @if (showLogo()) {
            <header class="space-y-4 px-6 pt-6 text-center">
              <div class="flex justify-center">
                <div class="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
                  @switch (_logoIcon()) {
                    @case ('mail') {
                      <svg aria-hidden="true" class="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="20" height="16" x="2" y="4" rx="2" />
                        <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                      </svg>
                    }
                    @case ('user') {
                      <svg aria-hidden="true" class="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                        <circle cx="12" cy="7" r="4" />
                      </svg>
                    }
                    @default {
                      <svg aria-hidden="true" class="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 21h18" />
                        <path d="M5 21V7l8-4v18" />
                        <path d="M19 21V11l-6-4" />
                        <path d="M9 9v.01M9 12v.01M9 15v.01M9 18v.01" />
                      </svg>
                    }
                  }
                  <span class="sr-only">{{ _logoLabel() }}</span>
                </div>
              </div>
            </header>
          }

          <div class="px-6 pb-6 pt-6">
            <div role="tablist" aria-label="Authentication options" class="mb-6 grid grid-cols-2 rounded-lg bg-muted p-1">
              <button type="button" role="tab" [id]="_inputId('tab-signin')" [attr.aria-controls]="_inputId('panel-signin')" [attr.aria-selected]="_activeTab() === 'signin' ? 'true' : 'false'" [class]="_tabClass('signin')" (click)="setActiveTab('signin')">Sign in</button>
              <button type="button" role="tab" [id]="_inputId('tab-register')" [attr.aria-controls]="_inputId('panel-register')" [attr.aria-selected]="_activeTab() === 'register' ? 'true' : 'false'" [class]="_tabClass('register')" (click)="setActiveTab('register')">Create account</button>
            </div>

            @if (_activeTab() === 'signin') {
              <div role="tabpanel" [id]="_inputId('panel-signin')" [attr.aria-labelledby]="_inputId('tab-signin')" class="space-y-4">
                <div class="text-center">
                  <h2 [attr.data-accent]="headerAccent()" class="text-2xl font-semibold tracking-tight data-[accent=gradient]:text-gradient">{{ title() }}</h2>
                  <p class="mt-2 text-sm text-muted-foreground">{{ subtitle() }}</p>
                </div>

                @if (_socialProviders().length) {
                  <div class="flex flex-col gap-2">
                    @for (provider of _socialProviders(); track provider.id) {
                      <button hlmBtn variant="outline" type="button" class="w-full gap-2 focus-visible:ring-2 focus-visible:ring-ring" [attr.aria-label]="'Continue with ' + provider.label" (click)="onSocialClick(provider)">
                        @switch (provider.icon) {
                          @case ('github') {
                            <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.44 9.8 8.21 11.39.6.11.79-.26.79-.58v-2.03c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.21.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23.96-.27 1.98-.4 3-.4s2.04.13 3 .4c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.8 5.63-5.47 5.93.43.37.81 1.1.81 2.22v3.29c0 .32.19.7.8.58A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12Z" />
                            </svg>
                          }
                          @case ('mail') {
                            <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                              <rect width="20" height="16" x="2" y="4" rx="2" />
                              <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                            </svg>
                          }
                          @default {
                            <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                              <path d="M3 21h18" />
                              <path d="M5 21V7l8-4v18" />
                              <path d="M19 21V11l-6-4" />
                              <path d="M9 9v.01M9 12v.01M9 15v.01M9 18v.01" />
                            </svg>
                          }
                        }
                        <span>{{ provider.label }}</span>
                      </button>
                    }
                  </div>
                }

                <div class="relative py-1">
                  <div class="absolute inset-x-0 top-1/2 flex -translate-y-1/2 items-center" aria-hidden="true"><hlm-separator class="w-full" /></div>
                  <div class="relative flex justify-center text-xs uppercase">
                    <span [attr.data-surface]="_effectiveSurface()" class="bg-card px-2 text-muted-foreground data-[surface=glass]:bg-background">Or continue with</span>
                  </div>
                </div>

                <form [formGroup]="signinForm" aria-label="Sign in" class="space-y-4" (ngSubmit)="onSigninSubmit()">
                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('login-email')">Email</label>
                    <input hlmInput [id]="_inputId('login-email')" type="email" formControlName="email" placeholder="m@example.com" required aria-required="true" [attr.aria-invalid]="isInvalid(signinEmail, _signinSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(signinEmail, _signinSubmitted()) ? _inputId('login-email-error') : null" [class]="_inputClass()" />
                    @if (isInvalid(signinEmail, _signinSubmitted())) {
                      <p [id]="_inputId('login-email-error')" role="alert" class="text-sm text-destructive">{{ emailError(signinEmail) }}</p>
                    }
                  </div>

                  <div class="space-y-2">
                    <div class="flex items-center justify-between gap-3">
                      <label hlmLabel [attr.for]="_inputId('login-password')">Password</label>
                      @if (showForgotPassword()) {
                        <a [attr.href]="forgotPasswordUrl()" class="text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Forgot your password?</a>
                      }
                    </div>
                    <div class="relative">
                      <input hlmInput [id]="_inputId('login-password')" [type]="_showSigninPassword() ? 'text' : 'password'" formControlName="password" placeholder="••••••••" required aria-required="true" [attr.aria-invalid]="isInvalid(signinPassword, _signinSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(signinPassword, _signinSubmitted()) ? _inputId('login-password-error') : null" [class]="_inputClass(false, true)" />
                      <button type="button" class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" [attr.aria-label]="_showSigninPassword() ? 'Hide sign-in password' : 'Show sign-in password'" [attr.aria-pressed]="_showSigninPassword() ? 'true' : 'false'" (click)="toggleSigninPassword()">
                        <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                      </button>
                    </div>
                    @if (isInvalid(signinPassword, _signinSubmitted())) {
                      <p [id]="_inputId('login-password-error')" role="alert" class="text-sm text-destructive">Password is required.</p>
                    }
                  </div>

                  <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">{{ loginButtonText() }}</button>
                </form>

                <p class="text-center text-xs text-muted-foreground">
                  By clicking continue, you agree to our
                  <a [attr.href]="termsUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Terms of Service</a>
                  and
                  <a [attr.href]="privacyUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Privacy Policy</a>.
                </p>
              </div>
            } @else {
              <div role="tabpanel" [id]="_inputId('panel-register')" [attr.aria-labelledby]="_inputId('tab-register')" class="space-y-4">
                <div class="text-center">
                  <h2 class="text-2xl font-semibold tracking-tight">Create an account</h2>
                  <p class="mt-2 text-sm text-muted-foreground">Enter your information to get started</p>
                </div>

                <form [formGroup]="registerForm" aria-label="Create account" class="space-y-4" (ngSubmit)="onRegisterSubmit()">
                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('fullName')">Full Name *</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg></span>
                      <input hlmInput [id]="_inputId('fullName')" type="text" formControlName="fullName" placeholder="John Doe" required aria-required="true" [attr.aria-invalid]="isInvalid(registerFullName, _registerSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(registerFullName, _registerSubmitted()) ? _inputId('fullName-error') : null" [class]="_inputClass(true)" />
                    </div>
                    @if (isInvalid(registerFullName, _registerSubmitted())) {
                      <p [id]="_inputId('fullName-error')" role="alert" class="text-sm text-destructive">Full name is required.</p>
                    }
                  </div>

                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('username')">Username *</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg></span>
                      <input hlmInput [id]="_inputId('username')" type="text" formControlName="username" placeholder="johndoe" required aria-required="true" [attr.aria-invalid]="isInvalid(registerUsername, _registerSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(registerUsername, _registerSubmitted()) ? _inputId('username-error') : null" [class]="_inputClass(true)" />
                    </div>
                    @if (isInvalid(registerUsername, _registerSubmitted())) {
                      <p [id]="_inputId('username-error')" role="alert" class="text-sm text-destructive">Username is required.</p>
                    }
                  </div>

                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('register-email')">Email *</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" /></svg></span>
                      <input hlmInput [id]="_inputId('register-email')" type="email" formControlName="email" placeholder="your@email.com" required aria-required="true" [attr.aria-invalid]="isInvalid(registerEmail, _registerSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(registerEmail, _registerSubmitted()) ? _inputId('register-email-error') : null" [class]="_inputClass(true)" />
                    </div>
                    @if (isInvalid(registerEmail, _registerSubmitted())) {
                      <p [id]="_inputId('register-email-error')" role="alert" class="text-sm text-destructive">{{ emailError(registerEmail) }}</p>
                    }
                  </div>

                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('register-password')">Password *</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg></span>
                      <input hlmInput [id]="_inputId('register-password')" [type]="_showRegisterPassword() ? 'text' : 'password'" formControlName="password" placeholder="••••••••" required aria-required="true" [attr.aria-invalid]="isInvalid(registerPassword, _registerSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(registerPassword, _registerSubmitted()) ? _inputId('register-password-error') : _inputId('register-password-help')" [class]="_inputClass(true, true)" />
                      <button type="button" class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" [attr.aria-label]="_showRegisterPassword() ? 'Hide register password' : 'Show register password'" [attr.aria-pressed]="_showRegisterPassword() ? 'true' : 'false'" (click)="toggleRegisterPassword()">
                        <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                      </button>
                    </div>
                    @if (isInvalid(registerPassword, _registerSubmitted())) {
                      <p [id]="_inputId('register-password-error')" role="alert" class="text-sm text-destructive">{{ passwordError(registerPassword) }}</p>
                    } @else {
                      <p [id]="_inputId('register-password-help')" class="text-xs text-muted-foreground">Must be at least 8 characters</p>
                    }
                  </div>

                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('confirmPassword')">Confirm Password *</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg></span>
                      <input hlmInput [id]="_inputId('confirmPassword')" [type]="_showConfirmPassword() ? 'text' : 'password'" formControlName="confirmPassword" placeholder="••••••••" required aria-required="true" [attr.aria-invalid]="isConfirmPasswordInvalid() ? 'true' : 'false'" [attr.aria-describedby]="isConfirmPasswordInvalid() ? _inputId('confirmPassword-error') : null" [class]="_inputClass(true, true)" />
                      <button type="button" class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" [attr.aria-label]="_showConfirmPassword() ? 'Hide confirm password' : 'Show confirm password'" [attr.aria-pressed]="_showConfirmPassword() ? 'true' : 'false'" (click)="toggleConfirmPassword()">
                        <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
                      </button>
                    </div>
                    @if (isConfirmPasswordInvalid()) {
                      <p [id]="_inputId('confirmPassword-error')" role="alert" class="text-sm text-destructive">{{ confirmPasswordError() }}</p>
                    }
                  </div>

                  @if (showAddressField()) {
                    <div class="space-y-2">
                      <label hlmLabel [attr.for]="_inputId('address')">Address (Optional)</label>
                      <div class="relative">
                        <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"><svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></svg></span>
                        <input hlmInput [id]="_inputId('address')" type="text" formControlName="address" placeholder="123 Main St, City, State" [class]="_inputClass(true)" />
                      </div>
                    </div>
                  }

                  <div class="space-y-2">
                    <div class="flex items-start gap-2">
                      <input [id]="_inputId('agreeToTerms')" type="checkbox" formControlName="agreeToTerms" required aria-required="true" [attr.aria-invalid]="isInvalid(registerAgreeToTerms, _registerSubmitted()) ? 'true' : 'false'" [attr.aria-describedby]="isInvalid(registerAgreeToTerms, _registerSubmitted()) ? _inputId('agreeToTerms-error') : null" class="mt-1 size-4 rounded border-input bg-background text-foreground accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                      <label hlmLabel [attr.for]="_inputId('agreeToTerms')" class="cursor-pointer text-sm font-normal leading-tight text-foreground">
                        I agree to the
                        <a [attr.href]="termsUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">terms and conditions</a>
                        and
                        <a [attr.href]="privacyUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">privacy policy</a>
                      </label>
                    </div>
                    @if (isInvalid(registerAgreeToTerms, _registerSubmitted())) {
                      <p [id]="_inputId('agreeToTerms-error')" role="alert" class="text-sm text-destructive">You must agree before creating an account.</p>
                    }
                  </div>

                  <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">{{ registerButtonText() }}</button>
                </form>
              </div>
            }

            @if (_submittedMessage(); as message) {
              <p class="mt-4 rounded-md bg-muted px-3 py-2 text-center text-sm text-foreground">{{ message }}</p>
            }
          </div>
        </section>
      </div>
    </section>
  `,
})
export class CenteredLoginForm implements OnChanges {
  readonly title = input('Welcome back');
  readonly style = input<CenteredLoginFormStyle | null>(null);
  readonly subtitle = input('Login with your Apple or Google account');
  readonly logo = input<CenteredLoginFormLogo | null>(null);
  readonly showLogo = input(true);
  readonly loginButtonText = input('Login');
  readonly registerButtonText = input('Create account');
  readonly socialProviders = input<CenteredLoginSocialProvider[]>([]);
  readonly showForgotPassword = input(true);
  readonly forgotPasswordUrl = input('#');
  readonly termsUrl = input('/terms');
  readonly privacyUrl = input('/privacy');
  readonly showAddressField = input(true);
  readonly defaultTab = input<CenteredLoginFormTab>('signin');
  readonly cardClassName = input('');
  readonly surface = input<CenteredLoginFormSurface>('default');
  readonly background = input<CenteredLoginFormBackground>('none');
  readonly image = input<CenteredLoginFormImage | null>(null);
  readonly headerAccent = input<CenteredLoginFormHeaderAccent>('none');

  readonly loginSubmit = output<CenteredLoginSubmit>();
  readonly registerSubmit = output<CenteredRegisterSubmit>();
  readonly socialSelect = output<string>();

  protected readonly _id = `oob-centered-login-form-${++nextCenteredLoginFormId}`;
  protected readonly _activeTab = signal<CenteredLoginFormTab>('signin');
  protected readonly _signinSubmitted = signal(false);
  protected readonly _registerSubmitted = signal(false);
  protected readonly _submittedMessage = signal<string | null>(null);
  protected readonly _showSigninPassword = signal(false);
  protected readonly _showRegisterPassword = signal(false);
  protected readonly _showConfirmPassword = signal(false);

  readonly signinForm = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  readonly registerForm = new FormGroup({
    fullName: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    username: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.minLength(8)] }),
    confirmPassword: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    address: new FormControl('', { nonNullable: true }),
    agreeToTerms: new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] }),
  });

  protected readonly _backgroundImage = computed(() => {
    const image = this.image();
    return image?.position === 'background' ? image : null;
  });
  protected readonly _effectiveSurface = computed<CenteredLoginFormSurface>(() =>
    this.surface() === 'glass' || this._backgroundImage() ? 'glass' : 'default',
  );
  protected readonly _socialProviders = computed(() =>
    this.socialProviders().map((provider, index) => ({
      id: `${provider.name ?? provider.label}-${index}`,
      label: provider.name ?? provider.label,
      icon: provider.icon ?? this._iconForProvider(provider),
      onClick: provider.onClick,
    })),
  );

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultTab']) {
      this._activeTab.set(this.defaultTab() === 'register' ? 'register' : 'signin');
      this._submittedMessage.set(null);
    }
  }

  protected get signinEmail(): TextControl { return this.signinForm.controls.email; }
  protected get signinPassword(): TextControl { return this.signinForm.controls.password; }
  protected get registerFullName(): TextControl { return this.registerForm.controls.fullName; }
  protected get registerUsername(): TextControl { return this.registerForm.controls.username; }
  protected get registerEmail(): TextControl { return this.registerForm.controls.email; }
  protected get registerPassword(): TextControl { return this.registerForm.controls.password; }
  protected get registerConfirmPassword(): TextControl { return this.registerForm.controls.confirmPassword; }
  protected get registerAgreeToTerms(): BooleanControl { return this.registerForm.controls.agreeToTerms; }

  protected _inputId(name: string): string {
    return `${this._id}-${name}`;
  }

  protected _tabClass(tab: CenteredLoginFormTab): string {
    const base = 'rounded-md px-3 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
    return this._activeTab() === tab
      ? `${base} bg-background text-foreground shadow-sm`
      : `${base} text-muted-foreground hover:bg-accent hover:text-foreground`;
  }

  protected _cardClass(): string {
    return [
      'overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-lg',
      'data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/70 data-[surface=glass]:backdrop-blur',
      this.cardClassName(),
    ].filter(Boolean).join(' ');
  }

  protected _inputClass(withLeadingIcon = false, withTrailingButton = false): string {
    return [
      'focus-visible:ring-2 focus-visible:ring-ring',
      withLeadingIcon ? 'pl-10' : '',
      withTrailingButton ? 'pr-10' : '',
      this._effectiveSurface() === 'glass' ? 'bg-background/70' : '',
    ].filter(Boolean).join(' ');
  }

  protected _overlayClass(overlay: CenteredLoginFormImageOverlay | undefined): string {
    const base = 'pointer-events-none absolute inset-0';
    switch (overlay ?? 'scrim') {
      case 'gradient':
        return `${base} bg-gradient-to-r from-background via-background/80 to-background/40`;
      case 'bottom':
        return `${base} bg-gradient-to-t from-background via-background/80 to-background/30`;
      default:
        return `${base} bg-background/80`;
    }
  }

  protected _logoIcon(): CenteredLoginFormIcon {
    return this.logo()?.icon ?? 'building';
  }

  protected _logoLabel(): string {
    return this.logo()?.label ?? 'Organization logo';
  }

  protected isInvalid(control: AbstractControl, submitted: boolean): boolean {
    return control.invalid && (submitted || control.touched);
  }

  protected emailError(control: AbstractControl): string {
    if (control.hasError('required')) return 'Email is required.';
    if (control.hasError('email')) return 'Enter a valid email address.';
    return 'Enter a valid email address.';
  }

  protected passwordError(control: AbstractControl): string {
    if (control.hasError('required')) return 'Password is required.';
    if (control.hasError('minlength')) return 'Password must be at least 8 characters.';
    return 'Enter a valid password.';
  }

  protected confirmPasswordError(): string {
    if (this.registerConfirmPassword.hasError('required')) return 'Confirm your password.';
    if (this.passwordsDoNotMatch()) return 'Passwords do not match.';
    return 'Confirm your password.';
  }

  protected isConfirmPasswordInvalid(): boolean {
    return (
      (this.registerConfirmPassword.invalid || this.passwordsDoNotMatch()) &&
      (this._registerSubmitted() || this.registerConfirmPassword.touched)
    );
  }

  protected passwordsDoNotMatch(): boolean {
    return this.registerConfirmPassword.value.length > 0 && this.registerPassword.value !== this.registerConfirmPassword.value;
  }

  protected setActiveTab(tab: CenteredLoginFormTab): void {
    this._activeTab.set(tab);
    this._submittedMessage.set(null);
  }

  protected toggleSigninPassword(): void { this._showSigninPassword.update((value) => !value); }
  protected toggleRegisterPassword(): void { this._showRegisterPassword.update((value) => !value); }
  protected toggleConfirmPassword(): void { this._showConfirmPassword.update((value) => !value); }

  protected onSocialClick(provider: { label: string; onClick?: () => void }): void {
    this.socialSelect.emit(provider.label);
    provider.onClick?.();
    this._submittedMessage.set(`Continuing with ${provider.label}.`);
  }

  protected onSigninSubmit(): void {
    this._signinSubmitted.set(true);
    this.signinForm.markAllAsTouched();
    if (this.signinForm.invalid) return;
    this.loginSubmit.emit(this.signinForm.getRawValue());
    this._submittedMessage.set('Sign-in details submitted.');
  }

  protected onRegisterSubmit(): void {
    this._registerSubmitted.set(true);
    this.registerForm.markAllAsTouched();
    if (this.registerForm.invalid || this.passwordsDoNotMatch()) return;
    this.registerSubmit.emit(this.registerForm.getRawValue());
    this._submittedMessage.set('Registration details submitted.');
  }

  private _iconForProvider(provider: CenteredLoginSocialProvider): CenteredLoginFormIcon {
    const label = `${provider.name ?? provider.label}`.toLowerCase();
    if (label.includes('github')) return 'github';
    if (label.includes('email') || label.includes('mail')) return 'mail';
    return 'building';
  }
}
