import React from 'react';
import { cn, type OOBStyleProps, resolveStyleProps } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Check, X, Minus, Star } from 'lucide-react';

export type ComparisonColumn = {
  id: string;
  title: string;
  subtitle?: string;
  image?: { src: string; alt: string };   // optional product shot / logo at the column top
  badge?: {
    text: string;
    variant?: 'default' | 'secondary' | 'destructive' | 'outline';
  };
  price?: {
    amount: string;
    period?: string;
    description?: string;
  };
  isMostPopular?: boolean;
  isHighlighted?: boolean;
  actions?: React.ReactNode;
  headerContent?: React.ReactNode;
};

export type ComparisonRow = {
  id: string;
  label: string;
  category?: string;
  description?: string;
  info?: string;
  values: Array<{
    columnId: string;
    value: React.ReactNode | boolean | string;
    isBest?: boolean;
    tooltip?: string;
  }>;
};

export type OOBComparisonViewProps = {
  title?: string;
  subtitle?: string;
  columns: ComparisonColumn[];
  rows: ComparisonRow[];
  
  // Display options
  showCheckmarks?: boolean;
  highlightBestValues?: boolean;
  stickyHeaders?: boolean;
  
  // Layout
  maxColumns?: 2 | 3 | 4;
  mobileStack?: boolean;
  
  // Styling
  className?: string;
  featuredColumnStyle?: 'highlight' | 'premium';
  density?: 'compact' | 'default' | 'comfortable';
  surface?: 'flat' | 'card' | 'glass';
} & OOBStyleProps;

