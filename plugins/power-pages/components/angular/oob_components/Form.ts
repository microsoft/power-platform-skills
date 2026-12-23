import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmProgress, HlmProgressIndicator } from '@spartan-ng/helm/progress';
import { HlmTextarea } from '@spartan-ng/helm/textarea';

/**
 * Form — config-driven reactive form for single-step forms and wizard flows.
 * Field types: text, email, password, number, tel, url, date, time, color,
 * range, select, radio, checkbox and textarea.
 * Accessibility: labelled form, linked labels, required/invalid ARIA, inline
 * alert errors, fieldset/legend radio groups and aria-current wizard progress.
 * Responsive: single-column by default; stacked is a one-column alias; two-column
 * switches at md; auto flows from one to two to three columns at md/lg.
 */
export type FormFieldType =
  | 'text'
  | 'email'
  | 'password'
  | 'number'
  | 'tel'
  | 'url'
  | 'date'
  | 'time'
  | 'color'
  | 'range'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'textarea';

export interface FormFieldOption {
  label: string;
  value: string | number;
}

export interface FormField {
  id: string;
  type: FormFieldType;
  label: string;
  placeholder?: string;
  required?: boolean;
  options?: FormFieldOption[];
  min?: number | string;
  max?: number | string;
  step?: number | string;
  rows?: number;
  value?: unknown;
  showIf?: (data: Record<string, unknown>) => boolean;
}

export interface FormStep {
  id: string;
  title: string;
  description?: string;
  fields: FormField[];
}

export type FormLayout = 'stacked' | 'single-column' | 'two-column' | 'auto';

const DEFAULT_FIELDS: FormField[] = [
  { id: 'name', type: 'text', label: 'Full name', placeholder: 'Ada Lovelace', required: true },
  { id: 'email', type: 'email', label: 'Email', placeholder: 'ada@example.com', required: true },
  {
    id: 'role',
    type: 'select',
    label: 'Role',
    options: [
      { value: 'admin', label: 'Administrator' },
      { value: 'editor', label: 'Editor' },
      { value: 'viewer', label: 'Viewer' },
    ],
  },
  { id: 'newsletter', type: 'checkbox', label: 'Subscribe to the newsletter' },
  { id: 'notes', type: 'textarea', label: 'Anything else?', placeholder: 'optional…', rows: 4 },
];

