import React, { useState, useEffect, useRef } from "react"
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardFooter,
} from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Progress } from "@/components/ui/progress"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { MoreVertical, ChevronDown, ChevronUp } from "lucide-react"
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils"

export type FeatureCardAction = {
  label: string
  onClick: () => void
  variant?: "default" | "link" | "outline" | "secondary" | "ghost" | "destructive"
  size?: "default" | "sm" | "lg" | "icon"
  className?: string
  tooltip?: string
  ariaLabel?: string
  showOnHoverOnly?: boolean
  icon?: React.ComponentType<any>
}

export type FeatureCardMenuAction = {
  label: string
  onClick: () => void
  icon?: React.ComponentType<any>
  variant?: "default" | "destructive"
}

export type FeatureCardBadge = {
  label: string
  variant?: "default" | "secondary" | "destructive" | "outline"
  className?: string
}

export type FeatureCardImage = {
  src: string
  alt: string
  className?: string
  position?: "header" | "top" | "content" | "left" | "right"
  style?: "default" | "overlay"
}

export type FeatureCardStatus = {
  label: string
  variant?: "default" | "success" | "warning" | "error"
  showDot?: boolean
}

export type FeatureCardMetadata = {
  label: string
  value: string | React.ReactNode
  icon?: React.ComponentType<any>
}

export type FeatureCardProps = {
  id?: string
  title: string
  description: string | React.ReactNode
  icon?: React.ComponentType<any>
  iconClassName?: string
  image?: FeatureCardImage
  badges?: FeatureCardBadge[]
  badgePosition?: "header" | "title" | "footer"
  status?: FeatureCardStatus
  progress?: number
  progressLabel?: string
  metadata?: FeatureCardMetadata[]
  extra?: React.ReactNode
  actions?: FeatureCardAction[]
  actionsAlignment?: "left" | "right" | "between"
  menuActions?: FeatureCardMenuAction[]
  className?: string
  headerClassName?: string
  contentClassName?: string
  footerClassName?: string
  variant?: "default" | "elevated" | "bordered" | "flat" | "glass" | "gradient"
  surface?: "neutral" | "branded"  // NEW: Control background type
  isLoading?: boolean
  isDisabled?: boolean
  isExpandable?: boolean
  autoExpandable?: boolean
  defaultExpanded?: boolean
  collapsedHeight?: string
  onClick?: () => void
  href?: string
  isSelectable?: boolean
  isSelected?: boolean
  onSelectionChange?: (selected: boolean) => void
} & Omit<OOBStyleProps, "padding">

