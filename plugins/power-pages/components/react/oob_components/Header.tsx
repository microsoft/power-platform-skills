import React from "react";
import { Link, NavLink } from "react-router-dom";
import { NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuContent, NavigationMenuLink } from "@/components/ui/navigation-menu";
import { Avatar } from "@/components/ui/avatar";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, type OOBStyle } from "@/lib/utils";
import { Bell, User, Menu as MenuIcon, MoreHorizontal, ArrowRight, ExternalLink } from "lucide-react";

// Type definitions
export interface MegaMenuLink {
  label: string;
  to: string;
  description?: string;
  icon?: React.ReactNode;
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  external?: boolean;
  imageUrl?: string;
  imageAlt?: string;
}

export interface MegaMenuSection {
  title?: string;
  description?: string;
  links: MegaMenuLink[];
  layout?: "list" | "grid" | "icons";
  columnSpan?: 1 | 2 | 3 | 4;
  className?: string;
}

export interface MegaMenuFeatured {
  title: string;
  description?: string;
  imageUrl?: string;
  imageAlt?: string;
  href: string;
  cta?: { label: string; variant?: "default" | "outline" | "secondary" };
  variant?: "card" | "promo" | "stat";
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  stat?: { value: string | number; label?: string };
}

export interface MegaMenuPanel {
  sections: MegaMenuSection[];
  featured?: MegaMenuFeatured;
  footer?: React.ReactNode;
  width?: "container" | "full" | "sm" | "md" | "lg" | "xl";
  columns?: 1 | 2 | 3 | 4;
  className?: string;
}

export interface NavigationItem {
  name: string;
  to: string;
  icon?: React.ReactNode;
  badge?: string | number;
  submenu?: NavigationItem[];
  mega?: MegaMenuPanel;
  description?: string;
}

export interface LogoConfig {
  icon?: React.ReactNode;
  text: string;
  href: string;
  imageUrl?: string;
}

export interface AuthUser {
  name?: string;
  email?: string;
  avatar?: string;
  role?: string;
  [key: string]: any; // Allow additional custom fields
}

export interface CustomMenuItem {
  label: string;
  onClick?: () => void;
  href?: string;
  icon?: React.ReactNode;
  separator?: boolean;
  visible?: boolean;
}

export interface AuthConfig {
  isAuthenticated: boolean;
  user?: AuthUser;
  onLogin?: () => void;
  onLogout?: () => void;
  onSignup?: () => void;
  onSwitchRole?: (newRole: string) => void;
  loginPath?: string;
  signupPath?: string;
  profilePath?: string;
  adminPath?: string;
  availableRoles?: string[];
  customMenuItems?: CustomMenuItem[];
  showRoleSwitch?: boolean;
  showAdminLink?: boolean;
}

export interface NotificationConfig {
  enabled: boolean;
  unreadCount?: number;
  notificationPath?: string;
  onNotificationClick?: () => void;
  customIcon?: React.ReactNode;
}

export interface SearchConfig {
  enabled: boolean;
  placeholder?: string;
  onSearch?: (query: string) => void;
  searchPath?: string;
}

export interface CustomAction {
  id: string;
  icon?: React.ReactNode;
  label?: string;
  badge?: string | number;
  onClick?: () => void;
  href?: string;
}

export interface HeaderProps {
  navigation?: NavigationItem[];
  logo: LogoConfig;
  auth?: AuthConfig;
  notification?: NotificationConfig;
  search?: SearchConfig;
  customActions?: CustomAction[];
  children?: React.ReactNode; // For completely custom content
  className?: string;
  style?: OOBStyle;
  containerClassName?: string;
  sticky?: boolean;
  showMobileMenu?: boolean;
  height?: string;
  layout?: "default" | "centered" | "minimal"; // Different layout presets
  menuVariant?: "auto" | "simple" | "mega"; // auto: per-item based on .mega
  surface?: "solid" | "glass" | "floating";
}

const PANEL_WIDTH_CLASS: Record<NonNullable<MegaMenuPanel["width"]>, string> = {
  container: "w-[min(100vw-2rem,72rem)]",
  full: "w-screen max-w-[100vw]",
  sm: "w-[24rem]",
  md: "w-[36rem]",
  lg: "w-[48rem]",
  xl: "w-[60rem]",
};