@Component({
  selector: 'oob-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    HlmButton,
    HlmInput,
    HlmLabel,
    HlmProgress,
    HlmProgressIndicator,
    HlmTextarea,
  ],
  template: `
    <form
      [formGroup]="form()"
      (ngSubmit)="onSubmit()"
      [attr.aria-labelledby]="title() ? _titleId : null"
      [attr.aria-label]="title() ? null : 'Form'"
      [attr.data-surface]="surface()"
      class="w-full max-w-2xl rounded-xl border border-border bg-card p-6 text-card-foreground data-[surface=elevated]:shadow-xl data-[surface=glass]:surface-glass data-[surface=glass]:border-border/60 data-[surface=glass]:bg-background/70 data-[surface=glass]:shadow-lg data-[surface=glass]:backdrop-blur"
    >
      @if (title()) {
        <h2 [id]="_titleId" class="text-xl font-semibold tracking-tight">{{ title() }}</h2>
      }
      @if (description()) {
        <p class="mt-1 text-sm text-muted-foreground">{{ description() }}</p>
      }

      @if (_isWizard()) {
        @if (showProgress()) {
          <div class="mt-6 space-y-3" aria-label="Form progress">
            <div class="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3" role="list">
              @for (step of _steps(); track step.id; let index = $index) {
                <div
                  role="listitem"
                  [attr.aria-current]="index === _currentStepIndex() ? 'step' : null"
                  [attr.data-active]="index === _currentStepIndex()"
                  class="rounded-md border border-border bg-muted px-2 py-1 data-[active=true]:border-primary data-[active=true]:bg-primary data-[active=true]:text-primary-foreground"
                >
                  {{ index + 1 }}. {{ step.title }}
                </div>
              }
            </div>
            <hlm-progress [value]="_progressValue()" [max]="100" aria-label="Wizard completion">
              <div hlmProgressIndicator></div>
            </hlm-progress>
          </div>
        }

        <section class="mt-6" role="region" [attr.aria-labelledby]="_stepTitleId">
          <p class="text-sm text-muted-foreground">
            Step {{ _currentStepIndex() + 1 }} of {{ _steps().length }}
          </p>
          <h3 [id]="_stepTitleId" class="mt-1 text-lg font-semibold tracking-tight">
            {{ _activeStep().title }}
          </h3>
          @if (_activeStep().description) {
            <p class="mt-1 text-sm text-muted-foreground">{{ _activeStep().description }}</p>
          }
        </section>
      }

      <div
        [attr.data-layout]="_layout()"
        class="mt-6 grid grid-cols-1 gap-4 md:data-[layout=two-column]:grid-cols-2 md:data-[layout=auto]:grid-cols-2 lg:data-[layout=auto]:grid-cols-3"
      >
        @for (field of _activeFields(); track field.id; let index = $index) {
          @if (_isVisible(field)) {
            @switch (field.type) {
              @case ('textarea') {
                <div [class]="_fieldWrapperClass(index)">
                  <label hlmLabel [attr.for]="_controlId(field.id)">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </label>
                  <textarea
                    hlmTextarea
                    [id]="_controlId(field.id)"
                    [formControlName]="field.id"
                    [placeholder]="field.placeholder ?? ''"
                    [rows]="field.rows ?? 4"
                    [attr.aria-required]="field.required ? 'true' : null"
                    [attr.aria-invalid]="_showError(field) ? 'true' : null"
                    [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                    class="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    (input)="_bumpValue()"
                  ></textarea>
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
              @case ('select') {
                <div [class]="_fieldWrapperClass(index)">
                  <label hlmLabel [attr.for]="_controlId(field.id)">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </label>
                  <select
                    hlmInput
                    [id]="_controlId(field.id)"
                    [formControlName]="field.id"
                    [attr.aria-required]="field.required ? 'true' : null"
                    [attr.aria-invalid]="_showError(field) ? 'true' : null"
                    [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                    class="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    (change)="_bumpValue()"
                  >
                    <option value="" disabled>{{ field.placeholder ?? 'Select…' }}</option>
                    @for (option of field.options ?? []; track option.value) {
                      <option [value]="_optionValue(option.value)">{{ option.label }}</option>
                    }
                  </select>
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
              @case ('radio') {
                <fieldset
                  [class]="_fieldWrapperClass(index)"
                  [attr.aria-required]="field.required ? 'true' : null"
                  [attr.aria-invalid]="_showError(field) ? 'true' : null"
                  [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                >
                  <legend class="text-sm font-medium text-foreground">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </legend>
                  <div class="mt-2 space-y-2">
                    @for (option of field.options ?? []; track option.value) {
                      <div class="flex items-center gap-2">
                        <input
                          type="radio"
                          [id]="_optionId(field.id, option.value)"
                          [formControlName]="field.id"
                          [value]="_optionValue(option.value)"
                          [attr.aria-required]="field.required ? 'true' : null"
                          class="size-4 border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                          (change)="_bumpValue()"
                        />
                        <label hlmLabel [attr.for]="_optionId(field.id, option.value)">
                          {{ option.label }}
                        </label>
                      </div>
                    }
                  </div>
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </fieldset>
              }
              @case ('checkbox') {
                <div [class]="_fieldWrapperClass(index)">
                  <div class="flex items-center gap-2">
                    <input
                      type="checkbox"
                      [id]="_controlId(field.id)"
                      [formControlName]="field.id"
                      [attr.aria-required]="field.required ? 'true' : null"
                      [attr.aria-invalid]="_showError(field) ? 'true' : null"
                      [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                      class="size-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                      (change)="_bumpValue()"
                    />
                    <label hlmLabel [attr.for]="_controlId(field.id)">
                      {{ field.label }}
                      @if (field.required) {
                        <span class="text-destructive">*</span>
                      }
                    </label>
                  </div>
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
              @case ('color') {
                <div [class]="_fieldWrapperClass(index)">
                  <label hlmLabel [attr.for]="_controlId(field.id)">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </label>
                  <input
                    type="color"
                    [id]="_controlId(field.id)"
                    [formControlName]="field.id"
                    [attr.aria-required]="field.required ? 'true' : null"
                    [attr.aria-invalid]="_showError(field) ? 'true' : null"
                    [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                    class="h-10 w-full rounded-md border border-input bg-background p-1 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    (input)="_bumpValue()"
                  />
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
              @case ('range') {
                <div [class]="_fieldWrapperClass(index)">
                  <label hlmLabel [attr.for]="_controlId(field.id)">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </label>
                  <input
                    type="range"
                    [id]="_controlId(field.id)"
                    [formControlName]="field.id"
                    [attr.min]="field.min ?? null"
                    [attr.max]="field.max ?? null"
                    [attr.step]="field.step ?? null"
                    [attr.aria-required]="field.required ? 'true' : null"
                    [attr.aria-invalid]="_showError(field) ? 'true' : null"
                    [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                    class="h-10 w-full accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    (input)="_bumpValue()"
                  />
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
              @default {
                <div [class]="_fieldWrapperClass(index)">
                  <label hlmLabel [attr.for]="_controlId(field.id)">
                    {{ field.label }}
                    @if (field.required) {
                      <span class="text-destructive">*</span>
                    }
                  </label>
                  <input
                    hlmInput
                    [id]="_controlId(field.id)"
                    [type]="field.type"
                    [formControlName]="field.id"
                    [placeholder]="field.placeholder ?? ''"
                    [attr.min]="field.min ?? null"
                    [attr.max]="field.max ?? null"
                    [attr.step]="field.step ?? null"
                    [attr.aria-required]="field.required ? 'true' : null"
                    [attr.aria-invalid]="_showError(field) ? 'true' : null"
                    [attr.aria-describedby]="_showError(field) ? _errorId(field.id) : null"
                    class="focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                    (input)="_bumpValue()"
                  />
                  @if (_showError(field)) {
                    <p [id]="_errorId(field.id)" role="alert" class="text-sm text-destructive">
                      {{ _errorMessage(field) }}
                    </p>
                  }
                </div>
              }
            }
          }
        }
      </div>

      <div class="mt-6 flex items-center gap-3">
        @if (_isWizard()) {
          <button
            hlmBtn
            variant="outline"
            type="button"
            [disabled]="_currentStepIndex() === 0"
            (click)="previousStep()"
          >
            Back
          </button>
          @if (_currentStepIndex() < _steps().length - 1) {
            <button hlmBtn type="button" (click)="nextStep()">Next</button>
          } @else {
            <button hlmBtn type="submit">{{ submitLabel() }}</button>
          }
        } @else {
          <button hlmBtn type="submit">{{ submitLabel() }}</button>
        }
      </div>

      @if (_submitted()) {
        <p class="mt-4 rounded-md bg-primary/10 px-3 py-2 text-sm text-primary" role="status">
          {{ successMessage() }}
        </p>
      }
    </form>
  `,
})
export class Form {
  private static _nextId = 0;

