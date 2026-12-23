/**
 * SimpleCenteredLoginForm — compact centered authentication card with sign-in and account creation tabs.
 * Variants: `defaultTab` (`signin`, `register`), `surface` (`default`, `glass`), `background` (`none`, `mesh`, `glow`), `tabsStyle` (`default`, `pills`), optional social providers, forgot-password link, address field, and background image.
 * Accessibility: named forms, tablist semantics, labels tied to inputs, required state, validation alerts, password visibility toggles with pressed state, and labelled social actions.
 * Responsive: image backgrounds add centered padding at `sm`; the form remains a single compact card sized for narrow and medium containers.
 */
import { NgStyle } from '@angular/common';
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
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  type AbstractControl,
  type ValidationErrors,
} from '@angular/forms';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobLink } from '@/lib/oob';

export type SimpleCenteredLoginTab = 'signin' | 'register';
export type SimpleCenteredLoginSurface = 'default' | 'glass';
export type SimpleCenteredLoginBackground = 'none' | 'mesh' | 'glow';
export type SimpleCenteredLoginTabsStyle = 'default' | 'pills';
export type SimpleCenteredImageOverlay = 'scrim' | 'gradient' | 'bottom';
export type SimpleCenteredSocialIcon = 'github' | 'mail' | 'microsoft';

type StyleValue = string | number | null | undefined;
type TextControl = FormControl<string>;
type BooleanControl = FormControl<boolean>;

export interface SimpleCenteredLoginImage {
  src: string;
  alt: string;
  position?: 'background';
  overlay?: SimpleCenteredImageOverlay;
}

export type SimpleCenteredSocialProvider = Partial<OobLink> & {
  name?: string;
  icon?: SimpleCenteredSocialIcon | string;
};

export interface SimpleCenteredLoginSubmit {
  email: string;
  password: string;
}

export interface SimpleCenteredRegisterSubmit {
  fullName: string;
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
  address?: string;
  agreeToTerms: boolean;
}

let nextSimpleCenteredLoginFormId = 0;

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter((value): value is string => typeof value === 'string' && value.length > 0).join(' ');
}

function passwordsMatch(control: AbstractControl): ValidationErrors | null {
  const password = control.get('password')?.value;
  const confirmPassword = control.get('confirmPassword')?.value;
  return password && confirmPassword && password !== confirmPassword ? { passwordsMismatch: true } : null;
}

