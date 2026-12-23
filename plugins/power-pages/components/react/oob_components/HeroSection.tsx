import React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowRight } from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from "@/lib/utils";

export type HeroAction = {
  label: string;
  onClick?: () => void;
  href?: string;
  external?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
};

export type HeroAnnouncement = {
  label: string;
  href?: string;
  onClick?: () => void;
  badge?: { label: string; variant?: "default" | "secondary" | "outline" };
  icon?: React.ComponentType<{ className?: string }>;
};

export type HeroImage = {
  src: string;
  alt: string;
  className?: string;
  position?: "right" | "left" | "below" | "background";
  /** Readability treatment when position is "background". Default derives from
   *  text alignment (centered → even scrim, left → side gradient). */
  overlay?: OOBImageOverlay;
  width?: number | string;
  height?: number | string;
};

export type HeroStats = {
  label: string;
  value: string | number;
  description?: string;
};

export type OOBHeroSectionProps = {
  title: string | React.ReactNode;
  subtitle?: string | React.ReactNode;
  description?: string | React.ReactNode;
  eyebrow?: string;
  eyebrowBadge?: { label: string; variant?: "default" | "secondary" | "outline" };
  announcement?: HeroAnnouncement;
  actions?: HeroAction[];
  secondaryContent?: React.ReactNode;
  trustLine?: string | React.ReactNode;
  trustLogos?: Array<{ src: string; alt: string; href?: string }>;
  image?: HeroImage;
  video?: React.ReactNode;
  stats?: HeroStats[];
  variant?: "centered" | "split" | "minimal" | "fullbleed";
  alignment?: "left" | "center";
  size?: "sm" | "md" | "lg" | "xl";
  sectionType?: "hero" | "neutral" | "branded" | "cta" | "muted";
  backgroundPattern?: "none" | "dots" | "grid" | "gradient" | "radial" | "mesh" | "glow";
  containerized?: boolean;
  fullHeight?: boolean;
  className?: string;
  contentClassName?: string;
  titleClassName?: string;
  subtitleClassName?: string;
  descriptionClassName?: string;
  imageClassName?: string;
  topContent?: React.ReactNode;
  bottomContent?: React.ReactNode;
} & Omit<OOBStyleProps, "padding">;

const sectionClassFor = (
  sectionType: NonNullable<OOBHeroSectionProps["sectionType"]>,
) => {
  switch (sectionType) {
    case "neutral":
      return "section-neutral";
    case "branded":
      return "section-branded";
    case "cta":
      return "section-cta";
    case "muted":
      return "bg-muted text-foreground";
    case "hero":
    default:
      return "section-hero";
  }
};

const SIZE_MAP = {
  sm: {
    padding: "py-10 md:py-14",
    title: "text-3xl md:text-4xl",
    subtitle: "text-base md:text-lg",
    description: "text-sm md:text-base",
  },
  md: {
    padding: "py-14 md:py-20",
    title: "text-4xl md:text-5xl",
    subtitle: "text-lg md:text-xl",
    description: "text-base md:text-lg",
  },
  lg: {
    padding: "py-20 md:py-28",
    title: "text-4xl md:text-5xl lg:text-6xl",
    subtitle: "text-lg md:text-xl lg:text-2xl",
    description: "text-base md:text-lg",
  },
  xl: {
    padding: "py-24 md:py-32 lg:py-40",
    title: "text-5xl md:text-6xl lg:text-7xl",
    subtitle: "text-xl md:text-2xl",
    description: "text-base md:text-lg",
  },
} as const;

const PATTERN_CLASS: Record<
  NonNullable<OOBHeroSectionProps["backgroundPattern"]>,
  string
> = {
  none: "",
  dots: "bg-[radial-gradient(circle,_hsl(var(--muted-foreground)/0.15)_1px,_transparent_1px)] bg-[length:24px_24px]",
  grid: "bg-[linear-gradient(to_right,_hsl(var(--border))_1px,_transparent_1px),linear-gradient(to_bottom,_hsl(var(--border))_1px,_transparent_1px)] bg-[length:32px_32px]",
  gradient:
    "bg-gradient-to-br from-primary/10 via-transparent to-secondary/10",
  radial:
    "bg-[radial-gradient(ellipse_at_top,_hsl(var(--primary)/0.15),_transparent_60%)]",
  mesh: "bg-mesh",
  glow: "bg-glow",
};

