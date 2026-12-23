import React, { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import {
  Info,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  Megaphone,
  Cookie,
  X as XIcon,
  ArrowRight,
  ExternalLink,
} from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from "@/lib/utils";

export type BannerVariant =
  | "info"
  | "success"
  | "warning"
  | "error"
  | "promo"
  | "announcement"
  | "consent";

export type BannerPlacement =
  | "inline"
  | "page-top"
  | "sticky-top"
  | "sticky-bottom";

export type BannerAction = {
  label: string;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  variant?:
    | "default"
    | "outline"
    | "secondary"
    | "ghost"
    | "link"
    | "destructive";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
};

export type ConsentCategory = {
  id: string;
  label: string;
  description?: string;
  required?: boolean;
  defaultEnabled?: boolean;
};

export type ConsentConfig = {
  categories?: ConsentCategory[];
  storageKey?: string;
  acceptAllLabel?: string;
  rejectAllLabel?: string;
  customizeLabel?: string;
  saveLabel?: string;
  policyHref?: string;
  policyLabel?: string;
  layout?: "bar" | "dialog";
  position?: "bottom" | "top" | "bottom-left" | "bottom-right";
  initialPreferences?: Record<string, boolean>;
  onConsentChange?: (prefs: Record<string, boolean>) => void;
  dialogTitle?: string;
  dialogDescription?: string;
};

export type OOBBannerProps = {
  variant?: BannerVariant;
  title?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }> | false;
  actions?: BannerAction[];
  link?: BannerAction;

  placement?: BannerPlacement;
  containerized?: boolean;
  alignment?: "left" | "center";

  dismissible?: boolean;
  dismissLabel?: string;
  onDismiss?: () => void;
  dismissKey?: string;
  visible?: boolean;
  defaultVisible?: boolean;

  consent?: ConsentConfig;

  className?: string;
  contentClassName?: string;
  actionsClassName?: string;

  children?: React.ReactNode;
  role?: "alert" | "status" | "region";
  ariaLabel?: string;
  // Optional promotional image. position="background" = full-bleed photo behind
  // overlaid text (auto scrim, contrast-safe; ignored for variant="consent");
  // "left"/"right" = a small contained image beside the copy (stacks below on
  // mobile). overlay tunes the background readability treatment.
  image?: {
    src: string;
    alt: string;
    position?: "background" | "left" | "right";
    overlay?: OOBImageOverlay;
    className?: string;
  };
} & Omit<OOBStyleProps, "padding">;

const VARIANT_STYLES: Record<
  Exclude<BannerVariant, "consent">,
  { container: string; icon: string; defaultIcon: React.ComponentType<{ className?: string }> }
> = {
  info: {
    container:
      "bg-primary/10 text-foreground border border-primary/20",
    icon: "text-primary",
    defaultIcon: Info,
  },
  success: {
    container:
      "bg-emerald-50 text-emerald-950 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-50 dark:border-emerald-900",
    icon: "text-emerald-600 dark:text-emerald-400",
    defaultIcon: CheckCircle2,
  },
  warning: {
    container:
      "bg-amber-50 text-amber-950 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-50 dark:border-amber-900",
    icon: "text-amber-600 dark:text-amber-400",
    defaultIcon: AlertTriangle,
  },
  error: {
    container:
      "bg-destructive/10 text-foreground border border-destructive/30",
    icon: "text-destructive",
    defaultIcon: XCircle,
  },
  promo: {
    container:
      "bg-gradient-to-r from-primary/15 via-primary/10 to-secondary/15 text-foreground border border-primary/20",
    icon: "text-primary",
    defaultIcon: Sparkles,
  },
  announcement: {
    container:
      "bg-gradient-to-r from-accent/10 via-transparent to-primary/10 text-foreground border-b border-border",
    icon: "text-foreground/70",
    defaultIcon: Megaphone,
  },
};

const CONSENT_STYLE = {
  container: "bg-card text-card-foreground border border-border shadow-lg",
  icon: "text-foreground/80",
  defaultIcon: Cookie,
};

const DEFAULT_CONSENT_CATEGORIES: ConsentCategory[] = [
  {
    id: "essential",
    label: "Essential",
    description:
      "Required for the site to function. These cannot be turned off.",
    required: true,
    defaultEnabled: true,
  },
  {
    id: "analytics",
    label: "Analytics",
    description:
      "Help us understand how visitors interact with the site so we can improve it.",
    defaultEnabled: false,
  },
  {
    id: "marketing",
    label: "Marketing",
    description:
      "Used to deliver relevant content and measure ad performance.",
    defaultEnabled: false,
  },
];

