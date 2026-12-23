import React, { useId, useRef, useState } from 'react';
import { cn, type OOBStyle } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ChevronLeft, Search } from 'lucide-react';

export type ListItem = {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  badge?: {
    label: string;
    variant?: 'default' | 'secondary' | 'destructive' | 'outline';
  };
  metadata?: React.ReactNode;
  icon?: React.ReactNode;
  timestamp?: string;
};

export type OOBListDetailSplitProps = {
  // List configuration
  items: ListItem[];
  selectedItemId?: string;
  onItemSelect?: (itemId: string) => void;
  
  // Detail renderer
  renderDetail: (item: ListItem) => React.ReactNode;
  
  // List customization
  listTitle?: string;
  listActions?: React.ReactNode;
  searchPlaceholder?: string;
  searchEnabled?: boolean;
  onSearch?: (query: string) => void;
  
  // Layout options
  splitRatio?: '1:2' | '1:3' | '2:3'; // List:Detail ratio
  listWidth?: 'sm' | 'md' | 'lg'; // Alternative to split ratio
  mobileBreakpoint?: 'sm' | 'md' | 'lg';
  
  // Empty states
  emptyListMessage?: string;
  emptyDetailMessage?: string;
  
  // Styling
  className?: string;
  style?: OOBStyle;
  listClassName?: string;
  detailClassName?: string;
  surface?: 'flat' | 'surface' | 'glass';
  selectedState?: 'bar' | 'fill' | 'ring';
  listHeader?: 'plain' | 'blur';
   
  // Behavior
  stickyListHeader?: boolean;
  containerized?: boolean;
};

