// src/components/oob/DataTable.tsx

import * as React from "react"
import {
  ColumnDef,
  ColumnFiltersState,
  SortingState,
  VisibilityState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table"
import {
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  MoreHorizontal,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn, type OOBStyleProps } from "@/lib/utils"

// Action menu item type
export interface DataTableAction<TData> {
  label: string
  icon?: React.ComponentType<{ className?: string }>
  onClick: (row: TData) => void
  variant?: "default" | "destructive"
  separator?: boolean
}

// Column filter configuration
export interface ColumnFilterConfig {
  columnId: string
  placeholder?: string
  className?: string
}

// Main DataTable props
export interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  
  // Features
  enableSorting?: boolean
  enableFiltering?: boolean
  enableColumnVisibility?: boolean
  enableRowSelection?: boolean
  enablePagination?: boolean
  
  // Filter configuration
  searchColumn?: string
  searchPlaceholder?: string
  columnFilters?: ColumnFilterConfig[]
  
  // Pagination
  defaultPageSize?: number
  pageSizeOptions?: number[]
  
  // Actions
  rowActions?: DataTableAction<TData>[]
  toolbarActions?: React.ReactNode
  
  // Callbacks
  onRowClick?: (row: TData) => void
  onSelectedRowsChange?: (rows: TData[]) => void
  
  // Styling
  className?: string
  tableClassName?: string
  minColumnWidth?: string  // Minimum width for all columns (e.g., "150px")
  density?: "compact" | "default" | "comfortable"
  rowStyle?: "default" | "zebra"
  surface?: "flat" | "surface" | "glass"

  // Fine-grained border / padding control (opt-in). border* drive the table's
  // cell grid + outer frame via the `.oob-dt` CSS vars in globals.css; the divider
  // toggles turn column / row / outer lines on or off. Setting ANY of these
  // switches the table into "managed" border mode (it takes ownership of its
  // borders); leaving them all unset keeps the stock look unchanged. Colors
  // accept any CSS value — prefer token exprs like "hsl(var(--border))" so the
  // table still re-themes with the palette.
  borderStyle?: OOBStyleProps["borderStyle"]
  borderWidth?: string
  borderColor?: string
  borderRadius?: string
  showVerticalBorders?: boolean   // column dividers (default: off)
  showHorizontalBorders?: boolean // row dividers (default: on)
  showOuterBorder?: boolean       // frame around the table (default: on)
  cellPaddingX?: string           // horizontal cell padding, e.g. "1rem"
  cellPaddingY?: string           // vertical cell padding, e.g. "0.75rem"
  style?: OOBStyleProps["style"]  // raw inline-style escape hatch on the root
  
  // Empty state
  emptyMessage?: string
}

