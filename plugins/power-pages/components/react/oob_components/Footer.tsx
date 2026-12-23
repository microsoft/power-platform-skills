import React, { useState } from "react";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from "@/lib/utils";

export type FooterLink = {
  label: string;
  href: string;
  external?: boolean;
  icon?: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
};

export type FooterColumn = {
  title: string;
  links: FooterLink[];
  className?: string;
};

export type FooterLogo = {
  text?: string;
  href?: string;
  icon?: React.ComponentType<{ className?: string }>;
  imageUrl?: string;
  imageAlt?: string;
};

export type FooterSocial = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
};

export type FooterNewsletter = {
  title?: string;
  description?: string;
  placeholder?: string;
  buttonLabel?: string;
  consentLabel?: string;
  showConsent?: boolean;
  onSubmit?: (email: string, consent?: boolean) => void | Promise<void>;
  successMessage?: string;
  className?: string;
};

export type OOBFooterProps = {
  logo?: FooterLogo;
  description?: string | React.ReactNode;
  columns?: FooterColumn[];
  legalLinks?: FooterLink[];
  socials?: FooterSocial[];
  copyright?: string;
  copyrightAutoYear?: boolean;
  newsletter?: FooterNewsletter;
  bottomContent?: React.ReactNode;
  topContent?: React.ReactNode;
  variant?: "default" | "minimal" | "bordered" | "centered" | "gradient";
  sectionType?: "neutral" | "branded" | "cta" | "muted";
  showSeparator?: boolean;
  containerized?: boolean;
  className?: string;
  topClassName?: string;
  bottomClassName?: string;
  columnsContainerClassName?: string;
  image?: { src: string; alt: string; position?: "background"; overlay?: OOBImageOverlay };  // full-bleed photo behind the footer band (strong scrim + light text)
} & OOBStyleProps;

const sectionClassFor = (sectionType: OOBFooterProps["sectionType"]) => {
  switch (sectionType) {
    case "branded":
      return "section-branded";
    case "cta":
      return "section-cta";
    case "muted":
      return "bg-muted text-foreground";
    case "neutral":
    default:
      return "section-neutral";
  }
};

const renderLink = (link: FooterLink, key: string | number) => {
  const Icon = link.icon;
  const className =
    "inline-flex items-center gap-2 text-sm opacity-80 hover:opacity-100 hover:underline transition";
  const content = (
    <>
      {Icon ? <Icon className="h-4 w-4" /> : null}
      <span>{link.label}</span>
    </>
  );
  if (link.onClick) {
    return (
      <button
        key={key}
        type="button"
        onClick={link.onClick}
        className={cn(className, "text-left")}
      >
        {content}
      </button>
    );
  }
  return (
    <a
      key={key}
      href={link.href}
      className={className}
      target={link.external ? "_blank" : undefined}
      rel={link.external ? "noopener noreferrer" : undefined}
    >
      {content}
    </a>
  );
};

