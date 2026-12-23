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
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSeparator } from '@spartan-ng/helm/separator';
import type { OobLink } from '@/lib/oob';

export type LoginFormTab = 'signin' | 'register';
export type LoginFormLayout = 'card' | 'centered' | 'split';
export type LoginFormSurface = 'default' | 'glass';
export type LoginFormSocialProvider = 'none' | 'github' | 'email';
export type LoginFormSocialStyle = 'icon' | 'pill';

type TextControl = FormControl<string>;

interface SocialButtonConfig {
  id: string;
  label: string;
  kind: 'github' | 'email';
}

let nextLoginFormId = 0;

/**
 * LoginForm — tabbed sign-in/register composite with email/password forms and optional social login.
 * Variants: `defaultTab` (`signin`, `register`), `surface` (`default`, `glass`), `socialStyle` (`icon`, `pill`), and legacy `layout` (`card`, `centered`, `split`).
 * Accessibility: labelled forms, tablist semantics, labelled inputs, validation alerts, and password visibility toggles with pressed state.
 * Responsive: centered/card layouts stay compact; split layout becomes a two-column card from `md` upward.
 */
@Component({
  selector: 'oob-login-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, HlmButton, HlmCard, HlmInput, HlmLabel, HlmSeparator],
  template: `
    <div
      [attr.data-layout]="layout()"
      class="w-full data-[layout=centered]:flex data-[layout=centered]:min-h-[480px] data-[layout=centered]:items-center data-[layout=centered]:justify-center"
    >
      <section
        hlmCard
        [attr.data-layout]="layout()"
        [attr.data-surface]="surface()"
        class="overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm data-[layout=card]:mx-auto data-[layout=card]:w-full data-[layout=card]:max-w-md data-[layout=centered]:mx-auto data-[layout=centered]:w-full data-[layout=centered]:max-w-md data-[layout=split]:grid data-[layout=split]:w-full md:data-[layout=split]:grid-cols-2 data-[surface=glass]:surface-glass data-[surface=glass]:bg-background/60 data-[surface=glass]:backdrop-blur"
      >
        @if (layout() === 'split') {
          <aside class="hidden bg-primary p-10 text-primary-foreground md:flex md:flex-col md:justify-between">
            <span class="text-lg font-semibold">{{ brand() }}</span>
            <blockquote class="text-sm text-primary-foreground/80">{{ asideQuote() }}</blockquote>
          </aside>
        }

        <div class="p-6 sm:p-8">
          <div class="mb-6">
            <h1 [id]="_inputId('title')" class="text-3xl font-semibold tracking-tight">
              {{ title() }}
            </h1>
            <p class="mt-2 text-sm text-muted-foreground">{{ subtitle() }}</p>
          </div>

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
              Register
            </button>
          </div>

          @if (_activeTab() === 'signin') {
            <div
              role="tabpanel"
              [id]="_inputId('panel-signin')"
              [attr.aria-labelledby]="_inputId('tab-signin')"
              class="space-y-4"
            >
              @if (_socialProviders().length) {
                <div class="flex flex-col gap-2">
                  @for (provider of _socialProviders(); track provider.id) {
                    <button
                      hlmBtn
                      variant="outline"
                      type="button"
                      [class]="_socialButtonClass()"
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
                      <span>{{ provider.label }}</span>
                    </button>
                  }
                </div>
                <div class="my-5 flex items-center gap-3" aria-hidden="true">
                  <hlm-separator class="flex-1" />
                  <span class="text-xs font-medium uppercase text-muted-foreground">OR</span>
                  <hlm-separator class="flex-1" />
                </div>
              }

              <form
                [formGroup]="signinForm"
                aria-label="Sign in"
                class="space-y-4"
                (ngSubmit)="onSigninSubmit()"
              >
                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('signin-email')">Email</label>
                  <input
                    hlmInput
                    [id]="_inputId('signin-email')"
                    type="email"
                    formControlName="email"
                    placeholder="m@example.com"
                    required
                    aria-required="true"
                    [attr.aria-invalid]="isInvalid(signinEmail, _signinSubmitted()) ? 'true' : 'false'"
                    [attr.aria-describedby]="isInvalid(signinEmail, _signinSubmitted()) ? _inputId('signin-email-error') : null"
                    [class]="_inputClass()"
                  />
                  @if (isInvalid(signinEmail, _signinSubmitted())) {
                    <p [id]="_inputId('signin-email-error')" role="alert" class="text-sm text-destructive">
                      {{ emailError(signinEmail) }}
                    </p>
                  }
                </div>

                <div class="space-y-2">
                  <div class="flex items-center justify-between gap-3">
                    <label hlmLabel [attr.for]="_inputId('signin-password')">Password</label>
                    @if (_showForgotPassword()) {
                      <a
                        [attr.href]="_forgotPasswordHref()"
                        class="text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {{ _forgotPasswordLabel() }}
                      </a>
                    }
                  </div>
                  <div class="relative">
                    <input
                      hlmInput
                      [id]="_inputId('signin-password')"
                      [type]="_showSigninPassword() ? 'text' : 'password'"
                      formControlName="password"
                      placeholder="••••••••"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(signinPassword, _signinSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(signinPassword, _signinSubmitted()) ? _inputId('signin-password-error') : null"
                      [class]="_inputClass(false, true)"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="_showSigninPassword() ? 'Hide sign-in password' : 'Show sign-in password'"
                      [attr.aria-pressed]="_showSigninPassword() ? 'true' : 'false'"
                      (click)="toggleSigninPassword()"
                    >
                      <svg aria-hidden="true" class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    </button>
                  </div>
                  @if (isInvalid(signinPassword, _signinSubmitted())) {
                    <p [id]="_inputId('signin-password-error')" role="alert" class="text-sm text-destructive">
                      Password is required.
                    </p>
                  }
                </div>

                @if (showRemember()) {
                  <label class="flex items-center gap-2 text-sm text-muted-foreground">
                    <input type="checkbox" class="size-4 rounded border-input accent-primary focus-visible:ring-2 focus-visible:ring-ring" />
                    Remember me
                  </label>
                }

                <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                  {{ _loginButtonText() }}
                </button>
              </form>

              <p class="text-center text-sm text-muted-foreground">
                Don't have an account?
                <button
                  type="button"
                  class="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  (click)="setActiveTab('register')"
                >
                  Sign up
                </button>
              </p>
            </div>
          } @else {
            <div
              role="tabpanel"
              [id]="_inputId('panel-register')"
              [attr.aria-labelledby]="_inputId('tab-register')"
              class="space-y-4"
            >
              <form
                [formGroup]="registerForm"
                aria-label="Create account"
                class="space-y-4"
                (ngSubmit)="onRegisterSubmit()"
              >
                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('register-name')">Full name</label>
                  <input
                    hlmInput
                    [id]="_inputId('register-name')"
                    type="text"
                    formControlName="name"
                    placeholder="Jane Doe"
                    required
                    aria-required="true"
                    [attr.aria-invalid]="isInvalid(registerName, _registerSubmitted()) ? 'true' : 'false'"
                    [attr.aria-describedby]="isInvalid(registerName, _registerSubmitted()) ? _inputId('register-name-error') : null"
                    [class]="_inputClass()"
                  />
                  @if (isInvalid(registerName, _registerSubmitted())) {
                    <p [id]="_inputId('register-name-error')" role="alert" class="text-sm text-destructive">
                      Name is required.
                    </p>
                  }
                </div>

                <div class="space-y-2">
                  <label hlmLabel [attr.for]="_inputId('register-email')">Email</label>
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
                      placeholder="jane@example.com"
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
                  <label hlmLabel [attr.for]="_inputId('register-password')">Password</label>
                  <div class="relative">
                    <input
                      hlmInput
                      [id]="_inputId('register-password')"
                      [type]="_showRegisterPassword() ? 'text' : 'password'"
                      formControlName="password"
                      placeholder="••••••••"
                      required
                      aria-required="true"
                      [attr.aria-invalid]="isInvalid(registerPassword, _registerSubmitted()) ? 'true' : 'false'"
                      [attr.aria-describedby]="isInvalid(registerPassword, _registerSubmitted()) ? _inputId('register-password-error') : null"
                      [class]="_inputClass(false, true)"
                    />
                    <button
                      type="button"
                      class="absolute right-2 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      [attr.aria-label]="_showRegisterPassword() ? 'Hide register password' : 'Show register password'"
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
                      Password is required.
                    </p>
                  }
                </div>

                @if (showAddressField()) {
                  <div class="space-y-2">
                    <label hlmLabel [attr.for]="_inputId('register-address')">Address</label>
                    <input
                      hlmInput
                      [id]="_inputId('register-address')"
                      type="text"
                      formControlName="address"
                      placeholder="123 Main St, City, State"
                      [class]="_inputClass()"
                    />
                  </div>
                }

                <button hlmBtn type="submit" class="w-full focus-visible:ring-2 focus-visible:ring-ring">
                  {{ registerButtonText() }}
                </button>
              </form>

              <p class="text-center text-sm text-muted-foreground">
                Already have an account?
                <button
                  type="button"
                  class="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  (click)="setActiveTab('signin')"
                >
                  Sign in
                </button>
              </p>
            </div>
          }

          @if (_submittedMessage(); as message) {
            <p class="mt-4 rounded-md bg-primary/10 px-3 py-2 text-center text-sm text-primary">
              {{ message }}
            </p>
          }
        </div>
      </section>
    </div>
  `,
})
export class LoginForm implements OnChanges {
  readonly brand = input('Acme');
  readonly title = input('Login to your account');
  readonly subtitle = input('Enter your email below to login to your account');
  readonly loginButtonText = input('Login');
  readonly registerButtonText = input('Create account');
  readonly submitLabel = input<string | null>(null);
  readonly defaultTab = input<LoginFormTab>('signin');
  readonly layout = input<LoginFormLayout>('card');
  readonly surface = input<LoginFormSurface>('default');
  readonly socialProvider = input<LoginFormSocialProvider>('none');
  readonly socialStyle = input<LoginFormSocialStyle>('icon');
  readonly showSocialLogin = input(true);
  readonly showAddressField = input(true);
  readonly showForgotPassword = input(true);
  readonly showForgot = input<boolean | null>(null);
  readonly forgotPasswordUrl = input('#');
  readonly forgotLink = input<OobLink>({ label: 'Forgot your password?', href: '#' });
  readonly providers = input<OobLink[]>([]);
  readonly showRemember = input(false);
  readonly signupPrompt = input("Don't have an account?");
  readonly signupLink = input<OobLink | null>({ label: 'Sign up', href: '#' });
  readonly asideQuote = input(
    '“This product saved our team countless hours every week.” — A happy customer',
  );