  protected readonly _uid = `oob-form-${Form._nextId++}`;
  protected readonly _titleId = `${this._uid}-title`;
  protected readonly _stepTitleId = `${this._uid}-step-title`;

  readonly title = input('Contact us');
  readonly description = input('Fill out the form below and we will get back to you shortly.');
  readonly submitLabel = input('Submit');
  readonly successMessage = input('Thanks — your response has been submitted.');
  readonly showProgress = input(true);
  readonly surface = input<'default' | 'glass' | 'elevated'>('default');
  readonly fieldReveal = input(false);
  readonly layout = input<FormLayout>('single-column');
  readonly fields = input<FormField[]>(DEFAULT_FIELDS);
  readonly steps = input<FormStep[]>([]);
  readonly submitted = output<Record<string, unknown>>();

  protected readonly _submitted = signal(false);
  protected readonly _currentStep = signal(0);
  protected readonly _valueRevision = signal(0);

  protected readonly _isWizard = computed(() => this.steps().length > 0);
  protected readonly _layout = computed<Exclude<FormLayout, 'stacked'>>(() => {
    const layout = this.layout();
    return layout === 'stacked' ? 'single-column' : layout;
  });
  protected readonly _steps = computed<FormStep[]>(() => {
    const steps = this.steps();
    if (steps.length > 0) return steps;
    return [
      {
        id: 'single-step',
        title: this.title() || 'Form',
        description: this.description(),
        fields: this.fields(),
      },
    ];
  });
  protected readonly _currentStepIndex = computed(() => {
    const last = Math.max(this._steps().length - 1, 0);
    return Math.min(this._currentStep(), last);
  });
  protected readonly _activeStep = computed(() => this._steps()[this._currentStepIndex()]);
  protected readonly _activeFields = computed(() => this._activeStep().fields);
  protected readonly _allFields = computed(() => {
    if (this.steps().length > 0) return this.steps().flatMap((step) => step.fields);
    return this.fields();
  });
  protected readonly _progressValue = computed(() => {
    const total = this._steps().length;
    if (total <= 1) return 100;
    return ((this._currentStepIndex() + 1) / total) * 100;
  });