@Component({
  selector: 'oob-simple-centered-login-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgStyle, ReactiveFormsModule, HlmButton, HlmCard, HlmInput, HlmLabel, HlmSeparator],
  template: `
    <div
      [ngStyle]="style()"
      [attr.data-background]="background()"
      [attr.data-has-image]="_backgroundImage() ? 'true' : 'false'"
      class="relative w-full data-[has-image=true]:flex data-[has-image=true]:items-center data-[has-image=true]:justify-center data-[has-image=true]:overflow-hidden data-[has-image=true]:p-6 sm:data-[has-image=true]:p-10"
    >
      @if (_backgroundImage(); as bgImage) {
        <img [src]="bgImage.src" [alt]="bgImage.alt" class="absolute inset-0 h-full w-full object-cover" />
        <div [class]="'absolute inset-0 ' + _overlayClass(bgImage.overlay)" aria-hidden="true"></div>
      } @else if (background() !== 'none') {
        <div
          [attr.data-background]="background()"
          class="absolute inset-0 -z-10 data-[background=glow]:bg-glow data-[background=mesh]:bg-mesh"
          aria-hidden="true"
        ></div>
      }

      <section
        hlmCard
        [attr.data-surface]="_effectiveSurface()"
        [attr.data-has-image]="_backgroundImage() ? 'true' : 'false'"
        [class]="_cardClass()"
      >
        <div class="px-6 pb-6 pt-6">
          <div
            role="tablist"
            aria-label="Authentication options"
            [attr.data-tabs-style]="tabsStyle()"
            class="mb-6 grid w-full grid-cols-2 data-[tabs-style=pills]:rounded-full data-[tabs-style=pills]:bg-muted data-[tabs-style=pills]:p-1"
          >
            <button
              type="button"
              role="tab"
              [id]="_inputId('tab-signin')"
              [attr.aria-controls]="_inputId('panel-signin')"
              [attr.aria-selected]="_activeTab() === 'signin' ? 'true' : 'false'"
              [attr.data-active]="_activeTab() === 'signin' ? 'true' : 'false'"
              [attr.data-tabs-style]="tabsStyle()"
              class="rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm data-[tabs-style=pills]:rounded-full"
              (click)="setActiveTab('signin')"
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              [id]="_inputId('tab-register')"
              [attr.aria-controls]="_inputId('panel-register')"
              [attr.aria-selected]="_activeTab() === 'register' ? 'true' : 'false'"
              [attr.data-active]="_activeTab() === 'register' ? 'true' : 'false'"
              [attr.data-tabs-style]="tabsStyle()"
              class="rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:bg-background data-[active=true]:text-foreground data-[active=true]:shadow-sm data-[tabs-style=pills]:rounded-full"
              (click)="setActiveTab('register')"
            >
              Create account
            </button>
          </div>

          @if (_activeTab() === 'signin') {
            <div
              role="tabpanel"
              [id]="_inputId('panel-signin')"
              [attr.aria-labelledby]="_inputId('tab-signin')"
              class="space-y-4"
            >
              <div class="mb-4 text-center">
                <h3 [id]="_inputId('signin-title')" class="text-2xl font-semibold tracking-tight">{{ title() }}</h3>
                <p class="mt-2 text-sm text-muted-foreground">{{ subtitle() }}</p>
              </div>

              <form [formGroup]="loginForm" [attr.aria-labelledby]="_inputId('signin-title')" class="space-y-4" (ngSubmit)="onLoginSubmit()">
                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('login-email')">Email</label>
                  <input
                    hlmInput
                    [id]="_inputId('login-email')"
                    type="email"
                    formControlName="email"
                    placeholder="m@example.com"
                    required
                    aria-required="true"
                    [attr.aria-invalid]="isInvalid(loginEmail, _loginSubmitted()) ? 'true' : 'false'"
                    [attr.aria-describedby]="isInvalid(loginEmail, _loginSubmitted()) ? _inputId('login-email-error') : null"
                    [class]="_inputClass()"
                  />
                  @if (isInvalid(loginEmail, _loginSubmitted())) {
                    <p [id]="_inputId('login-email-error')" role="alert" class="text-sm text-destructive">
                      {{ emailError(loginEmail) }}
                    </p>
                  }
                </div>

                <div class="space-y-2">
                  <div class="flex items-center justify-between gap-3">
                    <label hlmLabel [attr.for]="_inputId('login-password')">Password</label>
                    @if (showForgotPassword()) {
                      <a
                        [href]="forgotPasswordUrl()"
                        class="text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Forgot your password?
                      </a>
                    }
                  </div>
                  <div class="relative">
                    <input
                      hlmInput
                      [id]="_inputId('login-password')"
                      [type]="_showLoginPassword() ? 'text' : 'password'"
                      formControlName="password"
                      placeholder="••••••••"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(loginPassword, _loginSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(loginPassword, _loginSubmitted()) ? _inputId('login-password-error') : null"
                      [class]="_inputClass(false, true)"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="_showLoginPassword() ? 'Hide password' : 'Show password'"
                      [attr.aria-pressed]="_showLoginPassword() ? 'true' : 'false'"
                      (click)="toggleLoginPassword()"
                    >
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                  @if (isInvalid(loginPassword, _loginSubmitted())) {
                    <p [id]="_inputId('login-password-error')" role="alert" class="text-sm text-destructive">
                      Password is required.
                    </p>
                  }
                </div>

                <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                  {{ loginButtonText() }}
                </button>
              </form>

              @if (_socialProviders().length > 0) {
                <div class="relative py-1">
                  <div class="absolute inset-0 flex items-center" aria-hidden="true">
                    <hlm-separator class="w-full" />
                  </div>
                  <div class="relative flex justify-center text-xs uppercase">
                    <span class="bg-card px-2 text-muted-foreground data-[surface=glass]:bg-background/70" [attr.data-surface]="_effectiveSurface()">
                      Or continue with
                    </span>
                  </div>
                </div>

                <div [class]="_socialGridClass()">
                  @for (provider of _socialProviders(); track _providerKey(provider, $index)) {
                    <button
                      hlmBtn
                      variant="outline"
                      type="button"
                      class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="'Continue with ' + _providerLabel(provider)"
                      (click)="onSocialClick(provider)"
                    >
                      @switch (_providerIcon(provider)) {
                        @case ('github') {
                          <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.44 9.8 8.21 11.39.6.11.79-.26.79-.58v-2.03c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.21.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23.96-.27 1.98-.4 3-.4s2.04.13 3 .4c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.8 5.63-5.47 5.93.43.37.81 1.1.81 2.22v3.29c0 .32.19.7.8.58A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12Z" />
                          </svg>
                        }
                        @case ('microsoft') {
                          <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect width="7" height="7" x="3" y="3" rx="1" />
                            <rect width="7" height="7" x="14" y="3" rx="1" />
                            <rect width="7" height="7" x="14" y="14" rx="1" />
                            <rect width="7" height="7" x="3" y="14" rx="1" />
                          </svg>
                        }
                        @default {
                          <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect width="20" height="16" x="2" y="4" rx="2" />
                            <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                          </svg>
                        }
                      }
                    </button>
                  }
                </div>

                <p class="pt-2 text-center text-xs text-muted-foreground">
                  By clicking continue, you agree to our
                  <a [href]="termsUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Terms of Service</a>
                  and
                  <a [href]="privacyUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Privacy Policy</a>.
                </p>
              }
            </div>
          } @else {
            <div
              role="tabpanel"
              [id]="_inputId('panel-register')"
              [attr.aria-labelledby]="_inputId('tab-register')"
              class="space-y-4"
            >
              <div class="mb-4 text-center">
                <h3 [id]="_inputId('register-title')" class="text-2xl font-semibold tracking-tight">Create an account</h3>
                <p class="mt-2 text-sm text-muted-foreground">Enter your information to get started</p>
              </div>

              <form [formGroup]="registerForm" [attr.aria-labelledby]="_inputId('register-title')" class="space-y-4" (ngSubmit)="onRegisterSubmit()">
                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('full-name')">Full Name *</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                        <circle cx="12" cy="7" r="4" />
                      </svg>
                    </span>
                    <input
                      hlmInput
                      [id]="_inputId('full-name')"
                      type="text"
                      formControlName="fullName"
                      placeholder="John Doe"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerFullName, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(registerFullName, _registerSubmitted()) ? _inputId('full-name-error') : null"
                      [class]="_inputClass(true)"
                    />
                  </div>
                  @if (isInvalid(registerFullName, _registerSubmitted())) {
                    <p [id]="_inputId('full-name-error')" role="alert" class="text-sm text-destructive">Full name is required.</p>
                  }
                </div>

                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('username')">Username *</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                        <circle cx="12" cy="7" r="4" />
                      </svg>
                    </span>
                    <input
                      hlmInput
                      [id]="_inputId('username')"
                      type="text"
                      formControlName="username"
                      placeholder="johndoe"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerUsername, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(registerUsername, _registerSubmitted()) ? _inputId('username-error') : null"
                      [class]="_inputClass(true)"
                    />
                  </div>
                  @if (isInvalid(registerUsername, _registerSubmitted())) {
                    <p [id]="_inputId('username-error')" role="alert" class="text-sm text-destructive">Username is required.</p>
                  }
                </div>

                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('register-email')">Email *</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="20" height="16" x="2" y="4" rx="2" />
                        <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                      </svg>
                    </span>
                    <input
                      hlmInput
                      [id]="_inputId('register-email')"
                      type="email"
                      formControlName="email"
                      placeholder="your@email.com"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerEmail, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(registerEmail, _registerSubmitted()) ? _inputId('register-email-error') : null"
                      [class]="_inputClass(true)"
                    />
                  </div>
                  @if (isInvalid(registerEmail, _registerSubmitted())) {
                    <p [id]="_inputId('register-email-error')" role="alert" class="text-sm text-destructive">{{ emailError(registerEmail) }}</p>
                  }
                </div>

                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('register-password')">Password *</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                    </span>
                    <input
                      hlmInput
                      [id]="_inputId('register-password')"
                      [type]="_showRegisterPassword() ? 'text' : 'password'"
                      formControlName="password"
                      placeholder="••••••••"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerPassword, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="_registerPasswordDescription()"
                      [class]="_inputClass(true, true)"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="_showRegisterPassword() ? 'Hide password' : 'Show password'"
                      [attr.aria-pressed]="_showRegisterPassword() ? 'true' : 'false'"
                      (click)="toggleRegisterPassword()"
                    >
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                  <p [id]="_inputId('register-password-hint')" class="text-xs text-muted-foreground">Must be at least 8 characters</p>
                  @if (isInvalid(registerPassword, _registerSubmitted())) {
                    <p [id]="_inputId('register-password-error')" role="alert" class="text-sm text-destructive">{{ passwordError(registerPassword) }}</p>
                  }
                </div>

                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('confirm-password')">Confirm Password *</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                    </span>
                    <input
                      hlmInput
                      [id]="_inputId('confirm-password')"
                      [type]="_showConfirmPassword() ? 'text' : 'password'"
                      formControlName="confirmPassword"
                      placeholder="••••••••"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isConfirmPasswordInvalid() ? 'true' : 'false'"
                      [attr.aria-describedby]="isConfirmPasswordInvalid() ? _inputId('confirm-password-error') : null"
                      [class]="_inputClass(true, true)"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="_showConfirmPassword() ? 'Hide confirmation password' : 'Show confirmation password'"
                      [attr.aria-pressed]="_showConfirmPassword() ? 'true' : 'false'"
                      (click)="toggleConfirmPassword()"
                    >
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                  @if (isConfirmPasswordInvalid()) {
                    <p [id]="_inputId('confirm-password-error')" role="alert" class="text-sm text-destructive">{{ confirmPasswordError() }}</p>
                  }
                </div>

                @if (showAddressField()) {
                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('address')">Address (Optional)</label>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                        <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z" />
                          <circle cx="12" cy="10" r="3" />
                        </svg>
                      </span>
                      <input
                        hlmInput
                        [id]="_inputId('address')"
                        type="text"
                        formControlName="address"
                        placeholder="123 Main St, City, State"
                        [class]="_inputClass(true)"
                      />
                    </div>
                  </div>
                }

                <div class="space-y-2">
                  <div class="flex items-start gap-2">
                    <input
                      [id]="_inputId('agree-to-terms')"
                      type="checkbox"
                      formControlName="agreeToTerms"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerTerms, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(registerTerms, _registerSubmitted()) ? _inputId('agree-to-terms-error') : null"
                      class="mt-0.5 size-4 rounded border border-input bg-background text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <label [attr.for]="_inputId('agree-to-terms')" class="cursor-pointer text-sm font-normal leading-tight text-foreground">
                      I agree to the
                      <a [href]="termsUrl()" class="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">terms and conditions</a>
                      and
                      <a [href]="privacyUrl()" class="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">privacy policy</a>
                    </label>
                  </div>
                  @if (isInvalid(registerTerms, _registerSubmitted())) {
                    <p [id]="_inputId('agree-to-terms-error')" role="alert" class="text-sm text-destructive">You must agree before creating an account.</p>
                  }
                </div>

                <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                  {{ registerButtonText() }}
                </button>
              </form>
            </div>
          }

          @if (_submittedMessage(); as message) {
            <p class="mt-4 rounded-md border border-border bg-muted px-3 py-2 text-center text-sm text-muted-foreground">
              {{ message }}
            </p>
          }
        </div>
      </section>
    </div>
  `,
})
export class SimpleCenteredLoginForm implements OnChanges {
  readonly style = input<Record<string, StyleValue> | null>(null);
  readonly title = input('Welcome back');
  readonly subtitle = input('Login to your Acme Inc account');
  readonly loginButtonText = input('Login');
  readonly registerButtonText = input('Create account');
  readonly showSocialLogin = input(true);
  readonly socialProviders = input<SimpleCenteredSocialProvider[]>([]);
  readonly showForgotPassword = input(true);
  readonly forgotPasswordUrl = input('#');
  readonly termsUrl = input('/terms');
  readonly privacyUrl = input('/privacy');
  readonly showAddressField = input(true);
  readonly defaultTab = input<SimpleCenteredLoginTab>('signin');
  readonly cardClassName = input('');
  readonly surface = input<SimpleCenteredLoginSurface>('default');
  readonly background = input<SimpleCenteredLoginBackground>('none');
  readonly image = input<SimpleCenteredLoginImage | null>(null);
  readonly tabsStyle = input<SimpleCenteredLoginTabsStyle>('default');