const DEFAULT_CONSENT_STORAGE_KEY = "oob-consent";

const placementClass = (placement: BannerPlacement) => {
  switch (placement) {
    case "sticky-top":
      return "sticky top-0 z-50";
    case "sticky-bottom":
      return "fixed inset-x-0 bottom-0 z-50";
    case "page-top":
      return "relative w-full";
    case "inline":
    default:
      return "relative";
  }
};

const consentPositionClass = (
  position: NonNullable<ConsentConfig["position"]>,
) => {
  switch (position) {
    case "top":
      return "fixed inset-x-0 top-0 z-50 m-3 md:m-4";
    case "bottom-left":
      return "fixed bottom-0 left-0 z-50 m-3 md:m-4 max-w-md";
    case "bottom-right":
      return "fixed bottom-0 right-0 z-50 m-3 md:m-4 max-w-md";
    case "bottom":
    default:
      return "fixed inset-x-0 bottom-0 z-50 m-3 md:m-4";
  }
};

const readStorage = (key: string): Record<string, boolean> | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
    return null;
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: Record<string, boolean>) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* no-op */
  }
};

const renderActionButton = (action: BannerAction, key: string | number) => {
  const Icon = action.icon;
  const iconLeft = action.iconPosition !== "right";
  const inner = (
    <>
      {Icon && iconLeft ? <Icon className="mr-1.5 h-4 w-4" /> : null}
      {action.label}
      {Icon && !iconLeft ? <Icon className="ml-1.5 h-4 w-4" /> : null}
    </>
  );
  if (action.href) {
    return (
      <Button
        key={key}
        asChild
        variant={action.variant || "default"}
        size={action.size || "sm"}
      >
        <a
          href={action.href}
          target={action.external ? "_blank" : undefined}
          rel={action.external ? "noopener noreferrer" : undefined}
        >
          {inner}
          {action.external ? (
            <ExternalLink className="ml-1 h-3 w-3 opacity-70" aria-hidden />
          ) : null}
        </a>
      </Button>
    );
  }
  return (
    <Button
      key={key}
      type="button"
      variant={action.variant || "default"}
      size={action.size || "sm"}
      onClick={action.onClick}
    >
      {inner}
    </Button>
  );
};

