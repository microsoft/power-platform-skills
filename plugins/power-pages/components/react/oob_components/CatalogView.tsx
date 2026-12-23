import React, { useId, useState, useMemo } from 'react';
import { cn, type OOBStyleProps, resolveStyleProps } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Search, SlidersHorizontal, X, GitCompare, Grid3x3, List } from 'lucide-react';
import OOBComparisonView, { ComparisonColumn, ComparisonRow } from './ComparisonView';
import FeatureCard from './FeatureCard';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type CatalogItem = {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  image?: string;
  price?: {
    amount: string;
    period?: string;
    description?: string;
  };
  badge?: {
    text: string;
    variant?: 'default' | 'secondary' | 'destructive' | 'outline';
  };
  category: string;
  attributes?: Record<string, any>;
  metadata?: Array<{ label: string; value: string | React.ReactNode }>;
  actions?: React.ReactNode;
};

export type CatalogFilter = {
  id: string;
  label: string;
  type: 'select' | 'multiselect' | 'range';
  options?: Array<{ label: string; value: string }>;
  min?: number;
  max?: number;
};

export type OOBCatalogViewProps = {
  title?: string;
  subtitle?: string;
  items: CatalogItem[];
  filters?: CatalogFilter[];
  
  // Comparison configuration (optional)
  enableComparison?: boolean;
  minCompareItems?: number;
  maxCompareItems?: number;
  comparisonConfig?: {
    rows: Array<{
      id: string;
      label: string;
      category?: string;
      description?: string;
      attributeKey: string; // Maps to item.attributes[key]
    }>;
  };
  
  // Display options
  enableSearch?: boolean;
  searchPlaceholder?: string;
  defaultView?: 'grid' | 'list';
  gridColumns?: 2 | 3 | 4;
  cardVariant?: 'default' | 'elevated' | 'bordered' | 'flat' | 'glass' | 'gradient';
  showFilters?: boolean;
  
  // Styling
  className?: string;
  
  // Callbacks
  onItemClick?: (item: CatalogItem) => void;
  onCompare?: (items: CatalogItem[]) => void;
} & OOBStyleProps;

