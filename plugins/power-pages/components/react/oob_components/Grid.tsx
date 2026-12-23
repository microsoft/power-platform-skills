import React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn, type OOBStyleProps, resolveStyleProps } from '@/lib/utils';

export type GridPreset = 'auto' | '2-col' | '3-col' | '4-col' | 'masonry' | 'feature-grid' | 'card-grid' | 'bento';
export type GridGap = 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type GridAlign = 'start' | 'center' | 'end' | 'stretch';
export type SectionType = 'neutral' | 'branded' | 'hero' | 'cta' | 'accent' | 'muted';
export type GridPadding = 'none' | 'sm' | 'md' | 'lg';

export type OOBGridProps = {
  items: React.ReactNode[];
  itemKeys?: string[];
  preset?: GridPreset;
  customColumns?: {
    default?: number;
    sm?: number;
    md?: number;
    lg?: number;
    xl?: number;
  };
  gap?: GridGap;
  minItemWidth?: string;
  maxItemWidth?: string;
  alignItems?: GridAlign;
  justifyItems?: GridAlign;
  autoRows?: string;
  title?: string;
  description?: string;
  showHeader?: boolean;
  headerActions?: React.ReactNode;
  emptyMessage?: string;
  emptyIcon?: React.ComponentType<{ className?: string }>;
  isLoading?: boolean;
  loadingCount?: number;
  loadingComponent?: React.ReactNode;
  className?: string;
  gridClassName?: string;
  itemClassName?: string;
  sectionType?: SectionType;
  containerized?: boolean;
  padding?: GridPadding;
  animateItems?: boolean;
  staggerDelay?: number;
} & Omit<OOBStyleProps, 'padding'>;

// Preset column configurations
const presetColumns: Record<GridPreset, { default: number; sm?: number; md?: number; lg?: number; xl?: number }> = {
  auto: { default: 1, sm: 2, md: 3, lg: 4 },
  '2-col': { default: 1, md: 2 },
  '3-col': { default: 1, md: 2, lg: 3 },
  '4-col': { default: 2, md: 3, lg: 4 },
  masonry: { default: 1, sm: 2, md: 3, lg: 4 },
  'feature-grid': { default: 1, lg: 3 },
  'card-grid': { default: 1, sm: 2, lg: 3, xl: 4 },
  bento: { default: 1, md: 4 },
};

// Gap spacing mapping
const gapClasses: Record<GridGap, string> = {
  none: 'gap-0',
  xs: 'gap-2',
  sm: 'gap-4',
  md: 'gap-6',
  lg: 'gap-8',
  xl: 'gap-12',
};

// Padding mapping
const paddingClasses: Record<GridPadding, string> = {
  none: '',
  sm: 'py-8',
  md: 'py-12',
  lg: 'py-16',
};

// Alignment mapping
const alignClasses: Record<GridAlign, string> = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
};

const justifyClasses: Record<GridAlign, string> = {
  start: 'justify-items-start',
  center: 'justify-items-center',
  end: 'justify-items-end',
  stretch: 'justify-items-stretch',
};

// Section type styling (matches existing OOB components)
const sectionTypeClasses: Record<SectionType, string> = {
  neutral: 'bg-background',
  branded: 'bg-primary/5',
  hero: 'bg-gradient-to-br from-primary/10 to-secondary/10',
  cta: 'bg-accent/10',
  accent: 'bg-accent/5',
  muted: 'bg-muted',
};