const onDarkButtonProps = (
  variant: HeroAction["variant"],
  onDark: boolean,
): { className?: string; style?: React.CSSProperties } => {
  if (!onDark) return {};
  const v = variant || "default";
  if (v === "default") {
    // Invert to a high-contrast light button (brand-foreground fill, brand text).
    // Uses the --primary / --primary-foreground pair, which the theme contract
    // guarantees meets AA in either direction, so it stays legible on any theme.
    return {
      className: "border-transparent shadow-sm hover:opacity-90",
      style: {
        background: "hsl(var(--primary-foreground))",
        color: "hsl(var(--primary))",
      },
    };
  }
  if (v === "outline") {
    return {
      className: "!bg-transparent border-2 border-current hover:!bg-background/10",
    };
  }
  if (v === "secondary" || v === "ghost") {
    return {
      className: "!bg-transparent border border-current/40 hover:!bg-background/10",
    };
  }
  return {};
};

const renderActionButton = (
  action: HeroAction,
  key: string | number,
  onDark = false,
) => {
  const Icon = action.icon;
  const iconLeft = action.iconPosition !== "right";
  const od = onDarkButtonProps(action.variant, onDark);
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
        size={action.size || "lg"}
        className={cn(od.className)}
        style={od.style}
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
      size={action.size || "lg"}
      className={cn(od.className)}
      style={od.style}
      onClick={action.onClick}
    >
      {inner}
    </Button>
  );
};

