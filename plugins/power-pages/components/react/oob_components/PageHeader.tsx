import React from "react";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ChevronRight } from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from "@/lib/utils";

export type PageHeaderBreadcrumb = {
  label: string;
  href?: string;
  onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
};

export type PageHeaderBadge = {
  label: string;
  variant?: "default" | "secondary" | "destructive" | "outline";
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
};

export type PageHeaderMetaItem = {
  label: string;
  value: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
};

export type PageHeaderTab = {
  value: string;
  label: string;
  href?: string;
  badge?: string | number;
};

export type OOBPageHeaderProps = {
  title: string;
  subtitle?: string | React.ReactNode;
  description?: string | React.ReactNode;
  breadcrumbs?: PageHeaderBreadcrumb[];
  showBreadcrumbHome?: boolean;
  homeBreadcrumb?: PageHeaderBreadcrumb;
  badge?: PageHeaderBadge;
  badges?: PageHeaderBadge[];
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  avatar?: React.ReactNode;
  meta?: PageHeaderMetaItem[];
  actions?: React.ReactNode;
  secondaryActions?: React.ReactNode;
  tabs?: PageHeaderTab[];
  activeTab?: string;
  onTabChange?: (value: string) => void;
  variant?: "default" | "centered" | "compact" | "split" | "cover";
  image?: { src: string; alt: string; className?: string; overlay?: OOBImageOverlay };
  backgroundPattern?: "none" | "dots" | "grid" | "gradient" | "radial" | "mesh" | "glow";
  alignment?: "left" | "center";
  showSeparator?: boolean;
  separatorClassName?: string;
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "hero" | "muted";
  className?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  descriptionClassName?: string;
  breadcrumbsClassName?: string;
  actionsClassName?: string;
  metaClassName?: string;
  topContent?: React.ReactNode;
  bottomContent?: React.ReactNode;
} & Omit<OOBStyleProps, "padding">;

const sectionClassFor = (sectionType: OOBPageHeaderProps["sectionType"]) => {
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

const backgroundPatternClassFor = (
  backgroundPattern: NonNullable<OOBPageHeaderProps["backgroundPattern"]>,
) => {
  switch (backgroundPattern) {
    case "mesh":
      return "bg-mesh";
    case "glow":
      return "bg-glow";
    case "gradient":
      return "section-gradient";
    default:
      return "";
  }
};

const backgroundPatternStyleFor = (
  backgroundPattern: NonNullable<OOBPageHeaderProps["backgroundPattern"]>,
): React.CSSProperties | undefined => {
  switch (backgroundPattern) {
    case "dots":
      return {
        backgroundImage: "radial-gradient(circle, hsl(var(--primary) / 0.22) 1px, transparent 1px)",
        backgroundSize: "1.25rem 1.25rem",
      };
    case "grid":
      return {
        backgroundImage:
          "linear-gradient(hsl(var(--border) / 0.8) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border) / 0.8) 1px, transparent 1px)",
        backgroundSize: "2rem 2rem",
      };
    case "radial":
      return {
        backgroundImage:
          "radial-gradient(circle at 18% 18%, hsl(var(--primary) / 0.26), transparent 32%), radial-gradient(circle at 82% 24%, hsl(var(--accent) / 0.22), transparent 30%)",
      };
    default:
      return undefined;
  }
};

const renderCrumb = (
  crumb: PageHeaderBreadcrumb,
  isLast: boolean,
  key: string | number,
  toneClassName?: string,
) => {
  const Icon = crumb.icon;
  const inner = (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-sm",
        isLast
          ? cn("font-medium", toneClassName || "text-foreground")
          : toneClassName || "text-muted-foreground",
      )}
    >
      {Icon ? <Icon className="h-3.5 w-3.5" /> : null}
      {crumb.label}
    </span>
  );
  if (isLast) {
    return (
      <span key={key} aria-current="page">
        {inner}
      </span>
    );
  }
  if (crumb.onClick) {
    return (
      <button
        key={key}
        type="button"
        onClick={crumb.onClick}
        className="hover:underline text-sm text-muted-foreground hover:text-foreground"
      >
        {inner}
      </button>
    );
  }
  if (crumb.href) {
    return (
      <a
        key={key}
        href={crumb.href}
        className="hover:underline text-sm text-muted-foreground hover:text-foreground"
      >
        {inner}
      </a>
    );
  }
  return <span key={key}>{inner}</span>;
};

