# Theme Token Contract (shadcn HSL)

The canonical list of CSS custom properties that every Power Pages site declares and every component in this catalog consumes. Adopted **verbatim** from shadcn/ui so primitives lifted from the shadcn registry compile and render unchanged.

All color variables are stored as **three HSL channels separated by spaces** (e.g. `222.2 47.4% 11.2%`) — *not* a full `hsl(...)` function. This is the shadcn convention; it lets Tailwind utilities express alpha via `hsl(var(--primary) / 0.5)` and lets the site author one set of channels per token and consume them at any opacity.

> If you need a refresher on why HSL channels (not full `hsl()` calls): https://ui.shadcn.com/docs/theming

## Required tokens

| Token | Type | Light default | Dark default | Purpose |
|---|---|---|---|---|
| `--background` | HSL channels | `0 0% 100%` | `222.2 84% 4.9%` | Page background. Mapped to Tailwind `bg-background`. |
| `--foreground` | HSL channels | `222.2 84% 4.9%` | `210 40% 98%` | Default body text. `text-foreground`. |
| `--card` | HSL channels | `0 0% 100%` | `222.2 84% 4.9%` | Card surface background. `bg-card`. |
| `--card-foreground` | HSL channels | `222.2 84% 4.9%` | `210 40% 98%` | Text on cards. `text-card-foreground`. |
| `--popover` | HSL channels | `0 0% 100%` | `222.2 84% 4.9%` | Popover / dropdown surface. `bg-popover`. |
| `--popover-foreground` | HSL channels | `222.2 84% 4.9%` | `210 40% 98%` | Text on popovers. |
| `--primary` | HSL channels | `222.2 47.4% 11.2%` | `210 40% 98%` | Brand primary. Buttons, links, key accents. `bg-primary`, `text-primary`. |
| `--primary-foreground` | HSL channels | `210 40% 98%` | `222.2 47.4% 11.2%` | Text/icons rendered on top of `--primary`. WCAG 2.2 AA contrast against `--primary` required. |
| `--secondary` | HSL channels | `210 40% 96.1%` | `217.2 32.6% 17.5%` | Secondary surface (subtle backgrounds, secondary buttons). `bg-secondary`. |
| `--secondary-foreground` | HSL channels | `222.2 47.4% 11.2%` | `210 40% 98%` | Text on `--secondary`. |
| `--muted` | HSL channels | `210 40% 96.1%` | `217.2 32.6% 17.5%` | Muted backgrounds (disabled, skeletons, hover states). `bg-muted`. |
| `--muted-foreground` | HSL channels | `215.4 16.3% 46.9%` | `215 20.2% 65.1%` | Captions, helper text, placeholder. `text-muted-foreground`. |
| `--accent` | HSL channels | `210 40% 96.1%` | `217.2 32.6% 17.5%` | Accent surface (hover for menus, selected items). `bg-accent`. |
| `--accent-foreground` | HSL channels | `222.2 47.4% 11.2%` | `210 40% 98%` | Text on `--accent`. |
| `--destructive` | HSL channels | `0 84.2% 60.2%` | `0 62.8% 30.6%` | Error / destructive surface. `bg-destructive`. |
| `--destructive-foreground` | HSL channels | `210 40% 98%` | `210 40% 98%` | Text on `--destructive`. |
| `--border` | HSL channels | `214.3 31.8% 91.4%` | `217.2 32.6% 17.5%` | Hairlines, dividers. `border-border`. |
| `--input` | HSL channels | `214.3 31.8% 91.4%` | `217.2 32.6% 17.5%` | Input borders. `border-input`. |
| `--ring` | HSL channels | `222.2 84% 4.9%` | `212.7 26.8% 83.9%` | Focus outline color. `ring-ring`. WCAG 2.2 AA contrast required against any background it may appear over. |
| `--radius` | length | `0.5rem` | `0.5rem` | Base corner radius. `rounded-md` = `var(--radius)`, `rounded-sm` = `calc(var(--radius) - 4px)`, `rounded-lg` = `calc(var(--radius) + 4px)`. |

## Typography (optional, recommended)

shadcn does not require typography vars by default, but every Power Pages site declares the following so OOB composites can pick up the chosen Google Font without re-resolving it per component:

| Token | Default | Purpose |
|---|---|---|
| `--font-sans` | `system-ui, -apple-system, sans-serif` | Body font. Wired into Tailwind via `theme.extend.fontFamily.sans`. Sites override with their chosen Google Font. |
| `--font-display` | falls back to `--font-sans` | Heading / hero font. Sites either set a distinct display font or leave it equal to `--font-sans`. |

## Context-class contract (post-pivot)

