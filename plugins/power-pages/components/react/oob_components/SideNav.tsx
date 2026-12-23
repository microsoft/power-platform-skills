import React from "react";
import { Link, useLocation } from "react-router-dom";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { cn, type OOBStyle } from "@/lib/utils";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Search as SearchIcon,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

export interface SideNavSubItem {
  id?: string;
  label: string;
  href?: string;
  onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  external?: boolean;
  disabled?: boolean;
}

export interface SideNavLinkItem {
  type?: "link";
  id?: string;
  label: string;
  href: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  external?: boolean;
  disabled?: boolean;
  items?: SideNavSubItem[];
  defaultOpen?: boolean;
}

export interface SideNavButtonItem {
  type: "button";
  id?: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  disabled?: boolean;
  onClick: () => void;
}

export interface SideNavGroupItem {
  type: "group";
  id?: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  items: SideNavSubItem[];
  defaultOpen?: boolean;
}

export interface SideNavSeparatorItem {
  type: "separator";
  id?: string;
}

export type SideNavItem =
  | SideNavLinkItem
  | SideNavButtonItem
  | SideNavGroupItem
  | SideNavSeparatorItem;

export interface SideNavSection {
  id?: string;
  title?: string;
  items: SideNavItem[];
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  pinBottom?: boolean;
  className?: string;
}

export interface SideNavLogo {
  text?: string;
  href?: string;
  icon?: React.ComponentType<{ className?: string }>;
  imageUrl?: string;
  imageAlt?: string;
}

export interface SideNavSearch {
  enabled?: boolean;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  onClick?: () => void;
  shortcut?: string;
}

export interface SideNavUserMenuItem {
  label: string;
  href?: string;
  onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  separator?: boolean;
}

export interface SideNavUserBlock {
  name?: string;
  email?: string;
  avatarUrl?: string;
  initials?: string;
  href?: string;
  menu?: SideNavUserMenuItem[];
  status?: "online" | "away" | "offline";
  onSignOut?: () => void;
  signOutLabel?: string;
}

export interface OOBSideNavProps {
  logo?: SideNavLogo;
  sections: SideNavSection[];

  search?: SideNavSearch;
  userBlock?: SideNavUserBlock;
  topContent?: React.ReactNode;
  bottomContent?: React.ReactNode;

  /**
   * Page content rendered to the right of the sidebar. When provided, SideNav
   * renders `<SidebarInset>{children}</SidebarInset>` as a DOM sibling of the
   * underlying `<Sidebar>`, inside the same `<SidebarProvider>`. This is the
   * canonical way to place content next to a SideNav — it makes the composite
   * a self-contained app shell (no dangling `<SidebarInset>` elsewhere in the
   * tree, no peer-CSS to wire up, no `SidebarContext` scope to worry about).
   *
   * Any `<SidebarTrigger>` placed inside `children` (e.g. in a `<Header />`)
   * automatically has access to the `SidebarContext` provided by SideNav.
   *
   * DO NOT also render a `<SidebarInset>` inside `children` — it is already
   * provided. Nesting a `<SidebarInset>` would produce a nested `<main>` and
   * break the layout.
   */
  children?: React.ReactNode;

  /**
   * Extra className applied to the `<SidebarInset>` wrapper when `children`
   * are provided. Use for page-level padding / max-width / typography (e.g.
   * `"p-6 md:p-8"`). Ignored when `children` is not provided.
   */
  insetClassName?: string;

  /**
   * Extra props forwarded to the `<SidebarInset>` `<main>` element when
   * `children` are provided. Use for `id`, `aria-labelledby`, `data-*`, etc.
   * `className` is taken from `insetClassName`, and `children` is taken from
   * the SideNav `children` prop, so both are intentionally excluded here.
   * Ignored when `children` is not provided.
   */
  insetProps?: Omit<React.ComponentProps<typeof SidebarInset>, "className" | "children">;