const OOBListDetailSplit: React.FC<OOBListDetailSplitProps> = ({
  items,
  selectedItemId,
  onItemSelect,
  renderDetail,
  listTitle,
  listActions,
  searchPlaceholder = 'Search...',
  searchEnabled = true,
  onSearch,
  splitRatio = '1:2',
  mobileBreakpoint = 'lg',
  emptyListMessage = 'No items to display',
  emptyDetailMessage = 'Select an item to view details',
  className,
  style,
  listClassName,
  detailClassName,
  surface = 'flat',
  selectedState,
  listHeader = 'plain',
  containerized = true,
}) => {
  const instanceId = useId();
  const listTitleId = `${instanceId}-list-title`;
  const detailPanelId = `${instanceId}-detail-panel`;
  const [internalSelectedId, setInternalSelectedId] = useState<string | undefined>(
    selectedItemId || items[0]?.id
  );
  const [showDetailOnMobile, setShowDetailOnMobile] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const currentSelectedId = selectedItemId ?? internalSelectedId;
  const selectedItem = items.find((item) => item.id === currentSelectedId);
  const filteredItems = (onSearch ? items : items.filter((item) => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return true;
    return [item.title, item.subtitle, item.description]
      .filter(Boolean)
      .some((value) => value!.toLowerCase().includes(query));
  }));
  const hasVisibleSelection = filteredItems.some((item) => item.id === currentSelectedId);
  const tabStopId = hasVisibleSelection ? currentSelectedId : filteredItems[0]?.id;

  const selectItem = (itemId: string) => {
    if (onItemSelect) {
      onItemSelect(itemId);
    } else {
      setInternalSelectedId(itemId);
    }
  };

  const handleItemClick = (itemId: string) => {
    selectItem(itemId);
    setShowDetailOnMobile(true);
  };

  const handleBackToList = () => {
    setShowDetailOnMobile(false);
    const selectedIndex = filteredItems.findIndex((item) => item.id === currentSelectedId);
    window.requestAnimationFrame(() => itemRefs.current[Math.max(0, selectedIndex)]?.focus());
  };

  const handleItemKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (index + 1) % filteredItems.length;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + filteredItems.length) % filteredItems.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = filteredItems.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const nextItem = filteredItems[nextIndex];
      selectItem(nextItem.id);
      itemRefs.current[nextIndex]?.focus();
    }
  };

  // Determine grid columns based on split ratio
  const getGridCols = () => {
    switch (splitRatio) {
      case '1:2':
        return 'lg:grid-cols-[1fr_2fr]';
      case '1:3':
        return 'lg:grid-cols-[1fr_3fr]';
      case '2:3':
        return 'lg:grid-cols-[2fr_3fr]';
      default:
        return 'lg:grid-cols-[1fr_2fr]';
    }
  };

  const breakpointClass = `${mobileBreakpoint}:grid`;
  const paneSurfaceClass = {
    flat: '',
    surface: 'rounded-xl border bg-card p-4 shadow-[var(--shadow-1)]',
    glass: 'surface-glass rounded-xl p-4',
  }[surface];
  const selectedItemClassName = cn(
    selectedState === 'bar' && 'data-[state=selected]:bg-transparent',
    selectedState === 'fill' && 'data-[state=selected]:bg-accent/40',
    selectedState === 'ring' && 'data-[state=selected]:bg-transparent data-[state=selected]:ring-1 data-[state=selected]:ring-primary'
  );

  // Get the hidden class for mobile back button
  const getBackButtonHiddenClass = () => {
    switch (mobileBreakpoint) {
      case 'sm':
        return 'sm:hidden';
      case 'md':
        return 'md:hidden';
      case 'lg':
        return 'lg:hidden';
      default:
        return 'lg:hidden';
    }
  };

  return (
    <div className={cn(containerized && 'container mx-auto px-4 py-8', className)} style={style}>
      <div className={cn('grid min-h-0 grid-cols-1 gap-6', breakpointClass, getGridCols())}>
        {/* List Panel */}
        <div
          className={cn(
            'flex min-h-0 flex-col overflow-hidden',
            paneSurfaceClass,
            showDetailOnMobile && `hidden ${mobileBreakpoint}:flex`,
            listClassName
          )}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            {/* List Header */}
            {(listTitle || listActions) && (
              <div
                className={cn(
                  'flex items-center justify-between',
                  listHeader === 'blur' && 'rounded-lg border bg-background/80 p-3 backdrop-blur'
                )}
              >
                {listTitle && <h2 id={listTitleId} className="text-xl md:text-2xl font-bold">{listTitle}</h2>}
                {listActions && <div>{listActions}</div>}
              </div>
            )}

            {searchEnabled ? (
              <div className="relative shrink-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    onSearch?.(event.target.value);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="pl-9"
                />
              </div>
            ) : null}

            {filteredItems.length === 0 ? (
              <div className="flex items-center justify-center h-64 opacity-70">
                <p>{emptyListMessage}</p>
              </div>
            ) : (
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-labelledby={listTitle ? listTitleId : undefined}
                aria-label={listTitle ? undefined : 'Items'}
                className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-lg border p-1"
              >
                {filteredItems.map((item, index) => {
                  const isSelected = item.id === currentSelectedId;
                  return (
                    <button
                      key={item.id}
                      ref={(element) => {
                        itemRefs.current[index] = element;
                      }}
                      id={`${instanceId}-tab-${item.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      aria-controls={detailPanelId}
                      tabIndex={item.id === tabStopId ? 0 : -1}
                      data-state={isSelected ? 'selected' : undefined}
                      onClick={() => handleItemClick(item.id)}
                      onKeyDown={(event) => handleItemKeyDown(event, index)}
                      className={cn(
                        'flex w-full items-start gap-3 rounded-md p-3 text-left outline-none transition-colors hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                        isSelected && 'bg-accent/40',
                        selectedItemClassName,
                      )}
                    >
                      {item.icon ? <span className="mt-0.5 shrink-0" aria-hidden="true">{item.icon}</span> : null}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span className="font-medium">{item.title}</span>
                          {item.badge ? <Badge variant={item.badge.variant}>{item.badge.label}</Badge> : null}
                        </span>
                        {item.subtitle || item.description ? (
                          <span className="mt-1 block text-sm text-muted-foreground">
                            {item.subtitle || item.description}
                          </span>
                        ) : null}
                        {item.metadata ? <span className="mt-2 block text-xs text-muted-foreground">{item.metadata}</span> : null}
                        {item.timestamp ? <span className="mt-1 block text-xs text-muted-foreground">{item.timestamp}</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Detail Panel */}
        <div
          className={cn(
            'flex min-h-0 flex-col overflow-y-auto',
            paneSurfaceClass,
            !showDetailOnMobile && `hidden ${mobileBreakpoint}:flex`,
            detailClassName
          )}
        >
          {/* Mobile Back Button - only visible on small screens */}
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={handleBackToList}
            className={cn('mb-4', getBackButtonHiddenClass())}
          >
            <ChevronLeft className="h-4 w-4 mr-2" />
            Back to List
          </Button>

          {/* Detail Content */}
          <div
            id={detailPanelId}
            role="tabpanel"
            aria-labelledby={selectedItem ? `${instanceId}-tab-${selectedItem.id}` : undefined}
            tabIndex={0}
            className="min-h-0 flex-1"
          >
            {selectedItem ? (
              renderDetail(selectedItem)
            ) : (
              <div className="flex items-center justify-center h-64 opacity-70">
                <p>{emptyDetailMessage}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default OOBListDetailSplit;