  readonly loginSubmit = output<SimpleCenteredLoginSubmit>();
  readonly registerSubmit = output<SimpleCenteredRegisterSubmit>();
  readonly socialSelect = output<string>();

  readonly loginForm = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  readonly registerForm = new FormGroup(
    {
      fullName: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      username: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
      password: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.minLength(8)] }),
      confirmPassword: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      address: new FormControl('', { nonNullable: true }),
      agreeToTerms: new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] }),
    },
    { validators: passwordsMatch },
  );

  protected readonly _id = `oob-simple-centered-login-form-${++nextSimpleCenteredLoginFormId}`;
  protected readonly _activeTab = signal<SimpleCenteredLoginTab>('signin');
  protected readonly _loginSubmitted = signal(false);
  protected readonly _registerSubmitted = signal(false);
  protected readonly _submittedMessage = signal<string | null>(null);
  protected readonly _showLoginPassword = signal(false);
  protected readonly _showRegisterPassword = signal(false);
  protected readonly _showConfirmPassword = signal(false);
  protected readonly _backgroundImage = computed(() => {
    const image = this.image();
    return image?.position === 'background' ? image : null;
  });
  protected readonly _effectiveSurface = computed<SimpleCenteredLoginSurface>(() =>
    this.surface() === 'glass' || this._backgroundImage() ? 'glass' : 'default',
  );
  protected readonly _socialProviders = computed(() => (this.showSocialLogin() ? this.socialProviders() : []));

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultTab']) {
      this._activeTab.set(this.defaultTab() === 'register' ? 'register' : 'signin');
      this._submittedMessage.set(null);
    }
  }

  protected get loginEmail(): TextControl {
    return this.loginForm.controls.email;
  }

  protected get loginPassword(): TextControl {
    return this.loginForm.controls.password;
  }

  protected get registerFullName(): TextControl {
    return this.registerForm.controls.fullName;
  }

  protected get registerUsername(): TextControl {
    return this.registerForm.controls.username;
  }

  protected get registerEmail(): TextControl {
    return this.registerForm.controls.email;
  }

  protected get registerPassword(): TextControl {
    return this.registerForm.controls.password;
  }

  protected get registerConfirmPassword(): TextControl {
    return this.registerForm.controls.confirmPassword;
  }

  protected get registerTerms(): BooleanControl {
    return this.registerForm.controls.agreeToTerms;
  }

  protected _inputId(name: string): string {
    return `${this._id}-${name}`;
  }

  protected _cardClass(): string {
    return classes(
      'relative z-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-lg [--card-spacing:--spacing(0)] data-[has-image=true]:w-full data-[has-image=true]:max-w-md data-[surface=glass]:surface-glass data-[surface=glass]:border-border/60 data-[surface=glass]:bg-background/70 data-[surface=glass]:backdrop-blur data-[surface=glass]:shadow-lg',
      this.cardClassName(),
    );
  }

  protected _inputClass(withLeadingIcon = false, withTrailingButton = false): string {
    return classes(
      'focus-visible:ring-2 focus-visible:ring-ring',
      withLeadingIcon && 'pl-10',
      withTrailingButton && 'pr-10',
      this._effectiveSurface() === 'glass' && 'bg-background/70',
    );
  }

  protected _socialGridClass(): string {
    const count = this._socialProviders().length;
    return classes('grid gap-3', count === 3 ? 'grid-cols-3' : count === 2 ? 'grid-cols-2' : 'grid-cols-1');
  }

  protected _overlayClass(overlay: SimpleCenteredImageOverlay | undefined): string {
    switch (overlay ?? 'scrim') {
      case 'gradient':
        return 'bg-gradient-to-r from-background/80 via-background/45 to-background/20';
      case 'bottom':
        return 'bg-gradient-to-t from-background/80 via-background/35 to-background/10';
      case 'scrim':
      default:
        return 'bg-background/70';
    }
  }

  protected _providerKey(provider: SimpleCenteredSocialProvider, index: number): string {
    return `${this._providerLabel(provider)}-${index}`;
  }

  protected _providerLabel(provider: SimpleCenteredSocialProvider): string {
    return provider.name ?? provider.label ?? 'Provider';
  }

  protected _providerIcon(provider: SimpleCenteredSocialProvider): SimpleCenteredSocialIcon {
    const raw = String(provider.icon ?? provider.name ?? provider.label ?? '').toLowerCase();
    if (raw.includes('github')) return 'github';
    if (raw.includes('microsoft') || raw.includes('building')) return 'microsoft';
    return 'mail';
  }

  protected _registerPasswordDescription(): string {
    const hint = this._inputId('register-password-hint');
    return this.isInvalid(this.registerPassword, this._registerSubmitted()) ? `${hint} ${this._inputId('register-password-error')}` : hint;
  }

  protected isInvalid(control: AbstractControl, submitted: boolean): boolean {
    return control.invalid && (submitted || control.touched);
  }

  protected isConfirmPasswordInvalid(): boolean {
    return (
      this.isInvalid(this.registerConfirmPassword, this._registerSubmitted()) ||
      (this.registerForm.hasError('passwordsMismatch') && (this._registerSubmitted() || this.registerConfirmPassword.touched))
    );
  }

  protected emailError(control: AbstractControl): string {
    if (control.hasError('required')) return 'Email is required.';
    if (control.hasError('email')) return 'Enter a valid email address.';
    return 'Enter a valid email address.';
  }

  protected passwordError(control: AbstractControl): string {
    if (control.hasError('required')) return 'Password is required.';
    if (control.hasError('minlength')) return 'Password must be at least 8 characters.';
    return 'Password is required.';
  }

  protected confirmPasswordError(): string {
    if (this.registerConfirmPassword.hasError('required')) return 'Confirm your password.';
    if (this.registerForm.hasError('passwordsMismatch')) return 'Passwords must match.';
    return 'Confirm your password.';
  }

  protected setActiveTab(tab: SimpleCenteredLoginTab): void {
    this._activeTab.set(tab);
    this._submittedMessage.set(null);
  }

  protected toggleLoginPassword(): void {
    this._showLoginPassword.update((value) => !value);
  }

  protected toggleRegisterPassword(): void {
    this._showRegisterPassword.update((value) => !value);
  }

  protected toggleConfirmPassword(): void {
    this._showConfirmPassword.update((value) => !value);
  }

  protected onSocialClick(provider: SimpleCenteredSocialProvider): void {
    this.socialSelect.emit(this._providerLabel(provider));
    this._submittedMessage.set('Social sign-in selected.');
  }

  protected onLoginSubmit(): void {
    this._loginSubmitted.set(true);
    this.loginForm.markAllAsTouched();
    if (this.loginForm.invalid) return;

    this.loginSubmit.emit(this.loginForm.getRawValue());
    this._submittedMessage.set('Sign-in submitted.');
  }

  protected onRegisterSubmit(): void {
    this._registerSubmitted.set(true);
    this.registerForm.markAllAsTouched();
    if (this.registerForm.invalid) return;

    this.registerSubmit.emit(this.registerForm.getRawValue());
    this._submittedMessage.set('Registration submitted.');
  }
}
