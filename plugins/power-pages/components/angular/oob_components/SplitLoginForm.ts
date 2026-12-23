/**
 * SplitLoginForm — split authentication composite with a tabbed sign-in/register form beside an image or brand panel.
 * Variants: `defaultTab` (`signin`, `register`), `surface` (`default`, `glass`), and `imageOverlay` (`none`, `scrim`, `brand`).
 * Accessibility: named forms, labelled controls, required and invalid states, validation alerts, decorative aside imagery, password toggles, and focus-visible rings.
 * Responsive: single-column on mobile and two-column split from `md` upward.
 */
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
  type AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  type ValidationErrors,
  type ValidatorFn,
} from '@angular/forms';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobLink } from '@/lib/oob';

export type SplitLoginFormTab = 'signin' | 'register';
export type SplitLoginFormSurface = 'default' | 'glass';
export type SplitLoginFormImageOverlay = 'none' | 'scrim' | 'brand';

export interface SplitLoginFormHeroCopy {
  eyebrow?: string;
  title?: string;
  bullets?: string[];
}

export interface SplitLoginFormSocialProvider extends OobLink {
  kind?: 'github' | 'email';
}

export interface SplitLoginFormLoginData {
  email: string;
  password: string;
}

export interface SplitLoginFormRegisterData {
  fullName: string;
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
  address?: string;
  agreeToTerms: boolean;
}

type TextControl = FormControl<string>;
type BooleanControl = FormControl<boolean>;

interface SocialButtonConfig {
  id: string;
  label: string;
  kind: 'github' | 'email';
}

const passwordsMatchValidator: ValidatorFn = (control: AbstractControl): ValidationErrors | null => {
  const password = control.get('password')?.value;
  const confirmPassword = control.get('confirmPassword')?.value;
  if (!password || !confirmPassword || password === confirmPassword) return null;
  return { passwordMismatch: true };
};

let nextSplitLoginFormId = 0;