const OOBCatalogView: React.FC<OOBCatalogViewProps> = ({
  title,
  subtitle,
  items,
  filters = [],
  enableComparison = false,
  minCompareItems = 2,
  maxCompareItems = 4,
  comparisonConfig,
  enableSearch = true,
  searchPlaceholder = 'Search...',
  defaultView = 'grid',
  gridColumns = 3,
  cardVariant = 'default',
  showFilters = true,
  className,
  onItemClick,
  onCompare,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const instanceId = useId();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(defaultView);
  const [showComparison, setShowComparison] = useState(false);
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [filterValues, setFilterValues] = useState<Record<string, any>>({});

  // Filter and search items
  const filteredItems = useMemo(() => {
    let filtered = items;

    // Apply search
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.subtitle?.toLowerCase().includes(query) ||
          item.description?.toLowerCase().includes(query) ||
          item.category.toLowerCase().includes(query)
      );
    }

    // Apply filters
    Object.entries(filterValues).forEach(([filterId, value]) => {
      if (!value || value === 'all') return;

      const filter = filters.find((f) => f.id === filterId);
      if (!filter) return;

      if (filter.type === 'select') {
        filtered = filtered.filter((item) => {
          if (filterId === 'category') return item.category === value;
          return item.attributes?.[filterId] === value;
        });
      }
    });

    return filtered;
  }, [items, searchQuery, filterValues, filters]);

  // Toggle item selection
  const toggleItemSelection = (itemId: string) => {
    const newSelection = new Set(selectedItems);
    if (newSelection.has(itemId)) {
      newSelection.delete(itemId);
    } else {
      if (newSelection.size < maxCompareItems) {
        newSelection.add(itemId);
      }
    }
    setSelectedItems(newSelection);
  };

  // Clear all selections
  const clearSelections = () => {
    setSelectedItems(new Set());
  };

  // Handle compare button click
  const handleCompare = () => {
    const itemsToCompare = items.filter((item) => selectedItems.has(item.id));
    console.log('Compare clicked:', itemsToCompare.length, 'items');
    console.log('Comparison config:', comparisonConfig);
    setShowComparison(true);
    onCompare?.(itemsToCompare);
  };

  // Generate comparison data
  const comparisonData = useMemo(() => {
    if (!showComparison || !comparisonConfig) {
      console.log('Comparison data skipped:', { showComparison, hasConfig: !!comparisonConfig });
      return null;
    }

    const itemsToCompare = items.filter((item) => selectedItems.has(item.id));
    console.log('Generating comparison data for', itemsToCompare.length, 'items');

    const columns: ComparisonColumn[] = itemsToCompare.map((item) => ({
      id: item.id,
      title: item.title,
      subtitle: item.subtitle,
      badge: item.badge,
      price: item.price,
      actions: item.actions,
      headerContent: item.image ? (
        <img
          src={item.image}
          alt={item.title}
          className="w-full h-32 object-cover rounded"
        />
      ) : undefined,
    }));

    const rows: ComparisonRow[] = comparisonConfig.rows.map((rowConfig) => ({
      id: rowConfig.id,
      label: rowConfig.label,
      category: rowConfig.category,
      description: rowConfig.description,
      values: itemsToCompare.map((item) => ({
        columnId: item.id,
        value: item.attributes?.[rowConfig.attributeKey] ?? '-',
      })),
    }));

    console.log('Comparison data generated:', { columns: columns.length, rows: rows.length });
    return { columns, rows };
  }, [showComparison, selectedItems, items, comparisonConfig]);

  const selectedCount = selectedItems.size;
  const canCompare = selectedCount >= minCompareItems && selectedCount <= maxCompareItems;
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  return (
    <div className={cn('w-full', className)} style={oobStyle}>
      {/* Header */}
      {(title || subtitle) && (
        <div className="mb-8">
          {title && <h1 className="text-4xl font-bold mb-3">{title}</h1>}
          {subtitle && <p className="text-lg opacity-70 max-w-3xl">{subtitle}</p>}
        </div>
      )}

      {/* Toolbar */}
      <div className="mb-6 space-y-4">
        <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
          {/* Search */}
          {enableSearch && (
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 opacity-50" />
              <Input
                type="text"
                placeholder={searchPlaceholder}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>
          )}

          {/* View toggles and filters */}
          <div className="flex items-center gap-2">
            {/* View mode toggle */}
            <div
              className="flex items-center border rounded-md"
              role="group"
              aria-label="Catalog view"
            >
              <Button
                variant={viewMode === 'grid' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setViewMode('grid')}
                className="rounded-r-none"
                aria-label="Show grid view"
                aria-pressed={viewMode === 'grid'}
              >
                <Grid3x3 className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant={viewMode === 'list' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setViewMode('list')}
                className="rounded-l-none"
                aria-label="Show list view"
                aria-pressed={viewMode === 'list'}
              >
                <List className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            {/* Filter toggle */}
            {showFilters && filters.length > 0 && (
              <Button
                variant={showFilterPanel ? 'default' : 'outline'}
                size="sm"
                onClick={() => setShowFilterPanel(!showFilterPanel)}
              >
                <SlidersHorizontal className="h-4 w-4 mr-2" />
                Filters
              </Button>
            )}
          </div>
        </div>

        {/* Filter Panel */}
        {showFilterPanel && filters.length > 0 && (
          <div className="p-4 border rounded-lg bg-muted/20 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {filters.map((filter) => {
                const labelId = `${instanceId}-${filter.id}-label`;
                const triggerId = `${instanceId}-${filter.id}-trigger`;
                return (
                <div key={filter.id}>
                  <label id={labelId} htmlFor={triggerId} className="text-sm font-medium mb-2 block">{filter.label}</label>
                  {filter.type === 'select' && (
                    <Select
                      value={filterValues[filter.id] || 'all'}
                      onValueChange={(value) =>
                        setFilterValues({ ...filterValues, [filter.id]: value })
                      }
                    >
                      <SelectTrigger id={triggerId} aria-labelledby={`${labelId} ${triggerId}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        {filter.options?.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              )})}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFilterValues({})}
            >
              Clear Filters
            </Button>
          </div>
        )}

        {/* Results count */}
        <div className="flex items-center justify-between">
          <p className="text-sm opacity-70" role="status" aria-live="polite" aria-atomic="true">
            Showing {filteredItems.length} of {items.length} items
          </p>
          
          {/* Selection info and compare button */}
          {enableComparison && selectedCount > 0 && (
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <Badge variant="secondary">
                  {selectedCount} selected
                </Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearSelections}
                  aria-label="Clear selected items"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </Button>
              </div>
              
              <Button
                onClick={handleCompare}
                disabled={!canCompare}
                size="sm"
              >
                <GitCompare className="h-4 w-4 mr-2" />
                Compare ({selectedCount})
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Grid/List View */}
      <div
        className={cn(
          viewMode === 'grid' &&
            'grid gap-6',
          viewMode === 'grid' && gridColumns === 2 && 'grid-cols-1 md:grid-cols-2',
          viewMode === 'grid' && gridColumns === 3 && 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3',
          viewMode === 'grid' && gridColumns === 4 && 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
          viewMode === 'list' && 'space-y-4'
        )}
      >
        {filteredItems.map((item) => {
          const isSelected = selectedItems.has(item.id);
          
          // Build description content with subtitle at top
          const descriptionContent = (
            <div className="space-y-3">
              {/* Subtitle */}
              {item.subtitle && (
                <p className="text-sm font-medium opacity-70">
                  {item.subtitle}
                </p>
              )}

              {/* Category */}
              <p className="text-xs uppercase tracking-wide opacity-50">
                {item.category}
              </p>

              {/* Description */}
              {item.description && (
                <p className="text-sm opacity-70">
                  {item.description}
                </p>
              )}

              {/* Metadata */}
              {item.metadata && item.metadata.length > 0 && (
                <div className="flex flex-wrap gap-3 text-sm">
                  {item.metadata.map((meta, idx) => (
                    <div key={idx} className="flex items-center gap-1">
                      <span className="opacity-60">{meta.label}:</span>
                      <span className="font-medium">{meta.value}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Price */}
              {item.price && (
                <div className="pt-2 border-t">
                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-bold">
                      {item.price.amount}
                    </span>
                    {item.price.period && (
                      <span className="text-sm opacity-60">
                        {item.price.period}
                      </span>
                    )}
                  </div>
                  {item.price.description && (
                    <p className="text-xs opacity-60 mt-1">
                      {item.price.description}
                    </p>
                  )}
                </div>
              )}

              {/* Actions */}
              {item.actions && (
                <div className="pt-3">
                  {item.actions}
                </div>
              )}
            </div>
          );
          
          return (
            <div
              key={item.id}
              className={cn(
                'relative',
                isSelected && 'ring-2 ring-primary rounded-lg'
              )}
            >
              {/* Selection checkbox */}
              {enableComparison && (
                <div className="absolute top-3 left-3 z-10">
                  <Checkbox
                    aria-label={`Select ${item.title} for comparison`}
                    checked={isSelected}
                    onCheckedChange={() => toggleItemSelection(item.id)}
                    disabled={!isSelected && selectedCount >= maxCompareItems}
                    className="bg-background shadow-md"
                  />
                </div>
              )}

              <FeatureCard
                title={item.title}
                description={descriptionContent}
                variant={cardVariant}
                image={item.image ? {
                  src: item.image,
                  alt: item.title,
                  position: 'top'
                } : undefined}
                badges={item.badge ? [{
                  label: item.badge.text,
                  variant: item.badge.variant
                }] : []}
                badgePosition="header"
                onClick={() => onItemClick?.(item)}
                className="h-full"
              />
            </div>
          );
        })}
      </div>

      {/* Empty state */}
      {filteredItems.length === 0 && (
        <div className="text-center py-12">
          <p className="text-lg opacity-70">No items found</p>
          <Button
            variant="ghost"
            className="mt-4"
            onClick={() => {
              setSearchQuery('');
              setFilterValues({});
            }}
          >
            Clear all filters
          </Button>
        </div>
      )}

      {/* Comparison Dialog */}
      <Dialog open={showComparison} onOpenChange={setShowComparison}>
        <DialogContent className="max-w-7xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Compare Selected Items</DialogTitle>
          </DialogHeader>
          {comparisonData && (
            <OOBComparisonView
              columns={comparisonData.columns}
              rows={comparisonData.rows}
              stickyHeaders={false}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default OOBCatalogView;
