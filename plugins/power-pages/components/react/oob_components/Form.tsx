import React from "react";
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { ChevronLeft, ChevronRight, Check, CircleAlert, Info, Calendar as CalendarIcon } from "lucide-react";
import { cn, type OOBStyle } from "@/lib/utils";
import { format } from "date-fns";

/**
 * OOB Form Component - Context-Aware Multi-Step Forms
 * 
 * This form system inherits all styling from its parent section context.
 * Supports single-step and multi-step forms with validation and progress tracking.
 * 
 * Usage Examples:
 * 
 * // Single-step form in neutral section
 * <section className="section-neutral w-full py-16">
 *   <OOBForm
 *     title="Contact Us"
 *     fields={contactFields}
 *     onSubmit={handleSubmit}
 *   />
 * </section>
 * 
 * // Multi-step form in branded section
 * <section className="section-branded w-full py-16">
 *   <OOBForm
 *     title="Registration"
 *     steps={registrationSteps}
 *     onSubmit={handleRegistration}
 *     showProgress
 *   />
 * </section>
 */

// Field type definitions
export type FieldType = 
  | "text" | "email" | "password" | "number" | "tel" | "url"
  | "textarea" | "select" | "checkbox" | "radio" | "date" | "file"
  | "range" | "color" | "time" | "datetime-local";

export interface FieldOption {
  value: string | number;
  label: string;
  disabled?: boolean;
}

export interface FormField {
  id: string;
  type: FieldType;
  label: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  description?: string;
  error?: string;
  value?: any;
  
  // Field-specific props
  options?: FieldOption[]; // For select, radio
  multiple?: boolean; // For select, file
  min?: number | string;
  max?: number | string;
  step?: number;
  pattern?: string;
  maxLength?: number;
  rows?: number; // For textarea
  accept?: string; // For file
  
  // Calendar-specific props
  calendarProps?: {
    mode?: "single" | "multiple" | "range";
    disabled?: (date: Date) => boolean;
    fromDate?: Date;
    toDate?: Date;
    numberOfMonths?: number;
    showOutsideDays?: boolean;
  };
  dateFormat?: string; // Format for display (default: "PPP")
  useCalendarPicker?: boolean; // Use calendar picker instead of native date input
  
  // Validation
  validator?: (value: any) => string | null;
  dependencies?: string[]; // Field IDs this field depends on
  
  // Conditional display
  showIf?: (formData: Record<string, any>) => boolean;
  
  // Custom components
  renderCustom?: (field: FormField, value: any, onChange: (value: any) => void) => React.ReactNode;
}

export interface FormStep {
  id: string;
  title: string;
  description?: string;
  fields: FormField[];
  
  // Step validation
  validator?: (stepData: Record<string, any>, allData: Record<string, any>) => Record<string, string>;
  
  // Step completion requirements
  requiredFields?: string[];
  
  // Custom step content
  renderCustom?: (step: FormStep, fields: React.ReactNode[]) => React.ReactNode;
}

export interface FormAction {
  label: string;
  type?: "submit" | "button" | "reset";
  variant?: "primary" | "secondary" | "outline" | "destructive";
  onClick?: (formData: Record<string, any>, currentStep?: number) => void;
  disabled?: boolean | ((formData: Record<string, any>) => boolean);
  loading?: boolean;
  icon?: React.ReactNode;
}

export interface OOBFormProps {
  // Basic form configuration
  style?: OOBStyle;
  title?: string;
  description?: string;
  
  // Single-step form
  fields?: FormField[];
  
  // Multi-step form
  steps?: FormStep[];
  currentStep?: number;
  onStepChange?: (step: number) => void;
  showReviewStep?: boolean; // Show auto-generated review step before submission
  
  // Form behavior
  initialData?: Record<string, any>;
  onSubmit: (data: Record<string, any>) => void | Promise<void>;
  onChange?: (data: Record<string, any>) => void;
  onValidate?: (data: Record<string, any>) => Record<string, string>;
  
  // UI configuration
  showProgress?: boolean;
  showStepNumbers?: boolean;
  actions?: FormAction[];
  surface?: "default" | "glass" | "elevated";
  fieldReveal?: boolean;
  