const OOBFooter: React.FC<OOBFooterProps> = ({
  logo,
  description,
  columns = [],
  legalLinks = [],
  socials = [],
  copyright,
  copyrightAutoYear = true,
  newsletter,
  bottomContent,
  topContent,
  variant = "default",
  sectionType = "neutral",
  showSeparator = true,
  containerized = true,
  className,
  topClassName,
  bottomClassName,
  columnsContainerClassName,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
  image,
}) => {
  const newsletterId = React.useId();
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const newsletterConfirmationRef = React.useRef<HTMLParagraphElement>(null);

  React.useEffect(() => {
    if (submitted) {
      newsletterConfirmationRef.current?.focus();
    }
  }, [submitted]);

  const year = new Date().getFullYear();
  const computedCopyright = copyright
    ? copyrightAutoYear && !copyright.includes(String(year))
      ? `© ${year} ${copyright}`
      : copyright
    : logo?.text
    ? `© ${year} ${logo.text}. All rights reserved.`
    : `© ${year} All rights reserved.`;

  const isMinimal = variant === "minimal";
  const isCentered = variant === "centered";
  const isBordered = variant === "bordered";
  const isGradient = variant === "gradient";

  const handleNewsletterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newsletter?.onSubmit || !email) return;
    setSubmitting(true);
    try {
      await newsletter.onSubmit(email, consent);
      setSubmitted(true);
      setEmail("");
    } finally {
      setSubmitting(false);
    }
  };

  const LogoBlock = logo ? (
    <a
      href={logo.href || "/"}
      className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight"
    >
      {logo.imageUrl ? (
        <img
          src={logo.imageUrl}
          alt={logo.imageAlt || logo.text || "Logo"}
          className="h-8 w-auto"
        />
      ) : logo.icon ? (
        <logo.icon className="h-6 w-6" />
      ) : null}
      {logo.text ? <span>{logo.text}</span> : null}
    </a>
  ) : null;
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });
  const hasBgImage = image?.position === "background";
  const footerBgOverlay = hasBgImage
    ? overlayClass(image?.overlay, { fallback: "scrim", strong: true })
    : "";

  return (
    <footer
      className={cn(
        "w-full",
        hasBgImage
          ? "relative overflow-hidden text-on-scrim"
          : isGradient ? "section-gradient" : cn("footer-default", sectionClassFor(sectionType)),
        isBordered && "border-t border-border",
        className,
      )}
      style={oobStyle}
    >
      {hasBgImage && image ? (
        <>
          <img
            src={image.src}
            alt={image.alt}
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div className={cn("absolute inset-0", footerBgOverlay)} aria-hidden />
        </>
      ) : null}
      <div
        className={cn(
          hasBgImage && "relative z-10",
          containerized && "container mx-auto px-4",
          isMinimal ? "py-6" : "py-12",
        )}
      >
        {topContent ? (
          <div className={cn("mb-8", topClassName)}>{topContent}</div>
        ) : null}

        {!isMinimal && (columns.length > 0 || newsletter || logo || description) ? (
          <div
            className={cn(
              "grid gap-8",
              isCentered
                ? "place-items-center text-center"
                : "md:grid-cols-2 lg:grid-cols-4",
              columnsContainerClassName,
            )}
          >
            {(logo || description || socials.length > 0) && (
              <div
                className={cn(
                  "space-y-4",
                  isCentered ? "max-w-md" : "lg:col-span-1",
                )}
              >
                {LogoBlock}
                {description ? (
                  <p className="text-sm opacity-80 leading-relaxed">
                    {description}
                  </p>
                ) : null}
                {socials.length > 0 ? (
                  <div
                    className={cn(
                      "flex gap-3",
                      isCentered && "justify-center",
                    )}
                  >
                    {socials.map((s) => (
                      <a
                        key={s.label}
                        href={s.href}
                        aria-label={s.label}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border/60 opacity-80 transition hover:-translate-y-0.5 hover:border-border hover:opacity-100"
                      >
                        <s.icon className="h-4 w-4" />
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            )}

            {columns.map((col, i) => (
              <div key={col.title + i} className={cn("space-y-3", col.className)}>
                <h3 className="text-sm font-semibold tracking-wide uppercase opacity-90">
                  {col.title}
                </h3>
                <ul className={cn("space-y-2", isCentered && "text-center")}>
                  {col.links.map((link, idx) => (
                    <li key={`${link.label}-${idx}`}>{renderLink(link, idx)}</li>
                  ))}
                </ul>
              </div>
            ))}

            {newsletter ? (
              <div
                className={cn(
                  "space-y-3",
                  isCentered && "max-w-sm w-full",
                  newsletter.className,
                )}
              >
                {newsletter.title ? (
                  <h3 className="text-sm font-semibold tracking-wide uppercase opacity-90">
                    {newsletter.title}
                  </h3>
                ) : null}
                {newsletter.description ? (
                  <p className="text-sm opacity-80">{newsletter.description}</p>
                ) : null}
                {submitted ? (
                  <p
                    ref={newsletterConfirmationRef}
                    className="text-sm opacity-90 outline-none"
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    tabIndex={-1}
                  >
                    {newsletter.successMessage || "Thanks for subscribing!"}
                  </p>
                ) : (
                  <form onSubmit={handleNewsletterSubmit} className="space-y-2">
                    <div className="flex gap-2">
                      <Label htmlFor={newsletterId} className="sr-only">
                        Email
                      </Label>
                      <Input
                        id={newsletterId}
                        type="email"
                        required
                        placeholder={newsletter.placeholder || "you@example.com"}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="input-on-neutral"
                      />
                      <Button type="submit" disabled={submitting}>
                        {submitting
                          ? "..."
                          : newsletter.buttonLabel || "Subscribe"}
                      </Button>
                    </div>
                    {newsletter.showConsent ? (
                      <label className="flex items-start gap-2 text-xs opacity-80">
                        <input
                          type="checkbox"
                          checked={consent}
                          onChange={(e) => setConsent(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          {newsletter.consentLabel ||
                            "I agree to receive occasional emails. Unsubscribe anytime."}
                        </span>
                      </label>
                    ) : null}
                  </form>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {isMinimal && LogoBlock ? (
          <div className="flex items-center justify-between gap-4 flex-wrap">
            {LogoBlock}
            {socials.length > 0 ? (
              <div className="flex gap-2">
                {socials.map((s) => (
                  <a
                    key={s.label}
                    href={s.href}
                    aria-label={s.label}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border opacity-80 hover:opacity-100 transition"
                  >
                    <s.icon className="h-4 w-4" />
                  </a>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {showSeparator && !isMinimal ? (
          <Separator className="my-8 opacity-60" />
        ) : null}

        <div
          className={cn(
            "flex flex-col gap-3 md:flex-row md:items-center md:justify-between",
            isCentered && "md:flex-col md:items-center text-center",
            bottomClassName,
          )}
        >
          <p className="text-sm opacity-80">{computedCopyright}</p>

          {legalLinks.length > 0 ? (
            <ul
              className={cn(
                "flex flex-wrap items-center gap-x-4 gap-y-2",
                isCentered && "justify-center",
              )}
            >
              {legalLinks.map((link, idx) => (
                <li key={`${link.label}-${idx}`}>{renderLink(link, idx)}</li>
              ))}
            </ul>
          ) : null}

          {bottomContent ? <div>{bottomContent}</div> : null}
        </div>
      </div>
    </footer>
  );
};

export { OOBFooter };
export default OOBFooter;