const OOBComparisonView: React.FC<OOBComparisonViewProps> = ({
  title,
  subtitle,
  columns,
  rows,
  showCheckmarks = true,
  highlightBestValues = true,
  stickyHeaders = true,
  maxColumns = 4,
  className,
  featuredColumnStyle = 'highlight',
  density = 'default',
  surface = 'flat',
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  // Group rows by category
  const groupedRows = React.useMemo(() => {
    const groups = new Map<string, ComparisonRow[]>();
    
    rows.forEach((row) => {
      const category = row.category || 'Features';
      if (!groups.has(category)) {
        groups.set(category, []);
      }
      groups.get(category)!.push(row);
    });
    
    return groups;
  }, [rows]);

  // Limit columns to maxColumns
  const limitedColumns = columns.slice(0, maxColumns);
  const featureRowPaddingClass = {
    compact: 'px-3 md:px-4 py-2 md:py-3',
    default: 'px-4 md:px-6 py-3 md:py-4',
    comfortable: 'px-5 md:px-8 py-4 md:py-5',
  }[density];
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  // Render cell value
  const renderCellValue = (value: React.ReactNode | boolean | string, isBest?: boolean) => {
    // Boolean values
    if (typeof value === 'boolean' && showCheckmarks) {
      return value ? (
        <Check className="h-5 w-5 text-primary" strokeWidth={2.5} />
      ) : (
        <X className="h-4 w-4 opacity-25" strokeWidth={2} />
      );
    }
    
    // Empty or null values
    if (value === null || value === undefined || value === '' || value === 'N/A' || value === '-') {
      return <Minus className="h-4 w-4 opacity-20" strokeWidth={2} />;
    }
    
    // Regular content
    return (
      <span className={cn(isBest && highlightBestValues && 'font-semibold text-primary')}>
        {value}
      </span>
    );
  };

  return (
    <div
      className={cn(
        'w-full',
        surface === 'card' &&
          'rounded-[var(--radius-lg)] border border-border bg-card p-4 shadow-[var(--shadow-2)] md:p-6',
        surface === 'glass' && 'surface-glass rounded-[var(--radius-lg)] p-4 md:p-6',
        className,
      )}
      style={oobStyle}
    >
      {/* Header */}
      {(title || subtitle) && (
        <div className="text-center mb-12">
          {title && <h1 className="text-4xl font-bold mb-3">{title}</h1>}
          {subtitle && <p className="text-lg opacity-70 max-w-3xl mx-auto">{subtitle}</p>}
        </div>
      )}

      {/* Unified Table View - Horizontal scroll on mobile */}
      <div className="overflow-x-auto rounded-xl border">
        <div className="inline-block min-w-full align-middle">
          <div className="overflow-hidden">
            {/* Column Headers */}
            <div
              className={cn(
                'grid border-b bg-muted/30',
                stickyHeaders && 'sticky top-0 z-10 backdrop-blur-sm bg-muted/50'
              )}
              style={{
                gridTemplateColumns: `minmax(200px, 280px) repeat(${limitedColumns.length}, minmax(200px, 1fr))`,
              }}
            >
              {/* Empty cell for row labels */}
              <div className="p-4 md:p-6 border-r bg-background"></div>

              {/* Column headers */}
              {limitedColumns.map((column, idx) => (
                <div
                  key={column.id}
                  className={cn(
                    'p-4 md:p-6 relative bg-background',
                    idx < limitedColumns.length - 1 && 'border-r',
                    column.isHighlighted &&
                      featuredColumnStyle === 'highlight' &&
                      'bg-primary/5 ring-2 ring-primary ring-inset',
                    column.isHighlighted &&
                      featuredColumnStyle === 'premium' &&
                      'section-gradient text-primary-foreground shadow-[var(--shadow-2)]'
                  )}
                >
                  {/* Most popular badge */}
                  {column.isMostPopular && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2 z-10">
                      <Badge className="shadow-lg text-xs px-3 py-1">
                        <Star className="h-3 w-3 mr-1 fill-current" />
                        Most Popular
                      </Badge>
                    </div>
                  )}

                  <div className="space-y-4 text-center">
                    {/* Column image */}
                    {column.image && (
                      <img
                        src={column.image.src}
                        alt={column.image.alt}
                        className="mx-auto h-16 w-16 rounded-lg object-cover"
                      />
                    )}
                    {/* Title */}
                    <div>
                      <h3 className="text-lg md:text-xl font-bold">{column.title}</h3>
                      {column.subtitle && (
                        <p className="text-xs md:text-sm opacity-60 mt-1.5">{column.subtitle}</p>
                      )}
                    </div>

                    {/* Badge */}
                    {column.badge && !column.isMostPopular && (
                      <div>
                        <Badge variant={column.badge.variant} className="text-xs">
                          {column.badge.text}
                        </Badge>
                      </div>
                    )}

                    {/* Price */}
                    {column.price && (
                      <div className="py-2">
                        <div className="flex items-baseline justify-center gap-1">
                          <span className="text-2xl md:text-4xl font-bold tracking-tight">
                            {column.price.amount}
                          </span>
                          {column.price.period && (
                            <span className="text-xs md:text-sm opacity-60 font-medium">
                              {column.price.period}
                            </span>
                          )}
                        </div>
                        {column.price.description && (
                          <p className="text-xs md:text-sm opacity-60 mt-1">
                            {column.price.description}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Custom header content */}
                    {column.headerContent}

                    {/* Actions */}
                    {column.actions && (
                      <div className="pt-2">{column.actions}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Rows grouped by category */}
            <div>
              {Array.from(groupedRows.entries()).map(([category, categoryRows]) => (
                <div key={category}>
                  {/* Category header */}
                  <div className="grid bg-muted/50 border-b" style={{
                    gridTemplateColumns: `minmax(200px, 280px) repeat(${limitedColumns.length}, minmax(200px, 1fr))`,
                  }}>
                    <div className="px-4 md:px-6 py-2 md:py-3 font-semibold text-xs uppercase tracking-wider opacity-70 col-span-full">
                      {category}
                    </div>
                  </div>

                  {/* Category rows */}
                  {categoryRows.map((row, rowIdx) => (
                    <div
                      key={row.id}
                      className={cn(
                        'grid hover:bg-muted/30 transition-colors border-b last:border-b-0',
                        rowIdx % 2 === 1 && 'bg-muted/10'
                      )}
                      style={{
                        gridTemplateColumns: `minmax(200px, 280px) repeat(${limitedColumns.length}, minmax(200px, 1fr))`,
                      }}
                    >
                      {/* Row label */}
                      <div className={cn(featureRowPaddingClass, 'border-r flex items-center')}>
                        <div>
                          <div className="font-medium text-xs md:text-sm">{row.label}</div>
                          {row.description && (
                            <div className="text-xs md:text-sm opacity-60 mt-1">
                              {row.description}
                            </div>
                          )}
                          {row.info && (
                            <div className="text-xs opacity-50 mt-1.5 italic">
                              {row.info}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Row values */}
                      {limitedColumns.map((column, idx) => {
                        const cellValue = row.values.find(
                          (v) => v.columnId === column.id
                        );
                        return (
                          <div
                            key={column.id}
                            className={cn(
                              'flex items-center justify-center text-xs md:text-sm',
                              featureRowPaddingClass,
                              idx < limitedColumns.length - 1 && 'border-r',
                              column.isHighlighted &&
                                featuredColumnStyle === 'highlight' &&
                                'bg-primary/5',
                              column.isHighlighted &&
                                featuredColumnStyle === 'premium' &&
                                'bg-primary/5 shadow-[var(--shadow-1)]'
                            )}
                          >
                            {cellValue
                              ? renderCellValue(cellValue.value, cellValue.isBest)
                              : renderCellValue(null)}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>


    </div>
  );
};

export default OOBComparisonView;
