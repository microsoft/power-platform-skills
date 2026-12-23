import React from 'react';
import { cn, type OOBStyleProps, resolveStyleProps, type OOBImageOverlay, overlayClass } from '@/lib/utils';
import OOBTabs, { TabItem } from './Tabs';
import FeatureCard from './FeatureCard';
import { Badge } from '@/components/ui/badge';
import { ChevronRight } from 'lucide-react';
import { Separator } from '@/components/ui/separator';

export type DetailViewHeader = {
  title: string;
  subtitle?: string;
  breadcrumbs?: string[];
  badge?: {
    label: string;
    variant?: 'default' | 'secondary' | 'destructive' | 'outline';
  };
  actions?: React.ReactNode;
};

export type DetailViewSidebar = {
  avatar?: React.ReactNode;
  price?: string;
  metadata: Array<{
    label: string;
    value: string | React.ReactNode;
    icon?: React.ComponentType<{ className?: string }>;
  }>;
  actions: React.ReactNode[];
  sticky?: boolean;
  className?: string;
};

export type DetailViewRelatedItems = {
  title: string;
  items: React.ReactNode;
  showDivider?: boolean;
};

export type OOBDetailViewProps = {
  header: DetailViewHeader;
  tabs: TabItem[];
  sidebar: DetailViewSidebar;
  relatedItems?: DetailViewRelatedItems;
  defaultTab?: string;
  onTabChange?: (value: string) => void;
  className?: string;
  contentClassName?: string;
  containerized?: boolean;
  heroStyle?: 'plain' | 'banner' | 'glass';
  headerImage?: { src: string; alt: string; overlay?: OOBImageOverlay; height?: "sm" | "md" | "lg" };
  sidebarSurface?: 'flat' | 'glass';
} & OOBStyleProps;

const OOBDetailView: React.FC<OOBDetailViewProps> = ({
  header,
  tabs,
  sidebar,
  relatedItems,
  defaultTab,
  onTabChange,
  className,
  contentClassName,
  containerized = true,
  heroStyle = 'plain',
  headerImage,
  sidebarSurface = 'flat',
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const headerContent = (
    <>
      {/* Breadcrumbs */}
      {header.breadcrumbs && header.breadcrumbs.length > 0 && (
        <nav className="flex items-center space-x-2 text-sm mb-3">
          {header.breadcrumbs.map((crumb, index) => (
            <React.Fragment key={index}>
              {index > 0 && <ChevronRight className="h-4 w-4" />}
              <span
                className={cn(
                  index === header.breadcrumbs!.length - 1
                    ? 'font-medium'
                    : 'hover:underline cursor-pointer opacity-70'
                )}
              >
                {crumb}
              </span>
            </React.Fragment>
          ))}
        </nav>
      )}

      {/* Title and Actions */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-3 mb-2">
            <h1 className="min-w-0 break-words text-3xl md:text-4xl font-bold tracking-tight">{header.title}</h1>
            {header.badge && (
              <Badge variant={header.badge.variant || 'default'}>
                {header.badge.label}
              </Badge>
            )}
          </div>
          {header.subtitle && (
            <p className="text-lg opacity-90">{header.subtitle}</p>
          )}
        </div>
        {header.actions && (
          <div className="flex flex-wrap items-center gap-2 sm:flex-shrink-0">
            {header.actions}
          </div>
        )}
      </div>
    </>
  );

  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  return (
    <div className={cn(containerized && 'container mx-auto px-4 py-8', className)} style={oobStyle}>
      {/* Header Section */}
      {headerImage ? (
        <div
          className={cn(
            "relative mb-6 overflow-hidden rounded-xl",
            headerImage.height && "flex items-end",
            headerImage.height === "sm" && "min-h-[12rem]",
            headerImage.height === "md" && "min-h-[16rem]",
            headerImage.height === "lg" && "min-h-[22rem]",
          )}
        >
          <img
            src={headerImage.src}
            alt={headerImage.alt}
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div
            className={cn(
              "absolute inset-0",
              overlayClass(headerImage.overlay, { fallback: "scrim" }),
            )}
            aria-hidden
          />
          <div className="relative w-full p-6 md:p-8 text-on-scrim">
            {headerContent}
          </div>
        </div>
      ) : (
        <div
          className={cn(
            'mb-6',
            heroStyle === 'banner' && 'section-gradient rounded-xl p-6 text-primary-foreground shadow-[var(--shadow-2)]',
            heroStyle === 'glass' && 'surface-glass rounded-xl p-6'
          )}
        >
          {headerContent}
        </div>
      )}

      {/* Main Content - Tabs + Sidebar Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Tabs Content - Takes 2/3 on large screens */}
        <div className={cn('lg:col-span-2', contentClassName)}>
          <OOBTabs
            tabs={tabs}
            defaultValue={defaultTab}
            onValueChange={onTabChange}
            variant="underline"
            className="w-full"
          />
        </div>

        {/* Sidebar - Takes 1/3 on large screens */}
        <div className="lg:col-span-1">
          <FeatureCard
            title={sidebar.price || ''}
            description={
              <div className="space-y-6">
                {/* Metadata */}
                <div className="space-y-3">
                  {sidebar.metadata.map((item, index) => (
                    <div key={index} className="flex items-start justify-between text-sm">
                      <div className="flex items-center gap-2">
                        {item.icon && <item.icon className="h-4 w-4 opacity-70" />}
                        <span className="font-medium opacity-70">{item.label}</span>
                      </div>
                      <span className="font-semibold text-right flex-1 ml-2">
                        {item.value}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Separator */}
                <Separator />

                {/* Actions */}
                <div className="space-y-2">
                  {sidebar.actions.map((action, index) => (
                    <div key={index} className="w-full">
                      {action}
                    </div>
                  ))}
                </div>
              </div>
            }
            className={cn(
              sidebarSurface === 'glass' && 'surface-glass',
              sidebar.sticky && 'lg:sticky lg:top-6',
              sidebar.className
            )}
          />
        </div>
      </div>

      {/* Related Items Section */}
      {relatedItems && (
        <div className="mt-12">
          {relatedItems.showDivider !== false && <Separator className="mb-8" />}
          <h2 className="text-2xl md:text-3xl font-bold mb-6">{relatedItems.title}</h2>
          {relatedItems.items}
        </div>
      )}
    </div>
  );
};

export default OOBDetailView;