  readonly form = computed(() => {
    const group: Record<string, FormControl> = {};
    for (const field of this._allFields()) {
      if (group[field.id]) continue;
      const validators = field.required ? [Validators.required] : [];
      if (field.type === 'email') validators.push(Validators.email);
      group[field.id] = new FormControl(this._initialValue(field), validators);
    }
    return new FormGroup(group);
  });

  protected _controlId(id: string): string {
    return `${this._uid}-${id}`;
  }

  protected _optionId(fieldId: string, optionValue: string | number): string {
    return `${this._controlId(fieldId)}-${String(optionValue).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  protected _optionValue(value: string | number): string {
    return String(value);
  }

  protected _errorId(id: string): string {
    return `${this._controlId(id)}-error`;
  }

  protected _fieldWrapperClass(index: number): string {
    const reveal = this.fieldReveal()
      ? ` animate-reveal animate-reveal-${Math.min(index + 1, 6)} motion-reduce:animate-none`
      : '';
    return `flex flex-col gap-1.5${reveal}`;
  }

  protected _bumpValue(): void {
    this._valueRevision.update((value) => value + 1);
  }

  protected _isVisible(field: FormField): boolean {
    this._valueRevision();
    if (!field.showIf) return true;
    try {
      return field.showIf(this.form().getRawValue() as Record<string, unknown>);
    } catch {
      return false;
    }
  }

  protected _showError(field: FormField): boolean {
    const control = this.form().get(field.id);
    return !!control && control.invalid && control.touched;
  }

  protected _errorMessage(field: FormField): string {
    const errors = this.form().get(field.id)?.errors;
    if (errors?.['required']) return `${field.label} is required`;
    if (errors?.['email']) return 'Please enter a valid email address';
    return `${field.label} is invalid`;
  }

  nextStep(): void {
    if (!this._validateFields(this._activeFields())) return;
    this._currentStep.set(Math.min(this._currentStepIndex() + 1, this._steps().length - 1));
  }

  previousStep(): void {
    this._currentStep.set(Math.max(this._currentStepIndex() - 1, 0));
  }

  onSubmit(): void {
    const fieldsToValidate = this._isWizard() ? this._allFields() : this.fields();
    if (!this._validateFields(fieldsToValidate)) {
      this._focusFirstInvalidStep();
      return;
    }

    const values = this.form().getRawValue() as Record<string, unknown>;
    this.submitted.emit(values);
    this._submitted.set(true);
  }

  private _validateFields(fields: FormField[]): boolean {
    let valid = true;
    for (const field of fields) {
      if (!this._isVisible(field)) continue;
      const control = this.form().get(field.id);
      if (!control) continue;
      control.markAsTouched();
      control.updateValueAndValidity();
      if (control.invalid) valid = false;
    }
    this._bumpValue();
    return valid;
  }

  private _focusFirstInvalidStep(): void {
    if (!this._isWizard()) return;
    const stepIndex = this._steps().findIndex((step) =>
      step.fields.some((field) => this._isVisible(field) && this.form().get(field.id)?.invalid),
    );
    if (stepIndex >= 0) this._currentStep.set(stepIndex);
  }

  private _initialValue(field: FormField): unknown {
    if (field.value !== undefined) return field.value;
    switch (field.type) {
      case 'checkbox':
        return false;
      case 'color':
        return '';
      case 'range':
        return field.min ?? 0;
      default:
        return '';
    }
  }
}