Beyond the shadcn HSL var contract, OOB composites also consume a small set of **context classes** declared in `_runtime/globals.css`. These exist because some patterns (input styling on a primary-colored section, table borders that inherit from the section's foreground) can't be cleanly expressed with a single Tailwind utility. Every scaffolded site gets these classes automatically — Phase 2.1.b copies the same `globals.css`.

| Group | Classes | Purpose |
|---|---|---|
| Section backgrounds | `.section-hero`, `.section-neutral`, `.section-branded`, `.section-cta` | Apply to a wrapping `<section>` to set its background + foreground from the HSL contract. Composites that accept a `sectionType` prop expect their parent to carry one of these. |
| Card surfaces | `.card-on-neutral`, `.card-on-branded` | Drop-in card styling that adapts to whether the surrounding section is neutral or branded. |
| Input surfaces | `.input-on-neutral`, `.input-on-branded` | Used by `Form`, `LoginForm` to keep inputs legible against the parent section's background. Includes `:focus`, `::placeholder`, and the matching checkbox / radio variants. |
| Table surfaces | `.table-on-neutral`, `.table-on-branded` | Used by `DataTable` / `ItemList` for hairlines and hover backgrounds that contrast with their section. |
| Button surfaces | `.btn-on-neutral-*`, `.btn-on-branded-*` | Context-aware button styles for `Header`, hero CTAs, and composite footers. Includes `:disabled` and `:focus-visible`. |
| Badge surfaces | `.badge-on-neutral`, `.badge-on-branded` | Inline badges that adapt to the surrounding section. |
| Header / Footer | `.header-default`, `.footer-default` | Default chrome treatments referenced by the OOB `Header` composite. |
| Image overlays | `.overlay-scrim`, `.overlay-scrim-strong`, `.overlay-gradient-{b,t,r,l}`, `.overlay-brand`, `.text-on-scrim`, `.text-on-brand-scrim` | Absolutely-positioned veils for image-background composites (Hero `position="background"`, PageHeader `cover`, FeatureCard overlay). Foreground-alpha scrims pair with `--background` text; `.overlay-brand` pairs with `--primary-foreground` — both guarantee AA contrast and flip correctly per theme. |
| Atmospheric backgrounds | `.bg-mesh`, `.bg-glow`, `.bg-noise`, `.section-gradient` | Token-driven gradient/mesh/noise field used behind heroes and feature sections instead of a flat fill. Primitive, not a named theme. |
| Glass / floating chrome | `.surface-glass`, `.header-glass`, `.header-floating` | Translucent backdrop-blur surfaces and detached header treatments. Read `--card`/`--border`; opt-in via composite variants. |
| Decorative | `.text-gradient`, `.card-overlay`, `.card-overlay-content`, `.animate-reveal` (+ `-1…6` delays) | Gradient headline, image-overlay card panel, and a CSS-only staggered entrance reveal (disabled under `prefers-reduced-motion`). |
| Typography helpers | `.font-display`, `.font-numeric`, `.font-mono`, `.heading-xxl / -xl / -lg / -md / -sm / -xs` | Aliases to keep typography consistent across pages. |
| Misc | `.alert`, `.alert-success`, `.alert-error`, `.skeleton`, `.tooltip`, `.hr`, `.sheet-overlay`, `.sheet-menu`, `.menu-link` | Small one-off helpers used by individual composites. |

All of these classes ultimately read from the HSL contract above — re-themeing the site via `:root` reflows them automatically.

## Where these defaults live (post-pivot)

`_runtime/globals.css` declares both the HSL var block AND every context class above. It's copied byte-for-byte into `<projectRoot>/src/styles/globals.css` by `scripts/components/install-scaffold-deps.js` (Phase 2.1.b). Phase 5.2 step 1 of `create-site` then OVERRIDES only the `:root` and `.dark` HSL blocks with the chosen aesthetic — the context classes pick up the new values automatically.

## Compatibility

`globals.css` declares every variable in this contract. A site that overrides only a subset (e.g., only `--primary` and `--radius`) still renders correctly — the defaults apply for everything else. Adding a new token to this contract is backwards-compatible if a default is also added to `globals.css`.

## Versioning

| Change | Compatible? | Migration |
|---|---|---|
| Add a new token (with default in `globals.css`) | ✅ yes | None. |
| Add a new context class to `globals.css` | ✅ yes | None — sites pick it up on next scaffold. |
| Rename an existing token | ❌ no | CHANGELOG entry classified `breaking`; coordinated update across `globals.css`, every shadcn primitive, and every OOB composite. |
| Switch a token's representation (e.g., HSL → OKLCH) | ❌ no | Same as rename. |

## Enforcement (post-pivot)

There is no programmatic validator. Composites were taken verbatim from a standalone **reference PoC** (no longer in this repo) and the catalog integrity test (`scripts/tests/components/catalog-integrity.test.js`) only checks that catalog imports resolve. Authoring rules — colors via HSL vars or context classes, no raw hex literals, no `bg-[#…]` arbitrary-value Tailwind classes — are enforced by code review.

See `README.md` for the full authoring rule list.