  // Layout and styling
  className?: string;
  cardClassName?: string;
  headerClassName?: string;
  contentClassName?: string;
  footerClassName?: string;
  layout?: "single-column" | "two-column" | "auto";
  sectionType?: "neutral" | "branded" | "hero" | "cta" | "accent" | "muted";
  
  // State management
  loading?: boolean;
  disabled?: boolean;
  
  // Validation
  validateOnChange?: boolean;
  validateOnBlur?: boolean;
  
  // Success/Error states
  successMessage?: string;
  errorMessage?: string;
  
  // Custom components
  renderHeader?: (title?: string, description?: string) => React.ReactNode;
  renderFooter?: (actions: FormAction[], currentStep?: number, totalSteps?: number) => React.ReactNode;
}

function AccessibleFormSlider({
  controlId,
  labelledBy,
  describedBy,
  invalid,
  ...props
}: React.ComponentProps<typeof Slider> & {
  controlId: string;
  labelledBy: string;
  describedBy?: string;
  invalid: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const thumbs = containerRef.current?.querySelectorAll<HTMLElement>('[role="slider"]');
    thumbs?.forEach((thumb, index) => {
      thumb.id = index === 0 ? controlId : `${controlId}-${index + 1}`;
      thumb.setAttribute("aria-labelledby", labelledBy);
      if (describedBy) {
        thumb.setAttribute("aria-describedby", describedBy);
      } else {
        thumb.removeAttribute("aria-describedby");
      }
      thumb.setAttribute("aria-invalid", String(invalid));
    });
  }, [controlId, describedBy, invalid, labelledBy]);

  return (
    <div ref={containerRef}>
      <Slider {...props} />
    </div>
  );
}