const OOBPageHeader: React.FC<OOBPageHeaderProps> = ({
  title,
  subtitle,
  description,
  breadcrumbs = [],
  showBreadcrumbHome = false,
  homeBreadcrumb,
  badge,
  badges,
  icon: Icon,
  iconClassName,
  avatar,
  meta = [],
  actions,
  secondaryActions,
  tabs,
  activeTab,
  onTabChange,
  variant = "default",
  image,
  backgroundPattern = "none",
  alignment,
  showSeparator = true,
  separatorClassName,
  containerized = true,
  sectionType = "neutral",
  className,
  titleClassName,
  subtitleClassName,
  descriptionClassName,
  breadcrumbsClassName,
  actionsClassName,
  metaClassName,
  topContent,
  bottomContent,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  style,
}) => {
  const isCentered = variant === "centered" || alignment === "center";
  const isCompact = variant === "compact";
  const isSplit = variant === "split";
  const isCover = variant === "cover";

  const allBreadcrumbs = [
    ...(showBreadcrumbHome
      ? [homeBreadcrumb || ({ label: "Home", href: "/" } as PageHeaderBreadcrumb)]
      : []),
    ...breadcrumbs,
  ];

  const allBadges: PageHeaderBadge[] = [
    ...(badge ? [badge] : []),
    ...(badges || []),
  ];

  const hasSubtlePattern = !isCover && ["mesh", "glow", "radial"].includes(backgroundPattern);
  const coverUsesBrandForeground =
    isCover && !image && (backgroundPattern === "none" || backgroundPattern === "gradient");
  const coverToneClassName = image
    ? "text-on-scrim"
    : coverUsesBrandForeground
    ? "text-primary-foreground"
    : "text-foreground";
  const coverBackgroundClassName = image
    ? "bg-card"
    : backgroundPattern === "none"
    ? "section-gradient"
    : cn(backgroundPatternClassFor(backgroundPattern), !backgroundPatternClassFor(backgroundPattern) && "bg-card");
  const backgroundStyle = backgroundPatternStyleFor(backgroundPattern);
  const oobStyle = resolveStyleProps({
    borderStyle,
    borderWidth,
    borderColor,
    borderRadius,
    style,
  });

  return (
    <div
      style={{ ...oobStyle, ...(isCover && !image ? backgroundStyle : undefined) }}
      className={cn(
        "w-full",
        isCover
          ? cn("relative overflow-hidden", coverBackgroundClassName)
          : sectionClassFor(sectionType),
        hasSubtlePattern && "relative overflow-hidden",
        className,
      )}
    >
      {isCover && image ? (
        <>
          <img
            src={image.src}
            alt={image.alt}
            className={cn("absolute inset-0 h-full w-full object-cover", image.className)}
          />
          <div
            className={cn("absolute inset-0", overlayClass(image.overlay, { fallback: "scrim" }))}
            aria-hidden
          />
        </>
      ) : null}
      {hasSubtlePattern ? (
        <div
          aria-hidden
          style={backgroundStyle}
          className={cn(
            "absolute inset-0 opacity-40 pointer-events-none",
            backgroundPatternClassFor(backgroundPattern),
          )}
        />
      ) : null}
      <div
        className={cn(
          (isCover || hasSubtlePattern) && "relative z-10",
          isCover && coverToneClassName,
          containerized && "container mx-auto px-4",
          isCover
            ? "py-16 md:py-20 min-h-[18rem] flex flex-col justify-center"
            : isCompact
            ? "py-4"
            : "py-6 md:py-8",
          isCentered && "text-center",
        )}
      >
        {topContent ? <div className="mb-4">{topContent}</div> : null}

        {allBreadcrumbs.length > 0 ? (
          <nav
            aria-label="Breadcrumb"
            className={cn(
              "flex items-center flex-wrap gap-1 mb-3",
              isCentered && "justify-center",
              breadcrumbsClassName,
            )}
          >
            {allBreadcrumbs.map((crumb, idx) => {
              const isLast = idx === allBreadcrumbs.length - 1;
              return (
                <React.Fragment key={`${crumb.label}-${idx}`}>
                  {idx > 0 ? (
                    <ChevronRight className="h-3.5 w-3.5 opacity-50" aria-hidden />
                  ) : null}
                  {renderCrumb(crumb, isLast, idx, isCover ? coverToneClassName : undefined)}
                </React.Fragment>
              );
            })}
          </nav>
        ) : null}

        <div
          className={cn(
            "flex gap-4 flex-col",
            isSplit
              ? "md:flex-row md:items-start md:justify-between"
              : isCentered
              ? "items-center"
              : "md:flex-row md:items-start md:justify-between",
          )}
        >
          <div
            className={cn(
              "flex-1 min-w-0",
              isCentered && "max-w-3xl mx-auto",
            )}
          >
            <div
              className={cn(
                "flex items-start gap-3",
                isCentered && "justify-center",
              )}
            >
              {avatar ? <div className="flex-shrink-0">{avatar}</div> : null}
              {Icon ? (
                <div
                  className={cn(
                    "flex-shrink-0 inline-flex h-10 w-10 items-center justify-center rounded-md bg-muted",
                    iconClassName,
                  )}
                >
                  <Icon className="h-5 w-5" />
                </div>
              ) : null}
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "flex items-center gap-2 flex-wrap",
                    isCentered && "justify-center",
                  )}
                >
                  <h1
                    className={cn(
                      isCompact
                        ? "text-xl md:text-2xl font-semibold tracking-tight"
                        : isCover
                        ? "text-3xl md:text-5xl font-bold tracking-tight"
                        : "text-2xl md:text-3xl lg:text-4xl font-bold tracking-tight",
                      titleClassName,
                    )}
                  >
                    {title}
                  </h1>
                  {allBadges.map((b, i) => {
                    const BIcon = b.icon;
                    return (
                      <Badge
                        key={`${b.label}-${i}`}
                        variant={b.variant || "secondary"}
                        className={b.className}
                      >
                        {BIcon ? <BIcon className="mr-1 h-3 w-3" /> : null}
                        {b.label}
                      </Badge>
                    );
                  })}
                </div>
                {subtitle ? (
                  <p
                    className={cn(
                      "mt-1 text-base md:text-lg",
                      subtitleClassName,
                    )}
                  >
                    {subtitle}
                  </p>
                ) : null}
                {description ? (
                  <div
                    className={cn(
                      "mt-3 text-sm md:text-base max-w-3xl",
                      !isCover && "text-muted-foreground",
                      isCentered && "mx-auto",
                      descriptionClassName,
                    )}
                  >
                    {description}
                  </div>
                ) : null}
                {meta.length > 0 ? (
                  <div
                    className={cn(
                      "mt-3 flex flex-wrap gap-x-4 gap-y-2",
                      isCentered && "justify-center",
                      metaClassName,
                    )}
                  >
                    {meta.map((m, i) => {
                      const MIcon = m.icon;
                      return (
                        <span
                          key={`${m.label}-${i}`}
                          className={cn(
                            "inline-flex items-center gap-1.5 text-xs md:text-sm",
                            !isCover && "text-muted-foreground",
                          )}
                        >
                          {MIcon ? <MIcon className="h-3.5 w-3.5" /> : null}
                          <span className="font-medium">{m.label}:</span>
                          <span>{m.value}</span>
                        </span>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {actions || secondaryActions ? (
            <div
              className={cn(
                "flex items-center gap-2 flex-wrap",
                isCentered && "justify-center",
                actionsClassName,
              )}
            >
              {actions}
              {secondaryActions}
            </div>
          ) : null}
        </div>

        {tabs && tabs.length > 0 ? (
          <div
            className={cn(
              "mt-6 -mx-4 px-4 overflow-x-auto",
              isCentered && "flex justify-center",
            )}
          >
            <nav
              role="tablist"
              aria-label="Page sections"
              className={cn(
                "inline-flex gap-1 border-b min-w-full",
                isCover ? "border-current/30" : "border-border",
              )}
            >
              {tabs.map((t) => {
                const isActive = activeTab === t.value;
                const handle = () => onTabChange?.(t.value);
                const className = cn(
                  "inline-flex items-center gap-2 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition",
                  isActive
                    ? isCover
                      ? "border-current text-current"
                      : "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                );
                const inner = (
                  <>
                    {t.label}
                    {t.badge !== undefined ? (
                      <Badge
                        variant={isActive ? "default" : "secondary"}
                        className="text-[10px] h-4 px-1.5"
                      >
                        {t.badge}
                      </Badge>
                    ) : null}
                  </>
                );
                if (t.href) {
                  return (
                    <a
                      key={t.value}
                      href={t.href}
                      role="tab"
                      aria-selected={isActive}
                      className={className}
                      onClick={handle}
                    >
                      {inner}
                    </a>
                  );
                }
                return (
                  <button
                    key={t.value}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={className}
                    onClick={handle}
                  >
                    {inner}
                  </button>
                );
              })}
            </nav>
          </div>
        ) : null}

        {bottomContent ? <div className="mt-4">{bottomContent}</div> : null}
      </div>

      {showSeparator && !tabs?.length ? (
        <Separator className={cn("opacity-60", separatorClassName)} />
      ) : null}
    </div>
  );
};

export { OOBPageHeader };
export default OOBPageHeader;
