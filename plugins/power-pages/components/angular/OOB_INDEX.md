# Angular OOB Component Index

The Angular tier of the Power Pages OOB catalog. Mirrors the React catalog
(`../react/OOB_INDEX.md`) but is built on **spartan/ui (spartan-ng)** — the
shadcn/ui equivalent for Angular — with **Tailwind v4** and an **oklch** slate
theme. Each composite is a standalone Angular component in `oob_components/`,
consuming helm primitives from `spartan_components/` via `@spartan-ng/helm/*`.

> **Status:** 29 composites — the full React catalog ported to Angular **except** `NLSearchBar`
> and `SummaryControl` (the vendored AI controls). All carry per-file accessibility audit notes,
> responsive `sm/md/lg/xl` breakpoints, and the React variant/feature surface. Built on
> spartan/ui; `Charts` is a dependency-free inline-SVG implementation supporting 11 chart types
> (bar/hbar/line/area/pie/donut/radar/scatter/radial/composed/sparkline; spartan has no chart primitive),
> `Carousel` uses `embla-carousel-angular`.

## Composites

| Composite | Selector | Variants / key features |
|---|---|---|
| `Header` | `oob-header` | layout: default/centered/minimal · surface: solid/glass/floating · sticky · menuVariant: auto/simple/mega (full-width mega panel: columns, descriptions, icons, badges, featured promo/card/stat, footer) · logo+icon · submenu dropdowns · auth (sign-in/up ↔ user menu, roles, admin link) · notifications bell+count · mobile hamburger |
| `Footer` | `oob-footer` | variant: default/minimal/bordered/centered/gradient · sectionType: neutral/branded/cta/muted · link columns · legal row · social icons · newsletter · separator · containerized · background image + overlay (scrim/gradient/bottom) |
| `HeroSection` | `oob-hero-section` | variant: centered/split/minimal/fullbleed · alignment · size: sm/md/lg/xl · sectionType: hero/neutral/branded/cta/muted · backgroundPattern: none/dots/grid/gradient/radial/mesh/glow · eyebrow · announcement bar · stats row · image (overlay: scrim/gradient/bottom) · video · trustLine · trustLogos · secondaryContent · fullHeight |
| `StatsRow` | `oob-stats-row` | variant: default/bordered/minimal/gradient/filled/glass/spotlight · size: sm/md/lg · columns 1–6 · icons · trends (up/down/flat) · progress · badges · accents · clickable tiles · full-bleed background image + overlay (scrim/gradient/bottom) · loading |
| `FeatureCard` | `oob-feature-card` | variant: default/elevated/bordered/flat/glass/gradient · surface: neutral/branded · icon · image positions · badges · status dot · progress · actions row (align left/right/between) · ⋮ menu · loading · expandable + autoExpandable (collapsedHeight) |
| `Form` | `oob-form` | single-step + wizard · 13 field types (text/email/password/number/tel/url/date/time/color/range/select/radio/checkbox/textarea) · conditional showIf · surface: default/glass/elevated · field-reveal · layout: single-column/stacked/two-column/auto · validation |
| `DataTable` | `oob-data-table` | sorting (aria-sort) · search (+ searchColumn) · per-column filters · column-visibility menu · row selection · row click (output) · row actions ⋮ · toolbar actions · pagination (+ page-size) · density: compact/default/comfortable · rowStyle: default/zebra · surface: flat/surface/glass · border controls (vertical/horizontal/outer, width/color/radius) · minColumnWidth · empty state |
| `FAQAccordion` | `oob-faq-accordion` | variant: default/bordered/separated/card/glass · sectionType · alignment: left/center · single/multiple · defaultOpen (id/first/all) · collapsible · search · category filters (buttons/chips) · groupByCategory + defaultCategory · footer slot · helpfulness votes |
| `Tabs` | `oob-tabs` | variant: default/pills/underline/segmented/enclosed/card · orientation: horizontal/vertical · value/defaultValue (+ valueChange) · urlSync/urlParam · mobile dropdown (showMobileDropdown/mobileBreakpoint) · icons + badge counts · loading skeleton |
| `LoginForm` | `oob-login-form` | sign-in / register tabs · social providers (icon/pill) · surface: default/glass · address field · forgot-password · reactive validation · legacy layout (card/centered/split) |
| `Banner` | `oob-banner` | announcement / consent / promo bar · variants + tones · dismissible · inline + CTA actions · icon · consent buttons |
| `Calendar` | `oob-calendar` | dual-purpose via `display`: **events** (month grid + agenda + list views, view switcher, prev/today/next, event chips, density, multi-month) · **date-picker** (display inline/popover/input/card · mode single/multiple/range · size sm/default/lg · captionLayout label/dropdown · navButtonVariant · presets + position · bounds from/to/start/end · disabledDates · footer today/clear/apply · valueChange output) |
| `Carousel` | `oob-carousel` | embla-backed slider · preset items-per-view · gap · horizontal/vertical · header · nav arrows · dots · loop · card content |
| `CatalogView` | `oob-catalog-view` | product catalog · search · facet filters · sort · grid/list toggle · cards · quick-view + compare (renders `ComparisonView`) · responsive facet sidebar |
| `CenteredLoginForm` | `oob-centered-login-form` | full-height centered auth · sign-in/register tabs · social · surface · validation |
| `Charts` | `oob-charts` | inline-SVG charts: bar / hbar / line / area / pie / donut / radar / scatter / radial / composed / sparkline · curveType (linear/monotone/step/natural/basis) · fillStyle solid/gradient · stacked/grouped bars + barRadius · reference lines · axis labels/orientation/domain + right axis · legend show + position (top/bottom/left/right) + style (default/chip) · trend badge · headerActions + footer slots · surface flat/card/glass · donut innerRadius · responsive viewBox (no stretch) · hover crosshair + tooltips · token colors · grid · loading · `role="img"` + sr-only data table |
| `ComparisonView` | `oob-comparison-view` | pricing/feature comparison · plan columns · feature-matrix table · most-popular highlight · billing toggle · CTAs |
| `DetailView` | `oob-detail-view` | record detail · header (title/badges/actions) · main + sticky metadata sidebar (md+) · tabs · sections · related items |
| `EmptyState` | `oob-empty-state` | empty/zero-data state · variants/sizes · illustration or icon · title/description · primary + secondary actions · alignment |
| `ErrorPage` | `oob-error-page` | 404/500/403/offline etc. · code + title + description · illustration · actions · details · variants |
| `Grid` | `oob-grid` | responsive layout grid · static column maps (1–6 by breakpoint) · gap · alignment · header · loading · empty · HTML cells · frame (border/radius/padding) |
| `ItemList` | `oob-item-list` | list of items · avatar/icon · metadata · badges · search · filters · selection · actions · density · zebra · custom renderItem + renderEmpty HTML slots · frame (border/radius/padding) |
| `ListDetailSplit` | `oob-list-detail-split` | master list + detail pane · search · selection · split ratios · mobile single-pane with Back · custom detail renderer |
| `PageHeader` | `oob-page-header` | page title block · breadcrumbs (nav) · badges · description · actions · variants · cover/background |
| `QueryBar` | `oob-query-bar` | search/filter bar · facet chips · date range · sort · view toggle · active-filter pills · emits query state |
| `SideNav` | `oob-side-nav` | collapsible app-shell side nav · grouped items + icons + badges · sub-items · search · user block · content projection · mobile off-canvas |
| `SimpleCenteredLoginForm` | `oob-simple-centered-login-form` | minimal centered sign-in · optional social · surface · validation |
| `SplitLoginForm` | `oob-split-login-form` | split auth: form + brand/image aside · sign-in/register · social · surface · responsive single-column |
| `Timeline` | `oob-timeline` | vertical/alternating timeline · `<ol>/<li>` · icons · badges · status · variants/sizes · sectionType: neutral/branded/muted/accent · frame · loading |

