import React from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils";

export type EmptyStateAction = {
  label: string;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  variant?:
    | "default"
    | "outline"
    | "secondary"
    | "ghost"
    | "destructive"
    | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
  ariaLabel?: string;
  disabled?: boolean;
};

export type OOBEmptyStateProps = {
  title: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  illustration?: React.ReactNode;
  actions?: EmptyStateAction[];
  secondaryAction?: React.ReactNode;
  variant?: "default" | "compact" | "card" | "bordered" | "dashed" | "glass";
  background?: "none" | "mesh" | "glow";
  iconTreatment?: "default" | "ring";
  size?: "sm" | "md" | "lg";
  alignment?: "left" | "center";
  fullHeight?: boolean;
  containerized?: boolean;
  className?: string;
  iconWrapperClassName?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  actionsClassName?: string;
  contentClassName?: string;
  topContent?: React.ReactNode;
  bottomContent?: React.ReactNode;
} & OOBStyleProps;

const sizeMap = {
  sm: {
    iconSize: "h-8 w-8",
    iconWrap: "h-12 w-12",
    title: "text-base font-semibold",
    description: "text-sm",
    spacing: "space-y-2",
    padding: "py-6 px-4",
  },
  md: {
    iconSize: "h-10 w-10",
    iconWrap: "h-16 w-16",
    title: "text-lg md:text-xl font-semibold",
    description: "text-sm md:text-base",
    spacing: "space-y-3",
    padding: "py-10 px-6",
  },
  lg: {
    iconSize: "h-12 w-12",
    iconWrap: "h-20 w-20",
    title: "text-xl md:text-2xl font-semibold",
    description: "text-base md:text-lg",
    spacing: "space-y-4",
    padding: "py-16 px-8",
  },
} as const;

const renderAction = (action: EmptyStateAction, key: string | number) => {
  const Icon = action.icon;
  const iconLeft = action.iconPosition !== "right";
  const inner = (
    <>
      {Icon && iconLeft ? <Icon className="mr-2 h-4 w-4" /> : null}
      {action.label}
      {Icon && !iconLeft ? <Icon className="ml-2 h-4 w-4" /> : null}
    </>
  );
  if (action.href) {
    return (
      <Button
        key={key}
        asChild
        variant={action.variant || "default"}
        size={action.size || "default"}
        disabled={action.disabled}
        aria-label={action.ariaLabel}
      >
        <a
          href={action.href}
          target={action.external ? "_blank" : undefined}
          rel={action.external ? "noopener noreferrer" : undefined}
        >
          {inner}
        </a>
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
      disabled={action.disabled}
      aria-label={action.ariaLabel}
    >
      {inner}
    </Button>
  );
};

const OOBEmptyState: React.FC<OOBEmptyStateProps> = ({
  title,
  description,
  icon: Icon,
  iconClassName,
  illustration,
  actions = [],
  secondaryAction,
  variant = "default",
  background = "none",
  iconTreatment = "default",
  size = "md",
  alignment = "center",
  fullHeight = false,
  containerized = false,
  className,
  iconWrapperClassName,
  titleClassName,
  descriptionClassName,
  actionsClassName,
  contentClassName,
  topContent,
  bottomContent,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const sz = sizeMap[size];
  const isCentered = alignment === "center";
  const isCompact = variant === "compact";
  const isCard = variant === "card";
  const isBordered = variant === "bordered";
  const isDashed = variant === "dashed";
  const isGlass = variant === "glass";
  const hasAtmosphere = background !== "none";
  const atmosphericLayer = hasAtmosphere ? (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 -z-10 rounded-[inherit] opacity-40",
        background === "mesh" && "bg-mesh",
        background === "glow" && "bg-glow",
      )}
    />
  ) : null;

  const visual = illustration ? (
    <div
      className={cn(
        "mx-auto flex items-center justify-center",
        !isCentered && "mx-0",
      )}
    >
      {illustration}
    </div>
  ) : Icon ? (
    <div
      className={cn(
        "inline-flex items-center justify-center rounded-full bg-muted text-muted-foreground",
        sz.iconWrap,
        iconTreatment === "ring" &&
          "bg-primary/10 text-primary ring-1 ring-primary/30 shadow-[var(--shadow-1)]",
        isCentered ? "mx-auto" : "",
        iconWrapperClassName,
      )}
    >
      <Icon className={cn(sz.iconSize, iconClassName)} />
    </div>
  ) : null;

  const body = (
    <div
      className={cn(
        sz.spacing,
        isCentered ? "text-center mx-auto" : "text-left",
        size === "sm" ? "max-w-sm" : size === "lg" ? "max-w-2xl" : "max-w-md",
        contentClassName,
      )}
    >
      {topContent}
      {visual}
      <div className="space-y-1.5">
        <h3 className={cn(sz.title, titleClassName)}>{title}</h3>
        {description ? (
          <div
            className={cn(
              sz.description,
              "text-muted-foreground leading-relaxed",
              descriptionClassName,
            )}
          >
            {description}
          </div>
        ) : null}
      </div>
      {actions.length > 0 || secondaryAction ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2 pt-2",
            isCentered ? "justify-center" : "",
            actionsClassName,
          )}
        >
          {actions.map((a, i) => renderAction(a, i))}
          {secondaryAction}
        </div>
      ) : null}
      {bottomContent}
    </div>
  );

  const wrapClasses = cn(
    "w-full",
    sz.padding,
    isCompact && "py-4 px-2",
    isBordered && "border border-border rounded-lg",
    isDashed && "border-2 border-dashed border-border rounded-lg",
    isGlass && "surface-glass rounded-lg shadow-[var(--shadow-2)]",
    fullHeight && "min-h-[60vh] flex items-center justify-center",
    isCentered && !fullHeight && "flex flex-col items-center justify-center",
    containerized && "container mx-auto",
    hasAtmosphere && "relative isolate overflow-hidden",
    className,
  );
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  if (isCard) {
    return (
      <Card
        className={cn(
          "w-full",
          hasAtmosphere && "relative isolate overflow-hidden",
          className,
        )}
        style={oobStyle}
      >
        {atmosphericLayer}
        <CardHeader className={cn(isCentered && "items-center text-center")}>
          {visual}
          <CardTitle className={cn(sz.title, titleClassName)}>{title}</CardTitle>
          {description ? (
            <CardDescription
              className={cn(sz.description, descriptionClassName)}
            >
              {description}
            </CardDescription>
          ) : null}
        </CardHeader>
        {(topContent || actions.length > 0 || secondaryAction) && (
          <CardContent
            className={cn(isCentered && "flex flex-col items-center")}
          >
            {topContent}
          </CardContent>
        )}
        {(actions.length > 0 || secondaryAction || bottomContent) && (
          <CardFooter
            className={cn(
              "flex flex-wrap gap-2",
              isCentered && "justify-center",
              actionsClassName,
            )}
          >
            {actions.map((a, i) => renderAction(a, i))}
            {secondaryAction}
            {bottomContent}
          </CardFooter>
        )}
      </Card>
    );
  }

  return (
    <div className={wrapClasses} style={oobStyle}>
      {atmosphericLayer}
      {body}
    </div>
  );
};

export { OOBEmptyState };
export default OOBEmptyState;
