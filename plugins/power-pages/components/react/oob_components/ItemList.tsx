// src/components/oob/ItemList.tsx

import * as React from "react"
import {
  Item,
  ItemMedia,
  ItemContent,
  ItemActions,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
  ItemDescription,
} from "@/components/ui/item"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Bell,
  FileText,
  Clock,
  User,
  MessageSquare,
  Search,
  X,
  Filter,
  ChevronDown,
  ChevronUp,
  type LucideIcon,
} from "lucide-react"
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils"

// ============================================
// Types and Interfaces
// ============================================

export type ItemListVariant = "notifications" | "files" | "activity" | "contacts" | "messages" | "custom"

export type ItemListAction = {
  label: string
  ariaLabel?: string
  icon?: LucideIcon
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link"
  onClick: (item: ItemListItem) => void
  showWhen?: (item: ItemListItem) => boolean // Conditional action display
}

export type ItemListMetadata = {
  icon?: LucideIcon
  text: string
  label?: string
  className?: string
}

export type ItemListBadge = {
  text: string
  variant?: "default" | "secondary" | "destructive" | "outline"
  className?: string
}

export type ItemListStatus = {
  icon: LucideIcon
  text: string
  color?: string
  className?: string
}

export type ItemListItem = {
  id: string
  title: string
  description?: string
  icon?: LucideIcon
  image?: string
  imageAlt?: string
  timestamp?: string | Date
  badge?: ItemListBadge
  metadata?: ItemListMetadata[]
  status?: ItemListStatus
  actions?: ItemListAction[]
  
  // Variant-specific fields
  isRead?: boolean        // for notifications/messages
  isUnread?: boolean      // alias for !isRead
  fileType?: string       // for files (e.g., "pdf", "jpg", "docx")
  fileSize?: string       // for files (e.g., "2.4 MB")
  downloadUrl?: string    // for files
  
  // Custom data
  customData?: Record<string, any>
}

export type ItemListFilterConfig = {
  field: keyof ItemListItem
  label: string
  options: Array<{ label: string; value: string }>
}

export type ItemListGroupConfig = {
  field: keyof ItemListItem | "date"
  formatHeader?: (value: any) => string
}

export interface ItemListProps extends OOBStyleProps {
  // Core props
  variant?: ItemListVariant
  data: ItemListItem[]
  
  // Interaction
  onItemClick?: (item: ItemListItem) => void
  onSelectedItemsChange?: (items: ItemListItem[]) => void
  onAction?: (action: string, item: ItemListItem) => void
  selectedItemId?: string
   
  // Features
  enableSearch?: boolean
  searchPlaceholder?: string
  searchFields?: Array<keyof ItemListItem>
  
  enableSelection?: boolean
  enableFilters?: boolean
  filters?: ItemListFilterConfig[]
  
  enableGrouping?: boolean
  groupBy?: ItemListGroupConfig
  
  enableSorting?: boolean
  sortBy?: keyof ItemListItem
  sortOrder?: "asc" | "desc"
  
  // Display
  emptyMessage?: string
  emptyIcon?: LucideIcon
  showTimestamp?: boolean
  showSeparators?: boolean
  itemSize?: "sm" | "default"
  itemVariant?: "default" | "outline" | "muted"
  imageShape?: "circle" | "square" | "rounded"   // thumbnail shape (default: rounded-sm)
  imageSize?: "sm" | "md" | "lg"                 // thumbnail size (default: md / size-10)
  
  // Actions (global actions available for all items)
  globalActions?: ItemListAction[]
  
  // Styling
  className?: string
  itemClassName?: string
  surface?: "flat" | "card" | "glass"
  selectionAccent?: "subtle" | "highlight"
  reveal?: boolean
  
  // Pagination
  enablePagination?: boolean
  pageSize?: number
  
  // Custom rendering
  renderItem?: (item: ItemListItem) => React.ReactNode
  renderEmpty?: () => React.ReactNode
}

// ============================================
// Utility Functions
// ============================================

const getFileIcon = (fileType?: string): LucideIcon => {
  if (!fileType) return FileText
  
  const iconMap: Record<string, LucideIcon> = {
    pdf: FileText,
    doc: FileText,
    docx: FileText,
    txt: FileText,
    jpg: FileText,
    jpeg: FileText,
    png: FileText,
    gif: FileText,
    mp4: FileText,
    mp3: FileText,
    zip: FileText,
  }
  
  return iconMap[fileType.toLowerCase()] || FileText
}

