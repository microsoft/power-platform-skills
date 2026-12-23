import React from "react";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, type CarouselApi } from "@/components/ui/carousel";
import { cn, type OOBStyle } from "@/lib/utils";

/**
 * OOB Carousel Component - Context-Aware Styling
 * 
 * This carousel inherits all styling from its parent section context.
 * 
 * Usage Examples:
 * 
 * // In section-neutral context (bg-background from planner)
 * <section className="section-neutral w-full py-16">
 *   <OOBCarousel
 *     cards={cards.map(item => 
 *       <Card className="card-on-neutral">{content}</Card>
 *     )}
 *     title="My Carousel"
 *   />
 * </section>
 * 
 * // In section-branded context (bg-secondary from planner)
 * <section className="section-branded w-full py-16">
 *   <OOBCarousel
 *     cards={cards.map(item => 
 *       <Card className="card-on-branded">{content}</Card>
 *     )}
 *     title="Featured Items"
 *   />
 * </section>
 * 
 * IMPORTANT:
 * - Carousel headers inherit text colors from parent section
 * - Cards must use appropriate context classes (card-on-neutral, card-on-branded)
 * - Buttons within cards must use context classes (btn-on-neutral-*, btn-on-branded-*)
 * - NO manual text color classes needed - everything inherits automatically
 */

// Responsive breakpoint configuration
export interface CarouselBreakpoints {
  mobile?: number;    // items per view on mobile
  tablet?: number;    // items per view on tablet
  desktop?: number;   // items per view on desktop
  large?: number;     // items per view on large screens
}

// Predefined layout presets
export const CarouselPresets: Record<string, CarouselBreakpoints> = {
  single: { mobile: 1, tablet: 1, desktop: 1, large: 1 },
  duo: { mobile: 1, tablet: 2, desktop: 2, large: 2 },
  triple: { mobile: 1, tablet: 2, desktop: 3, large: 3 },
  quad: { mobile: 1, tablet: 2, desktop: 3, large: 4 },
  gallery: { mobile: 2, tablet: 3, desktop: 4, large: 5 },
  features: { mobile: 1, tablet: 2, desktop: 4, large: 4 },
};

export interface OOBCarouselProps {
  // Core content - accepts pre-built card components
  cards: React.ReactNode[];
  
  // Layout configuration
  preset?: keyof typeof CarouselPresets;
  customLayout?: CarouselBreakpoints;
  
  // Header section
  title?: string;
  description?: string;
  headerActions?: React.ReactNode;
  showHeader?: boolean;
  
  // Navigation
  showNavigation?: boolean;
  navigationPosition?: "center" | "bottom" | "custom";
  
  // Spacing and styling
  gap?: "none" | "sm" | "md" | "lg";
  className?: string;
  style?: OOBStyle;
  containerClassName?: string;
  headerClassName?: string;
  navigationClassName?: string;
  
  // Carousel behavior
  orientation?: "horizontal" | "vertical";
  loop?: boolean;
  autoplay?: boolean;
  autoplayDelay?: number;
  
  // Callbacks
  onSlideChange?: (api: CarouselApi) => void;
  onCardClick?: (cardIndex: number) => void;
  getCardAriaLabel?: (card: React.ReactNode, cardIndex: number) => string;
  
  // Custom navigation slot
  customNavigation?: React.ReactNode;
  edgeFade?: boolean;
}

// Helper function to convert breakpoints to CSS classes
function getResponsiveClasses(breakpoints: CarouselBreakpoints): string {
  const classes: string[] = [];
  
  // Helper to generate basis class for a given count
  const getBasisClass = (count: number, prefix = ""): string => {
    // Clamp count between 1 and 12 for valid Tailwind classes
    const clampedCount = Math.max(1, Math.min(12, Math.floor(count)));
    
    if (clampedCount === 1) return `${prefix}basis-full`;
    if (clampedCount <= 12) return `${prefix}basis-1/${clampedCount}`;
    
    // Fallback for very large numbers
    return `${prefix}basis-1/12`;
  };
  
  // Mobile first approach with proper width calculation
  if (breakpoints.mobile) {
    classes.push(getBasisClass(breakpoints.mobile));
  }
  
  // Tablet
  if (breakpoints.tablet) {
    classes.push(getBasisClass(breakpoints.tablet, "md:"));
  }
  
  // Desktop
  if (breakpoints.desktop) {
    classes.push(getBasisClass(breakpoints.desktop, "lg:"));
  }
  
  // Large screens
  if (breakpoints.large) {
    classes.push(getBasisClass(breakpoints.large, "xl:"));
  }
  
  return classes.join(" ");
}

