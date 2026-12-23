# Power Pages OOB Composite Index

> **Internal source of truth — the agent does not read this file directly.** Phase 3 reads `OOB_PICKER.md` (decision table). Phase 5 invokes `scripts/get-oob-detail.js <Composite>` to extract one composite's prop block + usage snippet + a11y notes at a time. Every public prop the composite accepts is documented here and reachable through that script.

This file carries the complete prop surface, a minimal usage example, and a11y notes for every one of the **30 OOB composites** under `react/oob_components/`.

> **Do not read or grep `react/oob_components/<Name>.tsx` for API detail.** This index is authoritative. Every exported prop the composite accepts is documented here. If a prop you need to use is not listed below, it does not exist — pick a different composite or fall back to a generative component.

Pick a composite by **name only** (no variants). The composite's own runtime props drive layout / behaviour. Imports always use the default export from `@/components/oob/<Composite>`.

## Quick-reference table (also see `OOB_PICKER.md`)

This is a thicker version of the picker table — kept here for the script's `--full` slice. The agent reads `OOB_PICKER.md` (shorter "use when / avoid when" framing) during Phase 3, not this section.

| Composite | When to use | shadcn primitives pulled in |
|---|---|---|
| [`Form`](#form) | Multi-field forms (contact, signup, profile, settings) and 2–N step wizards. Single-step (`fields[]`) **or** multi-step (`steps[]`) with built-in validation, progress bar, and review step. | badge, button, calendar, card, checkbox, input, label, popover, progress, radio-group, select, slider, textarea |
| [`LoginForm`](#loginform) | Generic inline sign-in form embedded inside a page section (not full-page). | button, checkbox, input, label, separator |
| [`CenteredLoginForm`](#centeredloginform) | Full-page centered sign-in / sign-up with tabs. Use for dedicated `/login` pages. | button, card, checkbox, input, label, separator, tabs |
| [`SimpleCenteredLoginForm`](#simplecenteredloginform) | Minimal centered login card (fewer chrome elements than `CenteredLoginForm`). | button, card, checkbox, input, label, separator, tabs |
| [`SplitLoginForm`](#splitloginform) | Two-column login page (marketing image left, form right). | button, card, checkbox, input, label, separator, tabs |
| [`Header`](#header) | Site-wide top navigation with desktop dropdown menu and mobile sheet. | avatar, dropdown-menu, navigation-menu, sheet |
| [`SideNav`](#sidenav) | Vertical app-shell sidebar (admin / dashboard / SaaS / docs) with sections, icons, optional sub-items, badges, active-route indicator, optional logo / search / user-block, and an icon-collapse mode. Drop-in: wraps its own `<SidebarProvider>` by default. | avatar, badge, button, collapsible, dropdown-menu, sidebar (which itself pulls sheet, tooltip, input, separator, skeleton) |
| [`Tabs`](#tabs) | Tabbed content container with optional badge counts and a mobile dropdown fallback. | badge, button, dropdown-menu, skeleton, tabs |
| [`Carousel`](#carousel) | Horizontal scroller for hero slides, testimonials, or featured items. | carousel |
| [`FeatureCard`](#featurecard) | General-purpose card with title, description, icon, optional badge, progress, status, image, and menu / action buttons. | badge, button, card, dropdown-menu, progress, skeleton, tooltip |
| [`Grid`](#grid) | Responsive card grid (1–6 columns) with skeleton loading. Use for catalog / gallery layouts where each cell renders a `FeatureCard`-style card. | card, skeleton |
| [`CatalogView`](#catalogview) | Searchable, filterable product / item catalog. Combines search + filter chips + grid-or-list of cards with optional comparison. | badge, button, checkbox, dialog, input, select |
| [`ItemList`](#itemlist) | Vertical list of items with checkboxes, badges, and inline actions (delete / edit / move). Use for task lists, inbox-style UI, notifications, files. | badge, button, checkbox, input, item, select |
| [`DataTable`](#datatable) | Tabular data with sortable columns, multi-select, column visibility, search, and row actions. The general-purpose table for record list pages. | badge, button, checkbox, dropdown-menu, input, select, table |
| [`DetailView`](#detailview) | Single-record detail page with hero header + tabbed sections + sidebar metadata + optional related items. | badge, separator (+ transitively: tabs from `Tabs`, card from `FeatureCard`) |
| [`ListDetailSplit`](#listdetailsplit) | Master-detail split layout (record list left, detail pane right). Use for inbox-style record browsing. | button (+ transitively: ItemList's primitives) |
| [`ComparisonView`](#comparisonview) | Side-by-side comparison matrix (plans, features, products). | badge, button |
| [`Footer`](#footer) | Site-wide footer with link columns, legal/social, copyright, and optional newsletter. | button, input, label, separator |
| [`PageHeader`](#pageheader) | Per-page chrome: breadcrumbs + title + badge + meta + actions, optional inline tabs. | badge, separator |
| [`HeroSection`](#herosection) | Top-of-page hero for landing / marketing / dashboard-overview pages with eyebrow, CTAs, image, announcement, stats. | badge, button |
| [`StatsRow`](#statsrow) | KPI / metric tiles row (label, value, trend, progress, badge, icon). | badge, card, progress, skeleton |
| [`EmptyState`](#emptystate) | Friendly placeholder for empty lists / search results / panes with optional CTAs. | button, card |
| [`ErrorPage`](#errorpage) | Full-page error route (404 / 403 / 500 / 503 / maintenance / offline) with home / back / retry actions. | button |
| [`FAQAccordion`](#faqaccordion) | Frequently-asked-questions list with optional search, category chips, and "was this helpful?" prompt. | accordion, badge, button, input |
| [`Banner`](#banner) | Notice strip: info / success / warning / error / promo / announcement, or **consent** (cookie banner with optional granular toggles and persistence). Inline / page-top / sticky placements. | alert, button, checkbox, dialog, separator |
| [`Timeline`](#timeline) | Chronological list (vertical or horizontal): release notes, history, audit log, status. Per-item status drives accent + icon; optional groupBy. | badge, button, card, separator, skeleton |
| [`QueryBar`](#querybar) | Multi-field horizontal search / booking / filter bar — each cell can be text, combobox, date, daterange, number, stepper, passengers, toggle, or custom. Supports multi-mode tabs. | badge, button, calendar, command, input, label, popover, select, separator, tabs, toggle-group |
| [`Charts`](#charts) | Data chart wrapper for line, bar (vertical or horizontal), area, pie, donut, radar, scatter, radial, sparkline, or composed (combo). Theme-aware colors via `--chart-1`…`--chart-5`; responsive; loading skeleton + empty state + tooltip + legend; optional Card chrome with title / description / trend / actions / footer. | card, skeleton (+ recharts primitives via `chart`) |
| [`NLSearchBar`](#nlsearchbar) | Inline search input with an async-fetched suggestion dropdown (command-palette style); supports natural-language querying with filter-tag chips. | — |
| [`SummaryControl`](#summarycontrol) | Insights / dashboard panel that pairs bar / line / pie charts with an AI-style summary write-up (analytics overview, report "key takeaways"). | — |

---

## Composite API reference (Phase 5)

Each section below is **the complete API the agent needs** to write a page that uses the composite. The TS prop block is copy-pasted verbatim from the composite source. The usage snippet is the minimal correct invocation. The a11y notes call out what the composite handles internally vs what the consumer must supply.

### Form

Default export: `import Form from "@/components/oob/Form";`

```ts
type FieldType =
  | "text" | "email" | "password" | "number" | "tel" | "url"
  | "textarea" | "select" | "checkbox" | "radio" | "date" | "file"
  | "range" | "color" | "time" | "datetime-local";

interface FieldOption { value: string | number; label: string; disabled?: boolean; }

interface FormField {
  id: string;                       // REQUIRED, must be unique within the form
  type: FieldType;
  label: string;                    // REQUIRED, rendered via <label htmlFor={id}>
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  description?: string;
  error?: string;
  value?: any;
  options?: FieldOption[];          // for type: "select" | "radio"
  multiple?: boolean;               // for type: "select" | "file"
  min?: number | string; max?: number | string; step?: number;
  pattern?: string; maxLength?: number;
  rows?: number;                    // for type: "textarea"
  accept?: string;                  // for type: "file"
  calendarProps?: { mode?: "single" | "multiple" | "range"; disabled?: (d: Date) => boolean; fromDate?: Date; toDate?: Date; numberOfMonths?: number; showOutsideDays?: boolean };
  dateFormat?: string;              // default "PPP"
  useCalendarPicker?: boolean;
  validator?: (value: any) => string | null;
  dependencies?: string[];
  showIf?: (formData: Record<string, any>) => boolean;
  renderCustom?: (field: FormField, value: any, onChange: (v: any) => void) => React.ReactNode;
}

interface FormStep {
  id: string;
  title: string;
  description?: string;
  fields: FormField[];
  validator?: (stepData: Record<string, any>, allData: Record<string, any>) => Record<string, string>;
  requiredFields?: string[];
  renderCustom?: (step: FormStep, fields: React.ReactNode[]) => React.ReactNode;
}

interface FormAction {
  label: string;
  type?: "submit" | "button" | "reset";
  variant?: "primary" | "secondary" | "outline" | "destructive";
  onClick?: (formData: Record<string, any>, currentStep?: number) => void;
  disabled?: boolean | ((formData: Record<string, any>) => boolean);
  loading?: boolean;
  icon?: React.ReactNode;
}

interface OOBFormProps {
  title?: string;
  description?: string;
  fields?: FormField[];             // for single-step forms
  steps?: FormStep[];               // for multi-step wizards; supply EITHER fields OR steps
  currentStep?: number;             // controlled step index (pair with onStepChange)
  onStepChange?: (step: number) => void;
  showReviewStep?: boolean;         // default true; auto-injects a review step
  initialData?: Record<string, any>;
  onSubmit: (data: Record<string, any>) => void | Promise<void>;   // REQUIRED
  onChange?: (data: Record<string, any>) => void;
  onValidate?: (data: Record<string, any>) => Record<string, string>;
  showProgress?: boolean;
  showStepNumbers?: boolean;        // default true
  actions?: FormAction[];           // override the default Submit / Next / Back buttons
  className?: string; cardClassName?: string; headerClassName?: string; contentClassName?: string; footerClassName?: string;
  layout?: "single-column" | "two-column" | "auto";
  sectionType?: "neutral" | "branded" | "hero" | "cta" | "accent" | "muted";
  loading?: boolean; disabled?: boolean;
  validateOnChange?: boolean;       // default false
  validateOnBlur?: boolean;         // default true
  successMessage?: string; errorMessage?: string;
  renderHeader?: (title?: string, description?: string) => React.ReactNode;
  renderFooter?: (actions: FormAction[], currentStep?: number, totalSteps?: number) => React.ReactNode;
  surface?: "default" | "glass" | "elevated";
  fieldReveal?: boolean;
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<section className="section-neutral w-full py-16">
  <Form
    title="Contact us"
    fields={[
      { id: "name",    type: "text",     label: "Full name", required: true },
      { id: "email",   type: "email",    label: "Email",     required: true },
      { id: "message", type: "textarea", label: "Message",   required: true, rows: 4 },
    ]}
    onSubmit={async (data) => { console.log(data); }}
  />
</section>
```

**Variants:** `surface` sets the form card; other props independent.
- `surface`: `default` · `glass` (translucent blurred card) · `elevated` (stronger shadow)
- `fieldReveal`: staggered field/step reveal on initial load
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** internally renders `<label htmlFor={field.id}>` paired with `<input id={field.id}>` — **no extra label wiring is needed from the consumer**. Each `FormField.id` MUST be unique within the form. Validation errors are announced via `role="alert"` on the description text below the field.

---

### LoginForm

Default export: `import LoginForm from "@/components/oob/LoginForm";`

```ts
interface LoginFormProps {
  title?: string;                   // default "Login to your account"
  subtitle?: string;
  loginButtonText?: string;         // default "Login"
  registerButtonText?: string;      // default "Create account"
  showSocialLogin?: boolean;        // default true
  socialProvider?: { name: string; icon: React.ReactNode; onClick: () => void };
  onLoginSubmit?: (data: { email: string; password: string }) => void;
  onRegisterSubmit?: (data: {
    fullName: string; username: string; email: string; password: string;
    confirmPassword: string; address?: string; agreeToTerms: boolean;
  }) => void;
  showForgotPassword?: boolean;     // default true
  forgotPasswordUrl?: string;       // default "#"
  termsUrl?: string;                // default "/terms"
  privacyUrl?: string;              // default "/privacy"
  showAddressField?: boolean;       // default true
  defaultTab?: "signin" | "register";
  surface?: "default" | "glass";
  socialStyle?: "icon" | "pill";
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<LoginForm
  onLoginSubmit={({ email, password }) => signIn(email, password)}
  onRegisterSubmit={(form) => register(form)}
/>
```

**Variants:**
- `surface`: `default` · `glass`
- `socialStyle`: `icon` (outline) · `pill` (soft rounded button)
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** all inputs are labelled internally. Note this is an inline (in-page) login — for dedicated `/login` pages, prefer `CenteredLoginForm` or `SplitLoginForm`.

---

### CenteredLoginForm

Default export: `import CenteredLoginForm from "@/components/oob/CenteredLoginForm";`

```ts
interface CenteredLoginFormProps {
  title?: string;                   // default "Welcome back"
  subtitle?: string;
  logo?: React.ReactNode;
  showLogo?: boolean;               // default true
  loginButtonText?: string;         // default "Login"
  registerButtonText?: string;      // default "Create account"
  socialProviders?: Array<{ name: string; icon: React.ReactNode; onClick: () => void }>;
  onLoginSubmit?: (data: { email: string; password: string }) => void;
  onRegisterSubmit?: (data: {
    fullName: string; username: string; email: string; password: string;
    confirmPassword: string; address?: string; agreeToTerms: boolean;
  }) => void;
  showForgotPassword?: boolean;     // default true
  forgotPasswordUrl?: string;       // default "#"
  termsUrl?: string;                // default "/terms"
  privacyUrl?: string;              // default "/privacy"
  showAddressField?: boolean;       // default true
  defaultTab?: string;              // default "signin"
  cardClassName?: string;
  surface?: "default" | "glass";
  background?: "none" | "glow";
  image?: { src: string; alt: string; position?: "background"; overlay?: "scrim" | "gradient" | "bottom" };  // brand photo behind a centered frosted card (card auto-switches to glass)
  headerAccent?: "none" | "gradient";
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<CenteredLoginForm
  title="Sign in to Contoso Portal"
  onLoginSubmit={({ email, password }) => signIn(email, password)}
  onRegisterSubmit={(form) => register(form)}
/>
```

**Variants:**
- `surface`: `default` · `glass` · `background`: `none` · `glow` · `headerAccent`: `none` · `gradient` (gradient title)
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** uses shadcn `Tabs` (radix) under the hood — `role`, `aria-selected`, `aria-controls` are pre-wired. Inputs are labelled internally. If `logo` is passed and is an `<img>`, supply an `alt` attribute.

---

### SimpleCenteredLoginForm

Default export: `import SimpleCenteredLoginForm from "@/components/oob/SimpleCenteredLoginForm";`

```ts
interface SimpleCenteredLoginFormProps {
  title?: string;                   // default "Welcome back"
  subtitle?: string;
  loginButtonText?: string;
  registerButtonText?: string;
  showSocialLogin?: boolean;        // default true
  socialProviders?: Array<{ name: string; icon: React.ReactNode; onClick: () => void }>;
  onLoginSubmit?: (data: { email: string; password: string }) => void;
  onRegisterSubmit?: (data: {
    fullName: string; username: string; email: string; password: string;
    confirmPassword: string; address?: string; agreeToTerms: boolean;
  }) => void;
  showForgotPassword?: boolean;
  forgotPasswordUrl?: string;
  termsUrl?: string;
  privacyUrl?: string;
  showAddressField?: boolean;
  defaultTab?: "signin" | "register";
  cardClassName?: string;
  surface?: "default" | "glass";
  background?: "none" | "mesh" | "glow";
  image?: { src: string; alt: string; position?: "background"; overlay?: "scrim" | "gradient" | "bottom" };  // brand photo behind a centered frosted card (card auto-switches to glass)
  tabsStyle?: "default" | "pills";
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<SimpleCenteredLoginForm
  subtitle="Sign in to Acme"
  showAddressField={false}
  onLoginSubmit={({ email, password }) => signIn(email, password)}
/>
```

**Variants:**
- `surface`: `default` · `glass` · `background`: `none` · `mesh` · `glow` · `tabsStyle`: `default` · `pills`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** same a11y story as `CenteredLoginForm` — radix `Tabs` + labelled inputs. Differs only in chrome density: no logo slot, fewer dividers.

---

### SplitLoginForm

Default export: `import SplitLoginForm from "@/components/oob/SplitLoginForm";`

```ts
interface SplitLoginFormProps {
  title?: string;                   // default "Welcome back"
  subtitle?: string;
  loginButtonText?: string;
  registerButtonText?: string;
  showSocialLogin?: boolean;
  socialProviders?: Array<{ name: string; icon: React.ReactNode; onClick: () => void }>;
  onLoginSubmit?: (data: { email: string; password: string }) => void;
  onRegisterSubmit?: (data: {
    fullName: string; username: string; email: string; password: string;
    confirmPassword: string; address?: string; agreeToTerms: boolean;
  }) => void;
  showForgotPassword?: boolean;
  forgotPasswordUrl?: string;
  termsUrl?: string;
  privacyUrl?: string;
  showAddressField?: boolean;
  defaultTab?: "signin" | "register";
  imageUrl?: string;                // marketing image shown in the left column
  imageAlt?: string;                // MUST be meaningful when imageUrl is set
  imageOverlay?: "none" | "scrim" | "brand";
  surface?: "default" | "glass";
  heroCopy?: { eyebrow?: string; title?: string; bullets?: string[] };
  containerClassName?: string;
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<SplitLoginForm
  imageUrl="/images/login-hero.jpg"
  imageAlt="Photo of the Contoso campus at sunset"
  onLoginSubmit={({ email, password }) => signIn(email, password)}
/>
```

**Variants:**
- `imageOverlay`: `none` · `scrim` · `brand` (auto-scrim under heroCopy) · `surface`: `default` · `glass` (form panel)
- `heroCopy`: decorative eyebrow/title/bullets over the image
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** the marketing `<img>` requires a meaningful `imageAlt` describing what the photo conveys. If decorative, pass `imageAlt=""` explicitly (an empty string tells screen readers to skip it).

---

### Header

Default export: `import Header from "@/components/oob/Header";`

```ts
interface NavigationItem {
  name: string; to: string;
  icon?: React.ReactNode;
  badge?: string | number;
  submenu?: NavigationItem[];        // dropdown menu
  mega?: MegaMenuPanel;              // rich multi-column mega panel; takes precedence over submenu
  description?: string;
}

interface MegaMenuLink {
  label: string; to: string;
  description?: string;
  icon?: React.ReactNode;
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  external?: boolean;
  imageUrl?: string; imageAlt?: string;
}

interface MegaMenuSection {
  title?: string;
  description?: string;
  links: MegaMenuLink[];
  layout?: "list" | "grid" | "icons";   // list = stacked rows, grid = 2-col, icons = 3-col tile grid
  columnSpan?: 1 | 2 | 3 | 4;
  className?: string;
}

interface MegaMenuFeatured {
  title: string;
  description?: string;
  imageUrl?: string; imageAlt?: string;
  href: string;                                             // REQUIRED
  cta?: { label: string; variant?: "default" | "outline" | "secondary" };
  variant?: "card" | "promo" | "stat";                       // card = image + body; promo = gradient; stat = headline number
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  stat?: { value: string | number; label?: string };
}

interface MegaMenuPanel {
  sections: MegaMenuSection[];                               // REQUIRED
  featured?: MegaMenuFeatured;
  footer?: React.ReactNode;
  width?: "container" | "full" | "sm" | "md" | "lg" | "xl"; // default "container"
  columns?: 1 | 2 | 3 | 4;                                   // overrides auto-derived from sections.length
  className?: string;
}

interface LogoConfig {
  icon?: React.ReactNode;
  text: string;
  href: string;
  imageUrl?: string;
}

interface AuthUser { name?: string; email?: string; avatar?: string; role?: string; [k: string]: any; }

interface CustomMenuItem { label: string; onClick?: () => void; href?: string; icon?: React.ReactNode; separator?: boolean; visible?: boolean; }

interface AuthConfig {
  isAuthenticated: boolean;
  user?: AuthUser;
  onLogin?: () => void;
  onLogout?: () => void;
  onSignup?: () => void;
  onSwitchRole?: (newRole: string) => void;
  loginPath?: string; signupPath?: string; profilePath?: string; adminPath?: string;
  availableRoles?: string[];
  customMenuItems?: CustomMenuItem[];
  showRoleSwitch?: boolean;
  showAdminLink?: boolean;
}

interface NotificationConfig {
  enabled: boolean;
  unreadCount?: number;
  notificationPath?: string;
  onNotificationClick?: () => void;
  customIcon?: React.ReactNode;
}

interface SearchConfig { enabled: boolean; placeholder?: string; onSearch?: (q: string) => void; searchPath?: string; }

interface CustomAction { id: string; icon?: React.ReactNode; label?: string; badge?: string | number; onClick?: () => void; href?: string; }

interface HeaderProps {
  navigation?: NavigationItem[];
  logo: LogoConfig;                 // REQUIRED
  auth?: AuthConfig;
  notification?: NotificationConfig;
  search?: SearchConfig;
  customActions?: CustomAction[];
  children?: React.ReactNode;       // escape hatch for custom slot content
  className?: string; containerClassName?: string;
  sticky?: boolean;                 // default true
  showMobileMenu?: boolean;         // default true
  height?: string;                  // default "h-16"
  layout?: "default" | "centered" | "minimal";
  menuVariant?: "auto" | "simple" | "mega";   // default "auto" — render mega for items that have .mega, dropdown for .submenu, plain link otherwise; "simple" forces fallback (ignores .mega)
  surface?: "solid" | "glass" | "floating";   // default "solid"; "glass" = translucent blurred bar over a hero, "floating" = detached rounded bar
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<Header
  logo={{ text: "Contoso", href: "/" }}
  navigation={[
    { name: "Home",     to: "/" },
    {
      name: "Products", to: "/products",
      mega: {
        width: "lg",
        sections: [
          {
            title: "By industry",
            layout: "list",
            links: [
              { label: "Retail",     to: "/products/retail",  description: "POS, inventory, loyalty" },
              { label: "Healthcare", to: "/products/health",  description: "Patient portals, intake" },
            ],
          },
          {
            title: "Platform",
            layout: "icons",
            links: [
              { label: "API",      to: "/api",      icon: <span>🔌</span> },
              { label: "SDKs",     to: "/sdks",     icon: <span>📦</span> },
              { label: "Webhooks", to: "/webhooks", icon: <span>🪝</span> },
            ],
          },
        ],
        featured: {
          variant: "promo",
          title: "What's new in 2026",
          description: "Read the launch announcement.",
          href: "/whats-new",
          cta: { label: "Read more" },
        },
      },
    },
    { name: "About",   to: "/about" },
    { name: "Contact", to: "/contact" },
  ]}
  auth={{ isAuthenticated: false, onLogin: () => navigate("/login") }}
/>
```

**Variants:** `surface` sets the bar's material; `layout` and `menuVariant` are independent axes — choose what fits the page.
- `surface`: `solid` (opaque `.header-default` bar) · `glass` (translucent blurred bar that floats over a hero) · `floating` (detached rounded bar with shadow)
- `layout`: `default` · `centered` · `minimal` · `menuVariant`: `auto` · `simple` · `mega`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** uses radix `NavigationMenu`, `DropdownMenu`, `Accordion`, and `Sheet` — `role`, `aria-expanded`, `aria-controls`, focus-trap on the mobile sheet, and keyboard navigation (Tab / Arrow / Escape) are all handled by radix. Mega panels render through `NavigationMenuTrigger` + `NavigationMenuContent` so they get the right `aria-haspopup`/`aria-expanded`. On mobile the mega panel collapses to a nested `Accordion` (the trigger is a `<button>` with `aria-expanded`). **Do not wrap the rendered `<Header />` in additional `<nav>` / `<header>` landmarks** — the composite renders its own.

---

### SideNav

Default export: `import SideNav from "@/components/oob/SideNav";`

A drop-in vertical sidebar for app-shell layouts (admin / dashboard / SaaS / docs / settings sites). Composes the shadcn `Sidebar` primitive: sections with grouped items, per-item icons / badges, one level of sub-items, an active-route indicator (driven by react-router `useLocation()`), optional logo / search / user-block slots, and a collapsible icon-only mode.

**Self-contained app shell — pass page content as `children`.** When you pass `children`, SideNav renders both halves of the underlying shadcn `Sidebar` + `SidebarInset` pair as proper DOM siblings inside its own `<SidebarProvider>`. Any `<SidebarTrigger>` you drop inside `children` (e.g. in a `<Header />`) automatically shares the same provider context. This is the canonical pattern — do not render `<SidebarInset>` yourself as a sibling of `<SideNav>`; doing so detaches the inset from the sidebar's peer-CSS / flex layout and produces the "content overlapped by sidebar" or "content pushed off-screen" bugs.

```ts
type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

interface SideNavSubItem {
  id?: string;
  label: string;
  href?: string;                                              // omit + provide onClick for action sub-items
  onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;                                    // a11y label for non-text badges (e.g. "3 unread")
  external?: boolean;                                         // adds rel="noopener noreferrer" + target="_blank"
  disabled?: boolean;
}

interface SideNavLinkItem {
  type?: "link";                                              // default
  id?: string;
  label: string;                                              // REQUIRED
  href: string;                                               // REQUIRED
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  external?: boolean;
  disabled?: boolean;
  items?: SideNavSubItem[];                                   // 1-level nesting; renders as collapsible disclosure
  defaultOpen?: boolean;                                      // initial open state when items[] non-empty
}

interface SideNavButtonItem {
  type: "button";
  id?: string;
  label: string;                                              // REQUIRED
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: BadgeVariant;
  badgeAriaLabel?: string;
  disabled?: boolean;
  onClick: () => void;                                        // REQUIRED — non-navigational action
}

interface SideNavGroupItem {
  type: "group";
  id?: string;
  label: string;                                              // REQUIRED — disclosure trigger label
  icon?: React.ComponentType<{ className?: string }>;
  items: SideNavSubItem[];                                    // REQUIRED — non-empty
  defaultOpen?: boolean;
}

interface SideNavSeparatorItem {
  type: "separator";
  id?: string;
}

type SideNavItem =
  | SideNavLinkItem                                            // omit `type` or set "link"
  | SideNavButtonItem                                          // type: "button"
  | SideNavGroupItem                                           // type: "group"
  | SideNavSeparatorItem;                                      // type: "separator"

interface SideNavSection {
  id?: string;
  title?: string;                                             // SidebarGroupLabel; omit for chromeless sections
  items: SideNavItem[];                                       // REQUIRED
  collapsible?: boolean;                                      // (reserved for future v2; currently ignored)
  defaultCollapsed?: boolean;                                 // (reserved for future v2; currently ignored)
  pinBottom?: boolean;                                        // render in <SidebarFooter> instead of <SidebarContent>
  className?: string;
}

interface SideNavLogo {
  text?: string;
  href?: string;                                              // default "/"
  icon?: React.ComponentType<{ className?: string }>;
  imageUrl?: string;
  imageAlt?: string;
}

interface SideNavSearch {
  enabled?: boolean;                                          // default true if `search` prop provided
  placeholder?: string;                                       // default "Search…"
  value?: string;                                             // controlled value
  onChange?: (value: string) => void;
  onClick?: () => void;                                       // launch a CommandPalette-style modal on click
  shortcut?: string;                                          // visible kbd hint (e.g. "⌘K") — does NOT bind the key
}

interface SideNavUserMenuItem {
  label: string;
  href?: string;
  onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  separator?: boolean;                                        // render a divider above this item
}

interface SideNavUserBlock {
  name?: string;
  email?: string;
  avatarUrl?: string;
  initials?: string;                                          // fallback when avatarUrl missing/broken
  href?: string;                                              // when set + no menu, the whole block is a link
  menu?: SideNavUserMenuItem[];                               // when set, the block becomes a DropdownMenu trigger
  status?: "online" | "away" | "offline";
  onSignOut?: () => void;
  signOutLabel?: string;                                      // default "Sign out"
}

interface OOBSideNavProps {
  logo?: SideNavLogo;
  sections: SideNavSection[];                                 // REQUIRED — at least one section

  search?: SideNavSearch;
  userBlock?: SideNavUserBlock;
  topContent?: React.ReactNode;                               // extra slot in the header (after logo + search)
  bottomContent?: React.ReactNode;                            // extra slot in the footer (above userBlock)

  children?: React.ReactNode;                                 // page content — rendered as <SidebarInset>{children}</SidebarInset> sibling of <Sidebar> inside SideNav's <SidebarProvider>. This is the canonical app-shell pattern. Any <SidebarTrigger> inside children shares the same provider context.
  insetClassName?: string;                                    // className for the <SidebarInset> wrapper (page padding / max-width / typography)
  insetProps?: Omit<React.ComponentProps<'main'>, 'className' | 'children'>; // extra props forwarded to the <SidebarInset> <main> element (id, aria-*, data-*)

  pathname?: string;                                          // override useLocation().pathname (for SSR / tests)
  activeMatch?: "exact" | "prefix";                           // default "prefix"

  collapseMode?: "none" | "icon" | "offcanvas";               // default "icon"
  defaultCollapsed?: boolean;                                 // initial state (uncontrolled). Mapped to <SidebarProvider defaultOpen={!defaultCollapsed}>
  collapsed?: boolean;                                        // controlled state. Mapped to <SidebarProvider open={!collapsed}>
  onCollapseChange?: (collapsed: boolean) => void;            // controlled-state callback
  disableProvider?: boolean;                                  // default false. Escape hatch — set true ONLY when you must wrap a wider tree (e.g. a global topbar OUTSIDE SideNav) in your own <SidebarProvider>. In most cases pass `children` instead and put the topbar inside them.

  position?: "left" | "right";                                // default "left"
  variant?: "sidebar" | "floating" | "inset" | "glass";       // default "sidebar"
  activeIndicator?: "bar" | "pill";
  density?: "comfortable" | "compact" | "spacious";

  showSeparator?: boolean;                                    // default true — adds <SidebarSeparator> between top sections
  showHeaderTrigger?: boolean;                                // default true — renders a desktop collapse trigger in the header

  ariaLabel?: string;                                         // default "Site navigation"

  className?: string;
  headerClassName?: string;
  contentClassName?: string;
  sectionClassName?: string;
  itemClassName?: string;
  footerClassName?: string;
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
// Minimal app-shell — pass your page content as children. SideNav owns the
// <SidebarProvider> AND the <SidebarInset>, so the layout / collapse / mobile
// drawer / triggers all "just work" — no peer wiring to remember.
import SideNav from "@/components/oob/SideNav";
import { Home, Inbox, Settings, Users } from "lucide-react";

<SideNav
  logo={{ text: "Acme", href: "/", icon: Home }}
  sections={[
    {
      title: "Workspace",
      items: [
        { label: "Dashboard", href: "/",        icon: Home,  badge: "New" },
        { label: "Inbox",     href: "/inbox",   icon: Inbox, badge: 3, badgeAriaLabel: "3 unread" },
        { label: "Members",   href: "/members", icon: Users },
      ],
    },
    {
      title: "Settings",
      pinBottom: true,
      items: [
        { label: "Settings", href: "/settings", icon: Settings },
      ],
    },
  ]}
  insetClassName="p-6 md:p-8"
>
  {/* page content — routes, headers, etc. live here */}
  <Routes>
    <Route path="/" element={<DashboardPage />} />
    <Route path="/inbox" element={<InboxPage />} />
  </Routes>
</SideNav>
```

> **DO NOT** render a separate `<SidebarInset>` (or your own `<main>`) as a *sibling* of `<SideNav>`. The `<SidebarInset>` primitive uses CSS `peer-data-*` selectors that only resolve when it is the immediate DOM sibling of `<Sidebar>` inside the same `<SidebarProvider>`. Placing it outside SideNav detaches it from that peer relationship and produces either content overlapped by the fixed sidebar or content pushed off-screen / to the extreme right. Always nest page content as `<SideNav>{...}</SideNav>` children instead.
>
> Likewise, **do not nest `<SidebarInset>` inside `children`** — SideNav already wraps `children` in a `<SidebarInset>`, so nesting another would produce a nested `<main>` and break layout.

```tsx
// With nested sub-items (collapsible disclosure under a parent link)
<SideNav
  logo={{ text: "Docs", href: "/" }}
  sections={[{
    title: "Guides",
    items: [
      {
        label: "Getting started",
        href: "/guides",
        icon: Home,
        defaultOpen: true,
        items: [
          { label: "Install",       href: "/guides/install" },
          { label: "Quickstart",    href: "/guides/quickstart" },
          { label: "Configuration", href: "/guides/config" },
        ],
      },
      { type: "separator" },
      {
        type: "group",
        label: "Advanced",
        icon: Settings,
        items: [
          { label: "API reference", href: "/guides/api" },
          { label: "Plugins",       href: "/guides/plugins" },
        ],
      },
    ],
  }]}
/>
```

```tsx
// With user-block dropdown + search slot (admin-shell pattern)
<SideNav
  logo={{ text: "Admin", href: "/" }}
  search={{ placeholder: "Search records…", shortcut: "⌘K", onClick: () => openCommandPalette() }}
  userBlock={{
    name:      "Ada Lovelace",
    email:     "ada@acme.com",
    initials:  "AL",
    status:    "online",
    menu: [
      { label: "Profile",  href: "/profile", icon: Users },
      { label: "Settings", href: "/settings", icon: Settings },
      { label: "Sign out", separator: true, onClick: () => signOut() },
    ],
  }}
  sections={[
    { title: "Records", items: [
      { label: "Customers", href: "/customers", icon: Users },
      { label: "Orders",    href: "/orders",    icon: Inbox, badge: 12 },
    ]},
  ]}
/>
```

```tsx
// Action item (non-navigational button) + external link + button-only items
<SideNav
  sections={[{
    title: "Quick actions",
    items: [
      { type: "button", label: "New ticket", icon: Inbox, onClick: () => openModal() },
      { label: "Help center", href: "https://help.acme.com", icon: Settings, external: true },
    ],
  }]}
/>
```

```tsx
// Controlled collapse + onChange persistence (e.g. localStorage)
const [collapsed, setCollapsed] = useState(() => localStorage.getItem("nav-collapsed") === "1");

<SideNav
  collapsed={collapsed}
  onCollapseChange={(c) => { setCollapsed(c); localStorage.setItem("nav-collapsed", c ? "1" : "0"); }}
  collapseMode="icon"
  sections={[{ items: [
    { label: "Home", href: "/", icon: Home },
  ]}]}
/>
```

```tsx
// With a topbar containing <SidebarTrigger> — drop it inside SideNav's children
// and it shares SideNav's internal <SidebarProvider> context. No `disableProvider`
// needed; no external provider needed.
import SideNav from "@/components/oob/SideNav";
import { SidebarTrigger } from "@/components/ui/sidebar";

<SideNav
  logo={{ text: "Acme", href: "/" }}
  sections={[{ title: "Workspace", items: [{ label: "Home", href: "/" }] }]}
>
  <header className="flex h-12 items-center gap-2 border-b px-3">
    <SidebarTrigger />
    <span className="font-semibold">Page title</span>
  </header>
  <main className="p-6">{/* page content */}</main>
</SideNav>
```

```tsx
// Advanced: external SidebarProvider — only needed when the topbar /
// SidebarTrigger MUST live OUTSIDE the SideNav subtree (e.g. a shell-level
// app header that wraps multiple routes, each routing to its own SideNav).
// In almost every case the children pattern above is what you want instead.
import { SidebarProvider, SidebarTrigger, SidebarInset } from "@/components/ui/sidebar";
import SideNav from "@/components/oob/SideNav";

<SidebarProvider>
  <SideNav disableProvider sections={[{ items: [{ label: "Home", href: "/" }] }]} />
  <SidebarInset>
    <header className="flex h-12 items-center gap-2 border-b px-3">
      <SidebarTrigger />
      <span className="font-semibold">Page title</span>
    </header>
    {/* page content */}
  </SidebarInset>
</SidebarProvider>
```

**Variants:**
- `variant`: `sidebar` · `floating` · `inset` · `glass` · `activeIndicator`: `bar` · `pill` · `density`: `comfortable` · `compact` · `spacious`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** the composite renders the `<Sidebar>` primitive's own `<aside>` landmark with `aria-label` (override via `ariaLabel` prop). Active items receive `aria-current="page"` based on `useLocation().pathname` (or the `pathname` override) using `activeMatch` ("exact" | "prefix"). When `collapseMode="icon"` and the sidebar is collapsed, each item's `tooltip` (= its `label`) is rendered through the primitive's `Tooltip` so screen-readers and pointer users can both still identify icon-only buttons. Group/parent items with sub-items render as a `<button>` collapsible trigger with `aria-expanded`. The mobile off-canvas mode renders a radix `<Sheet>` with focus-trap and Escape-to-close. Provide `badgeAriaLabel` for badges whose meaning is not obvious from the displayed value (e.g. `badge: 3` → `badgeAriaLabel: "3 unread"`). External links automatically get `rel="noopener noreferrer"` + `target="_blank"`. **Do not wrap the rendered `<SideNav />` in additional `<aside>` / `<nav>` landmarks** — the composite renders its own.

---

### Tabs

Default export: `import Tabs from "@/components/oob/Tabs";`

```ts
type TabOrientation = 'horizontal' | 'vertical';
type TabVariant = 'default' | 'pills' | 'underline' | 'segmented' | 'enclosed' | 'card';

type TabItem = {
  value: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  badgeVariant?: 'default' | 'secondary' | 'destructive' | 'outline';
  content: React.ReactNode;         // REQUIRED — rendered when the tab is active
  disabled?: boolean;
  lazy?: boolean;                   // mount content only on first activation
};

type OOBTabsProps = {
  tabs: TabItem[];                  // REQUIRED
  defaultValue?: string;
  value?: string;                   // controlled mode — pair with onValueChange
  onValueChange?: (value: string) => void;
  orientation?: TabOrientation;     // default 'horizontal'
  variant?: TabVariant;             // default 'default'
  className?: string; tabListClassName?: string; tabContentClassName?: string;
  urlSync?: boolean;                // sync active tab to URL search param
  urlParam?: string;                // default 'tab'
  showMobileDropdown?: boolean;     // collapse tab list into a dropdown on small screens
  mobileBreakpoint?: number;        // default 768 (pixels)
  isLoading?: boolean;
  loadingTabsCount?: number;        // default 3
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<Tabs
  tabs={[
    { value: "overview", label: "Overview", content: <OverviewPanel /> },
    { value: "specs",    label: "Specs",    badge: 3, content: <SpecsPanel /> },
    { value: "reviews",  label: "Reviews",  content: <ReviewsPanel /> },
  ]}
  defaultValue="overview"
  urlSync
/>
```

**Variants:** `variant` sets the tab chrome — vary it to match the surface.
- `variant`: `default` (native rhythm) · `pills` (muted rounded track) · `underline` (rule-based) · `segmented` (iOS-style track with a raised active segment) · `enclosed` (folder tabs attached to a bordered panel) · `card` (card-like triggers with active depth)
- also: `orientation` `horizontal`/`vertical`, `showMobileDropdown` for a mobile fallback
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** uses shadcn `Tabs` (radix) — `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-selected`, `aria-controls`, and arrow-key navigation are all pre-wired. Set `lazy: true` on heavy tab content to defer mounting.

---

### Carousel

Default export: `import Carousel from "@/components/oob/Carousel";`

```ts
interface CarouselBreakpoints { mobile?: number; tablet?: number; desktop?: number; large?: number; }

// Built-in presets (pass via `preset`):
//   single | duo | triple (default) | quad | gallery | features

interface OOBCarouselProps {
  cards: React.ReactNode[];                                   // REQUIRED — pre-built card elements. Image gallery / testimonial recipe: pass FeatureCard cards with image.style="overlay" (full-bleed photo) or avatar cards here.
  preset?: 'single' | 'duo' | 'triple' | 'quad' | 'gallery' | 'features';
  customLayout?: CarouselBreakpoints;                         // overrides `preset`
  title?: string;
  description?: string;
  headerActions?: React.ReactNode;
  showHeader?: boolean;
  showNavigation?: boolean;
  navigationPosition?: "center" | "bottom" | "custom";
  gap?: "none" | "sm" | "md" | "lg";
  className?: string; containerClassName?: string; headerClassName?: string; navigationClassName?: string;
  orientation?: "horizontal" | "vertical";
  loop?: boolean;
  autoplay?: boolean;
  autoplayDelay?: number;                                     // milliseconds
  onSlideChange?: (api: CarouselApi) => void;
  onCardClick?: (cardIndex: number) => void;
  customNavigation?: React.ReactNode;
  edgeFade?: boolean;                                        // fade left/right edges into the section background
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
}
```

```tsx
<Carousel
  title="Featured products"
  preset="triple"
  cards={products.map((p) => <FeatureCard key={p.id} title={p.name} description={p.summary} />)}
  autoplay
  loop
/>
```

**Variants:** `preset` controls how many cards show; layout/navigation are independent.
- `preset`: `single` · `duo` · `triple` · `quad` · `gallery` · `features`
- `edgeFade`: fades the left/right edges into the section background for a modern peek effect
- `navigationPosition`: `center` · `bottom` · `custom` · `orientation`: `horizontal`/`vertical` · `autoplay`+`loop`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** shadcn `Carousel` (embla under the hood) ships with prev/next buttons that have `aria-label="Previous slide"` / `aria-label="Next slide"`. Each card you pass should still be individually meaningful. If `autoplay` is on, also pass `loop` so keyboard users aren't trapped on the last slide.

---

### FeatureCard

Default export: `import FeatureCard from "@/components/oob/FeatureCard";`

```ts
type FeatureCardAction = {
  label: string; onClick: () => void;
  variant?: "default" | "link" | "outline" | "secondary" | "ghost" | "destructive";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string; tooltip?: string; ariaLabel?: string;
  showOnHoverOnly?: boolean;
  icon?: React.ComponentType<any>;
};

type FeatureCardMenuAction = {
  label: string; onClick: () => void;
  icon?: React.ComponentType<any>;
  variant?: "default" | "destructive";
};

type FeatureCardBadge   = { label: string; variant?: "default" | "secondary" | "destructive" | "outline"; className?: string };
type FeatureCardImage   = { src: string; alt: string; className?: string; position?: "header" | "top" | "content" | "left" | "right"; style?: "default" | "overlay" };  // `alt` REQUIRED; position "left"/"right" = horizontal card (image panel beside copy, stacks image-top on mobile); style="overlay" = full-bleed image card with text over a scrim
type FeatureCardStatus  = { label: string; variant?: "default" | "success" | "warning" | "error"; showDot?: boolean };
type FeatureCardMetadata= { label: string; value: string | React.ReactNode; icon?: React.ComponentType<any> };

type FeatureCardProps = {
  id?: string;
  title: string;                                              // REQUIRED
  description: string | React.ReactNode;                      // REQUIRED
  icon?: React.ComponentType<any>;
  iconClassName?: string;
  image?: FeatureCardImage;
  badges?: FeatureCardBadge[];
  badgePosition?: "header" | "title" | "footer";
  status?: FeatureCardStatus;
  progress?: number;                                          // 0-100
  metadata?: FeatureCardMetadata[];
  extra?: React.ReactNode;
  actions?: FeatureCardAction[];
  actionsAlignment?: "left" | "right" | "between";
  menuActions?: FeatureCardMenuAction[];                      // rendered as a "..." dropdown
  className?: string; headerClassName?: string; contentClassName?: string; footerClassName?: string;
  variant?: "default" | "elevated" | "bordered" | "flat" | "glass" | "gradient";
  surface?: "neutral" | "branded";                            // controls bg + text token set
  isLoading?: boolean;                                        // shows Skeleton
  isDisabled?: boolean;
  isExpandable?: boolean; autoExpandable?: boolean;
  defaultExpanded?: boolean; collapsedHeight?: string;
  onClick?: () => void; href?: string;
  isSelectable?: boolean; isSelected?: boolean;
  onSelectionChange?: (selected: boolean) => void;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  style?: React.CSSProperties; // raw inline-style escape hatch; also use it for padding (this composite manages its own padding)
};
```

```tsx
<FeatureCard
  title="Analytics dashboard"
  description="Real-time metrics for your team."
  icon={BarChart3}
  badges={[{ label: "New", variant: "secondary" }]}
  actions={[{ label: "Open", onClick: () => navigate("/analytics") }]}
/>
```

**Variants:** `variant` sets the surface/depth; `image.style` sets media treatment.
- `variant`: `default` · `elevated` (stronger shadow) · `bordered` · `flat` · `glass` (translucent blurred surface) · `gradient` (subtle primary/accent wash)
- `image.position`: `top` · `header` · `content` (image inside the vertical card) · `left` / `right` (**horizontal card** — image panel beside the copy, stacks image-top on mobile)
- `image.style`: `default` (image in the slot above) · `overlay` (text sits over a full-bleed photo with a scrim)
- `surface`: `neutral`/`branded`; interactive cards (with `onClick`/`href`) get a subtle hover lift
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. This composite manages its own padding (use `style` if you must override it). Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex.

**A11y:** if `image` is supplied, `image.alt` is **required by the type** — pass a meaningful description (or `""` for decorative). `actions[].ariaLabel` is recommended when the action is icon-only (no visible label). When `onClick` / `href` is set, the entire card becomes interactive — do **not** also wrap it in `<a>` / `<button>` externally.

---

### Grid

Default export: `import Grid from "@/components/oob/Grid";`

```ts
type GridPreset  = 'auto' | '2-col' | '3-col' | '4-col' | 'masonry' | 'feature-grid' | 'card-grid' | 'bento';
type GridGap     = 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
type GridAlign   = 'start' | 'center' | 'end' | 'stretch';
type SectionType = 'neutral' | 'branded' | 'hero' | 'cta' | 'accent' | 'muted';
type GridPadding = 'none' | 'sm' | 'md' | 'lg';

type OOBGridProps = {
  items: React.ReactNode[];                                   // REQUIRED
  itemKeys?: string[];                                        // optional stable keys
  preset?: GridPreset;                                        // default 'auto'
  customColumns?: { default?: number; sm?: number; md?: number; lg?: number; xl?: number };
  gap?: GridGap;                                              // default 'md'
  minItemWidth?: string; maxItemWidth?: string;
  alignItems?: GridAlign; justifyItems?: GridAlign;
  autoRows?: string;
  title?: string; description?: string;
  showHeader?: boolean; headerActions?: React.ReactNode;
  emptyMessage?: string;
  emptyIcon?: React.ComponentType<{ className?: string }>;
  isLoading?: boolean; loadingCount?: number;
  loadingComponent?: React.ReactNode;
  className?: string; gridClassName?: string; itemClassName?: string;
  sectionType?: SectionType;
  containerized?: boolean;                                    // wraps in `.container mx-auto`
  padding?: GridPadding;
  animateItems?: boolean; staggerDelay?: number;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  style?: React.CSSProperties; // raw inline-style escape hatch; also use it for padding (this composite manages its own padding)
};
```

```tsx
<Grid
  preset="3-col"
  title="Our services"
  items={services.map((s) => <FeatureCard key={s.id} title={s.name} description={s.summary} />)}
/>
```

**Variants:** `preset` sets the column rhythm.
- `preset`: `auto` · `2-col` · `3-col` · `4-col` · `masonry` · `feature-grid` · `card-grid` · `bento` (varied spans for an editorial, non-uniform layout)
- also: `gap`, `customColumns`, `animateItems` for a staggered reveal
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. This composite manages its own padding (use `style` if you must override it). Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex.

**A11y:** the grid itself is presentational — pass meaningful items. `title` is rendered as an `<h2>`. If you supply `headerActions`, those buttons must carry their own labels.

---

### CatalogView

Default export: `import CatalogView from "@/components/oob/CatalogView";`

```ts
type CatalogItem = {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  image?: string;                                             // URL — alt is derived from title
  price?: { amount: string; period?: string; description?: string };
  badge?: { text: string; variant?: 'default' | 'secondary' | 'destructive' | 'outline' };
  category: string;                                           // REQUIRED — used by filters
  attributes?: Record<string, any>;
  metadata?: Array<{ label: string; value: string | React.ReactNode }>;
  actions?: React.ReactNode;
};

type CatalogFilter = {
  id: string; label: string;
  type: 'select' | 'multiselect' | 'range';
  options?: Array<{ label: string; value: string }>;
  min?: number; max?: number;
};

type OOBCatalogViewProps = {
  title?: string; subtitle?: string;
  items: CatalogItem[];                                       // REQUIRED
  filters?: CatalogFilter[];
  enableComparison?: boolean;
  minCompareItems?: number;                                   // default 2
  maxCompareItems?: number;                                   // default 4
  comparisonConfig?: {
    rows: Array<{ id: string; label: string; category?: string; description?: string; attributeKey: string }>;
  };
  enableSearch?: boolean;                                     // default true
  searchPlaceholder?: string;                                 // default 'Search...'
  defaultView?: 'grid' | 'list';                              // default 'grid'
  gridColumns?: 2 | 3 | 4;                                    // default 3
  cardVariant?: "default" | "elevated" | "bordered" | "flat" | "glass" | "gradient";  // passthrough to each card
  showFilters?: boolean;                                      // default true
  className?: string;
  onItemClick?: (item: CatalogItem) => void;
  onCompare?: (items: CatalogItem[]) => void;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<CatalogView
  title="Product catalog"
  items={products}
  filters={[
    { id: "category", label: "Category", type: "select",
      options: [{ label: "All", value: "" }, { label: "Tools", value: "tools" }] }
  ]}
  onItemClick={(item) => navigate(`/products/${item.id}`)}
/>
```

**Variants:** card surface + default view are configurable.
- `cardVariant`: `default` · `elevated` · `bordered` · `flat` · `glass` · `gradient` (passed through to each card)
- `defaultView`: `grid` · `list` · `gridColumns`: 2/3/4
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** search input is properly labelled; filter `Select`s use radix `Select` (a11y pre-wired). The optional comparison dialog uses radix `Dialog` — focus-trap and `aria-modal` are handled. Item images use `title` as the alt fallback — pass a more descriptive `image` URL slug if the image is content-critical.

---

### ItemList

Default export: `import ItemList from "@/components/oob/ItemList";`

```ts
type ItemListVariant = "notifications" | "files" | "activity" | "contacts" | "messages" | "custom";

type ItemListAction = {
  label: string;
  icon?: LucideIcon;
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  onClick: (item: ItemListItem) => void;
  showWhen?: (item: ItemListItem) => boolean;
};

type ItemListMetadata = { icon?: LucideIcon; text: string; label?: string; className?: string };
type ItemListBadge    = { text: string; variant?: "default" | "secondary" | "destructive" | "outline"; className?: string };
type ItemListStatus   = { icon: LucideIcon; text: string; color?: string; className?: string };

type ItemListItem = {
  id: string;                                                 // REQUIRED
  title: string;                                              // REQUIRED
  description?: string;
  icon?: LucideIcon;
  image?: string; imageAlt?: string;
  timestamp?: string | Date;
  badge?: ItemListBadge;
  metadata?: ItemListMetadata[];
  status?: ItemListStatus;
  actions?: ItemListAction[];
  isRead?: boolean; isUnread?: boolean;                       // for notifications / messages
  fileType?: string; fileSize?: string; downloadUrl?: string; // for files
  customData?: Record<string, any>;
};

type ItemListFilterConfig = { field: keyof ItemListItem; label: string; options: Array<{ label: string; value: string }> };
type ItemListGroupConfig  = { field: keyof ItemListItem | "date"; formatHeader?: (value: any) => string };

interface ItemListProps {
  variant?: ItemListVariant;                                  // default 'custom'
  data: ItemListItem[];                                       // REQUIRED
  onItemClick?: (item: ItemListItem) => void;
  onSelectedItemsChange?: (items: ItemListItem[]) => void;
  onAction?: (action: string, item: ItemListItem) => void;
  enableSearch?: boolean; searchPlaceholder?: string;
  searchFields?: Array<keyof ItemListItem>;
  enableSelection?: boolean;
  enableFilters?: boolean; filters?: ItemListFilterConfig[];
  enableGrouping?: boolean; groupBy?: ItemListGroupConfig;
  enableSorting?: boolean; sortBy?: keyof ItemListItem; sortOrder?: "asc" | "desc";
  emptyMessage?: string; emptyIcon?: LucideIcon;
  showTimestamp?: boolean; showSeparators?: boolean;
  itemSize?: "sm" | "default";
  itemVariant?: "default" | "outline" | "muted";
  imageShape?: "circle" | "square" | "rounded";               // leading thumbnail shape — circle for people/avatars, square/rounded for products/files (default rounded-sm)
  imageSize?: "sm" | "md" | "lg";                             // leading thumbnail size (default md)
  surface?: "flat" | "card" | "glass";
  selectionAccent?: "subtle" | "highlight";
  reveal?: boolean;
  globalActions?: ItemListAction[];
  className?: string; itemClassName?: string;
  enablePagination?: boolean; pageSize?: number;
  renderItem?: (item: ItemListItem) => React.ReactNode;
  renderEmpty?: () => React.ReactNode;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
}
```

```tsx
<ItemList
  variant="notifications"
  data={notifications}
  enableSearch
  enableSelection
  onItemClick={(n) => markAsRead(n.id)}
/>
```

**Variants:**
- `surface`: `flat` · `card` (elevated rows) · `glass` · `selectionAccent`: `subtle` · `highlight` · `reveal`: initial-mount stagger
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** checkboxes use shadcn `Checkbox` (radix) with proper labelling. If you supply `image`, also supply `imageAlt`. Item actions show as buttons — the `label` prop is used as the visible text; supply icon-only actions only when there is also a visible label sibling.

---

### DataTable

Default export: `import DataTable from "@/components/oob/DataTable";`
Named export: `import { SortableHeader } from "@/components/oob/DataTable";` — use inside a `ColumnDef.header` to get the sort-toggle UI.

```ts
interface DataTableAction<TData> {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  onClick: (row: TData) => void;
  variant?: "default" | "destructive";
  separator?: boolean;
}

interface ColumnFilterConfig { columnId: string; placeholder?: string; className?: string; }

interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];                        // REQUIRED — @tanstack/react-table ColumnDef
  data: TData[];                                              // REQUIRED
  enableSorting?: boolean;                                    // default true
  enableFiltering?: boolean;                                  // default true
  enableColumnVisibility?: boolean;                           // default true
  enableRowSelection?: boolean;                               // default false
  enablePagination?: boolean;                                 // default true
  searchColumn?: string;                                      // columnId for the toolbar search input
  searchPlaceholder?: string;                                 // default "Search..."
  columnFilters?: ColumnFilterConfig[];
  defaultPageSize?: number;                                   // default 10
  pageSizeOptions?: number[];                                 // default [10,20,30,40,50]
  rowActions?: DataTableAction<TData>[];                      // appended as a "..." menu column
  toolbarActions?: React.ReactNode;
  onRowClick?: (row: TData) => void;
  onSelectedRowsChange?: (rows: TData[]) => void;
  className?: string; tableClassName?: string;
  minColumnWidth?: string;                                    // default "120px"
  emptyMessage?: string;                                      // default "No results found."
  density?: "compact" | "default" | "comfortable";
  rowStyle?: "default" | "zebra";
  surface?: "flat" | "surface" | "glass";

  // --- Fine-grained border / padding control (all OPT-IN, additive) ---
  // Setting ANY one of these switches the table into "managed border" mode: it
  // takes ownership of its cell grid + outer frame so these props are
  // authoritative. Leaving them ALL unset keeps the stock shadcn look exactly.
  // Unlike a normal container, border* here drive the TABLE GRID (the lines
  // between cells) and the outer frame, not a single border on the root div.
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none"; // line style
  borderWidth?: string;                                       // e.g. "1px" / "2px"
  borderColor?: string;                                       // prefer "hsl(var(--border))" so it re-themes
  borderRadius?: string;                                      // outer-frame radius, e.g. "var(--radius)" / "0.75rem"
  showVerticalBorders?: boolean;                              // column dividers — default off
  showHorizontalBorders?: boolean;                            // row dividers — default on
  showOuterBorder?: boolean;                                  // frame around the table — default on
  cellPaddingX?: string;                                      // horizontal cell padding, e.g. "1rem"
  cellPaddingY?: string;                                      // vertical cell padding, e.g. "0.75rem"
  style?: React.CSSProperties;                                // raw inline-style escape hatch on the root
}
```

```tsx
import { ColumnDef } from "@tanstack/react-table";
import DataTable, { SortableHeader } from "@/components/oob/DataTable";

const columns: ColumnDef<Order>[] = [
  { accessorKey: "id",     header: ({ column }) => <SortableHeader column={column} label="Order ID" /> },
  { accessorKey: "status", header: "Status" },
  { accessorKey: "total",  header: "Total", cell: ({ row }) => `$${row.original.total}` },
];

<DataTable
  columns={columns}
  data={orders}
  searchColumn="id"
  rowActions={[{ label: "View", onClick: (r) => navigate(`/orders/${r.id}`) }]}
/>
```

**Variants:**
- `density`: `compact` · `default` · `comfortable` · `rowStyle`: `default` · `zebra` · `surface`: `flat` · `surface` (card) · `glass`
- **Border / padding control** (opt-in, theme-aware): `borderStyle` · `borderWidth` · `borderColor` · `borderRadius`, divider toggles `showVerticalBorders` (off) / `showHorizontalBorders` (on) / `showOuterBorder` (on), and `cellPaddingX` / `cellPaddingY`. These target the table grid + outer frame. Example — a bordered grid with a primary-tinted outline: `<DataTable … borderColor="hsl(var(--primary) / 0.4)" showVerticalBorders cellPaddingX="1rem" />`. Prefer token exprs (e.g. `hsl(var(--border))`) over raw hex so the table re-themes.

**A11y:** uses shadcn `Table` (`<table>` element semantics), radix `DropdownMenu` for the column-visibility + row-actions menus, and radix `Select` for page-size. Sortable headers render as `<button>`s with `aria-sort`. Selection checkboxes use radix `Checkbox`. Empty state is announced via the empty-cell text.

---

### DetailView

Default export: `import DetailView from "@/components/oob/DetailView";`

```ts
// Imports TabItem from Tabs (same shape documented under [Tabs](#tabs))

type DetailViewHeader = {
  title: string;                                              // REQUIRED — rendered as <h1>
  subtitle?: string;
  breadcrumbs?: string[];
  badge?: { label: string; variant?: 'default' | 'secondary' | 'destructive' | 'outline' };
  actions?: React.ReactNode;
};

type DetailViewSidebar = {
  avatar?: React.ReactNode;
  price?: string;
  metadata: Array<{ label: string; value: string | React.ReactNode; icon?: React.ComponentType<{ className?: string }> }>;
  actions: React.ReactNode[];                                 // REQUIRED — array of pre-built action buttons
  sticky?: boolean;
  className?: string;
};

type DetailViewRelatedItems = {
  title: string;
  items: React.ReactNode;
  showDivider?: boolean;
};

type OOBDetailViewProps = {
  header: DetailViewHeader;                                   // REQUIRED
  tabs: TabItem[];                                            // REQUIRED — reuses the TabItem shape from Tabs
  sidebar: DetailViewSidebar;                                 // REQUIRED
  relatedItems?: DetailViewRelatedItems;
  defaultTab?: string;
  onTabChange?: (value: string) => void;
  className?: string; contentClassName?: string;
  containerized?: boolean;                                    // default true
  heroStyle?: "plain" | "banner" | "glass";
  headerImage?: { src: string; alt: string; overlay?: "scrim" | "gradient" | "bottom"; height?: "sm" | "md" | "lg" };  // cover banner; overlay tunes readability (default scrim), height sets a min-height + bottom-anchors the title
  sidebarSurface?: "flat" | "glass";
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<DetailView
  header={{ title: order.id, subtitle: order.customer, breadcrumbs: ["Orders", order.id] }}
  tabs={[
    { value: "overview", label: "Overview", content: <OrderOverview order={order} /> },
    { value: "items",    label: "Items",    content: <OrderItems items={order.items} /> },
  ]}
  sidebar={{
    metadata: [
      { label: "Status",    value: order.status },
      { label: "Placed on", value: order.createdAt },
    ],
    actions: [<Button key="cancel" variant="outline">Cancel</Button>],
  }}
/>
```

**Variants:**
- `heroStyle`: `plain` · `banner` (gradient/atmosphere) · `glass` · `headerImage`: full-bleed cover behind header (auto scrim) · `sidebarSurface`: `flat` · `glass`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** renders a single `<h1>` for the page title — do **not** render another `<h1>` in the page wrapper. Breadcrumbs are inside a `<nav>` landmark. Tabs reuse the `Tabs` composite's a11y (see above).

---

### ListDetailSplit

Default export: `import ListDetailSplit from "@/components/oob/ListDetailSplit";`

```ts
type ListItem = {
  id: string;                                                 // REQUIRED
  title: string;                                              // REQUIRED
  subtitle?: string;
  description?: string;
  badge?: { label: string; variant?: 'default' | 'secondary' | 'destructive' | 'outline' };
  metadata?: React.ReactNode;
  icon?: React.ReactNode;
  timestamp?: string;
};

type OOBListDetailSplitProps = {
  items: ListItem[];                                          // REQUIRED
  selectedItemId?: string;
  onItemSelect?: (itemId: string) => void;
  renderDetail: (item: ListItem) => React.ReactNode;          // REQUIRED — renders the right pane
  listTitle?: string;
  listActions?: React.ReactNode;
  searchPlaceholder?: string;                                 // default 'Search...'
  searchEnabled?: boolean;                                    // default true
  onSearch?: (query: string) => void;
  splitRatio?: '1:2' | '1:3' | '2:3';                         // default '1:2'
  listWidth?: 'sm' | 'md' | 'lg';
  mobileBreakpoint?: 'sm' | 'md' | 'lg';                      // default 'lg'
  emptyListMessage?: string;
  emptyDetailMessage?: string;                                // default 'Select an item to view details'
  className?: string; listClassName?: string; detailClassName?: string;
  stickyListHeader?: boolean;
  containerized?: boolean;
  surface?: "flat" | "surface" | "glass";
  selectedState?: "bar" | "fill" | "ring";
  listHeader?: "plain" | "blur";
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
};
```

```tsx
<ListDetailSplit
  items={messages}
  selectedItemId={selectedId}
  onItemSelect={setSelectedId}
  renderDetail={(msg) => <MessageView message={msg} />}
/>
```

**Variants:**
- `surface`: `flat` · `surface` · `glass` (panes) · `selectedState`: `bar` · `fill` · `ring` · `listHeader`: `plain` · `blur` (non-sticky)
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** the list pane is rendered via the internal `ItemList` composite (radix-backed). On mobile (below `mobileBreakpoint`) the layout collapses to a stacked list → tap → detail view with a "back" button (`<ChevronLeft />`) — ensure the back button is reachable by keyboard (it is, by default).

---

### ComparisonView

Default export: `import ComparisonView from "@/components/oob/ComparisonView";`

```ts
type ComparisonColumn = {
  id: string;                                                 // REQUIRED
  title: string;                                              // REQUIRED
  subtitle?: string;
  image?: { src: string; alt: string };                       // optional product shot / logo at the column top
  badge?: { text: string; variant?: 'default' | 'secondary' | 'destructive' | 'outline' };
  price?: { amount: string; period?: string; description?: string };
  isMostPopular?: boolean;
  isHighlighted?: boolean;
  actions?: React.ReactNode;
  headerContent?: React.ReactNode;
};

type ComparisonRow = {
  id: string;                                                 // REQUIRED
  label: string;                                              // REQUIRED
  category?: string;                                          // rows are grouped by category in the rendered table
  description?: string;
  info?: string;
  values: Array<{
    columnId: string;                                         // matches ComparisonColumn.id
    value: React.ReactNode | boolean | string;                // booleans render as ✓ / ✗ icons
    isBest?: boolean;                                         // highlights the cell as winner
    tooltip?: string;
  }>;
};

type OOBComparisonViewProps = {
  title?: string;
  subtitle?: string;
  columns: ComparisonColumn[];                                // REQUIRED
  rows: ComparisonRow[];                                      // REQUIRED
  showCheckmarks?: boolean;                                   // default true
  highlightBestValues?: boolean;                              // default true
  stickyHeaders?: boolean;                                    // default true
  maxColumns?: 2 | 3 | 4;                                     // default 4
  mobileStack?: boolean;                                      // default true
  featuredColumnStyle?: "highlight" | "premium";
  density?: "compact" | "default" | "comfortable";
  surface?: "flat" | "card" | "glass";
  className?: string;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<ComparisonView
  title="Choose your plan"
  columns={[
    { id: "basic", title: "Basic", price: { amount: "$10", period: "/mo" } },
    { id: "pro",   title: "Pro",   price: { amount: "$30", period: "/mo" }, isMostPopular: true },
  ]}
  rows={[
    { id: "users",   label: "Users",       category: "Limits",   values: [{ columnId: "basic", value: "5" }, { columnId: "pro", value: "Unlimited", isBest: true }] },
    { id: "support", label: "24/7 support", category: "Support", values: [{ columnId: "basic", value: false }, { columnId: "pro", value: true }] },
  ]}
/>
```

**Variants:**
- `featuredColumnStyle`: `highlight` · `premium` (gradient header + elevated) · `density`: `compact` · `default` · `comfortable` · `surface`: `flat` · `card` · `glass`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** boolean values render as icons (`Check` / `X`) — the surrounding cell text gives them meaning (column header + row label). On mobile (`mobileStack: true`) each column becomes its own card so screen-reader order stays logical.

---

### Footer

Default export: `import Footer from "@/components/oob/Footer";`

```ts
type FooterLink = {
  label: string;                                              // REQUIRED
  href: string;                                               // REQUIRED (use "#" if onClick is supplied)
  external?: boolean;                                         // adds target="_blank" rel="noopener noreferrer"
  icon?: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
};

type FooterColumn = { title: string; links: FooterLink[]; className?: string };

type FooterLogo = {
  text?: string; href?: string;
  icon?: React.ComponentType<{ className?: string }>;
  imageUrl?: string; imageAlt?: string;
};

type FooterSocial = { label: string; href: string; icon: React.ComponentType<{ className?: string }> };

type FooterNewsletter = {
  title?: string; description?: string; placeholder?: string;
  buttonLabel?: string; consentLabel?: string; showConsent?: boolean;
  onSubmit?: (email: string, consent?: boolean) => void | Promise<void>;
  successMessage?: string; className?: string;
};

type OOBFooterProps = {
  logo?: FooterLogo;
  description?: string | React.ReactNode;
  columns?: FooterColumn[];
  legalLinks?: FooterLink[];
  socials?: FooterSocial[];
  copyright?: string;
  copyrightAutoYear?: boolean;                                // default true; prepends "© <year>"
  newsletter?: FooterNewsletter;
  bottomContent?: React.ReactNode; topContent?: React.ReactNode;
  variant?: "default" | "minimal" | "bordered" | "centered" | "gradient";
  sectionType?: "neutral" | "branded" | "cta" | "muted";
  showSeparator?: boolean;                                    // default true
  containerized?: boolean;                                    // default true
  className?: string; topClassName?: string; bottomClassName?: string; columnsContainerClassName?: string;
  image?: { src: string; alt: string; position?: "background"; overlay?: "scrim" | "gradient" | "bottom" };  // full-bleed photo behind the footer band (strong scrim + light text)
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<Footer
  logo={{ text: "Acme", href: "/" }}
  description="Modern tools for modern teams."
  columns={[
    { title: "Product", links: [{ label: "Features", href: "/features" }, { label: "Pricing", href: "/pricing" }] },
    { title: "Company", links: [{ label: "About", href: "/about" }, { label: "Careers", href: "/careers" }] },
  ]}
  legalLinks={[{ label: "Privacy", href: "/privacy" }, { label: "Terms", href: "/terms" }]}
  copyright="Acme Inc."
/>
```

**Variants:** `variant` sets the footer composition/surface.
- `variant`: `default` (multi-column) · `minimal` (thin bar) · `bordered` · `centered` · `gradient` (bold diagonal primary→accent band)
- `sectionType`: `neutral`/`branded`/`cta`/`muted` tints the non-gradient variants
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** the wrapping element is a semantic `<footer>`. Social icon links must be supplied with `label` (rendered as `aria-label`). Newsletter form uses an `<Input id="oob-footer-newsletter">` with a hidden `<Label>` so the email field is announced; the submit button receives `disabled` while in flight.

---

### PageHeader

Default export: `import PageHeader from "@/components/oob/PageHeader";`

```ts
type PageHeaderBreadcrumb = {
  label: string;                                              // REQUIRED
  href?: string; onClick?: () => void;
  icon?: React.ComponentType<{ className?: string }>;
};

type PageHeaderBadge = {
  label: string;                                              // REQUIRED
  variant?: "default" | "secondary" | "destructive" | "outline";
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
};

type PageHeaderMetaItem = {
  label: string;                                              // REQUIRED
  value: string | React.ReactNode;                            // REQUIRED
  icon?: React.ComponentType<{ className?: string }>;
};

type PageHeaderTab = { value: string; label: string; href?: string; badge?: string | number };

type OOBPageHeaderProps = {
  title: string;                                              // REQUIRED
  subtitle?: string | React.ReactNode;
  description?: string | React.ReactNode;
  breadcrumbs?: PageHeaderBreadcrumb[];
  showBreadcrumbHome?: boolean;                               // prepend a "Home" crumb
  homeBreadcrumb?: PageHeaderBreadcrumb;                      // override the auto Home crumb
  badge?: PageHeaderBadge;                                    // single badge (sugar over badges[])
  badges?: PageHeaderBadge[];
  icon?: React.ComponentType<{ className?: string }>;         // rendered in a 40×40 muted square
  iconClassName?: string;
  avatar?: React.ReactNode;
  meta?: PageHeaderMetaItem[];                                // small metadata chips below title
  actions?: React.ReactNode;                                  // primary action buttons (right side)
  secondaryActions?: React.ReactNode;                         // e.g. dropdown / overflow menu
  tabs?: PageHeaderTab[]; activeTab?: string; onTabChange?: (value: string) => void;
  variant?: "default" | "centered" | "compact" | "split" | "cover";
  image?: { src: string; alt: string; className?: string; overlay?: "scrim" | "gradient" | "bottom" };   // banner photo for variant="cover"; overlay tunes the readability scrim (default scrim)
  backgroundPattern?: "none" | "dots" | "grid" | "gradient" | "radial" | "mesh" | "glow";
  alignment?: "left" | "center";
  showSeparator?: boolean;                                    // default true; suppressed if tabs supplied
  separatorClassName?: string;
  containerized?: boolean;                                    // default true
  sectionType?: "neutral" | "branded" | "hero" | "muted";
  className?: string; titleClassName?: string; subtitleClassName?: string; descriptionClassName?: string;
  breadcrumbsClassName?: string; actionsClassName?: string; metaClassName?: string;
  topContent?: React.ReactNode; bottomContent?: React.ReactNode;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  style?: React.CSSProperties; // raw inline-style escape hatch; also use it for padding (this composite manages its own padding)
};
```

```tsx
<PageHeader
  breadcrumbs={[{ label: "Orders", href: "/orders" }, { label: "Order #1041" }]}
  title="Order #1041"
  subtitle="Submitted on June 12, 2026"
  badge={{ label: "Approved", variant: "secondary" }}
  meta={[{ label: "Customer", value: "Acme Corp." }, { label: "Total", value: "$1,249.00" }]}
  actions={<Button>Edit</Button>}
/>
```

**Variants:** `variant` sets the header composition; `cover` adds a banner.
- `variant`: `default` · `centered` · `compact` · `split` · `cover` (full-bleed banner — pass `image` for a photo or `backgroundPattern` for an atmospheric token background)
- `backgroundPattern`: `none` · `dots` · `grid` · `gradient` · `radial` · `mesh` · `glow` (subtle layer on any variant; the banner backdrop for `cover`)
- `sectionType`: `neutral`/`branded`/`hero`/`muted` · `alignment`: `left`/`center`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. This composite manages its own padding (use `style` if you must override it). Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex.

**A11y:** breadcrumbs render as a `<nav aria-label="Breadcrumb">`; the last crumb is rendered with `aria-current="page"` and is non-interactive. Tabs render with `role="tablist"` / `role="tab"` / `aria-selected`. The icon (if supplied) is decorative; provide `iconClassName` only for visual styling — convey meaning through `title` / `subtitle` / `badge`.

---

### HeroSection

Default export: `import HeroSection from "@/components/oob/HeroSection";`

```ts
type HeroAction = {
  label: string;                                              // REQUIRED
  onClick?: () => void; href?: string; external?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
};

type HeroAnnouncement = {
  label: string;                                              // REQUIRED
  href?: string; onClick?: () => void;
  badge?: { label: string; variant?: "default" | "secondary" | "outline" };
  icon?: React.ComponentType<{ className?: string }>;
};

type HeroImage = {
  src: string;                                                // REQUIRED
  alt: string;                                                // REQUIRED
  className?: string;
  position?: "right" | "left" | "below" | "background";       // with variant="split": "right" (default) or "left" picks the media side; "background" = full-bleed photo behind overlaid text (auto scrim, contrast-safe, ~70vh)
  overlay?: "scrim" | "gradient" | "bottom";                  // position="background" only: readability treatment — "scrim" (even dim, centered text) · "gradient" (side fade) · "bottom" (magazine, text anchored bottom). Default auto from alignment.
  width?: number | string; height?: number | string;
};

type HeroStats = { label: string; value: string | number; description?: string };

type OOBHeroSectionProps = {
  title: string | React.ReactNode;                            // REQUIRED
  subtitle?: string | React.ReactNode;
  description?: string | React.ReactNode;
  eyebrow?: string;
  eyebrowBadge?: { label: string; variant?: "default" | "secondary" | "outline" };
  announcement?: HeroAnnouncement;                            // pill above hero ("New: …")
  actions?: HeroAction[];
  secondaryContent?: React.ReactNode;
  trustLine?: string | React.ReactNode;                       // e.g. "Trusted by 5,000+ teams"
  trustLogos?: Array<{ src: string; alt: string; href?: string }>;
  image?: HeroImage; video?: React.ReactNode;
  stats?: HeroStats[];                                        // optional KPI strip below hero
  variant?: "centered" | "split" | "minimal" | "fullbleed";
  alignment?: "left" | "center";                              // overrides variant default
  size?: "sm" | "md" | "lg" | "xl";                           // controls vertical padding + title scale
  sectionType?: "hero" | "neutral" | "branded" | "cta" | "muted";
  backgroundPattern?: "none" | "dots" | "grid" | "gradient" | "radial" | "mesh" | "glow";
  containerized?: boolean;                                    // default true
  fullHeight?: boolean;                                       // min-h-[80vh]
  className?: string; contentClassName?: string;
  titleClassName?: string; subtitleClassName?: string; descriptionClassName?: string; imageClassName?: string;
  topContent?: React.ReactNode; bottomContent?: React.ReactNode;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  style?: React.CSSProperties; // raw inline-style escape hatch; also use it for padding (this composite manages its own padding)
};
```

```tsx
<HeroSection
  title="..."
  subtitle="..."
  actions={[{ label: "...", href: "..." }]}
  variant="centered"        // pick from Variants below
  backgroundPattern="none"  // pick from Variants below
/>
// media beside text:  variant="split" image={{ src, alt, position: "right" }}   // or position: "left" to mirror
// full-bleed photo:    image={{ src, alt, position: "background", overlay: "bottom" }}   // scrim + contrast handled for you
```

**Variants:** mix these to fit the site you're designing — don't default every hero to the same combination.
- `variant`: `centered` (stacked, symmetrical) · `split` (text + media side-by-side) · `minimal` (low-chrome, compact) · `fullbleed` (edge-to-edge)
- `image.position` — **image layout** (mix for variety; don't reuse one hero shape site-wide):
  - `variant="split"` + `image.position="right"` → **media on the right, copy on the left** (default split)
  - `variant="split"` + `image.position="left"` → **media on the left, copy on the right** (mirrored; stays headline-first on mobile)
  - `image.position="background"` → **full-bleed photo with text overlaid on top** (any variant); set `image.overlay` to `scrim` (even dim, centered text), `gradient` (side fade), or `bottom` (magazine — text anchored bottom)
  - `image.position="below"` → image stacked beneath the copy
- `backgroundPattern`: `none` · `dots` · `grid` · `gradient` · `radial` · `mesh` (layered atmospheric gradient) · `glow` (radial ambient highlight)
- `sectionType`: `hero` (brand) · `neutral` · `branded` · `cta` · `muted` — surface tint when there's no background image
- `size`: `sm`→`xl` (padding + title scale) · `alignment`: `left`/`center` · `fullHeight` for a viewport-tall hero
**Visual axes:** composition = `variant` · atmosphere = `backgroundPattern`/`sectionType` · media = `image.position` + `image.overlay`.
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. This composite manages its own padding (use `style` if you must override it). Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex.

**A11y:** the wrapping element is a semantic `<section>`; the title renders as `<h1>` so each route should contain at most one `HeroSection`. The optional background pattern is wrapped in `aria-hidden`. Trust-logo `<img>` elements require meaningful `alt` text (or `alt=""` for decorative).

---

### StatsRow

Default export: `import StatsRow from "@/components/oob/StatsRow";`

```ts
type StatTrend = {
  value: number | string;                                     // REQUIRED
  direction: "up" | "down" | "flat";                          // REQUIRED
  label?: string;                                             // e.g. "vs last month"
  isPositive?: boolean;
  className?: string;
};

type StatItem = {
  id?: string;
  label: string;                                              // REQUIRED
  value: string | number | React.ReactNode;                   // REQUIRED
  prefix?: string; suffix?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  trend?: StatTrend;
  progress?: number;                                          // 0-100
  progressLabel?: string;
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  href?: string; onClick?: () => void;
  accent?: "primary" | "success" | "warning" | "destructive" | "muted" | "default";
  footer?: React.ReactNode;
};

type OOBStatsRowProps = {
  stats: StatItem[];                                          // REQUIRED
  title?: string; description?: string;
  columns?: 1 | 2 | 3 | 4 | 5 | 6;                            // default = min(stats.length, 4)
  variant?: "default" | "bordered" | "minimal" | "gradient" | "filled" | "glass" | "spotlight";
  size?: "sm" | "md" | "lg";
  isLoading?: boolean; skeletonCount?: number;                // default = columns
  alignment?: "left" | "center";
  containerized?: boolean;
  className?: string; itemClassName?: string; headerClassName?: string; gridClassName?: string;
  image?: { src: string; alt: string; position?: "background"; overlay?: "scrim" | "gradient" | "bottom" };  // full-bleed photo behind the KPIs (strong scrim + light text); transparent tile variants (minimal/spotlight) auto-bump to glass for contrast
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<StatsRow
  columns={4}
  stats={[
    { label: "Revenue",   value: "$48.2k", icon: DollarSign, trend: { value: "+12%", direction: "up", label: "vs last month" }, accent: "success" },
    { label: "Customers", value: 1284,     icon: Users,      trend: { value: "+5%",  direction: "up" } },
    { label: "Refunds",   value: "$1.1k",  icon: ArrowDown,  trend: { value: "-3%",  direction: "down" }, accent: "warning" },
    { label: "Open tickets", value: 17,    progress: 42,     progressLabel: "42% within SLA", accent: "primary" },
  ]}
/>
```

**Variants:** `variant` sets the KPI tile treatment.
- `variant`: `default` · `bordered` · `minimal` · `gradient` (subtle token gradient tiles) · `filled` · `glass` (translucent tiles) · `spotlight` (oversized gradient numbers with divider rhythm)
- `size`: `sm`/`md`/`lg` · per-stat `accent`: primary/success/warning/destructive/muted
- **Background image** (opt-in): `image={{ src, alt, position: "background", overlay }}` renders the KPIs over a darkened photo (auto strong scrim + light text; pair with `alignment="center"`). overlay = `scrim` (default) · `gradient` · `bottom`.
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** clickable tiles render as `<a>` (when `href` is set) or `<button>` (when `onClick` is set) so they are keyboard-reachable. Trend direction is conveyed by both the icon (`ArrowUp` / `ArrowDown` / `Minus`) and color — provide a `trend.label` (e.g. "vs last month") so the meaning is clear to assistive tech.

---

### EmptyState

Default export: `import EmptyState from "@/components/oob/EmptyState";`

```ts
type EmptyStateAction = {
  label: string;                                              // REQUIRED
  onClick?: () => void; href?: string; external?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
  ariaLabel?: string; disabled?: boolean;
};

type OOBEmptyStateProps = {
  title: string;                                              // REQUIRED
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  illustration?: React.ReactNode;                             // overrides icon when supplied
  actions?: EmptyStateAction[];
  secondaryAction?: React.ReactNode;
  variant?: "default" | "compact" | "card" | "bordered" | "dashed" | "glass";
  background?: "none" | "mesh" | "glow";
  iconTreatment?: "default" | "ring";
  size?: "sm" | "md" | "lg";
  alignment?: "left" | "center";                              // default "center"
  fullHeight?: boolean;                                       // min-h-[60vh]
  containerized?: boolean;
  className?: string;
  iconWrapperClassName?: string;
  titleClassName?: string; descriptionClassName?: string; actionsClassName?: string; contentClassName?: string;
  topContent?: React.ReactNode; bottomContent?: React.ReactNode;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<EmptyState
  icon={Inbox}
  title="No messages yet"
  description="Once you start receiving messages they'll appear here."
  actions={[{ label: "Compose", onClick: () => navigate("/compose"), icon: Plus }]}
/>
```

**Variants:**
- `variant`: `default` · `compact` · `card` · `bordered` · `dashed` · `glass` · `background`: `none` · `mesh` · `glow` · `iconTreatment`: `default` · `ring`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** the outer wrapper is a plain `<div>` — render `EmptyState` inside the existing semantic landmark for the page (`<main>`, `<section>`, etc.). Action buttons inherit shadcn `Button` focus styles. If you supply `illustration` instead of `icon`, the illustration must include its own `alt` / `aria-label` if it conveys meaning (e.g. an `<img>` with a meaningful `alt`).

---

### ErrorPage

Default export: `import ErrorPage from "@/components/oob/ErrorPage";`

```ts
type ErrorPagePreset =
  | "404" | "403" | "401" | "500" | "503"
  | "maintenance" | "offline" | "not-found" | "generic";

type ErrorPageAction = {
  label: string;                                              // REQUIRED
  onClick?: () => void; href?: string;
  variant?: "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
};

type OOBErrorPageProps = {
  code?: string | number;                                     // e.g. "404"; auto-filled from preset
  title?: string;                                             // auto-filled from preset
  description?: string | React.ReactNode;                     // auto-filled from preset
  icon?: React.ComponentType<{ className?: string }>;         // auto-filled from preset
  preset?: ErrorPagePreset;                                   // sugar — see preset table below
  actions?: ErrorPageAction[];                                // appended before built-in home / back / retry
  showHomeLink?: boolean;                                     // default true
  homeHref?: string;                                          // default "/"
  homeLabel?: string;                                         // default "Go home"
  showBackLink?: boolean;                                     // default false; uses window.history.back()
  backLabel?: string;                                         // default "Go back"
  showRetry?: boolean;                                        // default false
  retryLabel?: string;                                        // default "Try again"
  onRetry?: () => void;
  supportEmail?: string; supportText?: string;
  details?: React.ReactNode;                                  // technical details inside <details>
  illustration?: React.ReactNode;                             // overrides icon block
  alignment?: "left" | "center";                              // default "center"
  variant?: "default" | "split" | "minimal" | "hero";
  codeStyle?: "default" | "display";
  background?: "none" | "mesh" | "glow";
  fullHeight?: boolean;                                       // default true; min-h-[80vh]
  containerized?: boolean;                                    // default true
  sectionType?: "neutral" | "branded" | "muted" | "hero";
  className?: string; codeClassName?: string; titleClassName?: string; descriptionClassName?: string;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

| `preset` | Default `code` | Default `title` | Default icon |
|---|---|---|---|
| `404` / `not-found` | `"404"` | "Page not found" | `Search` |
| `403` | `"403"` | "You don't have access to this page" | `Lock` |
| `401` | `"401"` | "Sign in required" | `Lock` |
| `500` | `"500"` | "Something went wrong on our end" | `ServerCrash` |
| `503` | `"503"` | "Service unavailable" | `Ban` |
| `maintenance` | — | "Down for scheduled maintenance" | `Wrench` |
| `offline` | — | "You appear to be offline" | `WifiOff` |
| `generic` | — | "Something went wrong" | `AlertTriangle` |

```tsx
<ErrorPage preset="404" supportEmail="support@acme.com" />
```

**Variants:**
- `variant`: `default` · `split` · `minimal` · `hero` (glass card + atmosphere) · `codeStyle`: `default` · `display` (large gradient code) · `background`: `none` · `mesh` · `glow`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** the wrapper carries `role="alert"` and `aria-live="polite"` so screen readers announce the error on route change. The auto-injected "Go back" button uses `window.history.back()`; if you render `ErrorPage` in an SSR context, gate that with `showBackLink={typeof window !== 'undefined'}` or replace with a router-aware action. Provide `details` for stack traces — they're wrapped in `<details>` so the raw technical text isn't read by default.

---

### FAQAccordion

Default export: `import FAQAccordion from "@/components/oob/FAQAccordion";`

```ts
type FAQItem = {
  id: string;                                                 // REQUIRED, must be unique
  question: string;                                           // REQUIRED
  answer: string | React.ReactNode;                           // REQUIRED
  category?: string;                                          // matches FAQCategory.id
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  keywords?: string[];                                        // extra search-match terms
};

type FAQCategory = {
  id: string;                                                 // REQUIRED
  label: string;                                              // REQUIRED
  description?: string;
  count?: number;                                             // shown as Badge next to chip
};

type OOBFAQAccordionProps = {
  items: FAQItem[];                                           // REQUIRED
  title?: string;
  description?: string | React.ReactNode;
  searchEnabled?: boolean;
  searchPlaceholder?: string;                                 // default "Search questions..."
  categories?: FAQCategory[];
  groupByCategory?: boolean;                                  // render each category as its own block
  defaultCategory?: string;                                   // pre-select a category chip
  defaultOpen?: string | string[];                            // item id(s) open initially
  type?: "single" | "multiple";                               // default "single"
  collapsible?: boolean;                                      // default true (single only)
  variant?: "default" | "bordered" | "separated" | "card" | "glass";
  categoryStyle?: "buttons" | "chips";
  helpfulRating?: boolean;                                    // shows "Was this helpful?" with thumbs
  onHelpfulVote?: (itemId: string, value: "up" | "down") => void;
  helpfulPrompt?: string;
  footer?: React.ReactNode;                                   // e.g. "Still have questions? Contact us"
  emptyMessage?: string;                                      // default "No matching questions found."
  alignment?: "left" | "center";
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "muted";
  className?: string; headerClassName?: string; itemClassName?: string;
  searchClassName?: string; categoriesClassName?: string;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<FAQAccordion
  title="Frequently asked questions"
  searchEnabled
  items={[
    { id: "billing-1", question: "How does billing work?", answer: "We charge monthly…", category: "billing" },
    { id: "support-1", question: "Where can I get help?",  answer: "Email support@…",   category: "support" },
  ]}
  categories={[
    { id: "billing", label: "Billing" },
    { id: "support", label: "Support" },
  ]}
/>
```

**Variants:**
- `variant`: `default` · `bordered` · `separated` · `card` · `glass` (frosted items) · `categoryStyle`: `buttons` · `chips`
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** uses shadcn's radix-backed `Accordion` so each trigger is a `<button>` that toggles `aria-expanded` and the content has `aria-labelledby` wired automatically. The search input has `aria-label="Search FAQs"` and renders an empty-state paragraph (text content) when no items match — the paragraph is in the natural reading order so screen-reader users get feedback. The "Was this helpful?" buttons each carry a descriptive `aria-label`.

---

### Banner

Default export: `import Banner from "@/components/oob/Banner";`

```ts
type BannerVariant =
  | "info" | "success" | "warning" | "error"
  | "promo" | "announcement" | "consent";

type BannerPlacement = "inline" | "page-top" | "sticky-top" | "sticky-bottom";

type BannerAction = {
  label: string;                                              // REQUIRED
  onClick?: () => void; href?: string; external?: boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "link" | "destructive";
  size?: "default" | "sm" | "lg";
  icon?: React.ComponentType<{ className?: string }>;
  iconPosition?: "left" | "right";
};

type ConsentCategory = {
  id: string;                                                 // REQUIRED, unique per banner
  label: string;                                              // REQUIRED
  description?: string;
  required?: boolean;                                         // toggle is locked on (e.g. "essential")
  defaultEnabled?: boolean;
};

type ConsentConfig = {
  categories?: ConsentCategory[];                             // default = [essential, analytics, marketing]
  storageKey?: string;                                        // default "oob-consent"
  acceptAllLabel?: string; rejectAllLabel?: string; customizeLabel?: string; saveLabel?: string;
  policyHref?: string; policyLabel?: string;
  layout?: "bar" | "dialog";                                  // default "bar" with Customize opening a dialog
  position?: "bottom" | "top" | "bottom-left" | "bottom-right";
  initialPreferences?: Record<string, boolean>;
  onConsentChange?: (prefs: Record<string, boolean>) => void;
  dialogTitle?: string; dialogDescription?: string;
};

type OOBBannerProps = {
  variant?: BannerVariant;                                    // default "info"
  title?: string;
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }> | false; // false hides icon; component overrides default
  actions?: BannerAction[];
  link?: BannerAction;                                        // single-link sugar; renders as text link with arrow

  placement?: BannerPlacement;                                // default "inline"; consent uses its own positioning
  containerized?: boolean;                                    // default true; wraps inner row in container mx-auto
  alignment?: "left" | "center";

  dismissible?: boolean;
  dismissLabel?: string;                                      // default "Dismiss"
  onDismiss?: () => void;
  dismissKey?: string;                                        // when set, "dismissed" persisted in localStorage
  visible?: boolean;                                          // controlled mode
  defaultVisible?: boolean;                                   // uncontrolled default; default true

  consent?: ConsentConfig;                                    // REQUIRED when variant="consent" (or defaults apply)

  className?: string; contentClassName?: string; actionsClassName?: string;
  children?: React.ReactNode;                                 // overrides description
  role?: "alert" | "status" | "region";                       // auto: alert for warning/error, region for consent
  ariaLabel?: string;
  image?: { src: string; alt: string; position?: "background" | "left" | "right"; overlay?: "scrim" | "gradient" | "bottom" };  // promo image: "background" = full-bleed photo + overlay (ignored for variant="consent"); "left"/"right" = small image beside the copy (stacks below on mobile). overlay tunes the bg scrim.
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  style?: React.CSSProperties; // raw inline-style escape hatch; also use it for padding (this composite manages its own padding)
};
```

```tsx
// Notice banner
<Banner
  variant="warning"
  title="Scheduled maintenance"
  description="The portal will be unavailable Sat 02:00–04:00 UTC."
  placement="page-top"
  dismissible
  dismissKey="maintenance-2026-06"
  link={{ label: "Read details", href: "/status" }}
/>

// Consent banner
<Banner
  variant="consent"
  title="We value your privacy"
  description="We use cookies to improve your experience and analyze site traffic."
  consent={{
    policyHref: "/privacy",
    onConsentChange: (prefs) => analytics.setConsent(prefs),
  }}
/>
```

**Variants:** `variant` is semantic AND visual; `placement` controls position.
- `variant`: `info` · `success` · `warning` · `error` · `promo` (token gradient strip) · `announcement` (tinted gradient bar) · `consent` (cookie banner)
- `placement`: `inline` · `page-top` · `sticky-top` · `sticky-bottom` · `alignment`: `left`/`center`
- **Promotional image** (opt-in): `image={{ src, alt, position }}` — `background` (full-bleed photo with overlaid, contrast-safe text; **not** for `variant="consent"`) · `left`/`right` (small image beside the copy, stacks below on mobile). overlay = `scrim`/`gradient`/`bottom`.
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. This composite manages its own padding (use `style` if you must override it). Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex.

**A11y:** non-consent banners auto-set `role="alert"` (warning/error) or `role="status"` (info/success/promo/announcement) with `aria-live` matched. Consent uses `role="region" aria-label="Cookie consent"`. Dismiss button has an `aria-label` (default "Dismiss"). Icons are decorative (`aria-hidden`). The Customize dialog uses radix `Dialog` so focus-trap, escape-to-close, and `aria-modal` are wired automatically; each consent category checkbox uses a proper `<label htmlFor>` association.

---

### Timeline

Default export: `import Timeline from "@/components/oob/Timeline";`

```ts
type TimelineStatus =
  | "done" | "current" | "upcoming" | "error" | "warning" | "success";

type TimelineAccent =
  | "primary" | "success" | "warning" | "destructive" | "muted" | "default";

type TimelineItem = {
  id: string;                                                 // REQUIRED
  title: string;                                              // REQUIRED
  date?: string | Date;
  dateFormat?: string;                                        // pass-through label; default uses locale short
  description?: string | React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  accent?: TimelineAccent;
  status?: TimelineStatus;                                    // auto-derives accent + default icon
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  badges?: Array<{ label: string; variant?: "default" | "secondary" | "destructive" | "outline" }>;
  meta?: Array<{ label: string; value: string | React.ReactNode; icon?: React.ComponentType<{ className?: string }> }>;
  media?: { src: string; alt: string; type?: "image" | "video"; className?: string; width?: number | string; height?: number | string };
  actions?: Array<{ label: string; onClick?: () => void; href?: string; external?: boolean; variant?: "default" | "outline" | "secondary" | "ghost" | "link"; size?: "default" | "sm" | "lg"; icon?: React.ComponentType<{ className?: string }> }>;
  href?: string; onClick?: () => void;
  side?: "left" | "right";                                    // only honored when align="alternating"
  className?: string; contentClassName?: string;
  extra?: React.ReactNode;
};

type TimelineGroup = "date" | "month" | "year" | ((item: TimelineItem) => string);

type OOBTimelineProps = {
  items: TimelineItem[];                                      // REQUIRED
  orientation?: "vertical" | "horizontal";                    // default "vertical"
  align?: "left" | "right" | "alternating" | "center";        // default "left"
  variant?: "default" | "compact" | "bordered" | "minimal" | "cards";
  density?: "comfortable" | "compact";
  showConnector?: boolean;                                    // default true
  connectorStyle?: "solid" | "dashed" | "dotted";
  dateAlignment?: "leading" | "trailing" | "inside";          // default "inside" (date next to title)
  groupBy?: TimelineGroup;
  groupHeading?: (groupKey: string) => React.ReactNode;
  title?: string; description?: string;
  headerActions?: React.ReactNode; footer?: React.ReactNode;
  isLoading?: boolean; skeletonCount?: number;
  emptyMessage?: string; emptyIcon?: React.ComponentType<{ className?: string }>;
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "muted";
  className?: string; itemClassName?: string; headerClassName?: string; listClassName?: string;
  onItemClick?: (item: TimelineItem) => void;
  // --- CSS frame controls (opt-in, additive, theme-aware) ---
  borderStyle?: "solid" | "dashed" | "dotted" | "double" | "none";
  borderWidth?: string;        // e.g. "1px"
  borderColor?: string;        // prefer token expr, e.g. "hsl(var(--border))"
  borderRadius?: string;       // e.g. "var(--radius)" / "1rem"
  padding?: string;            // e.g. "1.5rem" / "1rem 2rem"
  style?: React.CSSProperties; // raw inline-style escape hatch (also accepts CSS custom properties)
};
```

```tsx
<Timeline
  title="Release history"
  groupBy="year"
  items={[
    { id: "v3", title: "v3.0 — Mega menus, banners, timelines", date: "2026-06-17", status: "done", badge: { label: "Latest", variant: "secondary" } },
    { id: "v2", title: "v2.0 — Phase 1 OOB expansion",          date: "2026-06-16", status: "done" },
    { id: "v1", title: "v1.0 — Shadcn pivot",                   date: "2026-05-22", status: "done" },
  ]}
/>
```

**Variants:** `variant` sets the item treatment; `align`/`orientation` set layout.
- `variant`: `default` · `compact` · `bordered` · `minimal` · `cards` (elevated content cards with token-gradient connectors)
- `align`: `left` · `right` · `alternating` · `center` · `orientation`: `vertical`/`horizontal` · `connectorStyle`: solid/dashed/dotted
- **CSS frame controls** (opt-in, theme-aware): `borderStyle` / `borderWidth` / `borderColor` / `borderRadius`, `padding`, plus a raw `style` escape hatch to fine-tune the frame beyond the variants above. Prefer token exprs (`hsl(var(--border))`, `var(--radius)`) over hex so the override re-themes.

**A11y:** rendered as an ordered list (`<ol>` of `<li>`) so screen-readers convey sequence. Each `date` is wrapped in `<time dateTime>` when a real `Date` is supplied. The connector line and dot are `aria-hidden`; status meaning is carried by the item's title / description / badge text. Clickable items render as `<a>` (for `href`) or `<button>` (for `onClick`) — both are keyboard-reachable with visible focus ring.

---

### QueryBar

Default export: `import QueryBar from "@/components/oob/QueryBar";`

```ts
type QueryFieldType =
  | "text" | "combobox" | "select"
  | "date" | "daterange"
  | "number" | "stepper"
  | "passengers" | "toggle" | "custom";

type QueryFieldOption = {
  value: string;                                              // REQUIRED
  label: string;                                              // REQUIRED
  description?: string;
  icon?: React.ComponentType<{ className?: string }>;
  group?: string; disabled?: boolean;
  keywords?: string[];                                        // extra match terms for combobox filtering
  meta?: Record<string, any>;
};

type PassengerGroup = {
  id: string;                                                 // REQUIRED
  label: string;                                              // REQUIRED
  description?: string;
  min?: number; max?: number; defaultValue?: number;
};

type QueryField = {
  id: string;                                                 // REQUIRED, unique per bar
  type: QueryFieldType;                                       // REQUIRED
  label: string;                                              // REQUIRED, rendered via <Label htmlFor>
  hideLabel?: boolean;                                        // visually hide; remains for screen readers
  placeholder?: string;
  icon?: React.ComponentType<{ className?: string }>;
  helpText?: string;
  required?: boolean; disabled?: boolean;
  defaultValue?: any;
  width?: "auto" | "sm" | "md" | "lg" | "fill";
  colSpan?: 1 | 2 | 3 | 4 | 6 | 12;                          // only used when layout="grid"

  // combobox / select
  options?: QueryFieldOption[];
  loadOptions?: (query: string) => Promise<QueryFieldOption[]>;
  allowFreeform?: boolean;                                    // combobox: accept the typed string as the value
  multiple?: boolean;
  emptyMessage?: string;

  // date / daterange
  minDate?: Date; maxDate?: Date;
  disabledDates?: (date: Date) => boolean;
  numberOfMonths?: number;

  // number / stepper
  min?: number; max?: number; step?: number;

  // passengers
  groups?: PassengerGroup[];
  formatSummary?: (values: Record<string, number>) => string;

  validator?: (value: any, values: Record<string, any>) => string | null;
  render?: (value: any, onChange: (v: any) => void, field: QueryField, state: { values: Record<string, any>; error?: string }) => React.ReactNode;
};

type QueryMode = {
  value: string; label: string;
  icon?: React.ComponentType<{ className?: string }>;
  fields: QueryField[];
  submitLabel?: string;
};

type RecentQuery = {
  id: string; label: string;
  values: Record<string, any>;
  timestamp?: Date | string;
  icon?: React.ComponentType<{ className?: string }>;
};

type OOBQueryBarProps = {
  fields?: QueryField[];                                      // single-mode
  modes?: QueryMode[];                                        // multi-mode (renders tabs above bar)
  defaultMode?: string;
  onModeChange?: (mode: string) => void;
  modeTabsStyle?: "default" | "segmented";

  initialValues?: Record<string, any>;
  values?: Record<string, any>;                               // controlled mode
  onChange?: (values: Record<string, any>) => void;
  onSubmit: (values: Record<string, any>, mode?: string) => void | Promise<void>;   // REQUIRED

  submitLabel?: string;                                       // default "Search"
  submitIcon?: React.ComponentType<{ className?: string }>;   // default Search icon
  submitVariant?: "default" | "outline" | "secondary" | "destructive";
  submitFullWidth?: boolean;
  submitClassName?: string;

  swappableFields?: [string, string];                         // renders ⇄ button between the two field ids

  layout?: "row" | "stacked" | "grid" | "compact";
  responsiveBreakpoint?: "sm" | "md" | "lg" | "xl";           // when "row" collapses to stacked
  card?: boolean;                                             // default true; wraps in border + bg-card
  surface?: "flat" | "glass" | "floating";
  pill?: boolean;
  elevated?: boolean;                                         // adds shadow-md to card
  sticky?: boolean;                                           // sticks the whole section to top
  containerized?: boolean;

  title?: string; description?: string;
  headerActions?: React.ReactNode;
  secondaryActions?: React.ReactNode;                         // rendered below the bar (e.g. "Advanced filters")
  footer?: React.ReactNode;

  recentQueries?: RecentQuery[];
  recentQueriesLabel?: string;
  onRecentQuerySelect?: (q: RecentQuery) => void;

  loading?: boolean; disabled?: boolean;
  errorMessage?: string;

  sectionType?: "neutral" | "branded" | "hero" | "muted";
  className?: string; fieldsClassName?: string; cardClassName?: string;

  onValidate?: (values: Record<string, any>) => Record<string, string>;
  validateOnSubmit?: boolean;                                 // default true
  searchRole?: boolean;                                       // default true — applies role="search" to the form
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
};
```

```tsx
<QueryBar
  swappableFields={["from", "to"]}
  fields={[
    { id: "from", type: "combobox", label: "From", icon: MapPin, required: true,
      options: airports, placeholder: "City or airport" },
    { id: "to",   type: "combobox", label: "To",   icon: MapPin, required: true,
      options: airports, placeholder: "City or airport" },
    { id: "dates", type: "daterange", label: "Dates", required: true, numberOfMonths: 2 },
    { id: "pax",  type: "passengers", label: "Travelers",
      groups: [
        { id: "adults",   label: "Adults",   description: "13+",  min: 1, max: 9, defaultValue: 1 },
        { id: "children", label: "Children", description: "2–12", min: 0, max: 9, defaultValue: 0 },
        { id: "infants",  label: "Infants",  description: "Under 2", min: 0, max: 4, defaultValue: 0 },
      ],
      formatSummary: (v) => `${(v.adults||0)+(v.children||0)+(v.infants||0)} traveler(s)` },
    { id: "class", type: "select", label: "Class",
      options: [
        { value: "eco", label: "Economy" }, { value: "prem", label: "Premium" }, { value: "biz", label: "Business" },
      ] },
  ]}
  onSubmit={(values) => searchFlights(values)}
/>
```

**Variants:**
- `surface`: `flat` · `glass` · `floating` · `pill`: capsule-group the field row · `modeTabsStyle`: `default` · `segmented`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** wraps fields in a `<form role="search">` (toggleable via `searchRole`). Every field renders a visible (or `hideLabel`-sr-only) `<Label htmlFor>`. Combobox uses `aria-haspopup="listbox"` + `aria-expanded`. Date/daterange popovers use radix `Popover` (focus-trap + escape-to-close). Stepper +/− buttons each carry an `aria-label` like "Increase Adults". `required` fields mark a `*` next to the label and announce the requirement via `validate-on-submit` setting `role="alert"` on the per-field error message.

---

### Charts

Default export: `import Charts from "@/components/oob/Charts";`

```ts
type ChartType =
  | "line" | "area" | "bar" | "hbar"
  | "pie" | "donut" | "radar" | "scatter" | "radial"
  | "composed" | "sparkline";

type ChartCurveType =
  | "linear" | "monotone" | "step" | "stepBefore" | "stepAfter" | "natural" | "basis";

type ChartSeries = {
  dataKey: string;                                            // REQUIRED — key in each data row
  name?: string;                                              // legend / tooltip label
  color?: string;                                             // explicit hex / hsl / rgb / css var
  chartColorSlot?: 1 | 2 | 3 | 4 | 5;                         // pick a palette slot (--chart-N); default cycles by index
  type?: "line" | "bar" | "area";                             // for type="composed" only
  stackId?: string;                                           // shared id stacks bars/areas
  yAxisId?: string;                                           // "right" to bind to right axis (cartesian, needs rightYAxis)
  hidden?: boolean;
  fillOpacity?: number;                                       // area default 0.2 / radar 0.25
  strokeWidth?: number;                                       // line/area/radar default 2
  strokeDasharray?: string;                                   // e.g. "4 4" for dashed line
  curveType?: ChartCurveType;                                 // default "monotone"
  showDots?: boolean;                                         // line/area/radar; default false
  showLabels?: boolean;                                       // labels on bars / line points
  formatter?: (value: number | string) => string;
  unit?: string;
};

type ChartReferenceLine = {
  axis: "x" | "y";                                            // REQUIRED
  value: number | string;                                     // REQUIRED — point on that axis
  label?: string;
  color?: string;
  strokeDasharray?: string;                                   // default "4 4"
  yAxisId?: string;                                           // bind to a specific y-axis when rightYAxis is on
};

type ChartTrend = {
  value: number | string;                                     // e.g. "+12%"
  direction: "up" | "down" | "flat";                          // REQUIRED — drives arrow + color
  label?: string;                                             // e.g. "vs last month"
  className?: string;
};

type OOBChartsProps = {
  type: ChartType;                                            // REQUIRED
  data: Array<Record<string, unknown>>;                       // REQUIRED — cartesian rows or pie/radial slices
  series?: ChartSeries[];                                     // REQUIRED for cartesian / radar / scatter / sparkline / composed; optional for pie / donut / radial

  // Pie / donut / radial
  pieDataKey?: string;                                        // default "value"
  pieNameKey?: string;                                        // default "name"
  pieInnerRadius?: number | string;                           // donut default "55%"
  pieOuterRadius?: number | string;                           // default "85%"
  pieStartAngle?: number;                                     // default 90
  pieEndAngle?: number;                                       // default -270
  pieLabel?: boolean | "name" | "percent" | "value" | "name+value";
  pieCenterLabel?: React.ReactNode;                           // donut center text (e.g. total)
  pieCenterSublabel?: React.ReactNode;
  pieColors?: string[];                                       // explicit per-slice override

  // Axes (cartesian / scatter)
  xAxisKey?: string;                                          // default = first non-series key in data
  xAxisLabel?: string; yAxisLabel?: string;
  xAxisHidden?: boolean; yAxisHidden?: boolean;
  xAxisFormatter?: (v: unknown) => string;
  yAxisFormatter?: (v: unknown) => string;
  xAxisAngle?: number;                                        // rotate x ticks (e.g. -30 for long labels)
  yAxisDomain?: [number | "auto" | "dataMin" | "dataMax", number | "auto" | "dataMin" | "dataMax"];
  yAxisWidth?: number;
  yAxisOrientation?: "left" | "right";
  rightYAxis?: boolean;                                       // enables second y-axis for dual-scale charts
  rightYAxisFormatter?: (v: unknown) => string;
  rightYAxisLabel?: string;

  referenceLines?: ChartReferenceLine[];                      // target lines, averages, thresholds

  // Chrome toggles
  showGrid?: boolean;                                         // default true (false for pie/donut/radial/sparkline)
  gridDashed?: boolean;                                       // default true
  gridHorizontal?: boolean; gridVertical?: boolean;
  showLegend?: boolean;                                       // default true (false for sparkline)
  legendPosition?: "top" | "bottom";                          // default "bottom"
  showTooltip?: boolean;                                      // default true (false for sparkline)
  tooltipFormatter?: (value: number | string, name?: string) => React.ReactNode;
  tooltipLabelFormatter?: (label: unknown) => React.ReactNode;
  tooltipIndicator?: "line" | "dot" | "dashed";               // default "dot"

  // Bar-specific
  barRadius?: number;                                         // default 4 (0 for stacked)
  barCategoryGap?: string | number;
  stackOffset?: "expand" | "none" | "wiggle" | "silhouette" | "sign";

  // Sizing
  height?: number | string;                                   // default 320 (60 for sparkline)
  aspectRatio?: number;                                       // alternative to height (width / height)
  minHeight?: number | string;                                // default 160 (32 for sparkline)

  // OOB shell
  title?: string;
  description?: string | React.ReactNode;
  trend?: ChartTrend;                                         // small KPI badge under description
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  card?: boolean;                                             // wrap in shadcn Card (default true)
  containerized?: boolean;                                    // mx-auto container padding
  className?: string;
  cardClassName?: string;
  headerClassName?: string;
  contentClassName?: string;
  chartClassName?: string;
  footerClassName?: string;

  // States
  isLoading?: boolean;
  loadingMessage?: string;
  emptyTitle?: string;                                        // default "No data"
  emptyMessage?: string;                                      // default "There's nothing to chart yet."
  emptyIcon?: React.ComponentType<{ className?: string }>;

  // Animation
  animate?: boolean;                                          // default true
  animationDuration?: number;                                 // ms, default 800

  surface?: "flat" | "card" | "glass";
  fillStyle?: "solid" | "gradient";
  legendStyle?: "default" | "chip";

  // Accessibility
  ariaLabel?: string;                                         // chart label (used when no title)
  ariaDescription?: string;                                   // longer chart description for screen readers
  style?: React.CSSProperties; // raw inline-style escape hatch (advanced; also accepts CSS custom properties)
};
```

```tsx
// 1. Single-series line chart
<Charts
  type="line"
  title="Monthly active users"
  description="Last 6 months"
  trend={{ value: "+18%", direction: "up", label: "vs prior period" }}
  data={[
    { month: "Jan", users: 1240 }, { month: "Feb", users: 1380 },
    { month: "Mar", users: 1610 }, { month: "Apr", users: 1490 },
    { month: "May", users: 1820 }, { month: "Jun", users: 2010 },
  ]}
  series={[{ dataKey: "users", name: "Users", chartColorSlot: 1, showDots: true }]}
  yAxisFormatter={(v) => `${(Number(v) / 1000).toFixed(1)}k`}
/>

// 2. Stacked bar chart with reference target line
<Charts
  type="bar"
  title="Revenue by channel"
  data={revenueByMonth}
  series={[
    { dataKey: "direct",  name: "Direct",  stackId: "rev", chartColorSlot: 1 },
    { dataKey: "organic", name: "Organic", stackId: "rev", chartColorSlot: 2 },
    { dataKey: "paid",    name: "Paid",    stackId: "rev", chartColorSlot: 3 },
  ]}
  referenceLines={[{ axis: "y", value: 50000, label: "Target" }]}
  yAxisFormatter={(v) => `$${(Number(v) / 1000).toFixed(0)}k`}
/>

// 3. Donut with center label
<Charts
  type="donut"
  title="Traffic sources"
  data={[
    { name: "Search",   value: 4200 }, { name: "Direct",   value: 2400 },
    { name: "Referral", value: 1800 }, { name: "Social",   value: 1100 },
  ]}
  pieCenterLabel="9,500"
  pieCenterSublabel="total visits"
  pieLabel="percent"
/>

// 4. Composed (bar + line, dual axis)
<Charts
  type="composed"
  title="Orders vs conversion rate"
  data={ordersData}
  rightYAxis
  yAxisFormatter={(v) => String(v)}
  rightYAxisFormatter={(v) => `${v}%`}
  series={[
    { dataKey: "orders", type: "bar",  name: "Orders",          chartColorSlot: 1 },
    { dataKey: "rate",   type: "line", name: "Conversion rate", chartColorSlot: 4, yAxisId: "right", strokeWidth: 2, showDots: true },
  ]}
/>

// 5. Sparkline (no chrome, inline)
<Charts
  type="sparkline"
  card={false}
  height={48}
  data={dailySales}
  series={[{ dataKey: "amount", chartColorSlot: 2 }]}
/>
```

**Variants:**
- `surface`: `flat` · `card` · `glass` · `fillStyle`: `solid` · `gradient` (area/bar token gradient) · `legendStyle`: `default` · `chip`
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root to fine-tune it, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer the component's own props/variants first; keep light/dark contrast.

**A11y:** the outer card carries `role="figure"` and is wired to the title (`aria-labelledby`) and description / `ariaDescription` (`aria-describedby`); pass `ariaLabel` when you render `card={false}` without a `title`. Recharts charts are rendered with `accessibilityLayer`, which adds keyboard-navigable focus across data points and per-point screen-reader announcements. Trend arrows are decorative (`aria-hidden`) — the trend value and `trend.label` carry the meaning. Colors come from `--chart-1`…`--chart-5` so they re-skin with the rest of the theme; consumers should pass `series[i].name` so the legend / tooltip read meaningfully, and a `tooltipFormatter` / `yAxisFormatter` so currencies, percentages, and units are announced correctly.

---

### Calendar

Default export: `import Calendar from "@/components/oob/Calendar";`

```ts
type CalendarMode = "single" | "multiple" | "range";
type CalendarDisplay = "inline" | "popover" | "input" | "card";

type CalendarEvent = {
  id?: string;
  date: Date | string;                                        // string parsed as LOCAL date (no UTC shift)
  title?: string; description?: string;
  color?: "primary" | "secondary" | "accent" | "destructive" | "muted"
        | "info" | "success" | "warning"
        | "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5";
  badgeClassName?: string;                                    // overrides color swatch entirely
  meta?: unknown;
};

type CalendarTimeOptions = {
  enabled?: boolean; hourCycle?: 12 | 24;                     // default 24
  step?: 5 | 10 | 15 | 30 | 60;                               // minute increment, default 5
  defaultTime?: string;                                       // "HH:MM" 24h, or "H:MM AM/PM"
  label?: string; minTime?: string; maxTime?: string;
};

type CalendarBookingSlot = {
  id?: string; time: string; label?: string;                  // e.g. "09:00" / "9:00 AM"
  durationMinutes?: number; disabled?: boolean; badge?: string;
};

type CalendarBookingOptions = {
  slots?: CalendarBookingSlot[];                              // static (same slots every date)
  slotsByDate?: Record<string, CalendarBookingSlot[]>;        // keyed by isoDateKey "YYYY-MM-DD"
  loadSlotsForDate?: (date: Date) => CalendarBookingSlot[] | Promise<CalendarBookingSlot[]>;
  selectedSlotId?: string; defaultSelectedSlotId?: string;
  onSlotSelect?: (slot: CalendarBookingSlot, date: Date) => void;
  emptyMessage?: string; loadingMessage?: string;
  title?: string; description?: string;
  position?: "right" | "bottom";                              // default "right"
  showDuration?: boolean;
};

type CalendarFooterAction = {
  showToday?: boolean; todayLabel?: string; onTodayClick?: (today: Date) => void;
  showClear?: boolean; clearLabel?: string; onClear?: () => void;
  showApply?: boolean; applyLabel?: string; onApply?: () => void;
  custom?: React.ReactNode;
};

type CalendarTriggerOptions = {
  label?: string; placeholder?: string;
  icon?: React.ComponentType<{ className?: string }> | false; // false hides icon
  variant?: "default" | "outline" | "ghost" | "secondary" | "destructive" | "link";
  size?: "sm" | "default" | "lg";
  className?: string; asChild?: boolean;                       // asChild → consumer renders trigger
  fullWidth?: boolean;
};

// Shared base — every mode supports these
interface OOBCalendarBaseProps {
  display?: CalendarDisplay;                                  // default "inline"
  open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void;

  disabled?: boolean;                                         // disables the WHOLE control (trigger/input/grid)

  trigger?: CalendarTriggerOptions;                           // used by popover + input displays

  title?: string; description?: string;

  numberOfMonths?: number;                                    // 1+ (calendar-05, 03, 09 use 2)
  captionLayout?: "label" | "dropdown" | "dropdown-months" | "dropdown-years";
  navButtonVariant?: "default" | "outline" | "ghost" | "secondary" | "destructive" | "link";

  defaultMonth?: Date; month?: Date; onMonthChange?: (month: Date) => void;
  showOutsideDays?: boolean; showWeekNumber?: boolean;
  weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6; fixedWeeks?: boolean;

  disabledDates?: Matcher | Matcher[];                        // RDP date matcher (NOT whole-control disable)

  startMonth?: Date; endMonth?: Date;                         // RDP v9 navigation bounds
  fromDate?: Date; toDate?: Date;                             // legacy aliases (v8) — normalized internally
  fromYear?: number; toYear?: number;

  disablePast?: boolean; disableFuture?: boolean; disableWeekends?: boolean;

  locale?: Locale;                                            // date-fns Locale; default browser
  dir?: "ltr" | "rtl";

  events?: CalendarEvent[];                                   // render dot badges under day cells
  maxEventBadges?: number;                                    // default 3 (rest as "+N")
  onEventDateClick?: (date: Date, events: CalendarEvent[]) => void;

  parseInput?: (text: string) => Date | Date[] | DateRange | null; // for display="input"
  inputValue?: string; defaultInputValue?: string;
  onInputValueChange?: (text: string) => void;
  onInputParseError?: (text: string) => void;

  isLoading?: boolean; loadingMessage?: string;

  className?: string; style?: React.CSSProperties;
  calendarClassName?: string; popoverClassName?: string; cardClassName?: string;
  triggerClassName?: string; inputClassName?: string;
  classNames?: Record<string, string>;                        // escape hatch → react-day-picker classNames

  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";

  topContent?: React.ReactNode; bottomContent?: React.ReactNode;

  ariaLabel?: string; ariaLabelledBy?: string;
  surface?: "flat" | "card" | "glass";
}

// Discriminated unions — value/onChange/presets/etc. typed per mode
interface OOBCalendarSingleProps extends OOBCalendarBaseProps {
  mode?: "single";
  value?: Date; defaultValue?: Date;
  onChange?: (value: Date | undefined) => void;
  presets?: Array<{ label: string; value: Date | (() => Date) }>;   // lazy fn keeps "Today" fresh
  presetsPosition?: "left" | "bottom"; presetsLabel?: string;
  withTime?: boolean | CalendarTimeOptions;                          // single-mode time picker
  booking?: CalendarBookingOptions;                                  // booking sidebar — single mode only
  footer?: CalendarFooterAction;
  formatValue?: (value: Date | undefined) => string;
}
interface OOBCalendarMultipleProps extends OOBCalendarBaseProps {
  mode: "multiple";                                                  // REQUIRED — discriminator
  value?: Date[]; defaultValue?: Date[];
  onChange?: (value: Date[] | undefined) => void;
  presets?: Array<{ label: string; value: Date[] | (() => Date[]) }>;
  presetsPosition?: "left" | "bottom"; presetsLabel?: string;
  footer?: CalendarFooterAction;
  formatValue?: (value: Date[] | undefined) => string;
  max?: number;                                                      // cap on selected count
  // NO withTime, NO booking by design
}
interface OOBCalendarRangeProps extends OOBCalendarBaseProps {
  mode: "range";                                                     // REQUIRED — discriminator
  value?: DateRange; defaultValue?: DateRange;
  onChange?: (value: DateRange | undefined) => void;
  presets?: Array<{ label: string; value: DateRange | (() => DateRange) }>;
  presetsPosition?: "left" | "bottom"; presetsLabel?: string;
  withTime?: boolean | CalendarTimeOptions;                          // applies to from+to
  minRangeDays?: number; maxRangeDays?: number;                      // maxRangeDays auto-clamps `to`
  footer?: CalendarFooterAction;
  formatValue?: (value: DateRange | undefined) => string;
}

type OOBCalendarProps = OOBCalendarSingleProps | OOBCalendarMultipleProps | OOBCalendarRangeProps;
```

```tsx
// 1. Single-date popover trigger (the most common pattern — shadcn Date Picker)
<Calendar
  mode="single"
  display="popover"
  title="Departure date"
  trigger={{ placeholder: "Pick a date", fullWidth: true }}
  defaultValue={new Date()}
  disablePast
  onChange={(d) => setDeparture(d)}
/>

// 2. Range picker with 2 months, presets, and a "max 14 days" cap
<Calendar
  mode="range"
  display="popover"
  numberOfMonths={2}
  title="Check-in → Check-out"
  trigger={{ icon: CalendarRange, fullWidth: true }}
  presets={[
    { label: "This weekend", value: () => ({
        from: nextFriday(new Date()),
        to:   nextSunday(new Date()),
      }) },
    { label: "Next week",    value: () => ({ from: nextMonday(new Date()), to: addDays(nextMonday(new Date()), 6) }) },
  ]}
  maxRangeDays={14}
  onChange={(r) => setStay(r)}
/>

// 3. Multiple-date inline (shift planner — pick all days the user works)
<Calendar
  mode="multiple"
  display="inline"
  surface="card"
  title="Pick all shift days"
  disableWeekends
  max={20}
  events={shiftRequests}      // dot badge under each requested day
  onChange={(dates) => setShifts(dates)}
/>

// 4. Date + Time, with min/max bounds (12-hour cycle)
<Calendar
  mode="single"
  display="popover"
  title="Appointment time"
  withTime={{ hourCycle: 12, step: 15, defaultTime: "9:00 AM",
              minTime: "08:00", maxTime: "17:00" }}
  disablePast
  trigger={{ fullWidth: true }}
  formatValue={(d) => d ? `${format(d, "PPP")} • ${format(d, "p")}` : ""}
  onChange={(d) => setAppointment(d)}
/>

// 5. Booking-style: pick a date, then pick a time-slot from the sidebar
<Calendar
  mode="single"
  display="card"
  title="Book a consultation"
  description="Pick a date, then a 30-minute slot."
  disablePast disableWeekends
  defaultValue={addDays(new Date(), 1)}
  booking={{
    loadSlotsForDate: async (d) => fetchSlots(d),        // async per date
    showDuration: true,
    position: "right",                                    // "bottom" on mobile-first layouts
    title: "Available times",
    emptyMessage: "Fully booked — please pick another day.",
    onSlotSelect: (slot, date) => confirmBooking(date, slot),
  }}
/>

// 6. Inline month grid with event badges + click-through (calendar overview / agenda)
<Calendar
  mode="single"
  display="inline"
  surface="card"
  title="Team calendar"
  numberOfMonths={1}
  events={[
    { date: "2026-06-22", title: "Standup",  color: "info" },
    { date: "2026-06-22", title: "Demo",     color: "success" },
    { date: "2026-06-25", title: "Holiday",  color: "warning" },
    { date: "2026-07-01", title: "Q3 kick",  color: "chart-3" },
  ]}
  maxEventBadges={3}
  onEventDateClick={(date, events) => openAgendaDialog(date, events)}
  footer={{ showToday: true, showClear: true }}
/>

// 7. Input + Popover with natural-language parsing (calendar-22/29 pattern)
<Calendar
  mode="single"
  display="input"
  title="Due date"
  trigger={{ placeholder: "Tomorrow, next Friday, 2026-06-22…" }}
  parseInput={(text) => {
    // bring your own parser (chrono-node, dayjs, custom regex…)
    const parsed = chrono.parseDate(text);
    return parsed ?? null;
  }}
  onInputParseError={(text) => toast.error(`Couldn't parse "${text}"`)}
  onChange={(d) => setDue(d)}
/>
```

**Variants:** discriminated `mode` + orthogonal `display`.
- `mode`: `single` · `multiple` · `range` — `value` / `onChange` / `presets` / `withTime` / `booking` are typed per mode (`booking` is single-only; `withTime` is single+range only; `max` is multiple-only).
- `display`: `inline` (just the grid) · `popover` (button trigger → calendar in popover) · `input` (text input + small icon popover, supports `parseInput`) · `card` (wrapped in shadcn `Card` with title/description header).
- `captionLayout`: `label` (default) · `dropdown` (calendar-13) · `dropdown-months` · `dropdown-years`.
- `numberOfMonths`: 1 (default) · 2 (calendar-05) · 3+ (calendar-03/09). Render side-by-side at desktop, stack at narrow widths.
- `surface`: `flat` (default) · `card` (border + shadow) · `glass` (translucent + blur).
- `navButtonVariant`: shadcn Button variant for the prev/next month chevrons (default `ghost`).
- **Custom trigger** (`trigger.asChild={true}` + pass a child) renders your own button instead of the OOB `<Button>` (covers calendar-18 / Date Picker custom-trigger patterns).
- **Date-only event strings** (`"YYYY-MM-DD"`) are parsed as the LOCAL calendar date (no `new Date(string)` UTC drift) — drop in ISO date strings safely.
- **DayPicker escape hatch** — pass `classNames` to override any react-day-picker class slot (e.g. `{ day: "h-12 w-12 text-base" }` for the calendar-30 cell-width pattern).
- **`style` escape hatch** (advanced): pass raw CSS (including CSS custom properties) to the root, e.g. `style={{ boxShadow: "var(--shadow-2)" }}`. Prefer `surface` / `cardClassName` first; keep contrast in light + dark.

**A11y:** popover/input triggers carry `aria-haspopup="dialog"` + `aria-expanded`, are wired to `title` via `aria-labelledby` when a title is set, and forward `ariaLabel` / `ariaLabelledBy` overrides. Time selects each have `aria-label="Hour"` / `aria-label="Minute"` / `aria-label="AM or PM"` so screen readers announce the field. Booking slots render in a `role="listbox"` with `role="option"` + `aria-selected` per slot. Event-day cells expose `aria-describedby` pointing at the dot row, which carries an `aria-label` like `"3 events"` so the badge count is announced when the cell is focused. Disabled dates (date-level matchers via `disabledDates` / `disablePast` / `disableFuture` / `disableWeekends`) are surfaced by react-day-picker as `aria-disabled="true"`; the top-level `disabled` prop dims the whole control and disables every internal trigger / input / button. `aria-current="page"` is **not** applied here (calendars are not navigation) — react-day-picker uses `data-today` + the today class for the visual cue. Range selection announces start/middle/end via `data-range-*` attrs that screen readers fall back to via the day button's accessible name.

---

### NLSearchBar

Default export: `import NLSearchBar from "@/components/oob/NLSearchBar";`

```ts
interface NLSearchBarProps {
  placeHolder?: string;             // default "Describe what you want to find…"
  listId?: string;
  aiSuggestionsUrl?: string;        // Power Pages AI suggestions endpoint (optional)
  filtersUrl?: string;              // NL → filter-tags endpoint (optional)
  base64SecureConfig?: string;      // server-generated list config (optional)
  theme?: AiControlTheme;           // color overrides; defaults to the site's shadcn tokens
}
```

```tsx
<NLSearchBar placeHolder="Describe what you want to find…" />
```

**A11y:** renders a labelled `<textarea>` search input with an AI search button; filter tags are removable chips with `aria-label`s. Suggestion/filter network calls fail silently without an AI backend.

> **Note:** Installed by the AI-controls step (`install-ai-controls.js`, Phase 5.2), which vendors the compiled control and pins the site to **React 18**. Needs the native-controls source via `POWERPAGES_NATIVE_CONTROLS_ROOT`. Renders and is typeable without a configured backend (suggestions stay empty). Colors follow the site's shadcn theme by default (`--primary`, `--card`, `--border`, …); override per-instance via the `theme` prop (e.g. `theme={{ accent: "hsl(var(--primary))" }}`). The SVG **icons** (search sparkle, dismiss, dropdown, loader, warning) also follow the theme — their colors are rewritten to `var(--ai-icon-*)` at install and read the same `theme` (`accent`, `accentSoft`, `danger`, `gradientFrom`/`gradientTo`, plus `iconGlyph` for neutral glyphs). *Known limitation:* placing this control **multiple times on one page each with a different `theme`** makes later instances' sparkle-gradient icon mirror the first instance's gradient colors (shared SVG gradient id); every other icon and all single-theme usage are unaffected.

---

### SummaryControl

Default export: `import SummaryControl from "@/components/oob/SummaryControl";`

```ts
interface SummaryControlProps {
  id?: string;
  aiInsightsUrl?: string;           // Power Pages AI summary endpoint (optional)
  aiSummaryTitle?: string;          // default "AI Summary"
  base64config?: string;            // server-generated list config (optional)
  theme?: AiControlTheme;           // color overrides; defaults to the site's shadcn tokens
  aiInsightsStyle?: { background?: string; border?: string; margin?: string | number };
  aiSummaryContentStyle?: { color?: string; fontSize?: string | number };
  aiSummaryHeadingStyle?: { color?: string; fontSize?: string | number };
}
```

```tsx
<SummaryControl aiSummaryTitle="AI Summary" />
```

**A11y:** renders an AI summary card (title + copy + collapse controls) and, when a backend is wired, a markdown summary + charts. Without a backend it renders an empty/"unable to load" frame.

> **Note:** Installed by the AI-controls step (`install-ai-controls.js`, Phase 5.2), which vendors the compiled control and pins the site to **React 18**. Needs the native-controls source via `POWERPAGES_NATIVE_CONTROLS_ROOT`. The chart renderer is stubbed, so charts need a configured backend; the summary card frame renders regardless. Streaming is disabled. Colors follow the site's shadcn theme by default; override via the `theme` prop (or the `aiInsightsStyle` / `aiSummaryContentStyle` / `aiSummaryHeadingStyle` passthroughs). The SVG **icons** (summary sparkle, refresh, donut outline) also follow the theme via the same `theme` (`accent`, `gradientFrom`/`gradientTo`, `iconGlyph`). *Known limitation:* placing this control **multiple times on one page each with a different `theme`** makes later instances' sparkle-gradient icon mirror the first instance's gradient colors (shared SVG gradient id); all other icons and single-theme usage are unaffected.

---

## How `create-site` uses this index

> **Agent reads this file via `scripts/get-oob-detail.js` — never directly.** This file is the authoritative *content* for the 29 composites, but the agent must not `view` or `grep` it (45 KB cost per read). Use `OOB_PICKER.md` (decision aid, ~5 KB) and `scripts/get-oob-detail.js <Composite>` (per-composite slice) instead.

1. **Phase 3 step 7 (OOB binding pass).** The agent reads `OOB_PICKER.md` once for the "use when / avoid when" table. For every shared component planned for any page, decide whether it can be backed by one of the 29 composites. If yes, set the OOB binding in `COMPONENTS_DATA` / `PAGES_DATA.directOob`. If no, leave it generative.
2. **Phase 3 plan HTML render.** The Pages & Components section of `create-site-plan.html` must explicitly list, per page, every shared component used and its OOB binding (or "generative" with a one-line reason). The user sees exactly which composites the site will pull in.
3. **Phase 5.2 step 3 (installer).** A single `install-oob-composites.js --pick <Name> --pick <Name> ...` call copies every picked composite + the **union** of shadcn primitives reached transitively from the picks' source imports. No registry, no variant resolution — just source-import analysis.
4. **Phase 5.2 step 4 / 5 (component + page authoring).** For each picked composite, run `node scripts/get-oob-detail.js <Composite>` to fetch its prop surface, minimal usage snippet, and a11y notes. Add `--props`, `--usage`, `--a11y`, or `--full` for a narrower or wider slice. **Do not open `oob_components/<Name>.tsx` or this file directly** — every public prop is reachable via the script.

## Notes

- Composites are flat: every composite lives at `react/oob_components/<Name>.tsx`. There is no per-component folder, no `meta.json`, no `examples/`.
- Composites consume the shadcn HSL var contract (`bg-primary`, `text-foreground`, …) **and** the context classes declared in `_runtime/globals.css` (`section-hero / -neutral / -branded / -cta`, `input-on-neutral / -branded`, `card-on-neutral / -branded`, `btn-on-*-*`). Both are installed into every scaffolded site at Phase 2.1.b.
- The shadcn primitive set is wider than what the picks use — Phase 5.2 only installs the primitives a picked composite actually imports.
- shadcn reference cards (`react/shadcn_components/_docs/<Name>.txt`) carry the original shadcn/ui API + example code blocks; the agent can open one when answering a question about how to use a specific primitive.