const OOBGrid: React.FC<OOBGridProps> = ({
  items,
  itemKeys,
  preset = 'auto',
  customColumns,
  gap = 'md',
  minItemWidth,
  maxItemWidth,
  alignItems = 'stretch',
  justifyItems = 'stretch',
  autoRows,
  title,
  description,
  showHeader = true,
  headerActions,
  emptyMessage = 'No items to display',
  emptyIcon: EmptyIcon,
  isLoading = false,
  loadingCount = 8,
  loadingComponent,
  className,
  gridClassName,
  itemClassName,
  sectionType = 'neutral',
  containerized = false,
  padding = 'none',
  animateItems = false,
  staggerDelay = 50,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  style,
}) => {
  const oobStyle = resolveStyleProps({
    borderStyle,
    borderWidth,
    borderColor,
    borderRadius,
    style,
  });

  // Determine column configuration
  const columns = customColumns || presetColumns[preset];

  // Generate responsive grid column classes
  const getGridColumnClasses = () => {
    const classes: string[] = [];
    
    if (columns.default) classes.push(`grid-cols-${columns.default}`);
    if (columns.sm) classes.push(`sm:grid-cols-${columns.sm}`);
    if (columns.md) classes.push(`md:grid-cols-${columns.md}`);
    if (columns.lg) classes.push(`lg:grid-cols-${columns.lg}`);
    if (columns.xl) classes.push(`xl:grid-cols-${columns.xl}`);
    
    return classes.join(' ');
  };

  // Masonry specific styles
  const isMasonry = preset === 'masonry';
  const masonryClasses = isMasonry ? 'auto-rows-auto' : '';
  const isBento = preset === 'bento' && !minItemWidth;
  const bentoClasses = isBento ? 'md:auto-rows-[minmax(12rem,auto)]' : '';
  const getBentoItemClasses = (index: number) => {
    if (!isBento) return '';
    const pattern = [
      'md:col-span-2 md:row-span-2',
      '',
      '',
      'md:col-span-2',
      '',
      'md:row-span-2',
      'md:col-span-2',
      '',
    ];
    return pattern[index % pattern.length];
  };

  // Custom grid template styles
  const gridStyle: React.CSSProperties = {
    ...(minItemWidth && { gridTemplateColumns: `repeat(auto-fill, minmax(${minItemWidth}, 1fr))` }),
    ...(maxItemWidth && { gridAutoColumns: maxItemWidth }),
    ...(autoRows && { gridAutoRows: autoRows }),
  };

  // Render loading skeletons
  const renderLoadingState = () => {
    if (loadingComponent) {
      return <>{loadingComponent}</>;
    }
    
    return (
      <>
        {Array.from({ length: loadingCount }).map((_, index) => (
          <Card key={`skeleton-${index}`} className={cn('overflow-hidden h-full', itemClassName)}>
            <CardContent className="p-6 space-y-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </CardContent>
          </Card>
        ))}
      </>
    );
  };

  // Render empty state
  const renderEmptyState = () => (
    <div className="col-span-full flex flex-col items-center justify-center py-16 px-4 text-center opacity-60">
      {EmptyIcon && <EmptyIcon className="h-16 w-16 mb-4" />}
      <p className="text-lg font-medium">{emptyMessage}</p>
    </div>
  );

  return (
    <div
      className={cn(
        'w-full',
        containerized && 'container mx-auto px-4',
        paddingClasses[padding],
        sectionTypeClasses[sectionType],
        className
      )}
      style={oobStyle}
    >
      {/* Header Section */}
      {showHeader && (title || description || headerActions) && (
        <div className="mb-8 space-y-2">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              {title && (
                <h2 className="text-3xl font-bold tracking-tight">{title}</h2>
              )}
              {description && (
                <p className="opacity-80">{description}</p>
              )}
            </div>
            {headerActions && (
              <div className="flex items-center gap-2">{headerActions}</div>
            )}
          </div>
        </div>
      )}

      {/* Grid Section */}
      <div
        className={cn(
          'grid',
          !minItemWidth && getGridColumnClasses(),
          gapClasses[gap],
          alignClasses[alignItems],
          justifyClasses[justifyItems],
          masonryClasses,
          bentoClasses,
          gridClassName
        )}
        style={minItemWidth || maxItemWidth || autoRows ? gridStyle : undefined}
      >
        {isLoading
          ? renderLoadingState()
          : items.length === 0
          ? renderEmptyState()
          : items.map((item, index) => (
              <div 
                key={itemKeys?.[index] || index}
                className={cn(
                  'h-full',
                  getBentoItemClasses(index),
                  animateItems && 'animate-in fade-in',
                  itemClassName
                )}
                style={animateItems ? {
                  animationDelay: `${index * staggerDelay}ms`,
                  animationDuration: '500ms',
                  animationFillMode: 'both'
                } : undefined}
              >
                {item}
              </div>
            ))}
      </div>
    </div>
  );
};

export default OOBGrid;