export default function OOBForm({
  style,
  title,
  description,
  fields,
  steps,
  currentStep: controlledStep,
  onStepChange,
  showReviewStep = true,
  initialData = {},
  onSubmit,
  onChange,
  onValidate,
  showProgress = false,
  showStepNumbers = true,
  actions,
  surface = "default",
  fieldReveal = false,
  cardClassName,
  headerClassName,
  contentClassName,
  footerClassName,
  layout = "single-column",
  sectionType = "neutral",
  loading = false,
  disabled = false,
  validateOnChange = false,
  validateOnBlur = true,
  successMessage,
  errorMessage,
  renderHeader,
  renderFooter,
}: OOBFormProps) {
  const instanceId = React.useId();
  const formRef = React.useRef<HTMLFormElement>(null);
  const getFieldIds = React.useCallback((fieldId: string) => {
    const controlId = `${instanceId}-${fieldId}`;
    return {
      controlId,
      labelId: `${controlId}-label`,
      descriptionId: `${controlId}-description`,
      errorId: `${controlId}-error`,
    };
  }, [instanceId]);
  
  // Determine if this is a multi-step form
  const isMultiStep = !!steps && steps.length > 1;
  const isControlled = controlledStep !== undefined && onStepChange !== undefined;
  
  // Create enhanced steps with review step
  const enhancedSteps = React.useMemo(() => {
    if (!isMultiStep || !steps) return steps;
    
    if (showReviewStep) {
      const reviewStep: FormStep = {
        id: 'review',
        title: 'Review & Submit',
        description: 'Please review your information before submitting',
        fields: [],
        renderCustom: () => renderReviewStep()
      };
      return [...steps, reviewStep];
    }
    
    return steps;
  }, [steps, isMultiStep, showReviewStep]);
  
  const totalSteps = enhancedSteps?.length || 0;
  
  // Internal state for uncontrolled multi-step
  const [internalStep, setInternalStep] = React.useState(0);
  const currentStepIndex = isControlled ? controlledStep : internalStep;
  
  // Get contextual input class
  const getContextualInputClass = React.useCallback(() => {
    switch (sectionType) {
      case 'branded':
      case 'hero':
      case 'cta':
        return 'input-on-branded';
      case 'accent':
        return 'input-on-accent';
      case 'muted':
        return 'input-on-muted';
      case 'neutral':
      default:
        return 'input-on-neutral';
    }
  }, [sectionType]);

  const getSurfaceCardClass = React.useCallback(() => {
    switch (surface) {
      case 'glass':
        return 'surface-glass border-border/60 rounded-[var(--radius-lg)] shadow-[var(--shadow-2)]';
      case 'elevated':
        return 'rounded-[var(--radius-lg)] shadow-[var(--shadow-3)]';
      case 'default':
      default:
        return '';
    }
  }, [surface]);

  const getEnhancedInputClass = React.useCallback((baseClassName?: string) => cn(
    baseClassName,
    surface !== 'default' && getContextualInputClass(),
    surface !== 'default' && 'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
  ), [surface, getContextualInputClass]);

  const getRevealClass = React.useCallback((index = 0) => (
    fieldReveal ? `animate-reveal animate-reveal-${Math.min(index + 1, 6)}` : undefined
  ), [fieldReveal]);
  
  // Form data stateclasses based on section type prop
  const getContextualCardClass = React.useCallback(() => {
    switch (sectionType) {
      case 'branded':
      case 'hero':
      case 'cta':
        return 'card-on-branded';
      case 'accent':
        return 'card-on-accent';
      case 'muted':
        return 'card-on-muted';
      case 'neutral':
      default:
        return 'card-on-neutral';
    }
  }, [sectionType]);
  
  const getContextualButtonClass = React.useCallback((variant: string) => {
    switch (sectionType) {
      case 'branded':
      case 'hero':
      case 'cta':
        return variant === 'primary' ? 'btn-on-branded-primary' : 'btn-on-branded-outline';
      case 'accent':
        return variant === 'primary' ? 'btn-on-accent-primary' : 'btn-on-accent-secondary';
      case 'muted':
        return variant === 'primary' ? 'btn-on-muted-primary' : 'btn-on-muted-secondary';
      case 'neutral':
      default:
        return variant === 'primary' ? 'btn-on-neutral-primary' : 'btn-on-neutral-secondary';
    }
  }, [sectionType]);
  
  // Get current step or create single step from fields
  const currentStepData = React.useMemo(() => {
    if (isMultiStep && enhancedSteps) {
      return enhancedSteps[currentStepIndex] || enhancedSteps[0];
    }
    return {
      id: 'single-step',
      title: title || 'Form',
      fields: fields || []
    };
  }, [isMultiStep, enhancedSteps, currentStepIndex, title, fields]);
  
  // Form data state
  const [formData, setFormData] = React.useState<Record<string, any>>(initialData);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [, setTouched] = React.useState<Record<string, boolean>>({});
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  
  // Validate a single field
  const validateField = React.useCallback((field: FormField, value: any): string | null => {
    // Required validation
    if (field.required && (!value || value === '' || (Array.isArray(value) && value.length === 0))) {
      return `${field.label} is required`;
    }
    
    // Custom validator
    if (field.validator && value) {
      return field.validator(value);
    }
    
    // Type-specific validation
    if (value && value !== '') {
      switch (field.type) {
        case 'email':
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(value)) {
            return 'Please enter a valid email address';
          }
          break;
        case 'number':
          if (isNaN(value)) {
            return 'Please enter a valid number';
          }
          if (field.min !== undefined && value < field.min) {
            return `Value must be at least ${field.min}`;
          }
          if (field.max !== undefined && value > field.max) {
            return `Value must be no more than ${field.max}`;
          }
          break;
        case 'tel':
          const phoneRegex = /^[\+]?[0-9\s\-\(\)]+$/;
          if (!phoneRegex.test(value)) {
            return 'Please enter a valid phone number';
          }
          break;
        case 'url':
          try {
            new URL(value);
          } catch {
            return 'Please enter a valid URL';
          }
          break;
      }
      
      // Pattern validation
      if (field.pattern && !new RegExp(field.pattern).test(value)) {
        return `Please match the required format`;
      }
      
      // Length validation
      if (field.maxLength && value.length > field.maxLength) {
        return `Maximum length is ${field.maxLength} characters`;
      }
    }
    
    return null;
  }, []);
  
  // Validate current step
  const validateStep = React.useCallback((stepData: FormStep): Record<string, string> => {
    const stepErrors: Record<string, string> = {};
    
    // Validate all visible fields in current step
    stepData.fields.forEach(field => {
      if (field.showIf && !field.showIf(formData)) {
        return; // Skip hidden fields
      }
      
      const value = formData[field.id];
      const error = validateField(field, value);
      if (error) {
        stepErrors[field.id] = error;
      }
    });
    
    // Custom step validation
    if (stepData.validator) {
      const customErrors = stepData.validator(formData, formData);
      Object.assign(stepErrors, customErrors);
    }
    
    return stepErrors;
  }, [formData, validateField]);
  
  // Handle field value change
  const handleFieldChange = React.useCallback((fieldId: string, value: any) => {
    const newData = { ...formData, [fieldId]: value };
    setFormData(newData);
    
    // Clear error for this field
    if (errors[fieldId]) {
      setErrors(prev => {
        const { [fieldId]: _removed, ...rest } = prev;
        return rest;
      });
    }
    
    // Validate on change if enabled
    if (validateOnChange) {
      const field = currentStepData.fields.find(f => f.id === fieldId);
      if (field) {
        const error = validateField(field, value);
        if (error) {
          setErrors(prev => ({ ...prev, [fieldId]: error }));
        }
      }
    }
    
    // Call onChange callback
    if (onChange) {
      onChange(newData);
    }
  }, [formData, errors, validateOnChange, currentStepData.fields, validateField, onChange]);
  
  // Handle field blur
  const handleFieldBlur = React.useCallback((fieldId: string) => {
    setTouched(prev => ({ ...prev, [fieldId]: true }));
    
    if (validateOnBlur) {
      const field = currentStepData.fields.find(f => f.id === fieldId);
      if (field) {
        const value = formData[fieldId];
        const error = validateField(field, value);
        setErrors(prev => {
          const { [fieldId]: _removed, ...rest } = prev;
          return error ? { ...rest, [fieldId]: error } : rest;
        });
      }
    }
  }, [validateOnBlur, currentStepData.fields, formData, validateField]);
  
  // Navigate to next step
  const goToNextStep = React.useCallback(() => {
    if (!isMultiStep || !enhancedSteps || currentStepIndex >= enhancedSteps.length - 1) return;
    
    // Validate current step before proceeding
    const stepErrors = validateStep(currentStepData);
    if (Object.keys(stepErrors).length > 0) {
      setErrors(stepErrors);
      return;
    }
    
    const nextStep = currentStepIndex + 1;
    if (isControlled && onStepChange) {
      onStepChange(nextStep);
    } else {
      setInternalStep(nextStep);
    }
  }, [isMultiStep, enhancedSteps, currentStepIndex, validateStep, currentStepData, isControlled, onStepChange]);
  
  // Navigate to previous step
  const goToPreviousStep = React.useCallback(() => {
    if (!isMultiStep || currentStepIndex <= 0) return;
    
    const prevStep = currentStepIndex - 1;
    if (isControlled && onStepChange) {
      onStepChange(prevStep);
    } else {
      setInternalStep(prevStep);
    }
  }, [isMultiStep, currentStepIndex, isControlled, onStepChange]);
  
  // Handle form submission
  const handleSubmit = React.useCallback(async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    
    setIsSubmitting(true);
    
    try {
      // Validate all steps if multi-step, or current step if single-step
      let allErrors: Record<string, string> = {};
      
      if (isMultiStep && steps) {
        // Validate all steps (excluding review step)
        steps.forEach(step => {
          const stepErrors = validateStep(step);
          Object.assign(allErrors, stepErrors);
        });
      } else {
        // Validate current step
        allErrors = validateStep(currentStepData);
      }
      
      // Custom form validation
      if (onValidate) {
        const customErrors = onValidate(formData);
        Object.assign(allErrors, customErrors);
      }
      
      if (Object.keys(allErrors).length > 0) {
        setErrors(allErrors);
        
        // If multi-step, navigate to first step with errors
        if (isMultiStep && steps) {
          for (let i = 0; i < steps.length; i++) {
            const stepFields = steps[i].fields.map(f => f.id);
            const hasStepErrors = stepFields.some(fieldId => allErrors[fieldId]);
            if (hasStepErrors) {
              if (isControlled && onStepChange) {
                onStepChange(i);
              } else {
                setInternalStep(i);
              }
              break;
            }
          }
        }

        window.requestAnimationFrame(() => {
          formRef.current
            ?.querySelector<HTMLElement>(
              'input[aria-invalid="true"], textarea[aria-invalid="true"], button[aria-invalid="true"], [role="slider"][aria-invalid="true"], [role="radio"][aria-invalid="true"], [role="checkbox"][aria-invalid="true"], [tabindex][aria-invalid="true"]',
            )
            ?.focus();
        });
        
        return;
      }
      
      // Submit the form
      await onSubmit(formData);
      
    } finally {
      setIsSubmitting(false);
    }
  }, [isMultiStep, steps, currentStepData, validateStep, onValidate, formData, onSubmit, isControlled, onStepChange]);
  
  // Render a single field
  const renderField = React.useCallback((field: FormField, index = 0) => {
    // Check if field should be shown
    if (field.showIf && !field.showIf(formData)) {
      return null;
    }
    
    const value = formData[field.id];
    const error = errors[field.id];
    const isFieldDisabled = disabled || !!field.disabled;
    const { controlId, labelId, descriptionId, errorId } = getFieldIds(field.id);
    const describedBy = [
      field.description ? descriptionId : null,
      error ? errorId : null,
    ].filter(Boolean).join(" ") || undefined;
    
    // Custom field renderer
    if (field.renderCustom) {
      return (
        <div key={field.id} className={cn("form-field", getRevealClass(index))}>
          {field.renderCustom(field, value, (newValue) => handleFieldChange(field.id, newValue))}
          {error && (
            <div id={errorId} className="flex items-center gap-1 mt-1 text-sm text-destructive" role="alert">
              <CircleAlert className="w-4 h-4" aria-hidden="true" />
              {error}
            </div>
          )}
        </div>
      );
    }
    
    return (
      <div key={field.id} className={cn("form-field", getRevealClass(index))}>
        <Label id={labelId} htmlFor={controlId} className="block font-medium mb-2">
          {field.label}
          {field.required && <span className="ml-1">*</span>}
        </Label>
        
        {field.description && (
          <div id={descriptionId} className="flex items-center gap-2 mb-2 text-sm">
            <Info className="w-4 h-4" aria-hidden="true" />
            {field.description}
          </div>
        )}
        
        {/* Render input based on field type */}
        {renderFieldInput(field, value, isFieldDisabled, {
          controlId,
          labelId,
          describedBy,
          errorId,
          invalid: !!error,
        })}
        
        {error && (
          <div id={errorId} className="flex items-center gap-1 mt-1 text-sm text-destructive" role="alert">
            <CircleAlert className="w-4 h-4" aria-hidden="true" />
            {error}
          </div>
        )}
      </div>
    );
  }, [formData, errors, disabled, handleFieldChange, getRevealClass, getFieldIds]);
  
  // Render review step
  const renderReviewStep = React.useCallback(() => {
    if (!steps) return null;
    
    return (
      <div className="space-y-6">
        {steps.map((step, stepIndex) => {
          const stepFields = step.fields.filter(field => 
            !field.showIf || field.showIf(formData)
          );
          
          if (stepFields.length === 0) return null;
          
          return (
            <Card key={step.id} className={getContextualCardClass()}>
              <CardHeader>
                <CardTitle className="heading-md flex items-center gap-2">
                  <Badge variant="outline">{stepIndex + 1}</Badge>
                  {step.title}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {stepFields.map(field => {
                    const value = formData[field.id];
                    if (!value && !field.required) return null;
                    
                    let displayValue = value;
                    
                    // Format different field types for display
                    if (field.type === 'checkbox' && Array.isArray(value)) {
                      displayValue = field.options
                        ?.filter(opt => value.includes(opt.value))
                        .map(opt => opt.label)
                        .join(', ') || 'None selected';
                    } else if (field.type === 'radio' || field.type === 'select') {
                      const option = field.options?.find(opt => opt.value === value);
                      displayValue = option?.label || value;
                    } else if (field.type === 'date' && value) {
                      displayValue = format(new Date(value), field.dateFormat || "PPP");
                    } else if (field.type === 'file' && value) {
                      if (Array.isArray(value)) {
                        displayValue = value.map(f => f.name || f).join(', ');
                      } else {
                        displayValue = value.name || value;
                      }
                    } else if (field.type === 'checkbox' && !Array.isArray(value)) {
                      displayValue = value ? 'Yes' : 'No';
                    }
                    
                    return (
                      <div key={field.id} className="flex justify-between items-start py-2 border-b last:border-b-0">
                        <Label className="text-sm font-medium text-muted-foreground flex-shrink-0 mr-4">
                          {field.label}:
                        </Label>
                        <span className="text-sm text-right flex-1 break-words">
                          {displayValue || 'Not provided'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          );
        })}
        
        <Card className={cn(getContextualCardClass(), "bg-muted/30")}>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <Info className="w-5 h-5" />
              <p className="text-sm ">
                Please review the information above. Click "Submit" to complete your submission, 
                or use "Previous" to make any changes.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }, [steps, formData]);
  
  // Render field input element
  const renderFieldInput = React.useCallback((
    field: FormField,
    value: any,
    isFieldDisabled: boolean,
    accessibility: {
      controlId: string;
      labelId: string;
      describedBy?: string;
      errorId: string;
      invalid: boolean;
    },
  ) => {
    const { controlId, labelId, describedBy, errorId, invalid } = accessibility;
    const baseProps = {
      id: controlId,
      disabled: isFieldDisabled,
      onBlur: () => handleFieldBlur(field.id),
      "aria-labelledby": labelId,
      "aria-describedby": describedBy,
      "aria-invalid": invalid,
      "aria-errormessage": invalid ? errorId : undefined,
    };
    
    switch (field.type) {
      case 'textarea':
        return (
          <Textarea
            {...baseProps}
            className={getEnhancedInputClass("w-full")}
            rows={field.rows || 4}
            placeholder={field.placeholder}
            value={value || ''}
            onChange={(e) => handleFieldChange(field.id, e.target.value)}
            maxLength={field.maxLength}
          />
        );
        
      case 'select':
        return (
          <Select
            disabled={isFieldDisabled}
            value={value || ''}
            onValueChange={(selectedValue) => handleFieldChange(field.id, selectedValue)}
          >
            <SelectTrigger
              id={controlId}
              className={getEnhancedInputClass("w-full")}
              aria-labelledby={`${labelId} ${controlId}`}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              aria-errormessage={invalid ? errorId : undefined}
            >
              <SelectValue placeholder={field.placeholder || 'Select...'} />
            </SelectTrigger>
            <SelectContent>
              {field.options?.map((option) => (
                <SelectItem key={option.value} value={String(option.value)} disabled={option.disabled}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
        
      case 'radio':
        return (
          <RadioGroup
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            value={value || ''}
            onValueChange={(selectedValue) => handleFieldChange(field.id, selectedValue)}
            disabled={isFieldDisabled}
            className="space-y-2"
          >
            {field.options?.map((option) => (
              <div key={option.value} className="flex items-center space-x-2">
                <RadioGroupItem 
                  value={String(option.value)} 
                  id={`${controlId}-${option.value}`}
                  disabled={option.disabled}
                />
                <Label htmlFor={`${controlId}-${option.value}`}>{option.label}</Label>
              </div>
            ))}
          </RadioGroup>
        );
        
      case 'checkbox':
        if (field.options) {
          // Multiple checkboxes
          return (
            <div className="space-y-2" role="group" aria-labelledby={labelId} aria-describedby={describedBy}>
              {field.options.map((option) => (
                <div key={option.value} className="flex items-center space-x-2">
                  <Checkbox
                    id={`${controlId}-${option.value}`}
                    checked={Array.isArray(value) ? value.includes(option.value) : false}
                    onCheckedChange={(checked) => {
                      const currentValues = Array.isArray(value) ? value : [];
                      const newValues = checked
                        ? [...currentValues, option.value]
                        : currentValues.filter(v => v !== option.value);
                      handleFieldChange(field.id, newValues);
                    }}
                    disabled={isFieldDisabled || option.disabled}
                  />
                  <Label htmlFor={`${controlId}-${option.value}`}>{option.label}</Label>
                </div>
              ))}
            </div>
          );
        } else {
          // Single checkbox
          return (
            <div className="flex items-center space-x-2">
              <Checkbox
                id={controlId}
                checked={!!value}
                onCheckedChange={(checked) => handleFieldChange(field.id, checked)}
                disabled={isFieldDisabled}
                aria-labelledby={`${labelId} ${controlId}`}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
              <Label htmlFor={controlId}>{field.placeholder || 'Check this box'}</Label>
            </div>
          );
        }
        
      case 'file':
        return (
          <Input
            {...baseProps}
            type="file"
            className={getEnhancedInputClass("w-full")}
            accept={field.accept}
            multiple={field.multiple}
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              handleFieldChange(field.id, field.multiple ? files : files[0] || null);
            }}
          />
        );
        
      case 'date':
        // Enhanced date picker with Calendar component
        if (field.useCalendarPicker !== false) {
          return (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  id={controlId}
                  variant="outline"
                  className={cn(
                    getEnhancedInputClass("w-full justify-start text-left font-normal"),
                    !value && "text-muted-foreground"
                  )}
                  disabled={isFieldDisabled}
                  aria-labelledby={`${labelId} ${controlId}`}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {value ? format(new Date(value), field.dateFormat || "PPP") : (
                    <span>{field.placeholder || "Pick a date"}</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={value ? new Date(value) : undefined}
                  onSelect={(date) => {
                    const dateValue = date ? format(date, "yyyy-MM-dd") : "";
                    handleFieldChange(field.id, dateValue);
                  }}
                  disabled={field.calendarProps?.disabled}
                  fromDate={field.calendarProps?.fromDate}
                  toDate={field.calendarProps?.toDate}
                  numberOfMonths={field.calendarProps?.numberOfMonths || 1}
                  showOutsideDays={field.calendarProps?.showOutsideDays !== false}
                  captionLayout="dropdown"
                  initialFocus
                />
              </PopoverContent>
            </Popover>
          );
        }
        // Fallback to native date input
        return (
          <Input
            {...baseProps}
            type="date"
            className={getEnhancedInputClass("w-full")}
            placeholder={field.placeholder}
            value={value || ''}
            onChange={(e) => handleFieldChange(field.id, e.target.value)}
            min={field.min}
            max={field.max}
          />
        );
        
      case 'range':
        return (
          <div className="space-y-3">
            <AccessibleFormSlider
              controlId={controlId}
              labelledBy={labelId}
              describedBy={describedBy}
              invalid={invalid}
              value={[value || field.min || 0]}
              onValueChange={(newValue) => handleFieldChange(field.id, newValue[0])}
              min={Number(field.min) || 0}
              max={Number(field.max) || 100}
              step={Number(field.step) || 1}
              disabled={isFieldDisabled}
              className="w-full"
            />
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{field.min || 0}</span>
              <span className="font-medium">
                {value !== undefined ? value : (field.min || 0)}
                {field.placeholder && ` ${field.placeholder}`}
              </span>
              <span>{field.max || 100}</span>
            </div>
          </div>
        );
        
      default:
        return (
          <Input
            {...baseProps}
            type={field.type}
            className={getEnhancedInputClass("w-full")}
            placeholder={field.placeholder}
            value={value || ''}
            onChange={(e) => handleFieldChange(field.id, e.target.value)}
            min={field.min}
            max={field.max}
            step={field.step}
            pattern={field.pattern}
            maxLength={field.maxLength}
          />
        );
    }
  }, [handleFieldChange, handleFieldBlur, getEnhancedInputClass]);
  
  // Get layout classes
  const getLayoutClasses = React.useCallback(() => {
    switch (layout) {
      case 'two-column':
        return 'grid md:grid-cols-2 gap-6';
      case 'auto':
        return 'grid gap-6 grid-cols-1 md:grid-cols-2 lg:grid-cols-3';
      default:
        return 'space-y-6';
    }
  }, [layout]);
  
  // Get default actions
  const getDefaultActions = React.useCallback((): FormAction[] => {
    if (actions) return actions;
    
    const defaultActions: FormAction[] = [];
    
    if (isMultiStep && enhancedSteps) {
      // Previous button
      if (currentStepIndex > 0) {
        defaultActions.push({
          label: 'Previous',
          type: 'button',
          variant: 'outline',
          onClick: goToPreviousStep,
          icon: <ChevronLeft className="w-4 h-4" />
        });
      }
      
      // Next/Submit button
      const isLastStep = currentStepIndex >= enhancedSteps.length - 1;
      defaultActions.push({
        label: isLastStep ? 'Submit' : 'Next',
        type: isLastStep ? 'submit' : 'button',
        variant: 'primary',
        onClick: isLastStep ? () => { void handleSubmit(); } : goToNextStep,
        loading: isLastStep && (isSubmitting || loading),
        icon: isLastStep ? <Check className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />
      });
    } else {
      // Single step submit
      defaultActions.push({
        label: 'Submit',
        type: 'submit',
        variant: 'primary',
        onClick: () => { void handleSubmit(); },
        loading: isSubmitting || loading
      });
    }
    
    return defaultActions;
  }, [actions, isMultiStep, enhancedSteps, currentStepIndex, goToPreviousStep, goToNextStep, handleSubmit, isSubmitting, loading]);
  
  return (
    <Card className={cn(getContextualCardClass(), getSurfaceCardClass(), cardClassName)} style={style}>
      {/* Header */}
      {(title || description || renderHeader || (isMultiStep && showProgress)) && (
        <CardHeader className={cn("space-y-4", headerClassName)}>
          {renderHeader ? renderHeader(title, description) : (
            <div>
              {/* Progress indicator for multi-step */}
              {isMultiStep && enhancedSteps && showProgress && (
                <div className="mb-6">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm text-muted-foreground">
                      Step {currentStepIndex + 1} of {totalSteps}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {Math.round((currentStepIndex / totalSteps) * 100)}% complete
                    </span>
                  </div>
                  <Progress
                    value={(currentStepIndex / totalSteps) * 100}
                    className="h-2"
                    aria-label={`${title || "Form"} progress`}
                    aria-valuetext={`Step ${currentStepIndex + 1} of ${totalSteps}`}
                  />
                  
                  {/* Step indicators */}
                  {showStepNumbers && (
                    <div className="flex justify-between mt-4">
                      {enhancedSteps.map((step, index) => (
                        <div key={step.id} className="flex flex-col items-center">
                          <div className={cn(
                            "w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium",
                            index < currentStepIndex ? "bg-accent text-accent-foreground" :
                            index === currentStepIndex ? "bg-primary text-primary-foreground" :
                            "bg-muted text-muted-foreground"
                          )}>
                            {index < currentStepIndex ? <Check className="w-4 h-4" /> : index + 1}
                          </div>
                          <span className="text-xs mt-1 text-center max-w-20">
                            {step.title}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              
              {/* Title and description */}
              {title && (
                <CardTitle className="heading-lg">
                  {isMultiStep ? currentStepData.title : title}
                </CardTitle>
              )}
              {(description || currentStepData.description) && (
                <p>
                  {isMultiStep ? currentStepData.description : description}
                </p>
              )}
            </div>
          )}
        </CardHeader>
      )}
      
      {/* Content */}
      <CardContent className={cn("space-y-6", contentClassName)}>
        {/* Success/Error messages */}
        {successMessage && (
          <div className="flex items-center gap-2 p-4 bg-accent/10 rounded-lg" role="status" aria-live="polite">
            <Check className="w-5 h-5 text-accent" aria-hidden="true" />
            <span className="text-accent">{successMessage}</span>
          </div>
        )}
        
        {errorMessage && (
          <div className="flex items-center gap-2 p-4 bg-destructive/10 rounded-lg" role="alert">
            <CircleAlert className="w-5 h-5 text-destructive" aria-hidden="true" />
            <span className="text-destructive">{errorMessage}</span>
          </div>
        )}
        
        {/* Form fields */}
        <form ref={formRef} onSubmit={handleSubmit}>
          {currentStepData.renderCustom ? 
            currentStepData.renderCustom(currentStepData, currentStepData.fields.map(renderField)) :
            <div className={getLayoutClasses()}>
              {currentStepData.fields.map(renderField)}
            </div>
          }
        </form>
      </CardContent>
      
      {/* Footer */}
      <CardFooter className={cn("flex justify-between", footerClassName)}>
        {renderFooter ? renderFooter(getDefaultActions(), currentStepIndex, totalSteps) : (
          <div className="flex justify-end gap-3 w-full">
            {getDefaultActions().map((action, index) => {
              const isDisabled = typeof action.disabled === 'function' ? action.disabled(formData) : action.disabled;
              return (
                <Button
                  key={index}
                  type={action.type || 'button'}
                  variant={action.variant === 'primary' ? undefined :
                           action.variant === 'secondary' ? 'secondary' :
                           action.variant === 'outline' ? 'outline' :
                           action.variant === 'destructive' ? 'destructive' : 'outline'}
                  className={getContextualButtonClass(action.variant || 'secondary')}
                  onClick={() => action.onClick?.(formData, currentStepIndex)}
                  disabled={isDisabled || isSubmitting || action.loading}
                >
                  {action.icon}
                  {action.loading ? 'Loading...' : action.label}
                </Button>
              );
            })}
          </div>
        )}
      </CardFooter>
    </Card>
  );
}