const getVariantDefaults = (variant: ItemListVariant) => {
  const defaults = {
    notifications: {
      icon: Bell,
      searchPlaceholder: "Search notifications...",
      emptyMessage: "No notifications found.",
      showTimestamp: true,
    },
    files: {
      icon: FileText,
      searchPlaceholder: "Search files...",
      emptyMessage: "No files found.",
      showTimestamp: true,
    },
    activity: {
      icon: Clock,
      searchPlaceholder: "Search activity...",
      emptyMessage: "No activity found.",
      showTimestamp: true,
    },
    contacts: {
      icon: User,
      searchPlaceholder: "Search contacts...",
      emptyMessage: "No contacts found.",
      showTimestamp: false,
    },
    messages: {
      icon: MessageSquare,
      searchPlaceholder: "Search messages...",
      emptyMessage: "No messages found.",
      showTimestamp: true,
    },
    custom: {
      icon: FileText,
      searchPlaceholder: "Search...",
      emptyMessage: "No items found.",
      showTimestamp: true,
    },
  }
  
  return defaults[variant]
}

const parseTimestamp = (timestamp: string | Date | undefined): Date | undefined => {
  if (timestamp instanceof Date) {
    return Number.isNaN(timestamp.getTime()) ? undefined : timestamp
  }
  if (!timestamp || !/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(timestamp.trim())) {
    return undefined
  }
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const formatTimestamp = (timestamp: string | Date | undefined): string => {
  if (!timestamp) return ""

  const date = parseTimestamp(timestamp)
  if (!date) return typeof timestamp === "string" ? timestamp : ""
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)
  
  if (diffMins < 1) return "Just now"
  if (diffMins < 60) return `${diffMins}m ago`
  if (diffHours < 24) return `${diffHours}h ago`
  if (diffDays < 7) return `${diffDays}d ago`
  
  return date.toLocaleDateString()
}

const groupItemsByDate = (items: ItemListItem[]): Map<string, ItemListItem[]> => {
  const groups = new Map<string, ItemListItem[]>()
  
  items.forEach(item => {
    if (!item.timestamp) {
      const key = "Other"
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item)
      return
    }
    
    const date = parseTimestamp(item.timestamp)
    if (!date) {
      const key = "Other"
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item)
      return
    }
    const now = new Date()
    const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000)
    
    let key: string
    if (diffDays === 0) key = "Today"
    else if (diffDays === 1) key = "Yesterday"
    else if (diffDays < 7) key = "This Week"
    else if (diffDays < 30) key = "This Month"
    else key = "Older"
    
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  })
  
  // Sort groups by recency
  const sortedGroups = new Map<string, ItemListItem[]>()
  const order = ["Today", "Yesterday", "This Week", "This Month", "Older", "Other"]
  order.forEach(key => {
    if (groups.has(key)) {
      sortedGroups.set(key, groups.get(key)!)
    }
  })
  
  return sortedGroups
}

// ============================================
// Main Component
// ============================================