  protected readonly _id = `oob-login-form-${++nextLoginFormId}`;
  protected readonly _activeTab = signal<LoginFormTab>('signin');
  protected readonly _signinSubmitted = signal(false);
  protected readonly _registerSubmitted = signal(false);
  protected readonly _submittedMessage = signal<string | null>(null);
  protected readonly _showSigninPassword = signal(false);
  protected readonly _showRegisterPassword = signal(false);

  /** Emits the sign-in form values. Wire real authentication here. */
  readonly loginSubmit = output<Record<string, unknown>>();
  /** Emits the register form values. Wire real account creation here. */
  readonly registerSubmit = output<Record<string, unknown>>();
  /** Emits the chosen social provider name. */
  readonly socialSelect = output<string>();

  readonly signinForm = new FormGroup({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  readonly registerForm = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    address: new FormControl('', { nonNullable: true }),
  });

  protected readonly _socialProviders = computed<SocialButtonConfig[]>(() => {
    if (!this.showSocialLogin()) return [];

    const provider = this.socialProvider();
    if (provider === 'github') return [{ id: 'github', label: 'GitHub', kind: 'github' }];
    if (provider === 'email') return [{ id: 'email', label: 'Email link', kind: 'email' }];

    return this.providers().map((item, index) => ({
      id: `${item.href ?? item.label}-${index}`,
      label: item.label,
      kind: item.label.toLowerCase().includes('github') ? 'github' : 'email',
    }));
  });

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultTab']) {
      const tab = this.defaultTab();
      this._activeTab.set(tab === 'register' ? 'register' : 'signin');
    }
  }

  protected get signinEmail(): TextControl {
    return this.signinForm.controls.email;
  }

  protected get signinPassword(): TextControl {
    return this.signinForm.controls.password;
  }

  protected get registerName(): TextControl {
    return this.registerForm.controls.name;
  }

  protected get registerEmail(): TextControl {
    return this.registerForm.controls.email;
  }

  protected get registerPassword(): TextControl {
    return this.registerForm.controls.password;
  }

  protected _inputId(name: string): string {
    return `${this._id}-${name}`;
  }

  protected _tabClass(tab: LoginFormTab): string {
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

  protected _socialButtonClass(): string {
    return [
      'w-full gap-2 focus-visible:ring-2 focus-visible:ring-ring',
      this.socialStyle() === 'pill' ? 'rounded-full bg-muted text-foreground hover:bg-accent' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  protected _showForgotPassword(): boolean {
    return this.showForgot() ?? this.showForgotPassword();
  }

  protected _forgotPasswordHref(): string {
    return this.forgotPasswordUrl() || this.forgotLink().href || '#';
  }

  protected _forgotPasswordLabel(): string {
    return this.forgotLink().label || 'Forgot your password?';
  }

  protected _loginButtonText(): string {
    return this.submitLabel() ?? this.loginButtonText();
  }

  protected isInvalid(control: TextControl, submitted: boolean): boolean {
    return control.invalid && (submitted || control.touched);
  }

  protected emailError(control: TextControl): string {
    if (control.hasError('required')) return 'Email is required.';
    if (control.hasError('email')) return 'Enter a valid email address.';
    return 'Enter a valid email address.';
  }

  protected setActiveTab(tab: LoginFormTab): void {
    this._activeTab.set(tab);
    this._submittedMessage.set(null);
  }

  protected toggleSigninPassword(): void {
    this._showSigninPassword.update((value) => !value);
  }

  protected toggleRegisterPassword(): void {
    this._showRegisterPassword.update((value) => !value);
  }

  protected onSocialClick(provider: SocialButtonConfig): void {
    this.socialSelect.emit(provider.label);
    this._submittedMessage.set(`Continuing with ${provider.label}…`);
  }

  protected onSigninSubmit(): void {
    this._signinSubmitted.set(true);
    this.signinForm.markAllAsTouched();
    if (this.signinForm.invalid) return;

    this.loginSubmit.emit(this.signinForm.getRawValue());
    this._submittedMessage.set('Signed in.');
  }

  protected onRegisterSubmit(): void {
    this._registerSubmitted.set(true);
    this.registerForm.markAllAsTouched();
    if (this.registerForm.invalid) return;

    this.registerSubmit.emit(this.registerForm.getRawValue());
    this._submittedMessage.set('Account created.');
  }
}