// Gap size mappings
const gapClasses = {
  none: "px-0",
  sm: "px-1", 
  md: "px-2",
  lg: "px-3"
};

function getCardText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(getCardText).filter(Boolean).join(" ");
  }
  if (React.isValidElement<{ children?: React.ReactNode; "aria-label"?: string; title?: string }>(node)) {
    return node.props["aria-label"] || node.props.title || getCardText(node.props.children);
  }
  return "";
}

export default function OOBCarousel({
  cards,
  preset = "triple",
  customLayout,
  title,
  description,
  headerActions,
  showHeader = true,
  showNavigation = true,
  navigationPosition = "center",
  gap = "md",
  className,
  style,
  containerClassName,
  headerClassName,
  navigationClassName,
  orientation = "horizontal",
  loop = false,
  autoplay = false,
  autoplayDelay = 3000,
  onSlideChange,
  onCardClick,
  getCardAriaLabel,
  customNavigation,
  edgeFade = false,
}: OOBCarouselProps) {
  
  // ALL HOOKS MUST BE CALLED BEFORE ANY CONDITIONAL LOGIC OR EARLY RETURNS
  
  // Filter out null/undefined cards and validate
  const validCards = React.useMemo(() => {
    return cards.filter((card): card is NonNullable<typeof card> => 
      card != null && React.isValidElement(card)
    );
  }, [cards]);
  
  // Keyboard navigation state
  const [focusedCardIndex, setFocusedCardIndex] = React.useState<number>(-1);
  const [carouselApi, setCarouselApi] = React.useState<CarouselApi>();
  const carouselRef = React.useRef<HTMLDivElement>(null);
  const cardRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const keyboardNavigationPending = React.useRef(false);
  const pendingFocusIndex = React.useRef<number | null>(null);
  
  // Memoized card click handler (must be defined before handleKeyDown which uses it)
  const handleCardClick = React.useCallback((index: number) => {
    if (onCardClick) {
      onCardClick(index);
    }
  }, [onCardClick]);

  const focusSelectedCard = React.useCallback(() => {
    if (!carouselApi || !keyboardNavigationPending.current) return;
    const selectedIndex = pendingFocusIndex.current;
    if (selectedIndex === null) return;
    keyboardNavigationPending.current = false;
    pendingFocusIndex.current = null;
    setFocusedCardIndex(selectedIndex);
    cardRefs.current[selectedIndex]?.focus({ preventScroll: true });
  }, [carouselApi]);

  React.useEffect(() => {
    if (!carouselApi) return;
    carouselApi.on("select", focusSelectedCard);
    return () => {
      carouselApi.off("select", focusSelectedCard);
    };
  }, [carouselApi, focusSelectedCard]);
  
  // Enhanced keyboard navigation handler
  const handleKeyDown = React.useCallback((event: React.KeyboardEvent) => {
    const { key } = event;
    const target = event.target as HTMLElement;
    const cardElement = target.closest<HTMLElement>('[data-carousel-card]');

    if (!cardElement || target !== cardElement) {
      return;
    }

    const currentIndex = Number(cardElement.dataset.carouselCard);
    const focusCard = (nextIndex: number, scrollCarousel = orientation === "vertical") => {
      const normalizedIndex = loop
        ? (nextIndex + validCards.length) % validCards.length
        : Math.max(0, Math.min(validCards.length - 1, nextIndex));
      keyboardNavigationPending.current = true;
      pendingFocusIndex.current = normalizedIndex;
      if (scrollCarousel) {
        carouselApi?.scrollTo(normalizedIndex);
      }
      window.requestAnimationFrame(focusSelectedCard);
    };
    
    // Handle carousel navigation (Arrow keys)
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      const isPrevious =
        (orientation === "horizontal" && key === "ArrowLeft") ||
        (orientation === "vertical" && key === "ArrowUp");
      const isNext =
        (orientation === "horizontal" && key === "ArrowRight") ||
        (orientation === "vertical" && key === "ArrowDown");
      if (isPrevious || isNext) {
        event.preventDefault();
        focusCard(currentIndex + (isPrevious ? -1 : 1));
      }
      if (orientation === "vertical" && (key === "ArrowLeft" || key === "ArrowRight")) {
        focusCard(currentIndex + (key === "ArrowLeft" ? -1 : 1), false);
      }
    }
    
    // Handle card selection
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (currentIndex >= 0 && currentIndex < validCards.length) {
        handleCardClick(currentIndex);
      }
    }
    
    // Handle Tab navigation through cards
    if (key === 'Tab') {
      // Let natural tab navigation work, but track focus
      const cardElements = carouselRef.current?.querySelectorAll('[data-carousel-card]');
      if (cardElements) {
        const currentFocused = document.activeElement;
        const focusedCardElement = Array.from(cardElements).find(el => 
          el.contains(currentFocused) || el === currentFocused
        );
        
        if (focusedCardElement) {
          const index = Array.from(cardElements).indexOf(focusedCardElement as Element);
          setFocusedCardIndex(index);
        }
      }
    }
    
    // Handle Home/End keys
    if (key === 'Home') {
      event.preventDefault();
      focusCard(0, true);
    }
    
    if (key === 'End') {
      event.preventDefault();
      const lastIndex = validCards.length - 1;
      focusCard(lastIndex, true);
    }
  }, [orientation, validCards.length, handleCardClick, carouselApi, loop, focusSelectedCard]);
  
  // Carousel options with proper configuration
  const carouselOptions = React.useMemo(() => ({
    loop,
    ...(autoplay && {
      // Note: You would need to install and import embla-carousel-autoplay
      // plugins: [Autoplay({ delay: autoplayDelay, stopOnInteraction: true, stopOnMouseEnter: true })]
    })
  }), [loop, autoplay, autoplayDelay]);
  
  // CONDITIONAL LOGIC AND EARLY RETURNS AFTER ALL HOOKS
  
  // Early return for empty data
  if (validCards.length === 0) {
    return (
      <div className={cn("w-full", containerClassName)} style={style}>
        {showHeader && (title || description || headerActions) && (
          <div className={cn("mb-6 md:mb-8", headerClassName)}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex-1">
                {title && (
                  <h2 className="text-2xl md:text-3xl lg:text-4xl font-bold mb-2">
                    {title}
                  </h2>
                )}
                {description && (
                  <p className="text-muted-foreground max-w-3xl">
                    {description}
                  </p>
                )}
              </div>
              {headerActions && (
                <div className="flex-shrink-0">
                  {headerActions}
                </div>
              )}
            </div>
          </div>
        )}
        <div className="text-center py-12 text-muted-foreground">
          <p>No items to display</p>
        </div>
      </div>
    );
  }
  
  // Determine layout configuration
  const layoutConfig = customLayout || CarouselPresets[preset] || CarouselPresets.triple;
  const responsiveClasses = getResponsiveClasses(layoutConfig);
  
  // Check if navigation should be shown (hide for single item unless loop is enabled)
  const shouldShowNavigation = showNavigation && (validCards.length > 1 || loop);

  return (
    <div className={cn("w-full", containerClassName)} style={style}>
      {/* Header Section */}
      {showHeader && (title || description || headerActions) && (
        <div className={cn("mb-6 md:mb-8", headerClassName)}>
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1">
              {title && (
                <h2 className="heading-lg md:heading-xl font-bold mb-2">
                  {title}
                </h2>
              )}
              {description && (
                <p className="max-w-3xl opacity-80">
                  {description}
                </p>
              )}
            </div>
            {headerActions && (
              <div className="flex-shrink-0">
                {headerActions}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Carousel */}
      <Carousel 
        ref={carouselRef}
        className={cn("relative", className)}
        orientation={orientation}
        opts={carouselOptions}
        setApi={(api) => {
          setCarouselApi(api);
          onSlideChange?.(api);
        }}
        onKeyDown={handleKeyDown}
      >
        <CarouselContent>
          {validCards.map((card, index) => (
            <CarouselItem 
              key={index}
              className={cn(
                responsiveClasses,
                gapClasses[gap],
                "min-w-0 shrink-0" // Prevent card from shrinking and ensure proper width
              )}
            >
              <div 
                ref={(element) => {
                  cardRefs.current[index] = element;
                }}
                className={cn(
                  "h-full w-full cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  focusedCardIndex === index && "ring-2 ring-ring ring-offset-2"
                )}
                onClick={() => handleCardClick(index)}
                tabIndex={focusedCardIndex < 0 ? (index === 0 ? 0 : -1) : (focusedCardIndex === index ? 0 : -1)}
                role="button"
                aria-label={`${getCardAriaLabel?.(card, index) || getCardText(card).trim().slice(0, 120) || `Carousel item ${index + 1}`} (${index + 1} of ${validCards.length})`}
                data-carousel-card={index}
                onFocus={() => setFocusedCardIndex(index)}
                onBlur={() => {
                  // Small delay to prevent flickering when moving between elements
                  setTimeout(() => {
                    const activeElement = document.activeElement;
                    const isStillInCarousel = carouselRef.current?.contains(activeElement);
                    if (!isStillInCarousel) {
                      setFocusedCardIndex(-1);
                    }
                  }, 100);
                }}
              >
                {card}
              </div>
            </CarouselItem>
          ))}
        </CarouselContent>

        {edgeFade && orientation === "horizontal" ? (
          <>
            <div
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-background to-transparent md:w-16"
              aria-hidden
            />
            <div
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-background to-transparent md:w-16"
              aria-hidden
            />
          </>
        ) : null}

        {/* Navigation */}
        {shouldShowNavigation && !customNavigation && (
          <>
            {navigationPosition === "center" && (
              <>
                <CarouselPrevious 
                  className={cn("max-sm:left-2", navigationClassName)}
                  aria-label="Previous slide"
                />
                <CarouselNext 
                  className={cn("max-sm:right-2", navigationClassName)}
                  aria-label="Next slide"
                />
              </>
            )}

            {navigationPosition === "bottom" && (
              <div className={cn("flex justify-center gap-2 mt-6", navigationClassName)}>
                <CarouselPrevious 
                  className="static translate-y-0 translate-x-0"
                  aria-label="Previous slide"
                />
                <CarouselNext 
                  className="static translate-y-0 translate-x-0"
                  aria-label="Next slide"
                />
              </div>
            )}
          </>
        )}

        {/* Custom Navigation Slot */}
        {customNavigation && customNavigation}
      </Carousel>
    </div>
  );
}

// Export utility functions for easier usage
export { getResponsiveClasses };

// Additional preset configurations that can be used
export const CommonCarouselConfigs = {
  // Product showcase - 1 on mobile, 2 on tablet, 3 on desktop, navigation at bottom
  productShowcase: {
    preset: "triple" as const,
    gap: "sm" as const,
    navigationPosition: "bottom" as const,
    showHeader: true,
  },
  
  // Hero banners - single item, centered navigation, autoplay
  heroBanner: {
    preset: "single" as const,
    gap: "none" as const,
    navigationPosition: "center" as const,
    autoplay: true,
    loop: true,
    showHeader: false,
  },
  
  // Testimonials - single item, bottom navigation
  testimonials: {
    preset: "single" as const,
    gap: "md" as const,
    navigationPosition: "bottom" as const,
    showHeader: true,
  },
  
  // Feature cards - 1 on mobile, 2 on tablet, 4 on desktop
  features: {
    preset: "features" as const,
    gap: "sm" as const,
    navigationPosition: "center" as const,
    showHeader: true,
  },
  
  // Gallery view - many items, optimized for mobile
  gallery: {
    preset: "gallery" as const,
    gap: "sm" as const,
    navigationPosition: "center" as const,
    showHeader: false,
  }
};