Every composite ships a top-of-file **Accessibility** audit note (landmarks, ARIA, keyboard, focus, contrast, reduced-motion) and uses responsive `sm/md/lg/xl` breakpoints.

## Authoring rules

OOB composites must:

- Be **standalone** Angular components with `changeDetection: OnPush` and **signal inputs** (`input<T>()`).
- Import helm primitives via `@spartan-ng/helm/<primitive>` — never directly from `@spartan-ng/brain/*`.
- Import shared helpers/types via `@/lib/oob`.
- Consume colors via the theme tokens (Tailwind utilities `bg-primary`, `text-muted-foreground`, …) and `data-*` attribute variants — no raw hex literals.
- Live as a single flat file `oob_components/<Pascal>.ts` (template inline), mirroring the React catalog's flat `<Pascal>.tsx` layout.

Adding a new composite: drop `<Pascal>.ts` into `oob_components/`, add a row to this index, and (optionally) add a `<Pascal>.demo.ts` to the playground.

## Consuming the catalog

A consuming Angular project needs:

1. `npm i @spartan-ng/brain @angular/cdk class-variance-authority clsx tailwind-merge`
2. Tailwind v4 wired via `@tailwindcss/postcss` (`.postcssrc.json`) — see `_runtime/postcssrc.json`.
3. The theme + brain preset in the global stylesheet — see `_runtime/styles.css`.
4. `@spartan-ng/helm/*` path aliases — see `_runtime/tsconfig.paths.json`.
5. Copy the `spartan_components/` primitives and the `oob_components/` composites you use into the project source.