export function FeatureCard({
  id,
  title,
  description,
  icon: Icon,
  iconClassName = "h-6 w-6",
  image,
  badges = [],
  badgePosition = "header",
  status,
  progress,
  progressLabel,
  metadata = [],
  extra,
  actions = [],
  actionsAlignment = "right",
  menuActions = [],
  className = "",
  headerClassName = "",
  contentClassName = "",
  footerClassName = "",
  variant = "default",
  surface = "neutral",  // NEW: Default to neutral
  isLoading = false,
  isDisabled = false,
  isExpandable = false,
  autoExpandable = false,
  defaultExpanded = false,
  collapsedHeight = "100px",
  onClick,
  href,
  isSelectable = false,
  isSelected = false,
  onSelectionChange,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  style,
}: FeatureCardProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)
  const [isHovered, setIsHovered] = useState(false)
  const [hasOverflow, setHasOverflow] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)

  // Auto-detect content overflow
  useEffect(() => {
    if (autoExpandable && contentRef.current && !isLoading) {
      const element = contentRef.current
      const checkOverflow = () => {
        setHasOverflow(element.scrollHeight > element.clientHeight)
      }
      
      checkOverflow()
      
      // Recheck on window resize
      window.addEventListener('resize', checkOverflow)
      return () => window.removeEventListener('resize', checkOverflow)
    }
  }, [autoExpandable, description, isLoading])

  const shouldShowExpandButton = isExpandable || (autoExpandable && hasOverflow)

  const renderBadges = () => {
    if (badges.length === 0) return null
    return (
      <div className="flex flex-wrap gap-2">
        {badges.map((badge, index) => (
          <Badge
            key={index}
            variant={badge.variant || "default"}
            className={badge.className || ""}
          >
            {badge.label}
          </Badge>
        ))}
      </div>
    )
  }

  const renderStatus = () => {
    if (!status) return null
    
    const dotStyles: Record<string, React.CSSProperties> = {
      default: { backgroundColor: "hsl(var(--muted-foreground))" },
      success: { backgroundColor: "hsl(var(--accent))" },
      warning: { backgroundColor: "hsl(var(--secondary))" },
      error: { backgroundColor: "hsl(var(--destructive))" },
    }
    
    return (
      <div className="flex items-center gap-2 text-sm" style={{ color: "hsl(var(--muted-foreground))" }}>
        {status.showDot && (
          <span
            className="h-2 w-2 rounded-full"
            style={dotStyles[status.variant || "default"]}
          />
        )}
        <span>{status.label}</span>
      </div>
    )
  }

  const renderMetadata = () => {
    if (metadata.length === 0) return null
    return (
      <div className="flex flex-wrap gap-4 text-sm" style={{ color: "hsl(var(--muted-foreground))" }}>
        {metadata.map((item, index) => (
          <div key={index} className="flex items-center gap-2">
            {item.icon && <item.icon className="h-4 w-4" />}
            <span className="font-medium">{item.label}:</span>
            <span>{item.value}</span>
          </div>
        ))}
      </div>
    )
  }

  const renderActions = () => {
    const visibleActions = isHovered
      ? actions
      : actions.filter((a) => !a.showOnHoverOnly)

    if (visibleActions.length === 0 && menuActions.length === 0) return null

    const actionButtons = visibleActions.map((action, index) => {
      const button = (
        <Button
          key={index}
          variant={action.variant || "outline"}
          size={action.size || "default"}
          onClick={(e) => {
            e.stopPropagation()
            action.onClick()
          }}
          className={action.className || ""}
          aria-label={action.ariaLabel}
          disabled={isDisabled}
        >
          {action.icon && <action.icon className="h-4 w-4 mr-2" />}
          {action.label}
        </Button>
      )

      if (action.tooltip) {
        return (
          <Tooltip key={index}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent>
              <p>{action.tooltip}</p>
            </TooltipContent>
          </Tooltip>
        )
      }

      return button
    })

    const menu = menuActions.length > 0 && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" disabled={isDisabled} aria-label={`More actions for ${title}`}>
            <MoreVertical className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {menuActions.map((action, index) => (
            <DropdownMenuItem
              key={index}
              onClick={(e) => {
                e.stopPropagation()
                action.onClick()
              }}
              className={action.variant === "destructive" ? "text-destructive" : ""}
            >
              {action.icon && <action.icon className="h-4 w-4 mr-2" />}
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )

    return (
      <div
        className={cn(
          "flex flex-wrap items-center gap-2",
          actionsAlignment === "left" && "justify-start",
          actionsAlignment === "right" && "justify-end ml-auto",
          actionsAlignment === "between" && "justify-between w-full"
        )}
      >
        {actionButtons}
        {menu}
      </div>
    )
  }

  // NEW: Surface-based styling
  const surfaceStyles = {
    neutral: "card-on-neutral",
    branded: "card-on-branded",
  }

  const variantStyles = {
    default: "",
    elevated: "shadow-lg",
    bordered: "border-2",
    flat: "shadow-none border-0",
    glass: "",
    gradient: "bg-gradient-to-br from-primary/5 to-accent/10",
  }

  // NEW: Get fade gradient color based on surface
  const fadeGradientColor = surface === "neutral" ? "hsl(var(--card))" : "hsl(var(--muted))"
  // Side-by-side (horizontal) layout takes precedence over the overlay style.
  const isSideImage = !!image && (image.position === "left" || image.position === "right")
  const isOverlayImage = !!image && image.style === "overlay" && !isSideImage
  const cardSurfaceClass = variant === "glass" ? "surface-glass" : surfaceStyles[surface]
  const interactiveClass =
    (onClick || href) && !isDisabled
      ? "cursor-pointer transition-transform hover:-translate-y-0.5 hover:shadow-[var(--shadow-3)]"
      : ""
  const oobStyle = resolveStyleProps({
    borderStyle,
    borderWidth,
    borderColor,
    borderRadius,
    style,
  })
  const cardStyle: React.CSSProperties = {
    ...(isDisabled && { opacity: 0.6 }),
    ...(isSelected && {
      boxShadow: `0 0 0 2px hsl(var(--ring))`,
    }),
  }

  const cardContent = (
    <Card
      key={id}
      className={cn(
        cardSurfaceClass,  // NEW: Surface class first
        variantStyles[variant],   // Then variant modifications
        "h-full transition-all",
        isOverlayImage
          ? "flex flex-col justify-between card-overlay min-h-[16rem] p-0"
          : isSideImage
            ? "flex flex-col sm:flex-row overflow-hidden p-0"
            : "flex flex-col justify-between p-6",
        !isDisabled && !(onClick || href) && "hover:shadow-[var(--shadow-2)]",
        isDisabled && "cursor-not-allowed",
        isSelected && "ring-2",
        interactiveClass,
        className
      )}
      style={{ ...oobStyle, ...cardStyle }}
      onClick={(e) => {
        if (isDisabled) return
        if (href && !e.defaultPrevented) {
          window.location.href = href
        }
        onClick?.()
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {/* Loading State */}
      {isLoading ? (
        <>
          <CardHeader className="p-0">
            <div className="flex items-center gap-3">
              <Skeleton className="h-6 w-6" />
              <Skeleton className="h-6 w-40" />
            </div>
          </CardHeader>
          <CardContent className="p-0 pt-4">
            <Skeleton className="h-4 w-full mb-2" />
            <Skeleton className="h-4 w-3/4" />
          </CardContent>
        </>
      ) : isOverlayImage ? (
        <>
          <img
            src={image.src}
            alt={image.alt}
            className={cn("absolute inset-0 h-full w-full object-cover", image.className)}
          />
          <div className="card-overlay-content">
            <div className="space-y-3 text-on-scrim">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-xl md:text-2xl font-semibold">
                      {title}
                    </CardTitle>
                    {status && renderStatus()}
                  </div>
                  {badges.length > 0 && renderBadges()}
                </div>
                {extra ? <div className="shrink-0">{extra}</div> : null}
              </div>
              {typeof description === "string" ? (
                <p className="leading-relaxed">{description}</p>
              ) : (
                description
              )}
              {metadata.length > 0 && renderMetadata()}
              {progress !== undefined && (
                <div>
                  <Progress value={progress} className="h-2" aria-label={progressLabel || `${title} progress`} />
                  <p className="text-sm mt-1">{progress}% complete</p>
                </div>
              )}
              {(actions.length > 0 || menuActions.length > 0) && (
                <div className="pt-1">{renderActions()}</div>
              )}
            </div>
          </div>
        </>
      ) : isSideImage && image ? (
        <>
          <img
            src={image.src}
            alt={image.alt}
            className={cn(
              "w-full h-48 object-cover sm:h-auto sm:w-40 md:w-48 sm:self-stretch",
              image.position === "right" && "sm:order-last",
              image.className,
            )}
          />
          <div className="flex flex-1 flex-col justify-between gap-3 p-6">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-lg md:text-xl font-semibold">
                      {title}
                    </CardTitle>
                    {status && renderStatus()}
                  </div>
                  {badgePosition === "title" && badges.length > 0 && renderBadges()}
                </div>
                {extra ? <div className="shrink-0">{extra}</div> : null}
              </div>
              {typeof description === "string" ? (
                <p className="leading-relaxed">{description}</p>
              ) : (
                description
              )}
              {metadata.length > 0 && renderMetadata()}
              {progress !== undefined && (
                <div>
                  <Progress value={progress} className="h-2" aria-label={progressLabel || `${title} progress`} />
                  <p className="text-sm mt-1" style={{ color: "hsl(var(--muted-foreground))" }}>
                    {progress}% complete
                  </p>
                </div>
              )}
            </div>
            {(actions.length > 0 || menuActions.length > 0) && (
              <div className="pt-1">{renderActions()}</div>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Top Image */}
          {image?.position === "top" && (
            <div className="mb-4 -mx-6 -mt-6">
              <img
                src={image.src}
                alt={image.alt}
                className={cn("w-full h-48 object-cover", image.className)}
              />
            </div>
          )}

          <CardHeader className={cn("p-0", headerClassName)}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {/* Selection Checkbox */}
                {isSelectable && (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) => {
                      e.stopPropagation()
                      onSelectionChange?.(e.target.checked)
                    }}
                    className={cn(
                      "h-4 w-4 rounded",
                      surface === "neutral" ? "input-on-neutral" : "input-on-branded"
                    )}
                  />
                )}

                {/* Icon or Header Image */}
                {image?.position === "header" ? (
                  <img
                    src={image.src}
                    alt={image.alt}
                    className={cn("h-12 w-12 rounded object-cover", image.className)}
                  />
                ) : Icon ? (
                  <Icon aria-hidden className={iconClassName} />
                ) : null}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="min-w-0 break-words text-lg md:text-xl font-semibold">
                      {title}
                    </CardTitle>
                    {status && renderStatus()}
                  </div>
                  {badgePosition === "title" && badges.length > 0 && (
                    <div className="mt-2">{renderBadges()}</div>
                  )}
                </div>
              </div>

              {/* Extra content and badges in header */}
              <div className="flex max-w-full shrink-0 flex-col items-end gap-2">
                {badgePosition === "header" && badges.length > 0 && renderBadges()}
                {extra}
              </div>
            </div>
          </CardHeader>

          <CardContent
            ref={contentRef}
            className={cn(
              "p-0 pt-4 flex-1 overflow-hidden transition-all relative",
              contentClassName
            )}
            style={
              shouldShowExpandButton && !isExpanded
                ? { maxHeight: collapsedHeight }
                : undefined
            }
          >
            {/* Content Image */}
            {image?.position === "content" && (
              <div className="mb-4">
                <img
                  src={image.src}
                  alt={image.alt}
                  className={cn("w-full h-40 rounded object-cover", image.className)}
                />
              </div>
            )}

            {typeof description === "string" ? (
              <p className="leading-relaxed">{description}</p>
            ) : (
              description
            )}

            {/* Progress Bar */}
            {progress !== undefined && (
              <div className="mt-4">
                <Progress value={progress} className="h-2" aria-label={progressLabel || `${title} progress`} />
                <p className="text-sm mt-1" style={{ color: "hsl(var(--muted-foreground))" }}>
                  {progress}% complete
                </p>
              </div>
            )}

            {/* Fade gradient overlay when collapsed - uses surface-specific color */}
            {shouldShowExpandButton && !isExpanded && (
              <div 
                className="absolute bottom-0 left-0 right-0 h-16 pointer-events-none"
                style={{
                  background: `linear-gradient(to bottom, transparent, ${fadeGradientColor})`
                }}
              />
            )}
          </CardContent>

          {/* Expand/Collapse Button */}
          {shouldShowExpandButton && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 w-full"
              onClick={(e) => {
                e.stopPropagation()
                setIsExpanded(!isExpanded)
              }}
            >
              {isExpanded ? (
                <>
                  <ChevronUp className="h-4 w-4 mr-2" />
                  Show Less
                </>
              ) : (
                <>
                  <ChevronDown className="h-4 w-4 mr-2" />
                  Show More
                </>
              )}
            </Button>
          )}

          {/* Footer */}
          {(actions.length > 0 ||
            menuActions.length > 0 ||
            (badgePosition === "footer" && badges.length > 0) ||
            metadata.length > 0) && (
            <CardFooter className={cn("p-0 pt-4 flex-col gap-3", footerClassName)}>
              {/* Metadata */}
              {metadata.length > 0 && renderMetadata()}

              {/* Actions and Badges */}
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                {badgePosition === "footer" && badges.length > 0 && renderBadges()}
                {renderActions()}
              </div>
            </CardFooter>
          )}
        </>
      )}
    </Card>
  )

  return href ? (
    <a href={href} className="no-underline" onClick={(e) => e.preventDefault()}>
      {cardContent}
    </a>
  ) : (
    cardContent
  )
}

export default FeatureCard