function MegaMenuLinkItem({ link }: { link: MegaMenuLink }) {
  const inner = (
    <div className="flex items-start gap-3">
      {link.imageUrl ? (
        <img
          src={link.imageUrl}
          alt={link.imageAlt || ""}
          className="h-10 w-10 rounded object-cover flex-shrink-0"
        />
      ) : link.icon ? (
        <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-md bg-muted text-muted-foreground flex-shrink-0">
          {link.icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-sm">{link.label}</span>
          {link.badge ? (
            <Badge
              variant={link.badge.variant || "secondary"}
              className="text-[10px] h-4 px-1.5"
            >
              {link.badge.label}
            </Badge>
          ) : null}
          {link.external ? (
            <ExternalLink className="h-3 w-3 opacity-60" aria-hidden />
          ) : null}
        </div>
        {link.description ? (
          <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
            {link.description}
          </p>
        ) : null}
      </div>
    </div>
  );

  if (link.external) {
    return (
      <a
        href={link.to}
        target="_blank"
        rel="noopener noreferrer"
        className="block rounded-md p-2 hover:bg-accent focus:bg-accent focus:outline-none"
      >
        {inner}
      </a>
    );
  }
  return (
    <NavigationMenuLink asChild>
      <Link
        to={link.to}
        className="block rounded-md p-2 hover:bg-accent focus:bg-accent focus:outline-none"
      >
        {inner}
      </Link>
    </NavigationMenuLink>
  );
}

function MegaMenuIconTile({ link }: { link: MegaMenuLink }) {
  const content = (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-md p-3 text-center hover:bg-accent focus:bg-accent focus:outline-none">
      {link.icon ? (
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-muted text-muted-foreground">
          {link.icon}
        </span>
      ) : null}
      <span className="text-xs font-medium leading-tight">{link.label}</span>
      {link.badge ? (
        <Badge
          variant={link.badge.variant || "secondary"}
          className="text-[10px] h-4 px-1.5"
        >
          {link.badge.label}
        </Badge>
      ) : null}
    </div>
  );
  if (link.external) {
    return (
      <a
        href={link.to}
        target="_blank"
        rel="noopener noreferrer"
        className="block"
      >
        {content}
      </a>
    );
  }
  return (
    <NavigationMenuLink asChild>
      <Link to={link.to}>{content}</Link>
    </NavigationMenuLink>
  );
}

function MegaMenuFeaturedCard({ featured }: { featured: MegaMenuFeatured }) {
  const variant = featured.variant || "card";
  if (variant === "stat") {
    return (
      <NavigationMenuLink asChild>
        <Link
          to={featured.href}
          className="flex h-full flex-col justify-end rounded-md bg-gradient-to-br from-primary/10 to-primary/5 p-4 hover:from-primary/15 focus:outline-none"
        >
          {featured.stat ? (
            <div className="text-3xl font-bold tracking-tight">
              {featured.stat.value}
            </div>
          ) : null}
          {featured.stat?.label ? (
            <div className="text-xs uppercase tracking-wide text-muted-foreground">
              {featured.stat.label}
            </div>
          ) : null}
          <div className="mt-2 text-sm font-medium">{featured.title}</div>
          {featured.description ? (
            <div className="text-xs text-muted-foreground">
              {featured.description}
            </div>
          ) : null}
        </Link>
      </NavigationMenuLink>
    );
  }
  return (
    <NavigationMenuLink asChild>
      <Link
        to={featured.href}
        className={
          variant === "promo"
            ? "flex h-full flex-col overflow-hidden rounded-md bg-gradient-to-br from-primary to-primary/60 p-4 text-primary-foreground hover:opacity-90 focus:outline-none"
            : "flex h-full flex-col overflow-hidden rounded-md border border-border bg-card p-0 hover:border-primary/40 focus:outline-none"
        }
      >
        {featured.imageUrl && variant === "card" ? (
          <img
            src={featured.imageUrl}
            alt={featured.imageAlt || ""}
            className="h-28 w-full object-cover"
          />
        ) : null}
        <div className={variant === "card" ? "p-3" : "flex-1"}>
          {featured.badge ? (
            <Badge
              variant={featured.badge.variant || "secondary"}
              className="mb-2"
            >
              {featured.badge.label}
            </Badge>
          ) : null}
          <div className="text-sm font-semibold">{featured.title}</div>
          {featured.description ? (
            <p
              className={
                variant === "promo"
                  ? "mt-1 text-xs opacity-90"
                  : "mt-1 text-xs text-muted-foreground"
              }
            >
              {featured.description}
            </p>
          ) : null}
          {featured.cta ? (
            <div className="mt-3 inline-flex items-center gap-1 text-xs font-medium">
              {featured.cta.label}
              <ArrowRight className="h-3 w-3" />
            </div>
          ) : null}
        </div>
      </Link>
    </NavigationMenuLink>
  );
}

function MegaMenuSectionBlock({ section }: { section: MegaMenuSection }) {
  const layout = section.layout || "list";
  return (
    <div className={section.className}>
      {section.title ? (
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {section.title}
        </div>
      ) : null}
      {section.description ? (
        <p className="mb-2 text-xs text-muted-foreground">
          {section.description}
        </p>
      ) : null}
      {layout === "icons" ? (
        <div className="grid grid-cols-3 gap-1">
          {section.links.map((l) => (
            <MegaMenuIconTile key={l.to + l.label} link={l} />
          ))}
        </div>
      ) : layout === "grid" ? (
        <div className="grid grid-cols-2 gap-1">
          {section.links.map((l) => (
            <MegaMenuLinkItem key={l.to + l.label} link={l} />
          ))}
        </div>
      ) : (
        <ul className="space-y-0.5">
          {section.links.map((l) => (
            <li key={l.to + l.label}>
              <MegaMenuLinkItem link={l} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MegaMenuPanelView({ panel }: { panel: MegaMenuPanel }) {
  const widthClass = PANEL_WIDTH_CLASS[panel.width || "container"];
  const cols = panel.columns ?? (panel.sections.length + (panel.featured ? 1 : 0));
  return (
    <div className={`${widthClass} p-4 md:p-5 ${panel.className || ""}`}>
      <div
        className="grid gap-4 md:gap-6"
        style={{
          gridTemplateColumns: `repeat(${Math.max(1, Math.min(cols, 4))}, minmax(0, 1fr))`,
        }}
      >
        {panel.sections.map((s, i) => (
          <div
            key={i}
            className={
              s.columnSpan
                ? `md:col-span-${Math.min(s.columnSpan, 4)}`
                : undefined
            }
          >
            <MegaMenuSectionBlock section={s} />
          </div>
        ))}
        {panel.featured ? (
          <div className="md:col-span-1">
            <MegaMenuFeaturedCard featured={panel.featured} />
          </div>
        ) : null}
      </div>
      {panel.footer ? (
        <div className="mt-4 border-t border-border pt-3 text-sm">
          {panel.footer}
        </div>
      ) : null}
    </div>
  );
}

function DesktopNavItem({ item }: { item: NavigationItem }) {
  if (item.mega) {
    return (
      <NavigationMenuItem>
        <NavigationMenuTrigger className="menu-link bg-transparent">
          {item.icon}
          <span className="truncate max-w-[140px]">{item.name}</span>
          {item.badge ? (
            <Badge variant="secondary" className="ml-2 text-[10px] h-4 px-1.5">
              {item.badge}
            </Badge>
          ) : null}
        </NavigationMenuTrigger>
        <NavigationMenuContent>
          <MegaMenuPanelView panel={item.mega} />
        </NavigationMenuContent>
      </NavigationMenuItem>
    );
  }
  if (item.submenu && item.submenu.length > 0) {
    return (
      <NavigationMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="menu-link px-2 py-1 rounded">
              {item.icon}
              <span className="truncate max-w-[120px]">{item.name}</span>
              {item.badge ? (
                <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span>
              ) : null}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {item.submenu.map((sub) => (
              <DropdownMenuItem key={sub.to} asChild>
                <Link to={sub.to} className="flex items-center cursor-pointer">
                  {sub.icon}
                  <span className="truncate max-w-[200px]">{sub.name}</span>
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </NavigationMenuItem>
    );
  }
  return (
    <NavigationMenuItem>
      <NavLink
        to={item.to}
        title={item.name}
        className={({ isActive }) =>
          `menu-link px-2 py-1 rounded flex items-center ${isActive ? "underline decoration-2" : ""}`
        }
      >
        {item.icon}
        <span className="truncate max-w-[120px]">{item.name}</span>
        {item.badge ? (
          <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span>
        ) : null}
      </NavLink>
    </NavigationMenuItem>
  );
}

function MobileNavItem({ item }: { item: NavigationItem; logoText?: string }) {
  if (item.mega) {
    return (
      <Accordion type="single" collapsible className="w-full">
        <AccordionItem value={item.to + item.name} className="border-0">
          <AccordionTrigger className="menu-link px-3 py-2 rounded flex items-center hover:no-underline">
            <span className="flex items-center flex-1 text-left">
              {item.icon}
              <span className="truncate flex-1">{item.name}</span>
              {item.badge ? <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span> : null}
            </span>
          </AccordionTrigger>
          <AccordionContent>
            <div className="space-y-3 pl-2">
              {item.mega.sections.map((s, i) => (
                <div key={i}>
                  {s.title ? (
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {s.title}
                    </div>
                  ) : null}
                  <ul className="space-y-0.5">
                    {s.links.map((l) => (
                      <li key={l.to + l.label}>
                        {l.external ? (
                          <a
                            href={l.to}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="menu-link flex items-center gap-2 px-2 py-1.5 rounded text-sm"
                          >
                            {l.icon}
                            <span className="flex-1 truncate">{l.label}</span>
                            {l.badge ? (
                              <Badge variant={l.badge.variant || "secondary"} className="text-[10px] h-4 px-1.5">
                                {l.badge.label}
                              </Badge>
                            ) : null}
                            <ExternalLink className="h-3 w-3 opacity-60" aria-hidden />
                          </a>
                        ) : (
                          <Link
                            to={l.to}
                            className="menu-link flex items-center gap-2 px-2 py-1.5 rounded text-sm"
                          >
                            {l.icon}
                            <span className="flex-1 truncate">{l.label}</span>
                            {l.badge ? (
                              <Badge variant={l.badge.variant || "secondary"} className="text-[10px] h-4 px-1.5">
                                {l.badge.label}
                              </Badge>
                            ) : null}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {item.mega.featured ? (
                <Link
                  to={item.mega.featured.href}
                  className="menu-link flex items-center gap-2 px-2 py-2 rounded text-sm font-medium border border-border"
                >
                  {item.mega.featured.title}
                  <ArrowRight className="h-3 w-3 ml-auto" />
                </Link>
              ) : null}
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    );
  }
  if (item.submenu && item.submenu.length > 0) {
    return (
      <Accordion type="single" collapsible className="w-full">
        <AccordionItem value={item.to + item.name} className="border-0">
          <AccordionTrigger className="menu-link px-3 py-2 rounded flex items-center hover:no-underline">
            <span className="flex items-center flex-1 text-left">
              {item.icon}
              <span className="truncate flex-1">{item.name}</span>
              {item.badge ? <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span> : null}
            </span>
          </AccordionTrigger>
          <AccordionContent>
            <ul className="pl-3 space-y-0.5">
              {item.submenu.map((sub) => (
                <li key={sub.to}>
                  <Link
                    to={sub.to}
                    className="menu-link flex items-center gap-2 px-2 py-1.5 rounded text-sm"
                  >
                    {sub.icon}
                    <span className="flex-1 truncate">{sub.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    );
  }
  return (
    <Link
      to={item.to}
      title={item.name}
      className="menu-link flex items-center px-3 py-2 rounded"
    >
      {item.icon}
      <span className="truncate flex-1">{item.name}</span>
      {item.badge && <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span>}
    </Link>
  );
}

export default function OOBHeader({
  navigation = [],
  logo,
  auth,
  notification,
  search,
  customActions = [],
  children,
  className = "",
  style,
  containerClassName = "",
  sticky = true,
  showMobileMenu = true,
  height = "h-16",
  layout = "default",
  menuVariant = "auto",
  surface = "solid",
}: HeaderProps) {
  const [searchQuery, setSearchQuery] = React.useState("");

  // Auth handlers with safe defaults
  const handleRoleSwitch = () => {
    if (auth?.onSwitchRole && auth.user?.role && auth.availableRoles) {
      const currentIndex = auth.availableRoles.indexOf(auth.user.role);
      const nextIndex = (currentIndex + 1) % auth.availableRoles.length;
      auth.onSwitchRole(auth.availableRoles[nextIndex]);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (search?.onSearch) {
      search.onSearch(searchQuery);
    }
  };

  const UserAvatar = () => (
    <Avatar className="h-9 w-9">
      {auth?.user?.avatar ? (
        <img src={auth.user.avatar} alt={auth.user.name || "User"} className="object-cover w-full h-full" />
      ) : (
        <User className="h-5 w-5" aria-hidden="true" />
      )}
    </Avatar>
  );

  // Render custom action
  const renderCustomAction = (action: CustomAction) => {
    const buttonContent = (
      <>
        {action.icon}
        {action.badge && (
          <span className="badge-on-neutral absolute -top-1 -right-1 h-5 min-w-5 flex items-center justify-center text-xs">
            {action.badge}
          </span>
        )}
      </>
    );

    if (action.href) {
      return (
        <Link 
          key={action.id} 
          to={action.href} 
          onClick={action.onClick}
          className="btn-icon relative inline-flex items-center justify-center" 
          aria-label={action.label}
        >
          {buttonContent}
        </Link>
      );
    }

    return (
      <Button
        key={action.id} 
        type="button"
        variant="ghost"
        size="icon"
        onClick={action.onClick}
        className="btn-icon relative"
        aria-label={action.label}
      >
        {buttonContent}
      </Button>
    );
  };

  // Main content based on layout
  const renderContent = () => {
    if (children) {
      return children; // Allow complete customization
    }

    switch (layout) {
      case "centered":
        return (
          <div className="flex flex-col items-center w-full">
            {/* Logo centered at top */}
            <Link to={logo.href} className="flex items-center gap-2 mb-4">
              {logo.imageUrl ? (
                <img src={logo.imageUrl} alt={logo.text} className="h-8" />
              ) : (
                logo.icon && <span className="inline-flex items-center">{logo.icon}</span>
              )}
              <span className="font-heading text-lg">{logo.text}</span>
            </Link>
            {/* Nav centered below */}
            {navigation.length > 0 && (
              <nav className="w-full">
                <NavigationMenu>
                  <NavigationMenuList className="flex flex-wrap justify-center gap-2 sm:gap-4">
                    {navigation.map((item) => (
                      <NavigationMenuItem key={item.to}>
                        <NavLink
                          to={item.to}
                          title={item.name}
                          className={({ isActive }) =>
                            `menu-link px-2 py-1 rounded flex items-center ${isActive ? "underline decoration-2" : ""}`
                          }
                        >
                          {item.icon}
                          <span className="truncate max-w-[120px]">{item.name}</span>
                        </NavLink>
                      </NavigationMenuItem>
                    ))}
                  </NavigationMenuList>
                </NavigationMenu>
              </nav>
            )}
          </div>
        );

      case "minimal":
        return (
          <div className="flex items-center justify-between w-full">
            <Link to={logo.href} className="flex items-center gap-2">
              {logo.imageUrl ? (
                <img src={logo.imageUrl} alt={logo.text} className="h-8" />
              ) : (
                logo.icon && <span className="inline-flex items-center">{logo.icon}</span>
              )}
              <span className="font-heading text-lg">{logo.text}</span>
            </Link>
            <div className="flex items-center gap-3">
              {auth?.isAuthenticated ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={auth.onLogout}
                  className="btn-on-neutral-secondary"
                >
                  Logout
                </Button>
              ) : (
                <>
                  {auth?.loginPath && (
                    <Link to={auth.loginPath} className="btn-on-neutral-secondary">
                      Login
                    </Link>
                  )}
                  {auth?.signupPath && (
                    <Link to={auth.signupPath} className="btn-on-neutral-primary">
                      Sign Up
                    </Link>
                  )}
                </>
              )}
            </div>
          </div>
        );

      default: // "default" layout
        return (
          <>
            {/* Logo - Left */}
            <div className="flex items-center space-x-3 md:w-1/3">
              <Link to={logo.href} className="flex items-center gap-2">
                {logo.imageUrl ? (
                  <img src={logo.imageUrl} alt={logo.text} className="h-8" />
                ) : (
                  logo.icon && <span className="inline-flex items-center">{logo.icon}</span>
                )}
                <span className="font-heading text-lg">{logo.text}</span>
              </Link>
            </div>

            {/* Navigation - Center (Desktop) */}
            {navigation.length > 0 && (
            <nav className="hidden md:flex flex-1 justify-center">
                <NavigationMenu>
                  <NavigationMenuList className="flex gap-6">
                    {navigation.slice(0, 6).map((item) => {
                      const effective: NavigationItem = menuVariant === "simple"
                        ? { ...item, mega: undefined }
                        : item;
                      return (
                        <DesktopNavItem key={item.to + item.name} item={effective} />
                      );
                    })}
                    
                    {/* More dropdown for items beyond 6 */}
                    {navigation.length > 6 && (
                      <NavigationMenuItem>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="sm" className="menu-link px-2 py-1 rounded whitespace-nowrap">
                              <MoreHorizontal className="h-4 w-4 mr-1" />
                              More
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {navigation.slice(6).map((item) => (
                              <DropdownMenuItem key={item.to} asChild>
                                <Link to={item.to} title={item.name} className="flex items-center cursor-pointer">
                                  {item.icon}
                                  <span className="truncate max-w-[200px]">{item.name}</span>
                                  {item.badge && (
                                    <span className="badge-on-neutral ml-2 flex-shrink-0">{item.badge}</span>
                                  )}
                                </Link>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </NavigationMenuItem>
                    )}
                  </NavigationMenuList>
                </NavigationMenu>
            </nav>
            )}

            {/* Search (if enabled) */}
            {search?.enabled && (
              <div className="hidden lg:flex justify-center w-1/3">
                <form onSubmit={handleSearch} className="w-full max-w-sm">
                  <input
                    type="search"
                    placeholder={search.placeholder || "Search..."}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="input-on-neutral w-full"
                  />
                </form>
              </div>
            )}

            {/* Actions - Right */}
            <div className="flex justify-end items-center md:w-1/3 space-x-3">
              {/* Custom Actions */}
              {customActions.map(renderCustomAction)}

              {/* Notification */}
              {notification?.enabled && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="btn-icon relative" 
                  aria-label="Notifications"
                  onClick={notification.onNotificationClick}
                >
                  {notification.customIcon || <Bell className="h-5 w-5" />}
                  {notification.unreadCount != null && notification.unreadCount > 0 && (
                    <span className="badge-on-neutral absolute -top-1 -right-1">
                      {notification.unreadCount}
                    </span>
                  )}
                </Button>
              )}

              {/* Auth Section */}
              {auth && (
                <>
                  {auth.isAuthenticated && auth.user ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="btn-icon relative flex items-center justify-center"
                          aria-label={`Open profile menu${auth.user.name ? ` for ${auth.user.name}` : ""}`}
                        >
                          <UserAvatar />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" side="bottom">
                        {auth.user.name && (
                          <>
                            <div className="px-2 py-1.5 text-sm">
                              <div className="font-medium">{auth.user.name}</div>
                              {auth.user.email && (
                                <div className="text-xs text-muted-foreground">{auth.user.email}</div>
                              )}
                            </div>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        
                        {auth.profilePath && (
                          <DropdownMenuItem asChild>
                            <Link to={auth.profilePath} className="w-full cursor-pointer">
                              My Profile
                            </Link>
                          </DropdownMenuItem>
                        )}

                        {/* Custom menu items */}
                        {auth.customMenuItems?.map((item, index) => {
                          if (item.visible === false) return null;
                          if (item.separator) return <DropdownMenuSeparator key={index} />;
                          
                          return (
                            <DropdownMenuItem 
                              key={index}
                              onSelect={item.onClick}
                              asChild={!!item.href}
                            >
                              {item.href ? (
                                <Link to={item.href} className="w-full cursor-pointer">
                                  {item.icon}
                                  {item.label}
                                </Link>
                              ) : (
                                <div className="flex items-center gap-2">
                                  {item.icon}
                                  {item.label}
                                </div>
                              )}
                            </DropdownMenuItem>
                          );
                        })}

                        {auth.showRoleSwitch !== false && auth.onSwitchRole && auth.availableRoles && auth.availableRoles.length > 1 && (
                          <DropdownMenuItem onSelect={handleRoleSwitch}>
                            Switch Role
                          </DropdownMenuItem>
                        )}

                        {auth.showAdminLink !== false && auth.user.role === "admin" && auth.adminPath && (
                          <DropdownMenuItem asChild>
                            <Link to={auth.adminPath} className="w-full cursor-pointer">
                              Admin Dashboard
                            </Link>
                          </DropdownMenuItem>
                        )}

                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={auth.onLogout}>Logout</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <div className="hidden md:flex gap-2">
                      {auth.loginPath && (
                        <Link to={auth.loginPath} onClick={auth.onLogin} className="btn-on-neutral-secondary px-3 py-1 rounded">
                          Login
                        </Link>
                      )}
                      {auth.signupPath && (
                        <Link to={auth.signupPath} onClick={auth.onSignup} className="btn-on-neutral-primary px-3 py-1 rounded">
                          Sign Up
                        </Link>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Mobile Menu */}
              {showMobileMenu && navigation.length > 0 && (
                <div className="md:hidden">
                  <Sheet>
                    <SheetTrigger asChild>
                      <Button type="button" variant="ghost" size="icon" className="btn-icon rounded" aria-label="Open menu">
                        <MenuIcon className="h-5 w-5" />
                      </Button>
                    </SheetTrigger>
                    <SheetContent side="right" className="w-64">
                      <div className="sheet-menu p-4 flex flex-col h-full">
                      <div className="flex items-center justify-between mb-4">
                        <Link to={logo.href} className="flex items-center gap-2">
                          {logo.icon}
                          <span className="font-heading">{logo.text}</span>
                        </Link>
                      </div>

                      {/* Mobile Search */}
                      {search?.enabled && (
                        <form onSubmit={handleSearch} className="mb-4">
                          <input
                            type="search"
                            placeholder={search.placeholder || "Search..."}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="input-on-neutral w-full"
                          />
                        </form>
                      )}

                      {/* Mobile Navigation */}
                      <nav className="space-y-2">
                        {navigation.map((item) => {
                          const effective: NavigationItem = menuVariant === "simple"
                            ? { ...item, mega: undefined }
                            : item;
                          return (
                            <MobileNavItem
                              key={item.to + item.name}
                              item={effective}
                              logoText={logo.text}
                            />
                          );
                        })}

                      {/* Mobile Auth Section */}
                      {auth && (
                        <>
                        {auth.isAuthenticated && auth.user ? (
                          <>
                            <div className="border-t my-3" />
                            <div className="flex items-center gap-3">
                              <UserAvatar />
                              <div>
                                {auth.user.name && <div className="font-medium">{auth.user.name}</div>}
                                {auth.user.role && (
                                  <div className="text-sm">{auth.user.role}</div>
                                )}
                              </div>
                            </div>
                            <div className="mt-4 flex flex-col gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={auth.onLogout}
                                className="btn-on-neutral-secondary w-full"
                              >
                                Sign out
                              </Button>
                            </div>
                          </>
                        ) : (
                          <div className="mt-4 flex flex-col gap-2">
                            {auth.loginPath && (
                              <Link to={auth.loginPath} onClick={auth.onLogin} className="btn-on-neutral-secondary w-full">
                                Sign in
                              </Link>
                            )}
                            {auth.signupPath && (
                              <Link to={auth.signupPath} onClick={auth.onSignup} className="btn-on-neutral-primary w-full">
                                Register
                              </Link>
                            )}
                          </div>
                        )}
                        </>
                      )}
                      </nav>
                      <div className="mt-auto text-sm">
                        <div>© {new Date().getFullYear()} {logo.text}</div>
                      </div>
                      </div>
                    </SheetContent>
                  </Sheet>
                </div>
              )}
            </div>
          </>
        );
    }
  };

  const barClassName = cn(
    surface === "glass"
      ? "header-glass"
      : surface === "floating"
      ? "header-floating mx-auto w-[calc(100%-1.5rem)] max-w-7xl"
      : "header-default",
  );

  const barContent = (
    <div className={cn("container mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between", height, containerClassName)}>
      {renderContent()}
    </div>
  );

  if (surface === "floating") {
    return (
      <header className={cn(sticky && "sticky top-0 z-50", "pt-3", className)} style={style}>
        <div className={barClassName}>{barContent}</div>
      </header>
    );
  }

  return (
    <header className={cn(barClassName, sticky && "sticky top-0 z-50", className)} style={style}>
      {barContent}
    </header>
  );
}