const renderLink = (link: BannerAction) => {
  const Icon = link.icon || ArrowRight;
  const className =
    "inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline";
  if (link.href) {
    return (
      <a
        href={link.href}
        onClick={link.onClick}
        target={link.external ? "_blank" : undefined}
        rel={link.external ? "noopener noreferrer" : undefined}
        className={className}
      >
        {link.label}
        <Icon className="h-3.5 w-3.5" />
      </a>
    );
  }
  return (
    <button type="button" onClick={link.onClick} className={className}>
      {link.label}
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
};

const OOBBanner: React.FC<OOBBannerProps> = ({
  variant = "info",
  title,
  description,
  icon,
  actions = [],
  link,
  placement = "inline",
  containerized = true,
  alignment = "left",
  dismissible = false,
  dismissLabel = "Dismiss",
  onDismiss,
  dismissKey,
  visible,
  defaultVisible = true,
  consent,
  className,
  contentClassName,
  actionsClassName,
  children,
  role,
  ariaLabel,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  style,
  image,
}) => {
  const isConsent = variant === "consent";

  const consentCategories = useMemo(
    () => consent?.categories ?? DEFAULT_CONSENT_CATEGORIES,
    [consent?.categories],
  );
  const consentStorageKey =
    consent?.storageKey || dismissKey || DEFAULT_CONSENT_STORAGE_KEY;

  const initialPrefs = useMemo(() => {
    const seed: Record<string, boolean> = {};
    for (const c of consentCategories) {
      seed[c.id] = !!(c.required || c.defaultEnabled);
    }
    if (consent?.initialPreferences) {
      Object.assign(seed, consent.initialPreferences);
    }
    return seed;
  }, [consentCategories, consent?.initialPreferences]);

  const [prefs, setPrefs] = useState<Record<string, boolean>>(initialPrefs);
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const computeInitialVisible = () => {
    if (typeof window === "undefined") return defaultVisible;
    if (isConsent) {
      const stored = readStorage(consentStorageKey);
      return !stored;
    }
    if (dismissKey) {
      try {
        return window.localStorage.getItem(dismissKey) !== "dismissed";
      } catch {
        return defaultVisible;
      }
    }
    return defaultVisible;
  };

  const [internalVisible, setInternalVisible] =
    useState<boolean>(defaultVisible);

  useEffect(() => {
    setInternalVisible(computeInitialVisible());
    if (isConsent) {
      const stored = readStorage(consentStorageKey);
      if (stored) setPrefs((prev) => ({ ...prev, ...stored }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isControlled = visible !== undefined;
  const isVisible = isControlled ? !!visible : internalVisible;

  if (!isVisible) return null;

  const handleDismiss = () => {
    if (dismissKey && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(dismissKey, "dismissed");
      } catch {
        /* no-op */
      }
    }
    setInternalVisible(false);
    onDismiss?.();
  };

  const persistConsent = (next: Record<string, boolean>) => {
    writeStorage(consentStorageKey, next);
    consent?.onConsentChange?.(next);
    setInternalVisible(false);
  };

  const handleAcceptAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of consentCategories) next[c.id] = true;
    setPrefs(next);
    persistConsent(next);
  };

  const handleRejectAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of consentCategories) next[c.id] = !!c.required;
    setPrefs(next);
    persistConsent(next);
  };

  const handleSavePrefs = () => {
    const next: Record<string, boolean> = { ...prefs };
    for (const c of consentCategories) {
      if (c.required) next[c.id] = true;
    }
    persistConsent(next);
    setCustomizeOpen(false);
  };

  const styles = isConsent
    ? CONSENT_STYLE
    : VARIANT_STYLES[variant as Exclude<BannerVariant, "consent">];

  const ResolvedIcon =
    icon === false
      ? null
      : (icon as React.ComponentType<{ className?: string }>) ||
        styles.defaultIcon;

  const computedRole =
    role ??
    (isConsent
      ? "region"
      : variant === "error" || variant === "warning"
      ? "alert"
      : "status");

  const computedAriaLabel =
    ariaLabel ?? (isConsent ? "Cookie consent" : undefined);

  const isCentered = alignment === "center";
  const oobStyle = resolveStyleProps({
    borderStyle,
    borderWidth,
    borderColor,
    borderRadius,
    style,
  });

  const consentBarLayout = consent?.layout !== "dialog";

  const consentActions = (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        isCentered && "justify-center",
        actionsClassName,
      )}
    >
      <Button type="button" size="sm" onClick={handleAcceptAll}>
        {consent?.acceptAllLabel || "Accept all"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={handleRejectAll}
      >
        {consent?.rejectAllLabel || "Reject all"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => setCustomizeOpen(true)}
      >
        {consent?.customizeLabel || "Customize"}
      </Button>
      {consent?.policyHref ? (
        <a
          href={consent.policyHref}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-1 text-xs underline underline-offset-4 opacity-80 hover:opacity-100"
        >
          {consent.policyLabel || "Privacy policy"}
        </a>
      ) : null}
    </div>
  );

  const standardActions = (actions.length > 0 || link || dismissible) && (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        isCentered && "justify-center",
        actionsClassName,
      )}
    >
      {actions.map((a, i) => renderActionButton(a, i))}
      {link ? renderLink(link) : null}
    </div>
  );

  const body = (
    <div
      className={cn(
        "flex flex-1 gap-3",
        isCentered ? "items-center justify-center flex-col text-center sm:flex-row sm:text-left" : "items-start sm:items-center",
        contentClassName,
      )}
    >
      {ResolvedIcon ? (
        <ResolvedIcon
          className={cn("h-5 w-5 flex-shrink-0 mt-0.5 sm:mt-0", styles.icon)}
          aria-hidden
        />
      ) : null}
      <div className={cn("flex-1 min-w-0 space-y-0.5")}>
        {title ? (
          <p className="text-sm font-semibold leading-tight">{title}</p>
        ) : null}
        {description || children ? (
          <div className="text-sm leading-relaxed opacity-90">
            {children ?? description}
          </div>
        ) : null}
      </div>
    </div>
  );

  // Promotional image. Background is forbidden on consent banners (separate
  // fixed/dialog/role semantics). Only `inline` placement is statically
  // positioned, so it needs `relative` for the absolute image layers; the
  // sticky/fixed/page-top placements already establish a containing block.
  const hasBgImage = image?.position === "background" && !isConsent;
  const bgImageOverlayClass = hasBgImage
    ? overlayClass(image?.overlay, { fallback: "scrim" })
    : "";
  const sideImage =
    image && (image.position === "left" || image.position === "right") ? (
      <img
        src={image.src}
        alt={image.alt}
        className={cn(
          "h-12 w-12 sm:h-16 sm:w-16 flex-shrink-0 rounded-md object-cover",
          image.position === "left" && "md:order-first",
          image.className,
        )}
      />
    ) : null;

  const containerInner = (
    <div
      className={cn(
        "flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:gap-4",
        isConsent && "md:items-start md:gap-6",
      )}
    >
      {body}
      {isConsent && consentBarLayout ? consentActions : standardActions}
      {dismissible ? (
        <button
          type="button"
          onClick={handleDismiss}
          aria-label={dismissLabel}
          className="ml-auto flex-shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-md opacity-70 hover:opacity-100 hover:bg-foreground/10 transition"
        >
          <XIcon className="h-4 w-4" />
        </button>
      ) : null}
      {sideImage}
    </div>
  );

  const wrapperPlacementClass = isConsent
    ? consentPositionClass(consent?.position || "bottom")
    : placementClass(placement);

  return (
    <>
      <div
        role={computedRole}
        aria-label={computedAriaLabel}
        aria-live={computedRole === "alert" ? "assertive" : "polite"}
        style={oobStyle}
        className={cn(
          "w-full",
          hasBgImage && "overflow-hidden",
          hasBgImage && placement === "inline" && "relative",
          wrapperPlacementClass,
          !isConsent && placement.startsWith("sticky") && "shadow-sm",
          isConsent && "rounded-lg",
          hasBgImage ? "text-on-scrim" : styles.container,
          className,
        )}
      >
        {hasBgImage && image ? (
          <>
            <img
              src={image.src}
              alt={image.alt}
              className={cn(
                "absolute inset-0 h-full w-full object-cover",
                image.className,
              )}
            />
            <div
              className={cn("absolute inset-0", bgImageOverlayClass)}
              aria-hidden
            />
          </>
        ) : null}
        <div
          className={cn(
            hasBgImage && "relative z-10",
            containerized && !isConsent && "container mx-auto",
            isConsent && "max-w-none",
          )}
        >
          {containerInner}
        </div>
      </div>

      {isConsent ? (
        <Dialog open={customizeOpen} onOpenChange={setCustomizeOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                {consent?.dialogTitle || "Cookie preferences"}
              </DialogTitle>
              {consent?.dialogDescription ? (
                <DialogDescription>
                  {consent.dialogDescription}
                </DialogDescription>
              ) : (
                <DialogDescription>
                  Choose which categories of cookies you'd like to allow.
                </DialogDescription>
              )}
            </DialogHeader>
            <div className="space-y-4">
              {consentCategories.map((c, idx) => (
                <React.Fragment key={c.id}>
                  {idx > 0 ? <Separator /> : null}
                  <div className="flex items-start gap-3">
                    <Checkbox
                      id={`consent-${c.id}`}
                      checked={c.required ? true : !!prefs[c.id]}
                      disabled={c.required}
                      onCheckedChange={(checked) =>
                        setPrefs((prev) => ({
                          ...prev,
                          [c.id]: c.required ? true : checked === true,
                        }))
                      }
                      className="mt-0.5"
                    />
                    <label
                      htmlFor={`consent-${c.id}`}
                      className="flex-1 cursor-pointer"
                    >
                      <span className="font-medium">{c.label}</span>
                      {c.required ? (
                        <span className="ml-2 text-xs uppercase tracking-wider opacity-60">
                          Always on
                        </span>
                      ) : null}
                      {c.description ? (
                        <p className="mt-1 text-sm text-muted-foreground">
                          {c.description}
                        </p>
                      ) : null}
                    </label>
                  </div>
                </React.Fragment>
              ))}
            </div>
            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleRejectAll}
              >
                {consent?.rejectAllLabel || "Reject all"}
              </Button>
              <Button type="button" onClick={handleSavePrefs}>
                {consent?.saveLabel || "Save preferences"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
};

export { OOBBanner };
export default OOBBanner;
