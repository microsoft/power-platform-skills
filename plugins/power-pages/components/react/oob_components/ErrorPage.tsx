import React from "react";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  Ban,
  Lock,
  ServerCrash,
  Wrench,
  WifiOff,
  Search as SearchIcon,
  Home,
  ArrowLeft,
  RefreshCcw,
} from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils";

export type ErrorPagePreset =
  | "404"
  | "403"
  | "401"
  | "500"
  | "503"
  | "maintenance"
  | "offline"
  | "not-found"
  | "generic";

export type ErrorPageAction = {
  label: string;
  onClick?: () => void;
  href?: string;
  variant?:
    | "default"
    | "outline"
    | "secondary"
    | "ghost"
    | "destructive"
    | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
};

export type OOBErrorPageProps = {
  code?: string | number;
  title?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  preset?: ErrorPagePreset;
  actions?: ErrorPageAction[];
  showHomeLink?: boolean;
  homeHref?: string;
  homeLabel?: string;
  showBackLink?: boolean;
  backLabel?: string;
  showRetry?: boolean;
  retryLabel?: string;
  onRetry?: () => void;
  supportEmail?: string;
  supportText?: string;
  details?: React.ReactNode;
  illustration?: React.ReactNode;
  alignment?: "left" | "center";
  variant?: "default" | "split" | "minimal" | "hero";
  codeStyle?: "default" | "display";
  background?: "none" | "mesh" | "glow";
  fullHeight?: boolean;
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "muted" | "hero";
  className?: string;
  codeClassName?: string;
  titleClassName?: string;
  descriptionClassName?: string;
} & OOBStyleProps;

const PRESETS: Record<
  ErrorPagePreset,
  {
    code?: string;
    title: string;
    description: string;
    icon: React.ComponentType<{ className?: string }>;
    accent: string;
  }
> = {
  "404": {
    code: "404",
    title: "Page not found",
    description:
      "We couldn't find the page you were looking for. It may have been moved or deleted.",
    icon: SearchIcon,
    accent: "text-muted-foreground",
  },
  "not-found": {
    code: "404",
    title: "Page not found",
    description:
      "We couldn't find the page you were looking for. It may have been moved or deleted.",
    icon: SearchIcon,
    accent: "text-muted-foreground",
  },
  "403": {
    code: "403",
    title: "You don't have access to this page",
    description:
      "Your account doesn't have permission to view this resource. Contact an administrator if you think this is a mistake.",
    icon: Lock,
    accent: "text-muted-foreground",
  },
  "401": {
    code: "401",
    title: "Sign in required",
    description: "Please sign in to continue.",
    icon: Lock,
    accent: "text-muted-foreground",
  },
  "500": {
    code: "500",
    title: "Something went wrong on our end",
    description:
      "An unexpected error occurred. Our team has been notified — please try again in a moment.",
    icon: ServerCrash,
    accent: "text-destructive",
  },
  "503": {
    code: "503",
    title: "Service unavailable",
    description:
      "The service is temporarily unavailable. Please try again shortly.",
    icon: Ban,
    accent: "text-destructive",
  },
  maintenance: {
    title: "Down for scheduled maintenance",
    description: "We'll be back shortly. Thanks for your patience.",
    icon: Wrench,
    accent: "text-muted-foreground",
  },
  offline: {
    title: "You appear to be offline",
    description:
      "Check your internet connection and try again. Your changes are safe.",
    icon: WifiOff,
    accent: "text-muted-foreground",
  },
  generic: {
    title: "Something went wrong",
    description: "Please try again or return to the homepage.",
    icon: AlertTriangle,
    accent: "text-destructive",
  },
};

const sectionClassFor = (sectionType: OOBErrorPageProps["sectionType"]) => {
  switch (sectionType) {
    case "branded":
      return "section-branded";
    case "hero":
      return "section-hero";
    case "muted":
      return "bg-muted text-foreground";
    case "neutral":
    default:
      return "";
  }
};

const renderActionButton = (action: ErrorPageAction, key: string | number) => {
  const Icon = action.icon;
  const inner = (
    <>
      {Icon ? <Icon className="mr-2 h-4 w-4" /> : null}
      {action.label}
    </>
  );
  if (action.href) {
    return (
      <Button
        key={key}
        asChild
        variant={action.variant || "default"}
        size={action.size || "default"}
      >
        <a href={action.href}>{inner}</a>
      </Button>
    );
  }
  return (
    <Button
      key={key}
      type="button"
      variant={action.variant || "default"}
      size={action.size || "default"}
      onClick={action.onClick}
    >
      {inner}
    </Button>
  );
};