@Component({
  selector: 'oob-split-login-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, HlmButton, HlmCard, HlmInput, HlmLabel, HlmSeparator],
  template: `
    <section
      hlmCard
      [attr.data-surface]="surface()"
      [class]="_containerClass()"
    >
      <div class="order-1 p-6 sm:p-8">
        <div
          role="tablist"
          aria-label="Authentication options"
          class="mb-6 grid grid-cols-2 rounded-lg bg-muted p-1"
        >
          <button
            type="button"
            role="tab"
            [id]="_inputId('tab-signin')"
            [attr.aria-controls]="_inputId('panel-signin')"
            [attr.aria-selected]="_activeTab() === 'signin' ? 'true' : 'false'"
            [class]="_tabClass('signin')"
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
            [class]="_tabClass('register')"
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
              <h1 [id]="_inputId('signin-title')" class="text-2xl font-semibold tracking-tight">
                {{ title() }}
              </h1>
              <p class="mt-2 text-sm text-muted-foreground">{{ subtitle() }}</p>
            </div>

            <form
              [formGroup]="loginForm"
              [attr.aria-labelledby]="_inputId('signin-title')"
              class="space-y-4"
              (ngSubmit)="onLoginSubmit()"
            >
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
                      [attr.href]="forgotPasswordUrl()"
                      class="text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

            @if (_socialProviders().length) {
              <div class="relative my-6">
                <div class="absolute inset-0 flex items-center" aria-hidden="true">
                  <hlm-separator class="w-full" />
                </div>
                <div class="relative flex justify-center text-xs uppercase">
                  <span class="bg-card px-2 text-muted-foreground">Or continue with</span>
                </div>
              </div>

              <div [attr.data-count]="_socialProviders().length" class="grid gap-3 data-[count=2]:grid-cols-2 data-[count=3]:grid-cols-3">
                @for (provider of _socialProviders(); track provider.id) {
                  <button
                    hlmBtn
                    variant="outline"
                    type="button"
                    class="w-full focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="'Continue with ' + provider.label"
                    (click)="onSocialClick(provider)"
                  >
                    @if (provider.kind === 'github') {
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.44 9.8 8.21 11.39.6.11.79-.26.79-.58v-2.03c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.21.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23.96-.27 1.98-.4 3-.4s2.04.13 3 .4c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.8 5.63-5.47 5.93.43.37.81 1.1.81 2.22v3.29c0 .32.19.7.8.58A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12Z" />
                      </svg>
                    } @else {
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect width="20" height="16" x="2" y="4" rx="2" />
                        <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                      </svg>
                    }
                    <span class="sr-only">{{ provider.label }}</span>
                  </button>
                }
              </div>

              <p class="pt-2 text-center text-xs text-muted-foreground">
                By clicking continue, you agree to our
                <a [attr.href]="termsUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Terms of Service</a>
                and
                <a [attr.href]="privacyUrl()" class="underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Privacy Policy</a>.
              </p>
            }
          </div>
        } @else {
          <div
            role="tabpanel"
            [id]="_inputId('panel-register')"
            [attr.aria-labelledby]="_inputId('tab-register')"
            class="max-h-[600px] space-y-4 overflow-y-auto pr-2"
          >
            <div class="mb-4 text-center">
              <h1 [id]="_inputId('register-title')" class="text-2xl font-semibold tracking-tight">
                Create an account
              </h1>
              <p class="mt-2 text-sm text-muted-foreground">Enter your information to get started</p>
            </div>

            <form
              [formGroup]="registerForm"
              [attr.aria-labelledby]="_inputId('register-title')"
              class="space-y-4"
              (ngSubmit)="onRegisterSubmit()"
            >
              <div class="space-y-2">
                <label hlmLabel [attr.for]="_inputId('fullName')">Full Name *</label>
                <div class="relative">
                  <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                    <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                  </span>
                  <input
                    hlmInput
                    [id]="_inputId('fullName')"
                    type="text"
                    formControlName="fullName"
                    placeholder="John Doe"
                    required
                    aria-required="true"
                    [attr.aria-invalid]="isInvalid(registerFullName, _registerSubmitted()) ? 'true' : 'false'"
                    [attr.aria-describedby]="isInvalid(registerFullName, _registerSubmitted()) ? _inputId('fullName-error') : null"
                    [class]="_inputClass(true)"
                  />
                </div>
                @if (isInvalid(registerFullName, _registerSubmitted())) {
                  <p [id]="_inputId('fullName-error')" role="alert" class="text-sm text-destructive">
                    Full name is required.
                  </p>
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
                  <p [id]="_inputId('username-error')" role="alert" class="text-sm text-destructive">
                    Username is required.
                  </p>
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
                  <p [id]="_inputId('register-email-error')" role="alert" class="text-sm text-destructive">
                    {{ emailError(registerEmail) }}
                  </p>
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
                    [attr.aria-describedby]="isInvalid(registerPassword, _registerSubmitted()) ? _inputId('register-password-error') : _inputId('register-password-help')"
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
                @if (isInvalid(registerPassword, _registerSubmitted())) {
                  <p [id]="_inputId('register-password-error')" role="alert" class="text-sm text-destructive">
                    {{ passwordError(registerPassword) }}
                  </p>
                } @else {
                  <p [id]="_inputId('register-password-help')" class="text-xs text-muted-foreground">
                    Must be at least 8 characters
                  </p>
                }
              </div>

              <div class="space-y-2">
                <label hlmLabel [attr.for]="_inputId('confirmPassword')">Confirm Password *</label>
                <div class="relative">
                  <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                    <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                  </span>
                  <input
                    hlmInput
                    [id]="_inputId('confirmPassword')"
                    [type]="_showConfirmPassword() ? 'text' : 'password'"
                    formControlName="confirmPassword"
                    placeholder="••••••••"
                    required
                    aria-required="true"
                    [attr.aria-invalid]="isConfirmPasswordInvalid() ? 'true' : 'false'"
                    [attr.aria-describedby]="isConfirmPasswordInvalid() ? _inputId('confirmPassword-error') : null"
                    [class]="_inputClass(true, true)"
                  />
                  <button
                    type="button"
                    class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    [attr.aria-label]="_showConfirmPassword() ? 'Hide confirm password' : 'Show confirm password'"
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
                  <p [id]="_inputId('confirmPassword-error')" role="alert" class="text-sm text-destructive">
                    {{ confirmPasswordError() }}
                  </p>
                }
              </div>

              @if (showAddressField()) {
                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('address')">Address (Optional)</label>
                  <div class="relative">
                    <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0" />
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

              <div class="flex items-start gap-2">
                <input
                  [id]="_inputId('agreeToTerms')"
                  type="checkbox"
                  formControlName="agreeToTerms"
                  required
                  aria-required="true"
                  class="mt-0.5 size-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  [attr.aria-invalid]="isInvalid(registerAgreeToTerms, _registerSubmitted()) ? 'true' : 'false'"
                  [attr.aria-describedby]="isInvalid(registerAgreeToTerms, _registerSubmitted()) ? _inputId('agreeToTerms-error') : null"
                />
                <div class="space-y-1">
                  <label hlmLabel [attr.for]="_inputId('agreeToTerms')" class="cursor-pointer text-sm font-normal leading-tight">
                    I agree to the
                    <a [attr.href]="termsUrl()" class="text-foreground underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">terms and conditions</a>
                    and
                    <a [attr.href]="privacyUrl()" class="text-foreground underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">privacy policy</a>
                  </label>
                  @if (isInvalid(registerAgreeToTerms, _registerSubmitted())) {
                    <p [id]="_inputId('agreeToTerms-error')" role="alert" class="text-sm text-destructive">
                      Please accept the terms to continue.
                    </p>
                  }
                </div>
              </div>

              <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                {{ registerButtonText() }}
              </button>
            </form>
          </div>
        }

        @if (_submittedMessage(); as message) {
          <p class="mt-4 rounded-md bg-muted px-3 py-2 text-center text-sm text-foreground">
            {{ message }}
          </p>
        }
      </div>

      <aside class="relative order-2 min-h-72 overflow-hidden bg-primary text-primary-foreground md:min-h-full">
        @if (imageUrl()) {
          <img
            [src]="imageUrl()"
            alt=""
            aria-hidden="true"
            class="absolute inset-0 size-full object-cover"
          />
        }

        @if (_effectiveImageOverlay() !== 'none') {
          <div
            [attr.data-overlay]="_effectiveImageOverlay()"
            class="absolute inset-0 data-[overlay=brand]:bg-primary/80 data-[overlay=scrim]:bg-foreground/60"
            aria-hidden="true"
          ></div>
        }

        @if (heroCopy(); as copy) {
          <div class="absolute inset-x-0 bottom-0 z-10 p-8 text-primary-foreground">
            @if (copy.eyebrow) {
              <p class="mb-3 text-sm font-medium uppercase tracking-[0.18em]">{{ copy.eyebrow }}</p>
            }
            @if (copy.title) {
              <h2 class="text-3xl font-semibold tracking-tight">{{ copy.title }}</h2>
            }
            @if (_heroBullets().length) {
              <ul class="mt-5 space-y-2 text-sm">
                @for (bullet of _heroBullets(); track bullet) {
                  <li class="flex gap-2">
                    <svg aria-hidden="true" class="mt-0.5 size-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                    <span>{{ bullet }}</span>
                  </li>
                }
              </ul>
            }
          </div>
        }
      </aside>
    </section>
  `,
})
export class SplitLoginForm implements OnChanges {
  readonly title = input('Welcome back');
  readonly subtitle = input('Login to your Acme Inc account');
  readonly loginButtonText = input('Login');
  readonly registerButtonText = input('Create account');
  readonly showSocialLogin = input(true);
  readonly socialProviders = input<SplitLoginFormSocialProvider[]>([]);
  readonly showForgotPassword = input(true);
  readonly forgotPasswordUrl = input('#');
  readonly termsUrl = input('/terms');
  readonly privacyUrl = input('/privacy');
  readonly showAddressField = input(true);
  readonly defaultTab = input<SplitLoginFormTab>('signin');
  readonly imageUrl = input(
    'https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=800&auto=format&fit=crop',
  );
  readonly imageAlt = input('Team collaboration');
  readonly imageOverlay = input<SplitLoginFormImageOverlay>('none');
  readonly surface = input<SplitLoginFormSurface>('default');
  readonly heroCopy = input<SplitLoginFormHeroCopy | null>(null);
  readonly containerClassName = input('');