  pathname?: string;
  activeMatch?: "exact" | "prefix";

  collapseMode?: "none" | "icon" | "offcanvas";
  defaultCollapsed?: boolean;
  collapsed?: boolean;
  onCollapseChange?: (collapsed: boolean) => void;
  /**
   * When `true`, SideNav does NOT wrap itself in a `<SidebarProvider>`. Use this when the
   * consumer wraps their entire layout with a `<SidebarProvider>` themselves so that
   * `<SidebarTrigger>` (e.g. inside a topbar) can share the same context as the sidebar.
   * In that case, `defaultCollapsed` / `collapsed` / `onCollapseChange` become no-ops —
   * the consumer's `<SidebarProvider open=… defaultOpen=… onOpenChange=…>` controls state.
   * Default: false (the provider is rendered internally — drop-in usage).
   *
   * Tip: in most cases you do NOT need `disableProvider`. Pass `children` instead and
   * put your topbar / `<SidebarTrigger>` inside them — they will share SideNav's
   * internal provider context. `disableProvider` is the escape hatch for the rare case
   * where the topbar must live OUTSIDE the SideNav subtree.
   */
  disableProvider?: boolean;

  position?: "left" | "right";
  variant?: "sidebar" | "floating" | "inset" | "glass";
  activeIndicator?: "bar" | "pill";
  density?: "comfortable" | "compact" | "spacious";

  showSeparator?: boolean;
  showHeaderTrigger?: boolean;

  ariaLabel?: string;

