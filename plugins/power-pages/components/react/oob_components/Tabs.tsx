import React, { useState, useEffect } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { cn, type OOBStyleProps, resolveStyleProps } from '@/lib/utils';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';

export type TabOrientation = 'horizontal' | 'vertical';
export type TabVariant = 'default' | 'pills' | 'underline' | 'segmented' | 'enclosed' | 'card';

export type TabItem = {
  value: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: 'default' | 'secondary' | 'destructive' | 'outline';
  content: React.ReactNode;
  disabled?: boolean;
  lazy?: boolean;
};

export type OOBTabsProps = {
  tabs: TabItem[];
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  orientation?: TabOrientation;
  variant?: TabVariant;
  className?: string;
  tabListClassName?: string;
  tabContentClassName?: string;
  urlSync?: boolean;
  urlParam?: string;
  showMobileDropdown?: boolean;
  mobileBreakpoint?: number;
  isLoading?: boolean;
  loadingTabsCount?: number;
} & OOBStyleProps;

const OOBTabs: React.FC<OOBTabsProps> = ({
  tabs,
  defaultValue,
  value: controlledValue,
  onValueChange,
  orientation = 'horizontal',
  variant = 'default',
  className,
  tabListClassName,
  tabContentClassName,
  urlSync = false,
  urlParam = 'tab',
  showMobileDropdown = false,
  mobileBreakpoint = 768,
  isLoading = false,
  loadingTabsCount = 3,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const [activeTab, setActiveTab] = useState<string>(
    controlledValue || defaultValue || tabs[0]?.value || ''
  );
  const [isMobile, setIsMobile] = useState(false);
  const [loadedTabs, setLoadedTabs] = useState<Set<string>>(new Set([activeTab]));

  // Handle responsive mobile view
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < mobileBreakpoint);
    };
    
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, [mobileBreakpoint]);

  // URL sync functionality
  useEffect(() => {
    if (!urlSync) return;

    // Read from URL on mount
    const params = new URLSearchParams(window.location.search);
    const urlTab = params.get(urlParam);
    if (urlTab && tabs.some(t => t.value === urlTab)) {
      setActiveTab(urlTab);
      setLoadedTabs(prev => new Set(prev).add(urlTab));
    }
  }, [urlSync, urlParam, tabs]);

  // Handle tab change
  const handleTabChange = (value: string) => {
    setActiveTab(value);
    setLoadedTabs(prev => new Set(prev).add(value));
    
    // Call external handler
    onValueChange?.(value);

    // Update URL if sync enabled
    if (urlSync) {
      const params = new URLSearchParams(window.location.search);
      params.set(urlParam, value);
      const newUrl = `${window.location.pathname}?${params.toString()}`;
      window.history.pushState({}, '', newUrl);
    }
  };

  // Controlled vs uncontrolled
  const currentValue = controlledValue !== undefined ? controlledValue : activeTab;

  // Get current tab label for mobile dropdown
  const currentTab = tabs.find(t => t.value === currentValue);

  // Variant-specific classes
  const variantClasses: Record<TabVariant, string> = {
    default: '',
    pills: 'bg-muted p-1 rounded-lg',
    underline: 'border-b',
    segmented: 'bg-muted p-1 rounded-xl gap-1',
    enclosed: 'bg-transparent border-b border-border rounded-none h-auto p-0 gap-1',
    card: 'bg-transparent h-auto p-0 gap-2',
  };

  const triggerVariantClasses: Record<TabVariant, string> = {
    default: '',
    pills: 'data-[state=active]:bg-background data-[state=active]:shadow-sm rounded-md',
    underline: 'rounded-none border-b-2 border-transparent data-[state=active]:border-primary',
    segmented: 'rounded-lg transition-all motion-reduce:transition-none data-[state=active]:bg-background data-[state=active]:shadow-[var(--shadow-1)]',
    enclosed: 'rounded-t-lg rounded-b-none border border-transparent border-b-0 transition-colors motion-reduce:transition-none data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:shadow-[var(--shadow-1)]',
    card: 'rounded-lg border border-transparent bg-background/50 transition-all motion-reduce:transition-none data-[state=active]:border-border data-[state=active]:bg-card data-[state=active]:shadow-[var(--shadow-2)]',
  };
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  // Loading skeleton
  if (isLoading) {
    return (
      <div className={cn('w-full', className)} style={oobStyle}>
        <div className={cn(
          'flex gap-2',
          orientation === 'vertical' ? 'flex-col' : 'flex-row',
          tabListClassName
        )}>
          {Array.from({ length: loadingTabsCount }).map((_, idx) => (
            <Skeleton key={idx} className={cn(
              orientation === 'vertical' ? 'h-10 w-full' : 'h-10 w-24'
            )} />
          ))}
        </div>
        <div className="mt-4">
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }

  // Mobile dropdown view
  if (isMobile && showMobileDropdown && orientation === 'horizontal') {
    return (
      <div className={cn('w-full', className)} style={oobStyle}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="w-full justify-between mb-4">
              <span className="flex items-center gap-2">
                {currentTab?.icon && <currentTab.icon className="h-4 w-4" />}
                {currentTab?.label}
                {currentTab?.badge && (
                  <Badge variant={currentTab.badgeVariant || 'default'} className="ml-2">
                    {currentTab.badge}
                  </Badge>
                )}
              </span>
              <ChevronDown className="h-4 w-4 opacity-50" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-full">
            {tabs.map((tab) => (
              <DropdownMenuItem
                key={tab.value}
                onClick={() => handleTabChange(tab.value)}
                disabled={tab.disabled}
                className="flex items-center justify-between"
              >
                <span className="flex items-center gap-2">
                  {tab.icon && <tab.icon className="h-4 w-4" />}
                  {tab.label}
                </span>
                {tab.badge && (
                  <Badge variant={tab.badgeVariant || 'default'} className="ml-2">
                    {tab.badge}
                  </Badge>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Render active tab content */}
        <div className={tabContentClassName}>
          {tabs.map((tab) => (
            <div
              key={tab.value}
              className={cn(currentValue !== tab.value && 'hidden')}
            >
              {(!tab.lazy || loadedTabs.has(tab.value)) && tab.content}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Desktop/Normal view
  return (
    <Tabs
      value={currentValue}
      onValueChange={handleTabChange}
      orientation={orientation}
      className={cn('w-full', className)}
      style={oobStyle}
    >
      <div className={cn(
        orientation === 'vertical' && 'flex flex-col gap-6 sm:flex-row'
      )}>
        <TabsList
          className={cn(
            variantClasses[variant],
            orientation === 'horizontal' && 'max-w-full justify-start overflow-x-auto',
            orientation === 'vertical' && 'h-fit w-full flex-col items-stretch self-start sm:sticky sm:top-4 sm:w-auto sm:min-w-[200px]',
            tabListClassName
          )}
        >
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              disabled={tab.disabled}
              className={cn(
                'flex items-center gap-2',
                triggerVariantClasses[variant],
                orientation === 'vertical' && 'justify-start'
              )}
            >
              {tab.icon && <tab.icon className="h-4 w-4" />}
              <span>{tab.label}</span>
              {tab.badge && (
                <Badge variant={tab.badgeVariant || 'secondary'} className="ml-1">
                  {tab.badge}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className={cn(orientation === 'vertical' && 'min-w-0 flex-1')}>
          {tabs.map((tab) => (
            <TabsContent
              key={tab.value}
              value={tab.value}
              className={cn(
                variant === 'enclosed' && 'mt-0 rounded-b-lg rounded-tr-lg border border-border border-t-0 bg-background p-4',
                tabContentClassName
              )}
            >
              {(!tab.lazy || loadedTabs.has(tab.value)) && tab.content}
            </TabsContent>
          ))}
        </div>
      </div>
    </Tabs>
  );
};

export default OOBTabs;