export function ItemList({
  variant = "custom",
  data,
  onItemClick,
  onSelectedItemsChange,
  onAction,
  selectedItemId,
  enableSearch = false,
  searchPlaceholder,
  searchFields = ["title", "description"],
  enableSelection = false,
  enableFilters = false,
  filters = [],
  enableGrouping = false,
  groupBy,
  enableSorting = false,
  sortBy = "timestamp",
  sortOrder = "desc",
  emptyMessage,
  emptyIcon,
  showTimestamp = true,
  showSeparators = true,
  itemSize = "default",
  itemVariant = "default",
  globalActions = [],
  className,
  itemClassName,
  surface = "flat",
  selectionAccent,
  reveal = false,
  enablePagination = false,
  pageSize = 10,
  renderItem,
  renderEmpty,
  imageShape,
  imageSize,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}: ItemListProps) {
  const variantDefaults = getVariantDefaults(variant)
  
  // State
  const [searchQuery, setSearchQuery] = React.useState("")
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set())
  const [activeFilters, setActiveFilters] = React.useState<Record<string, string>>({})
  const [currentPage, setCurrentPage] = React.useState(1)
  const [isCollapsed, setIsCollapsed] = React.useState<Record<string, boolean>>({})
  const [initialRevealComplete, setInitialRevealComplete] = React.useState(false)

  React.useEffect(() => {
    if (!reveal) return

    const timer = window.setTimeout(() => setInitialRevealComplete(true), 900)
    return () => window.clearTimeout(timer)
  }, [reveal])
  
  // Apply search filter
  const searchedItems = React.useMemo(() => {
    if (!enableSearch || !searchQuery.trim()) return data
    
    const query = searchQuery.toLowerCase()
    return data.filter(item => {
      return searchFields.some(field => {
        const value = item[field]
        if (typeof value === "string") {
          return value.toLowerCase().includes(query)
        }
        return false
      })
    })
  }, [data, searchQuery, enableSearch, searchFields])
  
  // Apply filters
  const filteredItems = React.useMemo(() => {
    if (!enableFilters || Object.keys(activeFilters).length === 0) return searchedItems
    
    return searchedItems.filter(item => {
      return Object.entries(activeFilters).every(([field, value]) => {
        if (!value || value === 'all') return true
        const itemValue = item[field as keyof ItemListItem]
        return String(itemValue) === value
      })
    })
  }, [searchedItems, activeFilters, enableFilters])
  
  // Apply sorting
  const sortedItems = React.useMemo(() => {
    if (!enableSorting) return filteredItems
    
    return [...filteredItems].sort((a, b) => {
      const aValue = a[sortBy]
      const bValue = b[sortBy]
      
      if (aValue === undefined && bValue === undefined) return 0
      if (aValue === undefined) return 1
      if (bValue === undefined) return -1
      
      // Handle dates
      if (sortBy === "timestamp") {
        const aDate = parseTimestamp(aValue as string | Date)
        const bDate = parseTimestamp(bValue as string | Date)
        if (aDate && bDate) {
          return sortOrder === "asc"
            ? aDate.getTime() - bDate.getTime()
            : bDate.getTime() - aDate.getTime()
        }
        const comparison = String(aValue).localeCompare(String(bValue))
        return sortOrder === "asc" ? comparison : -comparison
      }
      
      // Handle strings
      if (typeof aValue === "string" && typeof bValue === "string") {
        const comparison = aValue.localeCompare(bValue)
        return sortOrder === "asc" ? comparison : -comparison
      }
      
      return 0
    })
  }, [filteredItems, enableSorting, sortBy, sortOrder])
  
  // Apply grouping
  const groupedItems = React.useMemo(() => {
    if (!enableGrouping || !groupBy) return new Map([["all", sortedItems]])
    
    if (groupBy.field === "date") {
      return groupItemsByDate(sortedItems)
    }
    
    // Group by custom field
    const field = groupBy.field
    const groups = new Map<string, ItemListItem[]>()
    sortedItems.forEach(item => {
      const value = String(item[field] || "Other")
      if (!groups.has(value)) groups.set(value, [])
      groups.get(value)!.push(item)
    })
    
    return groups
  }, [sortedItems, enableGrouping, groupBy])
  
  // Apply pagination
  const paginatedGroups = React.useMemo(() => {
    if (!enablePagination) return groupedItems
    
    const allItems = Array.from(groupedItems.values()).flat()
    const start = (currentPage - 1) * pageSize
    const end = start + pageSize
    const pageItems = allItems.slice(start, end)
    
    return new Map([["all", pageItems]])
  }, [groupedItems, enablePagination, currentPage, pageSize])
  
  const totalPages = enablePagination 
    ? Math.ceil(Array.from(groupedItems.values()).flat().length / pageSize)
    : 1
  
  // Handlers
  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      const allIds = new Set(data.map(item => item.id))
      setSelectedIds(allIds)
      onSelectedItemsChange?.(data)
    } else {
      setSelectedIds(new Set())
      onSelectedItemsChange?.([])
    }
  }
  
  const handleSelectItem = (item: ItemListItem, checked: boolean) => {
    const newSelected = new Set(selectedIds)
    if (checked) {
      newSelected.add(item.id)
    } else {
      newSelected.delete(item.id)
    }
    setSelectedIds(newSelected)
    
    const selectedItems = data.filter(i => newSelected.has(i.id))
    onSelectedItemsChange?.(selectedItems)
  }
  
  const handleItemClick = (item: ItemListItem) => {
    if (onItemClick) {
      onItemClick(item)
    }
  }
  
  const handleAction = (action: ItemListAction, item: ItemListItem) => {
    action.onClick(item)
    onAction?.(action.label, item)
  }
  
  const handleClearSearch = () => {
    setSearchQuery("")
  }
  
  const toggleGroup = (groupKey: string) => {
    setIsCollapsed(prev => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style })
  // Thumbnail shape / size overrides for the leading image media (default: size-10 rounded-sm).
  const mediaShapeClass = cn(
    imageSize === "sm" && "size-8",
    imageSize === "lg" && "size-14",
    imageShape === "circle" && "rounded-full",
    imageShape === "square" && "rounded-none",
    imageShape === "rounded" && "rounded-lg",
  )
  
  // Render empty state
  const EmptyIcon = emptyIcon || variantDefaults.icon
  if (paginatedGroups.size === 0 || Array.from(paginatedGroups.values()).flat().length === 0) {
    if (renderEmpty) return renderEmpty()
    
    return (
      <div className={cn("flex flex-col items-center justify-center py-12 px-4", className)} style={oobStyle}>
        <EmptyIcon className="h-12 w-12 text-muted-foreground mb-4" />
        <p className="text-muted-foreground text-center">
          {emptyMessage || variantDefaults.emptyMessage}
        </p>
        {searchQuery && (
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={handleClearSearch}
          >
            Clear search
          </Button>
        )}
      </div>
    )
  }
  
  // Render item
  const renderItemContent = (item: ItemListItem) => {
    if (renderItem) return renderItem(item)
    
    const ItemIcon = item.icon || (variant === "files" ? getFileIcon(item.fileType) : variantDefaults.icon)
    const isUnread = item.isUnread ?? !item.isRead
    const isSelected = selectedIds.has(item.id) || (!!selectionAccent && selectedItemId === item.id)
    const selectionClass =
      selectionAccent === "highlight"
        ? "bg-primary/10 border-l-2 border-primary text-primary"
        : selectionAccent === "subtle"
          ? "bg-primary/5"
          : "bg-accent/50"
    const surfaceClass = {
      flat: "",
      card: "rounded-lg border bg-card shadow-[var(--shadow-1)] transition-all hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]",
      glass: "surface-glass rounded-lg",
    }[surface]
    
    // Combine global actions and item-specific actions
    const allActions = [
      ...globalActions.filter(action => !action.showWhen || action.showWhen(item)),
      ...(item.actions || []).filter(action => !action.showWhen || action.showWhen(item)),
    ]
    
    return (
      <Item
        key={item.id}
        data-state={isSelected ? "selected" : undefined}
        variant={itemVariant}
        size={itemSize}
        className={cn(
          isUnread && variant === "notifications" && "bg-muted/50",
          isUnread && variant === "messages" && "bg-muted/50",
          surfaceClass,
          isSelected && selectionClass,
          onItemClick && "cursor-pointer hover:bg-accent/30",
          itemClassName
        )}
        onClick={() => handleItemClick(item)}
      >
        {enableSelection && (
          <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={isSelected}
              onCheckedChange={(checked) => handleSelectItem(item, checked as boolean)}
              aria-label={`${isSelected ? "Deselect" : "Select"} ${item.title}`}
            />
          </div>
        )}
        
        {item.image ? (
          <ItemMedia variant="image" className={mediaShapeClass}>
            <img src={item.image} alt={item.imageAlt || item.title} className="object-cover" />
          </ItemMedia>
        ) : (
          <ItemMedia variant="icon">
            <ItemIcon className={item.status?.className} />
          </ItemMedia>
        )}
        
        <ItemContent>
          <ItemTitle className={cn("flex items-center gap-2", isUnread && "font-semibold")}>
            {item.title}
            {item.badge && (
              <Badge variant={item.badge.variant} className={item.badge.className}>
                {item.badge.text}
              </Badge>
            )}
          </ItemTitle>
          
          {item.description && (
            <ItemDescription>{item.description}</ItemDescription>
          )}
          
          {item.metadata && item.metadata.length > 0 && (
            <div className="flex items-center gap-4 mt-1 flex-wrap">
              {item.metadata.map((meta, idx) => {
                const MetaIcon = meta.icon
                return (
                  <div key={idx} className={cn("flex items-center gap-1 text-xs text-muted-foreground", meta.className)}>
                    {MetaIcon && <MetaIcon className="h-3 w-3" />}
                    <span>{meta.text}</span>
                  </div>
                )
              })}
            </div>
          )}
          
          {item.status && (
            <div className={cn("flex items-center gap-1 mt-1 text-sm", item.status.className)}>
              <item.status.icon className="h-4 w-4" />
              <span>{item.status.text}</span>
            </div>
          )}
        </ItemContent>
        
        <ItemActions>
          {showTimestamp && item.timestamp && (
            <span className="text-xs text-muted-foreground">
              {formatTimestamp(item.timestamp)}
            </span>
          )}
          
          {allActions.map((action, idx) => {
            const ActionIcon = action.icon
            return (
              <Button
                key={idx}
                variant={action.variant || "ghost"}
                size="sm"
                onClick={(e) => {
                  e.stopPropagation()
                  handleAction(action, item)
                }}
                aria-label={ActionIcon ? action.ariaLabel || action.label : undefined}
              >
                {ActionIcon && <ActionIcon className="h-4 w-4" aria-hidden="true" />}
                {action.label && !ActionIcon && action.label}
              </Button>
            )
          })}
        </ItemActions>
      </Item>
    )
  }
  
  return (
    <div className={cn("space-y-4", className)} style={oobStyle}>
      {/* Toolbar */}
      {(enableSearch || enableSelection || enableFilters) && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            {enableSearch && (
              <div className="flex-1 min-w-[200px] relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={searchPlaceholder || variantDefaults.searchPlaceholder}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 pr-9"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            
            {/* Select All */}
            {enableSelection && data.length > 0 && (
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={selectedIds.size === data.length}
                  onCheckedChange={handleSelectAll}
                  aria-label={selectedIds.size === data.length ? "Deselect all items" : "Select all items"}
                />
                <span className="text-sm text-muted-foreground">
                  {selectedIds.size > 0 ? `${selectedIds.size} selected` : "Select all"}
                </span>
              </div>
            )}
          </div>
          
          {/* Filters */}
          {enableFilters && filters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              {filters.map(filter => (
                <Select
                  key={String(filter.field)}
                  value={activeFilters[String(filter.field)] || "all"}
                  onValueChange={(value) => setActiveFilters(prev => ({
                    ...prev,
                    [String(filter.field)]: value,
                  }))}
                >
                  <SelectTrigger className="w-[180px]">
                    <SelectValue placeholder={filter.label} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All {filter.label}</SelectItem>
                    {filter.options.map(option => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ))}
              {Object.keys(activeFilters).length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setActiveFilters({})}
                >
                  Clear filters
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      
      {/* Item List */}
      <ItemGroup>
        {Array.from(paginatedGroups.entries()).map(([groupKey, groupItems], groupIdx) => (
          <React.Fragment key={groupKey}>
            {/* Group Header */}
            {enableGrouping && groupBy && groupKey !== "all" && (
              <div className="py-2 px-4 bg-muted/50 rounded-md flex items-center justify-between">
                <h3 className="font-semibold text-sm">
                  {groupBy.formatHeader ? groupBy.formatHeader(groupKey) : groupKey}
                  <span className="ml-2 text-muted-foreground font-normal">
                    ({groupItems.length})
                  </span>
                </h3>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => toggleGroup(groupKey)}
                  aria-label={`${isCollapsed[groupKey] ? "Expand" : "Collapse"} ${groupKey}`}
                  aria-expanded={!isCollapsed[groupKey]}
                >
                  {isCollapsed[groupKey] ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronUp className="h-4 w-4" />
                  )}
                </Button>
              </div>
            )}
            
            {/* Group Items */}
            {!isCollapsed[groupKey] && groupItems.map((item, idx) => (
              <React.Fragment key={item.id}>
                {reveal ? (
                  <div
                    className={cn(
                      !initialRevealComplete && "animate-reveal",
                      !initialRevealComplete && `animate-reveal-${(idx % 6) + 1}`
                    )}
                  >
                    {renderItemContent(item)}
                  </div>
                ) : (
                  renderItemContent(item)
                )}
                {showSeparators && idx < groupItems.length - 1 && <ItemSeparator />}
              </React.Fragment>
            ))}
            
            {/* Group Separator */}
            {enableGrouping && groupIdx < paginatedGroups.size - 1 && (
              <div className="h-4" />
            )}
          </React.Fragment>
        ))}
      </ItemGroup>
      
      {/* Pagination */}
      {enablePagination && totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Page {currentPage} of {totalPages}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              disabled={currentPage === 1}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
              disabled={currentPage === totalPages}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export default ItemList