  className?: string;
  style?: OOBStyle;
  headerClassName?: string;
  contentClassName?: string;
  sectionClassName?: string;
  itemClassName?: string;
  footerClassName?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isExternal(href: string | undefined): boolean {
  if (!href) return false;
  return /^(https?:|mailto:|tel:)/i.test(href);
}

function normalizePath(p: string): string {
  if (!p) return "/";
  if (p.length > 1 && p.endsWith("/")) return p.slice(0, -1);
  return p;
}

function isActivePath(
  itemHref: string | undefined,
  currentPathname: string,
  activeMatch: "exact" | "prefix"
): boolean {
  if (!itemHref) return false;
  if (isExternal(itemHref)) return false;
  const item = normalizePath(itemHref);
  const current = normalizePath(currentPathname);
  if (activeMatch === "exact" || item === "/") {
    return item === current;
  }
  if (item === current) return true;
  // Prefix match: current must start with item + "/", to avoid /docs matching /docs2
  return current.startsWith(item + "/");
}

function isAnyChildActive(
  items: SideNavSubItem[] | undefined,
  currentPathname: string,
  activeMatch: "exact" | "prefix"
): boolean {
  if (!items || items.length === 0) return false;
  return items.some((s) => isActivePath(s.href, currentPathname, activeMatch));
}

function getInitials(name?: string, fallback?: string): string {
  if (fallback && fallback.trim().length > 0) return fallback.trim();
  if (!name) return "?";
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function buildExternalProps(external: boolean | undefined) {
  if (!external) return {} as Record<string, string>;
  return { target: "_blank", rel: "noopener noreferrer" };
}

function activeIndicatorClass(
  active: boolean,
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>
): string {
  if (!active || activeIndicator !== "pill") return "";
  return "rounded-[var(--radius)] bg-primary text-primary-foreground shadow-[var(--shadow-1)] hover:bg-primary hover:text-primary-foreground data-[active=true]:bg-primary data-[active=true]:text-primary-foreground";
}

function densityItemClass(
  density: NonNullable<OOBSideNavProps["density"]>
): string {
  if (density === "compact") return "min-h-7 py-1 text-xs";
  if (density === "spacious") return "min-h-10 py-2.5";
  return "";
}

function densitySubItemClass(
  density: NonNullable<OOBSideNavProps["density"]>
): string {
  if (density === "compact") return "py-1 text-xs";
  if (density === "spacious") return "py-2";
  return "";
}

function densitySectionClass(
  density: NonNullable<OOBSideNavProps["density"]>
): string {
  if (density === "compact") return "py-1";
  if (density === "spacious") return "py-3";
  return "";
}

function readPathname(override: string | undefined, locationPath: string): string {
  if (typeof override === "string") return override;
  return locationPath;
}

// Wraps a button in an anchor or react-router Link based on href + external.
function MaybeLink({
  href,
  external,
  onClick,
  children,
  ariaLabel,
  ariaCurrent,
  className,
}: {
  href?: string;
  external?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
  ariaLabel?: string;
  ariaCurrent?: "page" | undefined;
  className?: string;
}): React.ReactElement {
  if (href && external) {
    return (
      <a
        href={href}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        className={className}
        {...buildExternalProps(external)}
        onClick={onClick}
      >
        {children}
      </a>
    );
  }
  if (href) {
    return (
      <Link
        to={href}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        className={className}
        onClick={onClick}
      >
        {children}
      </Link>
    );
  }
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      className={className}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Item renderers
// ---------------------------------------------------------------------------

function ItemBadge({
  badge,
  variant,
  ariaLabel,
}: {
  badge?: string | number;
  variant?: BadgeVariant;
  ariaLabel?: string;
}): React.ReactElement | null {
  if (badge === undefined || badge === null || badge === "") return null;
  return (
    <SidebarMenuBadge>
      <Badge
        variant={variant ?? "secondary"}
        className="px-1.5 py-0 h-4 text-[10px] leading-none"
        aria-label={ariaLabel}
      >
        {badge}
      </Badge>
    </SidebarMenuBadge>
  );
}

function SubItemRow({
  sub,
  currentPathname,
  activeMatch,
  activeIndicator,
  density,
}: {
  sub: SideNavSubItem;
  currentPathname: string;
  activeMatch: "exact" | "prefix";
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>;
  density: NonNullable<OOBSideNavProps["density"]>;
}): React.ReactElement {
  const Icon = sub.icon;
  const active = isActivePath(sub.href, currentPathname, activeMatch);
  const ariaCurrent: "page" | undefined = active ? "page" : undefined;
  const handleClick = () => sub.onClick?.();
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        asChild
        isActive={active}
        aria-disabled={sub.disabled || undefined}
        className={cn(
          densitySubItemClass(density),
          activeIndicatorClass(active, activeIndicator)
        )}
      >
        <MaybeLink
          href={sub.href}
          external={sub.external}
          onClick={sub.onClick ? handleClick : undefined}
          ariaCurrent={ariaCurrent}
          className={cn(sub.disabled && "pointer-events-none opacity-50")}
        >
          {Icon ? <Icon className="h-4 w-4" /> : null}
          <span className="truncate">{sub.label}</span>
          {sub.external ? (
            <ExternalLink className="ml-auto h-3 w-3 opacity-60" aria-hidden="true" />
          ) : null}
          {sub.badge !== undefined && sub.badge !== null && sub.badge !== "" ? (
            <Badge
              variant="secondary"
              className="ml-auto px-1.5 py-0 h-4 text-[10px] leading-none"
              aria-label={sub.badgeAriaLabel}
            >
              {sub.badge}
            </Badge>
          ) : null}
        </MaybeLink>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

function LinkItemRow({
  item,
  currentPathname,
  activeMatch,
  activeIndicator,
  density,
  itemClassName,
}: {
  item: SideNavLinkItem;
  currentPathname: string;
  activeMatch: "exact" | "prefix";
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>;
  density: NonNullable<OOBSideNavProps["density"]>;
  itemClassName?: string;
}): React.ReactElement {
  const Icon = item.icon;
  const hasChildren = !!(item.items && item.items.length > 0);
  const selfActive = isActivePath(item.href, currentPathname, activeMatch);
  const childActive = isAnyChildActive(item.items, currentPathname, activeMatch);
  const ariaCurrent: "page" | undefined = selfActive ? "page" : undefined;
  if (!hasChildren) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          asChild
          isActive={selfActive}
          tooltip={item.label}
          aria-disabled={item.disabled || undefined}
          className={cn(
            densityItemClass(density),
            activeIndicatorClass(selfActive, activeIndicator),
            itemClassName,
            item.disabled && "pointer-events-none opacity-50"
          )}
        >
          <MaybeLink href={item.href} external={item.external} ariaCurrent={ariaCurrent}>
            {Icon ? <Icon className="h-4 w-4" /> : null}
            <span className="truncate">{item.label}</span>
            {item.external ? (
              <ExternalLink
                className="ml-auto h-3 w-3 opacity-60"
                aria-hidden="true"
              />
            ) : null}
          </MaybeLink>
        </SidebarMenuButton>
        <ItemBadge
          badge={item.badge}
          variant={item.badgeVariant}
          ariaLabel={item.badgeAriaLabel}
        />
      </SidebarMenuItem>
    );
  }

  // With children: parent renders as a collapsible disclosure.
  // If the parent itself has an href, it's still navigable; the chevron toggles children.
  const initialOpen = item.defaultOpen ?? childActive ?? false;
  return (
    <Collapsible defaultOpen={initialOpen} className="group/collapsible">
      <SidebarMenuItem>
        {item.href ? (
          <SidebarMenuButton
            asChild
            isActive={selfActive}
            tooltip={item.label}
            className={cn(
              densityItemClass(density),
              activeIndicatorClass(selfActive, activeIndicator),
              itemClassName
            )}
          >
            <MaybeLink href={item.href} external={item.external} ariaCurrent={ariaCurrent}>
              {Icon ? <Icon className="h-4 w-4" /> : null}
              <span className="truncate">{item.label}</span>
            </MaybeLink>
          </SidebarMenuButton>
        ) : (
          <CollapsibleTrigger asChild>
            <SidebarMenuButton
              tooltip={item.label}
              className={cn(densityItemClass(density), itemClassName)}
            >
              {Icon ? <Icon className="h-4 w-4" /> : null}
              <span className="truncate">{item.label}</span>
              <ChevronRight
                className="ml-auto h-4 w-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90"
                aria-hidden="true"
              />
            </SidebarMenuButton>
          </CollapsibleTrigger>
        )}
        {item.href ? (
          <CollapsibleTrigger asChild>
            <button
              type="button"
              aria-label={`Toggle ${item.label} subitems`}
              className="absolute right-1 top-1.5 flex h-6 w-6 items-center justify-center rounded-md text-sidebar-foreground/70 transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden group-data-[state=open]/collapsible:rotate-90"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </CollapsibleTrigger>
        ) : null}
        <ItemBadge
          badge={item.badge}
          variant={item.badgeVariant}
          ariaLabel={item.badgeAriaLabel}
        />
        <CollapsibleContent>
          <SidebarMenuSub>
            {(item.items ?? []).map((sub, idx) => (
              <SubItemRow
                key={sub.id ?? sub.href ?? sub.label ?? String(idx)}
                sub={sub}
                currentPathname={currentPathname}
                activeMatch={activeMatch}
                activeIndicator={activeIndicator}
                density={density}
              />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

function ButtonItemRow({
  item,
  density,
  itemClassName,
}: {
  item: SideNavButtonItem;
  density: NonNullable<OOBSideNavProps["density"]>;
  itemClassName?: string;
}): React.ReactElement {
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip={item.label}
        onClick={item.onClick}
        disabled={item.disabled}
        className={cn(densityItemClass(density), itemClassName)}
      >
        {Icon ? <Icon className="h-4 w-4" /> : null}
        <span className="truncate">{item.label}</span>
      </SidebarMenuButton>
      <ItemBadge
        badge={item.badge}
        variant={item.badgeVariant}
        ariaLabel={item.badgeAriaLabel}
      />
    </SidebarMenuItem>
  );
}

function GroupItemRow({
  item,
  currentPathname,
  activeMatch,
  activeIndicator,
  density,
  itemClassName,
}: {
  item: SideNavGroupItem;
  currentPathname: string;
  activeMatch: "exact" | "prefix";
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>;
  density: NonNullable<OOBSideNavProps["density"]>;
  itemClassName?: string;
}): React.ReactElement {
  const Icon = item.icon;
  const childActive = isAnyChildActive(item.items, currentPathname, activeMatch);
  const initialOpen = item.defaultOpen ?? childActive;
  return (
    <Collapsible defaultOpen={initialOpen} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            tooltip={item.label}
            className={cn(densityItemClass(density), itemClassName)}
          >
            {Icon ? <Icon className="h-4 w-4" /> : null}
            <span className="truncate">{item.label}</span>
            <ChevronRight
              className="ml-auto h-4 w-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90"
              aria-hidden="true"
            />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {item.items.map((sub, idx) => (
              <SubItemRow
                key={sub.id ?? sub.href ?? sub.label ?? String(idx)}
                sub={sub}
                currentPathname={currentPathname}
                activeMatch={activeMatch}
                activeIndicator={activeIndicator}
                density={density}
              />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

function SeparatorItemRow(): React.ReactElement {
  return (
    <li className="my-1 list-none px-2" role="none">
      <SidebarSeparator className="my-0" />
    </li>
  );
}

function ItemRow({
  item,
  currentPathname,
  activeMatch,
  activeIndicator,
  density,
  itemClassName,
}: {
  item: SideNavItem;
  currentPathname: string;
  activeMatch: "exact" | "prefix";
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>;
  density: NonNullable<OOBSideNavProps["density"]>;
  itemClassName?: string;
}): React.ReactElement {
  if ((item as SideNavSeparatorItem).type === "separator") {
    return <SeparatorItemRow />;
  }
  if ((item as SideNavButtonItem).type === "button") {
    return (
      <ButtonItemRow
        item={item as SideNavButtonItem}
        density={density}
        itemClassName={itemClassName}
      />
    );
  }
  if ((item as SideNavGroupItem).type === "group") {
    return (
      <GroupItemRow
        item={item as SideNavGroupItem}
        currentPathname={currentPathname}
        activeMatch={activeMatch}
        activeIndicator={activeIndicator}
        density={density}
        itemClassName={itemClassName}
      />
    );
  }
  return (
    <LinkItemRow
      item={item as SideNavLinkItem}
      currentPathname={currentPathname}
      activeMatch={activeMatch}
      activeIndicator={activeIndicator}
      density={density}
      itemClassName={itemClassName}
    />
  );
}

// ---------------------------------------------------------------------------
// Section renderer
// ---------------------------------------------------------------------------

function SectionRow({
  section,
  currentPathname,
  activeMatch,
  activeIndicator,
  density,
  itemClassName,
  sectionClassName,
}: {
  section: SideNavSection;
  currentPathname: string;
  activeMatch: "exact" | "prefix";
  activeIndicator: NonNullable<OOBSideNavProps["activeIndicator"]>;
  density: NonNullable<OOBSideNavProps["density"]>;
  itemClassName?: string;
  sectionClassName?: string;
}): React.ReactElement {
  const [collapsed, setCollapsed] = React.useState(
    section.defaultCollapsed ?? false
  );
  const groupBody = (
    <SidebarGroupContent>
      <SidebarMenu>
        {section.items.map((item, idx) => {
          const key = (() => {
            if ((item as SideNavSeparatorItem).type === "separator") {
              return `sep-${(item as SideNavSeparatorItem).id ?? idx}`;
            }
            const named = item as SideNavLinkItem | SideNavButtonItem | SideNavGroupItem;
            return named.id ?? (named as SideNavLinkItem).href ?? named.label ?? String(idx);
          })();
          return (
            <ItemRow
              key={key}
              item={item}
              currentPathname={currentPathname}
              activeMatch={activeMatch}
              activeIndicator={activeIndicator}
              density={density}
              itemClassName={itemClassName}
            />
          );
        })}
      </SidebarMenu>
    </SidebarGroupContent>
  );

  if (section.collapsible) {
    return (
      <SidebarGroup
        className={cn(densitySectionClass(density), sectionClassName, section.className)}
      >
        {section.title ? (
          <Collapsible
            open={!collapsed}
            onOpenChange={(open) => setCollapsed(!open)}
            className="group/section"
          >
            <CollapsibleTrigger asChild>
              <SidebarGroupLabel
                asChild
                className="cursor-pointer hover:text-sidebar-foreground"
              >
                <button
                  type="button"
                  className="flex w-full items-center justify-between"
                  aria-expanded={!collapsed}
                >
                  <span className="truncate">{section.title}</span>
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 transition-transform duration-200",
                      collapsed && "-rotate-90"
                    )}
                    aria-hidden="true"
                  />
                </button>
              </SidebarGroupLabel>
            </CollapsibleTrigger>
            <CollapsibleContent>{groupBody}</CollapsibleContent>
          </Collapsible>
        ) : (
          groupBody
        )}
      </SidebarGroup>
    );
  }

  return (
    <SidebarGroup
      className={cn(densitySectionClass(density), sectionClassName, section.className)}
    >
      {section.title ? <SidebarGroupLabel>{section.title}</SidebarGroupLabel> : null}
      {groupBody}
    </SidebarGroup>
  );
}

// ---------------------------------------------------------------------------
// Logo / Search / UserBlock chrome
// ---------------------------------------------------------------------------

function LogoBlock({
  logo,
}: {
  logo: SideNavLogo | undefined;
}): React.ReactElement | null {
  if (!logo) return null;
  const Icon = logo.icon;
  const inner = (
    <div className="flex items-center gap-2 min-w-0">
      {logo.imageUrl ? (
        <img
          src={logo.imageUrl}
          alt={logo.imageAlt ?? logo.text ?? ""}
          className="h-7 w-7 rounded object-cover shrink-0"
        />
      ) : Icon ? (
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground shrink-0">
          <Icon className="h-4 w-4" />
        </span>
      ) : null}
      {logo.text ? (
        <span className="font-semibold text-sm truncate group-data-[collapsible=icon]:hidden">
          {logo.text}
        </span>
      ) : null}
    </div>
  );
  if (logo.href) {
    return (
      <Link
        to={logo.href}
        className="flex items-center min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring rounded-md"
      >
        {inner}
      </Link>
    );
  }
  return inner;
}

function SearchBlock({
  search,
}: {
  search: SideNavSearch | undefined;
}): React.ReactElement | null {
  if (!search || search.enabled === false) return null;
  const placeholder = search.placeholder ?? "Search…";
  if (search.onClick) {
    return (
      <button
        type="button"
        onClick={search.onClick}
        className="flex w-full items-center gap-2 rounded-md border border-sidebar-border bg-sidebar-accent/40 px-3 h-8 text-xs text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors group-data-[collapsible=icon]:hidden"
      >
        <SearchIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate text-left flex-1">{placeholder}</span>
        {search.shortcut ? (
          <kbd className="ml-auto pointer-events-none hidden md:inline-flex h-5 select-none items-center gap-1 rounded border border-sidebar-border bg-sidebar px-1.5 font-mono text-[10px] font-medium text-sidebar-foreground/60">
            {search.shortcut}
          </kbd>
        ) : null}
      </button>
    );
  }
  return (
    <div className="relative group-data-[collapsible=icon]:hidden">
      <SearchIcon
        className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-sidebar-foreground/60 pointer-events-none"
        aria-hidden="true"
      />
      <SidebarInput
        type="search"
        placeholder={placeholder}
        value={search.value}
        onChange={(e) => search.onChange?.((e.target as HTMLInputElement).value)}
        className="pl-8 h-8 text-xs"
        aria-label={placeholder}
      />
    </div>
  );
}

function UserBlock({
  user,
}: {
  user: SideNavUserBlock | undefined;
}): React.ReactElement | null {
  if (!user) return null;
  const initials = getInitials(user.name, user.initials);
  const statusColor =
    user.status === "online"
      ? "bg-emerald-500"
      : user.status === "away"
      ? "bg-amber-500"
      : user.status === "offline"
      ? "bg-zinc-400"
      : null;

  const avatarBlock = (
    <div className="relative shrink-0">
      <Avatar className="h-7 w-7">
        {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt={user.name ?? ""} /> : null}
        <AvatarFallback className="text-[10px] font-medium">{initials}</AvatarFallback>
      </Avatar>
      {statusColor ? (
        <span
          aria-hidden="true"
          className={cn(
            "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-sidebar",
            statusColor
          )}
        />
      ) : null}
    </div>
  );

  const labelBlock = (
    <div className="flex flex-col min-w-0 group-data-[collapsible=icon]:hidden">
      {user.name ? (
        <span className="text-xs font-medium truncate leading-tight">{user.name}</span>
      ) : null}
      {user.email ? (
        <span className="text-[11px] text-sidebar-foreground/60 truncate leading-tight">
          {user.email}
        </span>
      ) : null}
    </div>
  );

  const inner = (
    <div className="flex items-center gap-2 min-w-0 w-full">
      {avatarBlock}
      {labelBlock}
    </div>
  );

  const hasMenu = !!(user.menu && user.menu.length > 0) || !!user.onSignOut;

  if (hasMenu) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex items-center gap-2 w-full rounded-md p-1.5 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            aria-label={user.name ? `Account menu for ${user.name}` : "Account menu"}
          >
            {inner}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="end" className="min-w-56">
          {(user.menu ?? []).map((m, idx) => {
            if (m.separator) {
              return <DropdownMenuSeparator key={`sep-${idx}`} />;
            }
            const Icon = m.icon;
            const handleClick = m.onClick ? () => m.onClick?.() : undefined;
            const inside = (
              <>
                {Icon ? <Icon className="mr-2 h-4 w-4" /> : null}
                <span>{m.label}</span>
              </>
            );
            if (m.href) {
              return (
                <DropdownMenuItem key={m.label + idx} asChild>
                  <Link to={m.href} onClick={handleClick}>
                    {inside}
                  </Link>
                </DropdownMenuItem>
              );
            }
            return (
              <DropdownMenuItem key={m.label + idx} onClick={handleClick}>
                {inside}
              </DropdownMenuItem>
            );
          })}
          {user.onSignOut ? (
            <>
              {user.menu && user.menu.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onClick={user.onSignOut}>
                {user.signOutLabel ?? "Sign out"}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  if (user.href) {
    return (
      <Link
        to={user.href}
        className="flex items-center gap-2 w-full rounded-md p-1.5 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        {inner}
      </Link>
    );
  }

  return <div className="flex items-center gap-2 w-full p-1.5">{inner}</div>;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const OOBSideNav: React.FC<OOBSideNavProps> = ({
  logo,
  sections,
  search,
  userBlock,
  topContent,
  bottomContent,
  children,
  insetClassName,
  insetProps,
  pathname,
  activeMatch = "prefix",
  collapseMode = "icon",
  defaultCollapsed = false,
  collapsed,
  onCollapseChange,
  disableProvider = false,
  position = "left",
  variant = "sidebar",
  activeIndicator = "bar",
  density = "comfortable",
  showSeparator = true,
  showHeaderTrigger = true,
  ariaLabel = "Site navigation",
  className,
  style,
  headerClassName,
  contentClassName,
  sectionClassName,
  itemClassName,
  footerClassName,
}) => {
  const location = useLocation();
  const currentPathname = readPathname(pathname, location.pathname);
  const isGlass = variant === "glass";
  const sidebarVariant = isGlass ? "floating" : variant;

  const topSections = sections.filter((s) => !s.pinBottom);
  const bottomSections = sections.filter((s) => !!s.pinBottom);
  const hasFooterContent =
    bottomSections.length > 0 || !!bottomContent || !!userBlock;

  const sidebarTree = (
    <Sidebar
      side={position}
      variant={sidebarVariant}
      collapsible={collapseMode}
      className={cn(isGlass && "surface-glass shadow-[var(--shadow-3)]", className)}
      style={disableProvider ? style : undefined}
      aria-label={ariaLabel}
    >
      {logo || (collapseMode !== "none" && showHeaderTrigger) || search || topContent ? (
        <SidebarHeader className={cn("min-h-0 shrink-0 gap-2", headerClassName)}>
          {logo || (collapseMode !== "none" && showHeaderTrigger) ? (
            <div className="flex items-center justify-between gap-2">
              <LogoBlock logo={logo} />
              {collapseMode !== "none" && showHeaderTrigger ? (
                <SidebarTrigger className="ml-auto group-data-[collapsible=icon]:hidden" />
              ) : null}
            </div>
          ) : null}
          <SearchBlock search={search} />
          {topContent}
        </SidebarHeader>
      ) : null}

      <SidebarContent className={cn("min-h-0 overflow-y-auto", contentClassName)}>
        {topSections.map((section, idx) => {
          const key = section.id ?? section.title ?? `section-${idx}`;
          return (
            <React.Fragment key={key}>
              {showSeparator && idx > 0 ? <SidebarSeparator /> : null}
              <SectionRow
                section={section}
                currentPathname={currentPathname}
                activeMatch={activeMatch}
                activeIndicator={activeIndicator}
                density={density}
                itemClassName={itemClassName}
                sectionClassName={sectionClassName}
              />
            </React.Fragment>
          );
        })}
      </SidebarContent>

      {hasFooterContent ? (
        <SidebarFooter className={cn("min-h-0 shrink-0", footerClassName)}>
          {bottomSections.map((section, idx) => {
            const key = section.id ?? section.title ?? `footer-section-${idx}`;
            return (
              <SectionRow
                key={key}
                section={section}
                currentPathname={currentPathname}
                activeMatch={activeMatch}
                activeIndicator={activeIndicator}
                density={density}
                itemClassName={itemClassName}
                sectionClassName={sectionClassName}
              />
            );
          })}
          {bottomContent}
          <UserBlock user={userBlock} />
        </SidebarFooter>
      ) : null}
    </Sidebar>
  );

  if (disableProvider) {
    return children !== undefined ? (
      <>
        {sidebarTree}
        <SidebarInset className={insetClassName} {...insetProps}>
          {children}
        </SidebarInset>
      </>
    ) : (
      sidebarTree
    );
  }

  // Wrap in a SidebarProvider so the consumer can drop SideNav in directly without
  // having to manage the provider themselves. Inverts the collapsed -> open mapping.
  const open = collapsed === undefined ? undefined : !collapsed;
  const handleOpenChange = onCollapseChange
    ? (next: boolean) => onCollapseChange(!next)
    : undefined;
  return (
    <SidebarProvider
      defaultOpen={!defaultCollapsed}
      open={open}
      onOpenChange={handleOpenChange}
      style={style}
    >
      {sidebarTree}
      {children !== undefined ? (
        <SidebarInset className={insetClassName} {...insetProps}>
          {children}
        </SidebarInset>
      ) : null}
    </SidebarProvider>
  );
};

OOBSideNav.displayName = "OOBSideNav";

// Map collapseMode -> initial open state (true = expanded). Used by the
// SidebarProvider's `defaultOpen` when the consumer wraps the app.
export function sidenavInitialOpen(defaultCollapsed?: boolean): boolean {
  return !defaultCollapsed;
}

export default OOBSideNav;