  readonly loginSubmit = output<SplitLoginFormLoginData>();
  readonly registerSubmit = output<SplitLoginFormRegisterData>();
  readonly socialSelect = output<string>();

  protected readonly _id = `oob-split-login-form-${++nextSplitLoginFormId}`;
  protected readonly _activeTab = signal<SplitLoginFormTab>('signin');
  protected readonly _loginSubmitted = signal(false);
  protected readonly _registerSubmitted = signal(false);
  protected readonly _submittedMessage = signal<string | null>(null);
  protected readonly _showLoginPassword = signal(false);
  protected readonly _showRegisterPassword = signal(false);
  protected readonly _showConfirmPassword = signal(false);

  readonly loginForm = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  readonly registerForm = new FormGroup(
    {
      fullName: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      username: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      email: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.email],
      }),
      password: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.minLength(8)],
      }),
      confirmPassword: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required],
      }),
      address: new FormControl('', { nonNullable: true }),
      agreeToTerms: new FormControl(false, {
        nonNullable: true,
        validators: [Validators.requiredTrue],
      }),
    },
    { validators: passwordsMatchValidator },
  );

  protected readonly _effectiveImageOverlay = computed<SplitLoginFormImageOverlay>(() =>
    this.heroCopy() && this.imageOverlay() === 'none' ? 'scrim' : this.imageOverlay(),
  );
  protected readonly _heroBullets = computed(() => this.heroCopy()?.bullets ?? []);

  protected readonly _socialProviders = computed<SocialButtonConfig[]>(() => {
    if (!this.showSocialLogin()) return [];

    return this.socialProviders().map((provider, index) => {
      const label = provider.label || `Provider ${index + 1}`;
      const kind = provider.kind ?? (label.toLowerCase().includes('github') ? 'github' : 'email');
      return {
        id: `${label}-${provider.href ?? index}`,
        label,
        kind,
      };
    });
  });

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultTab']) {
      this._activeTab.set(this.defaultTab() === 'register' ? 'register' : 'signin');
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

  protected get registerAgreeToTerms(): BooleanControl {
    return this.registerForm.controls.agreeToTerms;
  }

  protected _inputId(name: string): string {
    return `${this._id}-${name}`;
  }

  protected _containerClass(): string {
    return [
      'grid w-full max-w-5xl grid-cols-1 overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xl md:grid-cols-2 data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/80 data-[surface=glass]:backdrop-blur',
      this.containerClassName(),
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _tabClass(tab: SplitLoginFormTab): string {
    const base =
      'rounded-md px-3 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
    return this._activeTab() === tab
      ? `${base} bg-background text-foreground shadow-sm`
      : `${base} text-muted-foreground hover:bg-accent hover:text-foreground`;
  }

  protected _inputClass(withLeadingIcon = false, withTrailingButton = false): string {
    return [
      'focus-visible:ring-2 focus-visible:ring-ring',
      withLeadingIcon ? 'pl-10' : '',
      withTrailingButton ? 'pr-10' : '',
      this.surface() === 'glass' ? 'bg-background/70' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected isInvalid(control: AbstractControl, submitted: boolean): boolean {
    return control.invalid && (submitted || control.touched);
  }

  protected isConfirmPasswordInvalid(): boolean {
    return (
      this.isInvalid(this.registerConfirmPassword, this._registerSubmitted()) ||
      (this.registerForm.hasError('passwordMismatch') &&
        (this._registerSubmitted() || this.registerConfirmPassword.touched))
    );
  }

  protected emailError(control: TextControl): string {
    if (control.hasError('required')) return 'Email is required.';
    if (control.hasError('email')) return 'Enter a valid email address.';
    return 'Enter a valid email address.';
  }

  protected passwordError(control: TextControl): string {
    if (control.hasError('required')) return 'Password is required.';
    if (control.hasError('minlength')) return 'Password must be at least 8 characters.';
    return 'Password is required.';
  }

  protected confirmPasswordError(): string {
    if (this.registerConfirmPassword.hasError('required')) return 'Confirm your password.';
    if (this.registerForm.hasError('passwordMismatch')) return 'Passwords must match.';
    return 'Confirm your password.';
  }

  protected setActiveTab(tab: SplitLoginFormTab): void {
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

  protected onSocialClick(provider: SocialButtonConfig): void {
    this.socialSelect.emit(provider.label);
    this._submittedMessage.set(`Continuing with ${provider.label}.`);
  }

  protected onLoginSubmit(): void {
    this._loginSubmitted.set(true);
    this.loginForm.markAllAsTouched();
    if (this.loginForm.invalid) return;

    this.loginSubmit.emit(this.loginForm.getRawValue());
    this._submittedMessage.set('Signed in.');
  }

  protected onRegisterSubmit(): void {
    this._registerSubmitted.set(true);
    this.registerForm.markAllAsTouched();
    if (this.registerForm.invalid) return;

    const value = this.registerForm.getRawValue();
    const data: SplitLoginFormRegisterData = {
      fullName: value.fullName,
      username: value.username,
      email: value.email,
      password: value.password,
      confirmPassword: value.confirmPassword,
      agreeToTerms: value.agreeToTerms,
    };
    if (this.showAddressField() && value.address) data.address = value.address;

    this.registerSubmit.emit(data);
    this._submittedMessage.set('Account created.');
  }
}