export function DataTable<TData, TValue>({
  columns,
  data,
  enableSorting = true,
  enableFiltering = true,
  enableColumnVisibility = true,
  enableRowSelection = false,
  enablePagination = true,
  searchColumn,
  searchPlaceholder = "Search...",
  columnFilters: customColumnFilters,
  defaultPageSize = 10,
  pageSizeOptions = [10, 20, 30, 40, 50],
  rowActions,
  toolbarActions,
  onRowClick,
  onSelectedRowsChange,
  className,
  tableClassName,
  minColumnWidth = "120px",
  density = "default",
  rowStyle = "default",
  surface = "flat",
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  showVerticalBorders,
  showHorizontalBorders,
  showOuterBorder,
  cellPaddingX,
  cellPaddingY,
  style,
  emptyMessage = "No results found.",
}: DataTableProps<TData, TValue>) {
  const pageSizeLabelId = React.useId()
  const pageSizeTriggerId = `${pageSizeLabelId}-trigger`
  const [sorting, setSorting] = React.useState<SortingState>([])
  const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>([])
  const [columnVisibility, setColumnVisibility] = React.useState<VisibilityState>({})
  const [rowSelection, setRowSelection] = React.useState({})

  // Add action column if rowActions provided
  const enhancedColumns = React.useMemo(() => {
    const cols = [...columns]
    
    // Add selection column
    if (enableRowSelection) {
      cols.unshift({
        id: "select",
        header: ({ table }) => (
          <Checkbox
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && "indeterminate")
            }
            onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
            aria-label="Select all"
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label="Select row"
            onClick={(e) => e.stopPropagation()}
          />
        ),
        enableSorting: false,
        enableHiding: false,
      } as ColumnDef<TData, TValue>)
    }
    
    // Add actions column
    if (rowActions && rowActions.length > 0) {
      cols.push({
        id: "actions",
        enableHiding: false,
        cell: ({ row }) => {
          const rowData = row.original

          return (
            <DropdownMenu>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <Button
                  variant="ghost"
                  className="h-8 w-8 p-0"
                  aria-label="Open menu"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Actions</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {rowActions.map((action, index) => (
                  <React.Fragment key={index}>
                    {action.separator && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation()
                        action.onClick(rowData)
                      }}
                      className={cn(
                        action.variant === "destructive" && "text-destructive focus:text-destructive"
                      )}
                    >
                      {action.icon && <action.icon className="mr-2 h-4 w-4" />}
                      {action.label}
                    </DropdownMenuItem>
                  </React.Fragment>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        },
      } as ColumnDef<TData, TValue>)
    }
    
    return cols
  }, [columns, enableRowSelection, rowActions])

  const table = useReactTable({
    data,
    columns: enhancedColumns,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: enablePagination ? getPaginationRowModel() : undefined,
    getSortedRowModel: enableSorting ? getSortedRowModel() : undefined,
    getFilteredRowModel: enableFiltering ? getFilteredRowModel() : undefined,
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    state: {
      sorting,
      columnFilters,
      columnVisibility,
      rowSelection,
    },
    initialState: {
      pagination: {
        pageSize: defaultPageSize,
      },
    },
  })

  // Notify parent of selected rows changes
  React.useEffect(() => {
    if (onSelectedRowsChange && enableRowSelection) {
      const selectedRows = table.getFilteredSelectedRowModel().rows.map(row => row.original)
      onSelectedRowsChange(selectedRows)
    }
  }, [rowSelection, onSelectedRowsChange, enableRowSelection, table])

  const toolbarDensityClass = {
    compact: "gap-2",
    default: "gap-4",
    comfortable: "gap-5 rounded-lg bg-muted/20 p-3",
  }[density]
  const cellDensityClass = {
    compact: "py-2",
    default: "",
    comfortable: "py-4",
  }[density]
  const surfaceClass = {
    flat: "",
    surface: "rounded-xl border bg-card p-4 shadow-[var(--shadow-1)]",
    glass: "surface-glass rounded-xl p-4",
  }[surface]

  // Opt-in fine-grained border / padding control. Only when the agent sets at
  // least one of these props does the table switch into "managed" border mode
  // (taking ownership of its borders); otherwise the stock shadcn look is kept.
  const borderControlled =
    borderStyle !== undefined ||
    borderWidth !== undefined ||
    borderColor !== undefined ||
    borderRadius !== undefined ||
    showVerticalBorders !== undefined ||
    showHorizontalBorders !== undefined ||
    showOuterBorder !== undefined ||
    cellPaddingX !== undefined ||
    cellPaddingY !== undefined
  const hBorders = showHorizontalBorders ?? true
  const vBorders = showVerticalBorders ?? false
  const outerBorder = showOuterBorder ?? true
  const hasCellPad = cellPaddingX !== undefined || cellPaddingY !== undefined
  const dtVars: Record<string, string> = {}
  if (borderStyle !== undefined) dtVars["--oob-dt-border-style"] = borderStyle
  if (borderWidth !== undefined) dtVars["--oob-dt-border-width"] = borderWidth
  if (borderColor !== undefined) dtVars["--oob-dt-border-color"] = borderColor
  if (borderRadius !== undefined) dtVars["--oob-dt-radius"] = borderRadius
  if (cellPaddingY !== undefined) dtVars["--oob-dt-cell-pad-y"] = cellPaddingY
  if (cellPaddingX !== undefined) dtVars["--oob-dt-cell-pad-x"] = cellPaddingX

  return (
    <div className={cn("w-full space-y-4", surfaceClass, className)} style={style}>
      {/* Toolbar */}
      {(enableFiltering || enableColumnVisibility || toolbarActions) && (
        <div className={cn("flex items-center justify-between", toolbarDensityClass)}>
          <div className="flex flex-1 items-center space-x-2">
            {/* Search input */}
            {enableFiltering && searchColumn && (
              <Input
                placeholder={searchPlaceholder}
                value={(table.getColumn(searchColumn)?.getFilterValue() as string) ?? ""}
                onChange={(event) =>
                  table.getColumn(searchColumn)?.setFilterValue(event.target.value)
                }
                className="max-w-sm"
              />
            )}
            
            {/* Custom column filters */}
            {enableFiltering && customColumnFilters?.map((filter) => (
              <Input
                key={filter.columnId}
                placeholder={filter.placeholder || `Filter ${filter.columnId}...`}
                value={(table.getColumn(filter.columnId)?.getFilterValue() as string) ?? ""}
                onChange={(event) =>
                  table.getColumn(filter.columnId)?.setFilterValue(event.target.value)
                }
                className={cn("max-w-sm", filter.className)}
              />
            ))}
          </div>

          <div className="flex items-center space-x-2">
            {/* Custom toolbar actions */}
            {toolbarActions}
            
            {/* Column visibility toggle */}
            {enableColumnVisibility && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="ml-auto">
                    Columns <ChevronDown className="ml-2 h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {table
                    .getAllColumns()
                    .filter((column) => column.getCanHide())
                    .map((column) => {
                      return (
                        <DropdownMenuCheckboxItem
                          key={column.id}
                          className="capitalize"
                          checked={column.getIsVisible()}
                          onCheckedChange={(value) => column.toggleVisibility(!!value)}
                        >
                          {column.id}
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      )}

      {/* Table */}
      <div
        className={cn(
          "oob-dt",
          borderControlled
            ? cn(
                "oob-dt-managed",
                hBorders && "oob-dt-hborders",
                vBorders && "oob-dt-vborders",
                hasCellPad && "oob-dt-pad",
                outerBorder && "oob-dt-outer",
              )
            : "rounded-md border",
          surface !== "flat" && "table-on-neutral overflow-hidden",
        )}
        style={borderControlled ? (dtVars as React.CSSProperties) : undefined}
      >
        <Table className={tableClassName}>
          <TableHeader className={cn(surface !== "flat" && "bg-background/80 backdrop-blur")}>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const sortState = header.column.getIsSorted()
                  return (
                    <TableHead 
                      key={header.id}
                      className={cellDensityClass}
                      style={{ minWidth: minColumnWidth }}
                      aria-sort={
                        header.column.getCanSort()
                          ? sortState === "asc"
                            ? "ascending"
                            : sortState === "desc"
                              ? "descending"
                              : "none"
                          : undefined
                      }
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(
                            header.column.columnDef.header,
                            header.getContext()
                          )}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows?.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                  onClick={() => onRowClick?.(row.original)}
                  className={cn(
                    onRowClick && "cursor-pointer",
                    rowStyle === "zebra" && "even:bg-muted/30"
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell 
                      key={cell.id}
                      className={cellDensityClass}
                      style={{ minWidth: minColumnWidth }}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={enhancedColumns.length}
                  className="h-24 text-center"
                >
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {/* Pagination */}
      {enablePagination && (
        <div className="flex items-center justify-between px-2">
          <div className="flex-1 text-sm text-muted-foreground">
            {enableRowSelection && (
              <>
                {table.getFilteredSelectedRowModel().rows.length} of{" "}
                {table.getFilteredRowModel().rows.length} row(s) selected.
              </>
            )}
          </div>
          <div className="flex items-center space-x-6 lg:space-x-8">
            <div className="flex items-center space-x-2">
              <p id={pageSizeLabelId} className="text-sm font-medium">Rows per page</p>
              <Select
                value={`${table.getState().pagination.pageSize}`}
                onValueChange={(value) => {
                  table.setPageSize(Number(value))
                }}
              >
                <SelectTrigger
                  id={pageSizeTriggerId}
                  className="h-8 w-[70px]"
                  aria-labelledby={`${pageSizeLabelId} ${pageSizeTriggerId}`}
                >
                  <SelectValue placeholder={table.getState().pagination.pageSize} />
                </SelectTrigger>
                <SelectContent side="top">
                  {pageSizeOptions.map((pageSize) => (
                    <SelectItem key={pageSize} value={`${pageSize}`}>
                      {pageSize}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex w-[100px] items-center justify-center text-sm font-medium">
              Page {table.getState().pagination.pageIndex + 1} of{" "}
              {table.getPageCount()}
            </div>
            <div className="flex items-center space-x-2">
              <Button
                variant="outline"
                className="hidden h-8 w-8 p-0 lg:flex"
                onClick={() => table.setPageIndex(0)}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to first page</span>
                <ChevronsLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                className="h-8 w-8 p-0"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">Go to previous page</span>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                className="h-8 w-8 p-0"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to next page</span>
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button
                variant="outline"
                className="hidden h-8 w-8 p-0 lg:flex"
                onClick={() => table.setPageIndex(table.getPageCount() - 1)}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">Go to last page</span>
                <ChevronsRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// Utility component for sortable column headers
export function SortableHeader({
  column,
  children,
  className,
}: {
  column: any
  children: React.ReactNode
  className?: string
}) {
  return (
    <Button
      variant="ghost"
      onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
      className={cn("-ml-3 h-8", className)}
    >
      {children}
      <ArrowUpDown className="ml-2 h-4 w-4" />
    </Button>
  )
}

export default DataTable