const OOBHeroSection: React.FC<OOBHeroSectionProps> = ({
  title,
  subtitle,
  description,
  eyebrow,
  eyebrowBadge,
  announcement,
  actions = [],
  secondaryContent,
  trustLine,
  trustLogos,
  image,
  video,
  stats,
  variant = "centered",
  alignment,
  size = "md",
  sectionType = "hero",
  backgroundPattern = "none",
  containerized = true,
  fullHeight = false,
  className,
  contentClassName,
  titleClassName,
  subtitleClassName,
  descriptionClassName,
  imageClassName,
  topContent,
  bottomContent,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  style,
}) => {
  const isSplit = variant === "split";
  const isMinimal = variant === "minimal";
  const isFullbleed = variant === "fullbleed";
  const hasBgImage = !!image && image.position === "background";
  const onDark =
    hasBgImage || sectionType === "hero" || sectionType === "cta";
  const isCentered =
    alignment === "center" ||
    (!alignment && (variant === "centered" || isMinimal || isFullbleed));
  // Side-by-side image placement: honor image.position ("left" puts the media
  // in the left column on desktop; default/right keeps it on the right).
  const imageOnLeft = image?.position === "left";
  // Full-bleed background readability overlay (shared resolver). Default derives
  // from text alignment: centered → even scrim, otherwise a left-anchored
  // gradient. An overlay is always applied under overlaid text for contrast.
  const bgOverlayBottom = hasBgImage && image?.overlay === "bottom";
  const bgOverlayClass = hasBgImage
    ? overlayClass(image?.overlay, { fallback: isCentered ? "scrim" : "gradient" })
    : "";

  const sz = SIZE_MAP[size];
  const oobStyle = resolveStyleProps({
    borderStyle,
    borderWidth,
    borderColor,
    borderRadius,
    style,
  });

  const announcementBlock = announcement ? (
    <a
      href={announcement.href}
      onClick={announcement.onClick}
      className={cn(
        "group inline-flex items-center gap-2 rounded-full border border-border bg-muted/40 px-3 py-1 text-sm transition hover:bg-muted",
        !announcement.href && !announcement.onClick && "pointer-events-none",
      )}
    >
      {announcement.badge ? (
        <Badge
          variant={announcement.badge.variant || "default"}
          className="text-[10px] h-5 px-1.5"
        >
          {announcement.badge.label}
        </Badge>
      ) : null}
      <span className="opacity-90">{announcement.label}</span>
      {(announcement.href || announcement.onClick) ? (
        <ArrowRight className="h-3.5 w-3.5 opacity-70 transition group-hover:translate-x-0.5" />
      ) : null}
    </a>
  ) : null;

  const eyebrowBlock = eyebrow || eyebrowBadge ? (
    <div
      className={cn(
        "flex items-center gap-2",
        isCentered && "justify-center",
      )}
    >
      {eyebrowBadge ? (
        <Badge variant={eyebrowBadge.variant || "secondary"}>
          {eyebrowBadge.label}
        </Badge>
      ) : null}
      {eyebrow ? (
        <span className="text-sm font-semibold uppercase tracking-wider opacity-80">
          {eyebrow}
        </span>
      ) : null}
    </div>
  ) : null;

  const textBlock = (
    <div
      className={cn(
        "space-y-5",
        isCentered ? "text-center mx-auto" : "text-left",
        isSplit ? "max-w-xl" : "max-w-3xl",
        contentClassName,
      )}
    >
      {announcementBlock}
      {eyebrowBlock}
      <h1
        className={cn(
          "font-bold tracking-tight",
          sz.title,
          titleClassName,
        )}
      >
        {title}
      </h1>
      {subtitle ? (
        <p
          className={cn(
            "opacity-90 font-medium",
            sz.subtitle,
            subtitleClassName,
          )}
        >
          {subtitle}
        </p>
      ) : null}
      {description ? (
        <div
          className={cn(
            "opacity-80 leading-relaxed",
            sz.description,
            descriptionClassName,
          )}
        >
          {description}
        </div>
      ) : null}
      {actions.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-3 pt-2",
            isCentered && "justify-center",
          )}
        >
          {actions.map((a, i) => renderActionButton(a, i, onDark))}
        </div>
      ) : null}
      {trustLine ? (
        <p
          className={cn(
            "pt-2 text-sm opacity-70",
            isCentered && "text-center",
          )}
        >
          {trustLine}
        </p>
      ) : null}
      {trustLogos && trustLogos.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-x-6 gap-y-3 items-center pt-2 opacity-70",
            isCentered && "justify-center",
          )}
        >
          {trustLogos.map((logo, i) => {
            const inner = (
              <img
                src={logo.src}
                alt={logo.alt}
                className="h-6 md:h-8 w-auto grayscale hover:grayscale-0 transition"
              />
            );
            return logo.href ? (
              <a key={i} href={logo.href}>
                {inner}
              </a>
            ) : (
              <span key={i}>{inner}</span>
            );
          })}
        </div>
      ) : null}
      {secondaryContent}
    </div>
  );

  const visualBlock =
    !hasBgImage && (image || video) ? (
      <div
        className={cn(
          "flex justify-center",
          isSplit ? (imageOnLeft ? "md:justify-start" : "md:justify-end") : "",
        )}
      >
        {video ? (
          video
        ) : image ? (
          <img
            src={image.src}
            alt={image.alt}
            width={image.width}
            height={image.height}
            className={cn(
              "max-w-full h-auto rounded-lg",
              imageClassName,
              image.className,
            )}
          />
        ) : null}
      </div>
    ) : null;

  return (
    <section
      style={oobStyle}
      className={cn(
        "relative w-full overflow-hidden",
        sectionClassFor(sectionType),
        fullHeight && cn("min-h-[80vh] flex", bgOverlayBottom ? "items-end" : "items-center"),
        hasBgImage && !fullHeight && cn("min-h-[70vh] flex", bgOverlayBottom ? "items-end" : "items-center"),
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
              imageClassName,
            )}
          />
          {bgOverlayClass ? (
            <div
              className={cn("absolute inset-0", bgOverlayClass)}
              aria-hidden
            />
          ) : null}
        </>
      ) : null}
      {backgroundPattern !== "none" && !hasBgImage ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-0 opacity-60",
            PATTERN_CLASS[backgroundPattern],
          )}
          aria-hidden
        />
      ) : null}
      <div
        className={cn(
          "relative w-full",
          containerized && "container mx-auto px-4",
          sz.padding,
          isMinimal && "py-8 md:py-12",
          hasBgImage && "text-on-scrim",
        )}
      >
        {topContent ? <div className="mb-6">{topContent}</div> : null}

        {isSplit && !hasBgImage ? (
          <div className="grid gap-10 md:grid-cols-2 md:items-center">
            <div className={cn("min-w-0", imageOnLeft && "md:order-2")}>{textBlock}</div>
            <div className={cn("min-w-0", imageOnLeft && "md:order-1")}>{visualBlock}</div>
          </div>
        ) : (
          <div
            className={cn(
              "flex flex-col gap-8",
              isCentered && "items-center",
            )}
          >
            {textBlock}
            {visualBlock}
          </div>
        )}

        {stats && stats.length > 0 ? (
          <div
            className={cn(
              "mt-12 grid gap-6",
              stats.length <= 3
                ? "grid-cols-2 md:grid-cols-3"
                : "grid-cols-2 md:grid-cols-4",
              isCentered && "text-center",
            )}
          >
            {stats.map((s, i) => (
              <div key={`${s.label}-${i}`}>
                <div className="text-3xl md:text-4xl font-bold">{s.value}</div>
                <div className="mt-1 text-sm opacity-80 font-medium">
                  {s.label}
                </div>
                {s.description ? (
                  <div className="text-xs opacity-70 mt-0.5">
                    {s.description}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {bottomContent ? <div className="mt-8">{bottomContent}</div> : null}
      </div>
    </section>
  );
};

export { OOBHeroSection };
export default OOBHeroSection;