const OOBErrorPage: React.FC<OOBErrorPageProps> = ({
  code,
  title,
  description,
  icon,
  preset,
  actions = [],
  showHomeLink = true,
  homeHref = "/",
  homeLabel = "Go home",
  showBackLink = false,
  backLabel = "Go back",
  showRetry = false,
  retryLabel = "Try again",
  onRetry,
  supportEmail,
  supportText,
  details,
  illustration,
  alignment = "center",
  variant = "default",
  codeStyle = "default",
  background = "none",
  fullHeight = true,
  containerized = true,
  sectionType = "neutral",
  className,
  codeClassName,
  titleClassName,
  descriptionClassName,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const presetData = preset ? PRESETS[preset] : undefined;
  const finalCode = code ?? presetData?.code;
  const finalTitle = title ?? presetData?.title ?? "Something went wrong";
  const finalDescription = description ?? presetData?.description;
  const Icon = icon ?? presetData?.icon ?? AlertTriangle;
  const accent = presetData?.accent ?? "text-muted-foreground";

  const isCentered = alignment === "center";
  const isSplit = variant === "split";
  const isMinimal = variant === "minimal";
  const isHero = variant === "hero";
  const hasAtmosphere = background !== "none" || isHero;
  const atmosphericLayer = hasAtmosphere ? (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 -z-10 opacity-30",
        (background === "mesh" || (isHero && background === "none")) && "bg-mesh",
        background === "glow" && "bg-glow",
      )}
    />
  ) : null;

  const builtInActions: ErrorPageAction[] = [
    ...(showRetry
      ? [
          {
            label: retryLabel,
            onClick: onRetry,
            variant: "default" as const,
            icon: RefreshCcw,
          },
        ]
      : []),
    ...(showHomeLink
      ? [
          {
            label: homeLabel,
            href: homeHref,
            variant: showRetry ? ("outline" as const) : ("default" as const),
            icon: Home,
          },
        ]
      : []),
    ...(showBackLink
      ? [
          {
            label: backLabel,
            onClick: () => {
              if (typeof window !== "undefined" && window.history) {
                window.history.back();
              }
            },
            variant: "ghost" as const,
            icon: ArrowLeft,
          },
        ]
      : []),
  ];

  const allActions = [...actions, ...builtInActions];

  const visual = illustration ? (
    illustration
  ) : (
    <div
      className={cn(
        "inline-flex items-center justify-center rounded-full bg-muted",
        isMinimal ? "h-12 w-12" : "h-20 w-20",
        accent,
      )}
    >
      <Icon className={cn(isMinimal ? "h-6 w-6" : "h-10 w-10")} aria-hidden />
    </div>
  );

  const textBlock = (
    <div
      className={cn(
        "space-y-3",
        isCentered && !isSplit ? "text-center" : "text-left",
        isSplit ? "max-w-md" : "max-w-xl",
        isCentered && !isSplit ? "mx-auto" : "",
      )}
    >
      {finalCode ? (
        <div
          className={cn(
            codeStyle === "display"
              ? "text-gradient text-7xl md:text-8xl lg:text-9xl font-black tracking-tight leading-none"
              : "font-mono text-sm font-medium opacity-70 tracking-wider",
            codeClassName,
          )}
        >
          {codeStyle === "display" ? finalCode : `ERROR ${finalCode}`}
        </div>
      ) : null}
      <h1
        className={cn(
          isMinimal
            ? "text-xl md:text-2xl font-semibold"
            : "text-3xl md:text-4xl lg:text-5xl font-bold tracking-tight",
          titleClassName,
        )}
      >
        {finalTitle}
      </h1>
      {finalDescription ? (
        <div
          className={cn(
            "text-base md:text-lg text-muted-foreground leading-relaxed",
            descriptionClassName,
          )}
        >
          {finalDescription}
        </div>
      ) : null}
      {allActions.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-2 pt-2",
            isCentered && !isSplit ? "justify-center" : "",
          )}
        >
          {allActions.map((a, i) => renderActionButton(a, i))}
        </div>
      ) : null}
      {(supportEmail || supportText) ? (
        <p className="pt-2 text-sm text-muted-foreground">
          {supportText ||
            (supportEmail ? "Need help? Contact " : null)}
          {supportEmail ? (
            <a
              href={`mailto:${supportEmail}`}
              className="font-medium underline hover:opacity-80"
            >
              {supportEmail}
            </a>
          ) : null}
        </p>
      ) : null}
      {details ? (
        <div className="pt-4 text-left">
          <details className="rounded-md border border-border bg-muted/40 p-3 text-sm">
            <summary className="cursor-pointer font-medium opacity-90">
              Technical details
            </summary>
            <div className="mt-2 font-mono text-xs whitespace-pre-wrap break-words opacity-80">
              {details}
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  return (
    <div
      role="alert"
      aria-live="polite"
      className={cn(
        "w-full",
        hasAtmosphere && "relative isolate overflow-hidden",
        sectionClassFor(sectionType),
        fullHeight && "min-h-[80vh] flex items-center justify-center",
        className,
      )}
      style={oobStyle}
    >
      <div
        className={cn(
          containerized && "container mx-auto px-4",
          isMinimal ? "py-8" : "py-12 md:py-20",
        )}
      >
        {atmosphericLayer}
        {isHero ? (
          <div className="mx-auto max-w-3xl rounded-[var(--radius-lg)] surface-glass p-6 shadow-[var(--shadow-3)] md:p-10">
            <div
              className={cn(
                "flex flex-col gap-6",
                isCentered ? "items-center" : "items-start",
              )}
            >
              {visual}
              {textBlock}
            </div>
          </div>
        ) : isSplit ? (
          <div className="grid gap-8 md:grid-cols-2 md:items-center">
            <div className={cn(isCentered && "text-center md:text-left")}>
              <div className="mb-6 flex md:justify-start">
                <div className="flex">{visual}</div>
              </div>
              {textBlock}
            </div>
            <div className="flex justify-center md:justify-end">
              {illustration ? null : visual}
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "flex flex-col gap-6",
              isCentered ? "items-center" : "items-start",
            )}
          >
            {visual}
            {textBlock}
          </div>
        )}
      </div>
    </div>
  );
};

export { OOBErrorPage };
export default OOBErrorPage;
